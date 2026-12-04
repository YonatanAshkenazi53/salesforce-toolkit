// A Changed row says why it is changed (owner 2026-12-04, on 117 Account rows that read "from earlier runs · Phone,
// Fax": "we need to explain these records better"). Most of them differed only in fields data blending covers: the
// source holds the real value, the target the blended one, so the pair never reads equal.
// Live: vsrc -> vtgt, three pairs, Notes__c under data blending — two rows "differs only in blended Notes__c", one
// "differs in Amount__c · and in blended Notes__c", and the line above the list "2 records of 3 differ only in ...".
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('studio-deploy.js', ['sftkDepChangedWhy', 'sftkDepChangedSummary']);
const DP = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8');
const blended = new Set(['Phone', 'Fax']);
const is = x => blended.has(x);

describe('sftkDepChangedWhy', () => {
  it('every differing field is a blended one: said so, with what an update does', () => {
    const w = F.sftkDepChangedWhy(['Phone', 'Fax'], is);
    expect(w.kind).toBe('blend');
    expect(w.text).toBe('differs only in blended Phone, Fax');
    expect(w.title).toContain('the source holds the real value and the target the blended value');
    expect(w.title).toContain('An update writes the same blended value again.');
  });
  it('a field outside data blending: a difference of values, named', () => {
    const w = F.sftkDepChangedWhy(['ParentId'], is);
    expect(w.kind).toBe('real');
    expect(w.text).toBe('differs in ParentId');
    expect(w.title).toContain('An update writes the source value to the target.');
  });
  it('both: the real ones first, the blended ones named apart', () => {
    const w = F.sftkDepChangedWhy(['Phone', 'Website', 'Industry'], is);
    expect(w.kind).toBe('mixed');
    expect(w.text).toBe('differs in Website, Industry · and in blended Phone');
  });
  it('more than three fields are counted, and all of them are in the tooltip', () => {
    const w = F.sftkDepChangedWhy(['A', 'B', 'C', 'D', 'E'], () => false);
    expect(w.text).toBe('differs in A, B, C +2');
    expect(w.title).toContain('A, B, C, D, E');
  });
  it('a scan that kept no field names says where to look', () => {
    const w = F.sftkDepChangedWhy([], is);
    expect(w.kind).toBe('none');
    expect(w.title).toContain('Open the record');
  });
});

describe('sftkDepChangedSummary', () => {
  it('no row explained by data blending: no line', () => {
    expect(F.sftkDepChangedSummary(['real', 'mixed', 'none'], 'the target')).toBe('');
  });
  it('some rows: how many, what it means, and the rest', () => {
    const t = F.sftkDepChangedSummary(['blend', 'blend', 'mixed'], 'npc2');
    expect(t).toContain('2 records of 3 differ only in fields data blending covers');
    expect(t).toContain('the source holds the real value and npc2 the blended one');
    expect(t).toContain('leaving them is safe');
    expect(t).toContain('1 record differs in other fields');
  });
  it('every row', () => {
    expect(F.sftkDepChangedSummary(['blend', 'blend'], 'npc2')).toContain('All 2 records differ only in fields data blending covers');
    expect(F.sftkDepChangedSummary(['blend'], 'npc2')).toContain('This record differs only in fields data blending covers');
  });
});

describe('the list', () => {
  it('a row carries the words, and the line stands above a Changed list', () => {
    expect(DP).toContain('{ const w = chgWhy(r); extra = `<span class="ds-rec-drift-why ds-rec-drift-${w.kind}" title="${esc(w.title)}">${esc(w.text)}</span>`; }');
    expect(DP).toContain("sftkDepChangedSummary(all.map(r => chgWhy(r).kind), orgLabel(p.targetOrg))");
    expect(DP).toContain('🧠 paired in an earlier run</span>');
  });
});
