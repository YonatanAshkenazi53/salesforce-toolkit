// 2026-12-02 — owner, on the measured repeats of the other blending treatments (of 100,000 different source values
// 112 Israeli IDs, 186 mobiles, 212 landlines, 988 seven-digit numbers ended on a blended value another one held;
// a street had 47,760 addresses for all of them): "thats the biggest issue with the pii thing. we repeat anything".
// A run now keeps a register of values as it does of names: a value held by a different source value is passed over.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LIB = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue', 'sftkPiiPatternFormat', 'sftkPiiNameLists',
  'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiPersona', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue',
  'sftkPiiPersonaSeed', 'sftkPiiDomainSeed', 'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits',
  'sftkPiiDateShift', 'sftkPiiFindSpans', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText', 'sftkPiiIlIdValid', 'sftkPiiLuhn'];
const pii = extractFunctions('sftk-pii.js', LIB);
const eng = extractFunctions('background.js', [...LIB, 'sftkPiiMaskRows']);
const SALT = 'a3f1c9d200aa11bb22cc33dd44ee55ff';
const D = (type, length, extra) => ({ type, length, createable: true, ...extra });
const P = pattern => ({ strategy: 'pattern', pattern });
const pad = (n, w) => String(n).padStart(w, '0');
const N = 30000;
const RULES = {
  Id_Number__c: { desc: D('string', 9), rule: P('il-id') },
  MobilePhone: { desc: D('phone', 40), rule: P('il-mobile') },
  Code__c: { desc: D('string', 5), rule: P('digits') },          // 100,000 possible values for 30,000 rows
  MailingStreet: { desc: D('textarea', 255), rule: P('street') },
  Short__c: { desc: D('string', 4), rule: { strategy: 'hash' } },  // a code of four characters: about 280,000 of them (the first character of a pseudonym takes few values)
};
const rows = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ Id_Number__c: pad(10000000 + (from + i) * 7, 9), MobilePhone: '052-' + pad(1000000 + (from + i) * 13, 7),
  Code__c: pad(from + i, 5), MailingStreet: (from + i) + ' Source St', Short__c: 'v' + (from + i) }));
const col = (r, f) => r.rows.map(x => x[f].value);

describe('both copies of the library agree, letter for letter', () => {
  const slice = (file, name) => { const s = read(file); const m = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(s); return s.slice(m.index, s.indexOf('\n}', m.index) + 2); };
  it('the value register and what uses it', () => {
    for (const n of ['sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiMaskValue', 'sftkPiiPatternFormatV2']) {
      expect(slice('background.js', n), n).toBe(slice('sftk-pii.js', n));
    }
  });
});

describe('a value of its own for every different source value of a run', () => {
  it('30,000 rows: no two different IDs, mobiles, codes, streets or short codes end on one value', async () => {
    const reg = {};
    const r = await eng.sftkPiiMaskRows(rows(N), 'Contact', RULES, SALT, new Map(), reg);
    for (const f of Object.keys(RULES)) expect(new Set(col(r, f)).size, f).toBe(N);
    expect(reg['v:digits'].moved).toBeGreaterThan(0);     // 30,000 in 100,000: some first picks were held
    expect(reg['v:street'].moved).toBeGreaterThan(0);
    expect(reg['h:string'].moved).toBeGreaterThan(0);
    for (const k of Object.keys(reg)) expect(reg[k].full, k).toBe(0);
    // without the register the same rows do repeat — the thing this answers
    const plain = await eng.sftkPiiMaskRows(rows(N), 'Contact', RULES, SALT, new Map(), null);
    expect(new Set(col(plain, 'Code__c')).size).toBeLessThan(N);
    expect(new Set(col(plain, 'MailingStreet')).size).toBeLessThan(N);
  }, 60000);
  it('a value that moved still has its shape: a valid Israeli ID, a mobile, digits of the same length', async () => {
    const reg = {};
    const r = await eng.sftkPiiMaskRows(rows(N), 'Contact', RULES, SALT, new Map(), reg);
    expect(col(r, 'Id_Number__c').every(v => pii.sftkPiiIlIdValid(v))).toBe(true);
    expect(col(r, 'MobilePhone').every(v => /^05\d-\d{7}$/.test(v))).toBe(true);
    expect(col(r, 'Code__c').every(v => /^\d{5}$/.test(v))).toBe(true);
    expect(col(r, 'Short__c').every(v => String(v).length <= 4)).toBe(true);
  }, 60000);
  it('the same source value twice is the same blended value twice, and never the source value itself', async () => {
    const two = [...rows(2000), ...rows(2000)];
    const r = await eng.sftkPiiMaskRows(two, 'Contact', RULES, SALT, new Map(), {});
    for (const f of Object.keys(RULES)) {
      const c = col(r, f);
      expect(c.slice(0, 2000), f).toEqual(c.slice(2000));
      expect(c.some((v, i) => String(v) === String(two[i][f])), f).toBe(false);
    }
  });
  it('a field too short for this many values: the rest share, and the register counts them', async () => {
    const tiny = { Code__c: { desc: D('string', 2), rule: P('digits') } };
    const reg = {};
    const r = await eng.sftkPiiMaskRows(Array.from({ length: 300 }, (_, i) => ({ Code__c: pad(i % 100, 2) + (i >= 100 ? '' : '') + (i >= 100 ? String.fromCharCode(97 + (i % 26)) + i : '') })).map(x => ({ Code__c: x.Code__c })), 'X__c', tiny, SALT, new Map(), reg);
    expect(r.rows.length).toBe(300);
    expect(Object.values(reg).reduce((a, s) => a + s.full, 0)).toBeGreaterThan(0);
  });
  it('a city, a postal code, a date, a picklist value and a first name alone keep no register: they repeat in real data', () => {
    for (const p of ['city', 'postal', 'postal-area', 'date-shift', 'picklist-pick', 'first-name', 'last-name', 'scrub']) expect(pii.sftkPiiOwnValuePattern(p), p).toBe(false);
    for (const p of ['il-id', 'il-mobile', 'il-phone', 'email', 'us-ssn', 'credit-card', 'digits', 'phone-keep', 'card-last4', 'iban', 'street']) expect(pii.sftkPiiOwnValuePattern(p), p).toBe(true);
  });
  it('a preview (no register) is the plain value, as before', async () => {
    const a = await pii.sftkPiiMaskValue('039128053', D('string', 9), SALT, P('il-id'), null);
    const b = await pii.sftkPiiMaskValue('039128053', D('string', 9), SALT, P('il-id'), { reg: {} });
    expect(a.value).toBe(b.value);
  });
});

describe('the values are kept between runs with the names', () => {
  it('a later, smaller run gives every value what the first run gave', async () => {
    const reg1 = {};
    const first = await eng.sftkPiiMaskRows(rows(N), 'Contact', RULES, SALT, new Map(), reg1);
    const kept = JSON.parse(JSON.stringify(pii.sftkPiiRegPack(reg1)));
    const part = rows(N).filter((_, i) => i % 40 === 7);
    const again = await eng.sftkPiiMaskRows(part, 'Contact', RULES, SALT, new Map(), pii.sftkPiiRegUnpack(kept));
    const want = first.rows.filter((_, i) => i % 40 === 7);
    for (const f of Object.keys(RULES)) expect(col(again, f), f).toEqual(want.map(x => x[f].value));
    // without what was kept, a value that had moved comes out as its first pick
    const bare = await eng.sftkPiiMaskRows(part, 'Contact', RULES, SALT, new Map(), {});
    expect(col(bare, 'Code__c')).not.toEqual(want.map(x => x.Code__c.value));
  }, 60000);
  it('a new value in a later run does not take a value an earlier run gave away', async () => {
    const reg1 = {};
    const first = await eng.sftkPiiMaskRows(rows(N), 'Contact', RULES, SALT, new Map(), reg1);
    const reg2 = pii.sftkPiiRegUnpack(JSON.parse(JSON.stringify(pii.sftkPiiRegPack(reg1))));
    const later = await eng.sftkPiiMaskRows(rows(5000, N), 'Contact', RULES, SALT, new Map(), reg2);
    const held = new Set(col(first, 'Code__c'));
    expect(col(later, 'Code__c').some(v => held.has(v))).toBe(false);
  }, 60000);
  it('what is kept holds blended values and part of a salted hash — never a source value', async () => {
    const reg = {};
    await eng.sftkPiiMaskRows(rows(50), 'Contact', RULES, SALT, new Map(), reg);
    const text = JSON.stringify(pii.sftkPiiRegPack(reg));
    for (const r of rows(50)) for (const f of ['Id_Number__c', 'MobilePhone', 'MailingStreet']) expect(text.includes(r[f]), r[f]).toBe(false);
  });
  it('a table kept by the build before this one is still read: names stay', () => {
    const reg = pii.sftkPiiRegUnpack({ v: 1, spaces: { lat: { M: 421360, step: 917, n0: 1, own: [7, 123] } } });
    expect(reg.lat.own.get(7)).toBe(123);
    expect(Object.keys(reg)).toEqual(['lat']);
  });
  it('the run says how many values hold their own, how many moved, and what to do when a field is too short', () => {
    const src = read('background.js');
    expect(src).toContain("hold a blended value of their own in this target");
    expect(src).toContain("the field is too short to hold this many different values (a field of 3 digits holds 1,000). Where the target field must be unique, lengthen the field or leave it out of blending");
    expect(src).toContain('if (!PROBE && piiNamesKey && (held || vHeld)) {');
  });
});

describe('a postal code is never the code it replaces', () => {
  // measured 2026-12-02: 2 of 100,000 five-digit codes came out as themselves (every digit can land on itself)
  it('20,000 codes in the same shape: none comes out unchanged, and the shape stays', async () => {
    let same = 0, shape = 0;
    for (let i = 0; i < 20000; i++) {
      const src = String(10000 + i * 4).padStart(5, '0');
      const out = (await pii.sftkPiiMaskValue(src, { type: 'string', length: 20 }, SALT, { strategy: 'pattern', pattern: 'postal' }, null)).value;
      if (out === src) same++;
      if (!/^\d{5}$/.test(out)) shape++;
    }
    expect([same, shape]).toEqual([0, 0]);
  }, 60000);
  it('the code says so in both copies', () => {
    for (const f of ['sftk-pii.js', 'background.js']) expect((read(f).match(/the code must never be the one it replaces/g) || []).length, f).toBe(2);
  });
});
