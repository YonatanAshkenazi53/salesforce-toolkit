// The measurement behind "a scan above 100,000" (2026-12-15): the REAL runDiffScan of studio-scan.js against a
// simulated pair of orgs. No org, no browser. It says how long the scan takes in Node, what it HOLDS (the heap after
// a forced collection, and the peak seen while it ran) and how large its result is as JSON — nothing about Chrome.
//
//   node --expose-gc scripts/dev/volume-scan-measure.mjs [records=300000] [inTargetPercent=50] [whole]
//
// Above 100,000 records of a side the scan reads keys first and compares in windows; `whole` measures the same
// records the way they were read before that (one whole read of both orgs).
//
// Of the source records, inTargetPercent % are in the target too (1 in 10 of those with a changed field); the
// target holds 1 % records of its own.
import { extractFunctions } from '../../test/extract.mjs';

const N = Number(process.argv[2]) > 0 ? Number(process.argv[2]) : 300000;
const PCT = process.argv[3] !== undefined ? Number(process.argv[3]) : 50;
const scan = extractFunctions('studio-scan.js', [
  'runDiffScan', 'deriveScanConfig', 'buildLookupCompareMap', '_lookupSelectExpr', '_lookupResolvedVal',
  'sftkPhantomStateCountry', 'sftkEngineCompareSet', 'sftkParentScopeCap', 'sftkParentScopeNote', 'sftkOrphanLabel',
  'sftkOrphanCapNote', 'sftkBucketCap', 'sftkBucketCapNote', 'sftkScanBucketInfo', 'sftkBucketCapShipped',
  'sftkBucketCountLabel', 'sftkMultiSelNorm', 'sftkScanLargeAt', 'sftkPicklistGaps',
], { 'sftk-matching.js': ['sftkMatchingFromNode', 'sftkMatchingFields', 'sftkMatchingTgtFields', 'sftkMatchKey',
  'sftkPathValue', 'sftkNormalizeValue', 'sftkNearMissFold', 'sftkNearMissReason', 'sftkMatchKeyLabel',
  'sftkScanKeyClasses', 'sftkIdentityPrepass'] });

const SRC = 'https://src.my.salesforce.com', TGT = 'https://tgt.my.salesforce.com';
const f = (name, type, extra) => Object.assign({ name, label: name, type, createable: true, updateable: true, nillable: true, length: 255, referenceTo: [] }, extra || {});
const TEXTS = ['A__c', 'B__c', 'C__c', 'D__c', 'E__c', 'F__c', 'G__c', 'H__c'];
const DESC = { name: 'Vol__c', fields: [f('Id', 'id', { createable: false }), f('Name', 'string', { nameField: true }), ...TEXTS.map(t => f(t, 'string'))] };
const pad = (p, i) => p + String(i).padStart(15 - p.length, '0') + 'AAA';
const body = i => 'value ' + i + ' ' + 'x'.repeat(90);
const rec = (id, i, changed) => { const r = { attributes: { type: 'Vol__c', url: '/services/data/v62.0/sobjects/Vol__c/' + id }, Id: id, Name: 'Record ' + i }; for (const t of TEXTS) r[t] = body(i); if (changed) r.A__c = 'changed ' + i; return r; };

let peak = 0, held = 0;
// what the scan HOLDS: the heap after a forced collection, taken while it runs (after each read of an org, and at
// every 100th read by Id)
const hold = () => { if (!globalThis.gc) return; globalThis.gc(); const h = process.memoryUsage().heapUsed; if (h > held) held = h; };
const sample = () => { const h = process.memoryUsage().heapUsed; if (h > peak) peak = h; };
const inTgt = Math.floor(N * PCT / 100), own = Math.floor(N / 100);
globalThis._orgKey = u => String(u || '').toLowerCase();
globalThis.orgLabel = u => u;
globalThis._buildAllSessions = () => [{ orgUrl: SRC, sid: 'S' }, { orgUrl: TGT, sid: 'T' }];
globalThis._resolveSession = (url, all) => all.find(s => s.orgUrl === url) || null;
globalThis.describe = async () => DESC;
globalThis.window = {};
const asked = [];
const idx = id => Number(String(id).slice(3, 15));
const slimRec = (id, i) => ({ attributes: { type: 'Vol__c', url: '/services/data/v62.0/sobjects/Vol__c/' + id }, Id: id, Name: 'Record ' + i });
let byId = 0, mains = 0;
globalThis.sendBg = async msg => {
  const q = String(msg.query || ''); asked.push(msg.type + ' ' + (msg.orgUrl === SRC ? 'src' : 'tgt') + ' ' + q.slice(0, 70));
  sample();
  if (msg.type !== 'SF_QUERY_ALL' && msg.type !== 'SF_QUERY') return { error: 'unexpected ' + msg.type };
  if (/COUNT\(\)/.test(q) || /= null/.test(q)) return { records: [], totalSize: 0, done: true };
  const isSrc = msg.orgUrl === SRC, full = /A__c/.test(q);
  const m = / WHERE Id IN \((.*)\)$/.exec(q);
  if (m) {   // the whole records of some Ids (a large scan's window)
    byId++; if (byId % 100 === 0) hold();
    const out = m[1].replace(/'/g, '').split(',').map(id => { const i = idx(id); return rec(id, i, !isSrc && i < inTgt && i % 10 === 0); });
    return { records: out, totalSize: out.length, serverTotal: out.length, done: true };
  }
  if (/ LIMIT 1$/.test(q)) return { records: [rec(pad(isSrc ? 'a0S' : 'a0T', 0), 0, false)], totalSize: 1, done: true };
  const total = isSrc ? N : inTgt + own;
  // the page stops a whole read above the limit after its first part (studio-core.js, sftkQueryAllInParts)
  if (Number(msg.abortAbove) > 0 && total > Number(msg.abortAbove)) return { tooLarge: total, serverTotal: total };
  mains++;
  const make = full ? rec : slimRec, out = [];
  if (isSrc) for (let i = 0; i < N; i++) out.push(make(pad('a0S', i), i, false));
  else { for (let i = 0; i < inTgt; i++) out.push(make(pad('a0T', i), i, i % 10 === 0)); for (let i = 0; i < own; i++) out.push(make(pad('a0T', N + i), N + i, false)); }
  sample(); setTimeout(hold, 0);
  return { records: out, totalSize: out.length, serverTotal: out.length, done: true };
};
const timer = setInterval(sample, 20);
if (globalThis.gc) globalThis.gc();
const heap0 = process.memoryUsage().heapUsed, t0 = performance.now();
const profile = { id: 'vol', name: 'Volume scan', sourceOrg: SRC, targetOrg: TGT, scanConfig: { matchField: 'Name', compareFields: [] }, tree: { objectType: 'Vol__c', where: '', children: [] } };
const res = await scan.runDiffScan(profile, profile.tree, null, process.argv[4] === 'whole' ? { largeAt: 1e12 } : null);
const secs = (performance.now() - t0) / 1000; sample(); clearInterval(timer);
const MB = b => (b / 1048576).toFixed(0);
if (res.error) { console.log('SCAN ERROR: ' + res.error); process.exit(1); }
const json = JSON.stringify(res);
if (globalThis.gc) globalThis.gc();
console.log(`${N.toLocaleString('en-US')} source records, ${(inTgt + own).toLocaleString('en-US')} in the target: ${secs.toFixed(1)} s, held at most ${MB(held)} MB while it ran (peak before collection ${MB(peak)} MB), ${MB(process.memoryUsage().heapUsed)} MB after`);
console.log(`result as JSON: ${(json.length / 1048576).toFixed(1)} MB; lists: insert ${res.missingInTarget.length}, changed ${res.changed.length}, identical ${res.identical.length}, target only ${res.onlyInTarget.length}`);
console.log('bucketCaps: ' + JSON.stringify(res.bucketCaps || null));
const want = { missing: N - inTgt, changed: Math.ceil(inTgt / 10), identical: inTgt - Math.ceil(inTgt / 10), extra: own };
const tot = k => (res.bucketCaps && res.bucketCaps[k] ? res.bucketCaps[k].total : res[k].length);
const ok = tot('missingInTarget') === want.missing && tot('changed') === want.changed && tot('identical') === want.identical && tot('onlyInTarget') === want.extra;
console.log(ok ? 'totals exact' : 'TOTALS DIFFER: wanted ' + JSON.stringify(want));
console.log(`queries: ${asked.length} (${mains} whole or keys-only reads, ${byId} reads by Id)` + (res.largeScan ? ` — scanned as a large object: ${JSON.stringify(res.largeScan)}` : ' — scanned whole'));
process.exit(ok ? 0 : 1);
