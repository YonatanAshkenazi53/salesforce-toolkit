// 2026-12-11 — the open part of the backlog row "im running a full removal run on this field": a deploy whose status
// reads get no answer made an item sit with no word on why. The background now tells each unanswered status read to
// the open pages as it happens, and Field Cleaner says on the page that the org is not answering and what to do.
// NOT proven here: the note on a real page against a slow org (a hung request cannot be forced).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const { fcOrgSilentText } = extractFunctions('field-cleaner.js', ['fcOrgSilentText']);
const E = extractFunctions('background.js', ['sfMetadataDeploy', 'sftkDeployTellMiss', 'sftkDeployFailureText', 'sftkDeployPollPlan', 'sftkDeploySubmittedError']);
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
const BG = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

describe('the words on the page', () => {
  it('says how many reads got no answer, that the change is not lost, and what to do', () => {
    const t = fcOrgSilentText({ misses: 3, waitSec: 8 });
    expect(t).toBe('The org is not answering: 3 status reads in a row got no answer (8 s each), so this item is slow, not lost — the change was sent. '
      + 'Nothing to do yet: it is asked again by itself, and after 6 unanswered reads the org is read to see whether the change landed. '
      + 'If most items go this way, press Stop after this one, check your connection and that the org opens in the browser, then run the items that are left again.');
    expect(fcOrgSilentText({ misses: 1 })).toMatch(/^The org is not answering: 1 status read in a row got no answer \(8 s each\)/);
  });
  it('the sixth miss is the last: the note says the org is read now, not that it is asked again', () => {
    const t = fcOrgSilentText({ misses: 6, waitSec: 8 });
    expect(t).toContain('6 status reads in a row got no answer (8 s each)');
    expect(t).toContain('Nothing to do yet: the org itself is now read to see whether the change landed. ');
    expect(t).not.toContain('asked again by itself');
    expect(t).toMatch(/run the items that are left again\.$/);
  });
  it('no miss, or an answer again, is no note', () => {
    for (const m of [{ misses: 0 }, {}, null, undefined, { misses: -2 }, { misses: 'x' }]) expect(fcOrgSilentText(m)).toBe('');
  });
  it('the "after 6" in the text is the background’s own limit', () => {
    expect(BG).toContain('if (++pollMisses <= 5) continue;');
  });
});

// ── the deploy, with Salesforce stubbed: the first two status reads hang, the third answers ──
const WORLD = ['API_VERSION', 'assertOrgWritable', 'sfFetch', 'sfFetchWithProxy', 'sfErrorText', 'sfErrorMsg', 'chrome', 'sftkDeployTellMiss'];
function world(hang, told) {
  let polls = 0;
  globalThis.API_VERSION = 'v62.0';
  globalThis.assertOrgWritable = async () => {};
  globalThis.sfErrorText = async () => 'refused';
  globalThis.sfErrorMsg = s => `HTTP ${s}`;
  globalThis.sfFetch = async () => ({ ok: true, status: 201, json: async () => ({ id: '0Af000000000001' }) });
  globalThis.sfFetchWithProxy = async () => {
    if (++polls <= hang) throw new Error('Request timed out after 8 s — URL: x');
    return { ok: true, status: 200, body: JSON.stringify({ deployResult: { done: true, success: true } }) };
  };
  globalThis.chrome = { runtime: { sendMessage: m => { told.push(m); return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.')); } } };
  globalThis.sftkDeployTellMiss = E.sftkDeployTellMiss;
}
afterEach(() => { vi.useRealTimers(); for (const k of WORLD) delete globalThis[k]; });
const settle = async p => { const done = p.then(v => ({ v }), e => ({ e })); await vi.runAllTimersAsync(); return done; };

describe('the background tells an unanswered status read as it happens', () => {
  it('each miss in a row is told with its count, and the answer after them takes the note off', async () => {
    vi.useFakeTimers();
    const told = [];
    world(2, told);
    const { v } = await settle(E.sfMetadataDeploy('https://x.my.salesforce.com', 'S', btoa('zip')));
    expect(v).toEqual({ success: true });
    expect(told).toEqual([
      { type: 'SF_DEPLOY_STATUS_MISS', orgUrl: 'https://x.my.salesforce.com', jobId: '0Af000000000001', misses: 1, waitSec: 8 },
      { type: 'SF_DEPLOY_STATUS_MISS', orgUrl: 'https://x.my.salesforce.com', jobId: '0Af000000000001', misses: 2, waitSec: 8 },
      { type: 'SF_DEPLOY_STATUS_MISS', orgUrl: 'https://x.my.salesforce.com', jobId: '0Af000000000001', misses: 0, waitSec: 8 },
    ]);
  });
  it('a deploy whose status reads all answer tells nothing', async () => {
    vi.useFakeTimers();
    const told = [];
    world(0, told);
    await settle(E.sfMetadataDeploy('https://x.my.salesforce.com', 'S', btoa('zip')));
    expect(told).toEqual([]);
  });
  it('six misses in a row end the wait as "submitted", each one told; no page listening is no error', async () => {
    vi.useFakeTimers();
    const told = [];
    world(99, told);
    const { e } = await settle(E.sfMetadataDeploy('https://x.my.salesforce.com', 'S', btoa('zip')));
    expect(e.sftkSubmitted).toBe(true);
    expect(told.map(m => m.misses)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('telling never throws: no chrome, or a sendMessage that throws', () => {
    delete globalThis.chrome;
    expect(() => E.sftkDeployTellMiss('https://x', 'J', 1)).not.toThrow();
    globalThis.chrome = { runtime: { sendMessage: () => { throw new Error('Extension context invalidated.'); } } };
    expect(() => E.sftkDeployTellMiss('https://x', 'J', 1)).not.toThrow();
  });
  it('the deploy alone (as other tests slice it) runs without the helper', () => {
    expect(BG).toContain("if (checkOnly !== true && typeof sftkDeployTellMiss === 'function') sftkDeployTellMiss(orgUrl, jobId, pollMisses + 1);");
    expect(BG).toContain("if (pollMisses && checkOnly !== true && typeof sftkDeployTellMiss === 'function') sftkDeployTellMiss(orgUrl, jobId, 0);");
  });
  // review 2026-12-11: the note says "the change was sent"; a check-only deploy sends none (the XML box's check, the
  // delete check), so its unanswered status reads are not told to a page that has another row in work
  it('a check-only deploy tells nothing, whether its reads answer again or never do', async () => {
    vi.useFakeTimers();
    const told = [];
    world(2, told);
    const { v } = await settle(E.sfMetadataDeploy('https://x.my.salesforce.com', 'S', btoa('zip'), undefined, true));
    expect(v.success).toBe(true);
    world(99, told);
    const { e } = await settle(E.sfMetadataDeploy('https://x.my.salesforce.com', 'S', btoa('zip'), undefined, true));
    expect(e).toBeInstanceOf(Error);
    expect(e.sftkSubmitted).toBeUndefined();
    expect(told).toEqual([]);
  });
});

describe('Field Cleaner shows it where the wait is', () => {
  it('listens for the message, for this org and only while a row is in work', () => {
    expect(FC).toContain("if (!m || m.type !== 'SF_DEPLOY_STATUS_MISS' || !_fixingRow || typeof fcOrgSilentText !== 'function') return;");
    expect(FC).toContain('if (host(m.orgUrl) === host(_orgUrl)) _orgSilentShow(fcOrgSilentText(m));');
  });
  it('a run has one note above its list; a single row gets it under itself; the row’s end takes it off', () => {
    expect(FC).toContain('<div class="fc-prev-logic fc-plan-run-note" role="status" hidden></div>');
    expect(FC).toContain("const item = (!run && _fixingRow) ? eid(`fcItem_${_fixingRow}`) : null;");
    expect(FC).toContain("finally { _orgSilentShow(''); _fixSwap = null; _fixWay = ''; _fixingRow = ''; _subjectSync(); }");
  });
  it('the note is drawn with the theme’s own colours', () => {
    const rule = /\.fc-org-silent \{[^}]*\}/.exec(CSS)[0];
    expect(rule).toContain('var(--warning)');
    expect(rule).toContain('var(--text)');
    expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(/);
  });
});
