'use strict';
// ═════════════════════════════════════════════════════════════════════════
// sftk-undo.js — rollback for data deployments.
// ═════════════════════════════════════════════════════════════════════════
// User request 2026-08-26: "Can we also add rollback feature for data
// deployment? ... I think it might help us with production issues."
//
// HOW IT WORKS, AND WHY THIS WAY
// Before a run writes anything, the caller takes a BEFORE-IMAGE of each
// object in each target: every record's Id plus the fields the run is
// allowed to touch. Rolling back is then a comparison against that image:
//
//   · a record whose Id is NOT in the image was CREATED by the run   → delete it
//   · a record whose Id IS in the image may have been OVERWRITTEN    → restore it
//   · a record in the image that is now GONE was deleted by the run  → see below
//
// The engine already knows how many rows it created versus updated, but it
// throws away WHICH — idPairs is capped, and the Studio
// deletes it after feeding match-memory. So rollback cannot be built on the
// run's own report; it needs its own evidence, taken before the fact.
//
// WHAT ROLLBACK IS NOT
// Restoring records is not undoing consequences. Triggers, flows and
// workflow rules that fired during the run already sent their emails,
// created their child records and recalculated their roll-ups. Deleting a
// record does not unsend anything. Everything here is built so the UI can
// say that plainly instead of implying a clean reversal — which is why
// sftkUndoLimits() exists and is rendered, not buried.
//
// Classic script, top-level column-0 pure functions (test/extract.mjs).

// One run's captured evidence, capped. A before-image of a large object is
// genuinely big, and silently keeping half of one would produce a rollback
// that silently restores half an object — far worse than refusing.
// 250,000 since 2026-12-15 (owner: "Can we support the rollback above 100k as well?"). Measured first, in the page,
// on 250,000 rows of 50 fields: stored in 3 s as one record, read back, compared and turned into a restore payload
// with the heap near 1 GB at its peak (100,000 rows: about 0.6 GB). Above it a run still asks before it updates.
function sftkUndoMaxRows() { return 250000; }   // 50,000 until 2026-11-30, 100,000 until 2026-12-15
function sftkUndoMaxRuns() { return 10; }

// Which fields are worth capturing: what the run could actually overwrite.
// Capturing more would bloat the snapshot; capturing less would restore an
// incomplete record and call it restored.
function sftkUndoFields(describe) {
  return ((describe && describe.fields) || [])
    .filter(f => f && f.updateable && !f.calculated
      // Compound fields are written through their parts; a base64 body comes
      // back as a URL; an encrypted (classic) field reads back MASKED - writing
      // any of those back would restore garbage and call it restored.
      && !/^(address|base64|location|encryptedstring)$/.test(String(f.type || ''))
      && !/^(OwnerId|CreatedById|LastModifiedById|IsDeleted)$/.test(f.name))
    .map(f => f.name);
}

// The SOQL for a before-image. Id is always first — it IS the identity the
// whole comparison turns on.
function sftkUndoSnapshotSoql(objType, fields) {
  const cols = ['Id', ...(fields || [])];
  return `SELECT ${[...new Set(cols)].join(', ')} FROM ${objType}`;
}

// Turn the rows read before a run into the stored image.
// Returns { rows, byId, count, truncated } — truncated is a REFUSAL, not a
// silent cap: a partial image cannot support an honest rollback.
function sftkUndoCapture(rows, maxRows) {
  const cap = Number(maxRows) > 0 ? Number(maxRows) : 250000;   // = sftkUndoMaxRows(), literal so the function stands alone
  const list = (rows || []).filter(r => r && r.Id);
  if (list.length > cap) {
    return { rows: [], byId: {}, count: list.length, truncated: true };
  }
  const byId = {};
  for (const r of list) byId[r.Id] = r;
  return { rows: list, byId, count: list.length, truncated: false };
}

// The heart of it: compare the world now against the image taken before.
// before: { byId } from sftkUndoCapture · after: rows read now
// Returns { created: [id], changed: [{id, before, fields:[names]}],
//           deleted: [id], unchanged }
function sftkUndoDiff(before, afterRows) {
  const byId = (before && before.byId) || {};
  const seen = new Set();
  const out = { created: [], changed: [], deleted: [], unchanged: 0 };
  for (const now of (afterRows || [])) {
    if (!now || !now.Id) continue;
    seen.add(now.Id);
    const was = byId[now.Id];
    if (!was) { out.created.push(now.Id); continue; }
    const fields = [];
    for (const k of Object.keys(was)) {
      if (k === 'Id' || k === 'attributes') continue;
      const a = was[k] == null ? '' : String(was[k]);
      const b = now[k] === undefined ? a : (now[k] == null ? '' : String(now[k]));
      if (a !== b) fields.push(k);
    }
    if (fields.length) out.changed.push({ id: now.Id, before: was, fields });
    else out.unchanged++;
  }
  for (const id of Object.keys(byId)) if (!seen.has(id)) out.deleted.push(id);
  return out;
}

// The payload that puts the old values back. Only the fields that actually
// differ are written: rewriting an untouched field would bump its audit
// trail and could trip an update-triggered automation for no reason.
function sftkUndoRestorePayload(objType, changed) {
  const out = [];
  for (const c of (changed || [])) {
    if (!c || !c.id) continue;
    const rec = { attributes: { type: objType }, Id: c.id };
    // A Person Account's Name is derived from its parts and refuses a write —
    // the parts (FirstName, LastName, …) restore it. The flag itself is a
    // read-only marker captured alongside the fields, never written back.
    const personAccount = !!(c.before && c.before.IsPersonAccount === true);
    for (const f of (c.fields || [])) {
      if (f === 'Id' || f === 'attributes' || f === 'IsPersonAccount') continue;
      if (personAccount && f === 'Name') continue;
      rec[f] = c.before ? (c.before[f] === undefined ? null : c.before[f]) : null;
    }
    if (Object.keys(rec).length > 2) out.push(rec);
  }
  return out;
}

// What a rollback of THIS diff would do, in words, before it does it.
function sftkUndoPlan(diff) {
  const d = diff || {};
  return {
    toDelete: (d.created || []).length,
    toRestore: (d.changed || []).length,
    goneCount: (d.deleted || []).length,
    unchanged: d.unchanged || 0,
    // A record the run DELETED cannot be put back by writing values: a
    // re-insert would mint a new Id and every lookup pointing at the old
    // one would still be broken. The Recycle Bin is the only route that
    // preserves identity, and only for a soft delete inside 15 days.
    goneNeedsRecycleBin: (d.deleted || []).length > 0,
  };
}

// The things a rollback cannot undo. Rendered, never buried — a "rolled
// back successfully" that leaves the user believing the blast radius was
// reversed is exactly the lie this project forbids.
function sftkUndoLimits() {
  return [
    'Automation that already ran is NOT undone. Emails sent by a trigger, flow or workflow rule stay sent; records those created stay created; roll-ups they recalculated are recalculated again by the rollback itself.',
    'Records the run HARD-DELETED are gone permanently. No snapshot can bring them back.',
    'Records the run soft-deleted can only keep their original Ids if they are restored from the Recycle Bin, within 15 days. Re-inserting them instead mints new Ids and leaves every lookup that pointed at them broken.',
    'Files (ContentVersion) copied by the run are NOT covered — the rollback only touches the record objects in the deployment tree. Remove copied files in the target by hand.',
    'Owner changes are not restored: OwnerId is not captured, because re-assigning owners re-fires assignment rules and sharing recalculation.',
    'Records the run’s AUTOMATION created (a flow that adds a task per new account, for example) are not in the deployment tree and are not deleted.',
    'Records other people CREATED after the run finished are left alone, and so are records the run changed that someone EDITED after it finished (for those, 🕒 Left alone on the rollback page offers to restore only the fields nobody touched). A record the run itself created is deleted even if someone edited it afterwards — their edits go with it. Anything anyone created or edited BETWEEN the restore point and the end of the run cannot be told apart from the run’s own writes and is included.',
    'Deleting a record deletes what hangs under it (its master-detail children and cascading lookups). Children added after the run protect their parent — that parent is kept — but children created DURING the run, by the run’s automation or by anyone else, go with it.',
    'Objects that have no Recycle Bin (Salesforce reports them as not undeletable) are deleted PERMANENTLY by a rollback; the plan marks them in red before you confirm.',
    'Metadata the run deployed (Flows, Custom Metadata, Custom Settings, Labels) is not data and is not covered here — a Flow deploy created a new version, which has to be rolled back by re-activating the previous one.',
    'The rollback is itself a write. It fires the target’s automation again, and it can be REJECTED by validation rules, duplicate rules or a before-save flow — anything it could not restore is listed rather than assumed done.',
  ];
}

// Everything that reacts to a write on these objects. Queries are returned
// rather than run, so the caller can quote the cost first and so a failure
// in one category leaves THAT category UNKNOWN instead of reporting "none".
//
// The split that matters is not "what kind of automation is it" but "what
// will it do to me":
//   · BLOCKING  — can reject the write, so it can make a rollback FAIL
//                 half-way and leave the target in a third state that is
//                 neither before nor after. Validation rules, duplicate
//                 rules, before-save flows, before triggers.
//   · SIDE-EFFECT — already ran during the original run and cannot be
//                 unrun. After-save flows, after triggers, workflow rules.
// (user 2026-08-26: "Should also look for validation rules, flow
// validations, dupe records".)
// Returns [{ key, label, kind, tooling, soql }]
function sftkUndoAutomationQueries(objectApiNames) {
  const objs = [...new Set((objectApiNames || []).filter(Boolean))];
  if (!objs.length) return [];
  const lit = objs.map(o => `'${String(o).replace(/'/g, "\\'")}'`).join(',');
  return [
    { key: 'validation', label: 'Validation rules', kind: 'blocking', tooling: true,
      soql: `SELECT ValidationName, EntityDefinition.QualifiedApiName, Active FROM ValidationRule WHERE EntityDefinition.QualifiedApiName IN (${lit})` },
    // Duplicate rules reject a write outright with DUPLICATES_DETECTED.
    // They are the quietest reason a restore half-completes.
    { key: 'duplicate', label: 'Duplicate rules', kind: 'blocking', tooling: false,
      soql: `SELECT DeveloperName, MasterLabel, SobjectType, IsActive FROM DuplicateRule WHERE SobjectType IN (${lit})` },
    { key: 'triggers', label: 'Apex triggers', kind: 'both', tooling: true,
      soql: `SELECT Name, TableEnumOrId, Status FROM ApexTrigger WHERE TableEnumOrId IN (${lit})` },
    // FlowDefinitionView exposes the trigger OBJECT and TYPE, so before-save
    // flows (which can raise a custom error and reject the write) can be
    // told apart from after-save ones (which cannot).
    { key: 'flows', label: 'Record-triggered flows', kind: 'both', tooling: false,
      soql: 'SELECT ApiName, Label, ProcessType, TriggerType, TriggerObjectOrEventLabel'
        + ' FROM FlowDefinitionView WHERE IsActive = true' },
    { key: 'workflow', label: 'Workflow rules', kind: 'side-effect', tooling: true,
      soql: `SELECT Name, TableEnumOrId FROM WorkflowRule WHERE TableEnumOrId IN (${lit})` },
  ];
}

// Is this flow one that can REJECT a write? Before-save and before-delete
// flows can raise a custom error; after-save ones cannot.
function sftkUndoFlowBlocks(triggerType) {
  return /RecordBeforeSave|RecordBeforeDelete/i.test(String(triggerType || ''));
}

// Fold the automation answers into something renderable, split by what it
// does to you. A category that ERRORED is UNKNOWN — never folded in as
// zero, because "no duplicate rules" and "could not check for duplicate
// rules" are different facts and only one of them is reassuring.
// results: { key: { rows: [...] } | { error: '...' }
// labels:  { objType: 'Object Label' } — FlowDefinitionView names its object by
//          LABEL, not API name, so a custom or multi-word object would never
//          match without it. An object with no label is reported UNKNOWN.
function sftkUndoAutomationSummary(results, objectApiNames, labels) {
  const names = (objectApiNames || []).filter(Boolean);
  const objs = new Set(names.map(o => String(o).toLowerCase()));
  for (const o of names) if (labels && labels[o]) objs.add(String(labels[o]).toLowerCase());
  const out = { blocking: [], sideEffects: [], unknown: [], blockingCount: 0, sideEffectCount: 0 };
  for (const q of sftkUndoAutomationQueries(objectApiNames)) {
    const r = (results || {})[q.key];
    if (!r || r.error) {
      out.unknown.push({ key: q.key, label: q.label, why: (r && r.error) || 'not checked' });
      continue;
    }
    let rows = r.rows || [];
    if (q.key === 'triggers') rows = rows.filter(t => t && t.Status === 'Active');
    if (q.key === 'validation') rows = rows.filter(v => v && v.Active !== false);
    if (q.key === 'duplicate') rows = rows.filter(d => d && d.IsActive !== false);
    if (q.key === 'flows') {
      // The view exposes a LABEL, not an api name, so the object match is
      // narrowed here — and only kept on a real match, never a fuzzy guess.
      rows = rows.filter(f => f && /^Record/i.test(String(f.TriggerType || ''))
        && objs.has(String(f.TriggerObjectOrEventLabel || '').toLowerCase()));
      const blocks = rows.filter(f => sftkUndoFlowBlocks(f.TriggerType));
      const after = rows.filter(f => !sftkUndoFlowBlocks(f.TriggerType));
      if (blocks.length) {
        out.blocking.push({ key: 'flows-before', label: 'Before-save flows (can reject the write)',
          count: blocks.length, rows: blocks.slice(0, 25) });
        out.blockingCount += blocks.length;
      }
      if (after.length) {
        out.sideEffects.push({ key: 'flows-after', label: 'After-save flows (already ran)',
          count: after.length, rows: after.slice(0, 25) });
        out.sideEffectCount += after.length;
      }
      if (labels) {
        const missing = names.filter(o => !labels[o]);
        if (missing.length) out.unknown.push({ key: 'flows-label', label: `Record-triggered flows on ${missing.join(', ')}`,
          why: 'object label unknown — flows are listed by label, so they could not be matched' });
      }
      continue;
    }
    if (!rows.length) continue;
    const entry = { key: q.key, label: q.label, count: rows.length, rows: rows.slice(0, 25) };
    // A trigger can be either; it is listed on both sides because we cannot
    // tell from its name which contexts it implements, and guessing wrong
    // in the reassuring direction is the one that hurts.
    if (q.kind === 'blocking' || q.kind === 'both') { out.blocking.push(entry); out.blockingCount += rows.length; }
    if (q.kind === 'side-effect' || q.kind === 'both') { out.sideEffects.push(entry); out.sideEffectCount += rows.length; }
  }
  return out;
}

// Keep the newest N runs' evidence. Oldest goes first; what was dropped is
// returned so the UI can say a run is no longer rollback-able rather than
// letting the button quietly vanish.
function sftkUndoPrune(store, maxRuns) {
  const cap = Number(maxRuns) > 0 ? Number(maxRuns) : 10;
  const entries = Object.entries(store || {}).filter(([, v]) => v && v.capturedAt);
  // A fan-out (one restore point per target) counts as ONE run: its points
  // share a groupId and are kept or dropped together, ranked by the newest
  // capture in the group. A point without a groupId is its own group.
  const groups = {};
  for (const [k, v] of entries) {
    const g = (v.groupId !== undefined && v.groupId !== null && v.groupId !== '') ? `g:${v.groupId}` : `i:${k}`;
    const grp = groups[g] || (groups[g] = { newest: '', ids: [] });
    grp.ids.push(k);
    if (String(v.capturedAt) > grp.newest) grp.newest = String(v.capturedAt);
  }
  const ordered = Object.values(groups).sort((a, b) => b.newest.localeCompare(a.newest));
  const kept = {}; const dropped = [];
  ordered.forEach((grp, i) => { for (const k of grp.ids) { if (i < cap) kept[k] = store[k]; else dropped.push(k); } });
  return { kept, dropped };
}

// ── Wiring helpers (pure) — used by studio-undo.js ──────────────────────

// Which objects a run can write, DEEPEST FIRST — a rollback deletes created
// children before the parents they point at (a restrict-delete lookup would
// otherwise refuse the parent). `mode` per object says what the run could do
// there: 'insert' can only CREATE, so an Id-only image is enough; anything
// that can overwrite ('upsert', 'reconcile') needs the field values too.
// tree: the profile tree · rootMode: 'insert' | 'upsert' | 'reconcile'
function sftkUndoTreeObjects(tree, rootMode) {
  const rank = { insert: 0, upsert: 1, reconcile: 2 };
  const out = new Map();
  const walk = (node, depth) => {
    if (!node) return;
    const name = node.objectType || node.childSObject;
    if (name) {
      const nodeUpsert = !!(node.upsert && node.upsert.field);
      const mode = rootMode === 'reconcile' ? 'reconcile'
        : (nodeUpsert || (depth === 0 && rootMode === 'upsert')) ? 'upsert' : 'insert';
      const prev = out.get(name);
      out.set(name, {
        objType: name,
        depth: Math.max(depth, prev ? prev.depth : 0),
        mode: prev && rank[prev.mode] > rank[mode] ? prev.mode : mode,
      });
    }
    for (const c of (node.children || [])) walk(c, depth + 1);
  };
  walk(tree, 0);
  return [...out.values()].sort((a, b) => b.depth - a.depth || a.objType.localeCompare(b.objType));
}

// Merge the object lists of several trees (a sequence's steps) into one,
// keeping the deepest depth and the strongest mode per object.
function sftkUndoMergeObjects(lists) {
  const rank = { insert: 0, upsert: 1, reconcile: 2 };
  const out = new Map();
  for (const list of (lists || [])) {
    for (const o of (list || [])) {
      if (!o || !o.objType) continue;
      const prev = out.get(o.objType);
      if (!prev) { out.set(o.objType, { objType: o.objType, depth: o.depth || 0, mode: o.mode || 'insert' }); continue; }
      prev.depth = Math.max(prev.depth, o.depth || 0);
      if ((rank[o.mode] || 0) > (rank[prev.mode] || 0)) prev.mode = o.mode;
    }
  }
  return [...out.values()].sort((a, b) => b.depth - a.depth || a.objType.localeCompare(b.objType));
}

// Which fields to capture, given what the run can do to the object. An
// insert-only run cannot overwrite anything, so Ids alone are the image.
function sftkUndoFieldsForMode(fields, mode) {
  return mode === 'insert' ? [] : (fields || []);
}

// Row cap per mode — an Id-only row is ~40 bytes, a full row can be kilobytes.
function sftkUndoRowCap(mode) {
  return mode === 'insert' ? 250000 : sftkUndoMaxRows();
}

// ── A RESTORE POINT THAT DOES NOT READ THE TARGET (2026-12-14, volume above 100,000) ──
// An insert-only run can only create records, so the list of the records it created is a complete restore point
// for that object, whatever the object holds in the target. It is taken where the Id image cannot be: the target
// object holds more rows than sftkUndoRowCap('insert'). The engine keeps the list (background.js,
// sftkRunCreatedWant), up to the same number of records; a roll back reads and deletes exactly those.
// What it does NOT know: a record whose write Salesforce never confirmed (a Bulk upload that failed) is not on the
// list, so a roll back leaves it in the target — said when the list is saved.
function sftkUndoCreatedOnly(mode, count) {
  return mode === 'insert' && Number(count) > sftkUndoRowCap('insert');
}

// ── A RESTORE POINT OF ONLY WHAT THE RUN TOUCHES (2026-12-17, owner: "let's bring them all to 1.1") ──
// An object that holds more rows than a restore point reads cannot be imaged whole. A run that knows beforehand
// which of its records it updates, relinks or deletes (touch = their target Ids) gets an image of exactly those,
// and the list of the records it creates, as above. A roll back then reads, restores and deletes only those.
// PURE. count = the rows the object holds · touch = the target Ids the run is set to change, null = not known.
function sftkUndoTargeted(count, touch) {
  return Number(count) > sftkUndoMaxRows() && Array.isArray(touch) && touch.length <= sftkUndoMaxRows();
}
// PURE. The Ids a roll back reads of an object whose restore point is a list (o.createdOnly): the records the run
// created and, for a targeted image, the records it was set to change.
function sftkUndoListIds(o) {
  const ok = id => /^[a-zA-Z0-9]{15,18}$/.test(String(id));
  const out = new Set();
  for (const id of ((o && o.createdIds) || [])) if (ok(id)) out.add(String(id));
  if (o && o.targeted) for (const r of (o.rows || [])) if (r && ok(r.Id)) out.add(String(r.Id));
  return [...out];
}

// PURE. What the engine's list makes of such an object once the run is over.
// got = result.createdIds[objType] = { ids, total } · sum = the run's summary of the object
// → { ok: true, ids, unconfirmed } | { ok: false, why }
function sftkUndoCreatedVerdict(got, sum) {
  const N = n => Number(n || 0).toLocaleString('en-US');
  if (!got || !Array.isArray(got.ids) || typeof got.total !== 'number') return { ok: false, why: 'the run ended without handing over the list of the records it created' };
  if (got.total > got.ids.length) return { ok: false, why: `the run created ${N(got.total)} records, more than the ${N(got.ids.length)} a restore point lists` };
  const unconfirmed = (Number(sum && sum.unconfirmed) || 0) + (Number(sum && sum.notProcessed) || 0);
  return { ok: true, ids: got.ids, unconfirmed };
}

// What reading an image costs, stated BEFORE it is read: one COUNT() plus one
// page per 2,000 rows (Salesforce's default page; wide rows page smaller, so ≈).
function sftkUndoReadQuote(count) {
  const n = Number(count) > 0 ? Number(count) : 0;
  return { rows: n, calls: 1 + Math.ceil(n / 2000) };
}

// The small stub that rides on the History entry. The evidence itself is far
// too big for chrome.storage and lives in IndexedDB under evidenceId.
// legs: [{ orgUrl, objects: { objType: {…} }, skipped: { objType: why } }]
function sftkUndoEntryFor(evidenceId, legs, scope, capturedAt) {
  const objects = []; const skipped = {};
  for (const leg of (legs || [])) {
    for (const o of Object.keys((leg && leg.objects) || {})) if (!objects.includes(o)) objects.push(o);
    for (const [o, why] of Object.entries((leg && leg.skipped) || {})) skipped[o] = why;
  }
  const status = objects.length ? (Object.keys(skipped).length ? 'partial' : 'ready') : 'none';
  return { evidenceId: evidenceId || null, scope: scope || 'run', status, objects, skipped, capturedAt: capturedAt || null };
}

// What the History card shows for a run — ONE place, so the button can never
// silently vanish: a run without a restore point SAYS so, and why.
// PURE. Did this run write anything, by its own summary? true / false / null
// (cannot tell: no summary, an object that errored out mid-way, a write
// Salesforce never answered, or an entry without counts). Only a definite
// false may hide the rollback — unknown is not "nothing".
function sftkUndoRunWrote(run) {
  const sum = run && run.summary;
  const entries = sum && typeof sum === 'object' ? Object.entries(sum) : [];
  if (!entries.length) return null;
  const WROTE = ['created', 'inserted', 'updated', 'deleted', 'pulled', 'updatedSource',
    'overwritten', 'connected', 'relinked', 'upsertCreated', 'upsertUpdated'];
  const FAILED = ['failed', 'insertedFailed', 'updatedFailed', 'deletedFailed', 'pulledFailed',
    'updatedSourceFailed', 'connectFailed', 'relinkFailed'];
  let any = false;
  for (const [, s] of entries) {
    if (!s || typeof s !== 'object') return null;
    if (s.skipped) continue;
    if (s.error || s.notProcessed || s.unconfirmed) return null;
    if (!WROTE.some(k => k in s) && !FAILED.some(k => k in s)) return null;
    if (WROTE.some(k => Number(s[k]) > 0)) any = true;
  }
  return any;
}

function sftkUndoCardState(run) {
  const u = run && run.undo;
  if (!u) {
    // A run that wrote data but carries no stub (made before restore points
    // existed, or by a path that takes none) still SAYS so — the contract
    // is that the button never silently vanishes on a data run.
    const writes = !!(run && run.summary && Object.keys(run.summary).length
      && (run.kind === undefined || run.kind === 'reconcile'));
    return writes
      ? { show: true, disabled: true, label: '📸 no restore point',
          title: 'This run took no restore point — it was made before restore points existed, or by a path that does not take one (Org Seeder).' }
      : { show: false };
  }
  const seq = u.scope === 'sequence';
  const what = seq ? 'sequence' : 'run';
  if (u.rolledBackAt) {
    return { show: true, disabled: true, label: '↩ Rolled back',
      title: `Rolled back and verified on ${u.rolledBackAt}${seq ? ' — the whole sequence' : ''}. The rollback has its own entry in History.` };
  }
  if (u.status === 'expired') {
    return { show: true, disabled: true, label: '📸 restore point expired',
      title: 'Only the newest 10 runs keep a restore point on this PC; this one was dropped, or cached org data was cleared.' };
  }
  const why = Object.entries(u.skipped || {}).map(([o, w]) => `${o}: ${w}`).join(' · ');
  if (u.status === 'none') {
    return { show: true, disabled: true, label: '📸 no restore point',
      title: why ? `No restore point was taken before this ${what} — ${why}` : `No restore point was taken before this ${what}.` };
  }
  // A run Salesforce confirmed wrote NOTHING (every record failed, no write
  // left unanswered) has nothing to undo — say so instead of offering a
  // rollback (user 2026-09-15: "it suggested rollback when nothing was
  // written"). Any error, unconfirmed write or missing count keeps the button.
  if (sftkUndoRunWrote(run) === false) {
    return { show: true, disabled: true, label: '↩ Nothing to roll back',
      title: `Salesforce confirmed that this ${what} wrote nothing — every record failed — so there is nothing to undo. The restore point is kept.` };
  }
  const objs = (u.objects || []).join(', ');
  // The label keeps the short status word; the title carries the full last
  // attempt, including how many records it left in place (2026-11-14).
  const lastFull = u.lastRollbackStatus ? String(u.lastRollbackStatus) : '';
  const again = lastFull ? ` again (last attempt: ${lastFull.split(' — ')[0]})` : '';
  const lastLine = lastFull ? ` Last rollback attempt: ${lastFull}${u.lastRollbackAt ? ` on ${u.lastRollbackAt}` : ''}.` : '';
  const base = `Compares ${objs} in the target against the restore point taken before this ${what}, then deletes what the ${what} created and restores what it overwrote. You review the exact counts, and the automation that could reject them, before anything is written.`;
  if (u.status === 'partial') {
    return { show: true, disabled: false, label: `↩ Roll back${again} (${objs} only)`, title: `${base} NOT covered — ${why}${lastLine}` };
  }
  return { show: true, disabled: false, label: `↩ Roll back${seq ? ' sequence' : ''}${again}`, title: `${base}${lastLine}` };
}

// Leave other people's LATER work alone. A record created or edited after the
// run ended is not the run's doing; deleting or reverting it would undo
// someone else's work in the name of a rollback. runEndedAt is this PC's
// clock at the moment the run finished — a minute of tolerance covers skew.
// Returns { created:[id], createdLater, changed:[…], changedLater, filtered }
function sftkUndoScopeByTime(diff, afterRows, runEndedAt) {
  const end = runEndedAt ? Date.parse(runEndedAt) : NaN;
  const byId = {};
  for (const r of (afterRows || [])) if (r && r.Id) byId[r.Id] = r;
  // createdLaterIds / changedLaterIds: the "left alone" records BY NAME on the
  // rollback page (campaign 4 phase 7) — the counts stay for every older reader.
  const out = { created: [], createdLater: 0, changed: [], changedLater: 0, filtered: Number.isFinite(end), createdLaterIds: [], changedLaterIds: [] };
  for (const id of ((diff && diff.created) || [])) {
    const t = Date.parse((byId[id] && byId[id].CreatedDate) || '');
    if (out.filtered && Number.isFinite(t) && t > end + 60000) { out.createdLater++; out.createdLaterIds.push(id); } else out.created.push(id);
  }
  for (const c of ((diff && diff.changed) || [])) {
    const t = Date.parse((byId[c.id] && byId[c.id].LastModifiedDate) || '');
    if (out.filtered && Number.isFinite(t) && t > end + 60000) { out.changedLater++; out.changedLaterIds.push(c.id); } else out.changed.push(c);
  }
  return out;
}

// Per-object rollback results → the History summary shape the card already
// renders (deleted / updated / *Failed), plus what still differs after the
// verification re-read. `remaining` null = the verification read failed.
function sftkUndoResultSummary(results) {
  const out = {};
  for (const [obj, r] of Object.entries(results || {})) {
    out[obj] = {
      deleted: r.deleted || 0, deletedFailed: r.deleteFailed || 0,
      updated: r.restored || 0, updatedFailed: r.restoreFailed || 0,
      remaining: r.remaining === undefined ? null : r.remaining,
      leftAlone: r.leftAlone || 0,
      // Records the RUN deleted that are still gone — a rollback cannot
      // re-create identity; said on the card, never folded into "verified".
      stillGone: r.stillGone || 0, goneHard: !!r.goneHard,
      unconfirmed: r.unconfirmed || 0,
      // The org this entry was written in — a two-leg rollback (target + source)
      // must link its failed records into the RIGHT org.
      ...(r.orgUrl ? { orgUrl: r.orgUrl } : {}),
      ...(r.failedRecords && r.failedRecords.length ? { failedRecords: r.failedRecords.slice(0, 200) } : {}),
      // WHO: every record deleted / restored, by name (campaign 4 phase 7 —
      // user 2026-10-02: "there's no info on the operation, who got deleted").
      // Capped per object so a History entry stays a History entry; said when capped.
      ...(r.deletedRecords && r.deletedRecords.length ? { deletedRecords: r.deletedRecords.slice(0, 5000) } : {}),
      ...(r.restoredRecords && r.restoredRecords.length ? { restoredRecords: r.restoredRecords.slice(0, 5000) } : {}),
      // records edited after the run whose untouched fields went back (2026-12-11)
      ...(r.partRestored ? { partRestored: r.partRestored } : {}),
      ...(((r.deletedRecords || []).length > 5000 || (r.restoredRecords || []).length > 5000) ? { recordsCapped: 5000 } : {}),
    };
  }
  return out;
}

// ── A rollback's report, when its records were not kept by name ─────────────
// A rollback deletes to the Recycle Bin, where a record stays for 15 days, so
// "which records did it delete" can be read again from the org: the object's
// deleted records inside the rollback's own time window. The times on a
// History entry are this PC's clock; the org's are Salesforce's — hence a
// tolerance on both sides, said on the page.
// PURE. Returns { soql, from, to, tolMin } or null (no usable times, or a name
// that is not an API name — nothing is ever built from free text).
function sftkUndoBinQuery(objType, startedAt, completedAt, nameField, tolMs) {
  const api = /^[A-Za-z][A-Za-z0-9_]*$/;
  if (!api.test(String(objType || ''))) return null;
  const a = Date.parse(startedAt || ''), b = Date.parse(completedAt || '');
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  const tol = (tolMs != null && Number(tolMs) >= 0) ? Number(tolMs) : 120000;
  const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const from = iso(a - tol), to = iso(b + tol);
  const nf = (api.test(String(nameField || '')) && nameField !== 'Id') ? String(nameField) : '';
  return {
    soql: `SELECT Id${nf ? `, ${nf}` : ''} FROM ${objType} WHERE IsDeleted = true AND SystemModstamp >= ${from} AND SystemModstamp <= ${to} ORDER BY SystemModstamp, Id`,
    from, to, tolMin: Math.round(tol / 60000),
  };
}
// Whole days since a rollback ran (null when the time is unreadable). PURE.
function sftkUndoBinAge(whenIso, nowMs) {
  const t = Date.parse(whenIso || '');
  if (!Number.isFinite(t) || !Number.isFinite(Number(nowMs))) return null;
  return Math.max(0, Math.floor((Number(nowMs) - t) / 86400000));
}
// How the Recycle Bin read compares with what the rollback counted. The count
// on the History entry is Salesforce's per-record answer at the time and stays
// the truth; the list is what the org can still name today. PURE.
function sftkUndoBinVerdict(found, counted, capped) {
  const f = Number(found) || 0, c = Number(counted) || 0;
  const N = v => Number(v).toLocaleString('en-US');
  if (capped) return { kind: 'capped', text: `The read stopped at ${N(f)} records; the rollback counted ${N(c)}.` };
  if (f === c) return { kind: 'match', text: `${N(f)} found — the same number the rollback counted.` };
  if (f < c) return { kind: 'fewer', text: `${N(f)} found; the rollback counted ${N(c)}. The other ${c - f === 1 ? 'one is' : `${N(c - f)} are`} no longer in the Recycle Bin (it keeps a record for 15 days and has a size limit), so ${c - f === 1 ? 'it' : 'they'} cannot be named. Open the run in History to see what it wrote.` };
  return { kind: 'more', text: `${N(f)} found; the rollback counted ${N(c)}. ${f - c === 1 ? 'One of these was' : `${N(f - c)} of these were`} deleted by something else in the same minutes — this list cannot tell which. Check the Deleted By column in the org's Recycle Bin before you restore any.` };
}

// A record's name for a human: Name, else the person parts, else the usual
// title fields, else the Id. PURE.
function sftkUndoRowLabel(row) {
  if (!row) return '';
  const s = v => (v == null ? '' : String(v)).trim();
  if (s(row.Name)) return s(row.Name);
  const person = [s(row.FirstName), s(row.LastName)].filter(Boolean).join(' ');
  if (person) return person;
  for (const f of ['Subject', 'Title', 'CaseNumber', 'OrderNumber', 'ContractNumber', 'Label', 'DeveloperName', 'MasterLabel']) if (s(row[f])) return s(row[f]);
  // a comment / note / body: its first words
  for (const f of ['CommentBody', 'Body', 'Description']) { const t = s(row[f]).replace(/\s+/g, ' '); if (t) return t.length > 60 ? `${t.slice(0, 57)}…` : t; }
  return s(row.Id);
}

// Status of a rollback run — 'success' only when nothing was refused AND the
// verification read of every object found nothing left. An unverified object
// can never be part of a success.
function sftkUndoRunStatus(results) {
  let ok = 0, failed = 0, left = 0, unverified = 0;
  for (const r of Object.values(results || {})) {
    ok += (r.deleted || 0) + (r.restored || 0);
    failed += (r.deleteFailed || 0) + (r.restoreFailed || 0);
    if (r.remaining == null) unverified++; else left += r.remaining;
  }
  if (failed === 0 && left === 0 && unverified === 0) return 'success';
  return ok > 0 ? 'partial' : 'failed';
}

// The one line a user reads after the rollback of one object. `leftAlone`
// is what the rollback deliberately did not touch (created or edited after
// the run, parents of later records) — those may still hold the run's values,
// so "verified" is scoped to what was acted on, never wider.
// `stillGone` is what the RUN deleted and this rollback could not bring back.
function sftkUndoVerifyLine(objType, remaining, leftAlone, stillGone, goneHard) {
  if (remaining == null) return `${objType}: could not re-read the object to verify — treat this rollback as UNVERIFIED.`;
  if (remaining === 0 && (leftAlone > 0 || stillGone > 0)) {
    let line = `${objType}: verified — nothing the rollback acted on remains.`;
    if (leftAlone > 0) line += ` ${leftAlone} record(s) were deliberately left alone (created or edited after the run, or parents of later records) and may still hold the run’s values.`;
    if (stillGone > 0) line += ` ${stillGone} record(s) from the restore point are still gone — ${goneHard ? 'hard-deleted by the run, permanently' : 'deleted by the run; restore them from the Recycle Bin within 15 days'}.`;
    return line;
  }
  if (remaining === 0) return `${objType}: verified — nothing from the run remains.`;
  return `${objType}: ⚠ ${remaining} record(s) still differ from the restore point — see the errors above; run the rollback again after fixing them.`;
}

// Writable fields the image cannot hold: a base64 body reads back as a URL,
// a classic encrypted field reads back masked. They are NAMED so a rollback
// can say "not restored" instead of implying it covered them.
function sftkUndoFieldsNotCovered(describe) {
  return ((describe && describe.fields) || [])
    .filter(f => f && f.updateable && !f.calculated && /^(base64|encryptedstring)$/.test(String(f.type || '')))
    .map(f => ({ name: f.name, type: f.type }));
}

// Child relationships that a delete of this object CASCADES into — the ones
// a rollback has to look under before deleting a parent. System shadows
// (feeds, history, shares, subscriptions…) are skipped: they exist only for
// their parent and hold no one's independent work.
function sftkUndoCascadeChildren(describe) {
  // History2 = the Lightning case/lead history objects (CaseHistory2) — system
  // rows like the rest; live rollback 2026-10-02 kept all 4 Cases because this
  // one could not be filtered by CreatedDate, and then Salesforce refused to
  // delete their Accounts and Contacts.
  const skip = /(Feed|History|History2|Share|Tag|ChangeEvent)$|^(EntitySubscription|TopicAssignment|ContentDocumentLink|FlowRecordRelation|RecordAction|CollaborationGroupRecord|Vote|ProcessInstance|ProcessInstanceHistory|DuplicateRecordItem|UserRecordAccess|EmailStatus|AttachedContentDocument|CombinedAttachment|OpenActivity|ActivityHistory|NoteAndAttachment|LookedUpFromActivity|OutgoingEmail|ProcessException|RecentlyViewed)$/;
  const out = []; const seen = new Set();
  for (const r of ((describe && describe.childRelationships) || [])) {
    if (!r || !r.cascadeDelete || !r.childSObject || !r.field) continue;
    if (skip.test(r.childSObject)) continue;
    const k = `${r.childSObject}.${r.field}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ childSObject: r.childSObject, field: r.field });
  }
  return out;
}

// A SOQL datetime literal from an ISO timestamp: YYYY-MM-DDThh:mm:ssZ.
function sftkUndoSoqlDateTime(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// After the rollback: what still differs among the records it ACTED ON
// (remaining) versus what it deliberately did not touch (leftAlone). A
// restored record carries a fresh LastModifiedDate, so the "edited after the
// run" filter would hide every restore the org rejected — the acted set is
// judged on identity alone.
function sftkUndoVerifyCounts(diff, actedIds) {
  const acted = actedIds instanceof Set ? actedIds : new Set(actedIds || []);
  let remaining = 0, leftAlone = 0;
  for (const id of ((diff && diff.created) || [])) { if (acted.has(id)) remaining++; else leftAlone++; }
  for (const c of ((diff && diff.changed) || [])) { if (c && acted.has(c.id)) remaining++; else leftAlone++; }
  return { remaining, leftAlone };
}

// How much of the rollback PLAN one execution covered (2026-11-14). The plan
// page lets the user untick records, whole objects and the Kept parents; a
// verified rollback of 3 of 200 records is verified only for those 3. The run
// may be marked "Rolled back" (which closes its only rollback button) only
// when nothing of the plan was left in place — otherwise the run's inserts
// and overwrites still sit in the org with no way back from the toolkit.
// `plan` items: { refused, scoped: { created: [id], changed: [{id}] }, keptIds }
// `work`  items: { item, created: [id], changed: [{id}] } (what was acted on)
// Kept ids count as left in place unless "delete anyway" picked them: the
// run's records are still there, whatever the reason. Refused items are not
// counted here — a refusal already keeps the status below 'success'.
function sftkUndoPickCoverage(plan, work) {
  const actedBy = new Map();
  for (const w of (work || [])) {
    if (!w || !w.item) continue;
    actedBy.set(w.item, new Set([...(w.created || []), ...((w.changed || []).map(c => c && c.id))]));
  }
  // 2026-11-15: kept ids come in two kinds and the page treats them
  // differently. Parents kept because a child object could not be READ
  // (item.cascadeUnknown) carry a "delete anyway" tick box; parents kept
  // because someone added records under them after the run have NO tick box —
  // the only way to roll them back is to remove those records first. Both
  // stay "left in place" (the run's records are still in the org), but they
  // are counted apart so every message can say what is true for each.
  let planned = 0, acted = 0, kept = 0, keptForChildren = 0;
  for (const it of (plan || [])) {
    if (!it || it.refused) continue;
    const did = actedBy.get(it) || new Set();
    const ids = [...((it.scoped && it.scoped.created) || []), ...(((it.scoped && it.scoped.changed) || []).map(c => c && c.id))];
    const keptIds = it.keptIds || [];
    const forceable = !!(it.cascadeUnknown && it.cascadeUnknown.length);
    planned += ids.length + keptIds.length;
    for (const id of ids) if (did.has(id)) acted++;
    for (const id of keptIds) { if (did.has(id)) acted++; else { kept++; if (!forceable) keptForChildren++; } }
  }
  const left = planned - acted;
  return { planned, acted, left, kept, keptForChildren, complete: left === 0 };
}

// PURE. The sentence that says what a rollback left in place and what the
// user can do about each part (2026-11-15). The old single line promised
// "Roll back stays available for the rest" for every kept record, which is
// untrue for parents kept for records added under them: they have no tick
// box, so a second attempt offers nothing until those records are removed.
// Returns '' when nothing was left.
function sftkUndoLeftText(coverage) {
  const c = coverage || {};
  const left = Number(c.left) || 0;
  if (!left) return '';
  const n = v => Number(v || 0).toLocaleString('en-US');
  const keptAll = Math.min(Number(c.kept) || 0, left);
  const forChildren = Math.min(Number(c.keptForChildren) || 0, keptAll);
  const forceable = keptAll - forChildren;
  const unpicked = left - keptAll;
  const parts = [];
  if (unpicked) parts.push(`${n(unpicked)} not picked — ↩ Roll back stays available in History for them`);
  if (forceable) parts.push(`${n(forceable)} kept because what hangs under them could not be checked — roll back again and tick "delete anyway" under 🛡 Kept to include them`);
  if (forChildren) parts.push(`${n(forChildren)} kept because records were added under them after the run — a rollback offers them again only once those records are removed`);
  return `${n(left)} of ${n(c.planned)} record(s) in the plan still hold the run's changes: ${parts.join('; ')}.`;
}

// PURE. The plan-page line for a plan that has nothing to tick but still
// holds Kept parents (2026-11-15). The page used to say "Nothing to roll back
// — every object that was read matches the restore point", which is false
// while records the run created are still in the org, and contradicted the
// History card's "Roll back again". Returns '' when no item keeps anything.
function sftkUndoKeptOnlyText(plan) {
  const parts = []; let total = 0;
  for (const it of (plan || [])) {
    if (!it || it.refused) continue;
    const k = (it.keptIds || []).length;
    if (!k) continue;
    total += k;
    const under = (it.cascadeNotes || []).join(', ');
    parts.push(`${k.toLocaleString('en-US')} ${it.objType || 'record(s)'}${under ? ` (under them: ${under})` : ''}`);
  }
  if (!total) return '';
  return `${total.toLocaleString('en-US')} record(s) the run created are still in the org and are kept, because records were added under them after the run and would be deleted with them: ${parts.join('; ')}. Remove those records in the org and open the rollback again to delete the kept ones. Nothing is written.`;
}

// ── A record edited after the run, field by field (2026-12-11) ─────────────
// Owner 2026-11-25: "If someone changed records before you undo, what will
// occur? Can we do a diff on their changes, roll them back, and resume the
// operation. And how this feature will work in mass".
// Until now such a record was Left alone, whole. The restore point knows each
// field BEFORE the run, the re-read knows it NOW, and the run's own History
// entry keeps what the run WROTE (sftkFieldChanges: before/after per field of
// every updated record). Three values per field are enough to decide:
//   now = what the run wrote   → nobody touched it since → it can go back
//   now ≠ what the run wrote   → edited since            → it stays
// Never the default: the user ticks the record on the Left alone tab.
// In mass: no call per record. `now` is the one whole-object read the plan
// already made (2,000 rows a page), `wrote` is one stored list per run, and
// the comparison runs in memory — so it reaches as far as a restore point
// does, sftkUndoMaxRows() records per object.

// Two values are the same value. Text compare, as sftkUndoDiff; plus the two
// spellings Salesforce has for one moment (…Z in a payload, …+0000 read back)
// and a number against its text. PURE.
function sftkUndoSameValue(a, b) {
  const x = a == null ? '' : String(a), y = b == null ? '' : String(b);
  if (x === y) return true;
  const dt = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:?\d\d)$/;
  if (dt.test(x) && dt.test(y)) {
    const t = s => Date.parse(s.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    return t(x) === t(y);
  }
  if ((typeof a === 'number' || typeof b === 'number') && x.trim() !== '' && y.trim() !== '') return Number(x) === Number(y);
  return false;
}

// The decision for ONE record. PURE.
//   before:   the record in the restore point · now: the record as re-read
//             (null = it is no longer in the org)
//   written:  { field: value the run wrote } from the run's History entry, or
//             null when the entry holds no values for this record
//   editable: the field names the user can write NOW (Set / array), or null
//             when that is unknown (then Salesforce's own answer decides)
// → { state, fields: [{ field, before, wrote, now, verdict }], restore: [name],
//     kept: [{ field, verdict }] }
//   state:   'gone' (deleted since — nothing to write) · 'same' (nothing
//            differs from the restore point) · 'unknown' (no written values:
//            an edit cannot be told from the run's write) · 'fields'
//   verdict: 'restore' · 'edited' · 'notRun' (differs, but the run has no
//            write recorded for it) · 'locked' (untouched, but not editable
//            now) · 'derived' (a Person Account's Name follows its parts) ·
//            'unknown'
function sftkUndoFieldVerdicts(before, now, written, editable) {
  const out = { state: 'fields', fields: [], restore: [], kept: [] };
  if (!now) { out.state = 'gone'; return out; }
  if (!before) { out.state = 'unknown'; return out; }
  const can = editable == null ? null : (editable instanceof Set ? editable : new Set(editable));
  const person = before.IsPersonAccount === true;
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  for (const f of Object.keys(before)) {
    if (f === 'Id' || f === 'attributes' || f === 'IsPersonAccount') continue;
    if (now[f] === undefined) continue;                       // not read now: no evidence either way
    const was = before[f] == null ? '' : String(before[f]);
    const is = now[f] == null ? '' : String(now[f]);
    if (was === is) continue;                                 // the same rule as sftkUndoDiff
    const row = { field: f, before: before[f] == null ? null : before[f], wrote: undefined, now: now[f] == null ? null : now[f], verdict: 'unknown' };
    if (written) {
      if (!has(written, f)) row.verdict = 'notRun';
      else {
        row.wrote = written[f] == null ? null : written[f];
        if (!sftkUndoSameValue(now[f], written[f])) row.verdict = 'edited';
        else if (person && f === 'Name') row.verdict = 'derived';
        else if (can && !can.has(f)) row.verdict = 'locked';
        else row.verdict = 'restore';
      }
    }
    out.fields.push(row);
    if (row.verdict === 'restore') out.restore.push(f); else out.kept.push({ field: f, verdict: row.verdict });
  }
  if (!out.fields.length) out.state = 'same';
  else if (!written) out.state = 'unknown';
  return out;
}

// What a verdict means, and what to do about the ones that keep a field. PURE.
function sftkUndoVerdictText(verdict) {
  switch (verdict) {
    case 'restore': return 'still the value the run wrote: goes back to its value before the run';
    case 'edited':  return 'no longer the value the run wrote (edited since the run, by a person or by automation): stays as it is now. To take it back too, set it by hand in the org';
    case 'notRun':  return 'History lists no write of the run to this field: stays as it is now. If the run did change it (a lookup the run relinked is not listed field by field), set it by hand in the org';
    case 'locked':  return 'still the value the run wrote, but you cannot edit this field now: stays. Ask an admin for edit access to the field, then open the rollback again';
    case 'derived': return 'a person account\'s name is made of its parts: it follows FirstName and LastName';
    default:        return 'History holds no written value for it, so an edit cannot be told from the run\'s write: stays as it is now';
  }
}
// The few words of a verdict, for a list. PURE.
function sftkUndoVerdictShort(verdict) {
  return ({ restore: 'goes back', edited: 'edited since', notRun: 'not written by the run', locked: 'not editable for you now',
    derived: 'follows its parts' })[verdict] || 'no written value kept';
}

// What the run wrote, by object, record and field — from the flat before/after
// lines of the run's History entries (histFieldChanges / sftkFcLoad). Lines
// are taken in order, so a later step of a sequence wins over an earlier one.
// PURE. → { objType: { recordId: { field: value written } } }
function sftkUndoWrittenIndex(lines) {
  const out = {};
  for (const l of (lines || [])) {
    if (!l || !l.object || !l.id || !l.field) continue;
    const o = out[l.object] || (out[l.object] = {});
    (o[l.id] || (o[l.id] = {}))[l.field] = l.after == null ? null : l.after;
  }
  return out;
}

// The Left alone records of one object, decided in one pass over what is
// already in memory. PURE.
//   ids: the records edited after the run · beforeById: the restore point ·
//   nowById: the re-read (a Map or an object) · writtenById: one object's
//   part of sftkUndoWrittenIndex, or null
// → { rows: [{ id, state, restore, kept, fields }], eligible (records with at
//     least one field that can go back), restoreFields, keptFields, unknown
//     (records with no written values), none (records whose every changed
//     field stays), notRun }
//   complete: the written list is the run's WHOLE list (sftkUndoWrittenComplete).
//   Then a record that is not on it is one the run did not change — state
//   'notRun', counted apart — and not one that "cannot be judged": in a busy
//   org most records edited after a run are records the run never touched.
function sftkUndoPartPlan(ids, beforeById, nowById, writtenById, editable, complete) {
  const out = { rows: [], eligible: 0, restoreFields: 0, keptFields: 0, unknown: 0, none: 0, notRun: 0 };
  const nowOf = id => (nowById && typeof nowById.get === 'function') ? nowById.get(id) : (nowById || {})[id];
  const can = editable == null ? null : (editable instanceof Set ? editable : new Set(editable));
  for (const id of (ids || [])) {
    const w = (writtenById && writtenById[id]) || null;
    const v = sftkUndoFieldVerdicts((beforeById || {})[id] || null, nowOf(id) || null, w || (complete ? {} : null), can);
    const state = (!w && complete && v.state === 'fields') ? 'notRun' : v.state;
    out.rows.push({ id, state, restore: v.restore, kept: v.kept, fields: v.fields });
    if (state === 'unknown') { out.unknown++; continue; }
    if (state === 'notRun') { out.notRun++; continue; }
    if (v.restore.length) { out.eligible++; out.restoreFields += v.restore.length; out.keptFields += v.kept.length; }
    else out.none++;
  }
  return out;
}

// Is what History holds the run's WHOLE list of changed fields? PURE.
//   runs: the History entries of the run (every step of a sequence)
//   full: sftkFcLoad's answer — { runId: [lines] } for the entries whose full
//         list is stored
// True only when every entry either has its full list, or reports no updated
// record at all (nothing to list) and no list that failed to save. A
// counts-only run, a run from before values were kept, or a run whose list
// could not be saved reports updates without a list → false → a record that
// is not on the list stays "cannot be judged".
function sftkUndoWrittenComplete(runs, full) {
  const list = (runs || []).filter(Boolean);
  if (!list.length) return false;
  for (const h of list) {
    if (full && Array.isArray(full[h.id])) continue;
    if (h.fieldChangesNotStored) return false;
    let updated = 0;
    for (const s of Object.values(h.summary || {})) {
      if (s && typeof s === 'object') updated += (Number(s.updated) || 0) + (Number(s.updatedSource) || 0) + (Number(s.overwritten) || 0);
    }
    if (updated) return false;
  }
  return true;
}

// The picked Left alone records as `changed` items for the restore: only the
// fields that can go back are named, so sftkUndoRestorePayload writes only
// those. PURE.
function sftkUndoPartChanged(rows, picked, beforeById) {
  const want = picked instanceof Set ? picked : new Set(picked || []);
  const out = [];
  for (const r of (rows || [])) {
    if (!r || !want.has(r.id) || !(r.restore || []).length) continue;
    const before = (beforeById || {})[r.id];
    if (!before) continue;
    out.push({ id: r.id, before, fields: r.restore.slice(), kept: (r.kept || []).slice(), partial: true });
  }
  return out;
}

// After the restore: a record restored in part is verified on the fields that
// were written, never on the ones kept (they differ from the restore point on
// purpose). `diff` is sftkUndoDiff of the verification re-read. PURE.
// → { done, failed, stillDiffer } — stillDiffer: how many of them the diff
//   still lists (kept fields or a refusal), so the caller can keep them out of
//   the "left alone" count.
function sftkUndoPartVerify(diff, part) {
  const byId = new Map(((diff && diff.changed) || []).map(c => [c.id, c]));
  const gone = new Set((diff && diff.deleted) || []);
  const out = { done: 0, failed: 0, stillDiffer: 0 };
  for (const p of (part || [])) {
    if (!p || !p.id) continue;
    const c = byId.get(p.id);
    if (c) out.stillDiffer++;
    const left = c ? (p.fields || []).filter(f => (c.fields || []).includes(f)) : [];
    if (left.length || gone.has(p.id)) out.failed++; else out.done++;
  }
  return out;
}

// The words for a count of records to restore in part — the plan page, the
// confirmation and the log say the same thing. PURE.
function sftkUndoPartText(records, restoreFields, keptFields) {
  const n = v => Number(v || 0).toLocaleString('en-US');
  return `${n(records)} edited record(s) in part: ${n(restoreFields)} field(s) nobody touched go back, ${n(keptFields)} field(s) changed since stay as they are`;
}

if (typeof globalThis !== 'undefined') {
  globalThis.sftkUndoSameValue         = sftkUndoSameValue;
  globalThis.sftkUndoFieldVerdicts     = sftkUndoFieldVerdicts;
  globalThis.sftkUndoVerdictText       = sftkUndoVerdictText;
  globalThis.sftkUndoVerdictShort      = sftkUndoVerdictShort;
  globalThis.sftkUndoWrittenIndex      = sftkUndoWrittenIndex;
  globalThis.sftkUndoPartPlan          = sftkUndoPartPlan;
  globalThis.sftkUndoWrittenComplete   = sftkUndoWrittenComplete;
  globalThis.sftkUndoPartChanged       = sftkUndoPartChanged;
  globalThis.sftkUndoPartVerify        = sftkUndoPartVerify;
  globalThis.sftkUndoPartText          = sftkUndoPartText;
  globalThis.sftkUndoPickCoverage      = sftkUndoPickCoverage;
  globalThis.sftkUndoLeftText          = sftkUndoLeftText;
  globalThis.sftkUndoKeptOnlyText      = sftkUndoKeptOnlyText;
  globalThis.sftkUndoMaxRows           = sftkUndoMaxRows;
  globalThis.sftkUndoBinQuery          = sftkUndoBinQuery;
  globalThis.sftkUndoBinAge            = sftkUndoBinAge;
  globalThis.sftkUndoBinVerdict        = sftkUndoBinVerdict;
  globalThis.sftkUndoMaxRuns           = sftkUndoMaxRuns;
  globalThis.sftkUndoFields            = sftkUndoFields;
  globalThis.sftkUndoSnapshotSoql      = sftkUndoSnapshotSoql;
  globalThis.sftkUndoCapture           = sftkUndoCapture;
  globalThis.sftkUndoDiff              = sftkUndoDiff;
  globalThis.sftkUndoRestorePayload    = sftkUndoRestorePayload;
  globalThis.sftkUndoPlan              = sftkUndoPlan;
  globalThis.sftkUndoLimits            = sftkUndoLimits;
  globalThis.sftkUndoAutomationQueries = sftkUndoAutomationQueries;
  globalThis.sftkUndoFlowBlocks        = sftkUndoFlowBlocks;
  globalThis.sftkUndoAutomationSummary = sftkUndoAutomationSummary;
  globalThis.sftkUndoPrune             = sftkUndoPrune;
  globalThis.sftkUndoTreeObjects       = sftkUndoTreeObjects;
  globalThis.sftkUndoMergeObjects      = sftkUndoMergeObjects;
  globalThis.sftkUndoFieldsForMode     = sftkUndoFieldsForMode;
  globalThis.sftkUndoRowCap            = sftkUndoRowCap;
  globalThis.sftkUndoCreatedOnly       = sftkUndoCreatedOnly;
  globalThis.sftkUndoCreatedVerdict    = sftkUndoCreatedVerdict;
  globalThis.sftkUndoReadQuote         = sftkUndoReadQuote;
  globalThis.sftkUndoEntryFor          = sftkUndoEntryFor;
  globalThis.sftkUndoCardState         = sftkUndoCardState;
  globalThis.sftkUndoScopeByTime       = sftkUndoScopeByTime;
  globalThis.sftkUndoResultSummary     = sftkUndoResultSummary;
  globalThis.sftkUndoRunStatus         = sftkUndoRunStatus;
  globalThis.sftkUndoVerifyLine        = sftkUndoVerifyLine;
  globalThis.sftkUndoFieldsNotCovered  = sftkUndoFieldsNotCovered;
  globalThis.sftkUndoCascadeChildren   = sftkUndoCascadeChildren;
  globalThis.sftkUndoSoqlDateTime      = sftkUndoSoqlDateTime;
  globalThis.sftkUndoVerifyCounts      = sftkUndoVerifyCounts;
}
