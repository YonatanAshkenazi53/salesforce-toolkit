// 2026-12-01 — the next steps of data blending (owner: "I take all the suggestions"):
//  1. the run's cache no longer keeps values bound to one record, and is bounded;
//  2. a covered field is blended against what its TARGET field accepts, and a unique target field is checked;
//  3. related fields agree: a title follows the blended first name; a postal code keeps its area;
//  4. a report per field;
//  5. every long text field is offered, with one button that writes them all empty.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LIB = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue', 'sftkPiiSuggest',
  'sftkPiiPatternList', 'sftkPiiIlIdValid', 'sftkPiiLuhn', 'sftkPiiDetectPattern', 'sftkPiiPatternFormat', 'sftkPiiNameLists',
  'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiPersona', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue', 'sftkPiiPersonaSeed', 'sftkPiiDomainSeed',
  'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits', 'sftkPiiDateShift',
  'sftkPiiFindSpans', 'sftkPiiPatternListV2', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText', 'sftkPiiAudit', 'sftkPiiTreatmentForDetected',
  'sftkPiiDescForTarget', 'sftkPiiReportLines'];
const pii = extractFunctions('sftk-pii.js', LIB);
const eng = extractFunctions('background.js', [...LIB, 'sftkPiiMaskRows']);
const SALT = 'a3f1c9d200aa11bb22cc33dd44ee55ff';
const D = (type, length, extra) => ({ type, length, createable: true, ...extra });
const P = pattern => ({ strategy: 'pattern', pattern });
const SAL = D('picklist', 40, { picklistValues: ['Mr.', 'Ms.', 'Mrs.', 'Dr.', 'Prof.', 'Mx.'].map(value => ({ value, active: true })) });

describe('both copies of the library hold the new functions, letter for letter', () => {
  const slice = (file, name) => { const s = read(file); const m = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(s); return s.slice(m.index, s.indexOf('\n}', m.index) + 2); };
  it('every function of the library', () => { for (const n of LIB) expect(slice('background.js', n), n).toBe(slice('sftk-pii.js', n)); });
});

describe('1. what the cache of a run holds', () => {
  const recs = n => Array.from({ length: n }, (_, i) => ({ FirstName: 'F' + i, LastName: 'L' + i, Email: `u${i}@x.com`, MailingCity: 'City' + (i % 7), Description: `mail a${i}@x.com`, AccountId: '001' + (i % 5) }));
  const rules = { FirstName: { desc: D('string', 40), rule: P('first-name') }, LastName: { desc: D('string', 80), rule: P('last-name') },
    Email: { desc: D('email', 80), rule: P('email-person') }, MailingCity: { desc: D('string', 40), rule: P('city') }, Description: { desc: D('textarea', 32000), rule: P('scrub') } };
  it('a name or an e-mail bound to its record, and a free text, are not kept; a shared value is', async () => {
    const cache = new Map();
    const r = await eng.sftkPiiMaskRows(recs(300), 'Contact', rules, SALT, cache);
    expect(cache.size).toBe(7);                                   // the seven cities, nothing else
    expect(r.counts.hashed).toBe(300 * 5);
  });
  it('the values written are the same with and without a cache', async () => {
    const a = await eng.sftkPiiMaskRows(recs(40), 'Contact', rules, SALT, new Map());
    const b = await eng.sftkPiiMaskRows(recs(40), 'Contact', rules, SALT, null);
    expect(a.rows.map(x => Object.values(x).map(v => v.value))).toEqual(b.rows.map(x => Object.values(x).map(v => v.value)));
  });
  it('the cache never grows past its limit — the oldest entry leaves first', async () => {
    const src = read('background.js');
    expect(src).toContain('const SFTK_PII_CACHE_MAX = 50000;');
    expect(src).toContain('if (cache.size >= SFTK_PII_CACHE_MAX) cache.delete(cache.keys().next().value);');
  });
});

describe('2. blended against what the target field accepts', () => {
  it('the shorter length wins; a longer or absent target length changes nothing', () => {
    const s = D('string', 255);
    expect(pii.sftkPiiDescForTarget(s, D('string', 10)).length).toBe(10);
    expect(pii.sftkPiiDescForTarget(s, D('string', 300))).toBe(s);
    expect(pii.sftkPiiDescForTarget(s, null)).toBe(s);
  });
  it('a restricted target list narrows the choice to the values it holds; an open list does not', async () => {
    const tgt = D('picklist', 40, { restrictedPicklist: true, picklistValues: [{ value: 'Mr.', active: true }, { value: 'Ms.', active: true }, { value: 'Dr.', active: false }] });
    const fit = pii.sftkPiiDescForTarget(SAL, tgt);
    expect(fit.picklistValues.map(v => v.value)).toEqual(['Mr.', 'Ms.']);
    for (const v of ['Mr.', 'Ms.', 'Mrs.', 'Dr.', 'Prof.', 'Mx.']) expect(['Mr.', 'Ms.']).toContain((await pii.sftkPiiMaskValue(v, fit, SALT, P('picklist-pick'), null)).value);
    expect(pii.sftkPiiDescForTarget(SAL, D('picklist', 40, { restrictedPicklist: false, picklistValues: [{ value: 'Mr.', active: true }] }))).toBe(SAL);
  });
  it('the run fits every covered field to its target field before blending', () => {
    expect(read('background.js')).toContain('if (td) piiRules[fn] = { ...piiRules[fn], desc: sftkPiiDescForTarget(piiRules[fn].desc, td) };');
  });
  const { sftkPiiFitPlanToTarget } = extractFunctions('studio-transfer.js', ['sftkPiiFitPlanToTarget'], { 'sftk-pii.js': ['sftkPiiDescForTarget'] });
  const plan = fields => ({ fields });
  it('a unique target field: a fixed value is an error, a short list is a warning, a pseudonym is fine — each with what to do', () => {
    const tgt = [D('string', 80, { name: 'Code__c', unique: true }), D('string', 80, { name: 'Nick__c', unique: true }), D('string', 80, { name: 'Key__c', unique: true })];
    const notes = sftkPiiFitPlanToTarget(plan({ Code__c: { rule: { strategy: 'fixed', value: 'x' }, desc: D('string', 80) }, Nick__c: { rule: P('first-name'), desc: D('string', 80) },
      Key__c: { rule: { strategy: 'hash' }, desc: D('string', 80) } }), null, tgt);
    expect(notes.map(n => n.level)).toEqual(['err', 'warn']);
    expect(notes[0].text).toMatch(/^Code__c: the target field is unique .* DUPLICATE_VALUE\. Give the field the pseudonym treatment/);
    expect(notes[1].text).toMatch(/^Nick__c: .* short list \(first names\).* Give the field the pseudonym treatment/);
  });
  it('a field mapped to another name is checked on that name, and a field mapped away is not checked', () => {
    const tgt = [D('string', 20, { name: 'Other__c', unique: true })];
    const p = plan({ A__c: { rule: { strategy: 'fixed', value: 'x' }, desc: D('string', 80) }, B__c: { rule: { strategy: 'fixed', value: 'x' }, desc: D('string', 80) } });
    const notes = sftkPiiFitPlanToTarget(p, { A__c: 'Other__c', B__c: null }, tgt);
    expect(notes.length).toBe(1);
    expect(p.fields.A__c.desc.length).toBe(20);
  });
  it('a restricted list with nothing else to choose says the field is written empty, and what to do', () => {
    const tgt = [D('picklist', 40, { name: 'Salutation', restrictedPicklist: true, picklistValues: [{ value: 'Mr.', active: true }] })];
    const notes = sftkPiiFitPlanToTarget(plan({ Salutation: { rule: P('picklist-pick'), desc: SAL } }), null, tgt);
    expect(notes[0]).toMatchObject({ level: 'warn' });
    expect(notes[0].text).toMatch(/written empty\. Add the values to the target's list, or give the field a fixed value\./);
  });
});

describe('3. related fields agree', () => {
  it('every first name has its m / f / u, in both lists', () => {
    const L = pii.sftkPiiNameLists(), H = pii.sftkPiiNameListsHe();
    expect(L.firstG.length).toBe(L.first.length);
    expect(H.firstG.length).toBe(H.first.length);
    expect(L.firstG).toMatch(/^[mfu]+$/); expect(H.firstG).toMatch(/^[mfu]+$/);
    expect(L.firstG[L.first.indexOf('David')]).toBe('m'); expect(L.firstG[L.first.indexOf('Sarah')]).toBe('f'); expect(L.firstG[L.first.indexOf('Tal')]).toBe('u');
  });
  it('a title beside a blended first name follows the new name', async () => {
    const rules = { FirstName: { desc: D('string', 40), rule: P('first-name') }, Salutation: { desc: SAL, rule: P('picklist-pick') } };
    const L = pii.sftkPiiNameLists();
    const recs = Array.from({ length: 200 }, (_, i) => ({ FirstName: 'Zed' + i, LastName: 'Q' + i, Salutation: ['Mr.', 'Ms.', 'Mrs.', 'Dr.'][i % 4] }));
    const out = await eng.sftkPiiMaskRows(recs, 'Contact', rules, SALT, new Map());
    const seen = { m: 0, f: 0, u: 0 };
    out.rows.forEach(row => {
      const g = L.firstG[L.first.indexOf(row.FirstName.value)], t = row.Salutation.value;
      seen[g]++;
      if (g === 'm') expect(t).toBe('Mr.');
      else if (g === 'f') expect(['Ms.', 'Mrs.']).toContain(t);
      else expect(['Dr.', 'Prof.', 'Mx.']).toContain(t);
    });
    expect(seen.m && seen.f && seen.u).toBeTruthy();
  });
  it('without a blended first name a title is simply another value, never itself', async () => {
    const out = await eng.sftkPiiMaskRows([{ FirstName: 'Real', LastName: 'Name', Salutation: 'Mr.' }], 'Contact', { Salutation: { desc: SAL, rule: P('picklist-pick') } }, SALT, new Map());
    expect(out.rows[0].Salutation.value).not.toBe('Mr.');
  });
  it('a list that holds no title is not touched by the name', async () => {
    const IND = D('picklist', 40, { picklistValues: ['Banking', 'Energy', 'Retail'].map(value => ({ value, active: true })) });
    const out = await eng.sftkPiiMaskRows([{ FirstName: 'A', LastName: 'B', Kind__c: 'Banking' }], 'Contact', { FirstName: { desc: D('string', 40), rule: P('first-name') }, Kind__c: { desc: IND, rule: P('picklist-pick') } }, SALT, new Map());
    expect(['Energy', 'Retail']).toContain(out.rows[0].Kind__c.value);
  });
  const fmt = async (v, id) => pii.sftkPiiPatternFormatV2(await pii.sftkPiiHashHex(v, SALT), id, D('string', 20), v, null, null);
  it('a postal code keeps its area and changes the rest, never itself', async () => {
    for (const v of ['78767', '27215', '6100000', '10001']) { const o = await fmt(v, 'postal-area'); expect(o.slice(0, 3)).toBe(v.slice(0, 3)); expect(o).not.toBe(v); expect(o.length).toBe(v.length); expect(o).toMatch(/^\d+$/); }
    const zip4 = await fmt('78767-1234', 'postal-area'); expect(zip4).toMatch(/^78767-\d{4}$/); expect(zip4).not.toBe('78767-1234');
    const uk = await fmt('SW1A 1AA', 'postal-area'); expect(uk).toMatch(/^SW1A \d[A-Z]{2}$/); expect(uk).not.toBe('SW1A 1AA');
    expect(await fmt('k1a 0b1', 'postal-area')).toMatch(/^k1a \d[a-z]\d$/);
    expect(await fmt('123', 'postal-area')).not.toBe('123');
    expect(await fmt('78767', 'postal-area')).toBe(await fmt('78767', 'postal-area'));
  });
  it('the builder offers it for a text field, and the list says what it keeps', () => {
    const B = read('studio-builder.js');
    const api = new Function(`${read('sftk-pii.js')}\n${B.slice(B.indexOf('function bldPiiTreatmentOptions'), B.indexOf('// A rule from a treatment value, and back.'))}\nreturn { bldPiiTreatmentOptions };`)();
    const o = api.bldPiiTreatmentOptions('string').find(x => x.value === 'postal-area');
    expect(o.label).toContain('Postal code, same area');
    expect(o.title).toMatch(/The opening part, which names the area, stays/);
  });
});

describe('4. the report per field', () => {
  it('counts blended, written empty, fixed, empty in the source and left as written', async () => {
    const rules = { Email: { desc: D('email', 80), rule: P('email') }, Birthdate: { desc: D('date', 0), rule: { strategy: 'hash' } }, Tag__c: { desc: D('string', 20), rule: { strategy: 'fixed', value: 'x' } },
      Description: { desc: D('textarea', 32000), rule: P('scrub') } };
    const recs = [{ Email: 'a@b.com', Birthdate: '1990-01-01', Tag__c: 't', Description: 'nothing here' }, { Email: '', Birthdate: null, Tag__c: 'u', Description: 'mail me a@b.com' }];
    const r = await eng.sftkPiiMaskRows(recs, 'Contact', rules, SALT, new Map());
    expect(r.byField.Email).toEqual({ blended: 1, emptied: 0, fixed: 0, blank: 1, unchanged: 0 });
    expect(r.byField.Birthdate).toEqual({ blended: 0, emptied: 1, fixed: 0, blank: 1, unchanged: 0 });
    expect(r.byField.Tag__c).toEqual({ blended: 0, emptied: 0, fixed: 2, blank: 0, unchanged: 0 });
    expect(r.byField.Description).toEqual({ blended: 1, emptied: 0, fixed: 0, blank: 0, unchanged: 1 });
    expect(pii.sftkPiiReportLines(r.byField, 2)).toEqual([
      'Birthdate: 1 written empty, 1 empty in the source of 2',
      'Description: 1 blended, 1 left as written (nothing found in the text) of 2',
      'Email: 1 blended, 1 empty in the source of 2',
      'Tag__c: 2 set to the fixed value of 2']);
  });
  it('the run writes the lines to its log and keeps the counts in the summary; History shows them', () => {
    const G = read('background.js');
    expect(G).toContain('for (const ln of sftkPiiReportLines(piiRows.byField, recs.length)) diagnostics.push(`${objType}: 🎭 ${ln}`);');
    expect(G).toContain('maskedByField: piiRows.byField, maskedOf: recs.length');
    expect(read('studio-reconcile.js')).toContain('maskedByField: sum.maskedByField, maskedOf: sum.maskedOf');
    expect(read('studio-history.js')).toContain('sftkPiiReportLines(s.maskedByField, s.maskedOf)');
  });
});

describe('5. free text', () => {
  it('every long text field over 255 characters is offered and marked; a 255 text area is not', () => {
    const s = pii.sftkPiiSuggest('Case', [D('textarea', 32000, { name: 'Description' }), D('textarea', 256, { name: 'Note__c' }), D('textarea', 255, { name: 'Short__c' })], {}, null);
    expect(s.map(x => [x.field, x.freeText, x.pattern, x.sure])).toEqual([['Description', true, 'scrub', false], ['Note__c', true, 'scrub', false]]);
  });
  it('one button ticks every long text field and sets it to be written empty; the title says how to keep one', () => {
    const B = read('studio-builder.js');
    expect(B).toContain('id="dsPiiSugStrict"');
    expect(B).toContain('To keep the text of one field, set it back to “Free text: replace what looks like PII”, or untick it.');
    expect(B).toContain("if (cb.dataset.piiFree !== '1') continue;");
    expect(B).toContain("if (sel.value !== 'null') { sel.value = 'null'; sel.dispatchEvent(new Event('change')); }");
  });
});

// Found by the live run of 100,000 records with a blended Number (2026-12-01): all 100,000 were written, the page
// said 94 — Salesforce echoes a number of 10,000,000 and more in exponent form, and the rows were not found again.
describe('a Bulk result row is found again when Salesforce echoes a number in exponent form', () => {
  const K = extractFunctions('background.js', ['sftkCorrelateBulkResults', 'sftkBulkKeyNorm']);
  it('"5532472888" uploaded, "5.532472888E9" echoed: the same value', () => {
    expect(K.sftkBulkKeyNorm('5.532472888E9')).toBe(K.sftkBulkKeyNorm('5532472888'));
    expect(K.sftkBulkKeyNorm('1.5E-3')).toBe(K.sftkBulkKeyNorm('0.0015'));
    expect(K.sftkBulkKeyNorm('E9')).toBe('E9');
  });
  // the same live run: 20 of 2,000 pseudonym numbers happened to carry a valid Israeli ID check digit and the audit
  // called them findings in a field "the policy does not cover" — a pseudonym is the policy's own value, as a pattern is
  it('the audit after the write counts a pseudonym field as the policy\'s own, like a pattern field', () => {
    expect(readFileSync(new URL('../background.js', import.meta.url), 'utf8')).toContain("(piiRules[fn].rule.strategy === 'pattern' || piiRules[fn].rule.strategy === 'hash')).map(fn => (node.fieldMappings");
  });
  it('every uploaded row gets its own answer', () => {
    const up = [{ Name: 'A', Amount__c: '5532472888' }, { Name: 'B', Amount__c: '75000' }];
    const out = K.sftkCorrelateBulkResults(up, ['Name', 'Amount__c'], [{ sf__Id: 'a001', Name: 'A', Amount__c: '5.532472888E9' }, { sf__Id: 'a002', Name: 'B', Amount__c: '75000.0' }], []);
    expect(out.map(r => [r.id, r.success])).toEqual([['a001', true], ['a002', true]]);
  });
});
