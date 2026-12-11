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
  it('is not accepted, not verified, and is told apart from a refusal', async () => {
    const out = await W._sftkWriteVerifiedCore({ describe: 'Rule A (Account)', write: async () => ({ error: 'HTTP 400: bad', resent: true }), verify: async () => { throw new Error('a write that was not accepted is not re-read here'); } });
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
