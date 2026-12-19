// 2026-12-19 — the release review's eight findings in the transfer engine, each run on the engine itself.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const eng = extractFunctions('background.js', [
  'executeProfileTransfer', 'sftkUnconfirmedRows', 'sftkIsUnconfirmed', 'sftkFailureMeansInTarget', '_runDupBypassFor', 'sftkRunStopLine', '_runStopReason', '_runNoteStop', 'buildCopyFields',
  'sftkFieldsFromError', 'sftkOrgKey', 'sftkTruncValue', 'sftkBuildOwnerIndex', 'sftkQueueOwnerMap', 'sftkOwnerFallbackFor', 'sftkMatchKey', 'sftkPathValue',
  'sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue', 'sftkPiiRulesForObject', 'sftkPiiMaskRows', 'sftkPiiMaskAnchorMap', 'sftkRtaImageCount',
  'sftkEffectiveLookupResolutions', 'sftkLookupDefaultStrategy', 'sftkVanillaPayloadRules', 'sftkRunPartsMergeObj',
  '_runLedger', '_runLedgerClose', '_runLedgerStore', '_runLedgerSeed', '_lateWaitSave', 'sftkLateWaitRows', 'sftkLateWaitKey',
  'sftkTransferFilesForNode', 'sftkFilePlan',
]);
const { sftkRecLedgerSeed } = extractFunctions('studio-reconcile.js', ['sftkRecLedgerSeed']);
const BG = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
const SRC = 'https://src.my.salesforce.com', TGT = 'https://tgt.my.salesforce.com';
const f = (name, type, x) => ({ name, label: name, type, createable: true, updateable: true, nillable: true, defaultValue: null, referenceTo: [], custom: false, length: 255, ...x });
const id = f('Id', 'id', { createable: false, updateable: false });
const nm = f('Name', 'string', { nameField: true });
const ref = (name, to, x) => f(name, 'reference', { referenceTo: [to], relationshipName: name.replace('__c', '__r').replace(/Id$/, ''), ...x });

let src, tgt, desc, created, updated, upserted, seq, onCreate, store;
const KEYS = ['API_VERSION', '_runCancelled', 'postRunProgress', 'sfQuery', 'sfQueryAll', 'sfRestGet', 'sfCollectionsCreate', 'sfCollectionsUpdate', 'sfCollectionsUpsert', 'sfBulkIngest', 'sfBulkQuery', 'chrome'];
beforeEach(() => {
  src = {}; tgt = {}; desc = {}; created = []; updated = []; upserted = []; seq = 0; onCreate = null; store = {};
  globalThis.API_VERSION = 'v62.0'; globalThis._runCancelled = false; globalThis.postRunProgress = () => {};
  globalThis.chrome = { storage: { local: { get: async k => ({ [k]: store[k] && JSON.parse(JSON.stringify(store[k])) }), set: async o => { Object.assign(store, JSON.parse(JSON.stringify(o))); } } } };
  globalThis.sfQueryAll = async (org, s, q) => {
    const obj = /FROM (\w+)/.exec(q)[1];
    let rows = ((org === SRC ? src : tgt)[obj] || []).slice();
    for (const m of q.matchAll(/(\w+) IN \(([^)]*)\)/g)) { const set = new Set([...m[2].matchAll(/'([^']*)'/g)].map(x => x[1])); rows = rows.filter(r => set.has(String(r[m[1]]))); }
    return { records: rows, totalSize: rows.length };
  };
  globalThis.sfQuery = globalThis.sfQueryAll;
  globalThis.sfRestGet = async (o, s, p) => { const m = /sobjects\/(\w+)\/describe/.exec(p); return (m && desc[m[1]]) || { error: 'no ' + p }; };
  globalThis.sfCollectionsCreate = async (o, s, chunk) => { const out = chunk.map(r => { const bad = onCreate && onCreate(r); if (bad) return { success: false, errors: [{ statusCode: 'X', message: bad }] }; const i = 'T' + (++seq); created.push({ _id: i, ...r }); return { success: true, id: i }; }); return out; };
  globalThis.sfCollectionsUpdate = async (o, s, recs) => { updated.push(...recs); return recs.map(() => ({ success: true })); };
  globalThis.sfCollectionsUpsert = async (o, s, obj, key, recs) => { upserted.push(...recs); return recs.map(() => ({ success: true, created: true, id: 'T' + (++seq) })); };
  globalThis.sfBulkIngest = globalThis.sfBulkQuery = async () => { throw new Error('not expected'); };
});
afterEach(() => { for (const k of KEYS) delete globalThis[k]; delete globalThis.__sftkRunLedgers; });
const run = (tree, ledger, x = {}) => eng.executeProfileTransfer({ id: 'p', name: 'p', tree, ...x }, SRC, 'S', TGT, 'T', ledger ? ledger.idMap : null, ledger || null);

describe('a required parent that is missing for some of the records', () => {
  beforeEach(() => {
    desc.Step__c = { name: 'Step__c', fields: [id, nm, ref('Blueprint__c', 'Blueprint__c', { nillable: false })] };
    src.Step__c = [{ Id: 'S1', Name: 's1', Blueprint__c: 'B1' }, { Id: 'S2', Name: 's2', Blueprint__c: 'B2' }, { Id: 'S3', Name: 's3', Blueprint__c: 'B3' }];
    src.Blueprint__c = [{ Id: 'B1', Name: 'Plan 1' }, { Id: 'B2', Name: 'Plan 2' }, { Id: 'B3', Name: 'Plan 3' }];
  });
  const tree = x => ({ objectType: 'Step__c', recordIds: ['S1', 'S2', 'S3'], children: [], ...x });
  it('the records whose parents this run wrote go in; only the one without is refused', async () => {
    onCreate = r => r.Blueprint__c ? '' : 'Required fields are missing: [Blueprint__c]';
    const r = await run(tree(), { idMap: { B1: 'TB1', B2: 'TB2' }, lateRefs: [] });
    expect(created.map(c => c.Blueprint__c)).toEqual(['TB1', 'TB2']);
    expect(r.summary.Step__c).toMatchObject({ created: 2, failed: 1 });
    expect(r.errors.join(' ')).not.toContain('PRE-FLIGHT STOP');
  });
  it('a parent given by the scan pairing or by hand is enough, whatever its name in the target', async () => {
    const ov = { [TGT]: { S1: { Blueprint__c: 'TX' }, S2: { Blueprint__c: 'TX' }, S3: { Blueprint__c: 'TY' } } };
    const r = await run(tree({ lookupOverrides: ov }));
    expect(created.map(c => c.Blueprint__c)).toEqual(['TX', 'TX', 'TY']);
    expect(r.errors.join(' ')).not.toContain('0/');
  });
  it('no record has a parent: still stopped before anything is sent', async () => {
    const r = await run(tree());
    expect(created.length).toBe(0);
    expect(r.errors.join(' ')).toContain('PRE-FLIGHT STOP');
  });
});

describe('a record two branches of the tree reach', () => {
  it('is written once, is linked to both parents, and the counts are of both places', async () => {
    desc.Account = { name: 'Account', fields: [id, nm] };
    desc.Contact = { name: 'Contact', fields: [id, nm, ref('AccountId', 'Account')] };
    desc.Case = { name: 'Case', fields: [id, f('Subject', 'string'), ref('AccountId', 'Account'), ref('ContactId', 'Contact')] };
    src.Account = [{ Id: 'A1', Name: 'a' }]; src.Contact = [{ Id: 'C1', Name: 'c', AccountId: 'A1' }];
    src.Case = [{ Id: 'K1', Subject: 'both', AccountId: 'A1', ContactId: 'C1' }, { Id: 'K2', Subject: 'acc', AccountId: 'A1' }, { Id: 'K3', Subject: 'con', ContactId: 'C1' }];
    const r = await run({ objectType: 'Account', children: [
      { childSObject: 'Case', field: 'AccountId', children: [] },
      { childSObject: 'Contact', field: 'AccountId', children: [{ childSObject: 'Case', field: 'ContactId', children: [] }] }] });
    const cases = created.filter(c => 'Subject' in c);
    expect(cases.map(c => c.Subject).sort()).toEqual(['acc', 'both', 'con']);
    expect(r.summary.Case.created).toBe(3);
    expect(r.summary.Case.idPairs.map(p => p[0]).sort()).toEqual(['K1', 'K2', 'K3']);
    const both = cases.find(c => c.Subject === 'both'), con = created.find(c => c.Name === 'c');
    expect(updated).toEqual([expect.objectContaining({ Id: both._id, ContactId: con._id })]);
    expect(r.errors.join(' ')).toContain('Case: 1 record(s) are reached through more than one place');
  });
});

describe('Pause and the lookups that wait', () => {
  beforeEach(() => {
    desc.Account = { name: 'Account', fields: [id, nm, ref('ParentId', 'Account')] };
    // each record points at a later one
    src.Account = [{ Id: 'A1', Name: '1', ParentId: 'A2' }, { Id: 'A2', Name: '2', ParentId: 'A3' }, { Id: 'A3', Name: '3', ParentId: 'A4' }, { Id: 'A4', Name: '4', ParentId: 'A1' }];
  });
  const leg = async (runId, ids, seed = {}) => {
    const got = await eng._runLedgerSeed({ runId, profileId: 'p', tgtOrgUrl: TGT, ...seed });
    const led = eng._runLedger(runId);
    const r = await run({ objectType: 'Account', recordIds: ids, children: [] }, led, { batchSize: 2 });
    await eng._lateWaitSave(led);
    return { got, r, closed: eng._runLedgerClose(runId) };
  };
  it('connects what it wrote, keeps what waits, and the next run connects it', async () => {
    globalThis.sfCollectionsCreate = (inner => async (...a) => { const out = await inner(...a); globalThis._runCancelled = true; return out; })(globalThis.sfCollectionsCreate);
    const one = await leg('r1', ['A1', 'A2', 'A3', 'A4']);
    const t = n => created.find(c => c.Name === n)._id;
    expect(created.length).toBe(2);
    expect(updated).toEqual([{ attributes: { type: 'Account' }, Id: t('1'), ParentId: t('2') }]);
    expect(one.closed).toMatchObject({ stopped: true, unresolved: [{ objType: 'Account', field: 'ParentId', refObj: 'Account', n: 1 }] });
    expect(Object.values(store.sftk_late_wait)[0].refs).toEqual([{ objType: 'Account', srcId: 'A2', tgtId: t('2'), tgtField: 'ParentId', srcVal: 'A3', refObj: 'Account' }]);
    // ▶ Continue: the records not reached; the scan pairs the ones written before
    globalThis._runCancelled = false; updated = [];
    const known = { A1: t('1'), A2: t('2') };
    globalThis.sfCollectionsCreate = async (o, s, chunk) => chunk.map(r => { const i = 'T' + (++seq); created.push({ _id: i, ...r }); return { success: true, id: i }; });
    const two = await leg('r2', ['A3', 'A4'], { known });
    expect(two.got.waiting).toBe(1);
    expect(created.find(c => c.Name === '4').ParentId).toBe(t('1'));      // a new record at one written before the pause
    expect(updated).toContainEqual({ attributes: { type: 'Account' }, Id: t('2'), ParentId: t('3') });   // the one that waited
    expect(updated).toContainEqual({ attributes: { type: 'Account' }, Id: t('3'), ParentId: t('4') });
    expect(two.closed.unresolved).toEqual([]);
    expect(store.sftk_late_wait).toEqual({});
  });
  it('a waiting record that was rolled back since is dropped without an error; a dry run takes none', async () => {
    const key = eng.sftkLateWaitKey('p', TGT);
    store.sftk_late_wait = { [key]: { at: Date.now(), refs: [{ objType: 'Account', srcId: 'A9', tgtId: 'GONE', tgtField: 'ParentId', srcVal: 'A4', refObj: 'Account' }] } };
    expect((await eng._runLedgerSeed({ runId: 'dry', profileId: 'p', tgtOrgUrl: TGT, probe: true })).waiting).toBe(0);
    globalThis.sfCollectionsUpdate = async (o, s, recs) => recs.map(r => r.Id === 'GONE' ? { success: false, errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted' }] } : { success: true });
    const { r } = await leg('r3', ['A4'], { known: { A1: 'TA1' } });
    expect(r.errors.join(' ')).not.toContain('entity is deleted');
    expect(store.sftk_late_wait).toEqual({});
  });
  it('a lookup at a record already in the target is filled from the scan pairing', async () => {
    const { r, closed } = await leg('r4', ['A1'], { known: { A2: 'HERE' } });
    expect(created[0].ParentId).toBe('HERE');
    expect(closed.unresolved).toEqual([]);
    expect(r.errors.join(' ')).not.toContain('left empty');
  });
  it('the page hands over the pairs of every level and every object of the deployment', () => {
    const scan = { identical: [{ sourceId: 'a', targetId: '1' }], changed: [{ sourceId: 'b', targetId: '2' }], missingInTarget: [{ sourceId: 'z' }],
      children: { 0: { linkMismatch: [{ sourceId: 'c', targetId: '3' }] }, 1: { error: 'x', identical: [{ sourceId: 'q', targetId: '9' }] } } };
    expect(sftkRecLedgerSeed({ tree: { objectType: 'Account', children: [{ childSObject: 'Case', children: [{ childSObject: 'Task' }] }] } }, scan))
      .toEqual({ known: { a: '1', b: '2', c: '3' }, treeObjs: ['Account', 'Case', 'Task'] });
  });
});

describe('the values the user chose', () => {
  it('a value typed over the upsert key is the one sent', async () => {
    desc.Thing__c = { name: 'Thing__c', fields: [id, nm, f('Ext__c', 'string', { externalId: true })] };
    src.Thing__c = [{ Id: 'X1', Name: 'x', Ext__c: 'OLD' }, { Id: 'X2', Name: 'y', Ext__c: 'OLD2' }];
    await run({ objectType: 'Thing__c', children: [], upsert: { field: 'Ext__c' }, valueOverrides: { [TGT]: { X1: { Ext__c: 'NEW' } } } });
    expect(upserted.map(u => u.Ext__c)).toEqual(['NEW', 'OLD2']);
  });
  it('a key left out of the mapping is still put in for the match', async () => {
    desc.Thing__c = { name: 'Thing__c', fields: [id, nm, f('Ext__c', 'string', { externalId: true })] };
    src.Thing__c = [{ Id: 'X1', Name: 'x', Ext__c: 'OLD' }];
    await run({ objectType: 'Thing__c', children: [], upsert: { field: 'Ext__c' }, fieldMappings: { Ext__c: null } });
    expect(upserted[0].Ext__c).toBe('OLD');
  });
  it('Set null stays null when the run brought that record along; not for an object of the deployment', async () => {
    desc.Case = { name: 'Case', fields: [id, f('Subject', 'string'), ref('AccountId', 'Account')] };
    src.Case = [{ Id: 'K1', Subject: 's', AccountId: 'A1' }];
    const tree = { objectType: 'Case', children: [], lookupResolutions: { AccountId: { strategy: 'skip' } } };
    await run(tree, { idMap: { A1: 'TA1' }, lateRefs: [] });
    expect('AccountId' in created[0]).toBe(false);
    await run(tree, { idMap: { A1: 'TA1' }, lateRefs: [], treeObjs: ['Account', 'Case'] });
    expect(created[1].AccountId).toBe('TA1');
  });
  it('the run says that TotalPrice was left out', async () => {
    desc.OrderItem = { name: 'OrderItem', fields: [id, f('UnitPrice', 'currency'), f('TotalPrice', 'currency')] };
    src.OrderItem = [{ Id: 'L1', UnitPrice: 5, TotalPrice: 9 }];
    const r = await run({ objectType: 'OrderItem', children: [] });
    expect(r.errors.join(' ')).toContain('OrderItem: TotalPrice left out of 1 record(s)');
  });
});

describe('Pause and the files', () => {
  it('stops between two files and says how many were not copied and what to do', async () => {
    const at = BG.indexOf('for (const [fi, c] of plan.creates.entries()) {');
    expect(at).toBeGreaterThan(0);
    const body = BG.slice(at, at + 700);
    expect(body).toContain('if (stop && stop.is()) {');
    expect(body.indexOf('break;')).toBeLessThan(body.indexOf('sftkFetchBinary'));
    expect(BG).toContain('null, { is: () => _runCancelled, todo: filesTodo }');
  });
});
