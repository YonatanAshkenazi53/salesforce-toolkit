// A SCAN ABOVE 100,000 (2026-12-15). Owner: "Do B. But be very careful with it and check regressions..make sure you
// don't ruin the engine somehow". An object above what one whole read holds is scanned another way (keys first,
// matched records compared in windows — studio-scan.js, "AN OBJECT ABOVE WHAT ONE WHOLE READ HOLDS"). The proof
// that the other way finds the same thing: the SAME simulated orgs through both paths, every list, row, count and
// warning equal. The simulator answers only the fields a query asks for, so a large scan that compared a field it
// never read would differ here.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
import { loadScan, installWorld, stable, CASES, rootWorld, rootProfile, withMemory } from './scan-world.mjs';

const scan = loadScan();
const { sftkScanLargeAt } = extractFunctions('studio-scan.js', ['sftkScanLargeAt']);
const { sftkQueryAllInParts } = extractFunctions('studio-core.js', ['sftkQueryAllInParts']);
let world = null;
afterEach(() => { if (world) world.uninstall(); world = null; });

const dotFail = msg => (/\w__r\.\w/.test(String(msg.query || '')) && /^SF_QUERY/.test(msg.type) ? { error: "INVALID_FIELD: No such relation 'Acc__r'" } : undefined);
async function runCase(make, opts, onMessage) {
  const c = make();
  if (world) world.uninstall();
  world = installWorld(c.world, { onMessage: onMessage || (c.failDotPaths ? dotFail : undefined) });
  const res = await scan.runDiffScan(c.profile, c.node, c.scope, ...(opts ? [opts] : []));
  return { res, log: world.log, c };
}
const noMark = res => { const o = stable(res); delete o.largeScan; return o; };
const LARGE = { largeAt: 1, window: 37 };   // every object is "large", 37 pairs a window: many windows, uneven last one

describe('the same orgs through both paths give the same result', () => {
  for (const [name, make] of CASES) {
    it(name, async () => {
      const whole = await runCase(make);
      const large = await runCase(make, LARGE);
      expect(whole.res.error, whole.res.error).toBeFalsy();
      expect(large.res.error, large.res.error).toBeFalsy();
      expect(whole.res.largeScan, 'under the limit nothing says large').toBeUndefined();
      expect(large.res.largeScan, 'the large scan says how it read').toMatchObject({ at: 1, window: 37 });
      expect(noMark(large.res)).toEqual(noMark(whole.res));
    });
    it(name + ' — one window for everything, and a window of one', async () => {
      const whole = await runCase(make);
      for (const window of [100000, 1]) {
        const large = await runCase(make, { largeAt: 1, window });
        expect(noMark(large.res), 'window ' + window).toEqual(noMark(whole.res));
      }
    });
  }
});

describe('what a large scan reads', () => {
  const root = CASES[1][1];   // root, remembered pairs
  it('the reads of both orgs carry the key fields only; the compared fields are read by Id, 200 a query', async () => {
    const { res, log } = await runCase(root, LARGE);
    const all = log.filter(l => l[0] === 'SF_QUERY_ALL').map(l => l[2]);
    const byId = all.filter(q => / WHERE Id IN \(/.test(q));
    const mains = all.filter(q => !/ WHERE Id IN \(/.test(q));
    // the first read of each side is the whole read that was stopped; the read after it has no compared field
    const keysOnly = mains.filter(q => !/City__c/.test(q));
    expect(keysOnly.length, 'one keys-only read a side').toBe(2);
    for (const q of keysOnly) { expect(q).toMatch(/^SELECT Id,Name FROM Vol__c$/); }
    expect(byId.length).toBeGreaterThan(4);
    for (const q of byId) { expect(q).toMatch(/City__c/); expect(q.split("','").length).toBeLessThanOrEqual(200); }
    expect(res.largeScan.compared).toBe(res.changed.length + res.identical.length);
  });
  it('every whole read says where to stop; the keys-only read and the reads by Id do not', async () => {
    const seen = [];
    await runCase(root, LARGE, msg => { if (msg.type === 'SF_QUERY_ALL') seen.push([msg.abortAbove, String(msg.query)]); });
    const whole = seen.filter(([, q]) => /City__c/.test(q) && !/ WHERE Id IN \(/.test(q));
    expect(whole.length).toBe(2);
    for (const [a] of whole) expect(a).toBe(1);
    for (const [a, q] of seen) if (!/City__c/.test(q) || / WHERE Id IN \(/.test(q)) expect(a, q.slice(0, 60)).toBeUndefined();
  });
  it('the limit in the app is 100,000 records of one side, and a scan under it asks to be stopped only above it', async () => {
    expect(sftkScanLargeAt()).toBe(100000);
    const seen = [];
    const { res } = await runCase(root, null, msg => { if (msg.type === 'SF_QUERY_ALL') seen.push(msg.abortAbove); });
    expect(seen).toEqual([100000, 100000]);
    expect(res.largeScan).toBeUndefined();
  });
  it('a child scan is large when its chunks add up past the limit', async () => {
    const child = CASES[CASES.length - 1][1];
    // 40 parents in one chunk of 200: the chunk itself is over the limit of 1; with a limit above every chunk but
    // under the sum, it is the sum that says so
    const world0 = child().world;
    const perSide = Math.max(world0.src.Kid__c.filter(r => r.Parent__c).length, world0.tgt.Kid__c.filter(r => r.Parent__c).length);
    const { res } = await runCase(() => { const c = child(); c.scope = { ...c.scope, srcParentIds: c.scope.srcParentIds.concat(Array.from({ length: 400 }, (_, i) => 'a0S9' + String(i).padStart(11, '0') + 'AAA')) }; return c; },
      { largeAt: perSide - 1, window: 50 });
    expect(res.error, res.error).toBeFalsy();
    expect(res.largeScan).toBeTruthy();
  });
});

describe('what a large scan does when the orgs do not hold still', () => {
  const root = CASES[1][1];
  it('a record deleted between the two reads is listed by what is still there, and counted', async () => {
    const base = await runCase(root, LARGE);
    const goneTgt = base.res.identical[3], goneSrc = base.res.identical[5];
    // the records leave the orgs after the keys were read: at the first read by Id
    let made = null, done = false;
    const { res } = await runCase(() => (made = root()), LARGE, msg => {
      if (done || msg.type !== 'SF_QUERY_ALL' || !/ WHERE Id IN \(/.test(String(msg.query || ''))) return undefined;
      done = true;
      made.world.tgt.Vol__c = made.world.tgt.Vol__c.filter(r => r.Id !== goneTgt.targetId);
      made.world.src.Vol__c = made.world.src.Vol__c.filter(r => r.Id !== goneSrc.sourceId);
      return undefined;
    });
    expect(res.error, res.error).toBeFalsy();
    expect(res.missingInTarget.some(r => r.sourceId === goneTgt.sourceId), 'its target copy is gone: an insert').toBe(true);
    expect(res.onlyInTarget.some(r => r.targetId === goneSrc.targetId), 'its source copy is gone: in the target only').toBe(true);
    expect(res.identical.some(r => r.sourceId === goneTgt.sourceId || r.sourceId === goneSrc.sourceId)).toBe(false);
    const w = (res.warnings || []).find(x => /deleted in one of the orgs while this scan was reading/.test(x));
    expect(w, 'said, with what to do').toMatch(/^Vol__c: 2 record\(s\).*Rescan/);
  });
  it('a window that cannot be read stops the scan with what was compared and what to do — no half lists', async () => {
    let n = 0;
    const { res } = await runCase(root, LARGE, (msg, side) => (msg.type === 'SF_QUERY_ALL' && side === 'tgt' && / WHERE Id IN \(/.test(String(msg.query)) && ++n === 3 ? { error: 'UNABLE_TO_LOCK_ROW' } : undefined));
    expect(res.error).toMatch(/^the target records could not be read to compare them \(UNABLE_TO_LOCK_ROW\) — 74 of \d+ matched records were compared\. Nothing was written\. Scan again$/);
    expect(res.identical).toBeUndefined();
  });
  it('blended values that cannot be worked out are said once, and the compare goes on with the real values', async () => {
    const blend = CASES.find(c => c[0] === 'root, data blending')[1];
    let n = 0;
    const { res } = await runCase(blend, LARGE, msg => (msg.type === 'SFTK_PII_BLEND_ROWS' && ++n === 2 ? { error: 'worker asleep' } : undefined));
    expect(res.error, res.error).toBeFalsy();
    expect((res.warnings || []).filter(x => /blended values could not be worked out/.test(x)).length).toBe(1);
    expect(n, 'not asked again after it failed').toBe(2);
  });
});

describe('the page stops a whole read at the limit after its first part', () => {
  const part = (records, serverTotal, next) => ({ records, serverTotal, next });
  it('above the limit: one part asked for, { tooLarge } answered, no records handed on', async () => {
    const asked = [];
    const res = await sftkQueryAllInParts({ type: 'SF_QUERY_ALL', query: 'q', abortAbove: 5 }, async m => { asked.push(m); return part([{ Id: 1 }, { Id: 2 }], 9, '/services/data/v62.0/query/01g-2000'); });
    expect(res).toEqual({ tooLarge: 9, serverTotal: 9 });
    expect(asked.length).toBe(1);
  });
  it('at the limit, or with no limit asked for: every part, as before', async () => {
    for (const abortAbove of [9, 0, undefined]) {
      let n = 0;
      const res = await sftkQueryAllInParts({ type: 'SF_QUERY_ALL', query: 'q', ...(abortAbove === undefined ? {} : { abortAbove }) }, async () => (++n === 1 ? part([{ Id: 1 }, { Id: 2 }, { Id: 3 }, { Id: 4 }, { Id: 5 }], 9, '/x') : part([{ Id: 6 }, { Id: 7 }, { Id: 8 }, { Id: 9 }], undefined, null)));
      expect(res.records.length).toBe(9);
      expect(res.incomplete).toBeUndefined();
      expect(res.tooLarge).toBeUndefined();
    }
  });
  it('the wiring: the scan passes its limit, the page reads it', () => {
    const SC = readFileSync(new URL('../studio-scan.js', import.meta.url), 'utf8'), CORE = readFileSync(new URL('../studio-core.js', import.meta.url), 'utf8');
    expect(SC).toContain("const _abort = () => (_large ? {} : { abortAbove: LARGE_AT });");
    expect(SC.split('..._abort(),').length - 1).toBe(2);
    expect(CORE).toContain("if (first && Number(msg.abortAbove) > 0 && serverTotal !== null && serverTotal > Number(msg.abortAbove)) return { tooLarge: serverTotal, serverTotal };");
  });
});
