// The release review's findings on the Deploy page, History, the deployment editor and the engine (2026-12-19).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const DEP = read('studio-deploy.js'), RC = read('studio-reconcile.js'), BG = read('background.js'), VE = read('studio-valueedit.js');

describe('a JavaScript regular expression is not a comment', () => {
  const ALL = new Function(`${read('sftk-relmap.js')}\n${read('sftk-mdapi.js')}\n${read('sftk-emailtpl.js')}\n${read('sftk-sweep.js')}\nreturn { sftkSweepForms, sftkSweepRun };`)();
  const types = (path, text) => { const r = ALL.sftkSweepRun(new Map([[path, text]]), ALL.sftkSweepForms('Account', 'Status__c')); return Object.keys(r.byType || r); };
  const lwc = 'unpackaged/lwc/tile/tile.js';
  it('/^\\/*/ does not blank what follows it', () => {
    const t = types(lwc, "const u = p.replace(/^\\/*/, '');\nconst f = 'Account.Status__c';\n");
    expect(t).not.toContain('DocText'); expect(t.length).toBe(1);
  });
  it('a real comment, and a division, are read as before', () => {
    expect(types(lwc, "const a = b / 2; /* Account.Status__c */ const c = d / e;\n")).toEqual(['DocText']);
    expect(types('unpackaged/classes/X.cls', 'Integer a = b / 2; // Account.Status__c / 3\n')).toEqual(['DocText']);
  });
});

describe('the dry run against the run, with counts-only on', () => {
  const R = extractFunctions('studio-reconcile.js', ['sftkDryVsReal']);
  const dry = ids => ({ probe: { byObj: { Account: { probed: 3, wouldWrite: 2, refused: 1 } } }, summary: { Account: ids ? { failedSourceIds: ids } : {} } });
  const real = id => ({ summary: { Account: { inserted: 2, insertedFailed: 1, failedSourceIds: [{ id, label: 'Acme' }] } } });
  it('a dry run whose names were stripped is compared by its counts', () => {
    const r = R.sftkDryVsReal(dry(null), real('1'));
    expect(r.same).toBe(true); expect(r.rows[0].onlyReal).toEqual([]);
  });
  it('with the names kept, another refused record is still told', () => {
    expect(R.sftkDryVsReal(dry([{ id: '2' }]), real('1')).same).toBe(false);
  });
  it('the stored comparison loses its names; the rows the page draws keep them', () => {
    const src = read('studio-core.js'), a = src.indexOf('function _historyStripCountsOnly('), fn = src.slice(a, src.indexOf('\n}', a) + 2);
    const strip = new Function('_settings', `${fn}\nreturn _historyStripCountsOnly;`)({ countsOnly: true });
    const rows = [{ obj: 'Account', onlyReal: [{ id: '1', label: 'Acme' }], onlyDry: [], dryW: 2 }], h = { dryCompare: { same: false, rows } };
    strip([h]);
    expect(h.dryCompare.rows).toEqual([{ obj: 'Account', onlyReal: [], onlyDry: [], dryW: 2 }]);
    expect(rows[0].onlyReal).toHaveLength(1);
  });
});

describe('the report of a run', () => {
  const H = extractFunctions('studio-history.js', ['histRunToCsvRows', 'histRunTotals', 'histRecordDetailNote', 'histFieldContext', 'histHistoryCsvRows']);
  const recs = n => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, label: `L${i}` }));
  const rowsOf = s => { const r = H.histRunToCsvRows({ summary: { Account: s } }, {}), oi = r.header.indexOf('outcome'); return { ...r, by: o => r.rows.filter(x => x[oi] === o) }; };
  it('5,000 updates with 200 kept says it is cut', () => {
    const r = rowsOf({ updated: 5000, targetRecords: recs(200) });
    expect(r.by('written')).toHaveLength(200); expect(r.by('note')).toHaveLength(1);
    expect(r.notes[0]).toBe('Account: detail stored for 200 of 5000 written records — history keeps at most 200 per object.');
  });
  it('a gap under 200 is not blamed on the cap, and updates written into the source are not counted', () => {
    expect(rowsOf({ inserted: 3, relinked: 4, targetRecords: recs(3) }).notes[0]).toContain('updated or relinked child records');
    expect(rowsOf({ inserted: 3, updatedSource: 4, targetRecords: recs(3) }).notes).toEqual([]);
  });
  it('a rollback lists what it deleted and put back, by name', () => {
    const s = { deleted: 2, updated: 1, deletedRecords: [{ id: 'a', name: 'Acme' }, { id: 'b', name: 'Beta' }], restoredRecords: [{ id: 'c', name: 'Cee', partial: true }] };
    const r = rowsOf(s), li = r.header.indexOf('record_label') >= 0 ? r.header.indexOf('record_label') : r.header.indexOf('label');
    expect(r.by('deleted').map(x => x[li])).toEqual(['Acme', 'Beta']);
    expect(r.by('restored')).toHaveLength(1); expect(r.by('summary-only')).toHaveLength(0); expect(r.notes).toEqual([]);
    expect(H.histRecordDetailNote({ summary: { Account: s } }, false)).toBeNull();
    expect(H.histHistoryCsvRows([{ summary: { Account: s } }], {}).rows[0].join('|')).toContain('one row per record');
  });
  it('the History card counts every refused insert, not only the listed ones', () => {
    expect(read('studio-history.js')).toContain('const insN = sftkHistFailedInsCount(run.kind === \'dryrun\' ? {} : s, failedIns,');
  });
});

describe('what a dry run speaks for', () => {
  const { sftkRunCondSig: sig } = extractFunctions('studio-deploy.js', ['sftkRunCondSig']);
  const base = { flows: [], rules: [{ name: 'R', object: 'Account' }], dupe: null, nodes: [{ path: '0', values: null, lookups: {} }] };
  it('a rule unticked, another duplicate rules choice or a typed value is another run', () => {
    const b = sig(base);
    expect(sig({ ...base, rules: [] })).not.toBe(b);
    expect(sig({ ...base, dupe: { objects: ['Account'] } })).not.toBe(b);
    expect(sig({ ...base, dupe: { objects: null } })).not.toBe(sig({ ...base, dupe: { objects: [] } }));
    expect(sig({ ...base, nodes: [{ path: '0', values: { S1: { Name: 'x' } } }] })).not.toBe(b);
    expect(sig({ ...base, nodes: [{ path: '0', lookups: { S1: { ParentId: 'x' } } }] })).not.toBe(b);
  });
  it('order, and a value typed and cleared again, change nothing', () => {
    const two = [{ name: 'R', object: 'Account' }, { name: 'B', object: 'Contact' }];
    expect(sig({ ...base, rules: two })).toBe(sig({ ...base, rules: [...two].reverse() }));
    expect(sig({ ...base, nodes: [{ path: '0', values: { S1: {} }, lookups: null }] })).toBe(sig(base));
  });
  it('the chip, the comparison and the stored dry run all use it', () => {
    expect(DEP).toContain('(last.cond === undefined || last.cond === _depRunCond(p))');
    expect(RC).toContain('cond: _runCond, status: runStatus');
    expect(RC.indexOf('const _runCond =')).toBeLessThan(RC.indexOf('const _dryBefore ='));
  });
});

describe('automation a run left switched off', () => {
  const src = read('sftk-flowpause.js');
  const cut = n => { const a = src.search(new RegExp(`^(?:async )?function ${n}\\(`, 'm')); return src.slice(a, src.indexOf('\n}', a) + 2); };
  const make = (answer, store) => new Function('sendBg', 'sftkOrgKey', 'chrome', `const SFTK_FLOWPAUSE_KEY = 'k';\n${['_sftkFpLit', '_sftkFpMemory', 'sftkFlowPausedStillOff'].map(cut).join('\n')}\nreturn sftkFlowPausedStillOff;`)(
    async m => answer(m.query), u => u, { storage: { local: { get: async () => ({ k: store }), set: async o => { Object.assign(store, o.k); } } } });
  const flows = [{ apiName: 'X', label: 'X', version: 3, defId: '300000000000001AAA' }, { apiName: 'ns__Y', label: 'Y', version: 1, pkg: 'ns' }];
  it('a flow someone activated since is left alone and forgotten; the one still off stays', async () => {
    const store = { org: { X: { version: 3 }, ns__Y: { version: 1 } } };
    const r = await make(q => ({ records: /DurableId IN/.test(q) ? [{ DurableId: '300000000000001', ApiName: 'X', ActiveVersionId: '301' }] : [{ DurableId: '3', ApiName: 'Y', NamespacePrefix: 'ns', ActiveVersionId: null }] }), store)({ orgUrl: 'org', sid: 's' }, flows);
    expect(r.on.map(f => f.apiName)).toEqual(['X']); expect(r.off.map(f => f.apiName)).toEqual(['ns__Y']);
    expect(Object.keys(store.org)).toEqual(['ns__Y']);
  });
  it('an org that cannot be read stops it', async () => {
    await expect(make(() => ({ error: 'down' }), { org: {} })({ orgUrl: 'org', sid: 's' }, flows)).rejects.toThrow('down');
  });
  it('no card and no switch while a run is on, here or in another tab', () => {
    for (const n of ['_depFlowLeftovers', '_depRuleLeftovers']) {
      const a = DEP.indexOf(`async function ${n}(`), body = DEP.slice(a, DEP.indexOf('\n}\n', a));
      expect(body.match(/_depPauseBusy\(p\)/g)).toHaveLength(3);
      expect(body.lastIndexOf('_depPauseBusy(p)')).toBeGreaterThan(body.indexOf('if (!sure) return;'));
    }
    expect(DEP).toContain("navigator.locks.request(SFTK_PAUSE_LOCK + _orgKey(p.targetOrg), { mode: 'shared' }, go)");
  });
});

describe('the matching rule', () => {
  const M = extractFunctions('sftk-matching.js', ['sftkMatchKey', 'sftkMatchingFromNode', 'sftkNormalizeValue', 'sftkPathValue']);
  const B = extractFunctions('background.js', ['sftkMatchKey', 'sftkNormalizeValue', 'sftkPathValue']);
  const key = (rec, m) => { const c = M.sftkMatchingFromNode({ matching: m }); const k = M.sftkMatchKey(rec, c); expect(B.sftkMatchKey(rec, c)).toBe(k); return k; };
  const two = { strategy: 'composite', fields: ['Name', 'Phone'] };
  it('"every field must be filled": an empty part means no key, in the page and in the engine', () => {
    expect(key({ Name: 'John Smith', Phone: null }, two)).toBe('');
    expect(key({ Name: 'John Smith', Phone: '1' }, two)).not.toBe('');
  });
  it('a key the scan picked by itself, and the forgiving rule, keep pairing on what there is', () => {
    expect(key({ Name: 'John Smith' }, { ...two, auto: true })).not.toBe('');
    expect(key({ Name: 'John Smith' }, { ...two, tiered: true })).not.toBe('');
  });
  it('a swap turns the rule round with the orgs', () => {
    const { sftkSwapNodeMatching: swap } = extractFunctions('studio-builder.js', ['sftkSwapNodeMatching']);
    const n = { matching: { strategy: 'composite', fields: ['Ext_A__c', 'Name', 'Owner.Name'] }, upsert: { field: 'Ext_A__c' } };
    swap(n, { Ext_A__c: 'Ext_B__c', Skip__c: null });
    expect(n.matching.fields).toEqual(['Ext_B__c', 'Name', 'Owner.Name']);
    expect(n.matchFieldTgt).toBe('Ext_A__c'); expect(n.upsert.field).toBe('Ext_B__c');
    const o = { matchField: 'Name', matchFieldTgt: 'Legacy__c' }; swap(o, {});
    expect(o).toEqual({ matchField: 'Legacy__c', matchFieldTgt: 'Name' });
    const e = {}; swap(e, {}); expect(e).toEqual({ matchField: null, matchFieldTgt: null });
  });
  it('a suggestion with another first field drops the old target name', () => {
    const s = read('studio-builder-modals.js'), a = s.indexOf("querySelectorAll('[data-match-adopt]')");
    expect(s.slice(a, a + 500)).toContain('if (s.fields[0] !== matchFields[0]) node.matchFieldTgt = null;');
  });
});

describe('smaller ones', () => {
  it('an empty bypass list means no object, in the dry run as in the run', () => {
    expect(RC).not.toContain('!dupFields.dupBypassObjects.length');
  });
  it('the grandchildren that ride under a new child are counted among what a stopped dry run never checked', () => {
    expect(RC).toContain('[...(a.groupA || []), ...(a.groupB || []), ...(a.groupC || [])]');   // 2026-12-20: each record once (sftkRecUniqueInserts)
    expect(RC).toContain('sftkRecUniqueInserts(objType, treePushIds, childActs).perObj)) probeExpected[o] = n;');
  });
  it('✕ Back to the source clears picked lookups too', () => {
    const a = VE.indexOf("eid('dsVeClearAll')?.addEventListener");
    expect(VE.slice(a, a + 900)).toContain('sftkLkpOvClear(node, p.targetOrg, id, f)');
  });
  it('the fallback owners of one target are never offered for another', () => {
    const s = read('studio-builder.js'), a = s.indexOf('async function loadOwnerFallbackUsers('), b = s.slice(a, s.indexOf('\n  }\n', a));
    expect(b.indexOf('_ownerFallbackSelectReset()')).toBeLessThan(b.indexOf('if (!_editingProfile.targetOrg) {'));
    expect(b.match(/if \(stale\(\)\) return;/g)).toHaveLength(2);
  });
  it('an upload gets the time its size needs', () => {
    expect(BG).toContain('sftkTimeoutMs: Math.max(30000, Math.ceil(sftkUtf8Len(csv) / 125))');
  });
});

describe('a call sent twice, or not answered in time', () => {
  const cut = n => { const a = BG.search(new RegExp(`^(?:async )?function ${n}\\(`, 'm')); return BG.slice(a, BG.indexOf('\n}', a) + 2); };
  const make = fetchIt => new Function('sfFetchWithProxy', 'sfErrorMsg', 'API_VERSION', `${cut('sftkResentError')}\n${cut('sfDelete')}\n${cut('sfApexRun')}\nreturn { sfDelete, sfApexRun };`)(fetchIt, (s, b) => `HTTP ${s}: ${b}`, 'v1');
  it('a delete: the mark travels with "not found"', async () => {
    await expect(make(async () => ({ ok: false, status: 404, body: '"gone"', resent: true })).sfDelete('o', 's', 'p')).rejects.toMatchObject({ sftkResent: true });
    const e = await make(async () => ({ ok: false, status: 404, body: '"gone"' })).sfDelete('o', 's', 'p').catch(x => x);
    expect(e.sftkResent).toBeUndefined();
  });
  it('anonymous Apex: a timeout is marked as sent, an answer to the second send as such', async () => {
    await expect(make(async () => { throw new Error('Request timed out after 30 s — URL: x'); }).sfApexRun('o', 's', 'x')).rejects.toMatchObject({ sftkSubmitted: true });
    expect(await make(async () => ({ ok: true, status: 200, body: '{"success":false}', resent: true })).sfApexRun('o', 's', 'x')).toEqual({ success: false, resent: true });
    expect(await make(async () => ({ ok: true, status: 200, body: '{"success":true}' })).sfApexRun('o', 's', 'x')).toEqual({ success: true });
  });
});
