// Owner 2026-12-21, on the three known gaps listed before the release: "i want to fix these findings as well before
// the release". (1) Replace on a flow or a rule is known before the click, like Remove. (2) Restoring a History backup
// on the Toolkit page is one step under the save lock. (3) A rescan of the same field keeps the reports the report
// scan found, each read again.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { extractFunction } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const FC = read('field-cleaner.js');

describe('Replace, known before the click', () => {
  const refusal = extractFunction('sftk-flowsurgery.js', 'sftkFlowSwapRefusal');
  it('a swap that changes something is not refused', () => {
    expect(refusal({ changed: [{}], skipped: [{}] }, 'New__c')).toBe('');
    expect(refusal(null, 'New__c')).toBe('');
  });
  it('nothing can be pointed at the new field: the reason, the count and what to do', () => {
    const t = refusal({ changed: [], skipped: [{}, {}] }, 'New__c');
    expect(t).toContain('pointed at New__c');
    expect(t).toContain('2 places');
    expect(t).toContain('Flow Builder');
    expect(refusal({ changed: [], skipped: [{}] }, 'New__c')).toContain('1 place where');
  });
  it('the row drops its Replace button and says why; the check waits for the Remove check and a picked field', () => {
    expect(FC).toContain('const move = (_replOn() && !_swapWhy(id)) ?');
    expect(FC).toContain('⇄ Replace is not possible here: ${why}.');
    expect(FC).toMatch(/if \(!scan \|\| !scan\.preDone \|\| !scan\.preSrc \|\| !_replOn\(\)/);
    expect(FC).toMatch(/renderCopyValues\(\);\r?\n    _preflightSwap\(\);/);
    expect(FC).toContain('if (_lastScan !== scan || scan.preSwap !== ps) return;');
  });
});

describe('reports over a rescan of the same field', () => {
  const join = extractFunction('sftk-reportclean.js', 'sftkRptJoinRows');
  it('a found report becomes a row unless the list already holds it', () => {
    const rows = join([{ Id: '00O000000000001AAA', Name: 'R1' }, { Id: '00O000000000002AAA', Name: 'R2' }],
      [{ MetadataComponentType: 'Report', MetadataComponentId: '00O000000000001' }], 'F__c');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ MetadataComponentId: '00O000000000002AAA', MetadataComponentName: 'R2', MetadataComponentType: 'Report', _supplemental: true });
    expect(join(null, null, 'F__c')).toEqual([]);
  });
  it('the scan asks the earlier finds again and joins them to the list', () => {
    expect(FC).toContain('await _rptRecheck(_rptScan, _selObj.api, _selField.api,');
    expect(FC).toContain('_rptScan = rptKeep.scan;');
    expect(FC).toContain('...supHits, ...rptKeep.rows], fieldId');
    expect(FC).toContain("if (!prev || (prev.status !== 'done' && prev.status !== 'stopped')) return { scan: null, rows: [] };");
  });
});

describe('Restore a backup on the Toolkit page holds the save lock', () => {
  function load(studio) {
    const store = { sftk_history: [] }, asked = [];
    const ctx = vm.createContext({
      console: { warn() {}, log() {} }, setTimeout,
      navigator: { locks: { request: async (name, a, b) => { asked.push(name); return (typeof a === 'function' ? a : b)({}); } } },
      chrome: { storage: { local: { get: async k => ({ [k]: store[k] }), set: async v => { Object.assign(store, JSON.parse(JSON.stringify(v))); } } } },
      sftkArchList: async () => [],
    });
    if (studio) { ctx._history = []; ctx.storageSaveHistory = async () => {}; }
    vm.runInContext(read('sftk-history.js'), ctx);
    return { H: ctx, store, asked };
  }
  const e = { id: 'fc_1', kind: 'tool', tool: 'Field Cleaner', profileName: 'c', targetOrg: 'https://a.my.salesforce.com', startedAt: '2026-01-01T00:00:00.000Z' };
  it('the read, the merge and the write run inside sftk-history-save', async () => {
    const { H, store, asked } = load(false);
    const res = await H.sftkHistoryRestoreBackup([e], 'n');
    expect(res.added).toBe(1);
    expect(store.sftk_history).toHaveLength(1);
    expect(asked).toContain('sftk-history-save');
  });
  it('Data Studio does not take it here: its own save does', async () => {
    const { H, asked } = load(true);
    await H.sftkHistoryRestoreBackup([e], 'n');
    expect(asked).not.toContain('sftk-history-save');
  });
});
