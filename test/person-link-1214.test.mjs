// 2026-12-14 - THE SAME PERSON ON TWO OBJECTS (owner 2026-12-02, Org Seeder: "we need to think about the bigger
// picture"). Before: the same first and last name gave one blended name as a Contact and as a Lead, but the e-mail
// differed after the @, and a name written another way gave two names (test/person-seed-1211). Now two records of two
// different objects that hold the same Email and the same LastName (trimmed, capital letters ignored) are one person
// (the last name was added in review: by the address alone a placeholder address made 300 Leads one person): the second takes the
// blended name and the e-mail domain of the first, through the kept table. What must NOT move is pinned first: a
// record that is a Contact only or a Lead only gets exactly the values the code gave before this change (the literal
// values below were produced by the code at 84532dc, before the change).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BG = read('background.js'), PII = read('sftk-pii.js'), SEED = read('studio-seed.js');
const LIB = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue',
  'sftkPiiPatternList', 'sftkPiiIlIdValid', 'sftkPiiLuhn', 'sftkPiiDetectPattern', 'sftkPiiPatternFormat', 'sftkPiiNameLists',
  'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiPersona', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue', 'sftkPiiPersonaSeed', 'sftkPiiDomainSeed',
  'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits', 'sftkPiiDateShift',
  'sftkPiiFindSpans', 'sftkPiiPatternListV2', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText', 'sftkPiiMaskRows'];
const sliceOf = (src, name) => { const m = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(src); if (!m) throw new Error(name + ' not found'); return src.slice(m.index, src.indexOf('\n}', m.index) + 2); };
const eng = new Function(LIB.map(n => sliceOf(BG, n)).join('\n') + '\nreturn { sftkPiiMaskRows, sftkPiiRegPack, sftkPiiRegUnpack };')();

const SALT = '5eed5eed5eed5eed5eed5eed5eed5eed';
const D = (type, length) => ({ type, length, createable: true });
const P = pattern => ({ strategy: 'pattern', pattern });
const PERSON = { FirstName: { desc: D('string', 40), rule: P('first-name') }, LastName: { desc: D('string', 80), rule: P('last-name') }, Email: { desc: D('email', 80), rule: P('email-person') } };
// what the Seeder's own menu gives: the name treatments and the "Email" treatment (the value's own hash)
const SEEDER = { FirstName: PERSON.FirstName, LastName: PERSON.LastName, Email: { desc: D('email', 80), rule: P('email') } };
const rec = (pre, i, first, last, mail, extra) => ({ Id: pre + String(i).padStart(15, '0'), FirstName: first, LastName: last, Name: first + ' ' + last, Email: mail, ...(extra || {}) });
const contact = (i, first, last, mail, extra) => rec('003', i, first, last, mail, extra);
const lead = (i, first, last, mail, extra) => rec('00Q', i, first, last, mail, extra);
const blend = async (recs, obj, reg, rules) => (await eng.sftkPiiMaskRows(recs, obj, rules || PERSON, SALT, new Map(), reg)).rows;
const flat = rows => rows.map(r => [r.FirstName.value, r.LastName.value, r.Email.value].join('|'));
const name = row => row.FirstName.value + ' ' + row.LastName.value;
const sha = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const through = reg => eng.sftkPiiRegUnpack(JSON.parse(JSON.stringify(eng.sftkPiiRegPack(reg))), {});

const CONTACTS = [
  contact(1, 'Dana', 'Levi', 'dana.levi@real.example', { AccountId: '001000000000001AAA' }),
  contact(2, 'Omer', 'Katz', 'Omer.Katz@Real.example'),
  contact(3, 'Noa', 'Mizrahi', 'office@shared.example', { AccountId: '001000000000002AAA' }),
  contact(4, 'Yael', 'Peretz', 'office@shared.example', { AccountId: '001000000000002AAA' }),   // two Contacts, one mailbox
  contact(5, 'דנה', 'לוי', 'dana.il@real.example'),
  contact(6, 'Ruth', 'Stone', null, { AccountId: '001000000000003AAA' }),
];
const LEADS = [
  lead(1, 'Tom', 'Baker', 'tom.baker@real.example', { Company: 'Acme' }),
  lead(2, 'Lia', 'Gold', 'LIA@real.example', { Company: 'Globex' }),
  lead(3, 'Adam', 'Reed', 'desk@lead.example', { Company: 'Acme' }),
  lead(4, 'Maya', 'Reed', 'desk@lead.example', { Company: 'Acme' }),                             // two Leads, one mailbox
  lead(5, 'יוסי', 'כהן', 'yossi@real.example', { Company: 'Initech' }),
];
const crowd = (pre, n) => Array.from({ length: n }, (_, i) => rec(pre, 1000 + i, 'First' + (i % 211), 'Last' + pre + i, `p${i}@crowd${pre}.example`,
  pre === '003' ? { AccountId: '001' + String(i % 40).padStart(15, '0') } : { Company: 'Co' + (i % 40) }));
// produced by the code BEFORE the change (commit 84532dc), same records, same salt, after a crowd of 3,000
const OLD = {
  contact: ['Zeev|Pavlov|zeev.pavlov@glenmore.invalid', 'Sarah|Pham|sarah.pham@thornbury.invalid', 'Vera|Park|vera.park@bramble.invalid',
    'Isla|Gilboa|isla.gilboa@bramble.invalid', 'תומר|כץ|michal.kaplan@crownpoint.invalid', 'Zelda|Barak|'],
  contactCrowd: '5f5abdd0705d4fdcc3521e7d6a2cf754ed434a1e657a387dae235fa2f6b7186e',
  contactTable: '0961f0288e70d87196bb18d2125d84b0c581b61833f6926325159208c630a818',
  lead: ['Robin|Greene|robin.greene@deepwell.invalid', 'Neha|Jensen|neha.jensen@boulder.invalid', 'Fiona|Barbieri|fiona.barbieri@deepwell.invalid',
    'Ella|Myers|ella.myers@deepwell.invalid', 'צחי|עופר|galit.peterson@silvercreek.invalid'],
  leadCrowd: 'a2bc329096116a0a858253de94c2ed47f1d915f4b841007b4385d58966c0d07c',
  leadTable: '1277bc05014373d235b37fa03f8fc21d60592dbd5fa987082f82e77fb6cfb656',
};

describe('a Contact only and a Lead only: every value is the one the code gave before', () => {
  for (const [k, recs, obj, pre] of [['contact', CONTACTS, 'Contact', '003'], ['lead', LEADS, 'Lead', '00Q']]) {
    it(`${obj}: the pinned names and e-mails, the crowd of 3,000 and the table of names`, async () => {
      const reg = {};
      const cr = await blend(crowd(pre, 3000), obj, reg);
      const me = await blend(recs, obj, reg);
      expect(flat(me)).toEqual(OLD[k]);
      expect(sha(flat(cr))).toBe(OLD[k + 'Crowd']);
      const kept = JSON.parse(JSON.stringify(eng.sftkPiiRegPack(reg)));
      expect(sha({ spaces: kept.spaces, vals: kept.vals, v: kept.v })).toBe(OLD[k + 'Table']);   // the names part of the table is unchanged
      // and a later run from the kept table (people part included) gives the same again
      expect(flat(await blend(recs, obj, through(reg)))).toEqual(OLD[k]);
    }, 60000);
  }
  it('with the other object already in the table: a Contact nobody else shares an address with still reads the old values', async () => {
    const reg = {};
    await blend(crowd('00Q', 3000), 'Lead', reg);
    await blend(LEADS, 'Lead', reg);
    const alone = {};
    const own = flat(await blend(CONTACTS, 'Contact', alone));       // the Contacts on an empty table
    // after 3,005 Leads a Contact can only differ where a Lead already holds its name slot - that is the table of
    // names of 2026-12-02, not the person link; nobody here shares an address, so nobody is followed
    const after = flat(await blend(CONTACTS, 'Contact', reg));
    expect(reg.people.joined || 0).toBe(0);
    expect(after.map(x => x.split('|')[2].split('@')[1])).toEqual(own.map(x => x.split('|')[2].split('@')[1]));
  }, 60000);
  it('two records of ONE object that share a mailbox never follow each other', async () => {
    const reg = {};
    // one mailbox and one last name (Adam Reed, Maya Reed), then the same pair again in the other order
    const [a, b] = await blend([LEADS[2], LEADS[3]], 'Lead', reg);
    expect(name(a)).not.toBe(name(b));
    expect(reg.people.joined || 0).toBe(0);
    expect(reg.people.own.size).toBe(1);   // the first holds the address and the last name; the second does not take them over
    const held = JSON.stringify([...reg.people.own]);
    const [b2, a2] = await blend([LEADS[3], LEADS[2]], 'Lead', reg);
    expect([name(a2), name(b2)]).toEqual([name(a), name(b)]);
    expect(JSON.stringify([...reg.people.own])).toBe(held);
    // one mailbox and two last names (Noa Mizrahi, Yael Peretz): each holds the address with its own last name
    await blend([CONTACTS[2], CONTACTS[3]], 'Contact', reg);
    expect(reg.people.own.size).toBe(3);
    expect(reg.people.joined || 0).toBe(0);
  });
});

describe('the same person as a Contact and as a Lead: the same e-mail address', () => {
  const C = contact(1, 'Dana', 'Levi', 'Dana.Levi@Real.example', { AccountId: '001000000000001AAA' });
  const L = lead(1, 'Dana', 'Levi', '  dana.levi@real.example ', { Company: 'Acme' });
  it('one run: the same blended first name, last name and e-mail (before: another domain after the @)', async () => {
    const reg = {};
    const [c] = await blend([C], 'Contact', reg);
    const [l] = await blend([L], 'Lead', reg);
    expect(flat([l])).toEqual(flat([c]));
    expect(c.Email.value).toMatch(/^[a-z.]+@[a-z0-9]+\.invalid$/);
    expect(reg.people.joined).toBe(1);
  });
  it('the name written another way (Dan / Daniel): one name, where there were two', async () => {
    const reg = {};
    const [c] = await blend([contact(2, 'Daniel', 'Shalev', 'dan@real.example')], 'Contact', reg);
    const [l] = await blend([lead(2, 'Dan', 'SHALEV', 'DAN@real.example', { Company: 'Acme' })], 'Lead', reg);
    expect(flat([l])).toEqual(flat([c]));
    // without the shared address these are two people, as before
    const reg2 = {};
    const [c2] = await blend([contact(2, 'Daniel', 'Shalev', 'daniel@real.example')], 'Contact', reg2);
    const [l2] = await blend([lead(2, 'Dan', 'SHALEV', 'dan@other.example', { Company: 'Acme' })], 'Lead', reg2);
    expect(name(l2)).not.toBe(name(c2));
  });
  it('the Lead first: the Contact follows the Lead (whoever is written first holds the address)', async () => {
    const reg = {};
    const [l] = await blend([L], 'Lead', reg);
    const [c] = await blend([C], 'Contact', reg);
    expect(flat([c])).toEqual(flat([l]));
    const [lAlone] = await blend([L], 'Lead', {});
    expect(flat([l])).toEqual(flat([lAlone]));   // the holder reads its own seed
  });
  it('two runs (each Seeder object is its own run) and a run again: the kept table carries the person, both stay as written', async () => {
    const reg1 = {};
    await blend(crowd('003', 2000), 'Contact', reg1);
    const [c] = await blend([C], 'Contact', reg1);
    const reg2 = through(reg1);
    await blend(crowd('00Q', 2000), 'Lead', reg2);
    const [l] = await blend([L], 'Lead', reg2);
    expect(flat([l])).toEqual(flat([c]));
    // a third run from the kept table, Leads before Contacts this time: nobody moves
    const reg3 = through(reg2);
    const [l3] = await blend([L], 'Lead', reg3);
    const [c3] = await blend([C], 'Contact', reg3);
    expect(flat([l3])).toEqual(flat([l]));
    expect(flat([c3])).toEqual(flat([c]));
  }, 60000);
  it('500 people who are both, Leads in another order: one name each, and no two people share one', async () => {
    const people = Array.from({ length: 500 }, (_, i) => ['First' + (i % 97), 'Last' + i, `person${i}@real.example`]);
    const reg = {};
    const cs = await blend(people.map(([f, l, m], i) => contact(i, f, l, m, { AccountId: '001' + String(i % 30).padStart(15, '0') })), 'Contact', reg);
    const ls = await blend(people.map(([f, l, m], i) => lead(i, f.toUpperCase(), l, m.toUpperCase(), { Company: 'Co' + (i % 30) })).reverse(), 'Lead', reg);
    ls.reverse();
    expect(flat(ls)).toEqual(flat(cs));
    expect(new Set(cs.map(name)).size).toBe(500);
    expect(reg.people.joined).toBe(500);
  }, 60000);
  it('the Seeder\'s own treatments (name + "Email"): one name; one blended address when the address is written the same way', async () => {
    const reg = {};
    const [c] = await blend([contact(3, 'Daniel', 'Shalev', 'dan@real.example')], 'Contact', reg, SEEDER);
    const [l] = await blend([lead(3, 'Dan', 'Shalev', 'dan@real.example', { Company: 'Acme' })], 'Lead', reg, SEEDER);
    expect(flat([l])).toEqual(flat([c]));
    // the limit the note names: Dana@ and dana@ are one person with one name, and two blended addresses
    const [l2] = await blend([lead(4, 'Dan', 'Shalev', 'Dan@real.example', { Company: 'Acme' })], 'Lead', reg, SEEDER);
    expect(name(l2)).toBe(name(c));
    expect(l2.Email.value).not.toBe(c.Email.value);
  });
});

describe('the limits, as they stand', () => {
  it('a shared mailbox AND a shared last name on a Contact and on a Lead reads as one person: the Lead gets the Contact\'s blended name', async () => {
    const reg = {};
    const [c] = await blend([contact(1, 'Dana', 'Levi', 'family@levi.example')], 'Contact', reg);
    const [l] = await blend([lead(1, 'Yossi', ' LEVI ', 'family@levi.example', { Company: 'Acme' })], 'Lead', reg);
    expect(name(l)).toBe(name(c));
    expect(reg.people.joined).toBe(1);
  });
  it('a shared mailbox with another last name is two people: the Lead reads its own seed, as before the change', async () => {
    const reg = {};
    const L = lead(1, 'Omer', 'Katz', 'office@acme.example', { Company: 'Acme' });
    const [c] = await blend([contact(1, 'Dana', 'Levi', 'office@acme.example')], 'Contact', reg);
    const [l] = await blend([L], 'Lead', reg);
    expect(name(l)).not.toBe(name(c));
    expect(flat([l])).toEqual(flat(await blend([L], 'Lead', {})));
    expect(reg.people.joined || 0).toBe(0);
    // and the person who IS both still finds the Contact behind the shared mailbox, whoever came first
    const [l2] = await blend([lead(2, 'Dana', 'Levi', 'Office@acme.example', { Company: 'Acme' })], 'Lead', reg);
    expect(flat([l2])).toEqual(flat([c]));
  });
  it('a placeholder address on one Contact and on 300 Leads of 300 people: every Lead keeps the values it had (measured before the last name was asked for: one name and one e-mail on all 300)', async () => {
    const leads = Array.from({ length: 300 }, (_, i) => lead(i, 'First' + i, 'Last' + i, 'noemail@none.example', { Company: 'Co' + i }));
    const before = flat(await blend(leads, 'Lead', {}));          // Leads only: what a run wrote before the change
    const reg = {};
    const [c] = await blend([contact(1, 'Dana', 'Levi', 'noemail@none.example')], 'Contact', reg);
    const after = flat(await blend(leads, 'Lead', reg));
    expect(new Set(after.map(x => x.split('|').slice(0, 2).join(' '))).size).toBe(300);
    expect(after.filter(x => x === flat([c])[0]).length).toBe(0);
    expect(reg.people.joined || 0).toBe(0);
    // the name table alone may move a Lead whose slot the Contact took first; nobody else moves
    expect(after.filter((x, i) => x !== before[i]).length).toBeLessThanOrEqual(1);
  }, 60000);
  it('no last name in the row (the run does not copy it): nobody is held, nobody is followed', async () => {
    const reg = {};
    await blend([{ Id: '003000000000000001', FirstName: 'Dana', Name: 'Dana Levi', Email: 'dana@real.example' }], 'Contact', reg);
    expect(reg.people).toBeUndefined();
  });
  it('no address, or a value that is not an address: nobody is held, nobody is followed', async () => {
    const reg = {};
    await blend([contact(1, 'Dana', 'Levi', null), contact(2, 'Omer', 'Katz', 'n/a')], 'Contact', reg);
    const [l] = await blend([lead(1, 'Tal', 'Bar', 'n/a', { Company: 'Acme' })], 'Lead', reg);
    expect(reg.people).toBeUndefined();
    const [lAlone] = await blend([lead(1, 'Tal', 'Bar', 'n/a', { Company: 'Acme' })], 'Lead', {});
    expect(flat([l])).toEqual(flat([lAlone]));
  });
  it('a Hebrew name on one object and a Latin one on the other: each keeps its own seed', async () => {
    const reg = {};
    await blend([contact(1, 'דנה', 'Levi', 'dana@real.example')], 'Contact', reg);
    expect(reg.people.own.size).toBe(1);   // the Contact holds the address and the last name the Lead carries too
    const [l] = await blend([lead(1, 'Dana', 'Levi', 'dana@real.example', { Company: 'Acme' })], 'Lead', reg);
    const [lAlone] = await blend([lead(1, 'Dana', 'Levi', 'dana@real.example', { Company: 'Acme' })], 'Lead', {});
    expect(flat([l])).toEqual(flat([lAlone]));
    expect(reg.people.joined || 0).toBe(0);
  });
  it('the holder\'s blended name is never written over a record whose real name it is', async () => {
    const reg = {};
    const [c] = await blend([contact(1, 'Dana', 'Levi', 'dana@real.example')], 'Contact', reg);
    const l = lead(1, c.FirstName.value, 'Levi', 'dana@real.example', { Company: 'Acme' });   // the Lead's REAL first name is the blended one
    const [out] = await blend([l], 'Lead', reg);
    expect(out.FirstName.value.toLowerCase()).not.toBe(String(l.FirstName).toLowerCase());
    expect(reg.people.joined || 0).toBe(0);
  });
  it('a record written with its real values (marked as not blended) holds nothing', async () => {
    const reg = {};
    const C = contact(1, 'Dana', 'Levi', 'dana@real.example');
    await eng.sftkPiiMaskRows([C], 'Contact', PERSON, SALT, new Map(), reg, new Set([C.Id]));
    expect(reg.people).toBeUndefined();
  });
});

describe('the kept table', () => {
  it('holds numbers, the object names and blended domains: never an address or a name of the source', async () => {
    const reg = {};
    await blend([contact(1, 'Dana', 'Levi', 'dana.levi@real.example', { AccountId: '001000000000001AAA' })], 'Contact', reg);
    const kept = eng.sftkPiiRegPack(reg);
    expect(kept.people.objs).toEqual(['Contact']);
    expect(kept.people.own.length).toBe(5);
    expect(kept.people.own.every(x => typeof x === 'number')).toBe(true);
    expect(kept.people.doms.every(d => /^[a-z0-9]+\.invalid$/.test(d))).toBe(true);
    expect(JSON.stringify(kept)).not.toMatch(/dana|levi|real\.example|001000000000001AAA/i);
  });
  it('a table kept before this change (no people part) reads as before, and a table without people packs as before', () => {
    const old = { v: 1, spaces: { lat: { M: 4096, step: 65, n0: 1, own: [7, 123] } }, vals: { 'v:email': ['a@b.invalid', 5] } };
    const reg = eng.sftkPiiRegUnpack(old, {});
    expect(reg.people).toBeUndefined();
    expect(eng.sftkPiiRegPack(reg)).toEqual(old);
  });
  it('a broken people part is dropped, the names are still read', () => {
    for (const people of [5, {}, { objs: [], doms: [], own: [1, 2, 3] }, { objs: 'x', doms: [], own: [] }]) {
      const reg = eng.sftkPiiRegUnpack({ v: 1, spaces: { lat: { M: 4096, step: 65, n0: 1, own: [7, 123] } }, people }, {});
      expect(reg.people).toBeUndefined();
      expect(reg.lat.own.get(7)).toBe(123);
    }
  });
  it('the library copy and the engine copy are one text', () => {
    for (const n of ['sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiPersona']) expect(sliceOf(BG, n), n).toBe(sliceOf(PII, n));
  });
});

describe('the run and the page', () => {
  it('the compare of a scan reads Email with the persona fields, so it blends as the run does', () => {
    expect(BG).toContain("const SFTK_PII_PERSONA_FIELDS = ['FirstName', 'LastName', 'Name', 'AccountId', 'Company', 'Email'];");
  });
  it('the people part is not counted as names, and the run says how many records followed, with what to do', () => {
    expect(BG).toContain('piiReg[k] && !piiReg[k].ppl && !!piiReg[k].vals === vals');
    const line = /diagnostics\.push\('🎭 same person: '[^\n]+/.exec(BG)[0];
    expect(line).toContain('the same e-mail address and last name');
    expect(line).toContain('give each an address of their own in the source');
  });
  it('the Seeder\'s note says how the same person is decided, the limit with an example, and what to do', () => {
    const note = /<div style="margin-top:5px" id="dsSeedPiiSamePerson">[\s\S]*?<\/div>/.exec(SEED)[0];
    expect(note).toContain('hold the same e-mail address and the same last name');
    expect(note).toContain('family@levi.com');
    expect(note).toContain('write it the same way in the source to get one name');
    expect(note).toContain('written exactly the same');
    expect(note).toContain('office@acme.com');
    expect(note).toContain('Give each an address of their own in the source');
    expect(note).not.toMatch(/fake|fabricat|disguise|mask/i);
  });
});
