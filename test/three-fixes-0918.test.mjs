import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction } from './extract.mjs';

const SC = readFileSync(new URL('../studio-scan.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../studio.css', import.meta.url), 'utf8');

// (the first of the three — the Dependencies tree repainting once the managed list lands — left with the tree, 2026-12-11)
describe('Retry failed never opens a run with an unfiltered parent (2026-09-18)', () => {
  const split = extractFunction('studio-scan.js', 'sftkRetrySplit');
  it('a failed root is safe; a failed child under an unfiltered root is not', () => {
    expect(split({ '': { recordIds: ['a'] } })).toEqual({ safe: [''], unsafe: [] });
    expect(split({ '0': { recordIds: ['c'] } })).toEqual({ safe: [], unsafe: ['0'] });
  });
  it('a child is safe only when EVERY ancestor is filtered', () => {
    expect(split({ '': {}, '0': {} })).toEqual({ safe: ['', '0'], unsafe: [] });
    expect(split({ '': {}, '0.1': {} })).toEqual({ safe: [''], unsafe: ['0.1'] });
    expect(split({ '': {}, '0': {}, '0.1': {} }).unsafe).toEqual([]);
    expect(split({})).toEqual({ safe: [], unsafe: [] });
  });
  it('child-only failures go to Transfer; mixed retries drop the unsafe nodes and say so', () => {
    const fn = SC.slice(SC.indexOf('window.retryFailedRun = function(runId)'), SC.indexOf('function sftkRetrySplit(filters)'));
    expect(fn).toContain('if (split.unsafe.length && !split.safe.length) {');
    expect(fn).toContain('window.openReconcile?.(profile.id');
    expect(fn).toContain('for (const k of split.unsafe) delete filters[k];');
    expect(fn).toContain('are NOT in this retry');
    expect(fn.indexOf('sftkRetrySplit(filters)')).toBeLessThan(fn.indexOf('_transferNodeFilters  = filters;'));
  });
});

describe('Run page footer stays inside its card (2026-09-18)', () => {
  it('wraps, and nothing in it breaks across lines', () => {
    const i = CSS.indexOf('.ds-transfer-footer {');
    expect(CSS.slice(i, i + 200)).toContain('flex-wrap: wrap;');
    expect(CSS).toContain('.ds-transfer-footer .ds-btn, .ds-transfer-footer .ds-transfer-option-label { white-space: nowrap; }');
  });
});
