// Owner 2026-12-06, before the release: "i want to make sure the kitty animations are aligned in their size. every
// window i open a size the animation in a different size". The loading cat was 72, 92, 118, 124, 128, 136 and 202 px
// by place. It now has two sizes, set in one place; no wrapper gives it a number of its own.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('styles.css', 'utf8'), studio = readFileSync('studio.css', 'utf8');

describe('the loading cat has two sizes', () => {
  it('large where the wait is the content, small in a row or a header', () => {
    expect(css).toContain(':root { --sftk-cat-lg: 128px; --sftk-cat-sm: 80px; }');
    expect(css).toContain('.sftk-cat-ringcat { width: var(--sftk-cat-lg); height: var(--sftk-cat-lg); flex: 0 0 auto; }');
    expect(css).toContain('.lp-robot-sm .sftk-cat-ringcat, .sftk-prog-sm .sftk-cat-ringcat, .ds-prog-cat .sftk-cat-ringcat, .ds-rec-opening .sftk-cat-ringcat { width: var(--sftk-cat-sm); height: var(--sftk-cat-sm); }');
  });
  it('no rule in either stylesheet sizes the cat in pixels', () => {
    for (const s of [css, studio]) {
      const own = s.split('}').filter(r => r.includes('.sftk-cat') && !r.includes('@keyframes'));
      for (const r of own) expect(/\b(width|height):\s*\d+px/.test(r.split('{')[1] || ''), r.trim().slice(0, 120)).toBe(false);
    }
  });
});
