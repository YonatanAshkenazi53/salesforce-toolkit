// 2026-11-28 (owner): "Did we make sure you can't use the app if you didn't accept the terms in the first usage?"
// The pages asked; the background did not. It does now.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BG = read('background.js'), TM = read('sftk-terms.js');
const grab = (src, name) => { const a = src.indexOf('function ' + name + '('); let d = 0, i = src.indexOf('{', a); for (; i < src.length; i++) { if (src[i] === '{') d++; else if (src[i] === '}' && --d === 0) break; } return new Function('return ' + src.slice(a, i + 1))(); };

describe('the background holds the licence terms too', () => {
  it('its version is the pages\' version', () => {
    const bg = Number(/const SFTK_BG_TERMS_VERSION = (\d+);/.exec(BG)[1]);
    expect(bg).toBe(grab(TM, 'sftkTermsVersion')());
    expect(BG).toContain("chrome.storage.local.get('sftk_terms_accepted')");
    expect(grab(TM, 'sftkTermsKey')()).toBe('sftk_terms_accepted');
  });
  it('accepted means a readable record with a date, of this version or later — and it agrees with the pages', () => {
    const ok = grab(BG, 'sftkBgTermsAccepted'), needs = grab(TM, 'sftkTermsNeedsAccept');
    const cases = [undefined, null, 'x', {}, { version: 3 }, { version: 'x', acceptedAt: 'd' }, { version: 2, acceptedAt: 'd' }, { version: 3, acceptedAt: 'd' }, { version: 4, acceptedAt: 'd' }];
    expect(cases.map(c => ok(c, 3))).toEqual([false, false, false, false, false, false, false, true, true]);
    for (const c of cases) expect(ok(c, 3)).toBe(!needs(c, 3).needed);
    expect(ok({ version: 3, acceptedAt: 'd' }, NaN)).toBe(false);
  });
  it('no message is dispatched, and no run is claimed, before the terms are known to be accepted', () => {
    const l = BG.slice(BG.indexOf('chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {'), BG.indexOf('async function handleMessage(message) {'));
    expect(l.split('handleMessage(message)').length - 1).toBe(1);
    expect(l.split('_runClaimPort(sender)').length - 1).toBe(1);
    expect(l).toContain("const go = () => { if (SFTK_RUN_MESSAGES.has(message?.type)) _runClaimPort(sender); return handleMessage(message); };");
    expect(l).toContain('(_sftkBgTermsOk ? go() : sftkBgTermsOk().then(ok => ok ? go() : { error: SFTK_BG_TERMS_REFUSAL, termsNotAccepted: true }))');
  });
  it('the trace hotkey writes nothing without them: it opens the Toolkit instead', () => {
    const c = BG.slice(BG.indexOf('chrome.commands?.onCommand?.addListener('), BG.indexOf('chrome.alarms?.onAlarm?.addListener('));
    expect(c.split('sftkHotkeyToggleTrace()').length - 1).toBe(1);
    expect(c).toContain('sftkBgTermsOk().then(ok => { if (ok) return sftkHotkeyToggleTrace();');
    expect(c).toContain("chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') })");
  });
});
