// 2026-11-30 (owner): "I saw orgs with 100k records" / "If we choose bulk api why don't we support a lot more" /
// "we need as much as possible". A run writes what the scan's lists hold, and a list held 5,000; an object went to
// Bulk API 2.0 as ONE upload whatever its size. A list now holds 50,000 (what a rollback can take back), and the
// records are cut into uploads of at most 50 MB of CSV, a job each.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BG = read('background.js'), SC = read('studio-scan.js'), RC = read('studio-reconcile.js');
const slice = (src, name) => { let a = src.indexOf('async function ' + name + '('); if (a < 0) a = src.indexOf('function ' + name + '(');
  let d = 0, i = src.indexOf('{', src.indexOf(')', a)); for (; i < src.length; i++) { if (src[i] === '{') d++; else if (src[i] === '}' && --d === 0) break; } return src.slice(a, i + 1); };
const pure = new Function(`${['sftkCsvField', 'sftkUtf8Len', 'sftkBulkParts'].map(n => slice(BG, n)).join('\n')}; return { sftkUtf8Len, sftkBulkParts };`)();

describe('cutting an object into Bulk uploads by the size of its CSV', () => {
  const rows = (n, len) => Array.from({ length: n }, (_, i) => ({ Name: 'x'.repeat(len), External__c: String(i) }));
  it('counts bytes, not letters: a Hebrew letter is 2, an emoji 4', () => {
    expect(pure.sftkUtf8Len('abc')).toBe(3);
    expect(pure.sftkUtf8Len('שלום')).toBe(8);
    expect(pure.sftkUtf8Len('€')).toBe(3);
    expect(pure.sftkUtf8Len('🎭')).toBe(4);
  });
  it('what fits in one upload stays one upload — the run is what it was', () => {
    expect(pure.sftkBulkParts(rows(5000, 100), 50 * 1024 * 1024)).toEqual([[0, 5000]]);
    expect(pure.sftkBulkParts([], 1000)).toEqual([]);
  });
  it('every record lands in exactly one part, in order, and no part passes the limit', () => {
    const R = rows(1000, 100), max = 20000, parts = pure.sftkBulkParts(R, max);
    expect(parts.length).toBeGreaterThan(5);
    expect(parts[0][0]).toBe(0);
    expect(parts[parts.length - 1][1]).toBe(1000);
    for (let i = 1; i < parts.length; i++) expect(parts[i][0]).toBe(parts[i - 1][1]);
    const csvBytes = ([a, b]) => Buffer.byteLength(['Name,External__c', ...R.slice(a, b).map(r => `${r.Name},${r.External__c}`)].join('\n'), 'utf8');
    for (const p of parts) expect(csvBytes(p)).toBeLessThanOrEqual(max);
  });
  it('a record larger than the limit travels alone — Salesforce answers for it', () => {
    const R = [{ Name: 'a' }, { Name: 'b'.repeat(5000) }, { Name: 'c' }];
    expect(pure.sftkBulkParts(R, 1000)).toEqual([[0, 1], [1, 2], [2, 3]]);
  });
  it('the limit of one upload is 50 MB of CSV, under the 100 MB Salesforce takes', () => {
    expect(BG).toContain('const SFTK_BULK_UPLOAD_BYTES = 50 * 1024 * 1024;');
  });
});

describe('several Bulk jobs for one object', () => {
  const make = (one) => new Function('sfBulkIngestOne', '_runCancelled', `
    const SFTK_BULK_UPLOAD_BYTES = 60;
    ${['sftkCsvField', 'sftkUtf8Len', 'sftkBulkParts', 'sftkUnconfirmedRows', 'sfBulkIngest'].map(n => slice(BG, n)).join('\n')}
    return sfBulkIngest;`)(one, false);
  const R = Array.from({ length: 6 }, (_, i) => ({ Name: 'record-number-' + i }));   // 15 bytes a row + 5 of header: 3 rows an upload
  it('the answers come back in the order of the records, and progress counts across the jobs', async () => {
    const calls = [], prog = [];
    const fn = make(async (u, s, o) => { calls.push(o.records.length); o.onProgress({ state: 'JobComplete', processed: o.records.length, failed: 0 }); return o.records.map(r => ({ id: 'T' + r.Name.slice(-1), success: true, errors: [] })); });
    const res = await fn('https://t', 'S', { objectType: 'Account', records: R, onProgress: p => prog.push(p) });
    expect(calls).toEqual([3, 3]);
    expect(res.map(r => r.id)).toEqual(['T0', 'T1', 'T2', 'T3', 'T4', 'T5']);
    expect(prog[prog.length - 1]).toMatchObject({ processed: 6, total: 6, part: 2, parts: 2 });
  });
  it('a job that fails leaves ITS records unconfirmed, and the uploads after it are not sent', async () => {
    let n = 0;
    const R9 = Array.from({ length: 9 }, (_, i) => ({ Name: 'record-number-' + i }));
    const fn = make(async (u, s, o) => { n++; if (n === 2) throw new Error('Bulk job Failed: InvalidBatch'); return o.records.map(() => ({ id: 'T', success: true, errors: [] })); });
    const res = await fn('https://t', 'S', { objectType: 'Account', records: R9 });
    expect(n).toBe(2);                                             // the third upload never left
    expect(res.slice(0, 3).every(r => r.success)).toBe(true);
    expect(res.slice(3, 6).every(r => r.unconfirmed === true && /Bulk upload 2 of 3 failed \(Bulk job Failed: InvalidBatch\)/.test(r.errors[0].message))).toBe(true);
    expect(res.slice(6).every(r => r.errors[0].statusCode === 'BULK_CANCELLED' && /were not sent\. Fix what it names, then ↻ Retry failed\./.test(r.errors[0].message))).toBe(true);
  });
  it('one upload: the single job, untouched — it throws as it always did', async () => {
    const fn = make(async () => { throw new Error('Bulk job Failed: X'); });
    await expect(fn('https://t', 'S', { objectType: 'Account', records: [{ Name: 'a' }] })).rejects.toThrow('Bulk job Failed: X');
  });
  it('the engine\'s line for records that were not sent names both ways it happens', () => {
    expect(BG).toContain('the Bulk job was aborted when you cancelled, or an earlier Bulk upload of this object failed and the rest was not sent.');
  });
});

describe('a list of the scan holds 100,000 records', () => {
  const info = new Function(`${['sftkBucketCapShipped', 'sftkScanBucketInfo'].map(n => slice(SC, n)).join('\n')}; return sftkScanBucketInfo;`)();
  const rows = n => Array.from({ length: n }, (_, i) => ({ sourceId: 'S' + i }));
  it('the cap, and the link list stays at 2,000', () => {
    expect(SC).toContain('const BUCKET_CAP = 100000;');
    expect(SC).toContain('const LINK_CAP   = 2000;');
  });
  it('a complete list of 5,000 or more carries the cap it was measured against, so it does not read as cut', () => {
    expect(SC).toContain('...((!_bucketCaps && [_capMissing, _capChanged, _capIdent, _capOnly].some(c => c.total >= 5000)) ? { listCap: BUCKET_CAP } : {}),');
    expect(info({ listCap: 50000, missingInTarget: rows(7000) }, 'missingInTarget')).toMatchObject({ shown: 7000, capped: false });
  });
  it('a scan stored before the change has no such mark: 5,000 rows still read as possibly cut', () => {
    expect(info({ missingInTarget: rows(5000) }, 'missingInTarget')).toMatchObject({ shown: 5000, capped: true, total: null });
  });
  it('a cut list says its measured total', () => {
    const scan = { missingInTarget: rows(10), bucketCaps: { cap: 50000, missingInTarget: { shown: 50000, total: 120000, capped: true, cap: 50000 } } };
    expect(info(scan, 'missingInTarget')).toMatchObject({ shown: 50000, total: 120000, capped: true });
  });
  it('the run builder looks ids up in a Set, never by searching the list for each id', () => {
    expect(RC).toContain('a.ovwIds = [...(a.sel.overwrite || [])].filter(id => _chgSet.has(id));');
    expect(RC).not.toContain('.filter(id => (a.cs.changed || []).some(r => r.sourceId === id))');
  });
});

describe('the CSV reader cuts fields out of the text instead of growing them a character at a time', () => {
  const parse = new Function(`${slice(BG, 'sftkParseCsv')}; return sftkParseCsv;`)();
  // the reader as it was until 2026-11-30, kept here as the reference: the new one must answer the same
  const old = text => { const src = String(text || ''); if (!src.trim()) return []; const rows = []; let row = [], field = '', inQuotes = false;
    for (let i = 0; i < src.length; i++) { const c = src[i];
      if (inQuotes) { if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; } else field += c; continue; }
      if (c === '"') { inQuotes = true; continue; } if (c === ',') { row.push(field); field = ''; continue; } if (c === '\r') continue;
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; } field += c; }
    if (field !== '' || row.length) { row.push(field); rows.push(row); } if (!rows.length) return [];
    const header = rows.shift();
    return rows.filter(r => r.length && !(r.length === 1 && r[0] === '')).map(r => { const o = {}; header.forEach((h, i) => { o[h] = r[i] ?? ''; }); return o; }); };
  it('the cases a result file carries', () => {
    expect(parse('"sf__Id","sf__Created",Name\n"001","true","Acme, Inc."\n"002","false","He said ""hi"""\n')).toEqual([
      { sf__Id: '001', sf__Created: 'true', Name: 'Acme, Inc.' }, { sf__Id: '002', sf__Created: 'false', Name: 'He said "hi"' }]);
    expect(parse('a,b\r\n1,"two\nlines"\r\n,\r\n')).toEqual([{ a: '1', b: 'two\nlines' }, { a: '', b: '' }]);
    expect(parse('a,b\n1')).toEqual([{ a: '1', b: '' }]);
    expect(parse('   ')).toEqual([]);
  });
  it('answers exactly as the old reader did, on 3,000 texts made of the characters that matter', () => {
    const ALPHA = ['a', 'b', ',', '"', '\n', '\r', ' ', 'ש', '""', '",', ',"', '"\n'];
    let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let t = 0; t < 3000; t++) {
      let s = 'h1,h2,h3\n'; const len = rnd(40);
      for (let i = 0; i < len; i++) s += ALPHA[rnd(ALPHA.length)];
      expect(parse(s), JSON.stringify(s)).toEqual(old(s));
    }
  });
  it('no field is grown a character at a time', () => {
    expect(slice(BG, 'sftkParseCsv')).not.toContain('field += c');
  });
});

// 2026-11-30 (owner): "i think history is better. activity reminds me salesforce tab named activities" — the 🧾 window
// of everything the Toolkit did is History; Data Studio's own page of deployments is Deployment history.
describe('one word for what was done: History', () => {
  const files = ['popup.html', 'studio.html', 'popup.js', 'studio-core.js', 'sftk-feed.js', 'sftk-toolhistory.js', 'sftk-history.js', 'studio-history.js', 'studio-rollback.js', 'field-cleaner.js', 'user-copy.js', 'dependency-map.js', 'flow-permissions.js', 'sftk-merge.js', 'sftk-confirm.js'];
  it('no screen text names the window Activity', () => {
    for (const f of files) {
      const src = read(f);
      for (const bad of ['🧾 Activity', 'Undo in Activity', 'in Activity', 'Activity (top bar)', "label: 'Activity'", 'aria-label="Activity', 'title="Activity']) expect(src.includes(bad), f + ' · ' + bad).toBe(false);
    }
  });
  it('the button, the quick-nav entry and the window say History', () => {
    expect(read('popup.html')).toContain('title="History — everything the Toolkit and Data Studio did, and when"');
    expect(read('studio.html')).toContain('title="History — everything the Toolkit and Data Studio did, and when"');
    expect(read('studio-core.js')).toContain("label: 'History',         view: '__activity'");
    expect(read('sftk-feed.js')).toContain('🧾 History — everything the Toolkit and Data Studio did');
  });
  it('Data Studio\'s page of deployments is Deployment history', () => {
    expect(read('studio-history.js')).toContain("title: 'Deployment history'");
    expect(read('sftk-feed.js')).toContain("Opens Data Studio's Deployment history");
  });
  it('Salesforce\'s own Activity object keeps its name', () => {
    expect(read('sftk-mdapi.js')).toContain("? 'Activity' : o;");
  });
});

// 2026-11-30, live on two scratch orgs: the scan of 100,000 records stopped with "source query failed: Message
// exceeded maximum allowed size of 64MiB" — one object in one message. The records now travel in parts.
describe('every record of a query travels to the page in parts', () => {
  const CORE = read('studio-core.js');
  const inParts = new Function(`${slice(CORE, 'sftkQueryAllInParts')}; return sftkQueryAllInParts;`)();
  const part = (fetch) => new Function('sfFetchWithProxy', 'sfErrorMsg', 'sfQueryViaComposite', 'API_VERSION', 'SFTK_URL_MAX', 'SFTK_QUERY_PART_CHARS',
    `${slice(BG, 'sfQueryAllPart')}; return sfQueryAllPart;`)(fetch, (s, b) => 'HTTP ' + s, async () => { throw new Error('composite not expected'); }, 'v62.0', 8000, 250);
  // a fake Salesforce: 10 records, 2 a page, each page about 100 characters
  const sf = () => { const calls = []; return { calls, fetch: async (org, sid, url) => { calls.push(url.replace(org, ''));
    const m = /query\/CUR-(\d+)$/.exec(url), from = m ? Number(m[1]) : 0;
    const recs = [from, from + 1].map(i => ({ Id: 'R' + i, Name: 'record number ' + i + ' with some text' }));
    return { ok: true, status: 200, body: JSON.stringify({ totalSize: 10, records: recs, ...(from + 2 < 10 ? { nextRecordsUrl: '/services/data/v62.0/query/CUR-' + (from + 2) } : {}) }) }; } }; };
  it('the background hands back a part of about the size asked, with where to carry on', async () => {
    const S = sf(), fn = part(S.fetch);
    const a = await fn('https://o', 'S', 'SELECT Id FROM X', false, null);
    expect(a.records.length).toBe(4);            // two pages of ~160 characters pass 250
    expect(a.serverTotal).toBe(10);
    expect(a.next).toBe('/services/data/v62.0/query/CUR-4');
    const b = await fn('https://o', 'S', 'SELECT Id FROM X', false, a.next);
    expect(b.records.map(r => r.Id)).toEqual(['R4', 'R5', 'R6', 'R7']);
    expect(b.next).toBe('/services/data/v62.0/query/CUR-8');
    const c = await fn('https://o', 'S', 'SELECT Id FROM X', false, b.next);
    expect(c.records.map(r => r.Id)).toEqual(['R8', 'R9']);
    expect(c.next).toBe(null);
  });
  it('a continuation is Salesforce\'s own cursor path and nothing else', async () => {
    const fn = part(sf().fetch);
    for (const bad of ['https://evil.example/x', '/services/data/v62.0/sobjects/Account', '/services/data/v62.0/query/?q=DELETE', '//evil.example/services/data/v62.0/query/X'])
      await expect(fn('https://o', 'S', 'SELECT Id FROM X', false, bad)).rejects.toThrow('not a Salesforce query cursor');
  });
  it('the page puts the parts together into the answer SF_QUERY_ALL always gave', async () => {
    const S = sf(), fn = part(S.fetch), sent = [];
    const res = await inParts({ type: 'SF_QUERY_ALL', orgUrl: 'https://o', sid: 'S', tooling: false, query: 'SELECT Id FROM X' },
      async m => { sent.push(m.type + (m.next ? ' ' + m.next : '')); return fn(m.orgUrl, m.sid, m.query, m.tooling !== false, m.next || null); });
    expect(sent).toEqual(['SF_QUERY_ALL_PART', 'SF_QUERY_ALL_PART /services/data/v62.0/query/CUR-4', 'SF_QUERY_ALL_PART /services/data/v62.0/query/CUR-8']);
    expect(res).toEqual({ records: expect.any(Array), totalSize: 10, serverTotal: 10, done: true });
    expect(res.records.map(r => r.Id)).toEqual(['R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9']);
  });
  it('a part that fails is the answer — nothing partial is passed off as the whole', async () => {
    let n = 0;
    const res = await inParts({ type: 'SF_QUERY_ALL', query: 'q' }, async () => (++n === 1 ? { records: [{ Id: 'a' }], serverTotal: 5, next: '/services/data/v62.0/query/C-1' } : { error: 'SESSION_EXPIRED' }));
    expect(res).toEqual({ error: 'SESSION_EXPIRED' });
  });
  it('fewer records than Salesforce counted: the read is marked incomplete, as before', async () => {
    const res = await inParts({ type: 'SF_QUERY_ALL', query: 'q' }, async () => ({ records: [{ Id: 'a' }], serverTotal: 3, next: null }));
    expect(res.incomplete).toEqual({ expected: 3, got: 1 });
  });
  it('Data Studio sends every "all records" query this way, and a part is 8 MB of JSON', () => {
    expect(CORE).toContain("if (msg && msg.type === 'SF_QUERY_ALL') return sftkQueryAllInParts(msg, _sendBgOne);");
    expect(BG).toContain('const SFTK_QUERY_PART_CHARS = 8 * 1024 * 1024;');
    expect(BG).toContain("SF_QUERY_ALL_PART:           { required: ['orgUrl', 'sid', 'query'] },");
  });
});

// 2026-11-30 (owner): "Can dry run support 100k records as well?" — a choice in the dry-run dialog, per dry run.
describe('nothing of 100,000 records travels as arguments of one call', () => {
  it('the engine and the Deploy page never spread a list of results into push()', () => {
    // V8 refuses about 120,000 arguments: the result file of one Bulk job of 94,766 records ended a run of 100,000
    // with "Maximum call stack size exceeded" (live, two scratch orgs, 2026-11-30)
    expect(BG).not.toContain('results.push(...parsed)');
    expect(BG).not.toContain('out.push(...res)');
    expect(BG).not.toContain('tgtRows.push(...');
    expect(RC).not.toContain('rootFailedInserts.push(...');
    expect(RC).not.toContain('rootTargets.push(...');
  });
  it('a root object whose write got no answer says so in its History entry', () => {
    expect(RC).toContain('...(rootUnconfirmed ? { unconfirmed: rootUnconfirmed, ...(rootWriteError ? { writeError: rootWriteError } : {}) } : {}),');
  });
});

describe('a dry run of every selected record is a choice', () => {
  const P = new Function(`const SFTK_PROBE_UPD_MAX = 5000, SFTK_PROBE_ALL_MAX = 100000; ${slice(RC, 'sftkProbeEta')} ${slice(RC, 'sftkProbeScopeHtml')}; return { sftkProbeEta, sftkProbeScopeHtml };`)();
  const limits = new Function(`${slice(BG, 'sftkProbeLimits')}; return sftkProbeLimits;`)();
  it('the time is said from what was measured: reading every selected record, then checking', () => {
    expect(P.sftkProbeEta(5000, 50000)).toBe('about 1 minute');      // measured: 70 seconds
    expect(P.sftkProbeEta(50000, 50000)).toBe('about 4 minutes');    // measured: 239 seconds
    expect(P.sftkProbeEta(5000, 6000)).toBe('about 25 seconds');
    expect(P.sftkProbeEta(200)).toBe('about 5 seconds');
  });
  it('no choice is shown while every object has 5,000 or fewer selected', () => {
    expect(P.sftkProbeScopeHtml(5000)).toBe('');
    expect(P.sftkProbeScopeHtml(0)).toBe('');
  });
  it('above that: two choices, the fast one ticked, each with its time and what it leaves out', () => {
    const h = P.sftkProbeScopeHtml(50000);
    expect(h).toContain('50,000 records of one object are selected');
    expect(h).toContain('value="sample" checked');
    expect(h).toContain('The first 5,000 of each object</strong> — about 1 minute. The rest is counted as not checked.');
    expect(h).toContain('Every selected record</strong> — about 4 minutes for 50,000 records of an object with no automation.');
    expect(h).toContain('an org with automation takes longer; ⏹ Stop ends it and keeps what was checked.');
    expect(P.sftkProbeScopeHtml(120000)).toContain('Every selected record, up to 100,000 of each object</strong>');
    expect(P.sftkProbeEta(100000, 100000)).toBe('about 8 minutes');   // measured: 489 seconds
  });
  it('the engine sends 500 rolled-back transactions of 200 when asked, 25 otherwise', () => {
    expect(limits().maxWindows).toBe(25);
    expect(limits(true).maxWindows).toBe(500);
    expect(limits(true).sample).toBe(200);
    expect(BG).toContain('const PL = PROBE ? sftkProbeLimits(profile.probeAll === true) : null;');
  });
  it('the choice is read from the dialog, sent with the dry run, and starts from the fast one each time', () => {
    expect(RC).toContain("if (t && t.name === 'sftkProbeScope' && t.checked) _recProbeAll = t.value === 'all';");
    expect(RC).toContain('if (PROBE) { pushProfile.probe = true; if (_recProbeAll) pushProfile.probeAll = true; }');
    expect(RC).toContain('_recProbeAll = false;   // each dry run starts from the fast choice');
    expect(RC).toContain('const all = payloads.slice(0, sftkProbeUpdMax());');
  });
});
