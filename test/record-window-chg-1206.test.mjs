// Owner 2026-12-06, on the compare window of a changed record: "why i can't see all the values and change them here?
// like when i click record on insert. it looks different". A changed record that can be edited now opens in the same
// record window as a record to insert, with the differing fields first and marked; the side-by-side compare is one
// button away.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const V = extractFunctions('studio-valueedit.js', ['sftkVeDiffers']);
const ve = readFileSync('studio-valueedit.js', 'utf8'), rc = readFileSync('studio-reconcile.js', 'utf8');

describe('the record window of a changed record', () => {
  it('two values differ when their text differs; empty is empty however it is stored', () => {
    expect(V.sftkVeDiffers('a', 'a')).toBe(false);
    expect(V.sftkVeDiffers(null, undefined)).toBe(false);
    expect(V.sftkVeDiffers(null, '')).toBe(false);
    expect(V.sftkVeDiffers(false, false)).toBe(false);
    expect(V.sftkVeDiffers('SFTK Shelter Org', '')).toBe(true);
    expect(V.sftkVeDiffers(5, 6)).toBe(true);
    expect(V.sftkVeDiffers(false, null)).toBe(true);
  });
  it('an editable changed record opens the record window, not the compare; the compare is asked for by name', () => {
    expect(rc).toContain("if (canEdit && !sideBySide) return openEditor('');");
    expect(rc).toContain('compare: () => sftkOpenDriftCompare(prof, obj, srcId, tgtId, srcFields, tgtFields, keyLabel, fallbackFields, editable, true) });');
  });
  it('the differing fields come first, are marked, are counted, and can be shown alone', () => {
    expect(ve).toContain('fields.sort((a, b) => (Number(differs(b)) - Number(differs(a))) ||');
    expect(ve).toContain("${differs(f) ? ' ds-ve-row-diff' : ''}");
    expect(ve).toContain('id="dsVeDiffOnly"');
    expect(ve).toContain("(diffOnly && !tr.classList.contains('ds-ve-row-diff'))");
    expect(ve).toContain("eid('dsVeCompare')?.addEventListener('click', () => opts.compare());");
  });
});
