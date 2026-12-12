// 2026-12-09 - records written with data blending read Changed on every later scan (found live 2026-11-21, again
// 2026-11-26): the scan compared the source's real value with the target's blended one. Now the background says what
// a run WOULD write for the matched source rows, and the scan compares that; the update path writes the same values.
// Live (vsrc -> vtgt, three Contacts, FirstName / LastName / Email blended): after the run 3 Synced (was 3 Changed);
// a changed first name reads Changed; the update writes it; 3 Synced again.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const BG = read('background.js'), SCAN = read('studio-scan.js'), REC = read('studio-reconcile.js');
const S = extractFunctions('studio-scan.js', ['sftkScanPiiCovered']);

describe('which fields of an object the blending covers', () => {
  it('reads the policy by object, whatever the case, and skips a rule that was removed', () => {
    const pol = { 'Contact.FirstName': { strategy: 'hash' }, 'contact.Email': { strategy: 'null' }, 'Contact.Phone': null, 'Account.Name': { strategy: 'hash' } };
    expect(S.sftkScanPiiCovered(pol, 'Contact')).toEqual(['firstname', 'email']);
    expect(S.sftkScanPiiCovered(pol, 'Lead')).toEqual([]);
    expect(S.sftkScanPiiCovered(null, 'Contact')).toEqual([]);
  });
});

describe('the row the run would see', () => {
  // extractFunctions needs the constant the function reads
  const src = /const SFTK_PII_PERSONA_FIELDS = [^\n]+\n/.exec(BG)[0] + /function sftkPiiRunShapedRow\(row, copyFields\) \{[\s\S]*?\n\}/.exec(BG)[0];
  const shaped = new Function(src + '; return sftkPiiRunShapedRow;')();
  it('drops a persona field the run never reads, and the Account relationship a scan carries', () => {
    const row = { Id: '003', FirstName: 'Dana', LastName: 'Levi', Name: 'Dana Levi', AccountId: '001', Company: 'x', Account: { Name: 'Acme' }, Email: 'a@b.c' };
    const out = shaped(row, new Set(['FirstName', 'LastName', 'AccountId', 'Email']));
    expect(out).toEqual({ Id: '003', FirstName: 'Dana', LastName: 'Levi', AccountId: '001', Email: 'a@b.c' });
    expect(row.Name).toBe('Dana Levi');   // the caller's row is not touched
  });
  it('the name field stays in when the run reads it: it is part of the seed of the blended name', () => {
    // measured live 2026-12-09: without Name the three Contacts got other names than the run gave them
    expect(BG).toContain("const nameFld = (descRes.fields.find(f => f && f.nameField) || {}).name || null;\n  if (nameFld) copy.add(nameFld);");
    expect(BG).toContain('if (nameFld && !fields.includes(nameFld)) fields.push(nameFld);');   // the run's side of the same fact
  });
});

describe('the background step', () => {
  it('uses the run\'s own engine, rules and table of names, and saves nothing', () => {
    const i = BG.indexOf('async function sftkPiiBlendRows('), body = BG.slice(i, BG.indexOf('\n}\n', i));
    expect(body).toContain('sftkPiiRulesForObject(policy, objType, descRes.fields)');
    expect(body).toContain('buildCopyFields(descRes)');
    expect(body).toContain("'sftk_pii_names_' + (await sftkPiiHashHex('names-table', salt)).slice(0, 12) + '_' + sftkOrgKey(tgtOrgUrl)");
    expect(body).toContain('await sftkPiiMaskRows(shaped, objType, rules, String(salt), new Map(), reg)');
    expect(body).not.toContain('storage.local.set');
  });
  it('is a message of the dispatcher', () => {
    expect(BG).toContain("SFTK_PII_BLEND_ROWS:         { required: ['orgUrl', 'sid', 'objType', 'recs'] },");
    expect(BG).toContain("case 'SFTK_PII_BLEND_ROWS':");
  });
});

describe('the scan compares what the run would write', () => {
  it('both compare loops read the source side through the blended row', () => {
    expect(SCAN).toContain("if (String(cp.srcExtract(_cmpSrc(sr)) ?? '') !== String(cp.tgtExtract(tr) ?? '')) {");
    expect(SCAN).toContain("if (String(p.srcExtract(_cmpSrc(sr)) ?? '') !== String(p.tgtExtract(tr) ?? '')) {");
    expect(SCAN).not.toContain("String(cp.srcExtract(sr) ?? '') !== String(cp.tgtExtract(tr) ?? '')");
  });
  it('only matched rows are sent, and only when a compared field is blended', () => {
    expect(SCAN).toContain("const _piiCmp = _piiCov.length && profile?.piiSalt ? comparePlan.filter(cp => _piiCov.includes(String(cp.srcField).toLowerCase())).map(cp => cp.srcField) : [];");
    expect(SCAN).toContain('for (const [k, sr] of srcByKey) if (tgtByKey.has(k) && !_plain.has(String(sr.Id))) matched.push(sr);');   // a record marked as not blended is compared as the source holds it (2026-12-11)
  });
  it('the source read carries the fields a blended name is made from', () => {
    expect(SCAN).toContain("...(side === 'src' && _piiCov.length ? ['FirstName', 'LastName', 'Name', 'AccountId', 'Company'].filter(f => srcTypes.has(f)) : [])");
  });
  it('a step that fails is said, with what to do', () => {
    expect(SCAN).toContain('may read Changed although nothing changed. Scan again;');
  });
});

describe('an update writes what the insert wrote', () => {
  it('the update path asks the same step and falls back to its own blending only when that fails, saying so', () => {
    expect(REC).toContain("const m = pb && pb[sf] ? pb[sf] : await sftkPiiMaskValue(v, descByLower[sf.toLowerCase()] || {}, profile.piiSalt, piiRule);");
    expect(REC).toContain('To put that right, run this update again once the source org answers');
  });
});
