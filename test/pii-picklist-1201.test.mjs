// 2026-12-01, the owner on the data blending of a Contact: Salutation offered only "write empty" — a picklist had no
// blended value of its own. Now: another ACTIVE value of the field's own list, the same one every time, never the
// original.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const NAMES = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue', 'sftkPiiSuggest',
  'sftkPiiPatternList', 'sftkPiiIlIdValid', 'sftkPiiLuhn', 'sftkPiiDetectPattern', 'sftkPiiPatternFormat', 'sftkPiiNameLists',
  'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiPersona', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue', 'sftkPiiPersonaSeed', 'sftkPiiDomainSeed',
  'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits', 'sftkPiiDateShift',
  'sftkPiiFindSpans', 'sftkPiiPatternListV2', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText', 'sftkPiiAudit'];
const pii = extractFunctions('sftk-pii.js', NAMES);
const SALT = 'a3f1c9d200aa11bb22cc33dd44ee55ff';
const SAL = { type: 'picklist', length: 40, picklistValues: [
  { value: 'Mr.', active: true }, { value: 'Ms.', active: true }, { value: 'Mrs.', active: true }, { value: 'Dr.', active: true },
  { value: 'Prof.', active: true }, { value: 'Mx.', active: true }, { value: 'Sir', active: false }] };
const RULE = { strategy: 'pattern', pattern: 'picklist-pick' };
const mask = (v, desc) => pii.sftkPiiMaskValue(v, desc, SALT, RULE, null);

describe('a picklist value', () => {
  it('becomes another active value of the same list, never itself, never an inactive one', async () => {
    for (const v of ['Mr.', 'Ms.', 'Mrs.', 'Dr.', 'Prof.', 'Mx.']) {
      const r = await mask(v, SAL);
      expect(r.action).toBe('hashed');
      expect(['Mr.', 'Ms.', 'Mrs.', 'Dr.', 'Prof.', 'Mx.']).toContain(r.value);
      expect(r.value).not.toBe(v);
      expect(r.value).not.toBe('Sir');
    }
  });
  it('the same value gives the same one every time; another salt may give another', async () => {
    expect((await mask('Mr.', SAL)).value).toBe((await mask('Mr.', SAL)).value);
  });
  it('a value that is no longer in the list still lands on one that is', async () => {
    expect(['Mr.', 'Ms.', 'Mrs.', 'Dr.', 'Prof.', 'Mx.']).toContain((await mask('Sir', SAL)).value);
  });
  it('an empty value stays empty', async () => {
    expect(await mask('', SAL)).toEqual({ value: '', action: 'kept' });
    expect(await mask(null, SAL)).toEqual({ value: null, action: 'kept' });
  });
  it('nothing to choose from — one value, or no list read — is written empty and counted, never kept', async () => {
    expect(await mask('Mr.', { type: 'picklist', picklistValues: [{ value: 'Mr.', active: true }] })).toEqual({ value: null, action: 'nulled' });
    expect(await mask('Mr.', { type: 'picklist' })).toEqual({ value: null, action: 'nulled' });
  });
});

describe('the builder offers it', () => {
  const B = read('studio-builder.js');
  const api = new Function(`${read('sftk-pii.js')}\n${B.slice(B.indexOf('function bldPiiTreatmentOptions'), B.indexOf('// A rule from a treatment value, and back.'))}\nreturn { bldPiiTreatmentOptions };`)();
  it('a picklist: another value of the list first, then write empty — with what each does and an example', () => {
    const o = api.bldPiiTreatmentOptions('picklist');
    expect(o.map(x => x.value)).toEqual(['picklist-pick', 'null']);
    for (const x of o) expect(x.title).toMatch(/\S.{30,} Example: \S/);
  });
  it('the note says what a restricted target list can do', () => {
    expect(pii.sftkPiiPatternListV2().find(p => p.id === 'picklist-pick').caveat).toMatch(/restricted, a run chooses only among the values the target accepts/);
  });
});
