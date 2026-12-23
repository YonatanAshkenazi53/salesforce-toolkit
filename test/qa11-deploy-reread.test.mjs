// QA 1.1 finding 55: a failed read of the automation lists is tried again when the page is drawn again (Rescan).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const DEP = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8');
const { sftkDepPauseNeedsRead: needs, sftkDepPauseMarkStale: markStale } = extractFunctions('studio-deploy.js', ['sftkDepPauseNeedsRead', 'sftkDepPauseMarkStale']);
const key = 'https://t.my.salesforce.com|Account,Contact';

describe('when the page reads an automation list from the org', () => {
  it('never read, or another target / object set: read', () => {
    expect(needs({ on: false, key: '', list: null, error: '' }, key)).toBe(true);
    expect(needs({ on: true, key: 'https://other|Account', list: { rules: [] }, error: '' }, key)).toBe(true);
    expect(needs(null, key)).toBe(true);
  });
  it('read and listed: only painted', () => {
    expect(needs({ on: true, key, list: { rules: [] }, error: '' }, key)).toBe(false);
  });
  it('a read in flight is not started twice', () => {
    expect(needs({ on: true, key, list: null, error: '' }, key)).toBe(false);
  });
  it('the last read failed: read again', () => {
    expect(needs({ on: true, key, list: null, error: 'Target is not open in a Chrome tab' }, key)).toBe(true);
  });
});

describe('the three lists use it', () => {
  it('flows, validation rules and duplicate rules', () => {
    expect(DEP).toContain('if (sftkDepPauseNeedsRead(_depFlowPause, key)) load(); else {');
    expect(DEP).toContain('if (sftkDepPauseNeedsRead(_depRulePause, key)) load(); else {');
    expect(DEP).toContain('if (!sftkDepPauseNeedsRead(_depDupePause, key)) {');
  });
  it('a new read starts clean, so the error line goes when the read succeeds', () => {
    expect(DEP).toContain("_depFlowPause = { on: true, all: !!(box && box.checked), key, list: null, error: '' };");
    expect(DEP).toContain("_depRulePause = { on: true, all: !!(box && box.checked), key, list: null, error: '' };");
    expect(DEP).toContain("_depDupePause = { on: true, key, list: null, error: '' };");
  });
  it('Rescan draws the page again, which is what the line on the panel promises', () => {
    const i = DEP.indexOf('function _depRescan(');
    expect(i).toBeGreaterThan(-1);
    expect(DEP.slice(i, DEP.indexOf('\n}\n', i))).toContain('renderDeploy(');
    expect(DEP).toContain('press 🔄 Rescan to read them again.');
  });
});

// Owner 2026-12-23 (found while recording the 1.1 video): a rule made in the target after the page opened was
// not listed, and Rescan did not read the lists again.
describe('Rescan reads the automation lists again', () => {
  it('a list that was read is marked stale, and a stale list is read', () => {
    const read = { on: true, key, list: { rules: [{ id: '03d1' }] }, error: '' };
    expect(needs(read, key)).toBe(false);
    markStale([read]);
    expect(needs(read, key)).toBe(true);
  });
  it('a list never switched on is left alone, and a missing one does not throw', () => {
    const off = { on: false, key: '', list: null, error: '' };
    markStale([off, null, undefined]);
    expect(off.stale).toBeUndefined();
  });
  it('the fresh state a read starts with carries no stale mark', () => {
    for (const m of DEP.matchAll(/_dep(?:Dupe|Flow|Rule)Pause = \{ on: true,[^}]*\}/g)) expect(m[0]).not.toContain('stale');
    expect([...DEP.matchAll(/_dep(?:Dupe|Flow|Rule)Pause = \{ on: true,/g)].length).toBe(3);
  });
  it('the Rescan button marks all three before it scans', () => {
    const at = DEP.indexOf("eid('dsDepRescanAll')?.addEventListener('click'");
    const body = DEP.slice(at, at + 420);
    expect(body).toContain('sftkDepPauseMarkStale([_depDupePause, _depFlowPause, _depRulePause]);');
    expect(body.indexOf('sftkDepPauseMarkStale')).toBeLessThan(body.indexOf('_depRescan(p,'));
  });
});

// The scan for redraws that lose finished work (2026-12-23): a re-read of children only cleared every object's ticks.
describe('a re-read of some children keeps the ticks of the others', () => {
  const { sftkDepKeepChildSel: keep } = extractFunctions('studio-deploy.js', ['sftkDepKeepChildSel']);
  it('only the objects read again lose theirs', () => {
    const sel = { Contacts: { push: new Set(['c1']) }, 'Contacts.Cases': { push: new Set(['k1']) }, Opportunities: { push: new Set(['o1']) } };
    const out = keep(sel, ['Contacts', 'Contacts.Cases']);
    expect(Object.keys(out)).toEqual(['Opportunities']);
    expect(out.Opportunities).toBe(sel.Opportunities);
  });
  it('nothing read again, or nothing ticked', () => {
    expect(Object.keys(keep({ A: 1 }, []))).toEqual(['A']);
    expect(keep(null, ['A'])).toEqual({});
  });
  it('the root ticks are cleared only when the root is read again', () => {
    expect(DEP).toContain('else _recChildSel = sftkDepKeepChildSel(_recChildSel, _reKeys);');
    expect(DEP).toContain("_reRoot = !Array.isArray(o.from) || o.from.includes('');");
  });
});
