// Hunt 2026-12-18 (counts that do not add up): two list views, each with Remove and Delete, were counted "2 by hand".
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const F = extractFunctions('field-cleaner.js', ['fcKindHasOwnWay']);
const src = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
describe('the header counts a row with a fix button as one this tool can edit or delete', () => {
  it('any severity, unless the kind is fixed in one step or goes with the field', () => {
    expect(F.fcKindHasOwnWay({ sev: 'silent', fixable: false })).toBe(true);
    expect(F.fcKindHasOwnWay({ sev: 'blocker', fixable: false })).toBe(true);
    expect(F.fcKindHasOwnWay({ sev: 'silent', fixable: true })).toBe(false);
    expect(F.fcKindHasOwnWay({ sev: 'silent', goes: true })).toBe(false);
  });
  it('the count uses the row\'s own test for a delete button', () => {
    expect(src).toContain("arr.filter(d => !d._pkg && typeof sftkMdDeleteSpec === 'function' && (!!sftkMdDeleteSpec(t) || t === 'LookupFilter' || !!_extraDeleteSpec(t, d.MetadataComponentId))).length");
  });
});
