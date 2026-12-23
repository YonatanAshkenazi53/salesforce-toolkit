// Owner 2026-12-23, after the run confirmation's pale boxes read as blank in
// the dark theme of the released 1.1.0: "we need to scan for these issues".
// The measuring scan lives in scripts/dev/contrast-scan.mjs (it needs a
// browser). These are the static guards that run with every gate.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

const lum = (hex) => {
  let h = hex.replace('#', ''); if (h.length === 3) h = [...h].map(c => c + c).join('');
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
// A dialog that is light in both themes on purpose: its panel sets
// background:#fff and color:#181818 itself, so its boxes inherit dark text.
const ALWAYS_LIGHT = new Set(['sftk-terms.js']);

describe('dark theme: a pale box names its own text colour', () => {
  it('no inline style has a pale background and no colour of its own', () => {
    const hits = [];
    for (const f of readdirSync('.').filter(n => /\.(js|html)$/.test(n) && !ALWAYS_LIGHT.has(n))) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        for (const m of line.matchAll(/style=\\?(["'])(.*?)\\?\1/g)) {
          const st = m[2];
          const bg = /background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,8})\b/.exec(st);
          if (!bg || bg[1].length === 5 || bg[1].length > 7 || lum(bg[1]) < 0.8) continue;
          const own = st.replace(/(border[a-z-]*|background|outline)-color\s*:/g, 'X:');
          if (!/(^|[;\s])color\s*:/.test(own)) hits.push(`${f}:${i + 1} ${bg[1]}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  it('the dark rules for the boxes the scan found are in both stylesheets', () => {
    const toolkit = readFileSync('styles.css', 'utf8'), studio = readFileSync('studio.css', 'utf8');
    const block = (s) => s.slice(s.indexOf('DARK-CONTRAST-1223'));
    for (const sel of ['.fp-item-sel', '.uc-row-danger', '.fp-ps-flowlist', '.btn-success', '.fp-error-msg', '.fc-item-partial', '.adbg-err-tag'])
      expect(block(toolkit)).toContain(`:is(body.sftk-dark, .ds-dark) ${sel}`);
    for (const sel of ['.ds-scan-stat-extra', '.ds-op-banner-info', '.ds-chip-sched', '.ds-chip-active', '.ds-run-status-badge.ds-run-status-failed', '.ds-tree-count', '.ds-fm-type-mismatch', '.ds-dc-tag-lkp'])
      expect(block(studio)).toContain(`.ds-dark ${sel}`);
    // the debugger modal's primary keeps its brand fill: the general dark rule must not repaint it
    expect(block(toolkit)).toMatch(/\.adbg-modal \.btn-success \{ background: var\(--c-brand\)/);
  });

  it('the run confirmation boxes carry their text colour', () => {
    const src = readFileSync('studio-reconcile.js', 'utf8');
    const boxes = [...src.matchAll(/style="([^"]*background:#fffbeb[^"]*)"/g)].map(m => m[1]);
    expect(boxes.length).toBeGreaterThan(0);
    for (const b of boxes) expect(b).toMatch(/(^|;)color:#/);
  });
});
