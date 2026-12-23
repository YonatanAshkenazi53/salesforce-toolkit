'use strict';
// ════════════════════════════════════════════════════════════════
// RECONCILE (Phase 3A) — one screen to review + fix sync state
// ════════════════════════════════════════════════════════════════
// Three columns from profile.lastScan:
//   missing in target → push (insert)
//   drift             → push source values (overwrite) or skip
//   only in target    → delete from target
// Root object only in v1. Bulk actions execute in one Run with a
// confirmation modal before any destructive delete.

window.openReconcile = function(profileId, targetUrl) {
  const p = _profiles.find(x => x.id === profileId) || null;
  if (!p) { _reconcileProfile = null; renderReconcile(); return; }
  // Campaign 4 phase 2 (user 2026-10-01): a deployment has ONE pair, its
  // last-used one, picked on the Deploy page from the orgs open in Chrome.
  // A caller that names another target (a History "run again" against a
  // different org, the All-open-orgs ⚖) simply moves the pair — no clone, no
  // chooser, no `pair_` copy that broke the way back from a parents-first
  // step. The old scan is for the old pair: the page asks to read again.
  if (targetUrl && _orgKey(targetUrl) !== _orgKey(p.targetOrg || '')) {
    if (_orgKey(targetUrl) === _orgKey(p.sourceOrg || '')) {
      showToast('Source and target must be two different orgs. Pick another org for one of them.', 'warning', 3500);
    } else {
      const prevTgt = p.targetOrg;
      p.targetOrg = targetUrl;
      // 2026-11-15: the owner fallback is a User Id of the old target — never carried to another org.
      if (typeof sftkOwnerFallbackForTarget === 'function' && sftkOwnerFallbackForTarget(p, prevTgt)) {
        showToast('Target changed — the owner fallback user belonged to the old target and was cleared. Pick one again in the deployment\'s owner settings.', 'warning', 7000);
      }
      delete p.sourcePinned; delete p.targetOrgs; delete p._srcCrownMoved;
      try { storageSaveProfiles(); } catch (_) {}
    }
  }
  _reconcileProfile = p;
  document.querySelectorAll('.ds-nav-btn').forEach(b => b.classList.remove('active'));
  document.querySelector('[data-view="profiles"]')?.classList.add('active');
  // ✨ Deploy view (beta) — the switch on Data Deployment decides which page a
  // deployment opens in. Off (the default) → exactly the classic page.
  _currentView = (typeof sftkDeployViewOn === 'function' && sftkDeployViewOn()) ? 'deploy' : 'reconcile';
  renderReconcile();
  // A saved deployment is never scanned unasked: the page says "Read both
  // orgs now" when its scan does not match the pair (budget-first).
};

// Module-scope selection sets so re-renders (after an action) preserve picks
// where it makes sense. Reset when the profile changes.
// Transfer selection state. Buckets:
//   push      — sourceIds, insert into target ("in source only")
//   overwrite — sourceIds, update TARGET with source values ("drift" →)
//   updSrc    — sourceIds, update SOURCE with target values ("drift" ←, 3B v2)
//   pull      — targetIds, insert into source ("in target only", Phase 3B)
//   del       — targetIds, delete from target ("in target only")
// Mutually exclusive pairs (picking one auto-clears the other):
//   overwrite/updSrc per drift row, pull/del per target-only row.
let _recSel = { push: new Set(), overwrite: new Set(), updSrc: new Set(), del: new Set(), pull: new Set() };
let _recLastProfileId = null;
// Auto-refresh guard: `${profileId}|${runId}` of the newest run already
// re-scanned for — pins the run id so a failing scan can't refresh-loop.
let _recAutoRefreshKey = '';
// ⛓ Parent-gap advisor cache — probe once per (profile, scan), reuse the
// rendered banner on repaints so navigation doesn't re-query the target.
let _recParentGapKey  = '';
let _recParentGapHtml = '';
// Auto-verify attempts — `${key}|${refObj}` scanned in the background once
// per (profile, scan); a failed scan falls back to the manual button
// instead of retrying forever.
let _recParentGapChecked = new Set();
// What the advisor's probe found for the CURRENT scan — consulted by
// runReconcile as a RUN GATE (user 2026-08-10: "the recommendation to sync
// parents first is not strong enough"): doomed = empty parent behind a
// REQUIRED field (inserts guaranteed to fail); empties = lookups that
// would land null. Keyed to profile+scan so a stale verdict never gates.
let _recParentGapState = null;   // { key, doomed: [obj], empties: [obj] }
// Session-wide sync verdicts: `${srcKey}|${tgtKey}|${objType}` → { missing,
// changed, extra, at }. EVERY fresh reconcile scan deposits its verdict here,
// and every surface that mentions a parent object reads it — so once the
// parents have been scanned anywhere, the Builder rows and the parents-first
// panel SHOW "✓ in sync" instead of making the user click to find out
// (user 2026-08-10: "since the parents are synced we need to show it").
let _parentSyncVerdicts = {};
function sftkParentSyncKey(srcOrg, tgtOrg, obj) {
  return `${sftkOrgKey(srcOrg)}|${sftkOrgKey(tgtOrg)}|${obj}`;
}
// Verdicts PERSIST (user 2026-08-10: "i want it to update after the correct
// insert of a parent tree", without clicking) — the flow is run → post-run
// auto-rescan → deposit → every later render shows it; storage makes that
// survive reloads, and saved profiles' lastScans hydrate pairs scanned in
// earlier sessions. Newest runAt wins everywhere.
let _parentSyncLoaded = false;
async function sftkParentSyncLoad() {
  if (_parentSyncLoaded) return;
  _parentSyncLoaded = true;
  try {
    const d = await chrome.storage.local.get('sftk_parent_sync');
    for (const [k, v] of Object.entries(d?.sftk_parent_sync || {})) {
      if (!_parentSyncVerdicts[k] || (v?.at || '') > (_parentSyncVerdicts[k].at || '')) _parentSyncVerdicts[k] = v;
    }
  } catch (_) { /* storage unavailable — session map still works */ }
  try {
    for (const pr of (_profiles || [])) {
      const s = pr?.lastScan;
      if (!s || s.status !== 'success' || !s.objectType) continue;
      const src = s.sourceOrg || pr.sourceOrg, tgt = s.targetOrg || pr.targetOrg;
      if (!src || !tgt) continue;
      const k = sftkParentSyncKey(src, tgt, s.objectType);
      if (!_parentSyncVerdicts[k] || (s.runAt || '') > (_parentSyncVerdicts[k].at || '')) {
        _parentSyncVerdicts[k] = { missing: (s.missingInTarget || []).length,
          changed: (s.changed || []).length, extra: (s.onlyInTarget || []).length, ambiguous: (s.ambiguous || []).length, at: s.runAt };
      }
    }
  } catch (_) { /* hydration is best-effort */ }
}
function sftkParentSyncPut(srcOrg, tgtOrg, obj, v) {
  try {
    const k = sftkParentSyncKey(srcOrg, tgtOrg, obj);
    // Newest runAt wins EVERYWHERE — the two load paths above already
    // enforce this, but the runtime write path didn't, so re-rendering an
    // OLD reconcile (every accordion toggle re-renders) resurrected a stale
    // verdict over a fresher one — a stale "in sync" could green-light a
    // parents-first step whose parents were freshly missing (QA sweep
    // 2026-08-10). Ties keep the existing entry: same scan, same verdict.
    const prev = _parentSyncVerdicts[k];
    if (prev && (v?.at || '') <= (prev.at || '')) return;
    _parentSyncVerdicts[k] = v;
    chrome.storage.local.set({ sftk_parent_sync: _parentSyncVerdicts });
  } catch (_) { /* advisory map only */ }
}

// 🗂 "I want a new tab or something — show the ACTUAL records" (user
// 2026-08-11): the in-sync fold's key list wasn't enough. Opens the matched
// records as a real table — field VALUES read fresh from the source org
// (never from the scan snapshot), one row per pair, links to both orgs.
// Columns: the match key field(s) + up to 6 mapped fields; if a mapped field
// no longer exists the fetch falls back to key columns only.
async function sftkShowInSyncRecords(p, scan) {
  const rowsAll = (scan?.identical || []).filter(r => r.sourceId);
  const CAP = 500;
  const rows = rowsAll.slice(0, CAP);
  const tgtBySrc = {};
  rowsAll.forEach(r => { tgtBySrc[r.sourceId] = r.targetId; });
  const objType = scan?.objectType || p?.tree?.objectType || '';
  showModal(`
    <div class="ds-modal-header">🟢 In-sync records — ${esc(objType)} <span style="font-weight:400;font-size:12px;opacity:.75">${esc(orgLabel(p.sourceOrg))} ↔ ${esc(orgLabel(p.targetOrg))}</span></div>
    <div class="ds-modal-body" id="dsInSyncBody" style="max-height:62vh;overflow:auto;font-size:12px">Reading live values from the source org…</div>
    <div class="ds-modal-footer">
      <span style="margin-right:auto;font-size:11px;opacity:.75">${rowsAll.length > CAP ? `first ${CAP} of ${rowsAll.length} pairs — the scan count is the truth` : `${rowsAll.length} pair(s)`} · values are read LIVE, not replayed from the scan</span>
      <button class="ds-btn" data-dsaction="closeModal">Close</button>
    </div>`);
  const body = eid('dsInSyncBody');
  if (!body) return;
  try {
    const sess = await getOrgSession(p.sourceOrg);
    if (!sess?.sid) {
      body.innerHTML = `<div class="ds-drift-compare-err">Source org not open — open ${esc(orgLabel(p.sourceOrg))} in a Chrome tab.</div>`;
      return;
    }
    const keyFields = (scan?.matching?.fields?.length ? scan.matching.fields : [p?.tree?.matchField || 'Name']);
    const mapped = Object.keys(p?.tree?.fieldMappings || {}).filter(f => f && f !== 'Id').slice(0, 6);
    const wanted = [...new Set(['Id', ...keyFields, ...mapped])];
    const ids = rows.map(r => r.sourceId);
    const fetchWith = async (flds) => {
      const out = [];
      for (let i = 0; i < ids.length; i += 200) {
        const lit = ids.slice(i, i + 200).map(id => `'${id}'`).join(',');
        const q = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
          query: `SELECT ${flds.join(',')} FROM ${objType} WHERE Id IN (${lit})` });
        if (q?.error) throw new Error(q.error);
        out.push(...(q.records || []));
      }
      return out;
    };
    let used = wanted, recs;
    try { recs = await fetchWith(wanted); }
    catch (_) { used = [...new Set(['Id', ...keyFields])]; recs = await fetchWith(used); }
    const cols = used.filter(f => f !== 'Id');
    const cell = v => { const s = v == null ? '' : String(v); return `<td style="padding:3px 8px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(s)}">${esc(s)}</td>`; };
    const rhref = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
    body.innerHTML = `<div style="overflow:auto"><table style="border-collapse:collapse;width:100%">
      <thead><tr>${cols.map(c => `<th style="text-align:left;padding:3px 8px;border-bottom:1px solid var(--border,#3A3F4B);position:sticky;top:0;background:var(--card,#20232B)">${esc(c)}</th>`).join('')}
        <th style="border-bottom:1px solid var(--border,#3A3F4B)"></th></tr></thead>
      <tbody>${recs.map(r => `<tr>
        ${cols.map(c => cell(r[c])).join('')}
        <td style="white-space:nowrap;padding:3px 8px"><a href="${rhref(p.sourceOrg, r.Id)}" target="_blank" rel="noopener">source ↗</a>${tgtBySrc[r.Id] ? ` · <a href="${rhref(p.targetOrg, tgtBySrc[r.Id])}" target="_blank" rel="noopener">target ↗</a>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>`;
  } catch (e) {
    body.innerHTML = `<div class="ds-drift-compare-err">Could not read the records: ${esc(e?.message || String(e))}</div>`;
  }
}

// 📎 Move the files SELECTED in the Synced tab — the direct path when the
// records are already in sync and only attachments differ ("you said run
// transfer but there's nothing to run", user 2026-08-11). Reuses the
// engine's file pass via SFTK_TRANSFER_FILES with a per-file checksum
// filter; the post-move rescan re-runs the file comparison so the tab
// tells the truth without another click.
let _fileMoveInFlight = false;
// How many records a run inserts, each record ONCE. The same object can stand at two places of the tree (Case under
// Account and Case under Contact, or Account under Account), and a record ticked under both is written once: the
// engine leaves out a record this run already wrote. Adding up the branches counted it twice everywhere on the page.
//   rootObj, rootIds — the root object and the ids inserted at the root · childActs — [{ node, groupA, groupB, groupC }]
//   → { perObj: { object: records }, childTotal: records that are not the root's own } PURE.
function sftkRecUniqueInserts(rootObj, rootIds, childActs) {
  const by = new Map();
  const add = (o, ids) => { let s = by.get(o); if (!s) by.set(o, s = new Set()); for (const id of (ids || [])) s.add(id); };
  add(rootObj, rootIds);
  const rootN = by.get(rootObj).size;
  for (const a of (childActs || [])) add(a.node.objectType || a.node.childSObject, [...(a.groupA || []), ...(a.groupB || []), ...(a.groupC || [])]);
  const perObj = {}; let total = 0;
  for (const [o, s] of by) { perObj[o] = s.size; total += s.size; }
  return { perObj, childTotal: total - rootN };
}
async function sftkMoveSelectedFiles(p, scan, opts = {}) {
  const fd = scan?.fileDrift;
  if (!fd || !_recFileSel.size) return;
  if (_fileMoveInFlight) return;   // checkbox handlers re-arm the button mid-flight
  // PII fail-closed — file bodies cannot be masked, so an active policy
  // blocks EVERY file write path, this direct move included (same gate the
  // engine's files pass and the relink path enforce; QA sweep 2026-08-16
  // found this path hard-coding piiActive=false).
  if (Object.keys(p?.piiPolicy || {}).length) {
    showToast('📎 blocked: a PII policy is active on this deployment and file bodies cannot be blended (fail-closed). Upload the files in the target by hand if they are needed there.', 'error', 6000);
    return;
  }
  // The scan must describe THIS pair — org identity, not object identity,
  // is what a crown move / ring-follow rewrite changes under an open view.
  if ((scan.sourceOrg && sftkOrgKey(scan.sourceOrg) !== sftkOrgKey(p.sourceOrg || ''))
      || (scan.targetOrg && sftkOrgKey(scan.targetOrg) !== sftkOrgKey(p.targetOrg || ''))) {
    showToast('📎 blocked: this file list came from a different org pair — rescan first.', 'error', 6000);
    return;
  }
  const idMap = {}; const only = {};
  for (const r of (fd.rows || [])) {
    for (const f of (r.files || [])) {
      if (_recFileSel.has(`${r.sourceId}|${f.checksum}`)) {
        idMap[r.sourceId] = r.targetId;
        (only[r.sourceId] = only[r.sourceId] || []).push(f.checksum);
      }
    }
  }
  if (!Object.keys(idMap).length) return;
  if (window._sftkRunActive) { showToast('📎 A run is in progress. Wait until it ends, then move the files.', 'warning', 5000); return; }
  if (typeof window.sftkOrgLocked === 'function' && window.sftkOrgLocked(p.targetOrg)) {
    showToast(`📎 Writes to ${orgLabel(p.targetOrg)} are locked. Unlock it in Connected Orgs, then move the files.`, 'error', 6000);
    return;
  }
  const btn = opts.btn || eid('dsRecMoveFiles');
  const nSel = Object.values(only).reduce((n, l) => n + l.length, 0);
  const gate = await sftkOrgWriteGate(p.targetOrg, _orgs);
  if (gate.production) {
    const ok = await sftkConfirmDestructive({ icon: '📎', title: `Copy ${nSel} file${nSel === 1 ? '' : 's'} into ${orgLabel(p.targetOrg)}`,
      items: [{ label: `${nSel} file${nSel === 1 ? '' : 's'} on ${Object.keys(idMap).length} ${scan.objectType || ''} record(s)`, sub: 'added to the matched records; nothing is replaced or deleted' }],
      reversibility: 'permanent',
      revOverride: { html: 'The files are added and stay there. To take one back, delete it on its record.', needsCheckbox: false },
      confirmLabel: '📎 Move the files', production: { label: gate.label } });
    if (!ok) return;
  }
  if (btn) { btn.disabled = true; btn.textContent = '⏳ moving…'; }
  _fileMoveInFlight = true;
  // The move is a run of the worker (2026-12-20): this port keeps it alive, lets ⏹ Stop reach it, and ends it
  // after the file in flight when this page closes.
  const port = typeof _openRunPort === 'function' ? _openRunPort(null) : null;
  const stopClick = e => { e.stopPropagation(); try { port && port.postMessage({ cmd: 'cancel' }); } catch (_) { /* the move has ended */ } if (btn) { btn.disabled = true; btn.textContent = '⏹ stopping after this file…'; } };
  try {
    const [srcSess, tgtSess] = await Promise.all([getOrgSession(p.sourceOrg), getOrgSession(p.targetOrg)]);
    if (!srcSess?.sid || !tgtSess?.sid) {
      showToast('Open both orgs in Chrome tabs to move files.', 'error', 5000);
      if (btn) { btn.disabled = false; btn.textContent = `📎 Move ${nSel} selected`; }
      return;
    }
    if (btn && port) { btn.disabled = false; btn.textContent = '⏹ Stop moving'; btn.title = 'Stops after the file being copied now. The files not copied stay listed.'; btn.addEventListener('click', stopClick, true); }
    const res = await sendBg({ type: 'SFTK_TRANSFER_FILES',
      objType: scan.objectType || p.tree?.objectType,
      srcOrgUrl: srcSess.orgUrl, srcSid: srcSess.sid,
      tgtOrgUrl: tgtSess.orgUrl, tgtSid: tgtSess.sid,
      piiActive: Object.keys(p?.piiPolicy || {}).length > 0,
      idMap, only });
    // another run holds the worker: nothing was moved, and the line says what to do
    if (res?.busy) { showToast(`📎 ${res.error}`, 'warning', 9000); if (btn) { btn.disabled = false; btn.textContent = `📎 Move ${nSel} selected`; } return; }
    if (res?.error) throw new Error(res.error);
    const s = res?.stats || {};
    showToast(`📎 ${s.copied || 0} file(s) moved${s.linksCreated ? ` · ${s.linksCreated} link(s)` : ''}${s.skippedExisting ? ` · ${s.skippedExisting} already existed` : ''}${s.failed ? ` · ${s.failed} FAILED` : ''}`,
      s.failed ? 'warning' : 'success', 5500);
    // what was refused, by name: a count alone says nothing to do
    if ((res.errors || []).length) showToast(`📎 ${res.errors.slice(0, 3).join(' · ')}${res.errors.length > 3 ? ` · and ${res.errors.length - 3} more` : ''}. Move them again; if one is refused again, upload it in the target by hand.`, 'error', 12000);
    for (const id in only) for (const c of only[id]) _recFileSel.delete(`${id}|${c}`);   // another object's ticks stay
    if (opts.after) { await opts.after(); return; }
    await window.refreshProfileState?.(p.id);
    renderReconcile();
  } catch (e) {
    showToast(`📎 move failed: ${e?.message || String(e)}. Try again; if it stays, reload the tabs of both orgs.`, 'error', 6000);
    if (btn) { btn.disabled = false; btn.textContent = `📎 Move ${nSel} selected`; }
  } finally {
    _fileMoveInFlight = false;
    if (btn) { btn.removeEventListener('click', stopClick, true); btn.title = ''; }
    try { port && port.disconnect(); } catch (_) { /* already closed */ }
  }
}

// Ring tiles refresh from ANY fresh scan of the pair, not just from runs —
// the user aligned the orgs via console Apex + a manual re-scan and the
// ring kept showing a 44-minute-old "21" (2026-08-10: "still in sync but
// not in sync"). Guarded: only when the ring's golden source IS this
// profile's source, so a tile scanned from a different golden org is
// never overwritten.
function sftkRingTileFromScan(p) {
  try {
    const fs = p?.lastScan;
    if (!p || p.ephemeral || !fs || fs.status !== 'success' || !p.ringScans) return;
    if (typeof _ring === 'undefined' || !_ring?.sourceUrl) return;
    if (sftkOrgKey(_ring.sourceUrl) !== sftkOrgKey(p.sourceOrg)) return;
    if (typeof _ringScanKey !== 'function') return;
    const rk = _ringScanKey(p.targetOrg);
    if (!p.ringScans[rk]) return;
    // Freshest wins here too — a ▶ Sync Plan may have JUST written a newer
    // ringScans summary that this profile-scan deposit must not roll back
    // (QA sweep 2026-08-10; same law as sftkRingCellPick on the read side).
    const prev = p.ringScans[rk];
    if (prev.runAt && fs.runAt
        && new Date(prev.runAt).getTime() > new Date(fs.runAt).getTime()) return;
    p.ringScans[rk] = { runAt: fs.runAt,
      missing: (fs.missingInTarget || []).length,
      changed: (fs.changed || []).length,
      extra:   (fs.onlyInTarget || []).length, ambiguous: (fs.ambiguous || []).length,
      status:  'success',
      ...(fs.fileDrift && !fs.fileDrift.error && fs.fileDrift.records ? { fileMiss: fs.fileDrift.records } : {}),
      ...(fs.fileDrift?.error ? { fileErr: true } : {}) };
    storageSaveProfiles();
  } catch (_) { /* tile refresh is best-effort */ }
}
// Child-aware reconcile (v2: children + grandchildren; Insert, Relink,
// Overwrite drift, Delete extras). Selections and UI state are keyed by tree
// pathKey ('0', '1', '0.1' for grandchildren, …).
let _recChildSel      = {};   // pathKey → { push:Set(sourceIds), relink:Set(targetIds), overwrite:Set(sourceIds), del:Set(targetIds) }
let _recOrderOverride = {};   // pathKey → 'childFirst' (run-scoped; absent = node's own order)
let _recChildOpen     = {};   // pathKey → bool (accordion expanded)
// Delete mode for the reconcile "In target only" column.
//   'recycle' — DELETE → Recycle Bin (recoverable 15 days)
//   'hard'    — DELETE then SOAP emptyRecycleBin (permanent)
let _recDeleteMode = 'recycle';
// 📎 Synced-tab file selection — `${sourceId}|${checksum}` keys. Cleared
// after a successful move AND on profile switch (renderReconcile's reset
// block): the keys carry no target component, so pairs sharing a source
// org would otherwise inherit each other's selections.
let _recFileSel = new Set();

// ── T7 — phantom State/Country drift note ────────────────────────────────
// runDiffScan drops field differences where BOTH orgs hold the same
// `${field}Code` and only the label differs: the target org has State &
// Country Picklists enabled and rewrites the label from the code on every
// write. Those rows are in "in sync", NOT in drift — say so out loud, because
// silently hiding a difference is exactly the kind of thing that erodes trust.
function sftkPhantomDriftNote(scan) {
  const n = scan?.phantomFields || 0;
  if (!n) return '';
  return `<div class="ds-rec-child-info" style="border-left:3px solid #6366f1;padding-left:8px;margin:6px 0"
    title="Salesforce owns the State/Country LABEL when State &amp; Country Picklists are enabled: on every write it re-derives BillingState from BillingStateCode. If the source says 'TX' and the target labels that code 'Texas', pushing 'TX' is normalized straight back to 'Texas' — or rejected with &quot;There's a problem with this state…&quot;. The row would show as drift forever.">
    ≡ ${n} field difference${n === 1 ? '' : 's'} ignored — State/Country <strong>label</strong> rewritten by the target org
    (same underlying code on both sides). ${n === 1 ? 'It is' : 'They are'} not counted as drift because an overwrite
    could <strong>never</strong> make ${n === 1 ? 'it' : 'them'} converge — the target's State &amp; Country Picklists
    re-derive the label from the code on every write. Rows with no other differences are counted as in sync.
  </div>`;
}

// ── T6 — picklist readiness note (above the buckets) ─────────────────────
// scan.picklistGaps = [{ field, tgtField, missing[], missingTotal, affected,
// multi, restricted, valuesTruncated, distinctCapped }]. Every cap and every
// failure is stated; the check NEVER claims a clean bill of health it didn't
// earn (picklistGapsError = it couldn't run at all).
function sftkPicklistGapNote(scan, tgtOrgUrl, objectType) {
  if (!scan) return '';
  const gaps = scan.picklistGaps || [];
  const err  = scan.picklistGapsError;
  if (err) {
    return `<div class="ds-rec-child-info" style="border-left:3px solid #f59e0b;padding-left:8px;margin:6px 0">⚠ Picklist readiness could <strong>not</strong> be checked for ${esc(objectType || '')} (${esc(String(err))}) — this is inconclusive, not clean. A record can still fail on a missing picklist value.</div>`;
  }
  if (!gaps.length) return '';
  const cap    = scan.picklistGapsCap || null;
  const tgtLbl = typeof orgLabel === 'function' ? orgLabel(tgtOrgUrl || '') : String(tgtOrgUrl || 'the target org');
  const totalVals = gaps.reduce((a, g) => a + (g.missingTotal || (g.missing || []).length), 0);
  const rows = gaps.map((g, i) => {
    const shown  = g.missing || [];
    const more   = Math.max(0, (g.missingTotal || shown.length) - shown.length);
    const first  = shown[0] || '';
    const rename = g.field !== g.tgtField ? `<span class="ds-drift-compare-rename"> → ${esc(g.tgtField)}</span>` : '';
    const consequence = g.restricted
      ? 'restricted picklist — the write is rejected'
      : 'unrestricted picklist — Salesforce may accept the value but it will not appear in the list';
    return `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:4px 0 4px 4px">
      <code style="font-weight:600">${esc(g.field)}${rename}</code>
      <span style="color:var(--subtext)">${g.multi ? '(multi-select)' : ''}</span>
      <span>→ ${shown.map(v => `<span class="ds-diff-chip ds-diff-drift" style="margin-right:3px">${esc(v)}</span>`).join('')}${more ? `<span style="color:var(--subtext)">+${more} more</span>` : ''}</span>
      <span style="color:var(--subtext)">· ${g.affected} record(s) affected · ${esc(consequence)}</span>
      ${typeof window.sftkOpenPicklistFix === 'function' ? `<button class="ds-btn ds-btn-xs" data-recpl-fix="${i}"
        data-pl-org="${esc(tgtOrgUrl || '')}" data-pl-obj="${esc(objectType || '')}"
        data-pl-field="${esc(g.tgtField || g.field)}" data-pl-value="${esc(first)}"
        title="Open the Picklist Manager on ${esc(tgtLbl)} for ${esc(objectType || '')}.${esc(g.tgtField || g.field)}, pre-filled with &quot;${esc(first)}&quot;.">🎚 Fix in Picklist Manager</button>`
        : `<span class="ds-subtext" title="Setup → Object Manager → ${esc(objectType || '')} → Fields &amp; Relationships → ${esc(g.tgtField || g.field)} → Values → New">add the value in ${esc(tgtLbl)}: Setup → Object Manager → ${esc(objectType || '')} → ${esc(g.tgtField || g.field)} → Values</span>`}
    </div>`;
  }).join('');
  const capNote = cap ? `<div style="color:var(--subtext);font-size:11.5px;margin-top:4px">
      Capped check — examined ${cap.fieldsExamined} of ${cap.fieldsTotal} picklist field(s) and ${cap.recordsExamined} of ${cap.recordsTotal} record(s);
      up to ${cap.valueCap} distinct value(s) per field, ${cap.reportCap} listed. There may be more gaps than shown.
    </div>` : '';
  return `<div class="ds-rec-child-info" style="border-left:3px solid #f59e0b;padding-left:8px;margin:6px 0">
    <div>⚠ <strong>${totalVals} value(s)</strong> used by these records don't exist in <strong>${esc(tgtLbl)}</strong>'s picklist — the records will fail or drop the field.</div>
    ${rows}
    <div style="color:var(--subtext);font-size:11.5px;margin-top:4px">Checked against the target's field-level picklist values only — record-type availability and dependent-picklist controlling values are <strong>not</strong> checked, so a listed value can still be unavailable to a given record type.</div>
    ${capNote}
  </div>`;
}

// Shared click wiring for every 🎚 Fix in Picklist Manager button on screen
// (root + child sections). window.sftkOpenPicklistFix is owned by the Picklist
// Manager; call it defensively — if it isn't loaded, say so instead of doing
// nothing.
function sftkWirePicklistFixButtons() {
  document.querySelectorAll('[data-recpl-fix]').forEach(btn => btn.addEventListener('click', (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    const arg = {
      orgUrl: btn.dataset.plOrg || '',
      object: btn.dataset.plObj || '',
      field:  btn.dataset.plField || '',
      value:  btn.dataset.plValue || ''
    };
    if (typeof window.sftkOpenPicklistFix !== 'function') {
      showToast('The Picklist Manager is not part of this build — add the value in Salesforce Setup (Object Manager → the field → Values).', 'warning', 7000);
      return;
    }
    try { window.sftkOpenPicklistFix(arg); }
    catch (e) { showToast(`Couldn't open the Picklist Manager: ${e?.message || e}. Reload this page and try again, or add the value in Salesforce Setup (Object Manager → the field → Values).`, 'error', 6000); }
  }));
}

// Selection belongs to ONE deployment pair. _recFileSel MUST reset too: its
// keys are source-side only (`sourceId|checksum`), so two pairs sharing a
// source org produce IDENTICAL keys — a selection made for target A would
// render pre-checked and arm 📎 Move against target B (QA sweep 2026-08-16,
// confirmed HIGH). Shared by ⚖ Transfer and the Deploy view.
function sftkRecResetSelectionFor(p) {
  if (_recLastProfileId === p.id) return;
  _recSel = { push: new Set(), overwrite: new Set(), updSrc: new Set(), del: new Set(), pull: new Set() };
  _recChildSel = {}; _recOrderOverride = {}; _recChildOpen = {};
  _recFileSel = new Set();
  _recLastProfileId = p.id;
}

// PURE. The newest History entry (a run OR a rollback — both write) that
// finished after the scan and touched either org of this pair, or null.
// Shared by the classic page, the Deploy page and the record picker.
// `objs` (optional): the objects this deployment reads, its own and the outside parents its lookups point at. With it,
// a run of ANOTHER deployment counts only when it wrote one of them (owner 2026-12-21/22: "imagen a big enterprise
// org. every scan can take a lot of time" — a Case deployment in the same two orgs made an open Account deployment
// read every object again). A run of this deployment, and an entry that does not say what it wrote, always count.
function sftkRunTouchesObjects(h, objs) {
  if (!objs || typeof objs.has !== 'function' || !objs.size) return true;
  const s = h && h.summary;
  const keys = (s && typeof s === 'object') ? Object.keys(s).filter(k => s[k] && typeof s[k] === 'object') : [];
  return !keys.length || keys.some(k => objs.has(k));
}
function sftkScanStaleRun(history, p, scanRunAt, objs) {
  if (!p || !scanRunAt) return null;
  const okey = u => sftkOrgKey(u);
  const pair = new Set([okey(p.sourceOrg), okey(p.targetOrg)]);
  for (let i = (history || []).length - 1; i >= 0; i--) {
    const h = history[i];
    if (h && h.kind === 'dryrun') continue;   // 🧪 wrote nothing — the scan is as fresh as it was
    const done = h && (h.completedAt || h.startedAt);
    if (done && done > scanRunAt &&
        (pair.has(okey(h.sourceOrg || h.srcOrgUrl)) || pair.has(okey(h.targetOrg || h.tgtOrgUrl))) &&
        ((h.profileId && h.profileId === p.id) || sftkRunTouchesObjects(h, objs))) return h;
  }
  return null;
}

// Is p.lastScan usable for THIS deployment? The objectType check is
// SAFETY-critical, not cosmetic: if the profile's root object changed after
// the last scan, the old buckets carry record Ids of a DIFFERENT object — and
// Delete passes those raw Ids to SF_COLLECTIONS_DELETE, which deletes by Id
// regardless of type. Org identity, not string identity — a crown move or a
// ring-follow rewrite can change the URL FORM of the same org and must not
// fake-stale the scan (QA sweep 2026-08-10). Shared by both pages.
function sftkRecScanFresh(p) {
  const scan = p && p.lastScan;
  const objType = p?.tree?.objectType || p?.tree?.childSObject || '?';
  return !!(
    scan && scan.status === 'success' &&
    (!scan.objectType || scan.objectType === objType) &&
    (!scan.sourceOrg || sftkOrgKey(scan.sourceOrg) === sftkOrgKey(p.sourceOrg || '')) &&
    (!scan.targetOrg || sftkOrgKey(scan.targetOrg) === sftkOrgKey(p.targetOrg || ''))
  );
}

// PURE. Where a child Insert row's PARENT stands — decides whether the row is
// selectable. 'untracked' is NOT selectable ('deepblock' is kept as a state
// name for the callers, but is no longer returned). Shared by both pages so
// the rule cannot drift.
// Campaign 3 phase 4 (2026-09-29): a parent missing in the target no longer
// blocks a grandchild — the run inserts the missing ancestors first, in the
// same run (sftkRecOnePassPlan), so every depth answers 'missing'
// ("comes along"). The `depth` argument stays for the callers' signature.
function sftkRecChildRowState(r, depth, pMissingSet, pExistsSet) {
  if (!r || !r.parentSrcId) return 'none';
  if (pMissingSet.has(r.parentSrcId)) return 'missing';
  if (pExistsSet.has(r.parentSrcId)) return 'exists';
  return 'untracked';
}

// PURE. Campaign 3 phase 4 — the whole tree in ONE pass. Before this a
// grandchild whose parent was missing in the target could not be selected:
// a real hierarchy took two or three runs (insert, rescan, insert…).
// Input:
//   rootSel      root source ids ticked for insert
//   rootMissing  Set of root source ids missing in the target
//   nodes        { [pathKey '0', '0.1'…]: { missing: Map(srcId → parentSrcId|null),
//                  parentMissing: Set, parentExists: Set } }  (the parent's scan)
//   sel          { [pathKey]: Set of ticked source ids }
// 1. Closure, deepest level first: a ticked record whose parent is missing in
//    the target pulls that parent into the run (counted in `auto`), and so on
//    up to the root.
// 2. Anchors, shallowest first: each record rides under the TOPMOST ancestor
//    this run inserts. Anchor '' = the root tree call; anchor = its own path
//    when its parent already exists in the target (a call rooted there, the
//    parent attached by the scan's pairing); a record whose parent can be
//    neither found nor inserted is `dropped` (named in the run log).
// 3. Calls: root = { recordIds, rides: {path: ids} }; b[path] = the call
//    rooted at that path with its own rides. Inside one call the engine
//    writes parents before children and links each child to the id its
//    parent got moments earlier (the run's id map).
function sftkRecOnePassPlan(input) {
  const { rootSel, rootMissing, nodes, sel } = input || {};
  const parentPath = k => String(k).split('.').slice(0, -1).join('.');
  const depth = k => (k === '' ? 0 : String(k).split('.').length);
  const paths = Object.keys(nodes || {});
  const ins = { '': new Set(rootSel || []) };
  const auto = { '': 0 };
  for (const k of paths) {
    ins[k] = new Set(); auto[k] = 0;
    for (const id of ((sel && sel[k]) || [])) if (nodes[k].missing.has(id)) ins[k].add(id);
  }
  for (const k of [...paths].sort((a, b) => depth(b) - depth(a))) {
    const pk = parentPath(k);
    for (const id of ins[k]) {
      const p = nodes[k].missing.get(id);
      if (!p || !nodes[k].parentMissing.has(p)) continue;
      if (pk === '') {
        if (rootMissing && rootMissing.has(p) && !ins[''].has(p)) { ins[''].add(p); auto['']++; }
      } else if (nodes[pk] && nodes[pk].missing.has(p) && !ins[pk].has(p)) { ins[pk].add(p); auto[pk]++; }
    }
  }
  const anchor = { '': new Map([...ins['']].map(id => [id, ''])) };
  const dropped = {};
  for (const k of [...paths].sort((a, b) => depth(a) - depth(b))) {
    const pk = parentPath(k);
    anchor[k] = new Map(); dropped[k] = 0;
    for (const id of ins[k]) {
      const p = nodes[k].missing.get(id);
      if (p && anchor[pk] && anchor[pk].has(p)) anchor[k].set(id, anchor[pk].get(p));
      else if (!p || nodes[k].parentExists.has(p)) anchor[k].set(id, k);
      else dropped[k]++;
    }
  }
  const root = { recordIds: [...ins['']], rides: {} };
  const b = {};
  for (const k of paths) {
    for (const [id, at] of anchor[k]) {
      if (at === '') (root.rides[k] = root.rides[k] || []).push(id);
      else {
        const call = (b[at] = b[at] || { recordIds: [], rides: {} });
        if (at === k) call.recordIds.push(id);
        else (call.rides[k] = call.rides[k] || []).push(id);
      }
    }
  }
  return { ins, auto, anchor, dropped, root, b };
}

// PURE. The tree for one engine call: only the child nodes that carry rides
// in this call, each with exactly those records (never "every child of the
// parents" — a node without picks would copy the whole child table), at any
// depth. `decorate(copy, path)` applies the run's per-node choices (insert
// order). `children` are the profile's nodes under `basePath` ('' = root).
function sftkRecPruneTree(children, basePath, rides, decorate) {
  return (children || []).map((c, i) => {
    const p = basePath === '' ? String(i) : `${basePath}.${i}`;
    const ids = rides && rides[p];
    if (!ids || !ids.length) return null;
    const cc = JSON.parse(JSON.stringify(c));
    cc.recordIds = ids;
    cc.children = sftkRecPruneTree(c.children, p, rides, decorate);
    if (typeof decorate === 'function') decorate(cc, p);
    return cc;
  }).filter(Boolean);
}

// ── THE PARENTS A RUN BRINGS ALONG (owner 2026-12-07: "Bring them along") ──
// A ticked record whose parent is in the deployment's tree already pulls that parent into the run
// (sftkRecOnePassPlan). The same now holds for a parent OUTSIDE the deployment: before the confirmation the engine
// is asked which records the run's inserts point at that the target does not have (SF_OUTSIDE_PARENTS_PLAN,
// background.js), the confirmation lists them, and the run writes them first.
// PURE. What this run inserts, per object of the deployment.
function sftkBringLegs(tree, objType, onePass, childActs, ovwIds) {
  // 2026-12-08 (owner, on a CHANGED Contact whose Account is outside the deployment and not in the target: "what
  // about the missing account? of the parent contact"): a record the run UPDATES counts like one it inserts - the
  // update writes its lookups too, and found the parent missing only after the confirmation.
  const out = [];
  const rootIds = [...new Set([...((((onePass || {}).ins || {})['']) || []), ...(ovwIds || [])])];
  if (objType && rootIds.length) out.push({ objType, lookupResolutions: (tree && tree.lookupResolutions) || null, recordIds: rootIds });
  for (const a of (childActs || [])) {
    const obj = a && a.node && (a.node.objectType || a.node.childSObject);
    const ids = [...new Set([...((a && a.groupA) || []), ...((a && a.groupB) || []), ...((a && a.groupC) || []), ...((a && a.ovwIds) || [])])];
    if (obj && ids.length) out.push({ objType: obj, lookupResolutions: a.node.lookupResolutions || null, recordIds: ids });
  }
  return out;
}
// PURE. One line per object brought along: how many, which lookups point at them, the key they were looked up by.
function sftkBringPlanLines(steps) {
  return (steps || []).filter(s => s && s.refObj && (s.ids || []).length).map(s => {
    const need = (s.neededBy || []).map(n => `${n.obj}.${n.field}`);
    const one = s.ids.length === 1;
    return `Insert ${Number(s.ids.length).toLocaleString('en-US')} ${s.refObj}${need.length ? ` — ${need.join(', ')} point${need.length === 1 ? 's' : ''} at ${one ? 'it' : 'them'}` : ''} (looked up by ${s.by || 'Name'})`;
  });
}
// PURE. A deployment that blends data says so when an object it brings along has no blending rule of its own.
function sftkBringPiiNotes(steps, piiPolicy) {
  const keys = (piiPolicy && typeof piiPolicy === 'object') ? Object.keys(piiPolicy).map(k => k.toLowerCase()) : [];
  if (!keys.length) return [];
  return (steps || []).filter(s => s && s.refObj && !keys.some(k => k.startsWith(String(s.refObj).toLowerCase() + '.')))
    .map(s => `${s.refObj}: this deployment blends data, and none of its rules is for ${s.refObj} — the ${Number(s.ids.length).toLocaleString('en-US')} record(s) brought along are written with their real values. To blend them, add ${s.refObj} to the deployment and set its rules there, then run again.`);
}
// PURE. The block of the confirmation (escFn escapes HTML). Nothing to say → ''.
function sftkBringBlockHtml(bring, tgtLabel, escFn) {
  const steps = (bring && bring.steps) || [], notes = (bring && bring.notes) || [];
  const e = typeof escFn === 'function' ? escFn : (x => String(x));
  if (!steps.length && !notes.length) return '';
  return `<div class="ds-rec-plan ds-rec-bring">`
    + (steps.length ? `<div class="ds-rec-plan-hdr">Brought along first — parents outside this deployment that ${e(tgtLabel)} does not have</div>`
      + sftkBringPlanLines(steps).map(l => `<div class="ds-rec-plan-line">${e(l)}</div>`).join('')
      + `<div class="ds-rec-plan-note">Written before the records that point at them, in this same run, so those records land connected. Only the records this run needs are brought, not the whole object, and ↩ Roll back takes them back with the run.</div>` : '')
    + notes.map(n => `<div class="ds-rec-plan-note ds-rec-plan-warn">⚠ ${e(n)}</div>`).join('')
    + `</div>`;
}
let _recBringBusy = false;   // the look-up before the confirmation is running: a second press does not start another

async function renderReconcile() {
  // A repaint must never pull the user back here (found by QA 2026-11-11: a deployment was opened, the user moved to
  // Org Compare while it was still reading, and when the read ended the Deploy page replaced Org Compare under them).
  // Every door into this page sets _currentView to 'deploy' / 'reconcile' BEFORE it calls; a repaint that arrives
  // while another page is open is for a page nobody is looking at — the state is kept, nothing is drawn.
  if (_reconcileProfile && _currentView !== 'deploy' && _currentView !== 'reconcile') return;
  // ✨ Deploy view (beta): every repaint the classic code asks for — after a
  // run, a rescan, a child scan — lands on the page the user is actually on.
  // 1.5.0 — every door into this page (cards, History, Compare, Ring, Seeder)
  // opens the Deploy view; they all end in renderReconcile(), so this is the one seam.
  if (typeof renderDeploy === 'function' && typeof sftkDeployViewOn === 'function' && sftkDeployViewOn()) { _currentView = 'deploy'; return renderDeploy(); }
  if (_currentView === 'deploy' && typeof renderDeploy === 'function') return renderDeploy();
  const p = _reconcileProfile;
  if (!p) { renderProfiles(); return; }

  // Reset selection when switching to a different profile (shared rule).
  sftkRecResetSelectionFor(p);

  const objType = p.tree?.objectType || p.tree?.childSObject || '?';
  const scan    = p.lastScan;
  // objectType check is SAFETY-critical, not cosmetic: if the profile's root
  // object changed after the last scan, the old scan's buckets carry record
  // Ids of a DIFFERENT object — and Delete passes those raw Ids to
  // SF_COLLECTIONS_DELETE, which deletes by Id regardless of type.
  // Org identity, not string identity — a crown move or ring-follow rewrite
  // can change the URL FORM of the same org and must not fake-stale the scan
  // (same trap the QA sweep confirmed in the ring deposits, 2026-08-10).
  const scanFresh = sftkRecScanFresh(p);

  // 🎯 — how trustworthy this scan's matching was (fields + confidence %).
  const _acc = (scanFresh && typeof sftkScanAccuracy === 'function') ? sftkScanAccuracy(scan) : null;

  // Deposit this scan's verdict in the session sync map — the Builder's
  // lookup rows and other objects' parents-first panels read it.
  if (scanFresh) {
    sftkParentSyncPut(p.sourceOrg, p.targetOrg, objType, {
      missing: (scan.missingInTarget || []).length,
      changed: (scan.changed || []).length,
      extra:   (scan.onlyInTarget || []).length, ambiguous: (scan.ambiguous || []).length,
      at:      scan.runAt || new Date().toISOString(),
    });
    sftkRingTileFromScan(p);
  }

  // ⛓ Journey-back banner — this reconcile was opened as a PARENTS-FIRST
  // step for another deployment; once aligned, walk the user back to the
  // children (user 2026-08-10: "we deployed the parents. now we need to be
  // able to deploy the childrens and match them to their parents").
  let _journeyHtml = '';
  if (p._parentOf?.objType) {
    // 2026-11-14: unresolved ambiguous keys are not aligned — those parents are
    // never deployed until resolved and child lookups onto them are refused.
    const aligned = scanFresh && !(scan.missingInTarget || []).length && !(scan.changed || []).length &&
      !(scan.ambiguous || []).length;
    const orig = _profiles.find(x => x.id === p._parentOf.profileId);
    _journeyHtml = `<div class="ds-op-banner" style="border-left:3px solid ${aligned ? '#16a34a' : 'var(--brand)'}">
      <span class="ds-op-banner-icon">⛓</span>
      <div class="ds-op-banner-body">
        <div class="ds-op-banner-title">${aligned ? '✓ Parents aligned' : 'Parents-first step'} — for <strong>${esc(p._parentOf.objType)}</strong></div>
        <div class="ds-op-banner-desc">${aligned
          ? `These records now exist in the target. Continue to the children: deploy <strong>${esc(p._parentOf.objType)}</strong> — its lookups match onto these records by name.`
          : `Align this object first (push missing, fix changed), then continue to <strong>${esc(p._parentOf.objType)}</strong>.`}
          ${orig ? ` <button class="ds-btn ds-btn-sm ${aligned ? 'ds-btn-primary' : ''}" id="dsRecJourneyBack" title="Back to the ${esc(p._parentOf.objType)} deployment — its view refreshes itself with these new parents in place.">→ Continue to ${esc(p._parentOf.objType)}</button>` : ''}
        </div>
      </div>
    </div>`;
  }

  // A run ANYWHERE that touched either org of this pair AFTER the scan makes
  // the stored buckets fiction — refresh WITHOUT being asked (user
  // 2026-08-09: "i need to see the current state updates after every run").
  // The stale view still paints first below so the page is never blank; the
  // fresh scan re-renders over it when it lands.
  if (scanFresh && scan.runAt) {
    let staleRun = null;
    try { staleRun = sftkScanStaleRun(_history, p, scan.runAt); } catch (_) { staleRun = null; }
    if (staleRun && _recAutoRefreshKey !== `${p.id}|${staleRun.id}`) {
      _recAutoRefreshKey = `${p.id}|${staleRun.id}`;
      showToast('↻ A run changed these orgs — refreshing state…', 'info', 2500);
      (async () => {
        try {
          await window.refreshProfileState(p.id);
          const _fp = _profiles.find(x => x.id === p.id);
          if (_fp) _reconcileProfile = _fp;
          if (_recLastProfileId === p.id) renderReconcile();
        } catch (_) { /* the stale view stays up — the 🔄 button still works */ }
      })();
    }
  }

  // Header with back link + refresh.
  const headerHtml = dsViewHeader({
    // 'swap' — records move between the two orgs named in the subtitle; no
    // sidebar row exists for this sub-page, so no nav glyph to mirror.
    icon: 'swap',
    back: `<button class="ds-back-link" id="dsRecBackBtn" title="Back to Data Deployment">‹ Back to deployments</button>`,
    title: `Transfer — <span style="color:var(--brand)">${esc(objType)}</span>`,
    help: 'The repair shop of the compare trio, for ONE source → target pair. Every number here comes from the last 🔄 scan — a point-in-time measurement, matched by your match key, never by record Id. Each bucket has its own action: push what’s missing, overwrite what changed, relink children, review extras — nothing writes until you click its action. For the same measurement across every open org, use the All open orgs matrix — its ⚖ opens this page for that target.',
    subtitle: `${esc(orgLabel(p.sourceOrg || ''))} → ${esc(orgLabel(p.targetOrg || ''))} ${prodBadge(p.targetOrg)}${scanFresh ? ` · scanned ${esc(timeAgo(scan.runAt))}` : ''}${scanFresh && scan.fetched ? ` · read ${scan.fetched.src}${scan.fetched.srcTotal != null ? ` of ${scan.fetched.srcTotal}` : ''} source / ${scan.fetched.tgt}${scan.fetched.tgtTotal != null ? ` of ${scan.fetched.tgtTotal}` : ''} target` : ''}${scanFresh && scan.where ? ` · <span class="ds-mm-chip" style="font-size:11px;padding:1px 7px;border-radius:9px;background:#fef3c7;color:#92400e" title="This WHERE scoped BOTH orgs' fetches — a record it excludes appears in NO bucket. Clear it in the builder's WHERE box if you expected that record here.">WHERE ${esc(scan.where)}</span>` : ''}${scanFresh && scan.memoryMatched ? ` · <span class="ds-mm-chip" style="font-size:11px;padding:1px 7px;border-radius:9px;background:#eef2ff;color:#4338ca;white-space:nowrap" title="${scan.memoryMatched} record pair(s) matched by remembered identity (match memory) instead of key — they survive renames on either side.">🧠 ${scan.memoryMatched} matched from memory</span>` : ''}${_acc ? ` · ${accuracyChip(_acc)}` : ''}`,
    actions: `${p.ephemeral ? `<button class="ds-btn ds-btn-sm ds-btn-primary" data-dsaction="saveEphemeralProfile"
          title="Keep this as a saved deployment — re-run it, retry failures, and track sync from the Data Deployment page. Right now it disappears when you leave this view.">💾 Save as deployment</button>` : ''}
        <button class="ds-btn ds-btn-sm" data-dsaction="openDeployView" title="Open this deployment in the new Deploy view (beta): one page that says what is already in the target and lists every object's records. Same scan, same selection, same engine — ↩ Classic view brings you back here.">✨ New view</button>
        <button class="ds-btn ds-btn-sm" id="dsRecRefreshBtn">🔄 Refresh state</button>`,
  });

  if (!p.sourceOrg || !p.targetOrg) {
    setMain(`${headerHtml}
      <div class="ds-empty-page">
        <div class="ds-empty-icon">⚖</div>
        <div class="ds-empty-title">Set source and target orgs first</div>
        <div class="ds-empty-sub">Transfer needs both orgs configured. Open the profile in <strong>✏ Edit</strong> to set them.</div>
      </div>`);
    eid('dsRecBackBtn')?.addEventListener('click', renderProfiles);
    return;
  }

  if (!scanFresh) {
    setMain(`${headerHtml}
      <div class="ds-empty-page">
        <div class="ds-empty-icon">🔄</div>
        <div class="ds-empty-title">${scan ? 'State is stale (orgs changed since last scan)' : 'No state captured yet'}</div>
        <div class="ds-empty-sub">Click <strong>🔄 Refresh state</strong> to compare the two orgs, then reconcile.</div>
        <div class="ds-empty-actions"><button class="ds-btn ds-btn-primary" id="dsRecRefreshBtn2">🔄 Refresh state</button></div>
      </div>`);
    eid('dsRecBackBtn')?.addEventListener('click', renderProfiles);
    const doRefresh = async () => { sftkForgetOrgReads(); await window.refreshProfileState(p.id); const _fp = _profiles.find(x => x.id === p.id); if (_fp) _reconcileProfile = _fp; renderReconcile(); };
    eid('dsRecRefreshBtn')?.addEventListener('click', doRefresh);
    eid('dsRecRefreshBtn2')?.addEventListener('click', doRefresh);
    return;
  }

  const missing = scan.missingInTarget || [];   // {matchKey, sourceId}
  const drift   = scan.changed || [];           // {matchKey, sourceId, targetId}
  const extras  = scan.onlyInTarget || [];      // {matchKey, targetId}
  const inSync  = scan.identical || [];

  // L6 — every bucket count on this page goes through these two. The arrays
  // above are what the scan SHIPPED (capped at 5,000 each); `.length` is
  // therefore a floor whenever the scan hit that cap, and printing it bare
  // told the user "there are 5,000" when there were 47,213. capInfo reads the
  // totals the scan measured (or falls back to the length>=cap rule for a
  // scan stored before L6); capLbl turns them into the only wording allowed.
  // On a complete scan both collapse to the plain number this page always
  // showed, and capTitle returns '' so no tooltip is emitted.
  // (via window.* — studio-scan.js owns these builders and loads first; the
  // prefix keeps the reference resolvable to the linter's generated globals
  // map and degrades to the old plain count if the file ever fails to load.)
  const capInfo = k => (typeof window.sftkScanBucketInfo === 'function'
    ? window.sftkScanBucketInfo(scan, k)
    : { shown: (scan[k] || []).length, total: null, capped: false, totalIsFloor: false });
  const capLbl = (k, info) => {
    const i = info || capInfo(k);
    return typeof window.sftkBucketCountLabel === 'function'
      ? window.sftkBucketCountLabel(i.shown, i.total, i.capped, i.totalIsFloor)
      : String(i.shown);
  };
  const capTitle = (k, what, info) => {
    const i = info || capInfo(k);
    return typeof window.sftkBucketCapTitle === 'function'
      ? window.sftkBucketCapTitle(i.shown, i.total, i.capped, i.totalIsFloor, what)
      : '';
  };
  // Merge the cap disclosure into an existing tooltip instead of replacing it.
  const capAttr = (k, what, base) => {
    const t = capTitle(k, what);
    const full = [base || '', t].filter(Boolean).join(' — ');
    return full ? ` title="${esc(full)}"` : '';
  };

  // The page-level banner. Prefer the wording the scan already built; a scan
  // stored before L6 has no bucketCapNote, so rebuild it from the arrays it
  // does carry (sftkBucketCapNote falls back to the length>=cap rule). ''
  // when nothing was capped — no banner, no layout shift for a small org.
  let _recCapNote = '';
  try {
    _recCapNote = scan.bucketCapNote
      || (typeof window.sftkBucketCapNote === 'function' ? window.sftkBucketCapNote(scan, objType) : '');
  } catch (_) { _recCapNote = ''; }

  // M3a — composite match keys carry a U+0001 separator; render it as ' · '
  // (display only — the raw key stays the matching identity).
  const keyLbl = k => esc(typeof sftkMatchKeyLabel === 'function' ? sftkMatchKeyLabel(k) : String(k ?? ''));

  // ≈ near-match chip — this row's key differs from a record on the OTHER
  // side only by whitespace/case (scan near-miss pass). Acting on it as-is
  // duplicates or deletes the wrong thing, so the chip says why it didn't
  // match and both fixes.
  const nearChip = nm => nm ? `<span class="ds-rec-pnote ds-rec-pnote-missing" title="A ${nm.targetId ? 'target' : 'source'} record has the same key except for ${esc(nm.reason)} — exact matching kept them apart, so pushing would DUPLICATE (and deleting would strand the twin). Fix: enable Trim spaces / Case-insensitive under 🎯 Pick Records → Matching, or correct the value in one org.">≈ near match — ${esc(nm.reason)}</span>` : '';

  // W2-UI — 🔗 hand-pick lookup targets for one record (missing + changed
  // rows). Link opens a lazy panel (renderLkpOverridePanel); the badge is
  // how many picks the record carries for the CURRENT target org.
  // 🔒 Write locks (Connected Orgs → Lock writes). A locked SOURCE makes every
  // ← control unavailable here; a locked TARGET is stopped at ▶ Run.
  const _isLocked = u => (typeof window.sftkOrgLocked === 'function') && window.sftkOrgLocked(u);
  const srcLocked = _isLocked(p.sourceOrg), tgtLocked = _isLocked(p.targetOrg);
  const srcLockTip = `🔒 Writes to ${orgLabel(p.sourceOrg)} are locked (Connected Orgs → Unlock writes) — nothing on this page can write into it`;
  const lkpN = id => Object.keys(sftkLkpOvGet(p.tree, p.targetOrg, id)).length;
  const lkpLink = (id, tgtId) => {
    if (!id) return '';
    const n = lkpN(id);
    return `<span class="ds-rec-drift-link${n ? ' ds-lkp-on' : ''}" data-rec-lkp="${esc(id)}"${tgtId ? ` data-rec-lkp-tgt="${esc(tgtId)}"` : ''} title="Hand-pick which TARGET record each lookup field should point at for THIS record — saved per target org, beats name-matching in the engine.">🔗<span class="ds-lkp-count">${n ? ` ${n}` : ''}</span></span>`;
  };
  const lkpExpand = id => id ? `<div class="ds-rec-drift-expand ds-rec-lkp-expand" data-lkp-expand="${esc(id)}" style="display:none"></div>` : '';
  // Child rows: the same link, counting the CHILD node's picks; data-recc-lkp
  // (the node path) routes the click to the child handler.
  const lkpLinkC = (pathKey, node, id, tgtId) => {
    if (!id) return '';
    const n = Object.keys(sftkLkpOvGet(node, p.targetOrg, id)).length;
    return `<span class="ds-rec-drift-link${n ? ' ds-lkp-on' : ''}" data-rec-lkp="${esc(id)}" data-recc-lkp="${esc(pathKey)}"${tgtId ? ` data-rec-lkp-tgt="${esc(tgtId)}"` : ''} title="Hand-pick which TARGET record each lookup field should point at for THIS record — saved per target org, beats name-matching in the engine.">🔗<span class="ds-lkp-count">${n ? ` ${n}` : ''}</span></span>`;
  };

  // NOTHING is selected until the user selects it (user 2026-09-14, from a
  // work session: "when we open the reconcile everything is checked by
  // default. I want to make sure it's not and let the user pick every
  // record"). The old seed also re-armed itself on every re-render once the
  // user had unticked everything — the "✓ All" button per column is the
  // one-click way to select a whole bucket on purpose.

  // dml = the plain Salesforce operation this column performs (Insert/Update/
  // Delete). subtitle = the diff state that put records here. Leading with the
  // DML verb so it's obvious what ▶ Run reconcile will actually do.
  function colHtml(dml, subtitle, badgeClass, icon, items, kind, bucket) {
    const info = capInfo(bucket || 'missingInTarget');
    const rows = items.length ? items.map(r => {
      const id = kind === 'del' ? r.targetId : r.sourceId;
      const sel = _recSel[kind].has(id);
      return `<label class="ds-rec-col-row">
        <input type="checkbox" data-rec-kind="${kind}" data-rec-id="${esc(id)}" ${sel ? 'checked' : ''}>
        <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${keyLbl(r.matchKey)}</span>
        ${nearChip(r.nearMiss)}
        ${kind === 'overwrite' ? `<span class="ds-rec-drift-link" data-rec-drift="${esc(r.sourceId)}|${esc(r.targetId)}" title="See which fields differ">▸ fields</span>` : ''}
        ${kind === 'push' ? lkpLink(r.sourceId) : ''}
      </label>
      ${kind === 'push' ? lkpExpand(r.sourceId) : ''}
      ${kind === 'overwrite' ? `<div class="ds-rec-drift-expand" data-drift-expand="${esc(r.sourceId)}" style="display:none"></div>` : ''}`;
    }).join('') : `<div class="ds-rec-col-empty">none</div>`;
    return `
      <div class="ds-rec-col">
        <div class="ds-rec-col-hdr ${badgeClass}"${capAttr(bucket || 'missingInTarget', subtitle)}>
          ${icon} <strong>${dml} ${capLbl(bucket || 'missingInTarget', info)}</strong>
          <span class="ds-rec-col-sub">${subtitle}${info.capped ? ' · list truncated' : ''}</span>
        </div>
        <div class="ds-rec-col-actions">
          <button class="ds-btn ds-btn-xs" data-rec-all="${kind}"${info.capped ? ` title="Selects the ${capLbl(bucket || 'missingInTarget', { shown: info.shown, total: null, capped: false })} record(s) listed here — NOT every record in this bucket. The scan was truncated."` : ''}>✓ All</button>
          <button class="ds-btn ds-btn-xs" data-rec-none="${kind}">✗ None</button>
        </div>
        <div class="ds-rec-col-list">${rows}</div>
      </div>`;
  }

  // Drift column gets a per-row DIRECTION picker (Phase 3B v2): → Update
  // target with source values, or ← Update source with target values
  // (mutually exclusive; click the active one to skip the row). The "▸
  // fields" expander stays so the user can see the differing values before
  // picking a winner.
  function driftColHtml(items) {
    const empty = !items.length;
    const rows = empty ? `<div class="ds-rec-col-empty">none</div>` : items.map(r => {
      const sid = r.sourceId;
      const isPush = _recSel.overwrite.has(sid);
      const isPull = _recSel.updSrc.has(sid);
      // Inline "why is this drifted" — the scan already recorded which
      // fields differed (capped at 10); show the first few right on the row
      // so diagnosing drift doesn't require expanding each record.
      const why = (r.fields || []).length
        ? `<span class="ds-rec-drift-why" title="Differs on: ${esc(r.fields.join(', '))}">${esc(r.fields.slice(0, 3).join(', '))}${r.fields.length > 3 ? ` +${r.fields.length - 3}` : ''}</span>`
        : '';
      return `<div class="ds-rec-col-row ds-rec-row-drift">
        <span class="ds-rec-extra-actions">
          <button class="ds-rec-extra-btn ${isPush ? 'ds-rec-extra-on-push' : ''}"
                  data-rec-driftdir="overwrite" data-rec-id="${esc(sid)}"
                  title="Update the TARGET record with the source's values">→</button>
          <button class="ds-rec-extra-btn ${isPull ? 'ds-rec-extra-on-pull' : ''}"
                  data-rec-driftdir="updSrc" data-rec-id="${esc(sid)}" ${srcLocked ? 'disabled' : ''}
                  title="${srcLocked ? esc(srcLockTip) : 'Update the SOURCE record with the target\'s values'}">←</button>
        </span>
        <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${keyLbl(r.matchKey)}</span>
        ${why}
        <span class="ds-rec-drift-link" data-rec-drift="${esc(r.sourceId)}|${esc(r.targetId)}" title="See which fields differ">▸ fields</span>
        ${lkpLink(sid, r.targetId)}
      </div>
      ${lkpExpand(sid)}
      <div class="ds-rec-drift-expand" data-drift-expand="${esc(r.sourceId)}" style="display:none"></div>`;
    }).join('');
    const pushCount = items.filter(r => _recSel.overwrite.has(r.sourceId)).length;
    const pullCount = items.filter(r => _recSel.updSrc.has(r.sourceId)).length;
    const info = capInfo('changed');
    return `
      <div class="ds-rec-col">
        <div class="ds-rec-col-hdr ds-diff-drift"${capAttr('changed', 'changed')}>
          🟡 <strong>Changed ${capLbl('changed', info)}</strong>
          <span class="ds-rec-col-sub">values differ — pick a winner per row${info.capped ? ' · list truncated' : ''}</span>
        </div>
        <div class="ds-rec-col-actions ds-rec-col-actions-extra">
          <button class="ds-btn ds-btn-xs" data-rec-driftdir-all="overwrite" title="Source wins everywhere — update all target records">→ all</button>
          <button class="ds-btn ds-btn-xs" data-rec-driftdir-all="updSrc" ${srcLocked ? 'disabled' : ''} title="${srcLocked ? esc(srcLockTip) : 'Target wins everywhere — update all source records'}">← all</button>
          <button class="ds-btn ds-btn-xs" data-rec-driftdir-clear="1">✗ None</button>
        </div>
        ${empty ? '' : `<div class="ds-rec-extra-subcounts ds-rec-drift-subcounts">
          <span class="ds-rec-drift-sub-push">→ ${pushCount} to target</span>
          <span class="ds-rec-extra-sub-pull">← ${pullCount} to source</span>
          <span class="ds-rec-extra-sub-skip">${items.length - pushCount - pullCount} skipped</span>
        </div>`}
        <div class="ds-rec-col-list">${rows}</div>
      </div>`;
  }

  // "In target only" column gets per-row action picker: Skip / ← Pull /
  // 🗑 Delete (mutually exclusive). Phase 3B — bidirectional reconcile.
  // The whole column header doesn't say "Delete" anymore because rows can
  // go either way, so we split the count by what's currently selected.
  function extrasColHtml(items) {
    const empty = !items.length;
    const rows = empty ? `<div class="ds-rec-col-empty">none</div>` : items.map(r => {
      const tgtId = r.targetId;
      const isPull = _recSel.pull.has(tgtId);
      const isDel  = _recSel.del.has(tgtId);
      return `<div class="ds-rec-col-row ds-rec-row-extra">
        <span class="ds-rec-extra-actions">
          <button class="ds-rec-extra-btn ${isPull ? 'ds-rec-extra-on-pull' : ''}"
                  data-rec-extra="pull" data-rec-id="${esc(tgtId)}" ${srcLocked ? 'disabled' : ''}
                  title="${srcLocked ? esc(srcLockTip) : 'Pull this record into the source org'}">← Pull</button>
          <button class="ds-rec-extra-btn ${isDel ? 'ds-rec-extra-on-del' : ''}"
                  data-rec-extra="del" data-rec-id="${esc(tgtId)}"
                  title="Delete this record from the target org">🗑 Delete</button>
        </span>
        <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${keyLbl(r.matchKey)}</span>
      </div>`;
    }).join('');
    const pullCount = items.filter(r => _recSel.pull.has(r.targetId)).length;
    const delCount  = items.filter(r => _recSel.del.has(r.targetId)).length;
    const info = capInfo('onlyInTarget');
    return `
      <div class="ds-rec-col">
        <div class="ds-rec-col-hdr ds-diff-extra"${capAttr('onlyInTarget', 'in target only')}>
          🔵 <strong>In target only ${capLbl('onlyInTarget', info)}</strong>
          <span class="ds-rec-col-sub">pick an action per row${info.capped ? ' · list truncated' : ''}</span>
        </div>
        <div class="ds-rec-col-actions ds-rec-col-actions-extra">
          <button class="ds-btn ds-btn-xs" data-rec-extra-all="pull" ${srcLocked ? 'disabled' : ''} title="${srcLocked ? esc(srcLockTip) : 'Pull all'}">← Pull all</button>
          <button class="ds-btn ds-btn-xs" data-rec-extra-all="del"  title="Delete all">🗑 Delete all</button>
          <button class="ds-btn ds-btn-xs" data-rec-extra-clear="1">✗ None</button>
        </div>
        ${empty ? '' : `<div class="ds-rec-extra-subcounts">
          <span class="ds-rec-extra-sub-pull">← ${pullCount} to pull</span>
          <span class="ds-rec-extra-sub-del">🗑 ${delCount} to delete</span>
          <span class="ds-rec-extra-sub-skip">${items.length - pullCount - delCount} skipped</span>
        </div>`}
        <div class="ds-rec-col-list">${rows}</div>
      </div>`;
  }

  // ── 🟢 SYNCED column (user 2026-08-11: "i want the synced in a tab named
  // synced like the tabs in red yellow and blue") — the fourth bucket:
  // verified-matching pairs with links, the 🗂 live-values table, and the
  // 📎 file-drift block where every missing file is a SELECTABLE row with a
  // direct "Move selected" action — no Run detour when the buckets are
  // empty and only attachments differ.
  function syncedColHtml(items, scan, p) {
    const fd = scan.fileDrift;
    const info = capInfo('identical');
    const fileRows = (fd && !fd.error) ? (fd.rows || []) : [];
    const missByRec = {};
    fileRows.forEach(r => { missByRec[r.sourceId] = r; });
    const rhref = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
    const empty = !items.length;
    const rows = empty ? `<div class="ds-rec-col-empty">none</div>` : items.map(r => `
      <div class="ds-rec-col-row ds-rec-row-sync">
        <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${missByRec[r.sourceId] ? '📎 ' : ''}${keyLbl(r.matchKey)}</span>
        <span style="margin-left:auto;white-space:nowrap;font-size:11px">
          <a href="${rhref(p.sourceOrg, r.sourceId)}" target="_blank" rel="noopener">src</a> ·
          <a href="${rhref(p.targetOrg, r.targetId)}" target="_blank" rel="noopener">tgt</a></span>
      </div>`).join('');
    let filesHtml = '';
    if (fd?.error) {
      filesHtml = `<div style="margin:4px 8px;font-size:11.5px">📎 file check failed (${esc(fd.error)}) — differences are UNKNOWN, not zero.</div>`;
    } else if (fd && !fd.records) {
      filesHtml = `<div style="margin:4px 8px;font-size:11px;opacity:.75">📎 files verified for ${fd.pairsChecked} pair(s) — none missing.${fd.extraFiles ? `<br>ℹ the target holds ${fd.extraFiles} file(s) on ${fd.extraRecords} matched record(s) that the source doesn't — not drift (a push never deletes files), listed so it can't hide.` : ''}</div>`;
    } else if (fd) {
      const selCount = _recFileSel.size;
      filesHtml = `<div class="ds-rec-files-block" style="margin:4px 6px;padding:6px;border:1px solid var(--c-warn-border,#6B4A15);border-radius:6px">
        <div style="font-size:12px;margin-bottom:4px">📎 <strong>${fd.missingFiles} file(s)</strong> in <strong>${esc(orgLabel(p.sourceOrg))}</strong> that <strong>${esc(orgLabel(p.targetOrg))}</strong> doesn't have${fd.capped ? ` · first ${fd.pairsChecked} of ${fd.pairsTotal} pairs checked` : ''} — select &amp; move:</div>
        <div style="max-height:200px;overflow-y:auto;min-height:0;scrollbar-width:thin">
        ${fileRows.slice(0, 100).map(r => (r.files || []).map(f => {
          const k = `${r.sourceId}|${f.checksum}`;
          return `<label style="display:flex;gap:6px;align-items:center;font-size:12px;padding:1px 0;cursor:pointer">
            <input type="checkbox" data-rec-fsel="${esc(k)}" ${_recFileSel.has(k) ? 'checked' : ''}>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(f.title || f.checksum)}">${esc(f.title || '(untitled)')}</span>
            <a href="${rhref(p.sourceOrg, r.sourceId)}" target="_blank" rel="noopener" style="margin-left:auto;font-size:11px;white-space:nowrap">record ↗</a>
          </label>`;
        }).join('')).join('')}
        ${fd.records > 100 ? `<div style="font-size:11px;opacity:.7">…more records with missing files beyond the first 100 shown.</div>` : ''}
        </div>
        <div style="display:flex;gap:6px;margin-top:5px;flex-wrap:wrap">
          <button class="ds-btn ds-btn-xs" data-rec-fsel-all="1">✓ All</button>
          <button class="ds-btn ds-btn-xs" data-rec-fsel-none="1">✗ None</button>
          <button class="ds-btn ds-btn-xs ds-btn-primary" id="dsRecMoveFiles" ${selCount ? '' : 'disabled'}
            title="Copy the selected files (latest versions) onto their matched target records — checksum skip keeps this idempotent">📎 Move ${selCount || ''} selected</button>
        </div>
        ${fd.extraFiles ? `<div style="font-size:11px;opacity:.75;margin-top:4px">ℹ the target also holds ${fd.extraFiles} file(s) on ${fd.extraRecords} matched record(s) that the source doesn't — not drift (a push never deletes files), said so it can't hide.</div>` : ''}
      </div>`;
    } else if (items.length && !p?.tree?.includeFiles) {
      // Point at the toggle that actually exists for THIS profile. An
      // ephemeral pair has no Builder node, so telling its user to \"toggle
      // it in the Builder\" sends them somewhere they cannot act.
      const where = p?.ephemeral
        ? 'this pair was scanned without them — re-open ⚖ from the Seeder to include attachments'
        : 'toggle 📎 Files on this object in the Builder, rescan, and missing attachments appear here';
      filesHtml = `<div style="margin:4px 8px;font-size:11px;opacity:.75">📎 files not compared — ${where}.</div>`;
    }
    return `
      <div class="ds-rec-col">
        <div class="ds-rec-col-hdr ds-diff-sync"${capAttr('identical', 'synced')}>
          🟢 <strong>Synced ${capLbl('identical', info)}</strong>
          <span class="ds-rec-col-sub">${fd && fd.records
            ? `📎 ${fd.records} matched record(s) missing files — not fully synced`
            : `verified matching${info.capped ? ' · list truncated' : ''}`}</span>
        </div>
        <div class="ds-rec-col-actions">
          <button class="ds-btn ds-btn-xs" id="dsStampPairsBtn"
            title="🪪 Write each matched source record's Id into the target's SFTK_ID__c identity field. From then on these pairs match EXACTLY — renames and duplicate names can no longer confuse them. Requires the identity field in the target — ${esc(sftkIdHowToCreate())}. One quoted, chunked update; nothing else is touched.">🪪 Stamp identity</button>
          <button class="ds-btn ds-btn-xs" id="dsInSyncTableBtn"
            title="Open these records as a table — field values read LIVE from the source org, links to both orgs">🗂 Table</button>
        </div>
        ${filesHtml}
        <div class="ds-rec-col-list">${rows}</div>
      </div>`;
  }

  // ── Child-aware reconcile (v1) — direct children of the root ──────────
  // Each child renders as a collapsible section: Scan → buckets. Actionable
  // in v1: Insert (delegates to the transfer engine, which handles ordering
  // — child-first hoisting — scoping and the reconnect step) and ⇄ Relink
  // (re-point an existing child at the parent the source says it belongs
  // to). Drift / target-only counts show for awareness.
  const rootChildren = p.tree?.children || [];
  function childSel(pathKey) {
    if (!_recChildSel[pathKey]) _recChildSel[pathKey] = { push: new Set(), relink: new Set(), overwrite: new Set(), del: new Set() };
    const s = _recChildSel[pathKey];
    // R4 — backfill the v2 sets on state created before this session's render.
    if (!s.overwrite) s.overwrite = new Set();
    if (!s.del)       s.del       = new Set();
    return s;
  }
  // Parent status from the ROOT scan — annotates child Insert rows.
  const _rootMore = (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(scan) : { missing: [], exists: [], pairs: [] });   // 2026-12-15: the parents a scan carries past its lists
  const rootMissingBySrc = new Set([...missing.map(r => r.sourceId), ..._rootMore.missing]);
  const rootExistsSrc    = new Set([...drift.map(r => r.sourceId), ...inSync.map(r => r.sourceId), ..._rootMore.exists]);

  // L6 — the same three helpers as the root, bound to a CHILD scan result.
  // Child scans ship with the identical 5,000-row caps (linkMismatch 2,000),
  // so every count in a child section had the same "floor printed as total"
  // bug the root did.
  const csInfo = (cs, k) => (typeof window.sftkScanBucketInfo === 'function'
    ? window.sftkScanBucketInfo(cs, k)
    : { shown: (cs?.[k] || []).length, total: null, capped: false, totalIsFloor: false });
  const csLbl = (cs, k) => {
    const i = csInfo(cs, k);
    return typeof window.sftkBucketCountLabel === 'function'
      ? window.sftkBucketCountLabel(i.shown, i.total, i.capped, i.totalIsFloor)
      : String(i.shown);
  };
  const csAttr = (cs, k, what, base) => {
    const i = csInfo(cs, k);
    const t = typeof window.sftkBucketCapTitle === 'function'
      ? window.sftkBucketCapTitle(i.shown, i.total, i.capped, i.totalIsFloor, what) : '';
    const full = [base || '', t].filter(Boolean).join(' — ');
    return full ? ` title="${esc(full)}"` : '';
  };

  function childBucketsHtml(node, pathKey, cs, sel, pMissingSet, pExistsSet, depth) {
    pMissingSet = pMissingSet || rootMissingBySrc;
    pExistsSet  = pExistsSet  || rootExistsSrc;
    depth       = depth || 1;
    // Insert bucket readability (user 2026-08-17: "the view there of the
    // child is kinda messy"). Three rules:
    //   1. GROUPING — past 30 rows, records collapse under their parent
    //      (the picker's W3 pattern); the parent chip lives ONCE on the
    //      group header instead of once per row. The state is derived from
    //      the PARENT, so every row in a group shares it by construction.
    //   2. EXCEPTION-ONLY CHIPS — when ≥90% of rows share one parent state,
    //      that state is said ONCE in a banner and chips mark only the
    //      outliers. 1,850 identical amber chips are one fact, not 1,850.
    //   3. LIVE COUNT — the actions row carries "n/N selected" (wired in
    //      the recc handlers below).
    const mRows = cs.missingInTarget || [];
    const rowState = r => sftkRecChildRowState(r, depth, pMissingSet, pExistsSet);
    const chipFor = (st, r) => st === 'none'
      ? `<span class="ds-rec-pnote ds-rec-pnote-none" title="No parent in the source either — inserts unlinked.">no parent</span>`
      : st === 'deepblock'
        ? `<span class="ds-rec-pnote ds-rec-pnote-unknown" title="Its parent is missing in the target too, and tree-ride inserts aren't supported at this depth (v2) — insert the parent level first, rescan this section, then insert this row.">parent ${esc(r.parentKey || '?')} ✗ missing — insert parent level first</span>`
        : st === 'missing'
          ? `<span class="ds-rec-pnote ds-rec-pnote-missing" title="Its parent is missing in the target too — selecting this row also inserts the parent (added automatically at run time).">parent ${esc(r.parentKey || '?')} ✗ missing</span>`
          : st === 'exists'
            ? `<span class="ds-rec-pnote ds-rec-pnote-ok" title="Its parent already exists in the target — this record attaches to it at insert, matched by the parent's key.">parent ${esc(r.parentKey || '?')} ✓ exists</span>`
            : `<span class="ds-rec-pnote ds-rec-pnote-unknown" title="Its parent isn't tracked by the ${depth > 1 ? 'parent child scan' : 'root scan'} (outside its scope or a key collision) — can't be safely inserted.">parent untracked</span>`;
    const stCount = {};
    for (const r of mRows) { const s = rowState(r); stCount[s] = (stCount[s] || 0) + 1; }
    const domEntry = Object.entries(stCount).sort((a, b) => b[1] - a[1])[0] || null;
    const domState = (mRows.length >= 20 && domEntry && domEntry[1] / mRows.length >= 0.9
      && (domEntry[0] === 'missing' || domEntry[0] === 'exists')) ? domEntry[0] : null;
    const pnoteBanner = domState
      ? `<div class="ds-rec-child-info ds-rec-pnote-banner">ℹ ${domEntry[1] === mRows.length ? `all ${mRows.length}` : `${domEntry[1]} of ${mRows.length}`} record(s): ${domState === 'missing'
          ? 'their parents are missing in the target too — selecting a record also inserts its parent automatically at run time'
          : 'their parents already exist in the target — records attach at insert, matched by the parent\'s key'}.${domEntry[1] === mRows.length ? '' : ' Chips below mark only the exceptions.'}</div>`
      : '';
    const selectableN = mRows.filter(r => { const s = rowState(r); return s !== 'deepblock' && s !== 'untracked'; }).length;
    const rowHtml = (r, st, withChip) => {
      const disabled = st === 'deepblock' || st === 'untracked';
      return `<label class="ds-rec-col-row ${disabled ? 'ds-rec-row-disabled' : ''}">
        <input type="checkbox" data-recc-push="${pathKey}" data-rec-id="${esc(r.sourceId)}" data-rec-pgroup="${esc(r.parentSrcId || '')}" ${!disabled && sel.push.has(r.sourceId) ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
        <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${keyLbl(r.matchKey)}</span>
        ${nearChip(r.nearMiss)}
        ${withChip ? chipFor(st, r) : ''}
      </label>`;
    };
    const distinctParents = new Set(mRows.map(r => r.parentSrcId || '')).size;
    let missingRows;
    if (mRows.length >= 30 && distinctParents > 1) {
      const groups = new Map();   // parentSrcId → { label, state, rows }
      for (const r of mRows) {
        const gid = r.parentSrcId || '';
        if (!groups.has(gid)) groups.set(gid, { label: r.parentKey || (gid ? '?' : '(no parent)'), state: rowState(r), rows: [] });
        groups.get(gid).rows.push(r);
      }
      const openAttr = groups.size <= 6 ? ' open' : '';
      missingRows = [...groups.entries()].map(([gid, g]) => {
        const gDisabled = g.state === 'deepblock' || g.state === 'untracked';
        return `<details class="ds-rec-pgroup"${openAttr}>
          <summary class="ds-rec-pgroup-sum">
            <button type="button" class="ds-btn ds-btn-xs" data-recc-gall="${pathKey}" data-rec-pgroup="${esc(gid)}" ${gDisabled ? 'disabled' : ''} title="Select every listed record under this parent">✓</button>
            <button type="button" class="ds-btn ds-btn-xs" data-recc-gnone="${pathKey}" data-rec-pgroup="${esc(gid)}" title="Unselect this parent's records">✗</button>
            <strong class="ds-rec-pgroup-name">${esc(g.label)}</strong>
            <span class="ds-rec-pgroup-cnt">${g.rows.length} record(s)</span>
            ${g.state !== domState ? chipFor(g.state, g.rows[0]) : ''}
          </summary>
          ${g.rows.map(r => rowHtml(r, g.state, false)).join('')}
        </details>`;
      }).join('');
    } else {
      missingRows = mRows.map(r => { const st = rowState(r); return rowHtml(r, st, st !== domState); }).join('') || `<div class="ds-rec-col-empty">none</div>`;
    }

    // R2 — master-detail links can be re-parented only when the field is
    // reparentable (updateable on the describe). Otherwise disable Relink
    // and say why.
    const relinkBlocked = !!(cs.linkMasterDetail && cs.linkUpdateable === false);
    const relinkBlockTitle = `${esc(node.field || 'The link')} is a master-detail relationship that isn't reparentable — Salesforce blocks changing it after insert, so Relink can't run. Enable 'Allow reparenting' on the field, or recreate the record under the right parent.`;
    const linkRows = (cs.linkMismatch || []).map(r => {
      const on = !relinkBlocked && sel.relink.has(r.targetId);
      return `<div class="ds-rec-col-row ds-rec-row-link">
        <button class="ds-rec-extra-btn ${on ? 'ds-rec-extra-on-push' : ''}" data-recc-relink="${pathKey}" data-rec-id="${esc(r.targetId)}" ${relinkBlocked ? 'disabled' : ''}
          title="${relinkBlocked ? relinkBlockTitle : `Update this target record so ${esc(node.field || 'its parent link')} points at the parent the source says it belongs to. This is a real update — the child's triggers/flows fire.`}">⇄ Relink</button>
        <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${keyLbl(r.matchKey)}</span>
        <span class="ds-rec-link-detail" title="currently → should be">${esc(r.parentKeyTgt || '∅')} → ${esc(r.parentKeySrc || '∅')}</span>
      </div>`;
    }).join('') || `<div class="ds-rec-col-empty">none</div>`;

    // R4 — child drift rows get the same → overwrite picker the root has
    // (source values win; no ← for children in v2).
    const driftRows = (cs.changed || []).map(r => {
      const on = sel.overwrite.has(r.sourceId);
      const why = (r.fields || []).length
        ? `<span class="ds-rec-drift-why" title="Differs on: ${esc(r.fields.join(', '))}">${esc(r.fields.slice(0, 3).join(', '))}${r.fields.length > 3 ? ` +${r.fields.length - 3}` : ''}</span>`
        : '';
      return `<div class="ds-rec-col-row ds-rec-row-drift">
        <button class="ds-rec-extra-btn ${on ? 'ds-rec-extra-on-push' : ''}" data-recc-ovw="${pathKey}" data-rec-id="${esc(r.sourceId)}"
          title="Update the TARGET record with the source's values (fields from this node's field mapping)">→</button>
        <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${keyLbl(r.matchKey)}</span>
        ${why}
        <span class="ds-rec-drift-link" data-recc-drift="${pathKey}" data-rec-pair="${esc(r.sourceId)}|${esc(r.targetId)}" title="See which fields differ">▸ fields</span>
        ${lkpLinkC(pathKey, node, r.sourceId, r.targetId)}
      </div>
      ${r.sourceId ? `<div class="ds-rec-drift-expand ds-rec-lkp-expand" data-lkp-expand-c="${pathKey}|${esc(r.sourceId)}" style="display:none"></div>` : ''}`;
    }).join('') || `<div class="ds-rec-col-empty">none</div>`;

    // R4 — child target-only rows get a 🗑 delete picker. R3 — rows whose
    // link field is NULL in the target are tagged "possible orphan" and are
    // excluded from 🗑 All by default (individually selectable).
    const orphanN = (cs.onlyInTarget || []).filter(r => r.orphan).length;
    const extraRows = (cs.onlyInTarget || []).map(r => {
      const on = sel.del.has(r.targetId);
      return `<div class="ds-rec-col-row ds-rec-row-extra">
        <button class="ds-rec-extra-btn ${on ? 'ds-rec-extra-on-del' : ''}" data-recc-del="${pathKey}" data-rec-id="${esc(r.targetId)}"
          title="Delete this record from the target org (honors the Delete mode below)">🗑</button>
        <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${keyLbl(r.matchKey)}</span>
        ${r.orphan ? `<span class="ds-rec-pnote ds-rec-pnote-unknown" title="Its ${esc(node.field || 'link')} field is empty in the target — a prior partial run may have created it, then failed to reconnect it. ⇄ Relink can re-attach it to the right parent instead of deleting. Excluded from '🗑 All' — select it individually if you're sure.">⚠ orphan</span>` : ''}
      </div>`;
    }).join('') || `<div class="ds-rec-col-empty">none</div>`;

    // R1 — rows sharing duplicate match keys were excluded from every bucket.
    const collisionNote = cs.keyCollisions
      ? `<div class="ds-rec-child-info" style="border-left:3px solid #f59e0b;padding-left:8px" title="Duplicate keys: ${esc((cs.keyCollisions.keys || []).slice(0, 10).map(k => typeof sftkMatchKeyLabel === 'function' ? sftkMatchKeyLabel(k) : k).join(', '))}">⚠ ${cs.keyCollisions.rows} row(s) share duplicate match keys — excluded from all actions; pick a better match field in the profile (e.g. an external Id).</div>`
      : '';
    // M3a — rows whose match key was blank (every component empty) are
    // unmatchable and were excluded from every bucket. Counted, not hidden.
    const nearNote = cs.nearMisses
      ? `<div class="ds-rec-child-info" style="border-left:3px solid #f59e0b;padding-left:8px">≈ ${cs.nearMisses} record pair(s) almost matched — their keys differ only by whitespace/case (marked ≈ on the rows). Enable Trim spaces / Case-insensitive in 🎯 Pick Records → Matching, or fix the values, then rescan.</div>`
      : '';
    const blankNote = cs.blankKeys
      ? `<div class="ds-rec-child-info ds-match-blank-note" style="border-left:3px solid #f59e0b;padding-left:8px">⚠ ${cs.blankKeys.rows} row(s) have a blank match key — excluded from all actions (${cs.blankKeys.src} source, ${cs.blankKeys.tgt} target). Pick a better-populated match field, or use 🧪 Test this key in Pick Records.</div>`
      : '';
    // R3 — the possible-orphan probe reads ONE page of the target. When that
    // page was a cap (or the probe failed outright) the scan hands us the
    // wording; rendering it is not optional — without it the orphan count
    // below reads as a total when it is only a floor.
    const orphanNote = cs.orphanNote
      ? `<div class="ds-rec-child-info" style="border-left:3px solid #f59e0b;padding-left:8px">${esc(cs.orphanNote)}</div>`
      : '';
    // L6 — this child scan's own buckets hit their ship cap. Same contract as
    // orphanNote: the scan hands over the wording, rendering it is mandatory.
    let _csCapText = '';
    try {
      _csCapText = cs.bucketCapNote
        || (typeof window.sftkBucketCapNote === 'function'
          ? window.sftkBucketCapNote(cs, node.objectType || node.childSObject || '') : '');
    } catch (_) { _csCapText = ''; }
    const capNote = _csCapText
      ? `<div class="ds-rec-child-info ds-rec-cap-note" style="border-left:3px solid #f59e0b;padding-left:8px">${esc(_csCapText)}</div>`
      : '';
    // L6 — and the harder one: this scan was SCOPED to the parent ids the
    // parent scan listed, and that scan was truncated. Rows under the parents
    // past the cap were never queried, so nothing below is a total — and no
    // number in this section would ever hint at it.
    const scopeNote = cs.parentScopeNote
      ? `<div class="ds-rec-child-info ds-rec-scope-note" style="border-left:3px solid #dc2626;padding-left:8px">${esc(cs.parentScopeNote)}</div>`
      : '';

    // T6/T7 — same readiness + phantom notes the root gets, for this child's
    // own object and its own scan result.
    const childObj = node.objectType || node.childSObject || '';
    let plNote = '', phNote = '';
    try {
      plNote = sftkPicklistGapNote(cs, p.targetOrg, childObj);
      phNote = sftkPhantomDriftNote(cs);
    } catch (_) { plNote = ''; phNote = ''; }

    // Nothing to do in ANY bucket → one line instead of four empty columns
    // (user 2026-09-18: a clean Contact section cost two screens of "none").
    const kidAllEmpty = !(cs.missingInTarget || []).length && !(cs.linkMismatch || []).length
      && !(cs.changed || []).length && !(cs.onlyInTarget || []).length;
    const kidEmptyCls = kidAllEmpty ? ' ds-rec-cols-hide' : '';
    const _pa = cs.personContacts;
    const kidEmptyStrip = kidAllEmpty ? `<div class="ds-rec-card ds-rec-card-good ds-rec-card-tight"><span class="ds-rec-card-ico">✓</span><div><b>Nothing to do for ${esc(childObj)}</b> — no records to insert, relink, update or delete under these parents${(cs.identical || []).length ? ` · ${(cs.identical || []).length.toLocaleString('en-US')} synced (listed below)` : ''}.${_pa && (_pa.src || _pa.tgt) ? ` ${esc(sftkPaContactsLine(_pa, orgLabel(p.sourceOrg), orgLabel(p.targetOrg)))}` : ''}</div></div>` : '';

    return `
    <div class="ds-rec-child-body">
      ${scopeNote}${capNote}${collisionNote}${nearNote}${blankNote}${orphanNote}${plNote}${phNote}
      ${kidEmptyStrip}
      ${!kidAllEmpty && _pa && (_pa.src || _pa.tgt) ? `<div class="ds-rec-child-info">${esc(sftkPaContactsLine(_pa, orgLabel(p.sourceOrg), orgLabel(p.targetOrg)))}</div>` : ''}
      <div class="ds-rec-cols ds-rec-cols-child${kidEmptyCls}">
        <div class="ds-rec-col">
          <div class="ds-rec-col-hdr ds-diff-missing"${csAttr(cs, 'missingInTarget', 'in source only')}>🔴 <strong>Insert ${csLbl(cs, 'missingInTarget')}</strong>
            <span class="ds-rec-col-sub">in source only${csInfo(cs, 'missingInTarget').capped ? ' · list truncated' : ''}</span></div>
          <div class="ds-rec-col-actions">
            <button class="ds-btn ds-btn-xs" data-recc-all="${pathKey}"${csInfo(cs, 'missingInTarget').capped ? ` title="Selects the ${csInfo(cs, 'missingInTarget').shown} record(s) listed here — NOT every record in this bucket. The scan was truncated."` : ''}>✓ All</button>
            <button class="ds-btn ds-btn-xs" data-recc-none="${pathKey}">✗ None</button>
            <span class="ds-rec-selcount" data-recc-count="${pathKey}">${sel.push.size}/${selectableN} selected</span>
          </div>
          ${pnoteBanner}
          <div class="ds-rec-col-list">${missingRows}</div>
        </div>
        <div class="ds-rec-col">
          <div class="ds-rec-col-hdr ds-rec-chip-link"${csAttr(cs, 'linkMismatch', 'link differs')}>🔗 <strong>Link differs ${csLbl(cs, 'linkMismatch')}</strong>
            <span class="ds-rec-col-sub">${relinkBlocked ? 'master-detail — not reparentable' : cs.linkTrackable ? 'same record, different parent' : 'link not trackable for this relationship'}${csInfo(cs, 'linkMismatch').capped ? ' · list truncated' : ''}</span></div>
          <div class="ds-rec-col-actions">
            <button class="ds-btn ds-btn-xs" data-recc-relink-all="${pathKey}" ${relinkBlocked ? `disabled title="${relinkBlockTitle}"` : ''}>⇄ All</button>
            <button class="ds-btn ds-btn-xs" data-recc-relink-none="${pathKey}">✗ None</button>
          </div>
          <div class="ds-rec-col-list">${linkRows}</div>
        </div>
      </div>
      <div class="ds-rec-cols ds-rec-cols-child${kidEmptyCls}">
        <div class="ds-rec-col">
          <div class="ds-rec-col-hdr ds-diff-drift"${csAttr(cs, 'changed', 'changed')}>🟡 <strong>Changed ${csLbl(cs, 'changed')}</strong>
            <span class="ds-rec-col-sub">values differ — → updates target${csInfo(cs, 'changed').capped ? ' · list truncated' : ''}</span></div>
          <div class="ds-rec-col-actions">
            <button class="ds-btn ds-btn-xs" data-recc-ovw-all="${pathKey}" title="Source wins everywhere — update all drifted target records${csInfo(cs, 'changed').capped ? `. ⚠ Only the ${csInfo(cs, 'changed').shown} row(s) listed here — the scan was truncated.` : ''}">→ All</button>
            <button class="ds-btn ds-btn-xs" data-recc-ovw-none="${pathKey}">✗ None</button>
          </div>
          <div class="ds-rec-col-list">${driftRows}</div>
        </div>
        <div class="ds-rec-col">
          <div class="ds-rec-col-hdr ds-diff-extra"${csAttr(cs, 'onlyInTarget', 'in target only')}>🔵 <strong>In target only ${csLbl(cs, 'onlyInTarget')}</strong>
            <span class="ds-rec-col-sub">${orphanN ? `${esc(cs.orphanLabel || `${orphanN} possible orphan(s)`)} — ⇄ Relink can re-attach them` : 'pick rows to delete'}${csInfo(cs, 'onlyInTarget').capped ? ' · list truncated' : ''}</span></div>
          <div class="ds-rec-col-actions">
            <button class="ds-btn ds-btn-xs" data-recc-del-all="${pathKey}" title="Select all for delete${orphanN ? ` — ⚠ orphan rows are excluded (select them individually)` : ''}">🗑 All</button>
            <button class="ds-btn ds-btn-xs" data-recc-del-none="${pathKey}">✗ None</button>
          </div>
          <div class="ds-rec-col-list">${extraRows}</div>
        </div>
      </div>
      ${(() => {
        // 🟢 Synced fold for CHILDREN (user 2026-08-18: "we don't show
        // synced for the childs") — matched pairs were only a header count;
        // the root's green column never covers child objects. Same pair
        // rows + both-org links, collapsed so the action buckets stay the
        // focus.
        const idn = cs.identical || [];
        const rh = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
        const syncRows = idn.slice(0, 200).map(r => `
          <div class="ds-rec-col-row ds-rec-row-sync">
            <span class="ds-rec-col-key" title="${keyLbl(r.matchKey)}">${keyLbl(r.matchKey)}</span>
            ${r.personAccount ? '<span class="ds-rec-pnote" title="The Contact behind a Person Account — Salesforce creates and owns it. Shown because it matches; never offered for insert, update or delete.">👤 person account</span>' : ''}
            <span style="margin-left:auto;white-space:nowrap;font-size:11px">
              <a href="${rh(p.sourceOrg, r.sourceId)}" target="_blank" rel="noopener">src</a> ·
              <a href="${rh(p.targetOrg, r.targetId)}" target="_blank" rel="noopener">tgt</a></span>
          </div>`).join('');
        return `<details class="ds-rec-child-syncfold">
          <summary class="ds-rec-col-hdr ds-diff-sync" style="cursor:pointer"${csAttr(cs, 'identical', 'synced')}>🟢 <strong>Synced ${csLbl(cs, 'identical')}</strong>
            <span class="ds-rec-col-sub">verified matching — records in both orgs with equal values${csInfo(cs, 'identical').capped ? ' · list truncated' : ''}</span></summary>
          <div class="ds-rec-col-list" style="max-height:240px;overflow-y:auto">${syncRows || '<div class="ds-rec-col-empty">none</div>'}</div>
          ${idn.length > 200 ? `<div class="ds-rec-child-info">first 200 of ${idn.length} pair(s) listed — the header count is the truth.</div>` : ''}
        </details>`;
      })()}
    </div>`;
  }

  function childSectionHtml(node, pathKey, depth = 1) {
    pathKey        = String(pathKey);
    const childObj = node.objectType || node.childSObject || '?';
    const cs       = scan.children?.[pathKey];
    const fresh    = !!(cs && cs.status === 'success' && cs.rootRunAt === scan.runAt && cs.objectType === childObj);
    const open     = !!_recChildOpen[pathKey];
    const orderCf  = (_recOrderOverride[pathKey] ?? node.insertOrder) === 'childFirst';
    const sel      = childSel(pathKey);

    // R5 — grandchild scans are scoped by their PARENT child scan's ids,
    // which must exist (and be fresh) first.
    const parentKey   = depth > 1 ? pathKey.split('.').slice(0, -1).join('.') : null;
    const parentNode  = parentKey !== null ? getNodeByPath(p.tree, parentKey) : null;
    const parentObj   = depth > 1 ? (parentNode?.objectType || parentNode?.childSObject || '?') : objType;
    const parentCs    = parentKey !== null ? scan.children?.[parentKey] : null;
    const parentFresh = depth === 1 || !!(parentCs && parentCs.status === 'success' && parentCs.rootRunAt === scan.runAt);
    // Parent-status sets for the Insert column notes: root buckets for direct
    // children (v1, unchanged), the parent child scan's buckets for grandchildren.
    const pMissingSet = depth === 1 ? rootMissingBySrc
      : new Set((parentCs?.missingInTarget || []).map(r => r.sourceId));
    const pExistsSet  = depth === 1 ? rootExistsSrc
      : new Set([...(parentCs?.changed || []).map(r => r.sourceId), ...(parentCs?.identical || []).map(r => r.sourceId)]);

    // R2 — master-detail link: children require their parent at insert, so
    // child-first ordering is impossible. R5 — grandchildren only attach to
    // existing parents, so ordering doesn't apply at depth 2 either.
    const isMD = !!(fresh && cs.linkMasterDetail);
    const orderDisabled = depth > 1 || isMD;
    const orderTitle = depth > 1
      ? `Grandchild records always attach to EXISTING parents in v2 — child-first / tree-ride ordering isn't supported at this depth.`
      : isMD
        ? `${esc(node.field || 'The link')} is a master-detail relationship — Salesforce requires the parent at insert, so these records can never be created before their parents.`
        : (orderCf
          ? 'Child-first for THIS run: these records are created before their parents, then reconnected once the parents exist. Click for default order.'
          : 'Default order for THIS run: parents are created first, then these records with the link set at insert. Click to create these records BEFORE their parents instead (for parents whose lookups need them to exist).');
    const showCf = orderCf && !orderDisabled;
    const scanBlocked = depth > 1 && !parentFresh;

    // L6 — the collapsed-section chips are the numbers most users read first,
    // and they were the plain shipped lengths. Same labels as the columns.
    const badges = fresh ? `
      ${(cs.parentScopeCapped || cs.bucketCaps) ? `<span class="ds-diff-chip ds-diff-drift ds-rec-cap-chip" title="${esc(cs.parentScopeNote || cs.bucketCapNote || 'This scan is truncated — the counts below are floors, not totals.')}">⚠ truncated</span>` : ''}
      <span class="ds-diff-chip ds-diff-missing"${csAttr(cs, 'missingInTarget', 'in source only')}>${csLbl(cs, 'missingInTarget')} missing</span>
      <span class="ds-diff-chip ds-diff-drift"${csAttr(cs, 'changed', 'changed', 'Values differ — pick → per row inside')}>${csLbl(cs, 'changed')} changed</span>
      <span class="ds-diff-chip ds-diff-extra"${csAttr(cs, 'onlyInTarget', 'in target only', 'In target only — pick 🗑 per row inside')}>${csLbl(cs, 'onlyInTarget')} target-only</span>
      ${cs.linkTrackable ? `<span class="ds-diff-chip ds-rec-chip-link"${csAttr(cs, 'linkMismatch', 'link differs', 'Same record on both sides, pointing at a DIFFERENT parent in the target')}>${csLbl(cs, 'linkMismatch')} link differs</span>` : ''}
      ${cs.keyCollisions ? `<span class="ds-diff-chip ds-diff-drift" title="${cs.keyCollisions.rows} row(s) share duplicate match keys and were excluded from all buckets — pick a better match field in the profile">⚠ ${cs.keyCollisions.rows} dup keys</span>` : ''}
      ${isMD ? `<span class="ds-diff-chip" title="${esc(node.field || 'The link')} is a master-detail relationship — parent required at insert${cs.linkUpdateable === false ? '; not reparentable, so Relink is disabled' : ''}">MD</span>` : ''}
      <span class="ds-diff-chip ds-diff-sync"${csAttr(cs, 'identical', 'in sync')}>${csLbl(cs, 'identical')} in sync</span>`
      : (cs ? `<span class="ds-rec-child-stale">scan stale — ${depth > 1 ? 'the parent' : 'root'} was re-scanned</span>` : '');

    return `
    <div class="ds-rec-child"${depth > 1 ? ' style="margin-left:26px"' : ''}>
      <div class="ds-rec-child-head">
        <button class="ds-tree-toggle" data-recc-toggle="${pathKey}">${open ? '▼' : '▶'}</button>
        <span class="ds-rec-child-title">${'↳'.repeat(depth)} <strong>${esc(childObj)}</strong> <span class="ds-rec-child-via">via ${esc(node.field || '?')}${depth > 1 ? ` · child of ${esc(parentObj)}` : ''}</span></span>
        ${badges}
        ${depth > 1 && (node.children || []).length ? `<span class="ds-rec-child-via" title="Transfer scans two levels deep (children + grandchildren) in v2 — this object's own children aren't scanned here">· deeper levels not scanned (v2)</span>` : ''}
        <span class="ds-rec-child-actions">
          <button class="ds-btn ds-btn-xs ${showCf ? 'ds-btn-config--active' : ''}" ${orderDisabled ? 'disabled' : ''} data-recc-order="${pathKey}"
            title="${orderTitle}">
            ${showCf ? '⤴ before parent' : '⤵ after parent'}
          </button>
          <button class="ds-btn ds-btn-xs" data-recc-scan="${pathKey}" ${scanBlocked ? 'disabled' : ''}
            title="${scanBlocked ? `Scan the parent (${esc(parentObj)}) first — this scan is scoped to its results.` : ''}">${fresh ? '🔎 Rescan' : '🔎 Scan'}</button>
        </span>
      </div>
      ${open && fresh ? childBucketsHtml(node, pathKey, cs, sel, pMissingSet, pExistsSet, depth) : ''}
      ${open && !fresh ? `<div class="ds-rec-child-empty">${scanBlocked ? `Scan the parent (${esc(parentObj)}) section first — this scan is scoped to its results.` : `No fresh scan for this object yet — click 🔎 Scan. The scan is scoped to the ${esc(parentObj)} records above.`}</div>` : ''}
    </div>`;
  }

  // Session visibility (user 2026-08-09: "When an org is not currently
  // authenticated the user needs to know — i have an error because of that
  // that was misleading"). Say it HERE, before any action fails weirdly.
  let _sessNote = '';
  try {
    const _all = _buildAllSessions();
    const _deadOrgs = [
      !_resolveSession(p.sourceOrg, _all)?.sid ? orgLabel(p.sourceOrg) : null,
      !_resolveSession(p.targetOrg, _all)?.sid ? orgLabel(p.targetOrg) : null,
    ].filter(Boolean);
    if (_deadOrgs.length) {
      _sessNote = `<div class="ds-op-banner ds-op-banner-danger" style="border-left:3px solid #dc2626">
        <span class="ds-op-banner-icon">🔒</span>
        <div class="ds-op-banner-body">
          <div class="ds-op-banner-title">${esc(_deadOrgs.join(' and '))} ${_deadOrgs.length > 1 ? 'are' : 'is'} not signed in</div>
          <div class="ds-op-banner-desc">The numbers below come from the last scan, but every button that reads or writes ${_deadOrgs.length > 1 ? 'these orgs' : 'this org'} will fail until you open ${_deadOrgs.length > 1 ? 'them' : 'it'} in a Chrome tab and sign in. Then click 🔄 Refresh state.</div>
        </div>
      </div>`;
    }
  } catch (_) { _sessNote = ''; }

  // SYNC CONTRACT strip (user 2026-08-10: "you are not showing the user
  // what he needs to do to be considered In Sync") — state the definition
  // and the exact remaining work, instead of implying it through columns.
  // HEALTH NOTES (user 2026-08-10: "the user doesn't even know what he
  // needs to fix in this state") — hazards the scan KNOWS but a green
  // light would otherwise swallow: duplicate match keys inside an org
  // (name-ambiguity survives identity matching), and verdicts resting on
  // memory instead of keys.
  const _health = [];
  if (scan.dupKeys?.rows) {
    _health.push(sftkRecDupsHtml(scan, p));
  }
  // The memory note earns its place ONLY next to actual key oddities it is
  // excusing — "review them deliberately" with nothing shown to review is a
  // call to action without objects (user 2026-08-10: "yea but i shows
  // nothing"). A clean state speaks for itself.
  if ((scan.memoryMatched || scan.stampMatched) && scan.dupKeys?.rows) {
    _health.push(`<div class="ds-rec-card-line">🧠 ${(scan.memoryMatched || 0) + (scan.stampMatched || 0)} pair(s) matched by remembered identity, not by name — that is why the duplicates did not block matching. Fix the duplicates; matching itself is fine.</div>`);
  }
  if (srcLocked) _health.push(`<div class="ds-rec-card-line">🔒 Writes to <b>${esc(orgLabel(p.sourceOrg))}</b> are locked — every ← control on this page is off. Unlock it in Connected Orgs if you really mean to write into the source.</div>`);
  if (tgtLocked) _health.push(`<div class="ds-rec-card-line">🔒 Writes to <b>${esc(orgLabel(p.targetOrg))}</b> are locked — ▶ Run will refuse anything that writes into it. Unlock it in Connected Orgs first.</div>`);
  if (scan.personContacts && (scan.personContacts.src || scan.personContacts.tgt)) {
    _health.push(`<div class="ds-rec-card-line">${esc(sftkPaContactsLine(scan.personContacts, orgLabel(p.sourceOrg), orgLabel(p.targetOrg)))}</div>`);
  }
  const _healthHtml = _health.length ? _health.join('') : '';
  // In-sync + clean → NO banner: the green Synced tab IS the message (user
  // 2026-08-11: "remove the message. It will be under the new tab"). Health
  // warnings still surface — a warning must never be swallowed by a redesign.
  // 📎 With the Files toggle ON, missing files BLOCK the silent-clean state:
  // "it should be considered as synced only after the file is transferred".
  const _fdRecs = (scan.fileDrift && !scan.fileDrift.error) ? (scan.fileDrift.records || 0) : 0;
  // CHILDREN gate the verdict too (user 2026-08-18: "when childs are not
  // deployed, it must not show as synced") — this strip previously read the
  // ROOT buckets only, so a clean root hid 1,850 missing children behind a
  // silent-clean state (load test: parents upserted, children dead). Fresh
  // child scans feed the needs-list; child sections WITHOUT a fresh scan
  // make the pair UNVERIFIED, never silently clean.
  const _kids = [];        // fresh child scans that still carry work
  let _kidsUnscanned = 0;  // child sections with no fresh scan for THIS root scan
  {
    const walkKid = (node, pathKey) => {
      const obj = node.objectType || node.childSObject || '?';
      const cs = scan.children?.[pathKey];
      const fresh = !!(cs && cs.status === 'success' && cs.rootRunAt === scan.runAt && cs.objectType === obj);
      if (!fresh) {
        _kidsUnscanned++;
      } else {
        const m = (cs.missingInTarget || []).length, c = (cs.changed || []).length,
              l = (cs.linkMismatch || []).length,  e = (cs.onlyInTarget || []).length;
        if (m + c + l + e) _kids.push({ obj, m, c, l, e });
      }
      (node.children || []).forEach((g, j) => walkKid(g, `${pathKey}.${j}`));
    };
    (p.tree?.children || []).forEach((c, i) => walkKid(c, String(i)));
  }
  const _kidItems = _kids.map(k => `<strong>${esc(k.obj)}</strong>: ${[
    k.m ? `${k.m} pushed` : null, k.c ? `${k.c} resolved` : null,
    k.l ? `${k.l} relinked` : null, k.e ? `${k.e} target-only decided` : null,
  ].filter(Boolean).join(', ')} (child section below)`);
  const _rootClean = !missing.length && !drift.length && !extras.length;
  // Compact cards (user 2026-09-15: "can we improve the following ui
  // section"): counts as chips, one hint line, warnings folded — same facts.
  const _kidChips = _kids.map(k => `<span class="ds-rec-stat ds-rec-stat-kid"><b>${esc(k.obj)}</b> ${[
    k.m ? `${k.m} to insert` : null, k.c ? `${k.c} changed` : null,
    k.l ? `${k.l} to relink` : null, k.e ? `${k.e} target-only` : null,
  ].filter(Boolean).join(' · ')} <span class="ds-rec-stat-sub">child section below</span></span>`);
  const _syncStrip = (_rootClean && !_kids.length)
    ? ((_health.length || _fdRecs || _kidsUnscanned)
      ? `<div class="ds-rec-card ds-rec-card-warn">
          <div class="ds-rec-card-hd"><span class="ds-rec-card-ico">${_fdRecs ? '📎' : _kidsUnscanned ? '🔎' : '⚠'}</span>
            <span class="ds-rec-card-title">${_fdRecs ? 'Fields in sync — files still missing' : _kidsUnscanned ? 'Root object in sync — children unverified' : 'Worth reading before you run'}</span></div>
          ${_fdRecs ? `<div class="ds-rec-card-line">📎 <b>${scan.fileDrift.missingFiles}</b> file(s) exist in <b>${esc(orgLabel(p.sourceOrg))}</b> but not on the matched records in <b>${esc(orgLabel(p.targetOrg))}</b> — not fully synced until they move (🟢 Synced tab → select &amp; move). Changed the source or direction just now? Then these are the same files measured the other way, not new work.</div>` : ''}
          ${_kidsUnscanned ? `<div class="ds-rec-card-line">🔎 ${_kidsUnscanned} child section(s) below ${_kidsUnscanned === 1 ? 'has' : 'have'} no fresh scan against this target — child records are unknown, not verified. Open each section and Scan.</div>` : ''}
          ${_healthHtml}
        </div>`
      : '')
    : `<div class="ds-rec-card ds-rec-card-warn">
        <div class="ds-rec-card-hd"><span class="ds-rec-card-ico">🎯</span>
          <span class="ds-rec-card-title">Still needed to be in sync</span>
          <span class="ds-rec-card-hint">select below → ▶ Run → this re-checks itself</span></div>
        <div class="ds-rec-stats">
          ${missing.length ? `<span class="ds-rec-stat ds-rec-stat-ins"><b>${missing.length}</b> to insert <span class="ds-rec-stat-sub">Insert column</span></span>` : ''}
          ${drift.length ? `<span class="ds-rec-stat ds-rec-stat-chg"><b>${drift.length}</b> changed <span class="ds-rec-stat-sub">pick a winner per row · → source · ← target</span></span>` : ''}
          ${extras.length ? `<span class="ds-rec-stat ds-rec-stat-ext"><b>${extras.length}</b> target-only <span class="ds-rec-stat-sub">🗑 delete, or ← pull into the source (rewrites the source of truth)</span></span>` : ''}
          ${_fdRecs ? `<span class="ds-rec-stat">📎 <b>${scan.fileDrift.missingFiles}</b> file(s) on ${_fdRecs} record(s) <span class="ds-rec-stat-sub">Synced tab</span></span>` : ''}
          ${_kidChips.join('')}
        </div>
        ${_kidsUnscanned ? `<div class="ds-rec-card-line">🔎 ${_kidsUnscanned} child section(s) not scanned against this target yet — unknown until scanned.</div>` : ''}
        ${_healthHtml}
      </div>`;

  setMain(`${headerHtml}
    ${_sessNote}
    ${_journeyHtml}
    <div id="dsRecParentGaps"></div>
    ${_syncStrip}
    <div class="ds-rec-legend" title="What each control on this page writes, and where">
      <span class="ds-rec-legend-dir">⚖ <b>${esc(orgLabel(p.sourceOrg))}</b> → <b>${esc(orgLabel(p.targetOrg))}</b></span>
      <span class="ds-rec-legend-item"><b>→</b> writes into ${esc(orgLabel(p.targetOrg))}</span>
      <span class="ds-rec-legend-item"><b>←</b> writes back into ${esc(orgLabel(p.sourceOrg))} — opt-in, per row</span>
      <span class="ds-rec-legend-item"><b>🗑</b> deletes from ${esc(orgLabel(p.targetOrg))}</span>
      <span class="ds-rec-legend-item">nothing writes until you ▶ Run</span>
    </div>

    ${_recCapNote ? `<div class="ds-rec-card ds-rec-card-warn ds-rec-card-tight"><span class="ds-rec-card-ico">⚠</span><div>${esc(_recCapNote)}</div></div>` : ''}
    ${scan.nearMisses ? `<div class="ds-rec-card ds-rec-card-warn ds-rec-card-tight"><span class="ds-rec-card-ico">≈</span><div>${scan.nearMisses} record pair(s) almost matched — keys differ only by whitespace or case (marked ≈ below). Enable Trim spaces / Case-insensitive in 🎯 Pick Records → Matching, or fix the values, then rescan.</div></div>` : ''}

    ${sftkPicklistGapNote(scan, p.targetOrg, objType)}

    <div class="ds-rec-cols ds-rec-cols-4">
      ${colHtml('Insert', 'in source only', 'ds-diff-missing', '🔴', missing, 'push', 'missingInTarget')}
      ${driftColHtml(drift)}
      ${extrasColHtml(extras)}
      ${syncedColHtml(inSync, scan, p)}
    </div>

    ${!p.ephemeral && (missing.length || extras.length) ? `
    <div class="ds-mm-review-row" style="display:flex;align-items:center;gap:10px;margin:8px 0 2px">
      <button class="ds-btn ds-btn-sm" id="dsMatchReviewBtn"
        title="Manually pair 'in source only' rows with 'in target only' rows that are actually the same record (renamed, typo'd, …). Pairs are remembered per target org and match by identity on every future scan.${(capInfo('missingInTarget').capped || capInfo('onlyInTarget').capped) ? ' Both lists are truncated by this scan — only the rows it carries can be paired here.' : ''}">🔗 Match review (${missing.length} + ${extras.length} listed${(capInfo('missingInTarget').capped || capInfo('onlyInTarget').capped) ? ', truncated' : ' unmatched'})</button>
      <span style="font-size:11.5px;color:var(--subtext)">same record on both sides under different keys? Pair them once — matching then survives renames.</span>
    </div>` : ''}


    ${sftkPhantomDriftNote(scan)}
    ${scan.blankKeys ? `<div class="ds-rec-child-info ds-match-blank-note" style="border-left:3px solid #f59e0b;padding-left:8px;margin:6px 0">⚠ ${scan.blankKeys.rows} row(s) have a blank match key — excluded from matching (${scan.blankKeys.src} source, ${scan.blankKeys.tgt} target). Pick a better-populated match field in 🎯 Pick Records (🧪 Test this key grades candidates).</div>` : ''}
    ${(scan.warnings || []).length ? `<div class="ds-rec-child-info ds-mm-warn-note" style="border-left:3px solid #f59e0b;padding-left:8px;margin:6px 0">⚠ ${esc(scan.warnings.join(' · '))}</div>` : ''}

    ${rootChildren.length ? `
    <div class="ds-rec-children">
      <div class="ds-rec-children-hdr">🔗 Related objects
        <span class="ds-rec-children-sub">insert child records and reconnect them to their parents — scans are scoped to the ${esc(objType)} records above · two levels deep (children + grandchildren) in v2</span>
      </div>
      ${rootChildren.map((c, i) => {
        let html = childSectionHtml(c, String(i), 1);
        // R5 — grandchildren: one level deeper, rendered indented under their
        // parent section. A render error in the new depth-2 path degrades to
        // a warning line instead of killing the whole view.
        (c.children || []).forEach((g, j) => {
          try { html += childSectionHtml(g, `${i}.${j}`, 2); }
          catch (e) { html += `<div class="ds-rec-child-empty">⚠ couldn't render the ${esc(g?.objectType || g?.childSObject || 'grandchild')} section: ${esc(e?.message || String(e))}</div>`; }
        });
        return html;
      }).join('')}
    </div>` : ''}

    <div class="ds-rec-action-bar">
      <div class="ds-rec-action-summary" id="dsRecSummary"></div>
      <label class="ds-rec-delmode" title="How records are written for THIS pair's actions. Auto: synchronous Collections below the threshold, one async Bulk API 2.0 job at or above it. Synchronous: always Collections — slower at scale, every error immediate and per-record. Async: always a Bulk job. Saved on the deployment — the Run page and fan-out use the same setting.">
        <span>Engine:</span>
        <select id="dsRecApiMode" class="ds-select ds-select-sm">
          <option value="auto" ${(p.apiMode || 'auto') === 'auto' ? 'selected' : ''}>Auto — Bulk at ≥ ${(Number(p.bulkThreshold) > 0 ? Number(p.bulkThreshold) : 2000).toLocaleString('en-US')}</option>
          <option value="sync" ${p.apiMode === 'sync' ? 'selected' : ''}>Synchronous — Collections</option>
          <option value="bulk" ${p.apiMode === 'bulk' ? 'selected' : ''}>Async — Bulk API 2.0 job</option>
        </select>
        <span id="dsRecBatchWrap" style="display:inline-flex;align-items:center;gap:4px${p.apiMode === 'bulk' ? ';opacity:.45' : ''}"
          title="Records per synchronous Collections call (1-200; 200 is the Salesforce maximum). Smaller batches isolate failures and duck per-transaction trigger limits. ONLY the synchronous engine batches on the client — a Bulk API 2.0 job uploads everything at once and Salesforce chunks it internally, so this is disabled in Async mode. One exception rides along: with child-first children, the reconnect step always patches links via synchronous calls in batches of the saved value, even on Async runs.">
          <span>batch size</span>
          <input id="dsRecBatchSize" class="ds-input ds-input-sm" type="number" min="1" max="200" step="1"
            style="width:72px;text-align:right" value="${Math.max(1, Math.min(200, Number(p.batchSize) || 200))}"
            ${p.apiMode === 'bulk' ? 'disabled' : ''}>
          <span>per call</span>
        </span>
        <span id="dsRecThreadsWrap" style="display:inline-flex;align-items:center;gap:4px${p.apiMode === 'bulk' ? ';opacity:.45' : ''}"
          title="How many batches run in parallel (1-6). Higher values are faster at scale, but parallel writes can hit row locks when records share a parent — lower this if you see UNABLE_TO_LOCK_ROW. Applies to the synchronous engine only; a Bulk job is a single upload, so this is disabled in Async mode.">
          <span>threads</span>
          <input id="dsRecThreads" class="ds-input ds-input-sm" type="number" min="1" max="6" step="1"
            style="width:56px;text-align:right" value="${Math.max(1, Math.min(6, Number(p.threads) || 1))}"
            ${p.apiMode === 'bulk' ? 'disabled' : ''}>
        </span>
      </label>
      <label class="ds-rec-delmode" title="Recycle Bin: deleted records recoverable for 15 days. Hard delete: permanently purged, not recoverable.">
        <span>Delete mode:</span>
        <select id="dsRecDeleteMode" class="ds-select ds-select-sm">
          <option value="recycle" ${_recDeleteMode === 'recycle' ? 'selected' : ''}>🗑 Recycle Bin (recoverable)</option>
          <option value="hard" ${_recDeleteMode === 'hard' ? 'selected' : ''}>🔥 Hard delete (permanent)</option>
        </select>
      </label>
      <div class="ds-rec-action-btns">
        <button class="ds-btn" id="dsRecCancelBtn">Cancel</button>
        <button class="ds-btn ds-btn-primary ds-btn-lg" id="dsRecRunBtn">▶ Run reconcile</button>
      </div>
    </div>

    <div id="dsRecProgress"></div>
  `);

  function updateSummary() {
    const el = eid('dsRecSummary');
    if (!el) return;
    const parts = [];
    if (_recSel.push.size)      parts.push(`<span class="ds-diff-chip ds-diff-missing">Insert ${_recSel.push.size}</span>`);
    if (_recSel.overwrite.size) parts.push(`<span class="ds-diff-chip ds-diff-drift">→ Update target ${_recSel.overwrite.size}</span>`);
    if (_recSel.updSrc.size)    parts.push(`<span class="ds-diff-chip ds-diff-pull">← Update source ${_recSel.updSrc.size}</span>`);
    if (_recSel.pull.size)      parts.push(`<span class="ds-diff-chip ds-diff-pull">← Pull ${_recSel.pull.size}</span>`);
    if (_recSel.del.size)       parts.push(`<span class="ds-diff-chip ds-diff-extra">Delete ${_recSel.del.size}</span>`);
    // Child-object actions (insert / relink), per relationship.
    for (const [k, sel] of Object.entries(_recChildSel)) {
      const node = getNodeByPath(p.tree, k);
      const obj  = node?.objectType || node?.childSObject || '?';
      if (sel.push.size)        parts.push(`<span class="ds-diff-chip ds-diff-missing">Insert ${sel.push.size} ${esc(obj)}</span>`);
      if (sel.relink.size)      parts.push(`<span class="ds-diff-chip ds-rec-chip-link">⇄ Relink ${sel.relink.size} ${esc(obj)}</span>`);
      if (sel.overwrite?.size)  parts.push(`<span class="ds-diff-chip ds-diff-drift">→ Update ${sel.overwrite.size} ${esc(obj)}</span>`);
      if (sel.del?.size)        parts.push(`<span class="ds-diff-chip ds-diff-extra">Delete ${sel.del.size} ${esc(obj)}</span>`);
    }
    el.innerHTML = parts.length ? `Actions: ${parts.join(' ')}` : '<span style="color:var(--subtext)">Nothing selected</span>';
    const runBtn = eid('dsRecRunBtn');
    if (runBtn) runBtn.disabled = !parts.length;
    // Refresh the extras column subcounts as the user toggles per-row picks.
    const sub = document.querySelector('.ds-rec-extra-subcounts:not(.ds-rec-drift-subcounts)');
    if (sub) {
      const totalExtras = extras.length;
      const pullN = _recSel.pull.size;
      const delN  = _recSel.del.size;
      sub.innerHTML = `
        <span class="ds-rec-extra-sub-pull">← ${pullN} to pull</span>
        <span class="ds-rec-extra-sub-del">🗑 ${delN} to delete</span>
        <span class="ds-rec-extra-sub-skip">${totalExtras - pullN - delN} skipped</span>`;
    }
    // Drift column subcounts likewise.
    const dsub = document.querySelector('.ds-rec-drift-subcounts');
    if (dsub) {
      const pushN = _recSel.overwrite.size;
      const usN   = _recSel.updSrc.size;
      dsub.innerHTML = `
        <span class="ds-rec-drift-sub-push">→ ${pushN} to target</span>
        <span class="ds-rec-extra-sub-pull">← ${usN} to source</span>
        <span class="ds-rec-extra-sub-skip">${drift.length - pushN - usN} skipped</span>`;
    }
  }
  updateSummary();

  // Wire checkboxes for the source-driven columns (push, overwrite)
  document.querySelectorAll('[data-rec-kind]').forEach(cb => {
    cb.addEventListener('change', () => {
      const kind = cb.dataset.recKind, id = cb.dataset.recId;
      if (cb.checked) _recSel[kind].add(id); else _recSel[kind].delete(id);
      updateSummary();
    });
  });
  // All / None per column (push + overwrite only — extras has its own handlers)
  document.querySelectorAll('[data-rec-all]').forEach(btn => btn.addEventListener('click', () => {
    const kind = btn.dataset.recAll;
    document.querySelectorAll(`[data-rec-kind="${kind}"]`).forEach(cb => { cb.checked = true; _recSel[kind].add(cb.dataset.recId); });
    updateSummary();
  }));
  document.querySelectorAll('[data-rec-none]').forEach(btn => btn.addEventListener('click', () => {
    const kind = btn.dataset.recNone;
    document.querySelectorAll(`[data-rec-kind="${kind}"]`).forEach(cb => { cb.checked = false; _recSel[kind].delete(cb.dataset.recId); });
    updateSummary();
  }));

  // Phase 3B — extras column per-row Pull/Delete buttons (mutually exclusive).
  // Click an already-selected action to deselect it (= Skip).
  function paintExtraRow(rowEl, tgtId) {
    const pullBtn = rowEl.querySelector('[data-rec-extra="pull"]');
    const delBtn  = rowEl.querySelector('[data-rec-extra="del"]');
    if (pullBtn) pullBtn.classList.toggle('ds-rec-extra-on-pull', _recSel.pull.has(tgtId));
    if (delBtn)  delBtn.classList.toggle('ds-rec-extra-on-del',   _recSel.del.has(tgtId));
  }
  document.querySelectorAll('[data-rec-extra]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const action = btn.dataset.recExtra;            // 'pull' or 'del'
      const tgtId  = btn.dataset.recId;
      const other  = action === 'pull' ? 'del' : 'pull';
      if (_recSel[action].has(tgtId)) {
        _recSel[action].delete(tgtId);                // toggle off → Skip
      } else {
        _recSel[action].add(tgtId);
        _recSel[other].delete(tgtId);                 // mutually exclusive
      }
      paintExtraRow(btn.closest('.ds-rec-row-extra'), tgtId);
      updateSummary();
    });
  });
  // Bulk: Pull all / Delete all / None for the extras column.
  document.querySelectorAll('[data-rec-extra-all]').forEach(btn => btn.addEventListener('click', () => {
    const action = btn.dataset.recExtraAll;           // 'pull' or 'del'
    const other  = action === 'pull' ? 'del' : 'pull';
    extras.forEach(r => {
      _recSel[action].add(r.targetId);
      _recSel[other].delete(r.targetId);
    });
    document.querySelectorAll('.ds-rec-row-extra').forEach(row => {
      const id = row.querySelector('[data-rec-id]')?.dataset.recId;
      if (id) paintExtraRow(row, id);
    });
    updateSummary();
  }));
  document.querySelector('[data-rec-extra-clear]')?.addEventListener('click', () => {
    extras.forEach(r => { _recSel.pull.delete(r.targetId); _recSel.del.delete(r.targetId); });
    document.querySelectorAll('.ds-rec-row-extra').forEach(row => {
      const id = row.querySelector('[data-rec-id]')?.dataset.recId;
      if (id) paintExtraRow(row, id);
    });
    updateSummary();
  });

  // Phase 3B v2 — drift column per-row direction buttons (→ target wins /
  // ← source wins, mutually exclusive; click the active one to skip).
  function paintDriftRow(rowEl, sid) {
    const pushBtn = rowEl.querySelector('[data-rec-driftdir="overwrite"]');
    const pullBtn = rowEl.querySelector('[data-rec-driftdir="updSrc"]');
    if (pushBtn) pushBtn.classList.toggle('ds-rec-extra-on-push', _recSel.overwrite.has(sid));
    if (pullBtn) pullBtn.classList.toggle('ds-rec-extra-on-pull', _recSel.updSrc.has(sid));
  }
  document.querySelectorAll('[data-rec-driftdir]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const action = btn.dataset.recDriftdir;          // 'overwrite' | 'updSrc'
      const sid    = btn.dataset.recId;
      const other  = action === 'overwrite' ? 'updSrc' : 'overwrite';
      if (_recSel[action].has(sid)) {
        _recSel[action].delete(sid);                   // toggle off → Skip
      } else {
        _recSel[action].add(sid);
        _recSel[other].delete(sid);                    // mutually exclusive
      }
      paintDriftRow(btn.closest('.ds-rec-row-drift'), sid);
      updateSummary();
    });
  });
  document.querySelectorAll('[data-rec-driftdir-all]').forEach(btn => btn.addEventListener('click', () => {
    const action = btn.dataset.recDriftdirAll;
    const other  = action === 'overwrite' ? 'updSrc' : 'overwrite';
    drift.forEach(r => {
      _recSel[action].add(r.sourceId);
      _recSel[other].delete(r.sourceId);
    });
    document.querySelectorAll('.ds-rec-row-drift').forEach(row => {
      const id = row.querySelector('[data-rec-id]')?.dataset.recId;
      if (id) paintDriftRow(row, id);
    });
    updateSummary();
  }));
  document.querySelector('[data-rec-driftdir-clear]')?.addEventListener('click', () => {
    drift.forEach(r => { _recSel.overwrite.delete(r.sourceId); _recSel.updSrc.delete(r.sourceId); });
    document.querySelectorAll('.ds-rec-row-drift').forEach(row => {
      const id = row.querySelector('[data-rec-id]')?.dataset.recId;
      if (id) paintDriftRow(row, id);
    });
    updateSummary();
  });
  // Drift "▸ fields" — the field-by-field compare opens in a wide modal
  // (sftkOpenDriftCompare); the inline expander was too narrow to read.
  const rawKey = r => r ? (typeof sftkMatchKeyLabel === 'function' ? sftkMatchKeyLabel(r.matchKey) : String(r.matchKey ?? '')) : '';
  document.querySelectorAll('[data-rec-drift]').forEach(link => {
    link.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      const [srcId, tgtId] = (link.dataset.recDrift || '').split('|');
      const row = drift.find(r => r.sourceId === srcId);
      sftkOpenDriftCompare(p, objType, srcId, tgtId,
        scan.compareFields || [], scan.compareFieldsTgt || scan.compareFields || [],
        rawKey(row) || srcId, row?.fields || []);
    });
  });

  // Child changed rows: the same ▸ fields and 🔗 the root rows have, driven
  // by the CHILD's object, node and scan (user 2026-09-16: "On child records
  // who are changed you can't open them and see their lookups").
  const childView = (pathKey) => {
    const node = getNodeByPath(p.tree, pathKey);
    const cs = scan.children?.[pathKey];
    const obj = node?.objectType || node?.childSObject;
    if (!node || !cs || !obj) return null;
    // A view of the profile rooted at the child node — NOT a clone: a pick
    // made through it lands on the real node and is saved with the profile.
    return { node, cs, obj, prof: { ...p, tree: node, lastScan: cs } };
  };
  document.querySelectorAll('[data-recc-drift]').forEach(link => {
    link.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      const v = childView(link.dataset.reccDrift); if (!v) return;
      const [srcId, tgtId] = (link.dataset.recPair || '').split('|');
      const row = (v.cs.changed || []).find(r => r.sourceId === srcId);
      sftkOpenDriftCompare(v.prof, v.obj, srcId, tgtId,
        v.cs.compareFields || [], v.cs.compareFieldsTgt || v.cs.compareFields || [],
        rawKey(row) || srcId, row?.fields || []);
    });
  });
  document.querySelectorAll('[data-recc-lkp]').forEach(link => {
    link.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      const v = childView(link.dataset.reccLkp); if (!v) return;
      const srcId = link.dataset.recLkp;
      const expand = document.querySelector(`.ds-rec-lkp-expand[data-lkp-expand-c="${CSS.escape(link.dataset.reccLkp + '|' + srcId)}"]`);
      if (!expand) return;
      const wasOpen = expand.style.display !== 'none';
      expand.style.display = wasOpen ? 'none' : 'block';
      if (!wasOpen && expand.dataset.loaded !== '1') {
        expand.dataset.loaded = '1';
        renderLkpOverridePanel(v.prof, v.obj, srcId, expand, link.dataset.recLkpTgt || null);
      }
    });
  });

  // W2-UI — 🔗 lookup override panel toggles (missing + changed rows).
  // preventDefault matters on the missing rows: the link sits inside the
  // row's <label>, and a plain click would also toggle its push checkbox.
  document.querySelectorAll('[data-rec-lkp]:not([data-recc-lkp])').forEach(link => {
    link.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      const srcId = link.dataset.recLkp;
      const expand = document.querySelector(`.ds-rec-lkp-expand[data-lkp-expand="${CSS.escape(srcId)}"]`);
      if (!expand) return;
      const wasOpen = expand.style.display !== 'none';
      expand.style.display = wasOpen ? 'none' : 'block';
      if (!wasOpen && expand.dataset.loaded !== '1') {
        expand.dataset.loaded = '1';
        renderLkpOverridePanel(p, objType, srcId, expand, link.dataset.recLkpTgt || null);
      }
    });
  });

  // T6 — 🎚 Fix in Picklist Manager buttons (root + every child section).
  sftkWirePicklistFixButtons();

  // ⛓ Parent-gap advisor — recognizes tonight's 401-failure pattern before
  // it happens and offers the fix as one click. Async; never blocks paint.
  sftkRecParentGapAdvisor(p, scan, objType, missing);
  eid('dsRecJourneyBack')?.addEventListener('click', () => {
    const orig = _profiles.find(x => x.id === p._parentOf?.profileId);
    if (!orig) return;
    _reconcileProfile = orig;
    renderReconcile();   // stale-run detection re-scans it with the new parents
  });

  // ── Child section wiring ────────────────────────────────────────────
  document.querySelectorAll('[data-recc-toggle]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccToggle;
    _recChildOpen[k] = !_recChildOpen[k];
    renderReconcile();
  }));
  document.querySelectorAll('[data-recc-scan]').forEach(b => b.addEventListener('click', async () => {
    const k = b.dataset.reccScan;
    b.disabled = true; b.textContent = '⏳ scanning…';
    const res = await scanReconcileChild(p, k);
    if (res?.error) showToast(`Child scan: ${res.error}. Scan it again; if it stays, reload the tabs of both orgs.`, 'error', 6000);
    else _recChildOpen[k] = true;
    renderReconcile();
  }));
  document.querySelectorAll('[data-recc-order]').forEach(b => b.addEventListener('click', () => {
    const k    = b.dataset.reccOrder;
    const node = getNodeByPath(p.tree, k);
    const cur  = (_recOrderOverride[k] ?? node?.insertOrder) === 'childFirst';
    _recOrderOverride[k] = cur ? 'parentFirst' : 'childFirst';   // run-scoped, never saved
    renderReconcile();
  }));
  // Live "n/N selected" — repainted on every selection change so the count
  // stays true while the list scrolls (part of the messy-child-view fix).
  const _reccCount = k => {
    const el = document.querySelector(`[data-recc-count="${k}"]`);
    if (!el) return;
    const total = document.querySelectorAll(`[data-recc-push="${k}"]:not(:disabled)`).length;
    el.textContent = `${childSel(k).push.size}/${total} selected`;
  };
  document.querySelectorAll('[data-recc-push]').forEach(cb => cb.addEventListener('change', () => {
    const sel = childSel(cb.dataset.reccPush);
    if (cb.checked) sel.push.add(cb.dataset.recId); else sel.push.delete(cb.dataset.recId);
    updateSummary(); _reccCount(cb.dataset.reccPush);
  }));
  document.querySelectorAll('[data-recc-all]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccAll, sel = childSel(k);
    document.querySelectorAll(`[data-recc-push="${k}"]:not(:disabled)`).forEach(cb => { cb.checked = true; sel.push.add(cb.dataset.recId); });
    updateSummary(); _reccCount(k);
  }));
  document.querySelectorAll('[data-recc-none]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccNone, sel = childSel(k);
    document.querySelectorAll(`[data-recc-push="${k}"]`).forEach(cb => { cb.checked = false; });
    sel.push.clear();
    updateSummary(); _reccCount(k);
  }));
  // Per-parent-group select/clear — the buttons live inside a <summary>, so
  // preventDefault keeps a click from also toggling the fold.
  document.querySelectorAll('[data-recc-gall]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    const k = b.dataset.reccGall, sel = childSel(k);
    document.querySelectorAll(`[data-recc-push="${k}"][data-rec-pgroup="${b.dataset.recPgroup}"]:not(:disabled)`)
      .forEach(cb => { cb.checked = true; sel.push.add(cb.dataset.recId); });
    updateSummary(); _reccCount(k);
  }));
  document.querySelectorAll('[data-recc-gnone]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    const k = b.dataset.reccGnone, sel = childSel(k);
    document.querySelectorAll(`[data-recc-push="${k}"][data-rec-pgroup="${b.dataset.recPgroup}"]`)
      .forEach(cb => { cb.checked = false; sel.push.delete(cb.dataset.recId); });
    updateSummary(); _reccCount(k);
  }));
  document.querySelectorAll('[data-recc-relink]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    const sel = childSel(b.dataset.reccRelink), id = b.dataset.recId;
    if (sel.relink.has(id)) sel.relink.delete(id); else sel.relink.add(id);
    b.classList.toggle('ds-rec-extra-on-push', sel.relink.has(id));
    updateSummary();
  }));
  document.querySelectorAll('[data-recc-relink-all]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccRelinkAll, sel = childSel(k);
    (scan.children?.[k]?.linkMismatch || []).forEach(r => sel.relink.add(r.targetId));
    document.querySelectorAll(`[data-recc-relink="${k}"]`).forEach(x => x.classList.add('ds-rec-extra-on-push'));
    updateSummary();
  }));
  document.querySelectorAll('[data-recc-relink-none]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccRelinkNone;
    childSel(k).relink.clear();
    document.querySelectorAll(`[data-recc-relink="${k}"]`).forEach(x => x.classList.remove('ds-rec-extra-on-push'));
    updateSummary();
  }));
  // R4 — child drift → overwrite toggles (per-row + All/None).
  document.querySelectorAll('[data-recc-ovw]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    const sel = childSel(b.dataset.reccOvw), id = b.dataset.recId;
    if (sel.overwrite.has(id)) sel.overwrite.delete(id); else sel.overwrite.add(id);
    b.classList.toggle('ds-rec-extra-on-push', sel.overwrite.has(id));
    updateSummary();
  }));
  document.querySelectorAll('[data-recc-ovw-all]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccOvwAll, sel = childSel(k);
    (scan.children?.[k]?.changed || []).forEach(r => { if (r.sourceId) sel.overwrite.add(r.sourceId); });
    document.querySelectorAll(`[data-recc-ovw="${k}"]`).forEach(x => x.classList.add('ds-rec-extra-on-push'));
    updateSummary();
  }));
  document.querySelectorAll('[data-recc-ovw-none]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccOvwNone;
    childSel(k).overwrite.clear();
    document.querySelectorAll(`[data-recc-ovw="${k}"]`).forEach(x => x.classList.remove('ds-rec-extra-on-push'));
    updateSummary();
  }));
  // R4 — child target-only 🗑 delete toggles. R3 — "🗑 All" skips rows tagged
  // as possible orphans; they stay individually selectable.
  document.querySelectorAll('[data-recc-del]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    const sel = childSel(b.dataset.reccDel), id = b.dataset.recId;
    if (sel.del.has(id)) sel.del.delete(id); else sel.del.add(id);
    b.classList.toggle('ds-rec-extra-on-del', sel.del.has(id));
    updateSummary();
  }));
  document.querySelectorAll('[data-recc-del-all]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccDelAll, sel = childSel(k);
    (scan.children?.[k]?.onlyInTarget || []).forEach(r => { if (r.targetId && !r.orphan) sel.del.add(r.targetId); });
    document.querySelectorAll(`[data-recc-del="${k}"]`).forEach(x => {
      x.classList.toggle('ds-rec-extra-on-del', sel.del.has(x.dataset.recId));
    });
    updateSummary();
  }));
  document.querySelectorAll('[data-recc-del-none]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.reccDelNone;
    childSel(k).del.clear();
    document.querySelectorAll(`[data-recc-del="${k}"]`).forEach(x => x.classList.remove('ds-rec-extra-on-del'));
    updateSummary();
  }));

  eid('dsRecBackBtn')?.addEventListener('click', renderProfiles);
  eid('dsRecCancelBtn')?.addEventListener('click', renderProfiles);
  eid('dsRecRefreshBtn')?.addEventListener('click', async () => {
    sftkForgetOrgReads();
    await window.refreshProfileState(p.id);
    { const _fp = _profiles.find(x => x.id === p.id); if (_fp) _reconcileProfile = _fp; }
    _recSel = { push: new Set(), overwrite: new Set(), updSrc: new Set(), del: new Set(), pull: new Set() };
    _recChildSel = {};   // child buckets changed too — selections are stale
    renderReconcile();
  });
  // Engine controls (user 2026-08-17: "since we deploy to each target
  // separately, i want to select bulk api / batch size in reconcile").
  // Same persistence contract as the Run page and the fan-out: saved ON THE
  // PROFILE (the engine reads profile.apiMode/batchSize at run start, and
  // Transfer's push spreads this profile object into the engine message).
  // For an ephemeral chooser pair, mirror onto the REAL profile via _ringOf
  // so the choice survives the session — the clone alone would evaporate.
  const _recEnginePersist = () => sftkRecEnginePersist(p);
  eid('dsRecApiMode')?.addEventListener('change', async e => {
    const v = e.target.value;
    if (v === 'sync' || v === 'bulk') p.apiMode = v; else delete p.apiMode;
    // Batch size is a SYNCHRONOUS-engine knob — Bulk jobs ignore it, so the
    // input goes inert the moment Async is picked (user 2026-08-18: "user
    // has no idea what he is selecting").
    const bi = eid('dsRecBatchSize'), bw = eid('dsRecBatchWrap');
    if (bi) bi.disabled = v === 'bulk';
    if (bw) bw.style.opacity = v === 'bulk' ? '.45' : '';
    const ti = eid('dsRecThreads'), tw = eid('dsRecThreadsWrap');
    if (ti) ti.disabled = v === 'bulk';
    if (tw) tw.style.opacity = v === 'bulk' ? '.45' : '';
    await _recEnginePersist();
  });
  eid('dsRecThreads')?.addEventListener('change', async e => {
    const n = Math.max(1, Math.min(6, parseInt(e.target.value, 10) || 1));
    e.target.value = n;
    if (n === 1) delete p.threads; else p.threads = n;
    await _recEnginePersist();
  });
  eid('dsRecBatchSize')?.addEventListener('change', async e => {
    const n = Math.max(1, Math.min(200, parseInt(e.target.value, 10) || 200));
    e.target.value = n;
    if (n === 200) delete p.batchSize; else p.batchSize = n;
    await _recEnginePersist();
  });
  eid('dsRecDeleteMode')?.addEventListener('change', e => { _recDeleteMode = e.target.value; });
  eid('dsRecRunBtn')?.addEventListener('click', () => runReconcile(p, objType, { missing, drift, extras }));
  sftkRecWireDupFix(document, p, scan);
  // 🔀 Show them with their merge: the merge lives on the Deploy page — the button opens its ⚠ Needs a decision tab
  if (typeof window.sftkOpenDeployTab === 'function' && typeof sftkDepTabAsk === 'function') {
    document.querySelectorAll('[data-dep-tab-go]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); window.sftkOpenDeployTab(sftkDepTabAsk(b.dataset)); }));
  }
  eid('dsMatchReviewBtn')?.addEventListener('click', () => openMatchReview(p));
  eid('dsInSyncTableBtn')?.addEventListener('click', () => sftkShowInSyncRecords(p, scan));
  eid('dsStampPairsBtn')?.addEventListener('click', () => reconcileStampPairs(p, scan));
  // 📎 Synced-tab file selection + direct move.
  const _fselBtnSync = () => {
    const btn = eid('dsRecMoveFiles');
    // Never re-arm mid-flight — a checkbox change during a move would
    // otherwise re-enable the button and allow a concurrent transfer whose
    // target-checksum snapshot predates the first run's writes (dup files).
    if (btn && !_fileMoveInFlight) { btn.disabled = !_recFileSel.size; btn.textContent = `📎 Move ${_recFileSel.size || ''} selected`; }
  };
  document.querySelectorAll('[data-rec-fsel]').forEach(cb => cb.addEventListener('change', () => {
    if (cb.checked) _recFileSel.add(cb.dataset.recFsel); else _recFileSel.delete(cb.dataset.recFsel);
    _fselBtnSync();
  }));
  document.querySelector('[data-rec-fsel-all]')?.addEventListener('click', () => {
    document.querySelectorAll('[data-rec-fsel]').forEach(cb => { cb.checked = true; _recFileSel.add(cb.dataset.recFsel); });
    _fselBtnSync();
  });
  document.querySelector('[data-rec-fsel-none]')?.addEventListener('click', () => {
    _recFileSel.clear();
    document.querySelectorAll('[data-rec-fsel]').forEach(cb => { cb.checked = false; });
    _fselBtnSync();
  });
  eid('dsRecMoveFiles')?.addEventListener('click', () => sftkMoveSelectedFiles(p, scan));
}

// ════════════════════════════════════════════════════════════════
// M3c — MATCH REVIEW: human pairing of unmatched rows → match memory
// ════════════════════════════════════════════════════════════════
// Left list: "in source only" rows. For the selected row, the right list
// shows the top-5 "in target only" candidates ranked by sftkPairSimilarity
// on the (already-normalized) match keys. The % is a RANKING HINT ONLY —
// nothing is ever paired automatically; [Pair ⇒] is the human decision.
// Pairing records srcId→tgtId via window.sftkLearnPairs (persistent match
// memory, per target org), removes both rows from the scan buckets in
// place, and re-renders the modal. Not offered on ephemeral profiles
// (ring/compare clones) — memory belongs to the saved deployment.
function openMatchReview(p) {
  // 2026-10-31 (user: "how can we take this thing and make it better? and more easy to understand?
  // ui and functionality"): pairs made here can be taken back, every candidate says how alike it
  // is and why, both records open, and the words say what a pair does.
  const scan = p?.lastScan;
  if (!scan) return;
  const tgtKey = _orgKey(p.targetOrg || '');
  const lbl = k => esc(typeof sftkMatchKeyLabel === 'function' ? sftkMatchKeyLabel(k) : String(k ?? ''));
  const srcL = orgLabel(p.sourceOrg || ''), tgtL = orgLabel(p.targetOrg || '');
  const url = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
  const obj = scan.objectType || '';
  const madeHere = [];    // pairs made in this dialog: { srcRow, tgtRow } — each can be taken back
  let selSrcId = null;    // the "in source only" record picked on the left
  let clearArmed = false; // two-click confirm for the forget-all button
  let showAll = false;    // every candidate, not just the six most alike
  const pct = s => Math.round((Number(s) || 0) * 100);
  const word = s => s >= 0.8 ? 'very alike' : s >= 0.5 ? 'alike' : s > 0 ? 'a little alike' : 'nothing in common';

  function finish() {
    closeModal();
    if (madeHere.length) {
      showToast(`${madeHere.length} pair(s) remembered for ${tgtL} — 🔄 Refresh state to see where each now lands`, 'success', 6000);
      renderReconcile();
    }
  }

  function render() {
    const missing = scan.missingInTarget || [];
    const extras  = scan.onlyInTarget || [];
    const memN    = Object.keys((p.matchMemory || {})[tgtKey] || {}).length;
    clearArmed = false;
    if (!selSrcId || !missing.some(r => r.sourceId === selSrcId)) selSrcId = missing.length ? missing[0].sourceId : null;
    const selRow = missing.find(r => r.sourceId === selSrcId) || null;

    const srcList = missing.length ? missing.map(r => `
      <div class="ds-mm-src${r.sourceId === selSrcId ? ' ds-mm-on' : ''}" data-mm-src="${esc(r.sourceId)}" title="${lbl(r.matchKey)}">
        <span class="ds-mm-name">${lbl(r.matchKey)}</span>
        <a class="ds-dep-open" href="${url(p.sourceOrg, r.sourceId)}" target="_blank" rel="noopener" title="Open this ${esc(srcL)} record">open ↗</a>
      </div>`).join('')
      : `<div class="ds-mm-empty">Every ${esc(srcL)} record has its match 🎉</div>`;

    let candHtml;
    if (!selRow) {
      candHtml = `<div class="ds-mm-empty">Pick a record on the left.</div>`;
    } else if (!extras.length) {
      candHtml = `<div class="ds-mm-empty">${esc(tgtL)} has no unmatched record left to pair with — this one is new there and is inserted.</div>`;
    } else {
      const ranked = extras.map(r => {
        let parts = { score: 0, prefix: 0, bigrams: 0, words: 0 };
        try { parts = sftkPairSimilarityParts(String(selRow.matchKey ?? ''), String(r.matchKey ?? '')); } catch (_) { /* unranked */ }
        return { r, sim: parts.score, parts };
      }).sort((a, b) => b.sim - a.sim);
      const shown = showAll ? ranked : ranked.slice(0, 6);
      candHtml = shown.map(c => `
        <div class="ds-mm-cand">
          <span class="ds-mm-sim" title="How alike the two names are — the best of: shares the start ${pct(c.parts.prefix)}% · letter pairs in common ${pct(c.parts.bigrams)}% · words in common ${pct(c.parts.words)}%. A ranking hint only — you decide.">
            <span class="ds-mm-bar"><span style="width:${pct(c.sim)}%"></span></span><b>${pct(c.sim)}%</b><span class="ds-mm-word">${word(c.sim)}</span></span>
          <span class="ds-mm-name" title="${lbl(c.r.matchKey)}">${lbl(c.r.matchKey)}${c.r.orphan ? ' <span class="ds-chip" title="Its parent is not in the target either">possible orphan</span>' : ''}</span>
          <a class="ds-dep-open" href="${url(p.targetOrg, c.r.targetId)}" target="_blank" rel="noopener" title="Open this ${esc(tgtL)} record">open ↗</a>
          <button class="ds-btn ds-btn-xs ds-btn-primary" data-mm-pair="${esc(c.r.targetId)}" title="These two are the SAME record: the pair is remembered for ${esc(tgtL)} and used on every scan from now on, even after a rename.">🔗 Pair</button>
        </div>`).join('')
        + (ranked.length > shown.length ? `<button class="ds-btn ds-btn-xs ds-mm-more" data-mm-more="1">Show the other ${ranked.length - shown.length}</button>` : '')
        + `<div class="ds-mm-none">None of these is it? Leave it — it is inserted as a new ${esc(tgtL)} record.</div>`;
    }

    // L6 — Match review pairs rows out of the SHIPPED buckets, so on a capped
    // scan "no unmatched target records to pair with" can mean "none in the
    // slice", and the row you want may simply not be here. Say it once, at the
    // top; '' (and no banner) when the scan was complete.
    let mmCapNote = '';
    try {
      const mi = window.sftkScanBucketInfo(scan, 'missingInTarget');
      const ei = window.sftkScanBucketInfo(scan, 'onlyInTarget');
      if (mi.capped || ei.capped) {
        mmCapNote = `⚠ Both lists come from a TRUNCATED scan — in source only ${window.sftkBucketCountLabel(mi.shown, mi.total, mi.capped, mi.totalIsFloor)}, in target only ${window.sftkBucketCountLabel(ei.shown, ei.total, ei.capped, ei.totalIsFloor)}. `
          + `A record that isn't listed here has NOT been ruled out as a match — it was never loaded. Narrow the deployment's WHERE filter and re-scan to pair the rest.`;
      }
    } catch (_) { mmCapNote = ''; }

    const made = madeHere.length ? `<div class="ds-mm-made"><b>Paired now (${madeHere.length})</b> <span class="ds-dep-muted">— remembered already; ↩ takes one back</span>
      ${madeHere.map((m, i) => `<div class="ds-mm-pair"><span class="ds-mm-name">${lbl(m.srcRow.matchKey)}</span><span class="ds-dep-muted">is</span><span class="ds-mm-name">${lbl(m.tgtRow.matchKey)}</span><button class="ds-btn ds-btn-xs" data-mm-unpair="${i}" title="Forget this pair — both records go back to their lists">↩ Unpair</button></div>`).join('')}</div>` : '';

    showModal(`
      <div class="ds-modal-header">🔗 Pair records by hand — ${esc(obj)}<span class="ds-dc-modal-sub">the same record under a different name in each org</span></div>
      <div class="ds-modal-body">
        <p class="ds-mm-intro">Left: ${esc(srcL)} records with no match. Right: unmatched ${esc(tgtL)} records, ranked by how alike the names are. Two that are the same record? 🔗 Pair them — remembered for ${esc(tgtL)}, used on every scan from now on; the record then shows under 🟡 Changed or 🟢 Synced instead of 🔴 Insert.</p>
        <details class="ds-mm-how"><summary>How the % is measured</summary><div>The two names are compared as the scan matches them (the match key, case and punctuation ignored). Three measures are taken and the best one counts: how much of the <b>start</b> they share, how many <b>letter pairs</b> they have in common (a typo or a changed ending still scores), and how many <b>words</b> they share (reordered or added words still score). 100% is the same text. The % only orders the list — nothing is paired without your click.</div></details>
        ${mmCapNote ? `<div class="ds-rec-child-info ds-rec-cap-note ds-mm-cap">${esc(mmCapNote)}</div>` : ''}
        <div class="ds-mm-grid">
          <div class="ds-mm-col"><div class="ds-mm-hd">🔴 Only in ${esc(srcL)} (${missing.length}${mmCapNote ? ' listed' : ''})</div>${srcList}</div>
          <div class="ds-mm-col ds-mm-col-r"><div class="ds-mm-hd">🔵 Only in ${esc(tgtL)}${selRow ? ` — ranked for <em>${lbl(selRow.matchKey)}</em>` : ''}</div>${candHtml}</div>
        </div>
        ${made}
      </div>
      <div class="ds-modal-footer ds-mm-foot">
        <span class="ds-dep-muted">🧠 ${memN.toLocaleString('en-US')} pair(s) remembered for ${esc(tgtL)}</span>
        <button class="ds-btn ds-btn-xs" id="dsMmClearMem" ${memN ? '' : 'disabled'} title="Forget every remembered pair for this target org — those records match by name again on the next scan.">Forget them all…</button>
        <span class="ds-dep-sp"></span>
        <button class="ds-btn ds-btn-primary" id="dsMmClose">Done</button>
      </div>`);

    // room for two names, their links and the buttons on one line
    { const box = eid('dsModalBox'); if (box) { box.style.width = 'min(1000px, 94vw)'; box.style.maxWidth = '94vw'; } }
    document.querySelectorAll('[data-mm-src]').forEach(el => el.addEventListener('click', () => { selSrcId = el.dataset.mmSrc; showAll = false; render(); }));
    document.querySelector('[data-mm-more]')?.addEventListener('click', () => { showAll = true; render(); });

    document.querySelectorAll('[data-mm-pair]').forEach(btn =>
      btn.addEventListener('click', async () => {
        const tgtId  = btn.dataset.mmPair;
        const srcRow = (scan.missingInTarget || []).find(r => r.sourceId === selSrcId);
        const tgtRow = (scan.onlyInTarget || []).find(r => r.targetId === tgtId);
        if (!srcRow || !tgtRow) return;
        try {
          await window.sftkLearnPairs?.(p.id, p.targetOrg, [[srcRow.sourceId, tgtRow.targetId]]);
          // Remove BOTH rows from the scan buckets in place — the pair is no
          // longer "missing"/"extra". Its identical-vs-drift status needs a
          // rescan (the closing toast says so).
          const mi = (scan.missingInTarget || []).indexOf(srcRow);
          if (mi !== -1) scan.missingInTarget.splice(mi, 1);
          const ei = (scan.onlyInTarget || []).indexOf(tgtRow);
          if (ei !== -1) scan.onlyInTarget.splice(ei, 1);
          // Drop them from pending reconcile selections — running an Insert
          // (or Delete/Pull) against a just-paired record would duplicate it.
          _recSel.push.delete(srcRow.sourceId);
          _recSel.del.delete(tgtRow.targetId);
          _recSel.pull.delete(tgtRow.targetId);
          madeHere.push({ srcRow, tgtRow });
          if (!p.ephemeral) await storageSaveProfiles();   // persist the bucket edit
        } catch (e) {
          showToast(`Couldn't record the pair: ${e?.message || e}. Try again; if it stays, reload this page.`, 'error', 5000);
        }
        render();
      }));

    // ↩ a pair made here is forgotten again and both records return to their lists
    document.querySelectorAll('[data-mm-unpair]').forEach(btn =>
      btn.addEventListener('click', async () => {
        const m = madeHere[Number(btn.dataset.mmUnpair)];
        if (!m) return;
        try {
          await window.sftkForgetPairs?.(p.id, p.targetOrg, [m.srcRow.sourceId]);
          (scan.missingInTarget = scan.missingInTarget || []).push(m.srcRow);
          (scan.onlyInTarget = scan.onlyInTarget || []).push(m.tgtRow);
          madeHere.splice(madeHere.indexOf(m), 1);
          selSrcId = m.srcRow.sourceId;
          if (!p.ephemeral) await storageSaveProfiles();
        } catch (e) {
          showToast(`Couldn't take the pair back: ${e?.message || e}. Try again; if it stays, reload this page.`, 'error', 5000);
        }
        render();
      }));

    eid('dsMmClearMem')?.addEventListener('click', async () => {
      const b = eid('dsMmClearMem');
      if (!clearArmed) {
        clearArmed = true;
        if (b) {
          b.textContent = `⚠ Really forget ${memN} remembered pair(s)? Click again`;
          b.classList.add('ds-btn-danger');
        }
        return;
      }
      try {
        if (p.matchMemory) delete p.matchMemory[tgtKey];
        const real = _profiles.find(x => x.id === p.id);
        if (real && real !== p && real.matchMemory) delete real.matchMemory[tgtKey];
        await storageSaveProfiles();
        showToast(`Every remembered pair for ${tgtL} is forgotten — the next scan matches by name only`, 'success', 4500);
      } catch (e) {
        showToast(`Couldn't clear match memory: ${e?.message || e}. Try again; if it stays, reload this page.`, 'error', 5000);
      }
      render();
    });

    eid('dsMmClose')?.addEventListener('click', finish);
  }
  render();
}

// Execute the selected reconcile actions. Deletes require a confirmation
// modal (destructive). Push reuses the transfer engine (root-only profile
// clone). Overwrite uses SF_COLLECTIONS_UPDATE.
// What a run is about to write, per org, in the words the typed confirmation
// shows. Pure. An empty string means "this run writes nothing into that org".
// 2026-09-21: the typed gate covered deletes only, so a plain insert or
// overwrite into a production target ran on a single click.
// 🧪 "the dry run that passed was THIS selection": the key the Deploy page
// compares against the last dry run's — the ticked inserts, per tree path.
// Any change to what is ticked changes the key and the hint goes away.
function sftkProbeSelKey(profileId, recSel, recChildSel) {
  const ids = [...((recSel && recSel.push) || [])].sort();
  const kids = Object.entries(recChildSel || {}).map(([k, s]) => `${k}:${[...((s && s.push) || [])].sort().join(',')}`).filter(x => !/:$/.test(x)).sort();
  // …and every other ticked action (updates, relinks, deletes, the source side): a dry run checks updates too, so
  // ticking more of them is another selection (hunt 2026-12-19: "every record would be written" stayed on screen)
  const rest = [['', recSel], ...Object.entries(recChildSel || {})].flatMap(([k, s]) => Object.keys(s || {}).filter(a => a !== 'push' && s[a] && s[a].size)
    .map(a => `${k}.${a}:${[...s[a]].sort().join(',')}`)).sort();
  return `${profileId}|${ids.join(',')}|${kids.join(';')}${rest.length ? `|${rest.join(';')}` : ''}`;
}

// ── 🧪 → ▶ Did the real run do what the dry run said? (owner 2026-11-26/27: "how can we make sure dry run works
// the same as full deployment") ── When ▶ Deploy runs the very selection a finished dry run checked, the two History
// entries are compared per object and operation, and the refused inserts record by record. PURE.
//   dry:  the dry run's History entry  { probe: { byObj, updates }, summary: { obj: { failedSourceIds } } }
//   real: the run's History entry      { summary: { obj: { inserted, insertedFailed, updated | overwritten, … } } }
// → { rows: [{ obj, op, dryW, dryR, dryNotChecked, realW, realR, partial, same, onlyReal, onlyDry }], lines: [{ ok, text }], same }
// PURE. " of 14:05" for the dry run a run is compared with ('' when its time is not known).
function sftkDryWhen(at) {
  const d = at ? new Date(at) : null;
  if (!d || isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return ` of ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function sftkDryVsReal(dry, real) {
  const n = v => Number(v) || 0, f = v => n(v).toLocaleString('en-US'), rows = [];
  const P = (dry && dry.probe) || {}, S = (real && real.summary) || {}, DS = (dry && dry.summary) || {};
  const ids = l => (Array.isArray(l) ? l : []).map(x => (typeof x === 'string' ? { id: x } : x)).filter(x => x && x.id);
  for (const o of new Set([...Object.keys(P.byObj || {}), ...Object.keys(P.updates || {})])) {
    const d = (P.byObj || {})[o], u = (P.updates || {})[o], r = S[o] || {};
    if (d && n(d.probed)) {
      // not every selected record got a verdict: the numbers cannot be expected to agree
      const partial = n(d.unreached) + n(d.earlier) + n(d.unbuilt) + n(d.deep) > 0 || n(d.sampledOf) > n(d.probed);
      const dl = ids(DS[o] && DS[o].failedSourceIds), rl = ids(r.failedSourceIds);
      const dset = new Set(dl.map(x => x.id)), rset = new Set(rl.map(x => x.id));
      // counts-only mode keeps no names: a dry run that refused some and lists none is compared by its counts alone
      const noNames = !dl.length && n(d.refused) > 0;
      const onlyReal = noNames ? [] : rl.filter(x => !dset.has(x.id)), onlyDry = dl.filter(x => !rset.has(x.id));
      const row = { obj: o, op: 'Insert', dryW: n(d.wouldWrite), dryR: n(d.refused), dryNotChecked: n(d.cascade), realW: n(r.inserted), realR: n(r.insertedFailed),
        partial, onlyReal: onlyReal.slice(0, 20), onlyDry: onlyDry.slice(0, 20) };
      // the children of a refused parent: the dry run does not send them, a real run does not insert them — it may
      // or may not count them as refused, so both readings agree
      row.same = !partial && row.dryW === row.realW && (row.dryR === row.realR || row.dryR + row.dryNotChecked === row.realR) && !onlyDry.length
        && onlyReal.length <= row.dryNotChecked;
      rows.push(row);
    }
    if (u && n(u.probed)) {
      const partial = n(u.unchecked) > 0 || n(u.sampledOf) > n(u.probed);
      const row = { obj: o, op: 'Update', dryW: n(u.wouldWrite), dryR: n(u.refused), dryNotChecked: 0, realW: n(r.updated) + n(r.overwritten), realR: n(r.updatedFailed) + n(r.overwrittenFailed), partial, onlyReal: [], onlyDry: [] };
      row.same = !partial && row.dryW === row.realW && row.dryR === row.realR;
      rows.push(row);
    }
  }
  const names = l => l.slice(0, 5).map(x => `${x.label || x.id}${x.error ? ` (${String(x.error).replace(/\s+/g, ' ').slice(0, 90)})` : ''}`).join(' · ') + (l.length > 5 ? ` and ${l.length - 5} more` : '');
  const lines = rows.map(r => r.same
    ? { ok: true, text: `${r.obj} · ${r.op}: as the dry run said — ${f(r.realW)} written, ${f(r.realR)} refused` }
    : { ok: false, text: `${r.obj} · ${r.op}: the dry run said ${f(r.dryW)} would be written and ${f(r.dryR)} refused${r.dryNotChecked ? ` (${f(r.dryNotChecked)} more not checked: their parent was refused)` : ''}; this run wrote ${f(r.realW)} and refused ${f(r.realR)}${r.partial ? '. The dry run did not check every selected record' : ''}${r.onlyReal.length ? `. Refused now and not in the dry run: ${names(r.onlyReal)}` : ''}${r.onlyDry.length ? `. Refused in the dry run and not now: ${names(r.onlyDry)}` : ''}.` });
  return { rows, lines, same: rows.length > 0 && rows.every(r => r.same) };
}

function sftkRecGuardedWrites(c, objType) {
  const n = v => Number(v) || 0;
  const join = a => { const l = a.filter(Boolean); return l.length ? l.join(' + ') + ' record(s)' : ''; };
  return {
    tgt: join([
      n(c.ins)      ? `insert ${n(c.ins)} ${objType}` : null,
      n(c.ovw)      ? `overwrite ${n(c.ovw)} ${objType}` : null,
      n(c.childIns) ? `insert ${n(c.childIns)} child` : null,
      n(c.childOvw) ? `overwrite ${n(c.childOvw)} child` : null,
      n(c.relink)   ? `re-link ${n(c.relink)} child` : null,
      n(c.del)      ? `delete ${n(c.del)} ${objType}` : null,
      n(c.childDel) ? `delete ${n(c.childDel)} child` : null
    ]),
    src: join([
      n(c.pull)   ? `insert ${n(c.pull)} ${objType}` : null,
      n(c.updSrc) ? `update ${n(c.updSrc)} ${objType}` : null
    ])
  };
}

// ── What a stopped run says (2026-11-15) ───────────────────────────────────
// Live check: a dry run with the network dropped ~10 s. The History entry told the truth; the page did not —
// green checks on "0 of 5 would be written, 5 not reached" and "0 of 0 would be written", "Dry run complete",
// and "🧪 dry run: 0 would be refused" next to ▶ Deploy. These three PURE functions are the page's words.
//
// One 🧪 result line of the run log. a = the engine's verdict counts for the object; expected = how many of it
// were selected (0 = none, so "nothing to check" is the truth; undefined = some).
function sftkProbeLine(obj, a, expected) {
  a = a || {};
  const n = k => Number(a[k]) || 0, f = v => Number(v).toLocaleString('en-US');
  if (!n('probed')) {
    return expected === 0
      ? { icon: 'ℹ', cls: 'ds-prog-note', text: `${obj}: no insert selected — nothing to check` }
      // selected, and Salesforce checked none of them: not a clean "0 of 0"
      : { icon: '⚠', cls: 'ds-prog-warn', text: `${obj}: no record was checked` };
  }
  const text = `${obj}: ${f(n('wouldWrite'))} of ${f(n('probed'))} would be written${n('refused') ? `, ${f(n('refused'))} refused` : ''}${n('cascade') ? `, ${f(n('cascade'))} not checked (their parent would be refused)` : ''}${n('earlier') ? `, ${f(n('earlier'))} not checked (they point at a record an earlier step creates)` : ''}${n('unreached') ? `, ${f(n('unreached'))} not reached` : ''}${n('deep') ? `, ${f(n('deep'))} not checked (more than 5 object levels deep)` : ''}${n('noLink') ? `, ${f(n('noLink'))} checked without their parent link (child-first)` : ''}${n('sampledOf') ? ` — a sample: the first ${f(n('probed'))} of ${f(n('sampledOf'))}` : ''}`;
  if (n('refused')) return { icon: '⚠', cls: 'ds-prog-err', text };
  // green only when every record in the transaction would be written
  if (n('unreached') || n('cascade') || n('earlier') || n('wouldWrite') < n('probed')) return { icon: '⚠', cls: 'ds-prog-warn', text };
  return { icon: '✅', cls: '', text };
}
// ── The dry run's result as a table (owner 2026-11-23: "dry run is unreadable and hard to understand") ──────
// The verdict was the last of some twenty lines, every count was said two or three times (the object's card, its
// log line, the headline) and the engine's notes sat between them. The top of the log now carries ONE table —
// a row per object, the same numbers the headline adds up — and the step-by-step log folds under it.
// PURE. byObj: obj → the engine's verdict counts (+ unbuilt) · expected: obj → how many were selected for insert
// → { rows: [{ obj, inRun, would, refused, notChecked, why: [text], leftOut }], total: { inRun, would, refused, notChecked }, leftOut: [{ obj, n }] }
//   inRun      = records the dry run took (checked by Salesforce, or built and never reached)
//   notChecked = in the run, no answer: the parent would be refused, an earlier step creates what it points at,
//                not reached, never built
//   leftOut    = selected, not in the run at all: beyond the sample of a finished run
//   updates (2026-11-26): obj → { probed, wouldWrite, refused, unchecked, sampledOf } — the updates of changed
//   records, checked in their own rolled-back transaction. Every row says its operation: op 'Insert' | 'Update'.
function sftkProbeTable(byObj, expected, updates) {
  const out = { rows: [], total: { inRun: 0, would: 0, refused: 0, notChecked: 0 }, leftOut: [] };
  const f = v => Number(v).toLocaleString('en-US');
  const names = [...new Set([...Object.keys(expected || {}), ...Object.keys(byObj || {}), ...Object.keys(updates || {})])];
  const add = row => { out.rows.push(row); for (const k of Object.keys(out.total)) out.total[k] += row[k]; if (row.leftOut) out.leftOut.push({ obj: row.obj, n: row.leftOut, ...(row.op === 'Update' ? { op: 'Update' } : {}) }); };
  for (const obj of names) {
    const a = (byObj && byObj[obj]) || {}, n = k => Math.max(0, Number(a[k]) || 0);
    const exp = expected && expected[obj] != null ? Math.max(0, Number(expected[obj]) || 0) : null;
    if (n('probed') || n('unbuilt') || exp) {
      const why = [];
      if (n('cascade')) why.push(`${f(n('cascade'))}: the parent would be refused`);
      if (n('earlier')) why.push(`${f(n('earlier'))}: they point at a record an earlier step creates`);
      if (n('unreached')) why.push(`${f(n('unreached'))}: not reached`);
      if (n('unbuilt')) why.push(`${f(n('unbuilt'))}: the dry run stopped before them`);
      // 2026-12-11: more object levels than one transaction takes, and child-first records (checked, without their link)
      if (n('deep')) why.push(`${f(n('deep'))}: more than 5 object levels deep — deploy the upper levels first, then run the dry run again`);
      if (n('noLink')) why.push(`${f(n('noLink'))} checked without their parent link (child-first) — set the object to parent first to have the link checked`);
      add({ obj, op: 'Insert', inRun: n('probed') + n('unbuilt'), would: n('wouldWrite'), refused: n('refused'),
        notChecked: n('cascade') + n('earlier') + n('unreached') + n('unbuilt') + n('deep'), why,
        leftOut: exp == null ? 0 : Math.max(0, exp - n('probed') - n('unbuilt')) });
    }
    const u = updates && updates[obj], m = k => Math.max(0, Number(u && u[k]) || 0);
    if (u && (m('probed') || m('unchecked'))) {
      add({ obj, op: 'Update', inRun: m('probed') + m('unchecked'), would: m('wouldWrite'), refused: m('refused'), notChecked: m('unchecked'),
        why: m('unchecked') ? [`${f(m('unchecked'))}: the dry run could not check them`] : [],
        leftOut: Math.max(0, m('sampledOf') - m('probed') - m('unchecked')) });
    }
  }
  return out;
}
// ── Updates in a dry run (owner 2026-11-26: "i want to see what will fail for both objects and under which
// operation") ── The dry run was inserts only; the updates of changed records were named as "not checked". They are
// now sent the same way: the real payloads in ONE composite with allOrNone:true and the record that always fails,
// so Salesforce evaluates every update (rules, triggers, flows, duplicate rules) and rolls all of it back.
// PURE. payloads: [{ attributes, Id, …fields }] as reconcileOverwrite builds them.
function sftkProbeUpdateBody(objType, payloads, apiVersion, bypass) {
  return { allOrNone: true, compositeRequest: [
    { method: 'PATCH', url: `/services/data/${apiVersion}/composite/sobjects`, referenceId: 'u0',
      ...(bypass ? { httpHeaders: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' } } : {}),
      body: { allOrNone: false, records: (payloads || []).map(p => ({ ...p, attributes: { type: objType } })) } },
    { method: 'POST', url: `/services/data/${apiVersion}/sobjects/Account`, referenceId: 'poison',
      body: { Description: 'Admin Toolkit dry run — this record is never written; it makes Salesforce roll the transaction back' } },
  ] };
}
// PURE. → { rows: [{ id, state: 'ok' | 'refused', error, code }], error, rolledBack }. rolledBack = the record that
// always fails did fail; without it nothing may be read as "would be written" — the caller says so loudly.
function sftkProbeUpdateParse(payloads, resp) {
  const items = (resp && Array.isArray(resp.compositeResponse)) ? resp.compositeResponse : [];
  const u = items.find(i => i && i.referenceId === 'u0'), p = items.find(i => i && i.referenceId === 'poison');
  const out = { rows: [], error: '', rolledBack: !!p && !(p.httpStatusCode >= 200 && p.httpStatusCode < 300) };
  if (!u || !p) { out.error = 'Salesforce did not answer the dry run of the updates'; return out; }
  if (!out.rolledBack) { out.error = 'the transaction was not rolled back'; return out; }
  const b = u.body, list = payloads || [];
  const halted = Array.isArray(b) && b.length > 0 && b.every(x => x && x.errorCode === 'PROCESSING_HALTED');
  const saves = Array.isArray(b) && b.length > 0 && b.every(x => x && typeof x.success === 'boolean');
  if (saves) {
    out.rows = list.map((pl, i) => {
      const x = b[i] || {}, errs = Array.isArray(x.errors) ? x.errors : [];
      if (x.success || errs.some(e => e && e.statusCode === 'ALL_OR_NONE_OPERATION_ROLLED_BACK')) return { id: pl.Id, state: 'ok' };
      const e0 = errs[0] || {};
      return { id: pl.Id, state: 'refused', error: String(e0.message || e0.statusCode || 'Salesforce gave no reason'), code: String(e0.statusCode || '') };
    });
  } else if (halted || (u.httpStatusCode >= 200 && u.httpStatusCode < 300)) {
    out.rows = list.map(pl => ({ id: pl.Id, state: 'ok' }));   // nothing in it failed: only the record that always fails did
  } else {
    out.error = Array.isArray(b) ? b.map(x => x && (x.message || x.errorCode)).filter(Boolean).join('; ') : `HTTP ${u.httpStatusCode}`;
  }
  return out;
}
// PURE. What a dry run does not check, in one sentence. parts: ["2 relink(s)", …]
function sftkProbeSkippedLine(parts) {
  const p = (parts || []).filter(Boolean);
  return p.length ? `Not checked by a dry run, and still selected for the real run: ${p.join(' · ')}.` : '';
}
// ── Which objects a dry run takes (owner 2026-11-29: "and allow the selection of objects for dry run") ──────
// The dialog has a tick per object, all on. An object left unticked is not sent; a NEW parent the ticked records
// hang under still travels with them (the run's own plan pulls it in), because a child cannot be checked alone.
// PURE. The run's selection without the unticked objects. off: Set of object names (null or empty = none) ·
// objOfPath(pathKey) → the object of a tree path. Only inserts and updates are a dry run's: the other kinds stay.
// → { root, child, left: [{ obj, ins, upd }] } — the very same root and child when nothing is left out.
function sftkProbePickSel(recSel, recChildSel, off, rootObj, objOfPath) {
  if (!off || !off.size) return { root: recSel, child: recChildSel, left: [] };
  const size = s => (s && s.size) || 0, left = new Map();
  const drop = (obj, s) => {
    if (size(s.push) + size(s.overwrite)) { const l = left.get(obj) || { obj, ins: 0, upd: 0 }; l.ins += size(s.push); l.upd += size(s.overwrite); left.set(obj, l); }
    return { ...s, push: new Set(), overwrite: new Set() };
  };
  const root = off.has(rootObj) ? drop(rootObj, recSel || {}) : recSel;
  const child = {};
  for (const [k, s] of Object.entries(recChildSel || {})) { const o = objOfPath(k); child[k] = (s && o && off.has(o)) ? drop(o, s) : s; }
  return { root, child, left: [...left.values()] };
}
// PURE. The ticks, as the dialog shows them. objs: [{ obj, ins, upd }] in the run's order, the root first.
// '' with fewer than two objects: there is nothing to choose between.
function sftkProbeObjPickHtml(objs, rootObj) {
  const e = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const f = v => Number(v).toLocaleString('en-US');
  const list = (objs || []).filter(o => o && o.obj && (o.ins || o.upd));
  if (list.length < 2) return '';
  const kid = list.find(o => o.obj !== rootObj), top = list.some(o => o.obj === rootObj) ? rootObj : '';
  const eg = (top && kid) ? ` Example: with ${e(top)} unticked and ${e(kid.obj)} ticked, the new ${e(top)} records the ticked ${e(kid.obj)} records hang under are sent, and no other ${e(top)} record.` : '';
  return `<div class="ds-rec-plan ds-dryrun-scope ds-dryrun-objs">
        <div class="ds-rec-plan-hdr">Objects in this dry run</div>
        <div class="ds-dryrun-lead">Untick an object to leave its records out of this dry run; they stay selected for the real run. A new parent is still sent with its ticked children, because Salesforce cannot check a child without the parent it points at.${eg}</div>
        ${list.map(o => `<label class="ds-dryrun-scope-opt"><input type="checkbox" name="sftkProbeObj" value="${e(o.obj)}" checked> <span><strong>${e(o.obj)}</strong> — ${[o.ins ? `${f(o.ins)} insert(s)` : '', o.upd ? `${f(o.upd)} update(s)` : ''].filter(Boolean).join(', ')}</span></label>`).join('')}
      </div>`;
}
// PURE. One sentence under the result: what the ticks left out, and how to include it.
// left: [{ obj, ins, upd, sent }] — sent = records of that object the dry run sent all the same (new parents).
function sftkProbeLeftOutLine(left) {
  const f = v => Number(v).toLocaleString('en-US');
  const all = (left || []).filter(x => x && x.obj);
  const l = all.filter(x => x.ins || x.upd);
  const sent = all.filter(x => Number(x.sent) > 0).map(x => `${f(x.sent)} ${x.obj}`);
  // unticked, and nothing of it was left out: every record of it in this run is a new parent of a ticked record
  if (!l.length) return sent.length ? `${sent.join(' and ')} record(s) were sent although their object was unticked in the dry run's dialog: they are new parents of ticked records, which cannot be checked without them. To leave them out, untick the child object too.` : '';
  const part = x => `${x.obj} (${[x.ins ? `${f(x.ins)} insert(s)` : '', x.upd ? `${f(x.upd)} update(s)` : ''].filter(Boolean).join(', ')})`;
  return `Left out of this dry run, and still selected for the real run: ${l.map(part).join(' · ')}. Their object was unticked in the dry run's dialog.${sent.length ? ` ${sent.join(' and ')} record(s) were sent all the same: they are new parents of ticked records, which cannot be checked without them.` : ''} To check what was left out, press Dry run again and leave the object ticked.`;
}
// PURE. The updates of the SOURCE a dry run does not send, per object, and what to do about them (owner 2026-11-28:
// "i did a dry run with validation rule working and it didn't fail" — the record the rule refuses was selected
// target wins, an update of the source). byObj: { obj: n }
function sftkProbeSrcUpdLine(byObj) {
  const f = v => Number(v).toLocaleString('en-US');
  const parts = Object.entries(byObj || {}).filter(([, n]) => Number(n) > 0).map(([o, n]) => `${f(n)} ${o}`);
  if (!parts.length) return '';
  return `${parts.join(', ')} update(s) of the source (target wins) — a dry run sends nothing to the source org, so its validation rules, triggers and flows were not checked for them. To check a change, select it source wins and run the dry run again: it is then an update of the target, which a dry run does check. Left as target wins, the real run is the first check`;
}
// PURE. The sentences under the table: what was selected and is not in it.
function sftkProbeTableNotes(t, sample, skipped) {
  const f = v => Number(v).toLocaleString('en-US'), out = [];
  for (const l of ((t && t.leftOut) || [])) out.push(`${f(l.n)} more ${l.obj}${l.op === 'Update' ? ' update(s)' : ''} selected and not checked: a dry run takes the first ${f(Number(sample) || 200)} records of an object in each step. The real run writes them all.`);
  if (t && t.rows.some(r => r.op === 'Update')) out.push('Updates are checked in a transaction of their own, against the target as it is now: an update that depends on a record this run inserts is not seen with it.');
  const s = sftkProbeSkippedLine(skipped); if (s) out.push(s);
  // live 2026-11-23 (owner: "dry run reasults are not the same as actual reasults"): the dry run said 3 duplicates,
  // the real run refused 5 — the two more duplicated Accounts the same run had written seconds before
  if (t && t.rows.length) out.push('On an object with an active duplicate rule, records that duplicate each other inside this run were checked the way the real run writes them, by its batch size: changing the batch size, the threads or the selection before ▶ Deploy can change which of them the rule refuses.');
  return out;
}
// 2026-11-15 (live re-check, a dry run stopped midway): the headline read "0 of 13 would be written — 13 not
// reached" with 35 records selected — it counted only the records BUILT when the stop came, so the same stop a
// moment earlier or later gave another number, and 22 selected records were not mentioned at all. PURE.
//   byObj: obj → the engine's verdict counts   expected: obj → how many of it were selected for insert
//   incomplete: the run stopped or broke
// → { selected, unbuilt: { obj: n }, unbuiltTotal, lines: [{ obj, n, expected, text }] } — unbuilt = selected
// records the dry run never put in a transaction (their object was not built, or not wholly). A finished run has
// none: what it left out (a sample's rest, a pick outside the parents' scope) has its own line already.
function sftkProbeReach(byObj, expected, incomplete) {
  const f = v => Number(v).toLocaleString('en-US');
  const out = { selected: 0, unbuilt: {}, unbuiltTotal: 0, lines: [] };
  for (const [obj, raw] of Object.entries(expected || {})) {
    const exp = Math.max(0, Number(raw) || 0);
    out.selected += exp;
    if (!incomplete || !exp) continue;
    const a = (byObj && byObj[obj]) || {};
    const accounted = Math.max(Number(a.probed) || 0, Number(a.sampledOf) || 0);   // a sample's rest is not "never checked"
    const n = Math.max(0, exp - accounted);
    if (!n) continue;
    out.unbuilt[obj] = n; out.unbuiltTotal += n;
    out.lines.push({ obj, n, expected: exp, text: n === exp
      ? `${obj}: none of the ${f(exp)} selected record(s) was checked — the dry run stopped before them`
      : `${obj}: ${f(n)} of the ${f(exp)} selected record(s) were never checked — the dry run stopped before them` });
  }
  return out;
}
// The verdict of a whole dry run, in words. pt = the summed counts; o.incomplete = the run stopped or broke
// before every selected record got an answer; o.net = because the connection dropped.
function sftkProbeVerdict(pt, o) {
  pt = pt || {}; o = o || {};
  const n = k => Number(pt[k]) || 0, f = v => Number(v).toLocaleString('en-US');
  const incomplete = !!o.incomplete || n('unreached') > 0;
  // o.selected (2026-11-15, second review): how many inserts were ticked — "no insert is selected" is only said
  // when none was (or the caller did not say); with inserts ticked and none checked the truth is the other line
  // 2026-11-15: a run that stopped with selected records it never built names the SELECTED total and how many
  // were never checked (in the transaction but not reached + never built) — the same sentence wherever the stop
  // fell. pt.unbuilt comes from sftkProbeReach.
  const never = n('unreached') + n('unbuilt'), sel = Number(o.selected) || 0;
  // 2026-12-07: pt.earlier (a part of pt.cascade) = records set aside because they point at a record an earlier
  // step of the same run writes — a parent the run brings along, a parent whose own link differs. Their parent is
  // NOT refused: the dry run rolled it back, so they could not be checked, and a real run writes them after it.
  // The headline said "their parent would be refused, so a real run leaves them out too" for them.
  const ear = Math.min(n('earlier'), n('cascade')), casc = n('cascade') - ear;
  const earTxt = ear ? `${f(ear)} not checked (${ear === 1 ? 'it points' : 'they point'} at a record this run writes first; a dry run rolls that record back, so ${ear === 1 ? 'it' : 'they'} could not be checked — the real run writes ${ear === 1 ? 'it' : 'them'} after it. To have ${ear === 1 ? 'it' : 'them'} checked too, deploy that parent first and run the dry run again)` : '';
  const verdict = (incomplete && n('unbuilt') > 0 && sel > 0)
    ? `${f(n('would'))} of ${f(sel)} selected record(s) would be written — ${[n('refused') ? `${f(n('refused'))} refused` : '', casc ? `${f(casc)} not checked (their parent would be refused)` : '', earTxt, `${f(never)} never checked`].filter(Boolean).join(', ')}`
    : !n('probed')
    ? ((incomplete || Number(o.selected) > 0) ? 'no record was checked' : 'nothing was checked — no insert is selected')
    : (n('refused') || n('cascade') || n('unreached') || n('deep'))
      // 2026-12-03 (owner, live npc -> npc2: "dry run said one record will fail" and the real run left two out): a
      // child of a refused parent is not written by a real run either, so the headline counts it with the refused.
      ? `${f(n('would'))} of ${f(n('probed'))} would be written — ${casc ? `${f(n('refused') + casc)} would not: ` : ''}${[n('refused') ? `${f(n('refused'))} refused` : '', casc ? `${f(casc)} not checked (their parent would be refused, so a real run leaves them out too)` : '', earTxt, n('unreached') ? `${f(n('unreached'))} not reached` : '', n('deep') ? `${f(n('deep'))} not checked (more than 5 object levels deep: deploy the upper levels first, then run the dry run again)` : ''].filter(Boolean).join(', ')}`
      : incomplete ? `${f(n('would'))} of the ${f(n('probed'))} record(s) checked would be written — the rest was not checked`
      : `every one of the ${f(n('probed'))} record(s) would be written`;
  const why = o.net ? ' The connection to Salesforce dropped — check your network, then run the dry run again.'
    : incomplete ? ' A dry run that did not finish says nothing about the records it did not reach — run it again.' : '';
  return { incomplete, head: incomplete ? 'Dry run stopped before it finished' : 'Dry run complete', verdict, why };
}
// The last line of a real run. o: { status, stoppedWhy, net, ok, fail, unconfirmed, canUndo, canContinue }.
// A run that did not finish never says "Transfer complete", and it points at what History really offers for it.
// PURE (2026-11-15, second review). What an engine leg (SF_EXECUTE_PROFILE_TRANSFER) answered:
//   'busy' — refused because another Data Studio run is on: NOTHING was started (its summary is {} — truthy, so
//            the "no summary" test alone read it as a run that inserted 0 with a green check);
//   'none' — no answer at all (the worker died, "No response"): a failed call, never "0 written";
//   'ok'   — a run that answered, whatever its outcome.
function sftkRecLegAnswer(res) {
  if (res && res.busy === true) return 'busy';
  if (!res || (res.error && !res.summary)) return 'none';
  return 'ok';
}
// PURE (2026-11-15, close-out review). Why a page run must not start its next write step: the engine's own word
// for an earlier leg ('pause' | 'cancel' | 'closed'), else 'pause' when ⏸ was pressed on the page (the worker
// drops a pause sent while no engine leg is running, so the page keeps its own flag), else ''.
// Every engine call clears the engine's stop flag, so only the page can make a stop hold for the whole run: after
// ⏸ on the root insert, the inserts under existing parents, the relinks and the drift overwrites still ran in
// full and the run ended "Paused".
function sftkRecStopGate(stoppedWhy, pausePressed) {
  return stoppedWhy ? String(stoppedWhy) : (pausePressed ? 'pause' : '');
}
// PURE. The one line that names the steps a stopped run never started. steps: [{ what, insert }] — only inserts
// are kept for ▶ Continue (History's `selected`), and the line says so rather than promise the rest.
// canContinue (2026-11-15, close-out review round 2): false when History will show NO ▶ Continue for this run —
// counts-only mode keeps no ticked ids, an Org Compare deployment is not a saved one. The line then says what
// does work (scan again, tick again) instead of promising a button that is not there. Omitted = it will.
function sftkRecNotStartedLine(why, steps, canContinue) {
  const list = (steps || []).filter(s => s && s.what);
  if (!list.length) return '';
  const how = why === 'pause' ? 'paused' : why === 'closed' ? 'stopped (the page was closed)' : 'cancelled';
  const others = list.some(s => !s.insert);
  return `Not started — the run was ${how} before: ${list.map(s => s.what).join(' · ')}. Nothing of these steps was written.`
    + (why === 'cancel' ? '' : canContinue === false
      ? ' Scan again and tick them again on the Deploy page — History has no ▶ Continue for this run.'
      : others
      ? ' ▶ Continue from History re-ticks the inserts only — tick the other steps again on the Deploy page.'
      : ' ▶ Continue from History re-ticks them.');
}
// PURE. Will History show ▶ Continue for a stopped run of this deployment? Its button needs the run's `selected`
// (counts-only mode stores none) and a saved deployment (an ephemeral Org Compare one is not in the list).
function sftkRecCanContinue(profile, profiles, settings) {
  if (!profile || profile.ephemeral || (settings && settings.countsOnly)) return false;
  return (profiles || []).some(x => x && x.id === profile.id);
}
// PURE. The profile of the PULL leg (target-only records inserted into the SOURCE org): a copy with the mappings
// inverted, the orgs swapped, only the root, and NO duplicate-rule bypass. 2026-11-15 (close-out review round 3):
// the copy kept duplicateRules:'bypass' with no per-object list, so the engine sent allowSave=true for every object
// into the source — an org whose rules the pause panel never listed, on objects the user may have un-ticked. The
// bypass is confirmed for the target only (as reconcileOverwrite says for its reverse write): rules in the
// source are respected, and a record one of them refuses is reported as failed.
function sftkRecPullProfile(profile, pullIds) {
  const p = JSON.parse(JSON.stringify(profile));
  delete p.duplicateRules;
  delete p.dupBypassObjects;
  const fm = p.tree?.fieldMappings || {};
  const inverseFm = {};
  // Keep null EXCLUSIONS when inverting — `if (t)` alone dropped them,
  // and an absent mapping means identity passthrough in the executor,
  // so deliberately-excluded fields were copied into the source on Pull.
  for (const [s, t] of Object.entries(fm)) {
    if (t === null) inverseFm[s] = null;
    else if (t) inverseFm[t] = s;
  }
  p.tree.fieldMappings = inverseFm;
  p.tree.recordIds = pullIds;
  p.tree.children  = [];
  // Swap the profile's orgs so anything downstream that inspects them
  // (logging, lookup-bridge resolution, error messages) sees the
  // reverse direction consistently.
  p.sourceOrg = profile.targetOrg;
  p.targetOrg = profile.sourceOrg;
  return p;
}
// PURE. What a run ticked, per tree path, for History's `selected` (▶ Continue re-ticks it; the next scan drops
// what the run did write). 2026-11-15 (close-out review round 3): the inserts under EXISTING parents (groupB) were
// left out, so a run of only those — the common Deploy shape — that was paused or cut mid-leg stored { '': [] }:
// History showed ▶ Continue and the click answered "kept no record of what was ticked".
function sftkRecRunSelected(treePushIds, childActs) {
  const out = { '': [...(treePushIds || [])] };
  for (const a of childActs || []) {
    const ids = [...new Set([...((a && a.groupA) || []), ...((a && a.groupB) || [])])];
    if (ids.length) out[a.pathKey] = ids;
  }
  return out;
}
// THE RUN LEDGER (owner 2026-11-30: "if it will crash, can we continue from where it failed?" / "or roll it back?").
// A run's History entry used to be written when the run ENDED, so a run whose page, browser or computer died in the
// middle left nothing: no entry, no ↩ Roll back, although its restore point was already on this PC. The entry is now
// written BEFORE the first write, marked running, with the restore point and what was ticked; the end of the run
// replaces it. An entry still marked running when no run is writing is an interrupted run (sftkRunLedgerClose in
// studio-core.js): ↩ Roll back compares the target with the restore point, ▶ Continue scans and ticks the rest.
// PURE.
function sftkRunLedgerEntry(o) {
  const p = (o && o.profile) || {};
  return {
    id: o.id, kind: 'reconcile', running: true, status: 'running',
    profileId: p.id, profileName: p.name,
    sourceOrg: p.sourceOrg, targetOrg: p.targetOrg, srcOrgUrl: p.sourceOrg, tgtOrgUrl: p.targetOrg,
    startedAt: o.startedAt,
    selected: o.selected || {},
    undo: { ...(o.undo || {}) },
    summary: {}, errors: [],
  };
}
// PURE. Takes the running entry of this run out of the list (the final entry replaces it, or the run never started).
function sftkRunLedgerDrop(history, runId) {
  const i = (history || []).findIndex(h => h && h.id === runId && h.running === true);
  if (i >= 0) history.splice(i, 1);
  return i >= 0;
}
// PURE. History's `selected` (what ▶ Continue re-ticks, per tree path) plus the inserts a stopped run never
// started: more: { pathKey: [ids] }. Ids are added once.
function sftkRecMergeSelected(selected, more) {
  const out = selected || {};
  for (const [k, ids] of Object.entries(more || {})) {
    if (!Array.isArray(ids) || !ids.length) continue;
    out[k] = [...new Set([...(Array.isArray(out[k]) ? out[k] : []), ...ids])];
  }
  return out;
}
// PURE. Did this run do — or try — anything before a leg was refused 'busy'? A written / failed count, or a hard
// error line of an earlier step (a delete that threw may have deleted). Nothing = the run never started: no
// History entry, no restore point, no roll-back offer over the OTHER tab's writes.
function sftkRecRunTouched(counts, childCounts, errors, isErr) {
  const any = o => Object.values(o || {}).some(v => (typeof v === 'number' && v > 0) || v === true);
  if (any(counts) || Object.values(childCounts || {}).some(any)) return true;
  const hard = typeof isErr === 'function' ? isErr : () => true;
  return (errors || []).some(e => hard(e));
}
// PURE. Did the run STOP on a dropped connection — the History mark that offers ▶ Continue? Only when an INSERT
// leg lost it: those are the records History keeps as `selected` and ▶ Continue re-ticks. A pull, delete or update
// step that lost the connection while the run went on is named in `legs` instead (the end line says which), and
// the run reads "Finished with errors" — "Stopped … ▶ Continue re-ticks" was untrue for it.
function sftkRecNetLegs(errors, isErr, isNet) {
  const legs = []; let stopped = false;
  for (const e of (errors || [])) {
    const s = String(e == null ? '' : e);
    if (!isErr(s) || !isNet(s)) continue;
    const leg = /^(?:insert\b|Push failed|Insert\b)/.test(s) ? 'the insert'
      : /^(?:pull\b|Pull failed)/i.test(s) ? 'the pull into the source'
      : /^(?:delete\b|hard delete\b|purge\b)/i.test(s) ? 'the delete' : 'an update step';
    if (leg === 'the insert') stopped = true;
    if (!legs.includes(leg)) legs.push(leg);
  }
  return { stopped, legs };
}
// PURE. A dry-run engine call that FAILED without a verdict for any object (the source read was refused, the
// session expired) checked nothing: the dry run is incomplete, never "complete: no insert is selected". A call
// that failed because Salesforce REFUSED the records has their verdicts and is a finished dry run.
function sftkProbeCallBroke(res) {
  if (!res || res.busy === true) return true;
  const checked = Object.values(res.summary || {}).some(s => s && s.probe && Number(s.probe.probed) > 0);
  return String(res.status || 'failed') === 'failed' && !checked;
}
function sftkRunEndLine(o) {
  o = o || {};
  const f = v => Number(v || 0).toLocaleString('en-US');
  // canContinue === false (2026-11-15, close-out review round 2): History shows no ▶ Continue (counts-only mode, an
  // Org Compare deployment) — the line names what does work, as the network line below already did
  const cont = o.canContinue === false ? 'scan again and tick them again on the Deploy page.' : '▶ Continue from History.';
  if (o.stoppedWhy === 'pause') return { icon: '⏸', cls: '', text: `Paused — the records not reached are still to deploy; ${cont}` };
  if (o.stoppedWhy === 'closed') return { icon: '⏸', cls: '', text: `Stopped — the page was closed mid-run; ${o.canContinue === false ? 'the records not reached are still to deploy: ' : ''}${cont}` };
  if (o.stoppedWhy && o.stoppedWhy !== 'network') return { icon: '⏸', cls: '', text: 'Cancelled — refreshing state…' };
  if (o.status === 'success' && !o.net) return { icon: '✅', cls: '', text: 'Transfer complete — refreshing state…' };
  const wrote = o.ok ? `${f(o.ok)} record(s) written` : 'nothing was confirmed written';
  const bad = [o.fail ? `${f(o.fail)} failed` : '', o.unconfirmed ? `${f(o.unconfirmed)} not confirmed written (they may or may not be in the target)` : ''].filter(Boolean).join(', ');
  const head = o.net ? 'Stopped — the connection to Salesforce dropped' : o.status === 'failed' ? 'The run did not complete' : 'Finished with errors';
  const hist = o.canUndo ? 'History has this run with its restore point — ↩ Roll back there takes back what it wrote'
    : (o.ok || o.unconfirmed) ? 'History has this run; it has no usable restore point, so check the target org for what was written'
    : 'History has this run';
  // netLegs (2026-11-15, second review): the connection dropped in a step the run went on from — named, not "Stopped"
  const next = !o.net ? ((o.netLegs && o.netLegs.length) ? ` The connection to Salesforce dropped during ${o.netLegs.join(' and ')}; the other steps ran — scan again to see what is left.` : '')
    : o.canContinue ? ' Once the connection is back, ▶ Continue from History re-ticks the records this run did not reach.'
    : ' Once the connection is back, scan again — records that were not written stay listed to deploy.';
  return { icon: o.status === 'failed' ? '❌' : '⚠', cls: o.status === 'failed' ? 'ds-prog-err' : 'ds-prog-warn', text: `${head}: ${wrote}${bad ? `, ${bad}` : ''}. ${hist}.${next}` };
}

// PURE. Is a run log line a real error (work not done), or a note? One
// reading, shared with History's card: the friendly classifier decides; the
// ℹ marker stays honoured on its own in case the classifier is not loaded.
// PURE. What the confirmation of a run says about taking it back: with restore points switched off there is none
// (hunt 2026-12-19: the dialog promised one either way).
function sftkRunRestoreNote(settings) {
  return settings && settings.undoCapture === false
    ? { html: '⚠ <strong>Restore points are switched off</strong> — this run cannot be rolled back from History. To have one, cancel and tick 📸 restore point under Options on the Deploy page.', needsCheckbox: true }
    : { html: '↩ A restore point is captured before anything writes — this run can be rolled back afterward from History.', needsCheckbox: false };
}
function sftkRunLineIsError(line) {
  const s = String(line == null ? '' : line);
  if (/(^|: )ℹ /.test(s)) return false;
  if (typeof sftkFriendlyError === 'function') { try { return sftkFriendlyError(s).kind === 'error'; } catch (_) {} }
  return true;
}

// PURE. What a run's ledger opens with (SF_RUN_LEDGER_SEED): known = source id → target id of every record the scan
// found in both orgs, at every level; treeObjs = the objects of the deployment. 2026-12-19: an Account whose parent
// Account was already in the target landed without it, and the line said the parent was not in the target.
function sftkRecLedgerSeed(profile, rootScan) {
  const known = {}, treeObjs = [];
  (function walk(n) { if (!n) return; const o = n.objectType || n.childSObject; if (o && !treeObjs.includes(o)) treeObjs.push(o); (n.children || []).forEach(walk); })(profile && profile.tree);
  for (const sc of [rootScan, ...Object.values((rootScan && rootScan.children) || {})]) {
    if (!sc || sc.error) continue;
    for (const r of [...(sc.identical || []), ...(sc.changed || []), ...(sc.linkMismatch || [])]) if (r && r.sourceId && r.targetId) known[r.sourceId] = r.targetId;
    for (const [s, t] of (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(sc).pairs : [])) if (!known[s]) known[s] = t;
  }
  return { known, treeObjs };
}

// PURE. Per-record lookup overrides that attach group-B children (parent
// already in the target) to their parent by the parent's SCANNED identity —
// the srcId→tgtId pair the parent scan established — instead of re-matching
// the parent's key by one exact value (live run 2026-09-22: OrderItem lost
// its Order because Order's key is a composite). A hand-pick already on the
// row wins. Returns { overrides, exact, missing }.
function sftkRecParentOverrides(groupB, rows, pairs, field, existing, orgKey) {
  const ov = JSON.parse(JSON.stringify(existing || {}));
  const keys = Object.keys(ov);
  const sameOrg = k => (typeof sftkOrgKey === 'function' ? sftkOrgKey(k) : String(k)) === (typeof sftkOrgKey === 'function' ? sftkOrgKey(orgKey) : String(orgKey));
  const bucket = keys.find(sameOrg) || orgKey;
  let exact = 0, missing = 0;
  for (const id of (groupB || [])) {
    const row = (rows || []).find(r => r && r.sourceId === id);
    const tgt = row && row.parentSrcId ? (pairs instanceof Map ? pairs.get(row.parentSrcId) : (pairs || {})[row.parentSrcId]) : null;
    if (!tgt) { if (row && row.parentSrcId) missing++; continue; }
    ov[bucket] = ov[bucket] || {};
    const cur = ov[bucket][id] || {};
    if (cur[field]) continue;                    // the user's hand-pick stands
    ov[bucket][id] = { ...cur, [field]: tgt }; exact++;
  }
  return { overrides: ov, exact, missing };
}

// The one write discipline (sftk-write.js) — the shared `verify` for every
// delete in this file: re-read exactly the Ids the write claimed to delete,
// chunked the same way every other Id-list query here is (SOQL IN-list
// limits), and report which ones the org still shows. Never throws on a
// normal "some still there" answer — only on a read failure, so the helper's
// own "could not be re-read to confirm it" wording carries it.
async function sftkReconcileVerifyGone(sess, obj, okIds) {
  if (!okIds.length) return { ok: true, detail: [] };
  const stillThere = [];
  for (let i = 0; i < okIds.length; i += 200) {
    const lit = okIds.slice(i, i + 200).map(id => soqlStrLit(id)).join(',');
    const q = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false, _suppressError: true,
      query: `SELECT Id FROM ${obj} WHERE Id IN (${lit})` });
    if (q?.error) throw new Error(q.error);
    stillThere.push(...(q.records || []).map(r => r.Id));
  }
  return stillThere.length
    ? { ok: false, detail: stillThere, text: `${obj} delete: accepted by Salesforce, but ${stillThere.length} record(s) still show in the org` }
    : { ok: true, detail: [] };
}

// 2026-11-14 (release QA): overwrite / delete of more than 200 records used to
// go to the background as ONE message. The background splits it into chunks of
// 200 and throws on the first chunk that fails at the transport level (HTTP
// 5xx, expired session, timeout) — the chunks already written were lost from
// the answer, so the log said "Updated 0" in green, or "Delete failed" with
// 0 deleted while hundreds were gone (and a hard delete never purged them).
// Each chunk of 200 now goes through its own sftkWriteVerified (runChunk), and
// the results of the accepted chunks are merged. On the first refused chunk we
// STOP — that chunk and every one after it are reported as not done (the
// refused chunk may or may not have landed: a rescan says), never as success.
// Returns the sftkWriteVerified shape plus `notDone` (records not confirmed):
//   first chunk refused → that chunk's own result (accepted=false), notDone=all;
//   a later one refused → accepted=true, ok=false, raw = merged earlier chunks,
//   text names the refusal and how many were written before it.
async function sftkReconcileChunkedWrite(items, runChunk, merge, noun) {
  const list = Array.isArray(items) ? items : [];
  const total = list.length;
  let first = null, raw = null, done = 0, refusal = '';
  let allOk = true, allVerified = true;
  const texts = [], detail = [];
  for (let i = 0; i < total; i += 200) {
    const chunk = list.slice(i, i + 200);
    const dw = await runChunk(chunk);
    if (!dw || !dw.accepted) {
      if (!first) return { ...(dw || { ok: false, verified: false, detail: null, raw: null, text: 'refused' }), accepted: false, ok: false, notDone: total };
      refusal = (dw && (dw.raw?.error || dw.text)) || 'refused';
      break;
    }
    if (!first) first = dw;
    raw = merge(raw, dw.raw);
    done += chunk.length;
    if (!dw.verified) allVerified = false;
    if (!dw.ok) { allOk = false; if (dw.text) texts.push(dw.text); }
    if (Array.isArray(dw.detail)) detail.push(...dw.detail);
  }
  const notDone = total - done;
  if (notDone) texts.push(`${notDone} of ${total} ${noun || 'record(s)'} not done: a batch of 200 was refused (${refusal}), so it and the batches after it are not confirmed — the ${done} before it were written. Rescan to see where the target stands.`);
  return {
    accepted: true,
    verified: allVerified,
    ok: allOk && !notDone,
    raw,
    detail,
    text: texts.length ? texts.join(' · ') : (first && first.text) || '',
    notDone,
  };
}
// Merges for the two answer shapes: SF_COLLECTIONS_DELETE / _UPDATE answer an
// array of per-record results; SF_HARD_DELETE answers { deleteResults, purgedOk, purgeErrors }.
const sftkMergeArr = (acc, r) => [...(acc || []), ...(Array.isArray(r) ? r : [])];
const sftkMergeHard = (acc, r) => ({
  deleteResults: [...((acc && acc.deleteResults) || []), ...((r && r.deleteResults) || [])],
  purgedOk: ((acc && acc.purgedOk) || 0) + ((r && r.purgedOk) || 0),
  purgeErrors: [...((acc && acc.purgeErrors) || []), ...((r && r.purgeErrors) || [])],
});

// PURE. One run per page (QA 1.1, finding 42): a second ▶ Deploy or a 🧪 dry run started while a run is on used to
// switch the paused rules and flows back on under the live run, wipe its log and remove its ⏸ Pause bar. → the
// sentence that refuses the new one, or '' when no run is on.
function sftkRecRunBusyLine(active, probe) {
  if (!active) return '';
  return `A run is already in progress on this page — ${probe ? 'the dry run' : 'this run'} was not started and nothing was switched or written. Wait for the run to finish, or press ⏸ Pause and wait for it to stop, then try again.`;
}
// The run and dry-run buttons, looked up fresh each time: a repaint during a run replaces the nodes.
function _recRunBtnsLock(on) {
  for (const id of ['dsRecRunBtn', 'dsRecProbeBtn']) { const b = eid(id); if (b) b.disabled = !!on; }
}
// PURE. The line a run asks with before it updates more records of one object than a restore point reads.
function sftkBigUpdateNoRestoreLine(obj, n, cap, tgtLabel, held) {
  const N = v => Number(v || 0).toLocaleString('en-US');
  // held = the records of the object the scan read in the target. A restore point reads the whole object, so a few
  // updates of a large object have no way back either (2026-12-15: 500 updates of 300,000 used to say so in the log only).
  // 2026-12-17: a run that changes more records than a restore point holds is said as that, whatever the object holds
  const lead = (Number(held) > Number(n) && Number(n) <= Number(cap))
    ? `${obj}: ${tgtLabel} holds ${N(held)} ${obj} records — more than the ${N(cap)} rows a restore point reads, so the ${N(n)} update${Number(n) === 1 ? '' : 's'} of this run cannot be rolled back from History. `
    : `${obj}: this run updates ${N(n)} records in ${tgtLabel} — more than the ${N(cap)} rows a restore point reads, so it cannot be rolled back from History. `;
  return lead
    + `To keep a way back, export these records from ${tgtLabel} first (Setup → Data Export, or a report of the fields this deployment writes). `
    + `For example, a field this run overwrites on all ${N(n)} records keeps its old values only in such an export.`;
}
// PURE. The same question for a deployment that writes by upsert (release review 2026-12-19): an upsert can update a
// record nobody ticked, so above the limit not even the touched records can be kept, and an insert has no way back either.
function sftkUpsertNoRestoreLine(obj, n, cap, tgtLabel, held) {
  const N = v => Number(v || 0).toLocaleString('en-US');
  return `${obj}: ${tgtLabel} holds ${N(held)} ${obj} records — more than the ${N(cap)} rows a restore point reads — and this deployment writes by upsert, which can update records you did not tick. So this run of ${N(n)} insert${Number(n) === 1 ? '' : 's'} cannot be rolled back from History. `
    + `To keep a way back, take the upsert off in the deployment builder (write mode Insert), or export the records of ${tgtLabel} first (Setup → Data Export). `
    + `For example, an upsert that finds a record with the same external ID overwrites its fields, and the old values stay only in such an export.`;
}
async function runReconcile(profile, objType, buckets, opts) {
  // refused before the confirmation, before any pause (beforeWrites) and before this page's log is touched
  { const busy = sftkRecRunBusyLine(window._sftkRunActive, !!(opts && opts.probe === true)); if (busy) { showToast(busy, 'warning', 7000); return; } }
  // ⏸ Record-triggered flows paused for this run (user 2026-09-29, Deploy page
  // option — sftk-flowpause.js): opts.flowPause = { flows, managed } is listed
  // in the confirmation; opts.beforeWrites(tgtSess, log) switches them off
  // after it and before the first write, and returns false to stop the run.
  // opts.afterWrites(log) switches them back on right after the last write; the
  // caller also does it when this returns, if that did not happen (studio-deploy.js).
  const _fp = opts && opts.flowPause && (opts.flowPause.flows || []).length ? opts.flowPause : null;
  // ⏸ validation rules (campaign 4 phase 4 — sftk-vrpause.js): opts.rulePause =
  // { rules, managed }, listed in the same confirmation, switched by the same hooks.
  const _vp = opts && opts.rulePause && (opts.rulePause.rules || []).length ? opts.rulePause : null;
  // 🔁 duplicate rules bypassed per object (the ⏸ panel, 2026-11-08): opts.dupePause =
  // { objects, rules, kept } — listed in the same confirmation; the engine gets the objects.
  // _dpOn: the bypass covers at least one object (a choice that keeps every rule bypasses nothing — review 2026-12-21)
  const _dp = opts && opts.dupePause && ((opts.dupePause.rules || []).length || (opts.dupePause.kept || []).length || opts.dupePause.objects === null) ? opts.dupePause : null;
  const _dpOn = !!_dp && (_dp.objects === null || !Array.isArray(_dp.objects) || _dp.objects.length > 0);
  // …and the same choice for this page's own updates in the target (overwrite, relink) — see sftkRecDupFields.
  const _dupFields = sftkRecDupFields(profile, _dp);
  // 🧪 DRY RUN (1.1): the same run, but every insert goes to the engine in
  // probe mode — one composite transaction Salesforce rolls back — and the
  // other kinds of write (delete, overwrite, relink, pull) are named as not
  // covered. No restore point, no pauses, no rescan: nothing changes.
  const PROBE = !!(opts && opts.probe === true);
  // 🧪 → ▶ the finished dry run of THIS selection, if there is one: the run is compared with it at its end
  // what it writes under, read before anything changes: the ⏸ ticks, the duplicate rules choice, typed values
  const _runCond = typeof _depRunCond === 'function' ? _depRunCond(profile) : '';
  const _dryBefore = (!PROBE && window._sftkProbeLast && window._sftkProbeLast.id && !window._sftkProbeLast.incomplete
    && window._sftkProbeLast.key === sftkProbeSelKey(profile.id, _recSel, _recChildSel)
    && (window._sftkProbeLast.cond === undefined || window._sftkProbeLast.cond === _runCond)) ? window._sftkProbeLast.id : null;
  const probeUpd = {};   // 🧪 obj → { probed, wouldWrite, refused, unchecked, sampledOf } — the updates a dry run checked (2026-11-26)
  window._sftkProbePaused = PROBE ? ((opts && opts.probePaused) || null) : null;
  const probeAgg = {};   // obj → merged verdict counts (History, toast)
  // adds the object's counts up, and returns its run-log line { icon, cls, text } (sftkProbeLine, 2026-11-15)
  const probeNote = (obj, sum, expected) => {
    const a = (sum && sum.probe) || {};
    const t = probeAgg[obj] = probeAgg[obj] || { probed: 0, wouldWrite: 0, refused: 0, cascade: 0, unreached: 0, earlier: 0, sampledOf: 0 };
    for (const k of Object.keys(t)) t[k] += Number(a[k]) || 0;
    for (const k of ['deep', 'noLink']) if (Number(a[k])) t[k] = (t[k] || 0) + Number(a[k]);   // only where the engine counted one (2026-12-11)
    return sftkProbeLine(obj, a, expected);
  };
  let probeBroke = false;     // an engine call of the dry run threw or stopped before its verdicts
  // 2026-11-15 (second review): an engine leg refused because ANOTHER tab's run is on. Every later step is skipped
  // (the page-side writes are not gated by the engine's one-run rule), and a run that had done nothing before it
  // ends with no History entry and no restore point — see the BUSY block before step 5.
  let busyLine = '';
  const legCheck = res => {
    const a = sftkRecLegAnswer(res);
    if (a === 'busy') { busyLine = String((res && res.error) || 'Another Data Studio run is already in progress.'); throw Object.assign(new Error(busyLine), { sftkBusy: true }); }
    if (a === 'none') throw new Error(String((res && res.error) || 'No response'));
  };
  let unconfirmedN = 0;       // records of a real run whose write call gave no answer
  // …of the ROOT object, for its History entry: without it the card read "Salesforce confirmed that this run wrote
  // nothing" over 94,766 records that were in the target (live, 100,000 records, 2026-11-30)
  let rootUnconfirmed = 0, rootWriteError = '';
  const probeStatuses = [];   // one engine verdict per call
  // 🧪 the objects left unticked in the dry run's dialog are not sent (2026-12-11): the run reads the selection
  // through this view. opts.probeOff is set by the dialog below, which starts the run again with it.
  const _pOff = (PROBE && opts && Array.isArray(opts.probeOff) && opts.probeOff.length) ? new Set(opts.probeOff) : null;
  const _pSel = (_pOff && typeof sftkProbePickSel === 'function')
    ? sftkProbePickSel(_recSel, _recChildSel, _pOff, objType, k => { const n = getNodeByPath(profile.tree, k); return n ? (n.objectType || n.childSObject || '') : ''; })
    : { root: _recSel, child: _recChildSel, left: [] };
  const pushIds   = [..._pSel.root.push];
  const ovwIds    = [..._pSel.root.overwrite];
  // 2026-12-15 — the Changed pairs a scan above 100,000 carries past its list (scan.moreChanged): a run pairs a
  // selected one with its target record exactly as it pairs a listed row (reconcileOverwrite reads sourceId, targetId)
  const _driftRows = (() => {
    const base = buckets.drift || [];
    const more = (typeof sftkScanMoreChangedPairs === 'function' && ovwIds.length > 0) ? sftkScanMoreChangedPairs(profile.lastScan) : [];
    if (!more.length) return base;
    const want = new Set(ovwIds);
    const add = more.filter(r => want.has(r.sourceId));
    return add.length ? base.concat(add) : base;
  })();
  const updSrcIds = [..._recSel.updSrc];
  const delIds    = [..._recSel.del];
  const pullIds   = [..._recSel.pull];

  // 🔒 Write locks: refuse here, by org and direction, instead of letting the
  // engine chokepoint fail every write half-way through a run.
  {
    const locked = u => (typeof window.sftkOrgLocked === 'function') && window.sftkOrgLocked(u);
    const childWrites = Object.values(_recChildSel).some(s => s && (s.push.size || s.relink.size || s.overwrite.size || s.del.size));
    if (locked(profile.targetOrg) && (pushIds.length || ovwIds.length || delIds.length || childWrites)) {
      showToast(`🔒 Writes to ${orgLabel(profile.targetOrg)} are locked — nothing was written. Unlock it in Connected Orgs, or clear the selections that write into it.`, 'error', 9000);
      return;
    }
    if (locked(profile.sourceOrg) && (updSrcIds.length || pullIds.length)) {
      showToast(`🔒 Writes to ${orgLabel(profile.sourceOrg)} are locked — ← selections write into it, so nothing was written. Unlock it in Connected Orgs, or clear the ← selections.`, 'error', 9000);
      return;
    }
  }

  // ── Child-aware selections (v1: Insert + Relink) ──────────────────────
  // Each selected child insert is partitioned by where its parent lives:
  //   group A — parent is missing in target too → the child rides a TREE
  //             transfer with its parent (auto-including parents the user
  //             didn't tick); the engine orders + reconnects.
  //   group B — parent already exists in target → child-rooted transfer
  //             with a match bridge on the link field (attached at insert).
  const rootScan         = profile.lastScan || {};
  const _rootMoreRun = (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(rootScan) : { missing: [], exists: [], pairs: [] });   // 2026-12-15: the parents a scan carries past its lists
  const rootMissingSrc   = new Set([...(rootScan.missingInTarget || []).map(r => r.sourceId), ..._rootMoreRun.missing]);
  const rootExistsSrcSet = new Set([...(rootScan.changed || []).map(r => r.sourceId),
                                    ...(rootScan.identical || []).map(r => r.sourceId), ..._rootMoreRun.exists]);
  const childActs = Object.entries(_pSel.child)
    .map(([k, sel]) => ({ pathKey: k, node: getNodeByPath(profile.tree, k), sel,
                          cs: rootScan.children?.[k] }))
    .filter(a => a.node && a.cs && (a.sel.push.size || a.sel.relink.size || a.sel.overwrite?.size || a.sel.del?.size));
  // Campaign 3 phase 4 — the whole tree in one pass (sftkRecOnePassPlan):
  // ticked records pull their missing ancestors into the run, at any depth,
  // and each record rides the call of its topmost ancestor being inserted.
  const _opNodes = {};
  for (const [k, cs] of Object.entries(rootScan.children || {})) {
    if (!cs || !getNodeByPath(profile.tree, k)) continue;
    const pk = String(k).split('.').slice(0, -1).join('.');
    const ps = pk ? rootScan.children?.[pk] : rootScan;
    if (!ps) continue;
    const _om = (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(ps) : { missing: [], exists: [], pairs: [] });   // 2026-12-15: the parents past the lists
    _opNodes[k] = {
      missing: new Map((cs.missingInTarget || []).map(r => [r.sourceId, r.parentSrcId || null])),
      parentMissing: new Set([...(ps.missingInTarget || []).map(r => r.sourceId), ..._om.missing]),
      parentExists: new Set([...[...(ps.changed || []), ...(ps.identical || []), ...(ps.linkMismatch || [])].map(r => r.sourceId), ..._om.exists]),   // 2026-12-07: a parent whose own link differs is in the target too
    };
  }
  const onePass = sftkRecOnePassPlan({ rootSel: pushIds, rootMissing: rootMissingSrc, nodes: _opNodes,
    sel: Object.fromEntries(Object.entries(_pSel.child).map(([k, v]) => [k, (v && v.push) || new Set()])) });
  // A level nobody ticked can still receive ancestors pulled in by a deeper pick.
  for (const k of Object.keys(onePass.ins)) {
    if (!k || !onePass.ins[k].size || childActs.some(a => a.pathKey === k)) continue;
    const node = getNodeByPath(profile.tree, k), cs = rootScan.children?.[k];
    if (node && cs) childActs.push({ pathKey: k, node, cs, sel: { push: new Set(), relink: new Set(), overwrite: new Set(), del: new Set() } });
  }
  for (const a of childActs) {
    a.groupA = []; a.groupB = []; a.groupC = []; a.autoParents = new Set(); a.skippedDeep = 0;
    // R5 — depth + parent context. Direct children ('0') use the ROOT scan's
    // buckets (v1, unchanged). Grandchildren ('0.1') use their PARENT child
    // scan's buckets, and only support push-with-existing-parent + relink —
    // tree-ride (group A) stays root+child. Any failure resolving the parent
    // context degrades to v1 root-based behavior.
    a.depth = String(a.pathKey).split('.').length;
    let pMissingSet = rootMissingSrc, pExistsSet = rootExistsSrcSet;
    a.parentObj = objType; a.parentScan = rootScan;
    if (a.depth > 1) {
      try {
        const pk    = String(a.pathKey).split('.').slice(0, -1).join('.');
        const pNode = getNodeByPath(profile.tree, pk);
        a.parentObj  = pNode?.objectType || pNode?.childSObject || objType;
        a.parentScan = rootScan.children?.[pk] || rootScan;
        const _pm = (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(a.parentScan) : { missing: [], exists: [], pairs: [] });
        pMissingSet  = new Set([...(a.parentScan.missingInTarget || []).map(r => r.sourceId), ..._pm.missing]);
        pExistsSet   = new Set([...(a.parentScan.changed || []).map(r => r.sourceId),
                                ...(a.parentScan.identical || []).map(r => r.sourceId), ..._pm.exists]);
      } catch (_) { a.parentObj = objType; a.parentScan = rootScan; }
    }
    // Phase 4: the partition comes from the one-pass plan. groupA rides the
    // root tree call; groupB is rooted here (its parent already exists in the
    // target); groupC rides a call rooted at an ancestor level that is itself
    // being inserted under an existing parent. skippedDeep = records whose
    // parent can be neither found in the target nor inserted by this run.
    void pMissingSet; void pExistsSet;   // parent context above still feeds parentObj / parentScan
    for (const [id, at] of (onePass.anchor[a.pathKey] || new Map())) {
      if (at === '') a.groupA.push(id);
      else if (at === a.pathKey) a.groupB.push(id);
      else a.groupC.push(id);
    }
    a.autoAdded   = onePass.auto[a.pathKey] || 0;
    a.skippedDeep = onePass.dropped[a.pathKey] || 0;
    // R4 — drift overwrites + target-only deletes, validated against the
    // child scan's buckets so stray ids can never reach the writers.
    // Sets, not a search of the list per id: 50,000 ticked against 50,000 listed is 2.5 billion steps otherwise
    const _chgSet = new Set((a.cs.changed || []).map(r => r.sourceId)), _extSet = new Set((a.cs.onlyInTarget || []).map(r => r.targetId));
    a.ovwIds = [...(a.sel.overwrite || [])].filter(id => _chgSet.has(id));
    a.delIds = [...(a.sel.del || [])].filter(id => _extSet.has(id));
  }
  const childDelTotal = childActs.reduce((s, a) => s + a.delIds.length, 0);
  const anyChildAct = childActs.some(a => a.groupA.length || a.groupB.length || a.groupC.length || a.sel.relink.size || a.ovwIds.length || a.delIds.length);

  if (!pushIds.length && !ovwIds.length && !updSrcIds.length && !delIds.length && !pullIds.length && !anyChildAct) {
    // review 2026-12-12: the ticked objects held only the new parents of the unticked objects' records, so nothing is
    // left to send. It ended here without a word after the dialog was confirmed.
    if (_pOff) showToast('The dry run was not started: the objects left ticked held only the new parents of records of the unticked objects, so nothing was left to check. Nothing was switched off and nothing was sent. Press Dry run again and leave the child object ticked.', 'warning', 10000);
    return;
  }

  // ⛓ THE PARENTS THIS RUN BRINGS ALONG (2026-12-07) — asked before the confirmation, which lists them. Reads only.
  let bring = { steps: [], notes: [] };
  {
    const legs = sftkBringLegs(profile.tree, objType, onePass, childActs, ovwIds);
    const s0 = _buildAllSessions(), bs = _resolveSession(profile.sourceOrg, s0), bt = _resolveSession(profile.targetOrg, s0);
    if (legs.length && bs?.sid && bt?.sid) {
      if (_recBringBusy) return;
      _recBringBusy = true; _recRunBtnsLock(true);
      showToast('Looking up the parents outside this deployment that the ticked records point at…', 'info', 4000);
      try {
        const treeObjs = [];
        (function walk(n) { if (!n) return; const o = n.objectType || n.childSObject; if (o) treeObjs.push(o); (n.children || []).forEach(walk); })(profile.tree);
        const r = await sendBg({ type: 'SF_OUTSIDE_PARENTS_PLAN', profile: { piiPolicy: profile.piiPolicy, piiSalt: profile.piiSalt, piiPlain: profile.piiPlain }, legs, treeObjs,
          srcOrgUrl: bs.orgUrl, srcSid: bs.sid, tgtOrgUrl: bt.orgUrl, tgtSid: bt.sid });
        if (r && Array.isArray(r.steps)) bring = { steps: r.steps.filter(x => x && x.refObj && Array.isArray(x.ids) && x.ids.length), notes: Array.isArray(r.notes) ? [...r.notes] : [] };
        if (!r || r.error || !Array.isArray(r.steps)) bring.notes.push(`The parents outside this deployment could not be looked up (${(r && r.error) || 'no answer'}), so none is brought along: a record whose parent is not in ${orgLabel(profile.targetOrg)} is written with that lookup empty. Cancel and press the run again; if it stays, deploy the parents first from "Start with parents first".`);
      } catch (e) {
        bring.notes.push(`The parents outside this deployment could not be looked up (${e?.message || e}), so none is brought along: a record whose parent is not in ${orgLabel(profile.targetOrg)} is written with that lookup empty. Cancel and press the run again; if it stays, deploy the parents first from "Start with parents first".`);
      } finally { _recBringBusy = false; _recRunBtnsLock(false); }
      for (const n of sftkBringPiiNotes(bring.steps, profile.piiPolicy)) bring.notes.push(n);
    }
  }
  const bringN = bring.steps.reduce((t, x) => t + x.ids.length, 0);
  const bringObjs = new Set(bring.steps.map(x => x.refObj));
  const bringNeed = st => st.neededBy.map(n => `${n.obj}.${n.field}`).join(', ');

  // ⛔ RUN GATE (user 2026-08-10: "the recommendation to sync parents first
  // is not strong enough") — the advisor's probe already knows when the
  // selected inserts are DOOMED (empty parent object behind a required
  // field) or will land with EMPTY lookups. A banner is advice; this is a
  // stop. Keyed to the current scan so a stale probe never gates.
  // 2026-12-07: an object this run brings along is neither — its records are written first, by this run.
  const _gap = (_recParentGapState && _recParentGapState.key === `${profile.id}|${profile.lastScan?.runAt}`)
    ? _recParentGapState : null;
  const _pushN = _recSel.push.size;
  const _doomed = ((_gap && _gap.doomed) || []).filter(o => !bringObjs.has(o)), _empties = ((_gap && _gap.empties) || []).filter(o => !bringObjs.has(o));
  if (_pOff) { /* asked before the dry run's dialog, which started this run again without the unticked objects */ }
  else if (_pushN && _doomed.length) {
    if (!confirm(`⛔ STOP — all ${_pushN} selected insert(s) are GUARANTEED to fail.\n\n${_doomed.join(' and ')} has NO records in ${orgLabel(profile.targetOrg)} and the lookup pointing there is REQUIRED.\n\nUse the numbered plan at the top: deploy the parent object first (one click), then run this.\n\nRun anyway? (every insert will fail)`)) return;
  } else if (_pushN && _empties.length) {
    if (!confirm(`⚠ ${_empties.join(' and ')} has NO records in ${orgLabel(profile.targetOrg)} — the lookups pointing there will land EMPTY on all ${_pushN} inserted record(s).\n\nDeploy the parents first (numbered plan up top) to get connected records.\n\nContinue anyway?`)) return;
  }


  // ── L6 — TRUNCATED-SET WRITE GUARD ───────────────────────────────────
  // Every id above was picked from a list the scan may have cut off at its
  // ship cap. "Insert 5,000" then means "insert the 5,000 rows I was shown",
  // not "insert everything that's missing" — and that difference is exactly
  // what decides whether the user has to run again. This does not block or
  // change the run; it refuses to let a truncated basis stay invisible at the
  // moment of writing. A complete scan produces no lines, no extra dialog and
  // no behaviour change at all.
  const capWarnLines = [];
  let _noRestoreWhat = 'update';
  let _noRestoreLine = '';   // its own block and its own dialog banner — it is not about a cut list
  // 2026-12-15 (live, 120,000 updates in one run): more updates of one object than a restore point reads means the
  // target holds more rows than that too, so this run has no way back from History — asked BEFORE it writes, not
  // only said in the run's log. (A cut Changed list used to ask here; a scan now carries the pairs past its list.)
  // Same day: the restore point reads the WHOLE object, so what decides is how many records the target holds, not
  // how many this run updates — 500 updates of an object of 300,000 are asked too. The scan's own read of the target
  // is the number used (no extra call); a filtered scan read fewer than the object holds, so it can still miss one.
  const _undoCap = typeof sftkUndoMaxRows === 'function' ? sftkUndoMaxRows() : 0;
  const _tgtHeld = Math.max(ovwIds.length, Number(profile.lastScan && profile.lastScan.fetched && (profile.lastScan.fetched.tgtTotal || profile.lastScan.fetched.tgt)) || 0);
  // 2026-12-17 (owner: "let's bring them all to 1.1"): the target records this run is set to update, relink or
  // delete, per object — what a restore point images of an object too large to read whole (sftkUndoTargeted).
  // null = not known beforehand (a level written by upsert can update records nobody ticked): no such image.
  const _undoTouch = sftkRecUndoTouch({ tree: profile.tree, objType, ovwIds, driftRows: _driftRows, delIds, childActs });
  const _rootTouchN = _undoTouch ? (_undoTouch[objType] || []).length : Infinity;
  if (!PROBE && _undoCap && ovwIds.length && _tgtHeld > _undoCap && _rootTouchN > _undoCap) {
    _noRestoreLine = sftkBigUpdateNoRestoreLine(objType, ovwIds.length, _undoCap, orgLabel(profile.targetOrg), _tgtHeld);
  } else if (!PROBE && _undoCap && !_undoTouch && pushIds.length && _tgtHeld > _undoCap) {
    // written by upsert somewhere in the tree: the run may update records nobody ticked, so nothing can be kept beforehand
    _noRestoreWhat = 'run';
    _noRestoreLine = sftkUpsertNoRestoreLine(objType, pushIds.length, _undoCap, orgLabel(profile.targetOrg), _tgtHeld);
  }
  let capWarnTail = '';
  try {
    const rootKinds = [
      pushIds.length   ? 'push'      : null,
      ovwIds.length    ? 'overwrite' : null,
      updSrcIds.length ? 'updSrc'    : null,
      delIds.length    ? 'del'       : null,
      pullIds.length   ? 'pull'      : null
    ].filter(Boolean);
    const rootNote = window.sftkCappedWriteNote(rootScan, rootKinds, objType);
    for (const l of rootNote.lines) capWarnLines.push(l);
    if (rootNote.text) capWarnTail = rootNote.text;
    for (const a of childActs) {
      const obj = a.node.objectType || a.node.childSObject || 'child';
      const kinds = [
        (a.groupA.length || a.groupB.length || a.groupC.length) ? 'push' : null,
        a.sel.relink.size                    ? 'relink'    : null,
        a.ovwIds.length                      ? 'overwrite' : null,
        a.delIds.length                      ? 'del'       : null
      ].filter(Boolean);
      const n = window.sftkCappedWriteNote(a.cs, kinds, obj);
      for (const l of n.lines) capWarnLines.push(`${obj} — ${l}`);
      if (n.text && !capWarnTail) capWarnTail = n.text;
      // A child scan can be complete in itself and still be scoped to a
      // TRUNCATED parent list — the rows it never saw are invisible to both.
      if (a.cs && a.cs.parentScopeNote) capWarnLines.push(`${obj} — ${a.cs.parentScopeNote}`);
    }
  } catch (_) { capWarnLines.length = 0; }   // never block a run on the warning builder
  const noRestoreBlock = _noRestoreLine
    ? `<div class="ds-rec-norestore" style="margin-top:10px;padding:10px 12px;background:#fffbeb;border-left:3px solid #f59e0b;border-radius:4px;font-size:12px;color:#92400e">⚠ <strong>No way back from History for this ${_noRestoreWhat}</strong><div style="margin-top:6px">${esc(_noRestoreLine)}</div></div>`
    : '';
  const capWarnBlock = capWarnLines.length
    ? `<div style="margin-top:10px;padding:10px 12px;background:#fffbeb;border-left:3px solid #f59e0b;border-radius:4px;font-size:12px;color:#92400e">
         ⚠ <strong>This run is based on a TRUNCATED scan</strong>
         ${capWarnLines.map(l => `<div style="margin-top:6px">• ${esc(l)}</div>`).join('')}
         <div style="margin-top:8px">${esc(capWarnTail || 'This run acts on the listed rows ONLY. Re-scan after it finishes and run again until the counts stop shrinking.')}</div>
       </div>`
    : '';

  // ── Confirmation step ────────────────────────────────────────────────
  // If anything destructive (delete) or anything that writes to the SOURCE
  // org (pull insert / ← update) is selected, surface a single combined
  // confirm modal so the user sees the full impact before any writes happen.
  const isHard = _recDeleteMode === 'hard';

  // ── Production-org guard ──────────────────────────────────────────────
  // Hard delete is flatly disabled against production; regular deletes into
  // production require typing the org name (after the standard confirm).
  const tgtOrgType = await ensureOrgType(profile.targetOrg);
  // Only a CONFIRMED sandbox / dev org escapes the production guards. An org
  // whose type could not be read is treated like production — ambiguity fails
  // closed, exactly as 🪪 Stamp identity and the rollback already do (parity
  // inventory 2026-09-18: these two guards checked `=== 'production'` only, so
  // an unreadable org type allowed hard deletes with no typed confirmation).
  const tgtGuarded = tgtOrgType !== 'sandbox' && tgtOrgType !== 'dev';
  if (tgtGuarded && isHard && (delIds.length || childDelTotal)) {
    showToast(tgtOrgType === 'production'
      ? '🔥 Hard delete is disabled against PRODUCTION orgs — switch Delete mode to Recycle Bin.'
      : `🔥 Hard delete is disabled: ${orgLabel(profile.targetOrg)} could not be confirmed as a sandbox or dev org, so it is treated like production. Switch Delete mode to Recycle Bin, or open the org in a tab and 🔄 Refresh state.`, 'error', 9000);
    return;
  }

  // Numbered execution plan — mirrors the exact order the phases run in, so
  // what the user reads in the confirm modal is literally what happens.
  const planLines = [];
  if (anyChildAct) {
    let n = 1;
    const totalAutoParents = onePass.auto[''] || 0;
    const rootInsertTotal  = pushIds.length + totalAutoParents;
    // R2 — for master-detail links a run-scoped child-first override is
    // silently impossible (parent required at insert); the executor below
    // forces parent-first, so the plan must say the same.
    const actCf = (a) => a.depth === 1 && !a.cs?.linkMasterDetail &&
      (_recOrderOverride[a.pathKey] ?? a.node.insertOrder) === 'childFirst';
    for (const a of childActs) {
      if (a.delIds.length) planLines.push(`${n++}. Delete ${a.delIds.length} ${a.node.objectType || a.node.childSObject} from target (${isHard ? 'PERMANENT' : 'Recycle Bin'})`);
    }
    if (delIds.length) planLines.push(`${n++}. Delete ${delIds.length} ${objType} from target (${isHard ? 'PERMANENT' : 'Recycle Bin'})`);
    if (pullIds.length) planLines.push(`${n++}. Pull ${pullIds.length} ${objType} into source`);
    for (const a of childActs) {
      const obj = a.node.objectType || a.node.childSObject;
      if (a.groupA.length && actCf(a)) planLines.push(`${n++}. Insert ${a.groupA.length} ${obj} (child-first — created before their parents, without ${a.node.field})`);
    }
    if (rootInsertTotal) planLines.push(`${n++}. Insert ${rootInsertTotal} ${objType}${totalAutoParents ? ` (${totalAutoParents} parent(s) auto-included for selected children)` : ''}`);
    for (const a of childActs) {
      const obj  = a.node.objectType || a.node.childSObject;
      const pObj = a.parentObj || objType;
      const cf   = actCf(a);
      // Phase 4: a level that received ancestors for deeper picks says so once.
      let _sfxUsed = false;
      const sfx = () => (!_sfxUsed && a.autoAdded) ? (_sfxUsed = true, ` (+${a.autoAdded} added so the records below them have a parent)`) : '';
      if (a.groupA.length && cf)  planLines.push(`${n++}. Reconnect ${a.groupA.length} ${obj} → ${objType} (link patched after the parents exist)${sfx()}`);
      if (a.groupA.length && !cf) planLines.push(`${n++}. Insert ${a.groupA.length} ${obj} under the new ${a.depth > 1 ? pObj : objType} (linked at insert)${sfx()}`);
      if (a.groupB.length)        planLines.push(`${n++}. Insert ${a.groupB.length} ${obj} under existing ${pObj} (matched by ${((a.parentScan || rootScan).matching?.fields || [(a.parentScan || rootScan).matchField || 'Name']).join(' + ')})${sfx()}`);
      if (a.groupC.length)        planLines.push(`${n++}. Insert ${a.groupC.length} ${obj} under the new ${pObj} (linked at insert, same run)${sfx()}`);
      if (a.sel.relink.size)      planLines.push(`${n++}. Relink ${a.sel.relink.size} ${obj} to the right ${pObj}`);
      if (a.ovwIds.length)        planLines.push(`${n++}. Update ${a.ovwIds.length} drifted ${obj} in target`);
    }
    if (ovwIds.length)    planLines.push(`${n++}. Update ${ovwIds.length} drifted ${objType} in target`);
    if (updSrcIds.length) planLines.push(`${n++}. Update ${updSrcIds.length} ${objType} in source`);
  }

  // 2026-12-07: a run of the root alone had no plan to show; with parents brought along it says what follows them
  if (!anyChildAct && bring.steps.length) {
    if (onePass.ins[''].size) planLines.push(`Then: insert ${onePass.ins[''].size} ${objType}, connected to the parents above`);
    if (ovwIds.length) planLines.push(`Then: update ${ovwIds.length} drifted ${objType} in target`);
  }

  // ANY write into a production org requires typing the org name — inserts,
  // overwrites and re-links as well as deletes, children included. One typed
  // confirmation per org, naming everything the run will do there. The source
  // org gets the same gate when the run writes back into it (← pull / update).
  // Same fail-closed rule as above: only a confirmed sandbox / dev org is exempt.
  const guardedWrites = sftkRecGuardedWrites({
    ins: onePass.ins[''].size,
    ovw: ovwIds.length, del: delIds.length, childDel: childDelTotal,
    childIns: sftkRecUniqueInserts(objType, onePass.ins[''], childActs).childTotal + bringN,   // + the outside parents brought along
    childOvw: childActs.reduce((t, a) => t + a.ovwIds.length, 0),
    relink:   childActs.reduce((t, a) => t + a.sel.relink.size, 0),
    pull: pullIds.length, updSrc: updSrcIds.length
  }, objType);

  // 🎭 the records of THIS run that are marked as not blended: the confirmation says how many go out with real values
  const _plainSet = typeof sftkRecPiiPlain === 'function' ? sftkRecPiiPlain(profile.piiPlain, _orgKey(profile.targetOrg || '')) : new Set();
  const _piiCovers = o => !!profile.piiSalt && typeof sftkScanPiiCovered === 'function' && sftkScanPiiCovered(profile.piiPolicy, o).length > 0;
  const plainRun = !_plainSet.size ? { total: 0, byObj: [] } : sftkRecPiiPlainCount(_plainSet, [
    { obj: objType, covered: _piiCovers(objType), ids: [...onePass.ins[''], ...ovwIds] },
    ...childActs.map(a => { const o = a.node.objectType || a.node.childSObject; return { obj: o, covered: _piiCovers(o), ids: [...a.groupA, ...a.groupB, ...a.groupC, ...a.ovwIds] }; }),
    ...bring.steps.map(x => ({ obj: x.refObj, covered: _piiCovers(x.refObj), ids: x.ids }))]);   // a parent brought along that carries a mark
  const plainLine = plainRun.total ? sftkRecPiiPlainLine(plainRun, orgLabel(profile.targetOrg), PROBE) : '';
  const plainBlock = plainLine ? `<div class="ds-rec-plan"><div class="ds-rec-plan-hdr">🎭 Not blended in this run</div><div class="ds-rec-plan-line">${esc(plainLine)}</div></div>` : '';

  // L6 — a plain "Insert only" run used to write with NO confirmation at all.
  // That is still true when the scan was complete; when it wasn't, the guard
  // above has something to say, so the dialog opens to say it.
  // The one confirmation (sftk-confirm.js, campaign 3 phase 2): the plan's own
  // form (capped-scan warning, numbered execution plan, per-action blocks)
  // rides along as extraHtml, and the target's production typed-name step
  // rides in the SAME dialog — replacing the old #dsRecDelOk showModal() and
  // the confirmTypedProd(profile.targetOrg, …) call that used to follow it.
  // 🧪 what a dry run leaves out — said in the dialog and in the log
  const probeSkipped = PROBE ? [
    (delIds.length + childDelTotal) ? `${delIds.length + childDelTotal} delete(s) — a delete has no field or rule to probe` : '',
    childActs.reduce((t, a) => t + a.sel.relink.size, 0) ? `${childActs.reduce((t, a) => t + a.sel.relink.size, 0)} relink(s)` : '',
    pullIds.length ? `${pullIds.length} pull(s) into the source` : '',
    updSrcIds.length ? (typeof sftkProbeSrcUpdLine === 'function' ? sftkProbeSrcUpdLine({ [objType]: updSrcIds.length }) : `${updSrcIds.length} update(s) of the source`) : '',
  ].filter(Boolean) : [];
  // 🧪 what the dialog's object ticks left out; sent = the records of that object that travelled all the same (new parents)
  // review 2026-12-12: an unticked object with no tick of its own (only new parents of ticked records) is named too
  const probeLeftOut = [..._pSel.left, ...(_pOff ? [..._pOff].filter(o => !_pSel.left.some(l => l.obj === o)).map(o => ({ obj: o, ins: 0, upd: 0 })) : [])].map(l => ({ ...l, sent: sftkRecUniqueInserts(objType, onePass.ins[''], childActs).perObj[l.obj] || 0 }));
  const probeLeftLine = (probeLeftOut.length && typeof sftkProbeLeftOutLine === 'function') ? sftkProbeLeftOutLine(probeLeftOut) : '';
  const probeInserts = PROBE ? (onePass.ins[''].size + sftkRecUniqueInserts(objType, onePass.ins[''], childActs).childTotal + ovwIds.length + childActs.reduce((t, a) => t + a.ovwIds.length, 0) + bringN) : 0;   // everything the dry run sends: inserts and (2026-11-26) updates
  if (PROBE && _pOff) {
    // confirmed already: this is the same dry run, started again without the objects left unticked
  } else if (PROBE) {
    const insLines = [];
    // the outside parents this run brings along are checked first, like every other insert of it (2026-12-07)
    for (const st of bring.steps) insLines.push(`${st.ids.length} ${st.refObj} — brought along from outside this deployment: ${bringNeed(st)} point${st.neededBy.length === 1 ? 's' : ''} at ${st.ids.length === 1 ? 'it' : 'them'} and ${orgLabel(profile.targetOrg)} does not have ${st.ids.length === 1 ? 'it' : 'them'}`);
    if (onePass.ins[''].size) insLines.push(`${onePass.ins[''].size} ${objType}${(onePass.auto[''] || 0) ? ` (${onePass.auto['']} parent(s) auto-included)` : ''}`);
    for (const a of childActs) {
      const n = a.groupA.length + a.groupB.length + a.groupC.length;
      if (n) insLines.push(`${n} ${a.node.objectType || a.node.childSObject}${a.groupB.length ? ` (${a.groupB.length} under parents already in the target)` : ''}`);
    }
    const updLines = [];
    if (ovwIds.length) updLines.push(`${ovwIds.length} ${objType}`);
    for (const a of childActs) if (a.ovwIds.length) updLines.push(`${a.ovwIds.length} ${a.node.objectType || a.node.childSObject}`);
    // A dry run does what the ticks say, like the real run (owner 2026-12-06: "it needs to reflect what i selected. if i
    // selected to ignore a validation rule dry run should also do it"). It writes no record, but the ticked rules and
    // flows are REALLY off in the target while it runs, so the dialog names them and asks for a tick of its own.
    const probePauseHtml = sftkProbePauseHtml(_vp, _fp, orgLabel(profile.targetOrg));
    const probePauseN = ((_vp && _vp.rules.length) || 0) + ((_fp && _fp.flows.length) || 0);
    _recProbeAll = false;   // each dry run starts from the fast choice
    // a tick per object, all on (owner 2026-11-29: "and allow the selection of objects for dry run")
    _recProbeOff = new Set();
    const pickObjs = [];
    {
      const add = (obj, ins, upd) => { if (!obj || (!ins && !upd)) return; const p = pickObjs.find(x => x.obj === obj); if (p) { p.ins += ins; p.upd += upd; } else pickObjs.push({ obj, ins, upd }); };
      add(objType, onePass.ins[''].size, ovwIds.length);
      for (const a of childActs) add(a.node.objectType || a.node.childSObject, a.groupA.length + a.groupB.length + a.groupC.length, a.ovwIds.length);
    }
    const bodyHtml = `
      <div class="ds-rec-plan">
        <div class="ds-rec-plan-hdr">What is checked</div>
        <div class="ds-dryrun-lead">The real records, against every validation rule, trigger${_dpOn ? ' and flow' : ', flow and duplicate rule'} of <strong>${esc(orgLabel(profile.targetOrg))}</strong>${probePauseN ? ', except the ones you ticked in the Automation panel (listed below)' : ''}.${_dpOn ? ` ${sftkProbeDupLine(_dp)}` : ''}</div>
        ${(insLines.length || updLines.length) ? insLines.map(l => `<div class="ds-rec-plan-line">Insert ${esc(l)}</div>`).join('') + updLines.map(l => `<div class="ds-rec-plan-line">Update ${esc(l)}</div>`).join('') : '<div class="ds-rec-plan-line">nothing — no insert or update is selected</div>'}
      </div>
      ${plainBlock}
      ${typeof sftkProbeObjPickHtml === 'function' ? sftkProbeObjPickHtml(pickObjs, objType) : ''}
      ${bring.notes.length ? sftkBringBlockHtml({ steps: [], notes: bring.notes }, orgLabel(profile.targetOrg), esc) : ''}
      ${sftkProbeScopeHtml(Math.max(onePass.ins[''].size, ovwIds.length, ...bring.steps.map(x => x.ids.length), ...childActs.map(a => Math.max(a.groupA.length + a.groupB.length + a.groupC.length, a.ovwIds.length))))}
      ${probeSkipped.length ? `<div class="ds-rec-plan"><div class="ds-rec-plan-hdr">Not part of a dry run — they stay selected for the real run:</div>${probeSkipped.map(l => `<div class="ds-rec-plan-line">${esc(l)}</div>`).join('')}</div>` : ''}
      ${probePauseHtml}
      ${sftkProbeHowHtml()}`;
    const tgtGate = (tgtGuarded && probeInserts) ? await sftkOrgWriteGate(profile.targetOrg, _orgs) : null;
    const ok = await sftkConfirmDestructive({
      title: 'Dry run — a real write that Salesforce rolls back',   // the icon is the dialog's own (owner 2026-11-11: "we dont need two icons here")
      icon: '🧪',
      revOverride: probePauseN
        ? { html: `🧪 <strong>No record is written.</strong> Salesforce evaluates every record and rolls the transaction back; the run then re-reads the org to confirm. ⏸ <strong>${probePauseN} ticked rule(s) and flow(s) are really switched off</strong> in ${esc(orgLabel(profile.targetOrg))} while it runs, and back on when it ends.`, needsCheckbox: true, ack: 'I understand the ticked rules and flows are off in the target while the dry run runs' }
        : { html: '🧪 <strong>Nothing is written.</strong> Salesforce evaluates every record and rolls the transaction back; the run then re-reads the org to confirm.', needsCheckbox: false },
      revWord: 'Rolled back — nothing kept',
      confirmLabel: '🧪 Dry run',   // user 2026-11-07: "this button shuold say only dry run"
      extraHtml: bodyHtml,
      production: tgtGate ? { label: tgtGate.label || orgLabel(profile.targetOrg) } : null,
    });
    if (!ok) return;
    // objects left unticked: the same run again, reading the selection without them (the new parents of what stays
    // ticked come back in through the run's own plan)
    const offNow = pickObjs.filter(p => _recProbeOff.has(p.obj)).map(p => p.obj);
    if (offNow.length && offNow.length === pickObjs.length) { showToast('No object is ticked, so the dry run was not started: nothing was switched off and nothing was sent. Press Dry run again and leave at least one object ticked.', 'warning', 9000); return; }
    if (offNow.length) return runReconcile(profile, objType, buckets, { ...opts, probeOff: offNow });
  } else if (delIds.length || pullIds.length || updSrcIds.length || anyChildAct || capWarnLines.length || _noRestoreLine || _fp || _vp || _dp || bring.steps.length || bring.notes.length || plainRun.total) {
    const delBlock = delIds.length ? (isHard
      ? `<div style="margin-top:10px;padding:10px 12px;background:#fef2f2;border-left:3px solid #dc2626;border-radius:4px;font-size:12px;color:#991b1b">
           🔥 <strong>Hard-delete ${delIds.length} ${esc(objType)} record(s)</strong> from
           <strong>${esc(orgLabel(profile.targetOrg))}</strong> — purged from the Recycle Bin and
           <strong>cannot be recovered</strong>. ↩ Roll back will not bring them back; switch Delete mode to Recycle Bin if you may need to.</div>`
      : `<div style="margin-top:10px;padding:10px 12px;background:#fffbeb;border-left:3px solid #f59e0b;border-radius:4px;font-size:12px;color:#92400e">
           🗑 <strong>Delete ${delIds.length} ${esc(objType)} record(s)</strong> from
           <strong>${esc(orgLabel(profile.targetOrg))}</strong> — recoverable from the Recycle Bin for 15 days.</div>`) : '';
    // R4 — child deletes get their own warning block (they run FIRST).
    const childDelBlock = childDelTotal ? (isHard
      ? `<div style="margin-top:10px;padding:10px 12px;background:#fef2f2;border-left:3px solid #dc2626;border-radius:4px;font-size:12px;color:#991b1b">
           🔥 <strong>Hard-delete ${childDelTotal} child record(s)</strong> from
           <strong>${esc(orgLabel(profile.targetOrg))}</strong> — purged from the Recycle Bin and
           <strong>cannot be recovered</strong>. ↩ Roll back will not bring them back.</div>`
      : `<div style="margin-top:10px;padding:10px 12px;background:#fffbeb;border-left:3px solid #f59e0b;border-radius:4px;font-size:12px;color:#92400e">
           🗑 <strong>Delete ${childDelTotal} child record(s)</strong> from
           <strong>${esc(orgLabel(profile.targetOrg))}</strong> — recoverable from the Recycle Bin for 15 days.</div>`) : '';
    const pullBlock = pullIds.length
      ? `<div style="margin-top:10px;padding:10px 12px;background:#eff6ff;border-left:3px solid #2563eb;border-radius:4px;font-size:12px;color:#1e3a8a">
           ← <strong>Pull ${pullIds.length} ${esc(objType)} record(s)</strong> into
           <strong>${esc(orgLabel(profile.sourceOrg))}</strong> (source). New rows will be inserted there.</div>`
      : '';
    const updSrcBlock = updSrcIds.length
      ? `<div style="margin-top:10px;padding:10px 12px;background:#eff6ff;border-left:3px solid #2563eb;border-radius:4px;font-size:12px;color:#1e3a8a">
           ← <strong>Update ${updSrcIds.length} ${esc(objType)} record(s)</strong> in
           <strong>${esc(orgLabel(profile.sourceOrg))}</strong> (source) with the target's values — the target wins those rows.</div>`
      : '';
    const bringBlock = sftkBringBlockHtml(bring, orgLabel(profile.targetOrg), esc);
    const _fpOnly = (!!_fp || !!_vp || !!_dp) && !bringBlock && !delIds.length && !childDelTotal && !pullIds.length && !updSrcIds.length && !anyChildAct && !capWarnLines.length && !_noRestoreLine;
    const _pauseKinds = [_fp && 'record-triggered flows', _vp && 'validation rules', _dp && 'duplicate rules'].filter(Boolean);
    const title = _fpOnly ? `⏸ Confirm the run — ${_pauseKinds.join(', ')} ${_dp && !_fp && !_vp ? 'bypassed' : _dp ? 'paused or bypassed' : 'paused'}`
      : (delIds.length || childDelTotal)
      ? (isHard ? '🔥 Confirm HARD delete' : '⚠ Confirm reconcile actions')
      : ((anyChildAct || bringBlock) && !pullIds.length && !updSrcIds.length)
        ? '⚖ Confirm the execution plan'
        : (!pullIds.length && !updSrcIds.length && capWarnLines.length)
          ? '⚠ Confirm — this run is based on a truncated scan'
          : (pullIds.length || updSrcIds.length) ? '← Confirm writes into source'
          : _noRestoreLine ? `⚠ Confirm the run — this ${_noRestoreWhat} cannot be rolled back`
          : plainRun.total ? '🎭 Confirm the run — some records are not blended'
          : '⚖ Confirm the run';
    const planBlock = planLines.length
      ? `<div class="ds-rec-plan">
           <div class="ds-rec-plan-hdr">Execution plan — steps run in this exact order:</div>
           ${planLines.map(l => `<div class="ds-rec-plan-line">${esc(l)}</div>`).join('')}
         </div>`
      : '';
    const _fpList = fl => fl.map(x => `${esc(x.label)} <span class="ds-subtext">(${esc(x.object)} · v${esc(String(x.version))})</span>`).join(', ');
    const flowBlock = _fp
      ? `<div style="margin-top:10px;padding:10px 12px;background:#fffbeb;border-left:3px solid #d97706;border-radius:4px;font-size:12px;color:#92400e">
           ⏸ <strong>Before the first write:</strong> switch OFF ${_fp.flows.length} record-triggered flow(s) in
           <strong>${esc(orgLabel(profile.targetOrg))}</strong> — ${_fpList(_fp.flows)}.<br>
           ▶ <strong>When the run ends</strong> (finished, failed or stopped): switch each back ON at the version that was active.
           Records written while they are off are <strong>never</strong> processed by these flows.
           ${(_fp.kept || []).length ? `<br>Left ON by your choice in the ⏸ panel: ${esc(_fp.kept.join(', '))}.` : ''}
           ${(_fp.managed || []).length ? `<br>Flows from installed packages cannot be switched and stay ON: ${esc(_fp.managed.join(', '))}.` : ''}</div>`
      : '';
    const ruleBlock = _vp
      ? `<div style="margin-top:10px;padding:10px 12px;background:#fffbeb;border-left:3px solid #d97706;border-radius:4px;font-size:12px;color:#92400e">
           ⏸ <strong>Before the first write:</strong> switch OFF ${_vp.rules.length} validation rule(s) in
           <strong>${esc(orgLabel(profile.targetOrg))}</strong> — ${_vp.rules.map(x => `${esc(x.name)} <span class="ds-subtext">(${esc(x.object)})</span>`).join(', ')}.<br>
           ▶ <strong>When the run ends</strong> (finished, failed or stopped): switch each back ON.
           While they are off they are off for <strong>every user</strong> of that org, not only for this run, and records written meanwhile are <strong>never</strong> validated later.
           ${(_vp.kept || []).length ? `<br>Left ON by your choice in the ⏸ panel: ${esc(_vp.kept.join(', '))}.` : ''}
           ${(_vp.untouched || []).length ? `<br>Rules on objects this run does not write stay ON: ${esc(_vp.untouched.join(', '))}.` : ''}
           ${(_vp.managed || []).length ? `<br>Rules from installed packages cannot be switched and stay ON: ${esc(_vp.managed.join(', '))}.` : ''}</div>`
      : '';
    const dupeBlock = _dp
      ? `<div style="margin-top:10px;padding:10px 12px;background:#fffbeb;border-left:3px solid #d97706;border-radius:4px;font-size:12px;color:#92400e">
           🔁 <strong>Duplicate rules bypassed</strong> for this run's writes in <strong>${esc(orgLabel(profile.targetOrg))}</strong>${_dp.objects === null
             ? ` on every object it writes — the rules could not be listed (${esc(_dp.unread || '')}), so the choice could not be made per object.`
             : (_dp.objects || []).length
               ? ` on <strong>${esc(_dp.objects.join(', '))}</strong>${(_dp.rules || []).length ? ` — ${_dp.rules.map(x => `${esc(x.label)} <span class="ds-subtext">(${esc(x.object)})</span>`).join(', ')}` : ''}.`
               : ' on no object — every rule is respected by your choice.'}
           A rule set to Alert lets the records through; a rule set to Block still blocks — no API can pass it. Nothing is switched off: the rules stay as they are for every other user.
           ${(_dp.kept || []).length ? `<br>Respected by your choice in the ⏸ panel: ${esc(_dp.kept.join(', '))}.` : ''}</div>`
      : '';
    const bodyHtml = `
      Review the changes before continuing:
      ${flowBlock}
      ${ruleBlock}
      ${dupeBlock}
      ${noRestoreBlock}
      ${capWarnBlock}
      ${bringBlock}
      ${planBlock}
      ${plainBlock}
      ${pullBlock}
      ${updSrcBlock}
      ${childDelBlock}
      ${delBlock}`;
    const isDeleting = !!(delIds.length || childDelTotal);
    // Fail-closed exactly as before: tgtGuarded (computed above from
    // ensureOrgType, above) — not sftkOrgWriteGate's stored-org lookup —
    // decides whether the typed-name step fires; an org whose type could not
    // be confirmed is guarded like production. sftkOrgWriteGate supplies only
    // the display label.
    const tgtGate = tgtGuarded ? await sftkOrgWriteGate(profile.targetOrg, _orgs) : null;
    const ok = await sftkConfirmDestructive({
      title,
      icon: isDeleting ? (isHard ? '🔥' : '⚠') : '⚖',
      revOverride: isDeleting
        ? (isHard
          ? { html: '🔥 <strong>Permanent</strong> — hard-deleted records are purged from the Recycle Bin and cannot be recovered.', needsCheckbox: true }
          : { html: '♻ <strong>Recoverable</strong> — deleted records go to the Recycle Bin and can be restored for 15 days.', needsCheckbox: false })
        : _noRestoreLine
          ? { html: `⚠ <strong>No restore point for ${esc(objType)}</strong> — ${_noRestoreWhat === 'run' ? 'this run, which writes by upsert,' : `the update of ${ovwIds.length.toLocaleString('en-US')} records`} cannot be rolled back from History. Export them first; the details are below.`, needsCheckbox: true }
        : sftkRunRestoreNote(typeof _settings !== 'undefined' ? _settings : null),
      confirmLabel: 'Proceed',
      extraHtml: bodyHtml,
      production: (guardedWrites.tgt && tgtGuarded) ? { label: tgtGate?.label || orgLabel(profile.targetOrg) } : null,
    });
    if (!ok) return;
  } else if (guardedWrites.tgt && tgtGuarded) {
    // No Proceed dialog was needed (plain insert-only, complete scan) but the
    // target is still production (or unconfirmed) — the typed-name step
    // alone, in the shared shape.
    const tgtGate = await sftkOrgWriteGate(profile.targetOrg, _orgs);
    const okProd = await sftkConfirmDestructive({
      title: '🛑 Confirm writes into a production org',
      icon: '🛑',
      items: [{ label: guardedWrites.tgt }],
      revOverride: sftkRunRestoreNote(typeof _settings !== 'undefined' ? _settings : null),
      confirmLabel: 'Proceed',
      production: { label: tgtGate.label || orgLabel(profile.targetOrg) },
    });
    if (!okProd) return;
  }

  if (!PROBE && guardedWrites.src) {
    const srcOrgType = await ensureOrgType(profile.sourceOrg);
    if (srcOrgType !== 'sandbox' && srcOrgType !== 'dev') {
      // Same fail-closed rule: entry into this block already means
      // "unconfirmed sandbox/dev" — sftkOrgWriteGate only supplies the label.
      const srcGate = await sftkOrgWriteGate(profile.sourceOrg, _orgs);
      const okSrc = await sftkConfirmDestructive({
        title: '← Confirm writes into source',
        icon: '←',
        items: [{ label: guardedWrites.src }],
        revOverride: { html: '⚠ This run also writes into the SOURCE org.', needsCheckbox: false },
        confirmLabel: 'Proceed',
        production: { label: srcGate.label || orgLabel(profile.sourceOrg) },
      });
      if (!okSrc) return;
    }
  }

  const prog = eid('dsRecProgress');
  const log = (icon, msg, cls = '') => {
    if (!prog) return;
    const row = document.createElement('div');
    row.className = `ds-prog-row ${cls}`;
    // 2026-11-15: every line of this log says a dropped connection in words, never the browser's "Failed to fetch"
    row.textContent = `${icon} ${typeof sftkNetworkWords === 'function' ? sftkNetworkWords(msg) : msg}`;
    (prog.querySelector(':scope > details.ds-prog-steps') || prog).appendChild(row);
  };
  // a block of HTML (the refusal cards); the caller escapes what it puts in
  log.html = (html, cls = '') => {
    if (!prog) return;
    const row = document.createElement('div');
    row.className = `ds-prog-row ds-prog-block ${cls}`.trim();
    row.innerHTML = html;
    (prog.querySelector(':scope > details.ds-prog-steps') || prog).appendChild(row);
  };
  // the flying ragdoll in the header while the run goes (owner 2026-11-14: "i want the kitty there when inserting"),
  // and the log comes into view (owner 2026-11-14, on a dry run: "kinda hard to see whats going on and you need to scroll down")
  const runCat = window.sftkCatSvg ? `<span class="ds-prog-cat">${window.sftkCatSvg('load', 44)}</span>` : '';   // 44 (drawn at about 90 px by the header's own scale), not 26 (owner 2026-11-19: "kitty here is not big enough")
  // …and again here, after the confirmation's wait: from this line to the flag below nothing waits, so two runs cannot both pass
  { const busy = sftkRecRunBusyLine(window._sftkRunActive, PROBE); if (busy) { showToast(busy, 'warning', 7000); return; } }
  if (typeof _recLkDupShown !== 'undefined') _recLkDupShown.clear();   // a new run lists its lookup values afresh
  if (prog) prog.innerHTML = PROBE ? `<div class="ds-prog-hdr">${runCat}🧪 Dry run — nothing is written</div>` : `<div class="ds-prog-hdr">${runCat}Transfer progress</div>`;
  try { prog?.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) { /* a view without the log */ }
  _recRunBtnsLock(true);   // both ▶ and 🧪 — the dry run button was left enabled during a run
  // The Deploy page re-renders on every state change (a ring tile landing, a
  // tab switch) — while this flag is on it keeps the SAME #dsRecProgress node
  // instead of snapshotting it as "Last run on this page" (user 2026-10-01:
  // "i switched to another tab and came back, now the counter stopped").
  window._sftkRunActive = true;
  window._sftkRunLogNode = prog;   // the node to put back after a repaint, even from another view

  const allSess = _buildAllSessions();
  const srcSess = _resolveSession(profile.sourceOrg, allSess);
  const tgtSess = _resolveSession(profile.targetOrg, allSess);
  if (!srcSess?.sid || !tgtSess?.sid) {
    log('❌', 'Source or target org session not active — open both in Chrome tabs.', 'ds-prog-err');
    _recRunBtnsLock(false);
    window._sftkRunActive = false;
    return;
  }
  // ⏸ after the confirmation, before the first write (see opts above)
  if ((_fp || _vp) && opts && typeof opts.beforeWrites === 'function') {
    let go = false;
    try { go = await opts.beforeWrites(tgtSess, log); } catch (e) { log('❌', `Pausing the automation failed — the run did not start: ${e?.message || e}. Nothing was written; press the run again, or untick that item in the Automation panel`, 'ds-prog-err'); go = false; }
    if (!go) { _recRunBtnsLock(false); window._sftkRunActive = false; return; }
  }

  // Stream the engine's per-batch progress into the reconcile log (also
  // keeps the worker alive across the multi-phase pipeline).
  const recPort = _openRunPort(sftkRunProgressHandler(prog));   // the live run view (sftk-run-progress.js)
  // 2026-11-15: when this run is over — for ANY reason, also when the engine's own 'end' never arrived (the worker
  // died, the port dropped) — every card still open is closed as stopped. No card stays on "reading records…".
  const closeRunView = () => { try { if (typeof sftkRunProgressClose === 'function') sftkRunProgressClose(prog); } catch (_) { /* the log is gone */ } };
  // ⏸ Pause: the engine stops after the batch in flight (never mid-write); the
  // run's History entry says so and offers ▶ Continue. Closing the page does the
  // same — said here before anyone tries the tab's ✕ (user 2026-10-09).
  let stoppedWhy = '';
  // 2026-11-15 (close-out review): a stop is a stop for the WHOLE page run. halted(step) is asked before every
  // write step that has work: once a leg answered stopped, or ⏸ was pressed here, the step does not start and is
  // named in one line at the end (sftkRecStopGate, sftkRecNotStartedLine).
  let pausePressed = false;
  const notStarted = [], skippedSel = {};
  const fmtN = v => Number(v || 0).toLocaleString('en-US');
  const halted = (what, insert) => {
    const w = sftkRecStopGate(stoppedWhy, pausePressed);
    if (!w) return false;
    stoppedWhy = w; notStarted.push({ what, insert: !!insert });
    return true;
  };
  if (prog && prog.parentElement && !eid('dsRunPauseBar')) {
    prog.insertAdjacentHTML('beforebegin', `<div class="ds-run-pausebar" id="dsRunPauseBar">
      <button class="ds-btn ds-btn-sm" id="dsRunPauseBtn" title="Stops after the batch being written right now — nothing is half-written. ▶ Continue from History picks up the records that were not reached.">⏸ Pause</button>
      <span class="ds-run-pausenote">Keep this tab open: closing it pauses the run after the batch in flight. Paused runs continue from History.</span>
    </div>`);
    eid('dsRunPauseBtn')?.addEventListener('click', () => {
      pausePressed = true;   // holds between engine legs and during the page's own write steps
      try { recPort?.postMessage({ cmd: 'pause' }); } catch (_) {}
      const btn = eid('dsRunPauseBtn'); if (btn) { btn.disabled = true; btn.textContent = '⏸ Pausing — finishing the batch in flight…'; }
    });
  }

  // ↩ RESTORE POINT (studio-undo.js) — the target's before-image of every
  // object this run can write, plus the SOURCE's root object when the run
  // writes there (pull / ← update). Read before phase 0; never blocks the run.
  const runId = genId('run');
  // …and the objects this run brings along (2026-12-07): only created, so an Id image; taken back after the records that point at them
  const undoLegs = [{ orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, objects: [...sftkUndoTreeObjects(profile.tree, 'reconcile').map(o => ({ ...o, touch: _undoTouch ? (_undoTouch[o.objType] || []) : null })),
    ...bring.steps.map((x, i) => ({ objType: x.refObj, depth: i - bring.steps.length, mode: 'insert' }))] }];
  if (pullIds.length || updSrcIds.length) undoLegs.push({ orgUrl: srcSess.orgUrl, sid: srcSess.sid, objects: [{ objType, depth: 0, mode: 'reconcile' }] });
  const undoStub = PROBE ? { objects: [] } : await sftkUndoCaptureForRun({ evidenceId: runId, scope: 'run', profileName: profile.name, legs: undoLegs, createdList: true }, log);
  // the objects whose restore point is a list (too large to read whole): every engine call into the target hands
  // over the Ids it created there, and the run's end puts them into the restore point (sftkUndoCreatedFinish)
  const _undoListObjs = (!PROBE && Array.isArray(undoStub.createdOnly)) ? undoStub.createdOnly.slice() : [];
  const _undoMade = {};   // objType → { ids, total }
  const _undoWant = () => (_undoListObjs.length ? { createdFor: _undoListObjs, createdCap: sftkUndoRowCap('insert') } : {});
  const _undoTake = res => {
    const c = res && res.createdIds; if (res && typeof res === 'object') delete res.createdIds;
    for (const o of _undoListObjs) {
      const g = _undoMade[o] = _undoMade[o] || { ids: [], total: 0, unconfirmed: 0 };
      const x = c && c[o];
      if (x && Array.isArray(x.ids)) { for (const id of x.ids) if (g.ids.length < sftkUndoRowCap('insert')) g.ids.push(id); g.total += Number(x.total) || 0; }
      const sm = res && res.summary && res.summary[o];
      if (sm) g.unconfirmed += (Number(sm.unconfirmed) || 0) + (Number(sm.notProcessed) || 0);
    }
  };

  // Per-action counters — captured into a History entry at the end so the
  // History view can show what was actually inserted/updated/deleted, not
  // just "errors". Hard-delete tracks the bin-purge count separately.
  const startedAt = new Date().toISOString();
  // the run ledger: this run is in History from here, before its first write (sftkRunLedgerEntry)
  if (!PROBE) {
    sftkRunLockTake(runId);   // another Data Studio tab must not take this run for one that died
    _history.push(sftkRunLedgerEntry({ id: runId, profile, startedAt, undo: undoStub, selected: sftkRecRunSelected([...onePass.ins['']], childActs) }));
    try { await storageSaveHistory(); } catch (_) { /* the run goes on; its entry is written at the end as before */ }
  }
  // The engine's ledger opens with what the scan knows: which records are in both orgs (a lookup at one of them is
  // filled with exactly that record), the objects of the deployment, and the lookups a paused run left waiting.
  try { await sendBg({ type: 'SF_RUN_LEDGER_SEED', runId, profileId: profile.id, tgtOrgUrl: tgtSess.orgUrl, probe: !!PROBE, ...sftkRecLedgerSeed(profile, rootScan) }); }
  catch (_) { /* the run goes on as without it */ }
  const counts = { inserted: 0, updated: 0, deleted: 0, purged: 0, pulled: 0, updatedSource: 0,
                   insertedFailed: 0, updatedFailed: 0, deletedFailed: 0, pulledFailed: 0, updatedSourceFailed: 0 };
  // Per-child-object counters — merged into the History summary alongside
  // the root object's counts.
  const childCounts = {};
  const bumpChild = (obj, key, by) => {
    if (!childCounts[obj]) childCounts[obj] = { created: 0, failed: 0, connected: 0, connectFailed: 0, relinked: 0, relinkFailed: 0,
                                                overwritten: 0, overwriteFailed: 0, deleted: 0, deleteFailed: 0 };
    childCounts[obj][key] += by;
  };
  // Written-record refs ({id, label}) for History links, per object.
  const rootTargets = [];
  // the records of this run for its drawers (a dry run writes none)
  const runRecs = {};
  // a dry run keeps the records it would refuse, for its drawers (2026-12-04); it writes nothing, so nothing else
  // and the records it would write (owner 2026-12-06, on a dry run's drawer: "in the show records, we show only failed")
  const noteRecs = (o, kind, list, opt) => { sftkRunRecsAdd(runRecs, o, kind, list, opt); };
  // a dry run's inserts were rolled back, so they are known by their SOURCE record
  const noteWould = (o, s) => { if (PROBE && s) { sftkRunRecsAdd(runRecs, o, 'written', s.wouldSourceIds, { side: 'src' }); sftkRunRecsAdd(runRecs, o, 'unsent', s.unsentSourceIds, { side: 'src' }); const more = Array.isArray(s.unsentSourceIds) ? (Number(s.unsentTotal) || 0) - s.unsentSourceIds.length : 0; if (more > 0 && runRecs[o] && runRecs[o].more) runRecs[o].more.unsent = (runRecs[o].more.unsent || 0) + more; } };   // 2026-12-11: + the records not sent, each with its own reason
  const runSrcOf = new Map();   // target id -> source id of every insert of this run (the engine's idPairs, read before they are folded away)
  // Failure refs: failed INSERTS link to the SOURCE record (nothing exists in
  // target); failed UPDATES link to the TARGET record (PATCH refused).
  const rootFailedInserts = [];
  const rootFailedUpdates = [];
  const allErrors = [];
  // 🎭 what the PII policy did on this run (the engine's masking counts and
  // its post-write audit), per object — History shows it on the card
  let rootPii = null;
  const childPii = {};
  // 🧠 🪪 What an insert leg says about identity (2026-11-26): the pairs of EVERY object go to the deployment's
  // memory and leave the summary; which objects were written, and which of them carry the stamp, is said once
  // after the inserts. learn=false (the pull, which writes into the source) only strips the pairs.
  let _pairsKept = 0; const _insertedObjs = new Set(), _stampedObjs = new Set();
  const noteIdentity = async (res, learn) => {
    try {
      for (const [o, s] of Object.entries((res && res.summary) || {})) {
        if (!s || typeof s !== 'object' || learn === false) continue;
        if ((s.idPairs || []).length) _insertedObjs.add(o);
        for (const pr of (s.idPairs || [])) if (Array.isArray(pr) && pr[0] && pr[1]) runSrcOf.set(pr[1], pr[0]);
        if (s.stampedWith) _stampedObjs.add(o);
      }
      _pairsKept += (await window.sftkLearnFromSummary?.(profile, res && res.summary, srcSess.orgUrl, tgtSess.orgUrl, learn)) || 0;
    } catch (_) { /* memory is an optimisation — never fail the run */ }
  };
  const takePii = (obj, sum, isRoot) => {
    if (!sum || (!sum.masked && !sum.piiAudit)) return;
    const pii = { ...(sum.masked ? { masked: sum.masked } : {}), ...(sum.maskedByField ? { maskedByField: sum.maskedByField, maskedOf: sum.maskedOf } : {}), ...(sum.piiAudit ? { piiAudit: sum.piiAudit } : {}) };
    if (isRoot) rootPii = pii; else childPii[obj] = pii;
  };

  // Phase 4 — a selected record whose parent can be neither found in the
  // target nor inserted by this run (the parent's own parent is untracked by
  // the scan) is skipped, never inserted without its parent. Say so.
  for (const a of childActs) {
    if (!a.skippedDeep) continue;
    const m = `⚠ ${a.node.objectType || a.node.childSObject}: ${a.skippedDeep} selected row(s) skipped — their parent is missing in the target and cannot be inserted in this run (its own parent is not in the target or in the scan); rescan the level above, then re-run`;
    allErrors.push(m); log('⚠', m, 'ds-prog-warn');
  }

  // ── 0. Child deletes (R4) — run BEFORE the root delete so children go
  // first (FK-safe), through the SAME delete modes and prod guards as the
  // root (typed prod confirm + hard-delete block already covered both above).
  if (PROBE && probeSkipped.length) log('🧪', `${sftkProbeSkippedLine(probeSkipped)}`);
  for (const a of (PROBE ? [] : childActs)) {
    if (!a.delIds.length) continue;
    const obj = a.node.objectType || a.node.childSObject;
    if (halted(`the delete of ${fmtN(a.delIds.length)} ${obj} from the target`)) continue;
    try {
      if (isHard) {
        log('🔥', `Hard-deleting ${a.delIds.length} ${obj} from target…`);
        // The one write discipline (sftk-write.js): the delete response's own
        // per-record success used to BE "deleted" — one re-read of exactly
        // these Ids (chunked, same as every other Id-list query here) closes
        // the same gap a PATCH accepted-but-unchanged taught elsewhere.
        // confirmed-by: runReconcile's Proceed/production sftkConfirmDestructive above.
        // history-by: the deployment's own History entry (rollback in studio-undo.js)
        // 2026-11-14: one verified write per 200 (sftkReconcileChunkedWrite) so a later chunk's failure keeps the earlier ones.
        const dw = await sftkReconcileChunkedWrite(a.delIds, (ids) => sftkWriteVerified({
          describe: `${obj} hard delete`,
          write: () => sendBg({ type: 'SF_HARD_DELETE', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, ids }),
          verify: (r) => sftkReconcileVerifyGone(tgtSess, obj, (r.deleteResults || []).filter(x => x.success).map(x => x.id)),
        }), sftkMergeHard, `${obj} record(s)`);
        if (!dw.accepted) { allErrors.push(`Delete ${obj} failed: ${dw.raw?.error || dw.text}`); log('❌', `Delete ${obj} failed: ${dw.raw?.error || dw.text}`, 'ds-prog-err'); continue; }
        const res = dw.raw || {};
        const okN   = (res.deleteResults || []).filter(r => r.success).length;
        const failN = (res.deleteResults || []).length - okN + (dw.notDone || 0);
        bumpChild(obj, 'deleted', okN); bumpChild(obj, 'deleteFailed', failN);
        counts.purged += (res.purgedOk || 0);
        log(failN ? '⚠' : (dw.ok ? '✅' : '⚠'), `${obj}: deleted ${okN}${failN ? `, ${failN} failed` : ''} → purged ${res.purgedOk || 0} from Recycle Bin`, (failN || !dw.ok) ? 'ds-prog-err' : '');
        if (!dw.ok) { allErrors.push(dw.text); log('  ⚠', dw.text, 'ds-prog-warn'); }
        (res.purgeErrors || []).slice(0, 3).forEach(e => { allErrors.push(`purge ${obj}: ${e}`); log('  ⚠', `purge: ${e}`, 'ds-prog-warn'); });
        (res.deleteResults || []).filter(r => !r.success).slice(0, 5).forEach(r => {
          const m = (r.errors || []).map(x => x.message).join('; ');
          if (m) allErrors.push(`delete ${obj} ${r.id || ''}: ${m}`);
        });
      } else {
        log('🗑', `Deleting ${a.delIds.length} ${obj} from target (→ Recycle Bin)…`);
        // confirmed-by: runReconcile's Proceed/production sftkConfirmDestructive above.
        // history-by: the deployment's own History entry (rollback in studio-undo.js)
        // 2026-11-14: one verified write per 200 (sftkReconcileChunkedWrite) so a later chunk's failure keeps the earlier ones.
        const dw = await sftkReconcileChunkedWrite(a.delIds, (ids) => sftkWriteVerified({
          describe: `${obj} delete`,
          write: () => sendBg({ type: 'SF_COLLECTIONS_DELETE', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, ids }),
          verify: (r) => sftkReconcileVerifyGone(tgtSess, obj, (Array.isArray(r) ? r : []).filter(x => x.success).map(x => x.id)),
        }), sftkMergeArr, `${obj} record(s)`);
        if (!dw.accepted) { allErrors.push(`Delete ${obj} failed: ${dw.raw?.error || dw.text}`); log('❌', `Delete ${obj} failed: ${dw.raw?.error || dw.text}`, 'ds-prog-err'); continue; }
        const res = dw.raw || [];
        const okN   = (res || []).filter(r => r.success).length;
        const failN = (res || []).length - okN + (dw.notDone || 0);
        bumpChild(obj, 'deleted', okN); bumpChild(obj, 'deleteFailed', failN);
        log(failN ? '⚠' : (dw.ok ? '✅' : '⚠'), `${obj}: deleted ${okN}${failN ? `, ${failN} failed` : ''}`, (failN || !dw.ok) ? 'ds-prog-err' : '');
        if (!dw.ok) { allErrors.push(dw.text); log('  ⚠', dw.text, 'ds-prog-warn'); }
        (res || []).filter(r => !r.success).slice(0, 5).forEach(r => {
          const m = (r.errors || []).map(x => x.message).join('; ');
          if (m) allErrors.push(`delete ${obj} ${r.id || ''}: ${m}`);
        });
      }
    } catch (e) { allErrors.push(`Delete ${obj} failed: ${e?.message || e}`); log('❌', `Delete ${obj} failed: ${e?.message || e}`, 'ds-prog-err'); }
  }

  // ── 1. Delete extras (regular → Recycle Bin, or hard → purge) ────────
  stepDel: if (!PROBE && delIds.length) {
    if (halted(`the delete of ${fmtN(delIds.length)} ${objType} from the target`)) break stepDel;
    if (isHard) {
      log('🔥', `Hard-deleting ${delIds.length} record(s) from target…`);
      try {
        // The one write discipline (sftk-write.js): the delete response's own
        // per-record success used to BE "deleted" — one re-read of exactly
        // these Ids (chunked, same as every other Id-list query here) closes
        // the same gap a PATCH accepted-but-unchanged taught elsewhere.
        // confirmed-by: runReconcile's Proceed/production sftkConfirmDestructive above.
        // history-by: the deployment's own History entry (rollback in studio-undo.js)
        // 2026-11-14: one verified write per 200 (sftkReconcileChunkedWrite) so a later chunk's failure keeps the earlier ones.
        const dw = await sftkReconcileChunkedWrite(delIds, (ids) => sftkWriteVerified({
          describe: `${objType} hard delete`,
          write: () => sendBg({ type: 'SF_HARD_DELETE', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, ids }),
          verify: (r) => sftkReconcileVerifyGone(tgtSess, objType, (r.deleteResults || []).filter(x => x.success).map(x => x.id)),
        }), sftkMergeHard);
        if (!dw.accepted) throw new Error(dw.raw?.error || dw.text);
        const res = dw.raw || {};
        const delOk   = (res.deleteResults || []).filter(r => r.success).length;
        const delFail = (res.deleteResults || []).length - delOk + (dw.notDone || 0);
        counts.deleted += delOk; counts.deletedFailed += delFail; counts.purged += (res.purgedOk || 0);
        log(delFail ? '⚠' : (dw.ok ? '✅' : '⚠'), `Deleted ${delOk}${delFail ? `, ${delFail} failed` : ''} → purged ${res.purgedOk || 0} from Recycle Bin`, (delFail || !dw.ok) ? 'ds-prog-err' : '');
        if (!dw.ok) { allErrors.push(dw.text); log('  ⚠', dw.text, 'ds-prog-warn'); }
        (res.purgeErrors || []).slice(0, 3).forEach(e => { allErrors.push(`purge: ${e}`); log('  ⚠', `purge: ${e}`, 'ds-prog-warn'); });
        (res.deleteResults || []).filter(r => !r.success).slice(0, 5).forEach(r => {
          const m = (r.errors || []).map(x => x.message).join('; ');
          if (m) allErrors.push(`delete ${r.id || ''}: ${m}`);
        });
      } catch (e) { allErrors.push(`Hard delete failed: ${e?.message || e}`); log('❌', `Hard delete failed: ${e?.message || e}`, 'ds-prog-err'); }
    } else {
      log('🗑', `Deleting ${delIds.length} record(s) from target (→ Recycle Bin)…`);
      try {
        // confirmed-by: runReconcile's Proceed/production sftkConfirmDestructive above.
        // history-by: the deployment's own History entry (rollback in studio-undo.js)
        // 2026-11-14: one verified write per 200 (sftkReconcileChunkedWrite) so a later chunk's failure keeps the earlier ones.
        const dw = await sftkReconcileChunkedWrite(delIds, (ids) => sftkWriteVerified({
          describe: `${objType} delete`,
          write: () => sendBg({ type: 'SF_COLLECTIONS_DELETE', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, ids }),
          verify: (r) => sftkReconcileVerifyGone(tgtSess, objType, (Array.isArray(r) ? r : []).filter(x => x.success).map(x => x.id)),
        }), sftkMergeArr);
        if (!dw.accepted) throw new Error(dw.raw?.error || dw.text);
        const res = dw.raw || [];
        const ok = (res || []).filter(r => r.success).length;
        const fail = (res || []).length - ok + (dw.notDone || 0);
        counts.deleted += ok; counts.deletedFailed += fail;
        log(fail ? '⚠' : (dw.ok ? '✅' : '⚠'), `Deleted ${ok}${fail ? `, ${fail} failed` : ''}`, (fail || !dw.ok) ? 'ds-prog-err' : '');
        if (!dw.ok) { allErrors.push(dw.text); log('  ⚠', dw.text, 'ds-prog-warn'); }
        (res || []).filter(r => !r.success).slice(0, 5).forEach(r => {
          const m = (r.errors || []).map(x => x.message).join('; ');
          if (m) allErrors.push(`delete ${r.id || ''}: ${m}`);
        });
      } catch (e) { allErrors.push(`Delete failed: ${e?.message || e}`); log('❌', `Delete failed: ${e?.message || e}`, 'ds-prog-err'); }
    }
  }

  // ── 2. Pull target-only rows into source (Phase 3B) ──────────────────
  // Same transfer engine, but src/tgt swapped. Field mappings are inverted
  // so { srcFld → tgtFld } applied during push becomes { tgtFld → srcFld }
  // during pull. Only the root object — children stay in their own org.
  stepPull: if (!PROBE && pullIds.length) {
    if (halted(`the pull of ${fmtN(pullIds.length)} ${objType} into the source`)) break stepPull;
    log('←', `Pulling ${pullIds.length} record(s) from target into source…`);
    try {
      const pullProfile = sftkRecPullProfile(profile, pullIds);   // inverted, swapped, no duplicate-rule bypass in the source
      // 2026-11-15: this copy writes INTO the source org; the fallback user is a User Id of the target.
      if (typeof sftkOwnerFallbackForTarget === 'function') sftkOwnerFallbackForTarget(pullProfile, profile.targetOrg);
      const res = await sendBg({
        // verified-by: the engine's post-run re-read — summary[obj].verified = { checked, found } (background.js, campaign 3 phase 1)
        type: 'SF_EXECUTE_PROFILE_TRANSFER',
        profile: pullProfile,
        srcOrgUrl: tgtSess.orgUrl, srcSid: tgtSess.sid,   // read from TARGET
        tgtOrgUrl: srcSess.orgUrl, tgtSid: srcSess.sid    // write to SOURCE
      });
      // 2026-11-15 (second review): the pull is an engine leg like the push — no answer at all ("No response") read
      // "✅ Pulled 0 into source" and a pull-only run ended green; a BUSY refusal is not a pull of 0 either.
      legCheck(res);
      await noteIdentity(res, false);
      if (res && res.stopped) stoppedWhy = res.stopped;
      const s = res.summary?.[objType] || {};
      counts.pulled       += (s.created || 0);
      counts.pulledFailed += (s.failed  || 0);
      const pUnc = sftkRunUnconfirmedInfo(s);
      unconfirmedN += pUnc.n;
      log((s.failed || pUnc.n) ? '⚠' : '✅', `Pulled ${s.created || 0}${s.failed ? `, ${s.failed} failed` : ''}${pUnc.note} into source`, (s.failed || pUnc.n) ? 'ds-prog-err' : '');
      (res.errors || []).forEach(e => allErrors.push(`pull: ${e}`));
      _recLogEngineLines(log, res.errors);
      if (typeof _recLogLookupDups === 'function') _recLogLookupDups(log, res.lookupDups);
    } catch (e) { if (!(e && e.sftkBusy)) { allErrors.push(`Pull failed: ${e?.message || e}`); log('❌', `Pull failed: ${e?.message || e}`, 'ds-prog-err'); } }
  }

  // ── 2b. The parents this run brings along (2026-12-07, owner: "Bring them along") ──
  // One engine call per outside object, the deepest first, on this run's ledger: the records written here are in
  // the run's id map, so every later call links to them by that (a dry run sets those rows aside: the parent is
  // not in its transaction). Only the records this run's inserts point at — never the whole object.
  for (const st of bring.steps) {
    if (PROBE && stoppedWhy) break;
    if (busyLine) break;
    const stN = st.ids.length, stNeed = bringNeed(st), stIt = stN === 1 ? 'it' : 'them';
    if (halted(`the ${PROBE ? 'check' : 'insert'} of ${fmtN(stN)} ${st.refObj} brought along for ${stNeed}`, true)) continue;
    if (PROBE) log('🧪', `Checking ${fmtN(stN)} ${st.refObj} from outside this deployment (${stNeed} point${st.neededBy.length === 1 ? 's' : ''} at ${stIt}) — rolled back…`);
    else log('⬆', `Bringing along ${fmtN(stN)} ${st.refObj} from outside this deployment: ${stNeed} point${st.neededBy.length === 1 ? 's' : ''} at ${stIt} and ${orgLabel(profile.targetOrg)} does not have ${stIt} (looked up by ${st.by})…`);
    try {
      const bp = JSON.parse(JSON.stringify(profile));
      delete bp.lastScan;
      if (PROBE) { bp.probe = true; if (_recProbeAll) bp.probeAll = true; }
      if (_dp && Array.isArray(_dp.objects)) bp.dupBypassObjects = _dp.objects;   // its duplicate rules are respected: it is not an object of the ⏸ panel
      bp.tree = { objectType: st.refObj, where: '', recordIds: st.ids, children: [] };
      sftkIdStampTree(bp.tree);   // 🪪 as in the root push
      const res = await sendBg({
        // verified-by: the engine's post-run re-read — summary[obj].verified = { checked, found } (background.js, campaign 3 phase 1)
        type: 'SF_EXECUTE_PROFILE_TRANSFER',
        profile: bp, runId, ...(PROBE ? {} : _undoWant()),
        srcOrgUrl: srcSess.orgUrl, srcSid: srcSess.sid,
        tgtOrgUrl: tgtSess.orgUrl, tgtSid: tgtSess.sid
      });
      if (!PROBE) _undoTake(res);
      legCheck(res);   // see the root push
      await noteIdentity(res);
      if (res && res.stopped) stoppedWhy = res.stopped;
      if (PROBE) probeStatuses.push(res.status || 'failed');
      if (PROBE && (res.errors || []).some(e => /🧪 dry run stopped:/.test(String(e)))) probeBroke = true;
      const s9 = res.summary?.[st.refObj] || {};
      if (PROBE && sftkProbeCallBroke(res)) probeBroke = true;
      bumpChild(st.refObj, 'created', s9.created || 0);
      bumpChild(st.refObj, 'failed',  s9.failed  || 0);
      takePii(st.refObj, s9, false);
      noteRecs(st.refObj, 'created', s9.targetRecords, { srcOf: s9.idPairs }); noteRecs(st.refObj, 'failed', s9.failedSourceIds, { side: 'src' }); noteWould(st.refObj, s9);
      if (s9.targetRecords?.length) {
        childCounts[st.refObj].targetRecords = (childCounts[st.refObj].targetRecords || []).concat(s9.targetRecords);
        if (s9.viaBulk) childCounts[st.refObj].viaBulk = true;
      }
      if (s9.failedSourceIds?.length) childCounts[st.refObj].failedSourceIds = (childCounts[st.refObj].failedSourceIds || []).concat(s9.failedSourceIds);
      if (PROBE) { const pl = probeNote(st.refObj, s9, stN); log(pl.icon, `🧪 ${pl.text} (brought along from outside this deployment)`, pl.cls); }
      else { const unc9 = sftkRunUnconfirmedInfo(s9);
        unconfirmedN += unc9.n;
        log((s9.failed || unc9.n || s9.error) ? '⚠' : '✅', `${st.refObj}: ${s9.created || 0} brought along${s9.failed ? `, ${s9.failed} failed — the records that point at them are written with that lookup empty; fix the reason below and run again to connect them` : ''}${unc9.note}`, (s9.failed || unc9.n || s9.error) ? 'ds-prog-err' : ''); }
      (res.errors || []).forEach(e => allErrors.push(`insert: ${e}`));
      await _recLogRefused(log, res.summary, PROBE, tgtSess);
      _recLogEngineLines(log, res.errors);
      if (typeof _recLogLookupDups === 'function') _recLogLookupDups(log, res.lookupDups);
    } catch (e) { probeBroke = probeBroke || PROBE; if (!(e && e.sftkBusy)) { allErrors.push(`Bringing along ${st.refObj} failed: ${e?.message || e}`); log('❌', `${PROBE ? 'The dry run stopped' : `Bringing along ${st.refObj} failed`}: ${e?.message || e}`, 'ds-prog-err'); } }
  }

  // ── 3. Push missing (insert) — delegate to the transfer engine ────────
  // With child selections this is a real TREE run: the pruned profile keeps
  // the root plus each child node with group-A rows (parents being inserted
  // this run), per-node recordIds, and the run-scoped insert order. The
  // engine does the rest — child-first hoisting, scoping, and the reconnect
  // step — exactly like a normal deployment.
  // Phase 4 — per-node choices for every call's pruned tree: child-first only
  // for a direct child (as before), never across a master-detail link.
  const _opDecorate = (cc, p) => {
    const d = String(p).split('.').length;
    const ord = _recOrderOverride[p] ?? cc.insertOrder;
    if (ord === 'childFirst' && d === 1) {
      if (rootScan.children?.[p]?.linkMasterDetail) {
        allErrors.push(`⚠ ${cc.objectType || cc.childSObject}: child-first ignored — ${cc.field || 'the link'} is a master-detail relationship (parent required at insert); running parent-first instead`);
        delete cc.insertOrder;
      } else cc.insertOrder = 'childFirst';
    } else delete cc.insertOrder;
  };
  const treePushIds = [...onePass.ins['']];
  const groupATotal = childActs.reduce((s, a) => s + a.groupA.length, 0);
  stepPush: if (!busyLine && (treePushIds.length || groupATotal)) {
    if (halted(`the ${PROBE ? 'check' : 'insert'} of ${fmtN(treePushIds.length)} ${objType}${groupATotal ? ` and ${fmtN(groupATotal)} child record(s)` : ''}`, true)) break stepPush;
    const autoN = treePushIds.length - pushIds.length;
    if (PROBE) log('🧪', `Checking ${treePushIds.length} ${objType}${autoN > 0 ? ` (${autoN} parent(s) auto-included)` : ''}${groupATotal ? ` + ${groupATotal} child record(s)` : ''} against ${orgLabel(profile.targetOrg)} — in transactions Salesforce rolls back, 200 records of an object in each…`);
    else log('⬆', `Pushing ${treePushIds.length} ${objType}${autoN > 0 ? ` (${autoN} parent(s) auto-included)` : ''}${groupATotal ? ` + ${groupATotal} child record(s)` : ''} to target…`);
    try {
      const pushProfile = JSON.parse(JSON.stringify(profile));
      delete pushProfile.lastScan;
      pushProfile.tree.recordIds = treePushIds;
      if (PROBE) { pushProfile.probe = true; if (_recProbeAll) pushProfile.probeAll = true; }
      // 🔁 the objects whose duplicate rules this run bypasses (the ⏸ panel); absent = every object
      if (_dp && Array.isArray(_dp.objects)) pushProfile.dupBypassObjects = _dp.objects;
      // Phase 4: every level that rides this call, at any depth — the engine
      // writes root → children → grandchildren and links each to the id its
      // parent got earlier in the same run. R2 (master-detail ⇒ parent-first)
      // lives in _opDecorate.
      pushProfile.tree.children  = sftkRecPruneTree(profile.tree.children, '', onePass.root.rides, _opDecorate);
      sftkIdStampTree(pushProfile.tree);   // 🪪 each new record carries its source Id where the target has the field
      const res = await sendBg({
        // verified-by: the engine's post-run re-read — summary[obj].verified = { checked, found } (background.js, campaign 3 phase 1)
        type: 'SF_EXECUTE_PROFILE_TRANSFER',
        profile: pushProfile, runId, ...(PROBE ? {} : _undoWant()),
        srcOrgUrl: srcSess.orgUrl, srcSid: srcSess.sid,
        tgtOrgUrl: tgtSess.orgUrl, tgtSid: tgtSess.sid
      });
      if (!PROBE) _undoTake(res);
      // 2026-11-15: no answer from the engine at all (the worker died, "No response") is a failed call, not
      // "Inserted 0" with a green check. Second review: neither is a BUSY refusal (summary {}), see legCheck.
      legCheck(res);
      if (res && res.stopped) stoppedWhy = res.stopped;
      if (PROBE) probeStatuses.push(res.status || 'failed');
      if (PROBE && (res.errors || []).some(e => /🧪 dry run stopped:/.test(String(e)))) probeBroke = true;
      const s = res.summary?.[objType] || {};
      // a dry-run call that failed with no verdict for its object checked nothing: incomplete, not "complete"
      if (PROBE && sftkProbeCallBroke(res)) probeBroke = true;
      // M3c — remember the srcId→tgtId pairs this push just created: the root AND every level that rode along
      // (2026-11-26). sftkLearnFromSummary no-ops for an ephemeral profile and for a run-time source override.
      await noteIdentity(res);
      // Upsert split (engine reports Salesforce's per-row verdict): rows the
      // upsert UPDATED land in the updated count, not "inserted" — an
      // 1,850-row pure-update run must never read "1850 inserted".
      if (s.upsertCreated != null || s.upsertUpdated != null) {
        counts.inserted += (s.upsertCreated || 0);
        counts.updated  += (s.upsertUpdated || 0);
      } else {
        counts.inserted += (s.created || 0);
      }
      counts.insertedFailed += (s.failed || 0);
      // QA 2026-10-06: the engine said how it wrote (one Bulk API 2.0 job vs
      // Collections) and this entry dropped it — History never showed "via
      // Bulk" for a Deploy-page run although the job ran (CLI: jobs/ingest).
      if (s.viaBulk) counts.viaBulk = true;
      takePii(objType, s, true);
      // never a spread: 100,000 arguments overflow the stack (live in the engine, 2026-11-30)
      for (const x of (s.targetRecords || [])) rootTargets.push(x);
      for (const x of (s.failedSourceIds || [])) rootFailedInserts.push(x);
      noteRecs(objType, s.upsertUpdated ? 'written' : 'created', s.targetRecords, { srcOf: s.idPairs }); noteRecs(objType, 'failed', s.failedSourceIds, { side: 'src' }); noteWould(objType, s);
      if (PROBE) { const pl = probeNote(objType, s, treePushIds.length); log(pl.icon, `🧪 ${pl.text}`, pl.cls); }
      else { const unc = sftkRunUnconfirmedInfo(s);   // 2026-11-15: a thrown write call is not a green row
        unconfirmedN += unc.n; rootUnconfirmed += unc.n; if (unc.n && s.writeError) rootWriteError = String(s.writeError);
        log((s.failed || unc.n || s.error) ? '⚠' : '✅', `${s.upsertUpdated ? `Upserted ${s.created || 0} ${objType} (${s.upsertCreated || 0} created, ${s.upsertUpdated} updated)` : `Inserted ${s.created || 0} ${objType}`}${s.failed ? `, ${s.failed} failed` : ''}${unc.note}`, (s.failed || unc.n || s.error) ? 'ds-prog-err' : ''); }
      const _seenRootObj = new Set();
      for (const a of childActs) {
        if (!a.groupA.length) continue;
        const obj  = a.node.objectType || a.node.childSObject;
        if (obj === objType) continue;   // self-relationship: counts already in root line
        if (_seenRootObj.has(obj)) continue;   // the engine's summary is per object
        _seenRootObj.add(obj);
        if (res && res.stopped) stoppedWhy = res.stopped;
        const cSum = res.summary?.[obj] || {};
        bumpChild(obj, 'created', cSum.created || 0);
        bumpChild(obj, 'failed',  cSum.failed  || 0);
        bumpChild(obj, 'connected', cSum.connected || 0);
        bumpChild(obj, 'connectFailed', cSum.connectFailed || 0);
        takePii(obj, cSum, false);
        noteRecs(obj, 'created', cSum.targetRecords, { srcOf: cSum.idPairs }); noteRecs(obj, 'failed', cSum.failedSourceIds, { side: 'src' }); noteWould(obj, cSum);
        if (cSum.targetRecords?.length) {
          childCounts[obj].targetRecords = (childCounts[obj].targetRecords || []).concat(cSum.targetRecords);
          if (cSum.viaBulk) childCounts[obj].viaBulk = true;
        }
        if (cSum.failedSourceIds?.length) {
          childCounts[obj].failedSourceIds = (childCounts[obj].failedSourceIds || []).concat(cSum.failedSourceIds);
        }
        if (PROBE) { const pl = probeNote(obj, cSum); log('  ' + pl.icon, `🧪 ${pl.text}`, pl.cls); }
        else { const cUnc = sftkRunUnconfirmedInfo(cSum);
          unconfirmedN += cUnc.n;
          log('  ' + ((cSum.failed || cUnc.n || cSum.error) ? '⚠' : '✅'),
            `${obj}: ${cSum.created || 0} created${cSum.connected ? `, ${cSum.connected} linked to parent` : ''}${cSum.connectOrphaned ? `, ${cSum.connectOrphaned} unlinked (parent failed)` : ''}${cSum.failed ? `, ${cSum.failed} failed` : ''}${cUnc.note}`,
            (cSum.failed || cUnc.n || cSum.error) ? 'ds-prog-err' : ''); }
      }
      (res.errors || []).forEach(e => allErrors.push(`insert: ${e}`));
      await _recLogRefused(log, res.summary, PROBE, tgtSess);
      _recLogEngineLines(log, res.errors);
      if (typeof _recLogLookupDups === 'function') _recLogLookupDups(log, res.lookupDups);
    } catch (e) { probeBroke = PROBE; if (!(e && e.sftkBusy)) { allErrors.push(`Push failed: ${e?.message || e}`); log('❌', `${PROBE ? 'The dry run stopped' : 'Push failed'}: ${e?.message || e}`, 'ds-prog-err'); } }
  }

  // ── 3b. Group-B child inserts — parent already exists in target ───────
  // Child-rooted transfer with the link field seeded as a match bridge, so
  // each record attaches to its pre-existing parent at insert time.
  for (const a of childActs) {
    // 2026-11-15: a dry run that was stopped checks nothing more — every engine call clears the stop flag, so the
    // next leg used to run on after ⏸. Its records are counted as never checked (sftkProbeReach).
    if (PROBE && stoppedWhy) break;
    if (busyLine) break;   // another tab's run is on: nothing more of this run starts
    if (!a.groupB.length) continue;
    const obj = a.node.objectType || a.node.childSObject;
    // a real run that was stopped starts no further leg either (close-out review) — its ticks stay for ▶ Continue
    if (halted(`the ${PROBE ? 'check' : 'insert'} of ${fmtN(a.groupB.length)} ${obj} under existing parents`, true)) { skippedSel[a.pathKey] = [...a.groupB]; continue; }
    // R5 — the match bridge points at the node's ACTUAL parent: the root for
    // direct children (v1, identical values), the parent CHILD node + its
    // scan's match field for grandchildren.
    const pObj   = a.parentObj || objType;
    // M3a — the bridge's match field comes from the parent SCAN's stored
    // matching config (scan.matching, first source component) so it can't
    // diverge from the keys the scan matched on. The transfer engine resolves
    // a 'match' bridge by ONE exact-value field, so composite/normalized
    // configs degrade to first-component exact matching — warn instead of
    // silently pretending full fidelity.
    const pScanM = (a.parentScan || rootScan).matching || null;
    const pMatch = pScanM?.fields?.[0] || (a.parentScan || rootScan).matchField || 'Name';
    // Attach by the parent's scanned identity (exact); the key bridge below is
    // only the fallback for a row whose parent pair the scan did not record.
    const _pScan = a.parentScan || rootScan;
    const _pairs = new Map([...(_pScan.changed || []), ...(_pScan.identical || []), ...(_pScan.linkMismatch || [])].filter(r => r && r.sourceId && r.targetId).map(r => [r.sourceId, r.targetId]));
    for (const pr of (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(_pScan) : { missing: [], exists: [], pairs: [] }).pairs) if (!_pairs.has(pr[0])) _pairs.set(pr[0], pr[1]);   // 2026-12-15: the pairs past the lists
    const _att = sftkRecParentOverrides(a.groupB, a.cs.missingInTarget || [], _pairs, a.node.field, a.node.lookupOverrides || {}, profile.targetOrg);
    if (_att.exact) log('🔗', `${obj}: ${_att.exact} of ${a.groupB.length} attached to their existing ${pObj} by the scan's own pairing${_att.missing ? ` — ${_att.missing} fall back to matching by ${pMatch}` : ''}`);
    if (_att.missing && pScanM && ((pScanM.fields || []).length > 1 || Object.values(pScanM.normalize || {}).some(Boolean))) {
      const mW = `⚠ ${obj}: parent matching uses ${(pScanM.fields || []).length > 1 ? 'a composite key' : 'normalization'} — the insert bridge attaches by ${pMatch} with exact values (engine limit), so parents that differ only ${(pScanM.fields || []).length > 1 ? 'in later key components' : 'by case/spacing'} may not attach. If a record is left out, match ${pObj} by one field with exact values (✏ Edit → Records → Matching) and run again`;
      allErrors.push(mW); log('⚠', mW, 'ds-prog-warn');
    }
    const _bRides = onePass.b[a.pathKey]?.rides || {};
    const _bRideN = Object.values(_bRides).reduce((t, ids) => t + ids.length, 0);
    if (PROBE) log('🧪', `Checking ${a.groupB.length} ${obj} under existing ${pObj} (matched by ${pMatch})${_bRideN ? ` + ${_bRideN} record(s) under them` : ''} — rolled back…`);
    else log('⬆', `Inserting ${a.groupB.length} ${obj} under existing ${pObj} (matched by ${pMatch})${_bRideN ? ` + ${_bRideN} record(s) under them` : ''}…`);
    try {
      const bProfile = JSON.parse(JSON.stringify(profile));
      delete bProfile.lastScan;
      if (PROBE) { bProfile.probe = true; if (_recProbeAll) bProfile.probeAll = true; }
      // 🔁 the same per-object duplicate-rule choice as the push leg (2026-11-15: this leg bypassed EVERY object)
      if (_dp && Array.isArray(_dp.objects)) bProfile.dupBypassObjects = _dp.objects;
      bProfile.tree = {
        objectType: obj,
        where: '',
        recordIds: a.groupB,
        children: sftkRecPruneTree(a.node.children, a.pathKey, _bRides, _opDecorate),   // phase 4: the levels below ride along
        fieldMappings: a.node.fieldMappings || {},
        lookupOverrides: _att.overrides,                 // 🔗 hand-picks + the scan's own parent pairing
        valueOverrides: a.node.valueOverrides || {},     // ✏ typed values
        lookupResolutions: {
          ...(a.node.lookupResolutions || {}),
          [a.node.field]: { strategy: 'match', matchObject: pObj, matchField: pMatch }
        }
      };
      sftkIdStampTree(bProfile.tree);   // 🪪 as in the root push
      const res = await sendBg({
        // verified-by: the engine's post-run re-read — summary[obj].verified = { checked, found } (background.js, campaign 3 phase 1)
        type: 'SF_EXECUTE_PROFILE_TRANSFER',
        profile: bProfile, runId, ...(PROBE ? {} : _undoWant()),
        srcOrgUrl: srcSess.orgUrl, srcSid: srcSess.sid,
        tgtOrgUrl: tgtSess.orgUrl, tgtSid: tgtSess.sid
      });
      if (!PROBE) _undoTake(res);
      legCheck(res);   // see the root push
      await noteIdentity(res);
      if (res && res.stopped) stoppedWhy = res.stopped;
      if (PROBE) probeStatuses.push(res.status || 'failed');
      if (PROBE && (res.errors || []).some(e => /🧪 dry run stopped:/.test(String(e)))) probeBroke = true;
      const s2 = res.summary?.[obj] || {};
      if (PROBE && sftkProbeCallBroke(res)) probeBroke = true;
      // Same upsert split as the root push — upsert-updates are not creates.
      if (s2.upsertCreated != null || s2.upsertUpdated != null) {
        bumpChild(obj, 'created', s2.upsertCreated || 0);
        bumpChild(obj, 'overwritten', s2.upsertUpdated || 0);
      } else {
        bumpChild(obj, 'created', s2.created || 0);
      }
      bumpChild(obj, 'failed',  s2.failed  || 0);
      takePii(obj, s2, false);
      noteRecs(obj, s2.upsertUpdated ? 'written' : 'created', s2.targetRecords, { srcOf: s2.idPairs }); noteRecs(obj, 'failed', s2.failedSourceIds, { side: 'src' }); noteWould(obj, s2);
      if (s2.targetRecords?.length) {
        childCounts[obj].targetRecords = (childCounts[obj].targetRecords || []).concat(s2.targetRecords);
        if (s2.viaBulk) childCounts[obj].viaBulk = true;
      }
      if (s2.failedSourceIds?.length) {
        childCounts[obj].failedSourceIds = (childCounts[obj].failedSourceIds || []).concat(s2.failedSourceIds);
      }
      if (PROBE) { const pl = probeNote(obj, s2, a.groupB.length); log(pl.icon, `🧪 ${pl.text} (under parents already in the target)`, pl.cls); }
      else { const unc2 = sftkRunUnconfirmedInfo(s2);
        unconfirmedN += unc2.n;
        log((s2.failed || unc2.n || s2.error) ? '⚠' : '✅', `${obj}: ${s2.created || 0} created under existing parents${s2.failed ? `, ${s2.failed} failed` : ''}${unc2.note}`, (s2.failed || unc2.n || s2.error) ? 'ds-prog-err' : ''); }
      // Phase 4: the levels that rode this call.
      const _seenBObj = new Set([obj]);
      for (const rp of Object.keys(_bRides)) {
        const rn = getNodeByPath(profile.tree, rp);
        const rObj = rn?.objectType || rn?.childSObject;
        if (!rObj || _seenBObj.has(rObj)) continue;
        _seenBObj.add(rObj);
        const rs = res.summary?.[rObj] || {};
        bumpChild(rObj, 'created', rs.created || 0);
        bumpChild(rObj, 'failed',  rs.failed  || 0);
        noteRecs(rObj, 'created', rs.targetRecords, { srcOf: rs.idPairs }); noteRecs(rObj, 'failed', rs.failedSourceIds, { side: 'src' }); noteWould(rObj, rs);
        if (rs.targetRecords?.length) childCounts[rObj].targetRecords = (childCounts[rObj].targetRecords || []).concat(rs.targetRecords);
        if (rs.viaBulk) childCounts[rObj].viaBulk = true;
        if (rs.failedSourceIds?.length) childCounts[rObj].failedSourceIds = (childCounts[rObj].failedSourceIds || []).concat(rs.failedSourceIds);
        if (PROBE) { const pl = probeNote(rObj, rs); log('  ' + pl.icon, `🧪 ${pl.text}`, pl.cls); }
        else { const rUnc = sftkRunUnconfirmedInfo(rs);
          unconfirmedN += rUnc.n;
          log('  ' + ((rs.failed || rUnc.n || rs.error) ? '⚠' : '✅'), `${rObj}: ${rs.created || 0} created under the new ${obj}${rs.failed ? `, ${rs.failed} failed` : ''}${rUnc.note}`, (rs.failed || rUnc.n || rs.error) ? 'ds-prog-err' : ''); }
      }
      (res.errors || []).forEach(e => allErrors.push(`insert ${obj}: ${e}`));
      await _recLogRefused(log, res.summary, PROBE, tgtSess);
      _recLogEngineLines(log, res.errors);
      if (typeof _recLogLookupDups === 'function') _recLogLookupDups(log, res.lookupDups);
    } catch (e) { probeBroke = PROBE; if (!(e && e.sftkBusy)) { allErrors.push(`Insert ${obj} failed: ${e?.message || e}`); log('❌', `${PROBE ? `The dry run of ${obj} stopped` : `Insert ${obj} failed`}: ${e?.message || e}`, 'ds-prog-err'); } }
  }

  // 🧠 🪪 said once, after the inserts: how the next scan will recognise what was just written, and the offer to
  // keep that in the org itself (owner 2026-11-26: "remembering + offering to stamp using the external id field").
  if (!PROBE && _insertedObjs.size) {
    const idF = sftkIdFieldName();
    const noStamp = [..._insertedObjs].filter(o => !_stampedObjs.has(o));
    if (_pairsKept) log('🧠', `${fmtN(_pairsKept)} new record(s) remembered with the source record each one came from — the next scan recognises them whatever their values are. Kept with this deployment, on this computer.`);
    if (_stampedObjs.size) log('🪪', `${[..._stampedObjs].join(', ')}: each new record carries its source record's Id in ${idF}, so it is recognised from any computer.`);
    if (noStamp.length) log('🪪', `${noStamp.join(', ')}: ${orgLabel(profile.targetOrg)} has no ${idF} field there, so the pairing lives in this deployment's memory only. To keep it in the org: Identity… on the Deploy page — create the field, then Stamp.`);
  }

  // ── 3c. Relink — re-point existing children at the right parent ───────
  // Fresh target-parent resolution by key (so parents inserted seconds ago
  // count), then chunked PATCHes of the child's link field. Rows whose
  // parent still isn't in the target are SKIPPED — never nulled.
  for (const a of (PROBE ? [] : childActs)) {
    if (!a.sel.relink.size) continue;
    if (busyLine) break;   // see legCheck: nothing more of this run starts
    const obj       = a.node.objectType || a.node.childSObject;
    if (halted(`the relink of ${fmtN(a.sel.relink.size)} ${obj}`)) continue;
    const linkField = a.node.field;
    // R2 — master-detail links that aren't reparentable can't be PATCHed:
    // Salesforce rejects the update. Skip defensively with a warning (the UI
    // disables these toggles, but stale in-session selections could linger).
    if (a.cs?.linkMasterDetail && a.cs?.linkUpdateable === false) {
      const m = `⚠ relink ${obj}: skipped — ${linkField} is a master-detail relationship that isn't reparentable (Salesforce blocks changing it after insert). To move such a record, allow reparenting on that field in Setup of the target, or delete the record there and insert it again under the right parent`;
      allErrors.push(m); log('⚠', m, 'ds-prog-warn');
      continue;
    }
    const fmLink    = a.node.fieldMappings ? a.node.fieldMappings[linkField] : undefined;
    if (fmLink === null) {
      allErrors.push(`relink ${obj}: the link field ${linkField} is excluded by the field mapping — nothing to patch`);
      continue;
    }
    const tgtLinkField = fmLink || linkField;
    const rows = (a.cs.linkMismatch || []).filter(r => a.sel.relink.has(r.targetId));
    if (!rows.length) continue;
    // R5 — resolve parents against the node's ACTUAL parent object/scan: the
    // root for direct children (identical to v1), the parent child node for
    // grandchildren.
    const relParentObj  = a.parentObj || objType;
    const relParentScan = a.parentScan || rootScan;
    log('⇄', `Relinking ${rows.length} ${obj} in target…`);
    try {
      // M3a — parent resolution honors the parent scan's STORED matching
      // config (scan.matching), so relink resolves parents with EXACTLY the
      // keys the scan matched on. Composite/normalized configs: query
      // candidates by the FIRST target component IN (raw first-component
      // values), then client-filter by FULL sftkMatchKey equality — SOQL
      // text '=' is case-insensitive, JS is not, so normalization has to be
      // applied in the client-side comparison, never trusted to the query.
      // Legacy scans without .matching resolve through the same builder with
      // the single stored matchField (byte-identical to the old behavior
      // when no normalization is configured).
      const pm = relParentScan.matching || null;
      const pmSrcFields = (pm?.fields || []).length ? pm.fields : [relParentScan.matchField || 'Name'];
      const pmTgtFields = (pm?.tgtFields || []).length ? pm.tgtFields
        : [relParentScan.matchFieldTgt || relParentScan.matchField || 'Name'];
      const pmNorm   = pm?.normalize || {};
      const pmTiered = pm?.tiered === true && pmSrcFields.length > 1;   // most specific first (2026-10-23)
      const tgtMatch = pmTgtFields[0];

      // PII fail-closed: relink embeds RAW source parent-key values in a
      // target-org SOQL IN-list (visible in that org's API/event logs). When
      // any match component is under the profile's PII policy, skip this
      // object's relink and say so — the deployment engine's masked anchor
      // bridge is the supported path for masked seeds.
      const piiPol = profile?.piiPolicy || {};
      const piiCoveredAnchor = pmSrcFields.find(f => Object.keys(piiPol).some(k =>
        piiPol[k] && k.toLowerCase() === `${String(relParentObj)}.${String(f)}`.toLowerCase()));
      if (piiCoveredAnchor) {
        const mW = `🔒 relink ${obj}: parent matching uses ${relParentObj}.${piiCoveredAnchor}, which is under the PII policy — skipped so raw values never reach the target org. Match ${relParentObj} by a field the PII policy leaves alone (✏ Edit → Records → Matching), then run again`;
        allErrors.push(mW); log('🔒', mW, 'ds-prog-warn');
        continue;
      }

      // Full source-side parent key per child row. linkMismatch rows carry
      // only the FIRST component (parentKeySrc), so for composite configs
      // every component is re-read via the link's dot-path. Any failure
      // degrades to first-component matching with a warning.
      const srcKeyByChild = new Map();   // child sourceId → full parent key
      let fullKeys = false;
      try {
        const cd = await describe(obj, srcSess.orgUrl, srcSess.sid);
        const lf = (cd?.fields || []).find(f => f.name === linkField);
        if (lf?.relationshipName) {
          const rel  = lf.relationshipName;
          const cIds = rows.map(r => r.sourceId).filter(Boolean);
          for (let ci = 0; ci < cIds.length; ci += 200) {
            const idLit = cIds.slice(ci, ci + 200).map(id => soqlStrLit(id)).join(',');
            const q0 = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: srcSess.orgUrl, sid: srcSess.sid, tooling: false,
              query: `SELECT Id, ${pmSrcFields.map(f => `${rel}.${f}`).join(', ')} FROM ${obj} WHERE Id IN (${idLit})` });
            if (q0?.error) throw new Error(q0.error);
            for (const rec of (q0.records || [])) {
              srcKeyByChild.set(rec.Id, rec[rel]
                ? sftkMatchKey(rec[rel], { fields: pmSrcFields, normalize: pmNorm, requireAll: pm?.requireAll === true }) : '');
            }
          }
          fullKeys = true;
        }
      } catch (e0) {
        window.SFToolkitDebug?.log('scan', 'warn',
          `relink ${obj}: couldn't rebuild full parent keys from the source — falling back to first-component matching`,
          e0?.message || String(e0));
      }
      if (!fullKeys && pmSrcFields.length > 1) {
        const mW = `⚠ relink ${obj}: parent matching is a composite key but only its first component (${pmSrcFields[0]}) could be read — matching by that component alone. Check the relinked records in the target; where one sits under the wrong parent, set its parent there by hand`;
        allErrors.push(mW); log('⚠', mW, 'ds-prog-warn');
      }

      // Candidate fetch by FIRST component; candidates indexed by the SAME
      // key form the source side uses (full when available, else component 1).
      const keys = [...new Set(rows.map(r => r.parentKeySrc).filter(Boolean))];
      const parentByKey = new Map();     // normalized key → target parent Id
      const parentByAnchor = new Map();  // tiered: anchor → [{ parts, id }] — the best agreeing candidate wins, never a tie
      for (let ci = 0; ci < keys.length; ci += 100) {
        const lit = keys.slice(ci, ci + 100).map(v => soqlStrLit(v)).join(',');
        const q = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false,
          query: `SELECT Id, ${pmTgtFields.join(', ')} FROM ${relParentObj} WHERE ${tgtMatch} IN (${lit})` });
        if (q?.error) throw new Error(q.error);
        for (const rec of (q.records || [])) {
          if (pmTiered && fullKeys) {
            const parts = sftkMatchParts(rec, { fields: pmTgtFields, normalize: pmNorm });
            if (parts[0] === '') continue;
            if (!parentByAnchor.has(parts[0])) parentByAnchor.set(parts[0], []);
            parentByAnchor.get(parts[0]).push({ parts, id: rec.Id });
            continue;
          }
          const kk = fullKeys
            ? sftkMatchKey(rec, { fields: pmTgtFields, normalize: pmNorm, requireAll: pm?.requireAll === true })
            : sftkMatchKey(rec, { fields: [tgtMatch], normalize: pmNorm });
          if (kk && !parentByKey.has(kk)) parentByKey.set(kk, rec.Id);
        }
      }
      const updates = [];
      let skippedNoParent = 0;
      for (const r of rows) {
        const wantKey = fullKeys
          ? (srcKeyByChild.get(r.sourceId) || '')
          : (r.parentKeySrc ? sftkNormalizeValue(r.parentKeySrc, pmNorm) : '');
        let pid = null;
        if (pmTiered && fullKeys) {
          const want = wantKey.split(String.fromCharCode(1));
          const cands = parentByAnchor.get(want[0]) || [];
          const at = sftkTieredPick(want, cands.map(x => x.parts));
          pid = at >= 0 ? cands[at].id : null;
        } else pid = wantKey ? parentByKey.get(wantKey) : null;
        if (!pid) { skippedNoParent++; continue; }
        updates.push({ attributes: { type: obj }, Id: r.targetId, [tgtLinkField]: pid });
      }
      let ok = 0, fail = 0;
      for (let ci = 0; ci < updates.length; ci += 200) {
        const slice = updates.slice(ci, ci + 200);
        try {
          // The one write discipline (sftk-write.js): Collections' per-record
          // success used to BE "relinked" — one re-read of exactly this
          // slice's Ids, comparing the link field to the parent it was meant
          // to point at, closes the same gap a PATCH accepted-but-unchanged
          // taught elsewhere.
          // confirmed-by: runReconcile's Proceed/production sftkConfirmDestructive above.
          // history-by: the deployment's own History entry (rollback in studio-undo.js)
          const dw = await sftkWriteVerified({
            describe: `relink ${obj}`,
            write: () => sendBg({ ..._dupFields, type: 'SF_COLLECTIONS_UPDATE', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, records: slice }),
            verify: async (res) => {
              const okIds = (Array.isArray(res) ? res : []).filter(rr => rr.success).map(rr => rr.id);
              if (!okIds.length) return { ok: true, detail: [] };
              const wantById = new Map(slice.map(u => [u.Id, u[tgtLinkField]]));
              const vq = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true,
                query: `SELECT Id, ${tgtLinkField} FROM ${obj} WHERE Id IN (${okIds.map(id => soqlStrLit(id)).join(',')})` });
              if (vq?.error) return { ok: false, text: `relink ${obj}: accepted by Salesforce, but the org could not be re-read to confirm it (${vq.error})` };
              const stale = (vq.records || []).filter(r => String(r[tgtLinkField] || '') !== String(wantById.get(r.Id) || ''));
              return stale.length
                ? { ok: false, detail: stale.map(r => r.Id), text: `relink ${obj}: accepted by Salesforce, but ${stale.length} record(s) still point at the old parent` }
                : { ok: true, detail: [] };
            },
          });
          if (!dw.accepted) { fail += slice.length; allErrors.push(`relink ${obj}: ${dw.raw?.error || dw.text}`); continue; }
          if (!dw.ok && !(Array.isArray(dw.detail) && dw.detail.length)) { allErrors.push(`relink ${obj}: ${dw.text}. Scan again to see where these records point.`); log('⚠', `relink ${obj}: ${dw.text}`, 'ds-prog-warn'); }
          const res = dw.raw || [];
          const staleSet = new Set(Array.isArray(dw.detail) ? dw.detail : []);
          (Array.isArray(res) ? res : []).forEach(rr => {
            if (rr.success && !staleSet.has(rr.id)) ok++;
            else if (rr.success) { fail++; allErrors.push(`relink ${obj}: accepted by Salesforce, but the org still shows the old parent for ${rr.id}`); }
            else { fail++; allErrors.push(`relink ${obj}: ${(rr.errors || []).map(x => x.message).join('; ')}`); }
          });
        } catch (e2) {
          fail += Math.min(200, updates.length - ci);
          allErrors.push(`relink ${obj}: ${e2?.message || e2}`);
        }
      }
      bumpChild(obj, 'relinked', ok);
      bumpChild(obj, 'relinkFailed', fail);
      if (skippedNoParent) allErrors.push(`relink ${obj}: ${skippedNoParent} skipped — their parent isn't in the target yet (insert it first)`);
      log(fail ? '⚠' : '✅', `Relinked ${ok} ${obj}${fail ? `, ${fail} failed` : ''}${skippedNoParent ? `, ${skippedNoParent} skipped (no parent in target)` : ''}`, fail ? 'ds-prog-err' : '');
    } catch (e) { allErrors.push(`Relink ${obj} failed: ${e?.message || e}`); log('❌', `Relink ${obj} failed: ${e?.message || e}`, 'ds-prog-err'); }
  }

  // The child-rooted clone reconcileOverwrite reads (it takes profile.tree as its node) — ONE builder for the real
  // step 3d and for the dry run, so the dry run sends exactly what the real run would.
  const childOvwProfile = (a, obj) => {
    const cProfile = JSON.parse(JSON.stringify(profile));
    delete cProfile.lastScan;
    cProfile.tree = {
      objectType: obj,
      where: '',
      children: [],
      fieldMappings: a.node.fieldMappings || {},
      lookupResolutions: a.node.lookupResolutions || {},
      lookupOverrides: a.node.lookupOverrides || {},    // 🔗 hand-picks made on child rows
      valueOverrides: a.node.valueOverrides || {}      // ✏ typed values
    };
    return cProfile;
  };
  // ── 🧪 Updates in a dry run (owner 2026-11-26) — the same payloads the real run's steps 3d and 4 write, sent in
  // a transaction Salesforce rolls back (reconcileOverwrite's probe). One transaction per object, after the inserts.
  if (PROBE && !busyLine) {
    const jobs = [];
    if (ovwIds.length) jobs.push({ obj: objType, ids: ovwIds, rows: _driftRows, prof: profile });
    for (const a of childActs) {
      if (!a.ovwIds.length) continue;
      const obj = a.node.objectType || a.node.childSObject;
      jobs.push({ obj, ids: a.ovwIds, rows: a.cs.changed || [], prof: childOvwProfile(a, obj) });
    }
    for (const j of jobs) {
      const u = probeUpd[j.obj] = probeUpd[j.obj] || { probed: 0, wouldWrite: 0, refused: 0, unchecked: 0, sampledOf: 0 };
      if (probeBroke || stoppedWhy) { u.unchecked += Math.min(j.ids.length, sftkProbeUpdMax()); if (j.ids.length > sftkProbeUpdMax()) u.sampledOf += j.ids.length; continue; }
      log('🧪', `Checking ${j.ids.length} update(s) of ${j.obj} against ${orgLabel(profile.targetOrg)} — ${j.ids.length > 200 ? 'transactions Salesforce rolls back, 200 records in each' : 'one transaction Salesforce rolls back'}…`);
      try {
        const r = await reconcileOverwrite(j.prof, j.obj, j.ids, j.rows, srcSess, tgtSess, _dupFields, { probe: true });
        const total = r.probe ? r.total : j.ids.length;
        if (total > sftkProbeUpdMax()) u.sampledOf += total;
        if (!r.probe || r.broke) {
          u.unchecked += Math.max(0, Math.min(total, sftkProbeUpdMax()) - (r.probe ? r.checked : 0)); probeBroke = true; probeStatuses.push('failed');
        } else probeStatuses.push(r.failed ? 'partial' : 'success');
        if (r.probe) { u.probed += r.checked; u.wouldWrite += r.ok; u.refused += r.failed; noteRecs(j.obj, 'updated', r.okRecords); noteRecs(j.obj, 'failed', r.failedRecords); }
        const clean = !!(r.probe && !r.broke && !r.failed);
        const line = `${j.obj} updates: ${r.probe ? `${r.ok} of ${r.checked} would be written${r.failed ? `, ${r.failed} refused` : ''}` : 'not checked'}${total > sftkProbeUpdMax() ? ` — a sample: the first ${sftkProbeUpdMax()} of ${total}` : ''}`;
        log(clean ? '✅' : '⚠', `🧪 ${line}`, clean ? '' : (r.failed ? 'ds-prog-err' : 'ds-prog-warn'));
        if (r.probe && r.failedRecords.length) await _recLogRefused(log, { [j.obj]: { failedSourceIds: r.failedRecords } }, true, tgtSess, 'Update');
        (r.errors || []).forEach(e2 => allErrors.push(`update ${j.obj}: ${e2}`));
        _recLogEngineLines(log, r.errors);
        if (typeof _recLogLookupDups === 'function') _recLogLookupDups(log, r.lookupDups);
      } catch (e) {
        probeBroke = true; probeStatuses.push('failed'); u.unchecked += Math.min(j.ids.length, sftkProbeUpdMax());
        allErrors.push(`The dry run of the ${j.obj} updates stopped: ${e?.message || e}`); log('❌', `The dry run of the ${j.obj} updates stopped: ${e?.message || e}`, 'ds-prog-err');
      }
    }
  }

  // ── 3d. Child overwrites (R4) — update drifted child records in target,
  // scoped to the CHILD node's fieldMappings. Reuses reconcileOverwrite with
  // a child-rooted profile clone (it reads profile.tree as its node), driven
  // by the child scan's drift bucket. Failures degrade to a warning; the
  // rest of the run continues.
  for (const a of (PROBE ? [] : childActs)) {
    if (!a.ovwIds.length) continue;
    if (busyLine) break;   // see legCheck
    const obj = a.node.objectType || a.node.childSObject;
    if (halted(`the update of ${fmtN(a.ovwIds.length)} drifted ${obj} in the target`)) continue;
    log('✏', `Updating ${a.ovwIds.length} drifted ${obj} in target…`);
    try {
      const result = await reconcileOverwrite(childOvwProfile(a, obj), obj, a.ovwIds, a.cs.changed || [], srcSess, tgtSess, _dupFields);
      bumpChild(obj, 'overwritten',     result.ok     || 0);
      bumpChild(obj, 'overwriteFailed', result.failed || 0);
      noteRecs(obj, 'updated', result.updatedRecords, { srcOf: result.srcByTgt }); noteRecs(obj, 'failed', result.failedRecords, { srcOf: result.srcByTgt });
      log(result.failed ? '⚠' : '✅', `${obj}: updated ${result.ok || 0}${result.failed ? `, ${result.failed} failed` : ''}`, result.failed ? 'ds-prog-err' : '');
      (result.errors || []).forEach(e2 => allErrors.push(`update ${obj}: ${e2}`));
      _recLogEngineLines(log, result.errors);
      if (typeof _recLogLookupDups === 'function') _recLogLookupDups(log, result.lookupDups);
    } catch (e) { bumpChild(obj, 'overwriteFailed', a.ovwIds.length); allErrors.push(`Update ${obj} failed: ${e?.message || e}`); log('❌', `Update ${obj} failed: ${e?.message || e}`, 'ds-prog-err'); }
  }

  // ── 4. Overwrite drift (update target with source values) ────────────
  stepOvw: if (!PROBE && ovwIds.length) {
    if (!busyLine && halted(`the update of ${fmtN(ovwIds.length)} drifted ${objType} in the target`)) break stepOvw;   // busyLine: another tab's run is on — this step does not start (see legCheck)
    if (!busyLine) log('✏', `Updating ${ovwIds.length} drifted record(s) in target…`);
    if (!busyLine) try {
      const result = await reconcileOverwrite(profile, objType, ovwIds, _driftRows, srcSess, tgtSess, _dupFields);
      counts.updated += (result.ok || 0); counts.updatedFailed += (result.failed || 0);
      for (const x of (result.updatedRecords || [])) rootTargets.push(x);
      for (const x of (result.failedRecords || [])) rootFailedUpdates.push(x);
      noteRecs(objType, 'updated', result.updatedRecords, { srcOf: result.srcByTgt }); noteRecs(objType, 'failed', result.failedRecords, { srcOf: result.srcByTgt });
      log(result.failed ? '⚠' : '✅', `Updated ${result.ok}${result.failed ? `, ${result.failed} failed` : ''}`, result.failed ? 'ds-prog-err' : '');
      (result.errors || []).forEach(e => allErrors.push(`update: ${e}`));
      _recLogEngineLines(log, result.errors);
      if (typeof _recLogLookupDups === 'function') _recLogLookupDups(log, result.lookupDups);
    } catch (e) { allErrors.push(`Overwrite failed: ${e?.message || e}`); log('❌', `Overwrite failed: ${e?.message || e}`, 'ds-prog-err'); }
  }

  // ── 4b. Reverse drift (update SOURCE with target values, 3B v2) ───────
  // Same engine as step 4 with everything mirrored: profile clone gets
  // inverted fieldMappings + swapped orgs, the drift bucket swaps
  // sourceId/targetId per row, and the sessions swap roles — so
  // reconcileOverwrite "reads from source, patches target" becomes
  // "reads from target, patches source" without touching its internals.
  stepSrc: if (!PROBE && updSrcIds.length) {
    if (!busyLine && halted(`the update of ${fmtN(updSrcIds.length)} drifted ${objType} in the source`)) break stepSrc;   // busyLine: another tab's run is on — this step does not start (see legCheck)
    if (!busyLine) log('←', `Updating ${updSrcIds.length} drifted record(s) in source with target values…`);
    if (!busyLine) try {
      const invProfile = JSON.parse(JSON.stringify(profile));
      const fm = invProfile.tree?.fieldMappings || {};
      const invFm = {};
      for (const [s, t] of Object.entries(fm)) {
        if (t === null) invFm[s] = null;       // keep exclusions on inversion
        else if (t) invFm[t] = s;
      }
      // The target's value of a field under the PII policy is a fake this tool wrote: it is never copied back over
      // the source's real one (review 2026-11-13). Those fields are left out of this step, and the policy with them.
      const kept = sftkRecSrcUpdatePiiGuard(invFm, fm, profile.piiPolicy, objType);
      delete invProfile.piiPolicy;
      if (kept.length) log('🎭', `${kept.length} field(s) under the PII policy are not written back to the source — the target holds their blended values: ${kept.join(', ')}`, 'ds-prog-warn');
      invProfile.tree.fieldMappings = invFm;
      invProfile.sourceOrg = profile.targetOrg;
      invProfile.targetOrg = profile.sourceOrg;
      // 2026-11-15: this copy writes INTO the source org; the fallback user is a User Id of the target.
      if (typeof sftkOwnerFallbackForTarget === 'function') sftkOwnerFallbackForTarget(invProfile, profile.targetOrg);
      const sel = new Set(updSrcIds);
      const swappedBucket = (buckets.drift || [])
        .filter(r => sel.has(r.sourceId))
        .map(r => ({ matchKey: r.matchKey, sourceId: r.targetId, targetId: r.sourceId }));
      const readIds = swappedBucket.map(r => r.sourceId);   // = original targetIds
      const result = await reconcileOverwrite(invProfile, objType, readIds, swappedBucket, tgtSess, srcSess);
      counts.updatedSource += (result.ok || 0); counts.updatedSourceFailed += (result.failed || 0);
      log(result.failed ? '⚠' : '✅', `Updated ${result.ok} in source${result.failed ? `, ${result.failed} failed` : ''}`, result.failed ? 'ds-prog-err' : '');
      (result.errors || []).forEach(e => allErrors.push(`update-source: ${e}`));
      _recLogEngineLines(log, result.errors);
      if (typeof _recLogLookupDups === 'function') _recLogLookupDups(log, result.lookupDups);
    } catch (e) { allErrors.push(`Source update failed: ${e?.message || e}`); log('❌', `Source update failed: ${e?.message || e}`, 'ds-prog-err'); }
  }

  // 🔗 Lookups still waiting at the end of the run: every step that wrote into
  // the target shared one ledger, so what is left points at records nothing
  // in this run created. Said once, with the fix. (The ← pull step writes into
  // the SOURCE and never shares the ledger.)
  try {
    const closed = await sendBg({ type: 'SF_RUN_LEDGER_CLOSE', runId });
    for (const u of ((closed && closed.unresolved) || [])) {
      if (closed.stopped) {
        const w = `ℹ ${u.objType}: ${u.n} lookup value(s) wait (${u.field}) — the ${u.refObj} record they point at was not reached before the run stopped. ▶ Continue connects them once it has written those records.`;
        allErrors.push(w); log('ℹ', w.slice(2)); continue;
      }
      const line = `⚠ ${u.objType}: ${u.n} lookup value(s) left empty (${u.field}) — the ${u.refObj} record they point at is neither in the target nor created by this run. Deploy it first, or widen this deployment to include it.`;
      allErrors.push(line); log('⚠', line, 'ds-prog-warn');
    }
  } catch (_) { /* advisory */ }

  // ▶ The writes are over: paused flows go back on NOW — not after the History
  // save and the post-run refresh (live 2026-09-29: they stayed off seconds
  // longer than the writes). The caller's finally is the safety net.
  if ((_fp || _vp) && opts && typeof opts.afterWrites === 'function') {
    try { await opts.afterWrites(log); } catch (e) { log('⚠', `Switching the paused automation back on failed here — tried again when the run ends: ${e?.message || e}`, 'ds-prog-warn'); }
  }

  // ⏳ BUSY (2026-11-15, second review): an engine leg was refused because another tab's run is on — the engine
  // wrote nothing for it and every later step above was skipped. A run that had done nothing before that leg never
  // started: no History entry, no restore point (its window would lie inside the OTHER run), no roll-back offer —
  // the same ending as the Transfer and Sequence pages (sftkRunRefusedBusy). A run whose earlier steps (delete,
  // pull) already wrote keeps its entry, with the refused step named as not started.
  if (busyLine) {
    if (!sftkRecRunTouched(counts, childCounts, allErrors, sftkRunLineIsError)) {
      closeRunView();
      await sftkRunRefusedBusy({ busy: true, error: busyLine }, { log, toast: showToast,
        dropRestorePoint: () => (PROBE ? null : sftkUndoStoreDelete(runId)) });
      if (sftkRunLedgerDrop(_history, runId)) { try { await storageSaveHistory(); } catch (_) { /* nothing to keep */ } }   // the run never started: no entry
      window._sftkRunFieldChanges = [];
      window._sftkRunActive = false;
      eid('dsRunPauseBar')?.remove();
      try { recPort?.disconnect(); } catch (_) {}
      _recRunBtnsLock(false);
      return;
    }
    const notStarted = `Not started — the remaining steps of this run were skipped: ${busyLine}`;
    allErrors.push(notStarted); log('⏳', notStarted, 'ds-prog-warn');
  }

  // Will History show ▶ Continue for this run? (studio-history.js: run.selected && the deployment is a saved one.)
  // Counts-only mode strips `selected` before the entry is stored (_historyStripCountsOnly), and an Org Compare
  // deployment is not in _profiles — both end lines below say so rather than promise the button (2026-11-15 round 2).
  const _canContinue = sftkRecCanContinue(profile, _profiles, typeof _settings !== 'undefined' ? _settings : null);
  // a stopped run names the steps it never started (close-out review 2026-11-15); an ℹ line is a note, not an error
  if (notStarted.length && !PROBE) {   // a stopped dry run says its own "not checked" per object
    const nsLine = sftkRecNotStartedLine(stoppedWhy, notStarted, _canContinue);
    allErrors.push(`ℹ ${nsLine}`); log('⏸', nsLine, 'ds-prog-warn');
  }

  // ── 5. Save to History so the run is visible later ───────────────────
  // a child node of the root's own object (Account under Account): its numbers are part of the object's one row (hunt 2026-12-19)
  const _own = { created: 0, failed: 0, connected: 0, connectFailed: 0, relinked: 0, relinkFailed: 0, targetRecords: [], failedSourceIds: [], ...(childCounts[objType] || {}) };
  const childOk   = Object.values(childCounts).reduce((s, c) => s + c.created + c.relinked + (c.overwritten || 0) + (c.deleted || 0), 0);
  const childFail = Object.values(childCounts).reduce((s, c) => s + c.failed + c.connectFailed + c.relinkFailed + (c.overwriteFailed || 0) + (c.deleteFailed || 0), 0);
  const totalOk   = counts.inserted + counts.updated + counts.deleted + counts.pulled + counts.updatedSource + childOk;
  const totalFail = counts.insertedFailed + counts.updatedFailed + counts.deletedFailed + counts.pulledFailed + counts.updatedSourceFailed + childFail;
  // Fail counts alone lied (load test 2026-08-17): a child pass that DIED
  // wholesale (HTTP 431, zero rows attempted) contributes zero per-record
  // failures, and the card wore a green "success" over 1,850 unwritten
  // records. Any HARD error (the ℹ marker tags engine notes) blocks
  // 'success' — the failed rescue is real work not done.
  // 2026-09-22 (user's card: 2 updated, 0 failed, "partial"): ⚠ / 🔗 lines are
  // NOTES — a skipped field, a lookup resolved by name — and History already
  // reads them so through sftkFriendlyError. Status must use the same reading,
  // or a run that wrote every record wears "partial" over a note.
  const hardErrs = allErrors.filter(e => sftkRunLineIsError(e)).length;
  // 🧪 a dry run's verdict is the engine's: success only when every call said
  // every record would be written; a call that could not run is 'failed'.
  const probeTotals = Object.values(probeAgg).reduce((t, a) => ({ probed: t.probed + a.probed, would: t.would + a.wouldWrite, refused: t.refused + a.refused, cascade: t.cascade + a.cascade + (a.earlier || 0), earlier: t.earlier + (a.earlier || 0), unreached: t.unreached + a.unreached }), { probed: 0, would: 0, refused: 0, cascade: 0, earlier: 0, unreached: 0 });
  const status   = (totalFail === 0 && hardErrs === 0) ? 'success' : (totalOk > 0 ? 'partial' : 'failed');
  { const deepN = Object.values(probeAgg).reduce((t, a) => t + (Number(a.deep) || 0), 0); if (deepN) probeTotals.deep = deepN; }   // more than 5 object levels below the top: not checked, and said so
  // 2026-11-15: did the connection drop? A hard error line the friendly classifier reads as a network failure.
  const netStop = allErrors.some(e => sftkRunLineIsError(e) && typeof sftkIsNetworkError === 'function' && sftkIsNetworkError(e));
  // …and a dry run that stopped or broke before every selected record got its answer is never 'success'
  for (const u of Object.values(probeUpd)) { probeTotals.probed += u.probed + (u.unchecked || 0); probeTotals.would += u.wouldWrite; probeTotals.refused += u.refused; probeTotals.unreached += u.unchecked; }   // the updates count in the headline too
  const probeIncomplete = PROBE && (probeBroke || netStop || !!stoppedWhy || probeTotals.unreached > 0);
  // 2026-11-15: what a stopped dry run never built, per object — into the counts History keeps, the run cards,
  // the log and the headline (sftkProbeReach)
  const probeExpected = {};
  if (PROBE) {
    // each record once (sftkRecUniqueInserts): one ticked under two branches was expected twice and checked once,
    // and the page then said one record was "selected and not checked" (2026-12-20)
    for (const [o, n] of Object.entries(sftkRecUniqueInserts(objType, treePushIds, childActs).perObj)) probeExpected[o] = n;
    for (const st of bring.steps) probeExpected[st.refObj] = (probeExpected[st.refObj] || 0) + st.ids.length;   // the parents brought along
  }
  const probeReach = sftkProbeReach(probeAgg, probeExpected, probeIncomplete);
  probeTotals.unbuilt = probeReach.unbuiltTotal; probeTotals.selected = probeReach.selected;
  for (const l of probeReach.lines) {
    (probeAgg[l.obj] = probeAgg[l.obj] || { probed: 0, wouldWrite: 0, refused: 0, cascade: 0, unreached: 0, earlier: 0, sampledOf: 0 }).unbuilt = l.n;
    if (l.obj !== objType) bumpChild(l.obj, 'created', 0);   // the object has its chip in History even when none of it was built
    try { if (prog && typeof prog._sftkRunView === 'function') prog._sftkRunView({ phase: 'probeUnbuilt', obj: l.obj, n: l.n }); } catch (_) { /* the log is gone */ }
    log('⚠', `🧪 ${l.text}`, 'ds-prog-warn');   // the per-object line that adds up to the headline
  }
  const probeStatus = !probeStatuses.length ? 'success' : probeStatuses.every(x => x === 'success') ? 'success' : (probeTotals.would > 0 ? 'partial' : 'failed');
  const runStatus = PROBE
    ? (probeIncomplete && probeStatus === 'success' ? (probeTotals.would > 0 ? 'partial' : 'failed') : probeStatus)
    : status;
  // a real run the network stopped is marked so in History, which then offers ▶ Continue for it
  // 2026-11-15 (second review): only when an INSERT leg lost the connection — a pull or update step that lost it
  // while the run went on is named in the end line instead (sftkRecNetLegs); "stopped" was untrue for it.
  const netLegs = sftkRecNetLegs(allErrors, sftkRunLineIsError, e => typeof sftkIsNetworkError === 'function' && sftkIsNetworkError(e));
  const netStopRun = netStop && netLegs.stopped;
  if (!PROBE && !stoppedWhy && netStopRun && runStatus !== 'success') stoppedWhy = 'network';
  // ↩ end-of-run boundary from Salesforce's own clock (studio-undo.js) —
  // PER ORG: the target's last write says nothing about when the SOURCE was
  // written (pull / ← update is the run's last phase, into the other org).
  // the lists of what this run created go into the restore point of the objects too large to read whole; an object
  // no call created anything in still gets its (empty) list, so its image of the changed records stands
  if (_undoListObjs.length && typeof sftkUndoCreatedFinish === 'function') {
    const made = {}, sums = {};
    for (const o of _undoListObjs) { const g = _undoMade[o] || { ids: [], total: 0, unconfirmed: 0 }; made[o] = { ids: g.ids, total: g.total }; sums[o] = { unconfirmed: g.unconfirmed }; }
    await sftkUndoCreatedFinish(undoStub, { createdIds: made, summary: sums }, log);
  }
  const runEnd = PROBE ? {} : await sftkUndoRunEnd(tgtSess.orgUrl, tgtSess.sid, undoStub.objects);
  const runEndByOrg = { [tgtSess.orgUrl]: runEnd };
  if (!PROBE && undoLegs.length > 1) runEndByOrg[srcSess.orgUrl] = await sftkUndoRunEnd(srcSess.orgUrl, srcSess.sid, [objType]);
  sftkRunLedgerDrop(_history, runId);   // the entry written before the first write gives way to the full one
  _history.push({
    id:           runId,
    kind:         PROBE ? 'dryrun' : 'reconcile',
    ...(PROBE ? { dryRun: true, probe: { byObj: probeAgg, updates: probeUpd, ...probeTotals, skipped: probeSkipped, ...(probeLeftOut.length ? { leftOut: probeLeftOut } : {}) } } : {}),
    profileId:    profile.id,
    profileName:  profile.name,
    sourceOrg:    profile.sourceOrg,
    targetOrg:    profile.targetOrg,
    srcOrgUrl:    profile.sourceOrg,
    tgtOrgUrl:    profile.targetOrg,
    startedAt,
    completedAt:  new Date().toISOString(),
    // what was ticked, per tree path — ▶ Continue re-ticks what a paused or
    // interrupted run did not reach (the next scan says which those are)
    selected:     sftkRecRunSelected(treePushIds, childActs),
    ...(stoppedWhy ? { stopped: stoppedWhy } : {}),
    status: runStatus,
    ...(PROBE ? {} : { undo: { ...undoStub, ...runEnd, runEndByOrg } }),
    summary: {
      [objType]: {
        inserted: counts.inserted + _own.created, insertedFailed: counts.insertedFailed + _own.failed,
        updated:  counts.updated + (_own.overwritten || 0),  updatedFailed:  counts.updatedFailed + (_own.overwriteFailed || 0),
        deleted:  counts.deleted + (_own.deleted || 0),  deletedFailed:  counts.deletedFailed + (_own.deleteFailed || 0),
        ...(childCounts[objType] ? { connected: _own.connected, connectFailed: _own.connectFailed, relinked: _own.relinked, relinkFailed: _own.relinkFailed } : {}),
        pulled:   counts.pulled,   pulledFailed:   counts.pulledFailed,
        updatedSource: counts.updatedSource, updatedSourceFailed: counts.updatedSourceFailed,
        purged:   counts.purged,
        deleteMode: _recDeleteMode,
        ...(counts.viaBulk || _own.viaBulk ? { viaBulk: true } : {}),
        ...(rootUnconfirmed ? { unconfirmed: rootUnconfirmed, ...(rootWriteError ? { writeError: rootWriteError } : {}) } : {}),
        ...(rootTargets.length + _own.targetRecords.length ? { targetRecords: [...rootTargets, ..._own.targetRecords].slice(0, 200) } : {}),
        ...(rootPii || childPii[objType] || {}),
        ...(rootFailedInserts.length + _own.failedSourceIds.length ? { failedSourceIds: sftkCapFailedIds([...rootFailedInserts, ..._own.failedSourceIds]) } : {}),
        ...(rootFailedUpdates.length ? { failedRecords: rootFailedUpdates.slice(0, 200) } : {})
      },
      // Child objects — inserted/linked/relinked counts per relationship.
      ...Object.fromEntries(Object.entries(childCounts)
        .filter(([obj]) => obj !== objType)
        .map(([obj, c]) => [obj, {
          inserted: c.created, insertedFailed: c.failed,
          ...(c.viaBulk ? { viaBulk: true } : {}),
          connected: c.connected, connectFailed: c.connectFailed,
          relinked: c.relinked, relinkFailed: c.relinkFailed,
          // R4 — child drift overwrites + target-only deletes.
          overwritten: c.overwritten || 0, overwrittenFailed: c.overwriteFailed || 0,
          deleted: c.deleted || 0, deletedFailed: c.deleteFailed || 0,
          ...(childPii[obj] || {}),
          ...(c.targetRecords?.length ? { targetRecords: c.targetRecords.slice(0, 200) } : {}),
          ...(c.failedSourceIds?.length ? { failedSourceIds: sftkCapFailedIds(c.failedSourceIds) } : {})
        }]))
    },
    errors: allErrors.slice(0, 50)
  });
  // the inserts under existing parents a stopped run never started are ticked again by ▶ Continue too (close-out
  // review 2026-11-15) — merged here (sftkRecRunSelected above already holds every ticked insert; this keeps the never-started ones even if that rule changes)
  if (!PROBE) { const _he = _history[_history.length - 1]; _he.selected = sftkRecMergeSelected(_he.selected, skippedSel); }
  // the before/after of EVERY updated record of this run, under its own key (never loaded at boot)
  if (!PROBE) {
    const fc = window._sftkRunFieldChanges || [];
    window._sftkRunFieldChanges = [];
    if (fc.length && typeof sftkFcSave === 'function') {
      const saved = await sftkFcSave(runId, fc);
      const entry = _history[_history.length - 1];
      if (entry && entry.id === runId) { if (saved) entry.fieldChangesStored = fc.length; else entry.fieldChangesNotStored = fc.length; }
      // said at once, not only in a later export (owner 2026-11-13: "what will the user see if he had no storage?")
      if (!saved && !(typeof _settings !== 'undefined' && _settings && _settings.countsOnly)) log('⚠', `The before and after of ${fc.length.toLocaleString('en-US')} updated record(s) could not be saved in this browser (no storage left). The run itself is not affected and can still be rolled back; the History export will list the first 200 updated records per object only. Free space: History → 🧹 Clear cached org data, or a shorter "Keep N days".`, 'ds-prog-warn');
    }
  }
  // 🧪 → ▶ the run against the dry run of the same selection: kept on the entry, said in the log
  let dryCmp = null;
  if (!PROBE && _dryBefore) {
    try {
      const de = _history.find(e => e && e.id === _dryBefore), re = _history[_history.length - 1];
      if (de && re && re.id === runId && !stoppedWhy) {
        dryCmp = sftkDryVsReal(de, re); dryCmp.at = de.completedAt;
        if (dryCmp.rows.length) re.dryCompare = { dryRunId: _dryBefore, dryRunAt: de.completedAt, same: dryCmp.same, rows: dryCmp.rows };
      }
    } catch (_) { dryCmp = null; /* a comparison never fails a run */ }
  }
  await storageSaveHistory();
  if (dryCmp && dryCmp.rows.length) {
    // Owner 2026-12-02 "why do you update the dry run after the deployment", 2026-12-12 "it was the first one" (these
    // lines read as if the dry run was changed): the lines say whose result they are - this run's - and that the dry
    // run's own result stays as it was.
    const _dryAt = sftkDryWhen(dryCmp.at);
    log(dryCmp.same ? '✅' : '⚠', dryCmp.same
      ? `This run compared with the dry run${_dryAt} (the dry run's own result stays as it was): the two agree. This run did what the dry run of the same selection said it would.`
      : `This run compared with the dry run${_dryAt} (the dry run's own result stays as it was): the two differ. This run did not do what the dry run of the same selection said. A dry run cannot see a record that duplicates another record of the same run, a rule that depends on records written earlier in the run, or a change made in the target since. The lines below show where; press 🔄 Rescan to see what the target holds now.`, dryCmp.same ? '' : 'ds-prog-warn');
    for (const l of dryCmp.lines) log(l.ok ? '✓' : '✗', l.text, l.ok ? '' : 'ds-prog-warn');
  }

  if (PROBE) {
    const pt = probeTotals;
    // 2026-11-15: a dry run that stopped says so — in the log, at the top, in the toast and next to ▶ Deploy
    // the result as one table, the step-by-step log folded under it (owner 2026-11-23). The headline counts the
    // same records as the table: a stopped run named fewer "selected" than its own objects added up to
    const ptab = sftkProbeTable(probeAgg, probeExpected, probeUpd);
    const pv = sftkProbeVerdict(pt, { incomplete: probeIncomplete, net: netStop, selected: Math.max(ptab.total.inRun, new Set(treePushIds).size + sftkRecUniqueInserts(objType, treePushIds, childActs).childTotal + bringN) });   // each record once, as the table counts it (review 2026-12-21)
    const verdict = pv.verdict;
    closeRunView();
    log(runStatus === 'success' ? '✅' : runStatus === 'partial' ? '⚠' : '❌', `🧪 ${pv.head}: ${verdict}. Nothing was written${stoppedWhy ? ' — stopped before every object was checked' : ''}.${pv.why}`, runStatus === 'success' ? '' : 'ds-prog-err');
    _recRunVerdictTop(prog, runStatus, `🧪 ${pv.incomplete ? pv.head : 'Dry run'}: ${verdict}. Nothing was written.${pv.why}`,
      { table: ptab, notes: [...(probeLeftLine ? [probeLeftLine] : []), ...sftkProbeTableNotes(ptab, sftkProbeUpdMax(), probeSkipped)], fold: true, drawersHtml: _recRunDrawersHtml(sftkProbeDrawers(runRecs, ptab), profile.targetOrg, profile.sourceOrg) });
    window._sftkRunRecs = { map: runRecs, profile, srcOf: runSrcOf };
    window._sftkRunActive = false;
    eid('dsRunPauseBar')?.remove();
    showToast(`🧪 ${pv.incomplete ? pv.head : 'Dry run'}: ${verdict}`, runStatus === 'success' ? 'success' : runStatus === 'partial' ? 'warning' : 'error', 7000);
    // the action bar says it next to ▶ Deploy, for as long as the selection is the one checked
    window._sftkProbeLast = { id: runId, key: sftkProbeSelKey(profile.id, _recSel, _recChildSel) + (_pOff ? `|without:${[..._pOff].sort().join(',')}` : ''), cond: _runCond, status: runStatus, totals: pt, at: Date.now(), ...(pv.incomplete ? { incomplete: true } : {}), ...(netStop ? { net: true } : {}) };
    try { recPort?.disconnect(); } catch (_) {}
    // the selections stay — the point of a dry run is the ▶ Deploy that follows
    // the result comes into view by itself when it is not on the screen (owner 2026-12-04: "when dry run is finished,
    // scroll down to show the reasults automatically if needed" / "the table thing = reasults") — after the paint below
    setTimeout(_recShowResult, 80);
    renderReconcile();
    return;
  }
  // 2026-11-15: a run that did not finish (a dropped connection, a call that threw) never says "Transfer complete";
  // its last line and the top of the log say what was written and what History offers for it — as it really does:
  // ↩ Roll back from this entry's own restore-point state, ▶ Continue when History will show that button.
  closeRunView();
  const _endEntry = _history[_history.length - 1];
  const _undoSt = (_endEntry && _endEntry.id === runId && typeof sftkUndoCardState === 'function') ? sftkUndoCardState(_endEntry) : { show: false };
  const endLine = sftkRunEndLine({ status: runStatus, stoppedWhy, net: netStopRun && runStatus !== 'success', netLegs: netStopRun ? [] : netLegs.legs, ok: totalOk, fail: totalFail, unconfirmed: unconfirmedN,
    canUndo: !!(_undoSt.show && !_undoSt.disabled), canContinue: _canContinue });
  log(endLine.icon, endLine.text, endLine.cls);
  // 2026-12-03: the result is what the eye meets — a headline, one closed drawer per object with its records, the
  // lines of the run folded under it (see sftkRunDrawers)
  const _sumOf = o => (_endEntry && _endEntry.id === runId && _endEntry.summary && _endEntry.summary[o]) || null;
  const _drawers = sftkRunDrawers(runRecs, { [objType]: { created: counts.inserted + _own.created, updated: counts.updated + (_own.overwritten || 0), failed: (counts.insertedFailed || 0) + (counts.updatedFailed || 0) + _own.failed + (_own.overwriteFailed || 0), other: sftkRunOtherFailed(_sumOf(objType)) },
    ...Object.fromEntries(Object.entries(childCounts).filter(([o]) => o !== objType).map(([o, c]) => [o, { created: c.created, updated: c.overwritten, failed: (c.failed || 0) + (c.overwriteFailed || 0), other: sftkRunOtherFailed(_sumOf(o)) }])) });
  // 2026-12-11: and the table of the run, its notes as one line of facts, a way out on every reason (sftkRunResult)
  let _runRes = null;
  try {
    if (typeof sftkRunResult === 'function' && _endEntry && _endEntry.id === runId) {
      const _logLines = prog ? [...prog.querySelectorAll('.ds-prog-row')].filter(n => !n.classList.contains('ds-prog-note') && !n.classList.contains('ds-prog-block') && !n.classList.contains('ds-prog-card')).map(n => ({ text: n.textContent, cls: n.className })) : [];
      const _rr = sftkRunResult({ ..._endEntry, ...(stoppedWhy ? { stopped: stoppedWhy } : {}) }, [..._logLines, ...allErrors]);
      // the dry run of the same selection, side by side with this run, open, right under the result table (owner
      // 2026-12-18: "i want to be able to compare dry run to a real run easily"; until now a chip here, the table in History)
      const _cmpHtml = dryCmp && dryCmp.rows.length && typeof sftkHistDryCompareHtml === 'function'
        ? sftkHistDryCompareHtml({ dryCompare: { dryRunAt: dryCmp.at, same: dryCmp.same, rows: dryCmp.rows } }, true) : '';
      if (_cmpHtml) _rr.facts = (_rr.facts || []).filter(x => x.key !== 'dry');   // the table says it: no chip beside it
      _runRes = { tableHtml: _recRunResultHtml(_rr, 'table') + _cmpHtml, resultHtml: _recRunResultHtml(_rr, 'notes'), openSteps: !!_rr.openSteps };   // drawn here: a throw must not leave the run flagged active
    }
  } catch (_) { _runRes = null; /* the result is drawn without its table */ }
  window._sftkRunRecs = { map: runRecs, profile, srcOf: runSrcOf };
  _recRunVerdictTop(prog, runStatus, (runStatus === 'success' && !stoppedWhy) ? `✅ Deploy complete: ${Number(totalOk || 0).toLocaleString('en-US')} record(s) written.` : `${endLine.icon} ${endLine.text.replace(' — refreshing state…', '')}`,
    { real: true, fold: true, drawersHtml: _recRunDrawersHtml(_drawers, profile.targetOrg, profile.sourceOrg), tableHtml: _runRes ? _runRes.tableHtml : '', resultHtml: _runRes ? _runRes.resultHtml : '', openSteps: !!(_runRes && _runRes.openSteps) });
  window._sftkRunActive = false;
  eid('dsRunPauseBar')?.remove();
  // The run is in History from here on, and what follows still reads both orgs and then clears every selection. A
  // ↻ Retry pressed meanwhile must not tick before that (QA 2026-11-11) — the Deploy page waits for this flag.
  window._sftkRunTail = true;
  try {
  // Remember which child sections had scans BEFORE the root refresh wipes
  // lastScan.children — they get re-scanned right after so the accordion
  // reflects the new reality (and just-created orphans are visible).
  // Parents before grandchildren — a grandchild rescan requires its parent
  // child scan to exist and be stamped with the NEW root runAt (R5).
  const scannedChildKeys = Object.keys(profile.lastScan?.children || {})
    .sort((x, y) => x.split('.').length - y.split('.').length);
  // Refresh diff + snapshots so the columns reflect the new reality.
  await window.refreshProfileState(profile.id);
  // Keep the ephemeral Org Compare profile (not in _profiles) — refreshProfileDiff
  // already updated its lastScan in place. Only re-point at a saved profile.
  { const _fp = _profiles.find(x => x.id === profile.id); if (_fp) _reconcileProfile = _fp; }
  for (const k of scannedChildKeys) {
    log('🔎', `Re-scanning child section ${k}…`);
    const res2 = await scanReconcileChild(_reconcileProfile, k);
    if (res2?.error) log('⚠', `Child rescan: ${res2.error} — press 🔄 Rescan to read it again`, 'ds-prog-warn');
  }
  _recSel = { push: new Set(), overwrite: new Set(), updSrc: new Set(), del: new Set(), pull: new Set() };
  _recChildSel = {};
  const toastParts = [];
  if (counts.inserted)      toastParts.push(`${counts.inserted} inserted`);
  if (childOk) {
    const cIns = Object.values(childCounts).reduce((s, c) => s + c.created, 0);
    const cRel = Object.values(childCounts).reduce((s, c) => s + c.relinked, 0);
    const cOvw = Object.values(childCounts).reduce((s, c) => s + (c.overwritten || 0), 0);
    const cDel = Object.values(childCounts).reduce((s, c) => s + (c.deleted || 0), 0);
    if (cIns) toastParts.push(`${cIns} child record(s) inserted`);
    if (cRel) toastParts.push(`⇄ ${cRel} relinked`);
    if (cOvw) toastParts.push(`${cOvw} child record(s) updated`);
    if (cDel) toastParts.push(`${cDel} child record(s) deleted`);
  }
  if (counts.updated)       toastParts.push(`${counts.updated} updated`);
  if (counts.updatedSource) toastParts.push(`← ${counts.updatedSource} updated in source`);
  if (counts.pulled)        toastParts.push(`${counts.pulled} pulled`);
  if (counts.deleted)       toastParts.push(`${counts.deleted} deleted`);
  const toastMsg = `Transfer: ${toastParts.join(' · ') || 'no actions'}` +
    (totalFail ? ` · ${totalFail} failed` : '');
  // TOTAL failure must be unmissable — the user ran 401 doomed inserts and
  // walked away believing they succeeded (2026-08-09). toastParts only gets
  // entries for non-zero success counts, so empty + failures = nothing landed.
  if (!toastParts.length && totalFail) {
    showToast(`Nothing was written — all ${totalFail} action(s) failed. The run log above has the first error per record; fix the cause and run again.`, 'error', 9000);
  } else if (runStatus !== 'success' && (!stoppedWhy || stoppedWhy === 'network') && (netStopRun || !totalFail)) {
    // 2026-11-15: a call that threw fails no record, so this read "Transfer: no actions" in green
    showToast(endLine.text, runStatus === 'failed' ? 'error' : 'warning', 10000);
  } else {
    showToast(toastMsg, totalFail ? 'warning' : 'success', 4500);
  }
  try { recPort?.disconnect(); } catch (_) {}
  // Re-scan so the buckets reflect what ACTUALLY happened (user: records
  // "not deducted from the view" — the old render replayed the PRE-run
  // scan). This also makes the columns the RETRY QUEUE for leftovers:
  // whatever failed is still missing/drifted, stays listed, and re-seeds
  // selected — running again IS the retry.
  try {
    await window.refreshProfileState(profile.id);
    const _fp = _profiles.find(x => x.id === profile.id);
    if (_fp) _reconcileProfile = _fp;
    _recSel = { push: new Set(), overwrite: new Set(), updSrc: new Set(), del: new Set(), pull: new Set() };
    _recChildSel = {};
    // Ring tiles must reflect the run too (user 2026-08-10: after inserting
    // all the children, the ring still said stale until a manual scan).
    // Only when the ring's source IS the RUN's source — a tile scanned
    // from a different golden org must never be overwritten with this pair.
    // QA sweep 2026-08-10: a ⚖ ring clone's ring_* id isn't in _profiles,
    // so _fp is undefined there and this block no-op'd on the ring's own
    // repair path — resolve the REAL profile via the clone's _ringOf stamp;
    // the post-run rescan lives on _reconcileProfile in that case.
    try {
      const realP = (_fp && !_fp.ephemeral) ? _fp
        : (profile._ringOf ? _profiles.find(x => x.id === profile._ringOf.profileId && !x.ephemeral) : null);
      const fs = _fp ? _fp.lastScan : _reconcileProfile?.lastScan;
      const runSrc = profile.sourceOrg, runTgt = profile.targetOrg;
      const ringSrcOk = typeof _ring !== 'undefined' && _ring?.sourceUrl &&
        sftkOrgKey(_ring.sourceUrl) === sftkOrgKey(runSrc);
      if (realP && fs?.status === 'success' && ringSrcOk &&
          typeof _ringScanKey === 'function' && realP.ringScans) {
        const rk = _ringScanKey(runTgt, runSrc);
        if (realP.ringScans[rk]) {
          realP.ringScans[rk] = { runAt: fs.runAt,
            missing: (fs.missingInTarget || []).length,
            changed: (fs.changed || []).length,
            extra:   (fs.onlyInTarget || []).length, ambiguous: (fs.ambiguous || []).length,
            status:  'success',
            ...(fs.fileDrift && !fs.fileDrift.error && fs.fileDrift.records ? { fileMiss: fs.fileDrift.records } : {}),
            ...(fs.fileDrift?.error ? { fileErr: true } : {}) };
          // ⚖ clone whose ring flow IS the real profile's own pair → the
          // post-run scan is a native scan; deposit it (stripped, restamped
          // — same contract as _ringScanOne). The direct-_fp case already
          // holds this scan as its lastScan.
          if (realP !== _fp
              && sftkOrgKey(runSrc) === sftkOrgKey(realP.sourceOrg || '')
              && sftkOrgKey(runTgt) === sftkOrgKey(realP.targetOrg || '')) {
            const dep = { ...fs, sourceOrg: realP.sourceOrg, targetOrg: realP.targetOrg };
            delete dep.learnedPairs;
            realP.lastScan = dep;
          }
          await storageSaveProfiles();
        }
      }
    } catch (_) { /* tile refresh is best-effort */ }
  } catch (_) { /* stale view is still better than no view */ }
  } finally { window._sftkRunTail = false; }
  renderReconcile();
}

// Overwrite drifted target records with source values. Fetches the source
// records' mapped fields, builds PATCH payloads keyed by the TARGET Id, and
// sends via SF_COLLECTIONS_UPDATE. Honors fieldMappings (src→tgt rename) and
// skips system/non-writable fields. Returns { ok, failed, errors }.
// 🪪 Make a scan's fuzzy matches PERMANENT. identical+changed pairs are
// the one moment name-matching is verified by a human-visible scan — write
// each source Id into the target's identity field and those pairs never
// depend on fuzzy matching again (user 2026-08-29: "a more reliable way to
// match between records between environments").
// How to get SFTK_ID__c into an org — the Seeder's one-click deploy exists
// only in the dev build (studio-seed.js is held back from the store), so the
// store build must say the Setup path instead of pointing at a view that is
// not there (re-review 2026-09-12).
function sftkIdHowToCreate() {
  const here = 'use 🪪 Identity on this page (creates the field and your access in one click)';
  return (typeof window.renderSeed === 'function')
    ? `${here}, or create it from the Org Seeder's Match key picker (deploys the field + your access in one click)`
    : `${here}, or create ${sftkIdFieldName()} on the object in Setup — a Text(18) field marked External ID, visible to your profile`;
}

// ── 🪪 Identity for a WHOLE deployment tree ───────────────────────────────
// User 2026-09-21: "we should offer the field creation and do it ourselves for
// the selected trees". The recipe used to live only in the Org Seeder, which
// the store build does not ship. Same recipe, same gates, every object of the
// tree, shipped.

// Does each object of the tree have a VISIBLE identity field, per org, and
// can it take one? 'no' = missing or not visible to you (both read the same).
async function sftkIdStatusFor(p) {
  const all = _buildAllSessions();
  const srcSess = _resolveSession(p.sourceOrg, all), tgtSess = _resolveSession(p.targetOrg, all);
  const objects = [];
  (function walk(node, path, depth, parentObj) {
    if (!node) return;
    const obj = node.objectType || node.childSObject;
    if (obj) objects.push({ pathKey: path.join('.'), obj, depth, parentObj, src: 'unknown', tgt: 'unknown', customizable: null });
    (node.children || []).forEach((c, i) => walk(c, [...path, i], depth + 1, obj));
  })(p.tree, [], 0, null);
  const probe = async (sess, obj) => {
    if (!sess?.sid) return 'unknown';
    const q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true,
      query: `SELECT ${sftkIdFieldName()} FROM ${obj} LIMIT 1` });
    if (q && !q.error) return 'yes';
    return /INVALID_FIELD|No such column/i.test(String(q?.error || '')) ? 'no' : 'unknown';
  };
  const cache = new Map();
  for (const o of objects) {
    if (!cache.has(o.obj)) cache.set(o.obj, { src: await probe(srcSess, o.obj), tgt: await probe(tgtSess, o.obj) });
    Object.assign(o, cache.get(o.obj));
  }
  const names = [...new Set(objects.map(o => o.obj))];
  const anySess = tgtSess?.sid ? tgtSess : srcSess;
  if (anySess?.sid && names.length) {
    const lit = names.map(n => `'${String(n).replace(/'/g, '')}'`).join(',');
    const q = await sendBg({ type: 'SF_QUERY', tooling: true, orgUrl: anySess.orgUrl, sid: anySess.sid, _suppressError: true,
      query: `SELECT QualifiedApiName, IsCustomizable FROM EntityDefinition WHERE QualifiedApiName IN (${lit})` });
    if (q && !q.error) for (const r of (q.records || [])) for (const o of objects) if (o.obj === r.QualifiedApiName) o.customizable = r.IsCustomizable !== false;
  }
  return { srcOnline: !!srcSess?.sid, tgtOnline: !!tgtSess?.sid, objects };
}

// Create the identity field on `objects` in each of `orgUrls`: field + the
// SFTK_Identity permission set (a field deployed with no access is invisible
// even to an admin) + assign it to the running user. Production, or an org
// whose type cannot be confirmed, gets the typed confirmation BEFORE anything
// is built. The permission set is deployed with every object it ALREADY
// covers in that org, so granting access for one tree never narrows another.
async function sftkIdDeployTo(orgUrls, objects) {
  const out = { ok: 0, errors: [], perOrg: [] };
  const objs = [...new Set((objects || []).filter(Boolean))];
  const orgs = [...new Set((orgUrls || []).filter(Boolean))];
  if (!objs.length || !orgs.length) return out;

  // The one confirmation (sftk-confirm.js, campaign 3 phase 2): one combined
  // dialog naming every guarded org, replacing the per-org confirmTypedProd() loop.
  const guarded = [];
  for (const orgUrl of orgs) {
    const t = await ensureOrgType(orgUrl);
    if (t !== 'sandbox' && t !== 'dev') { guarded.push(orgUrl); }
  }
  if (guarded.length) {
    const gates = await Promise.all(guarded.map(u => sftkOrgWriteGate(u, _orgs)));
    const prodLabel = guarded.map((u, i) => gates[i].label || orgLabel(u)).join(', ');
    const ok = await sftkConfirmDestructive({
      title: `Create the ${sftkIdFieldName()} field on ${objs.length} object(s)`,
      icon: '🪪',
      items: [{ label: objs.join(', '), sub: `and assign the "${sftkIdPermSetName()}" permission set to you` }],
      revOverride: { html: '🔁 <strong>Reversible</strong> — the field and permission set can be removed again in Setup.', needsCheckbox: false },
      confirmLabel: 'Deploy',
      production: { label: prodLabel },
    });
    if (!ok) { out.errors.push('cancelled — nothing was deployed to any org'); return out; }
  }
  const enc = new TextEncoder();
  for (const orgUrl of orgs) {
    const label = orgLabel(orgUrl);
    const sess = await getOrgSession(orgUrl);
    if (!sess?.sid) { out.errors.push(`${label}: not open in a Chrome tab — open it in a tab and press again`); continue; }
    // what the permission set already grants here
    let covered = [];
    const fp = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true,
      query: `SELECT Field FROM FieldPermissions WHERE Parent.Name = '${sftkIdPermSetName()}'` });
    if (fp && !fp.error) covered = (fp.records || []).map(r => String(r.Field || '')).filter(f => f.endsWith('.' + sftkIdFieldName())).map(f => f.split('.')[0]);
    const { files, packageXml } = sftkIdPackageFiles(objs, '62.0');
    const psFile = { name: `permissionsets/${sftkIdPermSetName()}.permissionset`, text: sftkIdPermSetXml([...new Set([...covered, ...objs])]) };
    const zipBase64 = window.sftkBuildStoredZip([
      { name: 'package.xml', data: enc.encode(packageXml) },
      ...files.filter(f => !/^permissionsets\//.test(f.name)).map(f => ({ name: f.name, data: enc.encode(f.text) })),
      { name: psFile.name, data: enc.encode(psFile.text) },
    ]);
    // History (sftk-history.js): one journal per org — done here (outside
    // runReconcile) because it is an identity-stamp setup step, not a step
    // of a deployment run. The field deploy has no verified undo (see the
    // note below); the permission set assignment does, when this run
    // created it.
    const journal = sftkHistoryBegin({ tool: 'Transfer', title: `🪪 ${sftkIdFieldName()} + ${sftkIdPermSetName()} — ${label}`, orgUrl: sess.orgUrl });
    const undoSteps = [];
    let undoNote = `the ${sftkIdFieldName()} field can be removed again in Setup (Object Manager → the object → Fields & Relationships) — deleting a field here has no honest re-read: a successful removal makes the same probe query fail, indistinguishable from a broken one`;
    try {
      // The one write discipline (sftk-write.js): a deploy job's own "done"
      // used to BE the report — a re-read of the field's DEFINITION on each
      // object closes the same gap a PATCH accepted-but-unchanged taught
      // elsewhere. QA 2026-10-06 (live, both orgs): the re-read used to be a
      // data query of the new field, which this user cannot see until the
      // permission set below is assigned — so every successful deploy was
      // reported "accepted by Salesforce, but could not be re-read" while the
      // CLI showed the field in both orgs. The definition does not depend on
      // field-level security; visibility is probed after the assignment.
      // confirmed-by: sftkIdDeployTo's sftkConfirmDestructive above (before this loop).
      const dw = await sftkWriteVerified({
        describe: `${sftkIdFieldName()} in ${label}`,
        write: () => sendBg({ type: 'SF_METADATA_DEPLOY', orgUrl: sess.orgUrl, sid: sess.sid, zipBase64 }),
        journal,
        verify: async () => {
          const missing = [], unread = [];
          for (const o of objs) {
            const def = await sendBg({ type: 'SF_QUERY', orgUrl: sess.orgUrl, sid: sess.sid, tooling: true, _suppressError: true,
              query: sftkIdDefinitionQuery(o) });
            if (!def || def.error) unread.push(o);   // no answer is not "no such field" (hunt 2026-12-19)
            else if (!(def.records && def.records.length)) missing.push(o);
          }
          if (!missing.length && unread.length) return { ok: false, detail: 'unread', text: `${sftkIdFieldName()} in ${label}: created, but the definition on ${unread.join(', ')} could not be re-read — read the table again to confirm it` };
          return missing.length
            ? { ok: false, text: `${sftkIdFieldName()} in ${label}: accepted by Salesforce, but the org shows no such field on ${missing.join(', ')} on re-read` }
            : { ok: true };
        },
      });
      if (!dw.ok && dw.accepted && dw.detail === 'unread') out.errors.push(`${label}: ${dw.text}`);
      else if (!dw.ok) { out.errors.push(`${label}: deploy failed — ${dw.raw?.error || dw.text}`); out.perOrg.push({ orgUrl, ok: false }); undoNote = 'the field deploy did not verify — nothing to undo'; continue; }
      try {
        const ps = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
          query: `SELECT Id FROM PermissionSet WHERE Name = '${sftkIdPermSetName()}' LIMIT 1` });
        const psId = ps?.records?.[0]?.Id;
        const root = await sendBg({ type: 'SF_REST_GET', orgUrl: sess.orgUrl, sid: sess.sid, path: 'services/data/v62.0/' });
        const userId = sftkIdUserFromIdentity(root?.identity);
        if (!psId || !userId) throw new Error('could not resolve the permission set or your user');
        // confirmed-by: sftkIdDeployTo's sftkConfirmDestructive above (before this loop).
        const aw = await sftkWriteVerified({
          describe: `${sftkIdPermSetName()} assignment in ${label}`,
          write: async () => {
            const r = await sendBg({ type: 'SF_REST_POST', orgUrl: sess.orgUrl, sid: sess.sid,
              path: 'services/data/v62.0/sobjects/PermissionSetAssignment', body: { AssigneeId: userId, PermissionSetId: psId } });
            if (r?.error && !/DUPLICATE_VALUE|already assigned/i.test(String(r.error))) throw new Error(r.error);
            return { success: true, id: r?.id || null, alreadyAssigned: !!r?.error };
          },
          journal,
          noVerify: 'an insert returns the new row, and "already assigned" already means the grant exists',
        });
        if (!aw.accepted) throw new Error(aw.text);
        // now that the set is assigned, the field must be readable by this user
        const invisible = [];
        for (const o of objs) {
          const probe = await sendBg({ type: 'SF_QUERY', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false, _suppressError: true,
            query: `SELECT ${sftkIdFieldName()} FROM ${o} LIMIT 1` });
          if (probe?.error) invisible.push(o);
        }
        if (invisible.length) out.errors.push(`${label}: the field exists and the permission set is assigned, but a read of ${sftkIdFieldName()} on ${invisible.join(', ')} is still refused — field-level security can take a moment; read the table again, and check the SFTK Identity set in Setup if it stays.`);
        out.ok++; out.perOrg.push({ orgUrl, ok: true });
        // History: undo removes the assignment ONLY when THIS run created it.
        if (aw.raw && aw.raw.id && !aw.raw.alreadyAssigned) {
          undoSteps.push({
            describe: `${label}: remove the ${sftkIdPermSetName()} assignment this created`,
            // verified-by: sftkHistoryUndo runs this step through sftkWriteVerified with the re-read below
            msg: { type: 'SF_COLLECTIONS_DELETE', ids: [aw.raw.id] },
            verify: { query: `SELECT Id FROM PermissionSetAssignment WHERE Id = '${aw.raw.id}'`, tooling: false, count: 0,
              text: { ok: `${label}: the permission set assignment was removed — verified by re-reading the org`,
                      bad: `${label}: the removal was accepted, but the org still shows the assignment` } },
          });
        }
      } catch (e) {
        out.perOrg.push({ orgUrl, ok: false });
        out.errors.push(`${label}: the field was created but the permission set could not be assigned (${e?.message || e}) — assign "SFTK Identity" to yourself in Setup, or the field stays invisible`);
      }
    } finally {
      await sftkHistoryEnd(journal, { undo: undoSteps.length ? { steps: undoSteps, note: undoNote } : { none: undoNote } });
    }
  }
  _describeCache = {};   // a new field must be visible to the next describe
  return out;
}

// The dialog: every object of the tree × both orgs, what is there, what can
// be created, and — where the target has the field and pairs are matched —
// the stamp.
async function sftkOpenIdentityModal(p, scan) {
  const srcL = orgLabel(p.sourceOrg || ''), tgtL = orgLabel(p.targetOrg || '');
  showModal(`<div class="ds-modal-header">🪪 Identity — ${esc(p.name || '')}
      <button class="ds-btn ds-btn-xs ds-dc-modal-close" data-dsaction="closeModal" title="Close">✕</button></div>
    <div class="ds-modal-body ds-dc-modal-body"><div id="dsIdBody" style="padding:12px 0">⏳ checking each object in ${esc(srcL)} and ${esc(tgtL)} — one 1-row read per object per org…</div></div>`);
  const paint = async () => {
    const host = eid('dsIdBody'); if (!host) return;
    let st; try { st = await sftkIdStatusFor(p); } catch (e) { host.textContent = `Could not check: ${e?.message || e}`; return; }
    if (!eid('dsIdBody')) return;
    const pill = v => v === 'yes' ? '<span class="ds-psync ds-psync-ok">✓ has it</span>' : v === 'no' ? '<span class="ds-psync ds-psync-bad">✗ missing</span>' : '<span class="ds-lkp-hint">? not checked</span>';
    const scanOf = o => o.depth === 0 ? scan : ((scan?.children?.[o.pathKey]?.status === 'success' && scan.children[o.pathKey].rootRunAt === scan.runAt) ? scan.children[o.pathKey] : null);
    const canT = sftkIdCreatable(st.objects, 'tgt'), canS = sftkIdCreatable(st.objects, 'src');
    host.innerHTML = `
      <div class="ds-rec-card-line" style="margin-bottom:8px">The identity field <code>${esc(sftkIdFieldName())}</code> stores, on each target record, the Id of the source record it came from. With it a record is recognised across orgs <b>exactly</b> — renames and duplicate names stop mattering, and an object with no usable name becomes comparable.</div>
      <div class="ds-dep-tblwrap"><table class="ds-dep-plan"><thead><tr><th>Object</th><th>${esc(srcL)} (source)</th><th>${esc(tgtL)} (target)</th><th class="ds-dep-num">Matched pairs</th><th></th></tr></thead><tbody>
      ${st.objects.map(o => { const s = scanOf(o); const pairs = s ? sftkIdBackfillPairs(s).length : null;
        return `<tr><td><span style="padding-left:${o.depth * 16}px">${o.depth ? '↳ ' : ''}<b>${esc(o.obj)}</b></span>${o.customizable === false ? ' <span class="ds-lkp-hint" title="Salesforce does not allow custom fields on this object, so it cannot carry an identity.">cannot take custom fields</span>' : ''}</td>
          <td>${pill(o.src)}</td><td>${pill(o.tgt)}</td><td class="ds-dep-num">${pairs == null ? '<span class="ds-dep-muted">not scanned</span>' : pairs.toLocaleString('en-US')}</td>
          <td>${o.tgt === 'yes' && pairs ? `<button class="ds-btn ds-btn-xs" data-id-stamp="${esc(o.pathKey)}" title="Write each matched source record's Id onto its target record — do this only when the pairs are right">🪪 Stamp ${pairs.toLocaleString('en-US')}</button>` : ''}</td></tr>`; }).join('')}
      </tbody></table></div>
      <div class="ds-rec-card-line" style="margin-top:10px"><b>Create the field</b> — a Text(18) External ID field, unique and case-sensitive, plus the permission set <code>${esc(sftkIdPermSetName())}</code> assigned to you (a field without access is invisible even to an admin). Nothing else in the org changes. Production asks you to type its name first.</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin-top:6px">
        <label><input type="checkbox" id="dsIdT" ${canT.length ? 'checked' : 'disabled'}> in <b>${esc(tgtL)}</b> — ${canT.length ? `${canT.length} object(s): ${esc(canT.join(', '))}` : 'nothing to create'}</label>
        <label title="Needed when this org is later a SOURCE for another org, or for ← pulls: the identity travels with the record."><input type="checkbox" id="dsIdS" ${canS.length ? '' : 'disabled'}> also in <b>${esc(srcL)}</b> (the source) — ${canS.length ? `${canS.length} object(s)` : 'nothing to create'}</label>
        <button class="ds-btn ds-btn-primary" id="dsIdGo">🪪 Create the field</button>
        <span id="dsIdProg" class="ds-lkp-hint"></span>
      </div>
      ${scan?.dupKeys?.rows ? '<div class="ds-rec-card-line" style="margin-top:8px">⚠ This scan found names used by more than one record. Stamp only after those are sorted out — stamping cements whichever pairing the names happened to give.</div>' : ''}
      <div id="dsIdOut" style="margin-top:8px"></div>`;
    const sync = () => { const b = eid('dsIdGo'); if (b) b.disabled = !((eid('dsIdT')?.checked) || (eid('dsIdS')?.checked)); };
    eid('dsIdT')?.addEventListener('change', sync); eid('dsIdS')?.addEventListener('change', sync); sync();
    eid('dsIdGo')?.addEventListener('click', async () => {
      const jobs = [];
      if (eid('dsIdT')?.checked && canT.length) jobs.push([p.targetOrg, canT]);
      if (eid('dsIdS')?.checked && canS.length) jobs.push([p.sourceOrg, canS]);
      if (!jobs.length) return;
      eid('dsIdGo').disabled = true;
      const lines = [];
      for (const [org, objs] of jobs) {
        eid('dsIdProg').textContent = `⏳ creating on ${objs.length} object(s) in ${orgLabel(org)} — one metadata deploy…`;
        const r = await sftkIdDeployTo([org], objs);
        lines.push(r.errors.length ? `⚠ ${esc(orgLabel(org))}: ${esc(r.errors.join(' · '))}` : `✓ ${esc(orgLabel(org))}: field created on ${esc(objs.join(', '))} and access granted`);
      }
      eid('dsIdProg').textContent = '';
      await paint();
      const o = eid('dsIdOut'); if (o) o.innerHTML = lines.map(l => `<div class="ds-rec-card-line">${l}</div>`).join('');
      try { window.sftkDeployIdentityChanged?.(); } catch (_) {}
    });
    host.querySelectorAll('[data-id-stamp]').forEach(b => b.addEventListener('click', () => {
      const o = st.objects.find(x => x.pathKey === b.dataset.idStamp); if (!o) return;
      const node = o.depth === 0 ? p.tree : getNodeByPath(p.tree, o.pathKey);
      // reconcileStampPairs reads p.tree.objectType — a child node may name itself childSObject
      reconcileStampPairs({ ...p, tree: { ...node, objectType: o.obj } }, scanOf(o));
    }));
  };
  await paint();
}

async function reconcileStampPairs(p, scan) {
  const objType = p?.tree?.objectType;
  const pairs = sftkIdBackfillPairs(scan);
  if (!pairs.length) { showToast('No matched pairs to stamp — run a scan first.', 'warning', 5000); return; }
  const allSess = _buildAllSessions();
  const tgtSess = _resolveSession(p.targetOrg, allSess);
  if (!tgtSess?.sid) { showToast(`${orgLabel(p.targetOrg)} is not reachable — open it in a Chrome tab and try again`, 'error', 6000); return; }
  // The field must exist AND be visible — an invisible field would make
  // every chunk fail with "No such column" and no hint of the real cause.
  const probe = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
    _suppressError: true, query: `SELECT ${sftkIdFieldName()} FROM ${objType} LIMIT 1` });
  if (probe?.error) {
    showToast(`🪪 ${objType} in ${orgLabel(p.targetOrg)} has no visible ${sftkIdFieldName()} field — ${sftkIdHowToCreate()} first.`, 'warning', 9000);
    if (!eid('dsIdBody')) sftkOpenIdentityModal(p, scan);
    return;
  }
  // The one confirmation (sftk-confirm.js, campaign 3 phase 2) — production,
  // or an org whose type could not be confirmed, gets the typed-name step in
  // the SAME dialog, replacing the confirmTypedProd() / window.confirm() pair
  // that used to live here. Same fail-closed rule as before: only a
  // CONFIRMED sandbox / dev org is exempt (ensureOrgType decides; sftkOrgWriteGate
  // supplies only the display label).
  let gate = null;
  const tgtType = await ensureOrgType(p.targetOrg);
  if (tgtType !== 'sandbox' && tgtType !== 'dev') {
    gate = await sftkOrgWriteGate(p.targetOrg, _orgs);
  }
  const stampOk = await sftkConfirmDestructive({
    title: `🪪 Stamp ${pairs.length} matched ${objType} record(s)`,
    icon: '🪪',
    items: [{ label: orgLabel(p.targetOrg), sub: `${Math.ceil(pairs.length / 200)} update call(s)` }],
    revOverride: { html: `⚠ Writes each source record's Id into <code>${esc(sftkIdFieldName())}</code> — nothing else is changed. These pairs then match EXACTLY on every future scan and seed.`, needsCheckbox: false },
    confirmLabel: '🪪 Stamp',
    production: gate ? { label: gate.label || orgLabel(p.targetOrg) } : null,
  });
  if (!stampOk) return;
  let ok = 0, failed = 0, unread = 0; const errs = [];
  const idField = sftkIdFieldName();
  // History (sftk-history.js): one journal for this button press — done
  // here (outside runReconcile) because it is an identity-stamp step, not a
  // deployment run. The before-value of the identity field is read first so
  // a confirmed stamp can be undone by writing it back.
  const journal = sftkHistoryBegin({ tool: 'Transfer', title: `🪪 ${pairs.length} ${objType} record(s) stamped — ${orgLabel(p.targetOrg)}`, orgUrl: p.targetOrg });
  const undoSteps = [];
  try {
    const oldValById = new Map();
    for (let i = 0; i < pairs.length; i += 200) {
      // 2026-11-14: sftkIdBackfillPairs gives { srcId, tgtId } — this read used `targetId`, so the id list was always
      // empty, nothing was read, the guard below never fired and every undo step wrote blank over an existing identity.
      const ids = pairs.slice(i, i + 200).map(pr => pr.tgtId).filter(Boolean);
      if (!ids.length) continue;
      const oq = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true,
        query: `SELECT Id, ${idField} FROM ${objType} WHERE Id IN (${ids.map(id => soqlStrLit(id)).join(',')})` });
      // A failed read is NOT "the field was blank" (audit 2026-11-11, after Field Cleaner read a failed lookup as "no
      // such field"): the undo below writes these values back, so an unread value would be rolled back to blank.
      // Nothing has been written yet — stop here (the finally below closes the journal).
      if (!oq || oq.error) {
        showToast(`🪪 Nothing was stamped: the current ${idField} values of ${objType} could not be read from ${orgLabel(p.targetOrg)} (${(oq && oq.error) || 'no answer'}), and without them the stamp could not be rolled back. Reload the org's tab and try again.`, 'error', 12000);
        return;
      }
      for (const r of (oq.records || [])) oldValById.set(r.Id, r[idField] ?? null);
    }
    for (let i = 0; i < pairs.length; i += 200) {
      const recs = sftkIdStampPayload(objType, pairs.slice(i, i + 200));
      // The one write discipline (sftk-write.js): Collections' per-record
      // success used to BE "stamped" — one re-read of exactly this slice's
      // Ids, comparing the identity field to the source Id it was meant to
      // carry, closes the same gap a PATCH accepted-but-unchanged taught
      // elsewhere.
      // confirmed-by: reconcileStampPairs's sftkConfirmDestructive above.
      const dw = await sftkWriteVerified({
        describe: `${objType} identity stamp`,
        write: () => sendBg({ type: 'SF_COLLECTIONS_UPDATE', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, records: recs }),
        journal,
        verify: async (r) => {
          const okIds = (Array.isArray(r) ? r : (r?.results || [])).filter(x => x && x.success).map(x => x.id);
          if (!okIds.length) return { ok: true, detail: [] };
          const wantById = new Map(recs.map(rec => [rec.Id, rec[idField]]));
          const vq = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true,
            query: `SELECT Id, ${idField} FROM ${objType} WHERE Id IN (${okIds.map(id => soqlStrLit(id)).join(',')})` });
          if (vq?.error) return { ok: false, text: `${objType} identity stamp: accepted by Salesforce, but the org could not be re-read to confirm it (${vq.error})` };
          const stale = (vq.records || []).filter(rec => String(rec[idField] || '') !== String(wantById.get(rec.Id) || ''));
          return stale.length
            ? { ok: false, detail: stale.map(rec => rec.Id), text: `${objType} identity stamp: accepted by Salesforce, but ${stale.length} record(s) still show the old value` }
            : { ok: true, detail: [] };
        },
      });
      if (!dw.accepted) { failed += recs.length; errs.push(dw.raw?.error || dw.text); continue; }
      if (!dw.ok && !(Array.isArray(dw.detail) && dw.detail.length)) { unread += recs.length; if (errs.length < 3) errs.push(dw.text); }
      const r = dw.raw;
      const staleSet = new Set(Array.isArray(dw.detail) ? dw.detail : []);
      const doneIds = [];
      for (const x of (Array.isArray(r) ? r : (r?.results || []))) {
        if (x && x.success && !staleSet.has(x.id)) { ok++; doneIds.push(x.id); }
        else if (x && x.success) { failed++; if (errs.length < 3) errs.push('accepted by Salesforce, but the org still shows the old value'); }
        else { failed++; if (errs.length < 3) errs.push((x?.errors || []).map(e => (typeof sftkOrgWords === 'function' ? sftkOrgWords(e.message) : e.message)).join('; ') || 'rejected'); }
      }
      if (doneIds.length) {
        // Bucket by their OWN previous value — records in this chunk can
        // have different previous values (a mix of first-ever stamps, which
        // were blank, and re-stamps of an already-stamped record), and the
        // verify below can only check "this bucket's Ids now share this ONE
        // value again" — so each bucket becomes its own undo step.
        const buckets = new Map();   // String(oldVal) → { val, ids: [] }
        for (const id of doneIds) {
          const v = oldValById.get(id) ?? null;
          const key = v === null ? '\u0000null' : String(v);
          if (!buckets.has(key)) buckets.set(key, { val: v, ids: [] });
          buckets.get(key).ids.push(id);
        }
        for (const { val, ids } of buckets.values()) {
          undoSteps.push({
            describe: `${objType}: restore the previous ${idField} value (${val === null ? 'blank' : val}) on ${ids.length} record(s)`,
            // verified-by: sftkHistoryUndo runs this step through sftkWriteVerified with the re-read below
            msg: { type: 'SF_COLLECTIONS_UPDATE', records: ids.map(id => ({ attributes: { type: objType }, Id: id, [idField]: val })) },
            verify: { query: `SELECT Id FROM ${objType} WHERE Id IN (${ids.map(id => soqlStrLit(id)).join(',')}) AND ${idField} ${val === null ? '= null' : `= ${soqlStrLit(val)}`}`, tooling: false,
              count: ids.length,
              text: { ok: `${objType}: ${ids.length} record(s) back to their previous ${idField} — verified by re-reading the org`,
                      bad: `${objType}: the restore was accepted, but the org doesn't show all ${ids.length} record(s) back on their previous value` } },
          });
        }
      }
    }
  } finally {
    await sftkHistoryEnd(journal, { undo: undoSteps.length ? { steps: undoSteps, note: 'each step restores the exact records it stamped, whether their previous identity value was blank or already set' } : { none: 'nothing was confirmed stamped' } });
  }
  showToast(failed || unread
    ? `🪪 ${ok} stamped${unread ? ` (${unread} of them accepted by Salesforce and not re-read: scan again to check)` : ''}${failed ? `, ${failed} failed` : ''}: ${errs.join(' · ')}`
    : `🪪 ${ok} record(s) stamped — every scan now recognises these pairs by the identity field, whatever their names are.`,
    failed || unread ? 'warning' : 'success', 8000);
}

// 🔁 The duplicate-rule choice of a run, as the fields a page-side
// SF_COLLECTIONS_UPDATE carries (2026-11-15). The engine's bypass flag ends
// with each engine leg, so the run's own overwrite and relink writes — made
// by this page between and after the legs — were sent without the header
// although the confirmation says "bypassed for this run's writes". dp is the
// ⏸ panel's per-object choice (objects: [] | null = every object).
function sftkRecDupFields(profile, dp) {
  if (!(profile && profile.duplicateRules === 'bypass')) return {};
  return { dupBypass: true, dupBypassObjects: (dp && Array.isArray(dp.objects)) ? dp.objects : null };
}

// dupFields: sftkRecDupFields(...) for a write into the run's TARGET; absent
// for the reverse-drift write into the source (the bypass is confirmed for the
// target only).
// PURE. Does the org hold what was written? Salesforce answers a date-time as …+0000 where the page sent …Z, and ends
// the lines of a long text its own way: the same value, not a refused one (hunt 2026-12-19).
function sftkSameWritten(got, want) {
  const a = String(got ?? ''), b = String(want ?? '');
  if (a === b) return true;
  const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;
  if (iso.test(a) && iso.test(b)) {
    const ms = s => Date.parse(s.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    return ms(a) === ms(b);
  }
  const t = s => s.replace(/\r\n?/g, '\n').trim();
  return t(a) === t(b);
}
// PURE. A field only a Person Account holds, on a row that is a business account.
function sftkRecPersonOnlyField(objType, row, field) {
  if (String(objType) !== 'Account' || !row || row.IsPersonAccount !== false) return false;
  const f = String(field || '');
  return /^Person/i.test(f) || /__pc$/i.test(f) || ['firstname', 'lastname', 'salutation', 'middlename', 'suffix'].includes(f.toLowerCase());
}
// ── DATA BLENDING FOR THE MARKED RECORDS ONLY (owner 2026-12-01, on the Insert and Changed lists: an option to blend
// only marked records, along with blending all). A rule covers a field for every record of its object; the mark is
// the per-record switch. profile.piiPlain = { [org key of the target]: [source record ids] } holds the records
// marked as NOT blended: the run, the dry run, an update and the scan's compare all read this one list, so such a
// record is written with its real values and reads Synced afterwards. Nothing in the list = every record is blended.
// PURE. → the Set of source ids marked as not blended for this target (empty when there is none).
function sftkRecPiiPlain(piiPlain, orgKey) {
  const list = (piiPlain && typeof piiPlain === 'object' && orgKey) ? piiPlain[orgKey] : null;
  return new Set(Array.isArray(list) ? list.filter(Boolean).map(String) : []);
}
// PURE. The mark changed for some records. list: the ids marked as not blended; blend=true takes the ids out of it
// (they are blended again), blend=false puts them in. → the new list (a new array, no id twice).
function sftkRecPiiPlainMark(list, ids, blend) {
  const set = new Set(Array.isArray(list) ? list.filter(Boolean).map(String) : []);
  for (const id of (ids || [])) { if (!id) continue; if (blend) set.delete(String(id)); else set.add(String(id)); }
  return [...set];
}
// PURE. How many records of a run go out with their real values. legs: [{ obj, covered, ids }] - one per object
// and kind of write (insert, update); covered = data blending has a rule on that object (without one the mark
// changes nothing and the record is not counted). → { total, byObj: [{ obj, n }] }
function sftkRecPiiPlainCount(plain, legs) {
  const by = {}, seen = new Set();
  let total = 0;
  if (plain && plain.size) for (const l of (legs || [])) {
    if (!l || !l.covered) continue;
    for (const id of (l.ids || [])) {
      const k = String(l.obj) + '|' + String(id);
      if (!plain.has(String(id)) || seen.has(k)) continue;
      seen.add(k); by[l.obj] = (by[l.obj] || 0) + 1; total++;
    }
  }
  return { total, byObj: Object.keys(by).sort().map(o => ({ obj: o, n: by[o] })) };
}
// PURE. The sentence of the confirmation: how many records go out with their real values, and how to change that.
function sftkRecPiiPlainLine(count, tgtLabel, probe) {
  if (!count || !count.total) return '';
  const n = x => Number(x).toLocaleString('en-US'), one = count.total === 1;
  return `${n(count.total)} record${one ? ' is' : 's are'} ${probe ? 'checked' : `written to ${tgtLabel}`} with ${one ? 'its' : 'their'} real values, not blended (${count.byObj.map(x => `${n(x.n)} ${x.obj}`).join(', ')}): ${one ? 'it is' : 'they are'} marked as not blended. Every other record of this run gets the blended values. `
    + `To blend ${one ? 'it' : 'them'} too, cancel, press 🎭 on ${one ? 'its row' : 'their rows'} (or 🎭 Blend all) in the lists of the Deploy page, and start again.`;
}
// PURE. The target Ids a Deploy page run is set to update, relink or delete, per object: { objType: [ids] }.
// null when they are not known beforehand — a level of the tree written by upsert can update a record nobody ticked.
//   o: { tree, objType, ovwIds (source Ids), driftRows [{ sourceId, targetId }], delIds (target Ids),
//        childActs [{ node, cs: { changed }, ovwIds (source Ids), delIds (target Ids), sel: { relink: Set(target Ids) } }] }
function sftkRecUndoTouch(o) {
  let upsert = false;
  const walk = n => { if (!n) return; if (n.upsert && n.upsert.field) upsert = true; for (const c of (n.children || [])) walk(c); };
  walk(o && o.tree);
  if (upsert) return null;
  const out = {};
  const add = (obj, ids) => { if (!obj) return; const s = out[obj] = out[obj] || new Set(); for (const id of (ids || [])) if (id) s.add(String(id)); };
  const tgtOf = (rows, srcIds) => { const w = new Set(srcIds || []); return (rows || []).filter(r => r && w.has(r.sourceId)).map(r => r.targetId); };
  add(o.objType, tgtOf(o.driftRows, o.ovwIds)); add(o.objType, o.delIds);
  for (const a of (o.childActs || [])) {
    const obj = a && a.node && (a.node.objectType || a.node.childSObject);
    add(obj, tgtOf(a.cs && a.cs.changed, a.ovwIds)); add(obj, a.delIds); add(obj, [...((a.sel && a.sel.relink) || [])]);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
}
// PURE. An update writes an explicit empty for a field under the PII policy that the source holds empty.
function sftkRecPiiEmptyWrites(piiActive, piiRules, srcField) {
  return !!(piiActive && srcField !== 'RecordTypeId' && piiRules && piiRules[String(srcField).toLowerCase()]);
}
// PURE. The ← step (target → source) under a PII policy: every covered field of this object is excluded from the
// inverted mapping (invFm, keyed by the TARGET's field name — the side that step reads). Mutates invFm; returns the
// excluded field names. fm is the deployment's own mapping (source name → target name | null).
function sftkRecSrcUpdatePiiGuard(invFm, fm, policy, objType) {
  const out = [];
  for (const [k, rule] of Object.entries(policy || {})) {
    const dot = k.indexOf('.');
    if (!rule || dot <= 0 || k.slice(0, dot).toLowerCase() !== String(objType).toLowerCase()) continue;
    const sf = k.slice(dot + 1);
    const fmKey = Object.keys(fm || {}).find(x => x.toLowerCase() === sf.toLowerCase());
    if (fmKey && fm[fmKey] === null) continue;            // not deployed at all
    const tf = (fmKey && fm[fmKey]) || sf;
    invFm[tf] = null;
    out.push(tf);
  }
  return out;
}
// 🧪 The updates of one object, checked and rolled back. → { probe: true, total, checked, ok, failed, failedRecords:
// [{ id, label, error, code }], errors: [line], broke }. SystemModstamp of every record is read before and after:
// a record that changed is a dry run that wrote, and it is said as an error, never as a result.
// 2026-11-27 (owner: "why only 200 records?"): EVERY update up to SFTK_PROBE_UPD_MAX, 200 in each rolled-back
// transaction — it was the first 200. A transaction that is not answered, or that changed a record, stops the rest.
const SFTK_PROBE_UPD_MAX = 5000;
// 2026-11-30 (owner: "Can dry run support 100k records as well?"): the dry-run dialog offers "every selected record"
// when an object has more than 5,000 selected — up to 50,000, what one run writes. Chosen per dry run, never kept.
// 2026-12-17 (owner: "let's bring them all to 1.1"): no longer 100,000 — the engine sends a dry run of a large
// selection as one dry run per part of 100,000 (background.js, sftkProbePartsWhy), and the updates go 200 at a time
// here. 2,000,000 is what a scan carries past its lists (sftkScanMoreMax), so it is every record a run can select.
const SFTK_PROBE_ALL_MAX = 2000000;
let _recProbeAll = false;
function sftkProbeUpdMax() { return _recProbeAll ? SFTK_PROBE_ALL_MAX : SFTK_PROBE_UPD_MAX; }
// How long a dry run takes, said before it starts: every SELECTED record is read from the source first (about 1
// second a thousand), then the CHECKED ones go through Salesforce (about 3.8 seconds a thousand). Measured live on
// 2026-11-30 between two scratch orgs, on an object with no automation, 50,000 selected: 70 seconds with 5,000
// checked, 239 seconds with all 50,000. PURE.
function sftkProbeEta(checked, selected) {
  const c = Math.max(0, Number(checked) || 0), s = Math.max(c, Number(selected) || 0);
  const secs = Math.ceil(s / 1000 + (c / 1000) * 3.8);
  if (secs < 50) return `about ${Math.max(5, Math.ceil(secs / 5) * 5)} seconds`;
  const mins = Math.max(1, Math.round(secs / 30) / 2);
  return `about ${mins} minute${mins === 1 ? '' : 's'}`;
}
// The choice, as the dialog shows it. '' when no object has more than 5,000 selected. PURE.
function sftkProbeScopeHtml(maxSelected) {
  const n = Number(maxSelected) || 0;
  if (n <= SFTK_PROBE_UPD_MAX) return '';
  const allN = Math.min(n, SFTK_PROBE_ALL_MAX), N = x => x.toLocaleString('en-US');
  return `<div class="ds-rec-plan ds-dryrun-scope">
        <div class="ds-rec-plan-hdr">How much to check — ${N(n)} records of one object are selected:</div>
        <label class="ds-dryrun-scope-opt"><input type="radio" name="sftkProbeScope" value="sample" checked> <span><strong>The first ${N(SFTK_PROBE_UPD_MAX)} of each object</strong> — ${sftkProbeEta(SFTK_PROBE_UPD_MAX, n)}. The rest is counted as not checked.</span></label>
        <label class="ds-dryrun-scope-opt"><input type="radio" name="sftkProbeScope" value="all"> <span><strong>Every selected record${n > SFTK_PROBE_ALL_MAX ? `, up to ${N(SFTK_PROBE_ALL_MAX)} of each object` : ''}</strong> — ${sftkProbeEta(allN, n)} for ${N(allN)} records of an object with no automation. The target's flows, triggers and rules that stay on run for each record (the ones ticked in the Automation panel are switched off for the dry run), so an org with automation takes longer; ⏹ Stop ends it and keeps what was checked.</span></label>
      </div>`;
}
if (typeof document !== 'undefined') document.addEventListener('change', e => { const t = e && e.target; if (t && t.name === 'sftkProbeScope' && t.checked) _recProbeAll = t.value === 'all'; });
// The objects left unticked in the dry run's dialog (sftkProbeObjPickHtml). Chosen per dry run, never kept.
let _recProbeOff = new Set();
if (typeof document !== 'undefined') document.addEventListener('change', e => { const t = e && e.target; if (t && t.name === 'sftkProbeObj') { if (t.checked) _recProbeOff.delete(t.value); else _recProbeOff.add(t.value); } });
async function _recProbeUpdates(objType, payloads, rowMeta, tgtSess, dupFields, warnings, lookupDups) {

  const all = payloads.slice(0, sftkProbeUpdMax());
  const out = { probe: true, total: payloads.length, checked: 0, ok: 0, failed: 0, failedRecords: [], okRecords: [], errors: [...(warnings || [])], broke: false };
  if (lookupDups && lookupDups.length) out.lookupDups = lookupDups;   // a lookup key more than one target record carries: the dry run's card offers the merge too
  if (!all.length) return out;
  const bypass = !!(dupFields && dupFields.dupBypass && (!Array.isArray(dupFields.dupBypassObjects) || dupFields.dupBypassObjects.includes(objType)));
  const labelOf = new Map((rowMeta || []).map(m => [m.id, m.label]));
  let unread = false;
  for (let at = 0; at < all.length && !out.broke; at += 200) {
    const part = all.slice(at, at + 200), ids = part.map(p => p.Id);
    const stamp = async () => {
      const q = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true,
        query: `SELECT Id, SystemModstamp FROM ${objType} WHERE Id IN (${ids.map(id => soqlStrLit(id)).join(',')})` });
      return (q && !q.error) ? new Map((q.records || []).map(r => [r.Id, r.SystemModstamp])) : null;
    };
    const before = await stamp();
    // verified-by: SystemModstamp of every record, read before and after (stamp) — a dry run must change nothing
    const resp = await sendBg({ type: 'SF_REST_POST', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, _suppressError: true,
      path: 'services/data/v62.0/composite', body: sftkProbeUpdateBody(objType, part, 'v62.0', bypass) });
    const pr = (resp && !resp.error) ? sftkProbeUpdateParse(part, resp) : { rows: [], error: String((resp && resp.error) || 'no answer'), rolledBack: false };
    const after = await stamp();
    const changed = (before && after) ? ids.filter(id => before.get(id) !== after.get(id)) : null;
    if (changed && changed.length) { out.broke = true; out.errors.push(`the dry run CHANGED ${changed.length} ${objType} in the target — it must write nothing. Check them: ${changed.slice(0, 10).join(', ')}`); }
    else if (!changed && !unread) { unread = true; out.errors.push(`⚠ ${objType}: the target could not be re-read to confirm the dry run of the updates wrote nothing — open a few of them in the target and check Last Modified, or press 🧪 Dry run again`); }
    if (pr.error) { out.broke = true; out.errors.push(`the dry run of the ${objType} updates was not answered: ${pr.error}. Press 🧪 Dry run again; if it stays, reload the target org's tab`); break; }
    out.checked += pr.rows.length;
    for (const r of pr.rows) {
      if (r.state === 'ok') { out.ok++; if (out.okRecords.length < 200) out.okRecords.push({ id: r.id, label: labelOf.get(r.id) || r.id }); continue; }
      out.failed++;
      out.failedRecords.push({ id: r.id, label: labelOf.get(r.id) || r.id, error: r.error, code: r.code });
    }
  }
  return out;
}
async function reconcileOverwrite(profile, objType, sourceIds, driftBucket, srcSess, tgtSess, dupFields, opts) {
  // Map sourceId → targetId from the drift bucket.
  const srcToTgt = new Map();
  for (const r of driftBucket) { if (r.sourceId && r.targetId) srcToTgt.set(r.sourceId, r.targetId); }

  const node = profile.tree;
  const fm   = node.fieldMappings || {};

  // W2 — hand-picked lookup targets for THIS target org (the Transfer 🔗
  // panel). Applied LAST in the payload build: a pick is already a
  // target-org id, so it needs no by-key resolution and beats the
  // name-matching refPairs below — the same Priority-0 the run engine
  // gives node.lookupOverrides. Without this, a pick made on the very row
  // being overwritten would silently lose to name-matching.
  const lkpOv = (typeof sftkLkpOvBucket === 'function')
    ? sftkLkpOvBucket(node, profile.targetOrg) : null;
  let lkpOvUsed = 0;
  let lkpOvEligible = null;   // srcField → mapped target field (built from describe)
  let tgtUpdMap = null;       // target field → updateable (null = describe unavailable)
  // ✏ typed values (Deploy page → ✏ values) for THIS target org (sftk-valueedit.js)
  const valOv = (typeof sftkValOvBucket === 'function') ? sftkValOvBucket(node, profile.targetOrg) : null;
  let valOvUsed = 0, valOvMasked = 0;

  // PII policy applies to EVERY write path. This function sends
  // SF_COLLECTIONS_UPDATE itself instead of going through the engine, and
  // the adversarial review confirmed it as THE leak: masked deploys, raw
  // overwrites. Same contract as executeProfileTransfer — a non-empty
  // policy without a salt is a hard error BEFORE any read, and a covered
  // value never leaves unmasked (the caller's try/catch degrades the throw
  // to a logged failure, which is the correct fail-closed outcome).
  const piiRules = {};   // FieldApi (lowercased) → rule, for THIS object
  for (const [k, rule] of Object.entries(profile?.piiPolicy || {})) {
    if (!rule) continue;
    const dot = k.indexOf('.');
    if (dot < 0 || k.slice(0, dot).toLowerCase() !== String(objType).toLowerCase()) continue;
    piiRules[k.slice(dot + 1).toLowerCase()] = rule;
  }
  const piiActive = Object.keys(piiRules).length > 0;
  if (piiActive && !profile.piiSalt) {
    throw new Error('PII policy has no salt — open the deployment in the builder once');
  }
  const piiCounts = { hashed: 0, nulled: 0, fixed: 0 };
  // Source fields to read = the mapped source field names (those that map to
  // a non-null target). Drop system fields.
  // OwnerId excluded from the mapping-driven fields — owners are handled by
  // the profile's ownerMapping setting below, not by field mapping.
  const SYS = new Set(['Id','SFTK_ID__c','CreatedDate','CreatedById','LastModifiedDate','LastModifiedById','SystemModstamp','IsDeleted','OwnerId']);   // 🪪 an update never rewrites the identity field
  let srcFields = Object.keys(fm).filter(k => fm[k] !== null && fm[k] !== '' && !SYS.has(k));

  // Owner mapping ('match'): resolve source Owner.Name → target user;
  // unmatched → the profile's fallback user; updates without a fallback
  // leave the target's current owner untouched.
  const ownerMode     = profile?.ownerMapping?.mode === 'match';
  const ownerFallback = ownerMode ? (profile.ownerMapping.fallbackUserId || null) : null;
  let   wantOwners    = false;

  // Validate the mapping against the SOURCE describe. Filters + resolution:
  //  - STALE fields: fieldMappings keys persist in the profile, so a field
  //    later deleted from the org 400s the whole source read
  //    ("No such column 'X' on entity 'Y'") and kills the entire overwrite
  //    phase. Drop them and say so, instead of failing everything.
  //  - LOOKUP fields (type 'reference'): raw ids are org-local, so they are
  //    RESOLVED, not copied — the source parent's key (Name / configured
  //    match field) is read via dot-path and matched against the target's
  //    parents, exactly like the child-section Relink. The old behavior of
  //    skipping lookups entirely left records permanently "drifted": the
  //    scan compares lookups by related-record name, so an overwrite that
  //    never touched them could never bring records in sync. Polymorphic /
  //    relationship-less lookups are still skipped; RecordTypeId keeps its
  //    own DeveloperName remap below.
  const warnings = [];
  let refPairs = [];   // [{sf, tf, relName, matchField, parentObj, unresolved}]
  let srcNameFld = null;   // the object's name field — fetched for link labels only
  let descByLower = {};    // source field describe by lowercased name — masking needs type/length
  try {
    const [d, dt] = await Promise.all([
      sendBg({ type: 'SF_REST_GET', orgUrl: srcSess.orgUrl, sid: srcSess.sid,
        path: `services/data/v62.0/sobjects/${objType}/describe` }),
      sendBg({ type: 'SF_REST_GET', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
        path: `services/data/v62.0/sobjects/${objType}/describe` })
    ]);
    if (d && !d.error && Array.isArray(d.fields) && d.fields.length) {
      const srcNames = new Set(d.fields.map(f => f.name));
      wantOwners = ownerMode && srcNames.has('OwnerId');
      srcNameFld = d.fields.find(f => f.nameField)?.name || null;
      for (const f of d.fields) descByLower[f.name.toLowerCase()] = f;
      const stale    = srcFields.filter(k => !srcNames.has(k));
      if (stale.length) {
        warnings.push(`⚠ skipped ${stale.length} mapped field(s) that no longer exist on ${objType} in the source org: ${stale.join(', ')} — open ✏ Edit → Fields & mapping to clean them up`);
      }
      // W4 (user 2026-08-05: updated values "not captured") — Overwrite used
      // to write ONLY the mapping's keys, while the run engine copies EVERY
      // createable field. A drifted unmapped field was detected by the
      // (expanded) scan yet silently NOT fixed here. Union in the engine's
      // data-field set; reference fields keep their existing fm-driven
      // resolution path below, byte-for-byte.
      if (typeof sftkEngineCompareSet === 'function') {
        const keep = new Set(srcFields.filter(k => srcNames.has(k)));
        for (const p of sftkEngineCompareSet(d.fields, fm)) keep.add(p.srcField);
        srcFields = [...keep];
      }
      // Lookups → resolve-by-key pairs (mirrors buildLookupCompareMap).
      // They ride by DEFAULT now, not only when hand-mapped: the scan
      // compares lookups by the related record's key, so an overwrite that
      // skipped unmapped ones left that drift permanently unfixable — the
      // user could SEE the wrong parent and not select it (user 2026-08-27:
      // "when updating i want to be able to select lookups as well"). An
      // explicit exclusion (fm[f] === null) still wins, and engine-owned /
      // audit references never ride.
      const lkpCfg = (node.lookupResolutions || {});
      const LKP_NEVER = new Set(['OwnerId', 'CreatedById', 'LastModifiedById']);
      const lkpAuto = [];
      for (const f of d.fields) {
        if (f.type !== 'reference' || f.name === 'RecordTypeId' || LKP_NEVER.has(f.name)) continue;
        if (fm[f.name] === null) continue;
        const mapped = srcFields.includes(f.name);
        const cfg  = lkpCfg[f.name];
        const poly = f.polymorphicForeignKey || (f.referenceTo || []).length > 1;
        if (!f.relationshipName || (poly && !cfg?.matchObject)) continue;
        if (!f.updateable) continue;
        if (!mapped) lkpAuto.push(`${f.name} (by ${(Array.isArray(cfg?.matchFields) && cfg.matchFields.filter(Boolean).length > 1) ? cfg.matchFields.filter(Boolean).join(' + ') : (cfg?.matchField || 'Name')})`);
        refPairs.push({
          sf: f.name,
          tf: fm[f.name] || f.name,
          relName:    f.relationshipName,
          matchField: cfg?.matchField || 'Name',
          // several fields for a parent outside the deployment (2026-11-21): all of them together are the key
          matchFields: (Array.isArray(cfg?.matchFields) && cfg.matchFields.filter(Boolean).length > 1) ? cfg.matchFields.filter(Boolean) : [cfg?.matchField || 'Name'],
          parentObj:  cfg?.matchObject || (f.referenceTo || [])[0],
          unresolved: 0
        });
      }
      const refs = new Set(d.fields.filter(f => f.type === 'reference' && f.name !== 'RecordTypeId').map(f => f.name));
      srcFields = srcFields.filter(k => srcNames.has(k) && !refs.has(k));
      if (lkpAuto.length) {
        warnings.push(`🔗 ${lkpAuto.length} lookup(s) included and resolved by matching: ${lkpAuto.join(', ')} — exclude one in Fields & mapping (✕) if it must not be touched.`);
      }
      // W2 — every non-engine-owned reference can take a hand-pick, even
      // ones refPairs skips (polymorphic without a configured matchObject,
      // no relationshipName): the pick IS the target id, no resolution
      // needed. Same rename rule as the plain-field loop.
      if (lkpOv) {
        lkpOvEligible = {};
        for (const f of d.fields) {
          if (f.type !== 'reference') continue;
          if (['OwnerId', 'RecordTypeId', 'CreatedById', 'LastModifiedById'].includes(f.name)) continue;
          lkpOvEligible[f.name] = (fm[f.name] && fm[f.name] !== null) ? fm[f.name] : f.name;
        }
      }
    }
    // TARGET-side validation — the PATCH writes the MAPPED names into the
    // target org; a mapped name that's missing there (e.g. test__c, or
    // MailingCountryCode when State/Country picklists are only enabled in
    // the source) or read-only fails EVERY row with "No such column".
    if (dt && !dt.error && Array.isArray(dt.fields) && dt.fields.length) {
      const tgtUpd = new Map(dt.fields.map(f => [f.name, f.updateable !== false]));
      tgtUpdMap = tgtUpd;   // W2 — pick application checks the same map
      const badTgt = [];
      srcFields = srcFields.filter(sf => {
        const tf = (sf === 'RecordTypeId') ? 'RecordTypeId' : (fm[sf] || sf);
        if (!tgtUpd.has(tf)) { badTgt.push(`${sf} → ${tf} (missing in target)`);   return false; }
        if (!tgtUpd.get(tf)) { badTgt.push(`${sf} → ${tf} (read-only in target)`); return false; }
        return true;
      });
      refPairs = refPairs.filter(rp => {
        if (!tgtUpd.has(rp.tf)) { badTgt.push(`${rp.sf} → ${rp.tf} (missing in target)`);   return false; }
        if (!tgtUpd.get(rp.tf)) { badTgt.push(`${rp.sf} → ${rp.tf} (read-only in target)`); return false; }
        return true;
      });
      if (badTgt.length) {
        warnings.push(`⚠ skipped ${badTgt.length} mapped field(s) the target org can't accept: ${badTgt.join(', ')} — open ✏ Edit → Fields & mapping to fix`);
      }
      if (wantOwners && tgtUpd.size && !tgtUpd.get('OwnerId')) {
        warnings.push('⚠ owners: OwnerId is not updateable in the target — owner matching skipped. A record on the detail side of a master-detail takes the owner of its parent, and nothing is to be done; otherwise ask an admin of the target for the right to change owners (Transfer Record), then update again');
        wantOwners = false;
      }
    }
  } catch (_) { /* best effort — proceed with the unfiltered list */ }

  if (!srcFields.length && !refPairs.length && !wantOwners && !(valOv && Object.keys(valOv).length)) {
    return { ok: 0, failed: sourceIds.length, errors: [...warnings, 'No mapped fields to overwrite — configure Field Mapping on the root node.'] };
  }

  // Fetch source records in chunks — plain fields plus each lookup's parent
  // KEY via dot-path (Account.Name style) for target-side resolution.
  const idList = sourceIds.filter(id => srcToTgt.has(id));
  const selFields = [...new Set([
    'Id', ...srcFields,
    ...refPairs.flatMap(rp => rp.matchFields.map(mf => `${rp.relName}.${mf}`)),
    ...(wantOwners ? ['Owner.Name', 'OwnerId'] : []),   // OwnerId: read only, tells a queue from a user
    ...(srcNameFld ? [srcNameFld] : []),   // labels for History links only
    // A person account's Name cannot be written (derived from its parts) —
    // the flag lets the loop below leave it out (user 2026-09-15).
    ...(descByLower['ispersonaccount'] ? ['IsPersonAccount'] : [])
  ])];
  const srcRecs = [];
  for (let i = 0; i < idList.length; i += 200) {
    const chunk = idList.slice(i, i + 200);
    const soql = `SELECT ${selFields.join(',')} FROM ${objType} WHERE Id IN (${chunk.map(id => `'${id}'`).join(',')})`;
    const res  = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: srcSess.orgUrl, sid: srcSess.sid, query: soql });
    if (res?.error) return { ok: 0, failed: idList.length, errors: [...warnings, `Source read failed: ${res.error}`] };
    srcRecs.push(...(res.records || []));
  }

  // Resolve each lookup's target parents by key (fresh query, so parents
  // inserted earlier in this same reconcile run count). First match wins.
  // M3a NOTE (deliberate skip): refPairs matching keeps its OWN per-lookup
  // matchField concept (node.lookupResolutions[field].matchField, default
  // 'Name') and is NOT wired to node.matching — these are per-LOOKUP parent
  // resolutions, a different axis from the node's own record identity, and
  // rewiring them here would not be a small contained change. Revisit in M3c.
  // The key of a parent: its one match field's value, or — several fields — all of them together; a parent with one
  // of them empty has no key and its lookup is left as it is.
  const lkKey = (parent, fields) => {
    if (!parent) return null;
    if (fields.length === 1) return parent[fields[0]];
    const parts = [];
    for (const mf of fields) { const v = parent[mf]; if (v == null || v === '') return null; parts.push(String(v)); }
    return parts.join('\u001f');
  };
  const lkWords = k => String(k).split('\u001f').join(' + ');
  const lookupDups = [];   // 2026-12-11: the target records behind such a key, for the merge on the run's card
  for (const rp of refPairs) {
    rp.byKey = new Map();
    rp.by = rp.matchFields.join(' + ');
    // the target is asked by the FIRST field; the whole key is compared on what comes back
    const keys = [...new Set(srcRecs
      .map(r => (r[rp.relName] && lkKey(r[rp.relName], rp.matchFields) != null) ? r[rp.relName][rp.matchFields[0]] : null)
      .filter(v => v != null && v !== ''))];
    for (let i = 0; i < keys.length; i += 100) {
      const lit = keys.slice(i, i + 100)
        .map(v => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(',');
      const q = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
        query: `SELECT Id, ${rp.matchFields.join(', ')} FROM ${rp.parentObj} WHERE ${rp.matchFields[0]} IN (${lit})` });
      if (q?.error) {
        warnings.push(`⚠ ${rp.sf}: couldn't look up ${rp.parentObj} by ${rp.by} in the target (${q.error}) — this lookup left unchanged. Run the update again; if it stays, pick another match field for it in Lookup Resolution`);
        rp.failed = true;
        break;
      }
      for (const rec of (q.records || [])) {
        const k = String(lkKey(rec, rp.matchFields) ?? '');
        if (!k) continue;
        // A key matching MORE THAN ONE target parent is ambiguous — linking
        // to either would be a guess, so it is EXCLUDED (fail closed, same
        // rule as the engine bridge since 2026-08-27). Those lookups stay
        // unchanged and the warning names the values.
        if (rp.byKey.has(k)) {
          (rp.dupKeys = rp.dupKeys || new Set()).add(k);
          const ids = (rp.dupIds = rp.dupIds || new Map()).get(k) || [rp.byKey.get(k)];
          if (!ids.includes(rec.Id)) ids.push(rec.Id);
          rp.dupIds.set(k, ids);
          continue;
        }
        rp.byKey.set(k, rec.Id);
      }
    }
    if (rp.dupKeys && rp.dupKeys.size) {
      for (const k of rp.dupKeys) rp.byKey.delete(k);
      const ex = [...rp.dupKeys].slice(0, 3).map(v => `“${lkWords(v)}”`).join(', ');
      warnings.push(`⚠ ${rp.sf}: ${rp.dupKeys.size} ${rp.parentObj}.${rp.by} value(s) match MORE THAN ONE target record (${ex}${rp.dupKeys.size > 3 ? '…' : ''}) — linking to either would be a guess, so those lookups were left unchanged. Deduplicate the target or match on an External ID.`);
      // only a key a record being updated carries (sftkLookupDupWanted): the read above asks by the first field
      const wanted = new Set(srcRecs.map(r => String(lkKey(r[rp.relName], rp.matchFields) ?? '')).filter(Boolean));
      const mine = sftkLookupDupWanted(rp.dupIds, wanted);
      if (mine.length) lookupDups.push({ org: tgtSess.orgUrl, field: `${objType}.${rp.sf}`, obj: rp.parentObj, by: rp.by, total: mine.length,
        keys: mine.slice(0, 20).map(([k, ids]) => ({ name: lkWords(k), ids: ids.slice(0, 50) })) });
    }
  }

  // Owners are found in the target on their own — the insert engine's rule (sftkOwnerAuto*, 2026-11-22; before it an
  // update looked a user up by name only while an insert used the deployment's "match by" fields).
  const ownerBySrc = Object.create(null);   // source owner id (15) → target user id ('' = not found, or found more than once)
  let ownerFellBack = 0, ownerKept = 0;
  if (wantOwners) {
    const ownerUsers = async (sess, where) => {
      const ask = cols => sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true, query: `SELECT ${cols} FROM User WHERE ${where}` });
      let q = await ask('Id, Name, Email, FederationIdentifier');
      if (!q || q.error) q = await ask('Id, Name, Email');   // Federation ID not readable here
      return q;
    };
    const tq = await ownerUsers(tgtSess, 'IsActive = true LIMIT 4000');
    if (!tq || tq.error) {
      warnings.push(`⚠ owners: couldn't load target users (${(tq && tq.error) || 'no response'}) — owner matching skipped. Reload the target org's tab and run the update again`);
      wantOwners = false;
    } else {
      const srcU = new Map();
      const ids = [...new Set(srcRecs.map(r => String(r.OwnerId || '')).filter(id => /^005[A-Za-z0-9]{12,15}$/.test(id)))];
      for (let i = 0; i < ids.length; i += 200) {
        const sq = await ownerUsers(srcSess, `Id IN (${ids.slice(i, i + 200).map(id => `'${id}'`).join(',')})`);
        for (const u of ((sq && !sq.error && sq.records) || [])) srcU.set(String(u.Id).slice(0, 15), u);
      }
      // the list stops at 4,000 users: an org with more is asked for the owners of these records by name (hunt 2026-12-19)
      let tgtUsers = tq.records || [];
      if (tgtUsers.length >= 4000) {
        const byId = new Map(tgtUsers.map(u => [u.Id, u]));
        const want = [...new Set([...srcU.values()].flatMap(u => [['Name', u.Name], ['Email', u.Email], ['FederationIdentifier', u.FederationIdentifier]].filter(x => x[1]).map(x => x.join('\u001f'))).concat(srcRecs.map(r => r.Owner && r.Owner.Name ? `Name\u001f${r.Owner.Name}` : '').filter(Boolean)))].map(x => x.split('\u001f'));
        let cut = '';
        for (const fld of ['Name', 'Email', 'FederationIdentifier']) {
          const vals = want.filter(x => x[0] === fld).map(x => x[1]);
          for (let i = 0; i < vals.length; i += 100) {
            const aq = await ownerUsers(tgtSess, `IsActive = true AND ${fld} IN (${vals.slice(i, i + 100).map(v => soqlStrLit(v)).join(',')})`);
            if (!aq || aq.error) { cut = (aq && aq.error) || 'no response'; continue; }
            for (const u of (aq.records || [])) byId.set(u.Id, u);
          }
        }
        tgtUsers = [...byId.values()];
        if (cut) warnings.push(`⚠ owners: the target has more than 4,000 active users and a search for the owners of these records failed (${cut}), so some may have been given the fallback owner. Run the update again`);
      }
      const idx = sftkOwnerAutoIndex(tgtUsers);
      for (const r of srcRecs) {
        const k = String(r.OwnerId || '').slice(0, 15);
        if (!k || k in ownerBySrc || /^00G/.test(k)) continue;
        const su = srcU.get(k) || (r.Owner && r.Owner.Name ? { Name: r.Owner.Name } : null);
        ownerBySrc[k] = su ? sftkOwnerAutoFind(idx, su).id : '';
      }
    }
  }

  // Queues (owner 2026-11-20): a queue-owned record keeps its queue when the target has one of the same API name
  // that takes this object; a fallback QUEUE is used only on an object it takes.
  let qMap = null, queuesUnread = false;
  const fbIsQueue = /^00G/.test(String(ownerFallback || ''));
  if (wantOwners) {
    const srcQ = [...new Set(srcRecs.map(r => String(r.OwnerId || '')).filter(id => /^00G/.test(id)))];
    if (srcQ.length || /^00G/.test(String(ownerFallback || ''))) {
      const tq = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, _suppressError: true,
        query: `SELECT QueueId, Queue.DeveloperName FROM QueueSobject WHERE SobjectType = '${String(objType).replace(/[^A-Za-z0-9_]/g, '')}'` });
      const sg = [];
      for (let i = 0; i < srcQ.length; i += 200) {
        const q = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: srcSess.orgUrl, sid: srcSess.sid, _suppressError: true,
          query: `SELECT Id, DeveloperName FROM Group WHERE Type = 'Queue' AND Id IN (${srcQ.slice(i, i + 200).map(id => `'${id.replace(/[^A-Za-z0-9]/g, '')}'`).join(',')})` });
        sg.push(...((q && !q.error && q.records) || []));
      }
      // QA 1.1 regression, finding 12: with a fallback QUEUE this read is also what says the queue takes the object,
      // so "go to the fallback" was not true then — the fallback is not used and the owner stays.
      if (tq && tq.error) {
        queuesUnread = true;
        warnings.push(fbIsQueue
          ? `⚠ owners: the target's queues could not be read (${tq.error}) — queue owners are not matched and the fallback queue is not used on ${objType}, so those records keep their current target owner. Run the update again; if it stays, check that this user may read queues in the target`
          : `⚠ owners: the target's queues could not be read (${tq.error}) — queue-owned records go to the fallback. Run the update again; if it stays, check that this user may read queues in the target`);
      }
      qMap = sftkQueueOwnerMap(sg, (tq && !tq.error && tq.records) || []);
    }
  }
  const nodeFallback = sftkOwnerFallbackFor(ownerFallback, qMap);

  // Match RecordTypes by DeveloperName when RecordTypeId is being written.
  // The raw source RecordTypeId is invalid in the target org, so we resolve
  // srcRtId → tgtRtId by API name; unmatched RTs are skipped (the target
  // record keeps its existing RT) rather than pushing a garbage Id.
  const ovwErrors = [];
  let rtRemap = null;   // { srcRtId: tgtRtId|null }
  if (srcFields.includes('RecordTypeId')) {
    const srcRtIds = [...new Set(srcRecs.map(r => r.RecordTypeId).filter(Boolean))];
    if (srcRtIds.length) {
      const [srcRtRes, tgtRtRes] = await Promise.all([
        sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: srcSess.orgUrl, sid: srcSess.sid,
                 query: `SELECT Id, DeveloperName, NamespacePrefix FROM RecordType WHERE Id IN (${srcRtIds.map(id => `'${id}'`).join(',')})` }),
        sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
                 query: `SELECT Id, DeveloperName, NamespacePrefix FROM RecordType WHERE SObjectType = '${objType}'` })
      ]);
      const rtm = sftkRecordTypeMap(srcRtRes && srcRtRes.records, tgtRtRes && tgtRtRes.records);
      rtRemap = rtm.map;
      const unmatched = rtm.unmatched;
      // A failed read is said as a failed read, never as "not in target" (audit 2026-11-11). The record type is left
      // unchanged either way — an unmapped id is never written.
      const rtErr = (!srcRtRes || srcRtRes.error) ? `source: ${(srcRtRes && srcRtRes.error) || 'no answer'}` : ((!tgtRtRes || tgtRtRes.error) ? `target: ${(tgtRtRes && tgtRtRes.error) || 'no answer'}` : '');
      if (rtErr) ovwErrors.push(`the record types could not be read (${rtErr}) — RecordTypeId left unchanged on every record of this write. Run the update again; if it stays, check that this user may read record types in both orgs`);
      else if (unmatched.length) ovwErrors.push(`record type(s) ${unmatched.join(', ')} not in target — left unchanged on those records. Create the record type in the target under the same API name, then update again`);
    }
  }

  // Build PATCH payloads keyed by target Id. rowMeta stays aligned with
  // payloads so per-record results can be turned into History record links.
  const tgtUpdOk = tgtUpdMap ? new Set([...tgtUpdMap].filter(([, u]) => u === true).map(([k]) => k)) : null;
  const payloads = [];
  const rowMeta  = [];   // [{ id, label }]
  const srcByTgt = new Map();   // target id -> source id: the run's drawers open a record's window by its source id
  const piiTgtFields = new Set();   // target fields the PII policy covers (History keeps no "before" for them)
  // AN UPDATE WRITES THE BLENDED VALUE THE INSERT WROTE (2026-12-09; suspected from the code 2026-11-21): this path
  // blended each value on its own, with no persona and no table of names, so a blended name or e-mail could differ
  // from the one the run gave the record. The background now blends the rows with the run's own engine.
  let piiBlend = null;
  // 🎭 a record marked as not blended (sftkRecPiiPlain) is updated with the source's real values, as its insert wrote them
  const piiPlain = (piiActive && profile.piiPlain && typeof sftkRecPiiPlain === 'function') ? sftkRecPiiPlain(profile.piiPlain, _orgKey(profile.targetOrg || '')) : new Set();
  let piiPlainN = 0;
  if (piiActive) {
    const covF = srcFields.filter(sf => sf !== 'RecordTypeId' && piiRules[sf.toLowerCase()]);
    const rowsToSend = srcRecs.filter(sr => srcToTgt.get(sr.Id) && !piiPlain.has(String(sr.Id)));
    if (covF.length && rowsToSend.length) {
      piiBlend = new Map();
      for (let i = 0; i < rowsToSend.length; i += 2000) {
        const part = rowsToSend.slice(i, i + 2000);
        const r = await sendBg({ type: 'SFTK_PII_BLEND_ROWS', orgUrl: srcSess.orgUrl, sid: srcSess.sid, tgtOrgUrl: tgtSess.orgUrl, objType, policy: profile.piiPolicy, salt: profile.piiSalt,
          recs: part.map(sr => { const o = { Id: sr.Id }; for (const f of ['FirstName', 'LastName', 'Name', 'AccountId', 'Company', ...covF]) if (f in sr) o[f] = sr[f]; return o; }) });
        if (!r || r.error || !Array.isArray(r.rows)) {
          ovwErrors.push(`🎭 the blended values could not be worked out the way a run does (${String((r && r.error) || 'no answer').slice(0, 160)}) — the values are still written blended, but a blended name or e-mail may differ from the one the record was given before. To put that right, run this update again once the source org answers`);
          piiBlend = null; break;
        }
        part.forEach((sr, j) => piiBlend.set(sr.Id, r.rows[j] || {}));
      }
    }
  }
  for (const sr of srcRecs) {
    const tgtId = srcToTgt.get(sr.Id);
    if (!tgtId) continue;
    const p = { attributes: { type: objType }, Id: tgtId };
    const plainRow = piiPlain.has(String(sr.Id));
    if (plainRow) piiPlainN++;
    for (const sf of srcFields) {
      // Person Account: Salesforce refuses the whole Name ("Unable to
      // create/update fields: Name") — FirstName/LastName carry the change.
      if (sf === 'Name' && sr.IsPersonAccount === true) continue;
      // Unmapped fields (the engine-set expansion) write under their own
      // name; a non-empty mapping renames, exactly like the run engine.
      const tf = (fm[sf] && fm[sf] !== null) ? fm[sf] : sf;
      let v    = sr[sf];
      if (v == null) {
        // A field under the PII policy that the source holds empty is written EMPTY: skipping it would leave what
        // the target has — possibly a real value an earlier, unmasked run planted (review 2026-11-13).
        // …but never a person field of a BUSINESS account: it cannot hold one, and Salesforce may refuse the row for
        // naming it (QA 2026-11-21; not seen against an org — left out is safe either way).
        if (!plainRow && !sftkRecPersonOnlyField(objType, sr, sf) && sftkRecPiiEmptyWrites(piiActive, piiRules, sf)) { piiTgtFields.add(tf); p[tf] = null; piiCounts.emptied = (piiCounts.emptied || 0) + 1; }
        continue;
      }
      // Remap RecordTypeId by DeveloperName; drop it if there's no target
      // match so we don't PATCH an invalid Id (which would fail the row).
      if (sf === 'RecordTypeId' && rtRemap) {
        const mapped = rtRemap[v];
        if (!mapped) continue;
        v = mapped;
      }
      // Mask BEFORE the mapped target name receives the value (policy keys
      // are source api names). An UPDATE writes the null explicitly rather
      // than skipping the field: leaving it unchanged would preserve raw
      // PII a pre-policy seed may have planted in the target.
      const piiRule = piiActive && !plainRow && sf !== 'RecordTypeId' ? piiRules[sf.toLowerCase()] : null;
      if (piiRule) {
        piiTgtFields.add(tf);
        const pb = piiBlend && piiBlend.get(sr.Id);
        const m = pb && pb[sf] ? pb[sf] : await sftkPiiMaskValue(v, descByLower[sf.toLowerCase()] || {}, profile.piiSalt, piiRule);
        if (m.action !== 'kept') {
          piiCounts[m.action] = (piiCounts[m.action] || 0) + 1;
          p[tf] = m.value == null ? null : m.value;
          continue;
        }
      }
      p[tf] = v;
    }
    // Lookups: write the resolved TARGET parent id. Unresolvable parents
    // are left unchanged (never nulled) and counted for the summary.
    for (const rp of refPairs) {
      if (rp.failed) continue;
      const key = sr[rp.relName] ? lkKey(sr[rp.relName], rp.matchFields) : null;
      if (key == null || key === '') continue;      // no parent in source — leave as-is
      const pid = rp.byKey.get(String(key));
      if (!pid) { rp.unresolved++; continue; }
      p[rp.tf] = pid;
    }
    // W2 — hand-picks are the FINAL word on lookups (after refPairs, so a
    // pick beats by-key matching). Target-side gate mirrors the mapped-field
    // filter above: never PATCH a field the target lacks or can't update.
    const ovForRec = (lkpOv && lkpOv[sr.Id] && typeof lkpOv[sr.Id] === 'object') ? lkpOv[sr.Id] : null;
    if (ovForRec && lkpOvEligible) {
      for (const [sf, pickId] of Object.entries(ovForRec)) {
        const tf = lkpOvEligible[sf];
        if (!tf || !pickId) continue;
        if (tgtUpdMap && tgtUpdMap.get(tf) !== true) continue;
        p[tf] = pickId;
        lkpOvUsed++;
      }
    }
    // Owners: matched name → that user; unmatched → fallback; no fallback → the target's current owner stays
    // untouched. THEN the ✏ typed values: written in place of the source's, under the mapped name; a PII-covered
    // field keeps its masked value. In that order, so an owner picked in the record editor is the one written.
    const valForRec = valOv && valOv[sr.Id] && typeof valOv[sr.Id] === 'object' ? valOv[sr.Id] : null;
    const ot = sftkRecOwnerThenTyped(p, { wantOwners, ownerName: sr.Owner ? sr.Owner.Name : null, ownerBySrc, ownerFallback: nodeFallback, srcOwnerId: sr.OwnerId, queueBySrc: qMap ? qMap.bySrc : null },
      valForRec ? pl => sftkValOvApply(pl, valForRec, fm, tgtUpdOk, sf => piiActive && !plainRow && !!piiRules[String(sf).toLowerCase()]) : null);
    valOvUsed += ot.used; valOvMasked += ot.masked;
    ownerFellBack += ot.fellBack; ownerKept += ot.kept;
    payloads.push(p);
    // History/audit outlive the run — a raw label for a record whose name
    // (or name parts) are under policy would leak the exact data the
    // masking exists to keep out of persistent storage. Fall back to the id.
    const piiNameCovered = piiActive && !plainRow && (
      (srcNameFld && piiRules[srcNameFld.toLowerCase()]) ||
      piiRules['name'] || piiRules['firstname'] || piiRules['lastname']);
    rowMeta.push({ id: tgtId, label: piiNameCovered ? tgtId : ((srcNameFld && sr[srcNameFld]) || sr.Name || tgtId) });
    if (sr && sr.Id) srcByTgt.set(tgtId, sr.Id);
  }

  if (piiActive) {
    warnings.push(`ℹ 🎭 data blending: ${piiCounts.hashed} value(s) written blended, ${piiCounts.nulled} left empty${piiCounts.fixed ? `, ${piiCounts.fixed} set to a fixed value` : ''}${piiCounts.emptied ? ` · ${piiCounts.emptied} covered field(s) the source holds empty were written empty` : ''}`);
    if (piiPlainN) warnings.push(`ℹ 🎭 ${piiPlainN.toLocaleString('en-US')} record(s) ${opts && opts.probe ? 'checked' : 'updated'} with their real values — they are marked as not blended. To blend them, press 🎭 on their rows on the Deploy page (or 🎭 Blend all) and update them again.`);
  }
  // QA 1.1 regression, finding 12: a fallback QUEUE that does not take this object is not "no fallback user set".
  if (typeof sftkRecOwnerWarnings === 'function') {
    warnings.push(...sftkRecOwnerWarnings({ fellBack: ownerFellBack, kept: ownerKept, fallbackId: ownerFallback, nodeFallback, objType, queuesUnread }));
  } else {
    if (ownerFellBack) warnings.push(`⚠ owners: ${ownerFellBack} record(s) reassigned to the fallback user (the owner was not found in the target). To keep the owner of the source, the target needs it: an active user with the same e-mail or name, or a queue with the same API name that takes these records. Then update again`);
    if (ownerKept)     warnings.push(`⚠ owners: ${ownerKept} record(s) kept their current target owner (not found in the target and no fallback user set). Set a fallback user in the deployment's owner settings, or create the missing users in the target, then update again`);
  }

  for (const rp of refPairs) {
    if (rp.unresolved) {
      warnings.push(`⚠ ${rp.sf}: ${rp.unresolved} record(s) point at a ${rp.parentObj} with no match in the target (by ${rp.by}) — left unchanged; insert the parent first or pick a better match field`);
    }
  }

  // W2 — disclose applied hand-picks the way the run engine does, so the
  // user can tell name-matching results from their own overrides.
  if (lkpOvUsed) warnings.push(`🔗 ${lkpOvUsed} lookup value(s) written from hand-picked targets (your Transfer 🔗 picks — they beat name-matching)`);
  // ℹ / ⚠ first: the run log paints a line without one of them as a failure (test/hand-test-findings-1001)
  if (valOvUsed) warnings.push(`ℹ ✏ ${valOvUsed} value(s) typed on the Deploy page written in place of the source's`);
  if (valOvMasked) warnings.push(`⚠ ✏ ${valOvMasked} typed value(s) NOT written — the PII policy covers those fields and wins — to write a typed value there, take the field out of the PII policy first`);

  if (opts && opts.probe) return _recProbeUpdates(objType, payloads, rowMeta, tgtSess, dupFields, warnings, lookupDups);   // 🧪 a dry run: checked and rolled back, nothing below runs

  // The one write discipline (sftk-write.js): Collections' per-record
  // success used to BE "updated" — one re-read of exactly the accepted Ids,
  // comparing each record's OWN written fields (they vary per row — PII
  // masking, lookups, owner reassignment), closes the same gap a PATCH
  // accepted-but-unchanged taught elsewhere.
  const writeFields = [...new Set(payloads.flatMap(p => Object.keys(p).filter(k => k !== 'Id' && k !== 'attributes')))];
  // History's before/after (user 2026-11-07, promised on r/salesforce 2026-11-03): the target's values of the written
  // fields, read just before the write — for EVERY record of the update (owner 2026-11-13: "only 200 records.. not
  // good"; it used to be the first 200), one query per 200 records. Counts-only mode keeps no values, so nothing is
  // read for it; a read that fails leaves "before" unread for its 200, never guessed. The History card keeps the first
  // 200 records by name as before; the full list goes to its own storage key (sftkFcSave) and into the JSON export.
  const keepValues = !(typeof _settings !== 'undefined' && _settings && _settings.countsOnly);
  const beforeById = new Map();
  if (keepValues && writeFields.length) {
    const allIds = payloads.map(x => x.Id).filter(Boolean);
    for (let i = 0; i < allIds.length; i += 200) {
      const ids = allIds.slice(i, i + 200);
      const bq = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true,
        query: `SELECT Id, ${writeFields.join(', ')} FROM ${objType} WHERE Id IN (${ids.map(id => soqlStrLit(id)).join(',')})` });
      if (bq && !bq.error) for (const r of (bq.records || [])) beforeById.set(r.Id, r);
    }
  }
  // confirmed-by: every caller (runReconcile's root/inverse/child overwrite
  // paths) confirms via runReconcile's Proceed/production sftkConfirmDestructive first.
  // history-by: the deployment's own History entry (rollback in studio-undo.js)
  // 2026-11-14: one verified write per 200 (sftkReconcileChunkedWrite) so a later chunk's failure keeps the earlier
  // ones — the merged answer stays index-aligned with `payloads` for the chunks that were accepted (they run in order).
  const dw = await sftkReconcileChunkedWrite(payloads, (part) => sftkWriteVerified({
    describe: `${objType} overwrite`,
    write: () => sendBg({ ...(dupFields || {}), type: 'SF_COLLECTIONS_UPDATE', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, records: part }),
    verify: async (r) => {
      const arr0 = Array.isArray(r) ? r : [];
      const okById = new Map();
      arr0.forEach((x, i) => { if (x && x.success && part[i]) okById.set(part[i].Id, part[i]); });
      if (!okById.size || !writeFields.length) return { ok: true, detail: [] };
      const ids = [...okById.keys()];
      const stale = [];
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const vq = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true,
          query: `SELECT Id, ${writeFields.join(', ')} FROM ${objType} WHERE Id IN (${chunk.map(id => soqlStrLit(id)).join(',')})` });
        if (vq?.error) return { ok: false, text: `${objType} overwrite: accepted by Salesforce, but the org could not be re-read to confirm it (${vq.error})` };
        for (const rec of (vq.records || [])) {
          const want = okById.get(rec.Id);
          const mism = Object.keys(want).filter(k => k !== 'Id' && k !== 'attributes' && !sftkSameWritten(rec[k], want[k]));
          if (mism.length) stale.push(rec.Id);
        }
      }
      return stale.length
        ? { ok: false, detail: stale, text: `${objType} overwrite: accepted by Salesforce, but ${stale.length} record(s) still show a different value` }
        : { ok: true, detail: [] };
    },
  }), sftkMergeArr);
  const res = dw.accepted ? dw.raw : { error: dw.raw?.error || dw.text };
  const arr = Array.isArray(res) ? res : [];
  const staleSet = new Set(Array.isArray(dw.detail) ? dw.detail : []);
  const ok = arr.filter((r, i) => r.success && !(payloads[i] && staleSet.has(payloads[i].Id))).length;
  const errors = [...warnings, ...ovwErrors];
  if (!dw.accepted) errors.push(`${objType}: ${dw.raw?.error || dw.text}`);
  else if (!dw.ok) errors.push(dw.text);
  // Per-record outcomes with labels — History renders both as links:
  // updated → the target record; failed update → also the target record
  // (it exists — the PATCH was refused), with the error on hover.
  const updatedRecords = [];
  const failedRecords  = [];
  arr.forEach((r, i) => {
    if (!rowMeta[i]) return;
    const stale = r.success && payloads[i] && staleSet.has(payloads[i].Id);
    if (r.success && !stale) {
      const changes = keepValues ? sftkFieldChanges(beforeById.get(payloads[i].Id), payloads[i], piiTgtFields) : null;
      if (updatedRecords.length < 200) updatedRecords.push(keepValues ? { ...rowMeta[i], changes } : rowMeta[i]);
      // every updated record's changes, for the export — no cap
      if (keepValues && changes && Object.keys(changes).length) (window._sftkRunFieldChanges || (window._sftkRunFieldChanges = [])).push({ object: objType, id: rowMeta[i].id, label: rowMeta[i].label || rowMeta[i].id, changes });
    }
    else if (failedRecords.length < 200) {
      failedRecords.push({ ...rowMeta[i], error: stale ? 'accepted by Salesforce, but the org still shows a different value' : (r.errors || []).map(e => (typeof sftkOrgWords === 'function' ? sftkOrgWords(e.message) : e.message)).join('; ') });
    }
  });
  // Dedupe identical per-record failures — 20 rows all failing with the same
  // "No such column 'X'" should read as ONE line with a count, not a wall.
  const failCounts = new Map();
  for (const [i, r] of arr.entries()) {
    const stale = r.success && payloads[i] && staleSet.has(payloads[i].Id);
    if (r.success && !stale) continue;
    const m = stale ? `${objType}: accepted by Salesforce, but the org still shows a different value` : `${objType}: ${(r.errors || []).map(e => (typeof sftkOrgWords === 'function' ? sftkOrgWords(e.message) : e.message)).join('; ')}`;
    failCounts.set(m, (failCounts.get(m) || 0) + 1);
  }
  for (const [m, c] of failCounts) errors.push(c > 1 ? `${m}  (×${c})` : m);
  // 2026-11-14: records whose batch was refused (or never sent after it) have no answer — they count as failed, never
  // as nothing (a refused write used to give failed = 0 and a green "Updated 0").
  for (let i = arr.length; i < payloads.length; i++) {
    if (rowMeta[i] && failedRecords.length < 200) failedRecords.push({ ...rowMeta[i], error: 'not confirmed — its batch of 200 was refused, or not sent after a refused batch; rescan to see its value' });
  }
  return { ok, failed: payloads.length - ok, errors, updatedRecords, failedRecords, srcByTgt, ...(lookupDups.length ? { lookupDups } : {}) };
}

// ═════════════════════════════════════════════════════════════════════════
// W2-UI — per-record lookup overrides (user 2026-08-07: "select lookups
// manually for every lookup of the record… for every record and for
// multiple org targets"). Stored at node.lookupOverrides[orgKey][srcId]
// [FieldApi] = target record Id. The engine reads them as Priority 0 in
// its payload builder (background.js) and profile export strips them —
// they're org-local target ids. Keys match by org IDENTITY (sftkOrgKey)
// on both the read and write side, so casing/alias drift can't fork or
// orphan a bucket.

// The per-source-record map for tgtOrgUrl, or null. Mirrors the engine's
// reader exactly: any stored key resolving to the same org identity counts.
// WHO OWNS THE RECORD, IN BOTH ORGS (owner 2026-11-19: "when you click data deployment record and look for the owner
// field, we will not see who is the owner in the target" · "what about owners in the record?"). The owner is left out
// of the field compare on purpose when the deployment does not copy owners (a different owner there is expected, and
// listing it as a difference kept every record "changed" for ever) — so the window never said who owns the record.
// It says it now, in one line above the fields, with what the deployment does about it. PURE.
//   o: { src, tgt (owner names; '' = not read), mode: 'match' | 'skip', fallbackName, srcLabel, tgtLabel,
//        srcIsQueue (the source owner is a queue), fallbackIsQueue (the deployment's fallback is a queue) }
// A queue is matched by its API name and only where it takes the object, and a fallback queue is used only where it
// takes the object (sftkRecOwnerThenTyped, sftkOwnerFallbackFor) — the line said "the user that matches" and "the
// fallback user" for both (QA 1.1 regression, finding 20).
function sftkOwnerLineText(o) {
  const x = o || {}, src = String(x.src || ''), tgt = String(x.tgt || '');
  if (!src && !tgt) return '';
  const sl = x.srcLabel || 'the source', tl = x.tgtLabel || 'the target';
  const who = `${src ? `${src} in ${sl}` : `not read in ${sl}`} · ${tgt ? `${tgt} in ${tl}` : `not read in ${tl}`}`;
  if (x.mode !== 'match') return `${who}. This deployment does not copy owners — the record keeps ${tgt || 'its owner'} in ${tl}.`;
  if (src && tgt && src.toLowerCase() === tgt.toLowerCase()) return `${who}. The same owner on both sides.`;
  // the builder stores a queue's name as "<Name> (queue)" (studio-builder.js, qOpt): said once, not twice
  const fbRaw = String(x.fallbackName || ''), QS = ' (queue)';
  const fbQName = fbRaw.endsWith(QS) && fbRaw.length > QS.length ? fbRaw.slice(0, -QS.length) : fbRaw;
  const fb = !x.fallbackName ? 'no fallback user is set, so the owner there stays as it is'
    : x.fallbackIsQueue ? `the fallback queue ${fbQName} when it takes this object (otherwise the owner there stays as it is)`
    : `the fallback user ${x.fallbackName}`;
  const given = x.srcIsQueue
    ? `the queue in ${tl} with the same API name as ${src || 'the source queue'}, when that queue takes this object`
    : `the user in ${tl} that matches ${src || 'the source owner'}`;
  return `${who}. This deployment matches owners: on ▶ Deploy the record is given ${given} — when there is none, ${fb}.`;
}
// The two owners, read from the two orgs. A detail record of a master-detail has no owner of its own: then nothing.
async function sftkOwnerLineFetch(prof, obj, srcId, tgtId) {
  try {
    const all = _buildAllSessions();
    const one = async (url, id) => {
      const sess = _resolveSession(url, all);
      if (!sess || !sess.sid || !id) return { name: '', isQueue: false };
      // OwnerId: read only, tells a queue (00G) from a user
      const q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true,
        query: `SELECT OwnerId, Owner.Name FROM ${obj} WHERE Id = '${String(id).replace(/[^A-Za-z0-9]/g, '')}' LIMIT 1` });
      const r = q && !q.error && q.records && q.records[0];
      return { name: (r && r.Owner && r.Owner.Name) || '', isQueue: /^00G/.test(String((r && r.OwnerId) || '')) };
    };
    const [src, tgt] = await Promise.all([one(prof.sourceOrg, srcId), one(prof.targetOrg, tgtId)]);
    const om = prof.ownerMapping || {};
    const fbIsQueue = /^00G/.test(String(om.fallbackUserId || ''));
    return sftkOwnerLineText({ src: src.name, tgt: tgt.name, mode: om.mode === 'match' ? 'match' : 'skip',
      fallbackName: om.fallbackUserName || (om.fallbackUserId ? 'saved in this deployment' : ''),   // an id with no stored name is still a fallback
      srcIsQueue: src.isQueue, fallbackIsQueue: fbIsQueue,
      srcLabel: orgLabel(prof.sourceOrg || ''), tgtLabel: orgLabel(prof.targetOrg || '') });
  } catch (_) { return ''; }
}
// The field-by-field compare opens in a WIDE modal, never inside a column
// (user 2026-09-16: "you can't see the field values because it's too
// small"). Root and child rows share it. `prof` is the profile — or, for a
// child row, a view of it whose tree is the child node — so field mapping,
// lookups and the per-field push all read the right node.
async function sftkOpenDriftCompare(prof, obj, srcId, tgtId, srcFields, tgtFields, keyLabel, fallbackFields, editable, sideBySide) {
  // editable (2026-10-27, user: "also here. i want all the fields to be editable"): the whole record's
  // values editor from the header, and from any row's ✏ on that field — written by ▶ Deploy as an update
  const canEdit = !!editable && typeof sftkOpenValueEditor === 'function' && prof && prof.tree;
  // the side-by-side window is one button away from the record window, and back
  const openEditor = focus => sftkOpenValueEditor(prof, obj, prof.tree, [srcId], tgtId, keyLabel || srcId, 'chg', null, { focus,
    compare: () => sftkOpenDriftCompare(prof, obj, srcId, tgtId, srcFields, tgtFields, keyLabel, fallbackFields, editable, true) });
  // A record that can be edited opens in the SAME window as a record to insert: every writable field, the source's
  // and the target's value, and the box it is written with; the differing fields first (owner 2026-12-06: "why i
  // can't see all the values and change them here? like when i click record on insert. it looks different").
  if (canEdit && !sideBySide) return openEditor('');
  showModal(`
    <div class="ds-modal-header">▸ ${esc(obj)} · ${esc(keyLabel || srcId)}
      <span class="ds-dc-modal-sub">${esc(orgLabel(prof.sourceOrg || ''))} (source) vs ${esc(orgLabel(prof.targetOrg || ''))} (target)</span>
      ${canEdit ? '<button class="ds-btn ds-btn-xs" id="dsDcEditVals" title="Every writable field of this record, with the value it is written with on ▶ Deploy — type a value to write it instead of the source&#39;s">✏ Edit values — all the record\'s fields</button>' : ''}
      <button class="ds-btn ds-btn-xs ds-dc-modal-close" data-dsaction="closeModal" title="Close">✕</button>
    </div>
    <div class="ds-modal-body ds-dc-modal-body"><div class="ds-drift-compare-loading ds-rec-opening">${window.sftkCat ? window.sftkCat('Reading the record in both orgs…') : 'Loading…'}</div></div>`);
  const box = eid('dsModalBox');
  const body = box ? box.querySelector('.ds-dc-modal-body') : null;
  if (!body) return;
  if (canEdit) eid('dsDcEditVals')?.addEventListener('click', () => openEditor(''));
  const ownerP = sftkOwnerLineFetch(prof, obj, srcId, tgtId);   // beside the fields: it never delays them
  const res = await fetchDriftRowDetail(prof, obj, srcId, tgtId, srcFields, tgtFields);
  if (!body.isConnected) return;   // closed while loading
  if (res.error) {
    // Fall back to the scan-time answer when the live fetch can't run.
    const fieldsNote = (fallbackFields || []).length
      ? `<div class="ds-drift-compare-fallback">At the last scan these field(s) differed: <strong>${esc(fallbackFields.join(', '))}</strong></div>`
      : '';
    body.innerHTML = `${fieldsNote}<div class="ds-drift-compare-err">⚠ ${esc(res.error)}</div>`;
    return;
  }
  // selectable: ticked fields (lookups included) push straight onto THIS
  // target record — the refetch repaints from live values so a fixed field
  // never keeps showing as drifted.
  const paint = r => {
    body.innerHTML = '<div class="ds-dc-owner" id="dsDcOwner" hidden></div>' + renderDriftCompareTable(r.srcRec, r.tgtRec, srcFields, tgtFields, r.lookupMap || {}, r.types || null, { selectable: true, editable: canEdit });
    ownerP.then(text => { const el = body.querySelector('#dsDcOwner'); if (el && text) { el.textContent = `👤 Owner — ${text}`; el.hidden = false; } });
    // A synced record has no differing rows — then the matching fields ARE the
    // answer, so show them instead of a folded line (user 2026-09-21).
    if (!body.querySelector('.ds-dc-diff')) body.querySelector('details.ds-dc-fold')?.setAttribute('open', '');
    body.querySelectorAll('[data-dc-edit]').forEach(b => b.addEventListener('click', () => openEditor(b.dataset.dcEdit)));
    sftkWireDriftCompare(body, prof, obj, srcId, tgtId, async () => {
      const fresh = await fetchDriftRowDetail(prof, obj, srcId, tgtId, srcFields, tgtFields);
      if (!fresh.error && body.isConnected) paint(fresh);
    });
  };
  paint(res);
}

// PURE. The Person Account contacts line — what happened to them, in words.
//   pa: scan.personContacts = { src, tgt, synced, waiting, follows, targetOnly }
function sftkPaContactsLine(pa, srcLabel, tgtLabel) {
  if (!pa || !(pa.src || pa.tgt)) return '';
  const parts = [];
  if (pa.synced)     parts.push(`${pa.synced} synced (listed under 🟢 Synced, tagged 👤)`);
  if (pa.waiting)    parts.push(`${pa.waiting} arrive with their Person Account — never inserted on their own`);
  if (pa.follows)    parts.push(`${pa.follows} differ — they follow their Account: resolve the Account's 🟡 Changed row`);
  if (pa.targetOnly) parts.push(`${pa.targetOnly} exist only in ${tgtLabel} — delete the Person Account, not its contact`);
  return `👤 Person Account contacts (${pa.src} in ${srcLabel}, ${pa.tgt} in ${tgtLabel}): ${parts.length ? parts.join(' · ') : 'none matched'}. Salesforce creates and owns them, so they are never offered for insert, update or delete.`;
}

function sftkLkpOvBucket(node, tgtOrgUrl) {
  const all = node?.lookupOverrides;
  if (!all || typeof all !== 'object') return null;
  const want = sftkOrgKey(tgtOrgUrl);
  for (const [k, v] of Object.entries(all)) {
    if (sftkOrgKey(k) === want && v && typeof v === 'object') return v;
  }
  return null;
}

function sftkLkpOvGet(node, tgtOrgUrl, srcId) {
  const b = sftkLkpOvBucket(node, tgtOrgUrl);
  return (b && b[srcId] && typeof b[srcId] === 'object') ? b[srcId] : {};
}

// Write one override. Reuses an existing bucket whose key matches the
// target's identity — never forks two buckets for one org; the first
// write for an org creates the bucket under the canonical key.
function sftkLkpOvSet(node, tgtOrgUrl, srcId, field, tgtId) {
  if (!node || !srcId || !field || !tgtId) return;
  if (!node.lookupOverrides || typeof node.lookupOverrides !== 'object') node.lookupOverrides = {};
  const all = node.lookupOverrides;
  const want = sftkOrgKey(tgtOrgUrl);
  let key = Object.keys(all).find(k => sftkOrgKey(k) === want);
  if (!key) key = want;
  const bucket = all[key] = (all[key] && typeof all[key] === 'object') ? all[key] : {};
  const rec = bucket[srcId] = (bucket[srcId] && typeof bucket[srcId] === 'object') ? bucket[srcId] : {};
  rec[field] = tgtId;
}

// Remove one override and prune every branch it leaves empty — a profile
// with no picks carries no lookupOverrides key at all.
function sftkLkpOvClear(node, tgtOrgUrl, srcId, field) {
  const all = node?.lookupOverrides;
  if (!all || typeof all !== 'object') return;
  const want = sftkOrgKey(tgtOrgUrl);
  for (const k of Object.keys(all)) {
    if (sftkOrgKey(k) !== want) continue;
    const bucket = all[k];
    if (bucket && bucket[srcId] && typeof bucket[srcId] === 'object') {
      delete bucket[srcId][field];
      if (!Object.keys(bucket[srcId]).length) delete bucket[srcId];
    }
    if (bucket && typeof bucket === 'object' && !Object.keys(bucket).length) delete all[k];
  }
  if (!Object.keys(all).length) delete node.lookupOverrides;
}

// Reference fields a hand-pick can actually STEER. The engine skips audit
// fields, resolves OwnerId through owner matching and RecordTypeId through
// the RT map — a pick on those would be stored and silently ignored, so
// they're not offered.
function sftkLkpRefFields(descFields) {
  const ENGINE_OWNED = new Set(['Id', 'OwnerId', 'CreatedById', 'LastModifiedById', 'RecordTypeId']);
  return (descFields || []).filter(f =>
    f && f.type === 'reference' && f.createable &&
    !ENGINE_OWNED.has(f.name) && (f.referenceTo || []).length > 0);
}

// SOQL LIKE-literal escape: quote + backslash plus the LIKE wildcards.
function sftkLkpSoqlLike(term) {
  return String(term || '').replace(/([\\'%_])/g, '\\$1');
}

// History cap for failed-record lists (user 2026-08-10: "Retry failed (200)"
// on a 401-failure run — 201 records had NO retry path). Detail is what
// costs storage, ids are cheap: keep the first 200 entries rich (error,
// label, captured field values) and store the remainder as BARE ID STRINGS
// up to the engine's own 2000 cap. The History consumer already reads both
// shapes (`typeof f === 'string' ? f : f.id`), so Retry covers everything
// while storage stays sane. PURE — unit-tested.
function sftkCapFailedIds(list, richCap, idCap) {
  const rc = Number(richCap) > 0 ? Math.floor(Number(richCap)) : 200;
  const ic = Number(idCap) > 0 ? Math.floor(Number(idCap)) : 2000;
  const arr = Array.isArray(list) ? list : [];
  if (arr.length <= rc) return arr.slice();
  return [
    ...arr.slice(0, rc),
    ...arr.slice(rc, ic).map(f => (typeof f === 'string' ? f : (f && f.id) || null)).filter(Boolean),
  ];
}

// ═════════════════════════════════════════════════════════════════════════
// ⛓ PARENT-GAP ADVISOR (user 2026-08-09: "How can we suggest this operation
// to the user if we recognize this pattern?"). The recognizable pattern:
// the scanned object has a lookup whose referenced object has ZERO records
// in the target org — every name-bridge must resolve nothing, and when the
// field is also required in the target, every insert is doomed (tonight's
// 401 × "Required field missing"). Probe once per scan (one LIMIT-1 query
// per referenced object), cache the verdict, and offer the fix as ONE
// CLICK: an ephemeral parents-first deployment on the same org pair,
// opened straight in Transfer with its missing records pre-selected (the
// ring / tree-diff ephemeral recipe). Advisory only — any failure inside
// leaves the page untouched.
// The duplicate-name warning: WHO they are (linked in both orgs — user
// 2026-08-10 "where are the records", 2026-09-21 "who are they?") and WHAT to
// do about it, in the order that is safe (user 2026-09-21: "What operations we
// can suggest in order to fix"). Shared by ⚖ Transfer and the Deploy view.
// Buttons carry data-rec-dupfix; each page wires them (sftkRecWireDupFix).
function sftkRecDupsHtml(scan, p, objLabel, childPath) {
  const child = !!objLabel;   // a child object's card: the merge tab, Match review and Stamp identity act on the root object only
  const ex = (scan && scan.dupKeys && scan.dupKeys.examples) || [];
  if (!scan || !scan.dupKeys || !scan.dupKeys.rows) return '';
  const key = k => esc(typeof sftkMatchKeyLabel === 'function' ? sftkMatchKeyLabel(k) : String(k ?? ''));
  const rl = (org, id, i) => `<a href="${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view" target="_blank" rel="noopener" class="ds-lkpo-vallink" title="${esc(id)}">copy ${i + 1}</a>`;
  // which side an org is, beside its name (owner 2026-11-22)
  const role = (org, side) => `<span class="ds-role ds-role-${side}">${side === 'src' ? 'source' : 'target'}</span> ${esc(orgLabel(org))}`;
  const rows = ex.map(e => {
    const parts = [];
    if ((e.src || []).length > 1) parts.push(`${e.src.length}× in ${role(p.sourceOrg, 'src')}: ${e.src.map((id, i) => rl(p.sourceOrg, id, i)).join(' · ')}`);
    if ((e.tgt || []).length > 1) parts.push(`${e.tgt.length}× in ${role(p.targetOrg, 'tgt')}: ${e.tgt.map((id, i) => rl(p.targetOrg, id, i)).join(' · ')}`);
    return `<div class="ds-rec-dup-row">“<strong>${key(e.key)}</strong>” ${parts.join(' and ')}</div>`;
  }).join('');
  const more = (scan.dupKeys.keys || []).length > ex.length ? `<div class="ds-rec-dup-note">Showing ${ex.length} of ${(scan.dupKeys.keys || []).length} duplicated name(s).</div>` : '';
  const saved = !p.ephemeral && !!p.id;
  // Match review only has something to do when BOTH unmatched buckets hold rows
  // (user 2026-09-21: followed the advice, the dialog was empty).
  const unS = (scan.missingInTarget || []).length, unT = (scan.onlyInTarget || []).length;
  const n = ((scan.dupKeys.keys || []).length || ex.length).toLocaleString('en-US');
  const nAmb = (scan.ambiguous || []).length;
  const oneSided = ex.some(e => !((e.src || []).length && (e.tgt || []).length));
  // one line, then the copies and the way out under a fold (user 2026-10-25: "make this tab more readable and
  // easier to understand" / "here we don't offer to merge them")
  return `<div class="ds-rec-dups">
      <div class="ds-rec-dup-head">⚠ <b>${objLabel ? `${esc(objLabel)}: ` : ''}${n} name${n === '1' ? '' : 's'} used by more than one record</b> — the scan never guesses which copy is which.</div>
      <details class="ds-rec-dup-more"><summary>the copies, and what to do</summary>
      <div class="ds-rec-dup-rows">${rows}</div>${more}
      <div class="ds-rec-dup-fix"><b>What to do</b>
        <ol>
          <li><b>The same record, entered more than once? Merge the copies.</b> ${child
            ? (childPath
              ? `<button class="ds-btn ds-btn-xs" data-dep-tab-go="amb" data-dep-tab-obj="${esc(childPath)}" title="Opens the ⚠ Needs a decision tab of ${esc(objLabel)}">🔀 Show them with their merge</button> Every name above is listed there, with what the scan did with each copy and its merge.`
              : 'Merge them in Salesforce (the links above open each copy), then 🔄 Refresh state.')
            : `<button class="ds-btn ds-btn-xs" data-dep-tab-go="amb" title="Opens the ⚠ Needs a decision tab of the Deploy page">🔀 Show them with their merge</button> You choose the record that stays and the values it keeps.${nAmb && oneSided ? ' Names both orgs hold come first, as questions; names only one org holds are listed under them.' : ''}`}</li>
          <li><b>Different records with the same name? Add a field to the matching rule</b>, so they can be told apart — Name and Email, Name and billing city. ${saved ? `<button class="ds-btn ds-btn-xs" data-dsaction="editProfile" data-arg="${esc(p.id)}" title="Opens this deployment in the builder — Pick Records, the matching rule">✏ Change the matching rule</button>` : '<span class="ds-lkp-hint">Save this pair as a deployment to change its matching rule.</span>'}</li>
          ${!child && unS && unT ? `<li><b>Or say which is which by hand.</b> <button class="ds-btn ds-btn-xs" data-rec-dupfix="review" title="Pick, for each unmatched source record, the target record it really is — remembered for this org pair">🔗 Match review</button> pairs the ${unS.toLocaleString('en-US')} unmatched source record${unS === 1 ? '' : 's'} with the ${unT.toLocaleString('en-US')} unmatched target record${unT === 1 ? '' : 's'}.</li>` : ''}
          ${!child ? `<li><b>When the pairs are right, keep them.</b> <button class="ds-btn ds-btn-xs" data-rec-dupfix="stamp" title="Writes each source record's Id into SFTK_ID__c on its matched target record — future scans match on that, whatever the names are">🪪 Stamp identity</button> writes each source record’s Id onto its target record, so later scans match on that and not on the name. <i>Do this last</i>: while copies are still mixed up, it would fix the wrong pairs in place.</li>` : ''}
        </ol>
      </div>
      </details>
    </div>`;
}
function sftkRecWireDupFix(root, p, scan) {
  (root || document).querySelectorAll('[data-rec-dupfix]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    if (b.dataset.recDupfix === 'review') openMatchReview(p);
    else if (b.dataset.recDupfix === 'stamp') reconcileStampPairs(p, scan);
  }));
}

// Engine settings live ON THE PROFILE (the engine reads profile.apiMode /
// batchSize / threads at run start). For an ephemeral chooser pair, mirror
// onto the REAL profile via _ringOf so the choice survives the session.
async function sftkRecEnginePersist(p) {
  const realP = p._ringOf?.profileId ? _profiles.find(x => x.id === p._ringOf.profileId) : null;
  if (realP) {
    if (p.apiMode) realP.apiMode = p.apiMode; else delete realP.apiMode;
    if (p.batchSize) realP.batchSize = p.batchSize; else delete realP.batchSize;
    if (p.threads) realP.threads = p.threads; else delete realP.threads;
  }
  try { await storageSaveProfiles(); } catch (_) {}
}
// One engine setting, the SAME rules the classic controls apply: auto = no
// key; batch size 1–200 with 200 the implicit default; threads 1–6 with 1 the
// implicit default. Returns the value actually stored.
async function sftkRecSetEngine(p, key, raw) {
  let out;
  if (key === 'apiMode') { if (raw === 'sync' || raw === 'bulk') p.apiMode = raw; else delete p.apiMode; out = p.apiMode || 'auto'; }
  else if (key === 'batchSize') { const n = Math.max(1, Math.min(200, parseInt(raw, 10) || 200)); if (n === 200) delete p.batchSize; else p.batchSize = n; out = n; }
  else if (key === 'threads') { const n = Math.max(1, Math.min(6, parseInt(raw, 10) || 1)); if (n === 1) delete p.threads; else p.threads = n; out = n; }
  else if (key === 'duplicateRules') { if (raw === 'bypass') p.duplicateRules = 'bypass'; else delete p.duplicateRules; out = p.duplicateRules || 'respect'; }
  await sftkRecEnginePersist(p);
  return out;
}

// PURE. What the Engine and the Duplicate rules choice mean together, said on the page
// (user 2026-10-16: "make sure the reconcile window says it when we choose bulk api").
// Bulk API 2.0 has no header to bypass duplicate rules: a Bypass run is written through
// synchronous Collections calls whatever the Engine says (background.js, dupBypass), and
// batch size and threads apply again. null = nothing worth a line.
function sftkEngineNote(p) {
  const mode = (p && (p.apiMode === 'sync' || p.apiMode === 'bulk')) ? p.apiMode : 'auto';
  const bypass = !!(p && p.duplicateRules === 'bypass');
  const thr = (p && Number(p.bulkThreshold) > 0) ? Number(p.bulkThreshold) : 2000;
  if (mode === 'bulk' && bypass) return { kind: 'warn', text: 'Bypass is chosen, and Bulk API 2.0 cannot bypass duplicate rules — this deployment is written through synchronous Collections calls instead, so batch size and threads apply.' };
  if (mode === 'bulk') return { kind: 'info', text: 'Bulk API 2.0 runs the target’s duplicate rules and cannot bypass them: a record a rule blocks is refused and named. Choosing Bypass moves the deployment to Collections calls.' };
  if (mode === 'auto' && bypass) return { kind: 'info', text: `Bypass keeps every object on Collections calls, also at or above ${thr.toLocaleString('en-US')} records — Bulk API 2.0 cannot bypass duplicate rules.` };
  return null;
}

// ── Parents-first: the shared data side (classic advisor + Deploy view) ──
// PURE. Where one parent object stands for this org pair.
//   g:  { empty }                       from the LIMIT-1 probe
//   vd: { missing, changed, at } | null from the session verdict map
function sftkParentStepState(g, vd) {
  // The SOURCE has none of this object → no record can point at one → it is
  // not a gap, whatever the target holds (user 2026-09-21: sent to "deploy
  // Individual first" with 0 Individuals in both orgs).
  if (g && g.srcCount === 0) return 'notneeded';
  if (g && g.empty) return 'empty';
  if (!vd) return 'unknown';
  // 2026-11-15: ambiguous keys are not 'done' — the Builder chip and the journey banner already said
  // "lookups are refused until resolved" for the verdict this page showed as "✓ in sync".
  return (!vd.missing && !vd.changed && !vd.ambiguous) ? 'done' : 'behind';
}

// Which objects OUTSIDE this deployment does `objType` point at, and does the
// target hold any of them? One LIMIT-1 probe per referenced object; an
// unknowable probe says nothing rather than guess. `probeCache` (optional) lets
// a caller that walks several objects probe each referenced object once.
async function sftkParentGapsFor(objType, desc, tdesc, treeObjs, tgtSess, probeCache) {
  const seen = new Set(); const parents = [];
  for (const f of sftkLkpRefFields(desc?.fields)) {
    const refObj = (f.referenceTo || [])[0];
    if (!refObj || treeObjs.has(refObj) || seen.has(refObj)) continue;
    seen.add(refObj);
    let empty;
    if (probeCache && probeCache.has(refObj)) empty = probeCache.get(refObj);
    else {
      const probe = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
        _suppressError: true, query: `SELECT Id FROM ${refObj} LIMIT 1` });
      empty = probe?.error ? null : !(probe?.records || []).length;
      if (probeCache) probeCache.set(refObj, empty);
    }
    if (empty === null) continue;   // unknowable → say nothing rather than guess
    const tf = (tdesc?.fields || []).find(x => x.name === f.name);
    parents.push({ field: f.name, refObj, empty, required: !!tf && tf.nillable === false });
  }
  return parents;
}

// EVERY object of the deployment (root, children, grandchildren) with the
// outside objects it points at — the Deploy view's "Start with parents first".
async function sftkParentOrderFor(p) {
  await sftkParentSyncLoad();
  const all = _buildAllSessions();
  const srcSess = _resolveSession(p.sourceOrg, all), tgtSess = _resolveSession(p.targetOrg, all);
  if (!srcSess?.sid || !tgtSess?.sid) return { offline: true, objects: [] };
  const objects = [];
  (function walk(node, path, depth, parentObj) {
    if (!node) return;
    const obj = node.objectType || node.childSObject;
    if (obj) objects.push({ pathKey: path.join('.'), obj, depth, parentObj, parents: [] });
    (node.children || []).forEach((c, i) => walk(c, [...path, i], depth + 1, obj));
  })(p.tree, [], 0, null);
  const treeObjs = new Set(objects.map(o => o.obj));
  const probeCache = new Map();
  for (const o of objects) {
    let desc = null, tdesc = null;
    try { desc = await describe(o.obj, srcSess.orgUrl, srcSess.sid); } catch (_) { desc = null; }
    try { tdesc = await describe(o.obj, tgtSess.orgUrl, tgtSess.sid); } catch (_) { tdesc = null; }
    try { o.parents = await sftkParentGapsFor(o.obj, desc, tdesc, treeObjs, tgtSess, probeCache); } catch (_) { o.parents = []; }
  }
  // How many of each parent object the SOURCE holds — one COUNT() per object.
  // 0 means nothing can point at one; the number also decides whether the
  // page may check alignment on its own or should ask first. null = unknown.
  const counts = new Map();
  for (const o of objects) for (const g of o.parents) {
    if (!counts.has(g.refObj)) {
      const c = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: srcSess.orgUrl, sid: srcSess.sid,
        _suppressError: true, query: `SELECT COUNT() FROM ${g.refObj}` });
      counts.set(g.refObj, (c && !c.error && Number.isFinite(c.totalSize)) ? c.totalSize : null);
    }
    g.srcCount = counts.get(g.refObj);
  }
  // 2026-11-14: what each OUTSIDE parent object itself points at among the other outside parents. The card
  // listed them in first-seen order, so PricebookEntry was offered as '← next' above Product2 and its journey
  // run failed (every insert refused: its Product2 was not in the target yet). One describe per parent object;
  // a describe that fails leaves that object without known parents (first-seen order, as before).
  const outside = new Set(); for (const o of objects) for (const g of o.parents) outside.add(g.refObj);
  const parentDeps = {};
  for (const refObj of outside) {
    let d = null;
    try { d = await describe(refObj, srcSess.orgUrl, srcSess.sid); } catch (_) { d = null; }
    const own = [];
    for (const f of sftkLkpRefFields(d?.fields)) {
      if ((f.referenceTo || []).length !== 1) continue;   // a polymorphic lookup (WhoId…) names no one object it needs
      const r = f.referenceTo[0];
      if (r !== refObj && outside.has(r) && !own.includes(r)) own.push(r);
    }
    if (own.length) parentDeps[refObj] = own;
  }
  return { offline: false, objects, parentDeps };
}

// One background alignment check of a parent object: scan it across this org
// pair and deposit the verdict. Never throws.
// matchField (2026-10-27): the field the deployment's lookups resolve this parent by — the check aligns by
// the same key the run will use, and the verdict keeps the aligned pairs so the page can show WHICH
// source record lands on WHICH target record (user: "a view of the aligned parents and by what key").
const SFTK_PARENT_PAIRS_MAX = 300;
let _parentVerifyLastError = '';   // why the last check could not run — the page says it on the step
async function sftkParentVerifyOne(p, refObj, matchField) {
  try {
    _parentVerifyLastError = '';
    const by = matchField || 'Name';
    // "LastName + FirstName" (sftkDeployParentMatchFields): a key of several fields — the check aligns by all of them
    const byFields = String(by).split(' + ').map(x => x.trim()).filter(Boolean);
    const eph = { id: `chk_${Date.now()}`, name: `${refObj} check`,
      sourceOrg: p.sourceOrg, targetOrg: p.targetOrg, ephemeral: true,
      scanConfig: { matchField: byFields[0] || 'Name', compareFields: [] },
      tree: { objectType: refObj, where: '', children: [], ...(byFields.length > 1 ? { matching: { strategy: 'composite', fields: byFields, normalize: {} } } : {}) } };
    const res = await runDiffScan(eph);
    if (res?.error) { _parentVerifyLastError = String(res.error); return false; }
    sftkParentSyncPut(p.sourceOrg, p.targetOrg, refObj, {
      missing: (res.missingInTarget || []).length,
      changed: (res.changed || []).length,
      extra:   (res.onlyInTarget || []).length, ambiguous: (res.ambiguous || []).length,
      at:      res.runAt || new Date().toISOString(),
      ...sftkParentPairsOf(res, by),
    });
    return true;
  } catch (e) { _parentVerifyLastError = (e && e.message) || String(e); return false; }
}

// PURE. The aligned pairs of a parent check, capped: { by, aligned, pairs: [{ key, src, tgt, changed }] }
function sftkParentPairsOf(res, by) {
  const same = (res && res.identical) || [], chg = (res && res.changed) || [];
  const all = [...same.map(r => ({ key: r.matchKey, src: r.sourceId, tgt: r.targetId, changed: false })),
               ...chg.map(r => ({ key: r.matchKey, src: r.sourceId, tgt: r.targetId, changed: true }))].filter(x => x.src && x.tgt);
  return { by: by || 'Name', aligned: all.length, pairs: all.slice(0, SFTK_PARENT_PAIRS_MAX) };
}

// The one-click journey: scan the parent object across this pair and open it,
// stamped so the page offers "Continue to <child>" once it is aligned (user
// 2026-08-10: "we deployed the parents. now we need to be able to deploy the
// childrens"). Returns false when the scan failed.
// The engine's `errors` list carries NOTES too — lines marked ℹ / 🔗 / 📎 / ⚠
// (the 'ℹ ' contract in background.js finalErrors). They are information, and
// painting them as red ❌ made a run read as broken (user 2026-09-30: after one
// real DUPLICATES_DETECTED line, the Bulk-API choice, the person-account note
// and the lookups disclosure all wore ✕). Same split sftkFriendlyError makes.
// Every refused record BY NAME, under its reason (owner 2026-11-11, on a dry run of the packaged-object tree: "we need
// to say why they are refused" — the log said "3 refused" and showed one reason of two). From the engine's summary:
// failedSourceIds = [{ id, label, error }]. One line per reason, the records it stopped after it.
const _recRefusedShown = new Set();
// WHAT refused a record, from Salesforce's own status code and message (owner 2026-11-13, on a dry run: "why we dont
// say its a validation rule?" · "there can be many different scenarios of failure" · "we need to show the error from
// salesforce somehow"). PURE. rules: [{ name, message }] — the target's active validation rules on this object.
//   → { what, by } — what kind of thing refused, and its name when Salesforce or the org's rules give one
// PURE. A message of Salesforce as its author wrote it: the API returns " ' < > & HTML-escaped (2026-12-06).
function sftkUnescapeSf(x) {
  const ENT = { '&quot;': '"', '&#34;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };
  return String(x == null ? '' : x).replace(/&(?:quot|apos|lt|gt|amp|#34|#39);/g, m => ENT[m]);
}
function sftkRefusalSource(code, why, rules) {
  const c = String(code || ''), w = String(why || '');
  const is = (re) => re.test(c) || re.test(w);
  // Salesforce returns a rule's message HTML-escaped (a quote mark comes back as &quot;), the rule's own metadata does
  // not: both sides are read unescaped, or a rule whose message holds " < > & ' is taken for a flow's error (found
  // 2026-12-06 on Animal Shelter Starter's Check_that_only_one_lookup_is_populated, whose message ends in a quote mark)
  const ENT = { '&quot;': '"', '&#34;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };
  const norm = x => String(x || '').replace(/&(?:quot|apos|lt|gt|amp|#34|#39);/g, m => ENT[m]).replace(/\s+/g, ' ').trim().toLowerCase();
  if (is(/DUPLICATES_DETECTED/)) return { what: 'a duplicate rule', by: '' };
  if (is(/CANNOT_EXECUTE_FLOW_TRIGGER/)) { const m = /[“"]([^”"]+)[”"] (?:process|flow)/i.exec(w); return { what: 'a record-triggered flow that failed', by: m ? m[1] : '' }; }
  if (is(/CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY/) || /Apex trigger (\S+) caused/i.test(w)) { const m = /Apex trigger (\S+) caused/i.exec(w) || /^(\w+): execution of/i.exec(w); return { what: 'an Apex trigger that failed', by: m ? m[1] : '' }; }
  if (is(/REQUIRED_FIELD_MISSING/) || /required fields? (?:is|are) missing/i.test(w)) { const m = /\[([^\]]+)\]/.exec(w); return { what: 'a required field that is empty', by: m ? m[1] : '' }; }
  if (is(/INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST/) || /restricted picklist/i.test(w)) { const m = /picklist field: ([\w .]+?):/i.exec(w); return { what: 'a restricted picklist that does not have this value', by: m ? m[1].trim() : '' }; }
  if (is(/FIELD_FILTER_VALIDATION_EXCEPTION/) || /does not match filter criteria/i.test(w)) return { what: 'a lookup filter', by: '' };
  if (is(/STRING_TOO_LONG/) || /data value too large/i.test(w)) return { what: 'a value longer than the field allows', by: '' };
  if (is(/DUPLICATE_VALUE/) || /duplicate value found/i.test(w)) { const m = /duplicate value found: (\w+)/i.exec(w); return { what: 'a unique field that already has this value', by: m ? m[1] : '' }; }
  if (is(/INVALID_CROSS_REFERENCE_KEY|MALFORMED_ID|INVALID_FIELD_FOR_INSERT_UPDATE/)) return { what: 'a reference or field this org does not accept', by: '' };
  if (is(/INSUFFICIENT_ACCESS|INVALID_FIELD\b|CANNOT_UPDATE_CONVERTED_LEAD|ENTITY_IS_LOCKED/) || /insufficient access/i.test(w)) return { what: 'your user’s access', by: '' };
  if (is(/UNABLE_TO_LOCK_ROW/)) return { what: 'a record lock (another process was writing the same records)', by: '' };
  if (is(/STORAGE_LIMIT_EXCEEDED/)) return { what: 'the org’s storage limit', by: '' };
  if (is(/NUMBER_OUTSIDE_VALID_RANGE|INVALID_TYPE_ON_FIELD_IN_RECORD|INVALID_EMAIL_ADDRESS|FIELD_INTEGRITY_EXCEPTION/)) return { what: 'a value the field does not accept', by: '' };
  // a custom message: a validation rule of this org says exactly it — else it is a flow's or a trigger's own error
  if (!c || /FIELD_CUSTOM_VALIDATION_EXCEPTION/.test(c)) {
    const hit = (rules || []).find(r => r && r.message && norm(w).includes(norm(r.message)));
    if (hit) return { what: 'a validation rule', by: hit.name };
    if (Array.isArray(rules)) return { what: 'a custom error of a flow or an Apex trigger (no active validation rule here has this message)', by: '' };
    return { what: 'a validation rule, or a custom error of a flow or an Apex trigger', by: '' };
  }
  return { what: 'Salesforce', by: '' };
}
// QUEUE OWNERS BETWEEN ORGS (owner 2026-11-20: "use the owner from the source if possible, if not ... a fallback user
// or queue"). A queue keeps its API name (DeveloperName) between orgs, and it can own a record only of an object it
// was set up to take (QueueSobject). PURE.
//   srcGroups: the source's queues that own records of this object — [{ Id, DeveloperName }]
//   tgtRows:   the target's QueueSobject rows OF THIS OBJECT — [{ QueueId, Queue: { DeveloperName } }]
// → { bySrc: { source queue id (15) → target queue id }, takes: { target queue id (15) → true } }
function sftkQueueOwnerMap(srcGroups, tgtRows) {
  const id15 = v => String(v || '').slice(0, 15);
  const byDev = {}, takes = {}, bySrc = {};
  for (const r of (Array.isArray(tgtRows) ? tgtRows : [])) {
    if (!r || !r.QueueId) continue;
    takes[id15(r.QueueId)] = true;
    const dn = String((r.Queue && r.Queue.DeveloperName) || '').toLowerCase();
    if (dn && !byDev[dn]) byDev[dn] = r.QueueId;
  }
  for (const g of (Array.isArray(srcGroups) ? srcGroups : [])) {
    const dn = String((g && g.DeveloperName) || '').toLowerCase();
    if (g && g.Id && dn && byDev[dn]) bySrc[id15(g.Id)] = byDev[dn];
  }
  return { bySrc, takes };
}
// The fallback this OBJECT can really take: a user always; a queue only when it takes the object. PURE.
function sftkOwnerFallbackFor(fallbackId, qMap) {
  const id = String(fallbackId || '');
  if (!id) return null;
  if (!/^00G/.test(id)) return id;
  return qMap && qMap.takes && qMap.takes[id.slice(0, 15)] ? id : null;
}
// ── OWNER MATCHING ON ITS OWN (owner 2026-11-22: "i dont think its a correct logic to match owners. just check and
// find the owner from the source, this matching is confusing we need to check for it alone"). No setting: a source
// user is looked for in the target by the strongest identity first — Federation ID, then email and name together,
// then email, then name. A rule that finds MORE than one target user never guesses: the next rule is tried, and an
// owner no rule settles gets the fallback. The same four functions are in background.js (inserts) and
// studio-reconcile.js (updates); test/owner-auto-1122.test.mjs fails when the two copies differ.
const SFTK_OWNER_AUTO_RULES = [
  { id: 'fed', label: 'Federation ID' },
  { id: 'emailName', label: 'email and name' },
  { id: 'email', label: 'email' },
  { id: 'name', label: 'name' },
];
// PURE. The four keys of one user ('' = this rule cannot be used for it). Capitals and outer spaces never matter;
// ".invalid", which a sandbox refresh adds to every email, is dropped.
function sftkOwnerAutoKeys(u) {
  const t = v => String(v == null ? '' : v).trim();
  const email = t(u && u.Email).toLowerCase().replace(/\.invalid$/, '');
  const name = t(u && u.Name).toLowerCase().replace(/\s+/g, ' ');
  const fed = t(u && u.FederationIdentifier).toLowerCase();
  return { fed, emailName: email && name ? email + '\n' + name : '', email, name };
}
// PURE. users: the target's active users [{ Id, Name, Email, FederationIdentifier }] → { ruleId: { key: userId | null } }
// (null = more than one user carries the key).
function sftkOwnerAutoIndex(users) {
  const idx = {};
  for (const r of SFTK_OWNER_AUTO_RULES) idx[r.id] = Object.create(null);
  for (const u of (users || [])) {
    if (!u || !u.Id) continue;
    const k = sftkOwnerAutoKeys(u);
    for (const r of SFTK_OWNER_AUTO_RULES) {
      const key = k[r.id];
      if (!key) continue;
      idx[r.id][key] = (key in idx[r.id]) ? (idx[r.id][key] === u.Id ? u.Id : null) : u.Id;
    }
  }
  return idx;
}
// PURE. One source user → { id, by } (the rule that found it) or { id: '', by: '', several } — several: at least one
// rule found more than one target user and no later rule settled it.
function sftkOwnerAutoFind(idx, srcUser) {
  const k = sftkOwnerAutoKeys(srcUser);
  let several = false;
  for (const r of SFTK_OWNER_AUTO_RULES) {
    const key = k[r.id];
    if (!key || !idx || !idx[r.id] || !(key in idx[r.id])) continue;
    const id = idx[r.id][key];
    if (id) return { id, by: r.id };
    several = true;
  }
  return { id: '', by: '', several };
}
// PURE. "8 by email and name, 3 by email" from { ruleId: count }, in the order of the rules.
function sftkOwnerAutoByText(by) {
  return SFTK_OWNER_AUTO_RULES.filter(r => by && by[r.id]).map(r => `${by[r.id]} by ${r.label}`).join(', ');
}
// ── end of OWNER MATCHING ON ITS OWN
// What the update says about owners it could not match (QA 1.1 regression, finding 12). A fallback QUEUE that does
// not take this object is dropped for it (sftkOwnerFallbackFor), the owner stays — and the run said "no fallback user
// set" while one was. PURE. → the warning lines.
//   o: { fellBack, kept (record counts), fallbackId (the deployment's), nodeFallback (what this object can take),
//        objType, queuesUnread (the target's queues could not be read) }
function sftkRecOwnerWarnings(o) {
  const x = o || {}, out = [];
  const fellBack = Number(x.fellBack) || 0, kept = Number(x.kept) || 0;
  const isQueue = /^00G/.test(String(x.fallbackId || ''));
  const obj = String(x.objType || 'this object');
  if (fellBack) out.push(isQueue
    ? `⚠ owners: ${fellBack} record(s) reassigned to the fallback queue (owner had no match in the target). To keep the owner of the source, the target needs it: an active user with the same e-mail or name, or a queue with the same API name that takes these records. Then update again`
    : `⚠ owners: ${fellBack} record(s) reassigned to the fallback user (the owner was not found in the target). To keep the owner of the source, the target needs it: an active user with the same e-mail or name, or a queue with the same API name that takes these records. Then update again`);
  if (kept) {
    if (isQueue && !x.nodeFallback) out.push(x.queuesUnread
      ? `⚠ owners: ${kept} record(s) with no matching owner kept their current target owner (the fallback queue could not be checked for ${obj}, so it was not used). Run the update again once the queues of the target can be read`
      : `⚠ owners: the fallback queue does not take ${obj} records in the target, so ${kept} record(s) with no matching owner kept their current target owner. Add ${obj} to the objects that queue takes in the target, or choose another fallback in the deployment's owner settings`);
    else out.push(`⚠ owners: ${kept} record(s) kept their current target owner (not found in the target and no fallback user set). Set a fallback user in the deployment's owner settings, or create the missing users in the target, then update again`);
  }
  return out;
}
// PURE. One update payload: the owner mapping first, the values typed in the record editor after it — the insert
// engine's order (background.js). The other way round, an owner PICKED in the editor was replaced by the name match
// or the fallback user on a Changed record while the log still counted it as written (QA 1.1, finding 46).
//   o: { wantOwners, ownerName, ownerByName: Map name → user id, ownerFallback }; applyTyped(p) → { used, masked } | null
// Mutates p. → { used, masked, fellBack, kept } — fellBack / kept count only when the mapping's outcome is what is written.
function sftkRecOwnerThenTyped(p, o, applyTyped) {
  const out = { used: 0, masked: 0, fellBack: 0, kept: 0 };
  let how = '';
  if (o && o.wantOwners && o.ownerName) {
    // a queue is matched by its API name (queueBySrc); a user is found on its own (ownerBySrc, sftkOwnerAutoFind) —
    // ownerByName is the lookup by name of before 2026-11-22, still read when a caller passes no ownerBySrc
    const isQ = /^00G/.test(String(o.srcOwnerId || ''));
    const matched = isQ ? (o.queueBySrc && o.queueBySrc[String(o.srcOwnerId).slice(0, 15)]) : (o.ownerBySrc ? o.ownerBySrc[String(o.srcOwnerId || '').slice(0, 15)] : (o.ownerByName && o.ownerByName.get(o.ownerName)));
    if (matched) p.OwnerId = matched;
    else if (o.ownerFallback) { p.OwnerId = o.ownerFallback; how = 'fellBack'; }
    else how = 'kept';
  }
  const mapped = p.OwnerId;
  const vr = typeof applyTyped === 'function' ? applyTyped(p) : null;
  if (vr) { out.used = vr.used || 0; out.masked = vr.masked || 0; }
  if (how && p.OwnerId === mapped) out[how] = 1;   // a picked owner replaced it: no "fallback" / "kept" warning for this record
  return out;
}
// PURE. The dry run's dialog: what it really switches off for its length. vp: { rules: [{ name, object }] } · fp: { flows: [{ label, object }] }
// Owner 2026-12-08, on the two long paragraphs of names: "all of this text is so hard to read. we need to make it ordered
// and easier to read and understand and maybe shorter". One row per object with its counts; the names are inside the row.
function sftkProbePauseHtml(vp, fp, org) {
  const e = typeof esc === 'function' ? esc : (x => String(x));
  const rules = (vp && vp.rules) || [], flows = (fp && fp.flows) || [];
  if (!rules.length && !flows.length) return '';
  const n = (k, one, many) => k + ' ' + (k === 1 ? one : many);
  const by = new Map();
  const at = o => { const k = o || '(no object)'; if (!by.has(k)) by.set(k, { rules: [], flows: [] }); return by.get(k); };
  for (const r of rules) at(r.object).rules.push(r.name);
  for (const f of flows) at(f.object).flows.push(f.label || f.apiName);
  const total = rules.length + flows.length;
  const what = [rules.length ? n(rules.length, 'validation rule', 'validation rules') : '', flows.length ? n(flows.length, 'record-triggered flow', 'record-triggered flows') : ''].filter(Boolean).join(' and ');
  const list = (title, names) => names.length ? `<div class="ds-dryrun-kind">${title}</div><ul class="ds-dryrun-list">${names.map(x => `<li>${e(x)}</li>`).join('')}</ul>` : '';
  const rows = [...by.entries()].map(([obj, g]) => `<details class="ds-dryrun-obj"${total <= 6 ? ' open' : ''}><summary><strong>${e(obj)}</strong><span class="ds-dryrun-count">${[g.rules.length ? n(g.rules.length, 'validation rule', 'validation rules') : '', g.flows.length ? n(g.flows.length, 'flow', 'flows') : ''].filter(Boolean).join(' · ')}</span></summary>${list('Validation rules', g.rules)}${list('Record-triggered flows', g.flows)}</details>`).join('');
  return `<div class="ds-rec-plan ds-dryrun-pause"><div class="ds-rec-plan-hdr">Switched off during this dry run</div>`
    + `<div class="ds-dryrun-lead">${what} in <strong>${e(org)}</strong>, as ticked in the Automation panel.${total > 6 ? ' Open an object to see the names.' : ''}</div>`
    + rows
    + `<ul class="ds-dryrun-list ds-dryrun-pts"><li><strong>Back on</strong> when the dry run ends, also when it fails or is stopped. The org is read again to confirm.</li>`
    + `<li><strong>Until then</strong>, a record that anyone saves in ${e(org)} is not checked by these rules and not processed by these flows.</li>`
    + `<li><strong>To check with everything on</strong>, untick them first.</li></ul></div>`;
}
// PURE. The dry run's dialog: what a dry run is, in two lines, and the rest folded - how it works and where it stops.
function sftkProbeHowHtml() {
  const ul = items => `<ul class="ds-dryrun-list">${items.map(x => `<li>${x}</li>`).join('')}</ul>`;
  return `<div class="ds-rec-plan ds-dryrun-how">`
    + `<div class="ds-dryrun-lead">Salesforce evaluates every record, then rolls the whole transaction back.</div>`
    + `<div class="ds-dryrun-lead"><strong>One exception:</strong> a platform event set to “Publish Immediately” is sent for real and cannot be taken back, so whatever listens to it still runs.</div>`
    + `<details class="ds-dryrun-more"><summary>How it works, and its limits</summary>`
    + `<div class="ds-dryrun-kind">How it works</div>`
    + ul(['The records go to Salesforce in one transaction together with a record that always fails, so every record is evaluated and nothing is kept.',
      'Triggers and flows really run. What they did is rolled back with it, and the e-mails and queued jobs they started are cancelled.'])
    + `<div class="ds-dryrun-kind">Limits</div>`
    + ul(['<strong>How many:</strong> the first 5,000 records of each object, or every selected record when you choose so. Above 100,000 records of an object they are checked 100,000 at a time, and a record of one part is not seen by the rules of another. When a child object carries hand-picked records, only the first 100,000 of its parent object are checked: to check them all, dry-run the parent object on its own.',
      '<strong>Transactions of 200:</strong> a large selection takes several, and a record of one transaction is not seen by the rules of another.',
      '<strong>Five objects a transaction:</strong> a deployment of more objects takes several, each child with its own parents. A record more than five object levels below the top is not checked, and its line says what to do.',
      '<strong>Updates</strong> are checked in a transaction of their own, after the inserts.',
      '<strong>Not checked:</strong> lookups connected after insert (🔗) and 📎 files.',
      '<strong>Can differ in a real run:</strong> row locks and limits at full volume.',
      '<strong>Duplicates inside the run:</strong> the records that passed are sent once more in calls of this deployment’s batch size, so a record that duplicates another record of the same run is refused here too. Change the batch size and the answer can change with it.'])
    + `</details></div>`;
}
// In a dry run: does the ⏸ panel pause what refused these records? PURE. → a sentence, or ''.
//   paused: { rules: [{ name, object }], flows: [{ label, object }], rulesOn, flowsOn }
function sftkProbePauseNote(src, obj, paused) {
  if (!src || !paused) return '';
  if (src.what === 'a validation rule' && src.by) {
    if ((paused.rules || []).some(r => r.name === src.by && (!r.object || r.object === obj))) return `⏸ ${src.by} is ticked, yet it refused these records: it was not off during this dry run. The log above says why. Press 🧪 Dry run again.`;
    // the sentence speaks of the rule's own tick, never of the “pause validation rules” box: that box only mirrors the
    // ticks, and it read "is on" while it stood unticked (owner 2026-11-28, a screenshot: "its not on")
    return `⏸ ${src.by} is not ticked in the ⏸ Automation panel — a real ▶ Deploy would be refused the same way. Tick it there to have the run, and the next dry run, switch it off while it works.`;
  }
  if (/flow/.test(src.what)) {
    const mine = (paused.flows || []).filter(f => !f.object || f.object === obj);
    // Salesforce named the flow that failed: the note speaks of that flow, like the note of a rule (2026-12-06, on a
    // managed flow named in the heading above a note that said "Salesforce does not say which flow raised it")
    if (src.by) {
      if (mine.some(f => f.label === src.by || f.apiName === src.by)) return `⏸ ${src.by} is ticked, yet it refused these records: it was not off during this dry run. The log above says why. Press 🧪 Dry run again.`;
      return `⏸ ${src.by} is not ticked in the ⏸ Automation panel — a real ▶ Deploy would be refused the same way. Tick it there to have the run, and the next dry run, switch it off while it works. Records written while it is off are never processed by it.`;
    }
    if (mine.length) return `⏸ The ${mine.length} record-triggered flow${mine.length === 1 ? '' : 's'} you ticked on ${obj} (${mine.slice(0, 4).map(f => f.label).join(', ')}${mine.length > 4 ? '…' : ''}) ${mine.length === 1 ? 'was' : 'were'} off during this dry run, so this error comes from something else: a flow that is not ticked, or an Apex trigger. Salesforce does not say which. Tick the other flows on ${obj} one at a time and press 🧪 Dry run again to find it.`;
    return `⏸ No record-triggered flow on ${obj} is ticked in the ⏸ Automation panel. If a flow raises this, tick it there and the run, or the next dry run, switches it off while it works — Salesforce does not say which flow raised it.`;
  }
  // a refusal with no way out named (owner 2026-11-29: "if we show an issue we also show a solution")
  if (/duplicate rule/.test(src.what)) return `⏸ Duplicate rules are respected on ${obj} in this run, so a real ▶ Deploy would be refused the same way. If the record really is a copy of one the target holds, leave it out, or fix the matching so the two are seen as one record. To write it anyway, tick the rule in the ⏸ Automation list, or “bypass duplicate rules” under Options: a rule set to Alert then lets it through, a rule set to Block never does. The rule itself is never switched off.`;
  return '';
}
// PURE. Tooling ValidationRule rows → [{ name, message }], each named as the ⏸ panel names it (sftkVrPauseSelect): a
// rule of an installed package carries its namespace, ns__Rule. Without it a ticked packaged rule never matched the
// paused list, and the dry run said a real run "would be refused the same way" (QA 1.1, finding 45).
function sftkRecRuleRows(records) {
  return (records || []).map(r => ({ name: r.NamespacePrefix ? `${r.NamespacePrefix}__${r.ValidationName}` : r.ValidationName, message: r.ErrorMessage }));
}
// The target's active validation rules on an object, with their messages — one Tooling query, once per object and run.
const SFTK_REC_RULE_MSG_MS = 60000;
const _recRuleMsgs = new Map();   // `${orgUrl}|${obj}` → { at, rows: [{ name, message }] }; kept for a minute (2026-12-23: a rule made or reworded after the first refusal was never named)
async function _recRulesFor(sess, obj) {
  if (!sess || !sess.sid) return null;
  const k = `${sess.orgUrl}|${obj}`;
  const hit = _recRuleMsgs.get(k);
  if (hit && Date.now() - hit.at < SFTK_REC_RULE_MSG_MS) return hit.rows;   // one run's cards share a read; the next run reads again
  let out = null;
  try {
    const q = await sendBg({ type: 'SF_QUERY_ALL', tooling: true, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true,
      query: `SELECT ValidationName, NamespacePrefix, ErrorMessage FROM ValidationRule WHERE Active = true AND EntityDefinition.QualifiedApiName = ${soqlStrLit(obj)}` });
    if (q && !q.error) out = sftkRecRuleRows(q.records);
  } catch (_) { out = null; }
  if (out) _recRuleMsgs.set(k, { at: Date.now(), rows: out }); else _recRuleMsgs.delete(k);   // a failed read is tried again
  return out;
}
// Every refused record BY NAME, under what refused it. From the engine's summary: failedSourceIds = [{ id, label,
// error, code }]. Per reason: what refused (its kind and name) · Salesforce's own code and words · the records.
// At the end of a run: the ragdoll leaves the header, and — for a dry run, or a run with refusals — the verdict and the
// refusal cards are repeated at the TOP of the log, which is brought into view (owner 2026-11-14: "you need to scroll
// down"). The full log stays below it.
// The table of a dry run (sftkProbeTable): a row per object, the total when there is more than one.
function _recProbeTableHtml(t) {
  if (!t || !t.rows.length) return '';
  const f = v => Number(v).toLocaleString('en-US');
  const cell = (n, cls) => `<td class="ds-probe-n${n ? ` ${cls}` : ' ds-probe-zero'}">${n ? f(n) : '–'}</td>`;
  const tr = (r, total) => `<tr${total ? ' class="ds-probe-total"' : ''}><th scope="row">${esc(r.obj)}</th><td class="ds-probe-op">${esc(r.op || '')}</td><td class="ds-probe-n">${f(r.inRun)}</td>${cell(r.would, 'ds-probe-ok')}${cell(r.refused, 'ds-probe-bad')}${cell(r.notChecked, 'ds-probe-warn')}<td class="ds-probe-why">${esc((r.why || []).join(' · '))}</td></tr>`;
  return `<table class="ds-probe-table"><thead><tr><th scope="col">Object</th><th scope="col">Operation</th><th scope="col" class="ds-probe-n" title="The records this dry run sent to Salesforce">In the dry run</th><th scope="col" class="ds-probe-n">Would be written</th><th scope="col" class="ds-probe-n" title="Salesforce refuses the record: the reasons are below">Refused</th><th scope="col" class="ds-probe-n" title="In the dry run, but Salesforce gave no answer for the record itself">Not checked</th><th scope="col"></th></tr></thead><tbody>`
    + t.rows.map(r => tr(r, false)).join('')
    + (t.rows.length > 1 ? tr({ obj: 'Total', ...t.total, why: [] }, true) : '')
    + '</tbody></table>';
}
// ── The result of a real run, as drawers (owner 2026-12-03, on a run log of some forty lines: "we dont need all of
// this text on the screen. i want you to show the written records in a collapsble list with a link and record view",
// "should collapse and show the records but not on default", "like a drawer" — over the object bars of the log —
// and "the record edit view we have on insert, update, etc"). ──
// One closed drawer per object: its bar and numbers; opened, the records it wrote and the ones that failed, each with
// a link to the record in its org and View, which opens the Deploy page's own record window (sftkOpenValueEditor).
// The lines of the run fold under "Step by step".
// PURE. Collects the records of one step. kind: created | updated | written (an upsert: either) | failed.
// o.side: the org the record is in ('tgt', or 'src' for an insert that failed — nothing exists in the target).
// o.srcOf: target id → source id (a Map, or [[src, tgt]] pairs as the engine gives them).
function sftkRunRecsAdd(map, obj, kind, list, o) {
  if (!map || !obj || !Array.isArray(list) || !list.length) return map;
  o = o || {};
  const m = map[obj] || (map[obj] = { created: [], updated: [], written: [], failed: [], more: { created: 0, updated: 0, written: 0, failed: 0 } });
  if (kind === 'unsent' && !m.unsent) { m.unsent = []; m.more.unsent = 0; }   // a dry run's records that were not sent (only where there is one)
  if (!m[kind]) return map;
  const side = o.side === 'src' ? 'src' : 'tgt';
  const srcOf = o.srcOf instanceof Map ? o.srcOf : new Map((Array.isArray(o.srcOf) ? o.srcOf : []).filter(p => Array.isArray(p) && p[0] && p[1]).map(p => [p[1], p[0]]));
  for (const x of list) {
    if (!x || typeof x !== 'object' || !x.id) continue;
    if (m[kind].length >= 200) { m.more[kind]++; continue; }
    m[kind].push({ id: x.id, label: x.label || x.id, ...(x.error ? { error: String(x.error) } : {}), ...(x.note ? { note: String(x.note) } : {}), side, srcId: side === 'src' ? x.id : (srcOf.get(x.id) || '') });
  }
  return map;
}
// PURE. counts: { [obj]: { created, updated, failed } } — the run's own numbers (the lists are capped at 200 a kind).
// → [{ obj, created, updated, failed, written, failPct, state, nums, groups: [{ kind, title, recs, more }] }]
// PURE. The failures of an object that are neither a failed insert nor a failed update: a relink, a connect, a
// delete, a copy into the source, an update of the source. The result table counts them in its Failed column; the
// drawer of the object said "N written" beside it (hunt 2026-12-19). s = the object's summary of the History entry.
// PURE. What the dry run dialog says about duplicate rules when the deployment bypasses them: the dry run sends the
// same bypass as the real run, and the dialog said the records are checked against every duplicate rule (hunt
// 2026-12-19). dp = { objects: [..] | null, kept: [..] } as the run's confirmation reads it.
function sftkProbeDupLine(dp) {
  if (!dp) return '';
  const objs = Array.isArray(dp.objects) ? dp.objects : null;
  const where = objs === null ? 'on every object it writes' : objs.length ? `on ${objs.join(', ')}` : '';
  if (objs && !objs.length) return '';
  return `Duplicate rules are bypassed ${where}, as in the real run: a record a duplicate rule would only warn about is let through, and one it blocks is still refused.${(dp.kept || []).length ? ` Still checked: ${dp.kept.join(', ')}.` : ''}`;
}
function sftkRunOtherFailed(s) {
  const n = v => Number(v) || 0, x = s || {};
  const parts = [['relink', n(x.relinkFailed)], ['parent link', n(x.connectFailed)], ['delete', n(x.deletedFailed)], ['copy into the source', n(x.pulledFailed)], ['update of the source', n(x.updatedSourceFailed)]].filter(p => p[1] > 0);
  const total = parts.reduce((t, p) => t + p[1], 0);
  return { n: total, text: total ? `${total.toLocaleString('en-US')} failed outside insert and update (${parts.map(p => `${p[0]}: ${p[1].toLocaleString('en-US')}`).join(', ')}). The reason of each is in the notes under the result table; fix it and run again, or open the run in History.` : '' };
}
function sftkRunDrawers(map, counts) {
  const f = v => Number(v || 0).toLocaleString('en-US');
  const TITLE = { created: 'Created', updated: 'Updated', written: 'Created or updated', failed: 'Failed' };
  const out = [];
  for (const obj of [...new Set([...Object.keys(counts || {}), ...Object.keys(map || {})])]) {
    const c = (counts && counts[obj]) || {}, m = (map && map[obj]) || {};
    const other = (c.other && Number(c.other.n)) || 0;   // relinks, deletes and the like: counted in the table's Failed column
    const created = Number(c.created) || 0, updated = Number(c.updated) || 0, failed = (Number(c.failed) || 0) + other;
    const written = created + updated;
    if (!written && !failed) continue;
    const groups = ['failed', 'created', 'written', 'updated'].filter(k => m[k] && m[k].length).map(k => ({ kind: k, title: TITLE[k], recs: m[k],
      // the engine lists 200 records a kind and counts all: what is not listed is said (hunt 2026-12-19)
      more: Math.max((m.more && m.more[k]) || 0, (k === 'written' ? written - ((m.created || []).length + (m.updated || []).length) : { created, updated, failed: failed - other }[k]) - m[k].length, 0) }));
    out.push({ obj, created, updated, failed, written, failPct: Math.round(failed * 100 / (written + failed)),
      state: failed ? (written ? `${f(written)} written, ${f(failed)} failed` : `${f(failed)} failed`) : `${f(written)} written`,
      nums: [created ? `${f(created)} created` : '', updated ? `${f(updated)} updated` : '', failed ? `${f(failed)} failed` : ''].filter(Boolean).join(' · '),
      groups, ...(other ? { note: c.other.text } : {}) });
  }
  return out;
}
// PURE. The drawers of a DRY run: one per object, from the dry run's own table (rows: { obj, op, inRun, would,
// refused, notChecked }) and the records it would refuse. Same shape as sftkRunDrawers, so both results are drawn by
// one function (owner 2026-12-04, "do all ur suggestions": the dry run and the run in one layout).
function sftkProbeDrawers(map, table) {
  const f = v => Number(v || 0).toLocaleString('en-US');
  const by = new Map();
  for (const r of ((table && table.rows) || [])) {
    if (!r || !r.obj) continue;
    if (!by.has(r.obj)) by.set(r.obj, { would: 0, refused: 0, notChecked: 0, inRun: 0, ops: [] });
    const a = by.get(r.obj);
    a.would += Number(r.would) || 0; a.refused += Number(r.refused) || 0; a.notChecked += Number(r.notChecked) || 0; a.inRun += Number(r.inRun) || 0;
    a.ops.push((r.op || 'Write') + ' ' + f(r.inRun) + ': ' + [r.would ? f(r.would) + ' would be written' : '', r.refused ? f(r.refused) + ' refused' : '', r.notChecked ? f(r.notChecked) + ' not checked' : ''].filter(Boolean).join(', '));
  }
  const out = [];
  for (const [obj, a] of by) {
    if (!a.inRun) continue;
    const m = (map && map[obj]) || {}, out_ = a.refused + a.notChecked;
    // every record of the dry run, the refused first. A record the dry run "created" was rolled back, so its row
    // opens the SOURCE record; an update is of a record the target holds, so its row opens that one.
    const TITLE = { failed: 'Would be refused', unsent: 'Not sent or not checked', created: 'Would be created', written: 'Would be written', updated: 'Would be updated' };
    const toSrc = r => (r.side !== 'src' && r.srcId) ? { ...r, id: r.srcId, side: 'src', probe: true } : { ...r, probe: true };
    // the lists hold the first 200 a kind; the table has the true numbers
    const ins = ((table && table.rows) || []).filter(r => r && r.obj === obj && r.op !== 'Update').reduce((t, r) => t + (Number(r.would) || 0), 0);
    const upd = ((table && table.rows) || []).filter(r => r && r.obj === obj && r.op === 'Update').reduce((t, r) => t + (Number(r.would) || 0), 0);
    const moreOf = k => Math.max((m.more && m.more[k]) || 0, k === 'written' && !(m.created || []).length ? ins - m[k].length : 0, k === 'updated' ? upd - m[k].length : 0);
    const groups = ['failed', 'unsent', 'created', 'written', 'updated'].filter(k => m[k] && m[k].length).map(k => ({ kind: k, title: TITLE[k], probe: true, recs: k === 'created' || k === 'written' ? m[k].map(toSrc) : m[k], more: moreOf(k) }));
    out.push({ obj, created: 0, updated: 0, written: a.would, failed: out_, failPct: Math.round(out_ * 100 / a.inRun),
      state: out_ ? f(a.would) + ' would be written, ' + [a.refused ? f(a.refused) + ' refused' : '', a.notChecked ? f(a.notChecked) + ' not checked' : ''].filter(Boolean).join(', ') : 'all ' + f(a.would) + ' would be written',
      nums: a.ops.join(' · '),
      emptyText: out_ ? 'The records are named in the reasons below.' : 'Every record of this object would be written. Nothing was refused. The records themselves were not listed by this dry run.',
      groups });
  }
  return out;
}
// PURE. The tree node of an object and its path ('' = the root), or null.
function sftkRunNodeOf(tree, obj) {
  let hit = null;
  (function walk(n, path) {
    if (!n || hit) return;
    if ((n.objectType || n.childSObject || '') === obj) { hit = { node: n, pathKey: path }; return; }
    (n.children || []).forEach((ch, i) => walk(ch, path === '' ? String(i) : `${path}.${i}`));
  })(tree, '');
  return hit;
}
// PURE. Does the result have to be scrolled to? top/bottom: its box on the screen; vh: the height of the window.
// Yes when it starts below the fold or above the top, or when less than 160 px of it shows.
function sftkResultNeedsScroll(top, bottom, vh) {
  if (!(vh > 0)) return false;
  if (top < 0 || top >= vh) return true;
  return Math.min(bottom, vh) - top < Math.min(160, bottom - top);
}
function _recShowResult() {
  try {
    const v = document.querySelector('.ds-dep-lastlog .ds-prog-verdict, #dsRecProgress .ds-prog-verdict');
    if (!v) return;
    const fold = v.closest('details.ds-dep-lastlog'); if (fold && !fold.open) fold.open = true;
    const r = v.getBoundingClientRect();
    if (sftkResultNeedsScroll(r.top, r.bottom, window.innerHeight)) v.scrollIntoView({ block: 'start', behavior: 'smooth' });
    // a smooth scroll does not run in every window (a background tab, live 2026-12-04): if the result is still out of
    // sight a moment later, it is put in view at once
    setTimeout(() => { try { const q = v.getBoundingClientRect(); if (v.isConnected && sftkResultNeedsScroll(q.top, q.bottom, window.innerHeight)) v.scrollIntoView({ block: 'start', behavior: 'auto' }); } catch (_) { /* the page moved on */ } }, 700);
  } catch (_) { /* a view without the log */ }
}
// PURE. Is a line of the run log a note of the engine (an i line), not a step or an error?
// A line of a finished run's step log that the result above it already says (owner 2026-12-18, the open log marked:
// "this info is just too match on the screen and we have most of it above it in the sheet"): an object's own count
// line (the table), the closing line (the headline), the remembered-pairs line (a fact chip) and, when the comparison
// table is on screen, the lines that compare the run with its dry run. An error or a warning line is never one. PURE.
function sftkRunStepSaidAbove(cls, text, o) {
  const c = ` ${cls || ''} `;
  if (c.includes(' ds-prog-err ') || c.includes(' ds-prog-warn ') || c.includes(' ds-prog-card ')) return false;
  const t = String(text || '').replace(/^[^A-Za-z0-9]+/, '').replace(/\s+/g, ' ').trim();
  if (/^[\w.]+: [\d,]+ (created|updated|overwritten|deleted|re-linked)\b[^.]*$/.test(t) && !/fail|refus|skip|error/i.test(t)) return true;
  if (/^(Deploy complete|Finished with errors|Finished)\b.*\brecord\(s\) written\b/.test(t)) return true;
  if (/new record\(s\) remembered with the source record each one came from/.test(t)) return true;
  if (o && o.cmp && (/^This run compared with the dry run\b.*: the two agree\./.test(t) || /^[\w.]+ · (Insert|Update): as the dry run said\b/.test(t))) return true;
  return false;
}
function sftkRunLineIsNote(cls, text) {
  const c = ` ${cls || ''} `;
  if (c.includes(' ds-prog-err ') || c.includes(' ds-prog-warn ') || c.includes(' ds-prog-card ')) return false;
  return c.includes(' ds-prog-note ') || /^\s*ℹ/.test(String(text || ''));
}
// ── The result of a REAL run as one verdict, one table and cards (owner 2026-11-29, on the full log of a real run,
// some twenty-five lines: "all of this info is a mess no one will read it"). The dry run has had this since
// 2026-11-23; the real run got its headline, drawers and fold on 2026-12-03. What was still missing is here: the
// table of the run (a row per object), the engine's notes as one line of facts, a way out on every reason, and the
// step-by-step log open by itself when the run did not finish. Nothing of the run or of its log changes: both
// functions read what the run already produced. ──
// PURE. What to do about one reason a record was not written. src = sftkRefusalSource(...) → a sentence.
function sftkRunRefusalTodo(src, obj) {
  const what = String((src && src.what) || ''), by = String((src && src.by) || ''), o = obj || 'this object';
  const again = 'Then scan again and deploy the records that are still listed.';
  if (/not confirmed/i.test(what)) return 'What to do: scan again. A record that reads Synced was written; tick and deploy again the ones that are still listed.';
  if (/still shows a different value/i.test(what)) return `What to do: something in the target changed the value after the write (a flow, a trigger, a workflow rule on ${o}). Scan again; if the record is still listed as changed, tick that automation in the Automation panel and deploy it again.`;
  if (what === 'a validation rule' && by) return `What to do: change the value in the source record so it passes ${by}, or tick ${by} in the Automation panel so the next run switches it off while it writes. ${again}`;
  if (/duplicate rule/.test(what)) return 'What to do: if the record really is a copy of one the target holds, leave it out, or fix the matching so the two are seen as one record. To write it anyway, tick the rule in the Automation list, or “bypass duplicate rules” under Options: a rule set to Alert then lets it through, a rule set to Block never does. The rule itself is never switched off.';
  if (/record-triggered flow/.test(what)) return by
    ? `What to do: tick ${by} in the Automation panel so the next run switches it off while it writes, or give the record what the flow needs. Records written while it is off are never processed by it. ${again}`
    : `What to do: tick the record-triggered flows of ${o} in the Automation panel one at a time and press Dry run to find the one that fails; the run then switches it off while it writes. ${again}`;
  if (/Apex trigger that failed/.test(what)) return `What to do: an Apex trigger cannot be switched off from here. Change the value the message names in the source record, or ask the developer of the target org${by ? ` about ${by}` : ''}. ${again}`;
  if (/validation rule|custom error/.test(what)) return `What to do: the message is the org's own. Change the value it names in the source record, or tick the rules and flows of ${o} in the Automation panel and press Dry run to see which one raises it. ${again}`;
  if (/required field/.test(what)) return `What to do: fill ${by || 'the field the message names'} in the source record, or press View on the record and type a value for it there. ${again}`;
  if (/restricted picklist/.test(what)) return `What to do: add the value to the picklist${by ? ` ${by}` : ''} in the target org (Setup, Object Manager), or change the value in the source record. ${again}`;
  if (/lookup filter/.test(what)) return `What to do: point the lookup at a record its filter accepts, or relax the lookup filter in the target org. ${again}`;
  if (/longer than the field/.test(what)) return `What to do: shorten the value in the source record, or lengthen the field in the target org. ${again}`;
  if (/unique field/.test(what)) return `What to do: another record of the target holds this value${by ? ` in ${by}` : ''}. Change the value, or match the two records so the run updates the one that exists instead of inserting a second. ${again}`;
  if (/reference or field/.test(what)) return `What to do: a lookup points at a record the target does not have, or a field cannot be written there. Deploy the record it points at first, or choose how that lookup is filled in Lookup Resolution. ${again}`;
  if (/access/.test(what)) return `What to do: ask an admin of the target org for edit access to ${o} and the fields this run writes, or to unlock the record. ${again}`;
  if (/record lock/.test(what)) return 'What to do: deploy these records again; the lock ends with the process that held it. If it comes back, lower the batch size or the threads of this deployment.';
  if (/storage limit/.test(what)) return `What to do: free storage in the target org (delete records, empty its Recycle Bin). ${again}`;
  if (/field does not accept/.test(what)) return `What to do: change the value in the source record to one the field takes (its type, range or format). ${again}`;
  return `What to do: read the message of Salesforce above and fix the record in the source org. ${again}`;
}
// PURE. A finished real run → what its result shows.
//   entry: the run's History entry { status, stopped, summary: { [obj]: { inserted, insertedFailed, updated,
//          updatedFailed, overwritten, overwrittenFailed, relinked, relinkFailed, connected, connectFailed, deleted,
//          deletedFailed, pulled, pulledFailed, updatedSource, updatedSourceFailed, unconfirmed, writeError,
//          failedSourceIds: [{ id, label, error, code }], failedRecords: [{ id, label, error }] } } }
//   lines: the lines of the run, [{ text, cls }] or strings: the log's own lines (without the engine notes it shows,
//          the log holds the first five of a step) and the run's whole list of engine lines. A reason both name is one card.
//   o.headline: the words the run already ends on (its end line); o.refusalSource: sftkRefusalSource
// → { verdict: { tone: 'ok' | 'warn' | 'bad', finished, text },
//     rows: [{ obj, inserted, updated, refused, skipped, why: [text] }], total: { inserted, updated, refused, skipped },
//     cards: [{ kind, obj, op, n, title, message, code, names, todo, shown }], facts: [{ key, text, title, tone }],
//     openSteps }
//   shown = the log already carries a card for this reason (a refused insert): the result does not draw it twice.
function sftkRunResult(entry, lines, o) {
  o = o || {};
  const f = v => Number(v || 0).toLocaleString('en-US');
  const num = v => Array.isArray(v) ? v.length : Math.max(0, Number(String(v == null ? '' : v).replace(/,/g, '')) || 0);
  const sum = (entry && entry.summary) || {};
  const L = (lines || []).map(l => String((l && typeof l === 'object' ? l.text : l) || '')).filter(Boolean);
  const srcOf = typeof o.refusalSource === 'function' ? o.refusalSource : (typeof sftkRefusalSource === 'function' ? sftkRefusalSource : () => ({ what: 'Salesforce', by: '' }));
  const out = { verdict: null, rows: [], total: { inserted: 0, updated: 0, refused: 0, skipped: 0 }, cards: [], facts: [], openSteps: false };

  // what the run left out without Salesforce refusing it: said by the log, per object
  const skips = {};
  const skip = (obj, n, why) => { if (!obj || !n) return; (skips[obj] = skips[obj] || []).push({ n, why }); };
  const blend = { hashed: 0, nulled: 0, fixed: 0, seen: false }, byName = { fields: new Set(), named: 0, miss: 0 }, batches = new Set();
  let remembered = 0, auditOk = 0, auditFail = '', stamped = '', noStamp = '', dry = '';
  for (const t of L) {
    let m;
    if ((m = /Relinked [\d,]+ (\w+).*?, ([\d,]+) skipped \(no parent in target\)/.exec(t))) skip(m[1], num(m[2]), 'no parent in the target');
    if ((m = /(\w+): ([\d,]+) Person Account contact\(s\) left out/.exec(t))) skip(m[1], num(m[2]), 'written with their Person Account');
    if ((m = /(\w+): ([\d,]+) selected row\(s\) skipped — their parent is missing in the target/.exec(t)) && !(skips[m[1]] || []).some(x => x.why === 'their parent is missing in the target')) skip(m[1], num(m[2]), 'their parent is missing in the target');
    if ((m = /(\w+): ([\d,]+) of [\d,]+ hand-picked record\(s\) are NOT in this run/.exec(t))) skip(m[1], num(m[2]), 'hand-picked, their parent is outside the run');
    if ((m = /(\w+): ([\d,]+) lookup value\(s\) left empty \(([^)]+)\) — the (\w+) record/.exec(t))) {
      out.cards.push({ kind: 'lookup', obj: m[1], n: num(m[2]), title: `${f(num(m[2]))} ${m[1]} lookup value(s) left empty (${m[3]})`,
        message: `The ${m[4]} record they point at is neither in the target nor created by this run.`,
        todo: `What to do: deploy the ${m[4]} records they point at first, or widen this deployment to include ${m[4]}. Then deploy these ${m[1]} again to fill ${m[3]}.` });
    }
    if ((m = /back on; NOT: (.+?) — the Deploy page lists them/.exec(t))) {
      out.cards.push({ kind: 'automation', obj: '', n: m[1].split(' · ').length, title: 'Automation of the target is still switched off', message: m[1],
        todo: 'What to do: the Deploy page lists each one with a button that switches it back on. Press it now: a record written while it is off is never processed by it.' });
    }
    if ((m = /(\w+): PII audit after the write — ([\d,]+) record\(s\).*?: (.+?) in field\(s\) the policy does not cover/.exec(t))) {
      out.cards.push({ kind: 'audit', obj: m[1], n: num(m[2]), title: `${m[1]}: the audit after the write found readable values`, message: m[3],
        todo: 'What to do: roll the run back from History, add those fields to the data blending policy, and deploy again.' });
    } else if ((m = /PII audit after the write — ([\d,]+) record\(s\).*nothing that looks like/.exec(t))) auditOk += num(m[1]);
    else if (/the PII audit could not read the written records back/.test(t)) auditFail = t;
    if ((m = /data blending: (.*?)(?:\. The same value|$)/.exec(t))) {
      blend.seen = true;
      const g = re => { const x = re.exec(m[1]); return x ? num(x[1]) : 0; };
      blend.hashed += g(/([\d,]+) value\(s\) written (?:blended|disguised)/); blend.nulled += g(/([\d,]+) left empty/); blend.fixed += g(/([\d,]+) set to a fixed value/);
    }
    if ((m = /(\w+): (?:🔗 )?these lookups are filled by finding the record with the same Name in the target: (.+?)\. To leave/.exec(t))) for (const x of m[2].split(',')) { byName.fields.add(`${m[1]}.${x.trim()}`); byName.named++; }
    if ((m = /(\w+\.\w+): ([\d,]+)\/([\d,]+) lookups resolved via/.exec(t))) { byName.fields.add(m[1]); byName.miss += Math.max(0, num(m[3]) - num(m[2])); }   // the engine writes this line only for a field with values left without a match
    if ((m = /written ([\d,]+) at a time \(this deployment's batch size\)/.exec(t))) batches.add(num(m[1]));
    if ((m = /([\d,]+) new record\(s\) remembered with the source record/.exec(t))) remembered += num(m[1]);
    if ((m = /each new record carries its source record's Id in (\w+)/.exec(t))) stamped = m[1];
    if (/so the pairing lives in this deployment's memory only/.test(t)) noStamp = t.replace(/^\s*\S+\s+/, '');
    if (/compared with the dry run.*: the two agree\./.test(t)) dry = 'same'; else if (/compared with the dry run.*: the two differ\./.test(t)) dry = t.replace(/^\s*\S+\s+/, '');
  }

  // the table: a row per object, from the numbers History keeps
  let done = 0;
  for (const [obj, s0] of Object.entries(sum)) {
    const s = s0 || {};
    const row = { obj, inserted: num(s.inserted), updated: num(s.updated) + num(s.overwritten),
      refused: num(s.insertedFailed) + num(s.updatedFailed) + num(s.overwrittenFailed) + num(s.relinkFailed) + num(s.connectFailed) + num(s.deletedFailed) + num(s.pulledFailed) + num(s.updatedSourceFailed),
      skipped: (skips[obj] || []).reduce((t, x) => t + x.n, 0), why: [] };
    const other = [[num(s.relinked), 'relinked'], [num(s.connected), 'connected to their parent'], [num(s.deleted), 'deleted from the target'], [num(s.pulled), 'pulled into the source'], [num(s.updatedSource), 'updated in the source']];
    for (const [n, w] of other) if (n) row.why.push(`${f(n)} ${w}`);
    if (num(s.unconfirmed)) row.why.push(`${f(num(s.unconfirmed))} not confirmed written`);
    for (const x of (skips[obj] || [])) row.why.push(`${f(x.n)} skipped: ${x.why}`);
    done += row.inserted + row.updated + other.reduce((t, x) => t + x[0], 0);
    if (!row.inserted && !row.updated && !row.refused && !row.skipped && !row.why.length) continue;
    out.rows.push(row);
    for (const k of Object.keys(out.total)) out.total[k] += row[k];

    // the reasons: one card per message of Salesforce, each with its way out
    const group = (list, op, total) => {
      const by = new Map();
      for (const x of (Array.isArray(list) ? list : [])) {
        const why = String((x && typeof x === 'object' && x.error) || 'Salesforce gave no reason');
        if (!by.has(why)) by.set(why, { names: [], code: '' });
        const g = by.get(why); g.names.push(String((x && typeof x === 'object' && (x.label || x.id)) || x));
        if (!g.code && x && x.code) g.code = String(x.code);
      }
      for (const [why, g] of by) {
        const own = /^not confirmed/i.test(why) ? { what: 'not confirmed', by: '' } : /still shows a different value/i.test(why) ? { what: 'still shows a different value', by: '' } : null;
        const src = own || srcOf(g.code, why, undefined) || { what: 'Salesforce', by: '' };
        // History keeps the first 200 failed records: with one reason, the number is the object's own (hunt 2026-12-19)
        const n = by.size === 1 ? Math.max(g.names.length, total) : g.names.length;
        out.cards.push({ kind: 'refused', obj, op, n, shown: op === 'Insert',
          title: own ? `${f(n)} ${obj} ${own.what === 'not confirmed' ? 'not confirmed written' : 'written, and the org still shows another value'}`
            : `${f(n)} ${obj} ${n === 1 ? 'was' : 'were'} refused by ${src.what}${src.by ? `: ${src.by}` : ''}`,
          message: why, code: g.code, names: g.names.slice(0, 12), more: Math.max(0, n - 12), todo: sftkRunRefusalTodo(src, obj) });
      }
    };
    group(s.failedSourceIds, 'Insert', num(s.insertedFailed));
    const updFailed = num(s.updatedFailed) + num(s.overwrittenFailed), updListed = num(s.failedRecords);
    group(s.failedRecords, 'Update', updFailed);
    if (updListed && updFailed > updListed && new Set(s.failedRecords.map(x => String((x && x.error) || ''))).size > 1) {
      out.cards.push({ kind: 'refused', obj, op: 'Update', n: updFailed - updListed, title: `${f(updFailed - updListed)} more ${obj} failed`,
        message: `The reasons above are of the first ${f(updListed)} failed records.`, todo: 'What to do: fix the reasons above, scan again and deploy the records that are still listed.' });
    }
    if (num(s.unconfirmed)) {
      out.cards.push({ kind: 'unconfirmed', obj, n: num(s.unconfirmed), title: `${f(num(s.unconfirmed))} ${obj} not confirmed written`,
        message: s.writeError ? String(s.writeError) : 'Salesforce did not answer for these records, so they may or may not be in the target.',
        todo: 'What to do: scan again. A record that reads Synced was written; tick and deploy again the ones that are still listed.' });
    }
  }

  // the engine's notes, each as a few words (the whole line stays in the step-by-step log)
  if (byName.fields.size) out.facts.push({ key: 'lookups', text: `${byName.named ? 'Lookups filled by name' : 'Lookups matched in the target'}: ${f(byName.fields.size)} field(s)${byName.miss ? `, ${f(byName.miss)} value(s) had no match in the target when written` : ''}`,
    title: [...byName.fields].join(', ') + (byName.miss ? '. Step by step below says, per field, what happened to the values without a match.' : '') });
  if (blend.seen) out.facts.push({ key: 'blending', text: `Data blending: ${[`${f(blend.hashed)} blended value(s)`, blend.nulled ? `${f(blend.nulled)} left empty` : '', blend.fixed ? `${f(blend.fixed)} set to a fixed value` : ''].filter(Boolean).join(', ')}`, title: 'The same value is blended the same way on every run from this computer.' });
  if (batches.size) out.facts.push({ key: 'batch', text: `Batch size: ${[...batches].map(f).join(', ')}`, title: 'The batch size of this deployment: how many records go to Salesforce in one request.' });
  if (auditOk) out.facts.push({ key: 'audit', text: `Audit after the write: ${f(auditOk)} record(s) read back, nothing readable found`, title: 'The written records were read back and searched for values that look like an e-mail, a phone, a card or an ID number outside the blended fields.' });
  else if (auditFail) out.facts.push({ key: 'audit', tone: 'warn', text: 'Audit after the write: the records could not be read back', title: 'The blending counts are the engine\'s own. To check a value yourself, open a written record from the list of its object above.' });
  if (remembered) out.facts.push({ key: 'remembered', text: `Remembered: ${f(remembered)} new record(s) paired with their source`, title: 'The next scan recognises these records whatever their values are. Kept with this deployment, on this computer.' });
  if (stamped) out.facts.push({ key: 'identity', text: `Identity field: ${stamped}`, title: 'Each new record carries the Id of its source record in this field, so it is recognised from any computer.' });
  else if (noStamp) out.facts.push({ key: 'identity', tone: 'warn', text: 'Identity field: none in the target', title: noStamp });
  if (dry === 'same') out.facts.push({ key: 'dry', text: 'Same as the dry run', title: 'This run did what the dry run of the same selection said it would.' });
  else if (dry) out.facts.push({ key: 'dry', tone: 'warn', text: 'Differs from the dry run', title: `${dry} Step by step below names each difference.` });

  // the verdict. A run did not finish when it was stopped, or when a step of it broke (a line of the log that opens
  // on the error mark; the run's own end line and the engine's per-record lines, which are indented, are not that).
  // …and a line that only repeats the reason Salesforce refused a record with is not one either (live 2026-12-18: one
  // breed refused by a duplicate rule left the whole log open under "did not finish"): its card says it.
  const _refWhy = Object.values((entry && entry.summary) || {}).flatMap(x => ((x && x.failedSourceIds) || []).map(r => String((r && r.error) || '').replace(/\s+/g, ' ').trim())).filter(e => e.length > 8);
  const _isRefusal = t => { const tail = String(t).replace(/^❌\s*[\w.]+:\s*/, '').replace(/\s*\[[A-Z_]+\]\s*$/, '').replace(/\s+/g, ' ').trim(); return tail.length > 8 && _refWhy.some(e => e.includes(tail.slice(0, 60)) || tail.includes(e.slice(0, 60))); };
  const broke = L.some(t => /^❌/.test(t) && !/^❌\s*(The run did not complete|Finished with errors)/.test(t) && !_isRefusal(t));
  const status = String((entry && entry.status) || 'failed'), stopped = !!(entry && entry.stopped);
  const finished = !stopped && !broke;
  const t = out.total;
  out.verdict = { tone: status === 'success' ? 'ok' : status === 'partial' ? 'warn' : 'bad', finished,
    text: o.headline ? String(o.headline)
      : (status === 'success' && finished) ? `Deploy complete: ${f(done)} record(s) written${t.skipped ? `, ${f(t.skipped)} skipped — the table says why` : ''}.`
      : `${finished ? 'Finished with errors' : 'The run did not finish'}: ${done ? `${f(done)} record(s) written` : 'nothing was written'}${t.refused ? `, ${f(t.refused)} failed` : ''}${t.skipped ? `, ${f(t.skipped)} skipped` : ''}. ${finished ? 'The reasons are below, each with what to do.' : 'Step by step below shows where it stopped. Scan again and deploy the records that are still listed.'}` };
  out.openSteps = !finished;
  const seenCards = new Set();
  out.cards = out.cards.filter(c => { const k = `${c.kind}|${c.op || ''}|${c.title}|${c.message || ''}`; if (seenCards.has(k)) return false; seenCards.add(k); return true; });
  return out;
}
// The table, the facts and the cards of sftkRunResult, in the dry run's own classes (one family). part: 'table' = the
// table alone (it stands where the dry run's table stands, above the drawers), 'notes' = the facts and the cards.
function _recRunResultHtml(r, part) {
  if (!r) return '';
  const f = v => Number(v || 0).toLocaleString('en-US');
  const cell = (n, cls) => `<td class="ds-probe-n${n ? ` ${cls}` : ' ds-probe-zero'}">${n ? f(n) : '–'}</td>`;
  const tr = (x, total) => `<tr${total ? ' class="ds-probe-total"' : ''}><th scope="row">${esc(x.obj)}</th>${cell(x.inserted, 'ds-probe-ok')}${cell(x.updated, 'ds-probe-ok')}${cell(x.refused, 'ds-probe-bad')}${cell(x.skipped, 'ds-probe-warn')}<td class="ds-probe-why">${esc((x.why || []).join(' · '))}</td></tr>`;
  const table = r.rows.length ? '<table class="ds-probe-table ds-run-table"><thead><tr><th scope="col">Object</th><th scope="col" class="ds-probe-n">Inserted</th><th scope="col" class="ds-probe-n">Updated</th><th scope="col" class="ds-probe-n" title="Salesforce refused the record, or the write did not hold. The reasons are below, each with what to do.">Failed</th><th scope="col" class="ds-probe-n" title="Left out by the run itself, not refused by Salesforce. The last column says why.">Skipped</th><th scope="col"></th></tr></thead><tbody>'
    + r.rows.map(x => tr(x, false)).join('') + (r.rows.length > 1 ? tr({ obj: 'Total', ...r.total, why: [] }, true) : '') + '</tbody></table>' : '';
  const facts = r.facts.length ? `<div class="ds-prog-verdict-note ds-run-facts">${r.facts.map(x => `<span class="ds-diff-chip${x.tone === 'warn' ? ' ds-run-fact-warn' : ''}" title="${esc(x.title || '')}">${esc(x.text)}</span>`).join(' ')}</div>` : '';
  const own = r.cards.filter(c => !c.shown);
  const unesc = typeof sftkUnescapeSf === 'function' ? sftkUnescapeSf : (x => String(x == null ? '' : x));
  const cards = own.length ? `<div class="ds-run-notices">${own.map(c => `<div class="ds-refuse${c.kind === 'refused' || c.kind === 'audit' ? '' : ' ds-refuse-warn'}"><div class="ds-refuse-hd">${c.op ? `<span class="ds-refuse-op">${esc(c.op)}</span> ` : ''}${esc(c.title)}</div>`
    + (c.message ? `<div class="ds-refuse-msg">${esc(unesc(c.message))}${c.code ? ` <span class="ds-refuse-code">${esc(c.code)}</span>` : ''}</div>` : '')
    + (c.names && c.names.length ? `<div class="ds-refuse-recs">${c.n === 1 ? 'Record' : 'Records'}: ${esc(c.names.join(' · '))}${c.more ? ` · and ${f(c.more)} more, in the list of the object above` : ''}</div>` : '')
    + `<div class="ds-refuse-note">${esc(c.todo)}</div></div>`).join('')}</div>` : '';
  return part === 'table' ? table : part === 'notes' ? facts + cards : table + facts + cards;
}
// Source record types → the target's, by API name WITH the namespace (hunt 2026-12-19). RecordType.DeveloperName has no
// prefix, so the org's own "Partner" and a package's "ns__Partner" on one object answer the same name; matched by it
// alone, whichever row was read last won and records got the other record type without a word. A source record type
// with no exact match takes the one record type of that bare name when there is exactly one; two or more are never
// guessed between. srcRows / tgtRows: [{ Id, DeveloperName, NamespacePrefix }]. → { map: { srcId: tgtId|null },
// unmatched: [name] }. The same function is in background.js and studio-reconcile.js (a test holds them together). PURE.
function sftkRecordTypeMap(srcRows, tgtRows) {
  const full = r => ((r.NamespacePrefix ? r.NamespacePrefix + '__' : '') + r.DeveloperName).toLowerCase();
  const exact = new Map(), bare = new Map();
  for (const r of (tgtRows || [])) {
    exact.set(full(r), r.Id);
    const b = String(r.DeveloperName).toLowerCase();
    bare.set(b, (bare.get(b) || []).concat(r.Id));
  }
  const map = {}, unmatched = [];
  for (const r of (srcRows || [])) {
    const same = bare.get(String(r.DeveloperName).toLowerCase()) || [];
    map[r.Id] = exact.get(full(r)) || (same.length === 1 ? same[0] : null);
    if (!map[r.Id]) unmatched.push((r.NamespacePrefix ? r.NamespacePrefix + '__' : '') + r.DeveloperName);
  }
  return { map, unmatched };
}
// "record" when the drawer holds exactly one, else "records" (owner 2026-12-18: one refused record read
// "Show records"). PURE.
function sftkRunDrawerNoun(d) {
  const n = ((d && d.groups) || []).reduce((t, g) => t + ((g && g.recs) || []).length + Number((g && g.more) || 0), 0);
  return n === 1 ? 'record' : 'records';
}
function _recRunDrawersHtml(drawers, tgtUrl, srcUrl) {
  if (!drawers || !drawers.length) return '';
  const base = side => String((side === 'src' ? srcUrl : tgtUrl) || '').replace(/\/+$/, '');
  const rec = (obj, kind, r) => `<div class="ds-run-rec">
      <div class="ds-run-rec-line"><a href="${esc(base(r.side))}/lightning/r/${esc(obj)}/${esc(r.id)}/view" target="_blank" rel="noopener" title="Open the record in ${esc(orgLabel(base(r.side)))}">${esc(r.label || r.id)} ↗</a>${r.side === 'src' ? `<span class="ds-run-rec-org">in ${esc(orgLabel(base('src')))}: ${r.probe ? 'the dry run wrote nothing, so this opens the source record' : 'nothing was created in the target'}</span>` : ''}<button type="button" class="ds-btn ds-btn-xs ds-run-rec-view" data-run-obj="${esc(obj)}" data-run-src="${esc(r.srcId || '')}" data-run-tgt="${r.side === 'src' ? '' : esc(r.id)}" data-run-label="${esc(r.label || r.id)}" title="${r.side === 'src' ? 'The whole record, to edit: every writable field and lookup with the value it is written with. Change a value there to fix what refused it; it is saved as you type, and the next dry run or run writes it.' : 'The whole record, to edit: every writable field and lookup, with the value in the source and in the target. A value you change is saved as you type, and the next run writes it.'}">▸ record</button></div>
      ${r.error ? `<div class="ds-run-rec-err">${esc(r.error)}</div>` : ''}${r.note ? `<div class="ds-run-rec-note">${esc(r.note)}</div>` : ''}
    </div>`;
  return '<div class="ds-run-drawers">' + drawers.map(d => `<details class="ds-run-drawer${d.failed ? ' ds-run-drawer-bad' : ''}">
      <summary><span class="ds-run-drawer-hd"><b>${esc(d.obj)}</b><span class="ds-run-drawer-state">${esc(d.state)}</span><span class="ds-run-drawer-hint">${sftkRunDrawerNoun(d)}</span></span>
        <span class="ds-prog-bar"><span class="ds-prog-bar-fill" style="width:100%"></span><span class="ds-prog-bar-fail" style="width:${d.failPct}%"></span></span>
        <span class="ds-run-drawer-nums">${esc(d.nums)}</span></summary>
      <div class="ds-run-drawer-body">${d.note ? `<div class="ds-run-grp-hd">${esc(d.note)}</div>` : ''}${d.groups.length
        ? d.groups.map(g => `<div class="ds-run-grp ds-run-grp-${g.kind}"><div class="ds-run-grp-hd">${esc(g.title)} (${(g.recs.length + g.more).toLocaleString('en-US')})${g.more ? ` — the first ${g.recs.length} are listed${g.probe ? '' : '; History has the run, and the target org has every record'}` : ''}</div>${g.recs.map(r => rec(d.obj, g.kind, r)).join('')}</div>`).join('')
        : (d.note ? '' : `<div class="ds-run-grp-hd">${esc(d.emptyText || 'The records of this object are not listed for this run. Open the run in History, or the object in the target org.')}</div>`)}</div>
    </details>`).join('') + '</div>';
}
// PURE. The source record a target record is paired with, read from the scan of its object ('' = not in the scan).
function sftkRunSrcOfTarget(scan, tgtId) {
  if (!scan || !tgtId) return '';
  const same = (a, b) => String(a || '').slice(0, 15) === String(b || '').slice(0, 15);
  for (const k of ['changed', 'identical', 'linkMismatch']) for (const r of (scan[k] || [])) if (r && r.sourceId && same(r.targetId, tgtId)) return r.sourceId;
  return '';
}
// ▸ record (was "View" until 2026-12-12; owner, on a dry run's drawers: "in the view, i would like to be able to edit
// the records as well." / "so change it to the \"record\" view." / "the next run should reflect the new values"): the
// Deploy page's own record window, for one record of the run. It always was that window and its boxes always were
// saved as typed; the button now carries the name the Deploy page gives it, and says so.
function _recRunRecView(btn) {
  const obj = btn.dataset.runObj || '', tgtId = btn.dataset.runTgt || '';
  const ctx = window._sftkRunRecs || {};
  const p = (typeof _reconcileProfile !== 'undefined' && _reconcileProfile && ctx.profile && _reconcileProfile.id === ctx.profile.id) ? _reconcileProfile : ctx.profile;
  const at = p && sftkRunNodeOf(p.tree, obj);
  // an UPDATED record is listed by its target id; a run pairs it with its source, a dry run does not (seen live
  // 2026-12-12: the window of an updated record of a dry run could not be opened) - the scan of the object knows the pair
  const scanOf = at && p && (at.pathKey === '' ? p.lastScan : (p.lastScan && p.lastScan.children && p.lastScan.children[at.pathKey]));
  const srcId = btn.dataset.runSrc || (ctx.srcOf instanceof Map && ctx.srcOf.get(tgtId)) || sftkRunSrcOfTarget(scanOf, tgtId) || '';
  if (!p || !at) { showToast(`The record window could not be opened: ${obj || 'this object'} is not in the deployment any more. Use the record's link to open it in the org.`, 'warning', 7000); return; }
  if (!srcId) { showToast('The source record of this row is not known on this page, so its record window cannot be opened. Use the link to open the record in the org.', 'warning', 7000); return; }
  const prof = at.pathKey === '' ? p : { ...p, tree: at.node, lastScan: (p.lastScan && p.lastScan.children && p.lastScan.children[at.pathKey]) || {}, _full: p };
  sftkOpenValueEditor(prof, obj, at.node, [srcId], tgtId || null, btn.dataset.runLabel || srcId, tgtId ? 'chg' : 'ins', null, btn.dataset.runFocus ? { focus: btn.dataset.runFocus } : undefined);
}
if (typeof document !== 'undefined' && typeof window !== 'undefined' && !window._sftkRunRecViewBound) {
  window._sftkRunRecViewBound = true;
  document.addEventListener('click', e => { const b = e.target && e.target.closest && e.target.closest('.ds-run-rec-view'); if (b) { e.preventDefault(); _recRunRecView(b); } });
}
// o (a dry run, 2026-11-23): { table: sftkProbeTable(), notes: [sentence], fold: true — the lines of the run go
// under a closed "Step by step" so the result is what the eye meets }
function _recRunVerdictTop(prog, status, verdictText, o) {
  if (!prog) return;
  o = o || {};
  prog.querySelector('.ds-prog-cat')?.remove();
  const cards = [...prog.querySelectorAll('.ds-prog-refusal')];   // moved up, not copied
  const lkCards = [...prog.querySelectorAll('.ds-prog-lkdup')];   // 2026-12-11: a lookup key more than one target record carries, with its merge
  if (!verdictText && !cards.length && !lkCards.length && !o.drawersHtml) return;
  const hdr = prog.querySelector('.ds-prog-hdr');
  const top = document.createElement('div');
  top.className = `ds-prog-verdict ds-prog-verdict-${status === 'success' ? 'ok' : status === 'partial' ? 'warn' : 'bad'}`;
  top.innerHTML = (verdictText ? `<div class="ds-prog-verdict-hd">${esc(verdictText)}</div>` : '')
    + _recProbeTableHtml(o.table) + (o.tableHtml || '')
    + (o.drawersHtml || '')
    + (o.resultHtml || '')
    + (o.notes || []).map(n => `<div class="ds-prog-verdict-note">${esc(n)}</div>`).join('')
    + (cards.length ? `<div class="ds-prog-verdict-why"><span>${cards.length === 1 ? 'Why:' : `Why — ${cards.length} reasons:`}</span>${sftkRefuseAllHtml(cards.filter(c => c.querySelector('[data-refuse-fix]')).length)}</div>` : '');
  for (const c of cards) top.appendChild(c);
  if (lkCards.length) { const h = document.createElement('div'); h.className = 'ds-prog-verdict-why'; h.textContent = 'Lookups this run did not set:'; top.appendChild(h); for (const c of lkCards) top.appendChild(c); }
  if (!o.fold) { const more = document.createElement('div'); more.className = 'ds-prog-verdict-more'; more.textContent = 'The full log of this run is below.'; top.appendChild(more); }
  if (hdr && hdr.nextSibling) prog.insertBefore(top, hdr.nextSibling); else prog.appendChild(top);
  // a finished dry run: its headline says "Dry run … Nothing was written", so the header line above it says it
  // twice and goes (owner 2026-11-27, a screenshot: "delete the marked line from here")
  if (o.fold && hdr) hdr.remove();
  if (o.fold) {
    const rest = []; for (let n = top.nextSibling; n; n = n.nextSibling) rest.push(n);
    // an error line of the run is never folded away: it is said again under the table (the headline's own line is not)
    const errs = [...new Set(rest.filter(n => n.nodeType === 1 && n.classList.contains('ds-prog-err') && /^\s*❌/.test(n.textContent) && !/🧪 Dry run (complete|stopped before it finished):/.test(n.textContent) && !(o.real && verdictText && verdictText.includes(n.textContent.replace(/^\s*❌\s*/, '').trim()))).map(n => n.textContent.replace(/^\s*❌\s*/, '').trim()))];
    const said = top.querySelector('.ds-run-notices');   // the result's own cards say a reason too
    if (o.real && (cards.length || said)) { const told = cards.map(c => c.textContent || '').join(' ') + ' ' + ((said && said.textContent) || ''); for (let i = errs.length - 1; i >= 0; i--) { const tail = errs[i].replace(/^[^:]{1,80}:\s*/, ''); if (tail && told.includes(tail)) errs.splice(i, 1); } }
    if (errs.length) {
      const h = document.createElement('div'); h.className = 'ds-prog-verdict-why'; h.textContent = errs.length === 1 ? 'Error:' : `Errors (${errs.length}):`; top.appendChild(h);
      for (const t of errs.slice(0, 6)) { const e = document.createElement('div'); e.className = 'ds-prog-verdict-err'; e.textContent = t; top.appendChild(e); }
      if (errs.length > 6) { const e = document.createElement('div'); e.className = 'ds-prog-verdict-note'; e.textContent = !o.real ? `and ${errs.length - 6} more: dry-run fewer records at a time to see each` : `and ${errs.length - 6} more, in the step-by-step log below`; top.appendChild(e); }
    }
    // a dry run: the bars of its objects sit above the table, not in the fold (owner 2026-12-04, the bars marked:
    // "the marked section ... should be on top of the dry run table")
    if (!o.real) {
      const bars = rest.filter(n => n.nodeType === 1 && n.classList.contains('ds-prog-card'));
      // the drawers carry the bar of each object and open on its records: with them, the plain bars go (2026-12-04)
      const dr = top.querySelector('.ds-run-drawers'), tbl0 = top.querySelector('.ds-probe-table');
      if (dr) { for (const n of bars) { rest.splice(rest.indexOf(n), 1); n.remove(); } if (tbl0) top.insertBefore(dr, tbl0); }
      else if (bars.length) {
        const box = document.createElement('div'); box.className = 'ds-prog-verdict-bars';
        for (const n of bars) { rest.splice(rest.indexOf(n), 1); box.appendChild(n); }
        const tbl = top.querySelector('.ds-probe-table');
        if (tbl) top.insertBefore(box, tbl); else top.appendChild(box);
      }
    }
    // the engine's notes (the i lines) go one fold deeper: they are read when something is asked, not every run
    // (owner 2026-12-04, the notes marked: "i dont think we need all of this")
    const notes = rest.filter(n => n.nodeType === 1 && sftkRunLineIsNote(n.className, n.textContent));
    for (const n of notes) rest.splice(rest.indexOf(n), 1);
    // a finished dry run has no step-by-step card (owner 2026-12-12, the card marked: "remove this card."): its table,
    // drawers and reason cards say all of it, and an error line of it is said again under the table (above).
    const noSteps = !o.real;
    // a finished run: the lines its table, headline, facts and comparison already say leave the step log (2026-12-18)
    if (o.real) {
      const cmp = !!top.querySelector('.ds-hist-drycmp');
      for (const n of rest.slice()) if (n.nodeType === 1 && sftkRunStepSaidAbove(n.className, n.textContent, { cmp })) { rest.splice(rest.indexOf(n), 1); if (n.parentNode) n.parentNode.removeChild(n); }
    }
    if (noSteps) { for (const n of rest.concat(notes)) if (n && n.parentNode) n.parentNode.removeChild(n); }
    else if (rest.length || notes.length) {
      const d = document.createElement('details'); d.className = 'ds-prog-steps';
      const s = document.createElement('summary');
      const lines = rest.reduce((t, n) => t + (n.nodeType === 1 && n.classList.contains('ds-prog-row') ? 1 : 0), 0);
      s.textContent = 'Step by step: what the run did, and the engine\'s notes';
      d.appendChild(s); for (const n of rest) d.appendChild(n);
      if (o.openSteps) d.open = true;   // a run that did not finish: where it stopped is in sight
      if (notes.length) {
        const nd = document.createElement('details'); nd.className = 'ds-prog-notes';
        const ns = document.createElement('summary'); ns.textContent = `Notes of the engine (${notes.length}): lookups, skipped fields, data blending`;
        nd.appendChild(ns); for (const n of notes) nd.appendChild(n);
        d.appendChild(nd);
      }
      prog.appendChild(d);
    }
  }
  try { prog.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) { /* a view without the log */ }
}
// PURE. What a refusal card can offer besides its words (owner 2026-12-04, "do all ur suggestions": fix it from the
// card). src = sftkRefusalSource(...). A validation rule or a record-triggered flow that is named can be switched off
// for the run from the card; everything else is fixed in the record, which the card links to.
// PURE. One button over the reasons that ticks every rule and flow the cards name (owner 2026-12-06, on seven cards
// each with its own button: "can we do a switch them all off button?"). n: the cards that carry a button of their own.
// Nothing for one card: its own button is the same press.
function sftkRefuseAllHtml(n) {
  if (!(n >= 2)) return '';
  return `<button type="button" class="ds-btn ds-btn-xs ds-refuse-all" data-refuse-fix-all title="Ticks every validation rule and flow named on the cards below in the Automation list: each is switched off before the first write of the run and back on when the run ends. A duplicate rule is never switched off, so its card keeps its own advice.">Switch all ${n} off for the run</button>`;
}
function sftkRefusalFix(src) {
  const what = String((src && src.what) || ''), by = String((src && src.by) || '');
  if (by && what === 'a validation rule') return { kind: 'rule', name: by, label: 'Switch ' + by + ' off for the run' };
  if (by && /^a record-triggered flow/.test(what)) return { kind: 'flow', name: by, label: 'Switch ' + by + ' off for the run' };
  return null;
}
// ── THE FIX OFFERS OF A DUPLICATE RULE'S CARD (owner 2026-11-27, a screenshot of a DUPLICATES_DETECTED card of a dry
// run: "why we dont offer to fix this duplication issue?"). A dry run asks Salesforce which record each refused
// record is taken for (background.js, sftkProbeDupAskBody) and hands the answer over with the record: f.dup. ──
// PURE. Which offers apply. recs: [{ id (the source record), label, dup: { ids, allowSave } | nothing }]
// → { pairs: [{ srcId, label, tgtId }]  one record named, and for this record alone: the two can be paired
//     several: [{ label, ids }]          more than one record named: pairing with either would be a guess
//     shared: [{ label, tgtId }]         one record named for two records of the run: only one of them can be it
//     alerts / blocks: the records a rule that only alerts / that blocks refused · unnamed: no record named
//     bypass: a rule that only alerts refused a record, so the header of "bypass duplicate rules" lets it through }
function sftkDupFixOffers(recs) {
  const idOk = id => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(String(id || ''));
  const out = { pairs: [], several: [], shared: [], alerts: 0, blocks: 0, unnamed: 0, bypass: false };
  const one = [], times = new Map();
  for (const r of (Array.isArray(recs) ? recs : [])) {
    const d = r && r.dup;
    if (!d || typeof d !== 'object') { out.unnamed++; continue; }
    if (d.allowSave === true) out.alerts++; else if (d.allowSave === false) out.blocks++;
    const ids = [...new Set((Array.isArray(d.ids) ? d.ids : []).map(String).filter(idOk))];
    if (!ids.length || !idOk(r.id)) { out.unnamed++; continue; }
    const label = String(r.label || r.id);
    if (ids.length > 1) { out.several.push({ label, ids }); continue; }
    one.push({ srcId: String(r.id), label, tgtId: ids[0] });
    times.set(ids[0].slice(0, 15), (times.get(ids[0].slice(0, 15)) || 0) + 1);
  }
  for (const x of one) { if (times.get(x.tgtId.slice(0, 15)) > 1) out.shared.push({ label: x.label, tgtId: x.tgtId }); else out.pairs.push(x); }
  out.bypass = out.alerts > 0;
  return out;
}
// PURE. The offers as the card shows them: each says what it does on an example record, and what the next dry run
// shows. of = sftkDupFixOffers(...) · o: { obj, tgtBase, tgtName, probe }. '' = nothing to offer beyond the card's note.
function sftkDupFixHtml(of, o) {
  const e = typeof esc === 'function' ? esc : (x => String(x));
  const x = o || {}, obj = String(x.obj || ''), org = String(x.tgtName || 'the target'), base = String(x.tgtBase || '').replace(/\/+$/, '');
  if (!of) return '';
  const f = n => Number(n || 0).toLocaleString('en-US');
  const link = (id, text) => base ? `<a href="${e(base)}/lightning/r/${e(obj)}/${e(id)}/view" target="_blank" rel="noopener" title="Open this ${e(obj)} in ${e(org)} (${e(id)})">${e(text)}</a>` : `${e(text)} (${e(id)})`;
  let h = '';
  if (of.pairs.length) {
    const n = of.pairs.length, p0 = of.pairs[0];
    h += `<div class="ds-refuse-acts"><button type="button" class="ds-btn ds-btn-xs" data-dupfix="pair" data-dupfix-obj="${e(obj)}" data-dupfix-pairs="${e(of.pairs.map(p => p.srcId + ':' + p.tgtId).join(','))}" title="Remembers each of these records and the record Salesforce names for it as one record of this deployment. Nothing is written to Salesforce. Both orgs are then read again.">${n === 1 ? 'Pair with the record Salesforce names' : `Pair the ${f(n)} records with the records Salesforce names`}</button><span class="ds-refuse-or">instead of inserting ${n === 1 ? 'it' : 'them'} a second time</span></div>`
      + `<div class="ds-refuse-recs"><b>What the pairing does.</b> Example: Salesforce takes “${e(p0.label)}” for ${link(p0.tgtId, 'this record in ' + org)}. Paired, the two are one record for this deployment; the pairing itself writes nothing to Salesforce. Both orgs are read again and “${e(p0.label)}” leaves the Insert list. Where a compared value differs it is listed as Changed, and the next run updates the record in ${e(org)} with the values of the source. Where none differs it is listed as Synced, and the run leaves it. Press 🧪 Dry run again: no second record is sent. Open the named record first, and pair only when it is the same record.${n > 1 ? ` The other ${f(n - 1)}: ` + of.pairs.slice(1, 7).map(p => `“${e(p.label)}” is taken for ${link(p.tgtId, 'this record')}`).join(' · ') + (n > 7 ? ` · and ${f(n - 7)} more` : '') + '.' : ''}</div>`;
  }
  if (of.several.length) {
    const s0 = of.several[0];
    h += `<div class="ds-refuse-recs"><b>More than one record named${of.several.length > 1 ? ` (${f(of.several.length)} records of the run)` : ''}.</b> Example: Salesforce takes “${e(s0.label)}” for ${f(s0.ids.length)} records in ${e(org)}: ${s0.ids.slice(0, 6).map((id, i) => link(id, 'record ' + (i + 1))).join(' · ')}. Pairing with either would be a guess, so it is not offered. Open them and merge the copies in ${e(org)}, or leave “${e(s0.label)}” out of the run. Then press 🧪 Dry run again: with one record left, this card offers the pairing.</div>`;
  }
  if (of.shared.length) {
    const a = of.shared[0], b = of.shared.find(y => y !== a && y.tgtId.slice(0, 15) === a.tgtId.slice(0, 15)) || a;
    h += `<div class="ds-refuse-recs"><b>One record named for more than one record of the run.</b> Example: Salesforce takes “${e(a.label)}” and “${e(b.label)}” for the same ${link(a.tgtId, 'record in ' + org)}. One record there can be only one record here. Untick one of the two in the Insert list, then press 🧪 Dry run again: this card offers the pairing for the one that stays.</div>`;
  }
  if (of.bypass) {
    const ex = (of.pairs[0] || of.several[0] || of.shared[0] || {}).label;
    h += `<div class="ds-refuse-acts"><button type="button" class="ds-btn ds-btn-xs" data-dupfix="bypass" data-dupfix-obj="${e(obj)}" title="Ticks “bypass duplicate rules” for ${e(obj)} in the Automation panel. The run then sends Salesforce's header that allows the save. No rule is switched off or edited.">Bypass duplicate rules on ${e(obj)} for the run</button><span class="ds-refuse-or">the rule only alerts${of.blocks ? ` for ${f(of.alerts)} of these records` : ''}: use this when the record is NOT a copy</span></div>`
      + `<div class="ds-refuse-recs"><b>What the bypass does.</b> It ticks “bypass duplicate rules” for ${e(obj)} in the Automation panel, and the run tells Salesforce to save although the rule alerts.${ex ? ` Example: “${e(ex)}” is inserted, and ${e(org)} then holds it beside the record it resembles.` : ` Example: a record the rule alerts on is inserted, and ${e(org)} then holds it beside the record it resembles.`} The rule itself is never switched off or edited, and a rule set to Block still refuses. The next 🧪 Dry run sends the same header and lists these records as would be written.</div>`;
  }
  if (of.blocks) {
    h += `<div class="ds-refuse-recs"><b>The rule blocks${of.alerts ? ` ${f(of.blocks)} of these records` : ''}.</b> “bypass duplicate rules” does not let a blocked record through. What to do: ${of.pairs.length ? 'pair it with the record Salesforce names (above) when the two are the same record; otherwise ' : ''}leave the record out of the run, or change in the source the value the rule matches on, and press 🧪 Dry run again.</div>`;
  }
  if (!h && !x.probe && of.unnamed) h = `<div class="ds-refuse-recs"><b>Which record is it a copy of?</b> A run does not ask. Tick these records and press 🧪 Dry run: it asks Salesforce which record each one is taken for, and its card offers to pair the two, so the next run updates that record and inserts no second one.</div>`;
  return h;
}
// PURE. A required field that is empty: the field the card opens the record window on. src = sftkRefusalSource(...).
// Only for an insert: the record of an update is listed by its target id. → the field's API name, or ''.
function sftkRefusalFieldFix(src, op) {
  if (!src || src.what !== 'a required field that is empty' || op === 'Update') return '';
  const first = String(src.by || '').split(',')[0].trim();
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(first) ? first : '';
}
async function _recLogRefused(log, summary, probe, tgtSess, op) {
  const opName = probe ? (op || 'Insert') : '';   // a dry run says under which operation (owner 2026-11-26)
  for (const [obj, s] of Object.entries(summary || {})) {
    const list = (s && s.failedSourceIds) || [];
    if (!list.length) continue;
    const by = new Map();
    for (const f of list) {
      const why = String((f && typeof f === 'object' && f.error) || 'Salesforce gave no reason');
      if (!by.has(why)) by.set(why, { names: [], ids: [], dups: [], code: '' });
      const g = by.get(why);
      g.names.push((f && typeof f === 'object' && (f.label || f.id)) || String(f));
      g.ids.push((f && typeof f === 'object' && /^[a-zA-Z0-9]{15,18}$/.test(String(f.id || ''))) ? String(f.id) : '');
      g.dups.push((f && typeof f === 'object' && f.dup) || null);   // the record a duplicate rule names (a dry run asks)
      if (!g.code && f && f.code) g.code = String(f.code);
    }
    const needRules = [...by.entries()].some(([why, g]) => { const k = sftkRefusalSource(g.code, why, undefined); return /validation rule/.test(k.what); });
    const rules = needRules ? await _recRulesFor(tgtSess, obj) : undefined;
    for (const [why, g] of by) {
      _recRefusedShown.add(why);
      const src = sftkRefusalSource(g.code, why, rules === null ? undefined : rules);
      const n = g.names.length;
      const head = `${n} ${obj} ${probe ? 'would be refused' : (n === 1 ? 'was refused' : 'were refused')} by ${src.what}${src.by ? `: ${src.by}` : ''}`;
      // A dry run switches off what is ticked, like the real run (2026-12-06). Say which of its
      // refusals a real run would NOT meet (owner 2026-11-13).
      const note = probe ? sftkProbePauseNote(src, obj, window._sftkProbePaused) : (typeof sftkRunRefusalTodo === 'function' ? sftkRunRefusalTodo(src, obj) : '');
      const recs = `${g.names.slice(0, 12).join(' · ')}${n > 12 ? ` · and ${n - 12} more (⬇ Report lists them all)` : ''}`;
      // each refused record opens in the source org, where its value is fixed (2026-12-04)
      const srcBase = String((typeof _reconcileProfile !== 'undefined' && _reconcileProfile && _reconcileProfile.sourceOrg) || '').replace(/\/+$/, '');
      const recsHtml = g.names.slice(0, 12).map((nm, i) => (g.ids[i] && srcBase)
        ? `<a href="${esc(srcBase)}/lightning/r/${esc(obj)}/${esc(g.ids[i])}/view" target="_blank" rel="noopener" title="Open this record in ${esc(typeof orgLabel === 'function' ? orgLabel(srcBase) : 'the source org')} to change its value">${esc(nm)}</a>` : esc(nm)).join(' · ')
        + (n > 12 ? ` · and ${n - 12} more (⬇ Report lists them all)` : '');
      const fix = sftkRefusalFix(src);
      // a duplicate rule: pair with the record Salesforce names, or the bypass where the rule only alerts (2026-12-14)
      const _tgtBase = String((tgtSess && tgtSess.orgUrl) || (typeof _reconcileProfile !== 'undefined' && _reconcileProfile && _reconcileProfile.targetOrg) || '');
      const dupOf = (/duplicate rule/.test(src.what) && op !== 'Update' && typeof sftkDupFixOffers === 'function' && typeof sftkDupFixHtml === 'function')
        ? sftkDupFixOffers(g.names.map((nm, i) => ({ id: g.ids[i], label: nm, dup: g.dups[i] }))) : null;
      // the general advice of the card stays unless Salesforce named a record or said whether the rule alerts or blocks
      const dupSaid = !!dupOf && (dupOf.pairs.length + dupOf.several.length + dupOf.shared.length + dupOf.alerts + dupOf.blocks) > 0;
      const dupHtml = dupOf
        ? sftkDupFixHtml(dupOf, { obj, tgtBase: _tgtBase, tgtName: (typeof orgLabel === 'function' && _tgtBase) ? orgLabel(_tgtBase) : 'the target', probe }) : '';
      // a required field that is empty: the record window, opened on that field
      const reqField = (typeof sftkRefusalFieldFix === 'function' && g.ids[0]) ? sftkRefusalFieldFix(src, op) : '';
      const reqHtml = reqField ? `<div class="ds-refuse-acts"><button type="button" class="ds-btn ds-btn-xs ds-run-rec-view" data-run-obj="${esc(obj)}" data-run-src="${esc(g.ids[0])}" data-run-tgt="" data-run-label="${esc(g.names[0])}" data-run-focus="${esc(reqField)}" title="Opens the record window of this record with ${esc(reqField)} found and the cursor in its box. A value typed there is saved as you type, and the next dry run or run writes it.">Fill ${esc(reqField)} on “${esc(g.names[0])}”</button><span class="ds-refuse-or">${n > 1 ? `the other ${(n - 1).toLocaleString('en-US')} open the same way: ▸ record in the list of ${esc(obj)} above` : 'then press 🧪 Dry run again'}</span></div>` : '';
      // ONE card per reason (owner 2026-11-14: "kinda hard to see whats going on") — it was four full-width red lines
      if (typeof log.html === 'function') {
        const card = `<div class="ds-refuse"><div class="ds-refuse-hd"><span class="ds-refuse-n" title="How many records this reason refused — the cards add up to the Refused total above">✗ ${esc(Number(n).toLocaleString('en-US'))} ${n === 1 ? 'record' : 'records'}</span> ${opName ? `<span class="ds-refuse-op">${esc(opName)}</span> ` : ''}${esc(head.replace(/^\d+ /, ''))}</div>`
          + `<div class="ds-refuse-msg">“${esc(sftkUnescapeSf(why))}”${g.code ? ` <span class="ds-refuse-code">${esc(g.code)}</span>` : ''}</div>`
          + `<div class="ds-refuse-recs">${n === 1 ? 'Record' : 'Records'}: ${recsHtml}</div>`
          + (fix ? `<div class="ds-refuse-acts"><button type="button" class="ds-btn ds-btn-xs" data-refuse-fix="${esc(fix.kind)}" data-refuse-name="${esc(fix.name)}" data-refuse-obj="${esc(obj)}" title="Ticks it in the Automation list above: it is switched off before the first write of the run and back on when the run ends.">${esc(fix.label)}</button><span class="ds-refuse-or">or open a record above and change its value in the source</span></div>` : '')
          + dupHtml + reqHtml
          + (note && !dupSaid ? `<div class="ds-refuse-note">${esc(note)}</div>` : '') + '</div>';
        log.html(card, 'ds-prog-refusal');
      } else {
        log('  ✗', head, 'ds-prog-err');
        log('     ', `Salesforce says${g.code ? ` (${g.code})` : ''}: “${why}”`, 'ds-prog-err');
        log('     ', `Record${n === 1 ? '' : 's'}: ${recs}`, 'ds-prog-err');
        if (note) log('     ', note, 'ds-prog-note');
      }
    }
  }
}
// PURE. 2026-12-11 (owner, the two duplicate accounts: a Contact of the run points at an Account, and the target
// holds two Accounts that both match it). The engine and the update leave such a lookup alone and say so in a note;
// with the note they hand over the records (lookupDups), so the card of the run offers the merge there is.
// raw: [{ org, field, obj, by, total, keys: [{ name, ids }] }], from one or more legs of a run.
// → one group per org and lookup field. A value is listed once, and only with two or more well-formed record ids:
// with fewer there is nothing to merge.
function sftkLookupDupGroups(raw) {
  const idOk = id => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(String(id || ''));
  const out = new Map();
  for (const d of (Array.isArray(raw) ? raw : [])) {
    if (!d || !d.org || !/^[A-Za-z][A-Za-z0-9_]*$/.test(String(d.obj || ''))) continue;
    const gk = [d.org, d.field, d.obj, d.by].join('\u0001');
    if (!out.has(gk)) out.set(gk, { org: String(d.org), field: String(d.field || ''), obj: String(d.obj), by: String(d.by || ''), total: 0, keys: [] });
    const g = out.get(gk);
    g.total = Math.max(g.total, Number(d.total) || 0);
    for (const k of (Array.isArray(d.keys) ? d.keys : [])) {
      const name = String(k && k.name != null ? k.name : '');
      const ids = [...new Set(((k && Array.isArray(k.ids) && k.ids) || []).map(String).filter(idOk))];
      if (!name.trim() || ids.length < 2) continue;
      const have = g.keys.find(x => x.name === name);
      if (have) { for (const id of ids) if (!have.ids.includes(id)) have.ids.push(id); } else g.keys.push({ name, ids });
    }
  }
  return [...out.values()].filter(g => g.keys.length).map(g => ({ ...g, total: Math.max(g.total, g.keys.length) }));
}
// PURE. 2026-12-12. The keys to hand over for the merge: those a record of the run carries. The target is asked by the
// FIRST field of a lookup key (and Salesforce compares text without case), so what comes back also holds records the
// run does not point at — "Acme" of London twice while the run points at "Acme" of Paris. Two of those sharing a key
// are not why a lookup of this run was left alone, and the card must not say so or offer their merge.
// idsByKey: Map key → [target ids]; wanted: Set of the keys of the run's records. → [[key, ids]]
function sftkLookupDupWanted(idsByKey, wanted) {
  if (!(idsByKey instanceof Map) || !wanted || typeof wanted.has !== 'function') return [];
  return [...idsByKey].filter(([k]) => wanted.has(k));
}
// PURE. Which side of the deployment an org of such a group is: 'tgt', 'src', or '' when it is neither (the page
// shows another deployment by now). keyOf: _orgKey.
function sftkLookupDupSide(p, org, keyOf) {
  const k = u => String(typeof keyOf === 'function' ? keyOf(u || '') : (u || '')).toLowerCase();
  if (!p || !org || !k(org)) return '';
  if (k(p.targetOrg) === k(org)) return 'tgt';
  if (k(p.sourceOrg) === k(org)) return 'src';
  return '';
}
// PURE. The card of one group: what was found, what the run did about it, and what to do — the merge on each value.
function sftkLookupDupCardHtml(g, orgName) {
  const f = n => Number(n || 0).toLocaleString('en-US');
  const base = String(g.org || '').replace(/\/+$/, '');
  const shown = g.keys.slice(0, 8);
  const row = k => `<div class="ds-lkdup-key"><b>“${esc(k.name)}”</b><span class="ds-refuse-or">${f(k.ids.length)} ${esc(g.obj)} records:</span>`
    + k.ids.slice(0, 6).map((id, i) => `<a href="${esc(base)}/lightning/r/${esc(g.obj)}/${esc(id)}/view" target="_blank" rel="noopener" title="Open this ${esc(g.obj)} in ${esc(orgName)} (${esc(id)})">record ${i + 1}</a>`).join('')
    + (k.ids.length > 6 ? `<span class="ds-refuse-or">and ${f(k.ids.length - 6)} more</span>` : '')
    + `<button type="button" class="ds-btn ds-btn-xs" data-lkdup-merge data-lkdup-org="${esc(g.org)}" data-lkdup-obj="${esc(g.obj)}" data-lkdup-field="${esc(g.field)}" data-lkdup-name="${esc(k.name)}" data-lkdup-ids="${esc(k.ids.join(','))}" title="Opens the merge of these ${esc(g.obj)} records in ${esc(orgName)}: you choose the record that stays and the values it keeps, and the others are merged into it and deleted. Nothing is written before you confirm.">Merge the ${f(k.ids.length)}</button></div>`;
  return `<div class="ds-refuse ds-lkdup"><div class="ds-refuse-hd"><span class="ds-refuse-n">⚠ ${f(g.total)} ${g.total === 1 ? 'value' : 'values'}</span> ${esc(g.field)}: more than one ${esc(g.obj)} in ${esc(orgName)} carries the same ${esc(g.by)}</div>`
    + `<div class="ds-refuse-msg">A record of this run points at its ${esc(g.obj)} by ${esc(g.by)}, and ${esc(orgName)} holds more than one ${esc(g.obj)} with that value. Linking to either would be a guess, so this run did not set ${esc(g.field)} for those records.</div>`
    + shown.map(row).join('')
    + (g.total > shown.length ? `<div class="ds-refuse-recs">Showing ${f(shown.length)} of ${f(g.total)} values. Merge these and run again: the next ones are listed then.</div>` : '')
    + `<div class="ds-refuse-recs"><b>The same ${esc(g.obj)} more than once?</b> Merge the copies here. Both orgs are read again after the merge. Then run again: the lookup finds the one ${esc(g.obj)} that stayed, and the records link to it.</div>`
    + `<div class="ds-refuse-recs"><b>Different records that share the value?</b> Leave them. Match this lookup on a field that tells them apart (Lookup Resolution of the deployment), or pin the right record for each record in its 🔗 Lookup targets panel, and run again.</div></div>`;
}
// One card per lookup field of the run; a value a leg of this run already listed is not listed twice.
let _recLkDupShown = new Set();
function _recLogLookupDups(log, raw) {
  if (!log || typeof log.html !== 'function') return;
  for (const g of sftkLookupDupGroups(raw)) {
    const keys = g.keys.filter(k => !_recLkDupShown.has([g.org, g.obj, g.by, k.name].join('\u0001')));
    if (!keys.length) continue;
    for (const k of keys) _recLkDupShown.add([g.org, g.obj, g.by, k.name].join('\u0001'));
    log.html(sftkLookupDupCardHtml({ ...g, keys, total: Math.max(keys.length, g.total - (g.keys.length - keys.length)) }, typeof orgLabel === 'function' ? orgLabel(g.org) : g.org), 'ds-prog-lkdup');
  }
}
// The engine's own lines. ERRORS FIRST and all of them — four notes used to fill the five lines shown, and the second
// reason of a dry run was never printed (found 2026-11-11). A reason already said by name above is not said twice.
function _recLogEngineLines(log, lines) {
  const shown = (typeof _recRefusedShown !== 'undefined' && _recRefusedShown) || new Set();
  const all = (lines || []).map(String);
  const isNote = t => typeof sftkRunLineIsError === 'function' && /📎/.test(t) && sftkRunLineIsError(t) ? false : t.includes('ℹ') || t.includes('🔗') || t.includes('📎') || t.includes('⚠') || /hand-pick/i.test(t);
  const errs = all.filter(t => !isNote(t) && ![...shown].some(w => t.includes(w)));
  for (const t of errs.slice(0, 40)) log('  ❌', t, 'ds-prog-err');
  if (errs.length > 40) log('  ❌', `…and ${errs.length - 40} more error line(s) — ⬇ Report has them all`, 'ds-prog-err');
  for (const t of all.filter(isNote).slice(0, 5)) log('  ℹ', t.replace(/^\s*[ℹ⚠]\s*/, ''), 'ds-prog-note');
  shown.clear();
}

async function sftkOpenParentsFirst(p, refObj, forObj) {
  const eph = {
    id: `gap_${Date.now()}`,
    name: `${refObj} — parents first`,
    sourceOrg: p.sourceOrg, targetOrg: p.targetOrg,
    ephemeral: true,
    scanConfig: { matchField: 'Name', compareFields: [] },
    tree: { objectType: refObj, where: '', children: [] },
    // The origin may itself be unsaved (a pair clone from 🚀 Deploy with a
    // non-primary target, a ring ⚖): then it is not in _profiles, so keep the
    // object — the way back must always exist (user 2026-10-01: "when i click
    // back to account. nothing occurs").
    _parentOf: { profileId: p.id, objType: forObj, ...(p.ephemeral ? { profile: p } : {}) },
  };
  const res = await runDiffScan(eph);
  if (res?.error) { showToast(`Scan failed: ${res.error}. Try again; if it stays, reload the tabs of both orgs.`, 'error', 6000); return false; }
  eph.lastScan = res;
  _reconcileProfile = eph;
  renderReconcile();
  showToast(`Push these ${(res.missingInTarget || []).length} record(s), then continue back to ${forObj} — the banner up top takes you there.`, 'info', 6500);
  return true;
}

// The RUN GATE the advisor feeds (runReconcile reads it): a required lookup
// into an object the target has NONE of dooms the root inserts.
function sftkParentGapSetGate(p, scan, rootParents, rootHasMissing) {
  const key = `${p.id}|${scan.runAt}`;
  // an object the source has none of cannot doom anything
  const ps = rootHasMissing ? (rootParents || []).filter(s => s.srcCount !== 0) : [];
  _recParentGapState = { key,
    doomed:  ps.filter(s => s.empty && s.required).map(s => s.refObj),
    empties: ps.filter(s => s.empty && !s.required).map(s => s.refObj) };
  return _recParentGapState;
}

async function sftkRecParentGapAdvisor(p, scan, objType, missing) {
  const host = eid('dsRecParentGaps');
  if (!host) return;
  const key = `${p.id}|${scan.runAt}`;
  const wire = () => host.querySelectorAll('[data-recgap]').forEach(b => b.addEventListener('click', async () => {
    const refObj = b.dataset.recgap;
    b.disabled = true; b.textContent = '⏳ scanning…';
    if (!(await sftkOpenParentsFirst(p, refObj, objType))) { b.disabled = false; b.textContent = `➕ Deploy ${refObj} first`; }
  }));
  // Same scan → same verdict; reuse the cached banner without re-probing.
  if (_recParentGapKey === key) {
    if (_recParentGapHtml) { host.innerHTML = _recParentGapHtml; wire(); }
    return;
  }
  if (!(missing || []).length) { _recParentGapState = { key, doomed: [], empties: [] }; return; }
  _recParentGapKey = key; _recParentGapHtml = '';   // claim BEFORE awaiting (no double-probe)
  try {
    await sftkParentSyncLoad();
    const all = _buildAllSessions();
    const srcSess = _resolveSession(p.sourceOrg, all);
    const tgtSess = _resolveSession(p.targetOrg, all);
    if (!srcSess?.sid || !tgtSess?.sid) return;
    const desc = await describe(objType, srcSess.orgUrl, srcSess.sid);
    let tdesc = null;
    try { tdesc = await describe(objType, tgtSess.orgUrl, tgtSess.sid); } catch (_) { tdesc = null; }
    // Objects the profile itself deploys are the engine's job, not a gap.
    const treeObjs = new Set([p.tree?.objectType,
      ...(p.tree?.children || []).map(c => c.objectType || c.childSObject)].filter(Boolean));
    const parents = await sftkParentGapsFor(objType, desc, tdesc, treeObjs, tgtSess);
    if (!parents.length) { _recParentGapState = { key, doomed: [], empties: [] }; return; }
    // Numbered plan (user 2026-08-10: "its very unclear what is the correct
    // order") — the panel is now an explicit ordered checklist: every parent
    // is a numbered step with live status from the session sync map; this
    // deployment is always the LAST step, and the first unfinished step
    // carries a "← next" marker. No more inferring the order.
    const steps = parents.map(g => {
      const vd = _parentSyncVerdicts[sftkParentSyncKey(p.sourceOrg, p.targetOrg, g.refObj)];
      return { ...g, vd, done: sftkParentStepState(g, vd) === 'done',
        // AUTO-VERIFY (user 2026-08-10: "two first steps here should be done
        // automatically on load and not route the user to a reconcile screen
        // without nothing if its aligned") — a parent that EXISTS but has no
        // verdict yet gets scanned in the BACKGROUND below; the checklist
        // fills itself and navigation only appears when there's work to do.
        checking: !g.empty && !vd && !_recParentGapChecked.has(`${key}|${g.refObj}`) };
    });
    const anyEmpty = parents.some(g => g.empty);
    // Two tiers, one flow (user 2026-08-10: "offer the user to compare
    // parent records per orgs first and fix them and then only transfer
    // the childs"): an EMPTY parent object is urgent — deploy it or every
    // lookup lands null; an existing one still deserves a compare-first
    // pass (missing rows / drift there break the children's bridges too).
    // Both buttons run the same one-click: scan the parent pair, open its
    // Transfer, fix, come back — this view refreshes itself.
    const nextIdx = steps.findIndex(s => !s.done);
    const allDone = nextIdx === -1;
    // Feed the RUN GATE — a banner is advice; guaranteed failure gets a stop.
    const doomed = steps.filter(s => s.empty && s.required).map(s => s.refObj);
    _recParentGapState = { key, doomed,
      empties: steps.filter(s => s.empty && !s.required).map(s => s.refObj) };
    const stepHtml = (s, i) => {
      const isNext = i === nextIdx;
      const status = s.done
        ? `<span class="ds-psync ds-psync-ok" title="Last ${esc(s.refObj)} scan on this org pair found nothing missing, nothing changed and no ambiguous key.">✓ in sync${s.vd ? ` · ${esc(timeAgo(s.vd.at))}` : ''}</span> <button class="ds-btn ds-btn-xs" data-recgap="${esc(s.refObj)}" title="Re-scan ${esc(s.refObj)} if the orgs changed since.">↻</button>`
        : s.empty
          ? `<span class="ds-psync ds-psync-bad">missing from target entirely${s.required ? ` · ${esc(objType)}.${esc(s.field)} is REQUIRED` : ''}</span> <button class="ds-btn ds-btn-xs ds-btn-primary" data-recgap="${esc(s.refObj)}" title="Creates a ready-made ${esc(s.refObj)} deployment on this org pair (match by Name) and opens it here — push it, come back, run this one.">➕ Deploy ${esc(s.refObj)}</button>`
        : s.checking
          ? `<span class="ds-lkp-hint">⏳ checking alignment…</span>`
          : s.vd
            ? `<span class="ds-psync ds-psync-bad">${esc(sftkDeployBehindText(s.vd))} · ${esc(timeAgo(s.vd.at))}</span> <button class="ds-btn ds-btn-xs${isNext ? ' ds-btn-primary' : ''}" data-recgap="${esc(s.refObj)}" title="Opens the ${esc(s.refObj)} Transfer with this work waiting — fix, come back, continue down the list.">⚖ Open &amp; fix</button>`
            : `<span class="ds-lkp-hint">couldn't check automatically</span> <button class="ds-btn ds-btn-xs" data-recgap="${esc(s.refObj)}" title="Scans ${esc(s.refObj)} across this org pair and opens its Transfer.">🔍 Compare &amp; fix</button>`;
      return `<div class="ds-ordstep${s.done ? ' ds-ordstep-done' : ''}${isNext ? ' ds-ordstep-next' : ''}">
        <span class="ds-ordstep-num">${i + 1}</span>
        <strong>${esc(s.refObj)}</strong> <span class="ds-lkp-hint">(via ${esc(s.field)})</span>
        ${status}${isNext ? '<span class="ds-ordstep-arrow">← next</span>' : ''}
      </div>`;
    };
    _recParentGapHtml = `<div class="ds-rec-card ${doomed.length ? 'ds-rec-card-bad' : anyEmpty ? 'ds-rec-card-warn' : ''}">
      <div class="ds-rec-card-hd"><span class="ds-rec-card-ico">⛓</span>
        <span class="ds-rec-card-title">${doomed.length ? '⛔ Stop — inserts here fail until the parents exist · ' : ''}Deployment order</span>
        <span class="ds-rec-card-hint">parents first — this deployment's lookups land on them by name</span></div>
      <div class="ds-rec-card-body">
        ${steps.map(stepHtml).join('')}
        <div class="ds-ordstep${allDone ? ' ds-ordstep-next' : ''}">
          <span class="ds-ordstep-num">${steps.length + 1}</span>
          <strong>${esc(objType)}</strong> <span class="ds-lkp-hint">— this deployment</span>
          ${allDone
            ? `<span class="ds-psync ds-psync-ok">parents ready — run the columns below ✓</span><span class="ds-ordstep-arrow">← next</span>`
            : `<span class="ds-lkp-hint">waits for the steps above — its lookups land on those records by name</span>`}
        </div>
      </div>
    </div>`;
    host.innerHTML = _recParentGapHtml;
    wire();
    // Background auto-verify: scan unchecked parents sequentially (parents
    // are reference-sized in a deployment context; the scan has its own
    // 5,000 caps regardless), deposit verdicts, then repaint this panel if
    // it's still on screen. One attempt per parent per scan — a failure
    // falls back to the manual button, never a retry loop.
    const toCheck = steps.filter(s => s.checking);
    if (toCheck.length) {
      (async () => {
        for (const s of toCheck) {
          _recParentGapChecked.add(`${key}|${s.refObj}`);
          try {
            await sftkParentVerifyOne(p, s.refObj);
          } catch (_) { /* manual button remains */ }
        }
        if (_recParentGapKey === key && eid('dsRecParentGaps')) {
          _recParentGapKey = ''; _recParentGapHtml = '';
          sftkRecParentGapAdvisor(p, scan, objType, missing);
        }
      })();
    }
  } catch (_) { /* advisory only — never break the page */ }
}

// tgtId → Name, learned from picks + panel-open resolution this session —
// keeps the chip readable without re-querying on every re-render.
const _lkpNameCache = new Map();

// Repaint every 🔗 badge for one record after a pick/clear — cheaper than
// a full renderReconcile, and it doesn't lose scroll position or selection.
function sftkLkpBadgeRefresh(p, srcId) {
  const n = Object.keys(sftkLkpOvGet(p.tree, p.targetOrg, srcId)).length;
  document.querySelectorAll(`[data-rec-lkp="${CSS.escape(srcId)}"]`).forEach(el => {
    el.classList.toggle('ds-lkp-on', n > 0);
    const c = el.querySelector('.ds-lkp-count');
    if (c) c.textContent = n ? ` ${n}` : '';
  });
}

// The expandable panel behind the 🔗 link: one row per steerable lookup,
// with what the SOURCE currently points at and a target-org search box.
// Picks persist immediately — they're profile config, not run-scoped
// selection state.
async function renderLkpOverridePanel(p, objType, srcId, host, tgtRecId) {
  // Self-heal the target id from the scan instead of trusting the caller:
  // the DOM-threaded attribute went missing on internal re-renders (pick/
  // clear called with 4 args) and the tgt → line silently vanished (user
  // 2026-08-09: "Still doesn't show the target record value"). The changed
  // bucket already knows this record's pair.
  if (!tgtRecId) {
    try {
      tgtRecId = (p.lastScan?.changed || []).find(r => r.sourceId === srcId)?.targetId || null;
    } catch (_) { tgtRecId = null; }
  }
  host.innerHTML = `<div class="ds-drift-compare-loading">Loading lookups…</div>`;
  const allSess = _buildAllSessions();
  const srcSess = _resolveSession(p.sourceOrg, allSess);
  const tgtSess = _resolveSession(p.targetOrg, allSess);
  if (!tgtSess?.sid) {
    host.innerHTML = `<div class="ds-drift-compare-err">⚠ Open ${esc(orgLabel(p.targetOrg || ''))} in a Chrome tab to search its records.</div>`;
    return;
  }
  let desc = null;
  try {
    const d = srcSess?.sid ? srcSess : tgtSess;
    desc = await describe(objType, d.orgUrl, d.sid);
  } catch (_) { desc = null; }
  const refs = sftkLkpRefFields(desc?.fields);
  if (!refs.length) {
    host.innerHTML = `<div class="ds-drift-compare-empty">${esc(objType)} has no lookup fields a hand-pick can steer (audit fields, owner and record type are resolved by the engine itself).</div>`;
    return;
  }
  const cur = sftkLkpOvGet(p.tree, p.targetOrg, srcId);

  // Current values on BOTH sides — what each lookup points at NOW, by the
  // related record's Name when the relationship exposes one (user 2026-08-09:
  // "Why we don't see the actual values of the fields"). Same enhanced-
  // select-with-plain-fallback pattern as fetchDriftRowDetail. The target
  // side only exists for CHANGED rows (missing rows have no target record).
  const fetchRecWithRels = async (sess, recId) => {
    if (!sess?.sid || !recId) return null;
    const enh = ['Id'], plain = ['Id'];
    for (const f of refs) {
      plain.push(f.name); enh.push(f.name);
      if (f.relationshipName) enh.push(`${f.relationshipName}.Name`);
    }
    const q = sel => sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
      _suppressError: true, query: `SELECT ${[...new Set(sel)].join(',')} FROM ${objType} WHERE Id = '${recId}'` });
    let r = await q(enh);
    if (r?.error) r = await q(plain);
    return r?.records?.[0] || null;
  };
  const [srcRec, tgtRec] = await Promise.all([
    fetchRecWithRels(srcSess, srcId),
    fetchRecWithRels(tgtSess, tgtRecId),
  ]);

  // SUGGESTED target records (user 2026-08-10: "I mean the suggested lookup
  // records") — the panel previews what the engine's name-bridge will pick
  // at run time: for each lookup whose source parent has a Name, find the
  // target record with that exact Name. One row → confident suggestion
  // (pinnable); several → ambiguity warning (first match wins — pin to be
  // sure); none → the lookup would land EMPTY, say it loudly.
  const suggestions = {};
  if (tgtSess?.sid && srcRec) {
    await Promise.all(refs.map(async f => {
      const relName = f.relationshipName && srcRec[f.relationshipName] ? srcRec[f.relationshipName].Name : null;
      const refObj = (f.referenceTo || [])[0];
      if (relName == null || !refObj) return;
      try {
        const q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
          _suppressError: true,
          query: `SELECT Id, Name FROM ${refObj} WHERE Name = '${String(relName).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' LIMIT 12` });
        if (q?.error) return;
        const recs = q?.records || [];
        suggestions[f.name] = { srcName: relName, count: recs.length, id: recs[0]?.Id || null, ids: recs.map(r => r.Id), obj: refObj };
        if (recs[0]?.Name != null) _lkpNameCache.set(recs[0].Id, recs[0].Name);
      } catch (_) { /* suggestion is advisory — silence is the fallback */ }
    }));
  }

  // Resolve Names for already-picked target ids (one query per ref object;
  // failures degrade to showing the raw id).
  const byObj = {};
  for (const f of refs) {
    const id = cur[f.name];
    if (id && !_lkpNameCache.has(id)) {
      const obj = (f.referenceTo || [])[0];
      if (obj) (byObj[obj] = byObj[obj] || []).push(id);
    }
  }
  await Promise.all(Object.entries(byObj).map(async ([obj, ids]) => {
    const r = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
      _suppressError: true, query: `SELECT Id, Name FROM ${obj} WHERE Id IN ('${ids.join("','")}')` });
    for (const rec of (r?.records || [])) { if (rec.Name != null) _lkpNameCache.set(rec.Id, rec.Name); }
  }));

  // Record deep-link — lets the user jump from a value straight to the
  // actual record in its org (user: "we should be able to go to the next
  // level"). Plain Lightning URL; opens in a new tab.
  const recHref = (orgUrl, id) => `${String(orgUrl || '').replace(/\/$/, '')}/lightning/r/${id}/view`;
  const valOf = (rec, f) => {
    if (!rec) return { text: null, id: null };
    const rel = f.relationshipName ? rec[f.relationshipName] : null;
    const id = rec[f.name] || null;
    const text = (rel && rel.Name != null) ? String(rel.Name)
               : (id != null && id !== '') ? String(id) : null;
    return { text, id };
  };
  const valHtml = (orgUrl, rec, f, title) => {
    const v = valOf(rec, f);
    const label = v.text == null ? '∅ empty' : v.text;
    return v.id
      ? `<a href="${esc(recHref(orgUrl, v.id))}" target="_blank" rel="noopener" class="ds-lkpo-vallink" title="${esc(title)} — click to open the record in ${esc(orgLabel(orgUrl || ''))}">${esc(label)}</a>`
      : `<span class="ds-lkpo-valempty">${esc(label)}</span>`;
  };
  // a window over the page (the record window) keeps its own unsaved values: the merge dialog would take its place, so no merge button there
  const inModal = !!(host && host.closest && host.closest('#dsModalBox'));
  const rowsHtml = refs.map(f => {
    const refObjs = f.referenceTo || [];
    const picked = cur[f.name];
    const pickedNm = picked ? (_lkpNameCache.get(picked) || picked) : null;
    const sug = picked ? null : suggestions[f.name];
    const sugHtml = !sug ? ''
      : sug.count === 1 && sug.id
        ? `<div class="ds-lkpo-suggest">will connect → <a href="${esc(recHref(p.targetOrg, sug.id))}" target="_blank" rel="noopener" class="ds-lkpo-vallink">${esc(_lkpNameCache.get(sug.id) || sug.srcName)}</a> <span class="ds-psync ds-psync-ok" title="Exactly one ${esc((f.referenceTo || [])[0] || '')} record with this name exists in the target — the engine's name-bridge lands here at run time.">✓ name match</span> <button class="ds-btn ds-btn-xs" data-lkp-pin="${esc(f.name)}|${esc(sug.id)}" title="Pin this exact record — identical to what the engine would do, but explicit and immune to future renames or duplicate names.">📌 pin</button></div>`
      : sug.count >= 2
        ? `<div class="ds-lkpo-suggest"><span class="ds-psync ds-psync-bad">⚠ ${sug.count}${sug.count >= 12 ? '+' : ''} records named “${esc(sug.srcName)}” in the target</span> — a run does not guess between them: it leaves this lookup as it is. Pin the right one from the search below${inModal ? ', or merge the copies from the card of a run that reports them' : ', or merge them if they are the same record: scan again afterwards, and the lookup finds the one that stayed'}.${!inModal && typeof _depLookupDupMerge === 'function' && (sug.ids || []).length >= 2 ? ` <button type="button" class="ds-btn ds-btn-xs" data-lkdup-merge data-lkdup-org="${esc(p.targetOrg || '')}" data-lkdup-obj="${esc(sug.obj || '')}" data-lkdup-field="${esc(objType + '.' + f.name)}" data-lkdup-name="${esc(sug.srcName)}" data-lkdup-ids="${esc(sug.ids.join(','))}" title="Opens the merge of these records in ${esc(orgLabel(p.targetOrg || ''))}: you choose the record that stays and the values it keeps. Nothing is written before you confirm.">Merge the ${sug.count}</button>` : ''}</div>`
        : `<div class="ds-lkpo-suggest"><span class="ds-psync ds-psync-bad">no “${esc(sug.srcName)}” in the target</span> — this lookup would land EMPTY at run time. Deploy the parents first, or pick a record below.</div>`;
    const sv = valOf(srcRec, f), tv = valOf(tgtRec, f);
    const differs = !!tgtRec && String(sv.text ?? '') !== String(tv.text ?? '');
    const same    = !!tgtRec && !differs;
    return `<div class="ds-lkpo-row${differs ? ' ds-lkpo-row-diff' : ''}" data-lkp-field="${esc(f.name)}" data-lkp-objs="${esc(refObjs.join(','))}">
      <div class="ds-lkpo-hd">
        <span class="ds-lkpo-field" title="${esc(f.name)}">${esc(f.label || f.name)}</span>
        <span class="ds-lkpo-type">Lookup(${esc(refObjs.join('/'))})</span>
        ${differs ? `<span class="ds-lkpo-diffchip" title="The two orgs point at different related records — this is the drift an overwrite or a hand-pick fixes">≠ differs</span>` : ''}
        ${same ? `<span class="ds-lkpo-samechip" title="Both orgs point at the same related record (by name)">= in sync</span>` : ''}
      </div>
      <div class="ds-lkpo-valgrid">
        <span class="ds-lkpo-sidetag" title="What the SOURCE record points at right now">SRC</span>
        <span class="ds-lkpo-val">${valHtml(p.sourceOrg, srcRec, f, 'What the SOURCE record points at right now')}</span>
        ${tgtRecId ? `
        <span class="ds-lkpo-sidetag ds-lkpo-sidetag-tgt" title="What the TARGET record points at right now — an overwrite or pick changes this">TGT</span>
        <span class="ds-lkpo-val">${valHtml(p.targetOrg, tgtRec, f, 'What the TARGET record points at right now')}</span>` : ''}
      </div>
      <span class="ds-lkpo-pick">
        ${sugHtml}
        ${picked
          ? `<span class="ds-lkpo-chip" title="Hand-picked target record (${esc(picked)}) — for THIS record in ${esc(orgLabel(p.targetOrg || ''))} the engine writes this exact Id, beating name-matching.">→ <a href="${esc(recHref(p.targetOrg, picked))}" target="_blank" rel="noopener" class="ds-lkpo-vallink" title="Open the picked record in ${esc(orgLabel(p.targetOrg || ''))}">${esc(pickedNm)}</a> <button class="ds-lkpo-clear" data-lkp-clear="${esc(f.name)}" title="Remove the pick — the engine falls back to matching by name">✕</button></span>`
          : `${refObjs.length > 1 ? `<select class="ds-lkpo-objsel" title="Polymorphic lookup — pick which object to search">${refObjs.map(o => `<option>${esc(o)}</option>`).join('')}</select>` : ''}
             <input type="text" class="ds-lkpo-search" data-lkp-search="${esc(f.name)}" placeholder="🔍 search ${esc(refObjs[0] || '')} in ${esc(orgLabel(p.targetOrg || 'target'))}…">
             <div class="ds-lkpo-results" style="display:none"></div>`}
      </span>
    </div>`;
  }).join('');
  host.innerHTML = `<div class="ds-lkpo-panel">
    <div class="ds-lkpo-hdr" title="Hand-pick the exact target record each lookup should point at AFTER deploy — per record, per target org. Picks are saved on the deployment (never exported) and beat name-matching in the engine.">🔗 Lookup targets for this record <span class="ds-lkpo-hdr-sub">saved per target org · overrides name-matching</span></div>
    ${rowsHtml}</div>`;

  host.querySelectorAll('[data-lkp-search]').forEach(inp => {
    const row = inp.closest('.ds-lkpo-row');
    const res = row.querySelector('.ds-lkpo-results');
    let timer = null;
    const run = async () => {
      const term = inp.value.trim();
      const obj = row.querySelector('.ds-lkpo-objsel')?.value || (row.dataset.lkpObjs || '').split(',')[0];
      if (!obj) return;
      res.style.display = 'block';
      res.innerHTML = `<div class="ds-drift-compare-loading">Searching…</div>`;
      const where = term ? ` WHERE Name LIKE '%${sftkLkpSoqlLike(term)}%'` : '';
      // Never fail SILENTLY here — an exception without this catch left the
      // dropdown blank with no explanation (user 2026-08-10: "blank").
      let r;
      try {
        r = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
          _suppressError: true, query: `SELECT Id, Name FROM ${obj}${where} ORDER BY LastModifiedDate DESC LIMIT 15` });
      } catch (e) {
        r = { error: e?.message || String(e) };
      }
      if (r?.error) { res.innerHTML = `<div class="ds-drift-compare-err">⚠ Search failed: ${esc(r.error)} — is ${esc(orgLabel(p.targetOrg || ''))} still signed in?</div>`; return; }
      const recs = r?.records || [];
      res.innerHTML = recs.length
        ? recs.map(x => `<button class="ds-lkpo-hit" data-lkp-hit="${esc(x.Id)}" title="${esc(x.Id)}">${esc(x.Name != null ? x.Name : x.Id)}</button>`).join('')
        : `<div class="ds-drift-compare-empty">No ${esc(obj)} record matches ${term ? `“${esc(term)}”` : 'that'} in the target.</div>`;
      res.querySelectorAll('[data-lkp-hit]').forEach(b => b.addEventListener('click', async () => {
        const field = row.dataset.lkpField;
        sftkLkpOvSet(p.tree, p.targetOrg, srcId, field, b.dataset.lkpHit);
        _lkpNameCache.set(b.dataset.lkpHit, b.textContent);
        if (!p.ephemeral) await storageSaveProfiles();
        sftkLkpBadgeRefresh(p, srcId);
        renderLkpOverridePanel(p, objType, srcId, host, tgtRecId);
      }));
    };
    inp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 300); });
    inp.addEventListener('focus', () => { if (res.style.display === 'none') run(); });
  });
  host.querySelectorAll('[data-lkp-clear]').forEach(b => b.addEventListener('click', async () => {
    sftkLkpOvClear(p.tree, p.targetOrg, srcId, b.dataset.lkpClear);
    if (!p.ephemeral) await storageSaveProfiles();
    sftkLkpBadgeRefresh(p, srcId);
    renderLkpOverridePanel(p, objType, srcId, host, tgtRecId);
  }));
  // 📌 pin the suggested name-match as an explicit pick.
  host.querySelectorAll('[data-lkp-pin]').forEach(b => b.addEventListener('click', async () => {
    const [field, id] = (b.dataset.lkpPin || '').split('|');
    if (!field || !id) return;
    sftkLkpOvSet(p.tree, p.targetOrg, srcId, field, id);
    if (!p.ephemeral) await storageSaveProfiles();
    sftkLkpBadgeRefresh(p, srcId);
    renderLkpOverridePanel(p, objType, srcId, host, tgtRecId);
  }));
}

