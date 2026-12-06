// The next-step line of a deployment stays at the top of the page and does not follow the scroll (owner 2026-12-06,
// on the line covering the page while it scrolled: "this line is going down with the screen, which is wierd.").
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const CSS = readFileSync(new URL('../studio.css', import.meta.url), 'utf8');
describe('.ds-dep-next', () => {
  it('is not sticky', () => {
    const rule = CSS.slice(CSS.indexOf('.ds-dep-next {'), CSS.indexOf('}', CSS.indexOf('.ds-dep-next {')));
    expect(rule).toContain('position: static;');
    expect(rule).not.toContain('sticky');
    expect(rule).not.toContain('z-index');
  });
});
