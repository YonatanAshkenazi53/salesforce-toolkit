// Owner 2026-12-21/22: "why should we rescan the whole org" / "imagen a big enterprise org. every scan can take a lot
// of time" / "Apply all of them". Six places read the whole org again after a small change; each now reads back only
// what the change touched, and falls back to the whole read when it cannot tell.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction, extractFunctions } from './extract.mjs';

const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('Deploy page: a merge or a remembered decision reads back its own object', () => {
  const { sftkDeployChangeFrom } = extractFunctions('studio-deploy.js', ['sftkDeployChangeFrom'], { 'studio-deploy.js': ['sftkDeployObjects'] });
  const tree = { objectType: 'Account', children: [{ childSObject: 'Contact', children: [{ childSObject: 'Case' }] }, { childSObject: 'Opportunity' }, { childSObject: 'Contact' }] };
  it('a child object: every place it stands in the tree', () => {
    expect(sftkDeployChangeFrom(tree, 'Contact')).toEqual({ from: ['0', '2'] });
    expect(sftkDeployChangeFrom(tree, 'Case')).toEqual({ from: ['0.0'] });
  });
  it('the root, no object, or an object the tree does not hold: the whole deployment', () => {
    expect(sftkDeployChangeFrom(tree, 'Account')).toBeUndefined();
    expect(sftkDeployChangeFrom(tree, '')).toBeUndefined();
    expect(sftkDeployChangeFrom(tree, 'Lead')).toBeUndefined();
  });
  // review 2026-12-22: a merge deletes records and moves the lookups of other objects, and its History entry made the
  // page read everything again anyway, after the part: a merge reads the whole deployment, once
  it('a remembered decision or a pairing reads its object; a merge reads the whole deployment', () => {
    const D = src('studio-deploy.js');
    expect(D).toContain('if (opts.rescan !== false) await _depRescan(p);');
    expect(D.match(/await _depRescan\(p, sftkDeployChangeFrom\(p\.tree, isRoot \? '' : cur\.obj\)\);/g)).toHaveLength(1);
    expect(D).toContain("'success', 6000); await _depRescan(p); }");
    expect(D.match(/await _depRescan\(p, sftkDeployChangeFrom\(full\.tree, obj\)\);/g)).toHaveLength(2);   // pair and take-back: every place of the object
    expect(D).not.toContain("atU.pathKey !== '' ? { from: [atU.pathKey] }");
  });
});

describe('Flows: a restore reads back the restored flows only', () => {
  const names = extractFunction('popup.js', 'sftkRestoredFlowNames');
  const merge = extractFunction('popup.js', 'sftkFlowsMergeFresh');
  it('the names to ask for; a name that cannot go in a query means the whole load', () => {
    expect(names([{ ApiName: 'A_Flow' }, { FullName: 'B_Flow-3' }, { _wf: true, ApiName: 'Account.Rule' }, { ApiName: 'A_Flow' }])).toEqual(['A_Flow', 'B_Flow']);
    expect(names([{ ApiName: "x' OR Id != '" }])).toBeNull();
  });
  it('the versions of those flows are replaced, the other flows are the same objects', () => {
    const other = { Id: '301A', MasterLabel: 'Zed', ApiName: 'Zed', VersionNumber: 1 };
    const list = [{ Id: '301B', MasterLabel: 'A Flow', ApiName: 'A_Flow', VersionNumber: 1 }, other];
    const out = merge(list, [{ Id: '301B', MasterLabel: 'A Flow', VersionNumber: 1, Definition: { DeveloperName: 'A_Flow' } }, { Id: '301C', MasterLabel: 'A Flow', VersionNumber: 2, Status: 'Draft', Definition: { DeveloperName: 'A_Flow' } }], ['A_Flow']);
    expect(out.map(f => f.Id)).toEqual(['301B', '301C', '301A']);
    expect(out[2]).toBe(other);
    expect(out[1].ApiName).toBe('A_Flow');
  });
  it('the restore no longer loads every flow, and a failed read falls back to it', () => {
    const P = src('popup.js');
    const fn = P.slice(P.indexOf('async function refreshRestoredFlows('), P.indexOf('async function performRestore('));
    expect(fn).toContain('WHERE Definition.DeveloperName IN (');
    expect(fn).toContain('if (!q || q.error || !Array.isArray(q.records)) return loadFlows();');
    expect(fn).not.toContain('DependencyMap.reset()');
    const restore = P.slice(P.indexOf("btn.textContent = '⏳ Restoring…';"), P.indexOf('// After a restore only the restored flows are read again'));
    expect(restore).not.toMatch(/\bloadFlows\(\)/);
    expect(restore.match(/refreshRestoredFlows\(successes\)/g)).toHaveLength(2);
  });
});

describe('Flow Access: the table is patched from the read of the pairs that changed', () => {
  const patch = extractFunction('flow-permissions.js', 'sftkFlowAccessPatch');
  const am = { F1: [{ permSetId: 'P1', label: 'One', accessId: 'a1' }, { permSetId: 'P9', label: 'Nine', accessId: 'a9' }], F7: [{ permSetId: 'P1', label: 'One', accessId: 'a7' }] };
  const bp = { P1: [{ flowId: 'F1', label: 'Flow 1' }, { flowId: 'F7', label: 'Flow 7' }], P9: [{ flowId: 'F1', label: 'Flow 1' }] };
  it('a new grant appears, a grant that is gone disappears, other pairs are untouched', () => {
    const out = patch(am, bp, [{ Id: 'F1', MasterLabel: 'Flow 1' }], [{ Id: 'P1', Label: 'One' }, { Id: 'P2', Label: 'Two' }], [{ Id: 'n2', ParentId: 'P2', SetupEntityId: 'F1' }]);
    expect(out.accessMap.F1).toEqual([{ permSetId: 'P9', label: 'Nine', accessId: 'a9' }, { permSetId: 'P2', label: 'Two', accessId: 'n2' }]);
    expect(out.accessMap.F7).toBe(am.F7);
    expect(out.flowsByPS.P1).toEqual([{ flowId: 'F7', label: 'Flow 7' }]);
    expect(out.flowsByPS.P2).toEqual([{ flowId: 'F1', label: 'Flow 1' }]);
    expect(out.flowsByPS.P9).toBe(bp.P9);
    expect(am.F1).toHaveLength(2);   // the old maps are not changed in place
  });
  it('Assign no longer loads the org when its own read of the pairs succeeded', () => {
    const F = src('flow-permissions.js');
    const fn = F.slice(F.indexOf('async function doAssign('), F.indexOf('The result, per pair'));
    expect(fn).toContain('if (afterRows) patchTable(afterRows); else await loadData();');
    expect(fn).toContain('patchTable(beforeRows);');
    expect(fn.match(/await loadData\(\)/g)).toHaveLength(1);
  });
});

describe('Flow switches: the table takes the confirmed state', () => {
  const apply = extractFunction('sftk-flowbulk.js', 'sftkFlowBulkApplyDone');
  const rows = [{ apiName: 'A', isActive: true, activeVersion: 3, activeId: '301A', latestVersion: 4 }, { apiName: 'B', isActive: false, activeVersion: null, activeId: null, latestVersion: 2 }];
  it('switched off: no active version; the other row is the same object', () => {
    const out = apply(rows, [{ apiName: 'A', defId: 'D1', version: 0 }], false, new Map([['D1', null]]));
    expect(out[0]).toMatchObject({ isActive: false, activeVersion: null, activeId: null, latestVersion: 4 });
    expect(out[1]).toBe(rows[1]);
  });
  it('switched on: the version asked for and the id the re-read gave', () => {
    const out = apply(rows, [{ apiName: 'B', defId: 'D2', version: 2 }], true, new Map([['D2', '301B2']]));
    expect(out[1]).toMatchObject({ isActive: true, activeVersion: 2, activeId: '301B2' });
  });
  it('Reload is offered only when a switch was accepted and not confirmed', () => {
    const D = src('dependency-map.js');
    expect(D).toContain("${(unsure || notOk) ? '<button class=\"btn-small\" id=\"depFbReload\">↻ Reload the fresh state</button>' : ''}");
    expect(D).not.toContain('This table is now stale');
    expect(D).toContain('renderFlowBulkMatrix(fbBody);');
  });
});

describe('Deploy page: a run of another deployment counts only when it wrote one of these objects', () => {
  const { sftkScanStaleRun, sftkRunTouchesObjects } = extractFunctions('studio-reconcile.js', ['sftkScanStaleRun', 'sftkRunTouchesObjects'], { 'sftk-org-identity.js': ['sftkOrgKey'] });
  const p = { id: 'p1', sourceOrg: 'https://a.my.salesforce.com', targetOrg: 'https://b.my.salesforce.com' };
  const run = o => ({ id: 'r', kind: 'reconcile', completedAt: '2026-12-22T10:00:00Z', sourceOrg: p.sourceOrg, targetOrg: p.targetOrg, ...o });
  const objs = new Set(['Account', 'Contact', 'User']);
  it('another deployment that wrote Case only is not a reason to read Account again', () => {
    expect(sftkRunTouchesObjects(run({ summary: { Case: { inserted: 5 } } }), objs)).toBe(false);
    expect(sftkRunTouchesObjects(run({ summary: { Case: { inserted: 5 }, Contact: { inserted: 1 } } }), objs)).toBe(true);
  });
  it('an entry that does not say what it wrote, or no object list, always counts', () => {
    expect(sftkRunTouchesObjects(run({ summary: {} }), objs)).toBe(true);
    expect(sftkRunTouchesObjects(run({}), objs)).toBe(true);
    expect(sftkRunTouchesObjects(run({ summary: { Case: { inserted: 5 } } }), null)).toBe(true);
  });
  it('a run of this deployment always counts, whatever it wrote', () => {

    const scanAt = '2026-12-22T09:00:00Z';
    expect(sftkScanStaleRun([run({ profileId: 'p2', summary: { Case: { inserted: 5 } } })], p, scanAt, objs)).toBeNull();
    expect(sftkScanStaleRun([run({ profileId: 'p1', summary: { Case: { inserted: 5 } } })], p, scanAt, objs)).toBeTruthy();
    expect(sftkScanStaleRun([run({ profileId: 'p2', summary: { Case: { inserted: 5 } } })], p, scanAt)).toBeTruthy();   // no list: as before
  });
  it('the Deploy page passes the objects it reads, known from the parents check of this deployment', () => {
    const D = src('studio-deploy.js');
    expect(D).toContain('staleRun = sftkScanStaleRun(_history, p, scan.runAt, _depReadObjects(p));');
    const fn = D.slice(D.indexOf('function _depReadObjects('), D.indexOf('function sftkDeployChangeFrom('));
    expect(fn).toContain("!String(_depOrderKey || '').startsWith(`${p.id}|`)) return null;");
    expect(fn).toContain('out.add(g.refObj)');
  });
});

describe('Lightning Pages: an assignment change keeps the rows of every other object', () => {
  const { lpWswRereadIds, lpWswMerge } = extractFunctions('lightning-pages.js', ['lpWswRereadIds', 'lpWswMerge']);
  const pages = [{ Id: 'P1' }, { Id: 'P2' }, { Id: 'P3', EntityDefinitionId: '01Ixx' }, { Id: 'P4' }, { Id: 'P5' }];
  const row = (id, obj, extra) => ({ page: { Id: id }, meta: { Metadata: { sobjectType: obj } }, assignments: [], ...extra });
  const kept = [row('P1', 'Account'), row('P2', 'Contact'), { page: { Id: 'P3' }, meta: { Metadata: {} }, assignments: [] }, row('P4', 'Contact', { scanError: 'x' })];
  it('the pages of the changed object, a page not read before, a failed row, and a page named by id', () => {
    const ids = lpWswRereadIds(pages, kept, new Set(['account']), id => (id === '01Ixx' ? 'Thing__c' : ''));
    expect([...ids].sort()).toEqual(['P1', 'P4', 'P5']);
    expect([...lpWswRereadIds(pages, kept, new Set(['thing__c', 'P2']), id => (id === '01Ixx' ? 'Thing__c' : ''))].sort()).toEqual(['P2', 'P3', 'P4', 'P5']);
  });
  it('the fresh row wins, the kept row stays, a deleted page drops out', () => {
    const fresh = [row('P1', 'Account', { assignments: [1] })];
    const out = lpWswMerge([{ Id: 'P1' }, { Id: 'P2' }], kept, fresh);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(fresh[0]);
    expect(out[1]).toBe(kept[1]);
  });
  it('no write path throws the whole scan away when it knows its object', () => {
    const L = src('lightning-pages.js');
    expect(L.match(/_wswInvalidate\(ctx && ctx\.sobject, /g)).toHaveLength(6);   // before each write and again after it
    const fn = L.slice(L.indexOf('function _wswInvalidate('), L.indexOf('function _wswInvalidate(') + 700);
    expect(fn).toContain('if (!have || !sobject) { _wswKeep = null; _wswDirty = new Set(); return; }');
    expect(L).toContain('if (_wswGen === genAtStart) { _wswScan = out; _wswKeep = null; _wswDirty = new Set(); }');
  });
});

describe('Flow Access: a confirmed undo takes only its grants off the table', () => {
  const FA = extractFunctions('flow-permissions.js', ['sftkFlowAccessOnUndo', 'sftkFlowAccessWireUndo', 'sftkFlowAccessDropRows']);
  const { sftkHistoryUndoAnnounce } = extractFunctions('sftk-history.js', ['sftkHistoryUndoAnnounce'], { 'sftk-history.js': ['sftkHistoryToolTab'] });
  const del = id => ({ msg: { type: 'SF_REST_DELETE', sobject: 'SetupEntityAccess', id } });
  it('History names the deleted rows only when every step was a delete and all were confirmed', () => {
    const doc = { dispatchEvent() {} };
    const entry = { id: 'e', tool: 'Flow Access', targetOrg: 'https://a.my.salesforce.com', toolUndo: { steps: [del('0J01'), del('0J02')] } };
    expect(sftkHistoryUndoAnnounce(entry, { ok: true }, doc).deleted).toEqual([{ sobject: 'SetupEntityAccess', id: '0J01' }, { sobject: 'SetupEntityAccess', id: '0J02' }]);
    expect(sftkHistoryUndoAnnounce(entry, { ok: false }, doc).deleted).toBeUndefined();
    expect(sftkHistoryUndoAnnounce({ ...entry, toolUndo: { steps: [del('0J01'), { msg: { type: 'SF_PATCH' } }] } }, { ok: true }, doc).deleted).toBeUndefined();
  });
  it('patch for such an undo; a reload for anything else; wait while a read is under way', () => {
    const d = { tool: 'Flow Access', ok: true, deleted: [{ sobject: 'SetupEntityAccess', id: '0J01' }] };
    expect(FA.sftkFlowAccessOnUndo(d, { ready: true, loading: false })).toBe('patch');
    expect(FA.sftkFlowAccessOnUndo(d, { ready: true, loading: true })).toBe('after-load');
    expect(FA.sftkFlowAccessOnUndo({ ...d, deleted: [{ sobject: 'PermissionSet', id: 'x' }] }, { ready: true, loading: false })).toBe('reload');
    expect(FA.sftkFlowAccessOnUndo({ ...d, ok: false }, { ready: true, loading: false })).toBe('reload');
  });
  it('the rows leave both maps; a page with no patch support reloads', () => {
    const am = { F1: [{ permSetId: 'P1', accessId: '0J01' }, { permSetId: 'P2', accessId: '0J02' }], F2: [{ permSetId: 'P1', accessId: '0J03' }] };
    const bp = { P1: [{ flowId: 'F1' }, { flowId: 'F2' }], P2: [{ flowId: 'F1' }] };
    const out = FA.sftkFlowAccessDropRows(am, bp, ['0J01']);
    expect(out.accessMap.F1).toEqual([{ permSetId: 'P2', accessId: '0J02' }]);
    expect(out.accessMap.F2).toBe(am.F2);
    expect(out.flowsByPS.P1).toEqual([{ flowId: 'F2' }]);
    expect(out.flowsByPS.P2).toBe(bp.P2);
    const calls = [];
    let on;
    FA.sftkFlowAccessWireUndo({ addEventListener: (n, f) => { on = f; } }, { state: () => ({ ready: true, loading: false }), reload: () => calls.push('reload'), later: () => calls.push('later') });
    on({ detail: { tool: 'Flow Access', ok: true, deleted: [{ sobject: 'SetupEntityAccess', id: '0J01' }] } });
    expect(calls).toEqual(['reload']);
    const got = [];
    FA.sftkFlowAccessWireUndo({ addEventListener: (n, f) => { on = f; } }, { state: () => ({ ready: true, loading: false }), reload: () => got.push('reload'), later() {}, patch: ids => got.push(ids) });
    on({ detail: { tool: 'Flow Access', ok: true, deleted: [{ sobject: 'SetupEntityAccess', id: '0J01' }] } });
    expect(got).toEqual([['0J01']]);
  });
});
