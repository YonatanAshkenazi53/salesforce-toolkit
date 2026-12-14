// 2026-12-11 - Org Seeder and the same person on two objects (owner 2026-12-02: "we need to think about the bigger
// picture"). The row said a person who is a Contact and a Lead "holds two seeds". Read in the code and proven here:
// the seed of a blended name is the record's own name parts (sftkPiiPersonaSeed: FirstName | LastName | Name), the
// object is not in it, and the table of names is one per salt and target org. So under ONE salt the same person gets
// the SAME blended first and last name as a Contact and as a Lead, in one run or in two (each Seeder object is its own
// run; the kept table carries the name over). What differs is pinned below, as it stands today:
//   - the e-mail's domain follows the Contact's Account and the Lead's Company, so the address differs after the @;
//   - an object that holds the person in ONE field (a custom object's Name, "Dana Levi") has another seed, so another
//     name. Making these agree would change values earlier runs already wrote, so it is not built.
// 2026-12-14: a Contact and a Lead that hold the SAME e-mail address are now one person and the second takes the
// first's e-mail domain too (test/person-link-1214); the first pin below now reads two different addresses.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const BG = readFileSync(new URL('../background.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LIB = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue',
  'sftkPiiPatternList', 'sftkPiiIlIdValid', 'sftkPiiLuhn', 'sftkPiiDetectPattern', 'sftkPiiPatternFormat', 'sftkPiiNameLists',
  'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiPersona', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue', 'sftkPiiPersonaSeed', 'sftkPiiDomainSeed',
  'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits', 'sftkPiiDateShift',
  'sftkPiiFindSpans', 'sftkPiiPatternListV2', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText', 'sftkPiiMaskRows'];
const slice = name => { const m = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(BG); if (!m) throw new Error(name + ' not found'); return BG.slice(m.index, BG.indexOf('\n}', m.index) + 2); };
const eng = new Function(LIB.map(slice).join('\n') + '\nreturn { sftkPiiMaskRows, sftkPiiRegPack, sftkPiiRegUnpack, sftkPiiPersonaSeed };')();

const SALT = '5eed5eed5eed5eed5eed5eed5eed5eed';
const D = (type, length) => ({ type, length, createable: true });
const P = pattern => ({ strategy: 'pattern', pattern });
const PERSON = { FirstName: { desc: D('string', 40), rule: P('first-name') }, LastName: { desc: D('string', 80), rule: P('last-name') }, Email: { desc: D('email', 80), rule: P('email-person') } };
const contact = (i, first, last, extra) => ({ Id: '003' + String(i).padStart(15, '0'), FirstName: first, LastName: last, Name: first + ' ' + last, Email: `${first}.${last}@real.example`.toLowerCase(), ...(extra || {}) });
const lead = (i, first, last, extra) => ({ Id: '00Q' + String(i).padStart(15, '0'), FirstName: first, LastName: last, Name: first + ' ' + last, Email: `${first}.${last}@real.example`.toLowerCase(), ...(extra || {}) });
const blend = async (recs, obj, reg, rules) => (await eng.sftkPiiMaskRows(recs, obj, rules || PERSON, SALT, new Map(), reg)).rows;
const name = row => row.FirstName.value + ' ' + row.LastName.value;
// the crowd of a run: other people, so the table of names is not empty and slots are taken
const crowd = n => Array.from({ length: n }, (_, i) => contact(1000 + i, 'First' + (i % 211), 'Last' + i));

describe('the same person as a Contact and as a Lead, one salt', () => {
  it('the seed of the name is the name parts: the object is not in it', () => {
    const c = contact(1, 'Dana', 'Levi', { AccountId: '001000000000001AAA' }), l = lead(1, 'Dana', 'Levi', { Company: 'Acme' });
    expect(eng.sftkPiiPersonaSeed(c, '')).toBe('persona|Dana|Levi|Dana Levi');
    expect(eng.sftkPiiPersonaSeed(l, '')).toBe(eng.sftkPiiPersonaSeed(c, ''));
  });
  it('one run, one table of names: the same blended first and last name on both objects', async () => {
    const reg = {};
    const [c] = await blend([contact(1, 'Dana', 'Levi', { AccountId: '001000000000001AAA' })], 'Contact', reg);
    const [l] = await blend([lead(1, 'Dana', 'Levi', { Company: 'Acme' })], 'Lead', reg);
    expect(name(l)).toBe(name(c));
    expect(name(c)).not.toBe('Dana Levi');
    expect(c.FirstName.action).toBe('hashed');
  });
  it('two runs (each Seeder object is its own run): the kept table gives the Lead the name the Contact got, crowd or no crowd', async () => {
    // run 1 - Contacts: 3,000 other people first, then Dana
    const reg1 = {};
    await blend(crowd(3000), 'Contact', reg1);
    const [c] = await blend([contact(1, 'Dana', 'Levi')], 'Contact', reg1);
    const kept = JSON.parse(JSON.stringify(eng.sftkPiiRegPack(reg1)));
    // run 2 - Leads, another order, starting from the kept table
    const reg2 = eng.sftkPiiRegUnpack(kept, {});
    const [l] = await blend([lead(1, 'Dana', 'Levi', { Company: 'Acme' })], 'Lead', reg2);
    expect(name(l)).toBe(name(c));
    // and without any kept table (a first Lead run on another computer): still the same, unless somebody else took the
    // name first - which is exactly what the kept table is for
    const [alone] = await blend([lead(1, 'Dana', 'Levi', { Company: 'Acme' })], 'Lead', {});
    const [cAlone] = await blend([contact(1, 'Dana', 'Levi')], 'Contact', {});
    expect(name(alone)).toBe(name(cAlone));
  }, 60000);
  it('every person of 2,000 who is both gets one name, and no two people share one', async () => {
    const people = Array.from({ length: 2000 }, (_, i) => ['First' + (i % 97), 'Last' + i]);
    const reg = {};
    const cs = await blend(people.map(([f, l], i) => contact(i, f, l)), 'Contact', reg);
    const ls = await blend(people.map(([f, l], i) => lead(i, f, l)).reverse(), 'Lead', reg);
    ls.reverse();
    expect(ls.map(name)).toEqual(cs.map(name));
    expect(new Set(cs.map(name)).size).toBe(2000);
  }, 60000);
  it('a Hebrew name too', async () => {
    const reg = {};
    const [c] = await blend([contact(1, 'דנה', 'לוי')], 'Contact', reg);
    const [l] = await blend([lead(1, 'דנה', 'לוי')], 'Lead', reg);
    expect(name(l)).toBe(name(c));
    expect(l.Email.value).toBe(c.Email.value);   // no Account, no Company: the address is the same too
  });
});

describe('what differs today (pinned as it stands; changing it would change values already written)', () => {
  it('the e-mail of two records with one name and two addresses: the same blended name before the @, the Account\'s domain for the Contact and the Company\'s for the Lead', async () => {
    const reg = {};
    const [c] = await blend([contact(1, 'Dana', 'Levi', { AccountId: '001000000000001AAA' })], 'Contact', reg);
    const [l] = await blend([lead(1, 'Dana', 'Levi', { Company: 'Acme', Email: 'dana@other.example' })], 'Lead', reg);
    const [cl, cd] = c.Email.value.split('@'), [ll, ld] = l.Email.value.split('@');
    expect(ll).toBe(cl);
    expect(cl).toBe(`${c.FirstName.value}.${c.LastName.value}`.toLowerCase().replace(/[^a-z0-9.]+/g, ''));
    expect(ld).not.toBe(cd);
    // 2026-12-14: with the SAME address they are one person, and the Lead takes the Contact's domain too
    const [l1] = await blend([lead(1, 'Dana', 'Levi', { Company: 'Acme' })], 'Lead', reg);
    expect(l1.Email.value).toBe(c.Email.value);
    // with neither an Account nor a Company the whole address is the same
    const [c2] = await blend([contact(2, 'Omer', 'Katz')], 'Contact', reg);
    const [l2] = await blend([lead(2, 'Omer', 'Katz')], 'Lead', reg);
    expect(l2.Email.value).toBe(c2.Email.value);
  });
  it('an object that holds the person in one field has another seed', async () => {
    expect(eng.sftkPiiPersonaSeed({ Name: 'Dana Levi' }, '')).toBe('persona|Dana Levi');
    expect(eng.sftkPiiPersonaSeed({ Name: 'Dana Levi' }, '')).not.toBe(eng.sftkPiiPersonaSeed(contact(1, 'Dana', 'Levi'), ''));
    // a Contact read without its Name field (a caller that leaves it out) would also differ: the run always reads it
    expect(eng.sftkPiiPersonaSeed({ FirstName: 'Dana', LastName: 'Levi' }, '')).not.toBe(eng.sftkPiiPersonaSeed(contact(1, 'Dana', 'Levi'), ''));
  });
});

describe('the Seeder sends every object under one salt', () => {
  const SEED = readFileSync(new URL('../studio-seed.js', import.meta.url), 'utf8');
  it('the seed\'s salt comes first for every object', () => {
    expect(SEED).toContain('return { piiPolicy: merged, piiSalt: _seedPii.salt || saved?.piiSalt };');
  });
  it('and the table of names is kept per salt and target org, not per object', () => {
    expect(BG).toContain("piiNamesKey = 'sftk_pii_names_' + (await sftkPiiHashHex('names-table', piiSalt)).slice(0, 12) + '_' + sftkOrgKey(tgtOrgUrl);");
  });
});
