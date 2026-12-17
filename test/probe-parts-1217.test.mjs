// Owner 2026-12-17: the dry run above 100,000 comes into 1.1. A dry run of hand-picked records above one part is
// sent as one dry run per part (background.js, executeProfileTransferParts with profile.probe). The engine call of a
// part is stubbed here: this file proves the dealing, the folding and what is said; the live proof is in the backlog.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const eng = extractFunctions('background.js', ['executeProfileTransferParts', 'sftkRunPartSize', 'sftkRunPartsWhy', 'sftkRunPartsOf', 'sftkRunPartWhere',
  'sftkRunPartsMergeObj', 'sftkRunPartsLines', 'sftkRunPartsLateLines', 'sftkProbePartsWhy', 'sftkProbePartsMerge', 'sftkProbeStatus']);
const id = i => 'a0X' + String(i).padStart(12, '0') + 'AAA';
const ids = n => Array.from({ length: n }, (_, i) => id(i + 1));
const G = ['executeProfileTransfer', 'postRunProgress', '_runCancelled', '_runStopReason'];
afterEach(() => { for (const k of G) delete globalThis[k]; });

// one part's answer, as the engine gives it for a dry run: every 10th record refused; `cap` = the fast choice's sample
function stub(opts = {}) {
  const calls = [];
  globalThis.postRunProgress = () => {};
  globalThis._runCancelled = false;
  globalThis.executeProfileTransfer = async (profile, s1, s2, t1, t2, idMap, ledger) => {
    const all = profile.tree.recordIds, cap = profile.probeAll === true ? all.length : Math.min(all.length, opts.sample || 50);
    const recs = all.slice(0, cap), bad = recs.filter(x => Number(x.slice(3, 15)) % 10 === 0);
    calls.push({ n: all.length, first: all[0], probe: profile.probe, idMap, ledger });
    const broke = opts.breakAt === calls.length;
    const agg = { probed: recs.length, wouldWrite: recs.length - bad.length, refused: bad.length, cascade: 0, unreached: 0, earlier: 0, sampledOf: cap < all.length ? all.length : 0 };
    const errors = [`ℹ 🧪 Vol__c: ${agg.probed} record(s) in a transaction Salesforce rolled back — ${agg.wouldWrite} would be written, ${agg.refused} refused${agg.sampledOf ? ` · a sample: the first ${agg.probed} of ${agg.sampledOf}` : ''}.`,
      'ℹ 🧪 Dry run limits: the same line in every part', ...bad.map(x => `Vol__c: refused ${x}`), ...(broke ? ['🧪 dry run stopped: the transaction was not answered'] : [])];
    return { status: bad.length ? 'partial' : 'success', probe: { sample: 500, perTransaction: 200, rounds: 2, persisted: [], updatedExisting: [], byObj: { Vol__c: { ...agg } }, objects: 1, windows: 3, maxWindows: 500, left: 0, refusedLines: bad.length },
      summary: { Vol__c: { created: 0, failed: bad.length, probe: { ...agg }, failedSourceIds: bad.map(x => ({ id: x, error: 'refused' })), wouldSourceIds: recs.filter(x => !bad.includes(x)).slice(0, 200).map(x => ({ id: x })) } }, errors };
  };
  return calls;
}
const run = (profile, part) => eng.executeProfileTransferParts(profile, 'S', 'sid', 'T', 'sid', null, null, part);
const prof = (n, extra) => ({ id: 'p', name: 'P', probe: true, tree: { objectType: 'Vol__c', recordIds: ids(n) }, ...(extra || {}) });

describe('a dry run in parts', () => {
  it('when a dry run may go in parts', () => {
    expect(eng.sftkProbePartsWhy(prof(5))).toBe('');
    expect(eng.sftkProbePartsWhy({ probe: true, tree: { objectType: 'Vol__c', where: "X = 1" } })).toBe('dry run');
    expect(eng.sftkProbePartsWhy({ probe: true, tree: { objectType: 'Vol__c', recordIds: ids(3), children: [{ childSObject: 'K__c', recordIds: ['x'] }] } })).toBe('child picks');
    expect(eng.sftkProbePartsWhy(null)).toBe('no tree');
    expect(eng.sftkRunPartsWhy(prof(5))).toBe('dry run');   // a real run's rule is unchanged
  });
  it('every selected record: each part is one dry run, every record once, the counts are sums', async () => {
    const calls = stub();
    const res = await run(prof(250, { probeAll: true }), 100);
    expect(calls.map(c => c.n)).toEqual([100, 100, 50]);
    expect(calls.map(c => c.first)).toEqual([id(1), id(101), id(201)]);
    expect(calls.every(c => c.probe === true && c.idMap === null && c.ledger === null)).toBe(true);
    expect(res.probe.byObj.Vol__c).toMatchObject({ probed: 250, wouldWrite: 225, refused: 25, sampledOf: 0 });
    expect(res.summary.Vol__c.probe).toMatchObject({ probed: 250, wouldWrite: 225, refused: 25 });
    expect(res.summary.Vol__c.failed).toBe(25);
    expect(res.summary.Vol__c.failedSourceIds.map(x => x.id)).toEqual(ids(250).filter((_, i) => (i + 1) % 10 === 0));
    expect(res.summary.Vol__c.wouldSourceIds.length).toBe(200);
    expect(res.probe).toMatchObject({ windows: 9, parts: 3, refusedLines: 25 });
    expect(res.status).toBe('partial');
    expect(res.parts.map(p => [p.checked, p.would, p.refused])).toEqual([[100, 90, 10], [100, 90, 10], [50, 45, 5]]);
    expect(res.errors[0]).toContain('250 record(s) checked in 3 part(s) of up to 100');
    expect(res.errors.filter(e => e.includes('Dry run limits')).length).toBe(1);
  });
  it('nothing refused in any part: success', async () => {
    stub();
    globalThis.executeProfileTransfer = (f => async (...a) => { const r = await f(...a); const g = r.probe.byObj.Vol__c; g.wouldWrite = g.probed; g.refused = 0; r.summary.Vol__c.probe = { ...g }; r.summary.Vol__c.failed = 0; r.summary.Vol__c.failedSourceIds = []; r.probe.refusedLines = 0; r.errors = r.errors.filter(e => e.startsWith('ℹ')); return r; })(globalThis.executeProfileTransfer);
    const res = await run(prof(250, { probeAll: true }), 100);
    expect(res.status).toBe('success');
    expect(res.probe.byObj.Vol__c).toMatchObject({ probed: 250, wouldWrite: 250, refused: 0 });
  });
  it('the fast choice: the sample is taken in the first part only, and says of how many it is a sample', async () => {
    const calls = stub({ sample: 50 });
    const res = await run(prof(250), 100);
    expect(calls.map(c => c.n)).toEqual([100]);
    expect(res.probe.byObj.Vol__c).toMatchObject({ probed: 50, sampledOf: 250 });
    expect(res.summary.Vol__c.probe.sampledOf).toBe(250);
    expect(res.errors.some(e => e.includes('a sample: the first 50 of 250'))).toBe(true);
    expect(res.errors.some(e => e.includes('checked in'))).toBe(false);
  });
  it('a part that breaks stops the dry run, and the records not checked are counted', async () => {
    const calls = stub({ breakAt: 2 });
    const res = await run(prof(250, { probeAll: true }), 100);
    expect(calls.length).toBe(2);
    expect(res.probe.byObj.Vol__c.probed).toBe(200);
    expect(res.errors.some(e => /the dry run stopped in part 2 of 3 — 50 record\(s\) of the part\(s\) after it were not checked/.test(e))).toBe(true);
    expect(res.status).not.toBe('success');
  });
  it('at or under one part, and a dry run with picks on a child object: the one call it always was', async () => {
    const calls = stub();
    const a = await run(prof(100, { probeAll: true }), 100);
    expect(calls.length).toBe(1); expect(a.parts).toBeUndefined();
    const p = prof(250, { probeAll: true }); p.tree.children = [{ childSObject: 'K__c', recordIds: ['x'] }];
    const b = await run(p, 100);
    expect(calls.length).toBe(2); expect(calls[1].n).toBe(250); expect(b.parts).toBeUndefined();
    expect(b.errors.some(e => e.includes('in one piece'))).toBe(false);
  });
  it('the page no longer stops "every selected record" at 100,000', () => {
    const rec = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
    expect(rec).toContain('const SFTK_PROBE_ALL_MAX = 2000000;');
    expect(rec).toContain('const SFTK_PROBE_UPD_MAX = 5000;');
  });
});
