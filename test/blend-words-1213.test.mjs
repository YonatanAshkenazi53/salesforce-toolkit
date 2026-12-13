// Found 2026-12-13 on the live check of the blend marks: the Deploy page said "Disguise the 3 selected", "3 fields
// disguised" and "3 fields are masked now" beside "Blend all". The owner's word is data blending / blended value, and
// "fake" / "fabricated" are never said on a blending screen. Code lines only: comments may tell the history.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const FILES = ['studio-deploy.js', 'studio-reconcile.js', 'studio-valueedit.js', 'studio-history.js', 'studio-builder.js', 'sftk-pii.js'];
const code = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').split('\n')
  .map((l, i) => ({ n: i + 1, t: l.replace(/\s\/\/ .*$/, '') })).filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l.t));

describe('data blending has one word on screen', () => {
  for (const f of FILES) it(`${f} says neither disguise nor fabricated`, () => {
    const bad = code(f).filter(l => /disguis|fabricat/i.test(l.t) && !/\(\?:blended\|disguised\)/.test(l.t)).map(l => `${l.n}: ${l.t.trim().slice(0, 90)}`);
    expect(bad).toEqual([]);
  });
  it('the Deploy page names the action Blend, and the count blended', () => {
    const D = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8');
    expect(D).toContain("'🎭 Blend'");
    expect(D).toContain("'s'} blended</span>");
    expect(D).toContain("'s are'} blended now — ");
  });
  it('a History entry written before the change is still read (its line said "written disguised")', () => {
    expect(readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8')).toContain('written (?:blended|disguised)');
  });
});
