// 2026-12-14 — backlog (owner 2026-11-27, a DUPLICATES_DETECTED refusal card of a dry run): "why we dont offer to fix
// this duplication issue?". A Collections answer carries the rule's message alone, so the dry run asks about each
// record a duplicate rule refused alone, in a call that is rolled back (sftkProbeDupAskBody), reads the record the
// rule names (sftkDupNamed) and hands it over with the refused record. The card then offers: pair with the record
// Salesforce names (the deployment's own memory, sftkLearnPairs), and the bypass where the rule only alerts.
// No duplicate rule is switched off or edited anywhere.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
globalThis.esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const E = extractFunctions('background.js', ['sftkDupNamed', 'sftkProbeDupAskBody', 'sftkProbeDupAskParse', 'sftkProbePoison']);
const R = extractFunctions('studio-reconcile.js', ['sftkDupFixOffers', 'sftkDupFixHtml', 'sftkRefusalFieldFix', 'sftkRefusalSource', 'sftkRefusalFix']);
const D = extractFunctions('studio-deploy.js', ['sftkDupPairPlan', 'sftkDupPairLeft', 'sftkDupUnpairPlan']);
const BG = read('background.js'), RC = read('studio-reconcile.js'), DP = read('studio-deploy.js');

const S1 = '001000000000001AAA', S2 = '001000000000002AAA', S3 = '001000000000003AAA';
const T1 = '001000000000011AAA', T2 = '001000000000012AAA', L1 = '00Q000000000001AAA';
// the answer of ONE record, as REST gives it: the key is spelled "duplicateResut" there
const dupErr = (ids, more) => ({ errorCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?',
  duplicateResut: { allowSave: true, duplicateRule: 'Standard_Account_Duplicate_Rule', duplicateRuleEntityType: 'Account', errorMessage: 'Use one of these records?',
    matchResults: [{ entityType: 'Account', matchEngine: 'FuzzyMatchEngine', rule: 'Standard_Account_Match_Rule_v1_0', size: ids.length, success: true,
      matchRecords: ids.map(id => ({ matchConfidence: 100, record: { attributes: { type: 'Account' }, Id: id } })) }], ...(more || {}) } });

describe('sftkDupNamed: the records a duplicate rule names in its refusal', () => {
  it('reads the named record, the rule and whether the rule only alerts', () => {
    expect(E.sftkDupNamed([dupErr([T1])], 'Account')).toEqual({ ids: [T1], allowSave: true, rule: 'Standard_Account_Duplicate_Rule', other: 0 });
  });
  it('reads the key under either spelling, and a Collections error under statusCode', () => {
    const e = dupErr([T1, T2], { allowSave: false });
    expect(E.sftkDupNamed([{ statusCode: 'DUPLICATES_DETECTED', message: 'x', duplicateResult: e.duplicateResut }], 'Account')).toMatchObject({ ids: [T1, T2], allowSave: false });
  });
  it('a Collections answer with the message alone names nothing and does not say alert or block', () => {
    expect(E.sftkDupNamed([{ statusCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?', fields: [] }], 'Account')).toEqual({ ids: [], allowSave: null, rule: '', other: 0 });
  });
  it('a record of another object is counted, not listed: it cannot be paired with', () => {
    const e = dupErr([L1]); e.duplicateResut.matchResults[0].entityType = 'Lead'; e.duplicateResut.matchResults[0].matchRecords[0].record.attributes.type = 'Lead';
    expect(E.sftkDupNamed([e], 'Contact')).toMatchObject({ ids: [], other: 1 });
  });
  it('two rules on one record: the one that blocks decides; an id is listed once; another error code is not read', () => {
    expect(E.sftkDupNamed([dupErr([T1]), dupErr([T1, T2], { allowSave: false })], 'Account')).toMatchObject({ ids: [T1, T2], allowSave: false });
    expect(E.sftkDupNamed([{ ...dupErr([T1]), errorCode: 'REQUIRED_FIELD_MISSING' }], 'Account').ids).toEqual([]);
    expect(E.sftkDupNamed(null, 'Account').ids).toEqual([]);
    expect(E.sftkDupNamed([dupErr(['not an id', "001'); DROP"])], 'Account').ids).toEqual([]);
  });
});

describe('the question a dry run asks: one record, rolled back', () => {
  it('a plain insert of the record, then the record that always fails, all or none', () => {
    const b = E.sftkProbeDupAskBody('Account', { Name: 'Acme' }, 'v62.0', false);
    expect(b.allOrNone).toBe(true);
    expect(b.compositeRequest.map(r => r.referenceId)).toEqual(['ask', 'poison']);
    expect(b.compositeRequest[0]).toEqual({ method: 'POST', url: '/services/data/v62.0/sobjects/Account', referenceId: 'ask', body: { Name: 'Acme' } });
    expect(b.compositeRequest[1].body.Name).toBeUndefined();   // an Account with no Name: refused, so the transaction is rolled back
  });
  it('carries the duplicate-rule header only when the run sends it for the object; the poison never does', () => {
    const b = E.sftkProbeDupAskBody('Account', { Name: 'Acme' }, 'v62.0', true);
    expect(b.compositeRequest[0].httpHeaders).toEqual({ 'Sforce-Duplicate-Rule-Header': 'allowSave=true' });
    expect(b.compositeRequest[1].httpHeaders).toBeUndefined();
  });
  it('the answer: the named record; nothing persisted when the poison failed', () => {
    const a = E.sftkProbeDupAskParse({ compositeResponse: [
      { referenceId: 'ask', httpStatusCode: 400, body: [dupErr([T1])] },
      { referenceId: 'poison', httpStatusCode: 400, body: [{ errorCode: 'PROCESSING_HALTED', message: 'rolled back' }] }] }, 'Account');
    expect(a).toEqual({ named: { ids: [T1], allowSave: true, rule: 'Standard_Account_Duplicate_Rule', other: 0 }, persisted: [] });
  });
  it('an answer that is not a duplicate refusal names nothing', () => {
    const a = E.sftkProbeDupAskParse({ compositeResponse: [
      { referenceId: 'ask', httpStatusCode: 400, body: [{ errorCode: 'PROCESSING_HALTED', message: 'rolled back' }] },
      { referenceId: 'poison', httpStatusCode: 400, body: [{ errorCode: 'REQUIRED_FIELD_MISSING', message: 'Name' }] }] }, 'Account');
    expect(a).toEqual({ named: null, persisted: [] });
    expect(E.sftkProbeDupAskParse(null, 'Account')).toEqual({ named: null, persisted: [] });
  });
  it('a poison that was accepted: both ids are handed to the check that deletes them', () => {
    const a = E.sftkProbeDupAskParse({ compositeResponse: [
      { referenceId: 'ask', httpStatusCode: 201, body: { id: T1, success: true, errors: [] } },
      { referenceId: 'poison', httpStatusCode: 201, body: { id: T2, success: true, errors: [] } }] }, 'Account');
    expect(a.persisted.map(p => p.id).sort()).toEqual([T1, T2]);
  });
  it('review 2026-12-14: an id answered for the record itself is handed to the check whatever the poison says', () => {
    const a = E.sftkProbeDupAskParse({ compositeResponse: [
      { referenceId: 'ask', httpStatusCode: 201, body: { id: T1, success: true, errors: [] } },
      { referenceId: 'poison', httpStatusCode: 400, body: [{ errorCode: 'REQUIRED_FIELD_MISSING', message: 'Name' }] }] }, 'Contact');
    expect(a.persisted).toEqual([{ objType: 'Contact', id: T1, srcId: null }]);
  });
  it('the engine asks only about a duplicate refusal of an insert, never about one inside the run, and sends no rule change', () => {
    const at = BG.indexOf('which record a duplicate rule names (sftkProbeDupAskBody');
    expect(at).toBeGreaterThan(0);
    const blk = BG.slice(at, BG.indexOf("errors.push(`🧪 dry run stopped:", at));
    expect(blk).toContain('if (s.upsertField) continue;');
    expect(blk).toContain("v.inRun");
    expect(blk).toContain('asked >= 10');
    expect(blk).toContain('probeResult.persisted.push(...a.persisted)');
    expect(blk).not.toMatch(/DuplicateRule\b|IsActive|tooling/i);
    // the answer travels with the refused record
    expect(BG).toContain('...(v.dup ? { dup: v.dup } : {}) });');
  });
});

describe('sftkDupFixOffers: which offers apply', () => {
  const dup = (ids, allowSave) => ({ ids, allowSave, rule: 'R', other: 0 });
  it('one record named for one record: the pair', () => {
    const of = R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], false) }]);
    expect(of.pairs).toEqual([{ srcId: S1, label: 'Acme', tgtId: T1 }]);
    expect(of).toMatchObject({ several: [], shared: [], blocks: 1, alerts: 0, bypass: false, unnamed: 0 });
  });
  it('the bypass only where a rule alerts', () => {
    expect(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], true) }]).bypass).toBe(true);
    expect(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], false) }]).bypass).toBe(false);
    expect(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], null) }]).bypass).toBe(false);
    // the rule alerts but names a record of another object: no pair, the bypass stays
    expect(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([], true) }])).toMatchObject({ pairs: [], bypass: true, unnamed: 1 });
  });
  it('more than one record named is never paired', () => {
    const of = R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1, T2], false) }]);
    expect(of.pairs).toEqual([]);
    expect(of.several).toEqual([{ label: 'Acme', ids: [T1, T2] }]);
  });
  it('one target record named for two records of the run: neither is paired', () => {
    const of = R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], false) }, { id: S2, label: 'ACME Ltd', dup: dup([T1.slice(0, 15)], false) }, { id: S3, label: 'Birch', dup: dup([T2], false) }]);
    expect(of.pairs).toEqual([{ srcId: S3, label: 'Birch', tgtId: T2 }]);
    expect(of.shared.map(x => x.label)).toEqual(['Acme', 'ACME Ltd']);
  });
  it('a record with nothing named (a real run, or a record that was not asked) is counted as unnamed', () => {
    expect(R.sftkDupFixOffers([{ id: S1, label: 'Acme' }, { id: S2, label: 'B', dup: null }])).toMatchObject({ pairs: [], unnamed: 2, bypass: false });
    expect(R.sftkDupFixOffers(null)).toMatchObject({ pairs: [], unnamed: 0 });
  });
});

describe('sftkDupFixHtml: each offer says what it does, on an example, and what the next dry run shows', () => {
  const o = { obj: 'Account', tgtBase: 'https://tgt.example/', tgtName: 'UAT', probe: true };
  const dup = (ids, allowSave) => ({ ids, allowSave });
  it('the pairing: the button carries the pairs, the text names the record and links the one Salesforce names', () => {
    const h = R.sftkDupFixHtml(R.sftkDupFixOffers([{ id: S1, label: 'Acme <Ltd>', dup: dup([T1], false) }]), o);
    expect(h).toContain(`data-dupfix="pair" data-dupfix-obj="Account" data-dupfix-pairs="${S1}:${T1}"`);
    expect(h).toContain('>Pair with the record Salesforce names</button>');
    expect(h).toContain(`href="https://tgt.example/lightning/r/Account/${T1}/view"`);
    expect(h).toContain('“Acme &lt;Ltd&gt;”');
    expect(h).toContain('the pairing itself writes nothing to Salesforce');
    expect(h).toContain('listed as Changed, and the next run updates the record in UAT');
    expect(h).toContain('listed as Synced, and the run leaves it');
    expect(h).toContain('Press 🧪 Dry run again: no second record is sent');
    // the rule blocks: no bypass button, and the card says what is left to do
    expect(h).not.toContain('data-dupfix="bypass"');
    expect(h).toContain('The rule blocks.');
    expect(h).toContain('What to do: pair it with the record Salesforce names (above)');
  });
  it('several pairs: one button for all of them', () => {
    const h = R.sftkDupFixHtml(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], false) }, { id: S2, label: 'Birch', dup: dup([T2], false) }]), o);
    expect(h).toContain(`data-dupfix-pairs="${S1}:${T1},${S2}:${T2}"`);
    expect(h).toContain('Pair the 2 records with the records Salesforce names');
    expect(h).toContain('“Birch” is taken for');
  });
  it('the bypass where the rule only alerts: what it sends, an example, and that no rule is switched off', () => {
    const h = R.sftkDupFixHtml(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], true) }]), o);
    expect(h).toContain('data-dupfix="bypass" data-dupfix-obj="Account"');
    expect(h).toContain('Bypass duplicate rules on Account for the run');
    expect(h).toContain('Example: “Acme” is inserted, and UAT then holds it beside the record it resembles.');
    expect(h).toContain('The rule itself is never switched off or edited, and a rule set to Block still refuses.');
    expect(h).toContain('The next 🧪 Dry run sends the same header and lists these records as would be written.');
    expect(h).not.toContain('The rule blocks');
  });
  it('more than one record named, or one record named twice: no pairing, and what to do instead', () => {
    const h = R.sftkDupFixHtml(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1, T2], false) }]), o);
    expect(h).not.toContain('data-dupfix="pair"');
    expect(h).toContain('Salesforce takes “Acme” for 2 records in UAT');
    expect(h).toContain('merge the copies in UAT, or leave “Acme” out of the run');
    const h2 = R.sftkDupFixHtml(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], false) }, { id: S2, label: 'ACME', dup: dup([T1], false) }]), o);
    expect(h2).not.toContain('data-dupfix="pair"');
    expect(h2).toContain('Salesforce takes “Acme” and “ACME” for the same');
    expect(h2).toContain('Untick one of the two in the Insert list');
  });
  it('nothing named: a dry run keeps the card as it was; a real run is told how to get the offer', () => {
    const of = R.sftkDupFixOffers([{ id: S1, label: 'Acme' }]);
    expect(R.sftkDupFixHtml(of, o)).toBe('');
    const h = R.sftkDupFixHtml(of, { ...o, probe: false });
    expect(h).toContain('press 🧪 Dry run: it asks Salesforce which record each one is taken for');
    expect(h).not.toContain('data-dupfix=');
  });
  it('no offer says a rule is switched off, and none is a button that would do it', () => {
    const h = R.sftkDupFixHtml(R.sftkDupFixOffers([{ id: S1, label: 'Acme', dup: dup([T1], true) }, { id: S2, label: 'B', dup: dup([T2, T1], false) }]), o);
    expect(h).not.toMatch(/data-refuse-fix/);
    expect(h).not.toMatch(/switch(ed|es)? .{0,40}duplicate rule.{0,10} off/i);
  });
});

describe('sftkDupPairPlan: a target record can be only one record of the source', () => {
  it('a free target record is learned', () => {
    expect(D.sftkDupPairPlan([[S1, T1]], { missingInTarget: [{ sourceId: S1 }], identical: [], changed: [] }, {})).toEqual({ learn: [[S1, T1]], taken: [] });
  });
  it('a target record the scan pairs with another source record is taken', () => {
    const p = D.sftkDupPairPlan([[S1, T1], [S3, T2]], { changed: [{ sourceId: S2, targetId: T1 }] }, {});
    expect(p.learn).toEqual([[S3, T2]]);
    expect(p.taken).toEqual([{ srcId: S1, tgtId: T1, otherSrc: S2 }]);
  });
  it('a target record the memory holds for another source record is taken; the same pair again is not', () => {
    expect(D.sftkDupPairPlan([[S1, T1]], null, { [S2]: T1 }).taken).toHaveLength(1);
    expect(D.sftkDupPairPlan([[S1, T1]], null, { [S1]: T1, [S3]: '__insert_as_new__' })).toEqual({ learn: [[S1, T1]], taken: [] });
    expect(D.sftkDupPairPlan(null, null, null)).toEqual({ learn: [], taken: [] });
  });
});

describe('review 2026-12-14: what the page says after the pairing is what the scan shows', () => {
  it('a paired record the scan still lists under Insert is named, by 15 or 18 characters', () => {
    expect(D.sftkDupPairLeft({ missingInTarget: [{ sourceId: S1 }, { sourceId: S3.slice(0, 15) }], changed: [{ sourceId: S2, targetId: T1 }] }, [S1, S2, S3])).toEqual([S1, S3]);
    expect(D.sftkDupPairLeft({ missingInTarget: [] }, [S1])).toEqual([]);
    expect(D.sftkDupPairLeft(null, [S1])).toEqual([]);
    expect(D.sftkDupPairLeft({ missingInTarget: [{}] }, null)).toEqual([]);
  });
  it('the toast of the pairing is chosen after the re-read: not read again, still under Insert, or done', () => {
    const at = DP.indexOf('async function _depDupFix(b)'), fn = DP.slice(at, DP.indexOf('\n}', at));
    const i = fn.lastIndexOf('await _depRescan(p, at && at.pathKey');
    expect(fn.indexOf('const readAt = (scanNow() || {}).runAt')).toBeLessThan(i);
    const tail = fn.slice(i);
    expect(tail).toContain("after.runAt !== readAt && (after.status || 'success') === 'success'");
    expect(tail).toContain('const still = sftkDupPairLeft(after, kept.map(x => x[0]));');
    expect(tail.indexOf('if (!reread || still.length) {')).toBeLessThan(tail.indexOf('under Changed, Synced or Link differs now, not under Insert'));
    expect(tail).toContain('Open both orgs in Chrome tabs and press Rescan');
    expect(tail).toContain('Untick ${still.length === 1 ?');
  });
  it('taking the pairing back puts back what the memory held before it, and forgets the rest', () => {
    expect(D.sftkDupUnpairPlan([S1, S2, S3], `${S1}:__insert_as_new__,${S3}:${T2}`)).toEqual({ relearn: [[S1, '__insert_as_new__'], [S3, T2]], forget: [S2] });
    expect(D.sftkDupUnpairPlan([S1], undefined)).toEqual({ relearn: [], forget: [S1] });
    expect(D.sftkDupUnpairPlan(null, 'x')).toEqual({ relearn: [], forget: [] });
    const at = DP.indexOf('async function _depDupFix(b)'), fn = DP.slice(at, DP.indexOf('\n}', at));
    expect(fn).toContain('const before = memNow();');
    expect(fn).toContain("un.dataset.dupfixPrev = ");
    expect(fn).toContain("pairBtn.dataset.dupfixLabel || 'Pair with the record Salesforce names'");
  });
  it('the bypass button says every object when the rules were not listed, as the tick then covers them all', () => {
    expect(DP).toContain("keys.length ? `Duplicate rules on ${obj} will be bypassed in the run` : 'Duplicate rules of every object will be bypassed in the run'");
  });
});

describe('the other small fixes of a card', () => {
  it('a required field that is empty: the record window opens on the field Salesforce names', () => {
    const src = R.sftkRefusalSource('REQUIRED_FIELD_MISSING', 'Required fields are missing: [Industry, Phone]', []);
    expect(R.sftkRefusalFieldFix(src, 'Insert')).toBe('Industry');
    expect(R.sftkRefusalFieldFix(src, undefined)).toBe('Industry');
    expect(R.sftkRefusalFieldFix(src, 'Update')).toBe('');
    expect(R.sftkRefusalFieldFix({ what: 'a required field that is empty', by: '' }, 'Insert')).toBe('');
    expect(R.sftkRefusalFieldFix({ what: 'a required field that is empty', by: 'a"b' }, 'Insert')).toBe('');
    expect(R.sftkRefusalFieldFix({ what: 'a duplicate rule', by: 'Name' }, 'Insert')).toBe('');
    expect(RC).toContain('data-run-focus="${esc(reqField)}"');
    expect(RC).toContain("btn.dataset.runFocus ? { focus: btn.dataset.runFocus } : undefined");
  });
  it('a validation rule keeps its one tick, and a duplicate rule still gets none', () => {
    expect(R.sftkRefusalFix({ what: 'a validation rule', by: 'Rule_A' })).toMatchObject({ kind: 'rule', name: 'Rule_A' });
    expect(R.sftkRefusalFix({ what: 'a duplicate rule', by: '' })).toBeNull();
  });
});

describe('the wiring', () => {
  it('the card draws the offers for an insert, with what the dry run handed over', () => {
    expect(RC).toContain("g.dups.push((f && typeof f === 'object' && f.dup) || null);");
    expect(RC).toContain("/duplicate rule/.test(src.what) && op !== 'Update'");
    expect(RC).toContain('+ dupHtml + reqHtml');
  });
  it('the pairing is the memory of the deployment, read back, and no second mechanism', () => {
    const at = DP.indexOf('async function _depDupFix(b)'), fn = DP.slice(at, DP.indexOf('\n}', at));
    expect(fn).toContain('await window.sftkLearnPairs?.(full.id, full.targetOrg, plan.learn);');
    expect(fn).toContain('plan.learn.filter(([sId, t]) => now[sId] === t)');
    expect(fn).toContain('await window.sftkForgetPairs?.(full.id, full.targetOrg, back.forget);');
    // only the paired object and the ones under it are read again; the root still reads the whole deployment (2026-12-21)
    expect(fn).toContain("await _depRescan(p, at && at.pathKey !== '' ? { from: [at.pathKey] } : undefined);");
    expect(fn).toContain("await _depRescan(p, atU && atU.pathKey !== '' ? { from: [atU.pathKey] } : undefined);");
    expect(fn).toContain('window._sftkRunActive');
  });
  it('the bypass is the tick of the Automation panel: nothing is sent to Salesforce by the button', () => {
    const at = DP.indexOf('async function _depDupFix(b)'), fn = DP.slice(at, DP.indexOf('\n}', at));
    expect(fn).toContain("await _depDupeTick(p, () => { _depPauseSkip.delete(key); });");
    expect(fn).toContain("await sftkRecSetEngine(p, 'duplicateRules', 'bypass')");
    expect(fn).not.toMatch(/sendBg|SF_[A-Z_]+|tooling|IsActive/);
  });
});
