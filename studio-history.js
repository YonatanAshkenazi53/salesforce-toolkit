'use strict';
// ════════════════════════════════════════════════════════════════
// HISTORY — run log, filters, retention controls, audit exports (E2)
// ════════════════════════════════════════════════════════════════

// ── E2: audit-export pure helpers ────────────────────────────────
// Pure functions (no free variables beyond each other) at column 0 so
// test/ent-audit-export.test.mjs can materialize them via extract.mjs.
// They turn a history entry (see the _history.push sites in
// studio-transfer.js / studio-reconcile.js) into audit files a change-
// management process can consume a quarter later.

// RFC-4180 CSV escaping + spreadsheet formula-injection guard. A leading
// = + - @ (or tab/CR) would be EXECUTED as a formula by Excel/Sheets on
// open, so those cells get an apostrophe prefix — quoting alone does not
// stop Excel. The prefix alters the cell; the export UI says so (HONESTY).
function histCsvEscape(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// header: string[], rows: array of cell arrays → one CRLF-terminated CSV text.
function histCsvSerialize(header, rows) {
  return [header].concat(rows || []).map(r => r.map(histCsvEscape).join(',')).join('\r\n') + '\r\n';
}

// T11b field/value context → one human-readable cell:
// "BillingState=TX; Phone (not sent)". Absent/null means the payload
// carried no value for that field at all.
function histFieldContext(fields) {
  if (!Array.isArray(fields) || !fields.length) return '';
  return fields.filter(f => f && f.field).map(f =>
    (f.absent || f.sent == null) ? `${f.field} (not sent)` : `${f.field}=${String(f.sent)}`
  ).join('; ');
}

// Totals across BOTH summary shapes: transfer (created/failed) and
// reconcile (inserted/updated/deleted/pulled + per-DML *Failed).
// PURE. The children a real run left out because their parent was not written in it, per object. The engine says it
// in one note of the run ("⚠ Contact: 12 of 60 selected record(s) not inserted — their Account parent failed to insert
// in this run"), and the card counted only written and failed: 44 + 4 of 60 selected, the other 12 nowhere (live
// 2026-12-22). Read from that note, so a run made before this is counted too. → { [obj]: n }
function histLeftOutByObj(entry) {
  const out = {};
  if (!entry || entry.kind === 'dryrun' || entry.kind === 'rollback') return out;
  for (const line of (Array.isArray(entry.errors) ? entry.errors : [])) {
    const m = /\u26a0 ([A-Za-z0-9_]+): ([\d,]+) of [\d,]+ selected record\(s\) not inserted \u2014 their [A-Za-z0-9_]+ parent failed to insert in this run/.exec(String(line || ''));
    if (m) out[m[1]] = (out[m[1]] || 0) + (Number(m[2].replace(/,/g, '')) || 0);
  }
  return out;
}
function histRunTotals(entry) {
  const t = { created: 0, updated: 0, updatedSource: 0, deleted: 0, pulled: 0, failed: 0, notProcessed: 0, viaBulk: false };
  for (const s of Object.values((entry && entry.summary) || {})) {
    if (!s || typeof s !== 'object') continue;
    t.created += (s.created || 0) + (s.inserted || 0);
    t.updated += (s.updated || 0) + (s.updatedSource || 0) + (s.relinked || 0) + (s.overwritten || 0);
    t.updatedSource += s.updatedSource || 0;   // part of `updated`, told apart in the sentence: it was written into the source
    t.deleted += s.deleted || 0;
    t.pulled  += s.pulled || 0;
    t.failed  += (s.failed || 0) + (s.insertedFailed || 0) + (s.updatedFailed || 0) +
                 (s.deletedFailed || 0) + (s.pulledFailed || 0) + (s.updatedSourceFailed || 0) +
                 (s.connectFailed || 0) + (s.relinkFailed || 0) + (s.overwriteFailed || 0) + (s.overwrittenFailed || 0) + (s.deleteFailed || 0);
    t.notProcessed += s.notProcessed || 0;
    if (s.viaBulk) t.viaBulk = true;
  }
  return t;
}

// Why an entry has no record-level rows — or null when it has them (or had
// no activity to detail). countsOnly is the CURRENT setting: when it is on,
// storageSaveHistory stripped ids/labels at write time, and the export must
// SAY that instead of emitting an empty section (HONESTY).
function histRecordDetailNote(entry, countsOnly) {
  const sums = Object.values((entry && entry.summary) || {}).filter(s => s && typeof s === 'object');
  const hasArrays = sums.some(s =>
    (s.targetRecords && s.targetRecords.length) ||
    (s.failedRecords && s.failedRecords.length) ||
    (s.failedSourceIds && s.failedSourceIds.length) ||
    (s.deletedRecords && s.deletedRecords.length) ||
    (s.restoredRecords && s.restoredRecords.length));
  if (hasArrays) return null;
  const t = histRunTotals(entry);
  if (!(t.created + t.updated + t.deleted + t.pulled + t.failed + t.notProcessed)) return null;
  return countsOnly
    ? 'Record-level rows are unavailable for this run: counts-only mode strips per-record ids and labels from history at write time. Counts and errors below are complete.'
    : 'Record-level rows are unavailable for this run: no per-record detail was stored (it may have been saved while counts-only mode was on). Counts and errors below are complete.';
}

// One run → per-record CSV rows. opts: { countsOnly, sourceLabel, targetLabel }.
// PURE. One hint per KIND of skipped field, from the reasons the engine gave
// — "🧹 removes stale entries" was printed for every skip, including a field
// that simply does not exist in the target (user's card 2026-09-22).
function sftkSkipHints(skips) {
  const reasons = (skips || []).flatMap(n => n.fields || []).map(f => String(f.reason || '').toLowerCase());
  const out = [];
  if (reasons.some(r => r.includes('no longer exist'))) out.push('Deleted from the source org: open ✏ Edit → Fields & mapping and remove the stale entries (🧹).');
  if (reasons.some(r => r.includes('missing in target'))) out.push('Missing in the target org: create the field there, or exclude it (✕) in ✏ Edit → Fields & mapping. Until then its values are left out of every record.');
  if (reasons.some(r => r.includes('read-only'))) out.push('Read-only in the target: Salesforce never accepts a write to it — exclude it (✕) in ✏ Edit → Fields & mapping to silence this note.');
  if (!out.length && reasons.length) out.push('Open ✏ Edit → Fields & mapping to review these fields.');
  return out;
}

// Returns { header, rows, notes }. One row per record outcome where record
// detail exists (written / failed-update / failed-insert with T11b context);
// objects whose detail is missing get an explicit summary-only row, and
// storage caps get explicit note rows — never a silently empty section.
function histRunToCsvRows(entry, opts) {
  const e = entry || {};
  const o = opts || {};
  const header = ['run_id', 'kind', 'deployment', 'status', 'dry_run', 'scheduled', 'started_at', 'completed_at',
    'source_org_url', 'source_org_label', 'target_org_url', 'target_org_label',
    'object', 'outcome', 'record_id', 'record_label', 'error', 'field_context', 'via_bulk', 'note'];
  const srcUrl = e.srcOrgUrl || e.sourceOrg || '';
  const tgtUrl = e.tgtOrgUrl || e.targetOrg || '';
  const base = [
    e.id || '', e.kind || 'transfer', e.profileName || '', e.status || '',
    e.dryRun === true ? 'true' : 'false', e.scheduledRun ? 'true' : 'false',
    e.startedAt || '', e.completedAt || '',
    srcUrl, o.sourceLabel || srcUrl, tgtUrl, o.targetLabel || tgtUrl,
  ];
  const mk = (obj, outcome, id, label, err, fieldCtx, viaBulk, note) =>
    base.concat([obj, outcome, id || '', label || '', err || '', fieldCtx || '', viaBulk ? 'true' : 'false', note || '']);
  const rows = [];
  const notes = [];
  for (const [obj, s] of Object.entries(e.summary || {})) {
    if (!s || typeof s !== 'object') continue;
    const bulk = !!s.viaBulk;
    const t = histRunTotals({ summary: { [obj]: s } });
    let recRows = 0;
    for (const tr of (s.targetRecords || [])) {
      rows.push(mk(obj, 'written', tr && tr.id, tr && tr.label, '', '', bulk, ''));
      recRows++;
    }
    for (const fr of (s.failedRecords || [])) {
      // ↩ a rollback tags the refused operation (delete / restore) — the audit
      // row must not call a refused delete a failed update.
      rows.push(mk(obj, fr && fr.op ? `failed-${fr.op}` : 'failed-update', fr && fr.id, fr && fr.label, fr && fr.error,
        histFieldContext(fr && fr.fields), bulk, ''));
      recRows++;
    }
    for (const fi of (s.failedSourceIds || [])) {
      const isObj = fi && typeof fi === 'object';
      rows.push(mk(obj, 'failed-insert', isObj ? fi.id : fi, isObj ? fi.label : '', isObj ? fi.error : '',
        histFieldContext(isObj ? fi.fields : null), bulk, ''));
      recRows++;
    }
    // ↩ what a rollback deleted and put back is kept by name
    for (const d of (s.deletedRecords || [])) { rows.push(mk(obj, 'deleted', d && d.id, d && d.name, '', '', bulk, '')); recRows++; }
    for (const r of (s.restoredRecords || [])) { rows.push(mk(obj, 'restored', r && r.id, r && r.name, '', '', bulk, r && r.partial ? 'restored in part' : '')); recRows++; }
    if (s.recordsCapped) {
      const msg = `${obj}: only the first ${s.recordsCapped} deleted and restored records are kept by name — the counts are complete`;
      rows.push(mk(obj, 'note', '', '', '', '', bulk, msg));
      notes.push(msg + '.');
    }
    const activity = t.created + t.updated + t.deleted + t.pulled + t.failed + t.notProcessed;
    if (!recRows && activity > 0) {
      const bits = [];
      if (t.created) bits.push(`${t.created} created`);
      if (t.updated) bits.push(`${t.updated} updated`);
      if (t.deleted) bits.push(`${t.deleted} deleted`);
      if (t.pulled) bits.push(`${t.pulled} pulled`);
      if (t.failed) bits.push(`${t.failed} failed`);
      if (t.notProcessed) bits.push(`${t.notProcessed} not confirmed written`);
      const why = o.countsOnly
        ? 'record ids were stripped at write time (counts-only mode) — counts only'
        : 'no per-record detail stored for this object — counts only';
      rows.push(mk(obj, 'summary-only', '', '', '', '', bulk, `${bits.join(', ')} — ${why}`));
      notes.push(`${obj}: ${why}.`);
    }
    const writtenStored = (s.targetRecords || []).length;
    // everything written into the target: a run of updates was cut at 200 without a word (release review 2026-12-19)
    const written = t.created + t.updated - t.updatedSource;
    if (writtenStored && written > writtenStored) {
      const msg = `${obj}: detail stored for ${writtenStored} of ${written} written records — ${writtenStored >= 200 ? 'history keeps at most 200 per object' : 'the ids of the others (updated or relinked child records) are not kept in history'}`;
      rows.push(mk(obj, 'note', '', '', '', '', bulk, msg));
      notes.push(msg + '.');
    }
    const failedStored = (s.failedRecords || []).length + (s.failedSourceIds || []).length;
    if (failedStored && t.failed > failedStored) {
      const msg = `${obj}: detail stored for ${failedStored} of ${t.failed} failed records — history keeps at most 200 per object`;
      rows.push(mk(obj, 'note', '', '', '', '', bulk, msg));
      notes.push(msg + '.');
    }
  }
  if (!rows.length) rows.push(mk('', 'summary-only', '', '', '', '', false, 'this run recorded no per-object results'));
  const detailNote = histRecordDetailNote(e, !!o.countsOnly);
  if (detailNote) notes.unshift(detailNote);
  return { header, rows, notes };
}

// Full history → summary-level CSV, one row per run. opts: { countsOnly }.
function histHistoryCsvRows(entries, opts) {
  const o = opts || {};
  const header = ['run_id', 'kind', 'deployment', 'status', 'dry_run', 'scheduled', 'started_at', 'completed_at',
    'source_org_url', 'target_org_url', 'objects', 'created', 'updated', 'deleted', 'pulled',
    'failed', 'not_confirmed', 'via_bulk', 'record_detail', 'error_count', 'errors'];
  const rows = (entries || []).map(e => {
    const t = histRunTotals(e);
    const errs = (e.errors || []).map(x => String(x));
    const shown = errs.slice(0, 5);
    const errCell = shown.join(' | ') + (errs.length > shown.length
      ? ` | …and ${errs.length - shown.length} more — the JSON export carries the full list` : '');
    const note = histRecordDetailNote(e, !!o.countsOnly);
    const hasArrays = Object.values(e.summary || {}).some(s => s && typeof s === 'object' &&
      ((s.targetRecords || []).length || (s.failedRecords || []).length || (s.failedSourceIds || []).length || (s.deletedRecords || []).length || (s.restoredRecords || []).length));
    return [
      e.id || '', e.kind || 'transfer', e.profileName || '', e.status || '',
      e.dryRun === true ? 'true' : 'false', e.scheduledRun ? 'true' : 'false',
      e.startedAt || '', e.completedAt || '',
      e.srcOrgUrl || e.sourceOrg || '', e.tgtOrgUrl || e.targetOrg || '',
      Object.keys(e.summary || {}).join('; '),
      t.created, t.updated, t.deleted, t.pulled, t.failed, t.notProcessed,
      t.viaBulk ? 'true' : 'false',
      note || (hasArrays ? 'stored — the per-run report has one row per record' : ''),
      errs.length, errCell,
    ];
  });
  return { header, rows };
}

// Per-field before/after of one updated record (user 2026-11-07, promised on r/salesforce 2026-11-03: "ומה עם מה
// שהבחור מרדיט אמר? משהו עם לפני ואחרי"): the target's values read just before the write, and the values written.
// Only fields whose value changed; a field the PII policy covers keeps no BEFORE value (that is the target's raw data
// — the AFTER is the masked value that was written); a before that could not be read is said so. PURE.
function sftkFieldChanges(before, after, piiFields) {
  const out = {};
  const hide = piiFields instanceof Set ? piiFields : new Set(piiFields || []);
  for (const [f, v] of Object.entries(after || {})) {
    if (f === 'Id' || f === 'attributes') continue;
    const a = v == null ? null : v;
    if (!before) { out[f] = { before: null, beforeUnread: true, after: a }; continue; }
    const b = before[f] == null ? null : before[f];
    if (String(b ?? '') === String(a ?? '')) continue;
    out[f] = hide.has(f) ? { before: null, beforeHidden: 'the PII policy covers this field — its value before the run is not kept', after: a } : { before: b, after: a };
  }
  return out;
}
// The before/after lines of one run, flat: one line per changed field of every updated record. PURE.
// ── the before/after of EVERY updated record of a run (owner 2026-11-13: the first 200 per object was "not good") ──
// One chrome.storage.local key per run — sftk_fc_<runId> = { at, changes: [{ object, id, label, changes }] } — read only
// when a run is exported, never at boot. Retention follows History: removed with "delete after N days", with Clear
// History / Clear cached data, and never written in counts-only mode.
function sftkFcKey(runId) { return `sftk_fc_${runId}`; }
async function sftkFcSave(runId, list) {
  if (!runId || !Array.isArray(list) || !list.length) return false;
  if (typeof _settings !== 'undefined' && _settings && _settings.countsOnly) return false;
  try { await chrome.storage.local.set({ [sftkFcKey(runId)]: { at: new Date().toISOString(), changes: list } }); return true; }
  catch (_) { return false; }
}
// → { <runId>: [{ object, id, label, field, before, after, … }] } for the runs that have a stored list
async function sftkFcLoad(runIds) {
  const out = {};
  const keys = (runIds || []).filter(Boolean).map(sftkFcKey);
  if (!keys.length) return out;
  let got = {};
  try { got = await chrome.storage.local.get(keys); } catch (_) { return out; }
  for (const id of runIds) {
    const v = got[sftkFcKey(id)];
    if (!v || !Array.isArray(v.changes)) continue;
    // the same lines histFieldChanges writes, from the full list
    const summary = {};
    for (const r of v.changes) { if (!r) continue; (summary[r.object] || (summary[r.object] = { targetRecords: [] })).targetRecords.push({ id: r.id, label: r.label, changes: r.changes }); }
    out[id] = histFieldChanges({ summary });
  }
  return out;
}
// Retention. { all: true } removes every list; { olderThanIso } the lists saved before that moment.
async function sftkFcSweep(opts) {
  const o = opts || {};
  let all = {};
  try { all = await chrome.storage.local.get(null); } catch (_) { return 0; }
  const drop = Object.keys(all).filter(k => k.indexOf('sftk_fc_') === 0 && (o.all || (o.olderThanIso && String((all[k] && all[k].at) || '') < o.olderThanIso)));
  if (drop.length) { try { await chrome.storage.local.remove(drop); } catch (_) { return 0; } }
  return drop.length;
}
function histFieldChanges(entry) {
  const out = [];
  for (const [obj, s] of Object.entries((entry && entry.summary) || {})) {
    for (const r of ((s && s.targetRecords) || [])) {
      if (!r || !r.changes) continue;
      for (const [field, c] of Object.entries(r.changes)) out.push({ object: obj, id: r.id, label: r.label || r.id, field, before: c.before, after: c.after, ...(c.beforeUnread ? { beforeUnread: true } : {}), ...(c.beforeHidden ? { beforeHidden: c.beforeHidden } : {}) });
    }
  }
  return out;
}

// JSON export payload (per-run when entries has one element, full history
// otherwise). settings: { historyDays, countsOnly }. opts: { labels: {url →
// label}, nowIso }. The retention note states what is and is NOT in the file
// — an audit export that silently omits purged runs violates HONESTY.
function histExportPayload(entries, settings, opts) {
  const s = settings || {};
  const o = opts || {};
  const labels = o.labels || {};
  const days = s.historyDays || 0;
  const runs = (entries || []).map(e => {
    const t = histRunTotals(e);
    const note = histRecordDetailNote(e, !!s.countsOnly);
    const srcUrl = (e && (e.srcOrgUrl || e.sourceOrg)) || '';
    const tgtUrl = (e && (e.tgtOrgUrl || e.targetOrg)) || '';
    return {
      ...e,
      kind: (e && e.kind) || 'transfer',
      dryRun: !!(e && e.dryRun === true),
      scheduledRun: !!(e && e.scheduledRun),
      viaBulk: t.viaBulk,
      sourceOrgLabel: labels[srcUrl] || srcUrl,
      targetOrgLabel: labels[tgtUrl] || tgtUrl,
      totals: { created: t.created, updated: t.updated, deleted: t.deleted, pulled: t.pulled, failed: t.failed, notConfirmedWritten: t.notProcessed },
      ...(note ? { recordDetailNote: note } : {}),
      // every changed field of every updated record: old and new value (none in counts-only mode — never kept)
      // the run's full list when it has one (1.1: every updated record); else the records History keeps by name
      fieldChanges: s.countsOnly ? [] : ((o.fullChanges && e && o.fullChanges[e.id]) || histFieldChanges(e)),
      ...(!s.countsOnly && e && e.fieldChangesNotStored ? { fieldChangesNote: `The full list of ${e.fieldChangesNotStored} updated record(s) could not be saved in this browser; fieldChanges holds the first 200 per object.` } : {}),
    };
  });
  const retentionNote = (days > 0
    ? `This file contains the ${runs.length} run(s) passed to this export. Runs older than ${days} day(s) are DELETED automatically per the retention setting (from the hot tier AND the on-PC archive) and cannot appear in any export.`
    : `This file contains the ${runs.length} run(s) passed to this export. Retention is "keep forever": the newest 100 runs stay hot, older runs move to the on-PC 📦 archive — the Deployment history page's "Export all (incl. archive)" bundles both.`)
    + (s.countsOnly ? ' Counts-only mode is ON: per-record ids and labels are stripped from history at write time, so runs carry counts and errors but no record-level detail.' : '')
    + (s.countsOnly ? ' fieldChanges is empty: counts-only mode keeps no values.' : ' fieldChanges lists, per run, every field an update changed — its value in the target just before the run and the value written — for every updated record of a run made with version 1.1 or later (earlier runs: the first 200 updated records per object); a field under the PII policy keeps no before value.');
  return {
    format: 'sftk-history-export',
    version: 1,
    tool: 'Admin Toolkit for Salesforce — Data Studio',
    exportedAt: o.nowIso || new Date().toISOString(),
    retention: { historyDays: days, countsOnly: !!s.countsOnly, maxRuns: 100 },
    note: retentionNote,
    runCount: runs.length,
    runs,
  };
}

// sftk-run-<deployment>-<YYYY-MM-DD>-<HHMMSS> (UTC, from startedAt; falls back
// to now for undated entries). Extension is appended by the caller. QA
// 2026-10-06: an Accounts-tree run exported as "sftk-run-CaseComment-…" — the
// first summary key was a child object; the deployment's name says what the
// file is, the first object only when the entry has no name.
function histExportFilename(entry) {
  const e = entry || {};
  const base = e.profileName || Object.keys(e.summary || {})[0] || 'run';
  const slug = String(base).replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'run';
  const d = new Date(e.startedAt || Date.now());
  const iso = Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  return `sftk-run-${slug}-${iso.slice(0, 10)}-${iso.slice(11, 19).replace(/:/g, '')}`;
}

// History filters — module state so they survive re-renders within a session.
let _histFilter = { status: '', profileId: '' };
// 📦 Archived runs the user loaded into the view this session (IndexedDB
// tier — see sftk-archive.js). Cleared with the archive itself.
let _archShown = [];
// Paging state of that view (QA 1.1 #40, #41). The bound is the oldest startedAt READ from the archive so far, never
// the hot list's: the cap evicts by position, so an old entry put back at the end of the hot list (an undone change)
// sat below archived runs that are newer than it, and a bound taken from it skipped them all.
// _archDup counts archive rows read but not shown because the hot list holds the same id (its newer copy wins).
let _archBound = null, _archDup = 0;
function _histArchReset() { _archShown = []; _archBound = null; _archDup = 0; }
// One page read from the archive → what to add to the view, how many rows the hot list already holds, and the
// bound for the next page. PURE.
function _histArchTake(hot, shown, page, bound) {
  const have = new Set([...(hot || []), ...(shown || [])].map(h => h && h.id));
  const add = [];
  let dup = 0, next = bound || null;
  for (const e of (page || [])) {
    if (!e) continue;
    if (e.startedAt && (!next || e.startedAt < next)) next = e.startedAt;
    if (have.has(e.id)) { dup++; continue; }
    have.add(e.id); add.push({ ...e, _archived: true });
  }
  return { add, dup, bound: next };
}
// Everything for the full export: every hot entry, and the archived ones the hot list does not hold. An id in both
// is an entry that was archived and then written again here (an undo recorded on it) — the hot copy is the current
// one (QA 1.1 #41: the archived copy won, so the file said a change was not undone beside the entry of its undo). PURE.
function _histExportAllEntries(arch, hot) {
  const live = (hot || []).filter(Boolean);
  const hotIds = new Set(live.map(h => h.id));
  return [...(arch || []).filter(h => h && !hotIds.has(h.id)), ...live]
    .sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
}
// ↩ Undo on a tool card loaded from the archive (QA 1.1 #39): the entry is not in the hot list, so the undo is
// handed the entry itself — without the view's own _archived mark, which is not part of the record. → the entry to
// hand in, or null when the hot list has it (or it is not a tool entry of the archive view). PURE.
function _histArchHeld(hot, shown, id) {
  if ((hot || []).some(h => h && h.id === id)) return null;
  const r = (shown || []).find(x => x && x.id === id && x.kind === 'tool');
  if (!r) return null;
  const held = { ...r };
  delete held._archived;
  return held;
}
// After that undo: the card in the archive view shows the entry as it is now (its done mark). When the entry is in
// the hot list by then, the archive view's copy goes, so the card is not drawn twice. Changes `shown` in place.
function _histArchAfterUndo(hot, shown, entry) {
  if (!entry || !Array.isArray(shown)) return;
  const at = shown.findIndex(x => x && x.id === entry.id);
  if (at < 0) return;
  if ((hot || []).some(h => h && h.id === entry.id)) shown.splice(at, 1);
  else shown[at] = { ...entry, _archived: true };
}

// A change made by a Toolkit tool is listed IN that tool, not here (user
// 2026-10-05: "seeing field cleaner history on the data deployment history is
// confusing, it should show under the field cleaner"). This page keeps
// deployments, rollbacks and Data Studio's own changes, and one line says how
// many Toolkit changes live where, with a button to each tool's list.
function _histKitNote(kit, total) {
  if (!total) return '';
  const ships = tab => typeof sftkShips !== 'function' || sftkShips(tab);
  const tabs = Object.keys(kit).sort((a, b) => kit[b] - kit[a]);
  return `<div class="ds-pk-note" id="dsHistKitNote">🧰 ${total.toLocaleString('en-US')} change${total === 1 ? '' : 's'} made with Toolkit tools ${total === 1 ? 'is' : 'are'} not listed here — each is in the tool that made it, with its ↩ Undo:
    ${tabs.map(t => ships(t)
      ? `<button class="ds-btn ds-btn-xs" data-hist-kit="${esc(t)}" title="Open ${esc(sftkHistoryTabLabel(t))} on its History">${esc(sftkHistoryTabLabel(t))} (${kit[t]})</button>`
      : `<span class="ds-chip" title="This build does not carry the tool">${esc(sftkHistoryTabLabel(t))} (${kit[t]})</span>`).join(' ')}
    <span class="ds-subtext">⬇ Export still includes them.</span></div>`;
}
// What 🗑 Clear All says before it runs: what goes, and that the Toolkit tools' changes are not part of it. PURE.
function _histClearAllBody(kitTotal) {
  const n = Number(kitTotal) || 0;
  const stay = n ? `The ${n.toLocaleString('en-US')} change${n === 1 ? '' : 's'} made with Toolkit tools ${n === 1 ? 'stays, with its' : 'stay, each with its'} ↩ Undo` : 'Changes made with Toolkit tools stay, each with its ↩ Undo';
  return `Deletes every deployment, rollback and Data Studio change listed here, the archived ones included, and the ↩ restore points kept for Roll back. Nothing in Salesforce is changed.
    <div class="ds-subtext" style="margin-top:8px">${stay} — clear them in the tool's own History.</div>`;
}
function _histWireKitNote() {
  document.querySelectorAll('[data-hist-kit]').forEach(b => b.addEventListener('click', () =>
    chrome.tabs.create({ url: chrome.runtime.getURL(`popup.html?tab=${encodeURIComponent(b.dataset.histKit)}&history=1`) })));
}

// PURE. The actions of a card as labelled groups — fix · undo · open · report — so a person finds the
// button by what they want to do (user 2026-10-27: "make sure the history page is understandable and
// intuitive to use with action groups"). A group with nothing in it is not drawn.
function _histActionsHtml(groups) {
  const gs = (groups || []).map(g => ({ ...g, buttons: (g.buttons || []).filter(Boolean) })).filter(g => g.buttons.length);
  if (!gs.length) return '';
  return `<div class="ds-hist-acts">${gs.map(g => `<span class="ds-hist-actg" title="${esc(g.title || '')}"><span class="ds-hist-actg-lbl">${esc(g.label)}</span>${g.buttons.join('')}</span>`).join('')}</div>`;
}

// The action groups of a deployment / rollback entry — the Deployment history card and the 🧾 History feed
// draw the same buttons (user 2026-10-28: "where is all the undo operations?" — on the feed too).
function _histRunGroups(run) {
  if (run && run.running === true) return [];   // still writing: nothing to continue, undo or report yet (the run ledger)
  let totalFailed = 0;
  for (const s of Object.values(run.summary || {})) totalFailed += (s.failedSourceIds || []).map(f => typeof f === 'string' ? f : f.id).filter(Boolean).length;
  const profExists = !!(run.profileId && _profiles.some(p => p.id === run.profileId));
  const isProbe    = run.kind === 'dryrun';
  const retryable  = totalFailed > 0 && profExists && !isProbe;   // a dry run has nothing to retry — it wrote nothing
  const isRecRun   = run.kind === 'reconcile' || isProbe;
  const isRollback = run.kind === 'rollback';
  const undoSt = (typeof sftkUndoCardState === 'function') ? sftkUndoCardState(run) : { show: false };
  return [
            { label: 'fix', title: 'Finish or repeat what this run did not do', buttons: [
              run.stopped && run.selected && profExists && !isProbe ? `<button class="ds-btn ds-btn-xs ds-btn-primary" data-dsaction="continueRun" data-arg="${esc(run.id)}" title="Open this deployment with the records you had ticked and the run did not reach ticked again — the scan decides which those are; nothing already written is touched.">▶ Continue</button>` : '',
              retryable ? `<button class="ds-btn ds-btn-xs ds-btn-primary" data-dsaction="retryFailed" data-arg="${esc(run.id)}" title="Open this deployment with the ${totalFailed} failed record(s) ticked under 🔴 Insert. Records that already succeeded are not touched.">↻ Retry failed (${totalFailed})</button>` : '',
            ] },
            { label: 'undo', title: 'Take back what this run wrote', buttons: [
              undoSt.show ? `<button class="ds-btn ds-btn-xs ${undoSt.disabled ? '' : 'ds-btn-danger'}" ${undoSt.disabled ? 'disabled' : ''} data-dsaction="rollbackRun" data-arg="${esc(run.id)}" title="${esc(undoSt.title || '')}">${esc(undoSt.label)}</button>${undoSt.disabled && undoSt.title ? `<span class="ds-hist-why">${esc(undoSt.title)}</span>` : ''}` : '',
              isRollback ? `<button class="ds-btn ds-btn-xs" data-dsaction="rollbackReport" data-arg="${esc(run.id)}" title="Every record this rollback deleted or restored, by name">📋 Which records</button>` : '',
            ] },
            { label: 'open', title: 'The deployment behind this run', buttons: [
              profExists && !isRecRun && !isRollback ? `<button class="ds-btn ds-btn-xs" data-dsaction="runAgain" data-arg="${esc(run.id)}" title="Open this deployment against the same target this run used. Nothing is selected for you.">↻ Run again</button>` : '',
              profExists && isRecRun ? `<button class="ds-btn ds-btn-xs" data-dsaction="openReconcile" data-arg="${esc(run.profileId)}" title="Open this deployment.">🚀 Deploy</button>` : '',
              profExists ? `<button class="ds-btn ds-btn-xs" data-dsaction="editProfile" data-arg="${esc(run.profileId)}" title="Open this deployment in the builder.">✏ Profile</button>` : '',
            ] },
            { label: 'report', title: 'A file of what happened, for your records', buttons: [
              `<button class="ds-btn ds-btn-xs" data-hist-export="${esc(run.id)}" title="Download this run as a JSON or CSV audit report — who deployed what, where, when, and what failed.">⬇ Report</button>`,
            ] },
          ];
}

// The action groups of a Toolkit tool's entry.
function _histToolGroups(run) {
  const st = (typeof sftkToolUndoState === 'function') ? sftkToolUndoState(run) : { show: false };
  return [
            { label: 'undo', title: 'Take back what this change wrote', buttons: [st.show ? `<button class="ds-btn ds-btn-xs ${st.disabled ? '' : 'ds-btn-danger'}" ${st.disabled ? 'disabled' : ''} data-dsaction="undoTool" data-arg="${esc(run.id)}" title="${esc(st.title || '')}">${esc(st.label)}</button>${st.disabled && st.title ? `<span class="ds-hist-why">${esc(st.title)}</span>` : ''}` : ''] },
            { label: 'report', title: 'A file of what happened, for your records', buttons: [`<button class="ds-btn ds-btn-xs" data-hist-export="${esc(run.id)}" title="Download this entry as a JSON audit report — what was written, where, when, and what the org showed.">⬇ Report</button>`] },
          ];
}

// For the 🧾 History feed (sftk-feed.js): the same groups, for any entry.
window.sftkHistActionsFor = function (run) {
  if (!run) return '';
  return _histActionsHtml(run.kind === 'tool' ? _histToolGroups(run) : _histRunGroups(run));
};
window.sftkHistExportOne = async function (id) {
  // the top bar's History also lists the Toolkit's archived entries, which this page's own two lists do not hold
  const run = _history.find(r => r.id === id) || (_archShown || []).find(r => r.id === id)
    || (typeof sftkHistoryAll === 'function' ? (await sftkHistoryAll().catch(() => [])).find(r => r && r.id === id) : null);
  if (run) _histShowRunExportModal(run);
  else if (typeof showToast === 'function') showToast('This entry is no longer in History. Close History and open it again to refresh the list.', 'warning');
};
window.sftkHistExportAll = function () { _histShowExportAllModal(); };

// PURE. One sentence for a run: what it did, where, and what failed.
// PURE. How many failed inserts of one object a card names: the list keeps the first 200 as objects (the rest are bare ids),
// the run counts them all (insertedFailed), a dry run counts them as refused. s = the summary of the object, listed = the objects of the list.
function sftkHistFailedInsCount(s, listed, probe) {
  const n = v => Number(v) || 0;
  return Math.max(Array.isArray(listed) ? listed.length : 0, n(s && s.insertedFailed), Array.isArray(s && s.failedSourceIds) ? s.failedSourceIds.length : 0, n(probe && probe.refused));
}
// PURE. The update half of a dry run's chip: what the dry run said about the updates of one object.
// u = run.probe.updates[obj] { probed, wouldWrite, refused, unchecked, sampledOf } → html, '' when none were checked.
function sftkHistProbeUpdateParts(u) {
  const n = k => Number(u && u[k]) || 0, f = v => Number(v).toLocaleString('en-US');
  if (!u || !(n('probed') || n('unchecked'))) return '';
  const parts = [`<span class="ds-rec-tag ds-rec-tag-upd">${f(n('wouldWrite'))} would be written</span>`];
  if (n('refused')) parts.push(`<span class="ds-rec-tag ds-rec-tag-fail">${f(n('refused'))} refused</span>`);
  if (n('unchecked')) parts.push(`<span class="ds-rec-tag" title="The dry run could not check these updates — its log says why.">${f(n('unchecked'))} not checked</span>`);
  return parts.join(' ');
}
// PURE. A run that followed a dry run of the same selection, side by side with it (owner 2026-12-02: "i want to see
// what the dry run gave and also see what went in the deploy"). The comparison was made at the end of the run and
// said in its log only; the card now holds it. run.dryCompare = { dryRunAt, same, rows: [{ obj, op, dryW, dryR,
// dryNotChecked, realW, realR, partial, same, onlyReal, onlyDry }] } (sftkDryVsReal).
function sftkHistDryCompareHtml(run, open) {   // open: the Deploy page shows it unfolded also when the two agree
  const c = run && run.dryCompare;
  if (!c || !Array.isArray(c.rows) || !c.rows.length) return '';
  const f = v => (Number(v) || 0).toLocaleString('en-US');
  const names = l => (l || []).slice(0, 5).map(x => `${esc(x.label || x.id)}${x.error ? ` <span class="ds-dep-muted">(${esc(String(x.error).replace(/\s+/g, ' ').slice(0, 110))})</span>` : ''}`).join(' · ') + ((l || []).length > 5 ? ` and ${(l || []).length - 5} more` : '');
  const row = r => {
    const why = [];
    if (r.partial) why.push('The dry run did not check every selected record.');
    if ((r.onlyReal || []).length) why.push(`Refused in the run and not in the dry run: ${names(r.onlyReal)}`);
    if ((r.onlyDry || []).length) why.push(`Refused in the dry run and not in the run: ${names(r.onlyDry)}`);
    return `<tr class="${r.same ? '' : 'ds-drycmp-diff'}">
        <th scope="row">${esc(r.obj)}</th><td>${esc(r.op)}</td>
        <td class="ds-drycmp-n">${f(r.dryW)}</td><td class="ds-drycmp-n">${f(r.dryR)}${r.dryNotChecked ? ` <span class="ds-dep-muted" title="Children of a refused parent: the dry run does not send them.">+ ${f(r.dryNotChecked)} not checked</span>` : ''}</td>
        <td class="ds-drycmp-n ds-drycmp-real">${f(r.realW)}</td><td class="ds-drycmp-n">${f(r.realR)}</td>
        <td>${r.same ? '<span class="ds-rec-tag ds-rec-tag-ins">same</span>' : '<span class="ds-rec-tag ds-rec-tag-fail">differs</span>'}${why.length ? `<div class="ds-drycmp-why">${why.join('<br>')}</div>` : ''}</td>
      </tr>`;
  };
  return `<details class="ds-hist-drycmp"${c.same && !open ? '' : ' open'}>
      <summary><b>Dry run and this run${c.dryRunAt ? `, dry run ${esc(timeAgo(c.dryRunAt))}` : ''}:</b> ${c.same ? 'the run did what the dry run said' : 'they differ'}</summary>
      <table class="ds-dupt ds-drycmp-t">
        <thead><tr><th scope="col" rowspan="2">Object</th><th scope="col" rowspan="2">Operation</th><th scope="colgroup" colspan="2">The dry run said</th><th scope="colgroup" colspan="2">The run did</th><th scope="col" rowspan="2">Result</th></tr>
          <tr><th scope="col">would be written</th><th scope="col">refused</th><th scope="col">written</th><th scope="col">refused</th></tr></thead>
        <tbody>${c.rows.map(row).join('')}</tbody>
      </table>
      ${c.same ? '' : '<div class="ds-drycmp-note">A dry run cannot see a record that duplicates another record of the same run, a rule that depends on records written earlier in the run, or a change made in the target since. To see how things stand now, scan again and run the dry run again.</div>'}
    </details>`;
}
function _histSentence(run) {
  const t = histRunTotals(run);
  const tgt = orgLabel(run.targetOrg || ''), src = orgLabel(run.sourceOrg || '');
  if (run.kind === 'dryrun') {
    const p = run.probe || {};
    const bad = (p.refused || 0) + (p.cascade || 0) + (p.unreached || 0) + (p.deep || 0);   // deep (2026-12-11): more object levels than one transaction takes
    // 2026-11-15: a stopped run names the selected total and what was never checked (sftkProbeReach / sftkProbeVerdict)
    const never = (p.unreached || 0) + (p.unbuilt || 0);
    const did = (p.unbuilt > 0 && p.selected > 0)
      ? `${(p.would || 0).toLocaleString('en-US')} of ${p.selected.toLocaleString('en-US')} selected record${p.selected === 1 ? '' : 's'} would be written${p.refused ? `, ${p.refused.toLocaleString('en-US')} refused` : ''}${p.cascade ? `, ${p.cascade.toLocaleString('en-US')} not checked` : ''}, ${never.toLocaleString('en-US')} never checked — the dry run stopped`
      : !p.probed ? 'nothing was checked — no insert was selected'
      : bad ? `${(p.would || 0).toLocaleString('en-US')} of ${p.probed.toLocaleString('en-US')} would be written${p.refused ? `, ${p.refused} refused` : ''}${p.cascade ? `, ${p.cascade} not checked` : ''}${p.unreached ? `, ${p.unreached} not reached` : ''}${p.deep ? `, ${p.deep} not checked (more than 5 object levels deep)` : ''}`
      : `every one of the ${p.probed.toLocaleString('en-US')} record${p.probed === 1 ? '' : 's'} would be written`;
    return `Dry run into ${tgt}: ${did}. Nothing was written.`;
  }
  // the run ledger: a run still writing, and a run that never reached its end (its counts were not saved)
  if (run.running === true) return `Deployment into ${tgt}: in progress.`;
  if (run.countsLost) return `Deployment into ${tgt}: ${run.stopped === 'closed' ? 'stopped when its page was closed' : 'interrupted — the browser, the extension or the computer stopped while it was writing'}. How many records it wrote was not saved; they are in ${tgt}. Salesforce finishes a Bulk upload it had already received, so give it a few minutes; then ↩ Roll back takes back what the run wrote, ▶ Continue deploys what is left.`;
  const isRb = run.kind === 'rollback';
  const parts = [];
  if (isRb) {
    if (t.deleted) parts.push(`deleted ${t.deleted.toLocaleString('en-US')} record${t.deleted === 1 ? '' : 's'} the run had created`);
    if (t.updated) parts.push(`restored ${t.updated.toLocaleString('en-US')} record${t.updated === 1 ? '' : 's'} it had overwritten`);
  } else {
    if (t.created) parts.push(`inserted ${t.created.toLocaleString('en-US')}`);
    const inSrc = t.updatedSource || 0;
    if (t.updated - inSrc > 0) parts.push(`updated ${(t.updated - inSrc).toLocaleString('en-US')}`);
    if (inSrc) parts.push(`updated ${inSrc.toLocaleString('en-US')} in ${src}`);
    if (t.deleted) parts.push(`deleted ${t.deleted.toLocaleString('en-US')}`);
    if (t.pulled)  parts.push(`pulled ${t.pulled.toLocaleString('en-US')} into ${src}`);
  }
  const did = parts.length ? parts.join(', ') : (run.status === 'failed' ? 'wrote nothing' : 'had nothing to write');
  const loN = isRb ? 0 : Object.values(histLeftOutByObj(run)).reduce((a, b) => a + b, 0);
  const lo = loN ? `${t.failed ? ',' : ' —'} ${loN.toLocaleString('en-US')} left out (their parent was not written)` : '';
  const fail = (t.failed ? ` — ${t.failed.toLocaleString('en-US')} failed` : '') + lo;
  // 'network' (2026-11-15): the connection to Salesforce dropped mid-run — said here, and ▶ Continue is offered
  const stop = run.stopped === 'pause' ? ' — paused before the end' : run.stopped === 'closed' ? ' — stopped when the page closed' : run.stopped === 'network' ? ' — stopped when the connection to Salesforce dropped' : '';
  return `${isRb ? 'Rollback' : 'Deployment'} ${isRb ? 'in' : 'into'} ${tgt}: ${did}${fail}${stop}.`;
}

// The "All deployments" filter options: profileId -> the deployment's name.
// 2026-11-14: a rollback carries its deployment's profileId but its own title
// ("↩ Rollback of X"), and History is newest-first, so the rollback used to
// name the option — one option that filters BOTH cards labelled as if it were
// only the rollback. The deployment's own name wins; when only rollbacks of it
// remain (the deployment run was purged), the prefix is stripped instead.
function _histProfileOptions(runs) {
  const RB = /^↩\s*Rollback of\s+/;
  const isRb = r => r.kind === 'rollback' || RB.test(r.profileName || '');
  const seen = new Map();
  const fromRun = new Set();
  for (const run of runs || []) {
    if (!run || !run.profileId) continue;
    const id = run.profileId;
    if (fromRun.has(id)) continue;
    if (!isRb(run)) { seen.set(id, run.profileName || 'Unnamed'); fromRun.add(id); continue; }
    if (!seen.has(id)) seen.set(id, (run.profileName || '').replace(RB, '').trim() || 'Unnamed');
  }
  return seen;
}

// A card's sections stay as the user left them over a redraw (owner 2026-12-23: a run finishing elsewhere, a
// filter or an undo redrew the list, and the "failed records" section being read snapped shut).
// The key: the card's run id, the section's class, and its place among the card's sections of that class.
function sftkHistSectionKey(cardId, cls, n) {
  return [cardId, String(cls || '').trim().split(' ').filter(Boolean).sort().join('.'), n].join('|');
}
function _histSections(fn) {
  document.querySelectorAll('.ds-history-card[data-hcard]').forEach(card => {
    const id = card.dataset.hcard; if (!id) return;
    const seen = {};
    card.querySelectorAll('details').forEach(d => { const c = d.className; seen[c] = (seen[c] || 0) + 1; fn(sftkHistSectionKey(id, c, seen[c]), d); });
  });
}
function _histSectionsTake() { const m = new Map(); try { _histSections((k, d) => m.set(k, d.open)); } catch (_) {} return m; }
function _histSectionsBack(m) { if (!m || !m.size) return; try { _histSections((k, d) => { if (m.has(k) && d.open !== m.get(k)) d.open = m.get(k); }); } catch (_) {} }
function renderHistory() {
  const split = (typeof sftkHistoryStudioSplit === 'function') ? sftkHistoryStudioSplit(_history) : { mine: _history, kit: {}, kitTotal: 0 };
  const hotIds = new Set(_history.map(h => h && h.id));   // an id the hot list holds is drawn once, from there
  const mineArch = _archShown.filter(r => r && !hotIds.has(r.id) && (typeof sftkHistoryToolTab !== 'function' || !sftkHistoryToolTab(r)));
  if (!split.mine.length && !mineArch.length) {
    setMain(`
      ${dsViewHeader({ icon: 'scroll', title: 'Deployment history' })}
      <div class="ds-empty-page">
        <div class="ds-empty-icon">${window.sftkCatSvg('sleep', 72)}</div>
        <div class="ds-empty-title">No transfers yet</div>
        <div class="ds-empty-sub">Run a transfer and the results will appear here.</div>
      </div>
      ${_histKitNote(split.kit, split.kitTotal)}
      <div id="dsArchBar" class="ds-pk-note" style="margin:0 auto;max-width:640px"></div>`);
    _histFillArchBar();
    _histWireKitNote();
    return;
  }

  const sorted = [...split.mine, ...mineArch].sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));

  // Apply filters (status chip + profile dropdown).
  const filtered = sorted.filter(run =>
    (!_histFilter.status || run.status === _histFilter.status) &&
    (!_histFilter.profileId || run.profileId === _histFilter.profileId)
  );

  // Distinct profiles present in history — for the filter dropdown. Uses the
  // run's own stored name so deleted profiles remain filterable.
  const profSeen = _histProfileOptions(sorted);

  const _openWas = _histSectionsTake();
  setTimeout(() => _histSectionsBack(_openWas), 0);
  setMain(`
    ${dsViewHeader({
      icon: 'scroll',
      title: 'Deployment history',
      // sorted is the full displayed set — the filter row below counts
      // against the same array, so the two numbers can never disagree.
      count: `${split.mine.length} run${split.mine.length !== 1 ? 's' : ''} retained${mineArch.length ? ` · 📦 ${mineArch.length} archived shown` : ''}`,
      actions: `<select id="dsRetentionDays" class="ds-select ds-select-sm" title="Runs older than this are purged automatically when the Studio opens">
          ${[[7, 'Keep 7 days'], [30, 'Keep 30 days'], [90, 'Keep 90 days'], [0, 'Keep forever']].map(([v, lbl]) =>
            `<option value="${v}" ${_settings.historyDays === v ? 'selected' : ''}>${lbl}</option>`).join('')}
        </select>
        <label style="display:flex;align-items:center;gap:5px;font-size:12px;cursor:pointer" title="Store only counts and errors — per-record ids and labels are stripped from history (record links in History cards stop working)">
          <input type="checkbox" id="dsCountsOnly" ${_settings.countsOnly ? 'checked' : ''}> counts only
        </label>
        <button class="ds-btn ds-btn-sm" id="dsHistExportAll" title="Download every retained run as a JSON or CSV audit file — for change-management records">⬇ Export</button>
        <button class="ds-btn ds-btn-sm" id="dsClearCached" title="Delete history, activity log, scan results, and cached Apex log bodies — org labels and settings stay">🧹 Clear cached org data</button>
        <button class="ds-btn ds-btn-danger ds-btn-sm" id="dsClearHistory">🗑 Clear All</button>`,
    })}
    <div class="ds-hist-intro">Every deployment and rollback, newest first — each card says what it did and offers what you can do next: <b>fix</b> what did not finish, <b>undo</b> it, <b>open</b> the deployment, or download a <b>report</b>. Changes made with Toolkit tools live in their tools; 🧾 <b>History</b> in the top bar shows everything together, by day.</div>
    <div class="ds-hist-filters">
      <div class="ds-hist-status-chips">
        ${[['', 'All'], ['success', '✅ success'], ['partial', '⚠ partial'], ['failed', '❌ failed']].map(([v, lbl]) =>
          `<button class="ds-btn ds-btn-xs ${_histFilter.status === v ? 'ds-btn-primary' : ''}" data-hist-status="${v}">${lbl}</button>`
        ).join('')}
      </div>
      <select id="dsHistProfile" class="ds-select ds-select-sm" style="max-width:260px">
        <option value="">All deployments</option>
        ${[...profSeen].map(([id, name]) =>
          `<option value="${esc(id)}" ${_histFilter.profileId === id ? 'selected' : ''}>${esc(name)}</option>`).join('')}
      </select>
      <span class="ds-hist-filter-count">${filtered.length} of ${sorted.length} run${sorted.length !== 1 ? 's' : ''}</span>
    </div>
    ${_histKitNote(split.kit, split.kitTotal)}
    ${!filtered.length ? `<div class="ds-seq-empty">No runs match the current filters.</div>` : ''}
    <div class="ds-history-list">
      ${filtered.map(run => {
        // Phase 3 — a change made by a Data Studio tool (kind 'tool': a pause
        // around a deployment, a picklist value…) has its own card: what was
        // written, what the org showed, and ↩ Undo. A TOOLKIT tool's change
        // is not in this list at all (see _histKitNote).
        if (run.kind === 'tool') return _histToolCard(run);
        // Aggregate failed source IDs across all objects in this run.
        // The retry button only appears when we actually have IDs to retry.
        const failedByObj = {};
        let totalFailed = 0;
        for (const [obj, s] of Object.entries(run.summary || {})) {
          const failedIds = (s.failedSourceIds || []).map(f => typeof f === 'string' ? f : f.id).filter(Boolean);
          if (failedIds.length) {
            failedByObj[obj] = failedIds;
            totalFailed += failedIds.length;
          }
        }
        const profExists = !!(run.profileId && _profiles.some(p => p.id === run.profileId));
        const retryable  = totalFailed > 0 && profExists;
        const isRecRun   = run.kind === 'reconcile';
        const isRollback = run.kind === 'rollback';
        const isProbe    = run.kind === 'dryrun';
        // ↩ one state function decides what the card offers (studio-undo.js).
        const undoSt = (typeof sftkUndoCardState === 'function') ? sftkUndoCardState(run) : { show: false };
        return `
        <div class="ds-history-card" data-hcard="${esc(run.id || '')}">
          <div class="ds-history-card-header">
            <span class="ds-run-status-badge ds-run-status-${run.status}">
              ${run.running === true ? '⏳ in progress' : `${run.status === 'success' ? '✅' : run.status === 'partial' ? '⚠' : '❌'} ${run.countsLost ? 'interrupted' : run.status}`}
            </span>
            <span class="ds-history-profile-name">${esc(run.profileName || 'Unknown profile')}</span>
            ${run.sequenceName && !isRollback ? `<span class="ds-chip" title="This run was one step of the sequence “${esc(run.sequenceName)}”. ↩ Roll back sequence undoes EVERY step of that sequence run, not only this one (live 2026-09-23).">🔗 step of “${esc(run.sequenceName)}”</span>` : ''}
            ${run._archived ? '<span class="ds-chip" title="Loaded from the 📦 on-PC archive (IndexedDB) — runs that aged past the 100-run hot cap live there instead of being deleted">📦 archived</span>' : ''}
            ${run.scheduledRun ? '<span class="ds-chip">📅 scheduled</span>' : ''}
            ${run.stopped === 'pause' ? '<span class="ds-chip" title="You paused this run; it stopped after the batch in flight. Nothing is half-written.">⏸ paused</span>' : run.stopped === 'closed' ? '<span class="ds-chip" title="The page was closed while this run was on; the engine stopped after the batch in flight. Nothing is half-written.">⏹ page closed</span>' : run.stopped === 'cancel' ? '<span class="ds-chip">⏹ cancelled</span>' : run.stopped === 'network' ? '<span class="ds-chip" title="The connection to Salesforce dropped while this run was on. What it wrote before that is listed below; ▶ Continue re-ticks the records it did not reach.">⚠ connection dropped</span>' : ''}
            <span class="ds-history-time">${timeAgo(run.startedAt)}</span>
          </div>
          ${_histActionsHtml(_histRunGroups(run))}
          <div class="ds-history-orgs">
            ${esc(orgLabel(run.sourceOrg || ''))} → ${esc(orgLabel(run.targetOrg || ''))}
            ${run.kind === 'reconcile' ? '<span class="ds-chip" style="margin-left:6px">⚖ reconcile</span>' : ''}
            ${isRollback ? '<span class="ds-chip" style="margin-left:6px" title="Deleted what a run created and restored what it overwrote, from the restore point taken before that run.">↩ rollback</span>' : ''}
            ${isProbe ? '<span class="ds-chip" style="margin-left:6px" title="A real write that Salesforce rolled back: every record was evaluated — validation rules, triggers, flows, duplicate rules — and nothing was kept.">🧪 dry run — nothing written</span>' : ''}
          </div>
          <div class="ds-hist-sentence">${esc(_histSentence(run))}</div>
          <div class="ds-history-summary">
            ${Object.entries(run.summary || {}).map(([obj, s]) => {
              // Transfer runs carry explicit per-DML counts (inserted/updated/
              // deleted). Transfer runs carry the legacy created/failed pair.
              // Show whichever set is populated so success detail is visible.
              if (isProbe) {
                const a = (run.probe && run.probe.byObj && run.probe.byObj[obj]) || s.probe || {};
                const parts = [`<span class="ds-rec-tag ds-rec-tag-ins">${(a.wouldWrite || 0).toLocaleString('en-US')} would be written</span>`];
                if (a.refused)   parts.push(`<span class="ds-rec-tag ds-rec-tag-fail">${a.refused.toLocaleString('en-US')} refused</span>`);
                if (a.cascade)   parts.push(`<span class="ds-rec-tag" title="Their parent would be refused, so they were never sent — a real run would not insert them either.">${a.cascade} not checked</span>`);
                if (a.earlier)   parts.push(`<span class="ds-rec-tag" title="They point at a record an earlier step of this run creates — its id does not exist inside one rolled-back transaction, so they were set aside.">${a.earlier} not checked (earlier step)</span>`);
                if (a.unreached) parts.push(`<span class="ds-rec-tag ds-rec-tag-fail" title="The rounds ran out before Salesforce got to these.">${a.unreached} not reached</span>`);
                if (a.deep)      parts.push(`<span class="ds-rec-tag ds-rec-tag-fail" title="With their parents these records span more than 5 object levels, the most Salesforce takes in one rolled-back transaction. Deploy the upper levels first, then run the dry run again.">${a.deep} not checked (too deep)</span>`);
                if (a.noLink)    parts.push(`<span class="ds-rec-tag" title="Child-first records are inserted before their parent and linked afterwards, so the dry run checked them without that link. Set the object to parent first to have the link checked.">${a.noLink} checked without their parent link</span>`);
                if (a.unbuilt)   parts.push(`<span class="ds-rec-tag ds-rec-tag-fail" title="Selected, but the dry run stopped before these records were put in a transaction — they were never checked.">${a.unbuilt.toLocaleString('en-US')} never checked</span>`);
                if (a.sampledOf) parts.push(`<span class="ds-rec-tag" title="This dry run checked only part of the selected records: the first 5,000 of each object, unless Every selected record was chosen in its dialog. To check them all, run the dry run again and choose Every selected record.">a sample of ${a.sampledOf.toLocaleString('en-US')}</span>`);
                // 2026-12-02: the updates a dry run checked were on the page ("4 would be refused") and not on this card (3)
                const up = sftkHistProbeUpdateParts(run.probe && run.probe.updates && run.probe.updates[obj]);
                const insShown = !up || Number(a.probed) > 0 || Number(a.unbuilt) > 0 || Number(a.unreached) > 0;
                return `<span class="ds-summary-chip"><strong>${esc(obj)}</strong> · ${insShown ? `${up ? '<span class="ds-hist-op">insert</span> ' : ''}${parts.join(' ')}` : ''}${up ? `${insShown ? ' · ' : ''}<span class="ds-hist-op">update</span> ${up}` : ''}</span>`;
              }
              const isRec = run.kind === 'reconcile' ||
                            s.inserted != null || s.updated != null || s.deleted != null || s.pulled != null;
              if (isRec) {
                const parts = [];
                if (s.inserted)      parts.push(`<span class="ds-rec-tag ds-rec-tag-ins">${s.inserted} inserted</span>`);
                if (s.connected)     parts.push(`<span class="ds-rec-tag ds-rec-tag-ins">🔗 ${s.connected} linked</span>`);
                if (s.relinked)      parts.push(`<span class="ds-rec-tag ds-rec-tag-upd">⇄ ${s.relinked} relinked</span>`);
                if (s.updated)       parts.push(`<span class="ds-rec-tag ds-rec-tag-upd">${s.updated} ${isRollback ? 'restored' : 'updated'}</span>`);
                if (s.overwritten)   parts.push(`<span class="ds-rec-tag ds-rec-tag-upd">${s.overwritten} updated</span>`);
                if (s.updatedSource) parts.push(`<span class="ds-rec-tag ds-rec-tag-pull">← ${s.updatedSource} updated in source</span>`);
                if (s.pulled)        parts.push(`<span class="ds-rec-tag ds-rec-tag-pull">← ${s.pulled} pulled</span>`);
                if (s.deleted)       parts.push(`<span class="ds-rec-tag ds-rec-tag-del">${s.deleted} deleted${s.deleteMode === 'hard' ? ' (hard)' : ''}</span>`);
                const failTot = (s.insertedFailed || 0) + (s.updatedFailed || 0) + (s.deletedFailed || 0) + (s.pulledFailed || 0) + (s.updatedSourceFailed || 0) + (s.connectFailed || 0) + (s.relinkFailed || 0) + (s.overwrittenFailed || 0);
                if (failTot)    parts.push(`<span class="ds-rec-tag ds-rec-tag-fail">${failTot} failed</span>`);
                const leftOut = histLeftOutByObj(run)[obj];
                if (leftOut)    parts.push(`<span class="ds-rec-tag" title="Their parent record was refused in this run, so they were not sent: a record is never written without its parent. They are still listed under Insert. Fix what refused the parent, then deploy again.">${leftOut.toLocaleString('en-US')} left out</span>`);
                if (s.notProcessed) parts.push(`<span class="ds-rec-tag ds-rec-tag-fail" title="The Bulk job was aborted when the run was cancelled — these records were not confirmed written.">${s.notProcessed} not confirmed</span>`);
                if (s.personContactsSkipped) parts.push(`<span class="ds-rec-tag" title="Salesforce creates the Contact behind each Person Account together with the Account and refuses a second one — these were left out on purpose.">👤 ${s.personContactsSkipped} Person Account contact(s) left out</span>`);
                if (s.viaBulk)  parts.push('<span class="ds-rec-tag" title="Written with one Bulk API 2.0 job instead of 200-record REST batches.">⚡ via Bulk API</span>');
                // 🎭 the PII policy's work on this run, and whether the audit found anything readable
                if (s.masked) {
                  const n = (s.masked.hashed || 0) + (s.masked.nulled || 0) + (s.masked.fixed || 0);
                  parts.push(`<span class="ds-rec-tag" title="Values data blending wrote in place of the real ones (${s.masked.hashed || 0} blended or pseudonymized, ${s.masked.nulled || 0} written empty, ${s.masked.fixed || 0} fixed).${s.maskedByField && typeof sftkPiiReportLines === 'function' ? esc('\nPer field, of the records read:\n' + sftkPiiReportLines(s.maskedByField, s.maskedOf).join('\n')) : ''}">🎭 ${n.toLocaleString('en-US')} treated</span>`);
                }
                if (s.piiAudit) {
                  const hits = Object.values(s.piiAudit.hits || {}).reduce((t, h) => t + (h.n || 0), 0);
                  parts.push(hits
                    ? `<span class="ds-rec-tag ds-rec-tag-fail" title="After the write, ${s.piiAudit.records} record(s) were read back: ${hits} value(s) outside the fields data blending covers still look like PII — roll the run back and widen the policy.">🔎 audit: ${hits} finding(s)</span>`
                    : `<span class="ds-rec-tag ds-rec-tag-ins" title="After the write, ${s.piiAudit.records} record(s) were read back and ${s.piiAudit.sampled} value(s) in ${s.piiAudit.fields} text field(s) checked: nothing that looks like PII outside the fields data blending covers.">🔎 audit clean</span>`);
                }
                // ↩ a rollback's verification state is part of the result, never a footnote.
                if (isRollback) parts.push(s.remaining === 0
                  ? '<span class="ds-rec-tag ds-rec-tag-ins" title="Re-read after the rollback: nothing from the run remains.">✓ verified</span>'
                  : s.remaining == null
                    ? '<span class="ds-rec-tag ds-rec-tag-fail" title="The verification re-read failed — the outcome was NOT confirmed.">unverified</span>'
                    : `<span class="ds-rec-tag ds-rec-tag-fail" title="Records that still differ from the restore point after the rollback.">${s.remaining} still differ</span>`);
                if (isRollback && s.leftAlone) parts.push(`<span class="ds-rec-tag" title="Deliberately not touched: created or edited after the run, or parents of records added later. They may still hold the run’s values.">${s.leftAlone} left alone</span>`);
                if (isRollback && s.stillGone) parts.push(`<span class="ds-rec-tag ds-rec-tag-del" title="${s.goneHard ? 'Hard-deleted by the run — gone permanently; a rollback cannot re-create them.' : 'Deleted by the run and not re-created by the rollback — restore them from the Recycle Bin within 15 days.'}">${s.stillGone} still gone${s.goneHard ? ' (permanent)' : ''}</span>`);
                if (isRollback && s.unconfirmed) parts.push(`<span class="ds-rec-tag ds-rec-tag-fail" title="A write got no per-record answer from Salesforce — it may or may not have been applied. The verification re-read is the truth.">${s.unconfirmed} unconfirmed</span>`);
                if (!parts.length) parts.push('<span class="ds-rec-tag">no changes</span>');
                return `<span class="ds-summary-chip"><strong>${esc(obj)}</strong> · ${parts.join(' ')}</span>`;
              }
              // B3 — bulk provenance (⚡) and the records an aborted Bulk job
              // left unconfirmed (⏸) belong on the chip: they are neither
              // created nor failed, and hiding them makes a cancelled run look
              // like a clean small run.
              // Upsert split: Salesforce says per row whether the upsert
              // CREATED or UPDATED — show both arms instead of lumping
              // updates in as inserts ("1850 inserted" over a pure-update
              // run, load test 2026-08-18).
              const hasSplit = s.upsertCreated != null || s.upsertUpdated != null;
              const chipTitle = [
                hasSplit ? `upsert: ${s.upsertCreated || 0} created · ${s.upsertUpdated || 0} updated`
                         : `${s.created || 0} created`,
                s.failed ? `${s.failed} failed` : '',
                // 2026-11-15: a thrown write call's records — neither created nor failed
                s.unconfirmed ? `${sftkRunUnconfirmedInfo(s).note.replace(/^, /, '')}${s.writeError ? ` — ${s.writeError}` : ''}` : '',
                s.notProcessed ? `${s.notProcessed} not confirmed written — the Bulk job was aborted when the run was cancelled` : '',
                s.personContactsSkipped ? `${s.personContactsSkipped} Person Account contact(s) left out — Salesforce creates them with the Account` : '',
                s.connected ? `${s.connected} linked to parent` : '',
                s.viaBulk ? 'written with one Bulk API 2.0 job' : '',
                // post-run re-read (engine, campaign 3): what the target showed AFTER the run
                s.verified ? (s.verified.found === s.verified.checked
                  ? `✓ ${s.verified.checked} re-read in the target after the run${s.verified.sampled ? ' (the first 2,000)' : ''}`
                  : `⚠ re-read after the run found ${s.verified.found} of ${s.verified.checked} written record(s)`) : "not re-read after the run — counts are Salesforce's answers to the writes",
              ].filter(Boolean).join(' · ');
              const verifiedMark = s.verified ? (s.verified.found === s.verified.checked ? ' ✓' : ` ⚠${s.verified.found}/${s.verified.checked}`) : '';
              const headCounts = hasSplit
                ? `${s.upsertCreated || 0}↑ ${s.upsertUpdated || 0}↻`
                : `${s.created || 0}↑`;
              return `<span class="ds-summary-chip" title="${esc(chipTitle)}">${esc(obj)}: ${headCounts}${verifiedMark}${s.failed ? ' '+s.failed+'✗' : ''}${s.unconfirmed ? ' '+s.unconfirmed+'?' : ''}${s.notProcessed ? ' '+s.notProcessed+'⏸' : ''}${s.personContactsSkipped ? ' '+s.personContactsSkipped+'👤' : ''}${s.connected ? ' '+s.connected+'🔗' : ''}${s.viaBulk ? ' <span style="opacity:.75">⚡ via Bulk API</span>' : ''}</span>`;
            }).join('')}${isProbe ? Object.keys((run.probe && run.probe.updates) || {}).filter(o => !(run.summary || {})[o]).map(o => { const up = sftkHistProbeUpdateParts(run.probe.updates[o]); return up ? `<span class="ds-summary-chip"><strong>${esc(o)}</strong> · <span class="ds-hist-op">update</span> ${up}</span>` : ''; }).join('') : ''}
          </div>
          ${sftkHistDryCompareHtml(run)}
          ${(() => {
            // Record links. Written records open in the TARGET org. Failed
            // records split by kind: failed UPDATES also open in the target
            // (the record exists — the PATCH was refused); failed INSERTS
            // open in the SOURCE org (nothing was created in the target).
            // Error messages show on hover.
            const tgtBase = String(run.tgtOrgUrl || run.targetOrg || '').replace(/\/+$/, '');
            const srcBase = String(run.srcOrgUrl || run.sourceOrg || '').replace(/\/+$/, '');
            const out = [];
            for (const [obj, s] of Object.entries(run.summary || {})) {
              if (tgtBase && s.targetRecords?.length) {
                // The links list is CAPPED at 200 (storage quota) — the label
                // must state the REAL write count, or "200 record(s) written"
                // reads as a partial run (load test 2026-08-18: user
                // "inserted only 200" over a fully successful 1,850-row job).
                const written = (s.created || 0) + (s.inserted || 0) + (s.updated || 0)
                  + (s.overwritten || 0) + (s.relinked || 0);   // pulled records are in the source, not in this list
                const capNote = written > s.targetRecords.length
                  ? ` (first ${s.targetRecords.length} listed)` : '';
                out.push(`
              <details class="ds-history-links">
                <summary>🔗 ${esc(obj)}: ${Math.max(written, s.targetRecords.length)} record(s) written — open in ${esc(orgLabel(tgtBase))}${capNote}</summary>
                <div class="ds-history-links-list">
                  ${s.targetRecords.map(tr =>
                    `<a href="${esc(tgtBase)}/${esc(tr.id)}" target="_blank" rel="noopener">${esc(tr.label || tr.id)}</a>`
                  ).join('')}
                </div>
              </details>`);
              }
              // ↩ a rollback entry names the org it wrote in (two-leg reconcile
              // rollbacks touch the source too) — link there, not blindly to the target.
              const failBase = s.orgUrl ? String(s.orgUrl).replace(/\/+$/, '') : tgtBase;
              if (failBase && s.failedRecords?.length) {
                const failedN = Math.max(s.failedRecords.length, (s.updatedFailed || 0) + (s.overwrittenFailed || 0) + (isRollback ? (s.deletedFailed || 0) : 0));
                out.push(`
              <details class="ds-history-links ds-history-links-failed">
                <summary>✗ ${esc(obj)}: ${failedN} failed ${isRollback ? 'rollback write(s)' : 'update(s)'} — open in ${esc(orgLabel(failBase))}${failedN > s.failedRecords.length ? ` (first ${s.failedRecords.length} listed)` : ''}</summary>
                <div class="ds-history-links-list">
                  ${s.failedRecords.map(fr =>
                    `<a href="${esc(failBase)}/${esc(fr.id)}" target="_blank" rel="noopener" title="${esc(fr.error || '')}">${esc(fr.label || fr.id)}</a>`
                  ).join('')}
                </div>
              </details>`);
              }
              const failedIns = (s.failedSourceIds || []).filter(f => f && typeof f === 'object' && f.id);
              if (srcBase && failedIns.length) {
                // the list is cut at 200: the label says the real count (seen live 2026-12-19: "200 failed" of 250)
                const insN = sftkHistFailedInsCount(run.kind === 'dryrun' ? {} : s, failedIns, run.kind === 'dryrun' && run.probe && run.probe.byObj ? run.probe.byObj[obj] : null);
                out.push(`
              <details class="ds-history-links ds-history-links-failed">
                <summary>✗ ${esc(obj)}: ${insN.toLocaleString('en-US')} ${run.kind === 'dryrun' ? 'would be refused' : insN === 1 ? 'failed insert' : 'failed inserts'} — open the SOURCE record in ${esc(orgLabel(srcBase))}${insN > failedIns.length ? ` (first ${failedIns.length} listed)` : ''}</summary>
                <div class="ds-history-links-list">
                  ${failedIns.map(fr =>
                    `<a href="${esc(srcBase)}/${esc(fr.id)}" target="_blank" rel="noopener" title="${esc(fr.error || '')}">${esc(fr.label || fr.id)}</a>`
                  ).join('')}
                </div>
              </details>`);
              }
            }
            return out.join('');
          })()}
          ${(run.errors || []).length ? (() => {
            // Friendly rendering (U1): every raw error string goes through
            // sftkFriendlyError → plain-language message + hint; skipped-field
            // notes collapse into one per-field list instead of arrow walls.
            const parsed = run.errors.map(e => sftkFriendlyError(e));
            const notes  = parsed.filter(p => p.kind === 'note');
            const fails  = parsed.filter(p => p.kind === 'error');
            const skips  = notes.filter(n => n.type === 'skipped-fields');
            const otherNotes = notes.filter(n => n.type !== 'skipped-fields');

            // ── T11b: the DATA behind each failure ────────────────────────
            // The engine attaches `fields:[{field, sent|absent}]` to every
            // failed record whose error named a field, so a group can show
            // WHAT was pushed, not just that something was rejected.
            // Index them by the engine's own raw error line ("Account: <msg>")
            // — the exact string the deduper grouped on, minus its "(×N)"
            // suffix — so a record's values land under its own error and
            // nowhere else.
            const srcLinkBase = String(run.srcOrgUrl || run.sourceOrg || '').replace(/\/+$/, '');
            const rawKey = t => String(t == null ? '' : t)
              .replace(/^[⚠❌✖✕]\s*/, '').replace(/\s*\(×\d+\)\s*$/, '').trim();
            const valuesByRaw = new Map();
            for (const [obj, s] of Object.entries(run.summary || {})) {
              for (const fr of (s.failedSourceIds || [])) {
                if (!fr || typeof fr !== 'object') continue;
                if (!Array.isArray(fr.fields) || !fr.fields.length) continue;
                const k = rawKey(`${obj}: ${fr.error || ''}`);
                if (!valuesByRaw.has(k)) valuesByRaw.set(k, []);
                valuesByRaw.get(k).push(fr);
              }
            }

            // Identical failures collapse into one row with a count.
            // `raws` keeps every raw line the group swallowed so the values
            // above can be looked up — grouping behaviour itself is unchanged.
            const failGroups = new Map();
            for (const f of fails) {
              const g = failGroups.get(f.message);
              if (g) { g.count += f.count; g.raws.push(rawKey(f.raw)); }
              else failGroups.set(f.message, { ...f, raws: [rawKey(f.raw)] });
            }

            // Renders "Acme Corp — tried to write BillingState = "TX"" rows
            // under one grouped error. Capped; the cap is always stated.
            const VALUE_ROWS = 5;
            const valueBlock = (g) => {
              const recs = [];
              const seen = new Set();
              for (const k of (g.raws || [])) {
                for (const fr of (valuesByRaw.get(k) || [])) {
                  if (fr.id && seen.has(fr.id)) continue;
                  if (fr.id) seen.add(fr.id);
                  recs.push(fr);
                }
              }
              if (!recs.length) return '';
              const shown = recs.slice(0, VALUE_ROWS);
              const rows = shown.map(fr => {
                const bits = (fr.fields || []).filter(Boolean).map(fd => (fd.absent || fd.sent == null)
                  ? `<code>${esc(fd.field)}</code> <span style="opacity:.75">was not sent at all (no value in the payload)</span>`
                  : `tried to write <code>${esc(fd.field)}</code> = <code>${esc(String(fd.sent))}</code>`
                ).join(' · ');
                const label = esc(fr.label || fr.id || 'record');
                const link  = (srcLinkBase && fr.id)
                  ? `<a href="${esc(srcLinkBase)}/${esc(fr.id)}" target="_blank" rel="noopener">${label}</a>`
                  : label;
                return `<div style="padding:2px 0 2px 14px;font-size:11.5px;line-height:1.5">${link} — ${bits}</div>`;
              }).join('');
              const more = recs.length > shown.length
                ? `<div style="padding:2px 0 2px 14px;font-size:11.5px;opacity:.75">…and ${recs.length - shown.length} more record(s) with the same error.</div>`
                : '';
              // Honest about the OTHER cap: the engine only captures values for
              // the first 200 failures of an object (storage quota), so a group
              // of 5 000 will legitimately have fewer value rows than ×N.
              const partial = g.count > recs.length
                ? `<div style="padding:2px 0 2px 14px;font-size:11.5px;opacity:.75">Values were captured for ${recs.length} of the ${g.count} record(s) that hit this error.</div>`
                : '';
              return `<div style="margin:4px 0 2px">${rows}${more}${partial}</div>`;
            };

            const summary = [];
            if (fails.length) summary.push(`${fails.length} error${fails.length !== 1 ? 's' : ''}`);
            if (notes.length) summary.push(`${notes.length} note${notes.length !== 1 ? 's' : ''}`);

            const skipBlock = skips.length ? `
              <div class="ds-err-skipblock">
                <div class="ds-err-skiphead">⚠ Fields not copied (mapping issues) — records themselves were still written:</div>
                ${skips.flatMap(n => n.fields || []).map(f => `
                  <div class="ds-err-fieldrow"><code>${esc(f.field)}</code><span class="ds-err-fieldreason">${esc(f.reason)}</span></div>`).join('')}
                ${sftkSkipHints(skips).map(h => `<div class="ds-err-hint">💡 ${esc(h)}</div>`).join('')}
              </div>` : '';

            const failBlock = [...failGroups.values()].map(f => `
              <div class="ds-history-err-row" title="${esc(f.raw)}">❌ ${esc(f.object ? f.object + ': ' : '')}${esc(f.message)}${f.count > 1 ? ` <span class="ds-err-count">×${f.count}</span>` : ''}${f.phase ? ` <span class="ds-err-phase">${run.kind === 'dryrun' ? 'in the dry run — would be refused' : `while ${esc(f.phase)}`}</span>` : ''}
                ${valueBlock(f)}
                ${f.hint ? `<div class="ds-err-hint">💡 ${esc(f.hint)}</div>` : ''}
              </div>`).join('');

            const noteBlock = otherNotes.map(n => `
              <div class="ds-history-note-row" title="${esc(n.raw)}">${/^ℹ/.test(n.message) ? '' : '⚠ '}${esc(n.message)}
                ${n.hint ? `<div class="ds-err-hint">💡 ${esc(n.hint)}</div>` : ''}
              </div>`).join('');

            return `
            <details class="ds-history-errors${fails.length ? '' : ' ds-history-errors--notes'}">
              <summary>${summary.join(' · ')}</summary>
              ${failBlock}
              ${skipBlock}
              ${noteBlock}
              <details class="ds-err-raw"><summary>raw lines (for support / copy-paste)</summary>
                ${run.errors.map(e => `<div class="ds-err-rawline">${esc(e)}</div>`).join('')}
              </details>
            </details>`;
          })() : ''}
        </div>`;
      }).join('')}
    </div>
    <div id="dsArchBar" class="ds-pk-note" style="margin-top:10px"></div>
  `);
  _histFillArchBar();

  // Retention controls (Security S5)
  eid('dsRetentionDays')?.addEventListener('change', async e => {
    _settings.historyDays = parseInt(e.target.value, 10) || 0;
    await storageSaveSettings();
    showToast(_settings.historyDays
      ? `History older than ${_settings.historyDays} days will be purged on load`
      : 'History is kept forever', 'info');
  });
  eid('dsCountsOnly')?.addEventListener('change', async e => {
    _settings.countsOnly = e.target.checked;
    await storageSaveSettings();
    if (_settings.countsOnly) {
      await storageSaveHistory();   // strips existing entries immediately
      try {
        await sftkArchRewrite(_historyStripCountsOnly);   // the older runs, archived on this PC
        _historyStripCountsOnly(_archShown);
        showToast('Counts-only mode on — record names and ids stripped from history', 'warning');
      } catch (err) {
        showToast(`Counts-only mode on, but the older archived runs could not be changed (${(err && err.message) || err}). They still hold record names and ids: 🧹 Clear cached org data removes them.`, 'error', 12000);
      }
      renderHistory();
    } else {
      showToast('Counts-only mode off — future runs keep record links', 'info');
    }
  });
  eid('dsClearCached')?.addEventListener('click', () => {
    sftkDialog({
      title: `🧹 Clear cached org data`,
      sev: 'red',
      bodyHtml: `
        Deletes everything cached <em>about your orgs' data</em>:
        <ul style="margin:8px 0 8px 18px;font-size:12.5px">
          <li>all run history (${_history.length} entries)</li>
          <li>all deployment scan results (record ids + match keys)</li>
          <li>remembered match pairs (🧠 match memory — record-id pairs learned from transfers and Match Review)</li>
          <li>activity log and cached Apex log bodies</li>
          <li>the flow dependency cache, Field Cleaner undo snapshots and field-dependency scans, and the last scheduled drift result</li>
          <li>↩ restore points taken before data deployments (record images kept on this PC for Roll back)</li>
        </ul>
        Deployment configurations, org labels, read-only locks, and settings are kept.
      `,
      actions: [{ label: `Cancel`, kind: 'secondary', attrs: 'data-dsaction="closeModal"' }, { id: 'dsConfirmClearCached', label: `Clear cached data`, kind: 'danger' }],
    });
    eid('dsConfirmClearCached')?.addEventListener('click', async () => {
      closeModal();
      _history = [];
      _activityLog = {};
      let scans = 0;
      for (const p of _profiles) if (p.lastScan) { delete p.lastScan; scans++; }
      // M3c — match memory holds record-id pairs about org data → S5 scope.
      let mems = 0;
      for (const p of _profiles) if (p.matchMemory) { delete p.matchMemory; mems++; }
      const all = await chrome.storage.local.get(null);
      // Every key holding data ABOUT THE ORGS, not configuration. Prefix-matched
      // so per-org/per-field variants are caught too. QA 2026-07-29: the button
      // promised "everything cached about your orgs' data" while leaving the
      // v1.1.0 dependency cache, Field Cleaner's undo snapshots (full flow /
      // layout / FlexiPage metadata) and the drift result behind.
      const ORG_DATA_PREFIXES = [
        'apex_log_viewer_',   // raw Apex log bodies
        'sftk_dep_cache',     // flow dependency map per org
        'fc_fix_snapshots',   // Field Cleaner undo: full metadata of edited components
        'fc_dep|',            // per-org/per-field dependency scans
        'sftk_orghealth',     // Org health: the last answer of each check, per org
        'ds_scans', 'ds_scan_results',
        'sftk_debug_entries', 'sftk_debug_meta',   // captured API calls (already sid-redacted)
      ];
      const cachedKeys = Object.keys(all).filter(k => ORG_DATA_PREFIXES.some(p => k.startsWith(p)));
      if (cachedKeys.length) await chrome.storage.local.remove(cachedKeys);
      // The in-memory dependency map would otherwise keep serving the data we
      // just deleted from disk until the popup is reopened.
      try { window.DependencyMap?.clearCache?.(); } catch (_) {}
      _histArchReset();
      await Promise.all([
        storageSaveHistory(),
        storageSaveProfiles(),
        chrome.storage.local.set({ ds_activity_log: {} }),
        (typeof sftkArchClear === 'function') ? sftkArchClear() : Promise.resolve(),
        (typeof sftkUndoStoreClear === 'function') ? sftkUndoStoreClear() : Promise.resolve(),
        sftkFcSweep({ all: true }),
      ]);
      showToast(`Cleared: history, ${scans} scan result${scans !== 1 ? 's' : ''}, match memory on ${mems} deployment${mems !== 1 ? 's' : ''}, activity log, ${cachedKeys.length} cached org-data entr${cachedKeys.length !== 1 ? 'ies' : 'y'}`, 'success');
      renderHistory();
    });
  });

  eid('dsClearHistory')?.addEventListener('click', () => {
    sftkDialog({
      title: `Clear History`,
      sev: 'red',
      bodyHtml: _histClearAllBody((typeof sftkHistoryStudioSplit === 'function') ? sftkHistoryStudioSplit(_history).kitTotal : 0),
      actions: [{ label: `Cancel`, kind: 'secondary', attrs: 'data-dsaction="closeModal"' }, { id: 'dsConfirmClearHistory', label: `Clear All`, kind: 'danger' }],
    });
    eid('dsConfirmClearHistory')?.addEventListener('click', async () => {
      closeModal();
      // QA 1.1 #6: "all" is everything THIS page lists. A Toolkit tool's changes are not listed here and each
      // carries its own ↩ Undo, so they stay — in the list and in the 📦 archive.
      const keepKit = window.sftkHistoryStudioClearKeep, archDrop = window.sftkHistoryArchDrop;   // sftk-history.js
      if (typeof keepKit !== 'function' || typeof archDrop !== 'function') {
        showToast('History was not cleared: this page could not tell its own runs from the changes made with Toolkit tools. Reload Data Studio and try again.', 'error', 7000);
        return;
      }
      _history = keepKit(_history);
      _histArchReset();
      await archDrop(e => !sftkHistoryToolTab(e));   // "all" includes this page's runs in the 📦 archive
      if (typeof sftkUndoStoreClear === 'function') await sftkUndoStoreClear();   // …and the ↩ restore points
      await sftkFcSweep({ all: true });                                            // …and every run's before/after list
      await storageSaveHistory();
      renderHistory();
    });
  });

  _histWireKitNote();
  // Filter wiring — status chips + profile dropdown re-render the list.
  document.querySelectorAll('[data-hist-status]').forEach(b =>
    b.addEventListener('click', () => { _histFilter.status = b.dataset.histStatus; renderHistory(); }));
  eid('dsHistProfile')?.addEventListener('change', e => {
    _histFilter.profileId = e.target.value; renderHistory();
  });

  // E2 — audit exports: per-run ⬇ Report + full-history ⬇ Export.
  eid('dsHistExportAll')?.addEventListener('click', _histShowExportAllModal);
  document.querySelectorAll('[data-hist-export]').forEach(b =>
    b.addEventListener('click', () => {
      const run = _history.find(r => r.id === b.dataset.histExport)
        || _archShown.find(r => r.id === b.dataset.histExport);
      if (run) _histShowRunExportModal(run);
    }));
}

// ── Phase 3: a tool entry's card (sftk-history.js) ──────────────────────
// One line per write, the verdict icon in front (✅ verified · ⚠ accepted
// but not confirmed · ❌ refused), the org, and the ↩ Undo button whose
// state comes from sftkToolUndoState — disabled buttons say why.
function _histToolCard(run) {
  const st = (typeof sftkToolUndoState === 'function') ? sftkToolUndoState(run) : { show: false };
  const what = Array.isArray(run.what) ? run.what : [];
  const icon = w => w.info ? 'ℹ' : w.ok ? '✅' : w.accepted ? '⚠' : '❌';
  const st4 = run.status === 'success' ? '✅' : run.status === 'partial' ? '⚠' : '❌';
  return `
        <div class="ds-history-card ds-history-card-tool" data-hcard="${esc(run.id || '')}">
          <div class="ds-history-card-header">
            <span class="ds-run-status-badge ds-run-status-${esc(run.status)}">${st4} ${esc(run.status)}</span>
            <span class="ds-history-profile-name">${esc(run.profileName || run.tool || 'change')}</span>
            <span class="ds-chip" title="A change made by a Toolkit tool — not a data deployment.">🧰 ${esc(run.tool || 'tool')}</span>
            ${run.undoOf ? '<span class="ds-chip" title="This entry is the undo of an earlier tool change.">↩ undo</span>' : ''}
            ${run._archived ? '<span class="ds-chip" title="Loaded from the 📦 on-PC archive (IndexedDB).">📦 archived</span>' : ''}
            <span class="ds-history-time">${timeAgo(run.startedAt)}</span>
          </div>
          ${_histActionsHtml(_histToolGroups(run))}
          <div class="ds-history-orgs">${esc(orgLabel(run.targetOrg || ''))}</div>
          <div class="ds-hist-what">
            ${what.length ? what.map(w => `<div class="ds-hist-what-line">${icon(w)} ${esc(w.text || w.describe)}</div>`).join('') : '<div class="ds-hist-what-line">— nothing was written</div>'}
            ${run.toolUndo && run.toolUndo.none ? `<div class="ds-hist-what-line ds-subtext">↩ no undo: ${esc(run.toolUndo.none)}</div>` : ''}
            ${run.toolUndo && run.toolUndo.done ? `<div class="ds-hist-what-line ds-subtext">↩ ${run.toolUndo.done.ok ? 'undone and verified' : 'undo attempted — not every step confirmed'} on ${esc(run.toolUndo.done.at)}</div>` : ''}
          </div>
        </div>`;
}

// ↩ Undo on a tool entry: the shared dialog (word UNDO, the org's name when
// it is treated as production), the steps through the write discipline, a
// History entry for the undo, the original marked. sftk-history.js does it;
// this only shows the sentence and repaints.
window.undoTool = async function(id) {
  if (typeof sftkHistoryUndo !== 'function') return;
  // QA 1.1 #39: a card loaded from the 📦 archive is not in the hot list — hand its entry in, or the undo answers
  // "no longer in History" under an enabled button.
  const held = _histArchHeld(_history, _archShown, id);
  const r = await sftkHistoryUndo(id, held ? { entry: held } : {});
  if (r.cancelled) return;
  if (held && r.entry) _histArchAfterUndo(_history, _archShown, r.entry);
  showToast(r.text, r.ok ? 'success' : 'warning', r.ok ? 6000 : 9000);
  if (typeof _currentView === 'undefined' || _currentView === 'history') renderHistory();
};

// ── E2: audit-export UI (impure — modal, blob download) ─────────

// Client-side blob download, same pattern as studio-compare's CSV export.
// No server round-trip — the file never leaves the machine.
function _histDownload(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url  = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// {url → label} for every org URL appearing in the given runs.
function _histLabelsMap(runs) {
  const labels = {};
  for (const r of runs) {
    for (const u of [r.srcOrgUrl, r.sourceOrg, r.tgtOrgUrl, r.targetOrg]) {
      if (u && !labels[u]) labels[u] = orgLabel(u);
    }
  }
  return labels;
}

// The apostrophe-prefix disclosure — shown in BOTH export modals because the
// guard alters cell contents, and silent alteration of an audit file is
// exactly what the honesty rule forbids.
const _HIST_CSV_GUARD_NOTE =
  'CSV cells starting with = + − @ are prefixed with an apostrophe (\') so spreadsheets treat them as text instead of executing them as formulas.';

function _histShowRunExportModal(run) {
  const srcUrl = run.srcOrgUrl || run.sourceOrg || '';
  const tgtUrl = run.tgtOrgUrl || run.targetOrg || '';
  const srcLabel = orgLabel(srcUrl);
  const tgtLabel = orgLabel(tgtUrl);
  const { header, rows, notes } = histRunToCsvRows(run, {
    countsOnly: !!_settings.countsOnly, sourceLabel: srcLabel, targetLabel: tgtLabel,
  });
  const oi = header.indexOf('outcome');
  const recordRows = rows.filter(r => /^(?:written|deleted|restored|failed-)/.test(String(r[oi]))).length;
  const fnameBase = histExportFilename(run);
  sftkDialog({
      title: `⬇ Run report`,
      sev: 'neutral',
      bodyHtml: `
      <div><strong>${esc(run.profileName || 'Unknown profile')}</strong> · ${esc(run.status || '')} · ${esc(run.startedAt || 'undated')}</div>
      <div style="opacity:.85;margin-top:2px">${esc(srcLabel)} → ${esc(tgtLabel)}</div>
      <div style="margin-top:8px">
        <strong>JSON</strong> — the full audit record: timestamps, org URLs + labels, per-object counts, error details with field/value context, dry-run and Bulk-API flags.<br>
        <strong>CSV</strong> — ${recordRows
          ? `${recordRows} record-level row(s) (one per record outcome), plus explicit note rows for anything not stored.`
          : 'no record-level rows are available for this run — the CSV states why per object instead of being silently empty.'}
      </div>
      ${notes.length ? `<div style="margin-top:8px;opacity:.85">${notes.map(n => `<div>⚠ ${esc(n)}</div>`).join('')}</div>` : ''}
      <div style="margin-top:8px;opacity:.7">${esc(_HIST_CSV_GUARD_NOTE)}</div>
      <div style="margin-top:4px;opacity:.7">Files: <code>${esc(fnameBase)}.json</code> / <code>.csv</code></div>
    `,
      actions: [{ label: `Cancel`, kind: 'secondary', attrs: 'data-dsaction="closeModal"' }, { id: 'dsRunExportCsv', label: `⬇ CSV`, kind: 'secondary' }, { id: 'dsRunExportJson', label: `⬇ JSON`, kind: 'primary' }],
    });
  eid('dsRunExportJson')?.addEventListener('click', async () => {
    const payload = histExportPayload([run], _settings, { labels: _histLabelsMap([run]), fullChanges: await sftkFcLoad([run.id]) });
    _histDownload(`${fnameBase}.json`, JSON.stringify(payload, null, 2), 'application/json');
    closeModal();
    showToast('Run report exported (JSON)', 'success', 3000);
  });
  eid('dsRunExportCsv')?.addEventListener('click', () => {
    _histDownload(`${fnameBase}.csv`, histCsvSerialize(header, rows), 'text/csv;charset=utf-8');
    closeModal();
    showToast(`Run report exported (CSV, ${rows.length} row(s))`, 'success', 3000);
  });
}

// ── 📦 Archive bar (user 2026-08-11: "auto download, and auto display it
// from PC storage — we can hit limits there very fast") ──────────────────
// Runs that age past the 100-run hot cap move to IndexedDB (sftk-archive.js)
// instead of being deleted; this bar surfaces them: count, load-older
// pagination into the same card list, and a full export that walks the
// entire archive. Filled async — IndexedDB never blocks first paint.
async function _histFillArchBar() {
  const bar = eid('dsArchBar');
  if (!bar || typeof sftkArchCount !== 'function') return;
  let total = 0;
  try { total = await sftkArchCount(); } catch (_) { return; }
  if (!total) { bar.innerHTML = ''; bar.style.display = 'none'; return; }
  bar.style.display = '';
  const remaining = Math.max(0, total - _archShown.length - _archDup);
  bar.innerHTML = `📦 <strong>${total}</strong> older run${total !== 1 ? 's' : ''} archived on this PC
    <span class="ds-subtext">(IndexedDB — outside the extension's ~10MB quota; runs land here instead of being deleted when they age past the 100-run cap)</span>${_archShown.length ? ` · ${_archShown.length} shown above` : ''}
    ${remaining ? `<button class="ds-btn ds-btn-xs" id="dsArchLoad" style="margin-left:8px">⬇ Show ${Math.min(50, remaining)} older</button>` : ''}
    <button class="ds-btn ds-btn-xs" id="dsArchExport" style="margin-left:4px"
      title="Download ONE JSON audit file containing the retained runs above plus every archived run">⬇ Export all (incl. archive)</button>`;
  eid('dsArchLoad')?.addEventListener('click', async () => {
    try {
      // the first page is the newest of the archive; each next one continues below the oldest row read so far
      const page = await sftkArchList(_archBound, 50);
      const t = _histArchTake(_history, _archShown, page, _archBound);
      _archShown.push(...t.add); _archDup += t.dup; _archBound = t.bound;
      if (!page.length) {
        _archDup = Math.max(_archDup, total - _archShown.length);   // nothing older is left to offer
        showToast('The archive holds no older run than the ones shown.', 'info', 4000);
      }
      renderHistory();
    } catch (e) {
      showToast(`Could not read the archive: ${e?.message || e}`, 'error', 5000);
    }
  });
  eid('dsArchExport')?.addEventListener('click', async () => {
    try {
      // One cursor walk gets everything — no pagination seams to lose
      // same-second entries between pages.
      const arch = await sftkArchList(null, 1e9);
      const entries = _histExportAllEntries(arch, _history);
      const nowIso = new Date().toISOString();
      const stamp = sftkLocalStamp();   // the file is named with the local day and time
      const payload = histExportPayload(entries, _settings, { labels: _histLabelsMap(entries), nowIso, fullChanges: await sftkFcLoad(entries.map(h => h.id)) });
      _histDownload(`sftk-history-full-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json');
      showToast(`Exported ${entries.length} run(s) — retained + archived`, 'success', 4000);
    } catch (e) {
      showToast(`Archive export failed: ${e?.message || e}`, 'error', 5000);
    }
  });
}

function _histShowExportAllModal() {
  const sorted = [..._history].sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
  const days = _settings.historyDays || 0;
  const nowIso = new Date().toISOString();
  const stamp = sftkLocalStamp();   // the file is named with the local day and time
  // HONESTY: state exactly what the file will and will not contain — the
  // current retention setting decides what was already purged.
  const retentionLine = days > 0
    ? `Exporting the ${sorted.length} run(s) currently retained. Runs older than ${days} day(s) were already purged per your ${days}-day retention setting and are NOT in this export.`
    : `Exporting the ${sorted.length} run(s) currently retained. Retention is set to "keep forever", so nothing has been purged by age.`;
  sftkDialog({
      title: `⬇ Export run history`,
      sev: 'neutral',
      bodyHtml: `
      <div>${esc(retentionLine)}</div>
      <div style="margin-top:4px;opacity:.85">This exports the RETAINED (newest 100) runs only — runs past that cap live in the 📦 on-PC archive; use "⬇ Export all (incl. archive)" in the 📦 bar below the History cards (a group’s "details" in 🧾 History) to get everything in one file.</div>
      ${_settings.countsOnly ? `<div style="margin-top:4px;opacity:.85">⚠ Counts-only mode is ON: entries carry counts and errors but no per-record ids or labels.</div>` : ''}
      <div style="margin-top:8px">
        <strong>JSON</strong> — every retained run in full detail (an array, one element per run).<br>
        <strong>CSV</strong> — one summary row per run: status, orgs, per-run totals, error count.
      </div>
      <div style="margin-top:8px;opacity:.7">${esc(_HIST_CSV_GUARD_NOTE)}</div>
    `,
      actions: [{ label: `Cancel`, kind: 'secondary', attrs: 'data-dsaction="closeModal"' }, { id: 'dsHistExportAllCsv', label: `⬇ CSV`, kind: 'secondary' }, { id: 'dsHistExportAllJson', label: `⬇ JSON`, kind: 'primary' }],
    });
  eid('dsHistExportAllJson')?.addEventListener('click', async () => {
    const payload = histExportPayload(sorted, _settings, { labels: _histLabelsMap(sorted), nowIso, fullChanges: await sftkFcLoad(sorted.map(h => h.id)) });
    _histDownload(`sftk-history-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json');
    closeModal();
    showToast(`History exported (JSON, ${sorted.length} run(s))`, 'success', 3000);
  });
  eid('dsHistExportAllCsv')?.addEventListener('click', () => {
    const { header, rows } = histHistoryCsvRows(sorted, { countsOnly: !!_settings.countsOnly });
    _histDownload(`sftk-history-${stamp}.csv`, histCsvSerialize(header, rows), 'text/csv;charset=utf-8');
    closeModal();
    showToast(`History exported (CSV, ${rows.length} run(s))`, 'success', 3000);
  });
}

