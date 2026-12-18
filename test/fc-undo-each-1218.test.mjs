// Owner 2026-12-18: "i did one specific undo, it rescaned all the metadata and i can't see the specific undo's any
// more". A row fixed before a re-scan no longer uses the field, so it has no row to carry its undo: every change
// that can still be undone is listed under the "can be undone" bar with its own button.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('field-cleaner.js', ['fcUndoLines']);
const src = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');

describe('each change keeps its own undo after a re-scan', () => {
  it('one line a change, in the order given, with its time', () => {
    const l = F.fcUndoLines([{ id: 'h2', profileName: 'Remove  Account.X__c from\n layout A', startedAt: '2026-12-18T09:41:07.000Z' }, { id: 'h1', profileName: '', startedAt: '' }, null, { profileName: 'no id' }]);
    expect(l.map(x => [x.id, x.title])).toEqual([['h2', 'Remove Account.X__c from layout A'], ['h1', 'A change']]);
    expect(l[0].when).toMatch(/\d{1,2}.\d\d/);
    expect(l[1].when).toBe('');
  });
  it('the bar draws a button for each and undoes only that entry', () => {
    expect(src).toContain('class="btn btn-secondary btn-sm fc-undoall-one" data-undo-id="${esc(l.id)}"');
    expect(src).toContain('const r = await sftkHistoryUndo(b.dataset.undoId, {});');
  });
});
