// 2026-11-29 (owner): "dry run said only 4 records would fail but a lot more failed" — a real run at batch size 1
// refused 9: five more Accounts and Contacts were duplicates of records the same run had just written. Measured on
// npc2 in rolled-back transactions: two matching records in ONE Collections call are not compared; in TWO calls of
// one transaction the second is refused. The dry run now sends the records that passed again, dealt into calls that
// stand for the real run's batches.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const BG = readFileSync(new URL('../background.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const grab = name => { const a = BG.indexOf('function ' + name + '('); let d = 0, i = BG.indexOf('{', a); for (; i < BG.length; i++) { if (BG[i] === '{') d++; else if (BG[i] === '}' && --d === 0) break; } return new Function('return ' + BG.slice(a, i + 1))(); };
const parts = grab('sftkProbeDupeParts');
const seq = n => Array.from({ length: n }, (_, i) => i);
// every pair of records of different real batches sits in different calls in at least one pass
const covered = (idxs, b, p) => { for (let i = 0; i < p.take; i++) for (let j = i + 1; j < p.take; j++) {
  if (Math.floor(idxs[i] / b) === Math.floor(idxs[j] / b)) continue;
  if (!p.parts.some(part => part[i] !== part[j])) return false; } return true; };
const sameBatchTogether = (idxs, b, p) => { for (let i = 0; i < p.take; i++) for (let j = i + 1; j < p.take; j++)
  if (Math.floor(idxs[i] / b) === Math.floor(idxs[j] / b) && p.parts.some(part => part[i] !== part[j])) return false; return true; };

describe('dealing the records of a dry run into calls that stand for the real batches', () => {
  it('one real batch: nothing to compare — Salesforce compares none of them with each other either', () => {
    expect(parts(seq(118), 200, 5, 200).parts).toEqual([]);
    expect(parts([3], 1, 5, 200)).toEqual({ take: 0, parts: [] });
  });
  it('as many batches as calls, or fewer: one pass, a call per batch — the real run exactly', () => {
    const p = parts(seq(450), 200, 5, 200);
    expect(p.take).toBe(450);
    expect(p.parts.length).toBe(1);
    expect([p.parts[0][0], p.parts[0][199], p.parts[0][200], p.parts[0][449]]).toEqual([0, 0, 1, 2]);
  });
  it('batch size 1, the owner\'s 118 Accounts: three passes, every pair apart in one of them, no call over 200', () => {
    const idxs = seq(118), p = parts(idxs, 1, 5, 200);
    expect(p.take).toBe(118);
    expect(p.parts.length).toBe(3);                       // 5 × 5 × 5 = 125 ≥ 118
    expect(covered(idxs, 1, p)).toBe(true);
    for (const part of p.parts) expect(Math.max(...part)).toBeLessThan(5);
  });
  it('records of one real batch always travel in the same call, and the places of refused records keep their batch', () => {
    const idxs = [0, 1, 4, 5, 9, 10, 11, 30, 31, 47, 48, 60, 61, 75];   // the gaps: records the first pass refused
    const p = parts(idxs, 10, 4, 200);
    expect(covered(idxs, 10, p)).toBe(true);
    expect(sameBatchTogether(idxs, 10, p)).toBe(true);
  });
  it('a child level has fewer calls left (its parents take one each): more passes, still every pair', () => {
    const idxs = seq(200), p = parts(idxs, 1, 4, 200);
    expect(p.parts.length).toBe(4);                       // 4^4 = 256 ≥ 200
    expect(covered(idxs, 1, p)).toBe(true);
  });
  it('what does not fit is left out and counted by the caller: 200 with many small batches, calls × 200 otherwise', () => {
    expect(parts(seq(900), 1, 5, 200).take).toBe(200);
    expect(parts(seq(2500), 200, 5, 200).take).toBe(1000);
    expect(parts(seq(50), 1, 1, 200)).toEqual({ take: 0, parts: [] });   // one call left: no way to split
  });
});

describe('the engine runs the pass after the first one, inside the same guarded block', () => {
  const a = BG.indexOf('// ── duplicates inside the run (sftkProbeDupeParts) ──');
  const body = BG.slice(a, BG.indexOf("errors.push(`🧪 dry run stopped:", a));
  it('only where it can matter: an active duplicate rule on the object, not bypassed, two or more records that passed', () => {
    expect(a).toBeGreaterThan(0);
    expect(body).toContain("'SELECT SobjectType FROM DuplicateRule WHERE IsActive = true'");
    expect(body).toContain('if (!dupeObjs.has(s.objType) || _runDupBypassFor(s.objType) === true) continue;');
    expect(body).toContain('if (cands.length < 2) continue;');
  });
  it('the real run\'s batch: 200 through Bulk, the deployment\'s batch size otherwise', () => {
    expect(body).toContain("const realBulk = profile.apiMode === 'bulk' || (profile.apiMode !== 'sync' && s.rows.length >= BULK_MIN);");
    expect(body).toContain('const realBatch = realBulk ? 200 : BATCH_SIZE;');
  });
  it('only a duplicate verdict changes a record that passed, it says the duplicate is in the run, and children follow', () => {
    expect(body).toContain("if (!(x.errors || []).some(e => e && e.statusCode === 'DUPLICATES_DETECTED')) continue;");
    expect(body).toContain('it duplicates another record of this same run');
    expect(body).toContain("verdict.get(ref).set(id, { state: 'cascade' });");
  });
  it('every round is sent with the poison and its answers go through the same persisted-record check', () => {
    expect(body).toContain('sfProbeComposite(tgtOrgUrl, tgtSid, sftkProbeCompositeBody(sending, API_VERSION, o => _runDupBypassFor(o)))');
    expect(body).toContain('if (parsed.persisted.length) probeResult.persisted.push(...parsed.persisted);');
  });
});
