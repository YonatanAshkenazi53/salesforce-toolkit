// ── Flow surgery — removing a field reference version by version ────────────
// (user 2026-09-13: "if a field is referenced in a flow in an inactive
// version, we need to suggest to remove the inactive version and ask the user
// if he wants to back it up first … if the field is used under an active flow
// version, we should offer to remove the current version, and create a new
// active version without the field ref and make sure its active … also delete
// flow interview dependencies").
//
// Salesforce holds the field-dependency lock PER FLOW VERSION, so a field
// cannot be deleted while ANY version — active, obsolete or draft — still
// mentions it. The plan below is the whole answer for one flow:
//   · active version references the field  → deploy a new version without
//     the reference, VERIFY it is active (nothing is deleted before that),
//     then delete the replaced version
//   · inactive versions reference the field → delete exactly those versions;
//     clean versions are history and stay
//   · paused flow interviews on a version to be deleted must go first —
//     Salesforce refuses to delete a version while they exist
// PURE: no DOM, no network. field-cleaner.js executes the plan.

// versions: [{ Id, VersionNumber, Status }] — every version of ONE flow
// referencingIds: the Ids among them whose metadata mentions the field
// opts.activeMode — what to do when the ACTIVE version references the field:
//   'replace' (default) deploy a new version without the reference, verify it
//             is active, then delete the replaced one — the flow keeps running
//   'delete'  switch the flow OFF, verify nothing is active, then delete the
//             active version too — the flow STOPS running (user 2026-09-21)
function sftkFlowSurgeryPlan(versions, referencingIds, opts) {
  const activeMode = (opts && opts.activeMode === 'delete') ? 'delete' : 'replace';
  const vs = (Array.isArray(versions) ? versions : [])
    .filter(v => v && v.Id)
    .map(v => ({ id: String(v.Id), num: Number(v.VersionNumber) || 0, status: String(v.Status || '') }))
    .sort((a, b) => b.num - a.num);
  const ref = new Set((Array.isArray(referencingIds) ? referencingIds : []).map(String));
  const active = vs.find(v => v.status === 'Active') || null;
  const activeRefs = !!(active && ref.has(active.id));
  const maxNum = vs.length ? vs[0].num : 0;
  const dropActive = activeRefs && activeMode === 'delete';
  // Salesforce saves a deployed flow OVER its newest version when that
  // version is a DRAFT (never activated), instead of creating a new one —
  // live 2026-10-04: v3 Active + v4 Draft, the deploy REPLACED v4 (the draft
  // record is gone, a new record carries the same number) and activated it;
  // with the newest version Obsolete it created v5. So a newer draft is not
  // deleted afterwards: its number IS the new version, and its own content is
  // lost — the plan says so.
  const newest = vs[0] || null;
  const overwrite = (activeRefs && !dropActive && newest && /draft/i.test(newest.status))
    ? { ...newest, refs: ref.has(newest.id) } : null;
  const isOver = v => !!overwrite && v.id === overwrite.id;
  const inactiveRefs = vs.filter(v => v.status !== 'Active' && ref.has(v.id) && !isOver(v));
  const cleanInactive = vs.filter(v => v.status !== 'Active' && !ref.has(v.id) && !isOver(v)).length;
  const expectNew = overwrite ? overwrite.num : maxNum + 1;
  const toDelete = [
    ...inactiveRefs.map(v => ({ ...v, why: 'inactive version that still references the field' })),
    ...(activeRefs ? [{ ...active, why: dropActive ? 'the active version — the flow is switched off first' : 'replaced by the new version' }] : []),
  ];
  const steps = [];
  if (dropActive) {
    steps.push({ kind: 'deactivate', from: active.num });
    steps.push({ kind: 'verify-inactive' });
  } else if (activeRefs) {
    steps.push({ kind: 'redeploy', from: active.num, expectNew, ...(overwrite ? { overwrites: overwrite.num } : {}) });
    steps.push({ kind: 'verify-active', expectNew });
  }
  if (toDelete.length) steps.push({ kind: 'delete-versions', versions: toDelete.map(v => v.id) });
  return {
    mode: dropActive ? 'active-delete' : (activeRefs ? 'active' : (inactiveRefs.length ? 'inactive-only' : 'none')),
    active, activeRefs, inactiveRefs, toDelete, cleanInactive, overwrite,
    expectNew: (activeRefs && !dropActive) ? expectNew : null,
    steps,
  };
}

// The sentences the confirm dialog shows — one per consequence, in the order
// things will happen. interviews: number of paused interviews on the versions
// to be deleted; interviewCheckError: why that could not be counted (or null).
// ── what is inside a flow: where the field is mentioned ────────────────────
// Text that names a field but cannot hold a Salesforce dependency: labels and
// descriptions. An admin who WRITES the field name into a description must not
// see that reported as a reference the platform locks on.

// PURE. Every string in the metadata that isRef() accepts, with its path.
function sftkFlowRefScan(metadata, isRef) {
  const SFTK_FLOW_TEXT_KEYS = new Set(['description', 'label', 'interviewLabel', 'defaultConnectorLabel', 'fullName', 'processType', 'status']);
  const hits = [];
  if (typeof isRef !== 'function') return hits;
  (function walk(v, path) {
    if (v == null) return;
    if (typeof v === 'string') { if (isRef(v)) hits.push({ path, value: v }); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, [...path, i])); return; }
    if (typeof v === 'object') for (const k of Object.keys(v)) { if (!SFTK_FLOW_TEXT_KEYS.has(k)) walk(v[k], [...path, k]); }
  })(metadata, []);
  return hits;
}

// PURE. Which element a path belongs to, and where inside it, in the words a
// person uses in Flow Builder.
function sftkFlowRefWhere(root, path) {
  const SFTK_FLOW_EL_NAMES = { start: 'Start (entry conditions)', decisions: 'Decision', assignments: 'Assignment',
    recordCreates: 'Create Records', recordUpdates: 'Update Records', recordLookups: 'Get Records', recordDeletes: 'Delete Records',
    screens: 'Screen', formulas: 'Formula', actionCalls: 'Action', subflows: 'Subflow', loops: 'Loop', variables: 'Variable',
    constants: 'Constant', textTemplates: 'Text Template', waits: 'Pause', collectionProcessors: 'Collection Filter/Sort',
    choices: 'Choice', dynamicChoiceSets: 'Choice Set', recordRollbacks: 'Roll Back Records', transforms: 'Transform' };
  const top = path[0];
  let el, rest;
  if (root && Array.isArray(root[top]) && typeof path[1] === 'number') { el = root[top][path[1]] || {}; rest = path.slice(2); }
  else { el = (root && root[top] && typeof root[top] === 'object') ? root[top] : {}; rest = path.slice(1); }
  const n = i => (typeof i === 'number' ? i + 1 : '?');
  let where = '';
  const k = rest[0];
  if (k === 'rules') { const r = (el.rules || [])[rest[1]] || {}; where = rest.length <= 2 ? `the whole outcome “${r.label || r.name || n(rest[1])}”` : `outcome “${r.label || r.name || n(rest[1])}” → condition ${n(rest[3])}`; }
  else if (k === 'conditions') where = `condition ${n(rest[1])}`;
  else if (k === 'filters') where = `filter condition ${n(rest[1])}`;
  else if (k === 'inputAssignments') where = `field value ${n(rest[1])}`;
  else if (k === 'outputAssignments') where = `output ${n(rest[1])}`;
  else if (k === 'assignmentItems') where = `assignment line ${n(rest[1])}`;
  else if (k === 'inputParameters') where = `input ${n(rest[1])}`;
  else if (k === 'queriedFields') where = 'queried field';
  else if (k === 'expression') where = 'its formula text';
  else if (k === 'text') where = 'its text';
  else if (k === 'fields') where = 'a screen component';
  else if (k === 'scheduledPaths') where = `scheduled path ${n(rest[1])}`;
  else if (k === 'collectionReference') where = 'the collection it loops over';
  else if (k === 'waitEvents') where = `pause event ${n(rest[1])}`;
  else where = rest.filter(x => typeof x === 'string').join(' → ') || 'itself';
  return { kind: SFTK_FLOW_EL_NAMES[top] || String(top), name: el.name || '', label: el.label || el.name || (top === 'start' ? 'Start' : ''), where, part: typeof k === 'string' ? k : '' };
}

// PURE. The names of the elements a run can reach from Start, following every connector. Used to say which
// elements stop running when an outcome is taken out of a decision (2026-11-10).
function sftkFlowReachable(metadata) {
  const m = metadata || {};
  const byName = new Map();
  for (const k of Object.keys(m)) if (Array.isArray(m[k])) for (const el of m[k]) if (el && typeof el === 'object' && typeof el.name === 'string' && el.name) byName.set(el.name, el);
  const targets = v => { const out = []; (function walk(x) { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) { x.forEach(walk); return; } if (typeof x.targetReference === 'string' && x.targetReference) out.push(x.targetReference); for (const k of Object.keys(x)) walk(x[k]); })(v); return out; };
  const seen = new Set();
  const queue = [...targets(m.start), ...(typeof m.startElementReference === 'string' && m.startElementReference ? [m.startElementReference] : [])];
  while (queue.length) {
    const n = queue.shift();
    if (seen.has(n) || !byName.has(n)) continue;
    seen.add(n);
    queue.push(...targets(byName.get(n)));
  }
  return seen;
}

// PURE. The preview of an automatic fix. `before` is the active version's
// metadata, `after` is what the REAL remover produced from a clone of it — so
// the preview cannot disagree with the run.
//   removed   what the fix takes out
//   remaining what still mentions the field afterwards (the remover leaves
//             Decisions and formulas alone on purpose) — these keep the lock
//   emptied   elements the fix leaves with nothing in a part that needs
//             something — Salesforce is likely to refuse the new version
// PURE. Can "Remove · flow keeps running" work on this flow, known from the two previews the fix itself makes
// (pv = the field taken out, pvO = the outcomes that rest on the field alone taken out as well; either may be null)?
// '' = it can, or nothing is known (the click still reads and explains). Otherwise the reason, as the row says it
// (owner 2026-12-20, on a flow whose only decision tests the field: the button was offered and refused on the click).
function sftkFlowKeepRefusal(pv, pvO) {
  if (!pv || pv.swap) return '';
  const emptied = pv.emptied || [];
  // the outcome as a whole can go: the dialog offers that way, whatever the plain way can or cannot take out
  // (review 2026-12-21: this was looked at only after the "nothing to take out" refusal, which hid a way that works)
  if (pvO && !pvO.empty && !(pvO.emptied || []).length) return '';
  if (!(pv.removed || []).length) {
    const rem = pv.remaining || [];
    const where = [...new Set(rem.map(e => `${e.kind || 'element'} "${e.label || e.name || '?'}"`))];
    return `the flow rests on the field in ${where.length ? `${where.slice(0, 3).join(', ')}${where.length > 3 ? ` and ${where.length - 3} more` : ''}` : 'its active version'}, and that cannot be taken out automatically (an outcome that tests the field alone, a filter, or a formula). Use Delete versions · flow off, pick a replacement field for Replace, or change the flow in Flow Builder and scan again`;
  }
  if (!emptied.length) return '';
  const names = emptied.slice(0, 3).map(e => `${e.kind} "${e.label || e.name || '?'}"`).join(', ');
  return `taking the field out leaves ${names} with nothing in it, and Salesforce refuses a version like that. Use Delete versions · flow off, pick a replacement field for Replace, or change the flow in Flow Builder and scan again`;
}

// PURE. Can "Replace" work on this flow, known from the real swap run on a copy (sw = what sftkFlowReplaceField
// answered)? '' = it can, or nothing is known. Otherwise the reason, as the row says it (owner 2026-12-21: fixed
// before the release, like Remove the day before).
function sftkFlowSwapRefusal(sw, to) {
  if (!sw || (sw.changed || []).length) return '';
  const left = (sw.skipped || []).length;
  return `nothing in the active version can be pointed at ${to} automatically`
    + (left ? `: the field is mentioned in ${left} place${left === 1 ? '' : 's'} where its object could not be worked out` : '')
    + '. Use one of the other buttons on this flow, or change it in Flow Builder';
}

function sftkFlowRefPreview(before, after, isRef) {
  const removedRaw = [], emptiedRaw = [], rewrittenRaw = [];
  const J = x => JSON.stringify(x);
  (function cmp(b, a, path) {
    if (Array.isArray(b)) {
      const aa = Array.isArray(a) ? a : [];
      const named = b.length > 0 && b.every(x => x && typeof x === 'object' && typeof x.name === 'string' && x.name);
      if (named) {
        const byName = new Map(aa.map(x => [x && x.name, x]));
        b.forEach((item, i) => { const m = byName.get(item.name); if (!m) removedRaw.push({ path: [...path, i], item }); else cmp(item, m, [...path, i]); });
      } else {
        const pool = aa.map(J);
        b.forEach((item, i) => { const at = pool.indexOf(J(item)); if (at >= 0) pool.splice(at, 1); else removedRaw.push({ path: [...path, i], item }); });
      }
      if (b.length && !aa.length && path.length > 1) emptiedRaw.push(path);
      return;
    }
    if (b && typeof b === 'object') {
      for (const k of Object.keys(b)) {
        if (a == null || !(k in a)) { if (b[k] != null) removedRaw.push({ path: [...path, k], item: b[k] }); }
        else cmp(b[k], a[k], [...path, k]);
      }
      return;
    }
    // a text the fix REWROTE (a Boolean formula that lost the field's conditions): shown as old → new
    if (typeof b === 'string' && typeof a === 'string' && b !== a) rewrittenRaw.push({ path, before: b, after: a });
  })(before || {}, after || {}, []);
  const what = it => {
    if (it == null) return '';
    if (typeof it !== 'object') return String(it);
    if (it.leftValueReference) { const rv = it.rightValue || {}; const r = rv.elementReference != null ? rv.elementReference : rv.stringValue != null ? `“${rv.stringValue}”` : rv.booleanValue != null ? String(rv.booleanValue) : rv.numberValue != null ? String(rv.numberValue) : ''; return `${it.leftValueReference} ${it.operator || ''} ${r}`.trim(); }
    if (it.assignToReference) return `${it.assignToReference} ${it.operator || '='} ${it.value ? (it.value.elementReference || it.value.stringValue || '') : ''}`.trim();
    if (it.field) return `${it.field}${it.value ? ` = ${it.value.elementReference || it.value.stringValue || ''}` : ''}`;
    if (it.objectFieldReference) return it.objectFieldReference;
    if (it.name) return it.label || it.name;
    return J(it).slice(0, 80);
  };
  const NEEDS_SOMETHING = new Set(['assignmentItems', 'inputAssignments', 'conditions']);
  return {
    removed: [...removedRaw.map(r => ({ ...sftkFlowRefWhere(before, r.path), what: what(r.item) })),
      ...rewrittenRaw.map(r => ({ ...sftkFlowRefWhere(before, r.path), what: `${r.before}  →  ${r.after}` }))],
    remaining: sftkFlowRefScan(after, isRef).map(h => ({ ...sftkFlowRefWhere(after, h.path), value: h.value })),
    emptied: emptiedRaw.map(pth => sftkFlowRefWhere(before, [...pth, 0])).filter(e => NEEDS_SOMETHING.has(e.part)),
  };
}

// PURE. Paused vs failed vs other, from FlowInterview.InterviewStatus. A
// FAILED interview (Error) is a saved error report, not a user mid-flow — but
// it blocks the version delete exactly like a paused one.
function sftkFlowInterviewKinds(interviews) {
  const out = { total: 0, paused: 0, failed: 0, other: 0 };
  for (const i of (Array.isArray(interviews) ? interviews : [])) {
    if (!i) continue;
    out.total++;
    const st = String(i.InterviewStatus || '');
    if (/^error$/i.test(st)) out.failed++;
    else if (/paused|wait/i.test(st) || !st) out.paused++;   // no status read → treat as paused: the cautious wording
    else out.other++;
  }
  return out;
}
// "5 flow interview(s) (1 paused, 4 failed)" + what deleting each kind costs.
function sftkFlowInterviewWords(k) {
  const kinds = k && typeof k === 'object' ? k : { total: Number(k) || 0, paused: Number(k) || 0, failed: 0, other: 0 };
  const parts = [kinds.paused ? `${kinds.paused} paused` : null, kinds.failed ? `${kinds.failed} failed` : null, kinds.other ? `${kinds.other} other` : null].filter(Boolean);
  const cost = [kinds.paused ? 'a paused one is a user mid-flow whose progress is lost' : null,
    kinds.failed ? 'a failed one is only a saved error report — deleting it loses nothing but that report' : null].filter(Boolean).join('; ');
  return { head: `${kinds.total} flow interview(s)${parts.length ? ` (${parts.join(', ')})` : ''}`, cost };
}

// opts.swapTo: the field every reference is moved to (⇄ Replace with another
// field, sftk-fieldreplace.js) — the new version then KEEPS its logic and
// points at that field, instead of losing the reference.
function sftkFlowSurgeryLines(plan, interviews, interviewCheckError, opts) {
  const swapTo = opts && opts.swapTo ? String(opts.swapTo) : '';
  const p = plan || { mode: 'none', toDelete: [], inactiveRefs: [] };
  const out = [];
  const vlist = (arr) => arr.map(v => `v${v.num} (${v.status || '?'})`).join(', ');
  if (p.mode === 'none') {
    out.push('No version of this flow references the field any more — nothing to change.');
    return out;
  }
  if (p.mode === 'active-delete') {
    out.push(`Switch the flow OFF (deactivate the active v${p.active.num}) and re-read the org to make sure no version is active. Nothing is deleted before that is confirmed.`);
    out.push(`Then delete v${p.active.num}${p.inactiveRefs.length ? ` and ${p.inactiveRefs.length} inactive version(s) that still reference the field: ${vlist(p.inactiveRefs)}` : ''}.`);
    out.push('THE FLOW STOPS RUNNING. Whatever it automated no longer happens, and no other version becomes active by itself.');
  } else if (p.mode === 'active') {
    // v2 (2026-10-13, user: "a lot of text"): the draft case is said inside the deploy line, not as a line of its own
    if (p.overwrite) {
      out.push(swapTo
        ? `Deploy the active v${p.active.num} over the draft v${p.overwrite.num} with every reference to the field pointing at ${swapTo} instead, and make sure v${p.overwrite.num} is ACTIVE (v${p.overwrite.num} is a DRAFT newer than the active v${p.active.num}: Salesforce saves the deployed version over it, so its own content is REPLACED — the backup below keeps a copy). Nothing is deleted until the org confirms it is running.`
        : `Deploy the active v${p.active.num} over the draft v${p.overwrite.num} without the field reference, and make sure v${p.overwrite.num} is ACTIVE (v${p.overwrite.num} is a DRAFT newer than the active v${p.active.num}: Salesforce saves the deployed version over it, so its own content is REPLACED — the backup below keeps a copy). Nothing is deleted until the org confirms it is running.`);
    } else out.push(swapTo
      ? `Deploy a new version (expected v${p.expectNew}) of the active v${p.active.num} with every reference to the field pointing at ${swapTo} instead, and make sure it is ACTIVE. Nothing is deleted until the org confirms the new version is running.`
      : `Deploy a new version (expected v${p.expectNew}) of the active v${p.active.num} without the field reference, and make sure it is ACTIVE. Nothing is deleted until the org confirms the new version is running.`);
    out.push(`Then delete the replaced v${p.active.num}${p.inactiveRefs.length ? ` and ${p.inactiveRefs.length} inactive version(s) that still reference the field: ${vlist(p.inactiveRefs)}` : ''}${p.cleanInactive ? `; ${p.cleanInactive} other version(s) never mention the field and are left alone` : ''}.`);
  } else {
    out.push(`Delete ${p.inactiveRefs.length} inactive version(s) that still reference the field: ${vlist(p.inactiveRefs)}. No new version is needed — ${p.active ? `the active v${p.active.num} does not use the field` : 'the flow has no active version'}.`);
  }
  if (p.cleanInactive && p.mode !== 'active') out.push(`${p.cleanInactive} other inactive version(s) do not mention the field and are left alone.`);
  if (interviewCheckError) {
    out.push(`Paused flow interviews could NOT be checked (${interviewCheckError}) — if any exist on a version to be deleted, that deletion will be refused by Salesforce and reported here.`);
  } else if ((typeof interviews === 'object' && interviews ? interviews.total : interviews) > 0) {
    const w = sftkFlowInterviewWords(interviews);
    out.push(`${w.head} on those versions are deleted FIRST — Salesforce refuses to delete a version while they exist${w.cost ? `: ${w.cost}` : ''}.`);
  }
  out.push('Deleted flow versions cannot be restored by Salesforce — the backup below downloads them as a zip first; the Flows tool can restore from it.');
  return out;
}

// The same plan as SHORT rows for the confirmation (user 2026-10-13: "so much
// text here in red. very hard to read it all"): a label and one short clause
// each. The full sentences (sftkFlowSurgeryLines) sit under a fold next to them.
//   → [{ k: 'Deploy' | 'Delete' | 'Switch off' | 'Result' | 'Interviews' | 'Backup' | 'Nothing', text }]
function sftkFlowPlanRows(plan, interviews, interviewCheckError, opts) {
  const swapTo = opts && opts.swapTo ? String(opts.swapTo) : '';
  const p = plan || { mode: 'none', toDelete: [], inactiveRefs: [] };
  const rows = [];
  const vs = arr => arr.map(v => `v${v.num}`).join(', ');
  const others = p.cleanInactive ? ` · ${p.cleanInactive} other version${p.cleanInactive === 1 ? '' : 's'} untouched` : '';
  const refs = swapTo ? `references → ${swapTo}` : 'without the field';
  if (p.mode === 'none') { rows.push({ k: 'Nothing', text: 'no version of this flow references the field any more' }); return rows; }
  if (p.mode === 'active-delete') {
    rows.push({ k: 'Switch off', text: `v${p.active.num} is deactivated; the org is read again to confirm no version is active` });
    rows.push({ k: 'Delete', text: `v${p.active.num}${p.inactiveRefs.length ? `, ${vs(p.inactiveRefs)}` : ''}${others}` });
    rows.push({ k: 'Result', text: 'the flow stops running — nothing becomes active by itself' });
  } else if (p.mode === 'active') {
    rows.push({ k: 'Deploy', text: p.overwrite
      ? `v${p.active.num} over the draft v${p.overwrite.num} (its content is replaced), ${refs} · verified active before anything is deleted`
      : `a new v${p.expectNew} from v${p.active.num}, ${refs} · verified active before anything is deleted` });
    rows.push({ k: 'Delete', text: `v${p.active.num}${p.inactiveRefs.length ? `, ${vs(p.inactiveRefs)}` : ''}${others}` });
  } else {
    rows.push({ k: 'Delete', text: `${vs(p.inactiveRefs)} · no new version needed (${p.active ? `v${p.active.num} does not use the field` : 'no active version'})${others}` });
  }
  const k = (typeof interviews === 'object' && interviews) ? interviews : { total: Number(interviews) || 0, paused: Number(interviews) || 0, failed: 0 };
  if (interviewCheckError) rows.push({ k: 'Interviews', text: `could not be checked (${interviewCheckError}) — a deletion may be refused` });
  else if (k.total > 0) rows.push({ k: 'Interviews', text: `${k.total} on those versions are deleted first${k.paused ? ` (${k.paused} paused: a user mid-flow loses progress)` : ' (failed runs: error reports only)'}` });
  rows.push({ k: 'Backup', text: 'a zip of the deleted versions first (ticked below) — Salesforce cannot restore them' });
  return rows;
}

// ── One card per FLOW (user 2026-10-05) ─────────────────────────────────────
// The dependency index lists a flow once per VERSION that mentions the field.
// Shown as rows, one flow looked like several separate things: "i dont know
// what was deleted, what was changed to a new active flow version … if i want
// to replace only one of them it will replace them all". A flow is ONE item:
// these say, before the fix, what happens to each of its versions, and after
// it, what happened.

// versions: [{ num, status }] — the versions of ONE flow that mention the field.
// opts.swapTo: the replacement field (replace mode) or ''.
// Returns { hasActive, lines: [{ vers, text }] }.
function sftkFlowCardLines(versions, opts) {
  const swapTo = opts && opts.swapTo ? String(opts.swapTo) : '';
  const vs = (Array.isArray(versions) ? versions : [])
    .map(v => ({ num: Number(v && v.num) || 0, status: String((v && v.status) || '') }))
    .sort((a, b) => b.num - a.num);
  const active = vs.find(v => v.status === 'Active') || null;
  const tag = arr => arr.map(v => `v${v.num}`).join(', ');
  const lines = [];
  if (!active) {
    if (vs.length) lines.push({ vers: `${tag(vs)} · not active`, text: 'deleted. No version that runs uses the field, so nothing is replaced and no new version is made.' });
    return { hasActive: false, lines };
  }
  // The decision is on the card (user 2026-10-05): one button per way.
  lines.push({ vers: `v${active.num} · Active`, text: 'the version that runs. '
    + (swapTo ? `⇄ Replace saves a new active version that uses ${swapTo}; the flow keeps running. ` : '')
    + '✂ Remove · flow keeps running saves a new active version without the field. 🗑 Delete versions · flow off switches the flow off instead.'
    + ` Either way v${active.num} itself is deleted afterwards.` });
  const top = vs.find(v => v.num > active.num && /draft/i.test(v.status)) || null;
  if (top) lines.push({ vers: `v${top.num} · Draft`, text: 'newer than the active version: when the flow keeps running, Salesforce saves the new version OVER this draft, so its content is replaced; with 🗑 it is deleted if it mentions the field. The dialog offers a backup.' });
  const rest = vs.filter(v => v !== active && v !== top);
  if (rest.length) lines.push({ vers: `${tag(rest)} · not active`, text: 'deleted. Salesforce keeps the field locked while any version mentions it.' });
  return { hasActive: true, lines };
}

// What a finished flow fix did, one fact per line.
//   r     fixFlowExecute's result: { mode, newVersion, newId, overwrote, swapped,
//         interviewsDeleted, stillMentions, undecided }
//   plan  the plan that ran: { toDelete: [{ id, num, status }], cleanInactive }
//   opts  { swapTo, field }
// Returns [{ icon, text, warn? }].
function sftkFlowDoneLines(r, plan, opts) {
  const o = opts || {}, res = r || {}, p = plan || {};
  const out = [];
  if (res.mode === 'active') {
    out.push({ icon: '▶', text: `v${res.newVersion} is the ACTIVE version now — ${res.swapped
      ? `${res.swapped} reference${res.swapped === 1 ? '' : 's'} in it point${res.swapped === 1 ? 's' : ''} at ${o.swapTo}`
      : 'saved without the field reference'}. Verified by re-reading the org.` });
    if (res.overwrote) out.push({ icon: '♻', text: `v${res.newVersion} was a draft before: Salesforce saved the new version over it, so the draft’s own content is gone.` });
  } else if (res.mode === 'active-delete') {
    out.push({ icon: '⏹', text: 'The flow is switched OFF: no version is active, so it no longer runs. Verified by re-reading the org.' });
  }
  const gone = (p.toDelete || []).filter(v => v && String(v.id) !== String(res.newId || ''));
  if (gone.length) out.push({ icon: '🗑', text: `Deleted: ${gone.map(v => `v${v.num}${v.status === 'Active' ? ' (was the active version)' : ''}`).join(', ')}.` });
  if (res.interviewsDeleted) out.push({ icon: '🗑', text: `${res.interviewsDeleted} flow interview${res.interviewsDeleted === 1 ? '' : 's'} on those versions deleted.` });
  if (p.cleanInactive) out.push({ icon: '·', text: `${p.cleanInactive} other version${p.cleanInactive === 1 ? '' : 's'} never mentioned the field and ${p.cleanInactive === 1 ? 'was' : 'were'} left alone.` });
  if (res.stillMentions) out.push({ icon: '⚠', warn: true, text: res.swapped
    ? `The new version still mentions ${o.field} in ${res.undecided || 'some'} place(s) whose object could not be worked out — if they are this field, change them in Flow Builder.`
    : 'The new version still mentions the field in a place the automatic fix does not touch (a decision outcome that rests on the field alone or has a numbered logic, or a formula that is not a plain yes/no test) — finish it in Flow Builder.' });
  return out;
}

// ── ✎ Edit XML on a flow, in Field Cleaner's 🔍 (owner 2026-12-14) ───────────
// A flow is not a record that is saved over: a deploy makes a new VERSION, or lands on a draft newer than the
// active version (whose content goes), and the <status> in the XML decides whether the saved version runs. So
// the editor says all three before the save, in plain words, and the save reads back the version it wrote.
// Example: v3 Active + v4 Draft, v3 edited with <status>Active</status> → "saved OVER the draft v4 (its content
// goes, a restore point is kept), v4 becomes the version that runs in place of v3; ↩ Undo puts v3 back".

// PURE. A flow document as the serializer builds it → what is inside its <Flow> root (the editor's text).
function sftkFlowXmlInner(doc) {
  return String(doc || '').replace(/^\s*<\?xml[^>]*\?>\s*/, '').replace(/^<Flow(\s[^>]*)?>\n?/, '').replace(/\n?<\/Flow>\s*$/, '');
}

// PURE. The flow's own <status>: the one at the top level of the text (an element's own <status> is not it).
//   → { value: 'Active' | 'Draft' | … | null, count }
// A comment or a CDATA block is not markup: a <status> written inside one is not the flow's (Salesforce does not read it).
function sftkFlowXmlStatus(xml) {
  const s = String(xml || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const re = /<(\/?)([A-Za-z0-9_.:-]+)(?:\s[^>]*?)?(\/?)>/g;
  let depth = 0, m, value = null, count = 0;
  while ((m = re.exec(s))) {
    if (m[1]) { depth = Math.max(0, depth - 1); continue; }
    if (m[3]) continue;
    if (depth === 0 && m[2] === 'status') {
      const end = s.indexOf('<', re.lastIndex);
      if (value === null) value = s.slice(re.lastIndex, end < 0 ? s.length : end).trim();
      count++;
    }
    depth++;
  }
  return { value, count };
}

// PURE. Why a flow version is not edited as XML here ('' when it can be). rec: the Tooling Flow record.
// A package's flow is still LISTED (with its pill, counted apart); it has no ✎, and this says what to do instead.
function sftkFlowEditRefusal(rec) {
  const r = rec || {};
  if (/^installed/i.test(String(r.ManageableState || ''))) {
    const ns = (String(r.FullName || '').match(/^([A-Za-z0-9]+)__/) || [])[1] || '';
    return `this flow came with ${ns ? `the installed package ${ns}` : 'an installed package'}, and Salesforce refuses every change to a package’s flow from this org. What you can do: switch it off in Setup where the package allows it (↗ Setup on the row), which stops it and does not take the field out of it; what the flow holds can only change with the package, so ask its vendor`;
  }
  if (r.ProcessType === 'Workflow' || r.ProcessType === 'InvocableProcess' || r.ProcessType === 'CustomEvent') {
    return 'this is a Process Builder process, not a flow, and it is not edited as XML here. Open it in Setup (Process Automation → Process Builder), or press 🗑 Delete process on its row';
  }
  return '';
}

// PURE. What saving the edited XML does, from the flow's versions as the org holds them now.
//   versions  [{ Id, VersionNumber, Status }] — every version of the flow
//   editedId  the version whose XML is in the editor
//   status    sftkFlowXmlStatus(the edited text) (or the status as a string)
//   → { refuse, edited, active, status, runs, creates, expectNew, overwrite, overSelf, replacesActive, restore }
//     overwrite       the draft the save lands on (its content goes), or null when a new version is made
//     overSelf        that draft is the edited version itself
//     replacesActive  another version stops being the one that runs
//     restore         the ids that get a restore point before the save: the edited version, the draft that is
//                     saved over, and the active version (the undo deploys it back if it stops running)
// The version arithmetic is the ✂ fix's own (sftkFlowSurgeryPlan): Salesforce saves a deployed flow over its
// newest version when that one is a draft, and makes a new number otherwise.
function sftkFlowEditPlan(versions, editedId, status) {
  const vs = (Array.isArray(versions) ? versions : [])
    .filter(v => v && v.Id)
    .map(v => ({ id: String(v.Id), num: Number(v.VersionNumber) || 0, status: String(v.Status || '') }))
    .sort((a, b) => b.num - a.num);
  const id15 = x => String(x || '').substring(0, 15);
  const edited = vs.find(v => id15(v.id) === id15(editedId)) || null;
  const active = vs.find(v => v.status === 'Active') || null;
  const st = (status && typeof status === 'object') ? status : { value: status == null ? null : String(status).trim(), count: status == null ? 0 : 1 };
  const out = { refuse: '', edited, active, status: st.value, runs: false, creates: false, expectNew: null, overwrite: null, overSelf: false, replacesActive: false, restore: [] };
  if (!edited) { out.refuse = 'this version of the flow is no longer in the org. Press Cancel, re-scan, and open 🔍 on the flow again'; return out; }
  if (st.count > 1) { out.refuse = 'the XML holds more than one <status> line at its top level. Keep one: Draft (your edit is saved and does not run) or Active (it becomes the version that runs)'; return out; }
  if (!st.count || !st.value) { out.refuse = 'the XML holds no <status> line at its top level. Add <status>Draft</status> (your edit is saved and does not run) or <status>Active</status> (it becomes the version that runs)'; return out; }
  if (st.value !== 'Active' && st.value !== 'Draft') {
    out.refuse = `<status> is “${st.value}”, which a save from here does not write. Write Draft (your edit is saved as a version that does not run) or Active (it becomes the version that runs). To switch the flow off, use ⏻ Switches on the Flows page or Flow Builder`;
    return out;
  }
  const sp = (active && typeof sftkFlowSurgeryPlan === 'function') ? sftkFlowSurgeryPlan(versions, [active.id]) : null;
  const newest = vs[0];
  const over = sp ? sp.overwrite : (/draft/i.test(newest.status) ? newest : null);
  out.overwrite = over ? { id: over.id, num: over.num, status: over.status } : null;
  out.overSelf = !!over && over.id === edited.id;
  out.creates = !over;
  out.expectNew = sp ? sp.expectNew : (over ? over.num : newest.num + 1);
  out.runs = st.value === 'Active';
  out.replacesActive = out.runs && !!active;
  out.restore = [...new Set([edited.id, over ? over.id : null, active ? active.id : null].filter(Boolean))];
  return out;
}

// PURE. The plan in plain words, for the editor (it follows the <status> as it is typed) and for the confirm.
//   → [{ k: 'Editing' | 'Saving' | 'Runs' | 'Not saved', text, warn? }]
function sftkFlowEditLines(plan) {
  const p = plan || {};
  const rows = [];
  const e = p.edited, a = p.active;
  if (e) {
    const what = e.status === 'Active' ? 'the ACTIVE version: the one that runs now'
      : /draft/i.test(e.status) ? `a DRAFT${e.status === 'Draft' ? '' : ` (${e.status})`}: it does not run`
      : `an inactive version (${e.status || 'status not read'}): it does not run`;
    const other = e.status === 'Active' ? '' : a ? ` The active version is v${a.num}.` : ' No version of this flow is active.';
    rows.push({ k: 'Editing', text: `v${e.num}, ${what}.${other}` });
  }
  if (p.refuse) { rows.push({ k: 'Not saved', text: `${p.refuse}.`, warn: true }); return rows; }
  if (!e) return rows;
  if (p.overwrite && p.overSelf) {
    rows.push({ k: 'Saving', text: `writes OVER this draft: v${e.num} keeps its number and your text takes the place of what it holds now. No new version is made. What v${e.num} holds now is kept as a restore point first.` });
  } else if (p.overwrite) {
    rows.push({ k: 'Saving', warn: true, text: `does NOT make a new version: v${p.overwrite.num} is a draft newer than ${a ? `the active v${a.num}` : 'every other version'}, and Salesforce saves a deployed flow over such a draft. What v${p.overwrite.num} holds now GOES and your text takes its place; it is kept as a restore point first. v${e.num} itself stays as it is.` });
  } else {
    rows.push({ k: 'Saving', text: `makes a NEW version, v${p.expectNew}, that holds your text. v${e.num} and every other version stay as they are; nothing is deleted.` });
  }
  const n = p.expectNew;
  if (p.runs) {
    rows.push({ k: 'Runs', warn: !!a, text: a
      ? `yes. <status> is Active, so v${n} becomes the version that RUNS in place of v${a.num}; v${a.num} stays in the org as an obsolete version. ↩ Undo in History puts v${a.num} back as the active version. In a production org this needs Setup → Process Automation Settings → “Deploy processes and flows as active”: without it Salesforce saves v${n} inactive, v${a.num} keeps running, and the result here says so. To save without changing what runs, write Draft in <status>.`
      : `yes. <status> is Active, so v${n} starts to RUN; no version of this flow runs now. In a production org this needs Setup → Process Automation Settings → “Deploy processes and flows as active”: without it Salesforce saves v${n} inactive, and the result here says so. To save without running it, write Draft in <status>.` });
  } else {
    rows.push({ k: 'Runs', text: a
      ? `no. <status> is Draft, so v${n} is saved and does not run; the active v${a.num} keeps running as it is. To make your edit the version that runs, write Active in <status>.`
      : `no. <status> is Draft, so v${n} is saved and does not run; no version of this flow is active, and that stays so. To make your edit run, write Active in <status>.` });
  }
  return rows;
}

// PURE. What a save did, from the flow's versions read BEFORE and AFTER it. The version that was written is the
// one that was not there before (a higher number, or — a draft saved over — a new record under an old number).
//   → { written, overwrote, lost, activeBefore, activeAfter, activeChanged, runs, undo }
//     undo  'reactivate'  the version that ran before no longer runs: it is deployed back as the active version
//           'draft-back'  a draft was saved over and nothing else changed: its old content is deployed back over it
//           'delete-new'  a new draft was added and nothing else changed: that version is deleted
//           'switch-off'  the flow ran no version before and runs one now: switched off by hand
//           'none'        no written version was found
function sftkFlowEditResult(before, after, plan) {
  const norm = arr => (Array.isArray(arr) ? arr : []).filter(v => v && v.Id)
    .map(v => ({ id: String(v.Id), num: Number(v.VersionNumber) || 0, status: String(v.Status || '') }))
    .sort((x, y) => y.num - x.num);
  const b = norm(before), a = norm(after);
  const prevMax = b.length ? b[0].num : 0;
  const had = new Set(b.map(v => v.id));
  const fresh = a.filter(v => !had.has(v.id));
  const written = fresh.find(v => v.num > prevMax) || fresh.find(v => v.status === 'Active') || fresh[0] || null;
  const activeBefore = b.find(v => v.status === 'Active') || null;
  const activeAfter = a.find(v => v.status === 'Active') || null;
  const activeChanged = (activeBefore ? activeBefore.id : '') !== (activeAfter ? activeAfter.id : '');
  const overwrote = !!written && written.num <= prevMax;
  const lost = overwrote ? (b.find(v => v.num === written.num) || null) : null;
  const runs = !!written && written.status === 'Active';
  const undo = !written ? 'none' : (activeBefore && activeChanged) ? 'reactivate' : runs ? 'switch-off' : overwrote ? 'draft-back' : 'delete-new';
  return { written, overwrote, lost, activeBefore, activeAfter, activeChanged, runs, undo, wantedRun: !!(plan && plan.runs) };
}

// PURE. The result in plain words. missing: lines of the edit the written version does not hold on re-read.
//   → [{ icon, text, warn? }]
function sftkFlowEditDoneLines(res, missing) {
  const r = res || {};
  const w = r.written, ab = r.activeBefore, aa = r.activeAfter;
  const out = [];
  if (!w) {
    out.push({ icon: '⚠', warn: true, text: 'Salesforce accepted the save, but on re-reading the flow’s versions no new or replaced version shows. Open the flow in Flow Builder (↗ Setup on the row) to see what it holds; nothing else was changed from here.' });
    return out;
  }
  out.push({ icon: '✎', text: r.overwrote
    ? `v${w.num} holds your text: it was saved over the draft that had this number. What that draft held before is under ↩ Restore points in History. Read back from v${w.num} itself, not from the active version.`
    : `v${w.num} is a new version and holds your text. No other version was changed or deleted. Read back from v${w.num} itself, not from the active version.` });
  if (r.runs) {
    out.push({ icon: '▶', text: `v${w.num} is the ACTIVE version now: it runs${ab && ab.id !== w.id ? ` in place of v${ab.num}, which stays in the org as an obsolete version` : ''}.` });
  } else if (r.wantedRun) {
    out.push({ icon: '⚠', warn: true, text: `You wrote Active, but Salesforce saved v${w.num} as ${w.status || 'inactive'} and did not activate it${aa ? `; v${aa.num} still runs` : '; no version runs'}. In a production org, Setup → Process Automation Settings → “Deploy processes and flows as active” decides this. To make your edit run, activate v${w.num} in Flow Builder (↗ Setup on the row).` });
  } else {
    out.push({ icon: '⏸', text: `v${w.num} is a ${w.status || 'draft'}: it does not run. ${aa ? `The active v${aa.num} keeps running as it was.` : 'No version of this flow is active.'}` });
  }
  if (ab && !aa) out.push({ icon: '⚠', warn: true, text: `v${ab.num} was the active version before the save and no version is active now: the flow does not run. ↩ Undo in History puts v${ab.num} back as the active version.` });
  else if (ab && aa && r.activeChanged && aa.id !== w.id) out.push({ icon: '⚠', warn: true, text: `The active version changed from v${ab.num} to v${aa.num}, which is not the version this save wrote. ↩ Undo in History puts v${ab.num} back as the active version; check the flow in Flow Builder first.` });
  if (missing && missing.length) out.push({ icon: '⚠', warn: true, text: `${missing.length} line${missing.length === 1 ? '' : 's'} you wrote ${missing.length === 1 ? 'is' : 'are'} not in v${w.num} word for word (Salesforce may have written ${missing.length === 1 ? 'it' : 'them'} another way). Compare with the XML below; the first: ${String(missing[0]).slice(0, 120)}` });
  return out;
}

if (typeof globalThis !== 'undefined') {
  globalThis.sftkFlowCardLines = sftkFlowCardLines;
  globalThis.sftkFlowXmlInner = sftkFlowXmlInner;
  globalThis.sftkFlowXmlStatus = sftkFlowXmlStatus;
  globalThis.sftkFlowEditRefusal = sftkFlowEditRefusal;
  globalThis.sftkFlowEditPlan = sftkFlowEditPlan;
  globalThis.sftkFlowEditLines = sftkFlowEditLines;
  globalThis.sftkFlowEditResult = sftkFlowEditResult;
  globalThis.sftkFlowEditDoneLines = sftkFlowEditDoneLines;
  globalThis.sftkFlowDoneLines = sftkFlowDoneLines;
  globalThis.sftkFlowSurgeryPlan = sftkFlowSurgeryPlan;
  globalThis.sftkFlowInterviewKinds = sftkFlowInterviewKinds;
  globalThis.sftkFlowRefScan = sftkFlowRefScan;
  globalThis.sftkFlowRefWhere = sftkFlowRefWhere;
  globalThis.sftkFlowReachable = sftkFlowReachable;
  globalThis.sftkFlowRefPreview = sftkFlowRefPreview;
  globalThis.sftkFlowInterviewWords = sftkFlowInterviewWords;
  globalThis.sftkFlowSurgeryLines = sftkFlowSurgeryLines;
  globalThis.sftkFlowPlanRows = sftkFlowPlanRows;
}
