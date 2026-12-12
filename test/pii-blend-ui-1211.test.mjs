// Data blending, 2026-12-11 — two things the treatment list owed the owner:
//   1. a field that must be unique (or an external ID) is not offered a treatment that repeats by design, and a
//      row where the owner picks one says so and names what to choose instead;
//   2. every treatment of the list says in one sentence how the value is made and shows one example — and the
//      example is what the engine really writes (run here with the key "example").
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractFunctions } from './extract.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(join(root, f), 'utf8');
const LIB = read('sftk-pii.js'), B = read('studio-builder.js'), CSS = read('studio.css');

const api = new Function(`${LIB}\n${B.slice(B.indexOf('function bldPiiTreatmentOptions'), B.indexOf('// A rule from a treatment value, and back.'))}
return { sftkPiiSuggest, sftkPiiRepeatWords, sftkPiiStreetLists, sftkPiiOwnValuePattern, sftkPiiPatternListV2, sftkPiiMaskValue, sftkPiiHashHex, sftkPiiPersona,
  sftkPiiPersonaSeed, sftkPiiDomainSeed, bldPiiTreatmentOptions, bldPiiTreatmentGuide, bldPiiGuideExample, bldPiiUniqueWarning };`)();

const F = (name, type, extra) => ({ name, type: type || 'string', length: 255, createable: true, ...(extra || {}) });
const one = (obj, f, samples) => api.sftkPiiSuggest(obj, [f], null, samples ? { [f.name]: samples } : null)[0];

describe('a unique field is not offered a treatment that repeats', () => {
  it('a unique city: a pseudonym is suggested, and the reason says why', () => {
    const s = one('Contact', F('Home_City__c', 'string', { unique: true }));
    expect(s.treatment).toEqual({ strategy: 'hash' });
    expect(s.pattern).toBeUndefined();
    expect(s.swapped).toBe('city');
    expect(s.reason).toMatch(/address component; must be unique — different cities can become the same city \(the list holds 30 names, 10 in Hebrew\), so a pseudonym is suggested instead/);
  });
  it('the same field when it is not unique keeps its natural suggestion', () => {
    const s = one('Contact', F('Home_City__c'));
    expect(s.treatment).toEqual({ strategy: 'pattern', pattern: 'city' });
    expect(s.swapped).toBeUndefined();
    expect(s.reason).not.toMatch(/unique|external ID/);
  });
  it('a unique postal code whose values are all digits: digits of the same length', () => {
    const s = one('Account', F('Postal_Code__c', 'string', { unique: true }), ['78767', '10001', '94105', null, '']);
    expect(s.treatment).toEqual({ strategy: 'pattern', pattern: 'digits' });
    expect(s.swapped).toBe('postal');
    expect(s.reason).toMatch(/must be unique — different postal codes can become the same code, so digits of the same length are suggested instead/);
  });
  it('a unique postal code with letters in it, or with no value read: a pseudonym', () => {
    expect(one('Account', F('Postal_Code__c', 'string', { unique: true }), ['SW1A 1AA', '78767', '10001']).treatment).toEqual({ strategy: 'hash' });
    expect(one('Account', F('Postal_Code__c', 'string', { unique: true })).treatment).toEqual({ strategy: 'hash' });
  });
  it('an external ID that is not unique is treated the same way, and is named as one', () => {
    const s = one('Contact', F('Last_Name__c', 'string', { externalId: true }));
    expect(s.treatment).toEqual({ strategy: 'hash' });
    expect(s.swapped).toBe('last-name');
    expect(s.reason).toMatch(/external ID — different people can get the same last name, so a pseudonym is suggested instead/);
  });
  it('a suggestion that already gives every value a value of its own stays', () => {
    expect(one('Contact', F('Custom_12__c', 'string', { unique: true, externalId: true }), ['039128053', '450761556', '123456782']).treatment).toEqual({ strategy: 'pattern', pattern: 'il-id' });
    expect(one('Contact', F('Tax_Id__c', 'string', { unique: true })).treatment).toEqual({ strategy: 'hash' });   // a pseudonym already: nothing swapped
    expect(one('Contact', F('Tax_Id__c', 'string', { unique: true })).swapped).toBeUndefined();
  });
  it('a unique e-mail field: the address made from the name repeats for two people of one name, so a pseudonym', async () => {
    const s = one('Contact', F('Work_Email__c', 'email', { unique: true, length: 80 }));
    expect(s.treatment).toEqual({ strategy: 'hash' });
    expect(s.swapped).toBe('email-person');
    expect(s.reason).toMatch(/must be unique — two people with the same name on the same Account get the same address, so a pseudonym is suggested instead/);
    expect(one('Contact', F('Work_Email__c', 'email', { length: 80 })).treatment).toEqual({ strategy: 'pattern', pattern: 'email-person' });
    // a text external ID whose values are e-mails is suggested the same treatment, and swapped the same way
    expect(one('Contact', F('Key__c', 'string', { externalId: true }), ['a@x.com', 'b@y.org', 'c@z.net']).swapped).toBe('email-person');
    // the engine, seeded the way a run seeds it: two Contacts named John Smith of one Account, two addresses
    const reg = {}, got = { 'email-person': [], hash: [] };
    for (const r of [{ FirstName: 'John', LastName: 'Smith', AccountId: '001A', Email: 'john.smith@acme.com' }, { FirstName: 'John', LastName: 'Smith', AccountId: '001A', Email: 'jsmith2@other.com' }]) {
      const persona = api.sftkPiiPersona(await api.sftkPiiHashHex(api.sftkPiiPersonaSeed(r, ''), 'k'), false, reg, { first: r.FirstName, last: r.LastName, full: 'John Smith' });
      const domain = api.sftkPiiPersona(await api.sftkPiiHashHex(api.sftkPiiDomainSeed(r), 'k'), false).domain;
      got['email-person'].push((await api.sftkPiiMaskValue(r.Email, { type: 'email', length: 80 }, 'k', { strategy: 'pattern', pattern: 'email-person' }, { persona, domain, reg })).value);
      got.hash.push((await api.sftkPiiMaskValue(r.Email, { type: 'email', length: 80 }, 'k', { strategy: 'hash' }, { reg })).value);
    }
    expect(got['email-person'][0]).toBe(got['email-person'][1]);
    expect(got.hash[0]).not.toBe(got.hash[1]);
  });
  it('a type a pseudonym cannot be written to keeps its suggestion (the row then carries the note)', () => {
    const s = one('Contact', F('Birthdate', 'date', { unique: true }));
    expect(s.treatment).toEqual({ strategy: 'pattern', pattern: 'date-shift' });
    expect(s.swapped).toBeUndefined();
  });
  it('sftkPiiSuggest taken alone (the way older suites extract it) still answers, without the swap', () => {
    const alone = extractFunctions('sftk-pii.js', ['sftkPiiSuggest', 'sftkPiiDetectPattern', 'sftkPiiTreatmentForDetected', 'sftkPiiMaskable', 'sftkPiiIlIdValid', 'sftkPiiLuhn', 'sftkPiiIbanValid', 'sftkPiiFindSpans']);
    // loading the whole library above attached the helper to globalThis: taken away for this one call
    const kept = globalThis.sftkPiiRepeatWords;
    delete globalThis.sftkPiiRepeatWords;
    try {
      expect(alone.sftkPiiSuggest('Contact', [F('Home_City__c', 'string', { unique: true })], null, null)[0].treatment).toEqual({ strategy: 'pattern', pattern: 'city' });
    } finally { globalThis.sftkPiiRepeatWords = kept; }
  });
});

describe('sftkPiiRepeatWords — which treatments repeat by design', () => {
  const ids = api.sftkPiiPatternListV2().map(p => p.id);
  it('exactly these nine, each with words; nothing else', () => {
    expect(ids.filter(id => api.sftkPiiRepeatWords(id)).sort()).toEqual(['city', 'date-shift', 'email-person', 'first-name', 'last-name', 'phone-keep', 'picklist-pick', 'postal', 'postal-area']);
    for (const id of ['hash', 'null', 'digits', '', undefined, 'toString', 'constructor']) expect(api.sftkPiiRepeatWords(id)).toBe('');
  });
  it('the worker copies in background.js are the same text', () => {
    const BG = read('background.js');
    const cut = (src, name) => { const a = src.indexOf(`function ${name}(`); return src.slice(a, src.indexOf('\n}', a) + 2); };
    for (const name of ['sftkPiiRepeatWords', 'sftkPiiSuggest']) {
      expect(cut(LIB, name).length, name).toBeGreaterThan(200);
      expect(cut(BG, name), name).toBe(cut(LIB, name));
    }
  });
  it('no treatment is both"a value of its own for every value" and "repeats"', () => {
    // but for the phone that keeps its shape: a run spreads its numbers where the range allows, and two of its ranges are small
    for (const id of ids.filter(x => x !== 'phone-keep')) expect(!!api.sftkPiiRepeatWords(id) && api.sftkPiiOwnValuePattern(id), id).toBe(false);
  });
  it('the phone that keeps its shape repeats in a run: 300 numbers of one US area code end on 100, 1,200 UK mobiles on 1,000', async () => {
    const P = { type: 'string', length: 40 }, rule = { strategy: 'pattern', pattern: 'phone-keep' };
    let reg = {}, seen = new Set();
    for (let i = 0; i < 300; i++) seen.add((await api.sftkPiiMaskValue('(415) 867-' + (1000 + i), P, 'k', rule, { reg })).value);
    expect(seen.size).toBe(100);
    for (const v of seen) expect(v).toMatch(/^\(415\) 555-01\d\d$/);
    reg = {}; seen = new Set();
    for (let i = 0; i < 1200; i++) seen.add((await api.sftkPiiMaskValue('07911 ' + (100000 + i), P, 'k', rule, { reg })).value);
    expect(seen.size).toBeLessThanOrEqual(1000);
    expect(api.sftkPiiRepeatWords('phone-keep')).toBe('a US number is written on 555-01xx (100 numbers for each area code) and a UK mobile on 07700 900xxx (1,000 numbers), so different numbers can become the same number');
  }, 60000);
  it('a text external ID that holds phone numbers is not offered the phone that keeps its shape', () => {
    const s = one('Contact', F('Mobile_Key__c', 'string', { externalId: true, unique: true }), ['(415) 867-5309', '(415) 867-5310', '(212) 555-7788']);
    expect(s.swapped).toBe('phone-keep');
    expect(s.treatment).toEqual({ strategy: 'hash' });
    expect(s.reason).toMatch(/must be unique — a US number is written on 555-01xx \(100 numbers for each area code\) and a UK mobile on 07700 900xxx \(1,000 numbers\), so different numbers can become the same number, so a pseudonym is suggested instead/);
    // written as digits only: digits of the same length, which a run keeps different
    expect(one('Contact', F('Mobile_Key__c', 'string', { externalId: true }), ['4158675309', '4158675310', '2125557788']).treatment).toEqual({ strategy: 'pattern', pattern: 'digits' });
    // the same values in a field that is not unique keep the phone shape
    expect(one('Contact', F('Mobile_Key__c'), ['(415) 867-5309', '(415) 867-5310', '(212) 555-7788']).treatment).toEqual({ strategy: 'pattern', pattern: 'phone-keep' });
  });
  it('the claim is true of the engine: 31 different cities cannot all get a city of their own, 500 codes and digits do in a run', async () => {
    const S = { type: 'string', length: 255 };
    const cities = new Set();
    for (let i = 0; i < 31; i++) cities.add((await api.sftkPiiMaskValue('Town ' + i, S, 'k', { strategy: 'pattern', pattern: 'city' }, { reg: {} })).value);
    expect(cities.size).toBeLessThan(31);
    for (const rule of [{ strategy: 'hash' }, { strategy: 'pattern', pattern: 'digits' }]) {
      const reg = {}, seen = new Set();
      for (let i = 0; i < 500; i++) seen.add((await api.sftkPiiMaskValue(String(10000 + i * 7), S, 'k', rule, { reg })).value);
      expect(seen.size, JSON.stringify(rule)).toBe(500);
    }
  }, 60000);
});

describe('bldPiiUniqueWarning — the note on a row', () => {
  const str = api.bldPiiTreatmentOptions('string');
  it('a unique field with a repeating treatment: what goes wrong and what to choose', () => {
    const w = api.bldPiiUniqueWarning({ unique: true }, 'city', str);
    expect(w).toBe('This field must be unique. With this treatment different cities can become the same city (the list holds 30 names, 10 in Hebrew), so two records can get the same value and the target refuses the second one. Choose "pseudonym" or "Digits (keep length)" instead: each gives every different value a value of its own.');
  });
  it('an external ID that is not unique: the upsert is what stops', () => {
    const w = api.bldPiiUniqueWarning({ externalId: true }, 'first-name', str);
    expect(w).toMatch(/^This field is an external ID\. With this treatment different people can get the same first name, so two records can get the same value and an upsert that matches on this field then stops on the repeat\. Choose "pseudonym" or "Digits \(keep length\)" instead/);
  });
  it('only the treatments the list really offers are named', () => {
    expect(api.bldPiiUniqueWarning({ unique: true }, 'picklist-pick', api.bldPiiTreatmentOptions('picklist'))).toMatch(/Choose "write empty" instead, or leave the field out of the deployment\.$/);
    expect(api.bldPiiUniqueWarning({ unique: true }, 'city', [{ value: 'hash' }])).toMatch(/Choose "pseudonym" instead: it gives every different value a value of its own\.$/);
  });
  it('nothing to say: the field is not unique, or the treatment does not repeat', () => {
    expect(api.bldPiiUniqueWarning({}, 'city', str)).toBe('');
    expect(api.bldPiiUniqueWarning(null, 'city', str)).toBe('');
    for (const t of ['hash', 'digits', 'null', 'person-name', 'email', 'street', 'il-id']) expect(api.bldPiiUniqueWarning({ unique: true, externalId: true }, t, str), t).toBe('');
  });
  it('a unique e-mail field written from the name: the note names the pseudonym, the one alternative its list holds', () => {
    expect(api.bldPiiUniqueWarning({ unique: true }, 'email-person', api.bldPiiTreatmentOptions('email'))).toBe('This field must be unique. With this treatment two people with the same name on the same Account get the same address, so two records can get the same value and the target refuses the second one. Choose "pseudonym" instead: it gives every different value a value of its own.');
  });
  it('every warning ends with what to do', () => {
    for (const t of ['city', 'postal', 'postal-area', 'date-shift', 'picklist-pick', 'first-name', 'last-name', 'email-person', 'phone-keep'])
      for (const d of [{ unique: true }, { externalId: true }])
        for (const opts of [str, [], api.bldPiiTreatmentOptions('date'), api.bldPiiTreatmentOptions('email')])
          expect(api.bldPiiUniqueWarning(d, t, opts)).toMatch(/Choose "[^"]+"( or "[^"]+")? instead/);
  });
});

describe('every treatment of the list: one sentence of how it works, and one example', () => {
  const TYPES = ['string', 'textarea', 'email', 'phone', 'url', 'date', 'datetime', 'picklist', 'int', 'double', 'currency', 'percent', 'boolean', 'reference', undefined];
  const guide = api.bldPiiTreatmentGuide();
  it('every option of every field type carries how, example and a hover that holds both', () => {
    const seen = new Set();
    for (const t of TYPES) {
      const opts = api.bldPiiTreatmentOptions(t);
      expect(opts.length, String(t)).toBeGreaterThan(0);
      for (const o of opts) {
        seen.add(o.value);
        expect(o.how, `${t} · ${o.value}`).toMatch(/^[A-Z].{40,}\.$/);
        expect(o.example, `${t} · ${o.value}`).toMatch(/^\S.* → \S/);
        expect(o.title.startsWith(o.how + ' ')).toBe(true);
        expect(o.title.endsWith(' Example: ' + o.example)).toBe(true);
      }
    }
    // every treatment the engine knows is offered by some type, and none is left unexplained
    expect([...seen].sort()).toEqual([...api.sftkPiiPatternListV2().map(p => p.id), 'hash', 'null'].sort());
  });
  it('the guide holds exactly the treatments of the list — no entry for one that does not exist', () => {
    expect(Object.keys(guide).sort()).toEqual([...api.sftkPiiPatternListV2().map(p => p.id), 'hash', 'null'].sort());
  });
  it('the wording: blended, never the two words the data blending screens do not use; no dry-run claim', () => {
    const all = Object.values(guide).map(g => g.how + ' ' + api.bldPiiGuideExample(g)).join(' ')
      + TYPES.flatMap(t => api.bldPiiTreatmentOptions(t)).filter(o => o.value === 'hash' || o.value === 'null').map(o => o.caveat).join(' ')
      + api.bldPiiUniqueWarning({ unique: true }, 'city', []);
    expect(all).not.toMatch(/fake|fabricat/i);
    expect(all).not.toMatch(/dry run/i);
  });

  // THE EXAMPLES ARE THE ENGINE'S. The record the persona examples assume: Dana Levi of one Account.
  const SALT = 'example';
  const REC = { FirstName: 'Dana', LastName: 'Levi', AccountId: '001000000000001AAA' };
  const DESC = {
    'email-person': { type: 'email', length: 80 }, 'email': { type: 'email', length: 80 },
    'phone-keep': { type: 'phone', length: 40 }, 'il-mobile': { type: 'phone', length: 40 }, 'il-phone': { type: 'phone', length: 40 },
    'scrub': { type: 'textarea', length: 32000 }, 'date-shift': { type: 'date' },
    'picklist-pick': { type: 'picklist', picklistValues: ['Gold', 'Silver', 'Bronze'].map(value => ({ value, active: true })) },
    'hash': { type: 'string', length: 12 },
  };
  const PERSONA = new Set(['email-person', 'person-name', 'first-name', 'last-name']);
  it('each example is what sftkPiiMaskValue writes for that value (key "example"), seeded the way a run seeds it', async () => {
    const persona = api.sftkPiiPersona(await api.sftkPiiHashHex(api.sftkPiiPersonaSeed(REC, ''), SALT), false);
    const domain = api.sftkPiiPersona(await api.sftkPiiHashHex(api.sftkPiiDomainSeed(REC), SALT), false).domain;
    expect(`${persona.first} ${persona.last}`).toBe('Oded Iyer');   // the name the three "of" notes quote
    for (const [id, g] of Object.entries(guide)) {
      const rule = id === 'hash' ? { strategy: 'hash' } : id === 'null' ? { strategy: 'null' } : { strategy: 'pattern', pattern: id };
      const res = await api.sftkPiiMaskValue(g.from, DESC[id] || { type: 'string', length: 255 }, SALT, rule, PERSONA.has(id) ? { persona, domain } : null);
      expect(res.value == null ? '(empty)' : String(res.value), id).toBe(g.to);
      expect(g.to, id).not.toBe(g.from);
    }
  });
  it('what the sentences promise beside the example, checked on the engine', async () => {
    const S = { type: 'string', length: 255 };
    const mask = async (v, pattern, d) => (await api.sftkPiiMaskValue(v, d || S, SALT, pattern === 'hash' ? { strategy: 'hash' } : { strategy: 'pattern', pattern })).value;
    // pseudonym: the same value gives the same code; a longer field takes a longer code, never over 50
    expect(await mask('Austin', 'hash')).toBe(await mask('Austin', 'hash'));
    expect((await mask('Austin', 'hash')).length).toBeLessThanOrEqual(50);
    expect((await mask('Austin', 'hash')).startsWith(guide.hash.to)).toBe(true);
    expect(await mask('dana.levi@acme.com', 'hash', { type: 'email', length: 80 })).toMatch(/^[a-z0-9]{10}@masked\.invalid$/);
    expect(await mask('052-8461930', 'hash', { type: 'phone', length: 40 })).toMatch(/^\d{10}$/);
    expect(Number(await mask('1250', 'hash', { type: 'currency', precision: 18, scale: 2 }))).toBeGreaterThan(0);
    // phone, same shape: a number written with + keeps its first three digits; an Israeli mobile keeps 05X
    expect(await mask('+44 20 7946 0958', 'phone-keep')).toMatch(/^\+44 2\d \d{4} \d{4}$/);
    expect(await mask('052-8461930', 'phone-keep')).toMatch(/^052-\d{7}$/);
    // postal code, same area: with no space or dash the first three characters stay
    expect(await mask('78767', 'postal-area')).toMatch(/^787\d\d$/);
    // free text: a name written in the sentence stays — the example shows it
    expect(guide.scrub.to).toMatch(/^Call Dana on /);
    // card, last four kept
    expect(guide['card-last4'].to.slice(-4)).toBe(guide['card-last4'].from.slice(-4));
    expect(guide['card-last4'].to[0]).toBe(guide['card-last4'].from[0]);
    // ...and a first digit outside 3 to 6 is written as 4, as the sentence says
    expect((await mask('2221 0012 3456 7890', 'card-last4'))).toMatch(/^4[0-9]{3} [0-9]{4} [0-9]{4} 7890$/);
    expect(guide['card-last4'].how).toMatch(/stays when it is 3 to 6 and is written as 4 otherwise/);
    // the city lists: 30 names, 10 in Hebrew, as the sentence and the unique note say
    expect([api.sftkPiiStreetLists().city.length, api.sftkPiiStreetLists().cityHe.length]).toEqual([30, 10]);
    expect(guide.city.how).toContain('(30 names, 10 in Hebrew)');
  });
});

describe('where the screen shows it', () => {
  it('the suggestion window: the folded list of treatments, and a note on the row that follows the list', () => {
    expect(B).toContain('${bldPiiGuideHtml(sections.flatMap(sec => (sec.sugg || []).flatMap(s => bldPiiTreatmentOptions(sec.typeByField[s.field]))))}');
    expect(B).toContain('data-pii-uniq="${esc(key)}"');
    expect(B).toMatch(/bldPiiUniqueWarning\(sec\.descByField\[s\.field\], current, options\)/);
    expect(B).toMatch(/bldPiiUniqueWarning\(sec\.descByField\[field\], sel\.value, bldPiiTreatmentOptions\(sec\.typeByField\[field\]\)\)/);
  });
  it('the one-field chooser: how, example and note under the list, the unique note, the folded list', () => {
    expect(B).toContain('id="dsPiiFieldCaveat">${bldPiiOptionHelpHtml(options.find(o => o.value === current))}</div>');
    expect(B).toContain('if (cav) cav.innerHTML = bldPiiOptionHelpHtml(o);');
    expect(B).toContain('id="dsPiiFieldUniq"');
    expect(B).toMatch(/bldPiiUniqueWarning\(desc, sel\.value, options\)/);
    expect(B).toContain('${bldPiiGuideHtml(options)}');
    // a unique field with no treatment yet does not open on one that repeats (an e-mail field opened on the address made from the name)
    expect(B).toContain("const current = existing ? bldPiiTreatmentOfRule(existing) : ((bldPiiUniqueWarning(desc, natural, options) && options.some(o => o.value === 'hash')) ? 'hash' : natural);");
    const natural = 'email-person', opts = api.bldPiiTreatmentOptions('email');
    expect(!!api.bldPiiUniqueWarning({ type: 'email', unique: true }, natural, opts) && opts.some(o => o.value === 'hash')).toBe(true);
    expect(api.bldPiiUniqueWarning({ type: 'email' }, natural, opts)).toBe('');
  });
  it('the html helpers escape what they print and say that the examples use a sample key', () => {
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const h = new Function('esc', `${B.slice(B.indexOf('function bldPiiOptionHelpHtml'), B.indexOf('// The hover of an option, with the example taken from THIS field'))}\nreturn { bldPiiOptionHelpHtml, bldPiiGuideHtml };`)(esc);
    const opts = api.bldPiiTreatmentOptions('string');
    const html = h.bldPiiGuideHtml([...opts, ...opts]);   // a treatment offered by two rows is listed once
    expect(html.match(/class="ds-pii-guide-row"/g).length).toBe(opts.length);
    expect(html).toContain(`What each treatment does (${opts.length})`);
    expect(html).toContain('The examples are computed with a sample key.');
    expect(h.bldPiiGuideHtml([])).toBe('');
    expect(h.bldPiiOptionHelpHtml({ how: 'a <b>', example: 'x → <y>', caveat: 'c' })).toBe('<b>How it works.</b> a &lt;b><span class="ds-pii-guide-ex"><b>Example</b> x → &lt;y></span><span class="ds-pii-guide-note">c</span>');
    expect(h.bldPiiOptionHelpHtml(undefined)).toBe('');
  });
  it('the styles exist and take their colours from the theme variables', () => {
    for (const c of ['.ds-pii-guide-ex', '.ds-pii-guide-note', '.ds-pii-guide-row', '.ds-pii-sug-uniq']) expect(CSS, c).toContain(c);
    const added = CSS.slice(CSS.indexOf('/* 2026-12-11 — what each treatment does'), CSS.indexOf('.ds-pii-field-prev-hd'));
    expect(added.length).toBeGreaterThan(200);
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,6}\b|rgb\(/);
  });
});
