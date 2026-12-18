// Owner 2026-12-18 (screenshot: "0 would be written, 1 refused" beside "Show records"): one record reads "Show record".
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const R = extractFunctions('studio-reconcile.js', ['sftkRunDrawerNoun']);
const src = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
describe('the drawer of a run result names its records', () => {
  it('one record is a record', () => {
    expect(R.sftkRunDrawerNoun({ groups: [{ recs: [{}], more: 0 }] })).toBe('record');
    expect(R.sftkRunDrawerNoun({ groups: [{ recs: [{}], more: 0 }, { recs: [{}], more: 0 }] })).toBe('records');
    expect(R.sftkRunDrawerNoun({ groups: [{ recs: [{}], more: 40 }] })).toBe('records');
    expect(R.sftkRunDrawerNoun({ groups: [] })).toBe('records');
  });
  it('the drawer uses it', () => { expect(src).toContain('<span class="ds-run-drawer-hint">${sftkRunDrawerNoun(d)}</span>'); });
});
