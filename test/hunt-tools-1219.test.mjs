// History, rollback, flows, pages, debugger, Org health and compare findings of the hunt of 2026-12-19.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const { histRunTotals } = extractFunctions('studio-history.js', ['histRunTotals']);
const P = extractFunctions('popup.js', ['sftkFlowRestoreMaxVersion', 'sftkFlowRestoreVerify', 'sftkWfRulesNote']);

describe('histRunTotals', () => {
  it('a failed child update is a failure; an update of the source is told apart', () => {
    const t = histRunTotals({ summary: { Contact: { overwritten: 7, overwrittenFailed: 3 }, Account: { updatedSource: 5 } } });
    expect(t).toMatchObject({ updated: 12, updatedSource: 5, failed: 3 });
  });
});
describe('a flow restored over a Draft', () => {
  const rows = [{ Id: '301new', VersionNumber: 6, Status: 'Draft' }, { Id: '301act', VersionNumber: 5, Status: 'Active' }];
  it('the same number under a new Id is this restore', () => expect(P.sftkFlowRestoreVerify({ records: rows }, 6, ['301old', '301act'])).toEqual({ ok: true, version: 6 }));
  it('the Draft that was there before is not, nor is it without the earlier Ids', () => {
    expect(P.sftkFlowRestoreVerify({ records: rows }, 6, ['301new', '301act']).ok).toBe(false);
    expect(P.sftkFlowRestoreVerify({ records: rows }, 6, []).ok).toBe(false);
  });
});
it('the note about unread workflow rules carries the reason and a next step', () => {
  expect(P.sftkWfRulesNote('INVALID_TYPE')).toContain('(INVALID_TYPE). Press 🔄 Refresh flows');
  expect(P.sftkWfRulesNote('')).toContain('could not be listed. Press 🔄');
});
describe('wiring', () => {
  it('History reads the key a run writes', () => { for (const f of ['studio-history.js', 'sftk-feed.js']) expect(read(f)).toContain('s.overwrittenFailed'); });
  it('an undo whose delete finds the record gone is checked by its own re-read', () => expect(read('sftk-history.js')).toContain('if (sftkUndoVerifyEval(step.verify, now).ok)'));
  it('Org health is busy per org', () => expect(read('studio-orghealth.js')).not.toMatch(/_ohBusy\.(has|add|delete)\(card/));
  it('a log search walks its own copy of the list', () => expect(read('apex-debugger.js')).toContain('const log = list[my];'));
  it('a package\'s record type and page go by their full names', () => {
    const s = read('lightning-pages.js');
    expect(s).toContain('DeveloperName: `${r.NamespacePrefix}__${r.DeveloperName}`');
    expect(s).toContain('`${prevPage.NamespacePrefix}__${prevPage.DeveloperName}`');
  });
  it('after the rollback ended the plan page is not drawn again', () => expect(read('studio-rollback.js')).toContain('if (!ctx || me.executing || me.result) return;'));
});
