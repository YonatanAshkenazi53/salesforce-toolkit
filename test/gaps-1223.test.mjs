// Owner 2026-12-23: the items left open from the scan of the same day, fixed for 1.1.1.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction } from './extract.mjs';

const rd = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const DEP = rd('studio-deploy.js'), HIST = rd('studio-history.js'), POP = rd('popup.js'), CORE = rd('studio-core.js'), FC = rd('field-cleaner.js'), CSS = rd('studio.css');
const load = (file, name) => extractFunction(file, name);

describe('Rescan checks the parents again', () => {
  const stale = load('studio-deploy.js', 'sftkParentVerdictStale');
  it('a mark older than the Rescan press is stale; a newer one, or no press, is not', () => {
    expect(stale({ at: '2026-12-23T10:00:00.000Z' }, '2026-12-23T10:05:00.000Z')).toBe(true);
    expect(stale({ at: '2026-12-23T10:06:00.000Z' }, '2026-12-23T10:05:00.000Z')).toBe(false);
    expect(stale({ at: '2026-12-23T10:00:00.000Z' }, '')).toBe(false);
    expect(stale(null, '2026-12-23T10:05:00.000Z')).toBe(false);
  });
  it('both Rescan buttons stamp the press, and only a cheap parent is checked by itself', () => {
    expect(DEP.match(/_depParentsRecheckAt = new Date\(\)\.toISOString\(\);/g).length).toBe(2);
    expect(DEP).toContain("&& s.srcCount != null && s.srcCount <= SFTK_DEPLOY_AUTOCHECK_MAX) state = 'checking';   // Rescan was pressed after this mark");
  });
});

describe('History: a card keeps its opened sections over a redraw', () => {
  const key = load('studio-history.js', 'sftkHistSectionKey');
  it('the key is the run, the section class and its place', () => {
    expect(key('r1', 'ds-history-links ds-history-links-failed', 2)).toBe('r1|ds-history-links.ds-history-links-failed|2');
    expect(key('r1', 'ds-history-links-failed  ds-history-links', 2)).toBe(key('r1', 'ds-history-links ds-history-links-failed', 2));
    expect(key('r1', 'ds-history-errors', 1)).not.toBe(key('r2', 'ds-history-errors', 1));
  });
  it('both card kinds carry the run id, and the redraw puts the open state back', () => {
    expect(HIST).toContain('<div class="ds-history-card" data-hcard="${esc(run.id || \'\')}">');
    expect(HIST).toContain('<div class="ds-history-card ds-history-card-tool" data-hcard="${esc(run.id || \'\')}">');
    expect(HIST).toContain('const _openWas = _histSectionsTake();');
    expect(HIST).toContain('setTimeout(() => _histSectionsBack(_openWas), 0);');
  });
});

describe('Flows restore: what was restored is unticked after a partly failed restore', () => {
  const untick = load('popup.js', 'sftkRestoreUntickDone');
  it('only the entries that failed stay ticked', () => {
    const a = { n: 'a' }, b = { n: 'b' }, c = { n: 'c' };
    expect([...untick(new Set([0, 1, 2]), [a, b, c], [a, c])]).toEqual([1]);
    expect([...untick(new Set([0, 2]), [a, b, c], [])]).toEqual([0, 2]);
    expect([...untick(new Set(), [a], [a])]).toEqual([]);
  });
  it('the handler uses it only when something failed and something went through', () => {
    expect(POP).toContain('if (errors.length && successes.length) {');
    expect(POP).toContain('restoreSelected = sftkRestoreUntickDone(restoreSelected, restoreBackupFlows, successes);');
  });
});

describe('small lists are read again after the user comes back to the tab', () => {
  const away = extractFunction('studio-core.js', 'sftkAwayLongEnough');
  it('five seconds away counts; a glance, or never hidden, does not', () => {
    expect(away(1000, 7000)).toBe(true);
    expect(away(1000, 3000)).toBe(false);
    expect(away(0, 9000)).toBe(false);
  });
  it('the lists it empties are the ones filled on demand; the tick-lists are left', () => {
    const body = CORE.slice(CORE.indexOf('function sftkForgetPickLists() {'), CORE.indexOf('let _sftkHiddenAt'));
    for (const n of ['_refFieldCache', '_extIdDataCache', '_pkObjCache', '_bldObjCache', '_faObjList']) expect(body).toContain(n);
    expect(body).not.toContain('_drObjState');
    expect(body).not.toContain('availableObjects');
  });
});

describe('Field Cleaner: a late answer keeps the Done rows', () => {
  it('the redraw puts the same nodes back and takes them off the blocker count', () => {
    const i = FC.indexOf('async function _redrawJoined(scan) {'), body = FC.slice(i, FC.indexOf('async function renderResults(', i));
    expect(body).toContain("const keep = [...document.querySelectorAll('#fcResults .fc-item-fixed')];");
    expect(body).toContain('fcUndoKeepTarget(id, cardsBefore, _flowCards)');
    expect(body).toContain('for (const t of fcDoneBlockerTypes(kept, scan.deps,');
    expect(body).not.toContain('scan.deps = scan.deps.filter(');
  });
});

describe('light theme: the four small coloured texts use the theme colours', () => {
  it('no fixed mid-tone is left on them', () => {
    expect(CSS).toContain('.ds-drift-row-yellow .ds-drift-row-pct { color: var(--warning); }');
    expect(CSS).toContain('.ds-drift-row-green  .ds-drift-row-pct { color: var(--success); }');
    expect(CSS).toContain('.ds-fm-leg-same  { color: var(--success); }');
    expect(CSS).toContain('.ds-fa-low { color: var(--warning); font-weight: 600; }');
    expect(CSS).toContain('.ds-sync-c { color: var(--warning); }');
  });
});

describe('the licence screen says data blending', () => {
  it('no "PII masking" in the terms', () => {
    const T = rd('sftk-terms.js');
    expect(T).not.toContain('PII masking');
    expect(T).toContain('Data blending is <strong>pseudonymisation, not anonymisation</strong>');
  });
});
