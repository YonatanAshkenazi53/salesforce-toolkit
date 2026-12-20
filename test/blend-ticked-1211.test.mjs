// 2026-12-11 - data blending for the marked records only, next to blending all (owner 2026-12-01, on the Insert and
// Changed lists of the Deploy page). A rule covers a field for every record of its object; each row now carries a mark
// of its own, apart from the tick that puts it in the run. profile.piiPlain = { [org key of the target]: [source ids] }
// holds the records marked as NOT blended, and the run, the dry run, an update and the scan's compare read that one
// list: such a record is written with its real values and is compared with them afterwards.
// Not run against an org yet (the coordinator's live checks are in the report of this change).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BG = read('background.js'), SCAN = read('studio-scan.js'), REC = read('studio-reconcile.js'), DEP = read('studio-deploy.js');
const R = extractFunctions('studio-reconcile.js', ['sftkRecPiiPlain', 'sftkRecPiiPlainMark', 'sftkRecPiiPlainCount', 'sftkRecPiiPlainLine']);
const D = extractFunctions('studio-deploy.js', ['sftkDepBlendOnlyTicked']);
const LIB = ['sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue', 'sftkPiiPatternFormat', 'sftkPiiNameLists',
  'sftkPiiHasHebrew', 'sftkPiiNameListsHe', 'sftkPiiStreetLists', 'sftkPiiPersona', 'sftkPiiNameAt', 'sftkPiiClaim', 'sftkPiiRegPack', 'sftkPiiRegUnpack', 'sftkPiiOwnValuePattern', 'sftkPiiRehash', 'sftkPiiClaimValue',
  'sftkPiiPersonaSeed', 'sftkPiiDomainSeed', 'sftkPiiLuhnComplete', 'sftkPiiIbanValid', 'sftkPiiIbanMake', 'sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits',
  'sftkPiiDateShift', 'sftkPiiFindSpans', 'sftkPiiPatternFormatV2', 'sftkPiiScrubText'];
const E = extractFunctions('background.js', [...LIB, 'sftkPiiMaskRows', 'sftkPiiPlainOf', 'sftkPiiReportLines']);

const SALT = 'a3f1c9d200aa11bb22cc33dd44ee55ff';
const desc = (type, length) => ({ type, length, createable: true });
const P = pattern => ({ strategy: 'pattern', pattern });
const CONTACT = { FirstName: { desc: desc('string', 40), rule: P('first-name') }, LastName: { desc: desc('string', 80), rule: P('last-name') }, Email: { desc: desc('email', 80), rule: P('email-person') } };
const recs = () => [
  { Id: '003000000000001AAA', FirstName: 'Dana', LastName: 'Levi', Email: 'dana@acme.example' },
  { Id: '003000000000002AAA', FirstName: 'Omer', LastName: 'Katz', Email: 'omer@acme.example' },
  { Id: '003000000000003AAA', FirstName: 'Noa', LastName: 'Peretz', Email: '' },
];

describe('the list of records marked as not blended', () => {
  it('is read per target org; nothing marked is an empty set (every record blended, as before)', () => {
    const pp = { 'acme-uat': ['003A', '003B'], 'acme-dev': ['003C'] };
    expect([...R.sftkRecPiiPlain(pp, 'acme-uat')]).toEqual(['003A', '003B']);
    expect(R.sftkRecPiiPlain(pp, 'acme-prod').size).toBe(0);
    expect(R.sftkRecPiiPlain(undefined, 'acme-uat').size).toBe(0);
    expect(R.sftkRecPiiPlain(pp, '').size).toBe(0);
    expect(R.sftkRecPiiPlain({ 'acme-uat': 'not a list' }, 'acme-uat').size).toBe(0);
  });
  it('the engine reads the same list by the same key, and null when there is none', () => {
    const pp = { 'acme-uat': ['003A', '003B'] };
    expect([...E.sftkPiiPlainOf(pp, 'acme-uat')]).toEqual(['003A', '003B']);
    expect(E.sftkPiiPlainOf(pp, 'acme-dev')).toBe(null);
    expect(E.sftkPiiPlainOf({ 'acme-uat': [] }, 'acme-uat')).toBe(null);
    expect(E.sftkPiiPlainOf(null, 'acme-uat')).toBe(null);
  });
  it('a mark puts a record in or takes it out, never twice, and leaves the caller\'s list alone', () => {
    const list = ['003A'];
    expect(R.sftkRecPiiPlainMark(list, ['003B', '003A', '003B'], false)).toEqual(['003A', '003B']);
    expect(R.sftkRecPiiPlainMark(['003A', '003B'], ['003A'], true)).toEqual(['003B']);
    expect(R.sftkRecPiiPlainMark(['003A'], ['003A'], true)).toEqual([]);
    expect(R.sftkRecPiiPlainMark(undefined, ['003A', ''], false)).toEqual(['003A']);
    expect(list).toEqual(['003A']);
  });
});

describe('"Blend only the ticked" for one list', () => {
  it('the ticked records are blended and every other record of the list is not', () => {
    const out = D.sftkDepBlendOnlyTicked(['a', 'b', 'c', 'd'], new Set(['b', 'd', 'zz']));
    expect(out).toEqual({ blend: ['b', 'd'], plain: ['a', 'c'] });
  });
  it('nothing ticked changes nothing: it never marks a whole list as not blended by accident', () => {
    expect(D.sftkDepBlendOnlyTicked(['a', 'b'], new Set())).toEqual({ blend: [], plain: [] });
    expect(D.sftkDepBlendOnlyTicked(['a', 'b'], null)).toEqual({ blend: [], plain: [] });
    expect(D.sftkDepBlendOnlyTicked([], new Set(['a']))).toEqual({ blend: [], plain: [] });
  });
});

describe('the run-shaped rows', () => {
  it('a marked record keeps every value; the others are blended exactly as without any mark', async () => {
    const plain = new Set(['003000000000002AAA']);
    const all = await E.sftkPiiMaskRows(recs(), 'Contact', CONTACT, SALT, new Map(), {});
    const some = await E.sftkPiiMaskRows(recs(), 'Contact', CONTACT, SALT, new Map(), {}, plain);
    // the marked record: its own values, every one "kept", so every write path reads the source value
    expect(some.rows[1].FirstName).toEqual({ value: 'Omer', action: 'kept' });
    expect(some.rows[1].LastName).toEqual({ value: 'Katz', action: 'kept' });
    expect(some.rows[1].Email).toEqual({ value: 'omer@acme.example', action: 'kept' });
    // the others: blended, and with the very values a run without marks gives them
    for (const i of [0, 2]) for (const f of ['FirstName', 'LastName', 'Email']) expect(some.rows[i][f], `${i}.${f}`).toEqual(all.rows[i][f]);
    expect(some.rows[0].FirstName.action).toBe('hashed');
    expect(some.rows[0].FirstName.value).not.toBe('Dana');
    expect(some.plain).toBe(1);
    expect('plain' in all).toBe(false);   // a run without marks answers as it always did
  });
  it('is counted apart: never as blended, never as "nothing found in the text"', async () => {
    const some = await E.sftkPiiMaskRows(recs(), 'Contact', CONTACT, SALT, new Map(), {}, new Set(['003000000000002AAA', '003000000000003AAA']));
    expect(some.byField.FirstName).toEqual({ blended: 1, emptied: 0, fixed: 0, blank: 0, unchanged: 0, plain: 2 });
    expect(some.byField.Email).toEqual({ blended: 1, emptied: 0, fixed: 0, blank: 1, unchanged: 0, plain: 1 });   // record 3 holds no e-mail
    expect(some.counts).toEqual({ hashed: 3, nulled: 0, fixed: 0 });
    const lines = E.sftkPiiReportLines(some.byField, 3);
    expect(lines.find(l => l.startsWith('FirstName:'))).toBe('FirstName: 1 blended, 2 written with the real value (the record is marked as not blended) of 3');
  });
  it('a marked record takes no name from the table of names', async () => {
    const regAll = {}, regSome = {};
    await E.sftkPiiMaskRows(recs(), 'Contact', CONTACT, SALT, new Map(), regAll);
    await E.sftkPiiMaskRows(recs(), 'Contact', CONTACT, SALT, new Map(), regSome, new Set(['003000000000001AAA', '003000000000002AAA']));
    expect(regAll.lat.own.size).toBe(3);
    expect(regSome.lat.own.size).toBe(1);
  });
  it('every record marked: nothing is blended, and an id that is not in the run changes nothing', async () => {
    const ids = recs().map(r => r.Id);
    const none = await E.sftkPiiMaskRows(recs(), 'Contact', CONTACT, SALT, new Map(), {}, new Set(ids));
    expect(none.counts).toEqual({ hashed: 0, nulled: 0, fixed: 0 });
    expect(none.rows.every(row => Object.values(row).every(x => x.action === 'kept'))).toBe(true);
    const other = await E.sftkPiiMaskRows(recs(), 'Contact', CONTACT, SALT, new Map(), {}, new Set(['003000000000999AAA']));
    const all = await E.sftkPiiMaskRows(recs(), 'Contact', CONTACT, SALT, new Map(), {});
    expect(other.rows).toEqual(all.rows);
    expect('plain' in other).toBe(false);
  });
});

describe('the run honours the marks on every path', () => {
  const engine = BG.slice(BG.indexOf('const piiCache = new Map();'));
  it('the engine reads the list once per run, by the target of THIS run, and blends through it', () => {
    expect(engine).toContain("const piiPlain = (piiSalt && typeof sftkPiiPlainOf === 'function') ? sftkPiiPlainOf(profile.piiPlain, sftkOrgKey(tgtOrgUrl)) : null;");
    expect(engine).toContain('sftkPiiMaskRows(recs, objType, piiRules, piiSalt, piiCache, piiReg, piiPlain)');
  });
  it('says in the run log how many went out with real values, and what to do about it', () => {
    expect(engine).toContain("record(s) ${PROBE ? 'checked' : 'written'} with their real values — they are marked as not blended on the Deploy page. To blend them, press 🎭 on their rows there (or 🎭 Blend all) and update them.");
  });
  it('the audit after the write reads back the blended records only, and says how many it left out', () => {
    expect(engine).toContain('const written = transferredSourceIds.filter(id => !(piiPlain && piiPlain.has(String(id)))).map(id => idMap[id]).filter(Boolean);');
    expect(engine).toContain('are not part of the PII audit below. To have them blended and audited, press 🎭 on their rows on the Deploy page and update them.');
  });
  it('a typed value and the History label of a marked record are the real ones', () => {
    expect(engine).toContain('if (piiRules && !(piiPlain && piiPlain.has(String(r.Id))) && (piiRules[sf] ||');
    expect(engine).toContain('if (piiNamePartCovered && !(piiPlain && r0.Id && piiPlain.has(String(r0.Id)))) continue;');
  });
  it('the step that says what a run would write leaves a marked record as the source holds it', () => {
    // the scan and the update leave a marked record out before they ask, so the step itself is as it was
    const i = BG.indexOf('async function sftkPiiBlendRows('), body = BG.slice(i, BG.indexOf('\n}\n', i));
    expect(body).toContain('await sftkPiiMaskRows(shaped, objType, rules, String(salt), new Map(), reg)');
  });
  it('a lookup found by a covered field looks for a parent marked as not blended by its real value', () => {
    expect(engine).toContain('if (piiPlain) for (const [id, v] of srcAnchorMap) if (piiPlain.has(String(id))) anchorMap.set(id, v);');
    expect(BG).toContain('if (plainP) for (const [id, v] of anchors) if (plainP.has(String(id))) masked.map.set(id, v);');
  });
  it('the scan compares a marked record with its real values: it is not sent to be blended', () => {
    expect(SCAN).toContain("const _plain = (typeof sftkRecPiiPlain === 'function' && typeof _orgKey === 'function') ? sftkRecPiiPlain(profile.piiPlain, _orgKey(profile.targetOrg || '')) : new Set();");
    expect(SCAN).toContain('const matched = memRows.map(m => m.sr).filter(sr => !_plain.has(String(sr.Id)));');
    expect(SCAN).toContain('for (const [k, sr] of srcByKey) if (tgtByKey.has(k) && !_plain.has(String(sr.Id))) matched.push(sr);');
  });
  it('an update (and its dry run, the same function) writes the real values of a marked record', () => {
    const i = REC.indexOf('async function reconcileOverwrite('), body = REC.slice(i, REC.indexOf('\n}\n', i));
    expect(body).toContain('const rowsToSend = srcRecs.filter(sr => srcToTgt.get(sr.Id) && !piiPlain.has(String(sr.Id)));');
    expect(body).toContain("const piiRule = piiActive && !plainRow && sf !== 'RecordTypeId' ? piiRules[sf.toLowerCase()] : null;");
    expect(body).toContain('if (!plainRow && !sftkRecPersonOnlyField(objType, sr, sf) && sftkRecPiiEmptyWrites(piiActive, piiRules, sf)) {');
    expect(body).toContain("record(s) ${opts && opts.probe ? 'checked' : 'updated'} with their real values — they are marked as not blended.");
    // the dry run of the updates leaves through the same payloads, after them
    expect(body.indexOf('if (piiPlainN) warnings.push(')).toBeLessThan(body.indexOf('if (opts && opts.probe) return _recProbeUpdates('));
  });
  it('a run of the whole deployment from the Run page says it before the first write, with what to do', () => {
    const TR = read('studio-transfer.js');
    expect(TR).toContain("const nPlain = sftkRecPiiPlain(_transferProfile.piiPlain, _orgKey(_transferTgt.orgUrl || '')).size;");
    expect(TR).toContain('are marked as not blended for ${orgLabel(_transferTgt.orgUrl)}: those among them that this run carries are written with their real values. To blend them,');
    expect(TR.indexOf('const nPlain = sftkRecPiiPlain(')).toBeLessThan(TR.indexOf("type:             'SF_EXECUTE_PROFILE_TRANSFER'"));
  });
  it('the record window\'s own update of one record does too', () => {
    expect(SCAN).toContain("sftkRecPiiPlain(profile.piiPlain, _orgKey(profile.targetOrg || '')).has(String(srcId))) ? null : piiRules[String(p.srcField).toLowerCase()];");
  });
});

describe('the confirmation before the run', () => {
  const plain = new Set(['c1', 'c2', 'a1', 'x9']);
  const legs = [
    { obj: 'Account', covered: true, ids: ['a1', 'a2'] },
    { obj: 'Contact', covered: true, ids: ['c1', 'c2', 'c3'] },
    { obj: 'Contact', covered: true, ids: ['c1'] },              // the same record in a second leg is one record
    { obj: 'Case', covered: false, ids: ['x9'] },                // no rule on the object: the mark changes nothing there
  ];
  it('counts the marked records of the run, per object, each once, and only where a rule covers the object', () => {
    expect(R.sftkRecPiiPlainCount(plain, legs)).toEqual({ total: 3, byObj: [{ obj: 'Account', n: 1 }, { obj: 'Contact', n: 2 }] });
    expect(R.sftkRecPiiPlainCount(new Set(), legs)).toEqual({ total: 0, byObj: [] });
    expect(R.sftkRecPiiPlainCount(plain, [])).toEqual({ total: 0, byObj: [] });
  });
  it('says plainly how many go out with real values, and what to do to blend them', () => {
    const line = R.sftkRecPiiPlainLine(R.sftkRecPiiPlainCount(plain, legs), 'Acme UAT', false);
    expect(line).toBe('3 records are written to Acme UAT with their real values, not blended (1 Account, 2 Contact): they are marked as not blended. Every other record of this run gets the blended values. '
      + 'To blend them too, cancel, press 🎭 on their rows (or 🎭 Blend all) in the lists of the Deploy page, and start again.');
    const one = R.sftkRecPiiPlainLine({ total: 1, byObj: [{ obj: 'Contact', n: 1 }] }, 'Acme UAT', true);
    expect(one.startsWith('1 record is checked with its real values, not blended (1 Contact): it is marked as not blended.')).toBe(true);
    expect(R.sftkRecPiiPlainLine({ total: 0, byObj: [] }, 'Acme UAT', false)).toBe('');
  });
  it('opens for a run that would otherwise ask nothing, counts the parents the run adds, and rides in the dry run\'s dialog too', () => {
    expect(REC).toContain("{ obj: objType, covered: _piiCovers(objType), ids: [...onePass.ins[''], ...ovwIds] },");
    expect(REC).toContain('ids: [...a.groupA, ...a.groupB, ...a.groupC, ...a.ovwIds] }; }),');
    expect(REC).toContain('...bring.steps.map(x => ({ obj: x.refObj, covered: _piiCovers(x.refObj), ids: x.ids }))]);');
    // the read that plans the parents brought along is handed the marks, so it looks for a marked parent by its real key
    expect(REC).toContain("type: 'SF_OUTSIDE_PARENTS_PLAN', profile: { piiPolicy: profile.piiPolicy, piiSalt: profile.piiSalt, piiPlain: profile.piiPlain }, legs, treeObjs,");
    expect(REC).toContain('|| bring.steps.length || bring.notes.length || plainRun.total) {');
    expect(REC.split('${plainBlock}').length - 1).toBe(2);   // the dry run's dialog and the run's
    expect(REC).toContain("plainRun.total ? '🎭 Confirm the run — some records are not blended'");
  });
  it('never calls the values anything but blended or real', () => {
    const texts = [R.sftkRecPiiPlainLine({ total: 2, byObj: [{ obj: 'Contact', n: 2 }] }, 'T', false), R.sftkRecPiiPlainLine({ total: 2, byObj: [{ obj: 'Contact', n: 2 }] }, 'T', true)].join(' ');
    expect(/fake|fabricat/i.test(texts)).toBe(false);
  });
});

describe('the Deploy page', () => {
  it('draws the mark on the lists a run writes from and on Synced, and only where a rule covers the object', () => {
    expect(DEP).toContain("const _blendObj = ['ins', 'chg', 'same'].includes(tabDef.k) && !!((p._full || p).piiSalt || p.piiSalt) && typeof sftkScanPiiCovered === 'function' && sftkScanPiiCovered(_piiPol, cur.obj).length > 0;");
    expect(DEP).toContain('data-dep-blend-bulk="all"');
    // the row's mark is quiet while the record is blended (every row starts so) and stands out when it is not
    expect(DEP).toContain('aria-label="data blending is off for this record"');
    expect(DEP).toContain('>🎭 off</button>`');
    expect(DEP).toContain('data-dep-blend-bulk="ticked"');
  });
  it('Synced has no ticks: a mark is taken back there by the row or by Blend all, which shows only when a record is marked', () => {
    expect(DEP).toContain("const blendBulk = _blendObj && rows.length && (tabDef.k !== 'same' || nPlain) ? `");
    expect(DEP).toContain("${tabDef.k === 'same' ? '' : `<button class=\"ds-btn ds-btn-xs\" data-dep-blend-bulk=\"ticked\"");
    expect(DEP).toContain('extra = plainTag(r.sourceId) + extra;\n      tail = `${blendBtn(r.sourceId)}<button class="ds-dep-link" data-dep-fields="${esc(r.sourceId)}|${esc(r.targetId)}" title="Reads this record live');
  });
  it('a record marked as not blended is not explained as "differs only in blended fields"', () => {
    expect(DEP).toContain("const chgWhy = r => sftkDepChangedWhy(r.fields, x => !_plain.has(r.sourceId) && typeof sftkPiiRuleFor === 'function' && !!sftkPiiRuleFor(_piiPol, cur.obj, x));");
  });
  it('a mark is saved on the deployment, drops the last dry run\'s verdict, and is refused while a run is on', () => {
    const i = DEP.indexOf('async function _depPlainMark('), body = DEP.slice(i, DEP.indexOf('\n}\n', i));
    expect(body).toContain('await storageSaveProfiles();');
    expect(body).toContain('window._sftkProbeLast = null;');
    expect(body.indexOf('if (window._sftkRunActive)')).toBeLessThan(body.indexOf('sftkRecPiiPlainMark('));
  });
  it('the marks stay on this computer and survive a save from the Builder', () => {
    expect(read('studio-builder.js')).toContain("    'piiPlain',      // record ids marked as not blended");
    expect(SCAN).toContain('if (prev.piiPlain) toSave.piiPlain = prev.piiPlain; else delete toSave.piiPlain;');
  });
});

// Review of 2026-12-12: three places still spoke as if every record were blended.
describe('what the page says about a record marked as not blended (review 2026-12-12)', () => {
  const V = extractFunctions('studio-valueedit.js', ['sftkVePiiNote']);
  const POL = { 'Contact.Email': { strategy: 'pattern', pattern: 'email-person' } };
  it('the values editor no longer says "the policy wins" for a record whose typed value is written', () => {
    const plain = new Set(['c1', 'c2']);
    expect(V.sftkVePiiNote(POL, ['c1'], plain)).toBe(' This record is marked as not blended: a value typed in a field data blending covers is written as typed.');
    expect(V.sftkVePiiNote(POL, ['c1', 'c2'], plain)).toBe(' These records are marked as not blended: a value typed in a field data blending covers is written as typed.');
    // some marked, some not: both are said, with the count
    expect(V.sftkVePiiNote(POL, ['c1', 'c3', 'c4'], plain)).toBe(' A field the PII policy covers keeps its blended value — the policy wins. Except for the 1 of these 3 records marked as not blended: there the typed value is written.');
    // none marked, or no list: as before
    expect(V.sftkVePiiNote(POL, ['c3'], plain)).toBe(' A field the PII policy covers keeps its blended value — the policy wins.');
    expect(V.sftkVePiiNote(POL, ['c3'], null)).toBe(' A field the PII policy covers keeps its blended value — the policy wins.');
    // no policy: nothing to say
    expect(V.sftkVePiiNote({}, ['c1'], plain)).toBe('');
    expect(V.sftkVePiiNote(undefined, ['c1'], plain)).toBe('');
    const VE = read('studio-valueedit.js');
    expect(VE).toContain("const piiNote = veNote(p.piiPolicy, ids, (typeof sftkRecPiiPlain === 'function' && typeof _orgKey === 'function') ? sftkRecPiiPlain(p.piiPlain, _orgKey(p.targetOrg || '')) : null);");
    expect(VE).not.toContain("? ' A field the PII policy covers keeps its blended value — the policy wins.' : '';");
  });
  it('"Blend only the ticked" with every record ticked says that none is marked, not "0 marked ... they are written"', () => {
    expect(DEP).toContain('showToast(`${sftkDepBlendTickedLine(cur.obj, pick.blend.length, pick.plain.length)}${blendStale()}`');
    expect(DEP).toContain('ticked ${obj} blended, ${f(nPlain)} marked as not blended:');
    expect(DEP).toContain('are blended and none is marked as not blended. To write some with their real values, untick them and press this again, or press 🎭 on their rows.');
  });
  it('the Run page\'s own dry run reads every sample as blended, and says so when records are marked, with what to do', () => {
    const TR = read('studio-transfer.js');
    const i = TR.indexOf('DRY RUN — validating'), j = TR.indexOf('await sftkDryRunAgainst(', i);
    const part = TR.slice(i, j);
    expect(i).toBeGreaterThan(0); expect(j).toBeGreaterThan(i);
    expect(part).toContain("const nPlainDry = sftkRecPiiPlain(_transferProfile.piiPlain, _orgKey(_transferTgt?.orgUrl || '')).size;");
    expect(part).toContain('this check reads every sampled record as blended');
    expect(part).toContain('use 🧪 Dry run on the Deploy page');
  });
});
