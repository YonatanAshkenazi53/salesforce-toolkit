// The time left of a counted run (owner 2026-12-02, a Field Cleaner run of 41 changes: "at was first 5 mins and
// became 26 mins now..", "time is not reliable."). One item that hangs no longer multiplies over every item still to
// come: the estimate is the middle item time x the items left, and the line says that this one is slow.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const P = extractFunctions('sftk-progress.js', ['sftkProgFmtSec', 'sftkProgMedian', 'sftkProgSlowNow', 'sftkProgEta', 'sftkProgLine']);
const SRC = readFileSync(new URL('../sftk-progress.js', import.meta.url), 'utf8');
const T0 = 1_000_000;
// 6 of 41 done; five took 3 s, one took 130 s; the seventh was started at `itemAt`
const st = (over = {}) => ({ mode: 'count', startedAt: T0, done: 6, base: 0, total: 41, unit: 'changes', itemMs: [3000, 3000, 130000, 3000, 3000, 3000], itemAt: T0 + 145000, stepK: 1, ...over });

describe('sftkProgMedian', () => {
  it('the middle value, the mean of the two middle ones, 0 for nothing', () => {
    expect(P.sftkProgMedian([3, 1, 2])).toBe(2);
    expect(P.sftkProgMedian([4, 1, 2, 3])).toBe(2.5);
    expect(P.sftkProgMedian([])).toBe(0);
    expect(P.sftkProgMedian(null)).toBe(0);
  });
});

describe('sftkProgEta — count, with item samples', () => {
  it('one slow item does not set the pace of the 35 left', () => {
    // the old estimate: 145 s / 6 x 35 = 14 minutes. The middle item took 3 s: 35 x 3 = 105 s.
    expect(P.sftkProgEta(st(), T0 + 145000)).toBe(105);
  });
  it('does not grow while the item in work hangs', () => {
    const a = P.sftkProgEta(st(), T0 + 145000 + 20000);
    const b = P.sftkProgEta(st(), T0 + 145000 + 200000);
    expect(a).toBe(102);
    expect(b).toBe(102);
  });
  it('counts down inside a usual item', () => {
    expect(P.sftkProgEta(st(), T0 + 145000 + 2000)).toBe(103);
  });
  it('an update that settles many items at once is a sample per item', () => {
    // 200 records per update, 10 ms each: 800 left = 8 s; the update in work is 1 s in
    const s = st({ done: 600, total: 1400, itemMs: [10, 10, 10], stepK: 200, itemAt: T0 + 6000 });
    expect(P.sftkProgEta(s, T0 + 7000)).toBe(7);
  });
  it('fewer than three samples: the rate so far, as before', () => {
    const s = st({ done: 3, itemMs: [3000, 3000], itemAt: T0 + 6000 });
    expect(P.sftkProgEta(s, T0 + 9000)).toBe(114);   // 9 s / 3 x 38
  });
  it('a caller that keeps no samples is estimated as before', () => {
    expect(P.sftkProgEta({ mode: 'count', startedAt: T0, done: 6, total: 41 }, T0 + 12000)).toBe(70);
  });
  it('done is finishing', () => {
    expect(P.sftkProgEta(st({ done: 41 }), T0 + 200000)).toBe(0);
  });
});

describe('sftkProgSlowNow and the line', () => {
  it('not slow inside three usual items or ten seconds', () => {
    expect(P.sftkProgSlowNow(st(), T0 + 145000 + 9000)).toBe(0);
    expect(P.sftkProgLine(st(), T0 + 145000 + 9000)).toBe('6 of 41 changes · about 2 min left');
  });
  it('slow: said with how long, why, and what the time left means', () => {
    expect(P.sftkProgSlowNow(st(), T0 + 145000 + 95000)).toBe(95000);
    expect(P.sftkProgLine(st(), T0 + 145000 + 95000)).toBe('6 of 41 changes · about 2 min left · this one is taking longer than the others (2 min so far) — Salesforce is slow to answer; the time left counts the others at their usual pace');
  });
  it('an update of many items is slow against the usual update, not the usual item', () => {
    const s = st({ done: 600, total: 1400, itemMs: [100, 100, 100], stepK: 200, itemAt: T0 });
    expect(P.sftkProgSlowNow(s, T0 + 50000)).toBe(0);      // a usual update is 20 s
    expect(P.sftkProgSlowNow(s, T0 + 61000)).toBe(61000);
  });
  it('nothing is called slow before three samples, or when all is done', () => {
    expect(P.sftkProgSlowNow(st({ itemMs: [3000, 3000] }), T0 + 900000)).toBe(0);
    expect(P.sftkProgSlowNow(st({ done: 41 }), T0 + 900000)).toBe(0);
  });
});

describe('the widget keeps the samples', () => {
  it('count() leaves a sample per update and remembers when the count moved', () => {
    expect(SRC).toContain("itemMs: [], itemAt: Date.now(), stepK: 1,");
    expect(SRC).toContain("st.itemMs.push((nowMs - st.itemAt) / k);");
    expect(SRC).toContain("if (st.itemMs.length > 60) st.itemMs.shift();");
  });
});
