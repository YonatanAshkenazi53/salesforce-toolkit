// The measurement behind "one run in parts" (2026-12-14): the REAL engine and the REAL Bulk code of background.js
// against the simulated Salesforce of test/volume-parts-world.mjs. No org, no browser. It says how long a run takes
// in Node and what the engine HOLDS (the heap after a forced collection, sampled at every call to the simulated
// target and at the start of every part) — nothing about Salesforce itself or about Chrome's service worker.
//
//   node --expose-gc scripts/dev/volume-parts-measure.mjs [records=300000] [part=100000] [picked|filtered]
//
// part >= records measures the same records in ONE call (what the engine did before parts existed).
import { installWorld, run, reportLine, srcId, WORLD } from '../../test/volume-parts-world.mjs';

const N = Number(process.argv[2]) > 0 ? Number(process.argv[2]) : 300000;
const PART = Number(process.argv[3]) > 0 ? Number(process.argv[3]) : 100000;
const MODE = process.argv[4] === 'filtered' ? 'filtered' : 'picked';
if (typeof globalThis.gc !== 'function') console.log('(run with --expose-gc to get the heap held after a collection; without it only the peak is printed)');

const { stats } = installWorld({ n: N, big: true });
const tree = MODE === 'filtered'
  ? { objectType: 'Account', where: '', children: [] }
  : { objectType: 'Account', recordIds: Array.from({ length: N }, (_, i) => srcId(i)), children: [] };
if (typeof globalThis.gc === 'function') globalThis.gc();
const heap0 = process.memoryUsage().heapUsed / 1048576, t0 = performance.now();
const result = await run({ id: 'vol', name: 'Volume', tree }, PART);
console.log(reportLine(`${MODE}, parts of ${PART.toLocaleString('en-US')}`, N, (performance.now() - t0) / 1000, heap0, stats, result));
const S = result.summary.Account;
const ok = S.created + S.failed === N && S.failed === Math.floor(N / 1000) && !(S.unconfirmed > 0) && stats.jobs.reduce((n, j) => n + j.records, 0) === N;
console.log(ok ? 'counts exact: every record uploaded once, created + refused = records' : 'COUNTS DO NOT ADD UP');
for (const k of WORLD) delete globalThis[k];
if (typeof globalThis.gc === 'function') { globalThis.gc(); console.log(`after the run, result kept: ${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} MB`); }
process.exit(ok ? 0 : 1);
