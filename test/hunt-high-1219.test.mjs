// The five high findings of the hunt of 2026-12-19, each a wrong write or a lost safeguard.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('record types are matched with their namespace', () => {
  const B = extractFunctions('background.js', ['sftkRecordTypeMap']).sftkRecordTypeMap;
  const R = extractFunctions('studio-reconcile.js', ['sftkRecordTypeMap']).sftkRecordTypeMap;
  const own = { Id: 's1', DeveloperName: 'Partner' }, pkg = { Id: 's2', DeveloperName: 'Partner', NamespacePrefix: 'ns' };
  const tOwn = { Id: 't1', DeveloperName: 'Partner', NamespacePrefix: null }, tPkg = { Id: 't2', DeveloperName: 'Partner', NamespacePrefix: 'ns' };
  it.each([['background', B], ['studio', R]])('%s: own to own and package to package, in either read order', (_, f) => {
    for (const tgt of [[tOwn, tPkg], [tPkg, tOwn]]) expect(f([own, pkg], tgt)).toEqual({ map: { s1: 't1', s2: 't2' }, unmatched: [] });
  });
  it.each([['background', B], ['studio', R]])('%s: one record type of the bare name is taken, two are never guessed between', (_, f) => {
    expect(f([own], [tPkg]).map.s1).toBe('t2');
    const r = f([own], [tPkg, { Id: 't3', DeveloperName: 'Partner', NamespacePrefix: 'zz' }]);
    expect(r.map.s1).toBe(null); expect(r.unmatched).toEqual(['Partner']);
    expect(f([pkg], []).unmatched).toEqual(['ns__Partner']);
    expect(f(undefined, undefined)).toEqual({ map: {}, unmatched: [] });
  });
  it('the two copies are one function, and every query reads the namespace', () => {
    const cut = s => s.slice(s.indexOf('function sftkRecordTypeMap'), s.indexOf('\n}\n', s.indexOf('function sftkRecordTypeMap')));
    expect(cut(read('background.js'))).toBe(cut(read('studio-reconcile.js')));
    for (const f of ['background.js', 'studio-reconcile.js']) expect(read(f)).not.toContain('SELECT Id, DeveloperName FROM RecordType');
  });
});

describe('Flow switches: the org\'s own flow keeps its own definition', () => {
  const F = extractFunctions('sftk-flowbulk.js', ['sftkFlowBulkRows', 'sftkFlowBulkKinds', 'sftkFlowKindOf']);
  const view = [{ ApiName: 'Sync', Label: 'Own', IsActive: true, TriggerType: 'RecordAfterSave' }, { ApiName: 'Sync', NamespacePrefix: 'ns', Label: 'Pkg', IsActive: true, TriggerType: 'RecordAfterSave' }];
  const o = { Id: 'dOwn', DeveloperName: 'Sync' }, p = { Id: 'dPkg', DeveloperName: 'Sync', NamespacePrefix: 'ns' };
  it('whichever definition is read last', () => {
    for (const defs of [[o, p], [p, o]]) {
      const rows = F.sftkFlowBulkRows(view, defs, {});
      expect(rows.find(r => r.label === 'Own').defId).toBe('dOwn');
      expect(rows.find(r => r.label === 'Pkg').defId).toBe('dPkg');
    }
  });
  it('is read back and undone by the definition\'s id', () => {
    expect(read('dependency-map.js')).not.toMatch(/FROM FlowDefinitionView WHERE ApiName/);
  });
});

describe('Pause flows: a switch-off nobody could confirm is treated as possibly off', () => {
  const M = extractFunctions('sftk-flowpause.js', ['sftkFlowPauseMaybeOff']).sftkFlowPauseMaybeOff;
  const f = [{ apiName: 'A' }];
  it('accepted and not re-read, or no clear answer: maybe; shown ON or refused: no', () => {
    expect(M(f, [{ ok: false, accepted: true, text: 'could not be re-read' }])).toEqual(f);
    expect(M(f, [{ ok: false, accepted: true, verified: true, detail: { isOn: true } }])).toEqual([]);
    expect(M(f, [{ ok: false, text: 'Request timed out after 30 s' }])).toEqual(f);
    expect(M(f, [{ ok: false, text: 'HTTP 400 bad request' }])).toEqual([]);
    expect(M(f, [{ ok: true, accepted: true }])).toEqual([]);
  });
  it('those flows are remembered, undoable and switched back on', () => {
    const s = read('sftk-flowpause.js');
    expect(s).toContain('touched = [...r.done, ...(r.maybe || [])];');
    expect(s).toContain('for (const x of flows) m[x.apiName] =');   // since the release review: before the first switch
    expect(s).toContain('undo: touched.length ? { steps: touched.map(f => ({');
    expect(s).toContain('await sftkFlowPauseOn(sess, touched, send)');
  });
});

describe('User Copy: a row the user unticked stays unticked through a redraw', () => {
  const s = read('user-copy.js');
  it('puts the picks back after every render and forgets them for another pair of users', () => {
    expect(s).toContain("inner.innerHTML = html;\n    _ucPickRestore(inner);");
    expect(s).toContain('async function loadAndPreview() {\n    _ucPicks.clear();');
    expect(s).toContain('if (!cb.disabled && _ucPicks.has(k)) cb.checked = _ucPicks.get(k);');
  });
});
