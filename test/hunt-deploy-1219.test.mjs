// Deployment engine and Deploy page findings of the hunt of 2026-12-19.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const RC = read('studio-reconcile.js'), BG = read('background.js');
const { sftkFriendlyError } = extractFunctions('sftk-friendly-error.js', ['sftkFriendlyError']);
const R = extractFunctions('studio-reconcile.js', ['sftkProbeSelKey', 'sftkRunRestoreNote', 'sftkSameWritten', 'sftkRunDrawers', 'sftkRunResult', 'sftkRunRefusalTodo']);
const D = extractFunctions('studio-deploy.js', ['sftkDeployProbeKind']);

describe('a files copy that failed is an error, a files note is a note', () => {
  it.each(['Account: 📎 files pass failed: timeout', 'insert: Account: 📎 files NOT copied for 3 record(s) — x', 'Account: 📎 link failed for "a.pdf": no access', 'Account: 📎 file "a.pdf" failed: STORAGE_LIMIT_EXCEEDED'])('%s', l => expect(sftkFriendlyError(l).kind).toBe('error'));
  it.each(['ℹ Account: 📎 files — 3 copied, 3 link(s) created, 0 already present (checksum match), 0 failed.', 'ℹ Account: 📎 files NOT transferred — a PII policy is active', '🔗 Contact: 4 of 9 hand-picked record(s) are NOT in this run'])('%s', l => expect(sftkFriendlyError(l).kind).toBe('note'));
});
describe('sftkProbeSelKey', () => {
  const s = (...a) => new Set(a);
  it('changes with every ticked action, not with order or empty sets', () => {
    const base = R.sftkProbeSelKey('p', { push: s('b', 'a'), overwrite: s() }, {});
    expect(R.sftkProbeSelKey('p', { push: s('a', 'b') }, { 'X': { push: s(), relink: s() } })).toBe(base);
    expect(R.sftkProbeSelKey('p', { push: s('a', 'b'), overwrite: s('c') }, {})).not.toBe(base);
    expect(R.sftkProbeSelKey('p', { push: s('a', 'b') }, { X: { push: s(), relink: s('r') } })).not.toBe(base);
  });
});
describe('what a dry run could not check is not "left out"', () => {
  it('earlier records are taken out of the cascade', () => {
    expect(D.sftkDeployProbeKind({ status: 'partial', totals: { probed: 10, refused: 0, cascade: 4, earlier: 4 } })).toEqual({ kind: 'refused', out: 0, refused: 0, cascade: 0 });
    expect(D.sftkDeployProbeKind({ status: 'partial', totals: { probed: 10, refused: 1, cascade: 5, earlier: 3 } }).out).toBe(3);
  });
});
describe('sftkSameWritten', () => {
  it.each([['2026-10-14T09:30:00.000+0000', '2026-10-14T09:30:00.000Z', true], ['2026-10-14T09:30:00.000+0000', '2026-10-14T09:31:00.000Z', false],
    ['a\r\nb', 'a\nb', true], [null, '', true], [null, 'x', false], [5, '5', true], ['2026-10-14', '2026-10-15', false], ['Dan', 'dan', false]])('%s / %s', (a, b, w) => expect(R.sftkSameWritten(a, b)).toBe(w));
});
describe('the confirmation says whether there is a way back', () => {
  it('restore points off', () => { const n = R.sftkRunRestoreNote({ undoCapture: false }); expect(n.html).toContain('switched off'); expect(n.needsCheckbox).toBe(true); });
  it('on, or never set', () => { for (const s of [null, {}, { undoCapture: true }]) expect(R.sftkRunRestoreNote(s).html).toContain('can be rolled back'); });
});
describe('the result counts all and says what it does not list', () => {
  const recs = n => Array.from({ length: n }, (_, i) => ({ id: `x${i}` }));
  it('drawers', () => {
    const g = R.sftkRunDrawers({ Account: { created: recs(200), failed: recs(3), more: {} } }, { Account: { created: 300, updated: 0, failed: 3 } })[0].groups;
    expect(g.find(x => x.kind === 'created').more).toBe(100);
    expect(g.find(x => x.kind === 'failed').more).toBe(0);
    expect(R.sftkRunDrawers({ Account: { created: recs(50), written: recs(150), more: {} } }, { Account: { created: 50, updated: 150 } })[0].groups.every(x => x.more === 0)).toBe(true);
  });
  const run = (failedRecords, n, lines = [], status = 'partial') => R.sftkRunResult({ status, summary: { Account: { updated: 1, updatedFailed: n, failedRecords } } }, lines, { refusalSource: () => ({ what: 'a rule', by: '' }) });
  it('one reason: the card carries the real count; several: a card says how many more', () => {
    const list = Array.from({ length: 200 }, (_, i) => ({ id: `${i}`, error: 'No' }));
    expect(run(list, 350).cards.map(c => c.n)).toEqual([350]);
    const two = list.map((x, i) => (i ? x : { ...x, error: 'Other' }));
    expect(run(two, 350).cards.map(c => c.n)).toEqual([1, 199, 150]);
    expect(run(two, 200).cards).toHaveLength(2);
  });
  it('a child whose parent cannot be written lands in Skipped, and the headline says so', () => {
    const l = '⚠ Account: 4 selected row(s) skipped — their parent is missing in the target and cannot be inserted';
    const r = run([], 0, [l, l], 'success');
    expect(r.total.skipped).toBe(4);
    expect(r.verdict.text).toBe('Deploy complete: 1 record(s) written, 4 skipped — the table says why.');
  });
});
describe('wiring', () => {
  it('a child of the root\'s own object is part of its row', () => {
    expect(RC).toContain('inserted: counts.inserted + _own.created, insertedFailed: counts.insertedFailed + _own.failed,');
    expect(RC).toContain('created: counts.inserted + _own.created,');
  });
  it('picked Ids never travel in one query of a scope read', () => {
    const at = BG.indexOf('async function getScopeIds(entry)'), fn = BG.slice(at, BG.indexOf('prefetchIds.set(node, ids);', at));
    expect(fn).not.toContain("`Id IN (${ridList.map");
    expect(fn).toContain('ci < ridList.length; ci += 200');
  });
  it('the dry run\'s rollback check reads every id; the audit reads every text field', () => {
    expect(BG).toContain('for (let pi = 0; pi < ids.length; pi += 200)');
    expect(BG).not.toContain('.slice(0, 40);\n          if (ids.length && cols.length)');
  });
});
