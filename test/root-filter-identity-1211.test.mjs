// 2026-11-26 (open until 2026-12-11) - a ROOT record this deployment wrote, which the record filter no longer finds
// in the target because the filter names a blended field (LastName = 'Levi' in the source, a blended name in the
// target), was listed under Insert again. Now the scan asks the target for it outside the filter: the remembered pair
// by Id, the stamped one by the identity field, and classifies what it finds like any pair. Driven through the REAL
// runDiffScan, scan-e2e style. NOT run against an org here.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const scan = extractFunctions('studio-scan.js', [
  'runDiffScan', 'deriveScanConfig', 'buildLookupCompareMap',
  '_lookupSelectExpr', '_lookupResolvedVal', 'sftkPhantomStateCountry',
  'sftkEngineCompareSet', 'sftkParentScopeCap', 'sftkParentScopeNote',
  'sftkOrphanLabel', 'sftkOrphanCapNote', 'sftkBucketCap', 'sftkBucketCapNote',
  'sftkScanBucketInfo', 'sftkBucketCapShipped', 'sftkBucketCountLabel',
  'sftkMultiSelNorm', 'sftkScanPiiCovered', 'sftkScanPiiBlind', 'sftkScanPiiBlindKeysMatter', 'sftkScanPiiBlindLine',
], { 'sftk-matching.js': [
  'sftkMatchingFromNode', 'sftkMatchingFields', 'sftkMatchingTgtFields',
  'sftkMatchKey', 'sftkPathValue', 'sftkNormalizeValue', 'sftkNearMissFold', 'sftkNearMissReason',
  'sftkMatchKeyLabel', 'sftkScanKeyClasses', 'sftkIdentityPrepass', 'sftkIdentityStrays', 'sftkIdentityStampAsk',
], 'sftk-identity.js': ['sftkIdFieldName'] });
const { sftkIdentityStampAsk: ASK } = extractFunctions('sftk-matching.js', ['sftkIdentityStampAsk']);

const SRC_ORG = 'https://six.develop.my.salesforce.com';
const TGT_ORG = 'https://seven.develop.my.salesforce.com';
const f = (name, type, extra) => Object.assign({ name, label: name, type, createable: true, updateable: true, nillable: true, length: 255, referenceTo: [] }, extra || {});
const DESC = stamp => ({ name: 'Lead', fields: [
  f('Id', 'id', { createable: false }), f('Name', 'string', { nameField: true, createable: false, updateable: false }),
  f('LastName', 'string'), f('Email', 'email'), f('City', 'string'),
  ...(stamp ? [f('SFTK_ID__c', 'string', { externalId: true, length: 18 })] : []),
] });
const S1 = '00Q5g00000AAAA1EAH', S2 = '00Q5g00000AAAA2EAH', S3 = '00Q5g00000AAAA3EAH';
const T1 = '00Q7z00000BBBB1EAH', T2 = '00Q7z00000BBBB2EAH', T9 = '00Q7z00000BBBB9EAH';
const WHERE = "LastName = 'Levi'";
const SRC = [
  { Id: S1, Name: 'Dana Levi', LastName: 'Levi', Email: 'dana@x.example', City: 'Haifa' },
  { Id: S2, Name: 'Omer Levi', LastName: 'Levi', Email: 'omer@x.example', City: 'Lod' },
  { Id: S3, Name: 'Noa Levi',  LastName: 'Levi', Email: 'noa@x.example',  City: 'Arad' },
];
// what the target holds: the two records the run wrote under blended names, outside the filter
const row = (Id, Name, Email, City, stamp) => ({ Id, Name, LastName: Name.split(' ')[1], Email, City, ...(stamp ? { SFTK_ID__c: stamp } : {}) });

let queries, tgtAll, stampOn, failById, failCount;
beforeEach(() => {
  queries = []; stampOn = false; failById = false; failCount = false; tgtAll = [];
  globalThis._orgKey = u => String(u || '').toLowerCase();
  globalThis.orgLabel = u => u;
  globalThis._buildAllSessions = () => ([{ orgUrl: SRC_ORG, sid: 'A' }, { orgUrl: TGT_ORG, sid: 'B' }]);
  globalThis._resolveSession = (url, all) => all.find(s => s.orgUrl === url) || null;
  globalThis.describe = async () => DESC(stampOn);
  globalThis.window = {};
  globalThis.SFTK_MEM_NEW = '__insert_as_new__';
  globalThis.sendBg = async msg => {
    const q = String(msg.query || '');
    queries.push([msg.type, msg.orgUrl === SRC_ORG ? 'src' : 'tgt', q]);
    if (msg.type === 'SFTK_PII_BLEND_ROWS') return { rows: msg.recs.map(r => ({ LastName: { value: 'Blended' + r.Id.slice(14, 15) }, Email: { value: `b${r.Id.slice(14, 15)}@blend.example` } })) };
    if (msg.type !== 'SF_QUERY_ALL' && msg.type !== 'SF_QUERY') return { error: 'unexpected ' + msg.type };
    if (msg.orgUrl === SRC_ORG) return { records: SRC.map(r => ({ ...r })), totalSize: SRC.length, done: true };
    if (/SELECT COUNT\(\)/.test(q)) return failCount ? { error: 'REQUEST_LIMIT_EXCEEDED' } : { records: [], totalSize: tgtAll.filter(r => r.SFTK_ID__c).length, done: true };
    let m = / WHERE Id IN \(([^)]*)\)$/.exec(q);
    if (m) { if (failById) return { error: 'UNABLE_TO_LOCK_ROW' }; const ids = m[1].replace(/'/g, '').split(','); const recs = tgtAll.filter(r => ids.includes(r.Id)); return { records: recs.map(r => ({ ...r })), totalSize: recs.length, done: true }; }
    m = / WHERE SFTK_ID__c IN \(([^)]*)\)$/.exec(q);
    if (m) { const ids = m[1].replace(/'/g, '').split(','); const recs = tgtAll.filter(r => ids.includes(r.SFTK_ID__c)); return { records: recs.map(r => ({ ...r })), totalSize: recs.length, done: true }; }
    // the filtered read: only what the filter still finds in the target
    const recs = q.includes(WHERE) ? tgtAll.filter(r => r.LastName === 'Levi') : tgtAll;
    return { records: recs.map(r => ({ ...r })), totalSize: recs.length, done: true };
  };
});
afterEach(() => {
  for (const k of ['_orgKey', 'orgLabel', '_buildAllSessions', '_resolveSession', 'describe', 'window', 'sendBg', 'SFTK_MEM_NEW']) delete globalThis[k];
});

const PROFILE = (memory, extra) => ({
  id: 'p1', name: 'Leads', sourceOrg: SRC_ORG, targetOrg: TGT_ORG,
  scanConfig: { matchField: 'Email', compareFields: ['LastName', 'Email', 'City'] },
  tree: { objectType: 'Lead', where: WHERE, children: [] },
  ...(memory ? { matchMemory: { [TGT_ORG.toLowerCase()]: memory } } : {}), ...(extra || {}),
});
const bucketOf = (res, id) => ['missingInTarget', 'changed', 'identical', 'onlyInTarget'].filter(b => (res[b] || []).some(r => r.sourceId === id || r.targetId === id));
const run = async p => { const res = await scan.runDiffScan(p, p.tree, null); expect(res.error, res.error).toBeFalsy(); return res; };

describe('a remembered root record the filter no longer finds in the target', () => {
  it('before the read it would be an insert: the filtered target read is empty', async () => {
    tgtAll = [row(T1, 'Avi Blended1', 'b1@blend.example', 'Haifa')];
    const res = await run(PROFILE(null));
    expect(bucketOf(res, S1)).toEqual(['missingInTarget']);
    expect(queries.some(q => / WHERE Id IN /.test(q[2]))).toBe(false);   // nothing remembered, nothing asked
  });
  it('is read by Id and compared like any pair: the field that differs makes it Changed, never Insert', async () => {
    tgtAll = [row(T1, 'Avi Blended1', 'b1@blend.example', 'Haifa'), row(T2, 'Gil Blended2', 'b2@blend.example', 'Eilat')];
    const res = await run(PROFILE({ [S1]: T1, [S2]: T2 }));
    expect(bucketOf(res, S1)).toEqual(['changed']);
    expect(res.changed.find(r => r.sourceId === S1)).toMatchObject({ targetId: T1, viaMemory: true });
    expect(bucketOf(res, S3)).toEqual(['missingInTarget']);   // never written: still an insert
    expect(bucketOf(res, T1)).toEqual(['changed']);            // and never under In target only
    const byId = queries.filter(q => / WHERE Id IN /.test(q[2]));
    expect(byId).toHaveLength(1);
    expect(byId[0][1]).toBe('tgt');
    expect(byId[0][2]).not.toContain(WHERE);                   // asked for outside the filter
  });
  it('with the deployment\'s blending it reads Synced when the target holds what a run would write', async () => {
    tgtAll = [row(T1, 'Avi Blended1', 'b1@blend.example', 'Haifa'), row(T2, 'Gil Blended2', 'b2@blend.example', 'Eilat')];
    const res = await run(PROFILE({ [S1]: T1, [S2]: T2 }, { piiSalt: 's', piiPolicy: { 'Lead.LastName': { strategy: 'hash' }, 'Lead.Email': { strategy: 'hash' } } }));
    expect(bucketOf(res, S1)).toEqual(['identical']);
    expect(bucketOf(res, S2)).toEqual(['changed']);            // City differs: a real change is still seen
    expect(res.changed.find(r => r.sourceId === S2).fields).toEqual(['City']);
    expect(bucketOf(res, S3)).toEqual(['missingInTarget']);
    // the filter warning stays while a record is still listed under Insert
    expect((res.warnings || []).join('\n')).toContain('named in the record filter');
  });
  it('a remembered record that no longer exists in the target stays an insert', async () => {
    tgtAll = [];
    const res = await run(PROFILE({ [S1]: T9 }));
    expect(bucketOf(res, S1)).toEqual(['missingInTarget']);
    expect(queries.filter(q => / WHERE Id IN /.test(q[2]))).toHaveLength(1);
  });
  it('a read that fails is said, with what to do, and the record stays an insert', async () => {
    tgtAll = [row(T1, 'Avi Blended1', 'b1@blend.example', 'Haifa')]; failById = true;
    const res = await run(PROFILE({ [S1]: T1 }));
    expect(bucketOf(res, S1)).toEqual(['missingInTarget']);
    expect((res.warnings || []).join('\n')).toMatch(/outside the record filter could not be read \(UNABLE_TO_LOCK_ROW\).*Press 🔄 Rescan before deploying/);
  });
  it('a scan without a record filter asks nothing more', async () => {
    tgtAll = [row(T1, 'Avi Blended1', 'b1@blend.example', 'Haifa')];
    const p = PROFILE({ [S1]: T1 }); p.tree.where = '';
    const res = await run(p);
    expect(bucketOf(res, S1)).toEqual(['changed']);   // the unfiltered read holds it already
    expect(queries.filter(q => q[1] === 'tgt')).toHaveLength(1);
  });
});

describe('a stamped root record the filter no longer finds in the target', () => {
  it('is asked for by the identity field when the target holds stamped records the read did not return', async () => {
    stampOn = true;
    tgtAll = [row(T1, 'Avi Blended1', 'b1@blend.example', 'Haifa', S1)];
    const res = await run(PROFILE(null));
    expect(bucketOf(res, S1)).toEqual(['changed']);
    expect(res.changed.find(r => r.sourceId === S1)).toMatchObject({ targetId: T1, viaStamp: true });
    expect(bucketOf(res, S2)).toEqual(['missingInTarget']);
    expect(queries.filter(q => /SELECT COUNT\(\) FROM Lead WHERE SFTK_ID__c != null/.test(q[2]))).toHaveLength(1);
    expect(queries.filter(q => / WHERE SFTK_ID__c IN /.test(q[2]))).toHaveLength(1);
  });
  it('one COUNT and no more when every stamped record was read already', async () => {
    stampOn = true;
    tgtAll = [{ ...row(T1, 'Dana Levi', 'dana@x.example', 'Haifa', S1) }];
    const res = await run(PROFILE(null));
    expect(bucketOf(res, S1)).toEqual(['identical']);
    expect(queries.filter(q => / WHERE SFTK_ID__c IN /.test(q[2]))).toHaveLength(0);
  });
  it('a COUNT that does not answer says nothing: the stamped records are asked for all the same', async () => {
    stampOn = true; failCount = true;
    tgtAll = [row(T1, 'Avi Blended1', 'b1@blend.example', 'Haifa', S1)];
    const res = await run(PROFILE(null));
    expect(bucketOf(res, S1)).toEqual(['changed']);
    expect(queries.filter(q => / WHERE SFTK_ID__c IN /.test(q[2]))).toHaveLength(1);
  });
  it('a record stamped AND remembered is read once, by Id, and paired by its stamp', async () => {
    stampOn = true;
    tgtAll = [row(T1, 'Avi Blended1', 'b1@blend.example', 'Haifa', S1)];
    const res = await run(PROFILE({ [S1]: T1 }));
    expect(res.changed.find(r => r.sourceId === S1)).toMatchObject({ targetId: T1, viaStamp: true });
    expect(queries.filter(q => / WHERE Id IN /.test(q[2]))).toHaveLength(1);
    expect(queries.filter(q => / WHERE SFTK_ID__c IN /.test(q[2]))).toHaveLength(0);   // the COUNT finds nothing left to ask for
  });
  it('the Ids to ask: 18 characters only, not the ones a stamp already answers, counted past the cap', () => {
    expect(ASK([{ Id: S1 }, { Id: S2 }, { Id: "x' OR Name != '" }, { Id: 'short' }, null], new Set([S2.slice(0, 15)]), 10)).toEqual({ ids: [S1], more: 0 });
    expect(ASK([{ Id: S1 }, { Id: S2 }, { Id: S3 }], null, 2)).toEqual({ ids: [S1, S2], more: 1 });
    expect(ASK(null, null, 2)).toEqual({ ids: [], more: 0 });
  });
});

describe('the wiring', () => {
  const SCAN = readFileSync(new URL('../studio-scan.js', import.meta.url), 'utf8');
  it('root scans only, only with a record filter, and guarded for a scan pulled out alone', () => {
    expect(SCAN).toContain("} else if (where && typeof sftkIdentityStrays === 'function' && typeof sftkIdentityStampAsk === 'function') {");
  });
  it('a limit is said, with what to do', () => {
    expect(SCAN).toContain('Narrow the record filter, or filter by a field the target holds unchanged.');
  });
});
