// 2026-12-02 — a blended name of its own for every person (owner: "every name should give a new unique name. if
// its duplicated ofc it will be also dupe in the target"; on names that move with what else a run carries:
// "do it also" — the table of names is kept between runs).
// Measured before: 64 x 64 names, 100,000 different people shared 4,096 full names, up to 44 on one.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LIB = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue', 'sftkPiiPatternFormat', 'sftkPiiNameLists',
  'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiPersona', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue',
  'sftkPiiPersonaSeed', 'sftkPiiDomainSeed', 'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits',
  'sftkPiiDateShift', 'sftkPiiFindSpans', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText'];
const pii = extractFunctions('sftk-pii.js', LIB);
const eng = extractFunctions('background.js', [...LIB, 'sftkPiiMaskRows']);
const SALT = 'a3f1c9d200aa11bb22cc33dd44ee55ff';
const D = (type, length, extra) => ({ type, length, createable: true, ...extra });
const P = pattern => ({ strategy: 'pattern', pattern });
const CONTACT = { FirstName: { desc: D('string', 40), rule: P('first-name') }, LastName: { desc: D('string', 80), rule: P('last-name') },
  Email: { desc: D('email', 80), rule: P('email-person') },
  Salutation: { desc: D('picklist', 40, { picklistValues: ['Mr.', 'Ms.', 'Mrs.', 'Dr.'].map(value => ({ value, active: true })) }), rule: P('picklist-pick') } };
const people = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ FirstName: 'First' + ((from + i) % 900), LastName: 'Last' + (from + i), Email: `p${from + i}@x.example`, Salutation: 'Dr.' }));
const full = row => row.FirstName.value + ' ' + row.LastName.value;

describe('both copies of the library agree, letter for letter', () => {
  const slice = (file, name) => { const s = read(file); const m = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(s); return s.slice(m.index, s.indexOf('\n}', m.index) + 2); };
  it('the lists, the slot reader, the claim, the register and the persona', () => {
    for (const n of ['sftkPiiNameLists', 'sftkPiiNameListsHe', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue', 'sftkPiiPersona', 'sftkPiiPatternFormatV2', 'sftkPiiMaskValue']) {
      expect(slice('background.js', n), n).toBe(slice('sftk-pii.js', n));
    }
  });
});

describe('the lists', () => {
  const L = pii.sftkPiiNameLists(), H = pii.sftkPiiNameListsHe();
  it('are long enough for a run of 100,000 different people, and for 100,000 companies with a second word', () => {
    expect(L.first.length * L.last.length).toBeGreaterThan(400000);
    expect(H.first.length * H.last.length).toBeGreaterThan(40000);
    expect(L.company.length * L.suffix.length * L.company.length).toBeGreaterThan(200000);
  });
  it('hold no name twice, a kind (m / f / u) for every first name, and no dash in a last name (the dash joins two)', () => {
    for (const [arr, name] of [[L.first, 'first'], [L.last, 'last'], [L.company, 'company'], [H.first, 'he first'], [H.last, 'he last']]) {
      expect(new Set(arr.map(x => x.toLowerCase())).size, name).toBe(arr.length);
    }
    expect(L.firstG.length).toBe(L.first.length);
    expect(H.firstG.length).toBe(H.first.length);
    expect(/^[mfu]+$/.test(L.firstG + H.firstG)).toBe(true);
    expect([...L.last, ...H.last].some(x => x.includes('-'))).toBe(false);
  });
  it('are built once', () => { expect(pii.sftkPiiNameLists()).toBe(pii.sftkPiiNameLists()); });
});

describe('a name of its own for every person of a run', () => {
  it('12,000 different people: 12,000 different full names and 12,000 different e-mail addresses', async () => {
    const reg = {};
    const r = await eng.sftkPiiMaskRows(people(12000), 'Contact', CONTACT, SALT, new Map(), reg);
    expect(new Set(r.rows.map(full)).size).toBe(12000);
    expect(new Set(r.rows.map(x => x.Email.value)).size).toBe(12000);
    expect(reg.lat.own.size).toBe(12000);
    expect(reg.lat.moved).toBeGreaterThan(0);          // some picks were held by somebody else — they moved on
    expect(reg.lat.full).toBe(0);
  }, 60000);
  it('the same person twice in the source is the same person twice in the target', async () => {
    const recs = [...people(50), { ...people(1, 7)[0], Email: 'other@x.example' }];
    const r = await eng.sftkPiiMaskRows(recs, 'Contact', CONTACT, SALT, new Map(), {});
    expect(full(r.rows[50])).toBe(full(r.rows[7]));
    expect(new Set(r.rows.map(full)).size).toBe(50);
  });
  it('a person who moved to the next free name keeps a title that agrees with it', async () => {
    const r = await eng.sftkPiiMaskRows(people(6000), 'Contact', CONTACT, SALT, new Map(), {});
    const L = pii.sftkPiiNameLists();
    for (const row of r.rows) {
      const g = L.firstG[L.first.indexOf(row.FirstName.value)];
      if (g === 'm') expect(row.Salutation.value).toBe('Mr.');
      if (g === 'f') expect(['Ms.', 'Mrs.']).toContain(row.Salutation.value);
    }
  }, 60000);
  it('without a register (a preview) the plain pick is given — the run gives the same to everyone who did not have to move', async () => {
    const hex = await pii.sftkPiiHashHex('persona|A|B', SALT);
    const plain = pii.sftkPiiPersona(hex, false);
    const held = pii.sftkPiiPersona(hex, false, {});
    expect([held.first, held.last]).toEqual([plain.first, plain.last]);
  });
  it('the new name is never the old one: a slot that reads as the source name is passed over', async () => {
    const hex = await pii.sftkPiiHashHex('persona|x', SALT);
    const plain = pii.sftkPiiPersona(hex, false);
    for (const avoid of [{ first: plain.first.toUpperCase() }, { last: plain.last }, { full: plain.first + ' ' + plain.last }]) {
      const p = pii.sftkPiiPersona(hex, false, {}, avoid);
      expect(p.first + ' ' + p.last).not.toBe(plain.first + ' ' + plain.last);
    }
  });
  it('Hebrew stays Hebrew, every person their own name, and their e-mail addresses differ', async () => {
    const recs = Array.from({ length: 5000 }, (_, i) => ({ FirstName: 'ישראל', LastName: 'ישראלי' + i, Email: `h${i}@x.example` }));
    const rules = { FirstName: CONTACT.FirstName, LastName: CONTACT.LastName, Email: CONTACT.Email };
    const r = await eng.sftkPiiMaskRows(recs, 'Contact', rules, SALT, new Map(), {});
    expect(r.rows.every(x => /[א-ת]/.test(x.FirstName.value))).toBe(true);
    expect(new Set(r.rows.map(full)).size).toBe(5000);
    expect(new Set(r.rows.map(x => x.Email.value)).size).toBe(5000);
    expect(r.rows.every(x => /^[a-z0-9.]+@[a-z0-9.]+$/.test(x.Email.value))).toBe(true);
  }, 60000);
});

describe('when the plain names run out, the last name is doubled — never a shared name', () => {
  it('a slot above the plain ones reads with two last names, a different second one', () => {
    const L = pii.sftkPiiNameLists(), M = L.first.length * L.last.length;
    const a = pii.sftkPiiNameAt(5, false), b = pii.sftkPiiNameAt(M + 5, false);
    expect(a.last.includes('-')).toBe(false);
    expect(b.first).toBe(a.first);
    expect(b.last.startsWith(a.last + '-')).toBe(true);
    expect(b.last.split('-')[1]).not.toBe(a.last);
  });
  it('a small space, more people than plain slots: everyone still holds a slot of their own, and finds it again', async () => {
    const reg = {}, M = 40, X = 5, got = [];
    for (let i = 0; i < 150; i++) got.push(pii.sftkPiiClaim(reg, 's', await pii.sftkPiiHashHex('k' + i, SALT), i % M, M, X, 3));
    expect(new Set(got).size).toBe(150);
    expect(got.filter(t => t < M).length).toBe(30);                 // three quarters of the plain slots, then the widened space
    expect(Math.max(...got)).toBeLessThan(M * X);
    for (let i = 0; i < 150; i++) expect(pii.sftkPiiClaim(reg, 's', await pii.sftkPiiHashHex('k' + i, SALT), i % M, M, X, 3)).toBe(got[i]);
    expect(reg.s.full).toBe(0);
  });
  it('a space with nothing left says so (the caller reports it) and gives the plain pick', async () => {
    const reg = {};
    for (let i = 0; i < 30; i++) pii.sftkPiiClaim(reg, 's', await pii.sftkPiiHashHex('k' + i, SALT), i, 4, 2, 1);
    expect(reg.s.full).toBeGreaterThan(0);
  });
});

describe('a company name of its own for every company', () => {
  it('3,000 companies: 3,000 names, the later ones with a second word; the same company keeps its name', async () => {
    const rules = { Name: { desc: D('string', 255), rule: P('company') } };
    const recs = Array.from({ length: 3000 }, (_, i) => ({ Id: 'x' + i, Company__c: 'Acme ' + i }));
    const r = await eng.sftkPiiMaskRows(recs.map(x => ({ Name: x.Company__c })), 'Account', rules, SALT, new Map(), {});
    const names = r.rows.map(x => x.Name.value);
    expect(new Set(names).size).toBe(3000);
    expect(names.some(n => n.split(' ').length >= 3)).toBe(true);
    const again = await eng.sftkPiiMaskRows([{ Name: 'Acme 5' }, { Name: 'Acme 5' }], 'Account', rules, SALT, new Map(), {});
    expect(again.rows[0].Name.value).toBe(again.rows[1].Name.value);
  }, 60000);
});

describe('the table of names is kept between runs', () => {
  it('a later, smaller run gives every person the name the first run gave — without the table some differ', async () => {
    const reg = {};
    const all = people(12000);
    const first = await eng.sftkPiiMaskRows(all, 'Contact', CONTACT, SALT, new Map(), reg);
    const kept = JSON.parse(JSON.stringify(pii.sftkPiiRegPack(reg)));        // through storage: plain data
    const idx = Array.from({ length: 12000 }, (_, i) => i).filter(i => i % 3 === 0);
    const later = await eng.sftkPiiMaskRows(idx.map(i => all[i]), 'Contact', CONTACT, SALT, new Map(), pii.sftkPiiRegUnpack(kept));
    expect(later.rows.map(full)).toEqual(idx.map(i => full(first.rows[i])));
    const bare = await eng.sftkPiiMaskRows(idx.map(i => all[i]), 'Contact', CONTACT, SALT, new Map(), {});
    expect(bare.rows.map(full)).not.toEqual(idx.map(i => full(first.rows[i])));
  }, 90000);
  it('holds slots and part of a salted hash — never a source value', async () => {
    const reg = {};
    await eng.sftkPiiMaskRows([{ FirstName: 'Zebulon', LastName: 'Quartermaine', Email: 'zq@secret.example' }], 'Contact', CONTACT, SALT, new Map(), reg);
    const text = JSON.stringify(pii.sftkPiiRegPack(reg));
    expect(/Zebulon|Quartermaine|secret/i.test(text)).toBe(false);
    expect(Object.keys(JSON.parse(text).spaces.lat).sort()).toEqual(['M', 'n0', 'own', 'step']);
  });
  it('a table kept for lists of another size is not read as names (its slots would mean other people)', async () => {
    const reg = pii.sftkPiiRegUnpack({ v: 1, spaces: { lat: { M: 4096, step: 65, n0: 1, own: [7, 123] } } });
    await eng.sftkPiiMaskRows(people(3), 'Contact', CONTACT, SALT, new Map(), reg);
    expect(reg.lat.M).toBeGreaterThan(400000);
    expect(reg.lat.own.size).toBe(3);
  });
  it('broken data unpacks to nothing', () => {
    for (const bad of [null, 5, {}, { v: 2, spaces: { lat: {} } }, { v: 1, spaces: { lat: { M: 9, step: 1, own: [1] } } }]) expect(Object.keys(pii.sftkPiiRegUnpack(bad))).toEqual([]);
  });
  it('the run reads the table before the first record, hands it to every object, and keeps it after — a dry run reads it and never writes it', () => {
    const src = read('background.js');
    expect(src).toContain("piiNamesKey = 'sftk_pii_names_' + (await sftkPiiHashHex('names-table', piiSalt)).slice(0, 12) + '_' + sftkOrgKey(tgtOrgUrl);");
    expect(src).toContain('sftkPiiMaskRows(recs, objType, piiRules, piiSalt, piiCache, piiReg, piiPlain)');   // + the records marked as not blended (2026-12-11)
    expect(src).toContain('if (!PROBE && piiNamesKey && (held || vHeld)) {');
    expect(src).toContain('await chrome.storage.local.set({ [piiNamesKey]: sftkPiiRegPack(piiReg) });');
  });
  it('every note the run writes about names says what to do', () => {
    const src = read('background.js');
    for (const tail of ['Run again once the browser storage answers; the values written are blended either way', 'Split the run by object, or use the treatment', 'Free browser storage and run again']) expect(src).toContain(tail);
  });
});
