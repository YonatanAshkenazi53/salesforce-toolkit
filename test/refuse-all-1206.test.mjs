// Owner 2026-12-06, on a dry run with seven refusal cards, each with its own "Switch … off for the run" button:
// "can we do a switch them all off button?"
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const R = extractFunctions('studio-reconcile.js', ['sftkRefuseAllHtml']);
const rec = readFileSync('studio-reconcile.js', 'utf8');
const dep = readFileSync('studio-deploy.js', 'utf8');

describe('one button that ticks every rule and flow the cards name', () => {
  it('is offered from two cards with a button of their own, and counts them', () => {
    expect(R.sftkRefuseAllHtml(0)).toBe('');
    expect(R.sftkRefuseAllHtml(1)).toBe('');
    const h = R.sftkRefuseAllHtml(6);
    expect(h).toContain('data-refuse-fix-all');
    expect(h).toContain('Switch all 6 off for the run');
    expect(h).toContain('A duplicate rule is never switched off');
  });
  it('sits in the heading over the reasons and counts only the cards that carry a button', () => {
    expect(rec).toContain("sftkRefuseAllHtml(cards.filter(c => c.querySelector('[data-refuse-fix]')).length)");
  });
  it('ticks each card quietly, then paints the list once and says what it did', () => {
    expect(dep).toContain("box.querySelectorAll('[data-refuse-fix]:not(:disabled)')");
    expect(dep).toContain('_depPauseTickByName(b.dataset.refuseFix, b.dataset.refuseObj, b.dataset.refuseName, true)');
    expect(dep).toContain('if (quiet) return true;');
    expect(dep).toContain("'Not in the Automation list of this run: ' + missed.join(', ')");
  });
});
