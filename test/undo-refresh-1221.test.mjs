// Owner 2026-12-21: after an Undo of one restored flow Field Cleaner scanned the whole org again ("why should we rescan
// the whole org… imagen a big enterprise org. every scan can take a lot of time"). An undo now reads back only the
// rows it put back; the whole scan stays for the Re-scan button and for an undo whose result is not known.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction } from './extract.mjs';

const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const cand = extractFunction('field-cleaner.js', 'fcUndoFlowCandidates');
const body = FC.slice(FC.indexOf('async function _undoRefresh('), FC.indexOf('async function undoRow('));

describe('which versions of a restored flow are read', () => {
  const vers = [{ Id: '301000000000005AAA', VersionNumber: 5, Status: 'Active' }, { Id: '301000000000004AAA', VersionNumber: 4, Status: 'Obsolete' },
    { Id: '301000000000003AAA', VersionNumber: 3, Status: 'Obsolete' }, { Id: '301000000000002AAA', VersionNumber: 2, Status: 'Obsolete' }];
  it('the newest, the active one and the ones the list showed before; the others are not read', () => {
    expect(cand(vers, new Set(['301000000000003'])).map(v => v.VersionNumber)).toEqual([5, 3]);
    expect(cand([{ ...vers[0], Status: 'Draft' }, { ...vers[1], Status: 'Active' }, vers[2]], new Set()).map(v => v.VersionNumber)).toEqual([5, 4]);
  });
  it('never more than six, and nothing for no versions', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ Id: `30100000000${String(100 + i)}0AAA`, VersionNumber: 40 - i, Status: 'Obsolete' }));
    expect(cand(many, new Set(many.map(v => v.Id.substring(0, 15))))).toHaveLength(6);
    expect(cand(null, null)).toEqual([]);
  });
});

describe('a flow whose every version was deleted is found again by its API name', () => {
  const api = extractFunction('field-cleaner.js', 'fcUndoFlowApi');
  it('the name comes from the undo step own re-read', () => {
    const e = { toolUndo: { steps: [{ verify: { query: "SELECT Id FROM Flow WHERE Definition.DeveloperName = 'SFTK_Fc_Set_Code' AND Status = 'Active'" } }] } };
    expect(api(e)).toBe('SFTK_Fc_Set_Code');
    expect(api({ toolUndo: { steps: [{ verify: { query: 'SELECT Id FROM Layout' } }] } })).toBe('');
    expect(api(null)).toBe('');
  });
});

describe('an undo reads back its own rows', () => {
  it('the three undo paths call the refresh; the scan button is pressed only when the result is not known', () => {
    expect(FC).toContain("await _undoRefresh([String(list[0].row || componentId)], subj, list);");
    expect(FC).toContain("await renderUndoAll(); await _undoRefresh([String((undone && undone.row) || '')], subj, [undone]); return; }");
    expect(FC).toContain("if (!res.failed.length && !res.stopped && res.ok === list.length) { await _undoRefresh(list.map(e => String(e.row || '')), subj, list); return; }");
  });
  it('a row the scan does not know, an entry with no row, or a failed read falls back to the whole scan', () => {
    expect(body).toContain("if (!scan || !ids.length || ids.some(x => !x) || !_selObj || !_selField) return full();");
    expect(body).toContain('else return full();');
    expect(body).toContain("if (!vers.length) return full();");
    expect(body).toContain("if (!rd || rd.error || !rd.Metadata) return full();");
  });
  it('a flow is read by its definition and its restored version replaces the old rows; no dependency scan is run', () => {
    expect(body).toContain("Definition.DeveloperName = '${f.api}' AND Definition.NamespacePrefix = null");
    expect(body).toContain("`DefinitionId = '${f.defId}'`} ORDER BY VersionNumber DESC");
    expect(body).toContain('if (sftkFlowRefScan(rd.Metadata, tester).length) fresh.push(');
    expect(body).not.toContain('MetadataComponentDependency');
    expect(body).not.toContain('runScan(');
  });
  it('rows that stay done keep their own line and Undo through the redraw; a dropped row is remembered', () => {
    expect(body).toContain("if (at && at !== n) at.replaceWith(n); }");
    expect(FC).toContain("if (fixed.has(id)) scan.gone.set(id, { dep: d, defId:");
  });
});

describe('other places that read more than changed', () => {
  const POP = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');
  it('a confirmed workflow rule delete drops the rule from the list; only an unconfirmed one reads the list again', () => {
    expect(POP).toContain('if (!unconfirmed.length && Array.isArray(_wfRules)) { const goneIds = new Set(gone.map(r => r.id)); _wfRules = _wfRules.filter(r => !goneIds.has(r.id)); }');
    expect(POP).toMatch(/_wfRules\.filter\(r => !goneIds\.has\(r\.id\)\); \}\r?\n  else await loadWorkflowRules\(orgUrl, sid\);/);
  });
});

// 2026-12-23, seen on the 1.1 video take: Replace on one flow, "Delete versions, flow off" on a second, Undo on the
// first - and the second came back as open work ("v0, v0 - not active", Delete 4 old versions). Its finished card is
// named by its old active version; with the versions deleted the list drawn again names it by another one.
describe('a finished flow card is put back over its new row, whichever version names it now', () => {
  const target = extractFunction('field-cleaner.js', 'fcUndoKeepTarget');
  const before = [{ primaryId: '301A67', versions: [{ id: '301A68' }, { id: '301A67' }, { id: '301A66' }] }, { primaryId: '301B71', versions: [{ id: '301B71' }] }];
  it('the versions were deleted: the new card is named by its first version, and it is found by a shared version', () => {
    const after = [{ primaryId: '301A68', versions: [{ id: '301A68' }, { id: '301A67' }, { id: '301A66' }] }];
    expect(target('301A67', before, after)).toBe('301A68');
  });
  it('a second redraw: the kept node still carries its first id, the cards carry the newer one', () => {
    const mid = [{ primaryId: '301A68', versions: [{ id: '301A68' }, { id: '301A67' }] }];
    expect(target('301A67', mid, [{ primaryId: '301A66', versions: [{ id: '301A66' }, { id: '301A67' }] }])).toBe('301A66');
  });
  it('a row that is not a flow card, or a card the new list does not hold, keeps its id', () => {
    expect(target('00hLayout', before, before)).toBe('00hLayout');
    expect(target('301B71', before, [])).toBe('301B71');
    expect(target('', null, null)).toBe('');
  });
  it('the refresh uses it, and a list joined later treats a card as fixed by any of its versions', () => {
    expect(body).toContain("eid('fcItem_' + fcUndoKeepTarget(");
    expect(FC).toContain('if (fixed.has(c.primaryId) || c.versions.some(v => fixed.has(v.id)))');
  });
});

// Owner 2026-12-23: "we need to scan for these issues" — the scan for redraws that reopen finished work.
describe('after an undo, a row that stays done is not counted as a blocker again', () => {
  const fcDoneBlockerTypes = extractFunction('field-cleaner.js', 'fcDoneBlockerTypes');
  const deps = [
    { MetadataComponentId: 'A', MetadataComponentType: 'ValidationRule' },
    { MetadataComponentId: 'B', MetadataComponentType: 'ValidationRule' },
    { MetadataComponentId: 'L', MetadataComponentType: 'Layout' },
    { MetadataComponentId: 'P', MetadataComponentType: 'ApexClass', _pkg: true },
  ];
  const gates = d => (d.MetadataComponentType === 'ValidationRule' || d.MetadataComponentType === 'ApexClass') && !d._pkg;
  it('rule A stays done after B is undone: its kind counts one less', () => {
    expect(fcDoneBlockerTypes(['A'], deps, gates)).toEqual(['ValidationRule']);
  });
  it('a done row of a kind that is not a blocker to clear, or of a package, changes nothing', () => {
    expect(fcDoneBlockerTypes(['L', 'P'], deps, gates)).toEqual([]);
  });
  it('a row is counted once, and a row the scan no longer lists is skipped', () => {
    expect(fcDoneBlockerTypes(['A', 'A', 'B', 'gone'], deps, gates)).toEqual(['ValidationRule', 'ValidationRule']);
    expect(fcDoneBlockerTypes(null, null, gates)).toEqual([]);
  });
  it('the undo refresh takes them off after its redraw, and both redraws carry a row\'s failure line', () => {
    const src = FC;
    expect(src).toContain("for (const t of fcDoneBlockerTypes(keep.map(n => n.id.replace(/^fcItem_/, '')), scan.deps,");
    expect(src).toContain('_rowNotesBack(notes, reopened, id => fcUndoKeepTarget(id, cardsBefore, _flowCards));');
    expect(src.split('const notes = _rowNotesTake();').length).toBe(3);
  });
});

describe('Copy values runs once at a time, whatever a redraw draws', () => {
  it('a second press while it runs does nothing, and the redrawn button is disabled', () => {
    expect(FC).toContain('if (!st || st.running) return;');
    expect(FC).toContain('try { await _copyRunNow(); } finally { st.running = false; }');
    expect(FC).toContain(`id="fcCopyGo"\${n && !st.running ? '' : ' disabled'}>`);
  });
});
