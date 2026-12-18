// Owner 2026-12-18: "i want to be able to compare dry run to a real run easily". The side-by-side table that History
// had is now also under the run result on the Deploy page, unfolded.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
globalThis.esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
globalThis.timeAgo = () => '2 min ago';
const H = extractFunctions('studio-history.js', ['sftkHistDryCompareHtml']);
const src = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
const rows = [{ obj: 'Breed__c', op: 'Insert', dryW: 2, dryR: 1, dryNotChecked: 0, realW: 2, realR: 1, partial: false, same: true, onlyReal: [], onlyDry: [] }];
describe('the dry run beside the run, on the Deploy page', () => {
  it('unfolded when asked, also when the two agree', () => {
    const c = { dryCompare: { dryRunAt: 1, same: true, rows } };
    expect(H.sftkHistDryCompareHtml(c, true)).toContain('<details class="ds-hist-drycmp" open>');
    expect(H.sftkHistDryCompareHtml(c)).toContain('<details class="ds-hist-drycmp">');
    expect(H.sftkHistDryCompareHtml(c, true)).toContain('the run did what the dry run said');
  });
  it('the run result carries it under its table', () => {
    expect(src).toContain("sftkHistDryCompareHtml({ dryCompare: { dryRunAt: dryCmp.at, same: dryCmp.same, rows: dryCmp.rows } }, true)");
    expect(src).toContain("tableHtml: _recRunResultHtml(_rr, 'table') + _cmpHtml");
    expect(src).toContain("if (_cmpHtml) _rr.facts = (_rr.facts || []).filter(x => x.key !== 'dry');");
  });
});
