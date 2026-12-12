// Backlog (noted by the 2026-11-22 fix run): background.js sfPatch dropped the "re-sent" mark, so a PATCH re-sent
// after a 5xx whose second answer is a 4xx read as a plain refusal though the first send may have gone through
// (it matters to the switch-off of a validation rule: it may be off for every user, and nothing switched it back).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BG = read('background.js'), VP = read('sftk-vrpause.js');
const W = extractFunctions('sftk-write.js', ['sftkWriteRefusalRead', '_sftkWriteVerifiedCore']);

describe('the pure reader of an answer Salesforce did not accept', () => {
  const R = W.sftkWriteRefusalRead;
  it('a plain refusal stays a refusal', () => {
    expect(R('Rule A (Account)', { error: 'HTTP 400: FIELD_INTEGRITY_EXCEPTION' })).toEqual({ resent: false, text: 'Rule A (Account): refused — HTTP 400: FIELD_INTEGRITY_EXCEPTION' });
    expect(R('', null)).toEqual({ resent: false, text: 'the change: refused — the request was not accepted' });
  });
  it('an answer to the second send says it may have gone through, why, and what to do', () => {
    const r = R('Rule A (Account)', { error: 'HTTP 400: FIELD_INTEGRITY_EXCEPTION', resent: true });
    expect(r.resent).toBe(true);
    expect(r.text).toBe('Rule A (Account): may have gone through — check. It was sent twice: the first send got a server error with no clear answer, and Salesforce refused the second (HTTP 400: FIELD_INTEGRITY_EXCEPTION). Read it in the org: when the change is there, nothing more is needed; when it is not, run this again.');
    expect(r.text).not.toContain('refused —');
  });
  it('only the mark itself counts', () => {
    expect(R('x', { error: 'e', resent: 'yes' }).resent).toBe(false);
    expect(R('x', { error: 'e', resent: 1 }).resent).toBe(false);
  });
});

describe('a write whose answer carries the mark', () => {
  it('with a re-read that gives no answer: not accepted, not verified, and told apart from a refusal', async () => {
    const out = await W._sftkWriteVerifiedCore({ describe: 'Rule A (Account)', write: async () => ({ error: 'HTTP 400: bad', resent: true }), verify: async () => { throw new Error('the org could not be read'); } });
    expect(out.ok).toBe(false); expect(out.accepted).toBe(false); expect(out.verified).toBe(false);
    expect(out.resent).toBe(true);
    expect(out.text).toContain('may have gone through — check');
  });
  it('an unmarked answer reads as it always did', async () => {
    const out = await W._sftkWriteVerifiedCore({ describe: 'Rule A (Account)', write: async () => ({ error: 'HTTP 400: bad' }) });
    expect(out.text).toBe('Rule A (Account): refused — HTTP 400: bad');
    expect('resent' in out).toBe(false);
  });
});

describe('the switch-off of a validation rule', () => {
  const { sftkVrPauseMaybeOff: maybe } = extractFunctions('sftk-vrpause.js', ['sftkVrPauseMaybeOff']);
  const rules = [{ id: '03d000000000001', name: 'A' }, { id: '03d000000000002', name: 'B' }];
  it('a rule sent twice and refused the second time is treated as possibly off; a plain HTTP 4xx is not', () => {
    const results = [
      { ok: false, accepted: false, resent: true, text: 'A: may have gone through — check. … (HTTP 400: bad) …' },
      { ok: false, accepted: false, text: 'B: refused — HTTP 400: bad' },
    ];
    expect(maybe(rules, results).map(r => r.name)).toEqual(['A']);
  });
  it('the mark is read before the HTTP 4xx rule that would drop it', () => {
    const fn = VP.slice(VP.indexOf('function sftkVrPauseMaybeOff('));
    expect(fn.indexOf('if (x.resent === true) return true;')).toBeGreaterThan(-1);
    expect(fn.indexOf('if (x.resent === true) return true;')).toBeLessThan(fn.indexOf('if (/HTTP 4[0-9][0-9]/.test(t)) return false;'));
  });
});

describe('background.js carries the mark from the fetch to the page', () => {
  it('sfPatch throws through sftkResentError, like the other writers', () => {
    const fn = BG.slice(BG.indexOf('async function sfPatch('), BG.indexOf('async function sfPatch(') + 900);
    expect(fn).toContain('const { ok, status, body, resent } = await sfFetchWithProxy(orgUrl, sid, url, {');
    expect(fn).toContain('throw sftkResentError(new Error(sfErrorMsg(status, body, url)), resent);');
  });
  it('the message listener answers { error, resent: true } for a marked error', () => {
    expect(BG).toContain('if (err.sftkResent === true) resp.resent = true;');
  });
  it('the marker itself: only a re-sent call is marked', () => {
    const { sftkResentError: mark } = extractFunctions('background.js', ['sftkResentError']);
    expect(mark(new Error('x'), true).sftkResent).toBe(true);
    expect(mark(new Error('x'), false).sftkResent).toBeUndefined();
    expect(mark(new Error('x'), undefined).sftkResent).toBeUndefined();
  });
});

// Review 2026-12-12: "check it in the org" where the tool can read the org itself; a write that did go through
// lost its restore point (History drops the undo steps when nothing was accepted); wrappers dropped the mark.
describe('a marked answer and the re-read of the org', () => {
  const marked = async () => ({ error: 'HTTP 400: bad', resent: true });
  it('the org holds the change: the write is done, verified, and no longer a "check"', async () => {
    let read = 0;
    const out = await W._sftkWriteVerifiedCore({ describe: 'Flow A deactivation', write: marked, verify: async () => { read++; return { ok: true, detail: { n: 1 } }; } });
    expect(read).toBe(1);
    expect(out).toMatchObject({ ok: true, accepted: true, verified: true, detail: { n: 1 } });
    expect('resent' in out).toBe(false);
    expect(out.text).toBe('Flow A deactivation — sent twice (the first send got a server error, and Salesforce refused the second), and the org holds the change: verified by re-reading the org');
  });
  it('the org clearly does not hold it: a refusal, with the reason and what to do', async () => {
    const out = await W._sftkWriteVerifiedCore({ describe: 'Flow A deactivation', write: marked, verify: async () => ({ ok: false }) });
    expect(out).toMatchObject({ ok: false, accepted: false, verified: false });
    expect('resent' in out).toBe(false);
    expect(out.text).toBe('Flow A deactivation: refused — HTTP 400: bad. It was sent twice (the first send got a server error), and the org, read again, does not show the change: fix what the refusal names, then run this again.');
  });
  it('no re-read given (a batch checks later), or one with no verdict: it stays "may have gone through"', async () => {
    for (const verify of [undefined, async () => null, async () => ({})]) {
      const out = await W._sftkWriteVerifiedCore({ describe: 'Rule A', write: marked, ...(verify ? { verify } : {}) });
      expect(out.resent).toBe(true); expect(out.accepted).toBe(false);
      expect(out.text).toContain('may have gone through — check');
    }
  });
  it('an unmarked refusal is never re-read', async () => {
    let read = 0;
    await W._sftkWriteVerifiedCore({ describe: 'x', write: async () => ({ error: 'HTTP 400: bad' }), verify: async () => { read++; return { ok: true }; } });
    expect(read).toBe(0);
  });
});

describe('History keeps the restore point of a write that may have gone through', () => {
  const H = read('sftk-history.js');
  it('the note carries the mark, and the undo steps stay when a write is marked', () => {
    const { sftkHistoryNote: note } = extractFunctions('sftk-history.js', ['sftkHistoryNote']);
    const j = { what: [], errors: [] };
    note(j, { ok: false, accepted: false, verified: false, resent: true, text: 'A: may have gone through — check.' }, 'A');
    note(j, { ok: false, accepted: false, verified: false, text: 'B: refused — HTTP 400' }, 'B');
    expect(j.what[0].resent).toBe(true);
    expect('resent' in j.what[1]).toBe(false);
    expect(H).toContain("!(j.what || []).some(x => x.accepted || x.resent)) undo = { none: 'nothing was accepted by Salesforce, so there is nothing to undo' };");
  });
});

describe('the mark is not dropped on the way', () => {
  const FC = read('field-cleaner.js');
  it('Field Cleaner writes that rebuild the refusal keep it', () => {
    expect(FC).not.toContain("{ error: (r && r.error) || 'the update was not accepted' }");
    expect(FC.split("{ error: (r && r.error) || 'the update was not accepted', ...(r && r.resent === true ? { resent: true } : {}) }").length - 1).toBe(3);
    expect(FC).toContain("return patch?.error ? { error: patch.error, ...(patch.resent === true ? { resent: true } : {}) } : patch;");
  });
  it('the validation-rule pause says what it does with such a rule, not "run this again"', () => {
    const fn = VP.slice(VP.indexOf('async function _sftkVpSwitch('), VP.indexOf('async function sftkVrPauseOff('));
    expect(fn).toContain("const said = x.resent === true ? `${rules[k].name} (${rules[k].object}): sent twice — the first send got a server error with no clear answer, and Salesforce refused the second` : x.text;");
    expect(fn).toContain('failed.push(`${said} — it may still have gone through, so it is treated as possibly OFF (');
  });
});

describe('the blast radius panel knows its org (the removed tree used to tell it)', () => {
  const DM = read('dependency-map.js'), PU = read('popup.js');
  it('the list passes the org, the panel remembers it, and its chain button never opens with none while a scan knows one', () => {
    expect(PU).toContain('() => DependencyMap.showBlastRadius(gov, orgUrl));');
    const fn = DM.slice(DM.indexOf('function showBlastRadius(flow, orgUrl) {'));
    expect(fn.indexOf('if (orgUrl) _lastOrgUrl = orgUrl;')).toBeGreaterThan(-1);
    expect(fn.indexOf('if (orgUrl) _lastOrgUrl = orgUrl;')).toBeLessThan(400);
    expect(DM).toContain('showChainPanel(flow, _lastOrgUrl || _scanOrgUrl);');
    expect(DM).not.toContain('showChainPanel(flow, _lastOrgUrl);');
  });
});
