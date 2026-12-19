// Field Cleaner findings of the hunt of 2026-12-19.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const src = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const F = extractFunctions('field-cleaner.js', ['fcUndoErrText', 'fcRemovedTexts', 'fcPkgOfFullName', 'fcListViewPkg', 'sftkFcNsFullName']);
const V = extractFunctions('sftk-history.js', ['sftkUndoVerifyEval', '_sftkHistPick']).sftkUndoVerifyEval;

describe('the undo of a report fix is verified by what the fix took out', () => {
  const before = { detailColumns: ['ACCOUNT.NAME', 'Account.X__c'], reportFilters: [{ column: 'Account.X__c', value: 'a' }], name: 'R' };
  const after = { detailColumns: ['ACCOUNT.NAME'], reportFilters: [], name: 'R' };
  const holds = F.fcRemovedTexts(before, after);
  it('lists each text that went, with its count', () => {
    expect(holds).toContainEqual({ text: 'Account.X__c', n: 2 });
    expect(holds.some(h => h.text === 'ACCOUNT.NAME' || h.text === 'R')).toBe(false);
  });
  it('holds on the restored report, fails on the fixed one, on a half restore and on no answer', () => {
    const spec = { path: 'p', pick: 'reportMetadata', holds, text: { ok: 'back', bad: 'not back' } };
    expect(V(spec, { reportMetadata: before })).toEqual({ ok: true, text: 'back' });
    expect(V(spec, { reportMetadata: after }).ok).toBe(false);
    expect(V(spec, { reportMetadata: { ...before, reportFilters: [] } }).ok).toBe(false);
    expect(V(spec, {}).ok).toBe(false);
    expect(V(spec, { error: 'timeout' }).ok).toBe(false);
  });
});
describe('a failed single undo', () => {
  it('says whether the org changed', () => {
    expect(F.fcUndoErrText({ text: 'Locked.', written: false })).toBe('The undo did not go through: Locked.');
    expect(F.fcUndoErrText({ text: '1 of 2 steps verified', written: true })).toContain('ran in part');
    expect(F.fcUndoErrText(null)).toContain('no answer');
  });
  it('is drawn by the bar itself, so a redraw keeps it', () => {
    expect(src).toContain('${_undoOneErr ? `<div class="fc-undoall-err">${esc(_undoOneErr.text)}</div>` : \'\'}');
  });
});
describe('package components', () => {
  it('a matching rule, a quick action and a custom metadata record are a package\'s by their own name only', () => {
    expect(F.fcPkgOfFullName(F.sftkFcNsFullName('Account', 'R', 'ns'), '')).toBe('ns');
    expect(F.fcPkgOfFullName(F.sftkFcNsFullName('ns__Obj__c', 'R', null), '')).toBe('');
    expect(F.fcPkgOfFullName('ns__Map.Mine', '')).toBe('');
    expect(F.fcPkgOfFullName('ns__Map.ns__Theirs', '')).toBe('ns');
  });
  it('rows the scan itself adds are asked for their package too', () => {
    expect(src).toContain('for (const d of [...(existingDeps || []), ...hits]) if (d && !d._pkg && FC_PKG_KINDS.has(');
    expect(src).toContain('.filter(r => !fcPkgOfState(r.ManageableState, r.NamespacePrefix));');
  });
  it('a related list is asked for its package through its page layout', () => {
    expect(src).toContain("FROM ${type === 'LayoutRelatedList' ? 'Layout' : type} WHERE Id IN");
  });
  it('code is looked up with its own namespace', () => {
    expect(src.match(/\$\{nsIs\}`/g).length).toBe(3);
  });
});
describe('what the user did survives a list drawn again for a late answer', () => {
  it('all three late joins go through _redrawJoined; the comparison is drawn into the new list', () => {
    expect(src.match(/await _redrawJoined\(/g).length).toBe(3);
    expect(src).toContain('if (at && at !== p) at.replaceWith(p);');
    expect(src).toContain('if (_copyState) renderCopyValues();');
  });
});
describe('reads', () => {
  it('a strip that left no grant row is a success', () => {
    expect(src).toContain('return { ok: !row || (!row.PermissionsRead && !row.PermissionsEdit), text: null };');
  });
  it('a custom setting is read past 200 rows, and what is left is said', () => {
    expect(src).toContain("ORDER BY Id LIMIT 200` });");
    expect(src).toContain('records were read — search the rest');
  });
});
