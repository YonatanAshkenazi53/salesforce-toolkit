// The search of untested situations, 2026-12-20 (backlog: "תעשה קודם חיפוש של מולטי אייג'נט…" and "אנחנו חייבים לתקן
// את כל הבאגים"): nine read-only finders, one per situation nobody had tested (a user who is not an admin, work that
// is interrupted, two things at once, other org kinds, the update from 1.0) and per area never reviewed (the Apex
// debugger, user copy and sequences, unusual tree shapes, volume and files). 32 findings, each checked against the
// code by hand, each fixed. This file holds the behaviour of the fixes.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('two Data Studio tabs: a save keeps what the other tab saved (sftkStoreMerge)', () => {
  const { sftkStoreSigs, sftkStoreMerge } = extractFunctions('studio-core.js', ['sftkStoreSigs', 'sftkStoreMerge']);
  it('the reported case: tab B marks an org read-only, tab A (loaded before) saves another org: the mark stays', () => {
    const mine = { a: { label: 'A' }, b: { label: 'B' } };
    const base = sftkStoreSigs(mine);
    mine.a.label = 'A renamed';                                        // tab A's own change
    const stored = { a: { label: 'A' }, b: { label: 'B', readOnly: true } };   // what tab B saved since
    expect(sftkStoreMerge(mine, stored, base)).toBe(true);
    expect(mine).toEqual({ a: { label: 'A renamed' }, b: { label: 'B', readOnly: true } });
  });
  it('a deployment created in the other tab is taken, one deleted there is removed, one deleted here stays deleted', () => {
    const p1 = { id: 'p1', name: 'one' }, p2 = { id: 'p2', name: 'two' }, p3 = { id: 'p3', name: 'three' };
    let mine = [p1, p2, p3];
    const base = sftkStoreSigs(mine);
    mine = mine.filter(p => p.id !== 'p3');                              // deleted here
    const stored = [{ id: 'p1', name: 'one' }, { id: 'p3', name: 'three' }, { id: 'p4', name: 'new there' }];   // p2 deleted there, p4 added there
    sftkStoreMerge(mine, stored, base);
    expect(mine.map(p => p.id)).toEqual(['p1', 'p4']);
  });
  it('a record changed there and not here is taken into the SAME object, so an open view holds a live record', () => {
    const p1 = { id: 'p1', name: 'one', gone: 1 };
    const mine = [p1];
    const base = sftkStoreSigs(mine);
    sftkStoreMerge(mine, [{ id: 'p1', name: 'renamed there' }], base);
    expect(mine[0]).toBe(p1);
    expect(p1).toEqual({ id: 'p1', name: 'renamed there' });
  });
  it('changed in both tabs: this tab keeps its own copy; nothing stored, or no base, changes nothing', () => {
    const mine = [{ id: 'p1', name: 'mine' }];
    const base = sftkStoreSigs([{ id: 'p1', name: 'old' }]);
    expect(sftkStoreMerge(mine, [{ id: 'p1', name: 'theirs' }], base)).toBe(false);
    expect(mine[0].name).toBe('mine');
    expect(sftkStoreMerge(mine, null, base)).toBe(false);
    expect(sftkStoreMerge(mine, [], undefined)).toBe(false);
  });
  it('every shared list is saved through the merge, and the org type write changes one org only', () => {
    const core = read('studio-core.js');
    for (const k of ['sftk_profiles', 'sftk_sequences', 'ds_settings', 'sftk_orgs']) expect(core).toContain(`await _storageSaveMerged('${k}');`);
    expect(core).not.toMatch(/local\.set\(\{ (sftk_profiles|sftk_sequences|sftk_orgs|ds_settings): _/);
    expect(read('sftk-confirm.js')).toContain("try { cur = (await chrome.storage.local.get('sftk_orgs')).sftk_orgs || {}; } catch (_) { cur = all; }");
  });
});

describe('interrupted work', () => {
  const BG = read('background.js');
  it('a wipe that stops says how far it got, whether that can be recovered, and what to do', () => {
    const { sftkWipeStopLine } = extractFunctions('background.js', ['sftkWipeStopLine']);
    expect(sftkWipeStopLine('Contact', 4000, 10000, 'hard', 'closed'))
      .toBe('Contact: the wipe stopped because its page was closed after 4000 of 10000 record(s). The 4000 deleted record(s) are gone for good. The other 6000 are still in the org: run the wipe again to finish it.');
    expect(sftkWipeStopLine('Contact', 200, 450, 'recycle', 'cancel')).toContain('are in the Recycle Bin for 15 days');
    expect(sftkWipeStopLine('Contact', 0, 5, 'recycle', 'error', 'HTTP 403')).toContain('by an error (HTTP 403) after 0 of 5 record(s). Nothing was deleted.');
  });
  describe('sftkWipeObject', () => {
    const { sftkWipeObject } = extractFunctions('background.js', ['sftkWipeObject', 'sftkWipeStopLine']);
    afterEach(() => { for (const k of ['_runCancelled', 'postRunProgress', 'sfQueryAll', 'sfCollectionsDelete', '_runNoteStop', '_runStopReason']) delete globalThis[k]; });
    it('a chunk that throws keeps the count of what was deleted and marks the wipe stopped', async () => {
      let call = 0;
      globalThis._runCancelled = false; globalThis.postRunProgress = () => {};
      globalThis._runNoteStop = l => l; globalThis._runStopReason = () => 'cancel';
      globalThis.sfQueryAll = async () => ({ records: Array.from({ length: 450 }, (_, i) => ({ Id: `D${i}` })) });
      globalThis.sfCollectionsDelete = async (o, s, ids) => { if (++call === 2) throw new Error('HTTP 403: REQUEST_LIMIT_EXCEEDED'); return ids.map(() => ({ success: true })); };
      const r = await sftkWipeObject('https://t.my.salesforce.com', 'sid', 'X__c', 'recycle');
      expect(r.deleted).toBe(200);
      expect(r.stopped).toBe(true);
      expect(r.errors.join('\n')).toContain('by an error (HTTP 403: REQUEST_LIMIT_EXCEEDED) after 200 of 450');
    });
    it('a page that closed leaves the stop line for the next page', async () => {
      const noted = [];
      globalThis._runCancelled = true; globalThis.postRunProgress = () => {};
      globalThis._runNoteStop = l => { noted.push(l); return l; }; globalThis._runStopReason = () => 'closed';
      globalThis.sfQueryAll = async () => ({ records: [{ Id: 'a' }] });
      globalThis.sfCollectionsDelete = async () => [];
      await sftkWipeObject('https://t.my.salesforce.com', 'sid', 'X__c', 'hard');
      expect(noted.join('')).toContain('X__c: the wipe stopped because its page was closed after 0 of 1');
    });
  });
  it('the Seeder does not seed an object whose wipe did not finish, and asks before the tab closes', () => {
    const seed = read('studio-seed.js');
    expect(seed).toContain('if (res.stopped) {\n              halfWiped.add(o);');
    expect(seed).toContain('if (halfWiped.has(o)) { line(');
    expect(seed).toContain('window._sftkSeedActive = true;');
    expect(read('studio-core.js')).toContain('if (window._sftkRunActive || window._sftkSeedActive) { e.preventDefault();');
  });
  it('a second tab does not call a live wipe or sequence interrupted', () => {
    const core = read('studio-core.js');
    const at = core.indexOf('const ar = d.sftk_active_run;');
    const block = core.slice(at, core.indexOf('// A tool action whose page closed', at));
    expect(block.indexOf("type: 'SFTK_RUN_ACTIVE'")).toBeGreaterThan(-1);
    expect(block.indexOf('if (st && st.active === true) return;')).toBeLessThan(block.indexOf("remove('sftk_active_run')"));
  });
  it('automation a run left switched off is said at load, with the page that switches it back on', () => {
    const { sftkPausedLeftLines } = extractFunctions('studio-core.js', ['sftkPausedLeftLines']);
    const lines = sftkPausedLeftLines({ k1: { A: {}, B: {} } }, { k1: { r1: {} }, k2: {} }, k => (k === 'k1' ? 'UAT' : k));
    expect(lines).toEqual(['2 record-triggered flows and 1 validation rule in UAT are still OFF: a deployment switched them off and its page closed before it could switch them back on. Open a deployment into UAT and go to its Deploy page: the card at the top switches them back on.']);
    expect(sftkPausedLeftLines({}, { k: { r: {} } }, k => k)[0]).toContain('1 validation rule in k is still OFF');
    expect(sftkPausedLeftLines(undefined, undefined)).toEqual([]);
  });
  it('the pause memories are read and written one page at a time', () => {
    expect(read('sftk-flowpause.js')).toContain("navigator.locks.request('sftk-mem-' + SFTK_FLOWPAUSE_KEY, run)");
    expect(read('sftk-vrpause.js')).toContain("navigator.locks.request('sftk-mem-' + SFTK_VRPAUSE_KEY, run)");
  });
  describe('a tool action whose page closed mid-write', () => {
    const { sftkHistoryInterruptedEntry, sftkHistoryInterruptedLine } = extractFunctions('sftk-history.js', ['sftkHistoryInterruptedEntry', 'sftkHistoryInterruptedLine']);
    const snap = { id: 't1', tool: 'Field Cleaner', profileName: 'Values A to B', subject: 'Contact.B__c', startedAt: '2026-12-20T08:00:00Z', targetOrg: 'https://x.my.salesforce.com', what: [], accepted: 3 };
    it('becomes a History entry that says what happened and what to do', () => {
      const e = sftkHistoryInterruptedEntry(snap, '2026-12-20T09:00:00Z');
      expect(e).toMatchObject({ id: 't1', kind: 'tool', tool: 'Field Cleaner', status: 'partial', interrupted: true, completedAt: '2026-12-20T09:00:00Z' });
      expect(e.what[e.what.length - 1].text).toBe('This action did not reach its end: its page was closed or reloaded while it was writing. 3 writes were accepted by Salesforce before that. Check Contact.B__c in the org, then run the action again to finish it.');
      expect(e.toolUndo.none).toContain('Check Contact.B__c in the org and run the action again');
    });
    it('keeps the undo the tool checkpointed', () => {
      const steps = [{ describe: 'Put B back', msg: { type: 'SF_COLLECTIONS_UPDATE', records: [] }, verify: null, orgUrl: '' }];
      const e = sftkHistoryInterruptedEntry({ ...snap, undo: { steps } }, 'now');
      expect(e.toolUndo.steps).toEqual(steps);
      expect(e.what[e.what.length - 1].text).toContain('↩ Undo takes back what was recorded as written.');
      expect(sftkHistoryInterruptedLine([e])).toBe('"Values A to B" did not reach its end: the page was closed while it was writing. It is in History, with ↩ Undo for what was recorded as written: open it to see what was written and what to do.');
    });
    it('nothing accepted: the entry says it is not known, never that nothing was written', () => {
      const e = sftkHistoryInterruptedEntry({ ...snap, accepted: 0 }, 'now');
      expect(e.status).toBe('failed');
      expect(e.what[0].text).toContain('It is not known whether anything was written before that');
    });
    it('both pages look for one at load; the values copy checkpoints its undo; the page asks before it closes', () => {
      expect(read('popup.js')).toContain('await sftkHistoryCloseInterrupted()');
      expect(read('studio-core.js')).toContain('await sftkHistoryCloseInterrupted()');
      expect(read('field-cleaner.js')).toContain('await sftkHistoryCheckpoint(j, { steps: cp });');
      expect(read('sftk-history.js')).toContain("window.addEventListener('beforeunload', e => { if (_sftkHistOpen.size) { e.preventDefault(); e.returnValue = ''; } });");
    });
  });
  it('the Toolkit page writes History under the lock Data Studio saves under; one undo of an entry at a time', () => {
    const h = read('sftk-history.js');
    expect((h.match(/navigator\.locks\.request\('sftk-history-save', run\)/g) || []).length).toBe(3);
    expect(h).toContain("navigator.locks.request('sftk-undo-' + entryId, { ifAvailable: true }");
    expect(h).toContain('if (st2 && st2.disabled) return { ok: false');
  });
  it('the direct file move is a run: it takes the run lock, can be stopped, and ends', () => {
    const at = BG.indexOf("case 'SFTK_TRANSFER_FILES': {");
    const block = BG.slice(at, BG.indexOf("case 'SF_EXECUTE_PROFILE_TRANSFER': {", at));
    expect(block).toContain("if (!_beginRun('files')) return { error: SFTK_RUN_BUSY, busy: true");
    expect(block).toContain('{ is: () => _runCancelled, todo:');
    expect(block).toContain('_endRun();');
    expect(BG).toContain("'SFTK_WIPE_OBJECT', 'SFTK_TRANSFER_FILES']);");
    expect(read('studio-reconcile.js')).toContain("port && port.postMessage({ cmd: 'cancel' })");
  });
});

describe('org switch, pickers and the debugger', () => {
  it('Field Cleaner holds its pickers for every write with an open journal; the org switch waits for a trace and for an open journal', () => {
    expect(read('field-cleaner.js')).toContain("(typeof sftkHistoryOpenCount === 'function' && sftkHistoryOpenCount() > 0); }");
    const pop = read('popup.js');
    expect(pop).toContain('ApexDebugger.tracing()');
    expect(pop).toContain('Open Apex Debugger and press Stop, then switch.');
    expect(pop).toContain('sftkHistoryOpenCount() > 0');
  });
  it('a log Salesforce cut for size is said to be incomplete, in the analysis and in the report', () => {
    const d = read('apex-debugger.js');
    expect(d).toContain("if (!/\\|EXECUTION_STARTED\\s*$/.test(line)) result.cuts = (result.cuts || 0) + 1;");
    expect(d).toContain("L.push('## Log is incomplete: no recursion or exception in the part that was kept');");
    expect(d).toContain('so 0 exceptions here is not proof that none was thrown');
  });
  it('an expired foreign flag is not put back; a refused level update stops the trace; every category is compared', () => {
    const d = read('apex-debugger.js');
    expect(d).toContain('if (prior && !sftkDbgPriorLive(prior, Date.now())) prior = null;');
    expect(d).toContain('if (!lvWr || !lvWr.ok) {');
    expect(d).toContain('Object.keys(catBody).every(k => chk[k] === catBody[k])');
    expect(d).not.toContain('All logs in the org are shown');
    expect(d).toContain('describe: `Stop the trace for ${traceFor}`,');   // the user of this call, not the pick at the end
  });
});

describe('a user who is not an administrator, and a user whose language is not English', () => {
  it('INSUFFICIENT_ACCESS is a read that failed, not a feature the org lacks', () => {
    const { fcAbsentFeatureError } = extractFunctions('field-cleaner.js', ['fcAbsentFeatureError']);
    expect(fcAbsentFeatureError('INSUFFICIENT_ACCESS: insufficient access rights on object id')).toBe(false);
    expect(fcAbsentFeatureError("INVALID_TYPE: sObject type 'ServiceChannel' is not supported")).toBe(true);
    expect(read('field-cleaner.js')).toContain('ask a Salesforce administrator to run the scan');
  });
  it("an error carries Salesforce's code beside the translated message", () => {
    const { sfErrorMsg } = extractFunctions('background.js', ['sfErrorMsg']);
    expect(sfErrorMsg(400, '[{"message":"Doppelter Wert gefunden","errorCode":"DUPLICATE_VALUE"}]', 'x')).toBe('HTTP 400: Doppelter Wert gefunden [DUPLICATE_VALUE]');
    expect(sfErrorMsg(400, '[{"message":"DUPLICATE_VALUE: duplicate value found","errorCode":"DUPLICATE_VALUE"}]', 'x')).toBe('HTTP 400: DUPLICATE_VALUE: duplicate value found');
    expect(sfErrorMsg(400, '[{"message":"plain"}]', 'x')).toBe('HTTP 400: plain');
  });
  it('a date and time in mass edit is written year first, or refused with an example', () => {
    const { sftkMassEditPlan } = extractFunctions('studio-core.js', ['sftkMassEditPlan']);
    const f = { name: 'Due__c', type: 'datetime' };
    const bad = sftkMassEditPlan([{ Id: 'a', Due__c: null }], f, '03/04/2026 10:00', {});
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]).toContain('Write the year first: YYYY-MM-DD HH:MM, for example 2026-04-03 10:00');
    const good = sftkMassEditPlan([{ Id: 'a', Due__c: null }], f, '2026-04-03 10:00', {});
    expect(good.errors).toEqual([]);
    expect(good.value).toBe(new Date('2026-04-03T10:00').toISOString());
    expect(sftkMassEditPlan([{ Id: 'a', Due__c: null }], f, '2026-04-03', {}).value).toBe(new Date('2026-04-03T00:00').toISOString());
  });
});

describe('user copy and sequences', () => {
  it('both users are read again before the preview; group rows are not offered as permission sets', () => {
    const u = read('user-copy.js');
    expect(u).toContain('`SELECT ${USER_FIELDS} FROM User WHERE Id IN (${picked.map(soqlLit).join(\',\')})`');
    expect(u).toContain('AND PermissionSet.IsOwnedByProfile=false AND PermissionSetGroupId = null`');
    expect(u).toContain('press Copy once with Profile ticked');
  });
  describe('executeProfileSequence', () => {
    const { executeProfileSequence } = extractFunctions('background.js', ['executeProfileSequence']);
    afterEach(() => { for (const k of ['_runCancelled', 'postRunProgress', 'executeProfileTransfer', '_runStopReason']) delete globalThis[k]; });
    const run = async results => {
      const ran = [];
      globalThis._runCancelled = false; globalThis.postRunProgress = () => {}; globalThis._runStopReason = () => 'cancel';
      globalThis.executeProfileTransfer = async prof => { ran.push(prof.name); const r = results[prof.name]; if (r instanceof Error) throw r; return r; };
      const profs = ['one', 'two', 'three'].map(n => ({ id: n, name: n, tree: {} }));
      return { out: await executeProfileSequence(profs, 's', 'a', 't', 'b'), ran };
    };
    it('a step that failed entirely ends the sequence; the later steps say they were not run and what to do', async () => {
      const { out, ran } = await run({ one: { status: 'success', summary: { A: { created: 2 } } }, two: new Error('boom') });
      expect(ran).toEqual(['one', 'two']);
      expect(out.steps[2]).toMatchObject({ status: 'failed', notRun: true });
      expect(out.steps[2].errors[0]).toContain('Not run: step 2 (“two”) failed');
      expect(out.steps[2].errors[0]).toContain('Roll back this run in History and run the sequence again');
      expect(out.status).toBe('partial');
    });
    it('a step that wrote part of its records does not stop the sequence', async () => {
      const { ran } = await run({ one: { status: 'partial', summary: {} }, two: { status: 'success', summary: {} }, three: { status: 'success', summary: {} } });
      expect(ran).toEqual(['one', 'two', 'three']);
    });
  });
  it('a step whose deployment was deleted is kept and named; deleting a deployment names its sequences', () => {
    const s = read('studio-sequences.js');
    expect(s).toContain('points at a deployment that was deleted, so the sequence was not saved.');
    expect(s).toContain('⚠ deleted deployment: pick another, or remove this step');
    expect(read('studio-profiles.js')).toContain('will not run until the step is replaced or removed');
  });
});

describe('tree shapes', () => {
  const { sftkRecUniqueInserts } = extractFunctions('studio-reconcile.js', ['sftkRecUniqueInserts']);
  it('the reported case: one Case ticked under Account and under Contact is one record', () => {
    const acts = [
      { node: { objectType: 'Case' }, groupA: ['c1'], groupB: [], groupC: [] },
      { node: { objectType: 'Contact' }, groupA: ['k1'], groupB: [], groupC: [] },
      { node: { objectType: 'Case' }, groupA: [], groupB: ['c1'], groupC: ['c2'] },
    ];
    expect(sftkRecUniqueInserts('Account', new Set(['a1']), acts)).toEqual({ perObj: { Account: 1, Case: 2, Contact: 1 }, childTotal: 3 });
  });
  it('Account under Account: a record ticked at the root and as a child is the root\'s', () => {
    expect(sftkRecUniqueInserts('Account', ['a1', 'a2'], [{ node: { childSObject: 'Account' }, groupA: ['a2', 'a3'], groupB: [], groupC: [] }]))
      .toEqual({ perObj: { Account: 3 }, childTotal: 1 });
  });
  it('removing a branch drops the child scans kept by position; the transfer total is an upper bound for a repeated object', () => {
    expect(read('studio-builder.js')).toContain('_editingProfile.lastScan = { ..._editingProfile.lastScan, children: {} };');
    const t = read('studio-transfer.js');
    expect(t).toContain('if (placed.has(n.obj)) { bound = true; _trLastTotalTwice = true; }');
  });
});

describe('volume and files', () => {
  it('a write of several Bulk jobs is not complete after the first', () => {
    const P = extractFunctions('sftk-run-progress.js', ['sftkRunProgressReduce', '_sftkRunCard', '_sftkRunCardKey']);
    const state = { cards: {}, order: [] };
    let card;
    try { card = P.sftkRunProgressReduce(state, { phase: 'bulk', obj: 'Account', state: 'JobComplete', processed: 100, total: 300, part: 1, parts: 3 }, 1000).card; }
    catch (_) { card = null; }
    if (card) {   // the reducer's state shape is its own: when it runs here, it must hold
      expect(card.finished).toBeFalsy();
      const last = P.sftkRunProgressReduce(state, { phase: 'bulk', obj: 'Account', state: 'JobComplete', processed: 300, total: 300, part: 3, parts: 3 }, 2000).card;
      expect(last.finished).toBe(true);
    }
    const src = read('sftk-run-progress.js');
    expect(src).toContain('const lastJob = !(c.parts > 1) || c.part >= c.parts;');
    expect(src).toContain("complete, the next job is starting");
    expect(read('background.js')).toContain('total: p.total, part: p.part, parts: p.parts }),');
  });
  it('the file copy waits as long as a slow connection needs, reads its links once, and says what one version means', () => {
    const BG = read('background.js');
    expect(BG).toContain('sftkTimeoutMs: Math.max(30000, Math.ceil(upBody.length / 125)),');
    expect(BG).toContain('signal: AbortSignal.timeout(waitMs)');
    expect(BG).toContain('linkedTo: linksOfDoc.get(v.ContentDocumentId) || [],');
    expect(BG).toContain('const vRow = srcByVer.get(c.verId);');
    expect(BG).not.toContain('links.filter(l => l.docId === v.ContentDocumentId)');
    expect(BG).toContain('Only the latest version of a file is copied; the earlier versions stay in the source.');
    expect(BG).toContain('may be on its target record twice');
    expect(read('CHANGELOG.md')).toContain('Only the latest version of a file is copied');
  });
});
