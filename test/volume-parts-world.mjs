// The simulated Salesforce of test/volume-parts-1214.test.mjs and scripts/dev/volume-parts-measure.mjs: the REAL engine
// and the REAL Bulk code of background.js, a source org that answers from a generator (so the simulator holds no
// record), and a target that is a Bulk API 2.0 (jobs, uploads, result files) refusing one record in a thousand.
import { extractFunctions } from './extract.mjs';

export const FAIL_EVERY = 1000;
export const eng = extractFunctions('background.js', [
  'executeProfileTransferParts', 'sftkRunPartSize', 'sftkRunPartsWhy', 'sftkRunPartsOf', 'sftkRunPartWhere', 'sftkRunPartsMergeObj',
  'sftkRunPartsLines', 'sftkRunPartsLateLines', 'sftkRunCreatedWant', 'sftkProbePartsWhy', 'sftkProbePartsMerge',
  'executeProfileTransfer', 'sftkUnconfirmedRows', 'sftkIsUnconfirmed', 'sftkFailureMeansInTarget', '_runDupBypassFor', 'sftkRunStopLine', '_runStopReason', '_runNoteStop', 'sftkVanillaPayloadRules', 'sftkEffectiveLookupResolutions', 'sftkLookupDefaultStrategy', 'buildCopyFields', 'sftkFieldsFromError', 'sftkOrgKey',
  'sftkTruncValue', 'sftkBuildOwnerIndex', 'sftkQueueOwnerMap', 'sftkOwnerFallbackFor', 'sftkMatchKey', 'sftkPathValue',
  'sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue',
  'sftkPiiRulesForObject', 'sftkPiiMaskRows', 'sftkPiiMaskAnchorMap', 'sftkRtaImageCount',
  'sfBulkIngest', 'sfBulkIngestOne', 'sftkBulkParts', 'sftkUtf8Len', 'sftkCsvField', 'sftkRecordsToCsv', 'sftkParseCsv',
  'sftkBulkCompletedResults', 'sftkCorrelateBulkResults', 'sftkBulkKeyNorm', 'sfErrorMsg',
]);

export const SRC = 'https://src.my.salesforce.com', TGT = 'https://tgt.my.salesforce.com';
const f = (name, label, type, extra) => Object.assign({ name, label, type, createable: true, updateable: true, nillable: true,
  defaultValue: null, referenceTo: [], custom: false, length: 255 }, extra || {});
const DESC = {
  Account: { name: 'Account', fields: [
    f('Id', 'Account ID', 'id', { createable: false, updateable: false }),
    f('Name', 'Account Name', 'string', { nillable: false, nameField: true }),
    f('Industry', 'Industry', 'string'),
    f('Description', 'Description', 'textarea', { length: 32000 }),
  ] },
  Contact: { name: 'Contact', fields: [
    f('Id', 'Contact ID', 'id', { createable: false, updateable: false }),
    f('LastName', 'Last Name', 'string', { nillable: false, nameField: true }),
    f('AccountId', 'Account ID', 'reference', { referenceTo: ['Account'], relationshipName: 'Account' }),
  ] },
};
export const pad = i => String(i).padStart(7, '0');
export const srcId = i => '001S0' + pad(i) + 'AAA';
const idx = id => parseInt(String(id).slice(5, 12), 10);
const TEXT = 'A customer record with a long description, the kind a real org carries. '.repeat(13);   // ~1 KB a record
const acc = i => ({ Id: srcId(i), Name: 'Volume Account ' + pad(i), Industry: i % 2 ? 'Tech' : 'Retail', Description: TEXT + pad(i) });

export const WORLD = ['API_VERSION', '_runCancelled', 'postRunProgress', 'sfQuery', 'sfQueryAll', 'sfRestGet', 'sfCollectionsCreate',
  'sfCollectionsUpdate', 'sfCollectionsUpsert', 'sfBulkQuery', 'sfFetchWithProxy', 'SFTK_BULK_UPLOAD_BYTES', '__sftkRunCreated'];

// opts: n (source Accounts), kids (Contacts per Account), parentOf(i) → index of the Account's ParentId, failJob (the
// n-th Bulk upload answers HTTP 500), failIdRead (the n-th Ids-only read of a filtered object throws), cancelAfterJob (the run is cancelled once the n-th job's results were read)
export function installWorld(opts) {
  const o = Object.assign({ n: 0, kids: 0, big: false }, opts || {});
  const stats = { queries: [], idReads: [], jobs: [], peakHeapMB: 0, liveMB: 0, progress: [], updates: [], contacts: [], partLiveMB: [], twice: [] };
  const live = () => { if (typeof globalThis.gc !== 'function') return; globalThis.gc(); const mb = process.memoryUsage().heapUsed / 1048576; if (mb > stats.liveMB) stats.liveMB = mb; };
  const heap = () => { const mb = process.memoryUsage().heapUsed / 1048576; if (mb > stats.peakHeapMB) stats.peakHeapMB = mb; };
  globalThis.API_VERSION = 'v62.0';
  globalThis._runCancelled = false;
  // at the start of each part: what the worker still holds of the parts before it (only with --expose-gc)
  globalThis.postRunProgress = e => { if (e && e.phase === 'part') { stats.progress.push(e); if (typeof globalThis.gc === 'function') { globalThis.gc(); stats.partLiveMB.push(Math.round(process.memoryUsage().heapUsed / 1048576)); } } };
  globalThis.SFTK_BULK_UPLOAD_BYTES = 50 * 1024 * 1024;

  const account = i => { const r = acc(i); if (o.parentOf) { const p = o.parentOf(i); r.ParentId = p == null ? null : srcId(p); } return r; };
  const answer = (org, q) => {
    heap();
    if (org === TGT) {
      // the re-read after the run: the written records are there
      const idIn = /FROM\s+Account\s+WHERE\s+Id IN \(([^)]*)\)/.exec(q);
      const out = idIn ? [...idIn[1].matchAll(/'([^']+)'/g)].map(m => ({ Id: m[1] })) : [];
      return { records: out, totalSize: out.length, serverTotal: out.length };
    }
    if (/FROM\s+Contact\b/.test(q)) {
      const m = /AccountId IN \(([^)]*)\)/.exec(q);
      const out = [];
      if (m) for (const x of m[1].matchAll(/'([^']+)'/g)) for (let k = 0; k < o.kids; k++) out.push({ Id: '003S0' + pad(idx(x[1]) * 10 + k) + 'AAA', LastName: 'Kid ' + k + ' of ' + idx(x[1]), AccountId: x[1] });
      return { records: out, totalSize: out.length, serverTotal: out.length };
    }
    if (!/FROM\s+Account\b/.test(q)) return { records: [], totalSize: 0, serverTotal: 0 };
    stats.queries.push(q.length > 300 ? (' ' + q.slice(0, 300)).slice(1) : q);
    const idOnly = /^SELECT Id FROM/.test(q), count = /SELECT COUNT\(\)/.test(q);
    const idIn = /Id IN \(([^)]*)\)/.exec(q);
    let is;
    if (idIn) is = [...idIn[1].matchAll(/'([^']+)'/g)].map(m => idx(m[1])).filter(i => i >= 0 && i < o.n);
    else {
      const gt = /Id > '([^']+)'/.exec(q), le = /Id <= '([^']+)'/.exec(q), lim = /LIMIT (\d+)/.exec(q);
      const tech = /Industry = 'Tech'/.test(q);
      is = [];
      for (let i = gt ? idx(gt[1]) + 1 : 0; i <= (le ? idx(le[1]) : o.n - 1) && i < o.n; i++) {
        if (tech && i % 2 === 0) continue;
        is.push(i);
        if (lim && !count && is.length >= Number(lim[1])) break;
      }
    }
    if (count) return { totalSize: is.length, records: [] };
    if (idOnly && o.failIdRead === stats.idReads.length + 1) throw new Error('HTTP 503: the simulated source is down');
    if (idOnly) { stats.idReads.push(is.length); return { records: is.map(i => ({ Id: srcId(i) })), totalSize: is.length, serverTotal: is.length }; }
    return { records: is.map(account), totalSize: is.length, serverTotal: is.length };
  };
  globalThis.sfQuery    = async (org, s, q) => answer(org, q);
  globalThis.sfQueryAll = async (org, s, q) => answer(org, q);
  globalThis.sfBulkQuery = async (org, s, q) => answer(org, q);
  globalThis.sfRestGet  = async (org, s, path) => { const m = /sobjects\/(\w+)\/describe/.exec(path); return (m && DESC[m[1]]) ? (o.parentOf && m[1] === 'Account' ? { name: 'Account', fields: [...DESC.Account.fields, f('ParentId', 'Parent Account ID', 'reference', { referenceTo: ['Account'], relationshipName: 'Parent' })] } : DESC[m[1]]) : { error: 'unexpected path ' + path }; };
  let syncN = 0;
  globalThis.sfCollectionsCreate = async (org, s, chunk) => chunk.map(r => { if (r.attributes && r.attributes.type === 'Contact') stats.contacts.push(r); return { success: true, id: (r.attributes && r.attributes.type === 'Contact' ? '003T0' : '001U0') + pad(syncN++) + 'AAA' }; });
  globalThis.sfCollectionsUpdate = async (org, s, recs) => { for (const r of recs) stats.updates.push(r); return recs.map(() => ({ success: true })); };
  globalThis.sfCollectionsUpsert = async () => { throw new Error('upsert not expected'); };

  // ── the simulated Bulk API 2.0 of the target (it keeps a job's lines only until both result files were read) ──
  const jobs = new Map(); let written = 0, jobN = 0;
  const names = new Set();
  globalThis.sfFetchWithProxy = async (orgUrl, sid, url, opt) => {
    heap(); live();
    const m = /\/jobs\/ingest(?:\/([^/]+))?(?:\/(batches|successfulResults|failedResults))?\/?$/.exec(url);
    if (!m) return { ok: false, status: 404, body: '[]' };
    const method = (opt && opt.method) || 'GET';
    if (!m[1] && method === 'POST') { const id = '750J' + (jobN++); jobs.set(id, { id, n: jobN, lines: null, header: '', read: 0 }); return { ok: true, status: 200, body: JSON.stringify({ id, state: 'Open' }) }; }
    const job = jobs.get(m[1]);
    if (!job) return { ok: false, status: 404, body: '[]' };
    if (m[2] === 'batches' && method === 'PUT') {
      if (o.failJob === job.n) return { ok: false, status: 500, body: JSON.stringify([{ errorCode: 'SERVER_UNAVAILABLE', message: 'the simulated target is down' }]) };
      const nl = opt.body.indexOf('\n');
      job.header = (' ' + opt.body.slice(0, nl)).slice(1);   // a copy of its own: a piece of the body would keep the whole upload in the simulator
      job.lines = opt.body.slice(nl + 1).split('\n');
      if (job.lines[job.lines.length - 1] === '') job.lines.pop();
      // no record is ever uploaded twice (not kept for a measurement run: the names would be part of the heap measured)
      if (!o.big) for (const l of job.lines) { const nm = /Volume Account \d{7}/.exec(l); if (nm) { if (names.has(nm[0])) stats.twice.push(nm[0]); names.add(nm[0]); } }
      stats.jobs.push({ records: job.lines.length, MB: +(Buffer.byteLength(opt.body, 'utf8') / 1048576).toFixed(1) });
      return { ok: true, status: 201, body: '' };
    }
    if (method === 'PATCH') return { ok: true, status: 200, body: JSON.stringify({ id: job.id, state: 'UploadComplete' }) };
    const bad = i => (job.base + i) % FAIL_EVERY === FAIL_EVERY - 1;
    if (job.base == null && job.lines) { job.base = written; written += job.lines.length; }
    if (!m[2]) return { ok: true, status: 200, body: JSON.stringify({ id: job.id, state: 'JobComplete', numberRecordsProcessed: job.lines.length, numberRecordsFailed: job.lines.filter((_, i) => bad(i)).length }) };
    const body = m[2] === 'successfulResults'
      ? ['"sf__Id","sf__Created",' + job.header, ...job.lines.map((l, i) => bad(i) ? null : `"001T0${pad(job.base + i)}AAA","true",${l}`).filter(Boolean)].join('\n')
      : ['"sf__Id","sf__Error",' + job.header, ...job.lines.map((l, i) => bad(i) ? `"","FIELD_CUSTOM_VALIDATION_EXCEPTION:refused by the simulated target:--",${l}` : null).filter(Boolean)].join('\n');
    if (++job.read >= 2) { job.lines = []; if (o.cancelAfterJob === job.n) globalThis._runCancelled = true; }
    return { ok: true, status: 200, body };
  };
  return { stats, names };
}
export const run = (profile, part, ledger) => eng.executeProfileTransferParts(profile, SRC, 'SID_S', TGT, 'SID_T', ledger ? ledger.idMap : null, ledger || null, part);
export const reportLine = (label, n, secs, heap0, stats, result) => `[volume-parts] ${label}: ${n.toLocaleString('en-US')} records · ${secs.toFixed(1)} s · ${(result.parts || []).length || 1} part(s) · ${stats.jobs.length} Bulk upload(s), the largest ${Math.max(0, ...stats.jobs.map(j => j.records)).toLocaleString('en-US')} records / ${Math.max(0, ...stats.jobs.map(j => j.MB))} MB · heap ${heap0.toFixed(0)} → peak ${stats.peakHeapMB.toFixed(0)} MB${stats.liveMB ? ` (held after a collection: at most ${stats.liveMB.toFixed(0)} MB${stats.partLiveMB.length ? `; at the start of each part: ${stats.partLiveMB.join(', ')} MB` : ''})` : ''} · created ${result.summary.Account.created} · failed ${result.summary.Account.failed}`;
