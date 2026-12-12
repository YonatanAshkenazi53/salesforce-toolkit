// owner 2026-11-20: "also text help with live example of words. on hover please." (the Match owners by options)
// and "can we put source and target in the same height."
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const BL = read('studio-builder.js'), CSS = read('studio.css');

describe('the hover text of a match option', () => {
  it('the options are gone from the Builder (owner 2026-11-22): no label carries it, and no real user is named in a help text', () => {
    expect(BL).not.toContain('data-owner-help="${name}"');
    expect(BL).not.toContain('bldOwnerMatchHelp');   // 2026-12-11: the helper left with its listeners
    expect(BL).not.toContain('data-owner-match-field');
    expect(BL).toContain('SELECT Id, Name, Username, Email, Alias FROM User');
  });
});

describe('source and target', () => {
  it('hold the same lines in the same order, and stretch to one height (2026-11-27: the hint under each picker is gone)', () => {
    const src = BL.slice(BL.indexOf('ds-bld-col-src'), BL.indexOf('ds-builder-orgs-flow'));
    const tgt = BL.slice(BL.indexOf('ds-bld-col-tgt'), BL.indexOf('ds-builder-owner-row'));
    for (const col of [src, tgt]) { expect(col).toContain('<select'); expect(col).not.toContain('ds-bld-tgt-hint'); }
    const row = CSS.slice(CSS.lastIndexOf('.ds-builder-orgs-row {\n  display: grid;'));
    expect(row.slice(0, row.indexOf('}'))).toContain('align-items: stretch;');
  });
});
