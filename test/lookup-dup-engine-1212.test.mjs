// 2026-12-12 — review of the lookup merge card (lookup-dup-merge-1211). The engine and the update ask the target by
// the FIRST field of a lookup key and compare the whole key on what comes back, so the answer holds records no record
// of the run points at (another city of the same name; a spelling Salesforce treats as equal). A key two of THOSE
// carry is no reason the run left a lookup empty: the card said "this run did not set the field for those records"
// and offered to merge records the run has nothing to do with. Only a key a record of the run carries is handed over.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const eng = extractFunctions('background.js', [
  'executeProfileTransfer', 'sftkUnconfirmedRows', 'sftkIsUnconfirmed', 'sftkFailureMeansInTarget', '_runDupBypassFor', 'sftkRunStopLine', '_runStopReason', '_runNoteStop', 'buildCopyFields', 'sftkFieldsFromError', 'sftkOrgKey',
  'sftkTruncValue', 'sftkBuildOwnerIndex', 'sftkQueueOwnerMap', 'sftkOwnerFallbackFor', 'sftkMatchKey', 'sftkPathValue',
  'sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue',
  'sftkPiiRulesForObject', 'sftkPiiMaskRows', 'sftkPiiMaskAnchorMap', 'sftkRtaImageCount',
  'sftkEffectiveLookupResolutions', 'sftkLookupDefaultStrategy', '_runLedger', '_runLedgerClose', '_runLedgerStore', 'sftkVanillaPayloadRules',
]);
const RC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const SRC = 'https://src.my.salesforce.com', TGT = 'https://tgt.my.salesforce.com';
const f = (name, type, x) => ({ name, label: name, type, createable: true, updateable: true, nillable: true, referenceTo: [], custom: false, length: 255, ...x });
const DESC = { name: 'Contact', fields: [f('Id', 'id', { createable: false, updateable: false }), f('LastName', 'string'),
  f('AccountId', 'reference', { referenceTo: ['Account'], relationshipName: 'Account' })] };
const T1 = '001000000000001AAA', T2 = '001000000000002AAA', T3 = '001000000000003AAA', T4 = '001000000000004AAA';
const GLOBALS = ['API_VERSION', '_runCancelled', 'postRunProgress', 'sfQuery', 'sfQueryAll', 'sfRestGet', 'sfCollectionsCreate', 'sfCollectionsUpdate', 'sfCollectionsUpsert', 'sfBulkIngest', 'sfBulkQuery'];

async function run(srcAccounts, tgtAccounts, lookupResolutions) {
  globalThis.API_VERSION = 'v62.0'; globalThis._runCancelled = false; globalThis.postRunProgress = () => {};
  const created = [];
  globalThis.sfQueryAll = async (o, s, q) => {
    if (/FROM Account WHERE Id IN/.test(q)) return { records: srcAccounts };
    if (/FROM Account WHERE Name IN/.test(q)) return { records: tgtAccounts };
    if (/FROM Contact/.test(q)) return o === SRC ? { records: [{ Id: 'C1', LastName: 'Lee', AccountId: 'SA1' }], totalSize: 1 } : { records: [] };
    return { records: [] };
  };
  globalThis.sfQuery = globalThis.sfQueryAll;
  globalThis.sfRestGet = async (o, s, p) => (/Contact\/describe/.test(p) ? DESC : { error: 'unexpected ' + p });
  globalThis.sfCollectionsCreate = async (o, s, chunk) => { created.push(...chunk); return chunk.map(() => ({ success: true, id: '003000000000001AAA' })); };
  globalThis.sfCollectionsUpdate = async () => []; globalThis.sfCollectionsUpsert = async () => { throw new Error('no'); }; globalThis.sfBulkIngest = async () => { throw new Error('no'); }; globalThis.sfBulkQuery = async () => { throw new Error('no'); };
  const r = await eng.executeProfileTransfer({ id: 'p', name: 'p', tree: { objectType: 'Contact', recordIds: ['C1'], children: [], ...(lookupResolutions ? { lookupResolutions } : {}) } }, SRC, 'S', TGT, 'T');
  return { r, created };
}

describe('the engine hands over the target records of a lookup key only when a record of the run carries that key', () => {
  afterEach(() => { for (const k of GLOBALS) delete globalThis[k]; });
  it('a Contact whose Account name two target Accounts carry: the lookup is left empty and both ids are handed over', async () => {
    const { r, created } = await run([{ Id: 'SA1', Name: 'Acme' }], [{ Id: T1, Name: 'Acme' }, { Id: T2, Name: 'Acme' }]);
    expect(created).toHaveLength(1);
    expect(created[0].AccountId == null).toBe(true);
    expect(r.lookupDups).toEqual([{ org: TGT, field: 'Contact.AccountId', obj: 'Account', by: 'Name', total: 1, keys: [{ name: 'Acme', ids: [T1, T2] }] }]);
  });
  it('a key of two fields: two target Accounts of ANOTHER city share the name — the lookup is set and nothing is handed over', async () => {
    const res = { AccountId: { strategy: 'match', matchObject: 'Account', matchField: 'Name', matchFields: ['Name', 'BillingCity'] } };
    const { r, created } = await run([{ Id: 'SA1', Name: 'Acme', BillingCity: 'Paris' }],
      [{ Id: T1, Name: 'Acme', BillingCity: 'Paris' }, { Id: T2, Name: 'Acme', BillingCity: 'London' }, { Id: T3, Name: 'Acme', BillingCity: 'London' }], res);
    expect(created[0].AccountId).toBe(T1);
    expect(r.lookupDups).toBeUndefined();
  });
  it('a key of two fields that two target Accounts do carry is handed over, and the other city is not', async () => {
    const res = { AccountId: { strategy: 'match', matchObject: 'Account', matchField: 'Name', matchFields: ['Name', 'BillingCity'] } };
    const { r, created } = await run([{ Id: 'SA1', Name: 'Acme', BillingCity: 'Paris' }],
      [{ Id: T1, Name: 'Acme', BillingCity: 'Paris' }, { Id: T4, Name: 'Acme', BillingCity: 'Paris' }, { Id: T2, Name: 'Acme', BillingCity: 'London' }, { Id: T3, Name: 'Acme', BillingCity: 'London' }], res);
    expect(created[0].AccountId == null).toBe(true);
    expect(r.lookupDups).toEqual([{ org: TGT, field: 'Contact.AccountId', obj: 'Account', by: 'Name + BillingCity', total: 1, keys: [{ name: 'Acme + Paris', ids: [T1, T4] }] }]);
  });
  it('a spelling the query treats as equal (ACME twice, the run points at Acme): not this run\'s value, nothing handed over', async () => {
    const { r } = await run([{ Id: 'SA1', Name: 'Acme' }], [{ Id: T1, Name: 'Acme' }, { Id: T2, Name: 'ACME' }, { Id: T3, Name: 'ACME' }]);
    expect(r.lookupDups).toBeUndefined();
  });
});

describe('the update hands over the same: only a key a record being updated carries', () => {
  it('sftkLookupDupWanted keeps the keys of the run and drops the others', () => {
    const F = extractFunctions('studio-reconcile.js', ['sftkLookupDupWanted']);
    const ids = new Map([['Acme\u001fParis', [T1, T4]], ['Acme\u001fLondon', [T2, T3]]]);
    expect(F.sftkLookupDupWanted(ids, new Set(['Acme\u001fParis']))).toEqual([['Acme\u001fParis', [T1, T4]]]);
    expect(F.sftkLookupDupWanted(ids, new Set())).toEqual([]);
    expect(F.sftkLookupDupWanted(null, new Set(['x']))).toEqual([]);
    expect(F.sftkLookupDupWanted(ids, null)).toEqual([]);
  });
  it('reconcileOverwrite asks it with the keys of the source records, and hands over nothing when none is left', () => {
    expect(RC).toContain("const wanted = new Set(srcRecs.map(r => String(lkKey(r[rp.relName], rp.matchFields) ?? '')).filter(Boolean));");
    expect(RC).toContain('const mine = sftkLookupDupWanted(rp.dupIds, wanted);');
    expect(RC).toContain('if (mine.length) lookupDups.push({ org: tgtSess.orgUrl, field: `${objType}.${rp.sf}`, obj: rp.parentObj, by: rp.by, total: mine.length,');
  });
});
