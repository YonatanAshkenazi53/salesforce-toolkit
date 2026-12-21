// Owner 2026-12-21: "We must ensure both pii and dry run are accurate". Read back live the same day: a scrubbed note
// kept the record's own first name and its tax ID, both blended in their own fields. The note now takes the values
// those fields were given.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction, extractFunctions } from './extract.mjs';

const mark = extractFunction('background.js', 'sftkPiiOwnMark');
const fill = extractFunction('background.js', 'sftkPiiOwnFill');
const run = (t, pairs, max) => { const m = mark(t, pairs); return fill(m.text, m.fills, max); };

describe('the record own values inside its free text', () => {
  it('a name is replaced as a whole word, capitals ignored, never inside another word', () => {
    expect(run('Call Dana or DANA. Danann stays.', [{ src: 'Dana', to: 'Frank' }])).toBe('Call Frank or Frank. Danann stays.');
  });
  it('a name under 3 letters is left alone', () => {
    expect(run('Al and Jo.', [{ src: 'Al', to: 'ZZ' }])).toBe('Al and Jo.');
  });
  it('a Hebrew name is found', () => {
    expect(run('דנה לוי התקשרה', [{ src: 'דנה', to: 'גבריאל' }, { src: 'לוי', to: 'וינר' }])).toBe('גבריאל וינר התקשרה');
  });
  it('a number is found with or without its separators', () => {
    expect(run('Card 4242 4242 4242 4242 on file', [{ src: '4242424242424242', to: '4572306809794242' }])).toBe('Card 4572306809794242 on file');
    expect(run('Tax ID 98-7654321 / 987654321.', [{ src: '98-7654321', to: 'd0mked' }])).toBe('Tax ID d0mked / d0mked.');
  });
  it('a number is not found inside a longer one, and a short number is left alone', () => {
    expect(run('ref 1987654321', [{ src: '98-7654321', to: 'X' }])).toBe('ref 1987654321');
    expect(run('100 units', [{ src: 100, to: '7' }])).toBe('100 units');
  });
  it('an e-mail is found as written, capitals ignored', () => {
    expect(run('Mail Dana.Levi@Example.com', [{ src: 'dana.levi@example.com', to: 'a@masked.invalid' }])).toBe('Mail a@masked.invalid');
  });
  it('an emptied field leaves nothing, and the result fits the field', () => {
    expect(run('SSN 123-45-6789.', [{ src: '123-45-6789', to: '' }])).toBe('SSN .');
    expect(run('Call Dana', [{ src: 'Dana', to: 'Bartholomew' }], 9)).toBe('Call Bart');
  });
  it('nothing of the record in the text: no mark', () => {
    expect(mark('No personal data in this note.', [{ src: 'Tamar', to: 'Daniela' }])).toEqual({ text: 'No personal data in this note.', fills: [] });
  });
  it('the two copies of the engine hold the same code', () => {
    const cut = f => { const s = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'); const a = s.indexOf('function sftkPiiOwnMark('); return s.slice(a, s.indexOf('\n}\n', s.indexOf('function sftkPiiOwnFill(')) + 3); };
    expect(cut('sftk-pii.js')).toBe(cut('background.js'));
    expect(readFileSync(new URL('../sftk-pii.js', import.meta.url), 'utf8')).toContain('globalThis.sftkPiiOwnMark         = sftkPiiOwnMark;');
  });
});

describe('sftkPiiMaskRows: a scrubbed note agrees with the record own blended fields', () => {
  const LIB = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue', 'sftkPiiPatternList', 'sftkPiiNameLists', 'sftkPiiIlIdValid', 'sftkPiiLuhn', 'sftkPiiPatternFormat',
    'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue', 'sftkPiiPersona',
    'sftkPiiPersonaSeed', 'sftkPiiDomainSeed', 'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits', 'sftkPiiDateShift',
    'sftkPiiFindSpans', 'sftkPiiPatternListV2', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText', 'sftkPiiOwnMark', 'sftkPiiOwnFill', 'sftkPiiMaskRows'];
  const E = extractFunctions('background.js', LIB);
  const S = { type: 'string', length: 80 }, T = { type: 'textarea', length: 255 };
  const rules = {
    FirstName: { rule: { strategy: 'pattern', pattern: 'first-name' }, desc: S },
    Email: { rule: { strategy: 'pattern', pattern: 'email' }, desc: { type: 'email', length: 80 } },
    Tax__c: { rule: { strategy: 'hash' }, desc: S },
    Note__c: { rule: { strategy: 'pattern', pattern: 'scrub' }, desc: T },
  };
  const SALT = 'a'.repeat(64);
  it('the first name, the e-mail and the tax ID of the note are the ones the fields were given', async () => {
    const rec = { Id: '00Q000000000001', FirstName: 'Dana', LastName: 'Levi', Email: 'dana.levi@example.com', Tax__c: '98-7654321', Note__c: 'Call Dana at dana.levi@example.com. Tax ID 98-7654321. Other: omer@example.net' };
    const out = await E.sftkPiiMaskRows([rec], 'Lead', rules, SALT, null, null, null);
    const row = out.rows[0], note = row.Note__c.value;
    expect(note).not.toContain('Dana');
    expect(note).not.toContain('98-7654321');
    expect(note).not.toContain('example.com');
    expect(note).not.toContain('omer@example.net');          // the scrub still blends what it knows by shape
    expect(note).toContain(`Call ${row.FirstName.value} at ${row.Email.value}. Tax ID ${row.Tax__c.value}.`);
    expect(row.Note__c.action).toBe('hashed');
    expect(note).not.toMatch(/[\uE000\uE001]/);
  });
  it('a note with nothing of the record and no span is counted unchanged, as before', async () => {
    const rec = { Id: '00Q000000000002', FirstName: 'Tamar', LastName: 'Shapiro', Email: 't@example.com', Tax__c: null, Note__c: 'No personal data in this note.' };
    const out = await E.sftkPiiMaskRows([rec], 'Lead', rules, SALT, null, null, null);
    expect(out.rows[0].Note__c).toMatchObject({ value: 'No personal data in this note.', action: 'kept' });
    expect(out.byField.Note__c.unchanged).toBe(1);
  });
  it('a note that only repeats the name is counted blended, not unchanged', async () => {
    const rec = { Id: '00Q000000000003', FirstName: 'Maya', LastName: 'Friedman', Email: null, Tax__c: null, Note__c: 'Maya prefers mornings.' };
    const out = await E.sftkPiiMaskRows([rec], 'Lead', rules, SALT, null, null, null);
    expect(out.rows[0].Note__c.value).toBe(`${out.rows[0].FirstName.value} prefers mornings.`);
    expect(out.byField.Note__c).toMatchObject({ blended: 1, unchanged: 0 });
  });
});
