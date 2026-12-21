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
    expect(body).toContain("for (const n of keep) { const at = eid(n.id); if (at && at !== n) at.replaceWith(n); }");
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
