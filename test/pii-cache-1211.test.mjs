// 2026-12-11 - "will it support our huge 100k runs?" (owner 2026-12-01). Measured then: at 100,000 Contacts the
// run-long cache of sftkPiiMaskRows held 320,234 entries (+194 MB), most of them a name or an e-mail bound to its own
// record. The cache was narrowed the same day (a value bound to its record and a free text are not kept; at most
// 50,000 entries). This file PROVES that narrowing changes nothing that is written, and measures it:
//   - the same generated set through (a) the cache as it was (everything kept, no limit), (b) the cache as it is,
//     (c) no cache at all: the same blended values, the same table of names, the same uniqueness;
//   - PII_N=100000 npx vitest run test/pii-cache-1211.test.mjs   prints time, heap and cache entries of (a) and (b).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const BG = readFileSync(new URL('../background.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LIB = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue',
  'sftkPiiPatternList', 'sftkPiiIlIdValid', 'sftkPiiLuhn', 'sftkPiiDetectPattern', 'sftkPiiPatternFormat', 'sftkPiiNameLists',
  'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiPersona', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue', 'sftkPiiPersonaSeed', 'sftkPiiDomainSeed',
  'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits', 'sftkPiiDateShift',
  'sftkPiiFindSpans', 'sftkPiiPatternListV2', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText', 'sftkPiiMaskRows'];
const slice = name => { const m = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(BG); if (!m) throw new Error(name + ' not found'); return BG.slice(m.index, BG.indexOf('\n}', m.index) + 2); };
const build = patch => new Function(LIB.map(n => (n === 'sftkPiiMaskRows' && patch ? patch(slice(n)) : slice(n))).join('\n') + '\nreturn { sftkPiiMaskRows, sftkPiiRegPack };')();
const once = (s, a, b) => { expect(s.split(a).length - 1, a).toBe(1); return s.replace(a, () => b); };
// the cache as it was before 2026-12-01: every result kept under its key, nothing ever leaves
const asItWas = src => once(once(src,
  "const useCache = !!cache && !(fctx && fctx === ctx) && !(rl && rl.strategy === 'pattern' && rl.pattern === 'scrub');", 'const useCache = !!cache;'),
  'if (cache.size >= SFTK_PII_CACHE_MAX) cache.delete(cache.keys().next().value);', '');
const now = build(null), was = build(asItWas);

const SALT = 'a3f1c9d200aa11bb22cc33dd44ee55ff';
const D = (type, length, extra) => ({ type, length, createable: true, ...extra });
const P = pattern => ({ strategy: 'pattern', pattern });
// nine blended fields, free text among them - the shape the 2026-12-01 measurement used
const RULES = { FirstName: { desc: D('string', 40), rule: P('first-name') }, LastName: { desc: D('string', 80), rule: P('last-name') },
  Email: { desc: D('email', 80), rule: P('email-person') }, Phone: { desc: D('phone', 40), rule: P('phone-keep') }, MobilePhone: { desc: D('phone', 40), rule: P('phone-keep') },
  MailingStreet: { desc: D('textarea', 255), rule: P('street') }, MailingCity: { desc: D('string', 40), rule: P('city') }, MailingPostalCode: { desc: D('string', 20), rule: P('postal') },
  Description: { desc: D('textarea', 32000), rule: P('scrub') } };
const gen = n => Array.from({ length: n }, (_, i) => {
  const f = 'First' + (i % 977), l = 'Last' + i;
  return { Id: '003' + String(i).padStart(15, '0'), FirstName: f, LastName: l, Name: f + ' ' + l, Email: `u${i}@corp${i % 400}.example`, Phone: '03-' + String(5000000 + (i % 3000)), MobilePhone: '050-' + String(1000000 + i),
    MailingStreet: `${1 + (i % 90)} Herzl St`, MailingCity: 'City' + (i % 60), MailingPostalCode: String(10000 + (i % 800)), Description: `call ${'050-' + String(1000000 + i)} or mail u${i}@corp${i % 400}.example`, AccountId: '001' + String(i % 2000).padStart(15, '0') };
});
// one run = the records in pages of 2,000, one cache and one table of names for all of them (as executeProfileTransfer does)
const runAll = async (eng, recs, cache) => {
  const reg = {}, rows = [];
  for (let i = 0; i < recs.length; i += 2000) for (const r of (await eng.sftkPiiMaskRows(recs.slice(i, i + 2000), 'Contact', RULES, SALT, cache, reg)).rows) rows.push(r);
  return { rows, reg: JSON.stringify(eng.sftkPiiRegPack(reg)) };
};
const flat = rows => rows.map(r => Object.keys(RULES).map(f => r[f].value + '\u0001' + r[f].action).join('\u0002'));
const distinct = (rows, f) => new Set(rows.map(r => r[f].value)).size;

describe('narrowing the cache changes nothing that is written', () => {
  it('the same set through the cache as it was, the cache as it is and no cache: the same values, names and uniqueness', async () => {
    const recs = gen(6000);
    const cWas = new Map(), cNow = new Map();
    const a = await runAll(was, recs, cWas), b = await runAll(now, recs, cNow), c = await runAll(now, recs, null);
    expect(flat(b.rows)).toEqual(flat(a.rows));
    expect(flat(c.rows)).toEqual(flat(a.rows));
    expect(b.reg).toBe(a.reg);                 // the table of names a run keeps is the same too
    expect(c.reg).toBe(a.reg);
    for (const f of ['Email', 'MobilePhone']) { expect(distinct(b.rows, f)).toBe(6000); expect(distinct(a.rows, f)).toBe(6000); }   // 6,000 different people and numbers stay 6,000
    for (const f of Object.keys(RULES)) expect(distinct(b.rows, f), f).toBe(distinct(a.rows, f));
    // what the cache holds now: only keys a later record can ask for again
    expect(cWas.size).toBeGreaterThan(6000 * 4);     // was: name, name, e-mail and text of every record, and more
    const kinds = new Set([...cNow.keys()].map(k => k.split('|')[1]));
    expect([...kinds].sort()).toEqual(['Contact.MailingCity', 'Contact.MailingPostalCode', 'Contact.MailingStreet', 'Contact.MobilePhone', 'Contact.Phone']);
    expect(cNow.size).toBe(6000 + 3000 + 90 + 60 + 800);   // one per different mobile, phone, street, city, postal code
  }, 120000);
  it('the same salt gives the same blended values on a second run that starts from the kept table', async () => {
    const recs = gen(1500);
    const reg1 = {}, r1 = await now.sftkPiiMaskRows(recs, 'Contact', RULES, SALT, new Map(), reg1);
    const reg2 = {}, kept = JSON.parse(JSON.stringify(now.sftkPiiRegPack(reg1)));
    const eng2 = new Function(LIB.map(slice).join('\n') + '\nreturn { sftkPiiMaskRows, sftkPiiRegUnpack };')();
    eng2.sftkPiiRegUnpack(kept, reg2);
    const r2 = await eng2.sftkPiiMaskRows(recs.slice().reverse(), 'Contact', RULES, SALT, new Map(), reg2);
    expect(flat(r2.rows.slice().reverse())).toEqual(flat(r1.rows));
  }, 60000);
  it('the limit holds whatever the set', async () => {
    expect(slice('sftkPiiMaskRows')).toContain('const SFTK_PII_CACHE_MAX = 50000;');
  });
});

// The measurement. Off by default (it takes a while): PII_N=100000 npx vitest run test/pii-cache-1211.test.mjs
const N = Number(process.env.PII_N || 0);
describe.skipIf(!N)(`measured at ${N.toLocaleString('en-US')} Contacts, nine blended fields`, () => {
  // a collection before each reading, so the heap figure is what the run still HOLDS (its cache and its table of
  // names), not what it left behind; vitest's workers start without --expose-gc, so the flag is set here
  let gc = globalThis.gc;
  const measure = async (eng, label) => {
    if (!gc) { try { (await import('node:v8')).setFlagsFromString('--expose-gc'); gc = (await import('node:vm')).runInNewContext('gc'); } catch (_) { gc = null; } }
    const recs = gen(N);
    if (gc) gc();
    const h0 = process.memoryUsage().heapUsed, t0 = performance.now();
    const cache = new Map(), reg = {};
    let values = 0; const emails = new Set();
    for (let i = 0; i < recs.length; i += 2000) {
      const out = await eng.sftkPiiMaskRows(recs.slice(i, i + 2000), 'Contact', RULES, SALT, cache, reg);
      values += out.counts.hashed + out.counts.nulled + out.counts.fixed;
      for (const r of out.rows) emails.add(r.Email.value);   // the rows themselves go to the write and are let go, as in a run
    }
    const ms = performance.now() - t0;
    const nEmails = emails.size; emails.clear();
    if (gc) gc();
    const heap = (process.memoryUsage().heapUsed - h0) / 1048576;
    console.log(`[pii-cache] ${label}: ${(ms / 1000).toFixed(1)} s, ${(ms / N).toFixed(3)} ms a record, ${values.toLocaleString('en-US')} values blended, cache ${cache.size.toLocaleString('en-US')} entries, heap ${heap >= 0 ? '+' : ''}${heap.toFixed(0)} MB${gc ? ' held after a collection' : ' (no collection could be forced: heap is approximate)'}, ${nEmails.toLocaleString('en-US')} different e-mails`);
    return { size: cache.size, emails: nEmails, keep: [recs.length, Object.keys(reg).length] };
  };
  it('the cache as it was, then the cache as it is', async () => {
    const a = await measure(was, 'cache as it was'), b = await measure(now, 'cache as it is ');
    expect(b.size).toBeLessThanOrEqual(50000);
    expect(a.size).toBeGreaterThan(b.size);
    expect(b.emails).toBe(a.emails);
  }, 900000);
});
