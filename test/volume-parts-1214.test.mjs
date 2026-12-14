// backlog 2026-11-30, built 2026-12-14: "Volume above 100,000 records of an object in one run". The engine holds
// every record of an object while it writes it, so a root object above sftkRunPartSize() is worked through in PARTS
// (executeProfileTransferParts): one call of the real engine per part, in Id order, sharing the run's id map.
//
// What this file proves, with the REAL engine and the REAL Bulk code against a simulated Salesforce (the source
// answers from a generator, so the simulator itself holds no record):
//   - hand-picked records and a filtered object are both cut into parts, no record twice, none lost;
//   - the counts of the run are the sums of the parts, and each part's result is kept;
//   - no upload ever carries more than one part (what bounds the memory);
//   - a child object and a lookup to a record of a LATER part are linked across parts;
//   - a part that fails stops the run, and the records not sent are counted and named by Id;
//   - at or under one part the run is the one call it always was.
//
//   npx vitest run test/volume-parts-1214.test.mjs                                   5,500 records, parts of 1,000
//   node --expose-gc scripts/dev/volume-parts-measure.mjs 300000 100000              the measurement (records, time, heap)
import { describe, it, expect, afterEach } from 'vitest';
import { eng, installWorld as world, run, reportLine, srcId, pad, WORLD, FAIL_EVERY } from './volume-parts-world.mjs';

const N = Number(process.env.VOL_N) > 0 ? Number(process.env.VOL_N) : 5500;
const PART = Number(process.env.VOL_PART) > 0 ? Number(process.env.VOL_PART) : 1000;
const BIG = N > 20000;                   // the measurement run: only the two volume cases

afterEach(() => { for (const k of WORLD) delete globalThis[k]; });
const installWorld = opts => world(Object.assign({ n: N, big: BIG }, opts || {}));
const report = (...a) => console.log(reportLine(...a));

describe.skipIf(BIG)('one run in parts: the pure pieces', () => {
  it('a part is what one call was run with live, and the Known limits number comes from here', () => {
    expect(eng.sftkRunPartSize()).toBe(100000);
  });
  it('hand-picked ids are dealt in Id order, each once', () => {
    const parts = eng.sftkRunPartsOf(['c', 'a', 'b', 'a', '', null, 'e', 'd'], 2);
    expect(parts).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
    expect(eng.sftkRunPartsOf([], 5)).toEqual([]);
    expect(eng.sftkRunPartsOf(['x'], 0)).toEqual([['x']]);
  });
  it('the filter of a part is the user filter and an Id range; a value that is not an Id never reaches the query', () => {
    const a = srcId(10), b = srcId(20);
    expect(eng.sftkRunPartWhere("Industry = 'Tech'", a, b)).toBe(`(Industry = 'Tech') AND Id > '${a}' AND Id <= '${b}'`);
    expect(eng.sftkRunPartWhere('', '', b)).toBe(`Id <= '${b}'`);
    expect(eng.sftkRunPartWhere('', a, '')).toBe(`Id > '${a}'`);
    expect(eng.sftkRunPartWhere("A = 1 OR B = 2", a, '')).toBe(`(A = 1 OR B = 2) AND Id > '${a}'`);
    expect(eng.sftkRunPartWhere('X = 1', "' OR Name != '", '')).toBe('X = 1');
  });
  it('what is never worked through in parts', () => {
    const t = (tree, extra) => eng.sftkRunPartsWhy({ tree, ...(extra || {}) });
    expect(t({ objectType: 'Account', recordIds: ['a'], children: [{ objectType: 'Contact', field: 'AccountId' }] })).toBe('');
    expect(t({ objectType: 'Account', where: "Name LIKE 'A%'" })).toBe('');
    expect(t({ objectType: 'Account' }, { probe: true })).toBe('dry run');
    expect(t({ objectType: 'Account', children: [{ objectType: 'Contact', children: [{ objectType: 'Task', recordIds: ['x'] }] }] })).toBe('child picks');
    expect(t({ objectType: 'Account', children: [{ objectType: 'Account', field: 'ParentId' }] })).toBe('same object below');
    expect(t({ objectType: 'Account', where: 'Name != null ORDER BY Name LIMIT 10' })).toBe('filter order');
    expect(t({ objectType: 'Account', where: 'Limit__c > 5' })).toBe('');
    expect(t({ objectType: 'Account', recordIds: ['a'], where: 'x LIMIT 1' })).toBe('');   // picks win over the filter, as in the engine
    expect(eng.sftkRunPartsWhy(null)).toBe('no tree');
  });
  it('the summary of an object is the sum of its parts; the lists keep what one call keeps', () => {
    const p1 = { created: 3, failed: 1, viaBulk: true, idPairs: [['s1', 't1']], transferredSourceIds: ['s1'], targetRecords: [{ id: 't1' }], failedSourceIds: [{ id: 's9' }],
      masked: { hashed: 2, nulled: 1 }, maskedByField: { Email: { blended: 2, blank: 1 } }, maskedOf: 4, verified: { checked: 3, found: 3, sampled: false },
      piiAudit: { records: 3, sampled: 9, fields: 4, hits: { email: { n: 1, fields: ['Description'] } }, expected: {} }, skippedFields: ['A'], stampedWith: 'SFTK_ID__c' };
    const p2 = { created: 2, failed: 0, unconfirmed: 5, writeRefused: true, writeError: 'HTTP 401', idPairs: [['s2', 't2']], transferredSourceIds: ['s2'],
      masked: { hashed: 1 }, maskedByField: { Email: { blended: 1 }, Phone: { blended: 1 } }, maskedOf: 2, verified: { checked: 2, found: 1, sampled: true },
      piiAudit: { records: 2, sampled: 6, fields: 5, hits: { email: { n: 2, fields: ['Notes__c'] } }, expected: { phone: { n: 1, fields: ['Phone'] } } }, skippedFields: ['B', 'A'], lateLinked: 2 };
    const m = eng.sftkRunPartsMergeObj(eng.sftkRunPartsMergeObj(null, p1), p2);
    expect(m.created).toBe(5); expect(m.failed).toBe(1); expect(m.unconfirmed).toBe(5); expect(m.lateLinked).toBe(2); expect(m.maskedOf).toBe(6);
    expect(m.viaBulk).toBe(true); expect(m.stampedWith).toBe('SFTK_ID__c'); expect(m.writeError).toBe('HTTP 401'); expect(m.writeRefused).toBe(true);
    expect(m.idPairs).toEqual([['s1', 't1'], ['s2', 't2']]); expect(m.transferredSourceIds).toEqual(['s1', 's2']);
    expect(m.masked).toEqual({ hashed: 3, nulled: 1 });
    expect(m.maskedByField).toEqual({ Email: { blended: 3, blank: 1 }, Phone: { blended: 1 } });
    expect(m.verified).toEqual({ checked: 5, found: 4, sampled: true });
    expect(m.piiAudit).toEqual({ records: 5, sampled: 15, fields: 5, hits: { email: { n: 3, fields: ['Description', 'Notes__c'] } }, expected: { phone: { n: 1, fields: ['Phone'] } } });
    expect(m.skippedFields).toEqual(['A', 'B']);
    expect(p1.idPairs.length).toBe(1);   // a part's own result is not written into
    // "refused before anything was saved" holds only while every part with unconfirmed records says so
    expect(eng.sftkRunPartsMergeObj(m, { created: 0, failed: 0, unconfirmed: 1 }).writeRefused).toBeUndefined();
    // an object is skipped only when every part skipped it
    expect(eng.sftkRunPartsMergeObj(eng.sftkRunPartsMergeObj(null, { created: 0, failed: 0, skipped: true }), { created: 0, failed: 0, skipped: true }).skipped).toBe(true);
    expect(eng.sftkRunPartsMergeObj(eng.sftkRunPartsMergeObj(null, { created: 0, failed: 0, skipped: true }), { created: 4, failed: 0 })).toEqual({ created: 4, failed: 0 });
    expect(eng.sftkRunPartsMergeObj(eng.sftkRunPartsMergeObj(null, { created: 4, failed: 0 }), { created: 0, failed: 0, skipped: true })).toEqual({ created: 4, failed: 0 });
    // the caps of one call
    const many = n => Array.from({ length: n }, (_, i) => 'x' + i);
    const big = eng.sftkRunPartsMergeObj(eng.sftkRunPartsMergeObj(null, { created: 1500, failed: 0, transferredSourceIds: many(1500), targetRecords: many(150) }), { created: 1500, failed: 0, transferredSourceIds: many(1500), targetRecords: many(150) });
    expect(big.created).toBe(3000); expect(big.transferredSourceIds.length).toBe(2000); expect(big.targetRecords.length).toBe(200);
  });
  it('the lines: said once, notes first, the failures counted; the lookups nobody answered', () => {
    const r = eng.sftkRunPartsLines([['ℹ head'], ['ℹ Account: using Bulk', 'Account: refused'], ['ℹ Account: using Bulk', 'Account: refused', '⚠ Account: owners'], []]);
    expect(r.lines).toEqual(['ℹ head', 'ℹ Account: using Bulk', 'Account: refused', '⚠ Account: owners']);
    expect(r.failures).toBe(2);
    expect(eng.sftkRunPartsLines([['ℹ a'], ['ℹ b']]).failures).toBe(0);
    const forty = Array.from({ length: 40 }, (_, i) => 'ℹ note ' + i), errs = Array.from({ length: 30 }, (_, i) => 'err ' + i);
    const cut = eng.sftkRunPartsLines([forty, errs]);
    expect(cut.lines.length).toBe(50); expect(cut.lines[30]).toBe('err 0'); expect(cut.failures).toBe(30);
    expect(eng.sftkRunPartsLateLines([{ objType: 'Account', tgtField: 'ParentId', refObj: 'Account' }, { objType: 'Account', tgtField: 'ParentId', refObj: 'Account' }]))
      .toEqual(['⚠ Account: 2 lookup value(s) left empty (ParentId ×2) — the Account record they point at is neither in the target nor created by this run. Deploy it first, or widen this deployment to include it.']);
    expect(eng.sftkRunPartsLateLines([])).toEqual([]);
  });
  it('the list of created records is kept only for the objects asked for, by a real object name', () => {
    expect(eng.sftkRunCreatedWant(null)).toBe(null);
    expect(eng.sftkRunCreatedWant(['Account', 'Account', "x' OR 1=1", 7], 3)).toEqual({ Account: { ids: [], total: 0, cap: 3 } });
    expect(eng.sftkRunCreatedWant(['A__c']).A__c.cap).toBe(250000);
  });
});

describe(`one run in parts: ${N.toLocaleString('en-US')} Accounts in parts of ${PART.toLocaleString('en-US')} through the real engine and the real Bulk code`, () => {
  it('hand-picked records: every record once, the counts are the sums, no upload above one part', async () => {
    const { stats } = installWorld();
    globalThis.__sftkRunCreated = eng.sftkRunCreatedWant(['Account'], N);
    const ids = Array.from({ length: N }, (_, i) => srcId(N - 1 - i));   // handed over in no useful order
    const profile = { id: 'vol', name: 'Volume', bulkThreshold: 500, tree: { objectType: 'Account', recordIds: ids, children: [] } };
    const t0 = performance.now(), heap0 = process.memoryUsage().heapUsed / 1048576;
    const result = await run(profile, PART);
    report('hand-picked', N, (performance.now() - t0) / 1000, heap0, stats, result);
    const S = result.summary.Account, nParts = Math.ceil(N / PART), fails = Math.floor(N / FAIL_EVERY);
    expect(result.parts.length).toBe(nParts);
    expect(result.parts.map(p => p.records).reduce((a, b) => a + b, 0)).toBe(N);
    expect(result.parts[0].lastId).toBe(srcId(Math.min(PART, N) - 1));          // Id order: part 1 is the lowest Ids
    expect(stats.twice).toEqual([]);
    expect(stats.jobs.reduce((n, j) => n + j.records, 0)).toBe(N);
    for (const j of stats.jobs) { expect(j.records).toBeLessThanOrEqual(PART); expect(j.MB).toBeLessThanOrEqual(50); }
    expect(S.created).toBe(N - fails); expect(S.failed).toBe(fails); expect(S.unconfirmed || 0).toBe(0);
    expect(result.parts.reduce((n, p) => n + p.created, 0)).toBe(S.created);
    expect(result.parts.reduce((n, p) => n + p.failed, 0)).toBe(S.failed);
    expect(S.viaBulk).toBe(true);
    // record i was written as the i-th row of the target: each record is paired with its own answer, across parts
    const pairs = new Map(S.idPairs || []);
    for (const i of [0, 1, PART - 1, PART, PART + 1, N - 2].filter(i => i >= 0 && i < Math.min(N, 100000) && i % FAIL_EVERY !== FAIL_EVERY - 1)) expect(pairs.get(srcId(i)), 'record ' + i).toBe('001T0' + pad(i) + 'AAA');
    // the run's own list of what it created (a restore point that does not read the target) is exact
    expect(globalThis.__sftkRunCreated.Account.total).toBe(N - fails);
    expect(globalThis.__sftkRunCreated.Account.ids.length).toBe(N - fails);
    expect(new Set(globalThis.__sftkRunCreated.Account.ids).size).toBe(N - fails);
    expect(result.status).toBe(fails ? 'partial' : 'success');
    expect(result.errors[0]).toMatch(new RegExp(`^ℹ Account: ${N.toLocaleString('en-US')} record\\(s\\) worked through in ${nParts} part\\(s\\) of up to ${PART.toLocaleString('en-US')}`));
    expect(stats.progress.map(e => e.part)).toEqual(Array.from({ length: nParts }, (_, i) => i + 1));
    expect(stats.progress[nParts - 1].before).toBe((nParts - 1) * PART);
    expect(stats.progress[0].all).toBe(N);
  }, 900000);

  it('a filtered object: read Ids-only a part at a time (keyset), each part is the filter and an Id range', async () => {
    const { stats } = installWorld();
    const profile = { id: 'vol', name: 'Volume', bulkThreshold: 500, tree: { objectType: 'Account', where: "Industry = 'Tech'", children: [] } };
    const M = Math.floor(N / 2), nParts = Math.ceil(M / PART);
    const t0 = performance.now(), heap0 = process.memoryUsage().heapUsed / 1048576;
    const result = await run(profile, PART);
    report('filtered', M, (performance.now() - t0) / 1000, heap0, stats, result);
    const S = result.summary.Account, fails = Math.floor(M / FAIL_EVERY);
    expect(result.parts.length).toBe(nParts);
    expect(S.created + S.failed).toBe(M); expect(S.failed).toBe(fails);
    expect(stats.jobs.reduce((n, j) => n + j.records, 0)).toBe(M);
    expect(stats.twice).toEqual([]);
    for (const j of stats.jobs) expect(j.records).toBeLessThanOrEqual(PART);
    // the Ids-only reads never ask for more than a part, and each asks for what comes after the last one
    for (const n of stats.idReads) expect(n).toBeLessThanOrEqual(PART);
    const idQ = stats.queries.filter(q => /^SELECT Id FROM Account/.test(q));
    expect(idQ[0]).toBe(`SELECT Id FROM Account WHERE Industry = 'Tech' ORDER BY Id LIMIT ${PART}`);
    if (nParts > 1) expect(idQ[1]).toBe(`SELECT Id FROM Account WHERE (Industry = 'Tech') AND Id > '${result.parts[0].lastId}' ORDER BY Id LIMIT ${PART}`);
    // the part's own read is the filter and the Id range
    if (nParts > 1) expect(stats.queries.some(q => q.includes(`WHERE (Industry = 'Tech') AND Id > '${result.parts[0].lastId}' AND Id <= '${result.parts[1].lastId}' ORDER BY Id`))).toBe(true);
    expect(stats.queries.some(q => q.includes(`WHERE (Industry = 'Tech') AND Id <= '${result.parts[0].lastId}' ORDER BY Id`))).toBe(true);
  }, 900000);
});

describe.skipIf(BIG)('one run in parts: the edges', () => {
  it('at or under one part the run is the one call it always was', async () => {
    const { stats } = installWorld({ n: 1000 });
    const result = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', recordIds: Array.from({ length: 1000 }, (_, i) => srcId(i)), children: [] } }, 1000);
    expect(result.parts).toBeUndefined();
    expect(stats.jobs.length).toBe(1);
    expect(stats.progress.length).toBe(0);
    expect(result.summary.Account.created).toBe(999);
    expect(result.errors.some(e => /worked through in/.test(e))).toBe(false);
    // and a filtered object that fits in one part: one COUNT more, then the same single call
    const w2 = installWorld({ n: 1000 });
    const r2 = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', where: "Industry = 'Tech'", children: [] } }, 1000);
    expect(r2.parts).toBeUndefined(); expect(w2.stats.jobs.length).toBe(1); expect(r2.summary.Account.created).toBe(500);
    expect(w2.stats.idReads.length).toBe(0);
  });
  it('a child object follows its parents part by part, linked to the Ids the parents got', async () => {
    const { stats } = installWorld({ n: 6, kids: 2 });
    const result = await run({ id: 'v', name: 'V', tree: { objectType: 'Account', recordIds: Array.from({ length: 6 }, (_, i) => srcId(i)),
      children: [{ objectType: 'Contact', childSObject: 'Contact', field: 'AccountId', children: [] }] } }, 2);
    expect(result.parts.length).toBe(3);
    expect(result.summary.Account.created).toBe(6);
    expect(result.summary.Contact.created).toBe(12);
    expect(stats.contacts.length).toBe(12);
    const accTgt = new Map(result.summary.Account.idPairs);
    const kidPairs = new Map(result.summary.Contact.idPairs);
    expect(kidPairs.size).toBe(12);
    // every child points at the target Id of ITS parent
    for (const c of stats.contacts) { const parentIdx = Number(/ of (\d+)$/.exec(c.LastName)[1]); expect(c.AccountId).toBe(accTgt.get(srcId(parentIdx))); }
  });
  it('a lookup to a record of a LATER part is connected once that part is written; one nobody wrote is said at the end', async () => {
    // Account i points at Account i+1 (ParentId): with parts of 2, every second lookup crosses a part. The last points outside the run.
    const { stats } = installWorld({ n: 7, parentOf: i => i + 1 });
    const result = await run({ id: 'v', name: 'V', tree: { objectType: 'Account', recordIds: Array.from({ length: 6 }, (_, i) => srcId(i)), children: [] } }, 2);
    expect(result.parts.length).toBe(3);
    expect(result.summary.Account.created).toBe(6);
    const tgt = new Map(result.summary.Account.idPairs);
    const linked = new Map(stats.updates.filter(u => u.ParentId).map(u => [u.Id, u.ParentId]));
    for (let i = 0; i < 5; i++) expect(linked.get(tgt.get(srcId(i))), 'Account ' + i).toBe(tgt.get(srcId(i + 1)));
    expect(result.summary.Account.lateLinked).toBe(5);
    // review 2026-12-14: the title's second half was not asserted — Account 5 points at a record nobody wrote
    expect(result.errors.filter(e => /^⚠ Account: 1 lookup value\(s\) left empty \(ParentId ×1\)/.test(e)).length).toBe(1);
    expect(result.status).toBe('partial');
  });
  it('a part that fails stops the run: the earlier parts stand, the later ones are not sent, and the line says how many and from which Id', async () => {
    const { stats } = installWorld({ n: 3500, failJob: 2 });
    const result = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', recordIds: Array.from({ length: 3500 }, (_, i) => srcId(i)), children: [] } }, 1000);
    const S = result.summary.Account;
    expect(result.parts.length).toBe(2);
    expect(stats.jobs.length).toBe(1);                 // part 1 went up; part 2's upload was refused; 3 and 4 never started
    expect(S.created).toBe(999); expect(S.failed).toBe(1);
    expect(S.unconfirmed).toBe(1000);
    expect(result.status).toBe('partial');
    const line = result.errors.find(e => /the run stopped in part 2 of 4/.test(e));
    expect(line).toBeTruthy();
    expect(line).toContain(`1,500 record(s) of the part(s) after it were not sent (the records with an Id after ${srcId(1999)})`);
    expect(line).toContain('press 🔄 Rescan and deploy again');
    expect(line).not.toMatch(/about 1,500/);           // hand-picked: the number is exact
    // the same stop on a filtered object: what to do is a filter by Id, and the number is the count taken at the start
    const w2 = installWorld({ n: 3500, failJob: 2 });
    const r2 = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', where: '', children: [] } }, 1000);
    expect(w2.stats.jobs.length).toBe(1);
    const l2 = r2.errors.find(e => /the run stopped in part 2 of 4/.test(e));
    expect(l2).toContain(`about 1,500 record(s) of the part(s) after it were not sent`);
    expect(l2).toContain(`"Id > '${srcId(1999)}'" added to the record filter`);
  });
  it('a filtered object whose next part cannot be read: what was written stands, the rest is said with the Id to go on from', async () => {
    const { stats } = installWorld({ n: 3500, failIdRead: 2 });
    const result = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', where: '', children: [] } }, 1000);
    expect(result.parts.length).toBe(1); expect(stats.jobs.length).toBe(1);
    expect(result.summary.Account.created).toBe(999);
    expect(result.status).toBe('partial');
    const line = result.errors.find(e => /the run stopped after part 1 of 4/.test(e));
    expect(line).toContain('(the read of part 2 failed (HTTP 503: the simulated source is down))');
    expect(line).toContain(`about 2,500 record(s) of the part(s) after it were not sent (the records with an Id after ${srcId(999)})`);
    expect(line).toContain(`"Id > '${srcId(999)}'" added to the record filter`);
    // the very first read failing writes nothing and is the refusal one call gives: an error, not a result
    installWorld({ n: 3500, failIdRead: 1 });
    await expect(run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', where: '', children: [] } }, 1000)).rejects.toThrow(/Account: the read of part 1 failed .* Nothing was written\. Run again/);
  });
  it('a cancel stops after the part in flight, and the result says cancelled', async () => {
    const { stats } = installWorld({ n: 3500, cancelAfterJob: 2 });
    const result = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', recordIds: Array.from({ length: 3500 }, (_, i) => srcId(i)), children: [] } }, 1000);
    expect(result.cancelled).toBe(true);
    expect(result.parts.length).toBe(2);
    expect(stats.jobs.length).toBe(2);
    expect(result.summary.Account.created + result.summary.Account.failed).toBe(2000);
    expect(result.errors.some(e => /1,500 record\(s\) of the part\(s\) after it were not sent/.test(e))).toBe(true);
  });
  // ── the independent review (2026-12-14) ──
  it('review: the line that says what was not sent is not cut off by the failures of the parts (a result carries 50 lines)', async () => {
    installWorld({ n: 300 });
    let call = 0;
    globalThis.sfCollectionsCreate = async (org, s, chunk) => {
      if (++call === 2) throw new Error('HTTP 500: the simulated target is down');
      return chunk.map((r, i) => i < 60 ? { success: false, errors: [{ message: 'refusal number ' + i, statusCode: 'X' }] } : { success: true, id: '001U0' + pad(i) + 'AAA' });
    };
    const result = await run({ id: 'v', name: 'V', tree: { objectType: 'Account', recordIds: Array.from({ length: 300 }, (_, i) => srcId(i)), children: [] } }, 100);
    expect(result.errors.length).toBe(50);                                   // more failures than a result carries
    const line = result.errors.find(e => /the run stopped in part 2 of 3/.test(e));
    expect(line, 'the stop line is among the 50').toBeTruthy();
    expect(line).toContain('100 record(s) of the part(s) after it were not sent');
    // the part the run stopped in is said too: its records were sent and never confirmed
    expect(line).toContain('Part 2 itself is not complete: 100 of its 100 record(s) were not written or not confirmed.');
    expect(result.summary.Account.created).toBe(40); expect(result.summary.Account.failed).toBe(60); expect(result.summary.Account.unconfirmed).toBe(100);
  });
  it('review: a part stopped before any of its records was sent is not counted as sent, and the Id to go on from is the one before it', async () => {
    // a cancel that arrives while the Ids of part 2 are read (a filtered object): part 2 is not started
    const w = installWorld({ n: 3500 });
    const q0 = globalThis.sfQueryAll; let idReads = 0;
    globalThis.sfQueryAll = async (org, s, q) => { if (/^SELECT Id FROM Account.* LIMIT \d+$/.test(q) && ++idReads === 2) globalThis._runCancelled = true; return q0(org, s, q); };
    const r = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', where: '', children: [] } }, 1000);
    expect(w.stats.jobs.length).toBe(1);
    expect(r.parts.length).toBe(1); expect(r.cancelled).toBe(true);
    expect(r.errors[0]).toMatch(/^ℹ Account: 1,000 record\(s\) worked through in 1 part\(s\)/);
    const l = r.errors.find(e => /the run stopped before part 2 of 4 was sent/.test(e));
    expect(l).toContain(`about 2,500 record(s) of that part and the part(s) after it were not sent (the records with an Id after ${srcId(999)})`);
    expect(l).toContain(`"Id > '${srcId(999)}'" added to the record filter`);
    expect(l).not.toContain(srcId(1999));
    // the read of part 2's records fails (the object errors with nothing written): the same, and the run's summary keeps part 1's counts
    const w2 = installWorld({ n: 3500 });
    const down = async () => { throw new Error('HTTP 503: the simulated source is down'); };
    const qa = globalThis.sfQueryAll, qb = globalThis.sfBulkQuery;
    const part2 = q => /Id > '/.test(q) && !/^SELECT Id FROM/.test(q);
    globalThis.sfQueryAll = async (org, s, q) => (part2(q) ? down() : qa(org, s, q));
    globalThis.sfBulkQuery = async (org, s, q) => (part2(q) ? down() : qb(org, s, q));
    const r2 = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', where: '', children: [] } }, 1000);
    expect(w2.stats.jobs.length).toBe(1); expect(r2.parts.length).toBe(1);
    expect(r2.summary.Account.created).toBe(999); expect(r2.summary.Account.error).toBeUndefined();
    expect(r2.errors.some(e => /HTTP 503: the simulated source is down/.test(e))).toBe(true);
    const l2 = r2.errors.find(e => /the run stopped before part 2 of 4 was sent/.test(e));
    expect(l2).toContain(`about 2,500 record(s) of that part and the part(s) after it were not sent (the records with an Id after ${srcId(999)})`);
    expect(r2.status).toBe('partial');
    // a part cut short by a failed upload: the filter for that part alone is said, with Upsert
    const w3 = installWorld({ n: 3500, failJob: 2 });
    const r3 = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', where: '', children: [] } }, 1000);
    const l3 = r3.errors.find(e => /the run stopped in part 2 of 4/.test(e));
    expect(l3).toContain('Part 2 itself is not complete: about 1,000 of its 1,000 record(s) were not written or not confirmed.');
    expect(l3).toContain(`for part 2 itself, run again with "Id > '${srcId(999)}' AND Id <= '${srcId(1999)}'" added to the record filter and the write mode Upsert`);
    expect(w3.stats.jobs.length).toBe(1);
  });
  it('review: when the very first part sends nothing, the answer is the engine\'s own — never a second try in one piece', async () => {
    const w = installWorld({ n: 3500 });
    const down = async () => { throw new Error('HTTP 503: the simulated source is down'); };
    const qa = globalThis.sfQueryAll;
    globalThis.sfQueryAll = async (org, s, q) => (/^SELECT Id,/.test(q) || /^SELECT [A-Z][a-z]+,/.test(q) ? down() : qa(org, s, q));
    globalThis.sfBulkQuery = down;
    const r = await run({ id: 'v', name: 'V', bulkThreshold: 500, tree: { objectType: 'Account', where: '', children: [] } }, 1000);
    expect(r.parts).toBeUndefined();
    expect(w.stats.jobs.length).toBe(0);
    expect(r.summary.Account.error).toMatch(/HTTP 503/);
    expect(r.status).toBe('failed');
  });
  it('a multi-step run hands its own ledger over: the parts write into the run\'s id map and leave waiting lookups to it', async () => {
    installWorld({ n: 7, parentOf: i => i + 1 });
    const ledger = { idMap: {}, lateRefs: [] };
    const result = await run({ id: 'v', name: 'V', tree: { objectType: 'Account', recordIds: Array.from({ length: 6 }, (_, i) => srcId(i)), children: [] } }, 2, ledger);
    expect(Object.keys(ledger.idMap).length).toBe(6);
    expect(ledger.lateRefs.length).toBe(1);            // Account 5 → Account 6, which a later step of the run may still write
    expect(result.errors.some(e => /lookup value\(s\) left empty/.test(e))).toBe(false);
  });
  it('the worker entry calls the parts driver and hands back the list of created records only when asked', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../background.js', import.meta.url), 'utf8');
    const at = src.indexOf("case 'SF_EXECUTE_PROFILE_TRANSFER': {");
    const body = src.slice(at, src.indexOf("case 'SF_RUN_LEDGER_CLOSE':", at));
    expect(body).toContain("await (typeof executeProfileTransferParts === 'function' ? executeProfileTransferParts : executeProfileTransfer)(");
    expect(body).toContain('sftkRunCreatedWant(message.createdFor, message.createdCap)');
    expect(body).toContain("if (want && res && typeof res === 'object') res.createdIds = want;");
    expect(body).toContain('finally { globalThis.__sftkRunCreated = null; _endRun(); }');
  });
});
