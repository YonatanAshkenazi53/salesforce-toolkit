// 2026-11-30 (owner: "Question is how we test it" / "Let's do both") — the REAL engine and the REAL Bulk code against
// a simulated Salesforce: the source org answers the engine's queries from memory, the target org is a Bulk API 2.0
// that takes jobs, uploads and result files. No org, no storage limit. It proves what the engine does with a large
// object — memory, the cut into uploads, every record matched to its own answer — and nothing about Salesforce
// itself (how long a job takes, its timeouts, its limits): that is the scratch-org test.
//
//   npx vitest run test/volume-sim-1130.test.mjs                 20,000 records (the gate)
//   VOL_N=100000 npx vitest run test/volume-sim-1130.test.mjs    the size the owner asked about
import { describe, it, expect, afterEach } from 'vitest';
import { extractFunctions } from './extract.mjs';

const N = Number(process.env.VOL_N) > 0 ? Number(process.env.VOL_N) : 20000;
const FAIL_EVERY = 1000;                 // the simulated target refuses one record in a thousand
const UPLOAD_BYTES = 50 * 1024 * 1024;   // the real limit of one upload

const eng = extractFunctions('background.js', [
  'executeProfileTransfer', 'sftkUnconfirmedRows', 'sftkIsUnconfirmed', 'sftkFailureMeansInTarget', '_runDupBypassFor', 'sftkRunStopLine', '_runStopReason', '_runNoteStop', 'sftkVanillaPayloadRules', 'sftkEffectiveLookupResolutions', 'sftkLookupDefaultStrategy', 'buildCopyFields', 'sftkFieldsFromError', 'sftkOrgKey',
  'sftkTruncValue', 'sftkBuildOwnerIndex', 'sftkQueueOwnerMap', 'sftkOwnerFallbackFor', 'sftkMatchKey', 'sftkPathValue',
  'sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue',
  'sftkPiiRulesForObject', 'sftkPiiMaskRows', 'sftkPiiMaskAnchorMap', 'sftkRtaImageCount',
  // the Bulk path, for real
  'sfBulkIngest', 'sfBulkIngestOne', 'sftkBulkParts', 'sftkUtf8Len', 'sftkCsvField', 'sftkRecordsToCsv', 'sftkParseCsv',
  'sftkBulkCompletedResults', 'sftkCorrelateBulkResults', 'sftkBulkKeyNorm', 'sfErrorMsg',
]);

const SRC = 'https://src.my.salesforce.com', TGT = 'https://tgt.my.salesforce.com';
const f = (name, label, type, extra) => Object.assign({ name, label, type, createable: true, updateable: true, nillable: true,
  defaultValue: null, referenceTo: [], custom: false, length: 255 }, extra || {});
const ACCOUNT_DESC = { name: 'Account', fields: [
  f('Id', 'Account ID', 'id', { createable: false, updateable: false }),
  f('Name', 'Account Name', 'string', { nillable: false, nameField: true }),
  f('Industry', 'Industry', 'string'),
  f('Description', 'Description', 'textarea', { length: 32000 }),
] };
const pad = i => String(i).padStart(7, '0');
const srcId = i => '001S0' + pad(i) + 'AAA';
// ~1 KB a record, so 100,000 of them are about 100 MB of CSV: more than one upload
const TEXT = 'A customer record with a long description, the kind a real org carries. '.repeat(13);

const WORLD = ['API_VERSION', '_runCancelled', 'postRunProgress', 'sfQuery', 'sfQueryAll', 'sfRestGet', 'sfCollectionsCreate',
  'sfCollectionsUpdate', 'sfCollectionsUpsert', 'sfBulkQuery', 'sfFetchWithProxy', 'SFTK_BULK_UPLOAD_BYTES', 'setTimeout_'];
afterEach(() => { for (const k of WORLD) delete globalThis[k]; });

function installWorld() {
  const src = new Map();
  for (let i = 0; i < N; i++) src.set(srcId(i), { Id: srcId(i), Name: 'Volume Account ' + pad(i), Industry: i % 2 ? 'Tech' : 'Retail', Description: TEXT + pad(i) });
  const stats = { queries: 0, jobs: [], peakHeapMB: 0, liveMB: 0, collections: 0 };
  // what is really held, not what waits for the collector: only when node runs with --expose-gc
  const live = () => { if (typeof globalThis.gc !== "function") return; globalThis.gc(); const mb = process.memoryUsage().heapUsed / 1048576; if (mb > stats.liveMB) stats.liveMB = mb; };
  const heap = () => { const mb = process.memoryUsage().heapUsed / 1048576; if (mb > stats.peakHeapMB) stats.peakHeapMB = mb; };
  globalThis.API_VERSION = 'v62.0';
  globalThis._runCancelled = false;
  globalThis.postRunProgress = () => {};
  globalThis.SFTK_BULK_UPLOAD_BYTES = UPLOAD_BYTES;
  const answer = q => {
    stats.queries++; heap();
    if (!/FROM\s+Account\b/.test(q)) return { records: [], totalSize: 0, serverTotal: 0 };
    const idIn = /Id IN \(([^)]*)\)/.exec(q);
    let out;
    if (idIn) { out = []; for (const m of idIn[1].matchAll(/'([^']+)'/g)) { const r = src.get(m[1]); if (r) out.push({ ...r }); } }
    else out = [...src.values()].map(r => ({ ...r }));
    if (/SELECT COUNT\(\)/.test(q)) return { totalSize: out.length, records: [] };
    return { records: out, totalSize: out.length, serverTotal: out.length };
  };
  globalThis.sfQuery    = async (o, s, q) => answer(q);
  globalThis.sfQueryAll = async (o, s, q) => answer(q);
  globalThis.sfRestGet  = async (o, s, path) => /sobjects\/Account\/describe/.test(path) ? ACCOUNT_DESC : { error: 'unexpected path ' + path };
  globalThis.sfCollectionsCreate = async (o, s, chunk) => { stats.collections += chunk.length; return chunk.map(() => ({ success: true, id: 'X' })); };
  globalThis.sfCollectionsUpdate = async (o, s, recs) => recs.map(() => ({ success: true }));
  globalThis.sfCollectionsUpsert = async () => { throw new Error('upsert not expected'); };
  globalThis.sfBulkQuery = async (o, s, q) => answer(q);

  // ── the simulated Bulk API 2.0 of the target ──
  const jobs = new Map(); let written = 0;
  globalThis.sfFetchWithProxy = async (orgUrl, sid, url, opts) => {
    heap(); live();
    const m = /\/jobs\/ingest(?:\/([^/]+))?(?:\/(batches|successfulResults|failedResults))?\/?$/.exec(url);
    if (!m) return { ok: false, status: 404, body: '[]' };
    const method = (opts && opts.method) || 'GET';
    if (!m[1] && method === 'POST') { const id = '750J' + jobs.size; jobs.set(id, { id, lines: null, header: '', bytes: 0 }); return { ok: true, status: 200, body: JSON.stringify({ id, state: 'Open' }) }; }
    const job = jobs.get(m[1]);
    if (!job) return { ok: false, status: 404, body: '[]' };
    if (m[2] === 'batches' && method === 'PUT') {
      job.bytes = Buffer.byteLength(opts.body, 'utf8');
      if (job.bytes > 100 * 1024 * 1024) return { ok: false, status: 400, body: JSON.stringify([{ errorCode: 'REQUEST_LIMIT_EXCEEDED', message: 'upload too large' }]) };
      const nl = opts.body.indexOf('\n');
      job.header = opts.body.slice(0, nl); job.lines = opts.body.slice(nl + 1).split('\n');
      if (job.lines[job.lines.length - 1] === '') job.lines.pop();   // the CSV ends with a line end
      stats.jobs.push({ records: job.lines.length, MB: +(job.bytes / 1048576).toFixed(1) });
      return { ok: true, status: 201, body: '' };
    }
    if (method === 'PATCH') return { ok: true, status: 200, body: JSON.stringify({ id: job.id, state: 'UploadComplete' }) };
    const bad = i => (job.base + i) % FAIL_EVERY === FAIL_EVERY - 1;
    if (job.base == null && job.lines) { job.base = written; written += job.lines.length; }
    if (!m[2]) return { ok: true, status: 200, body: JSON.stringify({ id: job.id, state: 'JobComplete', numberRecordsProcessed: job.lines.length, numberRecordsFailed: job.lines.filter((_, i) => bad(i)).length }) };
    if (m[2] === 'successfulResults') return { ok: true, status: 200, body: ['"sf__Id","sf__Created",' + job.header, ...job.lines.map((l, i) => bad(i) ? null : `"001T0${pad(job.base + i)}AAA","true",${l}`).filter(Boolean)].join('\n') };
    return { ok: true, status: 200, body: ['"sf__Id","sf__Error",' + job.header, ...job.lines.map((l, i) => bad(i) ? `"","FIELD_CUSTOM_VALIDATION_EXCEPTION:refused by the simulated target:--",${l}` : null).filter(Boolean)].join('\n') };
  };
  return { src, stats };
}

describe(`a simulated Salesforce: ${N.toLocaleString('en-US')} Accounts through the real engine and the real Bulk code`, () => {
  it('every record gets its own answer, the uploads stay under the limit, and the memory is measured', async () => {
    const { stats } = installWorld();
    const profile = { id: 'vol', name: 'Volume', tree: { objectType: 'Account', recordIds: Array.from({ length: N }, (_, i) => srcId(i)), children: [] } };
    const t0 = performance.now(), heap0 = process.memoryUsage().heapUsed / 1048576;
    const result = await eng.executeProfileTransfer(profile, SRC, 'SID_S', TGT, 'SID_T');
    const secs = (performance.now() - t0) / 1000;
    const S = result.summary.Account || {};
    const expectFail = Math.floor(N / FAIL_EVERY);
    // eslint-disable-next-line no-console
    console.log(`[volume-sim] ${N.toLocaleString('en-US')} records · ${secs.toFixed(1)} s · ${stats.queries} source queries · ${stats.jobs.length} Bulk upload(s) ${JSON.stringify(stats.jobs)} · heap ${heap0.toFixed(0)} → peak ${stats.peakHeapMB.toFixed(0)} MB${stats.liveMB ? ` (held after a collection: ${stats.liveMB.toFixed(0)} MB)` : ""} · created ${S.created} · failed ${S.failed} · status ${result.status || ''}`);
    // nothing took the synchronous road
    expect(stats.collections).toBe(0);
    // the cut: every record uploaded once, no upload past the limit
    expect(stats.jobs.reduce((n, j) => n + j.records, 0)).toBe(N);
    for (const j of stats.jobs) expect(j.MB).toBeLessThanOrEqual(50);
    if (N >= 100000) expect(stats.jobs.length).toBeGreaterThan(1);
    // the count: what the target wrote and what it refused, nothing unconfirmed, nothing lost
    expect(S.created).toBe(N - expectFail);
    expect(S.failed).toBe(expectFail);
    expect(S.unconfirmed || 0).toBe(0);
    // each record is paired with ITS OWN target id: record i was written as the i-th row of the target
    const pairs = new Map(S.idPairs || []);
    for (const i of [0, 1, 998, 1000, Math.floor(N / 2), N - 2].filter(i => i >= 0 && i < Math.min(N, 50000) && i % FAIL_EVERY !== FAIL_EVERY - 1)) {
      expect(pairs.get(srcId(i)), 'record ' + i).toBe('001T0' + pad(i) + 'AAA');
    }
    // the refused ones are the ones the target refused
    const failedIds = new Set((S.failedSourceIds || result.failedSourceIds || []).map(x => x.id || x));
    if (failedIds.size) expect(failedIds.has(srcId(FAIL_EVERY - 1))).toBe(true);
  }, 600000);
});
