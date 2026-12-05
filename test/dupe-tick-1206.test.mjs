// Duplicate rules are ticked like flows and validation rules (owner 2026-12-06, on the greyed-out box of a duplicate
// rule: "i need a way to tick specific duplication rules, why is it greyed out? when i tick some it should act like the
// pause record triggered flows that shows -"). A tick on a rule bypasses the rules of that object for the run; the box
// "bypass duplicate rules" beside the two pause boxes shows all / some / none. No rule is ever switched off.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('studio-deploy.js', ['sftkDupeBoxState']);
const DV = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8').split(String.fromCharCode(13)).join('');

describe('sftkDupeBoxState', () => {
  const K = ['dupe:Account', 'dupe:Contact', 'dupe:Lead'];
  it('respect: the box is empty whatever the ticks were', () => {
    expect(F.sftkDupeBoxState(K, new Set(), false)).toEqual({ checked: false, half: false });
  });
  it('bypass with every rule ticked: checked', () => {
    expect(F.sftkDupeBoxState(K, new Set(), true)).toEqual({ checked: true, half: false });
  });
  it('bypass with some rules ticked: the dash', () => {
    expect(F.sftkDupeBoxState(K, new Set(['dupe:Lead']), true)).toEqual({ checked: false, half: true });
  });
  it('bypass with none ticked: empty', () => {
    expect(F.sftkDupeBoxState(K, new Set(K), true)).toEqual({ checked: false, half: false });
  });
  it('no rule listed (or the list unread): the box is the choice itself', () => {
    expect(F.sftkDupeBoxState([], new Set(), true)).toEqual({ checked: true, half: false });
  });
});

describe('the page', () => {
  it('has the box beside the two pause boxes, and keeps the stored choice unseen', () => {
    expect(DV).toContain('<input type="checkbox" id="dsDepDupeBypass"');
    expect(DV).toContain('<select id="dsDepDupRules" class="ds-select ds-select-sm" hidden>');
    expect(DV.indexOf('id="dsDepDupeBypass"')).toBeGreaterThan(DV.indexOf('id="dsDepRulePause"'));
  });
  it('a tick on a rule goes through _depDupeTick, which makes the choice follow the ticks', () => {
    expect(DV).toContain("if (cb.dataset.kind === 'dupe') { const k = cb.dataset.key, on = cb.checked; _depDupeTick(p, () => { if (on) _depPauseSkip.delete(k); else _depPauseSkip.add(k); }); return; }");
    expect(DV).toContain("if (!was) for (const k of keys) _depPauseSkip.add(k);");
    expect(DV).toContain("if (any !== was) { await sftkRecSetEngine(p, 'duplicateRules', any ? 'bypass' : 'respect'); renderDeploy(); }");
  });
  it('"pause all" leaves the duplicate rules alone while the deployment respects them', () => {
    expect(DV).toContain("if (cb.dataset.kind === 'dupe' && !byp) continue;");
  });
  it('nothing here switches a duplicate rule: the choice is only the header of the writes', () => {
    const a = DV.indexOf('async function _depDupeTick('), z = DV.indexOf(String.fromCharCode(10) + '}', a);
    expect(DV.slice(a, z)).not.toMatch(/SF_PATCH|SF_UPDATE|sftkWriteVerified/);
  });
});
