// Owner 2026-12-08: "if we deploy a parent and come back it should be in the same state we left it. like the record
// edits, and other features" - the automation ticks (flows, validation rules, duplicate rules) are remembered per
// deployment and target. Same day: the dry run's dialog in order ("all of this text is so hard to read"), and the
// duplicate-rule box carries the same icon as the two pause boxes ("maybe use the pause icon u used on the others").
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

globalThis.sftkPauseKey = (kind, item) => kind === 'flow' ? `flow:${item.apiName}` : kind === 'rule' ? `rule:${item.id}` : `dupe:${item.object}`;
const D = extractFunctions('studio-deploy.js', ['sftkDepAutoPack', 'sftkDepAutoApply', 'sftkDupeBoxState']);
const R = extractFunctions('studio-reconcile.js', ['sftkProbePauseHtml', 'sftkProbeHowHtml']);
const dep = readFileSync('studio-deploy.js', 'utf8'), rec = readFileSync('studio-reconcile.js', 'utf8'), ve = readFileSync('studio-valueedit.js', 'utf8');
const B = extractFunctions('studio-reconcile.js', ['sftkBringLegs']);
const flows = [{ apiName: 'F1' }, { apiName: 'F2' }, { apiName: 'F3' }], rules = [{ id: 'r1' }, { id: 'r2' }];
const dupes = [{ object: 'Account' }, { object: 'Contact' }];

describe('the automation ticks are remembered per deployment', () => {
  it('packs the ticked keys of the loaded kinds and keeps a kind that is not loaded', () => {
    const skip = new Set(['flow:F2', 'rule:r1', 'rule:r2']);
    const p = D.sftkDepAutoPack({ flow: flows, rule: rules, dupe: null }, skip, { kinds: { dupe: ['dupe:Account'] } }, 5);
    expect(p).toEqual({ kinds: { dupe: ['dupe:Account'], flow: ['flow:F1', 'flow:F3'], rule: [] }, savedAt: 5 });
  });
  it('puts the ticks back on a list read again; an item that is new stays unticked', () => {
    const skip = new Set();
    const ok = D.sftkDepAutoApply('flow', [...flows, { apiName: 'NEW' }], skip, { kinds: { flow: ['flow:F1', 'flow:F3'] } });
    expect(ok).toBe(true);
    expect([...skip].sort()).toEqual(['flow:F2', 'flow:NEW']);
  });
  it('a tick made for another deployment is taken off', () => {
    const skip = new Set(['flow:F1']);
    D.sftkDepAutoApply('flow', flows, skip, { kinds: { flow: ['flow:F1'] } });
    expect([...skip].sort()).toEqual(['flow:F2', 'flow:F3']);
  });
  it('nothing saved for the kind: the caller keeps its own default', () => {
    const skip = new Set(['x']);
    expect(D.sftkDepAutoApply('rule', rules, skip, { kinds: { flow: [] } })).toBe(false);
    expect(D.sftkDepAutoApply('rule', rules, skip, null)).toBe(false);
    expect([...skip]).toEqual(['x']);
  });
  it('a round trip: pack, lose everything, apply - the same ticks, and the duplicate box shows its dash', () => {
    const skip = new Set(['flow:F2', 'flow:F3', 'rule:r2', 'dupe:Contact']);
    const packed = D.sftkDepAutoPack({ flow: flows, rule: rules, dupe: dupes }, skip, null, 1);
    const back = new Set(['flow:F1', 'rule:r1']);   // what a fresh read used to leave: everything unticked
    D.sftkDepAutoApply('flow', flows, back, packed); D.sftkDepAutoApply('rule', rules, back, packed); D.sftkDepAutoApply('dupe', dupes, back, packed);
    expect([...back].sort()).toEqual([...skip].sort());
    expect(D.sftkDupeBoxState(['dupe:Account', 'dupe:Contact'], back, true)).toEqual({ checked: false, half: true });
  });
  it('every list read puts the saved ticks back, and every paint saves them', () => {
    expect(dep).toContain("if (_depFlowPause.touched || !sftkDepAutoApply('flow', list.flows || [], _depPauseSkip, await _depAutoGet(p)))");
    expect(dep).toContain("if (_depRulePause.touched || !sftkDepAutoApply('rule', list.rules || [], _depPauseSkip, await _depAutoGet(p)))");
    expect(dep).toContain("sftkDepAutoApply('dupe', list.rules || [], _depPauseSkip, packed)");
    expect(dep).toMatch(/_depPauseSyncBoxes\(\);\r?\n  _depAutoRemember\(p\);/);
    expect(dep).toContain("chrome.storage.local.set({ sftk_dep_auto: _depAutoStore })");
  });
  it('the duplicate-rule box carries the icon of the two pause boxes', () => {
    expect(dep).toContain('> ⏸ bypass duplicate rules</label>');
    expect(dep).not.toContain('🔁 bypass duplicate rules');
  });
});

describe('the dry run dialog, in order', () => {
  it('many items: the objects are folded and the lead says to open one', () => {
    const many = { rules: Array.from({ length: 7 }, (_, i) => ({ name: 'R' + i, object: 'A__c' })) };
    const h = R.sftkProbePauseHtml(many, null, 'Org');
    expect(h).toContain('<details class="ds-dryrun-obj"><summary>');
    expect(h).toContain('Open an object to see the names.');
    expect(h).toContain('7 validation rules in <strong>Org</strong>');
  });
  it('a few items: the names are open', () => {
    expect(R.sftkProbePauseHtml({ rules: [{ name: 'R1', object: 'A__c' }] }, null, 'Org')).toContain('<details class="ds-dryrun-obj" open>');
  });
  it('how it works: two lines up front, the platform event exception among them, the rest folded as lists', () => {
    const h = R.sftkProbeHowHtml();
    const head = h.slice(0, h.indexOf('<details'));
    expect(head).toContain('Salesforce evaluates every record, then rolls the whole transaction back.');
    expect(head).toContain('Publish Immediately');
    expect(h).toContain('<summary>How it works, and its limits</summary>');
    for (const t of ['How many:', 'Transactions of 200:', 'Not checked:', 'Duplicates inside the run:']) expect(h).toContain('<li><strong>' + t + '</strong>');
    expect(rec).toContain('${sftkProbeHowHtml()}');
  });
});

// Owner 2026-12-08, on a CHANGED Contact whose Account is outside the deployment and not in the target: "what about
// the missing account? of the parent contact". A record the run updates is looked at like one it inserts.
describe('a run brings along the parents of the records it UPDATES too', () => {
  it('the root: inserted and updated ids in one leg, each once', () => {
    const legs = B.sftkBringLegs({ lookupResolutions: { AccountId: 'x' } }, 'Contact', { ins: { '': new Set(['a']) } }, [], ['b', 'a']);
    expect(legs).toEqual([{ objType: 'Contact', lookupResolutions: { AccountId: 'x' }, recordIds: ['a', 'b'] }]);
  });
  it('only updates selected: still a leg', () => {
    expect(B.sftkBringLegs({}, 'Contact', { ins: { '': new Set() } }, [], ['u1'])).toEqual([{ objType: 'Contact', lookupResolutions: null, recordIds: ['u1'] }]);
  });
  it('a child: its updates count with its inserts', () => {
    const legs = B.sftkBringLegs({}, 'Account', { ins: { '': new Set() } }, [{ node: { objectType: 'Contact' }, groupA: ['c1'], groupB: [], groupC: [], ovwIds: ['c2'] }]);
    expect(legs).toEqual([{ objType: 'Contact', lookupResolutions: null, recordIds: ['c1', 'c2'] }]);
  });
  it('the run passes its updates, and the record editor says the parent is brought along', () => {
    expect(rec).toContain('sftkBringLegs(profile.tree, objType, onePass, childActs, ovwIds)');
    expect(ve).toContain("land.innerHTML = '✓ Brought along by this run';");   // 2026-12-12: said short, the box holds the name
    expect(ve).not.toContain('the lookup lands EMPTY unless you pick one');
  });
});
