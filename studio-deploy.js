'use strict';
// ════════════════════════════════════════════════════════════════════════
// DEPLOY VIEW (BETA) — one page instead of "Run Transfer" + "⚖ Transfer"
// ════════════════════════════════════════════════════════════════════════
// User 2026-09-19: "Can you implement it with the option for us to go back to
// the current view?" — so this page sits BESIDE the classic pages, behind a
// switch (Data Deployment → ✨ New Deploy view), and replaces nothing.
//
// THE RULE OF THIS FILE: it is a PRESENTATION. It owns no engine, no scan and
// no selection state of its own:
//   • the scan        → p.lastScan / scan.children[pathKey]   (runDiffScan, scanReconcileChild)
//   • the selection   → _recSel / _recChildSel                (the Sets ⚖ Transfer uses)
//   • the run         → runReconcile(p, objType, buckets)     (unchanged)
//   • the compare     → sftkOpenDriftCompare, renderLkpOverridePanel
//   • the advisor     → sftkRecParentGapAdvisor               (paints #dsRecParentGaps)
// A record ticked here is written by exactly the code the classic page runs.
// Design + parity checklist: docs/deploy-merge-parity.md, docs/mockups/deploy-merged.html.

// ── the switch ────────────────────────────────────────────────────────────
function sftkDeployViewOn() {
  // 1.5.0: this page IS Data Deployment's page — every door opens it. The one
  // way out is a settings key with no button (support fallback): deployViewClassic.
  return !(typeof _settings === 'object' && _settings && _settings.deployViewClassic === true);
}
async function sftkDeployViewSet(on) {
  _settings.deployViewClassic = !on;
  await storageSaveSettings();
}

// ── PURE helpers (tested in test/deploy-view-0919.test.mjs) ───────────────
// Every object in the deployment, root first, with its tree path.
function sftkDeployObjects(tree) {
  const out = [];
  (function walk(node, path, depth, parentObj) {
    if (!node) return;
    const obj = node.objectType || node.childSObject || '?';
    out.push({ pathKey: path.join('.'), obj, depth, parentObj: parentObj || null, field: node.field || null });
    (node.children || []).forEach((c, i) => walk(c, [...path, i], depth + 1, obj));
  })(tree, [], 0, null);
  return out;
}

// Is this child scan usable for the CURRENT root scan? Same three conditions
// the classic page checks: it succeeded, it belongs to this root scan, and it
// is for this object (a tree edit can put another object on the same path).
function sftkDeployChildFresh(scan, pathKey, obj) {
  const cs = scan && scan.children ? scan.children[pathKey] : null;
  return !!(cs && cs.status === 'success' && cs.rootRunAt === scan.runAt && cs.objectType === obj);
}

// The scan to read for one object: the root scan itself, or its fresh child
// scan; null when that object has no usable scan yet.
function sftkDeployScanFor(scan, o) {
  if (!scan || !o) return null;
  if (o.depth === 0) return scan;
  return sftkDeployChildFresh(scan, o.pathKey, o.obj) ? scan.children[o.pathKey] : null;
}

// Today's Transfer vocabulary, colours and order (user 2026-09-18).
// PURE. How the pairs of a list were found: by the pairs kept from earlier runs (viaMemory), by the identity field
// (viaStamp), or by the matching rule (neither). want = the filter asked for; it holds only while the list has such
// a pair, so a tab without any is never shown empty by a filter chosen on another tab. → { mem, stamp, key, how }
function sftkDepHowCounts(rows, want) {
  let mem = 0, stamp = 0, key = 0;
  for (const x of (rows || [])) { if (x && x.viaMemory) mem++; else if (x && x.viaStamp) stamp++; else key++; }
  const how = (want === 'mem' && mem) || (want === 'stamp' && stamp) || (want === 'key' && key && (mem || stamp)) ? want : '';
  return { mem, stamp, key, how };
}
function sftkDepHowIs(x, how) {
  return how === 'mem' ? !!(x && x.viaMemory) : how === 'stamp' ? !!(x && x.viaStamp) : how === 'key' ? !(x && (x.viaMemory || x.viaStamp)) : true;
}

// PURE. The note under an Insert list whose scan carries more records than it lists (2026-12-15, a scan above
// 100,000): how many are listed, how many are not, how they are selected, and how many of them are selected now.
function sftkDepMoreInsertLine(listed, more, moreSelected, filtered, obj) {
  const N = v => Number(v || 0).toLocaleString('en-US'), o = obj ? ` ${obj}` : '';
  const total = Number(listed || 0) + Number(more || 0);
  const now = moreSelected >= more ? `All ${N(more)} of them are selected` : moreSelected > 0 ? `${N(moreSelected)} of them are selected` : 'None of them is selected';
  return `ℹ ${N(total)}${o} records are not in the target. This list shows the first ${N(listed)}; the other ${N(more)} are not listed one by one. `
    + (filtered ? 'Clear the filter to select them: ' : '') + `✓ All selects the listed records and the other ${N(more)} together, ✗ None clears them, and one run writes whatever is selected. ${now}.`;
}
// PURE. The same note under a Changed list whose scan carries more pairs than it lists.
function sftkDepMoreChangedLine(listed, more, moreSelected, filtered, obj) {
  const N = v => Number(v || 0).toLocaleString('en-US'), o = obj ? ` ${obj}` : '';
  const total = Number(listed || 0) + Number(more || 0);
  const now = moreSelected >= more ? `All ${N(more)} of them are selected` : moreSelected > 0 ? `${N(moreSelected)} of them are selected` : 'None of them is selected';
  return `ℹ ${N(total)}${o} records differ between the orgs. This list shows the first ${N(listed)}; the other ${N(more)} are not listed one by one, so which fields differ is not shown for them. `
    + (filtered ? 'Clear the filter to select them: ' : '') + `→ all selects the listed records and the other ${N(more)} together for an update of the target, ✗ None clears them, and one run updates whatever is selected. ${now}.`;
}
// The Changed source Ids past a root scan's list, unpacked once a scan.
let _depMoreChgKey = null, _depMoreChgIds = [];
function _depMoreChanged(scan) {
  const s = scan || {};
  const k = `${s.runAt || ''}|${typeof s.moreChanged === 'string' ? s.moreChanged.length : 0}`;
  if (k !== _depMoreChgKey) { _depMoreChgKey = k; _depMoreChgIds = sftkScanMoreChangedPairs(s).map(p => p.sourceId); }
  return _depMoreChgIds;
}
// The Insert Ids past a root scan's list, unpacked once a scan.
let _depMoreKey = null, _depMoreIds = [];
function _depMoreInsert(scan) {
  const s = scan || {};
  const k = `${s.runAt || ''}|${typeof s.moreInsert === 'string' ? s.moreInsert.length : 0}`;
  if (k !== _depMoreKey) { _depMoreKey = k; _depMoreIds = sftkScanMoreInsertIds(s); }
  return _depMoreIds;
}

const SFTK_DEPLOY_TABS = [
  { k: 'ins',  bucket: 'missingInTarget', label: '🔴 Insert',         noun: 'to insert',      childOnly: false },
  { k: 'chg',  bucket: 'changed',         label: '🟡 Changed',        noun: 'changed',        childOnly: false },
  { k: 'ext',  bucket: 'onlyInTarget',    label: '🔵 In target only', noun: 'in target only', childOnly: false },
  { k: 'link', bucket: 'linkMismatch',    label: '⇄ Link differs',    noun: 'point at a different parent', childOnly: true },
  { k: 'same', bucket: 'identical',       label: '🟢 Synced',         noun: 'synced',         childOnly: false },
  // Campaign 3 phase 5 — a key both orgs hold more than once: never guessed.
  { k: 'amb',  bucket: 'ambiguous',       label: '⚠ Needs a decision', noun: 'need a decision — not deployed until you choose', childOnly: false },
];

// One plan row per object. `info(scanLike, bucket)` is sftkScanBucketInfo —
// the measured TOTAL even when the stored list is capped; `label(...)` is
// sftkBucketCountLabel. Both injected so this stays pure.
// The count a person reads in a cell or on a tab: the TRUE total. A truncated
// list is a property of the LIST, not of the number — "5,000 of 9,899" under
// SYNCED read as "4,899 are not synced" (user 2026-10-03: "where do i see
// those who are not synced?"). The list itself says how many it shows.
//   complete / capped with a known total → "9,899" ("+" when the total is a floor)
//   capped, total not measured           → "5,000+"
// PURE.
function sftkDeployCountLabel(shown, total, capped, totalIsFloor) {
  const group = n => String(Math.floor(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const known = total != null && Number.isFinite(Number(total)) && Number(total) >= 0;
  if (!capped) return known ? `${group(total)}${totalIsFloor ? '+' : ''}` : group(shown);
  if (known && Number(total) > Number(shown)) return `${group(total)}${totalIsFloor ? '+' : ''}`;
  return `${group(shown)}+`;
}

function sftkDeployPlanRows(tree, scan, info, label) {
  return sftkDeployObjects(tree).map(o => {
    const s = sftkDeployScanFor(scan, o);
    const row = { ...o, scanned: !!s, src: null, tgt: null, cells: {} };
    if (!s) return row;
    row.src = s.fetched && Number.isFinite(s.fetched.src) ? s.fetched.src : null;
    row.tgt = s.fetched && Number.isFinite(s.fetched.tgt) ? s.fetched.tgt : null;
    for (const t of SFTK_DEPLOY_TABS) {
      if (t.childOnly && o.depth === 0) continue;
      const i = info(s, t.bucket);
      const n = i.total != null ? i.total : i.shown;
      row.cells[t.k] = { n, shown: i.shown, capped: !!i.capped, text: label(i.shown, i.total, i.capped, i.totalIsFloor) };
    }
    return row;
  });
}

// The objects THIS run writes: every object with something selected, plus its
// ancestors in the tree (a selected child rides with its missing parents).
// The ⏸ pauses use it — automation is switched off only on the objects in use
// (user 2026-10-03: "it should cancel the validation only for the used objects
// and re enble them afterwards"). PURE. objects: sftkDeployObjects(tree).
function sftkDeployWrittenObjects(objects, recSel, recChildSel) {
  const size = s => (s && typeof s.size === 'number') ? s.size : 0;
  const any = sel => !!sel && Object.values(sel).some(v => size(v) > 0);
  const byPath = new Map((objects || []).map(o => [o.pathKey, o.obj]));
  const out = new Set();
  const addWithAncestors = pathKey => {
    let k = String(pathKey || '');
    for (;;) {
      if (byPath.has(k)) out.add(byPath.get(k));
      if (k === '') break;
      const i = k.lastIndexOf('.');
      k = i < 0 ? '' : k.slice(0, i);
    }
  };
  if (any(recSel)) addWithAncestors('');
  for (const [k, sel] of Object.entries(recChildSel || {})) if (any(sel)) addWithAncestors(k);
  return out;
}

// What is selected, in words and as one number — from the SAME Sets the
// classic page fills. objByPath: { pathKey → object name }.
function sftkDeploySelection(recSel, recChildSel, rootObj, objByPath) {
  const parts = [];
  let total = 0;
  const add = (n, txt) => { if (n) { parts.push(`${n.toLocaleString('en-US')} ${txt}`); total += n; } };
  const r = recSel || {};
  const size = s => (s && typeof s.size === 'number') ? s.size : 0;
  add(size(r.push),      `${rootObj} to insert`);
  add(size(r.overwrite), `${rootObj} to update (source wins)`);
  add(size(r.updSrc),    `${rootObj} to update in the SOURCE (target wins)`);
  add(size(r.pull),      `${rootObj} to pull into the source`);
  add(size(r.del),       `${rootObj} to delete`);
  for (const [k, s] of Object.entries(recChildSel || {})) {
    const o = (objByPath && objByPath[k]) || 'child';
    add(size(s && s.push),      `${o} to insert`);
    add(size(s && s.relink),    `${o} to relink`);
    add(size(s && s.overwrite), `${o} to update`);
    add(size(s && s.del),       `${o} to delete`);
  }
  return { parts, total };
}

// PURE. The records a PII treatment is chosen from: every selected record the run writes INTO THE TARGET with the
// source's values — the inserts and the "source wins" updates, of the root and of every child. A relink writes a
// lookup only, a delete writes nothing, and ← / pull write into the source: none of them is in it.
// → { byObj: { Object: [source ids] }, total, objects }
function sftkDeployPiiScope(recSel, recChildSel, rootObj, objByPath) {
  const sets = {};
  const take = (obj, set) => {
    if (!obj || !set || typeof set.forEach !== 'function') return;
    set.forEach(id => { if (id) (sets[obj] || (sets[obj] = new Set())).add(String(id)); });
  };
  const r = recSel || {};
  take(rootObj, r.push); take(rootObj, r.overwrite);
  for (const [k, s] of Object.entries(recChildSel || {})) {
    const o = objByPath && objByPath[k];
    if (!o || !s) continue;
    take(o, s.push); take(o, s.overwrite);
  }
  const byObj = {};
  let total = 0;
  for (const [o, set] of Object.entries(sets)) if (set.size) { byObj[o] = [...set]; total += set.size; }
  return { byObj, total, objects: Object.keys(byObj).length };
}
// ── 🎭 BLEND ONLY THE MARKED RECORDS (owner 2026-12-01, on the Insert and Changed lists: an option to blend only marked
// records, along with blending all). Each row of an object data blending covers carries a 🎭 mark of its own, apart
// from the tick that puts the record in the run: on = blended (every record starts so), off = written with its real
// values. The marks are kept on the deployment per target (profile.piiPlain, see sftkRecPiiPlain) and the run, the dry
// run, an update and the scan's compare all read them.
// PURE. "Blend only the ticked" for one list: ids = every record of the list, ticked = the Set of ticked ids.
// → { blend: the ticked ids, plain: the others } (nothing ticked → both empty: the press changes nothing).
function sftkDepBlendOnlyTicked(ids, ticked) {
  const all = [...new Set((ids || []).filter(Boolean).map(String))];
  const blend = all.filter(id => ticked && typeof ticked.has === 'function' && ticked.has(id));
  const on = new Set(blend);
  return blend.length ? { blend, plain: all.filter(id => !on.has(id)) } : { blend: [], plain: [] };
}
// PURE. The toast of "Blend all" for a list of n records of obj: one record is a sentence of its own.
function sftkDepBlendAllLine(obj, n) {
  return n === 1 ? `🎭 The one ${obj} of this list is blended.` : `🎭 All ${Number(n).toLocaleString('en-US')} ${obj} of this list are blended.`;
}
// PURE. The toast of "Blend only the ticked": nBlend records stay blended, nPlain are marked as not blended.
function sftkDepBlendTickedLine(obj, nBlend, nPlain) {
  const f = n => Number(n).toLocaleString('en-US');
  if (nPlain) return `🎭 ${f(nBlend)} ticked ${obj} blended, ${f(nPlain)} marked as not blended: ${nPlain === 1 ? 'it is written with its real values' : 'they are written with their real values'} when you deploy ${nPlain === 1 ? 'it' : 'them'}. 🎭 Blend all puts ${nPlain === 1 ? 'it' : 'them'} back.`;
  return nBlend === 1
    ? `🎭 The one ${obj} of this list is ticked, so it is blended. To write it with its real values, untick it and press this again, or press 🎭 on its row.`
    : `🎭 Every ${obj} of this list is ticked, so all ${f(nBlend)} are blended and none is marked as not blended. To write some with their real values, untick them and press this again, or press 🎭 on their rows.`;
}
function _depPlainSet(p) {
  return typeof sftkRecPiiPlain === 'function' ? sftkRecPiiPlain(p && p.piiPlain, _orgKey((p && p.targetOrg) || '')) : new Set();
}
// The mark of these records changes (blend = true: blended again; false: written with their real values). It lands on
// the deployment on the page and on the saved one, and is saved. A dry run made before it no longer speaks for the run.
let _depBlendTold = false;
async function _depPlainMark(p, ids, blend) {
  const key = _orgKey((p && p.targetOrg) || '');
  if (!p || !key) return false;
  if (!(ids || []).length) return true;
  // a run in progress reads the marks leg by leg: they do not change under it (its confirmation named the count)
  if (window._sftkRunActive) { showToast('A run is in progress on this page, so the 🎭 marks were not changed. Wait for it to finish, then press 🎭 again.', 'warning', 7000); return false; }
  const real = _profiles.find(x => x.id === p.id);
  const list = sftkRecPiiPlainMark((p.piiPlain || {})[key], ids, blend);
  for (const t of new Set([p, real].filter(Boolean))) {
    if (list.length) { if (!t.piiPlain || typeof t.piiPlain !== 'object') t.piiPlain = {}; t.piiPlain[key] = list; }
    else if (t.piiPlain) { delete t.piiPlain[key]; if (!Object.keys(t.piiPlain).length) delete t.piiPlain; }
  }
  window._sftkProbeLast = null;
  if (real && !real.ephemeral) {
    try { await storageSaveProfiles(); }
    catch (e) { showToast(`The 🎭 marks could not be saved (${e?.message || e}) — they hold until this page is closed. Free browser storage and press 🎭 again to keep them.`, 'error', 9000); }
  } else if (!_depBlendTold) {
    _depBlendTold = true;
    showToast('This deployment is not saved, so the 🎭 marks hold until this page is closed. Save the deployment to keep them for later runs and scans.', 'info', 8000);
  }
  return true;
}
// PURE. How many fields of these objects the policy already disguises.
// ── Why a pair is on Changed, in words (owner 2026-12-04, on 117 rows that read "from earlier runs · Phone, Fax":
// "we need to explain these records better"). ──
// PURE. fields: the compared fields that differ; isBlended(field): data blending covers it in this deployment.
// kind: 'blend' = every differing field is a blended one (nothing real changed: the source holds the real value, the
// target the blended one this deployment wrote) · 'mixed' · 'real' · 'none' (the scan kept no field names).
function sftkDepChangedWhy(fields, isBlended) {
  const all = [...new Set((fields || []).filter(Boolean).map(String))];
  if (!all.length) return { kind: 'none', real: [], blended: [], text: 'differs', title: 'The scan did not keep which fields differ. Open the record to see both orgs side by side.' };
  const blended = all.filter(x => { try { return !!isBlended(x); } catch (_) { return false; } });
  const real = all.filter(x => !blended.includes(x));
  const list = a => a.slice(0, 3).join(', ') + (a.length > 3 ? ' +' + (a.length - 3) : '');
  if (!real.length) return { kind: 'blend', real, blended, text: 'differs only in blended ' + list(blended),
    title: 'Differs only in: ' + blended.join(', ') + '. Data blending covers ' + (blended.length === 1 ? 'this field' : 'these fields') + ': the source holds the real value and the target the blended value this deployment wrote, so the two never read equal. The difference is most likely the blending itself. An update writes the same blended value again.' };
  if (!blended.length) return { kind: 'real', real, blended, text: 'differs in ' + list(real),
    title: 'Differs in: ' + real.join(', ') + '. The source and the target hold different values. An update writes the source value to the target.' };
  return { kind: 'mixed', real, blended, text: 'differs in ' + list(real) + ' · and in blended ' + list(blended),
    title: 'Differs in: ' + real.join(', ') + ' (different values in the two orgs: an update writes the source value). Also in: ' + blended.join(', ') + ' (covered by data blending: the target holds the blended value, which an update writes again).' };
}
// PURE. The line above a Changed list: how many rows differ only in blended fields, and what that means.
function sftkDepChangedSummary(kinds, tgtLabel) {
  const n = k => (kinds || []).filter(x => x === k).length, f = v => Number(v).toLocaleString('en-US');
  const blend = n('blend'), other = (kinds || []).length - blend;
  if (!blend) return '';
  const rec = v => f(v) + ' record' + (v === 1 ? '' : 's');
  return (other ? rec(blend) + ' of ' + f(blend + other) + ' differ' + (blend === 1 ? 's' : '') : (blend === 1 ? 'This record differs' : 'All ' + f(blend) + ' records differ'))
    + ' only in fields data blending covers: the source holds the real value and ' + tgtLabel + ' the blended one, so they are listed as changed although the difference is most likely the blending itself. Updating them writes the same blended values again; leaving them is safe.'
    + (other ? ' ' + rec(other) + ' ' + (other === 1 ? 'differs' : 'differ') + ' in other fields: those hold different values in the two orgs, and each row names the fields.' : '');
}
// ── The page in order (owner 2026-12-04: "we have so many features it feels off when doing dry run and a
// deployment. how can we improve it and make it feel more fluid and in order?" then "do all ur suggestions"). ──
// PURE. What to do next, in words. st: { running, dupNames, selected, probe: '' | 'passed' | 'refused' | 'stopped',
// out (records the dry run says would be left out), tgt (the target's label) } → { step (0 = none), text, go, goLabel }
function sftkDeployNextStep(st) {
  st = st || {};
  const f = v => Number(v || 0).toLocaleString('en-US'), n = Number(st.selected) || 0, d = Number(st.dupNames) || 0, out = Number(st.out) || 0;
  if (st.running) return { step: 0, text: 'A run is on. Its progress is at the bottom of the page.', go: 'result', goLabel: 'Show it' };
  if (!n && d) return { step: 1, text: f(d) + ' name' + (d === 1 ? ' is' : 's are') + ' held by more than one record. Merge the copies first, so each record is deployed once, or go on and pick records.', go: 'dups', goLabel: 'Show the duplicates' };
  if (!n) return { step: 2, text: 'Pick what to deploy: tick records in the lists below.', go: 'records', goLabel: 'Go to the records' };
  const rec = f(n) + ' record' + (n === 1 ? '' : 's');
  if (st.probe === 'passed') return { step: 4, text: 'The dry run passed. Deploy the ' + rec + ' into ' + (st.tgt || 'the target') + '.', go: 'run', goLabel: 'Go to Deploy' };
  // a dry run that refused nothing and still left records unchecked (deeper than one transaction, or behind a record an earlier step writes)
  if (st.probe === 'refused' && !out) return { step: 3, text: 'The dry run refused none of the ' + rec + ', and could not check every one of them. The result names the ones it did not check and what to do; check them, or deploy as selected.', go: 'result', goLabel: 'Show the result' };
  if (st.probe === 'refused') return { step: 3, text: 'The dry run says ' + f(out) + ' of the ' + rec + ' would be left out. Fix ' + (out === 1 ? 'it' : 'them') + ' from the result, or deploy the other ' + f(Math.max(0, n - out)) + '.', go: 'result', goLabel: 'Show the result' };
  if (st.probe === 'stopped') return { step: 3, text: 'The dry run stopped before it finished, so it says nothing yet. Run it again.', go: 'run', goLabel: 'Go to Dry run' };
  return { step: 3, text: rec + ' selected. Run a dry run first: Salesforce checks every record and nothing is written.', go: 'run', goLabel: 'Go to Dry run' };
}
// PURE. How the last dry run of exactly this selection ended, for the line above and the button below.
function sftkDeployProbeKind(last) {
  if (!last) return { kind: '', out: 0, refused: 0, cascade: 0 };
  const t = last.totals || {}, n = k => Number(t[k]) || 0;
  if (last.incomplete || n('unreached')) return { kind: 'stopped', out: 0, refused: n('refused'), cascade: n('cascade') };
  if (last.status === 'success') return { kind: 'passed', out: 0, refused: 0, cascade: 0 };
  if (!n('probed')) return { kind: 'stopped', out: 0, refused: 0, cascade: 0 };
  // totals.cascade also counts the records a dry run could not check because an earlier step of the run writes what they
  // point at (totals.earlier): the real run writes those, so they are not left out (hunt 2026-12-19)
  const casc = Math.max(0, n('cascade') - n('earlier'));
  return { kind: 'refused', out: n('refused') + casc, refused: n('refused'), cascade: casc };
}
// PURE. The words on the Deploy button: after a dry run that refused records it says how many will be left out.
function sftkDeployRunLabel(total, tgt, pk) {
  const f = v => Number(v || 0).toLocaleString('en-US');
  if (!total) return { text: '▶ Deploy', title: '' };
  const base = '▶ Deploy ' + f(total) + ' selected into ' + tgt;
  if (!pk || pk.kind !== 'refused' || !pk.out) return { text: base, title: '' };
  return { text: base + ' — ' + f(pk.out) + ' will be left out',
    title: 'The dry run of exactly this selection: Salesforce would refuse ' + f(pk.refused) + (pk.cascade ? ', and ' + f(pk.cascade) + ' more would be left out because the parent would be refused' : '') + '. Deploy writes the other ' + f(Math.max(0, total - pk.out)) + '. The reasons are in the dry run result below.' };
}
// PURE. The options of a run on one line. o: { apiMode, bulkThreshold, batch, threads, dup, del, restore, flows, rules }
function sftkDeployOptsLine(o) {
  o = o || {};
  const f = v => Number(v || 0).toLocaleString('en-US');
  const bulk = o.apiMode === 'bulk';
  const parts = [bulk ? 'Bulk API 2.0' : o.apiMode === 'sync' ? 'Collections' : 'Auto (Bulk at ' + f(o.bulkThreshold || 2000) + ' or more)'];
  if (o.batch != null && o.batch !== '') parts.push('batch ' + f(o.batch));
  if (o.threads != null && o.threads !== '') parts.push(f(o.threads) + ' thread' + (Number(o.threads) === 1 ? '' : 's'));
  parts.push(o.dup === 'bypass' ? 'duplicate rules bypassed' : 'duplicate rules respected');
  parts.push(o.del === 'hard' ? 'hard delete' : 'Recycle Bin');
  parts.push(o.restore ? 'restore point on' : 'no restore point');
  if (o.flows) parts.push('flows paused');
  if (o.rules) parts.push('validation rules paused');
  return parts.join(' · ');
}
function _depOptsLinePaint() {
  const el = eid('dsDepOptsLine'); if (!el) return;
  const v = id => { const x = eid(id); return x ? x.value : null; }, c = id => { const x = eid(id); return !!(x && x.checked); };
  el.textContent = sftkDeployOptsLine({ apiMode: v('dsDepApiMode') || 'auto', bulkThreshold: Number((_reconcileProfile || {}).bulkThreshold) || 2000, batch: v('dsDepBatch'), threads: v('dsDepThreads'), dup: v('dsDepDupRules'), del: v('dsDepDeleteMode'), restore: c('dsDepUndoCapture'), flows: c('dsDepFlowPause'), rules: c('dsDepRulePause') });
}
// A refusal card's "Switch … off for the run": ticks the rule or flow in the Automation list (2026-12-04).
function _depPauseTickByName(kind, obj, name, quiet) {
  const st = kind === 'rule' ? _depRulePause : _depFlowPause;
  const items = (st && st.list && (kind === 'rule' ? st.list.rules : st.list.flows)) || [];
  const x = items.find(i => i.object === obj && (kind === 'rule' ? i.name === name : (i.label === name || i.apiName === name)));
  if (!x && quiet) return false;
  if (!x) { showToast(name + ' is not in the Automation list of this run: it is not on this object, or the list was not read. Press Rescan to read the list again, or change the value in the record instead: its name on the card opens it in the source org.', 'warning', 9000); return false; }
  _depPauseSkip.delete(sftkPauseKey(kind, x));
  if (quiet) return true;
  _depPauseTab = obj;
  _depPausePaint(_reconcileProfile);
  _depOptsLinePaint();
  const host = eid('dsDepPausePanel');
  if (host) { const d = host.querySelector('details'); if (d) d.open = true; try { host.scrollIntoView({ block: 'center', behavior: 'auto' }); } catch (_) { /* no view */ } }
  showToast(name + ' is ticked: it is switched off before the first write of the run and back on when the run ends. A 🧪 dry run does the same, so press 🧪 Dry run again to see the result without it.', 'success', 9000);
  return true;
}
// the card now says what was chosen: its note that the item is not ticked is no longer true
function _depRefuseCardDone(b) {
  b.disabled = true; b.textContent = b.dataset.refuseName + ' will be off for the run';
  const card = b.closest('.ds-refuse'); if (card) { const n = card.querySelector('.ds-refuse-note'); if (n) n.remove(); const o = card.querySelector('.ds-refuse-or'); if (o) o.remove(); }
  _depDupFixKeep(b);   // the log is re-drawn from its saved HTML: the card keeps what it now says
}
if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('click', e => {
  const all = e.target && e.target.closest && e.target.closest('[data-refuse-fix-all]');
  if (all) {
    // every card's own button in one press (owner 2026-12-06: "can we do a switch them all off button?")
    const box = all.closest('.ds-prog-verdict') || document, missed = [];
    let done = 0, tab = '';
    for (const b of box.querySelectorAll('[data-refuse-fix]:not(:disabled)')) {
      if (_depPauseTickByName(b.dataset.refuseFix, b.dataset.refuseObj, b.dataset.refuseName, true)) { done++; tab = tab || b.dataset.refuseObj; _depRefuseCardDone(b); }
      else missed.push(b.dataset.refuseName);
    }
    if (done) {
      _depPauseTab = tab; _depPausePaint(_reconcileProfile); _depOptsLinePaint();
      const host = eid('dsDepPausePanel');
      if (host) { const d = host.querySelector('details'); if (d) d.open = true; try { host.scrollIntoView({ block: 'center', behavior: 'auto' }); } catch (_) { /* no view */ } }
    }
    if (!missed.length) { all.disabled = true; all.textContent = 'All ' + done + ' will be off for the run'; _depDupFixKeep(all); }
    showToast((done ? done + (done === 1 ? ' item is' : ' items are') + ' ticked: each is switched off before the first write of the run and back on when the run ends. A 🧪 dry run does the same, so press 🧪 Dry run again to see the result without them.' : '')
      + (missed.length ? (done ? ' ' : '') + 'Not in the Automation list of this run: ' + missed.join(', ') + '. Press Rescan to read the list again, or change the value in the record instead: its name on the card opens it in the source org.' : ''), missed.length ? 'warning' : 'success', 10000);
    return;
  }
  const b = e.target && e.target.closest && e.target.closest('[data-refuse-fix]');
  if (b && _depPauseTickByName(b.dataset.refuseFix, b.dataset.refuseObj, b.dataset.refuseName)) {
    _depRefuseCardDone(b);
    const box = b.closest('.ds-prog-verdict'), allBtn = box && box.querySelector('[data-refuse-fix-all]');
    if (allBtn && !box.querySelector('[data-refuse-fix]:not(:disabled)')) { allBtn.disabled = true; allBtn.textContent = 'All will be off for the run'; _depDupFixKeep(allBtn); }
  }
});
// 2026-12-11 (owner, the two duplicate accounts): a lookup of the run found more than one record for one key — the
// card of the run (sftkLookupDupCardHtml) and the 🔗 Lookup targets panel carry "Merge the N". It is the one merge
// there is (_depMergeCopies): its dialog, its confirmation, its refusals; both orgs are read again after it.
async function _depLookupDupMerge(b) {
  const p = (typeof _reconcileProfile !== 'undefined' && _reconcileProfile) || null;
  const full = (p && p._full) || p;
  const obj = b.dataset.lkdupObj || '', name = b.dataset.lkdupName || '', field = b.dataset.lkdupField || '';
  const ids = String(b.dataset.lkdupIds || '').split(',').filter(Boolean);
  if (window._sftkRunActive) { showToast('A run is in progress, so nothing was merged. Wait for the run to finish, then press Merge again.', 'warning', 7000); return; }
  const side = full ? sftkLookupDupSide(full, b.dataset.lkdupOrg, _orgKey) : '';
  if (!side) { showToast('Nothing was merged: these records are in an org that is not the source or the target of the deployment open on this page. Open the deployment the run belongs to and run it again, or merge the records in Salesforce.', 'warning', 10000); return; }
  b.disabled = true;
  let done = null;
  try { done = await _depMergeCopies(full, side, name, ids, { obj }); }
  finally { if (b.isConnected) b.disabled = !!done; }
  if (!done) return;
  if (b.isConnected) { b.textContent = 'Merged'; _depDupFixKeep(b); }
  showToast(`The ${obj} records of "${name}" are one record now, and both orgs were read again. Run again: ${field || 'the lookup'} finds the record that stayed and links to it.`, 'success', 10000);
}
if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('click', e => {
  const b = e.target && e.target.closest && e.target.closest('[data-lkdup-merge]');
  if (b && !b.disabled) { e.preventDefault(); _depLookupDupMerge(b); }
});
// 2026-12-14 (owner 2026-11-27, on a DUPLICATES_DETECTED card of a dry run: "why we dont offer to fix this duplication
// issue?"): the card of a duplicate rule (sftkDupFixHtml) offers the pairing with the record Salesforce names and,
// where the rule only alerts, the bypass. The pairing is the deployment's own memory (sftkLearnPairs, what ⚠ Needs a
// decision writes); the bypass is the tick of the Automation panel. No duplicate rule is switched off or edited.
// PURE. Which of the pairs can be remembered. A target record that the scan, or the memory, already pairs with
// ANOTHER source record is taken: one record there can be only one record here.
//   pairs: [[srcId, tgtId]] · scan: the scan of the object · mem: { srcId: tgtId } → { learn: [[s, t]], taken: [{ srcId, tgtId, otherSrc }] }
function sftkDupPairPlan(pairs, scan, mem) {
  const k = id => String(id || '').slice(0, 15);
  const owner = new Map();   // target record → the source record it is paired with
  for (const bucket of ['changed', 'identical', 'linkMismatch']) for (const r of ((scan && scan[bucket]) || [])) if (r && r.sourceId && r.targetId) owner.set(k(r.targetId), String(r.sourceId));
  for (const [sId, t] of Object.entries(mem || {})) if (typeof t === 'string' && t && !owner.has(k(t))) owner.set(k(t), sId);
  const learn = [], taken = [];
  for (const p of (Array.isArray(pairs) ? pairs : [])) {
    if (!Array.isArray(p) || !p[0] || !p[1]) continue;
    const o = owner.get(k(p[1]));
    if (o && k(o) !== k(p[0])) taken.push({ srcId: String(p[0]), tgtId: String(p[1]), otherSrc: o }); else learn.push([String(p[0]), String(p[1])]);
  }
  return { learn, taken };
}
// PURE. After the pairing and the re-read: which of the paired source records the scan STILL lists under Insert
// (review 2026-12-14: the toast said "under Changed or Synced now" without looking). scan: the object's scan.
function sftkDupPairLeft(scan, srcIds) {
  const k = id => String(id || '').slice(0, 15);
  const ins = new Set(((scan && scan.missingInTarget) || []).map(r => k(r && r.sourceId)));
  return (Array.isArray(srcIds) ? srcIds : []).filter(sId => sId && ins.has(k(sId))).map(String);
}
// PURE. What "Take the pairing back" does with each record: an answer the memory held BEFORE the pairing (another
// record, or "insert as new") is put back, the others are forgotten. prev: "srcId:value,…" as the button keeps it.
function sftkDupUnpairPlan(srcIds, prev) {
  const was = new Map(String(prev || '').split(',').map(x => x.split(':')).filter(x => x.length === 2 && x[0] && x[1]).map(x => [x[0], x[1]]));
  const relearn = [], forget = [];
  for (const sId of (Array.isArray(srcIds) ? srcIds : [])) { if (was.has(sId)) relearn.push([sId, was.get(sId)]); else forget.push(sId); }
  return { relearn, forget };
}
// the last run's log is kept as HTML across a repaint (_depLastRunLog): what a card says now is kept with it
function _depDupFixKeep(b) {
  const host = b && b.closest && b.closest('.ds-dep-lastlog .ds-rec-progress');
  if (host && _depLastRunLog) _depLastRunLog.html = host.innerHTML;
}
async function _depDupFix(b) {
  const p = (typeof _reconcileProfile !== 'undefined' && _reconcileProfile) || null;
  const full = (p && p._full) || p;
  const kind = b.dataset.dupfix, obj = b.dataset.dupfixObj || '';
  if (window._sftkRunActive) { showToast('A run is in progress, so nothing was changed. Wait for the run to finish, then press the button again.', 'warning', 7000); return; }
  if (!full) { showToast('Nothing was changed: the deployment of this run is not open on this page. Open it on the Deploy page and press 🧪 Dry run again.', 'warning', 9000); return; }
  const or = b.parentElement && b.parentElement.querySelector('.ds-refuse-or');
  if (kind === 'bypass') {
    const key = 'dupe:' + obj, keys = _depDupeKeys(), label = b.textContent;
    if (keys.length && !keys.includes(key)) { showToast(`${obj} has no duplicate rule in the Automation list of this run, so nothing was ticked. Press Rescan to read the list again. If the rule is still not listed, tick “bypass duplicate rules” beside the pause boxes: it covers every object of the run.`, 'warning', 11000); return; }
    b.disabled = true; b.textContent = keys.length ? `Duplicate rules on ${obj} will be bypassed in the run` : 'Duplicate rules of every object will be bypassed in the run';
    if (or) or.textContent = 'ticked in the Automation panel; untick it there to respect the rules again';
    _depDupFixKeep(b);
    try {
      if (keys.length) await _depDupeTick(p, () => { _depPauseSkip.delete(key); });
      else { await sftkRecSetEngine(p, 'duplicateRules', 'bypass'); renderDeploy(); }   // the rules were not listed: the box itself, every object
    } catch (err) { if (b.isConnected) { b.disabled = false; b.textContent = label; } showToast(`The bypass could not be ticked: ${(err && err.message) || err}. Tick “bypass duplicate rules” in the Automation panel yourself.`, 'error', 9000); return; }
    showToast(`“bypass duplicate rules” is ticked for ${keys.length ? obj : 'every object of the run'}: the run tells Salesforce to save a record although a rule alerts on it. No rule is switched off or edited, and a rule set to Block still refuses. Press 🧪 Dry run again: it sends the same header.`, 'success', 11000);
    return;
  }
  const memNow = () => ((_profiles.find(x => x.id === full.id) || full).matchMemory || {})[_orgKey(full.targetOrg || '')] || {};
  if (full.ephemeral || !_profiles.find(x => x.id === full.id)) { showToast('Nothing was paired: this deployment is not a saved one, so it has no memory to keep a pairing in. Save the deployment, press 🧪 Dry run again, and pair from its card.', 'error', 10000); return; }
  if (kind === 'unpair') {
    const srcIds = String(b.dataset.dupfixSrc || '').split(',').filter(Boolean);
    if (!srcIds.length) return;
    b.disabled = true;
    const back = sftkDupUnpairPlan(srcIds, b.dataset.dupfixPrev);
    if (back.forget.length) await window.sftkForgetPairs?.(full.id, full.targetOrg, back.forget);
    if (back.relearn.length) await window.sftkLearnPairs?.(full.id, full.targetOrg, back.relearn);
    const left = back.forget.filter(sId => memNow()[sId]).length + back.relearn.filter(([sId, v]) => memNow()[sId] !== v).length;
    if (left) { if (b.isConnected) b.disabled = false; showToast(`${left.toLocaleString('en-US')} pairing(s) could not be taken back. Press the button again; if it stays, reload this page.`, 'error', 9000); return; }
    const pairBtn = b.parentElement && b.parentElement.querySelector('[data-dupfix="pair"]');
    if (pairBtn) { pairBtn.disabled = false; pairBtn.textContent = pairBtn.dataset.dupfixLabel || 'Pair with the record Salesforce names'; }
    if (or) or.textContent = 'the pairing was taken back; both orgs are read again';
    b.remove(); if (pairBtn) _depDupFixKeep(pairBtn);
    // only the object of the pairing and the objects under it are read again; a pairing in the root moves every
    // child, so then the whole deployment is (2026-12-21: a deployment of many objects was read whole for one pair)
    await _depRescan(p, sftkDeployChangeFrom(full.tree, obj));   // every place of the object in the tree, not the first
    showToast(`The pairing was taken back and both orgs were read again: ${srcIds.length === 1 ? 'the record is' : 'the records are'} listed as before the pairing${back.relearn.length ? ' (an answer this deployment remembered before it is remembered again)' : ', under Insert'}.`, 'success', 9000);
    return;
  }
  if (kind !== 'pair') return;
  const idOk = id => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(String(id || ''));
  const pairs = String(b.dataset.dupfixPairs || '').split(',').map(x => x.split(':')).filter(x => x.length === 2 && idOk(x[0]) && idOk(x[1]));
  const at = sftkRunNodeOf(full.tree, obj);
  const scan = at ? (at.pathKey === '' ? full.lastScan : (full.lastScan && full.lastScan.children && full.lastScan.children[at.pathKey])) : null;
  const plan = sftkDupPairPlan(pairs, scan, memNow());
  const takenTxt = plan.taken.length ? `${plan.taken.length.toLocaleString('en-US')} not paired: the record Salesforce names is already paired with another ${orgLabel(full.sourceOrg || '')} record of this deployment, and one record in ${orgLabel(full.targetOrg || '')} can be only one record here. The refused record is then a copy inside the source: untick it in the Insert list to leave it out, or merge the two in the source and press Rescan.` : '';
  if (!plan.learn.length) { showToast(takenTxt ? 'Nothing was paired. ' + takenTxt : 'Nothing was paired: the card names no record any more. Press 🧪 Dry run again and pair from its card.', 'warning', 12000); return; }
  b.disabled = true;
  const before = memNow();   // what the memory held for these records, so taking the pairing back puts it back
  const prev = plan.learn.filter(([sId, t]) => typeof before[sId] === 'string' && before[sId] && before[sId] !== t && !/[,:]/.test(before[sId])).map(([sId]) => sId + ':' + before[sId]);
  await window.sftkLearnPairs?.(full.id, full.targetOrg, plan.learn);
  // read the memory back: a pairing that was not kept is counted, never assumed
  const now = memNow(), kept = plan.learn.filter(([sId, t]) => now[sId] === t);
  if (!kept.length) { if (b.isConnected) b.disabled = false; showToast('The pairing could not be remembered, so nothing changed. Press the button again; if it stays, reload this page and press 🧪 Dry run again.', 'error', 10000); return; }
  b.dataset.dupfixLabel = b.textContent;
  b.textContent = `Paired: ${kept.length.toLocaleString('en-US')} ${kept.length === 1 ? 'record' : 'records'}`;
  if (or) or.textContent = 'remembered for this deployment; nothing was written to Salesforce';
  const un = document.createElement('button');
  un.type = 'button'; un.className = 'ds-btn ds-btn-xs'; un.dataset.dupfix = 'unpair'; un.dataset.dupfixObj = obj; un.dataset.dupfixSrc = kept.map(x => x[0]).join(',');
  if (prev.length) un.dataset.dupfixPrev = prev.filter(x => kept.some(kp => x.startsWith(kp[0] + ':'))).join(',');
  un.textContent = 'Take the pairing back'; un.title = 'Forgets the pairing made from this card and reads both orgs again: the records are under Insert again, as before. Nothing is written to Salesforce.';
  b.after(un);
  _depDupFixKeep(b);
  const scanNow = () => { const fp = _profiles.find(x => x.id === full.id) || full; return at ? (at.pathKey === '' ? fp.lastScan : (fp.lastScan && fp.lastScan.children && fp.lastScan.children[at.pathKey])) : null; };
  const readAt = (scanNow() || {}).runAt || '';
  await _depRescan(p, sftkDeployChangeFrom(full.tree, obj));   // every place of the object in the tree, not the first
  // look, never assume: a re-read that did not happen, or a scan that still lists the record under Insert, is said
  const after = scanNow(), reread = !!after && !!after.runAt && after.runAt !== readAt && (after.status || 'success') === 'success';
  const still = sftkDupPairLeft(after, kept.map(x => x[0]));
  if (!reread || still.length) {
    showToast(!reread
      ? `${kept.length.toLocaleString('en-US')} ${kept.length === 1 ? 'pairing is' : 'pairings are'} remembered, but ${obj} could not be read again, so the lists on this page are the old ones. Open both orgs in Chrome tabs and press Rescan; do not run before it: the old Insert list would still send ${kept.length === 1 ? 'the record' : 'the records'} as new.${takenTxt ? ' ' + takenTxt : ''}`
      : `${still.length.toLocaleString('en-US')} of the ${kept.length.toLocaleString('en-US')} paired ${kept.length === 1 ? 'record is' : 'records are'} still under Insert after both orgs were read again: the scan did not find the record Salesforce names (it was deleted, or the scan does not read it), or another record is already paired with it. Untick ${still.length === 1 ? 'it' : 'them'} in the Insert list so no second record is sent, or press “Take the pairing back” on the card and pair by hand in Match Review.${takenTxt ? ' ' + takenTxt : ''}`, 'warning', 16000);
    return;
  }
  showToast(`${kept.length.toLocaleString('en-US')} ${kept.length === 1 ? 'record is' : 'records are'} paired with the record Salesforce names, and both orgs were read again: ${kept.length === 1 ? 'it is' : 'they are'} under Changed, Synced or Link differs now, not under Insert. Tick what you deploy and press 🧪 Dry run again: no second record is sent for ${kept.length === 1 ? 'it' : 'them'}.${takenTxt ? ' ' + takenTxt : ''}`, takenTxt ? 'warning' : 'success', 14000);
}
if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('click', e => {
  const b = e.target && e.target.closest && e.target.closest('[data-dupfix]');
  if (b && !b.disabled) { e.preventDefault(); _depDupFix(b); }
});
// PURE. The few words a note above a record list is folded into (owner 2026-12-04, "do all ur suggestions": the
// warnings above the list as short chips that open their explanation). text: the note's own words.
function sftkDepNoteLabel(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().replace(/^[^A-Za-z0-9]+/, '');
  if (!t) return '';
  let m = /^(?:All )?([\d,]+) records?(?: of [\d,]+)? differs? only in fields data blending covers/.exec(t);
  if (m) return m[1] + ' differ' + (m[1] === '1' ? 's' : '') + ' only in blended fields';
  if (/^This record differs only in fields data blending covers/.test(t)) return '1 differs only in blended fields';
  if (/^This list is truncated/.test(t)) return 'This list is truncated';
  const first = t.split(/(?<=[.:;])\s| — /)[0].replace(/[.:;]$/, '');
  return first.length > 64 ? first.slice(0, 61).replace(/\s+\S*$/, '') + '…' : first;
}
// The notes above a record list become chips: a few words each, the whole note one click away.
function _depNotesToChips(host) {
  if (!host || !host.querySelectorAll) return;
  const list = host.querySelector('.ds-dep-list'); if (!list) return;
  const notes = [...host.children].filter(n => n.classList && n.classList.contains('ds-dep-note') && !n.classList.contains('ds-dep-amb-intro') && !n.classList.contains('ds-dep-more') && (n.compareDocumentPosition(list) & 4));
  if (!notes.length) return;
  const row = document.createElement('div'); row.className = 'ds-dep-chips';
  host.insertBefore(row, notes[0]);
  for (const n of notes) {
    const d = document.createElement('details'); d.className = 'ds-dep-chip' + (n.classList.contains('ds-dep-chgwhy') ? ' ds-dep-chip-info' : '');
    const s = document.createElement('summary'); s.textContent = sftkDepNoteLabel(n.textContent) || 'Note'; s.title = 'Open to read the whole note';
    d.appendChild(s); d.appendChild(n); row.appendChild(d);
  }
}
// the "next" button of the line: brings the part it names into view
function _depGo(where) {
  const el = where === 'dups' ? eid('dsDepDupBoard') : where === 'records' ? eid('dsDepList') : where === 'run' ? document.querySelector('.ds-dep-actionbar')
    : (document.querySelector('.ds-dep-lastlog .ds-prog-verdict') || document.querySelector('.ds-dep-lastlog') || eid('dsRecProgress'));
  if (!el) return;
  if (where === 'dups' && el.tagName === 'DETAILS') el.open = true;
  const fold = el.closest('details'); if (fold && fold !== el && !fold.open) fold.open = true;
  try { el.scrollIntoView({ block: where === 'run' ? 'center' : 'start', behavior: 'auto' }); } catch (_) { /* a view without it */ }
}
function sftkDeployPiiCovered(policy, objects) {
  const want = new Set((objects || []).map(o => String(o).toLowerCase()));
  let n = 0;
  for (const [k, rule] of Object.entries(policy || {})) {
    const dot = k.indexOf('.');
    if (rule && dot > 0 && want.has(k.slice(0, dot).toLowerCase())) n++;
  }
  return n;
}

// PURE. The deployment as a nested tree (root → children → grandchildren).
function sftkDeployTreeNodes(tree) {
  return (function walk(node, path, depth) {
    if (!node) return null;
    return { pathKey: path.join('.'), obj: node.objectType || node.childSObject || '?', depth, field: node.field || null,
      children: (node.children || []).map((c, i) => walk(c, [...path, i], depth + 1)).filter(Boolean) };
  })(tree, [], 0);
}

// PURE. What one object's card in the tree says (user 2026-10-05, on the tree:
// "the view of the objects and their relation. how many each hold"): how the
// object hangs under its parent, how many records each org holds, and what is
// left to do — or that it has not been counted, which is never "zero".
//   n          tree node { obj, depth, field }
//   parentObj  the object above it ('' for the root)
//   row        its plan row (sftkDeployPlanRows) or null
// → { role, counted, src, tgt, work: [{ k, icon, n, text, words }], total, inSync }
const SFTK_DEPLOY_NODE_WORK = [
  ['ins', '🔴', 'to insert'], ['chg', '🟡', 'changed'], ['ext', '🔵', 'only in the target'],
  ['link', '⇄', 'linked differently'], ['amb', '⚠', 'need a decision'],
];
// PURE. What the object switcher says under an object's name (owner 2026-11-29: "why it says act on 6" on an object
// with 4 to insert and 1 changed; "the child records has 6 ticked records in total ... and it says act on 10"). The
// old number added the five tabs up: a record that is changed AND linked to a different parent was counted twice,
// and a record only the target holds was counted as work. Now: the records a deployment writes (insert + changed —
// what "Tick all" ticks), and the other tabs named apart, never added in.
//   cells  a plan row's cells { ins, chg, ext, link, amb: { n } } → { deploy, text, title }
function sftkDepObjChipCount(cells) {
  const n = k => (cells && cells[k] && Number(cells[k].n)) || 0, f = v => v.toLocaleString('en-US');
  const deploy = n('ins') + n('chg');
  const more = [n('ext') ? f(n('ext')) + ' in target only' : '', n('amb') ? f(n('amb')) + ' need a decision' : ''].filter(Boolean);
  const text = f(deploy) + ' to deploy' + (more.length ? ' · ' + more.join(' · ') : '');
  const title = [f(n('ins')) + ' to insert', f(n('chg')) + ' changed',
    n('link') ? f(n('link')) + ' linked to a different parent (the same records can also be among the changed)' : '',
    n('ext') ? f(n('ext')) + ' only in the target — not written by a deployment unless you pick delete or pull' : '',
    n('amb') ? f(n('amb')) + ' need a decision before they can be deployed' : ''].filter(Boolean).join(' · ');
  return { deploy, text, title };
}
// PURE. The near-match note, in full (owner 2026-11-29: "what this message means? what the user can do about it?").
// It names the records, says what a deployment would do with them as things stand, and gives the two ways out.
//   n     how many pairs the scan found;  rows  the scan's to-insert rows (the ones carrying nearMiss are named)
function sftkDepNearNote(n, rows) {
  const near = (rows || []).filter(r => r && r.nearMiss);
  const names = near.slice(0, 3).map(r => '"' + String(r.name || r.matchKey || r.sourceId || '?') + '"' + (r.nearMiss.reason ? ' (' + r.nearMiss.reason + ')' : ''));
  const who = names.length ? ': ' + names.join(', ') + (near.length > names.length ? ' and ' + (near.length - names.length) + ' more' : '') : '';
  const one = Number(n) === 1;
  return '≈ ' + n + ' record' + (one ? '' : 's') + ' in the source look' + (one ? 's' : '') + ' like ' + (one ? 'a record' : 'records') + ' the target already holds' + who + '. '
    + 'The values they are matched by differ only in upper/lower case or in spaces, so they count as different records: '
    + (one ? 'it is' : 'they are') + ' listed under Insert, and deploying ' + (one ? 'it' : 'them') + ' creates a second copy in the target. '
    + 'To treat them as the same record, open this object’s matching and switch on Ignore case or Trim spaces, then rescan — '
    + 'or correct the value in one of the orgs. If they really are different records, nothing needs doing. The rows are marked ≈.';
}
function sftkDeployNodeFacts(n, parentObj, row) {
  const role = (n && n.depth) ? `under ${parentObj || '?'} · ${n.field || '?'}` : 'the root object';
  if (!row || !row.scanned) return { role, counted: false, src: null, tgt: null, work: [], total: null, inSync: false };
  const work = SFTK_DEPLOY_NODE_WORK
    .map(([k, icon, words]) => ({ k, icon, words, n: (row.cells && row.cells[k] && Number(row.cells[k].n)) || 0, text: (row.cells && row.cells[k] && row.cells[k].text) || '0' }))
    .filter(w => w.n > 0);
  const total = work.reduce((t, w) => t + w.n, 0);
  return { role, counted: true, src: row.src, tgt: row.tgt, work, total, inSync: total === 0 };
}

// ── page state (presentation only) ────────────────────────────────────────
let _depObjPath = '';      // which object the records panel shows ('' = root)
let _depTab     = 'ins';
let _depFilter  = '';
// 2026-11-30 (owner: "can we do another tab … for the remembered?"): the paired lists (Changed, Synced, Link
// differs) narrowed to how the pair was found: '' all · 'mem' the pairs kept from earlier runs · 'stamp' the identity field
let _depHow = '';
let _depForProfile = null;
let _depAutoScanFor = null;   // the deployment whose objects were read on open (once per opening)
let _depDupNames = 0;   // names held more than once in this deployment's scan (the duplicate board), for the next-step line
// PURE. Does opening a deployment read every object again? Yes, unless its scan is under a minute old.
function sftkDeployOpenRescan(runAt, now) {
  const t = new Date(runAt).getTime();
  return !(Number.isFinite(t) && now - t >= 0 && now - t < 60000);
}
let _depLastRunLog = null;   // { pid, html } — the last run's log, kept across the post-run repaint
const SFTK_DEPLOY_WINDOW = 300;   // rows painted per tab at first; "Show more" / "Show all" extend it
// The window grows per list (object × tab × filter) and resets when the list
// changes (user 2026-10-02: "Showing 300 of 350 … Filter to find a record" —
// "dont think its a good user exp. we need to give the info somehow").
let _depWindow = SFTK_DEPLOY_WINDOW, _depWindowKey = '';
// ⚠ Needs a decision: what the user chose per source record (target id, or
// '__new__'), kept until Apply; reset when the scan or the pair changes. A
// row's suggestion (scan: one field proves the pair) is the default.
let _depAmbPick = new Map(), _depAmbPickKey = '';

function _depChildSel(pathKey) {
  if (!_recChildSel[pathKey]) _recChildSel[pathKey] = { push: new Set(), relink: new Set(), overwrite: new Set(), del: new Set() };
  return _recChildSel[pathKey];
}

// ── ✓ the ticks are remembered (2026-11-05: "I ticked 40 records, went to the
// parent, deployed it, came back — and my ticks were gone") ─────────────────
// Every tick made by hand is packed (sftk-depsel.js) under deployment + target
// org: in memory always, on disk unless counts-only mode is on. After a scan
// lands (a refresh, a run, a child read, the page opened again) the ticks whose
// records are still in the same list come back; the rest are dropped and said.
// Saved on the user's actions only — never from a repaint, so a reset that a
// scan does on its way can never overwrite the memory with "nothing".
let _depSelMem = {};              // key → packed (this session)
let _depSelStore = null;          // the disk copy, read once
let _depSelStamp = '';            // `${key}|${scan.runAt}` the ticks were put back for
let _depSelUnread = null;         // child paths saved but not read for this scan yet
let _depSelNote = '';             // the sentence under the plan
let _depSelKept = 0, _depSelDropped = 0;   // totals for this stamp — the root and each child read later add to them
let _depSelWrite = Promise.resolve();      // disk writes in order, at once (a throttled background tab delays timers)
async function _depSelLoad() {
  if (_depSelStore) return _depSelStore;
  try { const d = await chrome.storage.local.get('sftk_dep_sel'); _depSelStore = (d && d.sftk_dep_sel && typeof d.sftk_dep_sel === 'object') ? d.sftk_dep_sel : {}; }
  catch (_) { _depSelStore = {}; }
  return _depSelStore;
}
function _depSelRemember(p) {
  if (!p || !p.id) return;
  const key = sftkDepSelKey(p.id, p.targetOrg);
  const packed = sftkDepSelPack(_recSel, _recChildSel);
  // a child saved earlier and not read for this scan yet keeps its ticks (they are not in the Sets to pack)
  const prev = _depSelMem[key] || (_depSelStore && _depSelStore[key]);
  if (prev && _depSelUnread && _depSelUnread.length) {
    for (const path of _depSelUnread) if (prev.children && prev.children[path] && !packed.children[path]) packed.children[path] = prev.children[path];
    packed.n = sftkDepSelCount(packed);
  }
  _depSelMem[key] = packed;
  if (_settings && _settings.countsOnly) return;   // no record ids on disk in counts-only mode
  _depSelWrite = _depSelWrite.then(async () => {
    try { const store = await _depSelLoad(); _depSelStore = sftkDepSelStorePut(store, key, packed, 30); await chrome.storage.local.set({ sftk_dep_sel: _depSelStore }); } catch (_) {}
  });
}
// Called by renderDeploy once the scan is fresh. Puts the ticks back once per
// scan (stamp); a child read later gets its own ticks back on that repaint.
async function _depSelRestoreIfDue(p, scan) {
  const key = sftkDepSelKey(p.id, p.targetOrg);
  const stamp = `${key}|${scan.runAt || ''}`;
  const store = await _depSelLoad();
  const packed = _depSelMem[key] || store[key] || null;
  if (_depSelStamp !== stamp) {
    _depSelStamp = stamp; _depSelUnread = null; _depSelNote = ''; _depSelKept = 0; _depSelDropped = 0;
    if (!packed || !sftkDepSelCount(packed)) return;
    if (!sftkDepSelEmpty(_recSel, _recChildSel)) return;   // ticks already made on this scan (↻ Retry, ✓ every insert) win
    const r = sftkDepSelRestore(packed, scan);
    _recSel = r.recSel;
    for (const [k, v] of Object.entries(r.childSel)) _recChildSel[k] = v;
    _depSelUnread = r.unread.length ? r.unread : null;
    _depSelKept = r.kept; _depSelDropped = r.dropped;
    _depSelNote = sftkDepSelLine(_depSelKept, _depSelDropped);
    if (!_depSelMem[key]) _depSelMem[key] = packed;   // from disk: now in memory for the next pack
    return;
  }
  if (_depSelUnread && _depSelUnread.length && packed) {
    const r = sftkDepSelRestore(packed, scan, { root: false, children: _depSelUnread });
    for (const [k, v] of Object.entries(r.childSel)) if (!_recChildSel[k] || !['push', 'relink', 'overwrite', 'del'].some(s => _recChildSel[k][s].size)) _recChildSel[k] = v;
    _depSelUnread = r.unread.length ? r.unread : null;
    _depSelKept += r.kept; _depSelDropped += r.dropped;
    if (r.kept || r.dropped) _depSelNote = sftkDepSelLine(_depSelKept, _depSelDropped);
  }
}

// ↻ Retry failed (History) lands here: the failed records that are still under
// 🔴 Insert get ticked, the rest are reported — never guessed at.
let _depRetry = null;        // { profileId, byPath: { pathKey: [sourceId] } }
let _depRetryNote = '';

// PURE. Every record the target lacks, per scanned object — the input of "tick
// every insert" (user 2026-10-15: "just select all"): sftkDeployRetryPicks then
// applies the parent rule, so a child whose parent is not on the way stays out.
//   → { pathKey: [sourceId] } for the root and every scanned child
function sftkDeployEveryInsert(scan) {
  const out = {};
  if (!scan) return out;
  const ids = s => (s && s.missingInTarget || []).map(r => r.sourceId).filter(Boolean);
  const root = ids(scan);
  if (root.length) out[''] = root;
  for (const [k, s] of Object.entries((scan && scan.children) || {})) { const l = ids(s); if (l.length) out[k] = l; }
  return out;
}

// PURE. Every record both orgs hold with different values, per scanned object — the updates "✓ Tick every record"
// adds to the inserts (owner 2026-11-27: "Should tick all records, both insert and updates"). The source wins,
// as the Changed tab's "→ all" does.   → { pathKey: [sourceId] }
function sftkDeployEveryChanged(scan) {
  const out = {};
  if (!scan) return out;
  const ids = s => (s && s.changed || []).map(r => r.sourceId).filter(Boolean);
  const root = ids(scan);
  if (root.length) out[''] = root;
  for (const [k, s] of Object.entries((scan && scan.children) || {})) { const l = ids(s); if (l.length) out[k] = l; }
  return out;
}

// PURE. Which of a failed run's records can be ticked on this page right now?
// Only Insert rows, and for a child only rows the page would let the user tick
// (rowState is the classic parent rule). Changed rows are counted, not ticked:
// which org wins a row is the user's call.
function sftkDeployRetryPicks(scan, byPath, rowState) {
  const out = { picks: {}, found: 0, inChanged: 0, inTarget: 0, lost: 0, total: 0 };
  for (const [pathKey, ids] of Object.entries(byPath || {})) {
    const want = new Set(ids || []);
    out.total += want.size;
    const isRoot = pathKey === '';
    const s = isRoot ? scan : (scan && scan.children && scan.children[pathKey]);
    if (!s || !want.size) { out.lost += want.size; continue; }
    const depth = isRoot ? 0 : pathKey.split('.').length;
    let pMissing = new Set(), pExists = new Set();
    if (!isRoot) {
      const pk = depth > 1 ? pathKey.split('.').slice(0, -1).join('.') : null;
      const ps = pk === null ? scan : ((scan.children && scan.children[pk]) || {});
      const pm = (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(ps) : { missing: [], exists: [], pairs: [] });   // 2026-12-15: the parents a scan carries past its lists
      pMissing = new Set([...(ps.missingInTarget || []).map(r => r.sourceId), ...pm.missing]);
      pExists  = new Set([...(ps.changed || []).map(r => r.sourceId), ...(ps.identical || []).map(r => r.sourceId), ...(ps.linkMismatch || []).map(r => r.sourceId), ...pm.exists]);   // 2026-12-07: a parent whose own link differs is in the target too
    }
    const ok = r => {
      if (isRoot || typeof rowState !== 'function') return isRoot;
      const st = rowState(r, depth, pMissing, pExists);
      return st !== 'deepblock' && st !== 'untracked';
    };
    const hit = (s.missingInTarget || []).filter(r => want.has(r.sourceId) && ok(r)).map(r => r.sourceId);
    const chg = (s.changed || []).filter(r => want.has(r.sourceId)).length;
    // identical now = written before a stop (or by hand since) — ▶ Continue says so
    const same = (s.identical || []).filter(r => want.has(r.sourceId)).length;
    if (hit.length) out.picks[pathKey] = hit;
    out.found += hit.length; out.inChanged += chg; out.inTarget += same;
    out.lost += Math.max(0, want.size - hit.length - chg);
  }
  return out;
}
function sftkDeployRetryLine(r) {
  if (!r || !r.total) return '';
  return `↻ Retry: ${r.found} of ${r.total} failed record(s) are ticked under 🔴 Insert — check them, then ▶ Run.`
    + (r.inChanged ? ` ${r.inChanged} ${r.inChanged === 1 ? 'is' : 'are'} under 🟡 Changed — pick which org wins ${r.inChanged === 1 ? 'it' : 'each row'}.` : '')
    + (r.lost ? ` ${r.lost} ${r.lost === 1 ? 'is' : 'are'} not in an Insert list of the last scan (already in the target, outside the scan, or an object not scanned yet) — 🔄 Refresh state measures again.` : '');
}
// PURE. The sentence for ▶ Continue (a paused or interrupted run): what was
// ticked then is ticked again where the scan still lists it as missing.
function sftkDeployContinueLine(r) {
  if (!r || !r.total) return '';
  const written = r.inTarget || 0, lost = Math.max(0, (r.lost || 0) - written);
  return `▶ Continue: ${r.found} of the ${r.total} record(s) you had ticked are ticked again under 🔴 Insert — the run did not reach them.`
    + (written ? ` ${written} ${written === 1 ? 'is' : 'are'} in the target already (written before the stop) and ${written === 1 ? 'is' : 'are'} left alone.` : '')
    + (r.inChanged ? ` ${r.inChanged} ${r.inChanged === 1 ? 'is' : 'are'} under 🟡 Changed — pick which org wins ${r.inChanged === 1 ? 'it' : 'each row'}.` : '')
    + (lost ? ` ${lost} ${lost === 1 ? 'is' : 'are'} not listed by this scan (a record that failed keeps its place under ↻ Retry failed).` : '')
    + ' Check the ticks, then ▶ Deploy.';
}
window.sftkDeployRetry = function (profileId, byPath, targetUrl, mode) {
  _depRetry = { profileId, byPath: byPath || {}, mode: mode || 'retry' };
  _depRetryNote = '';
  window.openReconcile?.(profileId, targetUrl);
};

// PURE. Which of the deployment's two orgs has no live session? `resolve`
// is the page's session resolver (org identity aware); an empty list means
// both orgs can be read right now.
function sftkDeployOffline(p, sessions, resolve) {
  const out = [];
  for (const u of [p && p.sourceOrg, p && p.targetOrg]) {
    if (!u) continue;
    let s = null;
    try { s = resolve ? resolve(u) : null; } catch (_) { s = null; }
    if (!s || !s.sid) out.push(u);
  }
  return out;
}

// ── entry points ──────────────────────────────────────────────────────────
// Classic page → this page (the ✨ button in the Transfer header).
window.sftkOpenDeployView = function () {
  if (!_reconcileProfile) return;
  _currentView = 'deploy';
  renderReconcile();            // the seam at the top of renderReconcile routes here
};
// Classic page → one tab of this page's records panel (the 🔀 Show them with their merge button of the duplicate
// note, which the classic page draws too). The tab is asked for, and taken by renderDeploy AFTER its opening reset.
let _depTabAsk = null;
// PURE. What a [data-dep-tab-go] button asks for: { tab, obj } — obj '' is the root object.
function sftkDepTabAsk(dataset) {
  const ds = dataset || {};
  return { tab: String(ds.depTabGo || 'ins'), obj: String(ds.depTabObj || '') };
}
window.sftkOpenDeployTab = function (ask) {
  if (!_reconcileProfile) return;
  _depTabAsk = ask || null;
  _depOpenRecordsFold();
  _currentView = 'deploy';
  Promise.resolve(renderReconcile()).then(() => eid('dsDepRecords')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
};
// This page → classic Transfer, for this visit only (the switch stays on).
window.sftkDeployToClassic = function () {
  _currentView = 'reconcile';
  renderReconcile();
};

// ▶ on a deployment card opens THIS page while the switch is on — it is the
// merged page. With the switch off, ▶ is exactly what it was.
(function () {
  const classicRun = window.runProfile;
  window.sftkClassicRunProfile = classicRun;
  window.runProfile = function (profileId, targetUrl) {
    _depAutoScanFor = null;   // opening a deployment, also the one opened last: its objects are read again
    if (sftkDeployViewOn() && typeof window.openReconcile === 'function') return window.openReconcile(profileId, targetUrl);
    return typeof classicRun === 'function' ? classicRun.apply(this, arguments) : undefined;
  };
})();

// ── the page ──────────────────────────────────────────────────────────────
// ── Between which orgs ──────────────────────────────────────────────────
// Campaign 4 phase 2 (user 2026-10-01): a deployment is a SHAPE; the orgs are
// picked here, from the orgs open in Chrome, every time. The saved pair is
// only "last used". PURE: tests drive it with a canned open-org list.
//   p     the deployment ({ sourceOrg, targetOrg })
//   open  [{ url, key, label }] — sftkOpenOrgs()
//   label (url) → org label;  key (url) → org key
// → { src, tgt (keys, '' when not open), sources, targets, notes[] }
function sftkDeployOrgPicker(p, open, label, key) {
  const srcKey = p.sourceOrg ? key(p.sourceOrg) : '', tgtKey = p.targetOrg ? key(p.targetOrg) : '';
  const srcOpen = !!srcKey && open.some(o => o.key === srcKey);
  const tgtOpen = !!tgtKey && open.some(o => o.key === tgtKey);
  const src = srcOpen ? srcKey : '';
  const targets = open.filter(o => o.key !== src);
  const tgt = tgtOpen && tgtKey !== src ? tgtKey : '';
  const notes = [];
  if (!open.length) notes.push('No Salesforce org is open in Chrome. Open the two orgs in tabs, then come back — this page reads them live.');
  else if (open.length === 1) notes.push(`Only ${open[0].label} is open in Chrome. Open the other org in a tab to deploy between them.`);
  if ((p.sourceOrg || p.targetOrg) && (!srcOpen || !tgtOpen)) {
    const miss = [!srcOpen && p.sourceOrg ? label(p.sourceOrg) : '', !tgtOpen && p.targetOrg ? label(p.targetOrg) : ''].filter(Boolean);
    notes.push(`Last used: ${label(p.sourceOrg || '') || '—'} → ${label(p.targetOrg || '') || '—'}. ${miss.join(' and ')} ${miss.length > 1 ? 'are' : 'is'} not open — open ${miss.length > 1 ? 'them' : 'it'} in Chrome, or pick other open orgs above.`);
  }
  return { src, tgt, sources: open, targets, notes };
}

function _depOrgPickerHtml(p, actionsHtml) {
  const open = (typeof sftkOpenOrgs === 'function') ? sftkOpenOrgs() : [];
  // typeof guards: the runtime test renders this page in a bare VM context
  const m = sftkDeployOrgPicker(p, open, (typeof orgLabel === 'function') ? orgLabel : (u => String(u || '')), (typeof _orgKey === 'function') ? _orgKey : (u => String(u || '')));
  const opt = (o, sel) => `<option value="${esc(o.key)}" ${sel ? 'selected' : ''}>${esc(o.label)}</option>`;
  const named = k => ((m.sources.find(o => o.key === k) || m.targets.find(o => o.key === k) || {}).label) || '';
  const settled = !!(m.src && m.tgt && !m.notes.length);
  // user 2026-10-17: the picker sits above "What the two orgs hold" and folds like the rest — by itself once
  // the pair is set and both orgs are open (the folded line still names the pair)
  return `<div class="ds-rec-card ds-dep-orgs">
    <div class="ds-rec-card-hd"><span class="ds-rec-card-ico">🏢</span><span class="ds-rec-card-title">Between which orgs</span><span class="ds-dep-orgs-hint">${settled ? `${esc(named(m.src))} → ${esc(named(m.tgt))}` : 'only orgs open in Chrome are offered · picking writes nothing'}</span></div>
    <div class="ds-dep-orgs-row">
      <label>From <select id="dsDepSrc" class="ds-select ds-select-sm" aria-label="Source org"><option value="" ${m.src ? '' : 'selected'} disabled>— pick the source —</option>${m.sources.map(o => opt(o, o.key === m.src)).join('')}</select></label>
      <span class="ds-dep-orgs-arrow">→</span>
      <label>To <select id="dsDepTgt" class="ds-select ds-select-sm" aria-label="Target org" ${m.src ? '' : 'disabled'}><option value="" ${m.tgt ? '' : 'selected'} disabled>— pick the target —</option>${m.targets.map(o => opt(o, o.key === m.tgt)).join('')}</select></label>
      <button class="ds-btn ds-btn-xs" id="dsDepSwap" title="Swap source and target" ${m.src && m.tgt ? '' : 'disabled'}>⇄</button>
    </div>
    ${m.notes.map(n => `<div class="ds-dep-orgs-note">${esc(n)}</div>`).join('')}
    ${actionsHtml || ''}
  </div>`;
}

// The pick: set the pair on the deployment (saved as "last used"), drop any
// selection made against the old pair, and repaint — the page then shows the
// pair's scan if it is fresh, else "Read both orgs now". Writes nothing.
async function _depSetPair(p, srcKey, tgtKey) {
  const open = (typeof sftkOpenOrgs === 'function') ? sftkOpenOrgs() : [];
  const src = open.find(o => o.key === srcKey), tgt = open.find(o => o.key === tgtKey);
  if (src && tgt && src.key === tgt.key) { showToast('Source and target must be two different orgs. Pick another org for one of them.', 'warning', 3500); return; }
  const prevTgt = p.targetOrg;
  if (src) p.sourceOrg = src.url;
  if (tgt) p.targetOrg = tgt.url;
  // 2026-11-15: the owner fallback is a User Id of the OLD target. The Builder cleared it on its own two
  // selects only, while the pair is picked HERE — a swap or a new target kept it and the run wrote that Id
  // as OwnerId into the other org. Cleared before the save; the user picks again from the new target.
  if (typeof sftkOwnerFallbackForTarget === 'function' && sftkOwnerFallbackForTarget(p, prevTgt)) {
    showToast('Target changed — the owner fallback user belonged to the old target and was cleared. Pick one again in the deployment\'s owner settings.', 'warning', 7000);
  }
  delete p.sourcePinned; delete p.targetOrgs; delete p._srcCrownMoved;   // old ring fields, retired
  if (src && typeof dsSetPreferredSource === 'function') { try { await dsSetPreferredSource(src.url, { rerender: false }); } catch (_) {} }
  if (!p.ephemeral && typeof storageSaveProfiles === 'function') { try { await storageSaveProfiles(); } catch (_) {} }
  _depForProfile = '';   // a new pair: selections, tab and filter start over
  renderDeploy();
}

function _depWireOrgPicker(p) {
  const cur = () => ({ src: eid('dsDepSrc')?.value || '', tgt: eid('dsDepTgt')?.value || '' });
  eid('dsDepSrc')?.addEventListener('change', () => { const c = cur(); _depSetPair(p, c.src, c.tgt === c.src ? '' : c.tgt); });
  eid('dsDepTgt')?.addEventListener('change', () => { const c = cur(); _depSetPair(p, c.src, c.tgt); });
  eid('dsDepSwap')?.addEventListener('click', () => { const c = cur(); if (c.src && c.tgt) _depSetPair(p, c.tgt, c.src); });
}

async function renderDeploy() {
  // the page's own reads repaint it when they end: never over another page the user has moved to (QA 2026-11-11)
  if (_reconcileProfile && _currentView !== 'deploy' && _currentView !== 'reconcile') return;
  const p = _reconcileProfile;
  if (!p) { _currentView = 'profiles'; renderProfiles(); return; }
  sftkRecResetSelectionFor(p);
  const opening = _depForProfile !== p.id;
  if (opening) { _depForProfile = p.id; _depObjPath = ''; _depTab = 'ins'; _depFilter = ''; if (!_depRetry) _depRetryNote = ''; _depLastRunLog = null; _depSelNote = '';
    // the duplicate board starts closed on every opening, whatever it was left as (owner 2026-12-03); opened, it stays open while the page is worked on
    try { if (typeof _settings === 'object' && _settings && _settings.deployFolds) delete _settings.deployFolds.dups; } catch (_) { /* no settings yet */ } }
  // a tab asked for from the classic page (sftkOpenDeployTab); a tab this object does not have falls back to its first
  if (_depTabAsk) { _depObjPath = _depTabAsk.obj || ''; _depTab = _depTabAsk.tab || 'ins'; _depFilter = ''; _depTabAsk = null; }
  // The post-run refresh repaints this page and used to wipe the run log with
  // it (live run 2026-09-22) — keep the last one and show it under the bar.
  // Mid-run the log is LIVE: keep the node itself (the progress handler and
  // runReconcile's log() hold a reference to it) and put it back after the
  // repaint; snapshot only a finished run (user 2026-10-01: a tab switch froze
  // the counter at 2071/5000 while the engine kept writing).
  const liveLog = window._sftkRunActive ? (window._sftkRunLogNode || eid('dsRecProgress')) : null;
  if (!liveLog) { const cur = eid('dsRecProgress'); if (cur && cur.innerText && cur.innerText.trim()) _depLastRunLog = { pid: p.id, html: cur.innerHTML }; }
  if (_depLastRunLog && _depLastRunLog.pid !== p.id) _depLastRunLog = null;

  const objType = p.tree?.objectType || p.tree?.childSObject || '?';
  const scan = p.lastScan;
  const fresh = sftkRecScanFresh(p);
  if (fresh && scan) { try { await _depSelRestoreIfDue(p, scan); } catch (_) {} }
  const srcL = orgLabel(p.sourceOrg || ''), tgtL = orgLabel(p.targetOrg || '');
  // Sessions: said up front, like the classic page's banner — not discovered by
  // a failed click (headless live test 2026-09-22: target closed → the page
  // looked ready and only a toast said otherwise).
  const offline = sftkDeployOffline(p, (typeof _buildAllSessions === 'function') ? _buildAllSessions() : [], u => (typeof _resolveSession === 'function') ? _resolveSession(u, (typeof _buildAllSessions === 'function') ? _buildAllSessions() : []) : null);
  const offlineHtml = offline.length
    ? `<div class="ds-rec-card ds-rec-card-warn"><div class="ds-rec-card-line">⚠ ${offline.map(u => `<b>${esc(orgLabel(u))}</b>`).join(' and ')} ${offline.length > 1 ? 'are' : 'is'} not open in a Chrome tab — this page reads both orgs live, so open ${offline.length > 1 ? 'them' : 'it'} and come back. Nothing here is stale on purpose: what you see below is the last scan, if there is one.</div></div>`
    : '';
  // A run or a rollback that finished after this scan makes its numbers a
  // fiction — refresh once, unasked, exactly as the classic page did (user
  // 2026-09-22: "i rolled back so i need to see two of them now").
  let rescanQueued = false;   // this render is about to be replaced by a fresh read of both orgs
  if (fresh && scan.runAt) {
    let staleRun = null;
    try { staleRun = sftkScanStaleRun(_history, p, scan.runAt, _depReadObjects(p)); } catch (_) { staleRun = null; }
    if (staleRun && _recAutoRefreshKey !== `${p.id}|${staleRun.id}`) {
      _recAutoRefreshKey = `${p.id}|${staleRun.id}`;
      showToast(`↻ ${staleRun.kind === 'rollback' ? 'A rollback' : 'A run'} changed these orgs after the last scan — refreshing state…`, 'info', 3000);
      rescanQueued = true;
      setTimeout(() => _depRescan(p), 0);
    }
  }

  // A parents-first step was opened FROM another deployment — the way back is
  // to that deployment, not to the list (user 2026-09-21).
  const origin = _depOrigin(p);
  const header = dsViewHeader({
    icon: 'swap',
    back: origin
      ? `<button class="ds-back-link" id="dsDepBackOrigin" title="Return to the deployment this parents-first step was opened from">‹ Back to ${esc(origin.name || p._parentOf.objType)}</button>`
      : `<button class="ds-back-link" id="dsDepBack" title="Back to Data Deployment">‹ Back to deployments</button>`,
    title: `Deploy — <span style="color:var(--brand)">${esc(p.name || objType)}</span>`,
    help: 'Reads both orgs, says what is already in the target, and writes only what you select. Nothing is selected until you select it. A list shows up to 100,000 records. For the main object, ✓ All (Insert) and → all (Changed) also select the records past the list, and one run writes them all. Example: 120,000 to insert, 100,000 listed, All selects 120,000. For a child object with more than 100,000 records of its own, and for the other lists, run what is listed, 🔄 Refresh state, repeat.',
    subtitle: `${esc(srcL)} → ${esc(tgtL)} ${prodBadge(p.targetOrg)}${fresh ? ` · scanned ${esc(timeAgo(scan.runAt))}` : ''}`,
    actions: `${p.ephemeral ? `<button class="ds-btn ds-btn-sm ds-btn-primary" data-dsaction="saveEphemeralProfile" title="Keep this as a saved deployment — right now it disappears when you leave this page.">💾 Save as deployment</button>` : ''}
      ${fresh && !p.ephemeral && (scan.missingInTarget || []).length && (scan.onlyInTarget || []).length ? `<button class="ds-btn ds-btn-sm" id="dsDepMatchReview" title="The same record on both sides under different names? Pair a 🔴 Insert row with a 🔵 In target only row once — the pair is remembered for this target.">🔗 Match review</button>` : ''}
      <button class="ds-btn ds-btn-sm" id="dsDepRefresh" ${offline.length ? 'disabled title="Open the org(s) named on the page first"' : ''}>🔄 Refresh state</button>`,
  });

  if (!fresh) {
    setMain(`${header}<div class="ds-dep-page">${_depOrgPickerHtml(p)}
      <div class="ds-rec-card ds-rec-card-warn">
        <div class="ds-rec-card-hd"><span class="ds-rec-card-ico">🔄</span><span class="ds-rec-card-title">${scan ? 'The last scan does not match this deployment any more' : 'Nothing has been read yet'}</span></div>
        <div class="ds-rec-card-line">This page shows what is in <b>${esc(srcL)}</b>, what is already in <b>${esc(tgtL)}</b>, and what differs. It needs one read of both orgs first. Nothing is written.</div>
        <div class="ds-rec-card-line ds-dep-readfail" id="dsDepReadFail" role="status" hidden></div>
        <div><button class="ds-btn ds-btn-primary" id="dsDepScan" ${offline.length ? 'disabled title="Open the org(s) named above first"' : ''}>🔄 Read both orgs now</button></div>
      </div>${offlineHtml}</div>`);
    _depPaintReadFail(p);
    _depWireChrome(p);
    _depWireOrgPicker(p);
    eid('dsDepScan')?.addEventListener('click', () => _depRescan(p));
    // opening a deployment reads every object of it, no button pressed (user 2026-11-07); the parents outside it are
    // checked by the alignment check that follows every scan
    if (opening && !offline.length && _depAutoScanFor !== p.id) { _depAutoScanFor = p.id; setTimeout(() => _depRescan(p), 0); }
    return;
  }
  // a deployment read before, opened again: EVERY object is read again, unasked (owner 2026-12-03, on a page whose
  // numbers were from an earlier visit: "on load of the deployment page. i want you to scan all the objects") — the
  // same read as Rescan all. Not while a run is on or finishing, and not over a scan made in the last minute (then
  // only the objects never read against this target are read).
  if (!offline.length && _depAutoScanFor !== p.id && !rescanQueued && !_depRescanBusy && !window._sftkRunActive && !window._sftkRunTail) {
    _depAutoScanFor = p.id;
    if (typeof setTimeout === 'function' && sftkDeployOpenRescan(scan.runAt, Date.now())) { rescanQueued = true; setTimeout(() => _depRescan(p), 0); }
    else {
      const unread = sftkDeployRescanKeys(p.tree).filter(k => !sftkDeployChildFresh(scan, k, _depObjName(p, k)));
      if (unread.length) setTimeout(() => _depScanAll(p, unread), 0);
    }
  }

  // ↻ Retry ticks the failed records on the scan the user will act on. Opened right after the run, this render is on
  // the scan from BEFORE the run and a fresh read is already queued — and that read resets every selection. Ticking
  // now left the banner saying "1 of 1 failed record(s) are ticked" over a page with nothing ticked (QA 2026-11-11,
  // retry-and-rollback on npc → npc2). The request waits for the render after the read.
  // …and the read that follows every run may still be in flight when ↻ Retry is pressed (a run where every record
  // failed: QA 2026-11-11, second find) — the ticks go on when no read is running.
  if (_depRetry && !rescanQueued && !_depRescanBusy && !window._sftkRunTail && (_depRetry.profileId === p.id || _depRetry.profileId === p._ringOf?.profileId)) {
    const rp = sftkDeployRetryPicks(scan, _depRetry.byPath, sftkRecChildRowState);
    for (const [k, ids] of Object.entries(rp.picks)) { const set = k === '' ? _recSel.push : _depChildSel(k).push; ids.forEach(id => set.add(id)); }
    _depRetryNote = _depRetry.mode === 'continue' ? sftkDeployContinueLine(rp) : sftkDeployRetryLine(rp);
    _depRetry = null;
    _depSelRemember(p);
  }
  const objects = sftkDeployObjects(p.tree);
  const objByPath = Object.fromEntries(objects.map(o => [o.pathKey, o.obj]));
  const plan = sftkDeployPlanRows(p.tree, scan, sftkScanBucketInfo, sftkDeployCountLabel);
  if (!objects.some(o => o.pathKey === _depObjPath)) _depObjPath = '';

  // ── plan card ──
  const sum = k => plan.reduce((n, r) => n + ((r.cells[k] && r.cells[k].n) || 0), 0);
  const unscanned = plan.filter(r => !r.scanned);
  // what "✓ Tick every record" would tick: every changed record, and every missing record of every scanned object, the parent rule applied
  const every = sftkDeployRetryPicks(scan, sftkDeployEveryInsert(scan), sftkRecChildRowState);
  // the first object's Insert records past its list ride with "every insert" too (2026-12-15)
  { const m = typeof sftkScanMoreInsertIds === 'function' ? _depMoreInsert(scan) : []; if (m.length) every.picks[''] = (every.picks[''] || []).concat(m); }
  const everyChg = sftkDeployEveryChanged(scan);
  { const m = typeof sftkScanMoreChangedPairs === 'function' ? _depMoreChanged(scan) : []; if (m.length) everyChg[''] = (everyChg[''] || []).concat(m); }
  const everyChgN = Object.values(everyChg).reduce((n, l) => n + l.length, 0);
  const nf = n => Number(n || 0).toLocaleString('en-US');
  const cell = (r, k) => r.cells[k]
    ? `<td class="ds-dep-num${r.cells[k].n ? ` ds-dep-n-${k}` : ' ds-dep-muted'}" data-dep-obj="${esc(r.pathKey)}" data-dep-tab="${k}" title="${r.cells[k].capped ? `${Number(r.cells[k].n || 0).toLocaleString('en-US')} in total — the list shows the first ${Number(r.cells[k].shown || 0).toLocaleString('en-US')} of them` : 'Show these records'}">${esc(r.cells[k].text)}</td>`
    : `<td class="ds-dep-num ds-dep-muted">${r.scanned ? '—' : ''}</td>`;
  const planHtml = `
    <details${_depFoldOpen('plan')} class="ds-rec-card ds-dep-fold" data-fold="plan">
      <summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">📋</span><span class="ds-rec-card-title">What the two orgs hold</span>
        <span class="ds-rec-card-hint">every number opens its records · nothing is selected until you select it</span><span class="ds-dep-foldsum">${[['ins', 'to insert'], ['chg', 'changed'], ['ext', 'only in the target'], ['amb', 'need a decision']].filter(([k]) => sum(k)).map(([k, w]) => `${sum(k).toLocaleString('en-US')} ${w}`).join(' · ') || 'nothing to do — in sync'}${unscanned.length ? ` · ${unscanned.length} object${unscanned.length === 1 ? '' : 's'} not read yet` : ''}</span></summary>
      <div class="ds-dep-tblwrap"><table class="ds-dep-plan">
        <thead><tr><th>Object</th><th class="ds-dep-num" title="Records read from the source for this deployment">In source</th><th class="ds-dep-num" title="Records read from the target">In target</th>
          <th class="ds-dep-num" title="In the source only — inserted when you select them">🔴 Insert</th><th class="ds-dep-num" title="In both orgs with different values — pick a winner per row">🟡 Changed</th>
          <th class="ds-dep-num" title="In the target only — never deleted unless you choose it">🔵 In target only</th><th class="ds-dep-num" title="Child records that exist in both orgs but point at a different parent">⇄ Link differs</th>
          <th class="ds-dep-num" title="In both orgs with equal values — left alone">🟢 Synced</th><th class="ds-dep-num" title="The match key is held more than once where both orgs have it — the scan cannot tell which copy is which, so nothing is deployed for these until you pair each copy with its target or mark it as new">⚠ Needs a decision</th><th class="ds-dep-rescan-th">${every.found || everyChgN ? `<button class="ds-btn ds-btn-xs" id="dsDepTickAll" title="${[every.found ? `${nf(every.found)} to insert` : '', everyChgN ? `${nf(everyChgN)} to update` : ''].filter(Boolean).join(', ')}. Ticks every record the target lacks and every record the two orgs hold with different values (the source's values win), in every object read against it — parents before their children. A child whose parent is not on the way stays out${unscanned.length ? '; objects not read yet are not included' : ''}. The All button of a list ticks that list only. Nothing is written until you press Deploy.">✓ Tick all</button> ` : ''}<button class="ds-btn ds-btn-xs${unscanned.length ? ' ds-btn-primary' : ''}" id="dsDepRescanAll" title="Read every object of this deployment in both orgs — the root and every child, read before or not, parents before their children — or only the objects ticked below. Nothing is changed.">${_depRescanLabel(plan.length, unscanned.length)}</button></th></tr></thead>
        <tbody>${plan.map(r => `<tr${r.pathKey === ((objects.find(o => o.pathKey === _depObjPath) || objects[0] || {}).pathKey) ? ' class="ds-dep-cur" aria-current="true"' : ''}>
          <td><button class="ds-dep-objlink" data-dep-obj="${esc(r.pathKey)}" data-dep-tab="ins" style="padding-left:${r.depth * 16}px">${r.depth ? '↳ ' : ''}${esc(r.obj)}</button>
            <span class="ds-dep-sub">${r.depth ? `under ${esc(r.parentObj || '')}` : 'root'}</span></td>
          <td class="ds-dep-num">${r.src == null ? '' : r.src.toLocaleString('en-US')}</td><td class="ds-dep-num">${r.tgt == null ? '' : r.tgt.toLocaleString('en-US')}</td>
          ${cell(r, 'ins')}${cell(r, 'chg')}${cell(r, 'ext')}${r.depth ? cell(r, 'link') : '<td class="ds-dep-num ds-dep-muted"></td>'}${cell(r, 'same')}${cell(r, 'amb')}
          ${''/* a row that is already read has no button of its own (owner 2026-11-13: "we dont need this button as we have the rescan all" · "what we will do is a rescan all and also there a way to select every object to rescan"): a tick per object, and ONE button — 🔄 Rescan all N, or 🔄 Rescan the K selected. An object not read yet keeps 🔎 Scan — its numbers are unknown, not zero. */}
          <td class="ds-dep-rescan-td">${r.depth && !r.scanned ? `<button class="ds-btn ds-btn-xs" data-dep-scan="${esc(r.pathKey)}" title="This object has not been read against this target yet — its records are unknown, not zero">🔎 Scan</button>` : `<label class="ds-dep-rescan-pick" title="Tick to read ${esc(r.obj)} again with 🔄 Rescan — only the ticked objects are read (and the objects under them). Nothing ticked = every object."><input type="checkbox" class="ds-dep-rescan-cb" data-path="${esc(r.pathKey)}" ${_depRescanPick.has(r.pathKey) ? 'checked' : ''}><span>rescan</span></label>`}</td>
        </tr>`).join('')}
        ${plan.length > 1 ? `<tr class="ds-dep-total"><td>All objects</td><td></td><td></td>${['ins', 'chg', 'ext', 'link', 'same', 'amb'].map(k => `<td class="ds-dep-num${sum(k) ? ` ds-dep-n-${k}` : ' ds-dep-muted'}">${sum(k).toLocaleString('en-US')}</td>`).join('')}<td></td></tr>` : ''}</tbody></table></div>
    </details>`;
  // The page's whole-deployment actions sit in the "Between which orgs" card, above the table (user 2026-11-10:
  // "זה נמצא במקום לא טוב … למעלה. באותו card מתחת between which orgs") — they were under the totals row.
  const actionsHtml = `<div class="ds-dep-orgs-acts">
      ${every.found ? `<div class="ds-rec-card-line"><button class="ds-btn ds-btn-xs" id="dsDepPiiAll" title="Read the records this deployment inserts and suggest a PII treatment per field — each with a real example and the record it comes from; you tick what applies">🎭 Suggest PII treatment for all ${every.found.toLocaleString('en-US')} to insert</button> <span class="ds-dep-muted">${(() => { const n = Object.values(p.piiPolicy || {}).filter(Boolean).length; return n ? `${n} field${n === 1 ? ' is' : 's are'} blended now — ▸ record shows each value as it is written` : 'no field is blended yet'; })()}</span></div>` : ''}
      ${unscanned.length ? `<div class="ds-rec-card-line"><b>${unscanned.map(r => esc(r.obj)).join(', ')}</b> not read against this target yet — unknown, not zero. Scan before calling this pair in sync.</div>` : ''}

    </div>`;

  // ── notes: the same facts the classic header shows ──
  const notes = [];
  const locked = u => (typeof window.sftkOrgLocked === 'function') && window.sftkOrgLocked(u);
  const srcLocked = locked(p.sourceOrg), tgtLocked = locked(p.targetOrg);
  if (srcLocked) notes.push(`🔒 Writes to <b>${esc(srcL)}</b> are locked — every ← control is off. Unlock it in Connected Orgs to use them.`);
  if (tgtLocked) notes.push(`🔒 Writes to <b>${esc(tgtL)}</b> are locked — ▶ Deploy will refuse anything that writes into it. Unlock it in Connected Orgs first.`);
  // The full sanctioned wording lives on the truncated tab itself; here, one line.
  if (scan.bucketCapNote) notes.push(`⚠ ${esc(String(scan.bucketCapNote).replace(/^[⚠\s]+/, '').split(/\. /)[0])}. Open that tab for what it means for ▶ Deploy.`);
  // Phase 5 — the ambiguous copies are listed, not guessed: say where.
  { const nAmb = (scan.ambiguous || []).length;
    if (nAmb) notes.push(`⚠ <b>${nAmb.toLocaleString('en-US')} ${esc(p.tree?.objectType || p.tree?.childSObject || '')} record${nAmb === 1 ? '' : 's'} need${nAmb === 1 ? 's' : ''} a decision</b> — more than one record carries the same name, and the scan does not guess. Nothing is deployed for them until it is settled: <button class="ds-btn ds-btn-xs" data-dep-tab-go="amb" title="Opens the ⚠ Needs a decision tab below">⚠ Open Needs a decision</button> — 🔀 merge copies of the same record, or say per record 📌 which record in the target ${esc(orgLabel(p.targetOrg))} it is, or ➕ that it is new there.`); }
  // 2026-12-02: names held by more than one record are no longer notes here — one board for the whole deployment,
  // every object with its source and its target, above the page (sftkDepDupBoard)
  const dupBoard = sftkDepDupBoard(scan, objects);
  _depDupNames = dupBoard.reduce((t, b) => t + (Number(b.names) || 0), 0);
  const dupFix = pk => {
    const cut = h => (/<div class="ds-rec-dup-fix">[\s\S]*?<\/ol>\s*<\/div>/.exec(h) || [''])[0];
    if (!pk) return cut(sftkRecDupsHtml(scan, p));
    const cs = (scan.children || {})[pk], node = getNodeByPath(p.tree, pk);
    const obj = node ? (node.objectType || node.childSObject) : pk;
    // a child object: without the root's fix buttons (they act on the root's key)
    return cs ? cut(sftkRecDupsHtml(cs, { ...p, tree: node || p.tree }, obj, pk).replace(/<button[^>]*data-rec-dupfix[^>]*>[\s\S]*?<\/button>/g, '')) : '';
  };
  const dupBoardHtml = _depDupBoardHtml(p, dupBoard, dupFix);
  const fileGaps = sftkDepFileGaps(scan, objects);
  if (scan.nearMisses) notes.push(esc(sftkDepNearNote(scan.nearMisses, scan.missingInTarget)));
  if (scan.personContacts) { const l = sftkPaContactsLine(scan.personContacts, srcL, tgtL); if (l) notes.push(esc(l)); }
  for (const w of (scan.warnings || [])) notes.push(`⚠ ${esc(sftkDepDupWarnText(w, (scan.ambiguous || []).length).replace(/^[⚠\s]+/, ''))}`);
  const notesHtml = notes.length ? `<details${_depFoldOpen('notes')} class="ds-rec-card ds-rec-card-warn ds-dep-fold ds-dep-subfold" data-fold="notes"><summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">⚠</span><span class="ds-rec-card-title">Worth reading before you deploy</span><span class="ds-rec-card-hint">${notes.length} note${notes.length === 1 ? '' : 's'}</span><span class="ds-dep-foldsum">${notes.length} note${notes.length === 1 ? '' : 's'} — open to read</span></summary>${notes.map(n => `<div class="ds-rec-card-line ds-dep-note-row">${n}</div>`).join('')}</details>` : '';

  // ── records panel ──
  const cur = objects.find(o => o.pathKey === _depObjPath) || objects[0];
  const curScan = sftkDeployScanFor(scan, cur);
  const tabs = SFTK_DEPLOY_TABS.filter(t => !t.childOnly || cur.depth > 0);
  if (!tabs.some(t => t.k === _depTab)) _depTab = 'ins';
  const tabDef = tabs.find(t => t.k === _depTab);
  const planRow = plan.find(r => r.pathKey === cur.pathKey);
  // 2026-12-02 (owner: "why they are not counted in the needs a decision?"): the tab read 0 above a list of 7 names
  const nRepeated = curScan ? sftkDepRepeatedNames(curScan, r => (typeof sftkMatchKeyLabel === 'function') ? sftkMatchKeyLabel(r.matchKey) : String(r.matchKey ?? '')) : 0;
  const recordsHtml = `
    <div class="ds-dep-rec" id="dsDepRecords">
      <div class="ds-dep-objsw"><span class="ds-dep-lbl">Object</span>${objects.map(o => {
        const pr = plan.find(r => r.pathKey === o.pathKey);
        const work = pr && pr.scanned ? sftkDepObjChipCount(pr.cells) : null;
        return `<button class="ds-dep-objbtn" data-dep-obj="${esc(o.pathKey)}" aria-pressed="${o.pathKey === cur.pathKey}"${work ? ` title="${esc(work.title)}"` : ''}>${o.depth ? '↳ '.repeat(o.depth) : ''}${esc(o.obj)} <small>${work == null ? 'not scanned' : esc(work.text)}</small>${(() => { const d = dupBoard.find(b => b.pathKey === o.pathKey); return d ? ` <small class="ds-dep-objdup" title="Names held by more than one ${esc(o.obj)} record — listed at the top of the page, under Duplicate records, with their merge">⚠ ${d.names.toLocaleString('en-US')} duplicate name${d.names === 1 ? '' : 's'}</small>` : ''; })()}</button>`;
      }).join('')}</div>
      <div class="ds-dep-tabs" role="tablist">${tabs.map(t => `<button role="tab" data-dep-tab="${t.k}" aria-selected="${t.k === _depTab}">${t.label} <b>${planRow && planRow.cells[t.k] ? esc(planRow.cells[t.k].text) : '—'}</b>${t.k === 'amb' && nRepeated ? ` <span class="ds-dep-tabnote" title="${nRepeated.toLocaleString('en-US')} name${nRepeated === 1 ? '' : 's'} that one org holds more than once. None of them waits for a decision — the number before it counts only records a run holds back until you choose. They are listed on this tab, each with its merge.">+ ${nRepeated.toLocaleString('en-US')} repeated name${nRepeated === 1 ? '' : 's'}</span>` : ''}</button>`).join('')}</div>
      <div id="dsDepList"></div>
    </div>`;

  setMain(`${header}<div class="ds-dep-page">
    <div id="dsDepNext" class="ds-dep-next" role="status" aria-live="polite"></div>
    <div class="ds-dep-foldbar"><button class="ds-btn ds-btn-xs" id="dsDepFoldAll" title="Fold every section of this page — each keeps its one-line summary">▸ Fold all</button><button class="ds-btn ds-btn-xs" id="dsDepUnfoldAll" title="Open every section of this page">▾ Unfold all</button></div>
    ${p._parentOf?.objType ? `<div class="ds-rec-card ds-dep-journey"><div class="ds-rec-card-line">⛓ Parents-first step: you opened this to align <b>${esc(objType)}</b> before deploying <b>${esc(p._parentOf.objType)}</b>. When it reads in sync — or when there is nothing to align — go back. <button class="ds-btn ds-btn-sm ds-btn-primary" id="dsDepJourneyBack">‹ Back to ${esc(origin ? (origin.name || p._parentOf.objType) : p._parentOf.objType)}</button></div></div>` : ''}
    ${_depRetryNote ? `<div class="ds-rec-card"><div class="ds-rec-card-line">${esc(_depRetryNote)}</div></div>` : ''}
    ${_depSelNote ? `<div class="ds-rec-card" id="dsDepSelNote"><div class="ds-rec-card-line">${esc(_depSelNote)}</div></div>` : ''}
    ${_depFilesHtml(p, fileGaps)}
    ${dupBoardHtml}
    <details${_depFoldOpen('info')} class="ds-rec-card ds-dep-fold ds-dep-info" data-fold="info">
      <summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">ℹ</span><span class="ds-rec-card-title">About this deployment</span><span id="dsDepParentsChip" class="ds-dep-pchip ds-dep-pchip-wait" title="Are the objects this deployment points at aligned between the two orgs? Details below, under Start with parents first.">${offline.length ? 'parents: not checked — an org is closed' : '⏳ checking the parents…'}</span><span class="ds-rec-card-hint">what has to be in the target first, what is worth reading, and the deployment as a tree</span><span class="ds-dep-foldsum">${[offline.length ? `⚠ ${offline.map(u => esc(orgLabel(u))).join(' and ')} not open` : '', `${objects.length} object${objects.length === 1 ? '' : 's'}`, notes.length ? `${notes.length} note${notes.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</span></summary>
      ${offlineHtml}
      <div id="dsDepOrder"></div>
      ${notesHtml}
      <div id="dsDepTree"></div>
    </details>
    <div id="dsDepFlowLeft"></div>
    <div id="dsDepRuleLeft"></div>
    ${(() => { const s = planHtml.indexOf('</summary>') + 10, i = planHtml.lastIndexOf('</details>'); return planHtml.slice(0, s) + _depOrgPickerHtml(p, actionsHtml) + planHtml.slice(s, i) + recordsHtml + planHtml.slice(i); })()}
    <div class="ds-dep-actionbar">
      <div class="ds-dep-ab-row ds-dep-ab-top">
        <div class="ds-dep-summary" id="dsDepSummary"></div>
        <button class="ds-btn ds-btn-lg" id="dsDepPiiSel" disabled title="Reads every record you selected for an insert or an update, in every object, and suggests which fields to blend — each with a real example. One Apply covers them all. Nothing is written to an org.">🎭 Blend</button>
        <button class="ds-btn ds-btn-lg" id="dsRecProbeBtn" disabled title="A real write that Salesforce rolls back: the selected inserts and updates go to the target in one transaction together with a record that always fails, and nothing is kept. The validation rules and flows ticked in the Automation panel are switched off for it, like in the real run; everything else runs on your real records. It checks the first 5,000 records of each object, or every selected record if you choose so in its dialog. Deletes and relinks are not part of it.">${dsIcon('flask')} Dry run</button>
        <button class="ds-btn ds-btn-lg ds-btn-primary" id="dsRecRunBtn" disabled>▶ Deploy</button>
      </div>
      <details class="ds-dep-opts ds-dep-fold" data-fold="opts"${_depFoldOpen('opts', false)}>
      <summary class="ds-dep-opts-sum" title="How the run writes: engine, batch size, duplicate rules, delete mode, restore point. Open to change them."><span class="ds-dep-opts-lbl">Options</span><span id="dsDepOptsLine" class="ds-dep-opts-line"></span><span class="ds-dep-opts-hint">change</span></summary>
      <div class="ds-dep-ab-row ds-dep-ab-fields">
        <label class="ds-dep-field" title="How records are written. Auto: synchronous Collections calls below the threshold, one async Bulk API 2.0 job at or above it. Saved on the deployment — the classic pages use the same setting."><span class="ds-dep-field-lbl">Engine</span>
          <select id="dsDepApiMode" class="ds-select ds-select-sm">
            <option value="auto" ${(p.apiMode || 'auto') === 'auto' ? 'selected' : ''}>Auto — Bulk at ≥ ${(Number(p.bulkThreshold) > 0 ? Number(p.bulkThreshold) : 2000).toLocaleString('en-US')}</option>
            <option value="sync" ${p.apiMode === 'sync' ? 'selected' : ''}>Synchronous — Collections</option>
            <option value="bulk" ${p.apiMode === 'bulk' ? 'selected' : ''}>Async — Bulk API 2.0 job</option>
          </select></label>
        ${p.apiMode === 'bulk' && p.duplicateRules !== 'bypass'
          ? `<span class="ds-dep-sub" title="Bulk API 2.0 takes the whole set as one job and splits it into chunks itself — batch size and threads only apply to synchronous Collections calls.">Bulk API 2.0 splits the job itself — no batch size or threads</span>`
          : `<label class="ds-dep-field" title="Records per synchronous Collections call (1–200). Smaller batches isolate failures and duck per-transaction trigger limits.${(p.apiMode || 'auto') === 'auto' ? ' In Auto, used below the Bulk threshold.' : ''}"><span class="ds-dep-field-lbl">Batch size</span>
          <input id="dsDepBatch" class="ds-input ds-input-sm" type="number" min="1" max="200" step="1" style="width:68px;text-align:right" value="${Math.max(1, Math.min(200, Number(p.batchSize) || 200))}"></label>
        <label class="ds-dep-field" title="How many Collections batches run in parallel (1–6). Faster at scale, but parallel writes can hit row locks when records share a parent — lower it if you see UNABLE_TO_LOCK_ROW.${(p.apiMode || 'auto') === 'auto' ? ' In Auto, used below the Bulk threshold.' : ''}"><span class="ds-dep-field-lbl">Threads</span>
          <input id="dsDepThreads" class="ds-input ds-input-sm" type="number" min="1" max="6" step="1" style="width:52px;text-align:right" value="${Math.max(1, Math.min(6, Number(p.threads) || 1))}"></label>`}
        <!-- owner 2026-12-06, on the greyed-out box of a duplicate rule: "i need a way to tick specific duplication rules, why is it greyed out? when i tick some it should act like the pause record triggered flows that shows -". The choice is now the box "bypass duplicate rules" beside the two pause boxes; this select is its stored value and is not shown. -->
        <label hidden>
          <select id="dsDepDupRules" class="ds-select ds-select-sm" hidden>
            <option value="respect" ${p.duplicateRules === 'bypass' ? '' : 'selected'}>Respect — blocked records fail</option>
          <option value="bypass" ${p.duplicateRules === 'bypass' ? 'selected' : ''}>Bypass for this deployment</option>
          </select></label>
        <label class="ds-dep-field" title="How 🗑 selections are deleted"><span class="ds-dep-field-lbl">Delete mode</span>
          <select id="dsDepDeleteMode" class="ds-select ds-select-sm">
            <option value="recycle" ${_recDeleteMode === 'recycle' ? 'selected' : ''}>🗑 Recycle Bin</option>
          <option value="hard" ${_recDeleteMode === 'hard' ? 'selected' : ''}>🔥 Hard delete</option>
          </select></label>
      </div>
      <div class="ds-dep-ab-row ds-dep-ab-toggles">
        <label class="ds-dep-toggle" title="Before anything is written, every object this run can touch is read from the target and kept on this PC as a restore point (the newest 10 runs). History then offers ↩ Roll back. One setting for every deployment."><input type="checkbox" id="dsDepUndoCapture" ${_settings.undoCapture === false ? '' : 'checked'}> 📸 restore point</label>
        <label class="ds-dep-toggle" title="Off (the default): the run writes with every flow active, as usual. On: the record-triggered flows on this deployment's objects in the target are switched off after the confirmation, and back on at their exact versions when the run ends — even if it fails. Records written while they are off are never processed by them."><input type="checkbox" id="dsDepFlowPause" ${_depFlowPause.all ? 'checked' : ''}> ⏸ pause record-triggered flows</label>
        <label class="ds-dep-toggle" title="Off (the default): the run writes with every validation rule active, as usual — a record a rule rejects is refused and named. On: the active validation rules on this deployment's objects in the target org are switched off after you confirm and back on as soon as the run ends (finished, failed or stopped). While they are off they are off for EVERY user of that org, and records written meanwhile are never validated later."><input type="checkbox" id="dsDepRulePause" ${_depRulePause.all ? 'checked' : ''}> ⏸ pause validation rules</label>
        <label class="ds-dep-toggle" title="Off (the default): duplicate rules are respected, and a record a rule flags is refused and named. On: the writes carry Salesforce's duplicate-rule header, so a rule set to Alert lets the records through; a rule set to Block still blocks. No rule is ever switched off. A dash means some rules are ticked in the Automation list below and others are not. Bulk API 2.0 cannot bypass rules, so such a run uses synchronous Collections calls whatever the Engine setting says. Saved on the deployment."><input type="checkbox" id="dsDepDupeBypass" ${p.duplicateRules === 'bypass' ? 'checked' : ''}> ⏸ bypass duplicate rules</label>
      </div>
      </details>
      <span id="dsDepHardNote" class="ds-dep-hardnote" style="${_recDeleteMode === 'hard' ? '' : 'display:none'}">🔥 Hard-deleted records skip the Recycle Bin — <strong>↩ Roll back cannot bring them back</strong>. Only the Recycle Bin mode can be undone.</span>
      ${(() => { const n = sftkEngineNote(p); return n ? `<span id="dsDepEngineNote" class="ds-dep-enginenote${n.kind === 'warn' ? ' ds-dep-enginenote-warn' : ''}">${esc(n.text)}</span>` : ''; })()}
      <!-- owner 2026-12-04, the Automation card marked under this one: "this card should be embedded with the card above it" - it is the last part of the run's own card: what to deploy, how, and what is switched off meanwhile -->
      <div id="dsDepPausePanel" class="ds-dep-foot"></div>
    </div>
    <!-- owner 2026-11-29: the Automation panel sits ABOVE the run's log and results — it is what you tick before the
         next run, and a long dry run result pushed it off the screen. (Until then: under the log, 2026-11-13.) -->
    <div id="dsRecProgress" class="ds-rec-progress"></div>
    ${_depLastRunLog ? `<details${_depFoldOpen('lastlog')} class="ds-rec-card ds-dep-lastlog ds-dep-fold" data-fold="lastlog"><summary class="ds-rec-card-title">📜 Last run on this page — the numbers above are already refreshed; History keeps this run too</summary><div class="ds-rec-progress">${_depLastRunLog.html}</div></details>` : ''}
    </div>`);

  if (liveLog) { const slot = eid('dsRecProgress'); if (slot && slot !== liveLog) slot.replaceWith(liveLog); }
  _depWireChrome(p);
  _depFilesWire(p, fileGaps);
  _depWireOrgPicker(p);
  _depPaintList(p, scan, cur, curScan, tabDef, { srcLocked });
  _depSummary(p, objType, objByPath);

  // plan numbers, chips, object buttons and tabs all navigate the records panel
  document.querySelectorAll('[data-dep-tab]').forEach(el => {
    const go = () => {
      if (el.dataset.depObj != null) _depObjPath = el.dataset.depObj;
      _depTab = el.dataset.depTab; _depFilter = '';
      renderDeploy().then(() => eid('dsDepRecords')?.scrollIntoView({ block: 'nearest' }));
    };
    el.addEventListener('click', go);
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  });
  document.querySelectorAll('.ds-dep-objbtn').forEach(b => b.addEventListener('click', () => { _depObjPath = b.dataset.depObj; _depTab = 'ins'; _depFilter = ''; renderDeploy(); }));
  // 🔄 one button: every object, or only the ones ticked in the table (their children are read again with them)
  eid('dsDepRescanAll')?.addEventListener('click', () => {
    const from = [..._depRescanPick];
    _depRescanPick = new Set();
    sftkDepPauseMarkStale([_depDupePause, _depFlowPause, _depRulePause]);   // the Automation lists are read again with the records
    sftkForgetOrgReads();   // and the field lists of both orgs
    _depParentsRecheckAt = new Date().toISOString();   // and the parents' "synced" marks
    _depRescan(p, from.length ? { from } : undefined);
  });
  document.querySelectorAll('.ds-dep-rescan-cb').forEach(cb => cb.addEventListener('change', () => {
    if (cb.checked) _depRescanPick.add(cb.dataset.path); else _depRescanPick.delete(cb.dataset.path);
    const n = document.querySelectorAll('.ds-dep-rescan-cb').length + document.querySelectorAll('[data-dep-scan]').length;
    const b = eid('dsDepRescanAll');
    if (b && !document.querySelector('[data-dep-scan]')) b.textContent = _depRescanLabel(n, 0);
  }));
  eid('dsDepPiiAll')?.addEventListener('click', () => {
    const byObj = {};
    for (const [k, ids] of Object.entries(sftkDeployEveryInsert(scan))) { const o = _depObjName(p, k); byObj[o] = [...new Set([...(byObj[o] || []), ...ids])]; }
    _depPiiSuggest(p, byObj, `the ${every.found.toLocaleString('en-US')} record${every.found === 1 ? '' : 's'} this deployment inserts`);
  });
  // 🎭 the selected records, every object in one window (owner 2026-11-13)
  eid('dsDepPiiSel')?.addEventListener('click', () => {
    const sc = sftkDeployPiiScope(_recSel, _recChildSel, p.tree?.objectType || p.tree?.childSObject, Object.fromEntries(sftkDeployObjects(p.tree).map(o => [o.pathKey, o.obj])));
    if (!sc.total) return;
    _depPiiSuggest(p, sc.byObj, `the ${sc.total.toLocaleString('en-US')} record${sc.total === 1 ? '' : 's'} you selected`, { selected: true });
  });
  // ✓ every insert and every update in one press — the same sets the per-tab "All" buttons fill, object by object
  eid('dsDepTickAll')?.addEventListener('click', () => {
    let n = 0, u = 0;
    for (const [k, ids] of Object.entries(every.picks)) {
      const set = k === '' ? _recSel.push : _depChildSel(k).push;
      for (const id of ids) { set.add(id); n++; }
    }
    for (const [k, ids] of Object.entries(everyChg)) {
      const set = k === '' ? _recSel.overwrite : _depChildSel(k).overwrite;
      for (const id of ids) { set.add(id); if (k === '') _recSel.updSrc.delete(id); u++; }
    }
    _depSelRemember(p);
    showToast(`✓ Ticked: ${[n ? `${nf(n)} to insert` : '', u ? `${nf(u)} to update with the source's values` : ''].filter(Boolean).join(', ')} — untick what should stay out, then Deploy.`, 'success', 5000);
    renderDeploy();
  });
  document.querySelectorAll('[data-dep-scan]').forEach(b => b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = '⏳ reading…';
    const res = await scanReconcileChild(p, b.dataset.depScan);
    if (res?.error) showToast(`Child scan: ${res.error}. Scan it again; if it stays, reload the tabs of both orgs.`, 'error', 7000);
    else _depObjPath = b.dataset.depScan;
    renderDeploy();
  }));
  _depWireFolds(document);
  // fold all / unfold all — every section, also the ones painted later (tree, parents first), remembered
  const _depFoldEvery = open => {
    if (typeof _settings !== 'object' || !_settings) return;
    const f = { ...(_settings.deployFolds || {}) };
    for (const k of SFTK_DEP_FOLDS) f[k] = open;
    _settings.deployFolds = f;
    document.querySelectorAll('details.ds-dep-fold[data-fold]').forEach(el => { el.open = open; });
    try { storageSaveSettings(); } catch (_) { /* a fold is a convenience */ }
  };
  eid('dsDepFoldAll')?.addEventListener('click', () => _depFoldEvery(false));
  eid('dsDepUnfoldAll')?.addEventListener('click', () => _depFoldEvery(true));
  eid('dsDepDeleteMode')?.addEventListener('change', e => {
    _recDeleteMode = e.target.value;
    // the consequence is said the moment the mode is picked, not only at the confirmation
    const note = eid('dsDepHardNote'); if (note) note.style.display = _recDeleteMode === 'hard' ? '' : 'none';
    if (_recDeleteMode === 'hard') showToast('🔥 Hard delete: deleted records cannot be brought back by ↩ Roll back — they skip the Recycle Bin. Choose 🗑 Recycle Bin to keep them recoverable.', 'warning', 7000);
  });
  // Engine settings: the same rules and the same save as the classic page.
  eid('dsDepApiMode')?.addEventListener('change', async e => { await sftkRecSetEngine(p, 'apiMode', e.target.value); renderDeploy(); });
  eid('dsDepBatch')?.addEventListener('change', async e => { e.target.value = await sftkRecSetEngine(p, 'batchSize', e.target.value); });
  eid('dsDepThreads')?.addEventListener('change', async e => { e.target.value = await sftkRecSetEngine(p, 'threads', e.target.value); });
  eid('dsDepDupRules')?.addEventListener('change', async e => { await sftkRecSetEngine(p, 'duplicateRules', e.target.value); renderDeploy(); });
  // the box = every duplicate rule of the list, bypassed or respected at once
  eid('dsDepDupeBypass')?.addEventListener('change', async e => {
    for (const k of _depDupeKeys()) _depPauseSkip.delete(k);
    await sftkRecSetEngine(p, 'duplicateRules', e.target.checked ? 'bypass' : 'respect'); renderDeploy();
  });
  eid('dsDepUndoCapture')?.addEventListener('change', async e => {
    _settings.undoCapture = !!e.target.checked;
    await storageSaveSettings();
    showToast(_settings.undoCapture
      ? '📸 Restore points on — every data deployment can be rolled back from History'
      : '📸 Restore points off — runs from now on can NOT be rolled back', _settings.undoCapture ? 'info' : 'warning', 4500);
  });
  sftkRecWireDupFix(document, p, scan);
  _depDupBoardWire(p, dupBoard);
  eid('dsRecRunBtn')?.addEventListener('click', () => _depRun(p, objType,
    { missing: scan.missingInTarget || [], drift: scan.changed || [], extras: scan.onlyInTarget || [] }));
  // 🧪 the same run in probe mode, through the same pause wrappers as the real run: the ticked rules and flows are
  // switched off for the dry run and back on when it ends (owner 2026-12-06: "it needs to reflect what i selected. if
  // i selected to ignore a validation rule dry run should also do it"; first raised 2026-11-13). What is paused goes
  // along by name too, for the notes under the refusals.
  eid('dsRecProbeBtn')?.addEventListener('click', () => _depRun(p, objType,
    { missing: scan.missingInTarget || [], drift: scan.changed || [], extras: scan.onlyInTarget || [] }, _depProbeOpts(p)));
  _depFlowPauseWire(p);
  _depRulePauseWire(p);
  _depDupePauseWire(p);
  eid('dsDepJourneyBack')?.addEventListener('click', () => _depGoOrigin(p));
  // 🌳 the shape of the deployment, then ⛓ what it points at outside itself
  _depPaintTree(p, scan);
  _depPaintOrder(p, scan);
}

// ── 🌳 The deployment as a tree ───────────────────────────────────────────
// User 2026-09-21: "i see data deployment also as a tool for defining cross
// org data … the user should be presented with the trees also in visual way".
// One node per object: how it hangs under its parent, how records are
// recognised, whether each org can hold an identity, what is left to do, and
// which outside objects it points at.
let _depIdKey = '', _depIdData = null;
window.sftkDeployIdentityChanged = function () { _depIdKey = ''; _depIdData = null; if (_currentView === 'deploy' && _reconcileProfile) _depPaintTree(_reconcileProfile, _reconcileProfile.lastScan); };

// ── folding sections (user 2026-10-17: "can we do the whole sections collapsable? the deployment tree,
// deploy parents, worth reading") — <details> cards; what is folded is remembered in the settings ──
const SFTK_DEP_FOLDS = ['info', 'plan', 'parents', 'notes', 'tree', 'pause', 'lastlog', 'dups', 'opts'];   // + the automation card and the last run's log (2026-11-14)   // the two sections and the three cards inside About (2026-10-24: "minimize every card")
function _depFoldOpen(key, dflt = true) {
  const f = (typeof _settings === 'object' && _settings && _settings.deployFolds) || {};
  if (typeof f[key] === 'boolean') return f[key] ? ' open' : '';
  return dflt ? ' open' : '';
}
// A button that leads to the records panel has to SHOW it: the panel lives inside the plan section, and a folded
// section (▸ Fold all is remembered) left the button with nothing to scroll to (owner 2026-12-01, on "Show them with
// their merge": "leads no where"). PURE: the folds with the plan section open.
function sftkDepFoldsShowingRecords(folds) { return { ...(folds || {}), plan: true }; }
function _depOpenRecordsFold() {
  if (typeof _settings !== 'object' || !_settings) return;
  if (_settings.deployFolds && _settings.deployFolds.plan === false) {
    _settings.deployFolds = sftkDepFoldsShowingRecords(_settings.deployFolds);
    try { storageSaveSettings(); } catch (_) { /* a fold is a convenience */ }
  }
}
function _depWireFolds(host) {
  if (!host || typeof host.querySelectorAll !== 'function') return;
  host.querySelectorAll('details.ds-dep-fold[data-fold]').forEach(el => {
    if (el.dataset.foldWired) return;
    el.dataset.foldWired = '1';
    el.addEventListener('toggle', async () => {
      if (typeof _settings !== 'object' || !_settings) return;
      _settings.deployFolds = { ...(_settings.deployFolds || {}), [el.dataset.fold]: !!el.open };
      try { await storageSaveSettings(); } catch (_) { /* a fold is a convenience */ }
    });
  });
}

async function _depPaintTree(p, scan) {
  const host = eid('dsDepTree');
  if (!host || !scan) return;
  const key = `${p.id}|${sftkOrgKey(p.targetOrg || '')}`;
  const plan = sftkDeployPlanRows(p.tree, scan, sftkScanBucketInfo, sftkDeployCountLabel);
  const order = (_depOrderKey === `${p.id}|${scan.runAt}` && _depOrderData) ? (_depOrderData.objects || []) : [];
  const idOf = pathKey => (_depIdKey === key && _depIdData) ? (_depIdData.objects || []).find(o => o.pathKey === pathKey) : null;
  const srcOrgL = orgLabel(p.sourceOrg || '') || 'source', tgtOrgL = orgLabel(p.targetOrg || '') || 'target';
  const num = v => (v == null ? '?' : Number(v).toLocaleString('en-US'));
  // The identity field is optional: a card mentions it only where an org HAS
  // it. "✗ ✗" on every card read as two errors per object (user 2026-10-05:
  // "this part seems a bit broken"); the line under the tree says the rest.
  const idLine = id => {
    if (!id || (id.src !== 'yes' && id.tgt !== 'yes')) return '';
    const one = (v, lbl) => `${esc(lbl)} ${v === 'yes' ? '✓' : v === 'no' ? '✗' : '…'}`;
    return `<div class="ds-dtree-line" title="The identity field (SFTK_ID__c) lets a record be recognised exactly, whatever its name">🪪 identity field: ${one(id.src, srcOrgL)} · ${one(id.tgt, tgtOrgL)}</div>`;
  };
  const nodeHtml = (n, parent) => {
    const pr = plan.find(r => r.pathKey === n.pathKey) || null;
    const s = sftkDeployScanFor(scan, n);
    const f = sftkDeployNodeFacts(n, parent ? parent.obj : '', pr);
    // the key the scan used; before an object is read, the key it WILL be read by (its card offers ✏ matching either way)
    const cfgNode = (typeof getNodeByPath === 'function') ? getNodeByPath(p.tree, n.pathKey) : null;
    const keyFields = s ? ((s.matching && s.matching.fields && s.matching.fields.length) ? s.matching.fields : [s.matchField || 'Name'])
      : cfgNode ? ((cfgNode.matching && cfgNode.matching.fields && cfgNode.matching.fields.length) ? cfgNode.matching.fields : [cfgNode.matchField || 'Name']) : null;
    const needs = (order.find(o => o.pathKey === n.pathKey) || {}).parents || [];
    // a child is counted against its parent's records, so the parent comes first
    const parentCounted = !parent || !!(plan.find(r => r.pathKey === parent.pathKey) || {}).scanned;
    const counts = f.counted
      ? `<div class="ds-dtree-counts"><span><b>${num(f.src)}</b> in ${esc(srcOrgL)}</span><span class="ds-dtree-arrow">→</span><span><b>${num(f.tgt)}</b> in ${esc(tgtOrgL)}</span></div>
         <div class="ds-dtree-todo">${f.inSync ? '<span class="ds-dtree-sync">✓ in sync</span>' : f.work.map(w => `<span class="ds-dtree-chip ds-dtree-chip-${w.k}" data-tree-tab="${w.k}" title="Show these ${esc(n.obj)} records">${w.icon} ${esc(w.text)} ${esc(w.words)}</span>`).join('')}</div>`
      : `<div class="ds-dtree-counts ds-dep-muted">not counted yet — unknown, not zero
           ${parentCounted ? `<button class="ds-btn ds-btn-xs" data-tree-scan="${esc(n.pathKey)}" title="Read ${esc(n.obj)} in both orgs and count it. Nothing is changed.">🔎 Count</button>` : `<span>(count ${esc(parent.obj)} first)</span>`}</div>`;
    return `<li><div class="ds-dtree-node${n.pathKey === _depObjPath ? ' ds-dtree-node-on' : ''}" data-tree-obj="${esc(n.pathKey)}" role="button" tabindex="0" title="Show this object's records below">
        <div class="ds-dtree-name">${esc(n.obj)} <span class="ds-dtree-role"${n.depth ? ` title="Each ${esc(n.obj)} belongs to one ${esc(parent ? parent.obj : '')} through its ${esc(n.field || '?')} field"` : ''}>${esc(f.role)}</span></div>
        ${counts}
        ${keyFields ? `<div class="ds-dtree-line">matched by <b>${esc(keyFields.join(' + '))}</b> <button class="ds-btn ds-btn-xs ds-dtree-match" data-tree-match="${esc(n.pathKey)}" title="Change how ${esc(n.obj)} records are recognised across the two orgs — the Matching kit: single field, composite, external ID, 🧪 Test this key, 💡 Suggestions">✏ matching</button></div>` : ''}
        ${s && (s.stampMatched || s.memoryMatched) ? `<div class="ds-dtree-line ds-dtree-idn" title="Recognised before any field is compared: 🪪 by the source record's Id held in the identity field of the target record, 🧠 by the pairs this deployment keeps from its own earlier runs and scans (which source record became which target record). A rename, a duplicate name or data blending does not break either. It says nothing about which records get data blending.">${[s.stampMatched ? `🪪 ${num(s.stampMatched)} by the identity field` : '', s.memoryMatched ? `🧠 ${num(s.memoryMatched)} matched from earlier runs` : ''].filter(Boolean).join(' · ')}</div>` : ''}
        ${idLine(idOf(n.pathKey))}
        ${needs.length ? `<div class="ds-dtree-needs" title="Objects outside this deployment that these records look up — see Start with parents first">looks up, outside this deployment: ${needs.map(g => `<span class="ds-dtree-need${g.srcCount === 0 ? ' ds-dtree-need-off' : g.empty ? ' ds-dtree-need-bad' : ''}" title="${g.srcCount === 0 ? 'no record here uses it' : g.empty ? `${esc(tgtOrgL)} has none yet` : 'used by these records'}">${esc(g.refObj)}</span>`).join(' ')}</div>` : ''}
      </div>${n.children.length ? `<ul>${n.children.map(ch => nodeHtml(ch, n)).join('')}</ul>` : ''}</li>`;
  };
  const root = sftkDeployTreeNodes(p.tree);
  const missingTgt = (_depIdKey === key && _depIdData) ? sftkIdCreatable(_depIdData.objects, 'tgt') : [];
  host.innerHTML = `<details${_depFoldOpen('tree')} class="ds-rec-card ds-dep-fold ds-dep-subfold" data-fold="tree">
    <summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">📦</span><span class="ds-rec-card-title">This deployment</span>
      <span class="ds-rec-card-hint">every object of this deployment, how it hangs under its parent, and how many records ${esc(orgLabel(p.sourceOrg || ''))} and ${esc(orgLabel(p.targetOrg || ''))} hold — click an object to see its records</span><span class="ds-dep-foldsum">${(() => { const o = sftkDeployObjects(p.tree).map(x => esc(x.obj)); return `${o.length} object${o.length === 1 ? '' : 's'}: ${o.slice(0, 4).join(' · ')}${o.length > 4 ? ` · +${o.length - 4} more` : ''}`; })()}</span></summary>
    <div class="ds-dtree"><ul>${root ? nodeHtml(root, null) : ''}</ul></div>
    <div class="ds-dtree-foot"><button class="ds-btn ds-btn-sm" id="dsDepIdBtn" title="See which objects carry the identity field in each org, create it where it is missing, and stamp matched pairs">🪪 Identity…</button>
      ${missingTgt.length ? `<span class="ds-rec-card-line">Optional. Records are matched by the fields shown on each card. An identity field makes that match exact even when a name changes — ${missingTgt.length} object(s) have none in ${esc(orgLabel(p.targetOrg || ''))} yet (${esc(missingTgt.join(', '))}). 🪪 Identity… can create it.</span>` : ''}</div>
  </details>`;
  _depWireFolds(host);
  host.querySelectorAll('[data-tree-obj]').forEach(el => {
    // a chip opens its own tab of that object; the card opens the object
    const go = tab => { _depObjPath = el.dataset.treeObj; _depTab = tab || 'ins'; _depFilter = ''; _depOpenRecordsFold(); renderDeploy().then(() => eid('dsDepRecords')?.scrollIntoView({ block: 'nearest' })); };
    el.addEventListener('click', e => { if (e.target.closest?.('[data-tree-scan]')) return; const m = e.target.closest?.('[data-tree-match]'); if (m) { e.stopPropagation(); _depOpenMatching(p, m.dataset.treeMatch); return; } go(e.target.closest?.('[data-tree-tab]')?.dataset.treeTab); });
    el.addEventListener('keydown', e => { if (e.target !== el) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  });
  // 🔎 Count on a card: the same child read the plan table's 🔎 Scan does
  host.querySelectorAll('[data-tree-scan]').forEach(b => b.addEventListener('click', async e => {
    e.stopPropagation();
    b.disabled = true; b.textContent = '⏳ reading both orgs…';
    let res = null;
    try { res = await scanReconcileChild(p, b.dataset.treeScan); } catch (err) { res = { error: (err && err.message) || String(err) }; }
    if (res && res.error) showToast(`Could not count it: ${res.error}. Count it again; if it stays, reload the tabs of both orgs.`, 'error', 7000);
    if (_currentView === 'deploy') renderDeploy();
  }));
  eid('dsDepIdBtn')?.addEventListener('click', () => sftkOpenIdentityModal(p, scan));
  if (_depIdKey !== key) {
    _depIdKey = key; _depIdData = null;
    let data = null;
    try { data = await sftkIdStatusFor(p); } catch (_) { data = null; }
    if (_depIdKey !== key) return;
    _depIdData = data || { objects: [] };
    if (_currentView === 'deploy' && _reconcileProfile === p && eid('dsDepTree')) _depPaintTree(p, scan);
  }
}

// ── ⛓ Start with parents first ───────────────────────────────────────────
// User 2026-09-21: "where is the start with parents first. of both root and
// its childs?" The classic advisor speaks only when the ROOT has inserts, and
// only about the ROOT's lookups. This card is always there and covers every
// object. The data comes from studio-reconcile.js (sftkParentOrderFor); this
// function only draws it and feeds the same run gate.
let _depOrderKey = '', _depOrderData = null;
const _depOrderChecked = new Set();
const _depOrderInFlight = new Set();   // parent checks still reading — shown as "checking", never as failed (2026-10-27)
const _depOrderQueue = [];             // the checks in the order they run; the first is being read now (2026-10-30: a bar per row)
// A parent object is checked for alignment ON LOAD when that is cheap: up to
// this many source records (the scan's own list cap). Above it the page asks.
const SFTK_DEPLOY_AUTOCHECK_MAX = 5000;
// Rescan also checks the parents again (owner 2026-12-23: the "Parents synced" marks were the one thing the
// button left as they were — delete a parent Account in the target, press Rescan, and the card still said
// synced, with only its age to give it away). A mark older than the last Rescan press is checked again when
// that is cheap; a big parent keeps its mark, its age and its "Check again" button.
let _depParentsRecheckAt = '';
function sftkParentVerdictStale(vd, recheckAt) {
  return !!(vd && recheckAt && String(vd.at || '') < String(recheckAt));
}

// PURE. The one-glance verdict for the card title and the page header.
function sftkDeployParentsVerdict(steps) {
  const s = steps || [];
  if (!s.length) return { cls: 'ok', text: '✓ no outside parents' };
  const n = k => s.filter(x => x.state === k).length;
  const bad = n('empty') + n('behind'), checking = n('checking'), ask = n('large') + n('unknown');
  if (bad) return { cls: 'bad', text: `⚠ ${bad} of ${s.length} parent object(s) not aligned` };
  if (checking) { const now = s.find(x => x.state === 'checking' && x.reading); return { cls: 'wait', text: `⏳ checking ${checking} of ${s.length} parent object(s)…${now ? ` reading ${now.refObj} now` : ''}` }; }
  if (ask) return { cls: 'wait', text: `? ${ask} of ${s.length} parent object(s) not checked yet` };
  return { cls: 'ok', text: `✓ all ${s.length} parent object(s) aligned` };
}

// PURE. What a 'behind' parent row says. 2026-11-15: ambiguous keys make a parent 'behind' now (lookups to
// it are refused until resolved), so the row names them — "0 missing · 0 changed" alone would not say why.
function sftkDeployBehindText(vd) {
  const n = k => (Number(vd && vd[k]) || 0);
  const amb = n('ambiguous');
  return `🔴 ${n('missing').toLocaleString('en-US')} missing · 🟡 ${n('changed').toLocaleString('en-US')} changed`
    + (amb ? ` · ⚠ ${amb.toLocaleString('en-US')} ambiguous — lookups to them are refused until resolved` : '');
}

// PURE. One numbered step per OUTSIDE object, naming every object.field of the
// deployment that needs it. parentDeps (optional, { refObj: [outside objects it
// points at] }) puts an outside object AFTER the outside objects it needs itself
// (2026-11-14: PricebookEntry was step 6 above Product2, step 7 — its journey ran
// first and every insert was refused). Otherwise first-seen order; a cycle keeps
// first-seen order for the objects caught in it.
// 2026-11-15: when nothing is ready the step placed is one IN the cycle, not the
// first unplaced one — PricebookEntry → Product2 ⇄ Family__c put PricebookEntry
// above Product2 again, only because it was seen first. The walk: from the first
// unplaced step along its first unplaced dependency until an object repeats; that
// one is in the cycle, a step that merely depends on it is passed through.
function sftkDeployOrderSteps(objects, parentDeps) {
  const byRef = new Map();
  for (const o of (objects || [])) for (const g of (o.parents || [])) {
    if (!byRef.has(g.refObj)) byRef.set(g.refObj, { refObj: g.refObj, empty: !!g.empty, required: false, neededBy: [], forObj: o.obj,
      srcCount: (g.srcCount === undefined ? null : g.srcCount), dependsOn: [] });
    const s = byRef.get(g.refObj);
    s.neededBy.push({ obj: o.obj, field: g.field, required: !!g.required });
    if (g.required) s.required = true;
  }
  const seen = [...byRef.values()];
  const deps = parentDeps || {};
  for (const s of seen) s.dependsOn = (deps[s.refObj] || []).filter(r => r !== s.refObj && byRef.has(r));
  const out = [], placed = new Set();
  while (out.length < seen.length) {
    // the first not-yet-placed step whose own parents are all placed; none (a cycle) → a step of that cycle
    let s = seen.find(x => !placed.has(x.refObj) && x.dependsOn.every(r => placed.has(r)));
    if (!s) {
      s = seen.find(x => !placed.has(x.refObj));
      for (const walked = new Set(); !walked.has(s.refObj);) {
        walked.add(s.refObj);
        s = byRef.get(s.dependsOn.find(r => !placed.has(r)));
      }
    }
    placed.add(s.refObj); out.push(s);
  }
  return out;
}

// PURE. The step '← next' points at: the first unsettled step whose own parents (dependsOn) are all
// settled; -1 when every step is settled. A cycle among the unsettled ones falls back to a step of that
// cycle (2026-11-14: never send the user to a parent its own parents would make fail; 2026-11-15: a step
// that only DEPENDS on the cycle is not the fallback).
function sftkDeployNextStepIdx(steps, settled) {
  const s = steps || [];
  const unsettled = new Set(s.filter(x => !settled(x)).map(x => x.refObj));
  if (!unsettled.size) return -1;
  const ready = s.findIndex(x => unsettled.has(x.refObj) && !(x.dependsOn || []).some(r => unsettled.has(r)));
  if (ready >= 0) return ready;
  // the same walk as sftkDeployOrderSteps (kept inline: both functions stand alone)
  const byRef = new Map(s.map(x => [x.refObj, x]));
  let cur = s.find(x => unsettled.has(x.refObj));
  for (const walked = new Set(); !walked.has(cur.refObj);) {
    walked.add(cur.refObj);
    const next = byRef.get((cur.dependsOn || []).find(r => unsettled.has(r) && byRef.has(r)));
    if (!next) break;   // its open dependency is not a step of this list: nothing better to offer
    cur = next;
  }
  return s.indexOf(cur);
}

async function _depPaintOrder(p, scan) {
  const host = eid('dsDepOrder');
  if (!host) return;
  const key = `${p.id}|${scan.runAt}`;
  const tgtL = orgLabel(p.targetOrg || '');
  if (_depOrderKey !== key || !_depOrderData) {
    host.innerHTML = `<details${_depFoldOpen('parents')} class="ds-rec-card ds-dep-fold ds-dep-subfold" data-fold="parents"><summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">⛓</span><span class="ds-rec-card-title">Start with parents first</span>
      <span class="ds-rec-card-hint">⏳ reading what each object points at — one describe per object, one 1-row probe per parent object</span></summary></details>`;
    _depOrderKey = key; _depOrderData = null;
    let data = null;
    try { data = await sftkParentOrderFor(p); } catch (_) { data = null; }
    if (_depOrderKey !== key) return;          // a newer scan took over while we were reading
    _depOrderData = data || { offline: false, objects: [], failed: true };
  }
  const h = eid('dsDepOrder');
  if (!h) return;                               // the user left the page
  if (eid('dsDepTree') && !eid('dsDepTree').dataset.needs) { eid('dsDepTree').dataset.needs = '1'; _depPaintTree(p, scan); }
  const data = _depOrderData;
  const objects = data.objects || [];
  const chain = sftkDeployObjects(p.tree).map(o => esc(o.obj)).join(' → ');
  if (data.offline) {
    { const ch = eid('dsDepParentsChip'); if (ch) { ch.textContent = 'parents: not checked — an org is closed'; ch.className = 'ds-dep-pchip ds-dep-pchip-wait'; } }
    h.innerHTML = `<div class="ds-rec-card-line ds-dep-parents-ok">⛓ Parents are checked as soon as both orgs are open</div>`;
    return;
  }
  if (data.failed) {
    { const ch = eid('dsDepParentsChip'); if (ch) { ch.textContent = '⚠ parents could not be checked'; ch.className = 'ds-dep-pchip ds-dep-pchip-bad'; } }
    h.innerHTML = `<details${_depFoldOpen('parents')} class="ds-rec-card ds-rec-card-warn ds-dep-fold ds-dep-subfold" data-fold="parents"><summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">⛓</span><span class="ds-rec-card-title">Start with parents first</span></summary>
      <div class="ds-rec-card-line">${data.offline ? 'Both orgs must be open and signed in to check which parent objects these records point at.' : 'Could not read the objects’ lookups — 🔄 Refresh state to try again.'} Until then the order is unknown, not fine.</div></details>`;
    _depWireFolds(h);
    return;
  }
  const steps = sftkDeployOrderSteps(objects, data.parentDeps).map(s => {
    const vd = _parentSyncVerdicts[sftkParentSyncKey(p.sourceOrg, p.targetOrg, s.refObj)];
    let state = sftkParentStepState(s, vd);
    // Checked on load when it is cheap; a big object waits for a click.
    if (state === 'unknown' && !_depOrderChecked.has(`${key}|${s.refObj}`)) {
      state = (s.srcCount != null && s.srcCount <= SFTK_DEPLOY_AUTOCHECK_MAX) ? 'checking' : 'large';
    }
    if (state !== 'unknown' && sftkParentVerdictStale(vd, _depParentsRecheckAt) && !_depOrderChecked.has(`${key}|${s.refObj}`)
        && s.srcCount != null && s.srcCount <= SFTK_DEPLOY_AUTOCHECK_MAX) state = 'checking';   // Rescan was pressed after this mark
    if (state === 'unknown' && _depOrderInFlight.has(`${key}|${s.refObj}`)) state = 'checking';   // still reading — not a failure
    return { ...s, vd, state, reading: state === 'checking' && _depOrderQueue.indexOf(`${key}|${s.refObj}`) <= 0 };
  });
  const verdict = sftkDeployParentsVerdict(steps);
  const chip = eid('dsDepParentsChip');
  if (chip) { chip.textContent = verdict.text; chip.className = `ds-dep-pchip ds-dep-pchip-${verdict.cls}`; }
  // feed the SAME run gate the classic advisor feeds (root inserts only)
  const rootObj = objects.find(o => o.depth === 0);
  sftkParentGapSetGate(p, scan, rootObj ? rootObj.parents : [], (scan.missingInTarget || []).length > 0);

  const settled = s => s.state === 'done' || s.state === 'notneeded';
  const nextIdx = sftkDeployNextStepIdx(steps, settled);
  const anyDoomed = steps.some(s => s.state === 'empty' && s.required);
  const anyEmpty = steps.some(s => s.state === 'empty');
  const need = s => s.neededBy.map(n => `${esc(n.obj)}.${esc(n.field)}${n.required ? ' <b>(required)</b>' : ''}`).join(' · ');
  const matchedBy = s => { const m = sftkDeployParentMatchFields(p.tree, s); return m.length === 1 ? m[0] : m.join(' / '); };
  // the aligned records of a parent that is in sync (user 2026-10-27: "a view of the aligned parents and by what key")
  const pairsBtn = s => { const vd = s.vd || {}; const kept = Array.isArray(vd.pairs) && vd.pairs.length; const n = vd.aligned != null ? vd.aligned : 0;
    return kept ? `<button class="ds-btn ds-btn-xs" data-dep-pairs="${esc(s.refObj)}" title="Each ${esc(s.refObj)} record in ${esc(orgLabel(p.sourceOrg || ''))} and the ${esc(tgtL)} record it lands on — aligned by ${esc(vd.by || matchedBy(s))}">📋 ${n.toLocaleString('en-US')} aligned</button>`
      : `<button class="ds-btn ds-btn-xs" data-dep-pairs-check="${esc(s.refObj)}" title="Reads ${esc(s.refObj)} in both orgs again and keeps the aligned pairs, so they can be listed">🔍 List the aligned records</button>`; };
  const stepHtml = (s, i) => {
    const isNext = i === nextIdx;
    const btn = (label, primary) => `<button class="ds-btn ds-btn-xs${primary ? ' ds-btn-primary' : ''}" data-dep-gap="${esc(s.refObj)}" data-dep-gap-for="${esc(s.forObj)}" title="Scans ${esc(s.refObj)} across this org pair and opens it here — align it, then the banner brings you back.">${label}</button>`;
    const status = s.state === 'notneeded' ? `<span class="ds-psync ds-psync-ok" title="${esc(orgLabel(p.sourceOrg || ''))} holds no ${esc(s.refObj)} records, so none of these records can point at one.">✓ not needed — the source has none</span>`
      : s.state === 'large' ? `<span class="ds-lkp-hint">${s.srcCount == null ? 'size unknown' : `${s.srcCount.toLocaleString('en-US')} records`} — too large to check on its own</span> ${btn('🔍 Check now', isNext)}`
      : s.state === 'done' ? `<span class="ds-psync ds-psync-ok">✓ in sync${s.vd ? ` · ${esc(timeAgo(s.vd.at))}` : ''}</span> ${pairsBtn(s)} ${btn('⚖ Open', false)}`
      : s.state === 'empty' ? `<span class="ds-psync ds-psync-bad">${esc(tgtL)} has none at all${s.required ? ' — and a field above requires it' : ''}</span> ${btn(`➕ Deploy ${esc(s.refObj)} first`, true)}`
      : s.state === 'checking' ? (() => { const pos = _depOrderQueue.indexOf(`${key}|${s.refObj}`); return pos > 0
          ? `<span class="ds-dep-pbar" aria-hidden="true"><span></span></span><span class="ds-lkp-hint">waiting · ${pos} ahead of it</span>`
          : `<span class="ds-dep-pbar ds-dep-pbar-live" role="progressbar" aria-label="reading ${esc(s.refObj)} in both orgs"><span></span></span><span class="ds-lkp-hint">⏳ reading ${esc(s.refObj)} in both orgs…</span>`; })()
      : s.state === 'behind' ? `<span class="ds-psync ds-psync-bad">${esc(sftkDeployBehindText(s.vd))} · ${esc(timeAgo(s.vd.at))}</span> ${btn('⚖ Open & fix', isNext)}`
      : `<span class="ds-lkp-hint">couldn't check automatically</span> ${btn('🔍 Compare & fix', false)}`;
    return `<div class="ds-ordstep${settled(s) ? ' ds-ordstep-done' : ''}${isNext ? ' ds-ordstep-next' : ''}">
      <span class="ds-ordstep-num">${i + 1}</span>
      <span class="ds-dep-ordwhat"><strong>${esc(s.refObj)}</strong> <span class="ds-lkp-hint">needed by ${need(s)}</span>
        <span class="ds-dep-pmatch" title="The field of ${esc(s.refObj)} a lookup is resolved by: the child record's parent is found in ${esc(tgtL)} by this value. Change it when names repeat or differ between the orgs."> · matched by <b>${esc(matchedBy(s))}</b> <button class="ds-btn ds-btn-xs ds-dep-pmatch-btn" data-dep-pmatch-edit="${esc(s.refObj)}" title="Choose the field ${esc(s.refObj)} is matched by: a lookup finds its parent in the target by this field's value">✏ Change match field</button></span></span>
      ${status}${isNext ? '<span class="ds-ordstep-arrow">← next</span>' : ''}
      <div class="ds-dep-pairs" data-dep-pairs-host="${esc(s.refObj)}" style="display:none"></div>
    </div>`;
  };
  const allDone = nextIdx === -1;
  // parents all in the target already: nothing to deploy first, so no card (user 2026-10-17: "if parents are synced we
  // dont need to see the start with parents card") — the "About this deployment" hint still says what was checked
  // parents all in sync: no numbered plan, but the section SAYS so, inside About this deployment (user 2026-10-18:
  // "we should show that the parents are synced for this deployment … under the info section")
  if (allDone && !anyDoomed && !anyEmpty) {
    const names = steps.map(s => esc(s.refObj));
    // the aligned records, per parent object (user 2026-10-27: "a view of the aligned parents and by what key")
    const parentLine = s => {
      const vd = s.vd || {}, by = vd.by || matchedBy(s), n = vd.aligned != null ? vd.aligned : null;
      const kept = Array.isArray(vd.pairs) && vd.pairs.length;
      return `<div class="ds-dep-pline" data-dep-pline="${esc(s.refObj)}"><b>${esc(s.refObj)}</b> <span class="ds-dep-muted">needed by ${need(s)} · matched by <b>${esc(by)}</b>${n === 0 ? ' · aligned (no record to pair)' : n != null ? ` · ${n.toLocaleString('en-US')} record${n === 1 ? '' : 's'} aligned` : ''}${s.vd ? ` · checked ${esc(timeAgo(s.vd.at))}` : ''}</span>
        ${kept ? `<button class="ds-btn ds-btn-xs" data-dep-pairs="${esc(s.refObj)}" title="Each ${esc(s.refObj)} record in ${esc(orgLabel(p.sourceOrg || ''))} and the ${esc(tgtL)} record it lands on — aligned by ${esc(by)}">📋 Show the ${n.toLocaleString('en-US')} aligned record${n === 1 ? '' : 's'}</button>` : `<button class="ds-btn ds-btn-xs" data-dep-pairs-check="${esc(s.refObj)}" title="Reads ${esc(s.refObj)} in both orgs again and keeps the aligned pairs">${n === 0 ? '🔍 Check again' : '🔍 Check again to list them'}</button>`}
        <button class="ds-btn ds-btn-xs ds-dep-pmatch-btn" data-dep-pmatch-edit="${esc(s.refObj)}" title="Choose the field ${esc(s.refObj)} is matched by: a lookup finds its parent in the target by this field's value">✏ Change match field</button>
        <div class="ds-dep-pairs" data-dep-pairs-host="${esc(s.refObj)}" style="display:none"></div></div>`;
    };
    h.innerHTML = `<details${_depFoldOpen('parents')} class="ds-rec-card ds-rec-card-good ds-dep-parents-synced ds-dep-fold ds-dep-subfold" data-fold="parents"><summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">⛓</span><span class="ds-rec-card-title">Parents synced ✓</span>
      <span class="ds-rec-card-hint">nothing to deploy first</span><span class="ds-dep-foldsum">${steps.length ? `${steps.map(x => esc(x.refObj)).slice(0, 4).join(' · ')}${steps.length > 4 ? ` · +${steps.length - 4} more` : ''} — already in ${esc(tgtL)}` : 'no outside parents'}</span></summary>
      <div class="ds-rec-card-line">${names.length
        ? `Every object these records look up outside the deployment is already in ${esc(tgtL)}: ${names.join(', ')}. A lookup lands on the ${esc(tgtL)} record that carries the same value of the field each is matched by.`
        : `None of these objects looks up a record outside the deployment.`}</div>
      ${steps.map(parentLine).join('')}</details>`;
    _depWireFolds(h);
    h.querySelectorAll('[data-dep-pmatch-edit]').forEach(b => b.addEventListener('click', () => _depParentMatchEdit(p, scan, steps.find(s => s.refObj === b.dataset.depPmatchEdit))));
    _depWireParentPairs(h, p, steps, scan, key);
    return;
  }
  h.innerHTML = `<details${_depFoldOpen('parents')} class="ds-rec-card ${anyDoomed ? 'ds-rec-card-bad' : anyEmpty ? 'ds-rec-card-warn' : allDone ? 'ds-rec-card-good' : ''} ds-dep-fold ds-dep-subfold" data-fold="parents">
    <summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">⛓</span>
      <span class="ds-rec-card-title">${anyDoomed ? '⛔ Stop — some inserts here fail until their parents exist · ' : ''}Start with parents first</span>
      <span class="ds-rec-card-hint">every object in this deployment, and what it points at outside it — those records must be in ${esc(tgtL)} first; a lookup lands on the parent that matches by the field shown on its row</span>
      <span class="ds-dep-foldsum">${(() => { const names = steps.map(x => esc(x.refObj)); const next = nextIdx >= 0 ? steps[nextIdx] : null;
        return `${names.length ? `${names.slice(0, 4).join(' · ')}${names.length > 4 ? ` · +${names.length - 4} more` : ''}` : 'no outside parents'}${next ? ` — next: ${next.state === 'empty' ? `deploy ${esc(next.refObj)} first` : next.state === 'behind' ? `align ${esc(next.refObj)}` : `check ${esc(next.refObj)}`}` : names.length ? ' — all in place, then this deployment' : ''}`; })()}</span></summary>
    <div class="ds-rec-card-body">
      ${steps.length ? steps.map(stepHtml).join('') : `<div class="ds-ordstep ds-ordstep-done"><span class="ds-ordstep-num">✓</span><span class="ds-dep-ordwhat">None of ${chain} points at an object outside this deployment — there is nothing to deploy first.</span></div>`}
      ${steps.length ? `<div class="ds-dep-bringnote">A run brings along the parents its own records point at when ${esc(tgtL)} does not have them, and lists them in its confirmation. Deploy an object first from here when you want all of its records in ${esc(tgtL)}, or when it is one a run never creates on its own (users, groups, record types, price books).</div>` : ''}
      <div class="ds-ordstep${allDone ? ' ds-ordstep-next' : ''}">
        <span class="ds-ordstep-num">${steps.length + 1}</span>
        <span class="ds-dep-ordwhat"><strong>${chain}</strong> <span class="ds-lkp-hint">— this deployment, in this order: a parent object goes in before the object under it</span></span>
        ${allDone ? '<span class="ds-psync ds-psync-ok">parents ready ✓</span><span class="ds-ordstep-arrow">← next</span>' : '<span class="ds-lkp-hint">waits for the steps above</span>'}
      </div>
    </div></details>`;
  _depWireFolds(h);
  // ✏ the field a parent is matched by (user 2026-10-24: "show by what field the parents are matched, and give
  // the user an option to select a field")
  h.querySelectorAll('[data-dep-pmatch-edit]').forEach(b => b.addEventListener('click', () => _depParentMatchEdit(p, scan, steps.find(s => s.refObj === b.dataset.depPmatchEdit))));
  _depWireParentPairs(h, p, steps, scan, key);
  h.querySelectorAll('[data-dep-gap]').forEach(b => b.addEventListener('click', async () => {
    const label = b.textContent; b.disabled = true; b.textContent = '⏳ scanning…';
    if (!(await sftkOpenParentsFirst(p, b.dataset.depGap, b.dataset.depGapFor))) { b.disabled = false; b.textContent = label; }
  }));
  // background alignment check, one attempt per parent per scan. Every check is queued up front so each
  // row shows its place (a bar: reading now / waiting · N ahead), and the card is repainted after every
  // check so the rows settle one by one (user 2026-10-30: "it can look freezed to the end user").
  // A check already in flight is never started again by the repaint.
  const toCheck = steps.filter(s => s.state === 'checking' && !_depOrderInFlight.has(`${key}|${s.refObj}`));
  if (toCheck.length) {
    for (const s of toCheck) { const k = `${key}|${s.refObj}`; _depOrderChecked.add(k); _depOrderInFlight.add(k); _depOrderQueue.push(k); }
    (async () => {
      for (const s of toCheck) {
        const k = `${key}|${s.refObj}`;
        try { await sftkParentVerifyOne(p, s.refObj, matchedBy(s).split(' / ')[0]); }
        finally { _depOrderInFlight.delete(k); const qi = _depOrderQueue.indexOf(k); if (qi >= 0) _depOrderQueue.splice(qi, 1); }
        if (_depOrderKey === key && _currentView === 'deploy' && _reconcileProfile === p) _depPaintOrder(p, scan);
      }
    })();
    // the first paint already shows the first row as "reading now" and the rest waiting
    if (_depOrderKey === key && _currentView === 'deploy' && _reconcileProfile === p) { _depPaintOrder(p, scan); return; }
  }
}

// The aligned records of a parent object, under its line: each source record and the target record it
// lands on, by the key; a check that kept no pairs (an older verdict) can be run again from here.
function _depWireParentPairs(h, p, steps, scan, key) {
  const tgtL = orgLabel(p.targetOrg || ''), srcL = orgLabel(p.sourceOrg || '');
  const url = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
  h.querySelectorAll('[data-dep-pairs]').forEach(b => b.addEventListener('click', () => {
    const s = steps.find(x => x.refObj === b.dataset.depPairs); const host = h.querySelector(`[data-dep-pairs-host="${CSS.escape(b.dataset.depPairs)}"]`);
    if (!s || !host) return;
    if (host.style.display !== 'none') { host.style.display = 'none'; return; }
    host.innerHTML = sftkParentPairsHtml(s.vd, s.refObj, srcL, tgtL, url(p.sourceOrg, '{id}'), url(p.targetOrg, '{id}'));
    host.style.display = '';
  }));
  h.querySelectorAll('[data-dep-pairs-check]').forEach(b => b.addEventListener('click', async () => {
    const s = steps.find(x => x.refObj === b.dataset.depPairsCheck); if (!s) return;
    b.disabled = true; b.textContent = '⏳ reading both orgs…';
    const m = sftkDeployParentMatchFields(p.tree, s)[0];
    _depOrderChecked.add(`${key}|${s.refObj}`); _depOrderInFlight.add(`${key}|${s.refObj}`);
    try { await sftkParentVerifyOne(p, s.refObj, m); } finally { _depOrderInFlight.delete(`${key}|${s.refObj}`); }
    if (_currentView === 'deploy' && _reconcileProfile === p) _depPaintOrder(p, scan);
  }));
}

// PURE. The aligned pairs as a table: source record → target record, by the key; changed pairs are marked.
function sftkParentPairsHtml(vd, refObj, srcL, tgtL, srcUrlTpl, tgtUrlTpl) {
  const pairs = (vd && Array.isArray(vd.pairs)) ? vd.pairs : [];
  const by = (vd && vd.by) || 'Name', n = (vd && vd.aligned != null) ? vd.aligned : pairs.length;
  if (!pairs.length) return `<div class="ds-dep-muted">No aligned pair was kept for ${esc(refObj)} — check it again.</div>`;
  const link = (tpl, id) => tpl.replace('{id}', esc(id));
  return `<table class="ds-dep-pairs-t"><thead><tr><th>${esc(by)}</th><th>in ${esc(srcL)}</th><th></th><th>in ${esc(tgtL)}</th></tr></thead><tbody>
    ${pairs.map(x => `<tr${x.changed ? ' class="ds-dep-pair-chg"' : ''}><td>${esc(String(x.key ?? ''))}</td><td><a href="${link(srcUrlTpl, x.src)}" target="_blank" rel="noopener" title="${esc(x.src)}">open ↗</a></td><td class="ds-dep-pair-arrow" title="${x.changed ? 'The same record by ' + esc(by) + ' — other compared fields differ' : 'The same record by ' + esc(by)}">${x.changed ? '≈' : '='}</td><td><a href="${link(tgtUrlTpl, x.tgt)}" target="_blank" rel="noopener" title="${esc(x.tgt)}">open ↗</a></td></tr>`).join('')}
  </tbody></table>${n > pairs.length ? `<div class="ds-dep-muted">The first ${pairs.length.toLocaleString('en-US')} of ${n.toLocaleString('en-US')} aligned records.</div>` : ''}${pairs.some(x => x.changed) ? `<div class="ds-dep-muted">≈ the same record by ${esc(by)}, with other fields that differ — a lookup still lands on it.</div>` : ''}`;
}

// PURE. The field(s) a parent object is matched by: every lookup of the deployment that points at it
// carries its own resolution (node.lookupResolutions[field].matchField, Name when none) — one value
// when they all agree, else each distinct one.
function sftkDeployParentMatchFields(tree, step) {
  const byObj = new Map();
  (function walk(n) { if (!n) return; byObj.set(n.objectType || n.childSObject || '', n); (n.children || []).forEach(walk); })(tree);
  const out = [];
  for (const nb of ((step && step.neededBy) || [])) {
    const node = byObj.get(nb.obj);
    const lr = node && node.lookupResolutions && node.lookupResolutions[nb.field];
    // a key of several fields (2026-11-21) is ONE entry, "LastName + FirstName"
    const many = lr && Array.isArray(lr.matchFields) ? lr.matchFields.filter(Boolean) : [];
    const f = many.length > 1 ? many.join(' + ') : ((lr && lr.matchField) || 'Name');
    if (!out.includes(f)) out.push(f);
  }
  return out.length ? out : ['Name'];
}
// PURE. The same resolution written to every lookup that points at the parent; returns the number changed.
function sftkDeploySetParentMatchField(tree, step, field) {
  const byObj = new Map();
  (function walk(n) { if (!n) return; byObj.set(n.objectType || n.childSObject || '', n); (n.children || []).forEach(walk); })(tree);
  let n = 0;
  for (const nb of ((step && step.neededBy) || [])) {
    const node = byObj.get(nb.obj);
    if (!node) continue;
    node.lookupResolutions = node.lookupResolutions || {};
    const cur = node.lookupResolutions[nb.field] || {};
    // field: one API name, or several (an array) — then all of them together are the parent's key
    const many = Array.isArray(field) ? [...new Set(field.filter(Boolean))] : [];
    const one = many.length ? many[0] : field;
    const curMany = Array.isArray(cur.matchFields) ? cur.matchFields.filter(Boolean) : [];
    const sameKey = many.length > 1 ? JSON.stringify(curMany) === JSON.stringify(many) : curMany.length <= 1;
    if (cur.matchField === one && cur.strategy === 'match' && sameKey) continue;
    const next = { ...cur, strategy: 'match', matchObject: step.refObj, matchField: one };
    if (many.length > 1) next.matchFields = many; else delete next.matchFields;
    node.lookupResolutions[nb.field] = next;
    n++;
  }
  return n;
}
// PURE. Composite cannot be offered when the parent has fewer than two fields a key can be built of — unless the key
// in use is already composite, which must stay editable.
function sftkParentNoSecondField(candCount, strategy) { return candCount < 2 && strategy !== 'composite'; }
// The fields of a parent outside the deployment a key can be made of, from its describe (2026-12-11: a date or a
// number may be part of the key). How the engine reads a parent's key decides what is allowed: the run's lookup
// bridge, the parents brought along, the update path and the dry run all ask the target with
// WHERE <first field> IN ('value', ...) - the values quoted as text - then read the other fields of the rows that come
// back and compare them as text; the scan compares the same text. So:
//   text (string, e-mail, phone, URL; an external ID, a unique field or the name of those types) - anywhere in the key;
//   a date, a date/time or a number (int, double, currency, percent) - the second or third field only (later: its
//     value is equal text in both orgs, but SOQL refuses a quoted date or number, so it cannot be the field asked by);
//   the name of the parent's own parent (Account.Name on a Contact) - not offered: the engine reads a key field as a
//     column of the parent record, and a relationship path comes back nested;
//   a formula, a long text area, a checkbox, a picklist and the fields Salesforce fills itself - not offered, as before.
// tgtNames: the Set of the parent's field names in the target, or null when the target was not described.
// PURE. Returns [{ name, label, ext, why, inTgt, later }] - later is '' | 'date' | 'number'.
function sftkParentKeyCandidates(fields, tgtNames) {
  const SYS = new Set(['Id', 'OwnerId', 'CreatedById', 'LastModifiedById', 'RecordTypeId', 'MasterRecordId']);
  const TEXT = ['string', 'email', 'phone', 'url'];
  const LATER = { date: 'date', datetime: 'date', int: 'number', double: 'number', currency: 'number', percent: 'number' };
  const rank = c => c.why === 'external ID' ? 0 : c.why === 'unique' ? 1 : c.why === 'name' ? 2 : 3;
  return (Array.isArray(fields) ? fields : [])
    .filter(f => f && f.name && !SYS.has(f.name) && !f.calculated && f.type !== 'textarea'
      && (LATER[f.type] ? (f.externalId || f.unique || f.createable !== false) : (f.externalId || f.unique || f.nameField || TEXT.includes(f.type))))
    .map(f => ({ name: f.name, label: f.label || f.name, ext: !!f.externalId, why: f.externalId ? 'external ID' : f.unique ? 'unique' : f.nameField ? 'name' : '', inTgt: !tgtNames || tgtNames.has(f.name), later: LATER[f.type] || '' }))
    .sort((a, b) => rank(a) - rank(b) || (a.later ? 1 : 0) - (b.later ? 1 : 0) || a.label.localeCompare(b.label));
}
// A parent's key with a field the target can be asked by in front (see sftkParentKeyCandidates); null when every
// field of it is a date or a number. PURE.
function sftkParentKeyOrder(fields, cands) {
  const later = n => { const c = (Array.isArray(cands) ? cands : []).find(x => x && x.name === n); return !!(c && c.later); };
  const f = (Array.isArray(fields) ? fields : []).filter(Boolean);
  const i = f.findIndex(n => !later(n));
  return i < 0 ? null : [f[i], ...f.filter((_, j) => j !== i)];
}
// ✏ on a parent row (user 2026-11-07: "matching of parents selection should have all of the features from
// the pic above" / "כולל ההמלצות"): the deployment's Matching kit for a parent outside it — Single field or
// External ID, 💡 Suggestions graded live against both orgs, 🧪 Test this key, Match on source ↔ target. The
// choice lands on every lookup that points at this parent, the deployment is saved, both orgs are read
// again. Since 2026-11-21 a parent may be found by SEVERAL fields (Composite): the engine's lookup bridge, the
// update path, the scan's compare and the parents' check read every field and compare them together.
async function _depParentMatchEdit(p, scan, step) {
  if (!step) return;
  const sess = await getOrgSession(p.sourceOrg);
  if (!sess) return showToast(`Open ${orgLabel(p.sourceOrg)} in a Salesforce tab first — the fields of ${step.refObj} are read from there.`, 'error', 7000);
  const desc = await describe(step.refObj, sess.orgUrl, sess.sid);
  if (!desc || !Array.isArray(desc.fields)) return showToast(`${step.refObj} could not be described in ${orgLabel(p.sourceOrg)}. Reload that org's tab and try again.`, 'error', 7000);
  const tSess = p.targetOrg ? await getOrgSession(p.targetOrg) : null;
  const tDesc = tSess ? await describe(step.refObj, tSess.orgUrl, tSess.sid).catch(() => null) : null;
  const tgtNames = new Set(((tDesc && tDesc.fields) || []).map(f => f.name));
  // text anywhere in the key; a date or a number as its second or third field (2026-12-11, sftkParentKeyCandidates)
  const cands = sftkParentKeyCandidates(desc.fields, tDesc ? tgtNames : null);
  const hasLater = cands.some(c => c.later);
  const cur = sftkDeployParentMatchFields(p.tree, step);
  const curKey = cur.length === 1 ? cur[0].split(' + ') : [];
  let strategy = curKey.length > 1 ? 'composite' : cands.some(f => f.ext && !f.later && f.name === cur[0]) ? 'externalId' : 'field';
  let chosen = curKey.length ? curKey[0] : (cands.find(c => !c.later) || {}).name || 'Name';
  let more = curKey.slice(1, 3);   // the second and third field of a composite key
  const keyNow = () => strategy === 'composite' ? [...new Set([chosen, ...more].filter(Boolean))] : [chosen];
  const sugs = (typeof sftkMatchSuggestionsOfDepth === 'function' ? sftkMatchSuggestionsOfDepth(desc.fields, 1, {}) : [])
    .filter(s => s && Array.isArray(s.fields) && s.fields.length === 1 && cands.some(c => c.name === s.fields[0] && !c.later)).slice(0, 4);
  const clone = { ...p, ephemeral: true };
  const grade = async (field, mini) => {
    const fields = Array.isArray(field) ? field : [field];
    const res = await sftkAnalyzeMatchKey(step.refObj, clone, fields, fields, {}, fields.length > 1 ? 'composite' : 'field', false);
    return _matchAnalysisHtml(res, clone, mini);
  };
  // the first field is the one the target is asked by: text only (a key saved with a date or a number in front stays
  // listed, so it can be seen and changed)
  const optsHtml = () => cands.filter(f => (strategy !== 'externalId' || f.ext) && (!f.later || f.name === chosen))
    .map(f => `<option value="${esc(f.name)}" ${f.name === chosen ? 'selected' : ''}>${esc(f.label)} (${esc(f.name)})${f.why ? ` — ${f.why}` : ''}${f.later ? ` — a ${f.later}` : ''}${f.inTgt ? '' : ` — not in ${esc(orgLabel(p.targetOrg))}`}</option>`).join('');
  const hasExt = cands.some(f => f.ext && !f.later);
  // a composite key needs a second field: with one candidate there is none to add, so Composite is greyed out and the
  // window says why (owner 2026-11-28, OperatingHours with Name alone: "we should say it to the user and make the
  // feature greyed out"). A key that is already composite stays editable.
  const noSecond = sftkParentNoSecondField(cands.length, strategy);
  const noSecondWhy = noSecond ? `Composite needs a second field, and ${cands[0] ? `${cands[0].label} (${cands[0].name})` : 'the one in the list'} is the only field of ${step.refObj} a parent can be matched by.` : '';
  const radio = (v, lbl, dis, title) => `<label class="ds-match-strat" style="display:inline-flex;align-items:center;gap:4px;font-size:12px;${dis ? 'opacity:.55;cursor:not-allowed' : 'cursor:pointer'}" title="${esc(title)}"><input type="radio" name="dsPmStrat" value="${v}" ${strategy === v ? 'checked' : ''} ${dis ? 'disabled' : ''}> ${lbl}</label>`;
  showModal(`
    <div class="ds-modal-header">✏ ${esc(step.refObj)} — how is the parent found in ${esc(orgLabel(p.targetOrg))}?</div>
    <div class="ds-modal-body" style="font-size:12.5px">
      <div style="margin-bottom:8px">A record of ${esc(step.neededBy.map(n => `${n.obj}.${n.field}`).join(', '))} points at a ${esc(step.refObj)} record. In ${esc(orgLabel(p.targetOrg))} that parent is found by the value of this key${cur.length > 1 ? ` — today the lookups disagree: ${esc(cur.join(', '))}` : ''}.</div>
      <div class="ds-match-cfg" style="border:1px solid var(--border,#e2e8f0);border-radius:6px;padding:8px 10px">
        <div class="ds-match-strat-row" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          <span class="ds-rec-display-lbl">Matching:</span>
          ${radio('field', 'Single field', false, 'One field is the identity — classic: Name. Example: Account Name.')}
          ${radio('externalId', 'External ID', !hasExt, hasExt ? 'A dedicated unique field, the strongest key: it survives renames.' : `No external ID field on ${step.refObj} in ${orgLabel(p.sourceOrg)} — add one in Setup to enable`)}
          ${radio('composite', 'Composite', noSecond, noSecond ? noSecondWhy : 'Several fields together are the identity — for a parent no single field tells apart. Example: Last Name + First Name. A parent with one of the fields empty is not found by this key.')}
          <span style="flex:1"></span>
          <button class="ds-btn ds-btn-xs" id="dsPmTest" title="Grade this key against both live orgs: populated% + unique% per org and a cross-org match preview">🧪 Test this key</button>
          <button class="ds-btn ds-btn-xs" id="dsPmSug" title="Keys for ${esc(step.refObj)} — one field, or the most unique combination of up to 3 — measured on the records of both live orgs">💡 Suggestions</button>
        </div>
        ${noSecond ? `<div class="ds-subtext" id="dsPmNoSecond" style="font-size:11.5px;margin-top:6px">${esc(noSecondWhy)}</div>` : ''}
        <div class="ds-rec-display-row" style="margin-top:8px">
          <div class="ds-rec-mf-col"><span class="ds-rec-display-lbl">Match on source:</span><select id="dsDepPmatchSel" class="ds-select ds-select-sm ds-pm-first">${optsHtml()}</select>
            <span id="dsPmMore" class="ds-pm-more"></span></div>
          <span class="ds-rec-mf-arrow">↔</span>
          <div class="ds-rec-mf-col"><span class="ds-rec-display-lbl">Match on target:</span><span id="dsPmTgt" class="ds-subtext" style="font-size:12px"></span></div>
        </div>
        <div id="dsPmOut" style="margin-top:6px"></div>
      </div>
      <div class="ds-subtext" style="font-size:11.5px;margin-top:8px">An external ID or a unique field is exact; a name repeats. A value that matches more than one ${esc(step.refObj)} in ${esc(orgLabel(p.targetOrg))} is never guessed — that lookup is left empty and the run says so.</div>
      ${hasLater ? `<div class="ds-subtext" id="dsPmLaterNote" style="font-size:11.5px;margin-top:4px">A date or a number can be the second or third field of a Composite key, not the first: ${esc(orgLabel(p.targetOrg))} is asked for the parent by the first field, as text. Example: Name first, then Birthdate.</div>` : ''}
    </div>
    <div class="ds-modal-footer"><button class="ds-btn" data-dsaction="closeModal">Cancel</button><button class="ds-btn ds-btn-primary" id="dsDepPmatchGo">Use this key and read both orgs again</button></div>`);
  const sel = eid('dsDepPmatchSel'), out = eid('dsPmOut');
  const tgtLine = () => {
    const t = eid('dsPmTgt'); if (!t) return;
    const key = keyNow(), missing = key.filter(k => { const c = cands.find(x => x.name === k); return c && !c.inTgt; });
    const lead = cands.find(x => x.name === key[0] && x.later);
    t.textContent = lead ? `⚠ ${lead.label} is a ${lead.later}: the parent cannot be asked for by it — pick a text field first${key.length > 1 ? ` and keep ${lead.label} as a later field` : ''}`
      : missing.length ? `⚠ ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not on ${step.refObj} in ${orgLabel(p.targetOrg)} — pick another`
      : key.length > 1 ? `${key.join(' + ')} — the same fields in ${orgLabel(p.targetOrg)}` : `${key[0]} — the same field in ${orgLabel(p.targetOrg)}`;
  };
  // Composite: up to two more fields, each "and <field>"; an empty pick is no field
  const moreHtml = () => strategy !== 'composite' ? '' : [0, 1].map(i => {
    if (i === 1 && !more[0]) return '';
    const taken = new Set([chosen, more[1 - i]].filter(Boolean));
    return `<span class="ds-rec-display-lbl ds-pm-and">and</span><select class="ds-select ds-select-sm" data-pm-more="${i}" aria-label="Field ${i + 2} of the key"><option value="">${i === 0 ? '— pick a second field —' : '— no third field —'}</option>${cands.filter(f => !taken.has(f.name)).map(f => `<option value="${esc(f.name)}" ${f.name === more[i] ? 'selected' : ''}>${esc(f.label)} (${esc(f.name)})${f.later ? ` — a ${f.later}` : ''}${f.inTgt ? '' : ` — not in ${esc(orgLabel(p.targetOrg))}`}</option>`).join('')}</select>`;
  }).join('');
  const paintMore = () => {
    const host = eid('dsPmMore'); if (!host) return;
    host.innerHTML = moreHtml();
    host.querySelectorAll('[data-pm-more]').forEach(m => m.addEventListener('change', () => {
      const i = Number(m.dataset.pmMore);
      more[i] = m.value || '';
      if (i === 0 && !more[0]) more = [];
      more = more.filter(Boolean);
      out.innerHTML = ''; paintMore(); tgtLine();
    }));
  };
  paintMore();
  tgtLine();
  sel?.addEventListener('change', () => { chosen = sel.value; more = more.filter(m => m !== chosen); out.innerHTML = ''; paintMore(); tgtLine(); });
  document.querySelectorAll('input[name="dsPmStrat"]').forEach(r => r.addEventListener('change', () => {
    if (!r.checked) return;
    strategy = r.value;
    if (strategy === 'externalId' && !cands.some(c => c.ext && !c.later && c.name === chosen)) chosen = (cands.find(c => c.ext && !c.later) || {}).name || chosen;
    sel.innerHTML = optsHtml(); out.innerHTML = ''; paintMore(); tgtLine();
  }));
  eid('dsPmTest')?.addEventListener('click', async ev => {
    const b = ev.currentTarget; b.disabled = true; b.textContent = '⏳ testing…';
    try { out.innerHTML = await grade(keyNow(), false); }
    catch (e) { out.innerHTML = `<div class="ds-drift-compare-err">⚠ Key test failed: ${esc((typeof sftkFriendlyError === 'function' ? sftkFriendlyError(e?.message || String(e)).message : String(e)))}</div>`; }
    b.disabled = false; b.textContent = '🧪 Test this key';
  });
  eid('dsPmSug')?.addEventListener('click', ev => {
    const b = ev.currentTarget;
    // Which kind of key? (owner 2026-11-28: "can we ask the user if he wants the most unique combination of 3 fields
    // or just a generic one field match suggestion?"). Both are ranked by the records of both orgs — one read per org.
    b.disabled = false; b.textContent = '💡 Suggestions';
    if (!noSecond && !ev.sftkKind) {
      out.innerHTML = `<div class="ds-pm-ask" style="border-top:1px solid var(--border);padding-top:8px">
        <div style="font-size:11.5px;font-weight:600;margin-bottom:6px">💡 Which kind of key should be suggested?</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="ds-btn ds-btn-xs" data-pm-kind="one" title="The single fields of ${esc(step.refObj)} that name the most records alone, in both orgs">One field</button>
          <button class="ds-btn ds-btn-xs" data-pm-kind="combo" title="Two or three fields that together name more records alone than any one of them — measured on the records of both orgs">The most unique combination — up to 3 fields</button>
        </div>
        <div class="ds-subtext" style="font-size:11.5px;margin-top:6px">Either way the records of ${esc(step.refObj)} are read once from each org (the first 2,000) and every key is measured on them: how many records hold it and how many it names alone.</div></div>`;
      out.querySelectorAll('[data-pm-kind]').forEach(k => k.addEventListener('click', () => _pmSuggest(k.dataset.pmKind)));
      return;
    }
    return _pmSuggest('one');
  });
  // the records both orgs hold, read once per window
  let _pmSample = null;
  const _pmRead = async () => {
    if (_pmSample) return _pmSample;
    const inT = cands.filter(c => c.inTgt);
    const flds = (typeof sftkCandidatesToMeasure === 'function') ? sftkCandidatesToMeasure(inT, 30, 8) : inT.slice(0, 30);   // room for a date or a number: they sort after every text field
    const read = s => sftkMatchSampleRead(step.refObj, s, flds.map(f => f.name));
    const src = await read(sess);
    let tgt = [], tgtErr = null;
    if (!tSess) tgtErr = `org not open — open ${orgLabel(p.targetOrg)} in a Chrome tab`;
    else try { tgt = await read(tSess); } catch (e) { tgtErr = (typeof sftkFriendlyError === 'function' ? sftkFriendlyError(e?.message || String(e)).message : String(e?.message || e)); }
    return (_pmSample = { flds, src, tgt, tgtErr });
  };
  const _pmLabel = n => { const c = cands.find(x => x.name === n); return c ? c.label : n; };
  const _pmUse = picked => {
    const fields = sftkParentKeyOrder(picked, cands) || picked;   // a text field in front: the one the target is asked by
    chosen = fields[0]; more = fields.slice(1, 3);
    const c = cands.find(x => x.name === chosen);
    strategy = fields.length > 1 ? 'composite' : (strategy === 'externalId' && c && c.ext) ? 'externalId' : 'field';
    const r = document.querySelector(`input[name="dsPmStrat"][value="${strategy}"]`); if (r) r.checked = true;
    sel.innerHTML = optsHtml(); paintMore(); tgtLine();
  };
  const _pmSuggest = async kind => {
    const b = eid('dsPmSug'); if (!b) return;
    b.disabled = true; b.textContent = '⏳ reading both orgs…';
    const done = () => { b.disabled = false; b.textContent = '💡 Suggestions'; };
    // a one-field suggestion under a composite key goes back to Single field (owner 2026-11-28: "i think we sohuld go single field here")
    if (kind === 'one' && strategy === 'composite') { strategy = 'field'; more = []; const r = document.querySelector('input[name="dsPmStrat"][value="field"]'); if (r) r.checked = true; sel.innerHTML = optsHtml(); paintMore(); tgtLine(); }
    out.innerHTML = `<div class="ds-subtext" style="font-size:11.5px">Reading ${esc(step.refObj)} in both orgs and measuring every key…</div>`;
    let ranked = null, sample = null;
    try { sample = await _pmRead(); ranked = sftkRankMatchKeys(sample.src, sample.tgt, sample.flds.map(f => ({ name: f.name, kind: f.why, later: !!f.later })), { depth: kind === 'combo' ? 3 : 1 }); } catch (_) { ranked = null; }
    if (ranked && ranked.singles.length) {
      const capped = sample.src.length >= 2000 || sample.tgt.length >= 2000;
      const best = ranked.singles[0];
      const list = kind === 'combo' ? ranked.combos.slice(0, 4) : ranked.singles.slice(0, 4);
      const row = (k, i) => {
        const src = { ...k.src, sampled: sample.src.length >= 2000 }, tgt = sample.tgtErr ? null : { ...k.tgt, sampled: sample.tgt.length >= 2000 };
        const g = _matchAnalysisHtml({ src, tgt, srcErr: null, tgtErr: sample.tgtErr, cross: tgt ? k.cross : null }, clone, true);
        const why = k.fields.length > 1 ? `names more records alone than ${_pmLabel(best.fields[0])} does (${best.score}/100)` : ((cands.find(c => c.name === k.fields[0]) || {}).why || '');
        return `<div class="ds-pm-sug" style="display:flex;gap:8px;align-items:flex-start;border-top:1px solid var(--border);padding:6px 0">
          <div style="flex:1">${i === 0 ? '<span title="The highest score of this list">★</span> ' : ''}<b>${esc(k.fields.map(_pmLabel).join(' + '))}</b> <span class="ds-subtext">${esc(why)}</span>${g}</div>
          <button class="ds-btn ds-btn-xs" data-pm-usekey="${esc(k.fields.join(','))}">Use</button></div>`;
      };
      const none = kind === 'combo' && !list.length;
      out.innerHTML = `<div style="font-size:11.5px;font-weight:600;margin-bottom:2px">💡 ${kind === 'combo' ? 'The most unique combinations' : 'One-field keys'} — measured on the records of both orgs${capped ? ' (the first 2,000 of each)' : ''}</div>
        ${none ? `<div class="ds-subtext" style="font-size:11.5px;margin:4px 0">No combination names more records alone than ${esc(_pmLabel(best.fields[0]))} does on its own (${best.score}/100). The one-field keys:</div>` : ''}
        ${(none ? ranked.singles.slice(0, 4) : list).map(row).join('')}
        ${ranked.apart.length ? `<div class="ds-subtext" style="font-size:11.5px;border-top:1px solid var(--border);padding-top:6px">Left out: ${esc(ranked.apart.slice(0, 3).map(_pmLabel).join(', '))}${ranked.apart.length > 3 ? ` and ${ranked.apart.length - 3} more` : ''} — unique in each org, but no value of ${ranked.apart.length === 1 ? 'it' : 'them'} is in both orgs, so no parent would be found by ${ranked.apart.length === 1 ? 'it' : 'them'}.</div>` : ''}`;
      out.querySelectorAll('[data-pm-usekey]').forEach(u => u.addEventListener('click', () => { _pmUse(u.dataset.pmUsekey.split(',')); u.textContent = '✓ chosen'; }));
      return done();
    }
    // the records could not be read or hold nothing to measure: the list built from the fields themselves
    if (!sugs.length) { out.innerHTML = '<div class="ds-subtext">No single-field key stands out on this object — Name stays the default.</div>'; b.disabled = false; b.textContent = '💡 Suggestions'; return; }
    out.innerHTML = `<div class="ds-subtext" style="font-size:11.5px">Grading ${sugs.length} keys against both orgs…</div>`;
    const rows = [];
    for (const s of sugs) {
      let g = '';
      try { g = await grade(s.fields[0], true); } catch (e) { g = `<span class="ds-subtext">could not be graded: ${esc(String(e?.message || e)).slice(0, 120)}</span>`; }
      rows.push(`<div class="ds-pm-sug" style="display:flex;gap:8px;align-items:flex-start;border-top:1px solid var(--border);padding:6px 0">
        <div style="flex:1"><b>${esc(s.label || s.fields[0])}</b> <span class="ds-subtext">${esc(s.why || '')}</span>${g}</div>
        <button class="ds-btn ds-btn-xs" data-pm-use="${esc(s.fields[0])}">Use</button></div>`);
    }
    out.innerHTML = `<div style="font-size:11.5px;font-weight:600;margin-bottom:2px">💡 Suggestions — graded on the live data of both orgs</div>${rows.join('')}`;
    out.querySelectorAll('[data-pm-use]').forEach(u => u.addEventListener('click', () => {
      chosen = u.dataset.pmUse;
      const c = cands.find(x => x.name === chosen);
      // a suggestion is ONE field: it replaces whatever key was being built
      if (strategy !== 'field' && !(strategy === 'externalId' && c && c.ext)) { strategy = 'field'; const r = document.querySelector('input[name="dsPmStrat"][value="field"]'); if (r) r.checked = true; }
      more = [];
      sel.innerHTML = optsHtml(); paintMore(); tgtLine();
      u.textContent = '✓ chosen';
    }));
    b.disabled = false; b.textContent = '💡 Suggestions';
  };
  eid('dsDepPmatchGo')?.addEventListener('click', async () => {
    const key = keyNow();
    if (!key[0]) return;
    if (strategy === 'composite' && key.length < 2) return showToast('A composite key needs a second field — pick one, or choose Single field.', 'error', 6000);
    const lead = cands.find(x => x.name === key[0] && x.later);
    if (lead) return showToast(`${lead.label} is a ${lead.later}: ${orgLabel(p.targetOrg)} cannot be asked for the parent by it. Pick a text field as the first field${key.length > 1 ? ` — ${lead.label} can stay as a later one` : ', or choose Composite and add it after a text field'}.`, 'error', 8000);
    const off = key.find(k => { const c = cands.find(x => x.name === k); return c && !c.inTgt; });
    if (off) return showToast(`${off} is not on ${step.refObj} in ${orgLabel(p.targetOrg)} — the parent could not be found by it there. Pick another field.`, 'error', 7000);
    const field = key.length > 1 ? key.join(' + ') : key[0];
    const n = sftkDeploySetParentMatchField(p.tree, step, key.length > 1 ? key : key[0]);
    closeModal();
    if (!n) return showToast(`${step.refObj} is already matched by ${field}.`, 'info', 4000);
    if (!p.ephemeral) { const saved = _profiles.find(x => x.id === p.id); if (saved && saved !== p) saved.tree = p.tree; await storageSaveProfiles(); }
    // the objects that look this parent up are read again, with their children; the parents' alignment check follows the scan
    const from = sftkDeployObjects(p.tree).filter(o => step.neededBy.some(nb => nb.obj === o.obj)).map(o => o.pathKey);
    showToast(`${step.refObj} is matched by ${field} on ${n} lookup${n === 1 ? '' : 's'} — reading ${step.neededBy.map(nb => nb.obj).join(', ')} again…`, 'success', 5000);
    await _depRescan(p, { from: from.length ? from : undefined });
  });
}

// 🎭 PII suggestions on the Deploy page (user 2026-11-07, "its kinda hard": "suggest the policy for ALL inserted
// records with a good example per field, show which record the example comes from … offer the suggestion in mass or
// for one record from its editor"): the builder's suggestion window, fed the records this deployment inserts (or the
// one record), its examples named by record; the rules land on this deployment, which is saved.
async function _depPiiSuggest(p, recordsByObj, scope, more) {
  if (!p || typeof bldOpenPiiSuggestModal !== 'function') return;
  if (p.ephemeral) return showToast('Save this deployment first — the PII policy is part of it.', 'info', 5000);
  if (window._sftkRunActive) return showToast('A run is in progress — change what is blended when it has finished.', 'info', 5000);   // QA 2026-11-21: both PII buttons come through here
  if (typeof attachMeta === 'function') attachMeta(p.tree);
  const before = JSON.stringify(p.piiPolicy || {});
  const prevEditing = _editingProfile;
  _editingProfile = p;
  try { await bldOpenPiiSuggestModal({ recordsByObj, scope, saved: true, ...(more || {}) }); } catch (e) { _editingProfile = prevEditing; return showToast(`The suggestions could not open: ${e?.message || e}. Press it again; if it stays, reload this page.`, 'error', 6000); }
  await new Promise(res => { const t = setInterval(() => { const ov = eid('dsModal'); if (!ov || ov.style.display === 'none' || !document.querySelector('#dsModalBox #dsPiiSugApply')) { clearInterval(t); res(); } }, 400); });
  _editingProfile = prevEditing;
  if (JSON.stringify(p.piiPolicy || {}) === before) return;
  const idx = _profiles.findIndex(x => x.id === p.id);
  if (idx >= 0 && _profiles[idx] !== p) _profiles[idx] = p;
  await storageSaveProfiles();
  if (_currentView === 'deploy') renderDeploy();
}
window._depPiiSuggest = _depPiiSuggest;

// Why the last read of the two orgs did not finish, on the card that offers the read (studio-scan.js remembers it).
function _depPaintReadFail(p) {
  const el = eid('dsDepReadFail');
  if (!el || !p) return;
  const f = (window._sftkScanFailed || {})[p.id];
  el.hidden = !f;
  el.innerHTML = f ? `⚠ <b>The last read did not finish.</b> ${esc(f.words)}` : '';
}
window._depPaintReadFail = _depPaintReadFail;

// "matched by …" on a card of This deployment (user 2026-11-07: "here we should also allow to change matching for
// child's" / "matching by field"): the object's own Matching kit — the Pick Records window of the builder, the same
// Single field / Composite / External ID, Test this key and Suggestions — opened right here. When the key changed,
// the deployment is saved and both orgs are read again.
async function _depOpenMatching(p, pathKey) {
  if (!p || p.ephemeral) return showToast('Save this deployment first — the key is part of it.', 'info', 5000);
  if (typeof openRecordPickerModal !== 'function' || typeof getNodeByPath !== 'function') return;
  const node = getNodeByPath(p.tree, pathKey);
  if (!node) return;
  const sig = () => JSON.stringify({ m: node.matching || null, f: node.matchField || null, t: node.matchFieldTgt || null, u: node.upsert || null });
  const before = sig();
  // the builder's window reads node._meta (the builder attaches it when a profile opens; a saved tree has none)
  if (typeof attachMeta === 'function') attachMeta(p.tree);
  const prevEditing = _editingProfile;
  _editingProfile = p;
  try { await openRecordPickerModal(pathKey); } catch (e) { _editingProfile = prevEditing; return showToast(`The Matching window could not open: ${e?.message || e}. Press it again; if it stays, reload this page.`, 'error', 6000); }
  // the window is the builder's own: wait for it to close, then put the builder's profile back
  // closeModal only hides the overlay (the window's DOM stays): closed = the overlay hidden, or another window in the box
  await new Promise(res => { const t = setInterval(() => { const ov = eid('dsModal'); if (!ov || ov.style.display === 'none' || !document.querySelector('#dsModalBox #dsRecSave')) { clearInterval(t); res(); } }, 400); });
  _editingProfile = prevEditing;
  // the builder's Save stores a COPY of the deployment (commitEditingProfile); this page keeps working on p —
  // put p back in the list so the scan, the cards and the saved deployment are one object again (live 2026-11-08:
  // the copy was re-read while the page painted p, and the card kept saying the old key)
  const idx = _profiles.findIndex(x => x.id === p.id);
  if (idx >= 0 && _profiles[idx] !== p) { p.updatedAt = _profiles[idx].updatedAt || p.updatedAt; _profiles[idx] = p; }
  if (sig() === before) { if (idx >= 0) await storageSaveProfiles(); return; }
  await storageSaveProfiles();
  showToast(`${node.objectType || node.childSObject || 'The object'} is matched by ${(node.matching && node.matching.fields || [node.matchField || 'Name']).join(' + ')} now — reading it and its children again…`, 'success', 5000);
  await _depRescan(p, { from: [pathKey] });
}

// ⚠ Needs a decision — the tab explains itself and makes each group DECIDABLE
// (user 2026-10-01: "what these means? insert as new, pair, etc."; 2026-10-03:
// "we need to make the ambigious page more understandble"). The scan says which
// compared field tells the copies apart (row.tell, scan.ambiguousCand) and
// suggests the pairs one field proves (row.suggest); the page groups by name
// and asks ONE question per record.
//
// 2026-10-05 (user, on this tab): "i would like to be able to also fix them one
// by one. also the options … are not clear. i think the user should select
// which record to keep and which of the dupes to delete. no?"
//   • one by one — every group has its own 📌 Apply this one: the decision is
//     remembered at once (match memory) and both orgs are read again ONCE,
//     when the user asks, not after every group;
//   • the options — each answer is a sentence that carries the values of the
//     record it means ("Same record as #2 (Phone: 555-9 · Paris)"), listed in
//     the open, not behind a dropdown of "#1 / #2";
//   • duplicates — this tab decides which record IS which; it never deletes.
//     The copy that is left over is then listed under 🔵 Only in the target,
//     where deleting it is already offered. The intro says so.
// 2026-11-22 (owner, on the Needs-a-decision tab: "here we show the org names. but we dont say who is the source and
// who is the target which is an important info"): two org names can differ by a few characters in the middle, so
// wherever this tab names an org it says which side it is. Three forms of one thing: the chip for HTML, the escaped
// words for an attribute, the raw words for text that is escaped later (an <option>).
// Each function below carries its own `role` — they are loaded one by one by the tests.
function _depAmbIntro(p, isRoot, s) {
  const role = (org, side) => `<span class="ds-role ds-role-${side}">${side === 'src' ? 'source' : 'target'}</span> ${esc(orgLabel(org))}`;
  const srcL = role(p.sourceOrg, 'src'), tgtL = role(p.targetOrg, 'tgt');
  const adv = (s && s.ambiguousAdvice && s.ambiguousAdvice[0]) || null;
  const nSug = ((s && s.ambiguous) || []).filter(r => r && r.suggest).length;
  if (!isRoot) return `<div class="ds-dep-note ds-dep-amb-intro">
    <div>For a child object the choice cannot be made by hand: give it a second match field (✏ Edit → Records → Matching) so its records can be told apart by more than the name, then scan again.</div>
  </div>`;
  // 2026-10-27 (user: "too much info. we need to make it more readable"): one line of why, one line
  // per way out, and what follows a merge or an answer under a fold.
  return `<div class="ds-dep-note ds-dep-amb-intro">
    <div class="ds-amb-intro-head"><b>Why these records are here.</b> Two or more records share a name, so the scan cannot tell which record in ${srcL} is which in ${tgtL}. Nothing here is deployed until it is settled.</div>
    <ul class="ds-amb-intro-ways">
      <li>🔀 <b>Copies of the same record? Merge them.</b> Each side that holds more than one copy has a Merge button.</li>
      <li>📌 <b>Different records that share a name? Say which is which.</b> Decide one name at a time with <b>📌 Apply this one</b>, then read both orgs again with the button above.</li>
      ${adv && nSug ? `<li>💡 <b>${nSug.toLocaleString('en-US')} are already filled in.</b> One copy on each side has the same <b>${esc(adv.field)}</b> — check them, then apply.</li>` : ''}
    </ul>
    <details class="ds-amb-intro-more"><summary>What happens after a merge or an answer</summary>
      <div><b>A merge</b> reads the copies live from that org; you choose the record that stays and, for every field that differs, the value it keeps. A merge deletes the copies it merges, after its own confirmation. Both orgs are read again, and the pair is listed under 🟢 Synced when its values are equal, under 🟡 Changed when they still differ.</div>
      <div><b>Nothing on this tab deletes by itself.</b> An answer only pairs records; after the re-read the copy that is left over is listed under 🔵 Only in ${tgtL}, where you can tick it for deletion.</div>
      ${adv ? `<div>To never be asked about ${esc(adv.field)} again, add it to how records are recognised (✏ Edit → Records → Matching).</div>` : ''}
    </details>
  </div>`;
}

// The groups: one block per shared name — the target records it could be
// (numbered, with the values that tell them apart), then each source record
// with ONE question, its answers written out. pickOf(r) = the answer on
// screen; memOf(r) = the answer already remembered ('' when none).
const SFTK_AMB_RADIO_MAX = 6;   // more candidates than this: a dropdown, same sentences
function _depAmbGroupsHtml(p, rows, s, pickOf, keyOf, memOf) {
  const role = (org, side) => `<span class="ds-role ds-role-${side}">${side === 'src' ? 'source' : 'target'}</span> ${esc(orgLabel(org))}`;
  const srcL = role(p.sourceOrg, 'src'), tgtL = role(p.targetOrg, 'tgt');
  const srcT = esc('source ' + orgLabel(p.sourceOrg)), tgtT = esc('target ' + orgLabel(p.targetOrg));
  const candTell = (s && s.ambiguousCand) || {};
  const url = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
  const tellText = tell => (tell || []).filter(x => x && x[1] !== '').map(x => `${x[0]}: ${x[1]}`).join(' · ');
  const chips = tell => { const t = (tell || []).filter(x => x && x[1] !== ''); return t.length ? t.map(x => `<span class="ds-amb-chip" title="${esc(x[0])}">${esc(x[0])}: <b>${esc(x[1])}</b></span>`).join('') : '<span class="ds-dep-muted">no compared field differs between the copies — they look like the same record; open them to be sure</span>'; };
  const letter = i => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26)) : '');
  const groups = new Map();
  for (const r of rows) { const k = keyOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  let html = '';
  for (const [k, rs] of groups) {
    const cands = rs[0].candidates || [];
    const nSrc = Math.max(rs.length, (rs[0].twins || []).length + 1);
    const pending = rs.some(r => pickOf(r) !== memOf(r));
    const kept = rs.some(r => memOf(r));
    // the copies on a side that agree on every compared field look like one record (user 2026-10-21:
    // "present dupes in both source and targets and offer to merge them")
    const noTell = tell => !(tell || []).some(x => x && x[1] !== '');
    const sameTgt = cands.length > 1 && cands.every(t => noTell(candTell[t]));
    const sameSrc = nSrc > 1 && rs.every(r => noTell(r.tell));
    const mergeTitle = 'Merge these records into one: you choose which one stays and which values it keeps; the others are merged into it and deleted.';
    // 2026-10-27 (user: "show the dupes in both orgs and offer to merge them … intuitive"): the two
    // orgs side by side, each with its copies and its own merge button; the question is a matrix below.
    const oneRec = '<span class="ds-dep-muted">one record — nothing to merge here</span>';
    const sameNote = '<span class="ds-dep-muted">they agree on every compared field — they look like the same record</span>';
    const srcMerge = nSrc > 1 ? `<button class="ds-btn ds-btn-xs ds-amb-merge" data-dep-amb-merge="src" data-dep-amb-key="${esc(k)}" title="${mergeTitle}">🔀 Merge the ${nSrc} copies in ${srcL}</button>${sameSrc ? sameNote : ''}` : oneRec;
    const tgtMerge = cands.length > 1 ? `<button class="ds-btn ds-btn-xs ds-amb-merge" data-dep-amb-merge="tgt" data-dep-amb-key="${esc(k)}" title="${mergeTitle}">🔀 Merge the ${cands.length} copies in ${tgtL}</button>${sameTgt ? sameNote : ''}` : oneRec;
    const bothMerge = nSrc > 1 && cands.length > 1 ? `<div class="ds-amb-both"><button class="ds-btn ds-btn-xs ds-amb-merge" data-dep-amb-merge="both" data-dep-amb-key="${esc(k)}" title="First the ${srcT} copies, then the ${tgtT} copies — each with its own picker and confirmation; both orgs are read again once at the end.">🔀 Merge both sides</button></div>` : '';
    const srcCol = `<div class="ds-amb-col ds-amb-col-src"><div class="ds-amb-collbl"><b>${srcL}</b> <span class="ds-dep-muted">${nSrc} record${nSrc === 1 ? '' : 's'} of this name</span></div>
        ${rs.map((r, ri) => `<div class="ds-amb-rec"><span class="ds-amb-letter">${letter(ri)}</span>${chips(r.tell)}<a class="ds-dep-open" href="${url(p.sourceOrg, r.sourceId)}" target="_blank" rel="noopener" title="Open this record in the ${srcT}">open ↗</a></div>`).join('')}
        <div class="ds-amb-colfoot">${srcMerge}</div></div>`;
    const tgtCol = `<div class="ds-amb-col ds-amb-col-tgt"><div class="ds-amb-collbl"><b>${tgtL}</b> <span class="ds-dep-muted">${cands.length} record${cands.length === 1 ? '' : 's'} of this name</span></div>
        ${cands.map((t, i) => `<div class="ds-amb-rec"><span class="ds-amb-n">#${i + 1}</span>${chips(candTell[t])}<a class="ds-dep-open" href="${url(p.targetOrg, t)}" target="_blank" rel="noopener" title="Open this record in the ${tgtT}">open ↗</a></div>`).join('') || '<div class="ds-amb-rec ds-dep-muted">no record of this name</div>'}
        <div class="ds-amb-colfoot">${tgtMerge}</div></div>`;
    // every answer as one plain sentence (user 2026-10-27 on the grid: "i dont understand this part at all" —
    // one line per source copy: the copy, then what it IS in the target, chosen from sentences)
    const answers = r => [
      ...cands.map((t, i) => ({ v: t, text: `the same record as #${i + 1} in the target ${orgLabel(p.targetOrg)}${tellText(candTell[t]) ? ` (${tellText(candTell[t])})` : ''}${r.suggest === t ? ` — suggested: same ${r.suggestBy || 'value'}` : ''}` })),
      { v: '__new__', text: `a new record — not in the target ${orgLabel(p.targetOrg)} yet, create it there` },
      { v: '', text: 'not decided yet — it stays out of the deployment' },
    ];
    const question = `For each copy in ${srcL}, say what it is in ${tgtL}:`;
    const matrix = `<div class="ds-amb-mx-q">${question}</div>${rs.map((r, ri) => { const pick = pickOf(r); const ans = answers(r); return `<div class="ds-amb-src${pick ? ' ds-amb-src-on' : ''}"><span class="ds-amb-letter">${letter(ri)}</span>${chips(r.tell)}<span class="ds-amb-is">is</span>
          <select class="ds-select ds-select-sm ds-amb-sel" data-dep-amb-sel="${esc(r.sourceId)}" aria-label="What this copy from the ${srcT} is in the ${tgtT}">
            ${[ans[ans.length - 1], ...ans.slice(0, -1)].map(a => `<option value="${esc(a.v)}" ${pick === a.v ? 'selected' : ''}>${esc(a.text)}</option>`).join('')}
          </select>${r.suggest ? '<span class="ds-amb-mx-sug" title="One compared field has the same value in both — a suggestion, not a decision">💡 suggested</span>' : ''}</div>`; }).join('')}`;
    html += `<div class="ds-amb-group">
      <div class="ds-amb-ghd"><b>${esc(k)}</b><span class="ds-dep-muted">${nSrc} in ${srcL} · ${cands.length} in ${tgtL}</span><span class="ds-dep-sp"></span>
        ${kept && !pending ? '<span class="ds-amb-done">✓ remembered — takes effect when both orgs are read again</span>' : ''}
        <button class="ds-btn ds-btn-xs" data-dep-amb-one="${esc(k)}" ${pending ? '' : 'disabled'} title="Remember the answers of this name now. Both orgs are read again later, once.">📌 Apply this one</button></div>
      <div class="ds-amb-cols">${srcCol}${tgtCol}</div>${bothMerge}
      ${nSrc > 1 || cands.length > 1
        ? `<details class="ds-amb-match ds-amb-match-fold"${pending && rs.some(r => pickOf(r)) ? ' open' : ''}><summary>Not copies but different records that share a name? <span class="ds-dep-muted">Say which record in ${tgtL} each record in ${srcL} is — or merge above and skip this.</span></summary>${matrix}</details>`
        : `<div class="ds-amb-match">${matrix}</div>`}
    </div>`;
  }
  return html;
}

// PURE. Names that only ONE org holds, more than once (owner 2026-11-20: "why we dont see this in needs a decision?
// shouldn't they be merged?"). They are not a question — there is no record on the other side to choose between —
// so the scan files every copy under 🔴 Missing (a run creates each) or 🔵 Only in the target. Here they are read
// back out of those two lists, grouped by name, so the tab can show them and offer the merge.
// → [{ name, side: 'src' | 'tgt', ids }] — source names first, each in the order the scan listed it
// A group also carries `paired` (a count, only when it is not 0): records of the same name the scan already paired
// — an answer remembered for one copy takes that copy and its target record out of key matching, so the copies left
// over look one-sided while the other org does hold the record (QA 1.1 regression #8).
// ── Duplicate records, one board for the whole deployment (owner 2026-12-02: "about duplicate records, please make
// sure we see them grouped by object, and we must say if they are at the source or the target. we should always
// offer to first handle dupes merge on the source and target grouped by object. because a deployment can hold
// multiple objects"). Before: the root object's names sat in a note under "Worth reading before you deploy" (5 of
// them), each child object in a card of its own further down, the side said per row, the merge two clicks away.
//
// PURE. Every object of the deployment whose scan found a name held by more than one record, with the names split
// by the org that holds the copies. A name both orgs hold more than once is in both lists.
//   scan: the root scan ({ dupKeys, children: { pathKey: childScan } }); objects: sftkDeployObjects(tree)
//   → [{ pathKey, obj, src: [{ key, ids, n }], tgt: [...], names, unlisted, stale }]
//   unlisted = names the scan counted and keeps no copies of (it keeps 100 names an object); stale = a scan stored
//   by an earlier build, which kept five examples only.
function sftkDepDupBoard(scan, objects) {
  const out = [];
  for (const o of (objects || [])) {
    const s = !o.pathKey ? scan : (scan && scan.children && scan.children[o.pathKey]);
    const d = s && s.dupKeys;
    if (!d || !d.rows) continue;
    const stale = !Array.isArray(d.groups);
    const groups = stale ? (d.examples || []).map(e => ({ key: e.key, src: e.src || [], nSrc: (e.src || []).length, tgt: e.tgt || [], nTgt: (e.tgt || []).length })) : d.groups;
    const side = (idsOf, nOf) => groups.filter(g => Math.max(Number(g[nOf]) || 0, (g[idsOf] || []).length) > 1)
      .map(g => ({ key: g.key, ids: (g[idsOf] || []).slice(), n: Math.max(Number(g[nOf]) || 0, (g[idsOf] || []).length) }));
    const src = side('src', 'nSrc'), tgt = side('tgt', 'nTgt');
    if (!src.length && !tgt.length) continue;
    const names = Math.max((d.keys || []).length, groups.length);
    out.push({ pathKey: o.pathKey || '', obj: o.obj, src, tgt, names, unlisted: Math.max(0, names - groups.length), stale });
  }
  return out;
}
// The board as a card. fixHtml(pathKey) → the "other ways" list of that object ('' for none).
function _depDupBoardHtml(p, board, fixHtml) {
  if (!board || !board.length) return '';
  const f = n => Number(n).toLocaleString('en-US');
  const lbl = k => (typeof sftkMatchKeyLabel === 'function' ? sftkMatchKeyLabel(k) : String(k == null ? '' : k));
  const orgOf = side => (side === 'src' ? p.sourceOrg : p.targetOrg);
  const role = side => `<span class="ds-role ds-role-${side}">${side === 'src' ? 'source' : 'target'}</span>`;
  const link = (side, id, i) => `<a href="${esc(String(orgOf(side) || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view" target="_blank" rel="noopener" class="ds-lkpo-vallink" title="${esc(id)}">copy ${i + 1}</a>`;
  const sideHtml = (b, side) => {
    const list = b[side];
    if (!list.length) return `<div class="ds-dupb-side ds-dupb-none">${role(side)} <b>${esc(orgLabel(orgOf(side)))}</b> <span class="ds-dep-muted">— no ${esc(b.obj)} name is held more than once here.</span></div>`;
    const recs = list.reduce((t, g) => t + g.n, 0), where = side === 'src' ? 'source' : 'target';
    return `<div class="ds-dupb-side">
        <div class="ds-dupb-sidehd">${role(side)} <b>${esc(orgLabel(orgOf(side)))}</b> <span class="ds-dep-muted">— ${f(list.length)} name${list.length === 1 ? '' : 's'}, ${f(recs)} records</span>
          ${list.length > 1 ? `<span class="ds-dep-sp"></span><button class="ds-btn ds-btn-xs ds-amb-merge" data-dupb-mergeall="${side}" data-dupb-path="${esc(b.pathKey)}" title="One name after the other: for each you choose the record that stays and the values it keeps, and confirm. Cancel stops the walk. Both orgs are read again at the end.">🔀 Merge all ${f(list.length)} names in the ${where}</button>` : ''}
        </div>
        <table class="ds-dupt ds-dupb-t">
          <thead><tr><th scope="col">Name</th><th scope="col">Copies in the ${where}</th><th scope="col"><span class="ds-sr-only">Merge</span></th></tr></thead>
          <tbody>${list.map((g, i) => `<tr>
            <th scope="row" class="ds-dupt-name" title="${esc(lbl(g.key))}">${esc(lbl(g.key))}</th>
            <td><b>${f(g.n)}</b> · ${g.ids.map((id, k) => link(side, id, k)).join(' · ')}${g.n > g.ids.length ? ` <span class="ds-dep-muted">· ${f(g.n - g.ids.length)} more not listed — a scan keeps ${f(g.ids.length)} of a name; merge these and read both orgs again</span>` : ''}</td>
            <td class="ds-dupt-act">${g.ids.length > 1 ? `<button class="ds-btn ds-btn-xs ds-amb-merge" data-dupb-merge="${side}" data-dupb-path="${esc(b.pathKey)}" data-dupb-i="${i}" title="You choose the record that stays and the values it keeps; the other ${g.ids.length === 2 ? 'copy is' : 'copies are'} merged into it in ${esc(orgLabel(orgOf(side)))}. A restore point is taken first.">🔀 Merge the ${f(g.ids.length)}</button>` : ''}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>`;
  };
  const total = board.reduce((t, b) => t + b.names, 0);
  // closed until it is opened: its head says that duplicates were found and how many (owner 2026-12-03, on the open
  // board: "dont open this one ... just write duplicate records found with a summary of how much. when the user
  // clicks it he will see the dropdown of the records")
  const recs = board.reduce((t, b) => t + [...b.src, ...b.tgt].reduce((u, g) => u + (Number(g.n) || 0), 0), 0);
  return `<details${_depFoldOpen('dups', false)} class="ds-rec-card ds-rec-card-warn ds-dep-fold ds-dupb" data-fold="dups" id="dsDepDupBoard">
      <summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">⚠</span><span class="ds-rec-card-title">Duplicate records found</span><span class="ds-rec-card-hint ds-dupb-sum">${f(total)} name${total === 1 ? '' : 's'} held more than once, ${f(recs)} records, in ${board.map(b => esc(b.obj)).join(', ')} — open to see them and merge</span><span class="ds-dep-chev"></span></summary>
      <div class="ds-rec-card-line">More than one record carries the same name. Merge the copies <b>before you deploy</b>, in the source and in the target, one object at a time: a deployment over duplicates writes every source copy as a record of its own, and where both orgs hold a name more than once the scan cannot tell which copy is which.</div>
      ${board.map(b => {
        const fix = fixHtml ? fixHtml(b.pathKey) : '';
        return `<section class="ds-dupb-obj" data-dupb-obj="${esc(b.pathKey)}">
          <h4 class="ds-dupb-objhd">${esc(b.obj)} <span class="ds-dep-muted">— ${f(b.src.length)} name${b.src.length === 1 ? '' : 's'} in the source, ${f(b.tgt.length)} in the target</span></h4>
          ${sideHtml(b, 'src')}${sideHtml(b, 'tgt')}
          ${b.unlisted ? `<div class="ds-rec-dup-note">${f(b.unlisted)} more ${esc(b.obj)} name${b.unlisted === 1 ? ' is' : 's are'} held more than once and not listed — a scan keeps 100 names an object. Merge the ones above, then 🔄 Refresh state: the next ones are listed.</div>` : ''}
          ${b.stale ? '<div class="ds-rec-dup-note">This scan was stored by an earlier version and kept a few names only. 🔄 Refresh state lists every name.</div>' : ''}
          ${fix ? `<details class="ds-rec-dup-more ds-dupb-other"><summary>Not the same record? Other ways to tell ${esc(b.obj)} records apart</summary>${fix}</details>` : ''}
        </section>`;
      }).join('')}
    </details>`;
}
// 🔀 one name, or every name of one object on one side — the walk of the Needs a decision tab
function _depDupBoardWire(p, board) {
  const find = (path, side) => { const b = (board || []).find(x => x.pathKey === (path || '')); return b ? { b, list: b[side] || [] } : null; };
  const lbl = k => (typeof sftkMatchKeyLabel === 'function' ? sftkMatchKeyLabel(k) : String(k == null ? '' : k));
  const opt = b => (b.pathKey ? { obj: b.obj } : {});
  document.querySelectorAll('[data-dupb-merge]').forEach(btn => btn.addEventListener('click', () => {
    const hit = find(btn.dataset.dupbPath, btn.dataset.dupbMerge); const g = hit && hit.list[Number(btn.dataset.dupbI)];
    if (g) _depMergeCopies(p, btn.dataset.dupbMerge, lbl(g.key), g.ids, opt(hit.b));   // its own picker and confirmation; both orgs are read again after it
  }));
  document.querySelectorAll('[data-dupb-mergeall]').forEach(btn => btn.addEventListener('click', async () => {
    const side = btn.dataset.dupbMergeall, hit = find(btn.dataset.dupbPath, side);
    const plan = hit ? hit.list.filter(g => g.ids.length > 1) : [];
    if (!plan.length) return;
    let done = 0, failed = 0, i = 0;
    for (const g of plan) {
      i++;
      const r = await _depMergeCopies(p, side, lbl(g.key), g.ids, { ...opt(hit.b), rescan: false, walk: `${i} of ${plan.length}` });
      if (r === null) { showToast(`Merge all stopped at ${i} of ${plan.length}${done ? ` — ${done} merged` : ''}.`, 'info', 6000); break; }
      if (r) done++; else failed++;
    }
    if (done || failed) { showToast(`Merge all: ${done} merged${failed ? `, ${failed} failed (they stay listed: merge those one by one to see why)` : ''} — reading both orgs again…`, failed ? 'warning' : 'success', 6000); await _depRescan(p); }
  }));
}

function sftkDepOneSidedDups(scan, keyOf) {
  const out = [];
  const pairedIds = new Map();
  for (const bucket of ['changed', 'identical', 'linkMismatch']) for (const r of ((scan && scan[bucket]) || [])) {
    if (!r || !r.sourceId || !r.targetId) continue;
    const k = keyOf(r); if (!pairedIds.has(k)) pairedIds.set(k, new Set());
    pairedIds.get(k).add(r.sourceId);
  }
  const collect = (rows, side, idOf) => {
    const groups = new Map();
    for (const r of (rows || [])) {
      const id = idOf(r); if (!id || r.forcedNew) continue;
      const k = keyOf(r); if (!groups.has(k)) groups.set(k, []);
      if (!groups.get(k).includes(id)) groups.get(k).push(id);
    }
    for (const [name, ids] of groups) if (ids.length > 1) {
      const g = { name, side, ids }, paired = pairedIds.has(name) ? pairedIds.get(name).size : 0;
      if (paired) g.paired = paired;
      out.push(g);
    }
  };
  collect(scan && scan.missingInTarget, 'src', r => r.sourceId);
  collect(scan && scan.onlyInTarget, 'tgt', r => r.targetId);
  return out;
}
// The same groups, drawn: the name, its copies as links, what a run does with them, and the merge.
// A group marked `pairsCut` (by the caller): the scan's lists of paired records were cut at the scan's cap, so a paired
// copy of a name may not be in them — nothing here may then say the other org holds none.
function _depOneSidedHtml(p, groups, total) {
  if (!groups.length) return '';
  const pairsCut = groups.some(g => g.pairsCut);
  const role = (org, side) => `<span class="ds-role ds-role-${side}">${side === 'src' ? 'source' : 'target'}</span> ${esc(orgLabel(org))}`;
  const srcL = role(p.sourceOrg, 'src'), tgtL = role(p.targetOrg, 'tgt');
  const url = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
  const mergeTitle = 'Merge these records into one: you choose which one stays and which values it keeps; the others are merged into it and deleted.';
  const row = g => {
    const here = g.side === 'src' ? srcL : tgtL, there = g.side === 'src' ? tgtL : srcL, org = g.side === 'src' ? p.sourceOrg : p.targetOrg;
    const n = g.ids.length, k = g.paired || 0;
    // a copy of the name that is already paired: the other org is not without the record, and the line must not say so
    const what = k
      ? (g.side === 'src'
        ? `<b>${n} copies in ${here}</b> have no pair in ${there} — a run creates all ${n} there, beside the ${k.toLocaleString('en-US')} of this name already paired.`
        : `<b>${n} copies in ${here}</b> have no pair in ${there} — a run leaves them as they are. ${k.toLocaleString('en-US')} of this name ${k === 1 ? 'is' : 'are'} already paired.`)
      : pairsCut
      ? `<b>${n} copies in ${here}</b> have no pair in ${there} — a run ${g.side === 'src' ? `creates all ${n} there` : 'leaves them as they are'}.`
      : g.side === 'src'
      ? `<b>${n} copies in ${here}</b>, none in ${there} — a run creates all ${n} there.`
      : `<b>${n} copies in ${here}</b>, none in ${there} — a run leaves them as they are.`;
    return `<div class="ds-amb-group ds-amb-one">
        <div class="ds-amb-one-head"><span class="ds-amb-one-name">“${esc(g.name)}”</span> <span>${what}</span></div>
        <div class="ds-amb-one-copies">${g.ids.slice(0, 12).map((id, i) => `<a class="ds-dep-open" href="${url(org, id)}" target="_blank" rel="noopener" title="${esc(id)}">copy ${i + 1} ↗</a>`).join('')}${n > 12 ? `<span class="ds-dep-muted">and ${n - 12} more</span>` : ''}
          <span class="ds-dep-sp"></span><button class="ds-btn ds-btn-xs ds-amb-merge" data-dep-dup-merge="${g.side}" data-dep-dup-key="${esc(g.name)}" title="${mergeTitle}">🔀 Merge the ${n} copies in ${here}</button></div>
      </div>`;
  };
  // "the other org has no record of the name" is said only when it is known for every name: none of the listed ones
  // has a paired copy, no name is cut off the list, and the scan's lists of paired records are whole
  const head = pairsCut || groups.some(g => g.paired) || total > groups.length
    ? `<b>${total.toLocaleString('en-US')} name${total === 1 ? '' : 's'} with more than one copy in one org and no record left to pair in the other.</b> There is nothing to decide here: the other org has no unpaired record of the name.`
    : `<b>${total.toLocaleString('en-US')} name${total === 1 ? '' : 's'} that only one org holds, more than once.</b> There is nothing to decide here: the other org has no record of the name.`;
  return `<div class="ds-amb-onesided">
      <div class="ds-dep-note ds-dep-amb-intro">
        <div class="ds-amb-intro-head">${head} They are listed so you can merge copies of the same record before a run creates every one of them.</div>
        <ul class="ds-amb-intro-ways">
          <li>🔀 <b>Copies of the same record?</b> Merge them here; both orgs are read again afterwards.</li>
          <li>✏ <b>Different records that share a name?</b> Leave them: each is deployed as its own record. To tell them apart on the next run, add a field to the matching rule.</li>
        </ul>
      </div>
      ${groups.map(row).join('')}
      ${total > groups.length ? `<div class="ds-dep-note">Showing ${groups.length.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} names — narrow with the filter above.</div>` : ''}
    </div>`;
}

// PURE. Names a scan counted as held more than once (scan.dupKeys.groups) that the list above does not show: fewer
// than two of the copies are unpaired, so no bucket holds them as a group (owner 2026-11-30: the card said "7 names
// used by more than one record" and offered the merge; the tab it opened was empty — every copy was already paired
// through the pairs of earlier runs). known = the groups of sftkDepOneSidedDups, left out here.
// → [{ name, side, ids, total, paired, unpaired, other }] — ids: the copies on that side (the scan keeps 12);
// total: how many the org holds; other: copies this scan's lists do not hold (a list cut at the cap, or a copy the
// scan kept out of matching).
function sftkDepPairedDups(scan, keyOf, known) {
  const groups = scan && scan.dupKeys && Array.isArray(scan.dupKeys.groups) ? scan.dupKeys.groups : [];
  if (!groups.length) return [];
  const have = new Set((known || []).map(g => g.side + '|' + g.name));
  const pairedS = new Set(), pairedT = new Set(), unS = new Set(), unT = new Set();
  for (const b of ['changed', 'identical', 'linkMismatch']) for (const x of ((scan && scan[b]) || [])) {
    if (x && x.sourceId) pairedS.add(x.sourceId);
    if (x && x.targetId) pairedT.add(x.targetId);
  }
  for (const x of ((scan && scan.missingInTarget) || [])) if (x && x.sourceId) unS.add(x.sourceId);
  for (const x of ((scan && scan.onlyInTarget) || [])) if (x && x.targetId) unT.add(x.targetId);
  const out = [];
  for (const g of groups) {
    const name = keyOf({ matchKey: g.key });
    for (const side of ['src', 'tgt']) {
      const ids = [...new Set((side === 'src' ? g.src : g.tgt) || [])].filter(Boolean);
      if (ids.length < 2 || have.has(side + '|' + name)) continue;
      const pairedSet = side === 'src' ? pairedS : pairedT, unSet = side === 'src' ? unS : unT;
      const paired = ids.filter(id => pairedSet.has(id)).length;
      const unpaired = ids.filter(id => !pairedSet.has(id) && unSet.has(id)).length;
      out.push({ name, side, ids, total: Math.max(ids.length, Number(side === 'src' ? g.nSrc : g.nTgt) || 0), paired, unpaired, other: ids.length - paired - unpaired });
    }
  }
  return out;
}
// PURE. The scan's note about records that share a match key, as the page shows it. The scan writes it before it
// knows how the copies end: it says they "are under ⚠ Ambiguous and are never deployed from here". When the scan then
// paired every copy (the identity field, the pairs of earlier runs) nothing is held back, and the note said the
// opposite of the list under it (owner 2026-12-02, with the tab reading 0). nAmb = records that do wait.
function sftkDepDupWarnText(w, nAmb) {
  const t = String(w == null ? '' : w);
  const m = /^(.*share a match key with another record \(.*?\)) — /.exec(t);
  if (!m) return t;
  if (nAmb) return t.replace('under ⚠ Ambiguous', 'under ⚠ Needs a decision');
  return `${m[1]} — none of them waits for a decision in this scan: it knows which copy is which, and each is deployed as its own record. The names are listed under ⚠ Needs a decision, each with its merge.`;
}
// PURE. How many names the ⚠ Needs a decision tab lists that do NOT wait for a decision (one org holds the name
// more than once) — shown beside the tab's own count, which stays the records a run holds back.
function sftkDepRepeatedNames(scan, keyOf) {
  const one = sftkDepOneSidedDups(scan, keyOf);
  const paired = sftkDepPairedDups(scan, keyOf, one);
  const copies = typeof sftkDepTargetCopies === 'function' ? sftkDepTargetCopies(scan, keyOf, paired) : [];
  const taken = new Set(copies.map(g => g.name));   // a name listed with its paired record is listed once
  return one.filter(g => !(g.side === 'tgt' && taken.has(g.name))).length + paired.length + copies.length;
}
// PURE. A match key that can say two records are one: it holds a value in at least one part, and it is not one of the
// scan's stand-ins for a record without a key.
function sftkDepKeyUsable(k) {
  const t = String(k == null ? '' : k);
  if (!t || t === '(no key)' || t === '(by identity)') return false;
  return t.split(String.fromCharCode(1)).some(part => part.trim() !== '');
}
// PURE. 2026-12-11 (backlog: the two duplicate accounts, the known gap). A record under In target only that carries
// the match key of a target record the scan paired with the source: the target holds two records of one key, and no
// list offered the merge — a possible orphan (its link field is empty) never joins the key match-up, so it is in no
// group of scan.dupKeys, and one such record alone is no group of sftkDepOneSidedDups either.
// The keys are compared whole, as the scan wrote them: a blank part is a value, not a wildcard ("Ann Lee" with no
// account is not "Ann Lee" of Acme), and a record without a key is never a copy of anything.
// known = the groups of sftkDepPairedDups: a name the scan already lists with its copies is left to that list.
// → [{ name, side: 'tgt', ids, keepId, matched, extras, orphans, byIdentity }] — ids: the paired record(s) first, then
// the unpaired ones; keepId: the paired record, which the merge dialog ticks to stay; byIdentity: paired records
// found by the identity field or an earlier run, whose own key in the target may differ from the one listed.
function sftkDepTargetCopies(scan, keyOf, known) {
  const skip = new Set((known || []).filter(g => g && g.side === 'tgt').map(g => g.name));
  const matched = new Map();   // raw key → [{ id, byIdentity }]
  for (const b of ['changed', 'identical', 'linkMismatch']) for (const r of ((scan && scan[b]) || [])) {
    if (!r || !r.targetId || !sftkDepKeyUsable(r.matchKey)) continue;
    const k = String(r.matchKey); if (!matched.has(k)) matched.set(k, []);
    if (!matched.get(k).some(x => x.id === r.targetId)) matched.get(k).push({ id: r.targetId, byIdentity: !!(r.viaMemory || r.viaStamp) });
  }
  const groups = new Map();
  for (const r of ((scan && scan.onlyInTarget) || [])) {
    if (!r || !r.targetId || !sftkDepKeyUsable(r.matchKey)) continue;
    const k = String(r.matchKey), m = matched.get(k);
    if (!m || m.some(x => x.id === r.targetId)) continue;
    if (!groups.has(k)) groups.set(k, { name: keyOf(r), side: 'tgt', ids: m.map(x => x.id), keepId: m[0].id, matched: m.length, extras: 0, orphans: 0, byIdentity: m.filter(x => x.byIdentity).length });
    const g = groups.get(k);
    if (g.ids.includes(r.targetId)) continue;
    g.ids.push(r.targetId); g.extras++; if (r.orphan) g.orphans++;
  }
  return [...groups.values()].filter(g => !skip.has(g.name));
}
// The same groups, drawn under ⚠ Needs a decision: the paired record, the unpaired copies, and the merge.
function _depTargetCopiesHtml(p, groups, total) {
  if (!groups.length) return '';
  const srcM = `<span class="ds-role ds-role-src" title="${esc(orgLabel(p.sourceOrg))}">source</span>`, tgtM = `<span class="ds-role ds-role-tgt" title="${esc(orgLabel(p.targetOrg))}">target</span>`;
  const url = id => `${esc(String(p.targetOrg || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
  const f = n => Number(n || 0).toLocaleString('en-US');
  const row = g => {
    const n = g.ids.length, parts = [];
    parts.push(`<span class="ds-dupt-ok">${f(g.matched)} paired with ${g.matched === 1 ? 'its' : 'their'} own record in ${srcM} — a run updates ${g.matched === 1 ? 'it' : 'them'}</span>`);
    parts.push(`<span>${f(g.extras)} with no pair — a run leaves ${g.extras === 1 ? 'it as it is' : 'them as they are'}${g.orphans ? ` (${g.orphans === g.extras ? '' : `${f(g.orphans)} of them `}possible orphan${g.orphans === 1 ? '' : 's'}: the link field is empty)` : ''}</span>`);
    if (g.byIdentity) parts.push('<span class="ds-dep-muted">The pair was found by the identity field or an earlier run, so the paired record may carry another name in the target — the merge dialog shows the values of each record before anything is written</span>');
    return `<tr>
        <th scope="row" class="ds-dupt-name" title="${esc(g.name)}">${esc(g.name)}</th>
        <td class="ds-dupt-where"><b>${f(n)}</b> in ${tgtM}</td>
        <td class="ds-dupt-what">${parts.join('')}</td>
        <td class="ds-dupt-open">${g.ids.slice(0, 12).map((id, i) => `<a class="ds-dep-open" href="${url(id)}" target="_blank" rel="noopener" title="Opens ${i < g.matched ? 'the paired record' : 'the copy with no pair'} in Salesforce (${esc(id)})">${i < g.matched ? 'paired' : `copy ${i - g.matched + 1}`} ↗</a>`).join('')}${n > 12 ? `<span class="ds-dep-muted">+${f(n - 12)}</span>` : ''}</td>
        <td class="ds-dupt-act"><button class="ds-btn ds-btn-xs ds-amb-merge" data-dep-tcopy-merge="${esc(g.name)}" title="${esc(SFTK_DEP_TCOPY_TIP)}">🔀 Merge the ${f(n)}</button></td>
      </tr>`;
  };
  return `<div class="ds-amb-onesided ds-amb-paireddups ds-amb-tgtcopies">
      <div class="ds-dep-note ds-dep-amb-intro">
        <div class="ds-amb-intro-head"><b>${f(total)} name${total === 1 ? '' : 's'} with a copy under 🔵 In target only.</b> The target holds a record of the name that is paired with the source, and another record with the same match key that has no pair — often a possible orphan left by a run that stopped halfway. There is nothing to decide for a run: it updates the paired record and leaves the other one.</div>
        <ul class="ds-amb-intro-ways">
          <li>🔀 <b>Copies of the same record?</b> Merge them here. The paired record is ticked to stay, so the pair with the source is kept; both orgs are read again afterwards.</li>
          <li>✏ <b>Different records that share a name?</b> Leave them, or delete the one with no pair under 🔵 In target only. To tell them apart on the next run, add a field to the matching rule.</li>
        </ul>
      </div>
      <table class="ds-dupt">
        <thead><tr><th scope="col">Name</th><th scope="col">Records</th><th scope="col">What a run does with them</th><th scope="col">Open a record</th><th scope="col"><span class="ds-sr-only">Merge</span></th></tr></thead>
        <tbody>${groups.map(row).join('')}</tbody>
      </table>
      ${total > groups.length ? `<div class="ds-dep-note">Showing ${f(groups.length)} of ${f(total)} names — narrow with the filter above.</div>` : ''}
    </div>`;
}
const SFTK_DEP_TCOPY_TIP = 'Merge these records into one: the record paired with the source is ticked to stay, you choose the values it keeps, and the others are merged into it and deleted. Nothing is written before you confirm.';
// The same groups, drawn: what the scan did with each copy, the copies as links, and the merge.
function _depPairedDupsHtml(p, groups, total) {
  if (!groups.length) return '';
  // 2026-12-02 (owner, on this list: "also looks unreadable"): one table row per name. Every row used to spell out
  // both orgs' full names twice, once more on its button; the orgs are now named once above the table and a row
  // carries only the SOURCE / TARGET mark (its tooltip holds the org's name).
  const mark = (org, side) => `<span class="ds-role ds-role-${side}" title="${esc(orgLabel(org))}">${side === 'src' ? 'source' : 'target'}</span>`;
  const srcM = mark(p.sourceOrg, 'src'), tgtM = mark(p.targetOrg, 'tgt');
  const url = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;
  const mergeTitle = 'Merge these records into one: you choose which one stays and which values it keeps; the others are merged into it and deleted.';
  const row = g => {
    const here = g.side === 'src' ? srcM : tgtM, there = g.side === 'src' ? tgtM : srcM, org = g.side === 'src' ? p.sourceOrg : p.targetOrg;
    const n = g.ids.length, parts = [];
    if (g.paired) parts.push(`<span class="ds-dupt-ok">${g.paired.toLocaleString('en-US')} already paired with ${g.paired === 1 ? 'its' : 'their'} own record in ${there}</span>`);
    if (g.unpaired) parts.push(g.side === 'src'
      ? `<span>${g.unpaired.toLocaleString('en-US')} with no pair — a run creates ${g.unpaired === 1 ? 'it' : 'them'} in ${there}</span>`
      : `<span>${g.unpaired.toLocaleString('en-US')} with no pair — a run leaves ${g.unpaired === 1 ? 'it as it is' : 'them as they are'}</span>`);
    if (g.other) parts.push(`<span class="ds-dep-muted">${g.other.toLocaleString('en-US')} not in the lists of this scan</span>`);
    if (g.total > n) parts.push(`<span class="ds-dep-muted">${(g.total - n).toLocaleString('en-US')} more ${g.total - n === 1 ? 'copy' : 'copies'} not listed here — a scan keeps ${n} of a name</span>`);
    return `<tr>
        <th scope="row" class="ds-dupt-name" title="${esc(g.name)}">${esc(g.name)}</th>
        <td class="ds-dupt-where"><b>${g.total.toLocaleString('en-US')}</b> in ${here}</td>
        <td class="ds-dupt-what">${parts.join('')}</td>
        <td class="ds-dupt-open">${g.ids.map((id, i) => `<a class="ds-dep-open" href="${url(org, id)}" target="_blank" rel="noopener" title="Opens copy ${i + 1} in Salesforce (${esc(id)})">${i + 1} ↗</a>`).join('')}${g.total > n ? `<span class="ds-dep-muted">+${(g.total - n).toLocaleString('en-US')}</span>` : ''}</td>
        <td class="ds-dupt-act"><button class="ds-btn ds-btn-xs ds-amb-merge" data-dep-dup-merge="${g.side}" data-dep-dup-key="${esc(g.name)}" title="${mergeTitle}">🔀 Merge the ${n}</button></td>
      </tr>`;
  };
  return `<div class="ds-amb-onesided ds-amb-paireddups">
      <div class="ds-dep-note ds-dep-amb-intro">
        <div class="ds-amb-intro-head"><b>${total.toLocaleString('en-US')} name${total === 1 ? '' : 's'} that one org holds more than once, with nothing to decide.</b> The scan already knows which copy is which — by the identity field or by the pairs kept from earlier runs — so each copy is deployed as its own record. They are not in the tab's count: that counts records a run holds back until you choose.</div>
        <ul class="ds-amb-intro-ways">
          <li>🔀 <b>Copies of the same record?</b> Merge them here; both orgs are read again afterwards.</li>
          <li>✏ <b>Different records that share a name?</b> Leave them: each is deployed as its own record.</li>
        </ul>
        <div class="ds-dupt-legend">${srcM} ${esc(orgLabel(p.sourceOrg))} <span class="ds-dep-muted">·</span> ${tgtM} ${esc(orgLabel(p.targetOrg))}</div>
      </div>
      <table class="ds-dupt">
        <thead><tr><th scope="col">Name</th><th scope="col">Copies</th><th scope="col">What a run does with them</th><th scope="col">Open a copy</th><th scope="col"><span class="ds-sr-only">Merge</span></th></tr></thead>
        <tbody>${groups.map(row).join('')}</tbody>
      </table>
      ${total > groups.length ? `<div class="ds-dep-note">Showing ${groups.length.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} names — narrow with the filter above.</div>` : ''}
    </div>`;
}

// PURE. The merge walk's plan (user 2026-10-27: "an option of merge all that can merge a lot of
// pairs one by one"): every name on the tab whose side holds more than one copy, source side
// first, in the order shown. [{ name, side, ids }]
function sftkAmbMergeAllPlan(rows, keyOf) {
  const groups = new Map();
  for (const r of (rows || [])) { const k = keyOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const plan = [];
  for (const [name, rs] of groups) {
    const srcIds = [...new Set(rs.map(r => r.sourceId).filter(Boolean))];
    const tgtIds = [...new Set(((rs[0] && rs[0].candidates) || []).filter(Boolean))];
    if (srcIds.length > 1) plan.push({ name, side: 'src', ids: srcIds });
    if (tgtIds.length > 1) plan.push({ name, side: 'tgt', ids: tgtIds });
  }
  return plan;
}

// The deployment a parents-first step was opened FROM: the saved one by id,
// else the unsaved object the step kept (a pair clone / ring ⚖ origin is not
// in _profiles — the old lookup found nothing and the button did nothing).
function _depOrigin(p) {
  const id = p._parentOf?.profileId;
  if (!id) return null;
  return _profiles.find(x => x.id === id) || p._parentOf.profile || null;
}
// Go back to it — never a dead click: saved → the normal open; unsaved → the
// kept object with its scan; gone → the deployments list.
function _depGoOrigin(p) {
  const orig = _depOrigin(p);
  if (orig && _profiles.includes(orig)) return window.openReconcile(orig.id);
  if (orig) {
    _reconcileProfile = orig;
    _currentView = (typeof sftkDeployViewOn === 'function' && sftkDeployViewOn()) ? 'deploy' : 'reconcile';
    renderReconcile();
    return;
  }
  _currentView = 'profiles'; renderProfiles();
}

function _depWireChrome(p) {
  // a note that points at a tab opens it (the ⚠ Needs a decision note, 2026-10-25). A note about the ROOT object
  // carries no object and opens the root's tab whichever object the records panel shows; a child's card names its
  // own object (data-dep-tab-obj, 2026-11-22) — the tab buttons carry no object, and a click on one kept a child selected (QA 1.1 regression #16).
  document.querySelectorAll('[data-dep-tab-go]').forEach(b => b.addEventListener('click', () => {
    _depObjPath = b.dataset.depTabObj || ''; _depTab = b.dataset.depTabGo; _depFilter = '';
    _depOpenRecordsFold();
    renderDeploy().then(() => eid('dsDepRecords')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }));
  eid('dsDepBack')?.addEventListener('click', () => { _currentView = 'profiles'; renderProfiles(); });
  eid('dsDepBackOrigin')?.addEventListener('click', () => _depGoOrigin(p));
  eid('dsDepRefresh')?.addEventListener('click', () => { sftkDepPauseMarkStale([_depDupePause, _depFlowPause, _depRulePause]); sftkForgetOrgReads(); _depParentsRecheckAt = new Date().toISOString(); _depRescan(p); });
  eid('dsDepMatchReview')?.addEventListener('click', () => openMatchReview(p));
}

// ── 🔀 Merge the copies of one name into one of them ─────────────────────────
// (user 2026-10-11: "maybe we can provide merging mechanism? so the user ends up
// with a unique data and without dupes" / "It's only merge into this one. User
// needs to be able to select the merged values"; shipped in 1.0 on 2026-10-12.)
// From ⚠ Needs a decision, on the side that holds more than one record of the
// name: the copies are read live, the user picks the record that stays and, for
// every field that differs, the value it keeps; after the shared confirmation
// the copies are merged into it (sftk-merge.js), the memory forgets the copies
// that are gone, and both orgs are read again — the name is unique then.
// Returns null when nothing was written (refused before the dialog, or cancelled), true when the
// merge went through, false when Salesforce refused it. opts.rescan === false leaves the re-read
// to the caller (🔀 Merge both sides reads both orgs once, after the second merge). opts.keepId: the record ticked
// to stay when the dialog opens (the copy the scan paired with the source) — the user can still tick another.
async function _depMergeCopies(p, side, name, ids, opts = {}) {
  const orgUrl = side === 'src' ? p.sourceOrg : p.targetOrg;
  const obj = opts.obj || (p.tree && p.tree.objectType) || '';   // opts.obj: a child object of the deployment
  const uniq = [...new Set((ids || []).filter(Boolean))];
  if (!obj || uniq.length < 2) { showToast('Nothing to merge: this name has one record on that side.', 'info', 5000); return null; }
  if (!uniq.every(sftkMergeIdOk)) { showToast('These records could not be merged: an id is not a Salesforce id. Press 🔄 Rescan and try again.', 'error', 6000); return null; }
  const sess = await getOrgSession(orgUrl);
  if (!sess) { showToast(`No open session for ${orgLabel(orgUrl)} — open it in a Salesforce tab first.`, 'error', 7000); return null; }
  showToast(`Reading the ${uniq.length} copies of "${name}" in ${orgLabel(orgUrl)}…`, 'info', 3000);
  const desc = await describe(obj, sess.orgUrl, sess.sid);
  if (!desc || !Array.isArray(desc.fields)) { showToast(`${obj} could not be described in ${orgLabel(orgUrl)}. Reload that org's tab and try again.`, 'error', 7000); return null; }
  const read = await sftkMergeRead({ send: sendBg, orgUrl: sess.orgUrl, sid: sess.sid, obj, fields: desc.fields, ids: uniq });
  if (read.error) { showToast(`The copies could not be read: ${read.error}. Reload that org's tab and try again.`, 'error', 8000); return null; }
  const recs = read.records;
  if (recs.length < 2) { showToast(`Only ${recs.length} of the ${uniq.length} copies could be read — one is gone already? Read both orgs again.`, 'error', 8000); return null; }
  const diff = sftkMergeDiff(desc.fields, recs);
  const native = sftkMergeNative(obj);
  const rels = native ? [] : sftkMergeChildPlan(desc.childRelationships);
  const label = desc.label || obj, plural = desc.labelPlural || `${label}s`;
  const org = orgLabel(orgUrl);
  const when = iso => String(iso || '').slice(0, 10);
  const base = String(orgUrl || '').replace(/\/$/, '');
  // 2026-10-30 (user, twelve copies: "not a good experience" / "you can't know who is the owner" /
  // "hard to understand"): the copies are ROWS, not columns, so twelve read like two; each differing
  // field shows its DISTINCT values with the copies that hold each; a lookup shows the record's name.
  const okFields = desc.fields.filter(sftkMergeFieldOk);
  const filled = recs.map(r => okFields.filter(f => r[f.name] != null && r[f.name] !== '').length);
  const oldest = recs.reduce((b, r, i) => (String(r.CreatedDate || '') < String(recs[b].CreatedDate || '') ? i : b), 0);
  const newest = recs.reduce((b, r, i) => (String(r.CreatedDate || '') > String(recs[b].CreatedDate || '') ? i : b), 0);
  const keepAt = opts.keepId ? recs.findIndex(r => String(r.Id || '').slice(0, 15) === String(opts.keepId).slice(0, 15)) : -1;
  const keep0 = keepAt >= 0 ? keepAt : sftkMergeSuggestKeep(recs, okFields);
  const names = await sftkMergeRefNames({ send: sendBg, orgUrl: sess.orgUrl, sid: sess.sid, plan: sftkMergeRefPlan(diff, desc.fields) });
  const fmt = v => { const t = sftkMergeValueText(v); return names[t] ? `${esc(names[t])} <span class="ds-dep-muted">${esc(t)}</span>` : esc(t); };
  const chip = (t, title) => `<span class="ds-amb-chip" title="${esc(title)}">${esc(t)}</span>`;
  const ages = new Set(recs.map(r => String(r.CreatedDate || ''))).size > 1;   // all made together → no oldest, no newest
  const tied = filled.filter(n => n === filled[keep0]).length > 1;
  // what tells this copy apart: its values in the first differing fields (user 2026-10-30: "hard to understand")
  const tellRow = r => diff.differ.slice(0, 3).map(f => `<span class="ds-merge-tell"><span class="ds-dep-muted">${esc(f.label)}:</span> ${fmt(r[f.name]) || '<span class="ds-dep-muted">empty</span>'}</span>`).join('');
  const copyRow = (r, i) => `<div class="ds-merge-copy${i === keep0 ? ' ds-merge-keep' : ''}" data-merge-copy="${i}">
      <label class="ds-merge-copy-lbl"><input type="radio" name="dsMergeKeep" value="${i}" ${i === keep0 ? 'checked' : ''}> Copy ${i + 1}</label>
      <span class="ds-merge-meta">${ages && i === oldest ? chip('oldest', 'Created first') : ''}${ages && i === newest ? chip('newest', 'Created last') : ''}${filled[i] === Math.max(...filled) && !tied ? chip('most filled', 'Holds a value in the most fields') : ''}${i === keep0 ? (keepAt >= 0 ? '<span class="ds-amb-chip ds-amb-chip-sug" title="Ticked for you: the record paired with the source. Keeping it keeps the pair; tick another copy if that one should stay instead.">💡 paired with the source</span>' : '<span class="ds-amb-chip ds-amb-chip-sug" title="Ticked for you: the copy with the most fields filled — the oldest of them when they tie">💡 suggested</span>') : ''}</span>
      <span class="ds-dep-muted">created ${esc(when(r.CreatedDate))} · changed ${esc(when(r.LastModifiedDate))} · ${filled[i].toLocaleString('en-US')} field${filled[i] === 1 ? '' : 's'} filled · <a href="${esc(base)}/lightning/r/${esc(r.Id)}/view" target="_blank" rel="noopener" title="${esc(r.Id)}">open ↗</a></span>
      ${diff.differ.length ? `<span class="ds-merge-tells">${tellRow(r)}</span>` : ''}
      ${diff.differ.length ? `<button type="button" class="ds-btn ds-btn-xs ds-merge-useall" data-merge-useall="${i}" title="In every field below, tick this copy's value">⬇ take all its values</button>` : ''}
    </div>`;
  // every differing field: one choice per DISTINCT value (with the copies that hold it), and one typed here (user 2026-10-14)
  const hint = t => t === 'date' ? 'YYYY-MM-DD' : t === 'datetime' ? '2026-10-14T09:30:00Z' : t === 'boolean' ? 'true / false' : t === 'reference' ? 'a Salesforce id' : (t === 'int' || t === 'long') ? 'a whole number' : (t === 'double' || t === 'currency' || t === 'percent') ? 'a number' : 'type a value…';   // the number hints the value editor already gives (review 2026-11-15: the format was learnt only from the error toast)
  const who = idx => idx.length === recs.length ? 'every copy' : idx.length === 1 ? `copy ${idx[0] + 1}` : `${idx.length} copies: ${idx.map(i => i + 1).join(', ')}`;
  const rows = diff.differ.map(f => `<div class="ds-merge-frow" data-merge-field="${esc(f.name)}" data-merge-type="${esc(f.type)}">
      <div class="ds-merge-fname">${esc(f.label)}<div class="ds-dep-muted">${esc(f.name)}</div></div>
      <div class="ds-merge-opts">${sftkMergeValueGroups(f.values).map(g => `<label class="ds-merge-opt${g.idx.includes(keep0) ? ' ds-merge-opt-keep' : ''}" data-merge-idx="${g.idx.join(',')}"><input type="radio" name="dsMergeF_${esc(f.name)}" value="${g.idx[0]}" ${g.idx.includes(keep0) ? 'checked' : ''}> <span class="ds-merge-optv">${fmt(g.value) || '<span class="ds-dep-muted">empty</span>'}</span><span class="ds-merge-optn">${esc(who(g.idx))}</span></label>`).join('')}
        ${sftkMergeTypable(f.type) ? `<label class="ds-merge-opt ds-merge-typed"><input type="radio" name="dsMergeF_${esc(f.name)}" value="custom"> <input type="text" class="ds-input ds-input-sm" data-merge-custom="${esc(f.name)}" placeholder="${esc(hint(f.type))}" aria-label="A value typed for ${esc(f.label)}"><span class="ds-merge-optn">a value you type</span></label>` : ''}
      </div></div>`).join('');
  const sameRows = (diff.sameList || []).map(f => `<tr><th scope="row">${esc(f.label)}<div class="ds-dep-muted">${esc(f.name)}</div></th><td>${fmt(f.value)}</td></tr>`).join('');
  const nd = diff.differ.length;
  const table = `<div class="ds-merge-step"><b>1 · Which record stays?</b> <span class="ds-dep-muted">The other ${recs.length === 2 ? 'copy is' : `${recs.length - 1} copies are`} merged into it. ${keepAt >= 0 ? 'Ticked for you: the record paired with the source, so the pair is kept.' : `Ticked for you: the copy with the most fields filled${tied ? ' — the oldest of the ones that tie' : ''}.`}</span></div>
    <div class="ds-merge-copies">${recs.map(copyRow).join('')}</div>
    <div class="ds-merge-step"><b>2 · What it is written with.</b> <span class="ds-dep-muted">${nd ? `${nd.toLocaleString('en-US')} field${nd === 1 ? '' : 's'} differ${nd === 1 ? 's' : ''} between the copies. The record that stays keeps its own value unless you tick another — or type one.` : 'Every writable field holds the same value in all copies — nothing to choose.'}</span></div>
    ${nd ? `<div class="ds-merge-fields">${rows}</div>` : ''}
    <div class="ds-dep-muted ds-merge-same">${diff.same.toLocaleString('en-US')} writable field${diff.same === 1 ? ' is' : 's are'} the same in every copy.</div>
    ${sameRows ? `<details class="ds-merge-samefold"><summary>Show the ${diff.same.toLocaleString('en-US')} field${diff.same === 1 ? '' : 's'} that ${diff.same === 1 ? 'is' : 'are'} the same</summary><div class="ds-merge-wrap"><table class="ds-merge-table">${sameRows}</table></div></details>` : ''}`;
  const others = recs.length === 2 ? 'the other copy is' : `the other ${recs.length - 1} copies are`;
  const stakes = native
    ? `<b>One record stays; ${others} merged into it and deleted.</b> <b>The Toolkit cannot undo a merge.</b>` +
      `<details class="sftk-cf-more"><summary>How Salesforce merges ${esc(plural)}</summary><div class="sftk-cf-plan"><ol class="sftk-cf-rows"><li><b>Salesforce</b><span>Merges ${esc(plural)} itself: related records, activities, files, notes and feed move to the record that stays</span></li></ol></div></details>`
    : `<b>One record stays; ${others} deleted.</b> <b>The Toolkit cannot undo a merge.</b>` +
      `<details class="sftk-cf-more"><summary>How the Toolkit merges ${esc(plural)} (Salesforce has no merge for them)</summary><div class="sftk-cf-plan"><ol class="sftk-cf-rows">` +
      `<li><b>No merge</b><span>Salesforce has no merge for ${esc(plural)}, so the Toolkit does it by hand</span></li>` +
      `<li><b>Moves</b><span>What hangs under a copy goes to the record that stays, one relationship at a time (${rels.length.toLocaleString('en-US')} relationship${rels.length === 1 ? '' : 's'})</span></li>` +
      `<li><b>Deletes</b><span>A copy only when everything under it moved</span></li>` +
      `<li><b>Refusal</b><span>A relationship that refuses stops the merge before that copy is deleted</span></li>` +
      `<li><b>Goes with it</b><span>History, sharing and feed rows of a copy</span></li></ol>` +
      (rels.length ? `<details class="sftk-cf-more"><summary>The relationships (${rels.length.toLocaleString('en-US')})</summary>${esc(rels.map(r => r.child).join(', '))}</details>` : '') + `</div></details>`;
  const choice = await new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    sftkDialog({
      icon: '🔀', title: `Merge the ${recs.length} copies of "${name}" in ${org}${opts.walk ? ` — ${opts.walk}` : ''}`, sev: 'red',
      facts: [label, `${recs.length} copies`, `${diff.differ.length.toLocaleString('en-US')} field${diff.differ.length === 1 ? ' differs' : 's differ'}`, native ? 'Salesforce merge' : 'moved, then deleted'],
      stakes, bodyHtml: table,
      note: 'The copies go to the Recycle Bin for 15 days; restoring them there does not take back what moved to the record that stays.',
      actions: [{ id: 'dsMergeCancel', label: 'Cancel' }, { id: 'dsMergeGo', label: '🔀 Merge into the chosen record…', kind: 'danger' }],
      onRender: () => {
        const box = eid('dsModalBox');
        if (!box) return finish(null);
        const keepOf = () => Number((box.querySelector('input[name="dsMergeKeep"]:checked') || {}).value || 0);
        const has = (el, i) => String(el.dataset.mergeIdx || '').split(',').map(Number).includes(i);
        // every field takes copy i's value: the option whose copies include i
        const takeAll = i => box.querySelectorAll('.ds-merge-frow').forEach(row => { const o = [...row.querySelectorAll('.ds-merge-opt[data-merge-idx]')].find(el => has(el, i)); const x = o && o.querySelector('input[type="radio"]'); if (x) x.checked = true; });
        const paint = () => {
          const keep = keepOf();
          box.querySelectorAll('[data-merge-copy]').forEach(el => el.classList.toggle('ds-merge-keep', Number(el.dataset.mergeCopy) === keep));
          box.querySelectorAll('.ds-merge-opt[data-merge-idx]').forEach(el => el.classList.toggle('ds-merge-opt-keep', has(el, keep)));
        };
        box.querySelectorAll('input[name="dsMergeKeep"]').forEach(r => r.addEventListener('change', () => {
          // the record that stays keeps its own values until the user says otherwise
          takeAll(Number(r.value)); paint();
        }));
        box.querySelectorAll('[data-merge-useall]').forEach(b => b.addEventListener('click', () => takeAll(Number(b.dataset.mergeUseall))));
        // typing in a field's box is choosing it
        box.querySelectorAll('input[data-merge-custom]').forEach(inp => inp.addEventListener('input', () => { const r = inp.closest('.ds-merge-frow')?.querySelector('input[type="radio"][value="custom"]'); if (r) r.checked = true; }));
        eid('dsMergeCancel')?.addEventListener('click', () => { closeModal(); finish(null); });
        eid('dsMergeGo')?.addEventListener('click', () => {
          const keep = Number((box.querySelector('input[name="dsMergeKeep"]:checked') || {}).value || 0);
          const picks = {};
          box.querySelectorAll('.ds-merge-frow').forEach(tr => {
            const x = tr.querySelector('input[type="radio"]:checked'); if (!x) return;
            picks[tr.dataset.mergeField] = x.value === 'custom' ? { custom: (tr.querySelector('input[data-merge-custom]') || {}).value || '' } : Number(x.value);
          });
          // a typed value that does not fit its field is said now, in the dialog, not after it closed
          const bad = sftkMergeChosen(diff, picks, keep).errors;
          if (bad.length) { showToast(`${bad.map(b => `${b.label}: needs ${b.error}`).join(' · ')}`, 'error', 7000); return; }
          closeModal(); finish({ keep, picks });
        });
        const mo = new MutationObserver(() => { if (!box.querySelector('.sftk-cf')) { mo.disconnect(); finish(null); } });
        mo.observe(box, { childList: true });
      },
    });
  });
  if (!choice) return null;
  const survivor = recs[choice.keep], dups = recs.filter((_, i) => i !== choice.keep);
  const chosen = sftkMergeChosen(diff, choice.picks, choice.keep);
  const gate = await sftkOrgWriteGate(orgUrl, _orgs);
  const tell = r => diff.differ.slice(0, 3).map(f => `${f.label}: ${sftkMergeValueText(r[f.name])}`).join(' · ');
  const ok = await sftkConfirmDestructive({
    icon: '🔀', title: `Merge ${dups.length === 1 ? 'one copy' : `${dups.length} copies`} of "${name}" into ${survivor.Id} in ${org}`,
    items: [
      ...dups.map(r => ({ label: `${label} ${r.Id} — merged into ${survivor.Id} and deleted`, sub: tell(r) })),
      ...chosen.changes.map(ch => ({ label: `${ch.label}: ${sftkMergeValueText(ch.from)} → ${sftkMergeValueText(ch.to)}`, sub: ch.typed ? 'typed by you — written to the record that stays' : 'written to the record that stays' })),
    ],
    reversibility: 'permanent',
    revOverride: { html: '⛔ <strong>Cannot be undone</strong> — the Toolkit offers no undo for a merge.' +
      '<div class="sftk-cf-plan"><ol class="sftk-cf-rows">' +
      '<li><b>Recycle Bin</b><span>The copies go there, but restoring them does not take back what moved to the record that stays</span></li></ol></div>', needsCheckbox: true },
    confirmLabel: '🔀 Merge now',
    production: gate.production ? { label: gate.label } : null,
    undoHint: native ? 'Salesforce performs the merge (Database.merge); the result is verified by re-reading the org.' : 'Each relationship is moved and re-counted before a copy is deleted.',
  });
  if (!ok) return null;
  const journal = sftkHistoryBegin({ tool: 'Merge', title: `🔀 ${label} "${name}": ${dups.length === 1 ? 'one copy' : `${dups.length} copies`} merged into ${survivor.Id} in ${org}`, orgUrl });
  let res = null;
  try {
    res = await sftkMergeRun({ send: sendBg, orgUrl: sess.orgUrl, sid: sess.sid, obj, label, name, survivorId: survivor.Id, dupIds: dups.map(r => r.Id), body: chosen.body, native, rels, journal });
  } finally {
    await sftkHistoryEnd(journal, {
      undo: { none: 'a merge cannot be undone by the Toolkit — the copies are in the Recycle Bin, but restoring them does not take back what moved to the record that stays' },
      errors: res && !res.ok ? [res.text] : [],
    });
  }
  // the memory: a copy that is gone can no longer be an answer
  const gone = new Set((res && res.deleted) || []);
  if (gone.size && !p.ephemeral) {
    const mem = ((_profiles.find(x => x.id === p.id) || p).matchMemory || {})[_orgKey(p.targetOrg || '')] || {};
    const forget = side === 'src' ? [...gone] : Object.entries(mem).filter(([, t]) => gone.has(t)).map(([s]) => s);
    if (forget.length) await window.sftkForgetPairs?.(p.id, p.targetOrg, forget);
  }
  for (const id of gone) _depAmbPick.delete(id);
  showToast(res.text, res.ok ? 'success' : 'error', res.ok ? 7000 : 12000);
  // a merge is read whole: it deletes records and moves the lookups of OTHER objects to the kept one (a Case of a
  // sibling object pointing at the merged Contact), so the lists beside this one changed too (review 2026-12-22)
  if (opts.rescan !== false) await _depRescan(p);
  return !!(res && res.ok);
}

// The objects this deployment reads: its own, and the outside parents its lookups point at. Known only once the
// parents check of THIS deployment has run on this page; until then null, and every run in either org counts.
function _depReadObjects(p) {
  const d = _depOrderData;
  if (!p || !d || d.failed || d.offline || !Array.isArray(d.objects) || !d.objects.length || !String(_depOrderKey || '').startsWith(`${p.id}|`)) return null;
  const out = new Set(sftkDeployObjects(p.tree).map(o => o.obj));
  for (const o of d.objects) for (const g of (o.parents || [])) if (g && g.refObj) out.add(g.refObj);
  return out;
}
// PURE. What is read again after a change inside ONE object of the deployment (a merge of copies, a remembered
// decision): that object wherever it stands in the tree, each with the objects under it. A change in the root, or in
// an object the tree does not hold, reads the whole deployment (undefined), because every child hangs under the root.
// Owner 2026-12-21/22: "why should we rescan the whole org" / "Apply all of them" (a merge of two Contacts read every
// object of the deployment in both orgs again).
function sftkDeployChangeFrom(tree, obj) {
  if (!obj) return undefined;
  const keys = sftkDeployObjects(tree).filter(x => x.obj === obj).map(x => x.pathKey);
  return (!keys.length || keys.includes('')) ? undefined : { from: keys };
}
// PURE. The child objects a re-read covers: every child of the deployment (user 2026-11-07: "i want to scan all the
// childrens and parents when i open the deployment" — read before or not), or, after a key changed, only the objects
// under the given path keys, each with its own children ("rescan the object and its childs"). Parents first.
// PURE. The child ticks that survive a re-read of some children: every object that is NOT read again keeps its own.
function sftkDepKeepChildSel(childSel, rereadKeys) {
  const re = new Set(rereadKeys || []), out = {};
  for (const [k, v] of Object.entries(childSel || {})) if (!re.has(k)) out[k] = v;
  return out;
}
function sftkDeployRescanKeys(tree, from) {
  const all = sftkDeployObjects(tree).map(o => o.pathKey).filter(k => k !== '');
  if (!Array.isArray(from)) return sftkDeployChildOrder(all);
  return sftkDeployChildOrder(all.filter(k => from.some(f => f !== '' && (k === f || k.startsWith(f + '.')))));
}
let _depRescanBusy = 0;       // reads of both orgs in flight (the one after a run, the stale-run one, a refresh)
// The page's own loader while both orgs are read — THE SAME ONE THE TOOLKIT SHOWS (owner 2026-11-14: "i want the same
// animation on data deployment"): the flying ragdoll, the sentence, one segment per object and "Step 3 of 11 · Case ·
// about 6 s left" (sftk-progress.js), in a card over the middle of the page. It hangs on <body>, so a re-render of the
// page does not remove it; _depLoaderDone does.
let _depLoad = null;   // { el, prog }
function _depLoaderStart(p, names) {
  _depLoaderDone();
  const el = document.createElement('div');
  el.id = 'dsDepLoader'; el.className = 'ds-dep-loader'; el.setAttribute('role', 'status');
  const box = document.createElement('div'); box.className = 'ds-dep-loader-card'; el.appendChild(box);
  document.body.appendChild(el);
  const what = `Reading both orgs — ${orgLabel(p.sourceOrg)} and ${orgLabel(p.targetOrg)}…`;
  let prog = null;
  if (typeof sftkProgress === 'function') prog = sftkProgress(box, { what, key: 'deploy-read', orgUrl: p.targetOrg, legs: names.map((n, i) => ({ key: `o${i}`, label: n, weight: 1 })) });
  else box.innerHTML = `${window.sftkCat ? sftkCat(esc(what)) : esc(what)}`;
  _depLoad = { el, prog };
}
function _depLoaderStep(i) { if (_depLoad && _depLoad.prog) _depLoad.prog.step(`o${i}`); }
function _depLoaderDone() {
  if (_depLoad && _depLoad.prog) { try { _depLoad.prog.done(); } catch (_) { /* the card goes either way */ } }
  _depLoad = null;
  document.getElementById('dsDepLoader')?.remove();
}
// which objects the 🔄 button reads again — ticked in the table; empty = every object
let _depRescanPick = new Set();
function _depRescanLabel(total, unread) {
  if (total === 1) return unread ? '🔎 Scan' : '🔄 Rescan';   // a deployment of one object: no "all 1"
  if (unread) return `🔎 Scan all ${total}`;
  const k = _depRescanPick.size;
  if (k === 1) return '🔄 Rescan the selected one';
  return k ? `🔄 Rescan the ${k} selected` : `🔄 Rescan all ${total}`;
}
async function _depRescan(p, opts) {
  const o = opts || {};
  _depRescanBusy++;
  try {
  const b = eid('dsDepRefresh') || eid('dsDepScan');
  if (b) { b.disabled = true; b.textContent = '⏳ reading both orgs…'; }
  // same reset the classic 🔄 does: a new scan invalidates every selection
  // …of the objects that are read again. A re-read of children only (a merge of two Contacts, a pair, moved files)
  // used to clear the ticks of EVERY object and nothing put them back (2026-12-23: 40 ticked Account inserts were
  // gone after two duplicate Contacts were merged) — the root's ticks and the other children's stay.
  const _reKeys = sftkDeployRescanKeys(p.tree, o.from), _reRoot = !Array.isArray(o.from) || o.from.includes('');
  if (_reRoot) { _recSel = { push: new Set(), overwrite: new Set(), updSrc: new Set(), del: new Set(), pull: new Set() }; _recChildSel = {}; }
  else _recChildSel = sftkDepKeepChildSel(_recChildSel, _reKeys);
  _depRetryNote = '';
  // children read before are read again — a root refresh alone left every one
  // of them "🔎 Scan" (live run 2026-09-22: 11 clicks after each run)
  // every child, not only the ones read before (a root refresh alone left the others "not counted yet");
  // a changed key re-reads its own object and that object's children — the root only when it is one of them
  const kids = sftkDeployRescanKeys(p.tree, o.from);
  const withRoot = !Array.isArray(o.from) || o.from.includes('');
  _depLoaderStart(p, [...(withRoot ? [_depObjName(p, '')] : []), ...kids.map(kk => _depObjName(p, kk))]);
  if (withRoot) await window.refreshProfileState?.(p.id);
  const fp = _profiles.find(x => x.id === p.id) || p;
  const failed = [];
  for (let i = 0; i < kids.length; i++) {
    const bb = eid('dsDepRefresh') || eid('dsDepScan');
    if (bb) { bb.disabled = true; bb.textContent = `⏳ reading children ${i + 1}/${kids.length}…`; }
    _depLoaderStep(i + (withRoot ? 1 : 0));
    try { const res = await scanReconcileChild(fp, kids[i]); if (res?.error) failed.push(`${_depObjName(fp, kids[i])}: ${res.error}`); }
    catch (e) { failed.push(`${_depObjName(fp, kids[i])}: ${e?.message || e}`); }
  }
  if (failed.length) showToast(`Child scan: ${failed.join(' · ')}. Scan them again; if it stays, reload the tabs of both orgs.`, 'error', 9000);
  } finally { _depRescanBusy--; if (!_depRescanBusy) _depLoaderDone(); }
  if (_currentView === 'deploy') renderDeploy();
}

// PURE. Child path keys in read order: parents before their children ('0', '1', '1.0', '1.1', '2').
function sftkDeployChildOrder(keys) {
  return [...(keys || [])].filter(k => k !== '').sort((a, b) => (a.split('.').length - b.split('.').length) || (a < b ? -1 : a > b ? 1 : 0));
}
function _depObjName(p, pathKey) { const n = getNodeByPath(p.tree, pathKey); return (n && (n.objectType || n.childSObject)) || pathKey; }

// 🔎 Scan all: every unread child, one after the other, parents first.
async function _depScanAll(p, keys) {
  const order = sftkDeployChildOrder(keys);
  const b = eid('dsDepScanAll');
  const failed = [];
  for (let i = 0; i < order.length; i++) {
    if (b) { b.disabled = true; b.textContent = `⏳ ${i + 1}/${order.length} ${_depObjName(p, order[i])}…`; }
    if (i === 0 && !_depLoad) _depLoaderStart(p, order.map(kk => _depObjName(p, kk)));
    _depLoaderStep(i);
    try { const res = await scanReconcileChild(p, order[i]); if (res?.error) failed.push(`${_depObjName(p, order[i])}: ${res.error}`); }
    catch (e) { failed.push(`${_depObjName(p, order[i])}: ${e?.message || e}`); }
  }
  if (failed.length) showToast(`Child scan: ${failed.join(' · ')}. Scan them again; if it stays, reload the tabs of both orgs.`, 'error', 9000);
  if (!_depRescanBusy) _depLoaderDone();
  renderDeploy();
}

// ── one bucket of one object ──────────────────────────────────────────────
// ── 📎 FILES MISSING IN THE TARGET ─────────────────────────────────────────
// 2026-12-19: the list of files and its "Move" button were drawn by the classic page only, which no door opens since
// 1.5.0 — a run stopped between two files sent the user to a list that was nowhere.
// PURE. The objects whose matched records lack files in the target, or whose file check failed or was cut.
function sftkDepFileGaps(scan, objects) {
  const out = [];
  for (const o of (objects || [])) {
    const s = sftkDeployScanFor(scan, o), fd = s && s.fileDrift;
    if (!fd) continue;
    if (fd.error) { out.push({ pathKey: o.pathKey, obj: o.obj, scan: s, error: fd.error }); continue; }
    if (!fd.records && !fd.capped) continue;
    const name = {};
    for (const b of ['identical', 'changed']) for (const r of (s[b] || [])) name[r.sourceId] = r.matchKey;
    const files = [];
    for (const r of (fd.rows || [])) {
      const seen = new Set();
      for (const f of (r.files || [])) {
        const key = `${r.sourceId}|${f.checksum}`;
        if (seen.has(key)) continue;   // the same file twice on one record is one tick
        seen.add(key); files.push({ key, title: f.title || '(untitled)', sourceId: r.sourceId, targetId: r.targetId, rec: name[r.sourceId] });
      }
    }
    out.push({ pathKey: o.pathKey, obj: o.obj, scan: s, missing: fd.missingFiles || 0, records: fd.records || 0, files, more: (fd.records || 0) > (fd.rows || []).length,
      ...(fd.capped ? { checked: fd.pairsChecked, pairs: fd.pairsTotal } : {}) });
  }
  return out;
}
const SFTK_DEP_FILES_SHOWN = 300;
function _depFilesHtml(p, gaps) {
  if (!gaps.length) return '';
  const tgtL = esc(orgLabel(p.targetOrg)), srcL = esc(orgLabel(p.sourceOrg));
  const n = gaps.reduce((t, g) => t + (g.missing || 0), 0), nf = x => Number(x).toLocaleString('en-US');
  const pii = Object.keys(p.piiPolicy || {}).length > 0;
  const key = k => (typeof sftkMatchKeyLabel === 'function') ? sftkMatchKeyLabel(k) : String(k ?? '');
  const link = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/${esc(id)}`;
  const body = gaps.map(g => {
    if (g.error) return `<div class="ds-rec-card-line">⚠ <b>${esc(g.obj)}</b>: the files could not be compared (${esc(g.error)}), so missing files are unknown, not zero. Press 🔄 Refresh state to try again.</div>`;
    const cut = g.checked ? `<div class="ds-rec-card-line">Only the first ${nf(g.checked)} of ${nf(g.pairs)} ${esc(g.obj)} records that are in both orgs were checked for files. To check the others, narrow the deployment with a filter.</div>` : '';
    if (!g.files.length) return cut;
    const shown = g.files.slice(0, SFTK_DEP_FILES_SHOWN), sel = g.files.filter(f => _recFileSel.has(f.key)).length;
    return `<div class="ds-dep-files" data-dep-files="${esc(g.pathKey)}">
      <div class="ds-rec-card-line"><b>${esc(g.obj)}</b> · ${nf(g.missing)} file${g.missing === 1 ? '' : 's'} on ${nf(g.records)} record${g.records === 1 ? '' : 's'}</div>
      <div class="ds-dep-files-list">${shown.map(f => `<label class="ds-dep-file"><input type="checkbox" data-dep-file="${esc(f.key)}"${_recFileSel.has(f.key) ? ' checked' : ''}${pii ? ' disabled' : ''}>
        <span class="ds-dep-file-t" title="${esc(f.title)}">${esc(f.title)}</span><span class="ds-dep-file-r" title="${esc(key(f.rec))}">${esc(key(f.rec))}</span>
        <span class="ds-dep-file-l"><a href="${link(p.sourceOrg, f.sourceId)}" target="_blank" rel="noopener" title="Open the record in ${srcL}">source ↗</a> <a href="${link(p.targetOrg, f.targetId)}" target="_blank" rel="noopener" title="Open the record in ${tgtL}">target ↗</a></span></label>`).join('')}</div>
      ${g.more || g.files.length > shown.length ? `<div class="ds-dep-sub">${nf(shown.length)} are listed. After these are moved, the next ones are listed here.</div>` : ''}
      ${cut}
      ${pii ? '' : `<div class="ds-dep-files-act"><button class="ds-btn ds-btn-xs" data-dep-files-all="1">Select all</button><button class="ds-btn ds-btn-xs" data-dep-files-all="">Clear</button>
      <button class="ds-btn ds-btn-sm ds-btn-primary" data-dep-files-move${sel ? '' : ' disabled'}>📎 Move ${sel || ''} selected</button></div>`}
    </div>`;
  }).join('');
  return `<details${_depFoldOpen('files')} class="ds-rec-card ds-rec-card-warn ds-dep-fold" data-fold="files" id="dsDepFiles">
    <summary class="ds-rec-card-hd"><span class="ds-rec-card-ico">📎</span><span class="ds-rec-card-title">${n ? `${nf(n)} file${n === 1 ? ' is' : 's are'} missing in ${tgtL}` : 'Files not fully checked'}</span><span class="ds-rec-card-hint">${n ? `attached in ${srcL} to records that are in both orgs` : 'some files could not be compared'}</span></summary>
    ${pii && n ? `<div class="ds-rec-card-line">This deployment blends data, and a file cannot be blended, so files are not copied. If they are needed in ${tgtL}, upload them there by hand.</div>` : ''}
    ${body}
  </details>`;
}
function _depFilesWire(p, gaps) {
  document.querySelectorAll('[data-dep-files]').forEach(box => {
    const g = gaps.find(x => x.pathKey === box.dataset.depFiles); if (!g) return;
    const btn = box.querySelector('[data-dep-files-move]'), ticks = [...box.querySelectorAll('[data-dep-file]')];
    const paint = () => { if (!btn || _fileMoveInFlight) return; const k = ticks.filter(t => t.checked).length; btn.disabled = !k; btn.textContent = `📎 Move ${k || ''} selected`; };
    const set = (t, on) => { t.checked = on; if (on) _recFileSel.add(t.dataset.depFile); else _recFileSel.delete(t.dataset.depFile); };
    ticks.forEach(t => t.addEventListener('change', () => { set(t, t.checked); paint(); }));
    box.querySelectorAll('[data-dep-files-all]').forEach(b => b.addEventListener('click', () => { ticks.forEach(t => set(t, !!b.dataset.depFilesAll)); paint(); }));
    // a child is read again on its own; the root takes every object with it (their scans hang on the root's)
    btn?.addEventListener('click', () => sftkMoveSelectedFiles(p, g.scan, { btn, after: () => _depRescan(p, g.pathKey ? { from: [g.pathKey] } : undefined) }));
  });
}

function _depPaintList(p, scan, cur, s, tabDef, opts) {
  const host = eid('dsDepList');
  if (!host) return;
  if (!s) {
    host.innerHTML = `<div class="ds-dep-empty">${esc(cur.obj)} has not been read against ${esc(orgLabel(p.targetOrg))} yet, so its records are unknown — not zero.
      <div style="margin-top:8px"><button class="ds-btn ds-btn-sm ds-btn-primary" data-dep-scan-here="${esc(cur.pathKey)}">🔎 Scan ${esc(cur.obj)}</button></div></div>`;
    host.querySelector('[data-dep-scan-here]')?.addEventListener('click', async e => {
      e.target.disabled = true; e.target.textContent = '⏳ reading…';
      const res = await scanReconcileChild(p, cur.pathKey);
      if (res?.error) showToast(`Child scan: ${res.error}. Scan it again; if it stays, reload the tabs of both orgs.`, 'error', 7000);
      renderDeploy();
    });
    return;
  }
  const isRoot = cur.depth === 0;
  const node = isRoot ? p.tree : getNodeByPath(p.tree, cur.pathKey);
  // The profile a row's helpers read: the deployment itself, or a VIEW of it
  // rooted at the child node (not a clone — a 🔗 pick lands on the real node).
  const prof = isRoot ? p : { ...p, tree: node, lastScan: s, _full: p };   // _full: the whole deployment, for what must see the other objects (the record window: is the parent written by this run?)
  const sel = isRoot ? null : _depChildSel(cur.pathKey);
  const all = s[tabDef.bucket] || [];
  const info = sftkScanBucketInfo(s, tabDef.bucket);
  const key = r => (typeof sftkMatchKeyLabel === 'function') ? sftkMatchKeyLabel(r.matchKey) : String(r.matchKey ?? '');
  const q = _depFilter.trim().toLowerCase();
  const paired = ['chg', 'same', 'link'].includes(tabDef.k);
  const howN = paired ? sftkDepHowCounts(all, _depHow) : { mem: 0, stamp: 0, key: 0, how: '' };
  const allH = howN.how ? all.filter(r => sftkDepHowIs(r, howN.how)) : all;
  const rows = q ? allH.filter(r => key(r).toLowerCase().includes(q) || String(r.parentKeySrc || '').toLowerCase().includes(q)) : allH;
  const wkey = `${cur.pathKey}|${tabDef.k}|${q}|${howN.how}`;
  { const ak = `${p.id}|${p.targetOrg}|${(scan && scan.runAt) || ''}`; if (ak !== _depAmbPickKey) { _depAmbPickKey = ak; _depAmbPick = new Map(); } }
  // An answer already remembered (match memory — it survives a reload; the
  // scan on screen is older than it, so the record is still listed here).
  const ambMemNow = () => ((_profiles.find(x => x.id === p.id) || p).matchMemory || {})[_orgKey(p.targetOrg || '')] || {};
  const ambMem = r => { const v = ambMemNow()[r.sourceId]; return v === SFTK_MEM_NEW ? '__new__' : (v && (r.candidates || []).includes(v) ? v : ''); };
  const ambPick = r => _depAmbPick.has(r.sourceId) ? _depAmbPick.get(r.sourceId) : (ambMem(r) || r.suggest || '');
  const ambRoot = tabDef.k === 'amb' && isRoot;
  // 2026-11-22 (owner, on a Contact name held twice: "we dont see it in the needs a decision for the contact object"):
  // a child object's names that one org holds more than once are listed on its own tab too, with the merge
  // 2026-12-11: a record under In target only with the key of a paired target record is a copy too, with the merge —
  // on ⚠ Needs a decision as a list, on 🔵 In target only on its own row. A one-org group of the same name is left to it.
  const tgtCopiesAll = ['amb', 'ext'].includes(tabDef.k) && typeof sftkDepTargetCopies === 'function'
    ? (one0 => sftkDepTargetCopies(s, key, sftkDepPairedDups(s, key, one0)))(sftkDepOneSidedDups(s, key)) : [];
  const tgtCopyOf = new Map();   // an unpaired copy's id → its group
  for (const g of tgtCopiesAll) for (const id of g.ids.slice(g.matched)) tgtCopyOf.set(id, g);
  const tgtCopiesAmb = tabDef.k === 'amb' ? tgtCopiesAll.filter(g => !q || g.name.toLowerCase().includes(q)) : [];
  const oneSidedAll = tabDef.k === 'amb' ? sftkDepOneSidedDups(s, key).filter(g => !(g.side === 'tgt' && tgtCopiesAll.some(c => c.name === g.name))).filter(g => !q || g.name.toLowerCase().includes(q)) : [];
  if (oneSidedAll.length && ['changed', 'identical'].some(b => sftkScanBucketInfo(s, b).capped)) oneSidedAll.forEach(g => { g.pairsCut = true; });
  const oneSided = oneSidedAll.slice(0, 50);
  // 2026-11-30: the names the card counts whose copies are (nearly) all paired — no bucket shows them as a group
  const pairedDupsAll = tabDef.k === 'amb' ? sftkDepPairedDups(s, key, [...oneSidedAll, ...tgtCopiesAll]).filter(g => !q || g.name.toLowerCase().includes(q)) : [];
  const pairedDups = pairedDupsAll.slice(0, 50);
  // a scan made before the copies were kept: the card counts names this tab cannot list
  const dupStale = tabDef.k === 'amb' && !all.length && !oneSidedAll.length && !!(s.dupKeys && s.dupKeys.rows) && !Array.isArray(s.dupKeys.groups);
  if (wkey !== _depWindowKey) { _depWindowKey = wkey; _depWindow = SFTK_DEPLOY_WINDOW; }
  const shown = rows.slice(0, _depWindow);
  const recUrl = (org, id) => `${esc(String(org || '').replace(/\/$/, ''))}/lightning/r/${esc(id)}/view`;

  // child Insert rows: the SAME parent rule the classic page applies
  let pMissing = new Set(), pExists = new Set();
  if (!isRoot) {
    const parentKey = cur.depth > 1 ? cur.pathKey.split('.').slice(0, -1).join('.') : null;
    const ps = parentKey === null ? scan : (scan.children?.[parentKey] || {});
    const pm = (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(ps) : { missing: [], exists: [], pairs: [] });   // 2026-12-15: the parents a scan carries past its lists
    pMissing = new Set([...(ps.missingInTarget || []).map(r => r.sourceId), ...pm.missing]);
    pExists  = new Set([...(ps.changed || []).map(r => r.sourceId), ...(ps.identical || []).map(r => r.sourceId), ...(ps.linkMismatch || []).map(r => r.sourceId), ...pm.exists]);   // 2026-12-07: a parent whose own link differs is in the target too
  }
  const relinkBlocked = !isRoot && !!(s.linkMasterDetail && s.linkUpdateable === false);
  const lkpN = id => Object.keys(sftkLkpOvGet(node, p.targetOrg, id)).length;
  // ✏ typed values (user 2026-10-27: "change the whole record fields and deploy them as the user selected … one or many")
  const valN = id => Object.keys(sftkValOvGet(node, p.targetOrg, id)).length;
  const editN = id => valN(id) + lkpN(id);   // typed values and lookup picks, one count (user 2026-10-31: "use record for both")
  const valBtn = (id, tgtId) => id ? `<button class="ds-dep-link${editN(id) ? ' ds-lkp-on' : ''}" data-dep-vals="${esc(id)}"${tgtId ? ` data-dep-vals-tgt="${esc(tgtId)}"` : ''} title="The whole record — every writable field and lookup, with what it is written with on ▶ Deploy: type a value in place of the source's, pick the target record a lookup points at.">▸ record<span class="ds-lkp-count">${editN(id) ? ` ✏ ${editN(id)}` : ''}</span></button>` : '';
  const srcLockTip = `🔒 Writes to ${orgLabel(p.sourceOrg)} are locked (Connected Orgs → Unlock writes)`;

  // why a pair is on Changed: which fields differ, and whether data blending explains it
  const _piiPol = (p._full || p).piiPolicy || p.piiPolicy || {};
  // 🎭 the per-record mark (owner 2026-12-01): on the lists a run writes from and on Synced (where a mark given before
  // the record was deployed is taken back), and only where a rule covers the object
  const _blendObj = ['ins', 'chg', 'same'].includes(tabDef.k) && !!((p._full || p).piiSalt || p.piiSalt) && typeof sftkScanPiiCovered === 'function' && sftkScanPiiCovered(_piiPol, cur.obj).length > 0;
  const _plain = _blendObj ? _depPlainSet(p) : new Set();
  const blendBtn = id => (!_blendObj || !id) ? '' : (_plain.has(id)
    ? `<button class="ds-rec-extra-btn ds-rec-extra-on-push" data-dep-blend="${esc(id)}" aria-pressed="false" aria-label="data blending is off for this record" title="Not blended: this record is written with its real values, in this run and in later ones. Press to blend it like the other records.">🎭 off</button>`
    : `<button class="ds-rec-extra-btn" data-dep-blend="${esc(id)}" aria-pressed="true" aria-label="data blending is on for this record" title="Blended: the fields data blending covers are written with blended values. Press to write this record with its real values instead; the other records stay blended.">🎭</button>`);
  const plainTag = id => _plain.has(id) ? '<span class="ds-rec-pnote ds-rec-pnote-missing" title="Marked as not blended: the fields data blending covers are written with the source\'s real values for this record. Press 🎭 on this row to blend it again.">not blended · real values</span>' : '';
  // a record marked as not blended differs for real in a covered field: the target holds a blended value, an update writes the real one
  const chgWhy = r => sftkDepChangedWhy(r.fields, x => !_plain.has(r.sourceId) && typeof sftkPiiRuleFor === 'function' && !!sftkPiiRuleFor(_piiPol, cur.obj, x));
  const rowHtml = r => {
    const k = esc(key(r));
    const near = r.nearMiss ? `<span class="ds-rec-pnote ds-rec-pnote-missing" title="A record on the other side has the same key except for ${esc(r.nearMiss.reason || 'spacing/case')} — acting on it as-is would duplicate or delete the wrong thing.">≈ near match</span>` : '';
    const links = `${r.sourceId ? `<a href="${recUrl(p.sourceOrg, r.sourceId)}" target="_blank" rel="noopener">src ↗</a>` : ''}${r.sourceId && r.targetId ? ' · ' : ''}${r.targetId ? `<a href="${recUrl(p.targetOrg, r.targetId)}" target="_blank" rel="noopener">tgt ↗</a>` : ''}`;
    let ctl = '', extra = '', tail = '';
    const howTag = r.viaMemory ? '<span class="ds-rec-pnote ds-dep-how" title="How this record was matched to its record in the target: this deployment remembers the pair from an earlier run or scan (this target record was written from, or matched to, this source record before). The names do not have to be equal.">🧠 paired in an earlier run</span>' : r.viaStamp ? '<span class="ds-rec-pnote ds-dep-how" title="Paired by the identity field: the target record holds this source record\'s Id.">🪪 identity field</span>' : '';
    if (tabDef.k === 'ins') {
      const st = isRoot ? 'ok' : sftkRecChildRowState(r, cur.depth, pMissing, pExists);
      const blocked = st === 'deepblock' || st === 'untracked';
      const on = isRoot ? _recSel.push.has(r.sourceId) : sel.push.has(r.sourceId);
      ctl = `<input type="checkbox" data-dep-push="${esc(r.sourceId)}" ${on && !blocked ? 'checked' : ''} ${blocked ? 'disabled' : ''} aria-label="insert ${k}">`;
      if (!isRoot) extra = st === 'missing' ? `<span class="ds-rec-pnote ds-rec-pnote-missing" title="Its parent is missing in the target too — selecting this row also inserts the parent, automatically, at run time.">parent ${esc(r.parentKeySrc || '')} ✗ missing — comes along</span>`
        : st === 'exists' ? `<span class="ds-rec-pnote ds-rec-pnote-ok" title="Its parent already exists in the target — this record attaches to it at insert.">parent ${esc(r.parentKeySrc || '')} ✓ exists</span>`
        : st === 'deepblock' ? `<span class="ds-rec-pnote ds-rec-pnote-unknown" title="Its parent is missing in the target too, and inserting both in one run is not supported at this depth — insert the parent level first, then rescan.">parent missing — insert the parent level first</span>`
        : st === 'untracked' ? `<span class="ds-rec-pnote ds-rec-pnote-unknown" title="Its parent is outside the scan above (scope or a duplicate key) — it cannot be attached safely.">parent untracked</span>`
        : `<span class="ds-rec-pnote ds-rec-pnote-none">no parent</span>`;
      extra = plainTag(r.sourceId) + extra;
      tail = `${valBtn(r.sourceId, null)}`;
      tail = blendBtn(r.sourceId) + tail;
    } else if (tabDef.k === 'chg') {
      const push = isRoot ? _recSel.overwrite.has(r.sourceId) : sel.overwrite.has(r.sourceId);
      const pull = isRoot && _recSel.updSrc.has(r.sourceId);
      ctl = `<span class="ds-rec-extra-actions">
        <button class="ds-rec-extra-btn ${push ? 'ds-rec-extra-on-push' : ''}" data-dep-dir="overwrite" data-dep-id="${esc(r.sourceId)}" title="Update the TARGET record with the source's values">→</button>
        ${isRoot ? `<button class="ds-rec-extra-btn ${pull ? 'ds-rec-extra-on-pull' : ''}" data-dep-dir="updSrc" data-dep-id="${esc(r.sourceId)}" ${opts.srcLocked ? 'disabled' : ''} title="${opts.srcLocked ? esc(srcLockTip) : 'Update the SOURCE record with the target\'s values'}">←</button>` : ''}</span>`;
      { const w = chgWhy(r); extra = `<span class="ds-rec-drift-why ds-rec-drift-${w.kind}" title="${esc(w.title)}">${esc(w.text)}</span>`; }
      // one link for the record (user 2026-10-27: "why do i have values and record. they are the same functionality"):
      // it compares, updates now, and opens the values editor — the typed count rides on it
      tail = `${blendBtn(r.sourceId)}<button class="ds-dep-link${editN(r.sourceId) ? ' ds-lkp-on' : ''}" data-dep-fields="${esc(r.sourceId)}|${esc(r.targetId)}" title="The whole record, both orgs side by side — tick fields to update on the target now, or ✏ type the values and pick the lookups it is written with on ▶ Deploy">▸ record<span class="ds-lkp-count">${editN(r.sourceId) ? ` ✏ ${editN(r.sourceId)}` : ''}</span></button>`;
    } else if (tabDef.k === 'ext') {
      const del = isRoot ? _recSel.del.has(r.targetId) : sel.del.has(r.targetId);
      const pull = isRoot && _recSel.pull.has(r.targetId);
      ctl = `<span class="ds-rec-extra-actions">
        <button class="ds-rec-extra-btn ${del ? 'ds-rec-extra-on-del' : ''}" data-dep-ext="del" data-dep-id="${esc(r.targetId)}" title="Delete this record from the target org">🗑</button>
        ${isRoot ? `<button class="ds-rec-extra-btn ${pull ? 'ds-rec-extra-on-pull' : ''}" data-dep-ext="pull" data-dep-id="${esc(r.targetId)}" ${opts.srcLocked ? 'disabled' : ''} title="${opts.srcLocked ? esc(srcLockTip) : 'Pull this record into the source org'}">← Pull</button>` : ''}</span>`;
      extra = r.orphan ? `<span class="ds-rec-pnote ds-rec-pnote-unknown" title="Its link field is empty in the target — possibly left by a partial run. Left out of ‘select all’; ⇄ Relink can re-attach it instead.">⚠ orphan</span>` : '';
      const cp = tgtCopyOf.get(r.targetId);
      if (cp) {
        extra += `<span class="ds-rec-pnote ds-rec-pnote-missing" title="The target holds another record with this match key, and that one is paired with the source. If they are the same record, merge this one into it with 🔀 Merge on this row; if not, leave it or delete it here.">copy of a paired record</span>`;
        tail = `<button class="ds-btn ds-btn-xs ds-amb-merge" data-dep-tcopy-merge="${esc(cp.name)}" title="${esc(SFTK_DEP_TCOPY_TIP)}">🔀 Merge into the paired record</button>`;
      }
    } else if (tabDef.k === 'link') {
      const on = !relinkBlocked && sel.relink.has(r.targetId);
      ctl = `<button class="ds-rec-extra-btn ${on ? 'ds-rec-extra-on-push' : ''}" data-dep-relink="${esc(r.targetId)}" ${relinkBlocked ? 'disabled title="Master-detail and not reparentable — Salesforce blocks changing it after insert"' : 'title="Point this target record at the parent the source says it belongs to"'}>⇄ Relink</button>`;
      extra = `<span class="ds-rec-link-detail" title="currently → should be">${esc(r.parentKeyTgt || '∅')} → ${esc(r.parentKeySrc || '∅')}</span>`;
      tail = `<button class="ds-dep-link" data-dep-fields="${esc(r.sourceId)}|${esc(r.targetId)}">▸ record</button>`;
    } else if (tabDef.k === 'amb') {
      // a child object's ambiguous rows (the root object uses _depAmbGroupsHtml)
      const cands = r.candidates || [];
      const nSrc = (r.twins || []).length + 1, srcL = orgLabel(p.sourceOrg), tgtL = orgLabel(p.targetOrg);
      extra = `<span class="ds-rec-pnote ds-rec-pnote-unknown" title="${nSrc} record(s) in the source ${esc(srcL)} and ${cands.length} in the target ${esc(tgtL)} carry this name — the name alone cannot say which is which.">${nSrc > 1 ? `${nSrc} with this name in the source ${esc(srcL)} · ` : ''}${cands.length} with this name in the target ${esc(tgtL)}</span>`;
      tail = `<span class="ds-rec-pnote" title="Choosing by hand works for the first object of the deployment only. A child object needs a second match field so its records can be told apart by more than the name.">cannot be chosen by hand for a child object — add a second match field (✏ Edit → Records → Matching)</span>`;
    } else {
      extra = r.personAccount ? '<span class="ds-rec-pnote" title="The Contact behind a Person Account — Salesforce creates and owns it.">👤 person account</span>' : '';
      // Synced = the COMPARED fields are equal. ▸ compare reads both records
      // live and shows every compared field side by side (user 2026-09-21).
      extra = plainTag(r.sourceId) + extra;
      tail = `${blendBtn(r.sourceId)}<button class="ds-dep-link" data-dep-fields="${esc(r.sourceId)}|${esc(r.targetId)}" title="Reads this record live from both orgs and shows every compared field side by side — what is equal, and anything that changed since the scan">▸ compare</button>`;
    }
    return `<div class="ds-dep-row${tabDef.k === 'amb' ? ' ds-dep-row-amb' : ''}">${ctl || '<span></span>'}<span class="ds-dep-key" title="${k}">${k}</span><span class="ds-dep-mid">${near}${howTag}${extra}</span><span class="ds-dep-tail">${tail} <span class="ds-dep-open">${links}</span></span></div>`;
  };

  // 2026-12-15 — the Insert records past this list (a root scan above 100,000 carries their Ids): ✓ All and ✗ None
  // take them too, the count says them, and a note says they are not listed one by one. Not under a name filter:
  // a filter reads the listed rows.
  const moreAll = (isRoot && tabDef.k === 'ins' && typeof sftkScanMoreInsertIds === 'function') ? _depMoreInsert(s)
    : (isRoot && tabDef.k === 'chg' && typeof sftkScanMoreChangedPairs === 'function') ? _depMoreChanged(s) : [];
  const moreSet = tabDef.k === 'chg' ? _recSel.overwrite : _recSel.push;
  const more = q ? [] : moreAll;
  const moreOn = moreAll.length ? moreAll.reduce((n, id) => n + (moreSet.has(id) ? 1 : 0), 0) : 0;
  const nAll = (rows.length + more.length).toLocaleString('en-US');
  const oneRec = rows.length + more.length === 1, nTail = oneRec ? '' : ' ' + nAll;   // one record: "✓ All", not "✓ All 1"
  // the bulk editor writes ONE value to every ticked record — the button says so, with the count, and sleeps at zero (user 2026-10-31)
  const nSel = (tabDef.k === 'chg' ? (isRoot ? _recSel.overwrite : sel.overwrite) : (isRoot ? _recSel.push : sel.push)).size;
  const bulk = tabDef.k === 'ins' ? `<button class="ds-btn ds-btn-xs" data-dep-bulk="all" title="${oneRec ? 'Select the one record' : `Select every ${nAll} records`} ${more.length && !oneRec ? `to insert — the ${rows.length.toLocaleString('en-US')} listed and the ${more.length.toLocaleString('en-US')} after them` : 'in this list'}${rows.length > shown.length ? ` — including the ${(rows.length - shown.length).toLocaleString('en-US')} not shown yet (Show all lists them)` : ''}">✓ All${nTail}</button><button class="ds-btn ds-btn-xs" data-dep-bulk="none">✗ None</button><button class="ds-btn ds-btn-xs" data-dep-vals-many="1" ${nSel ? '' : 'disabled '}title="One value for every ticked record of this list: type it once, it is written on each of them — the same value on each">✏ Set one value on the ${nSel.toLocaleString('en-US')} selected</button>`
    : tabDef.k === 'chg' ? `<button class="ds-btn ds-btn-xs" data-dep-bulk="all" title="${oneRec ? 'Overwrite the one changed record' : `Overwrite every ${nAll} changed records`} ${more.length && !oneRec ? `— the ${rows.length.toLocaleString('en-US')} listed and the ${more.length.toLocaleString('en-US')} after them —` : 'in this list'} with the source's values">→ all${nTail}</button><button class="ds-btn ds-btn-xs" data-dep-bulk="none">✗ None</button><button class="ds-btn ds-btn-xs" data-dep-vals-many="1" ${nSel ? '' : 'disabled '}title="One value for every ticked record of this list: type it once, it is written on each of them — the same value on each">✏ Set one value on the ${nSel.toLocaleString('en-US')} selected</button>`
    : tabDef.k === 'ext' ? `<button class="ds-btn ds-btn-xs" data-dep-bulk="all" title="${oneRec ? 'Select the one record' : `Select every ${nAll} records`} in this list for deletion">🗑 all${nTail}${!isRoot ? ' (no orphans)' : ''}</button><button class="ds-btn ds-btn-xs" data-dep-bulk="none">✗ None</button>`
    : tabDef.k === 'link' ? `<button class="ds-btn ds-btn-xs" data-dep-bulk="all" ${relinkBlocked ? 'disabled title="Master-detail and not reparentable — Salesforce blocks changing the parent after insert. Fix the parent in the source or in the target by hand."' : ''}>⇄ all${nTail}</button><button class="ds-btn ds-btn-xs" data-dep-bulk="none">✗ None</button>`
    : ambRoot && sftkAmbMergeAllPlan(rows, key).length ? (n => `<button class="ds-btn ds-btn-xs" data-dep-amb-mergeall="1" title="Every name whose org holds more than one copy, one merge at a time: each opens its own picker and confirmation; Cancel stops the walk; both orgs are read again once at the end.">🔀 Merge all — ${n} merge${n === 1 ? '' : 's'}, one by one</button>`)(sftkAmbMergeAllPlan(rows, key).length) : '';
  const nPlain = _blendObj ? rows.filter(r => r.sourceId && _plain.has(r.sourceId)).length : 0;
  const blendBulk = _blendObj && rows.length && (tabDef.k !== 'same' || nPlain) ? `<button class="ds-btn ds-btn-xs" data-dep-blend-bulk="all" title="Data blending for every record of this list: each is written with blended values in the fields data blending covers. This is how a list starts.">🎭 Blend all${nPlain ? ` (${nPlain.toLocaleString('en-US')} not blended now)` : ''}</button>${tabDef.k === 'same' ? '' : `<button class="ds-btn ds-btn-xs" data-dep-blend-bulk="ticked" title="Data blending for the ticked records of this list only: every other record of this list is marked as not blended and is written with its real values when you deploy it. Example: tick 3 of 50, press this, then tick all 50 and deploy: 3 go out blended, 47 with their real values. The 🎭 on a row changes one record.">🎭 Blend only the ticked</button>`}` : '';
  host.innerHTML = `
    <div class="ds-dep-tools">
      <input type="search" id="dsDepFilter" class="ds-dep-filter" placeholder="🔍 filter by name${isRoot ? '' : ' or parent'}…" value="${esc(_depFilter)}" aria-label="Filter records">
      <span>${tabDef.k === 'amb' && !all.length && !oneSidedAll.length && !tgtCopiesAmb.length && pairedDupsAll.length ? `No ${esc(cur.obj)} waits for a decision · ${pairedDupsAll.length.toLocaleString('en-US')} name${pairedDupsAll.length === 1 ? '' : 's'} held more than once, below` : tabDef.k === 'amb' && !all.length && (oneSidedAll.length + tgtCopiesAmb.length) ? `No ${esc(cur.obj)} waits for a decision · ${(oneSidedAll.length + tgtCopiesAmb.length).toLocaleString('en-US')} name${oneSidedAll.length + tgtCopiesAmb.length === 1 ? '' : 's'} with copies to merge, below` : `${esc(sftkDeployCountLabel(info.shown, info.total, info.capped, info.totalIsFloor))} ${esc(cur.obj)} ${esc(tabDef.noun)}`}${info.capped ? ` — the first ${Number(info.shown || 0).toLocaleString('en-US')} are listed here` : ''}</span>
      <span class="ds-dep-sp"></span>${bulk}${blendBulk}${ambRoot && rows.length ? `<button class="ds-btn ds-btn-xs ds-btn-primary" id="dsDepAmbApply" disabled title="Choose an answer on at least one name first, then press this.">📌 Apply</button>` : ''}
    </div>
    ${paired && (howN.mem || howN.stamp) ? `<div class="ds-dep-howbar" role="group" aria-label="How the pairs were found">
      <span class="ds-dep-howlbl">Paired by</span>
      ${[['', 'all', all.length], ['key', 'the matching rule', howN.key], ['mem', '🧠 earlier runs', howN.mem], ['stamp', '🪪 the identity field', howN.stamp]].filter(c => c[0] === '' || c[2]).map(c => `<button class="ds-dep-howchip${howN.how === c[0] ? ' on' : ''}" data-dep-how="${c[0]}" aria-pressed="${howN.how === c[0]}">${c[1]} <b>${c[2].toLocaleString('en-US')}</b></button>`).join('')}
      <span class="ds-dep-howhelp">Every record on this list is paired with a record in the target. ${tabDef.k === 'same' ? 'Synced: every compared field holds the same value in both orgs.' : tabDef.k === 'chg' ? 'Changed: at least one compared field holds a different value — also when the difference is a value that data blending wrote.' : 'Link differs: the pair hangs under a different parent in each org.'} How a pair was found does not decide which list it is on.</span>
    </div>` : ''}
    ${tabDef.k === 'chg' ? (t => t ? `<div class="ds-dep-note ds-dep-chgwhy">🎭 ${esc(t)}</div>` : '')(sftkDepChangedSummary(all.map(r => chgWhy(r).kind), orgLabel(p.targetOrg))) : ''}
    ${isRoot && tabDef.k === 'ins' && info.capped && typeof sftkScanMoreInsertIds === 'function' && _depMoreInsert(s).length >= info.total - info.shown
      ? `<div class="ds-dep-note ds-dep-more" id="dsDepMoreNote">${esc(sftkDepMoreInsertLine(info.shown, _depMoreInsert(s).length, moreOn, !!q, cur.obj))}</div>`
      : isRoot && tabDef.k === 'chg' && info.capped && typeof sftkScanMoreChangedPairs === 'function' && _depMoreChanged(s).length >= info.total - info.shown
      ? `<div class="ds-dep-note ds-dep-more" id="dsDepMoreNote">${esc(sftkDepMoreChangedLine(info.shown, _depMoreChanged(s).length, moreOn, !!q, cur.obj))}</div>`
      : info.capped ? `<div class="ds-dep-note">⚠ This list is truncated — ${tabDef.k === 'same'
      ? `${info.shown.toLocaleString('en-US')} of the synced records are listed; the rest exist and are in sync, they were just not loaded into this result.`
      : `only the ${info.shown.toLocaleString('en-US')} listed record(s) exist in this result, so “all listed” means those, not every record. Run what is listed, 🔄 Refresh state, and repeat — or narrow the deployment.`}</div>` : ''}
    ${!isRoot && s.personContacts ? `<div class="ds-dep-note">${esc(sftkPaContactsLine(s.personContacts, orgLabel(p.sourceOrg), orgLabel(p.targetOrg)))}</div>` : ''}
    ${!isRoot ? (s.warnings || []).map(w => `<div class="ds-dep-note">⚠ ${esc(sftkDepDupWarnText(w, (s.ambiguous || []).length).replace(/^[⚠\s]+/, ''))}</div>`).join('') : ''}
    ${tabDef.k === 'amb' && rows.length ? _depAmbIntro(p, isRoot, s) : ''}
    <div class="ds-dep-list">${shown.length ? (ambRoot ? _depAmbGroupsHtml(p, shown, s, ambPick, key, ambMem) : shown.map(rowHtml).join('')) : (pairedDups.length || dupStale ? '' : (oneSided.length || tgtCopiesAmb.length ? '' : `<div class="ds-dep-empty">${q ? 'No record matches that filter.' : `Nothing ${esc(tabDef.noun)}.`}</div>`))}</div>
    ${_depOneSidedHtml(p, oneSided, oneSidedAll.length)}
    ${_depTargetCopiesHtml(p, tgtCopiesAmb.slice(0, 50), tgtCopiesAmb.length)}
    ${_depPairedDupsHtml(p, pairedDups, pairedDupsAll.length)}
    ${dupStale ? `<div class="ds-dep-note">⚠ The names used by more than one record are not listed here: this scan was made before their copies were kept with it. <b>🔄 Refresh state</b> reads both orgs again and lists them, each with its merge.</div>` : ''}
    ${rows.length > shown.length ? `<div class="ds-dep-note ds-dep-more">Showing ${shown.length.toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')}
      <button class="ds-btn ds-btn-xs" data-dep-more="step">Show ${Math.min(SFTK_DEPLOY_WINDOW, rows.length - shown.length).toLocaleString('en-US')} more</button>
      <button class="ds-btn ds-btn-xs" data-dep-more="all">Show all ${rows.length.toLocaleString('en-US')}</button></div>` : ''}`;
  _depNotesToChips(host);
  // Show more / all: grow the window for THIS list and repaint in place,
  // keeping the scroll position.
  host.querySelectorAll('[data-dep-more]').forEach(b => b.addEventListener('click', () => {
    const list = host.querySelector('.ds-dep-list'); const top = list ? list.scrollTop : 0;
    _depWindow = b.dataset.depMore === 'all' ? rows.length : _depWindow + SFTK_DEPLOY_WINDOW;
    _depPaintList(p, scan, cur, s, tabDef, opts);
    const again = host.querySelector('.ds-dep-list'); if (again) again.scrollTop = top;
  }));

  // ── wiring: every control writes into the classic Sets ──
  const repaint = () => {
    const list = host.querySelector('.ds-dep-list'), top = list ? list.scrollTop : 0;   // a row action keeps the place in the list
    _depPaintList(p, scan, cur, s, tabDef, opts);
    const again = host.querySelector('.ds-dep-list'); if (again && top) again.scrollTop = top;
    _depSummary(p, p.tree?.objectType || p.tree?.childSObject || '?', null);
  };
  host.querySelectorAll('[data-dep-how]').forEach(b => b.addEventListener('click', () => { _depHow = b.dataset.depHow || ''; repaint(); }));
  const fEl = eid('dsDepFilter');
  fEl?.addEventListener('input', () => { _depFilter = fEl.value; const pos = fEl.selectionStart; repaint(); const n = eid('dsDepFilter'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (_) {} } });
  const selectable = r => isRoot || (() => { const st = sftkRecChildRowState(r, cur.depth, pMissing, pExists); return st !== 'deepblock' && st !== 'untracked'; })();
  // Phase 5 — ⚠ Needs a decision: an answer is remembered in match memory (a
  // pair, or SFTK_MEM_NEW for "create it as new"). Nothing is written to
  // Salesforce here. One name at a time (📌 Apply this one) remembers at once
  // and leaves the re-read for later; the button above remembers what is still
  // open and reads both orgs again, once (user 2026-10-05: "i would like to be
  // able to also fix them one by one").
  const ambPending = () => (ambRoot ? all : []).filter(r => ambPick(r) !== ambMem(r));   // to remember, change or forget
  const ambKept = () => (ambRoot ? all : []).filter(r => ambMem(r));
  // Remember / forget, then READ THE MEMORY BACK: a decision that was not kept
  // (a deployment that is not saved has no memory) is counted, never assumed.
  const ambSave = async recs => {
    const learn = recs.filter(r => ambPick(r)).map(r => [r.sourceId, ambPick(r) === '__new__' ? SFTK_MEM_NEW : ambPick(r)]);
    const forget = recs.filter(r => !ambPick(r)).map(r => r.sourceId);
    if (learn.length) await window.sftkLearnPairs?.(p.id, p.targetOrg, learn);
    if (forget.length) await window.sftkForgetPairs?.(p.id, p.targetOrg, forget);
    const now = ((_profiles.find(x => x.id === p.id) || p).matchMemory || {})[_orgKey(p.targetOrg || '')] || {};
    const lost = learn.filter(([sId, t]) => now[sId] !== t).length + forget.filter(sId => now[sId]).length;
    if (!lost) for (const [sId] of learn) _depAmbPick.delete(sId);   // the memory is the answer now
    return lost;
  };
  const ambNotKept = n => showToast(`${n.toLocaleString('en-US')} decision(s) could not be remembered — this deployment is not a saved one, so it has no memory to keep them in. Nothing changed. Save the deployment, then decide again.`, 'error', 9000);
  // one record in the target can be the same as only ONE record in the source
  const ambTwice = recs => {
    const sId = sftkAmbTwice(recs.map(r => [r.sourceId, ambPick(r)]));
    if (!sId) return false;
    const r = recs.find(x => x.sourceId === sId);
    showToast(`Two ${orgLabel(p.sourceOrg)} records named "${r ? key(r) : ''}" were both said to be the same ${orgLabel(p.targetOrg)} record — one record there can be only one record here. Change one of them.`, 'warning', 9000);
    return true;
  };
  const ambPaintApply = () => {
    const b = eid('dsDepAmbApply'); if (!b) return;
    const nP = ambPending().length, nK = ambKept().length;
    b.disabled = !(nP || nK);
    b.textContent = nP ? `📌 Apply ${nP.toLocaleString('en-US')} decision${nP === 1 ? '' : 's'} and read both orgs again`
      : nK ? `🔄 Read both orgs again — ${nK.toLocaleString('en-US')} remembered decision${nK === 1 ? '' : 's'} take${nK === 1 ? 's' : ''} effect`
      : '📌 Apply — decide at least one below';
  };
  host.querySelectorAll('[data-dep-amb-sel]').forEach(el => el.addEventListener('change', () => {
    if (el.type === 'radio' && !el.checked) return;
    _depAmbPick.set(el.dataset.depAmbSel, el.value);
    // in place: the chosen answer is marked, the group's own button wakes up
    const grp = el.closest('.ds-amb-group');
    if (grp) {
      if (el.type === 'radio') grp.querySelectorAll(`input[name="${el.name}"]`).forEach(x => x.closest('.ds-amb-opt')?.classList.toggle('ds-amb-opt-on', x.checked));
      const gb = grp.querySelector('[data-dep-amb-one]');
      if (gb) {
        const open = shown.filter(r => key(r) === gb.dataset.depAmbOne).some(r => ambPick(r) !== ambMem(r));
        gb.disabled = !open;
        if (open) grp.querySelector('.ds-amb-done')?.remove();
      }
    }
    ambPaintApply();
  }));
  // 🔀 Merge all: the walk — one picker and one confirmation per merge, Cancel stops it, one re-read at the end
  host.querySelector('[data-dep-amb-mergeall]')?.addEventListener('click', async () => {
    const plan = sftkAmbMergeAllPlan(rows, key);
    if (!plan.length) return;
    let done = 0, failed = 0, i = 0;
    for (const step of plan) {
      i++;
      const r = await _depMergeCopies(p, step.side, step.name, step.ids, { rescan: false, walk: `${i} of ${plan.length}` });
      if (r === null) { showToast(`Merge all stopped at ${i} of ${plan.length}${done ? ` — ${done} merged` : ''}.`, 'info', 6000); break; }
      if (r) done++; else failed++;
    }
    if (done || failed) { showToast(`Merge all: ${done} merged${failed ? `, ${failed} failed (they stay listed: merge those one by one to see why)` : ''} — reading both orgs again…`, failed ? 'warning' : 'success', 6000); await _depRescan(p); }
  });
  // 🔀 the copies of one name, on the side that holds more than one, merged into one record
  host.querySelectorAll('[data-dep-dup-merge]').forEach(b => b.addEventListener('click', () => {
    const g = [...oneSidedAll, ...pairedDupsAll].find(x => x.side === b.dataset.depDupMerge && x.name === b.dataset.depDupKey);
    if (g) _depMergeCopies(p, g.side, g.name, g.ids, isRoot ? {} : { obj: cur.obj });   // its own picker and confirmation; both orgs are read again after it
  }));
  // 🔀 a copy under In target only and the paired record of its name (2026-12-11): the same merge, the paired record ticked to stay
  host.querySelectorAll('[data-dep-tcopy-merge]').forEach(b => b.addEventListener('click', () => {
    const g = tgtCopiesAll.find(x => x.name === b.dataset.depTcopyMerge);
    if (g) _depMergeCopies(p, 'tgt', g.name, g.ids, { ...(isRoot ? {} : { obj: cur.obj }), keepId: g.keepId });
  }));
  host.querySelectorAll('[data-dep-amb-merge]').forEach(b => b.addEventListener('click', async () => {
    const side = b.dataset.depAmbMerge, name = b.dataset.depAmbKey;
    const rs = all.filter(r => key(r) === name);
    const srcIds = rs.map(r => r.sourceId), tgtIds = (rs[0] && rs[0].candidates) || [];
    if (side !== 'both') return _depMergeCopies(p, side, name, side === 'src' ? srcIds : tgtIds);
    // both sides: the source copies first, then the target copies, each with its own picker and
    // confirmation; a cancelled first merge stops here; both orgs are read again once, at the end
    const a = await _depMergeCopies(p, 'src', name, srcIds, { rescan: false });
    if (a === null) return;
    await _depMergeCopies(p, 'tgt', name, tgtIds, { rescan: false });
    await _depRescan(p);
  }));
  host.querySelectorAll('[data-dep-amb-one]').forEach(b => b.addEventListener('click', async () => {
    const name = b.dataset.depAmbOne;
    const rs = shown.filter(r => key(r) === name);
    if (ambTwice(rs)) return;
    const todo = rs.filter(r => ambPick(r) !== ambMem(r));
    if (!todo.length) return;
    b.disabled = true; b.textContent = '⏳ remembering…';
    const lost = await ambSave(todo);
    if (lost) ambNotKept(lost);
    else showToast(`📌 "${name}" — remembered for ${orgLabel(p.targetOrg)}. It takes effect when both orgs are read again.`, 'success', 4000);
    repaint();
  }));
  eid('dsDepAmbApply')?.addEventListener('click', async () => {
    const pend = ambPending();
    if (!pend.length && !ambKept().length) return;
    if (ambTwice(all.filter(r => ambPick(r)))) return;
    host.querySelectorAll('[data-dep-amb-sel], [data-dep-amb-one], #dsDepAmbApply').forEach(x => { x.disabled = true; });
    const lost = pend.length ? await ambSave(pend) : 0;
    if (lost) { ambNotKept(lost); repaint(); return; }
    showToast(`📌 ${ambKept().length.toLocaleString('en-US')} decision(s) remembered for ${orgLabel(p.targetOrg)} — reading both orgs again…`, 'success', 5000);
    await _depRescan(p, sftkDeployChangeFrom(p.tree, isRoot ? '' : cur.obj));
  });
  ambPaintApply();
  const touched = () => _depSelRemember(p);   // ✓ remembered (2026-11-05)
  host.querySelectorAll('[data-dep-push]').forEach(cb => cb.addEventListener('change', () => {
    const set = isRoot ? _recSel.push : sel.push;
    if (cb.checked) set.add(cb.dataset.depPush); else set.delete(cb.dataset.depPush);
    touched();
    // the toolbar's "Set one value on the N selected" follows the ticks without a repaint (it stayed disabled, live 2026-11-05)
    const mb = host.querySelector('[data-dep-vals-many]');
    if (mb) { const n = all.filter(r => r.sourceId && set.has(r.sourceId)).length; mb.disabled = !n; mb.textContent = `✏ Set one value on the ${n.toLocaleString('en-US')} selected`; }
    _depSummary(p, null, null);
  }));
  host.querySelectorAll('[data-dep-dir]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.depId, dir = b.dataset.depDir;
    if (isRoot) {
      const other = dir === 'overwrite' ? 'updSrc' : 'overwrite';
      if (_recSel[dir].has(id)) _recSel[dir].delete(id); else { _recSel[dir].add(id); _recSel[other].delete(id); }
    } else if (sel.overwrite.has(id)) sel.overwrite.delete(id); else sel.overwrite.add(id);
    touched();
    repaint();
  }));
  host.querySelectorAll('[data-dep-ext]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.depId, act = b.dataset.depExt;
    if (isRoot) {
      const other = act === 'del' ? 'pull' : 'del';
      if (_recSel[act].has(id)) _recSel[act].delete(id); else { _recSel[act].add(id); _recSel[other].delete(id); }
    } else if (sel.del.has(id)) sel.del.delete(id); else sel.del.add(id);
    touched();
    repaint();
  }));
  host.querySelectorAll('[data-dep-relink]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.depRelink;
    if (sel.relink.has(id)) sel.relink.delete(id); else sel.relink.add(id);
    touched();
    repaint();
  }));
  host.querySelectorAll('[data-dep-bulk]').forEach(b => b.addEventListener('click', () => {
    const on = b.dataset.depBulk === 'all';
    // the WHOLE list (every row that matches the filter), not the 300-row
    // window painted below — "5,000 of 6,000" + All gave 300 (live run 2026-09-22)
    for (const r of rows) {
      if (tabDef.k === 'ins') { if (!selectable(r)) continue; const set = isRoot ? _recSel.push : sel.push; on ? set.add(r.sourceId) : set.delete(r.sourceId); }
      else if (tabDef.k === 'chg') { const set = isRoot ? _recSel.overwrite : sel.overwrite; on ? set.add(r.sourceId) : set.delete(r.sourceId); if (isRoot) _recSel.updSrc.delete(r.sourceId); }
      else if (tabDef.k === 'ext') { if (on && r.orphan) continue; const set = isRoot ? _recSel.del : sel.del; on ? set.add(r.targetId) : set.delete(r.targetId); if (isRoot) _recSel.pull.delete(r.targetId); }
      else if (tabDef.k === 'link') { on ? sel.relink.add(r.targetId) : sel.relink.delete(r.targetId); }
    }
    for (const id of more) { if (on) moreSet.add(id); else moreSet.delete(id); }   // the Insert (or Changed) records past the list
    touched();
    repaint();
  }));
  // 🎭 the mark of one record, and of the whole list (every row that matches the filter, shown or not)
  const blendStale = () => tabDef.k !== 'ins' ? ' The Changed and Synced lists still show the last comparison: 🔄 Refresh state compares these records again.' : '';
  host.querySelectorAll('[data-dep-blend]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.depBlend, wasPlain = _depPlainSet(p).has(id);
    if (!await _depPlainMark(p, [id], wasPlain)) return;
    if (tabDef.k !== 'ins') showToast(`🎭 ${wasPlain ? 'Blended again: an update writes its blended values' : 'Marked as not blended: an update writes its real values'}.${blendStale()}`, 'info', 6000);
    repaint();
  }));
  host.querySelectorAll('[data-dep-blend-bulk]').forEach(b => b.addEventListener('click', async () => {
    const ids = rows.map(r => r.sourceId).filter(Boolean);
    if (b.dataset.depBlendBulk === 'all') {
      if (!await _depPlainMark(p, ids, true)) return;
      showToast(`${sftkDepBlendAllLine(cur.obj, ids.length)}${blendStale()}`, 'success', 6000);
    } else {
      const pick = sftkDepBlendOnlyTicked(ids, tabDef.k === 'chg' ? (isRoot ? _recSel.overwrite : sel.overwrite) : (isRoot ? _recSel.push : sel.push));
      if (!pick.blend.length) { showToast(`Tick the ${cur.obj} records to blend first — "Blend only the ticked" blends them and marks every other record of this list as not blended. Nothing changed.`, 'info', 7000); return; }
      if (!await _depPlainMark(p, pick.blend, true) || !await _depPlainMark(p, pick.plain, false)) return;
      showToast(`${sftkDepBlendTickedLine(cur.obj, pick.blend.length, pick.plain.length)}${blendStale()}`, 'success', 9000);
    }
    repaint();
  }));
  host.querySelectorAll('[data-dep-fields]').forEach(b => b.addEventListener('click', () => {
    const [srcId, tgtId] = b.dataset.depFields.split('|');
    const row = all.find(r => r.sourceId === srcId);
    sftkOpenDriftCompare(prof, cur.obj, srcId, tgtId, s.compareFields || [], s.compareFieldsTgt || s.compareFields || [], row ? key(row) : srcId, row?.fields || [], tabDef.k === 'chg');
  }));
  // ✏ values: one record from its row; every ticked record of the list from the toolbar
  host.querySelectorAll('[data-dep-vals]').forEach(b => b.addEventListener('click', () => {
    const srcId = b.dataset.depVals;
    const row = all.find(r => r.sourceId === srcId);
    sftkOpenValueEditor(prof, cur.obj, node, [srcId], b.dataset.depValsTgt || null, row ? key(row) : srcId, tabDef.k === 'chg' ? 'chg' : 'ins', repaint);
  }));
  host.querySelector('[data-dep-vals-many]')?.addEventListener('click', () => {
    const set = tabDef.k === 'chg' ? (isRoot ? _recSel.overwrite : sel.overwrite) : (isRoot ? _recSel.push : sel.push);
    const ids = all.map(r => r.sourceId).filter(id => id && set.has(id));
    if (!ids.length) { showToast(`Tick the records first — ✏ Set values writes one value on every ticked ${tabDef.k === 'chg' ? 'changed' : 'insert'} record.`, 'info', 5000); return; }
    sftkOpenValueEditor(prof, cur.obj, node, ids, null, null, tabDef.k === 'chg' ? 'chg' : 'ins', repaint);
  });
}

// ── ⏸ the pause panel: what this run switches off, per object, with a tick on
// every item (user 2026-11-08: "צריך להציג למשתמש את מה שמכבים כשעושים דיפלוי
// עם אפשרות לבחור לפי האובייקטים שאנחנו מעבירים אליהם" — "גם פלואים, גם
// דופליקישן רולס, וגם ולידציות"). The three options above keep their jobs —
// reading the target's flows, rules and duplicate rules — and this panel draws
// their lists together under the objects the deployment writes to. Unticked
// keys live in _depPauseSkip for the page's life (sftk-pausepanel.js).
let _depPauseSkip = new Set();
// THE TICKS ARE REMEMBERED PER DEPLOYMENT AND TARGET (owner 2026-12-08: "if we deploy a parent and come back it should
// be in the same state we left it. like the record edits"). The lists are read again whenever the objects change -
// a parents-first step has other objects - and every read used to start unticked, so the way back lost the ticks.
// Kept beside the record ticks: in memory, and on this PC (chrome.storage.local sftk_dep_auto, the newest 30).
let _depAutoMem = {}, _depAutoStore = null, _depAutoWrite = Promise.resolve();
// PURE. The ticked keys of each kind whose list is loaded FOR THIS deployment; a kind not loaded keeps what was saved.
//   loaded: { flow: items | null, rule: items | null, dupe: items | null }; skip: the unticked keys; prev: the saved pack
function sftkDepAutoPack(loaded, skip, prev, savedAt) {
  const out = { kinds: { ...((prev && prev.kinds) || {}) }, savedAt: savedAt || 0 };
  for (const kind of ['flow', 'rule', 'dupe']) {
    const items = loaded && loaded[kind];
    if (!items) continue;
    out.kinds[kind] = [...new Set(items.map(x => sftkPauseKey(kind, x)).filter(k => !skip.has(k)))].sort();
  }
  return out;
}
// PURE. Puts the saved ticks of one kind back on a list just read: a saved key is ticked, every other key of the
// list is unticked - also an item that did not exist when the ticks were saved. Returns false when nothing is saved
// for the kind (the caller then keeps its own default).
function sftkDepAutoApply(kind, items, skip, packed) {
  const saved = packed && packed.kinds && packed.kinds[kind];
  if (!Array.isArray(saved)) return false;
  const on = new Set(saved);
  for (const x of (items || [])) { const k = sftkPauseKey(kind, x); if (on.has(k)) skip.delete(k); else skip.add(k); }
  return true;
}
function _depAutoKey(p) { return sftkDepSelKey(p.id, p.targetOrg); }
async function _depAutoGet(p) {
  if (!_depAutoStore) {
    try { const d = await chrome.storage.local.get('sftk_dep_auto'); _depAutoStore = (d && d.sftk_dep_auto && typeof d.sftk_dep_auto === 'object') ? d.sftk_dep_auto : {}; }
    catch (_) { _depAutoStore = {}; }
  }
  const key = _depAutoKey(p);
  return _depAutoMem[key] || _depAutoStore[key] || null;
}
// A list that is already loaded (same target, same objects) but was ticked for ANOTHER deployment: this deployment's
// own ticks are put on it; with none saved everything starts unticked (duplicate rules: all bypassed, as the box says).
async function _depAutoAdopt(p, kind, st, items) {
  const mk = _depAutoKey(p);
  if (!st || !st.list || st.memKey === mk) return;
  const packed = await _depAutoGet(p);
  if (!sftkDepAutoApply(kind, items, _depPauseSkip, packed)) {
    for (const x of (items || [])) { const k = sftkPauseKey(kind, x); if (kind === 'dupe') _depPauseSkip.delete(k); else _depPauseSkip.add(k); }
    if (kind !== 'dupe') st.all = false;
  }
  st.memKey = mk;
}
function _depAutoRemember(p) {
  if (!p || !p.id) return;
  const mk = _depAutoKey(p);
  const mine = (st, f) => (st && st.memKey === mk && st.list) ? (st.list[f] || []) : null;
  const loaded = { flow: mine(_depFlowPause, 'flows'), rule: mine(_depRulePause, 'rules'), dupe: mine(_depDupePause, 'rules') };
  if (!loaded.flow && !loaded.rule && !loaded.dupe) return;
  const prev = _depAutoMem[mk] || (_depAutoStore && _depAutoStore[mk]) || null;
  const packed = sftkDepAutoPack(loaded, _depPauseSkip, prev, Date.now());
  if (prev && JSON.stringify(prev.kinds) === JSON.stringify(packed.kinds)) { _depAutoMem[mk] = prev; return; }
  _depAutoMem[mk] = packed;
  if (p.ephemeral) return;   // a parents-first step lives for the page only
  _depAutoWrite = _depAutoWrite.then(async () => {
    try { await _depAutoGet(p); _depAutoStore = sftkDepSelStorePut(_depAutoStore, mk, packed, 30); await chrome.storage.local.set({ sftk_dep_auto: _depAutoStore }); } catch (_) {}
  });
}
// What a real run would pause right now, by name — for the dry run's notes only; nothing is switched.
function _depProbePaused(p) {
  const written = sftkDeployWrittenObjects(sftkDeployObjects(p.tree), _recSel, _recChildSel);
  const vp = _depRulePause.on && _depRulePause.list ? sftkPauseKeep('rule', _depRulePause.list.rules || [], _depPauseSkip, written).act : [];
  const fp = _depFlowPause.on && _depFlowPause.list ? sftkPauseKeep('flow', _depFlowPause.list.flows || [], _depPauseSkip, written).act : [];
  return { rules: vp.map(r => ({ name: r.name, object: r.object })), flows: fp.map(f => ({ label: f.label || f.apiName, object: f.object })),
    rulesOn: !!_depRulePause.on, flowsOn: !!_depFlowPause.on };
}
// THE CONDITIONS A RUN WRITES UNDER, as one text: what is switched off on the objects it writes, the duplicate rules
// choice, and the values and lookups typed for this target. A dry run speaks for a selection under its conditions: a
// rule unticked after it passed, and "every record would be written" stayed on the screen (release review 2026-12-19).
// PURE: o = { flows, rules: [{ label | name, object }], dupe, nodes: [{ path, values, lookups }] }
function sftkRunCondSig(o) {
  const c = o || {}, names = l => (l || []).map(x => `${x.object}.${x.name || x.label}`).sort();
  const kept = b => Object.entries(b || {}).filter(([, v]) => v && typeof v === 'object' && Object.keys(v).length).map(([id, v]) => [id, Object.entries(v).sort((a, d) => (a[0] < d[0] ? -1 : 1))]).sort((a, d) => (a[0] < d[0] ? -1 : 1));
  const nodes = (c.nodes || []).map(n => [n.path, kept(n.values), kept(n.lookups)]).filter(n => n[1].length || n[2].length);
  const d = c.dupe;
  return JSON.stringify([names(c.flows), names(c.rules), d ? (Array.isArray(d.objects) ? [...d.objects].sort() : 'all') : 'respect', nodes]);
}
function _depRunCond(p) {
  const written = sftkDeployWrittenObjects(sftkDeployObjects(p.tree), _recSel, _recChildSel);
  const off = _depProbePaused(p), nodes = [];
  (function walk(n, path) {
    if (!n) return;
    nodes.push({ path, values: typeof sftkValOvBucket === 'function' ? sftkValOvBucket(n, p.targetOrg) : null, lookups: typeof sftkLkpOvBucket === 'function' ? sftkLkpOvBucket(n, p.targetOrg) : null });
    (n.children || []).forEach((c, i) => walk(c, `${path}.${i}`));
  })(p.tree, '0');
  return sftkRunCondSig({ flows: off.flows, rules: off.rules, dupe: _depDupePauseOpts(p, written), nodes });
}
// What the 🧪 dry run is started with. It carries the SAME duplicate-rule choice as the real run (QA 1.1 #44): a
// dry run that bypassed duplicate rules on every object passed records the real run then refused on an object left
// "Respected" in the ⏸ panel. Since 2026-12-06 the dry run goes through _depRun, so the ticked rules and flows are off for it too.
function _depProbeOpts(p) {
  const written = sftkDeployWrittenObjects(sftkDeployObjects(p.tree), _recSel, _recChildSel);
  return sftkDepProbeOpts(_depProbePaused(p), _depDupePauseOpts(p, written));
}
// PURE. The dry run's options: probe mode, what a real run would pause (by name), and the real run's duplicate-rule choice.
function sftkDepProbeOpts(probePaused, dupePause) {
  return { probe: true, probePaused, dupePause: dupePause || null };
}
// PURE. Must the page read this automation list from the org? Yes when it was never read, when the target or the
// objects changed, and when the last read FAILED (QA 1.1 #55: a failed read was kept for the page's life, so the
// "press Rescan to read them again" line could never go away). A read in flight (no list, no error) is not repeated.
// PURE. Rescan reads the Automation lists again (owner 2026-12-23): a validation rule, flow or duplicate rule made
// in the target AFTER the page opened was not listed, so the dry run's refusal card could not offer to switch it
// off until Data Studio was reloaded. Example: the page is open, an admin adds a rule that refuses ten accounts,
// the dry run names the rule — and its button was disabled. The ticks survive: they are kept per deployment
// (_depAutoRemember) and put back on the fresh list (sftkDepAutoApply); a rule that is new starts unticked.
function sftkDepPauseMarkStale(states) {
  for (const st of (states || [])) if (st && st.on) st.stale = true;
  return states;
}
function sftkDepPauseNeedsRead(st, key) {
  return !st || !st.on || st.key !== key || !!st.error || !!st.stale;   // stale: the user pressed Rescan (sftkDepPauseMarkStale)
}
// PURE. The ticked rules that are STILL active in the org, as fresh copies WITHOUT a definition (QA 1.1 #7, #43).
// picked: the rules this run was confirmed to switch off (from the list read when the page opened); fresh: the
// active rules read again just before the switch. A rule no longer in `fresh` was switched off (or deleted) by
// someone since — it is left as it is, never switched back on. The copies carry no metadata / xml, so every run
// reads the definition it writes back: a definition cached by an earlier run would revert edits made since.
function sftkDepRulesStillOn(picked, fresh) {
  const k = id => String(id || '').slice(0, 15);
  const on = new Set((fresh || []).map(r => k(r && r.id)));
  const go = [], gone = [];
  for (const r of (picked || [])) {
    if (!on.has(k(r.id))) { gone.push(r); continue; }
    const c = { ...r };
    delete c.metadata; delete c.xml;
    go.push(c);
  }
  return { go, gone };
}
// PURE. Does the definition just read say the rule is off? (switched off between the list and the read)
function sftkDepRuleReadsOff(r) {
  if (r && r.metadata) return r.metadata.active === false;
  return !!(r && r.xml) && /<(?:\w+:)?active>\s*false\s*<\/(?:\w+:)?active>/i.test(String(r.xml));
}
// PURE. The ticked flows that are STILL active, at the version that is active NOW (QA 1.1 #43). A flow no longer
// in `fresh` was deactivated since the page read its list — left as it is. A flow whose active version changed is
// switched back on at the new version, never the one the page remembered. → { go, gone, moved: [{ label, from, to }] }
function sftkDepFlowsStillOn(picked, fresh) {
  const by = new Map((fresh || []).filter(f => f && f.apiName).map(f => [f.apiName, f]));
  const go = [], gone = [], moved = [];
  for (const f of (picked || [])) {
    const now = by.get(f.apiName);
    if (!now || !now.version) { gone.push(f); continue; }
    if (now.version !== f.version) moved.push({ label: f.label || f.apiName, from: f.version, to: now.version });
    go.push({ ...f, version: now.version, defId: now.defId || f.defId });
  }
  return { go, gone, moved };
}
// the tab the panel shows — one per kind, only the kinds whose option is on (user 2026-11-08: "להראות פלואים רק אם
// המשתמש בחר לעצור אוטומציות… ולעשות 3 טאבים עם פירוט מובן")
let _depPauseTab = '';
let _depDupePause = { on: false, key: '', list: null, error: '' };

// BY OBJECT, EVERYTHING LISTED UP FRONT (owner 2026-11-13: "we need to show automations on all the tree of objects and
// offer them by object" — the lists used to appear only after an option was ticked, one tab per kind, so a flow that
// would refuse a record was invisible until its box was ticked). Now the target's validation rules, record-triggered
// flows and duplicate rules on every object of the deployment are read when the page opens and drawn under their
// object; a tick on a row = switched off for this run. The two boxes above tick or untick a whole kind.
function _depPauseItems(p) {
  const fl = (_depFlowPause.list && _depFlowPause.list.flows) || [];
  const ru = (_depRulePause.list && _depRulePause.list.rules) || [];
  const du = (_depDupePause.list && _depDupePause.list.rules) || [];
  return { fl, ru, du };
}
// the boxes above the panel say what the ticks say: on = every item of the kind, half = some
function _depPauseSyncBoxes() {
  const set = (id, items, kind) => {
    const box = eid(id); if (!box) return;
    const list = items.filter(x => !(kind === 'flow' && x.scheduled));
    const on = list.filter(x => !_depPauseSkip.has(sftkPauseKey(kind, x))).length;
    box.checked = list.length > 0 && on === list.length;
    box.indeterminate = on > 0 && on < list.length;
  };
  set('dsDepFlowPause', (_depFlowPause.list && _depFlowPause.list.flows) || [], 'flow');
  set('dsDepRulePause', (_depRulePause.list && _depRulePause.list.rules) || [], 'rule');
  const dbox = eid('dsDepDupeBypass');
  if (dbox) { const st = sftkDupeBoxState(_depDupeKeys(), _depPauseSkip, (_reconcileProfile || {}).duplicateRules === 'bypass'); dbox.checked = st.checked; dbox.indeterminate = st.half; }
}
// PURE. What the box "bypass duplicate rules" shows. keys: one per object that has a duplicate rule; skip: the keys
// left respected; bypass: the deployment's choice. With no rule listed the box is simply the choice.
function sftkDupeBoxState(keys, skip, bypass) {
  const K = keys || [];
  if (!bypass) return { checked: false, half: false };
  if (!K.length) return { checked: true, half: false };
  const on = K.filter(k => !skip.has(k)).length;
  return { checked: on === K.length, half: on > 0 && on < K.length };
}
function _depDupeKeys() { return [...new Set(((_depDupePause.list && _depDupePause.list.rules) || []).map(x => sftkPauseKey('dupe', x)))]; }
// A tick on a duplicate rule. While the deployment respects duplicate rules none of them counts as ticked, so every
// key is first marked respected; the change is applied; then the deployment's choice follows the ticks: any rule
// ticked = bypass (for the ticked objects only), none = respect.
async function _depDupeTick(p, change) {
  const keys = _depDupeKeys(), was = p.duplicateRules === 'bypass';
  if (!was) for (const k of keys) _depPauseSkip.add(k);
  change(keys);
  const any = keys.some(k => !_depPauseSkip.has(k));
  if (any !== was) { await sftkRecSetEngine(p, 'duplicateRules', any ? 'bypass' : 'respect'); renderDeploy(); }
  else _depPausePaint(p);
}
// is anything ticked to be switched off? (the dry run's dialog asks)
function _depAnyPauseTicked() {
  const { fl, ru } = _depPauseItems();
  return fl.some(x => !_depPauseSkip.has(sftkPauseKey('flow', x))) || ru.some(x => !_depPauseSkip.has(sftkPauseKey('rule', x)));
}
// PURE. The ⏸ panel in one line, shown while it is folded (owner 2026-11-28: "give a summary when minimized"): how many
// automations on how many objects, and what this run does to them. Only an object this run writes counts as switched
// off or bypassed — a tick on an object with no record selected changes nothing.
function sftkPauseFoldSummary(rows, o) {
  const opt = o || {}, R = (rows || []).filter(r => r && r.total > 0);
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const tail = opt.errors ? ' · ⚠ part of the list could not be read' : opt.reading ? ' · ⏳ still reading' : '';
  if (!R.length) return opt.reading ? '⏳ reading the automation…' : opt.errors ? '⚠ the automation could not be read' : 'no active automation on these objects';
  const total = R.reduce((a, r) => a + r.total, 0);
  const W = R.filter(r => r.written);
  const off = W.reduce((a, r) => a + (r.flows || []).concat(r.rules || []).filter(i => i.on).length, 0);
  const byp = opt.bypass ? W.reduce((a, r) => a + (r.dupes || []).filter(i => i.on).length, 0) : 0;
  const does = [off ? off + ' switched off for this run' : '', byp ? plural(byp, 'duplicate rule') + ' bypassed' : ''].filter(Boolean).join(' · ') || 'all stay on';
  return plural(total, 'automation') + ' on ' + plural(R.length, 'object') + ' · ' + does + tail;
}
function _depPausePaint(p) {
  const host = eid('dsDepPausePanel');
  if (!host || typeof sftkPauseRows !== 'function') return;   // sftk-pausepanel.js draws the rows
  const objects = sftkDeployObjects(p.tree).map(o => o.obj);
  const tgt = orgLabel(p.targetOrg);
  const bypass = p.duplicateRules === 'bypass';
  const kinds = [
    { kind: 'flow', st: _depFlowPause, word: 'record-triggered flows', title: 'Record-triggered flows', field: 'flows', managedWord: 'Flows' },
    { kind: 'rule', st: _depRulePause, word: 'validation rules', title: 'Validation rules', field: 'rules', managedWord: 'Validation rules' },
    { kind: 'dupe', st: _depDupePause, word: 'duplicate rules', title: 'Duplicate rules', field: 'dupes', managedWord: '' },
  ];
  const lines = [];
  const lists = { flows: null, rules: null, dupes: null };
  for (const k of kinds) {
    if (k.st.error) lines.push(`⚠ The ${k.word} could not be listed — ${esc(k.st.error)}. ${k.kind === 'dupe' ? (bypass ? 'The bypass then applies to every object this run writes.' : '') : 'They stay on for this run; press 🔄 Rescan to read them again.'}`);
    else if (!k.st.list) lines.push(`⏳ reading the ${k.word} on ${esc(objects.join(', '))} in ${esc(tgt)}…`);
    else {
      const l = k.st.list;
      if (k.kind === 'flow') lists.flows = l.flows; else if (k.kind === 'rule') lists.rules = l.rules; else lists.dupes = l.rules;
      if (l.managed && l.managed.length) lines.push(`${k.managedWord} from installed packages cannot be switched and stay on: ${esc(l.managed.join(', '))}.`);
    }
  }
  const written = sftkDeployWrittenObjects(sftkDeployObjects(p.tree), _recSel, _recChildSel);
  const rows = sftkPauseRows(objects, lists, _depPauseSkip, written);
  const tipSched = 'A schedule-triggered flow that starts on this object. It does not run when a record is written — it runs on its clock. Ticked: switched off before the first write and back on when the run ends, so it cannot fire mid-run. Unticked (the default): left as it is.';
  const tip = kind => kind === 'dupe'
    ? 'Ticked: the writes on this object carry the duplicate-rule header, so a rule set to Alert lets the records through (a rule set to Block still blocks). Unticked: the rule is respected and a record it flags is refused. The rule itself is never switched off.'
    : 'Ticked: switched off before the first write and back on when the run ends — also when it fails or is cancelled. Unticked: stays on for this run, and can refuse or change the records.';
  const state = (kind, x, w) => {
    if (kind === 'dupe') return !bypass ? { cls: 'on', text: 'Respected — a record it flags is refused' } : !w ? { cls: 'idle', text: 'Not written in this run' } : x.on ? { cls: 'off', text: 'Bypassed — an Alert lets records through' } : { cls: 'on', text: 'Respected' };
    if (!w) return { cls: 'idle', text: x.on ? 'Ticked — but no record of this object is selected, so it stays as it is' : 'Stays on' };
    if (x.on) return { cls: 'off', text: '⏸ Off during the run, back on after' };
    return { cls: 'on', text: kind === 'flow' && x.scheduled ? 'Left as it is (runs on its clock, not on a write)' : '▶ Stays on — can refuse or change these records' };
  };
  const meta = (kind, x) => kind === 'flow'
    ? `${x.scheduled ? '<span class="ds-dep-pause-badge">⏰ scheduled</span>' : ''}${x.version ? `<span class="ds-dep-pause-badge">v${esc(String(x.version))}</span>` : ''}`
    : '';
  const pkgBadge = x => { const ns = sftkPausePkg(x); return ns ? `<span class="ds-dep-pause-badge ds-dep-pause-pkg" title="Part of the managed package ${esc(ns)} installed in ${esc(tgt)} — not built in this org.">📦 package ${esc(ns)}</span>` : ''; };
  const itemName = (kind, x) => kind === 'flow' ? (x.label || x.apiName) : sftkPauseItemName(kind, x);
  const item = (kind, x, w) => {
    const st = state(kind, x, w);
    const ticked = kind === 'dupe' ? (bypass && x.on) : x.on;
    return `<label class="ds-dep-pause-row${ticked ? '' : ' ds-dep-pause-off'}" title="${esc(kind === 'flow' && x.scheduled ? tipSched : tip(kind))}"><input type="checkbox" class="ds-dep-pause-cb" data-key="${esc(x.key)}" data-obj="${esc(x.object)}" data-kind="${kind}" ${ticked ? 'checked' : ''}><span class="ds-dep-pause-name">${esc(itemName(kind, x))}</span><span class="ds-dep-pause-meta">${pkgBadge(x)}${meta(kind, x)}</span><span class="ds-dep-pause-state ds-dep-pause-state-${st.cls}">${esc(st.text)}</span></label>`;
  };
  const card = r => {
    // A schedule-triggered flow is not a record-triggered one: it stands under a heading of its own, which says why
    // it is listed at all (owner 2026-12-04, on a scheduled flow under "Record-triggered flows": "why do we show scheduled flows here?").
    const secs = kinds.flatMap(k => { const all = r[k.field] || []; return k.kind !== 'flow' ? [{ k, items: all }] : [{ k, items: all.filter(x => !x.scheduled) }, { k: { ...k, title: 'Scheduled flows', sub: 'do not run when a record is written, so they are left as they are. Tick one only to keep its schedule from firing while this run writes.', sched: true }, items: all.filter(x => x.scheduled) }]; }).filter(x => x.items.length);
    const n = secs.reduce((a, x) => a + x.items.length, 0);
    const off = secs.reduce((a, x) => a + (x.k.kind === 'dupe' ? 0 : x.items.filter(i => i.on).length), 0);
    return `
      <div class="ds-dep-pause-obj${r.written ? '' : ' ds-dep-pause-unwritten'}">
        <div class="ds-dep-pause-objhd"><strong>${esc(r.object)}</strong><span class="ds-dep-pause-count">${n} automation${n === 1 ? '' : 's'}${r.written ? ` · ${off ? `${off} switched off for this run` : 'all stay on'}` : ' · no record of it is selected in this run'}</span>
          <span class="ds-dep-pause-acts"><button type="button" class="ds-dep-pause-all" data-obj="${esc(r.object)}" data-want="on" title="Tick every flow and validation rule on ${esc(r.object)} — switched off for this run">pause all</button><button type="button" class="ds-dep-pause-all" data-obj="${esc(r.object)}" data-want="off" title="Untick everything on ${esc(r.object)} — it all stays on">none</button></span></div>
        ${secs.map(({ k, items }) => `<div class="ds-dep-pause-kindhd${k.sched ? ' ds-dep-pause-kindhd-sched' : ''}" data-kind="${k.sched ? 'sched' : k.kind}">${k.title} <span class="ds-dep-pause-tabn">${items.length}</span>${k.sub ? `<span class="ds-dep-pause-kindsub">${esc(k.sub)}</span>` : ''}</div><div class="ds-dep-pause-rows">${items.map(x => item(k.kind, x, r.written)).join('')}</div>`).join('')}
      </div>`;
  };
  const withItems = rows.filter(r => r.total > 0), without = rows.filter(r => !r.total).map(r => r.object);
  const reading = kinds.some(k => !k.st.list && !k.st.error);
  // One object at a time (owner 2026-11-27: "it looks confusing. every object needs to be a tab"): a tab per
  // object that has automation, the tab says how many and how many are switched off; the first object this run
  // writes is the one shown. One object alone needs no tabs.
  if (!withItems.some(r => r.object === _depPauseTab)) _depPauseTab = ((withItems.find(r => r.written) || withItems[0]) || {}).object || '';
  const offOf = r => (r.flows || []).concat(r.rules || []).filter(i => i.on).length;
  const tabs = withItems.length > 1 ? `<div class="ds-dep-pause-tabs" role="tablist" aria-label="Object">${withItems.map(r => {
    const off = r.written ? offOf(r) : 0;
    return `<button type="button" role="tab" class="ds-dep-pause-tab" data-pause-tab="${esc(r.object)}" aria-selected="${r.object === _depPauseTab}" aria-pressed="${r.object === _depPauseTab}" title="${esc(r.object)}: ${r.total} automation${r.total === 1 ? '' : 's'}${r.written ? (off ? `, ${off} switched off for this run` : ', all stay on') : ' — no record of it is selected in this run'}">${esc(r.object)} <small>${r.total}${off ? ` · <span class="ds-dep-pause-taboff">${off} off</span>` : ''}</small></button>`;
  }).join('')}</div>` : '';
  host.innerHTML = `
    <details class="ds-dep-pause ds-dep-fold" data-fold="pause"${_depFoldOpen('pause')}>
      <summary class="ds-dep-pause-hd"><span class="ds-dep-pause-title">⏸ Automation in ${esc(tgt)} on the objects of this deployment</span><span class="ds-dep-pause-sub">Tick what should be switched off while this run writes. Everything unticked stays on.</span><span class="ds-dep-foldsum" id="dsDepPauseSum">${esc(sftkPauseFoldSummary(rows, { reading, errors: kinds.filter(k => k.st.error).length, bypass }))}</span></summary>
      <details class="ds-dep-pause-why"><summary>A ticked flow or validation rule is switched off before the first write and back on when the run ends. <span class="ds-dep-pause-morelink">more</span></summary><div class="ds-dep-pause-whybody">They are switched back on when the run ends — also when it fails or is cancelled. A ⏰ scheduled flow that starts on one of these objects is listed too, unticked: it runs on its clock, not on a write. Duplicate rules are never switched off: with “Bypass” chosen, the writes on a ticked object carry the duplicate-rule header — a rule set to Alert lets the records through, a rule set to Block still blocks. Apex triggers are not listed and cannot be switched off from here. A 🧪 dry run does the same as the run: what is ticked is off while it checks, and back on when it ends.</div></details>
      ${lines.map(x => `<div class="ds-dep-pause-line">${x}</div>`).join('')}
      ${tabs}
      ${withItems.filter(r => r.object === _depPauseTab).map(card).join('')}
      ${!reading && !withItems.length && !lines.length ? `<div class="ds-dep-pause-empty">No active validation rule, record-triggered flow or duplicate rule on the objects of this deployment in ${esc(tgt)}.</div>` : ''}
      ${withItems.length && without.length ? `<div class="ds-dep-pause-empty" title="${esc(without.join(', '))}">No active automation of these kinds on the other ${without.length} object${without.length === 1 ? '' : 's'} <span class="ds-dep-pause-emptynames">(${esc(without.slice(0, 5).join(', '))}${without.length > 5 ? '…' : ''})</span></div>` : ''}
    </details>`;
  _depWireFolds(host);
  host.querySelectorAll('.ds-dep-pause-cb').forEach(cb => cb.addEventListener('change', () => {
    if (cb.dataset.kind === 'dupe') { const k = cb.dataset.key, on = cb.checked; _depDupeTick(p, () => { if (on) _depPauseSkip.delete(k); else _depPauseSkip.add(k); }); return; }
    if (cb.checked) _depPauseSkip.delete(cb.dataset.key); else _depPauseSkip.add(cb.dataset.key);
    _depPausePaint(p);
  }));
  host.querySelectorAll('[data-pause-tab]').forEach(b => b.addEventListener('click', () => { _depPauseTab = b.dataset.pauseTab; _depPausePaint(p); }));
  host.querySelectorAll('.ds-dep-pause-all').forEach(b => b.addEventListener('click', () => {
    const want = b.dataset.want === 'on';
    // "pause all" and "none" reach the duplicate rules only while the deployment bypasses them: a rule is bypassed by its own tick
    const byp = p.duplicateRules === 'bypass';
    for (const cb of host.querySelectorAll(`.ds-dep-pause-cb[data-obj="${CSS.escape(b.dataset.obj)}"]`)) {
      if (cb.dataset.kind === 'dupe' && !byp) continue;
      if (want) _depPauseSkip.delete(cb.dataset.key); else _depPauseSkip.add(cb.dataset.key);
    }
    if (byp) _depDupeTick(p, () => {}); else _depPausePaint(p);
  }));
  _depPauseSyncBoxes();
  _depAutoRemember(p);
  if (!_depSumBusy && window._sftkProbeLast) _depSummary(p, null, null);   // a tick changed: the dry run's chip speaks for the ticks it ran with
}

// 🔁 duplicate rules: listed when the Duplicate rules choice is Bypass, so the
// panel can say which rules the header passes, per object. Read only — a
// duplicate rule is never switched here.
async function _depDupePauseWire(p) {
  const objects = sftkDeployObjects(p.tree).map(o => o.obj);
  const key = `${p.targetOrg}|${objects.join(',')}`;
  if (!sftkDepPauseNeedsRead(_depDupePause, key)) { await _depAutoAdopt(p, 'dupe', _depDupePause, (_depDupePause.list && _depDupePause.list.rules) || []); _depPausePaint(p); return; }   // a failed read is tried again on the next render; listed whatever the choice is (2026-11-13); _depDupePauseOpts acts only on Bypass
  _depDupePause = { on: true, key, list: null, error: '' };
  _depPausePaint(p);
  try {
    const sess = await getOrgSession(p.targetOrg);
    if (!sess) throw new Error(`${orgLabel(p.targetOrg)} is not open in a Chrome tab — open it in a tab, then press 🔄 Rescan`);
    const list = await sftkDupeRuleList(sess, objects);
    const packed = await _depAutoGet(p);
    // the saved ticks say which objects are bypassed; they count only while the deployment bypasses and at least one is ticked
    if (p.duplicateRules === 'bypass' && packed && packed.kinds && (packed.kinds.dupe || []).length) sftkDepAutoApply('dupe', list.rules || [], _depPauseSkip, packed);
    if (_depDupePause.key === key && _depDupePause.on) { _depDupePause.list = list; _depDupePause.memKey = _depAutoKey(p); }
  } catch (e) { if (_depDupePause.key === key) _depDupePause.error = (e && e.message) || String(e); }
  _depPausePaint(p);
}
// What the run tells the engine and the confirmation about duplicate rules:
// null = Respect (nothing to say); objects = null = bypass everywhere (the
// list could not be read — the old behaviour, said in the confirmation).
function _depDupePauseOpts(p, written) {
  if (p.duplicateRules !== 'bypass') return null;
  const l = _depDupePause.list;
  if (!l) return { objects: null, rules: [], kept: [], unread: _depDupePause.error || 'the rules were not read yet' };
  const { act, kept } = sftkPauseKeep('dupe', l.rules, _depPauseSkip, written);
  return { objects: sftkPauseDupeObjects(l.rules, _depPauseSkip, written), rules: act, kept: kept.map(r => `${r.label} (${r.object})`) };
}

// ── ⏸ pause record-triggered flows during the run (user 2026-09-29) ───────
// An option, off by default ("this or just deploy regularly with flows
// active"). The list is read when the box is ticked, so the user sees exactly
// which flows go off before pressing ▶ Deploy; the run's confirmation lists
// them again; they come back on when the run ends (sftk-flowpause.js).
let _depFlowPause = { on: false, key: '', list: null, error: '' };

async function _depFlowPauseWire(p) {
  const objects = sftkDeployObjects(p.tree).map(o => o.obj);
  const key = `${p.targetOrg}|${objects.join(',')}`;
  const box = eid('dsDepFlowPause');
  // the list is drawn by the ⏸ panel (2026-11-08) — per object, with a tick on every item
  const paint = () => _depPausePaint(p);
  const load = async () => {
    _depFlowPause = { on: true, all: !!(box && box.checked), key, list: null, error: '' };
    paint();
    try {
      const sess = await getOrgSession(p.targetOrg);
      if (!sess) throw new Error(`${orgLabel(p.targetOrg)} is not open in a Chrome tab — open it in a tab, then press 🔄 Rescan`);
      const list = await sftkFlowPauseList(sess, objects);
      // listed up front (2026-11-13): every flow starts UNTICKED — it stays on unless the user ticks it or the box
      // above. A ⏰ scheduled flow does not run on a write: the box above never ticks it (2026-11-10).
      // a box pressed while the list was being read wins over the ticks left here last time (the list was empty then)
      if (_depFlowPause.touched || !sftkDepAutoApply('flow', list.flows || [], _depPauseSkip, await _depAutoGet(p)))   // the ticks left here last time come back
        for (const f of (list.flows || [])) { const k = sftkPauseKey('flow', f); if (f.scheduled || !_depFlowPause.all) _depPauseSkip.add(k); else if (_depFlowPause.touched) _depPauseSkip.delete(k); }
      if (_depFlowPause.key === key && _depFlowPause.on) { _depFlowPause.list = list; _depFlowPause.memKey = _depAutoKey(p); }
    } catch (e) { if (_depFlowPause.key === key) _depFlowPause.error = (e && e.message) || String(e); }
    paint();
  };
  // the box = every record-triggered flow of the list, ticked or unticked at once
  box?.addEventListener('change', () => {
    _depFlowPause.all = box.checked; _depFlowPause.touched = true;
    for (const f of ((_depFlowPause.list && _depFlowPause.list.flows) || [])) { const k = sftkPauseKey('flow', f); if (box.checked && !f.scheduled) _depPauseSkip.delete(k); else _depPauseSkip.add(k); }
    paint();
  });
  if (sftkDepPauseNeedsRead(_depFlowPause, key)) load(); else { await _depAutoAdopt(p, 'flow', _depFlowPause, (_depFlowPause.list && _depFlowPause.list.flows) || []); paint(); }   // also after a failed read — 🔄 Rescan re-renders the page
  _depFlowLeftovers(p);
}

// Flows a run paused and never switched back on (the tab closed mid-run):
// said at the top of the page, with the one button that fixes it.
// A run writes what it switches off into the memory these cards read, and switches it back on itself. So while one runs,
// here or in another Data Studio tab (it holds a lock for the target), there is no leftover and no button: pressed in
// the middle of a run it turned the automation back on under the remaining records (release review 2026-12-19).
const SFTK_PAUSE_LOCK = 'sftk-autopause-';
async function _depPauseBusy(p) {
  if (window._sftkRunActive) return true;
  if (typeof navigator === 'undefined' || !navigator.locks) return false;
  try { return ((await navigator.locks.query()).held || []).some(l => l.name === SFTK_PAUSE_LOCK + _orgKey(p.targetOrg)); } catch (_) { return false; }
}
const _DEP_PAUSE_BUSY = 'A run into this org is in progress and switches its automation back on itself when it ends. Wait for it to finish; if something is still off then, this card lists it again.';
async function _depFlowLeftovers(p) {
  const host = eid('dsDepFlowLeft');
  if (!host || typeof sftkFlowPausedLeftovers !== 'function') return;
  const left = await sftkFlowPausedLeftovers(p.targetOrg);
  if (await _depPauseBusy(p)) { host.innerHTML = ''; return; }
  const names = Object.keys(left);
  if (!names.length) { host.innerHTML = ''; return; }
  host.innerHTML = `<div class="ds-rec-card ds-rec-card-bad"><div class="ds-rec-card-hd"><span class="ds-rec-card-ico">⏸</span><span class="ds-rec-card-title">${names.length} record-triggered flow(s) in ${esc(orgLabel(p.targetOrg))} are still OFF</span></div>
    <div class="ds-rec-card-line">A deployment switched them off and did not get to switch them back on (the page closed during the run): ${names.map(n => `${esc(left[n].label || n)} <span class="ds-subtext">(${esc(left[n].object || '')} · v${esc(String(left[n].version))})</span>`).join(', ')}.</div>
    <div class="ds-rec-card-line"><button class="ds-btn ds-btn-sm ds-btn-primary" id="dsDepFlowLeftOn">▶ Switch them back on</button></div></div>`;
  eid('dsDepFlowLeftOn')?.addEventListener('click', async () => {
    let flows = names.map(n => ({ apiName: n, label: left[n].label || n, object: left[n].object || '', version: left[n].version, defId: left[n].defId || '' }));
    if (await _depPauseBusy(p)) { showToast(_DEP_PAUSE_BUSY, 'warning', 8000); return; }
    const sess = await getOrgSession(p.targetOrg);
    if (!sess) { showToast(`${orgLabel(p.targetOrg)} is not open in a Chrome tab — open it first`, 'warning', 6000); return; }
    // what is active NOW comes first: a flow someone activated since is left at the version it has
    try {
      const now = await sftkFlowPausedStillOff(sess, flows);
      flows = now.off;
      if (now.on.length) showToast(`${now.on.map(f => f.label).join(', ')}: already active in ${orgLabel(p.targetOrg)} — left as ${now.on.length === 1 ? 'it is' : 'they are'}.`, 'info', 8000);
    } catch (e) {
      showToast(`Nothing was changed: the flows of ${orgLabel(p.targetOrg)} could not be read (${(e && e.message) || e}). Press the button again.`, 'error', 9000);
      return;
    }
    if (!flows.length) { _depFlowLeftovers(p); return; }
    const gate = await sftkOrgWriteGate(p.targetOrg, _orgs);
    const sure = await sftkConfirmDestructive({
      title: `▶ Switch ${flows.length} flow(s) back on in ${orgLabel(p.targetOrg)}`, icon: '▶',
      items: flows.map(f => ({ label: `${f.label} (${f.object}) → v${f.version}` })),
      revOverride: { html: 'Each flow is switched back on at the version that was active before the deployment paused it, and re-read.', needsCheckbox: false },
      confirmLabel: '▶ Switch back on',
      production: gate.production ? { label: gate.label } : null,
    });
    if (!sure) return;
    if (await _depPauseBusy(p)) { showToast(_DEP_PAUSE_BUSY, 'warning', 8000); return; }
    const r = await sftkFlowPauseOn(sess, flows);
    showToast(r.failed.length ? `⚠ ${r.done.length} back on; ${r.failed.length} NOT: ${r.failed.join(' · ')} — press the button again, or activate them in Setup of the target (Flows)` : `▶ ${r.done.length} flow(s) back on — verified by re-reading the org`, r.failed.length ? 'error' : 'success', r.failed.length ? 15000 : 7000);
    _depFlowLeftovers(p);
  });
}

// ── ⏸ pause validation rules during the run (campaign 4 phase 4) ─────────────
// The same contract as the flows above (sftk-vrpause.js): an option, OFF by
// default; the rules are listed when it is ticked; they go off after the run's
// one confirmation and back on when it ends; leftovers get a banner.
let _depRulePause = { on: false, key: '', list: null, error: '' };

async function _depRulePauseWire(p) {
  const objects = sftkDeployObjects(p.tree).map(o => o.obj);
  const key = `${p.targetOrg}|${objects.join(',')}`;
  const box = eid('dsDepRulePause');
  const paint = () => _depPausePaint(p);
  const load = async () => {
    _depRulePause = { on: true, all: !!(box && box.checked), key, list: null, error: '' };
    paint();
    try {
      const sess = await getOrgSession(p.targetOrg);
      if (!sess) throw new Error(`${orgLabel(p.targetOrg)} is not open in a Chrome tab — open it in a tab, then press 🔄 Rescan`);
      const list = await sftkVrPauseList(sess, objects, undefined, { light: true });   // names only; the definitions are read just before a switch
      // a box pressed while the list was being read wins over the ticks left here last time (the list was empty then)
      if (_depRulePause.touched || !sftkDepAutoApply('rule', list.rules || [], _depPauseSkip, await _depAutoGet(p)))   // the ticks left here last time come back
        for (const r of (list.rules || [])) { const k = sftkPauseKey('rule', r); if (!_depRulePause.all) _depPauseSkip.add(k); else if (_depRulePause.touched) _depPauseSkip.delete(k); }   // unticked until chosen
      if (_depRulePause.key === key && _depRulePause.on) { _depRulePause.list = list; _depRulePause.memKey = _depAutoKey(p); }
    } catch (e) { if (_depRulePause.key === key) _depRulePause.error = (e && e.message) || String(e); }
    paint();
  };
  box?.addEventListener('change', () => {
    _depRulePause.all = box.checked; _depRulePause.touched = true;
    for (const r of ((_depRulePause.list && _depRulePause.list.rules) || [])) { const k = sftkPauseKey('rule', r); if (box.checked) _depPauseSkip.delete(k); else _depPauseSkip.add(k); }
    paint();
  });
  if (sftkDepPauseNeedsRead(_depRulePause, key)) load(); else { await _depAutoAdopt(p, 'rule', _depRulePause, (_depRulePause.list && _depRulePause.list.rules) || []); paint(); }   // also after a failed read — 🔄 Rescan re-renders the page
  _depRuleLeftovers(p);
}

// Rules a run paused and never switched back on (the tab closed mid-run):
// said at the top of the page, with the one button that fixes it.
async function _depRuleLeftovers(p) {
  const host = eid('dsDepRuleLeft');
  if (!host || typeof sftkVrPausedLeftovers !== 'function') return;
  const left = await sftkVrPausedLeftovers(p.targetOrg);
  if (await _depPauseBusy(p)) { host.innerHTML = ''; return; }
  const ids = Object.keys(left);
  if (!ids.length) { host.innerHTML = ''; return; }
  host.innerHTML = `<div class="ds-rec-card ds-rec-card-bad"><div class="ds-rec-card-hd"><span class="ds-rec-card-ico">⏸</span><span class="ds-rec-card-title">${ids.length} validation rule(s) in ${esc(orgLabel(p.targetOrg))} are still OFF</span></div>
    <div class="ds-rec-card-line">A deployment switched them off and did not get to switch them back on (the page closed during the run): ${ids.map(i => `${esc(left[i].name || i)} <span class="ds-subtext">(${esc(left[i].object || '')})</span>`).join(', ')}. Until they are back on, nothing in that org is validated by them.</div>
    <div class="ds-rec-card-line"><button class="ds-btn ds-btn-sm ds-btn-primary" id="dsDepRuleLeftOn">▶ Switch them back on</button></div></div>`;
  eid('dsDepRuleLeftOn')?.addEventListener('click', async () => {
    const rules = ids.map(i => ({ id: i, name: left[i].name || i, object: left[i].object || '', ...(left[i].pkg ? { pkg: left[i].pkg, fullName: left[i].fullName } : {}) }));   // a packaged rule is read by its full name (2026-11-19)
    if (await _depPauseBusy(p)) { showToast(_DEP_PAUSE_BUSY, 'warning', 8000); return; }
    const gate = await sftkOrgWriteGate(p.targetOrg, _orgs);
    const sure = await sftkConfirmDestructive({
      title: `▶ Switch ${rules.length} validation rule(s) back on in ${orgLabel(p.targetOrg)}`, icon: '▶',
      items: rules.map(r => ({ label: `${r.name} (${r.object})` })),
      revOverride: { html: 'Each rule is switched back on and re-read.', needsCheckbox: false },
      confirmLabel: '▶ Switch back on',
      production: gate.production ? { label: gate.label } : null,
    });
    if (!sure) return;
    if (await _depPauseBusy(p)) { showToast(_DEP_PAUSE_BUSY, 'warning', 8000); return; }
    const sess = await getOrgSession(p.targetOrg);
    if (!sess) { showToast(`${orgLabel(p.targetOrg)} is not open in a Chrome tab — open it first`, 'warning', 6000); return; }
    const r = await sftkVrPauseOn(sess, rules);
    showToast(r.failed.length ? `⚠ ${r.done.length} back on; ${r.failed.length} NOT: ${r.failed.join(' · ')} — press the button again, or activate them in Setup of the target (Object Manager → Validation Rules)` : `▶ ${r.done.length} validation rule(s) back on — verified by re-reading the org`, r.failed.length ? 'error' : 'success', r.failed.length ? 15000 : 6000);
    _depRuleLeftovers(p);
  });
}

// The run, with the rule pause on top of whatever else it was given (the flow
// pause passes its own hooks through here): rules go off AFTER the flows, come
// back on BEFORE them, and again in a finally if the run never reached its end.
async function _depReconcile(p, objType, buckets, opts) {
  const vpAll = _depRulePause.on && _depRulePause.list && _depRulePause.list.rules.length ? _depRulePause.list : null;
  // only the rules on the objects this run writes — the others stay on, and are named in the confirmation
  const written = sftkDeployWrittenObjects(sftkDeployObjects(p.tree), _recSel, _recChildSel);
  const vpKeep = vpAll ? sftkPauseKeep('rule', vpAll.rules, _depPauseSkip, written) : { act: [], kept: [] };   // the ⏸ panel's ticks (2026-11-08)
  const vp = vpAll ? { ...vpAll, rules: vpKeep.act, kept: vpKeep.kept.map(r => `${r.name} (${r.object})`), untouched: vpAll.rules.filter(r => !written.has(r.object)).map(r => `${r.name} (${r.object})`) } : null;
  if (!vp || !vp.rules.length) return runReconcile(p, objType, buckets, opts);
  let pausedR = null, tgtSessR = null, backR = null;
  const resumeR = async () => {
    if (backR || !pausedR || !pausedR.ok || !pausedR.off.length) return backR;
    const sess = (await getOrgSession(p.targetOrg)) || tgtSessR;
    backR = await sftkVrPauseOn(sess, pausedR.off);
    return backR;
  };
  try {
    await runReconcile(p, objType, buckets, { ...(opts || {}), rulePause: vp,
      beforeWrites: async (sess, log) => {
        tgtSessR = sess;
        if (opts && typeof opts.beforeWrites === 'function') { const ok = await opts.beforeWrites(sess, log); if (!ok) return false; }
        // The list on the page was read when it opened. Read again NOW which of the ticked rules are still active,
        // and read each definition fresh (QA 1.1 #7, #43): a rule switched off since stays off — it is not switched
        // back on at the end — and a rule edited since is written back as it is now, with only `active` changed.
        let rules = [], goneR = [];
        try {
          const fresh = await sftkVrPauseList(sess, [...new Set(vp.rules.map(r => r.object))], undefined, { light: true });
          const still = sftkDepRulesStillOn(vp.rules, fresh.rules);
          const read = await sftkVrPauseHydrate(sess, still.go);
          rules = read.filter(r => !sftkDepRuleReadsOff(r));
          goneR = [...still.gone, ...read.filter(sftkDepRuleReadsOff)];
        } catch (e) {
          log('❌', `The run did not start: ${(e && e.message) || e}. No validation rule was switched off and nothing was written.`, 'ds-prog-err');
          if (opts && typeof opts.afterWrites === 'function') { try { await opts.afterWrites(log); } catch (_) { /* its own finally tries again */ } }
          return false;
        }
        if (goneR.length) {
          log('⏸', `${goneR.length} validation rule(s) are no longer active in ${orgLabel(sess.orgUrl)} — switched off or deleted since this page read them: ${goneR.map(r => `${r.name} (${r.object})`).join(', ')}. They are left as they are; the run does not switch them back on.`);
          const goneIds = new Set(goneR.map(r => String(r.id).slice(0, 15)));
          vpAll.rules = vpAll.rules.filter(r => !goneIds.has(String(r.id).slice(0, 15)));   // the panel stops offering them
        }
        if (!rules.length) { log('⏸', 'No ticked validation rule is active any more — none is switched off; the run goes on.'); return true; }
        log('⏸', `Switching off ${rules.length} validation rule(s) in ${orgLabel(sess.orgUrl)}…`);
        pausedR = await sftkVrPauseOff(sess, rules);
        if (!pausedR.ok) {
          log('❌', `Not every validation rule could be switched off, so the run did not start: ${pausedR.failed.join(' · ')}${pausedR.restored.length ? ` — ${pausedR.restored.length} already off switched back on` : ''}${pausedR.restoreFailed.length ? ` — NOT back on: ${pausedR.restoreFailed.join(' · ')}` : ''}`, 'ds-prog-err');
          // whatever the flow option switched off goes back on too — the run is not starting
          if (opts && typeof opts.afterWrites === 'function') { try { await opts.afterWrites(log); } catch (_) { /* its own finally tries again */ } }
          return false;
        }
        log('✅', `${pausedR.off.length} validation rule(s) switched off — verified by re-reading the org; they go back on as soon as the writes end`);
        return true;
      },
      afterWrites: async log => {
        if (pausedR && pausedR.ok && pausedR.off.length) {
          log('▶', `Switching ${pausedR.off.length} validation rule(s) back on…`);
          const r = await resumeR();
          log(r.failed.length ? '⚠' : '✅', r.failed.length
            ? `${r.done.length} back on; NOT: ${r.failed.join(' · ')} — the Deploy page lists them with a button`
            : `${r.done.length} validation rule(s) back on — verified by re-reading the org`, r.failed.length ? 'ds-prog-err' : '');
        }
        if (opts && typeof opts.afterWrites === 'function') await opts.afterWrites(log);
      },
    });
  } finally {
    // the safety net: a run that failed or stopped before its last write
    if (pausedR && pausedR.ok && pausedR.off.length) {
      const r = await resumeR();
      if (r.failed.length) showToast(`⚠ ${r.failed.length} validation rule(s) could NOT be switched back on in ${orgLabel(p.targetOrg)}: ${r.failed.join(' · ')} — the Deploy page lists them with a button to switch them on.`, 'error', 20000);
      else showToast(`▶ ${r.done.length} validation rule(s) back on in ${orgLabel(p.targetOrg)} — verified by re-reading the org`, 'success', 8000);
      if (_currentView === 'deploy') _depRuleLeftovers(p);
    }
  }
}

// ▶ Deploy: as always — or, with ⏸ ticked and flows found, the run pauses them
// after its confirmation and they are switched back on when it returns, in a
// finally (a failed or stopped run switches them back too).
async function _depRun(p, objType, buckets, extra) {
  const go = () => _depRunPaused(p, objType, buckets, extra);
  if (typeof navigator === 'undefined' || !navigator.locks) return go();
  // shared: two tabs may run into one org. Chrome lets go of it when the page is gone (_depPauseBusy reads it).
  try { return await navigator.locks.request(SFTK_PAUSE_LOCK + _orgKey(p.targetOrg), { mode: 'shared' }, go); }
  finally { if (_currentView === 'deploy') { _depFlowLeftovers(p); _depRuleLeftovers(p); } }   // what a run left off shows once its lock is gone
}
async function _depRunPaused(p, objType, buckets, extra) {
  const fpAll = _depFlowPause.on && _depFlowPause.list && _depFlowPause.list.flows.length ? _depFlowPause.list : null;
  // only the flows on the objects this run writes (2026-10-03) — a flow on an object with nothing selected stays on
  const writtenF = sftkDeployWrittenObjects(sftkDeployObjects(p.tree), _recSel, _recChildSel);
  // …and only the ones still ticked in the ⏸ panel (2026-11-08); the rest are named as left ON
  const fpKeep = fpAll ? sftkPauseKeep('flow', fpAll.flows, _depPauseSkip, writtenF) : { act: [], kept: [] };
  const fpNarrow = fpAll ? { ...fpAll, flows: fpKeep.act, kept: fpKeep.kept.map(f => `${f.label} (${f.object})`) } : null;
  const fp = fpNarrow && fpNarrow.flows.length ? fpNarrow : null;
  const dupePause = _depDupePauseOpts(p, writtenF);
  if (!fp) return _depReconcile(p, objType, buckets, { ...(extra || {}), dupePause });
  let paused = null, tgtSess = null, back = null;
  const resume = async () => {
    if (back || !paused || !paused.ok || !paused.off.length) return back;
    const sess = (await getOrgSession(p.targetOrg)) || tgtSess;
    back = await sftkFlowPauseOn(sess, paused.off);
    return back;
  };
  try {
    await _depReconcile(p, objType, buckets, { ...(extra || {}), flowPause: fp, dupePause,
      beforeWrites: async (sess, log) => {
        tgtSess = sess;
        // Read again NOW which of the ticked flows are still active, and at which version (QA 1.1 #43): the list on
        // the page was read when it opened. A flow deactivated since stays off; a flow re-versioned since goes
        // back on at the version that is active now.
        let still;
        try { still = sftkDepFlowsStillOn(fp.flows, (await sftkFlowPauseList(sess, [...new Set(fp.flows.map(f => f.object))])).flows); }
        catch (e) {
          log('❌', `The run did not start: ${(e && e.message) || e}. No flow was switched off and nothing was written.`, 'ds-prog-err');
          return false;
        }
        if (still.gone.length) {
          log('⏸', `${still.gone.length} record-triggered flow(s) are no longer active in ${orgLabel(sess.orgUrl)} — deactivated or deleted since this page read them: ${still.gone.map(f => `${f.label || f.apiName} (${f.object})`).join(', ')}. They are left as they are; the run does not switch them back on.`);
          fpAll.flows = fpAll.flows.filter(f => !still.gone.includes(f));   // the panel stops offering them
        }
        if (still.moved.length) log('⏸', `The active version changed since this page read the flows: ${still.moved.map(m => `${m.label} v${m.from} → v${m.to}`).join(', ')}. Each goes back on at the version that is active now.`);
        for (const g of still.go) { const c = fp.flows.find(f => f.apiName === g.apiName); if (c) c.version = g.version; }   // the page shows the version it will restore
        if (!still.go.length) { log('⏸', 'No ticked flow is active any more — none is switched off; the run goes on.'); return true; }
        log('⏸', `Switching off ${still.go.length} record-triggered flow(s) in ${orgLabel(sess.orgUrl)}…`);
        paused = await sftkFlowPauseOff(sess, still.go);
        if (!paused.ok) {
          log('❌', `Not every flow could be switched off, so the run did not start: ${paused.failed.join(' · ')}${paused.restored.length ? ` — ${paused.restored.length} already off switched back on` : ''}${paused.restoreFailed.length ? ` — STILL OFF: ${paused.restoreFailed.join(' · ')}` : ''}`, 'ds-prog-err');
          return false;
        }
        log('✅', `${paused.off.length} flow(s) switched off — verified by re-reading the org; they go back on as soon as the writes end`);
        return true;
      },
      afterWrites: async log => {
        if (!paused || !paused.ok || !paused.off.length) return;
        log('▶', `Switching ${paused.off.length} record-triggered flow(s) back on…`);
        const r = await resume();
        log(r.failed.length ? '⚠' : '✅', r.failed.length
          ? `${r.done.length} back on; NOT: ${r.failed.join(' · ')} — the Deploy page lists them with a button`
          : `${r.done.length} flow(s) back on at their versions — verified by re-reading the org`, r.failed.length ? 'ds-prog-err' : '');
      },
    });
  } finally {
    // the safety net: a run that failed or stopped before its last write
    if (paused && paused.ok && paused.off.length) {
      const r = await resume();
      if (r.failed.length) showToast(`⚠ ${r.failed.length} flow(s) could NOT be switched back on in ${orgLabel(p.targetOrg)}: ${r.failed.join(' · ')} — the Deploy page lists them with a button to switch them on.`, 'error', 20000);
      else showToast(`▶ ${r.done.length} record-triggered flow(s) back on in ${orgLabel(p.targetOrg)} — verified by re-reading the org`, 'success', 8000);
      if (_currentView === 'deploy') _depFlowLeftovers(p);
    }
  }
}

// PURE. The 🧪 chip next to ▶ Deploy: what the last dry run of exactly this selection said. last =
// window._sftkProbeLast { status, totals, incomplete, net }. 2026-11-15 (live check, network dropped mid dry run):
// the chip read "🧪 dry run: 0 would be refused" — a clean-looking result for a run that reached no record. A dry
// run that stopped says it stopped and how many records it did not reach. Returns { cls, title, text }.
function sftkProbeHint(last) {
  if (!last) return null;
  const t = last.totals || {};
  const n = k => Number(t[k]) || 0, f = v => Number(v).toLocaleString('en-US');
  if (last.incomplete || n('unreached')) {
    // 2026-11-15: with selected records the stopped run never built, the chip names the selected total too
    const never = n('unreached') + n('unbuilt');
    const rest = n('unbuilt') && n('selected') ? `${f(never)} of ${f(n('selected'))} selected record${n('selected') === 1 ? '' : 's'} never checked`
      : n('unreached') ? `${f(n('unreached'))} record${n('unreached') === 1 ? '' : 's'} not reached` : !n('probed') ? 'no record was checked' : 'not every record was checked';
    return { cls: 'ds-rec-tag-fail',
      title: `${last.net ? 'The connection to Salesforce dropped during the dry run. ' : ''}The dry run of these inserts did not finish, so it says nothing about the records it did not reach. Nothing was written. Run 🧪 Dry run again.`,
      text: `🧪 dry run stopped before it finished — ${rest}${n('refused') ? `, ${f(n('refused'))} would be refused` : ''}` };
  }
  if (last.status === 'success') {
    return { cls: 'ds-rec-tag-ins', title: 'A dry run of exactly these inserts: Salesforce accepted every record and rolled the transaction back.',
      text: '🧪 dry run passed — every record would be written' };
  }
  if (!n('probed')) {
    return { cls: 'ds-rec-tag-fail', title: 'The dry run of these inserts checked no record — the run log and History say why. Nothing was written.',
      text: '🧪 dry run: no record was checked' };
  }
  // review 2026-12-12: a dry run that refused nothing and could not check some records read "0 would be refused",
  // under a title that said Salesforce refused some of them
  if (!n('refused') && (n('cascade') + n('deep'))) return { cls: 'ds-rec-tag-fail', title: 'A dry run of exactly these inserts: Salesforce refused none of them, and some records could not be checked. The dry run result names each one and what to do.',
    text: `🧪 dry run: ${f(n('cascade') + n('deep'))} not checked` };
  return { cls: 'ds-rec-tag-fail', title: 'A dry run of exactly these inserts: Salesforce refused some of them. The run log and History name each one.',
    text: `🧪 dry run: ${f(n('refused'))} would be refused${(n('cascade') + n('deep')) ? `, ${f(n('cascade') + n('deep'))} not checked` : ''}` };
}

// ── the action bar: what ▶ Deploy will do, in words ───────────────────────
let _depSumBusy = false;   // the ⏸ panel paints the bar and the bar paints the panel: once each
function _depSummary(p, objTypeOrNull, objByPathOrNull) {
  // the ⏸ panel says which objects the run writes — it follows every tick (2026-11-08)
  _depSumBusy = true;
  try { if (eid('dsDepPausePanel') && typeof _depPausePaint === 'function') _depPausePaint(p); } finally { _depSumBusy = false; }
  const objType = objTypeOrNull || p.tree?.objectType || p.tree?.childSObject || '?';
  const objByPath = objByPathOrNull || Object.fromEntries(sftkDeployObjects(p.tree).map(o => [o.pathKey, o.obj]));
  const s = sftkDeploySelection(_recSel, _recChildSel, objType, objByPath);
  const el = eid('dsDepSummary'), run = eid('dsRecRunBtn');
  // 🧪 the last dry run's verdict rides along while the ticked inserts are the ones it checked
  const last = window._sftkProbeLast;
  const ph = (last && s.total && typeof sftkProbeSelKey === 'function' && last.key === sftkProbeSelKey(p.id, _recSel, _recChildSel) && (last.cond === undefined || last.cond === _depRunCond(p))) ? sftkProbeHint(last) : null;
  const probeHint = ph ? `<span class="ds-rec-tag ${ph.cls} ds-dep-probe-hint" title="${esc(ph.title)}">${esc(ph.text)}</span>` : '';
  if (el) el.innerHTML = s.total ? s.parts.map(x => `<span class="ds-diff-chip">${esc(x)}</span>`).join(' ') + probeHint : '<span class="ds-dep-muted">Nothing selected — tick records above. ▶ Deploy writes only what you select.</span>';
  const pk = sftkDeployProbeKind(ph ? last : null);
  if (run) { const rl = sftkDeployRunLabel(s.total, orgLabel(p.targetOrg), pk); run.disabled = !s.total || !!window._sftkRunActive; run.textContent = rl.text; run.title = rl.title; }
  // the line at the top: what to do next
  const nx = eid('dsDepNext');
  if (nx) {
    const st = sftkDeployNextStep({ running: !!window._sftkRunActive, dupNames: _depDupNames, selected: s.total, probe: pk.kind, out: pk.out, tgt: orgLabel(p.targetOrg) });
    nx.innerHTML = `${st.step ? `<span class="ds-dep-next-step">Step ${st.step} of 4</span>` : ''}<span class="ds-dep-next-text">${esc(st.text)}</span>${st.go ? `<button type="button" class="ds-btn ds-btn-xs ds-dep-next-go" data-dep-go="${esc(st.go)}">${esc(st.goLabel)}</button>` : ''}`;
    nx.dataset.step = String(st.step);
    nx.onclick = e => { const b = e.target.closest('[data-dep-go]'); if (b) _depGo(b.dataset.depGo); };
  }
  _depOptsLinePaint();
  { const od = document.querySelector('.ds-dep-opts'); if (od && !od._sftkOpts) { od._sftkOpts = true; od.addEventListener('change', () => setTimeout(_depOptsLinePaint, 0)); } }
  const probe = eid('dsRecProbeBtn'); if (probe) probe.disabled = !s.total || !!window._sftkRunActive;
  // 🎭 one action for every selected record of every object (owner 2026-11-13). The button speaks for the records
  // the run writes into the target; the chip says what the policy already does to their objects.
  const piiBtn = eid('dsDepPiiSel');
  if (piiBtn) {
    const sc = sftkDeployPiiScope(_recSel, _recChildSel, objType, objByPath);
    const covered = sc.total ? sftkDeployPiiCovered(p.piiPolicy, Object.keys(sc.byObj)) : 0;
    piiBtn.disabled = !sc.total || !!window._sftkRunActive || !!p.ephemeral;
    piiBtn.textContent = sc.total ? `🎭 Blend the ${sc.total.toLocaleString('en-US')} selected` : '🎭 Blend';
    // 🎭 how many of the selected records are marked as not blended (the confirmation counts them again, with the parents a run adds)
    const plainSel = (sc.total && covered && p.piiSalt && typeof sftkRecPiiPlainCount === 'function' && typeof sftkScanPiiCovered === 'function')
      ? sftkRecPiiPlainCount(_depPlainSet(p), Object.entries(sc.byObj).map(([o, ids]) => ({ obj: o, covered: sftkScanPiiCovered(p.piiPolicy, o).length > 0, ids }))) : { total: 0 };
    if (el && plainSel.total) el.insertAdjacentHTML('beforeend', ` <span class="ds-rec-pnote ds-rec-pnote-missing ds-dep-plain-chip" title="${plainSel.total.toLocaleString('en-US')} of the selected records ${plainSel.total === 1 ? 'is' : 'are'} marked as not blended and ${plainSel.total === 1 ? 'is' : 'are'} written to ${esc(orgLabel(p.targetOrg))} with real values (${esc(plainSel.byObj.map(x => x.n.toLocaleString('en-US') + ' ' + x.obj).join(', '))}). To blend them, press 🎭 on their rows, or 🎭 Blend all, in the list they are in.">🎭 ${plainSel.total.toLocaleString('en-US')} not blended · real values</span>`);
    if (el && sc.total && covered) el.insertAdjacentHTML('beforeend', ` <span class="ds-rec-tag ds-dep-pii-chip" title="Fields of the selected objects that are never written as they are — the target gets a blended look-alike value. 🎭 Blend shows and changes them.">🎭 ${covered} field${covered === 1 ? '' : 's'} blended</span>`);
  }
}
