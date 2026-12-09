// 2026-12-09 - two rows of the backlog, from the audit of 2026-11-28:
// (1) "After an update nothing tells the user" - the version stands beside the name and the first open after an update
//     shows one line; (2) the licence gate: nothing behind it opens, a save that fails keeps it, a missing script is said.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const W = extractFunctions('studio-whatsnew.js', ['sftkWnUpdateNotice']);
const TERMS = read('sftk-terms.js'), WN = read('studio-whatsnew.js');

describe('the line after an update', () => {
  it('a first install is not an update: no line, the version is remembered', () => {
    expect(W.sftkWnUpdateNotice('1.1.0', '')).toEqual({ show: false, store: true, text: '' });
    expect(W.sftkWnUpdateNotice('1.1.0', undefined).store).toBe(true);
  });
  it('the same version: nothing', () => {
    expect(W.sftkWnUpdateNotice('1.1.0', '1.1.0')).toEqual({ show: false, store: false, text: '' });
  });
  it('another version: the line names both, and it is NOT remembered until answered', () => {
    const n = W.sftkWnUpdateNotice('1.1.0', '1.0.0');
    expect(n.show).toBe(true);
    expect(n.store).toBe(false);
    expect(n.text).toBe('Updated to version 1.1.0 (from 1.0.0).');
  });
  it('no manifest version: nothing is shown or stored', () => {
    expect(W.sftkWnUpdateNotice('', '1.0.0')).toEqual({ show: false, store: false, text: '' });
  });
  it('the line waits for the licence gate, and is remembered by its two buttons only', () => {
    expect(WN).toContain("if (document.getElementById('sftkTermsGate')) { setTimeout(paint, 700); return; }");
    expect(WN).toContain("go.addEventListener('click', () => { remember(); bar.remove(); document.getElementById('dsWhatsNewTop')?.click(); });");
    expect(WN).toContain("x.addEventListener('click', () => { remember(); bar.remove(); });");
    expect(WN).toContain("v.textContent = 'v' + version;");
  });
});

describe('the licence gate holds the page', () => {
  it('everything behind it is inert and keys outside the dialog never reach the page', () => {
    expect(TERMS).toContain('for (const el of shut) el.inert = true;');
    expect(TERMS).toContain("window.addEventListener('keydown', keys, true);");
    expect(TERMS).toContain('if (!host.contains(e.target)) { e.stopImmediatePropagation(); e.preventDefault();');
  });
  it('accepting opens the page again; a save that fails does not let the page through', () => {
    const i = TERMS.indexOf("yes.addEventListener('click'"), j = TERMS.indexOf("no.addEventListener('click'");
    const body = TERMS.slice(i, j);
    expect(body).not.toContain('alert(');
    expect(body.indexOf('return;')).toBeLessThan(body.indexOf('resolve(true)'));
    expect(body).toContain('Your acceptance could not be saved (');
    expect(body).toContain('Press Accept and continue again');
    expect(body).toContain('open();');
  });
  it('a page whose licence script did not load says so and stops', () => {
    for (const f of ['popup.js', 'studio-core.js', 'apex-log-viewer.js']) {
      const s = read(f), i = s.indexOf("if (typeof sftkTermsGate !== 'function') {");
      expect(i, f).toBeGreaterThan(-1);
      const blk = s.slice(i, i + 900);
      expect(blk, f).toContain('The Toolkit did not start.');
      expect(blk, f).toContain('Reload the extension at chrome://extensions');
      expect(blk.indexOf('return;'), f).toBeLessThan(blk.indexOf("if (typeof sftkTermsGate === 'function'"));
    }
  });
  it('the Activity feed never opens over the gate', () => {
    expect(read('sftk-feed.js')).toContain("if (document.getElementById('sftkTermsGate')) setTimeout(go, 700); else open();");
  });
  it('the comment of sftkTermsNeedsAccept says what the code does with a newer acceptance', () => {
    expect(TERMS).toContain('is honoured, the same rule the background applies (have >= want)');
    expect(TERMS).not.toContain('from a NEWER version\n// than this build knows about means "ask again"');
  });
});
