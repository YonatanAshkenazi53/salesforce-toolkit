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

// Seen live 2026-12-12: the record button of an UPDATED record of a dry run said "the source record of this row is not known".
import { extractFunctions } from './extract.mjs';
describe('the record window of an updated record opens from a dry run too', () => {
  const F = extractFunctions('studio-reconcile.js', ['sftkRunSrcOfTarget']);
  const scan = { changed: [{ sourceId: 'S1', targetId: '003h9000005Dfc8AAC' }], identical: [{ sourceId: 'S2', targetId: 'T2' }], linkMismatch: [{ sourceId: 'S3', targetId: 'T3' }], missingInTarget: [{ sourceId: 'S4' }] };
  it('finds the pair in changed, synced and link-differs rows, by 15 or 18 characters', () => {
    expect(F.sftkRunSrcOfTarget(scan, '003h9000005Dfc8AAC')).toBe('S1');
    expect(F.sftkRunSrcOfTarget(scan, '003h9000005Dfc8')).toBe('S1');
    expect(F.sftkRunSrcOfTarget(scan, 'T2')).toBe('S2');
    expect(F.sftkRunSrcOfTarget(scan, 'T3')).toBe('S3');
  });
  it('says nothing for a record the scan does not hold, or no scan', () => {
    expect(F.sftkRunSrcOfTarget(scan, 'T9')).toBe('');
    expect(F.sftkRunSrcOfTarget(null, 'T2')).toBe('');
    expect(F.sftkRunSrcOfTarget(scan, '')).toBe('');
  });
  it('the button asks the scan when the run did not pair the record', () => {
    expect(RC).toContain("sftkRunSrcOfTarget(scanOf, tgtId) || '';");
    expect(RC).toContain('>▸ record</button>');
  });
});

// Owner 2026-12-02 / 2026-12-12: the comparison lines under a run read as if the dry run had been updated.
describe('the comparison under a run says whose result it is', () => {
  const G = extractFunctions('studio-reconcile.js', ['sftkDryWhen']);
  it('names the dry run by its time, and nothing when the time is not known', () => {
    expect(G.sftkDryWhen(new Date(2026, 11, 12, 14, 5).getTime())).toBe(' of 14:05');
    expect(G.sftkDryWhen(null)).toBe('');
    expect(G.sftkDryWhen('nonsense')).toBe('');
  });
  it('both sentences say the dry run stays as it was, and the result still reads them', () => {
    expect(RC.split("(the dry run's own result stays as it was)").length - 1).toBe(2);
    expect(RC).not.toContain('Dry run and real run agree');
    expect(RC).toContain("/compared with the dry run.*: the two agree\\./.test(t)");
  });
});
