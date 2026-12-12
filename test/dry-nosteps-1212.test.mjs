// Owner 2026-12-12, on a dry run result with the folded card "Step by step: what the dry run did, and the engine's
// notes" under the reason cards: "remove this card." A finished dry run ends after its reason cards; a real run
// keeps its step-by-step fold.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const RC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');

describe('a dry run result has no step-by-step card', () => {
  it('the lines of a dry run are taken off the page, not folded', () => {
    expect(RC).toContain('const noSteps = !o.real;');
    expect(RC).toContain('if (noSteps) { for (const n of rest.concat(notes)) if (n && n.parentNode) n.parentNode.removeChild(n); }');
    expect(RC).not.toContain('Step by step: what the dry run did');
  });
  it('a real run keeps its fold, open when the run did not finish', () => {
    expect(RC).toContain("'Step by step: what the run did, and the engine\\'s notes'");
    expect(RC).toContain('if (o.openSteps) d.open = true;');
  });
  it('an error line of the dry run is still said under the table, and more than six say what to do', () => {
    expect(RC).toContain("h.textContent = errs.length === 1 ? 'Error:' : `Errors (${errs.length}):`");
    expect(RC).toContain('more: dry-run fewer records at a time to see each');
  });
});
