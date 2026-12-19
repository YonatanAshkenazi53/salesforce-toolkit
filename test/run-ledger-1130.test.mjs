// The run ledger (owner 2026-11-30: "if it will crash, can we continue from where it failed?" / "or roll it back?"):
// a run is in History before its first write, and an entry left running is closed as an interrupted run.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const REC = read('studio-reconcile.js'), CORE = read('studio-core.js'), HIST = read('studio-history.js'), BG = read('background.js');
const slice = (src, name) => { const i = src.indexOf('function ' + name + '('); if (i < 0) throw new Error(name); let d = 0, j = src.indexOf('{', i); for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); } throw new Error(name); };
const L = new Function(slice(REC, 'sftkRunLedgerEntry') + ';' + slice(REC, 'sftkRunLedgerDrop') + ';' + slice(CORE, 'sftkRunLedgerClose') + '; return { sftkRunLedgerEntry, sftkRunLedgerDrop, sftkRunLedgerClose };')();
const profile = { id: 'p1', name: 'Vol Items', sourceOrg: 'https://a.my.salesforce.com', targetOrg: 'https://b.my.salesforce.com' };
const entry = () => L.sftkRunLedgerEntry({ id: 'run_1', profile, startedAt: '2026-11-30T10:00:00.000Z', undo: { evidenceId: 'run_1', status: 'ok', objects: ['Vol_Item__c'] }, selected: { '': ['a', 'b'] } });

describe('the entry written before the first write', () => {
  it('carries the restore point, what was ticked and both orgs, and is marked running', () => {
    const e = entry();
    expect(e).toMatchObject({ id: 'run_1', kind: 'reconcile', running: true, status: 'running', profileId: 'p1', targetOrg: profile.targetOrg, startedAt: '2026-11-30T10:00:00.000Z' });
    expect(e.undo.evidenceId).toBe('run_1');
    expect(e.selected['']).toEqual(['a', 'b']);
  });
  it('is written before the counters of the run exist, and replaced at the end', () => {
    const push = REC.indexOf('_history.push(sftkRunLedgerEntry('), save = REC.indexOf('await storageSaveHistory()', push), first = REC.indexOf('const counts = { inserted: 0', push);
    expect(push).toBeGreaterThan(REC.indexOf('await sftkUndoCaptureForRun({ evidenceId: runId'));
    expect(save).toBeGreaterThan(push); expect(first).toBeGreaterThan(save);
    expect(REC).toContain("sftkRunLedgerDrop(_history, runId);   // the entry written before the first write gives way to the full one\n  _history.push({");
  });
  it('a dry run writes no such entry, and a run refused as busy takes its own away', () => {
    expect(REC).toContain("_history.push(sftkRunLedgerEntry(");
    expect(REC).toMatch(/if \(!PROBE\) \{\s+sftkRunLockTake\(runId\);[^\n]*\n\s+_history\.push\(sftkRunLedgerEntry\(/);
    expect(REC).toContain('if (sftkRunLedgerDrop(_history, runId)) { try { await storageSaveHistory(); }');
  });
  it('drop takes out only the running entry of that run', () => {
    const h = [{ id: 'run_0', status: 'success' }, entry(), { id: 'run_1', status: 'success' }];
    expect(L.sftkRunLedgerDrop(h, 'run_1')).toBe(true);
    expect(h.map(x => x.status)).toEqual(['success', 'success']);
    expect(L.sftkRunLedgerDrop(h, 'run_1')).toBe(false);
  });
});

describe('an entry left running is an interrupted run', () => {
  it('keeps its restore point and what was ticked, and says its counts were not saved', () => {
    const h = [{ id: 'run_0', status: 'success' }, entry()];
    const closed = L.sftkRunLedgerClose(h, '2026-11-30T11:00:00.000Z', '');
    expect(closed).toHaveLength(1);
    expect(h[1]).toMatchObject({ status: 'partial', stopped: 'interrupted', countsLost: true, completedAt: '2026-11-30T11:00:00.000Z' });
    expect(h[1].running).toBeUndefined();
    expect(h[1].undo.evidenceId).toBe('run_1'); expect(h[1].selected['']).toEqual(['a', 'b']);
    expect(h[1].errors[0]).toMatch(/^ℹ This run did not reach its end/);
    expect(L.sftkRunLedgerClose(h, 'x', '')).toHaveLength(0);
  });
  it('a run whose page closed carries the stop line of the engine', () => {
    const h = [entry()];
    L.sftkRunLedgerClose(h, 'now', 'Vol_Item__c: 4,000 of 50,000 written');
    expect(h[0].stopped).toBe('closed'); expect(h[0].errors[0]).toContain('4,000 of 50,000 written');
  });
  it('the page asks the worker whether a run is still writing before it closes one', () => {
    expect(BG).toContain("case 'SFTK_RUN_ACTIVE':"); expect(BG).toContain('return { active: _runActive === true };');
    expect(CORE).toContain("const st = await _sendBgOne({ type: 'SFTK_RUN_ACTIVE' });");
    expect(CORE).toContain('if (st && st.active === true) { if (tries > 0) setTimeout(() => _ledgerClose(tries - 1), 5000); return; }');
  });
  it('History says what happened and what to do, and offers nothing on a run still writing', () => {
    expect(HIST).toContain("if (run && run.running === true) return [];");
    expect(HIST).toContain('How many records it wrote was not saved; they are in ${tgt}. Salesforce finishes a Bulk upload it had already received, so give it a few minutes; then ↩ Roll back takes back what the run wrote, ▶ Continue deploys what is left.');
    expect(HIST).toContain("run.running === true ? '⏳ in progress'");
  });
});
