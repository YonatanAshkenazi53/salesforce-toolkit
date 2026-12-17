// Owner 2026-12-17: remembered pairs above 100,000 come into 1.1. A run in parts hands over up to 250,000 pairs an
// object (it was 100,000: a run of 120,000 inserts remembered 100,000), and a deployment keeps 500,000 a target.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const eng = extractFunctions('background.js', ['sftkRunPartsMergeObj']);
const M = extractFunctions('sftk-matching.js', ['sftkMemoryMerge']);
const S = extractFunctions('studio-scan.js', ['sftkPairMemoryMax']);
const src = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const pairs = (from, n) => Array.from({ length: n }, (_, i) => ['s' + (from + i), 't' + (from + i)]);

describe('remembered pairs above 100,000', () => {
  it('the parts of a run hand over every pair up to 250,000 an object', () => {
    let m = null;
    for (const from of [0, 100000, 200000]) m = eng.sftkRunPartsMergeObj(m, { created: 100000, failed: 0, idPairs: pairs(from, 100000) });
    expect(m.created).toBe(300000);
    expect(m.idPairs.length).toBe(250000);
    expect(m.idPairs[119999]).toEqual(['s119999', 't119999']);   // the 120,000th record of a run is remembered now
  });
  it('one call still keeps one part of pairs', () => {
    expect(src('background.js')).toContain('if (!PROBE && idPairs.length < 100000) idPairs.push([recs[i + j].Id, result.id]);');
  });
  it('a deployment keeps 500,000 pairs a target, the newest ones', () => {
    expect(S.sftkPairMemoryMax()).toBe(500000);
    expect(src('studio-scan.js')).toContain('sftkMemoryMerge(p.matchMemory[key], learnedPairs, sftkPairMemoryMax())');
    const mem = M.sftkMemoryMerge(M.sftkMemoryMerge({}, pairs(0, 6), 5), pairs(6, 2), 5);
    expect(Object.keys(mem)).toEqual(['s3', 's4', 's5', 's6', 's7']);
  });
});
