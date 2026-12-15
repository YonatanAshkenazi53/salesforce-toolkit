// backlog 2026-11-30, built 2026-12-14: "Volume above 100,000 records of an object in one run" — the restore point.
// A restore point used to be an image of the WHOLE target object (Ids only for an insert-only run, up to 250,000
// rows); above that the run had none. An insert-only run can only create records, so the list of the records it
// created is a complete restore point whatever the target holds: taken where the image cannot be, filled in from
// the engine's own list when the run ends, and read back by Id (never the whole object) when it is rolled back.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const PURE = ['sftkUndoRowCap', 'sftkUndoMaxRows', 'sftkUndoCreatedOnly', 'sftkUndoCreatedVerdict', 'sftkUndoSnapshotSoql', 'sftkUndoFields',
  'sftkUndoFieldsForMode', 'sftkUndoFieldsNotCovered', 'sftkUndoReadQuote', 'sftkUndoCapture', 'sftkUndoEntryFor'];
const undo = extractFunctions('sftk-undo.js', PURE);
const page = extractFunctions('studio-undo.js', ['sftkUndoCaptureForRun', 'sftkUndoCreatedFinish', '_sftkUndoReadNow'], { 'sftk-undo.js': PURE });
const CAP = undo.sftkUndoRowCap('insert');
const id = i => '001T0' + String(i).padStart(7, '0') + 'AAA';

const WORLD = ['_settings', 'describe', 'sendBg', 'orgLabel', 'genId', 'sftkUndoStorePut', 'sftkUndoStoreGet', 'sftkUndoStoreDelete', '_sftkUndoPruneStore'];
afterEach(() => { for (const k of WORLD) delete globalThis[k]; });
function world(counts) {
  const store = new Map(), sent = [], lines = [];
  globalThis._settings = {};
  globalThis.orgLabel = u => String(u).replace('https://', '');
  globalThis.genId = p => p + '_1';
  globalThis.describe = async o => ({ name: o, label: o, undeletable: true, fields: [{ name: 'Id', type: 'id' }, { name: 'Name', type: 'string', updateable: true }] });
  globalThis.sendBg = async m => {
    sent.push(m);
    if (/SELECT COUNT\(\)/.test(m.query)) return { totalSize: counts[/FROM (\w+)/.exec(m.query)[1]] ?? 0 };
    const idIn = /WHERE Id IN \(([^)]*)\)/.exec(m.query);
    if (idIn) return { records: [...idIn[1].matchAll(/'([^']+)'/g)].filter(x => !counts.gone || !counts.gone.has(x[1])).map(x => ({ Id: x[1], CreatedDate: '2026-12-14T10:00:00.000+0000' })) };
    return { records: [{ Id: id(1) }, { Id: id(2) }] };
  };
  globalThis.sftkUndoStorePut = async ev => { store.set(ev.id, JSON.parse(JSON.stringify(ev))); };
  globalThis.sftkUndoStoreGet = async k => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null);
  globalThis.sftkUndoStoreDelete = async k => { store.delete(k); };
  globalThis._sftkUndoPruneStore = async () => {};
  return { store, sent, lines, log: (icon, msg, cls) => lines.push({ icon, msg, cls: cls || '' }) };
}
const capture = (w, objects, extra) => page.sftkUndoCaptureForRun({ evidenceId: 'run_1', scope: 'run', profileName: 'P',
  legs: [{ orgUrl: 'https://tgt.my.salesforce.com', sid: 'S', objects }], ...(extra || {}) }, w.log);

describe('a restore point that does not read the target: the pure pieces', () => {
  it('only an insert-only object above the Id-image limit takes the list instead of the image', () => {
    expect(undo.sftkUndoCreatedOnly('insert', CAP + 1)).toBe(true);
    expect(undo.sftkUndoCreatedOnly('insert', CAP)).toBe(false);          // the image still fits: nothing changes
    expect(undo.sftkUndoCreatedOnly('upsert', 5000000)).toBe(false);      // an upsert can overwrite: a list of created records cannot restore that
    expect(undo.sftkUndoCreatedOnly('reconcile', 5000000)).toBe(false);
  });
  it('the list is taken whole or not at all, and says what was never confirmed', () => {
    expect(undo.sftkUndoCreatedVerdict({ ids: [id(1), id(2)], total: 2 }, { created: 2, failed: 0 })).toEqual({ ok: true, ids: [id(1), id(2)], unconfirmed: 0 });
    expect(undo.sftkUndoCreatedVerdict({ ids: [], total: 0 }, { created: 0, failed: 3 })).toEqual({ ok: true, ids: [], unconfirmed: 0 });
    expect(undo.sftkUndoCreatedVerdict({ ids: [id(1)], total: 1 }, { created: 1, unconfirmed: 40, notProcessed: 2 }).unconfirmed).toBe(42);
    const over = undo.sftkUndoCreatedVerdict({ ids: [id(1), id(2)], total: 300001 }, {});
    expect(over.ok).toBe(false);
    expect(over.why).toBe('the run created 300,001 records, more than the 2 a restore point lists');
    expect(undo.sftkUndoCreatedVerdict(undefined, {}).ok).toBe(false);
    expect(undo.sftkUndoCreatedVerdict(undefined, {}).why).toMatch(/without handing over the list/);
  });
});

describe('a restore point that does not read the target: taken, filled in, read back', () => {
  it('capture: the large insert-only object is not read at all, and the stub names it for the engine', async () => {
    const w = world({ Big__c: CAP + 50000, Small__c: 2 });
    const stub = await capture(w, [{ objType: 'Big__c', depth: 0, mode: 'insert' }, { objType: 'Small__c', depth: 1, mode: 'insert' }], { createdList: true });
    expect(stub.status).toBe('ready');
    expect(stub.objects.sort()).toEqual(['Big__c', 'Small__c']);
    expect(stub.createdOnly).toEqual(['Big__c']);
    expect(w.sent.filter(m => m.type === 'SF_QUERY_ALL').map(m => m.query)).toEqual(['SELECT Id FROM Small__c']);   // Big__c: a COUNT, nothing more
    const slot = w.store.get('run_1').legs[0].objects.Big__c;
    expect(slot).toMatchObject({ mode: 'insert', createdOnly: true, createdPending: true, createdIds: [], rows: [], fields: [] });
    const said = w.lines.find(l => /Big__c: /.test(l.msg)).msg;
    expect(said).toContain(`${(CAP + 50000).toLocaleString('en-US')} rows in tgt.my.salesforce.com`);
    expect(said).toContain('a roll back deletes exactly those and reads nothing else of Big__c');
    expect(said).toContain('run a filtered part of the object at a time');   // what to do about the limit of the list
  });
  it('capture: without a caller that hands the list over, and for an object the run can overwrite, nothing changes', async () => {
    const w = world({ Big__c: CAP + 50000 });
    const a = await capture(w, [{ objType: 'Big__c', depth: 0, mode: 'insert' }]);
    expect(a.status).toBe('none'); expect(a.skipped.Big__c).toMatch(/above the 250,000-row restore-point limit/); expect(a.createdOnly).toBeUndefined();
    const w2 = world({ Big__c: 5000000 });
    const b = await capture(w2, [{ objType: 'Big__c', depth: 0, mode: 'upsert' }], { createdList: true });
    expect(b.status).toBe('none'); expect(b.skipped.Big__c).toMatch(/above the 250,000-row restore-point limit/);
  });
  it('the end of the run: the engine\'s list goes into the stored restore point and out of the result', async () => {
    const w = world({ Big__c: CAP + 1 });
    const stub = await capture(w, [{ objType: 'Big__c', depth: 0, mode: 'insert' }], { createdList: true });
    const result = { summary: { Big__c: { created: 3, failed: 1 } }, createdIds: { Big__c: { ids: [id(1), id(2), id(3)], total: 3, cap: CAP } } };
    await page.sftkUndoCreatedFinish(stub, result, w.log);
    expect(result.createdIds).toBeUndefined();                 // History spreads the result: the list is not its to keep
    expect(stub.createdOnly).toBeUndefined(); expect(stub.status).toBe('ready'); expect(stub.objects).toEqual(['Big__c']);
    const slot = w.store.get('run_1').legs[0].objects.Big__c;
    expect(slot.createdIds).toEqual([id(1), id(2), id(3)]); expect(slot.createdPending).toBe(false); expect(slot.count).toBe(3);
    expect(w.lines[w.lines.length - 1].msg).toBe('📸 Big__c: restore point saved — the 3 record(s) this run created. A roll back deletes exactly those.');
  });
  it('the end of the run: records never confirmed are said, with what to do', async () => {
    const w = world({ Big__c: CAP + 1 });
    const stub = await capture(w, [{ objType: 'Big__c', depth: 0, mode: 'insert' }], { createdList: true });
    await page.sftkUndoCreatedFinish(stub, { summary: { Big__c: { created: 1, failed: 0, unconfirmed: 500 } }, createdIds: { Big__c: { ids: [id(1)], total: 1 } } }, w.log);
    const last = w.lines[w.lines.length - 1];
    expect(last.icon).toBe('⚠');
    expect(last.msg).toContain('500 record(s) were not confirmed written: if Salesforce did write them they are not on the list, and a roll back leaves them in the target');
    expect(last.msg).toContain('list Big__c there by Created Date and Created By');
    expect(w.store.get('run_1').legs[0].objects.Big__c.createdUnconfirmed).toBe(500);
  });
  it('the end of the run: a list that is not whole is no restore point — the object leaves it, with the reason and what to do', async () => {
    const w = world({ Big__c: CAP + 1, Small__c: 2 });
    const stub = await capture(w, [{ objType: 'Big__c', depth: 0, mode: 'insert' }, { objType: 'Small__c', depth: 1, mode: 'insert' }], { createdList: true });
    await page.sftkUndoCreatedFinish(stub, { summary: {}, createdIds: { Big__c: { ids: [id(1)], total: CAP + 7 } } }, w.log);
    expect(stub.status).toBe('partial'); expect(stub.objects).toEqual(['Small__c']);
    expect(stub.skipped.Big__c).toBe(`the run created ${(CAP + 7).toLocaleString('en-US')} records, more than the 1 a restore point lists`);
    const ev = w.store.get('run_1');
    expect(ev.legs[0].objects.Big__c).toBeUndefined(); expect(ev.legs[0].objects.Small__c).toBeTruthy();
    const last = w.lines[w.lines.length - 1];
    expect(last.msg).toContain('This run will NOT be rollback-able for Big__c');
    expect(last.msg).toContain('or refresh the sandbox');
    // the run died before it could hand anything over, and Big__c was the only object: no restore point is kept
    const w2 = world({ Big__c: CAP + 1 });
    const s2 = await capture(w2, [{ objType: 'Big__c', depth: 0, mode: 'insert' }], { createdList: true });
    await page.sftkUndoCreatedFinish(s2, { error: 'the worker stopped' }, w2.log);
    expect(s2.status).toBe('none'); expect(w2.store.has('run_1')).toBe(false);
    // and a run with no such object is left exactly as it was
    const w3 = world({ Small__c: 2 });
    const s3 = await capture(w3, [{ objType: 'Small__c', depth: 0, mode: 'insert' }], { createdList: true });
    const before = JSON.stringify(s3);
    await page.sftkUndoCreatedFinish(s3, { summary: {} }, w3.log);
    expect(JSON.stringify(s3)).toBe(before);
  });
  it('the roll back reads exactly the listed records, 200 Ids a call — never the object', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => id(i));
    const w = world({ gone: new Set([id(7)]) });
    const leg = { orgUrl: 'https://tgt.my.salesforce.com', sid: 'S' };
    const res = await page._sftkUndoReadNow(leg, { objType: 'Big__c', createdOnly: true, createdIds: [...ids, "x' OR Name != '"] }, ['CreatedDate', 'LastModifiedDate']);
    expect(w.sent.length).toBe(3);
    for (const m of w.sent) expect(m.query).toMatch(/^SELECT Id, CreatedDate, LastModifiedDate FROM Big__c WHERE Id IN \('001T0/);
    expect(w.sent.some(m => m.query.includes('OR Name'))).toBe(false);   // only a real Id reaches the query
    expect(res.records.length).toBe(449);                                // a record deleted since is simply not there
    // an image-based restore point reads the object, as before
    const w2 = world({});
    await page._sftkUndoReadNow(leg, { objType: 'Small__c' }, ['Name']);
    expect(w2.sent.map(m => m.query)).toEqual(['SELECT Id, Name FROM Small__c']);
    // a read that fails is the failure, not a shorter list
    globalThis.sendBg = async () => ({ error: 'INVALID_SESSION_ID' });
    expect(await page._sftkUndoReadNow(leg, { objType: 'Big__c', createdOnly: true, createdIds: ids }, [])).toEqual({ error: 'INVALID_SESSION_ID' });
    // and a stop between calls stops the read
    globalThis.sendBg = async () => ({ records: [] });
    expect(await page._sftkUndoReadNow(leg, { objType: 'Big__c', createdOnly: true, createdIds: ids }, [], () => false)).toEqual({ error: 'the read was stopped' });
  });
  it('the wiring: the plan and the verification of a rollback read through the same function; Transfer asks for the list and hands it over', () => {
    const U = read('studio-undo.js'), T = read('studio-transfer.js');
    expect(U).toContain("const res = typeof _sftkUndoReadNow === 'function' ? await _sftkUndoReadNow(leg, o, withDates(o.fields), alive)");
    expect(U).toContain("const res = typeof _sftkUndoReadNow === 'function' ? await _sftkUndoReadNow(leg, item, withDates(item.fields))");
    expect(U).toContain("plan.push({ leg, ...o, refused: 'the list of the records the run created was never saved' });");
    expect(T).toContain('createdList: true,');
    expect(T).toContain("{ createdFor: undoStub.createdOnly, createdCap: sftkUndoRowCap('insert') }");
    expect(T.indexOf('await sftkUndoCreatedFinish(undoStub, result, logRow);')).toBeGreaterThan(T.indexOf("type:             'SF_EXECUTE_PROFILE_TRANSFER'"));
    expect(T.indexOf('await sftkUndoCreatedFinish(undoStub, result, logRow);')).toBeLessThan(T.indexOf('if (result.error) {', T.indexOf('await sftkUndoCreatedFinish(undoStub, result, logRow);')));
    // the engine keeps the list only of records it CREATED (an upsert that updated one is not on it), and never in a dry run
    expect(read('background.js')).toContain("const cr = !PROBE && result.created !== false && globalThis.__sftkRunCreated && globalThis.__sftkRunCreated[objType];");
  });
});
