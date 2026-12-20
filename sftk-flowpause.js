// ── Pause record-triggered flows during a deployment (user 2026-09-29) ─────
// "can we also offer to switch record triggered flows if needed? and auto
// switch them on when you are done" — "this or just deploy regularly with
// flows active". An OPTION on the Deploy page, off by default:
//   1. list the ACTIVE record-triggered flows on the objects the deployment
//      writes, in the TARGET org. A flow of an installed managed package is listed with the others, marked with
//      its package: FlowDefinition accepts activeVersionNumber 0 for it and takes its version back (read live
//      2026-12-05 on Animal Shelter Starter, namespace animalshelters: 204, ActiveVersion null, then v32 again);
//   2. after the run's one confirmation, switch them OFF (FlowDefinition
//      activeVersionNumber 0), each re-read before it counts, and remember
//      them on this PC (`sftk_flow_run_paused`) BEFORE the run writes;
//   3. when the run ends — finished, failed or stopped — switch each back ON
//      at the exact version that was active, re-read, and forget it.
// If a flow cannot be confirmed off, the run does not start and the ones
// already off go back on. If the page closes mid-run, the memory stays and
// the Deploy page / Org health say which flows are still off.
//
// Records written while a flow is off are never processed by it later — the
// confirmation says so.
//
// Every write goes through sftkWriteVerified with a History journal; the
// confirmation is the run's own dialog (studio-reconcile.js runReconcile).

const SFTK_FLOWPAUSE_KEY = 'sftk_flow_run_paused';
const SFTK_RT_TRIGGERS = ['RecordAfterSave', 'RecordBeforeSave', 'RecordBeforeDelete'];
// The panel also LISTS the schedule-triggered flows that start on these objects (user 2026-11-10: "לראות שמוצגים גם
// … scheduled triggers של אובייקטים חבילתיים"). A scheduled flow does not run on a write, so it is offered unticked.
const SFTK_PAUSE_TRIGGERS = ['RecordAfterSave', 'RecordBeforeSave', 'RecordBeforeDelete', 'Scheduled'];

function _sftkFpLit(v) { return `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`; }

// PURE. Which listed flows run on the objects this deployment writes.
// defs: FlowDefinitionView rows; objIds: Set of accepted TriggerObjectOrEventId
// values (API names, plus entity Ids of custom objects) → object API name via
// idToObj (Map). Returns { own: [{ apiName, label, defId, verId, object, pkg? }], managed: [label] }.
// A flow of an installed package carries its namespace in apiName (ns__Name: FlowDefinitionView.ApiName has none, and
// the org's own flow may bear the same name) and in pkg. Installed with no namespace to name it by: named, left on.
function sftkFlowPauseSelect(defs, idToObj) {
  const own = [], managed = [];
  for (const d of (defs || [])) {
    if (!d || !d.ApiName || !['RecordAfterSave', 'RecordBeforeSave', 'RecordBeforeDelete', 'Scheduled'].includes(String(d.TriggerType || ''))) continue;   // = SFTK_PAUSE_TRIGGERS (pure: no file constant)
    const obj = idToObj.get(String(d.TriggerObjectOrEventId || ''));
    if (!obj) continue;
    const ns = String(d.NamespacePrefix || '');
    if (d.ManageableState === 'installed' && !ns) { managed.push(`${d.Label || d.ApiName} (${obj})`); continue; }
    const f = { apiName: ns ? `${ns}__${d.ApiName}` : d.ApiName, label: d.Label || d.ApiName, defId: d.DurableId, verId: d.ActiveVersionId, object: obj, scheduled: d.TriggerType === 'Scheduled' };
    if (ns) f.pkg = ns;
    own.push(f);
  }
  own.sort((a, b) => a.object.localeCompare(b.object) || a.label.localeCompare(b.label));
  return { own, managed };
}

// The active record-triggered flows on `objects` in the org of `sess`.
// Returns { flows: [{ apiName, label, defId, version, object }], managed: [label], calls } or throws.
async function sftkFlowPauseList(sess, objects, send) {
  const bg = typeof send === 'function' ? send : sendBg;
  const objs = [...new Set((objects || []).filter(Boolean))];
  if (!objs.length) return { flows: [], managed: [], calls: 0 };
  let calls = 0;
  const idToObj = new Map(objs.map(o => [o, o]));
  const custom = objs.filter(o => /__(c|mdt|e|x|b)$/i.test(o));
  if (custom.length) {
    calls++;
    const ent = await bg({ type: 'SF_QUERY', orgUrl: sess.orgUrl, sid: sess.sid, tooling: true, _silentError: true,
      query: `SELECT QualifiedApiName, DurableId FROM EntityDefinition WHERE QualifiedApiName IN (${custom.map(_sftkFpLit).join(',')})` });
    if (!ent || ent.error) throw new Error(`the custom objects could not be looked up (${(ent && ent.error) || 'no answer'})`);
    for (const r of (ent.records || [])) if (r.DurableId) idToObj.set(r.DurableId, r.QualifiedApiName);
  }
  calls++;
  const defs = await bg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false, _silentError: true,
    query: `SELECT DurableId, ApiName, NamespacePrefix, Label, TriggerType, TriggerObjectOrEventId, ActiveVersionId, ManageableState FROM FlowDefinitionView WHERE IsActive = true AND TriggerType IN (${SFTK_PAUSE_TRIGGERS.map(_sftkFpLit).join(',')})` });
  if (!defs || defs.error) throw new Error(`the org's record-triggered flows could not be listed (${(defs && defs.error) || 'no answer'})`);
  const { own, managed } = sftkFlowPauseSelect(defs.records || [], idToObj);
  if (!own.length) return { flows: [], managed, calls };
  calls++;
  const vers = await bg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: true, _silentError: true,
    query: `SELECT Id, VersionNumber FROM Flow WHERE Id IN (${own.map(f => _sftkFpLit(f.verId)).join(',')})` });
  if (!vers || vers.error) throw new Error(`the active versions could not be read (${(vers && vers.error) || 'no answer'})`);
  const vOf = new Map((vers.records || []).map(v => [v.Id, Number(v.VersionNumber) || 0]));
  const flows = own.map(f => ({ apiName: f.apiName, label: f.label, defId: f.defId, object: f.object, version: vOf.get(f.verId) || 0, scheduled: !!f.scheduled, ...(f.pkg ? { pkg: f.pkg } : {}) }));
  const noVer = flows.filter(f => !f.version);
  if (noVer.length) throw new Error(`the active version of ${noVer.map(f => f.label).join(', ')} could not be read — nothing would bring it back`);
  return { flows, managed, calls };
}

// Read-modify-write of ONE object for every org: two tabs pausing in two orgs at the same moment dropped each
// other's entry, and with it the only record of what to switch back on. One at a time, across tabs (2026-12-20).
async function _sftkFpMemory(mutate, orgKey, strict) {
  const run = async () => {
    let all = {};
    try { all = (await chrome.storage.local.get(SFTK_FLOWPAUSE_KEY))[SFTK_FLOWPAUSE_KEY] || {}; } catch (_) { all = {}; }
    if (typeof mutate === 'function') {
      all[orgKey] = mutate({ ...(all[orgKey] || {}) });
      if (!Object.keys(all[orgKey]).length) delete all[orgKey];
      try { await chrome.storage.local.set({ [SFTK_FLOWPAUSE_KEY]: all }); } catch (e) { if (strict) throw new Error(`this browser could not save which automation is switched off (${(e && e.message) || e}), so nothing was switched off. Free space with “Clear cached org data” in Data Studio → History, then run again`); }
    }
    return all[orgKey] || {};
  };
  if (typeof mutate === 'function' && typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request) return navigator.locks.request('sftk-mem-' + SFTK_FLOWPAUSE_KEY, run);
  return run();
}

// What this PC remembers as paused by a run, still to be switched back on.
async function sftkFlowPausedLeftovers(orgUrl) {
  return _sftkFpMemory(null, sftkOrgKey(orgUrl));
}

// PURE. The flows of a switch-OFF pass that are not confirmed off and yet MAY be off: accepted by Salesforce and not
// shown ON by the re-read, or sent with no clear answer (a timeout, a dropped connection, a 5xx). A definite refusal
// (HTTP 4xx) switched nothing. The flows' twin of sftkVrPauseMaybeOff (hunt 2026-12-19: a failed re-read left flows
// OFF in the target, unremembered, with no undo and no card). → [flow]
function sftkFlowPauseMaybeOff(flows, results) {
  return (flows || []).filter((f, k) => {
    const x = (results || [])[k];
    if (!x || x.ok) return false;
    if (x.accepted) return !(x.verified && x.detail && x.detail.isOn === true);
    if (x.resent === true) return true;
    const t = String(x.text || '');
    if (/HTTP 4[0-9][0-9]/.test(t)) return false;
    return /timed out|timeout|failed to fetch|networkerror|network error|ERR_[A-Z_]+|connection|message port closed|context invalidated|no response|no answer|HTTP 5[0-9][0-9]/i.test(t);
  });
}

// One switch pass: activeVersionNumber = version (0 = off) for each flow, then
// ONE FlowDefinitionView re-read. Returns { done: [flow], failed: [text],
// maybe: [flow] } — maybe (a switch-OFF pass only): not confirmed off, yet possibly off.
async function _sftkFpSwitch(sess, flows, wantOn, journal, send) {
  const bg = typeof send === 'function' ? send : sendBg;
  // confirmed-by: runReconcile's confirmation (the ⏸ step is listed in it) or the Deploy page's ▶ Switch back on dialog
  const batch = await sftkWriteVerifiedAll(flows.map(f => ({
    describe: `${f.label} (${f.object})`,
    write: () => bg({ type: 'SF_PATCH', orgUrl: sess.orgUrl, sid: sess.sid, _silentError: true,
      path: `services/data/v62.0/tooling/sobjects/FlowDefinition/${f.defId}`,
      body: { Metadata: { activeVersionNumber: wantOn ? f.version : 0 } } }),
  })), {
    journal,
    // four at a time (2026-12-11: one after the other took most of an 85 s dry run). Each flow is its own
    // FlowDefinition; the same definition is never written twice at once.
    concurrency: 4, lockOf: (it, k) => `flow:${flows[k].defId}`,
    verifyAll: async results => {
      // read back by the definition's Id: a package flow and the org's own may bear one ApiName (2026-12-05)
      const names = flows.filter((f, k) => results[k] && results[k].accepted).map(f => f.defId);
      if (!names.length) return [];
      const q = await bg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false, _silentError: true,
        query: `SELECT DurableId, ActiveVersionId FROM FlowDefinitionView WHERE DurableId IN (${names.map(_sftkFpLit).join(',')})` });
      if (!q || q.error) throw new Error((q && q.error) || 'no answer');
      const on = new Map((q.records || []).map(r => [r.DurableId, !!r.ActiveVersionId]));
      return flows.map(f => {
        const isOn = on.get(f.defId);
        return { ok: isOn === wantOn, detail: { isOn }, text: isOn === wantOn
          ? `${f.label} (${f.object}): switched ${wantOn ? `back ON at v${f.version}` : 'OFF'} — verified by re-reading the org`
          : `${f.label} (${f.object}): accepted, but the org still reads it ${isOn === undefined ? 'unknown' : isOn ? 'ON' : 'OFF'}` };
      });
    },
  });
  return { done: flows.filter((f, k) => batch.results[k] && batch.results[k].ok), failed: batch.results.filter(r => !r.ok).map(r => r.text),
    maybe: wantOn ? [] : sftkFlowPauseMaybeOff(flows, batch.results) };
}

// ⏸ Switch the flows off for a run. All must be confirmed off, or the ones that
// went off are switched back on at once and ok is false (the run must not start).
async function sftkFlowPauseOff(sess, flows, send) {
  const orgKey = sftkOrgKey(sess.orgUrl);
  const journal = sftkHistoryBegin({ tool: 'Deploy', title: `⏸ ${flows.length} record-triggered flow(s) paused for a deployment — ${orgLabel(sess.orgUrl)}`, orgUrl: sess.orgUrl });
  let r = { done: [], failed: [], maybe: [] };
  // every flow that is off or MAY be off: remembered, given an undo step, and switched back on if the run cannot start
  let touched = [];
  try {
    // remembered BEFORE the first switch (release review 2026-12-19): a page that closed while they were being switched
    // off left them off for every user, with no card, no History entry and nothing that said so. If this PC cannot
    // remember them, nothing is switched off.
    await _sftkFpMemory(m => { for (const x of flows) m[x.apiName] = { version: x.version, defId: x.defId, label: x.label, object: x.object, at: new Date().toISOString() }; return m; }, orgKey, true);
    r = await _sftkFpSwitch(sess, flows, false, journal, send);
    touched = [...r.done, ...(r.maybe || [])];
    // …and the ones that stayed on are forgotten again
    const off = new Set(touched.map(x => x.apiName));
    if (off.size < flows.length) await _sftkFpMemory(m => { for (const x of flows) if (!off.has(x.apiName)) delete m[x.apiName]; return m; }, orgKey);
  } finally {
    await sftkHistoryEnd(journal, {
      undo: touched.length ? { steps: touched.map(f => ({
        describe: `${f.label} (${f.object}): switch back ON at v${f.version}`,
        // verified-by: sftkHistoryUndo runs this step through sftkWriteVerified with the re-read below
        msg: { type: 'SF_PATCH', path: `services/data/v62.0/tooling/sobjects/FlowDefinition/${f.defId}`, body: { Metadata: { activeVersionNumber: f.version } } },
        verify: { query: `SELECT ActiveVersionId FROM FlowDefinitionView WHERE DurableId = ${_sftkFpLit(f.defId)}`, tooling: false, pick: 'records.0', field: 'ActiveVersionId', notNull: true,
          text: { ok: `${f.label}: back ON at v${f.version} — verified by re-reading the org`, bad: `${f.label}: accepted, but the org still reads it OFF` } },
      })), note: (r.maybe || []).length
        ? `the run switches them back on by itself when it ends — use this only if that did not happen. Not confirmed off, but possibly off: ${r.maybe.map(f => f.label).join(', ')}`
        : 'the run switches them back on by itself when it ends — use this only if that did not happen' } : { none: 'no flow was switched off' },
    });
  }
  if (r.failed.length) {
    const back = touched.length ? await sftkFlowPauseOn(sess, touched, send) : { done: [], failed: [] };
    return { ok: false, off: [], failed: r.failed, restored: back.done, restoreFailed: back.failed };
  }
  return { ok: true, off: r.done, failed: [] };
}

// ▶ Switch paused flows back on (the end of a run, or a leftover from a closed
// tab). A flow without defId/version (older memory) is looked up by name.
// The remembered flows that are really off NOW (release review 2026-12-19: the page closed, someone activated v4 in
// Setup, and the button put v3 back). → { off: [flow], on: [flow] }; throws when the org cannot be read — then nothing
// may be written. A flow the org does not know stays in `off`: sftkFlowPauseOn says so by name.
async function sftkFlowPausedStillOff(sess, flows, send) {
  const bg = typeof send === 'function' ? send : sendBg;
  const id15 = v => String(v || '').slice(0, 15);
  const known = flows.filter(f => f.defId), byName = flows.filter(f => !f.defId);
  const bare = f => (f.pkg && String(f.apiName).startsWith(f.pkg + '__') ? String(f.apiName).slice(f.pkg.length + 2) : f.apiName);
  const read = async where => {
    const q = await bg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, _silentError: true,
      query: `SELECT DurableId, ApiName, NamespacePrefix, ActiveVersionId FROM FlowDefinitionView WHERE ${where}` });
    if (!q || q.error) throw new Error((q && q.error) || 'no answer');
    return (q.records || []).filter(r => r.ActiveVersionId);
  };
  const active = [
    ...(known.length ? await read(`DurableId IN (${known.map(f => _sftkFpLit(f.defId)).join(',')})`) : []),
    ...(byName.length ? await read(`ApiName IN (${byName.map(f => _sftkFpLit(bare(f))).join(',')})`) : []),
  ];
  const ids = new Set(active.map(r => id15(r.DurableId)));
  const names = new Set(active.map(r => (r.NamespacePrefix ? r.NamespacePrefix + '__' : '') + r.ApiName));
  const isOn = f => (f.defId ? ids.has(id15(f.defId)) : names.has(f.apiName));
  const on = flows.filter(isOn);
  if (on.length) await _sftkFpMemory(m => { for (const f of on) delete m[f.apiName]; return m; }, sftkOrgKey(sess.orgUrl));
  return { off: flows.filter(f => !isOn(f)), on };
}
async function sftkFlowPauseOn(sess, flows, send) {
  const bg = typeof send === 'function' ? send : sendBg;
  const orgKey = sftkOrgKey(sess.orgUrl);
  const need = flows.filter(f => !f.defId);
  let unread = [];
  if (need.length) {
    const q = await bg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: true, _silentError: true,
      query: `SELECT Id, DeveloperName, NamespacePrefix FROM FlowDefinition WHERE DeveloperName IN (${need.map(f => _sftkFpLit(f.pkg && String(f.apiName).startsWith(f.pkg + '__') ? String(f.apiName).slice(f.pkg.length + 2) : f.apiName)).join(',')})` });
    // A failed read is NOT "the flow is gone" (audit 2026-11-11): the lines below would call it "not found in the org
    // any more" and FORGET it, leaving it switched off with no record. They are reported as NOT switched on and stay
    // in the memory for the next try; the flows that need no lookup still go back on.
    if (!q || q.error) {
      unread = need.map(f => `${f.label || f.apiName}: still OFF and still remembered — it could not be looked up (${(q && q.error) || 'no answer'})`);
      flows = flows.filter(f => f.defId);
    } else {
      const idOf = new Map((q.records || []).map(r => [(r.NamespacePrefix ? r.NamespacePrefix + '__' : '') + r.DeveloperName, r.Id]));
      for (const f of need) f.defId = idOf.get(f.apiName) || '';
    }
  }
  const ready = flows.filter(f => f.defId && f.version);
  const lost = flows.filter(f => !(f.defId && f.version)).map(f => `${f.label || f.apiName}: not found in the org any more — nothing to switch on`);
  const journal = sftkHistoryBegin({ tool: 'Deploy', title: `▶ ${ready.length} record-triggered flow(s) switched back on — ${orgLabel(sess.orgUrl)}`, orgUrl: sess.orgUrl });
  let r = { done: [], failed: [] };
  try {
    r = ready.length ? await _sftkFpSwitch(sess, ready, true, journal, send) : r;
    if (r.done.length || lost.length) await _sftkFpMemory(m => { for (const f of r.done) delete m[f.apiName]; for (const f of flows) if (!(f.defId && f.version)) delete m[f.apiName]; return m; }, orgKey);
  } finally {
    await sftkHistoryEnd(journal, { undo: { none: 'switching them off again is what the deployment option does — run it again, or use ⏻ Flow switches' }, errors: [...lost, ...unread] });
  }
  return { done: r.done, failed: [...r.failed, ...lost, ...unread] };
}

if (typeof window !== 'undefined') {
  window.sftkFlowPauseList = sftkFlowPauseList;
  window.sftkFlowPauseOff = sftkFlowPauseOff;
  window.sftkFlowPauseOn = sftkFlowPauseOn;
  window.sftkFlowPausedLeftovers = sftkFlowPausedLeftovers;
  window.sftkFlowPausedStillOff = sftkFlowPausedStillOff;
}
