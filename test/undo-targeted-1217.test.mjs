// Owner 2026-12-17: a roll back when the target object holds more rows than a restore point reads comes into 1.1.
// The restore point of such an object is an image of only the records the run is set to change (their target Ids
// are known before the run) plus the list of the records it creates; a roll back reads and acts on exactly those.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const U = extractFunctions('sftk-undo.js', ['sftkUndoMaxRows', 'sftkUndoTargeted', 'sftkUndoListIds', 'sftkUndoCapture', 'sftkUndoDiff']);
const R = extractFunctions('studio-reconcile.js', ['sftkRecUndoTouch']);
const src = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const id = i => 'a0X' + String(i).padStart(12, '0') + 'AAA';

describe('a restore point of only what the run touches', () => {
  it('is taken only above the whole-image limit, and only when the touched records are known and fit', () => {
    const cap = U.sftkUndoMaxRows();
    expect(U.sftkUndoTargeted(cap, [id(1)])).toBe(false);            // the whole image still fits: as before
    expect(U.sftkUndoTargeted(cap + 1, [id(1)])).toBe(true);
    expect(U.sftkUndoTargeted(cap + 1, [])).toBe(true);              // an insert-only run into a large object: the list alone
    expect(U.sftkUndoTargeted(cap + 1, null)).toBe(false);           // not known beforehand: no restore point, as before
    expect(U.sftkUndoTargeted(cap + 1, Array.from({ length: cap + 1 }, (_, i) => id(i)))).toBe(false);
  });
  it('a roll back reads the created records and the imaged ones, each once', () => {
    expect(U.sftkUndoListIds({ createdOnly: true, createdIds: [id(1), id(2), 'not an id'] })).toEqual([id(1), id(2)]);
    expect(U.sftkUndoListIds({ createdOnly: true, targeted: true, createdIds: [id(1)], rows: [{ Id: id(7) }, { Id: id(1) }, { Id: id(8) }] })).toEqual([id(1), id(7), id(8)]);
    expect(U.sftkUndoListIds({ createdOnly: true, createdIds: [id(1)], rows: [{ Id: id(7) }] })).toEqual([id(1)]);   // rows count only for a targeted image
  });
  it('the same diff says what to delete, restore and bring back, from those records alone', () => {
    const before = U.sftkUndoCapture([{ Id: id(7), Note__c: 'old' }, { Id: id(8), Note__c: 'kept' }, { Id: id(9), Note__c: 'gone' }], 10);
    const now = [{ Id: id(1), Note__c: 'made by the run' }, { Id: id(7), Note__c: 'new' }, { Id: id(8), Note__c: 'kept' }];
    const d = U.sftkUndoDiff(before, now);
    expect(d.created).toEqual([id(1)]);
    expect(d.changed.map(c => [c.id, c.fields])).toEqual([[id(7), ['Note__c']]]);
    expect(d.deleted).toEqual([id(9)]);
    expect(d.unchanged).toBe(1);
  });
});

describe('the records a Deploy page run is set to change', () => {
  const base = () => ({ tree: { objectType: 'Account', children: [{ childSObject: 'Contact' }] }, objType: 'Account',
    ovwIds: ['s1', 's2'], driftRows: [{ sourceId: 's1', targetId: 't1' }, { sourceId: 's2', targetId: 't2' }, { sourceId: 's3', targetId: 't3' }], delIds: ['t9'],
    childActs: [{ node: { childSObject: 'Contact' }, cs: { changed: [{ sourceId: 'c1', targetId: 'k1' }, { sourceId: 'c2', targetId: 'k2' }] }, ovwIds: ['c2'], delIds: ['k8'], sel: { relink: new Set(['k5']) } }] });
  it('updates by their target Id, deletes and relinks, per object; an unticked record is not in it', () => {
    expect(R.sftkRecUndoTouch(base())).toEqual({ Account: ['t1', 't2', 't9'], Contact: ['k2', 'k8', 'k5'] });
  });
  it('an insert-only run touches nothing, and says so with an empty list', () => {
    expect(R.sftkRecUndoTouch({ tree: { objectType: 'Account' }, objType: 'Account', ovwIds: [], driftRows: [], delIds: [], childActs: [] })).toEqual({ Account: [] });
  });
  it('a level written by upsert: not known beforehand', () => {
    const o = base(); o.tree.children[0].upsert = { field: 'Ext__c' };
    expect(R.sftkRecUndoTouch(o)).toBe(null);
  });
});

describe('the wiring', () => {
  const und = src('studio-undo.js'), rec = src('studio-reconcile.js');
  it('the capture images the touched records 200 Ids a call and keeps the list open for the created ones', () => {
    expect(und).toContain("o.mode !== 'insert' && typeof sftkUndoTargeted === 'function' && sftkUndoTargeted(n, o.touch)");
    expect(und).toContain('createdOnly: true, targeted: true, touched: ids.length');
    expect(und).toContain("typeof sftkUndoListIds === 'function' ? sftkUndoListIds(o)");
  });
  it('the Deploy page names the touched records, asks every engine call into the target for what it created, and closes the list at the end', () => {
    expect(rec).toContain("touch: _undoTouch ? (_undoTouch[o.objType] || []) : null");
    expect(rec).toContain('legs: undoLegs, createdList: true }');
    expect((rec.match(/runId, \.\.\.\(PROBE \? \{\} : _undoWant\(\)\)/g) || []).length).toBe(3);
    expect((rec.match(/if \(!PROBE\) _undoTake\(res\);/g) || []).length).toBe(3);
    expect(rec).toContain('await sftkUndoCreatedFinish(undoStub, { createdIds: made, summary: sums }, log);');
  });
  it('the no-roll-back question stays only for a run that changes more records than a restore point holds', () => {
    expect(rec).toContain('_tgtHeld > _undoCap && _rootTouchN > _undoCap');
  });
});
