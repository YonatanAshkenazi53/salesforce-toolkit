// The result of a dry run, tidied (owner 2026-12-04, two screenshots of a finished dry run): the engine's notes
// marked — "i dont think we need all of this"; the bars of the objects marked — "the marked section ... should be on
// top of the dry run table"; "when dry run is finished, scroll down to show the reasults automatically if needed" /
// "the table thing = reasults"; and the Automation card marked under the run's card — "this card should be embedded
// with the card above it".
// Live: vsrc -> vtgt, a dry run of 8 inserts — 1 bar above the table, 0 bars in the fold, 2 notes in their own
// closed fold ("3 lines + 2 notes").
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const R = extractFunctions('studio-reconcile.js', ['sftkRunLineIsNote', 'sftkResultNeedsScroll']);
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const REC = read('studio-reconcile.js'), DEP = read('studio-deploy.js'), CSS = read('studio.css');

describe('sftkRunLineIsNote', () => {
  it('a note of the engine is a note', () => {
    expect(R.sftkRunLineIsNote('ds-prog-row ds-prog-note', 'ℹ Account: Fax: 1 empty in the source of 1')).toBe(true);
    expect(R.sftkRunLineIsNote('ds-prog-row', '  ℹ skipped 5 mapped field(s) the target org can\'t accept')).toBe(true);
  });
  it('a step, a result, an error, a warning and an object\'s bar are not', () => {
    expect(R.sftkRunLineIsNote('ds-prog-row', '🧪 Checking 117 update(s) of Account')).toBe(false);
    expect(R.sftkRunLineIsNote('ds-prog-row', '✅ 🧪 Account updates: 117 of 117 would be written')).toBe(false);
    expect(R.sftkRunLineIsNote('ds-prog-row ds-prog-err', 'ℹ a note painted as an error stays in sight')).toBe(false);
    expect(R.sftkRunLineIsNote('ds-prog-row ds-prog-warn', '⚠ Contact: 0 of 1 would be written')).toBe(false);
    expect(R.sftkRunLineIsNote('ds-prog-row ds-prog-card', 'Account dry run: 1 would be refused')).toBe(false);
  });
});

describe('sftkResultNeedsScroll', () => {
  it('a result below the fold or above the top is scrolled to', () => {
    expect(R.sftkResultNeedsScroll(1400, 1900, 900)).toBe(true);
    expect(R.sftkResultNeedsScroll(-300, 200, 900)).toBe(true);
  });
  it('a result of which only a sliver shows is scrolled to', () => {
    expect(R.sftkResultNeedsScroll(860, 1400, 900)).toBe(true);
  });
  it('a result on the screen is left where it is', () => {
    expect(R.sftkResultNeedsScroll(200, 700, 900)).toBe(false);
    expect(R.sftkResultNeedsScroll(600, 1500, 900)).toBe(false);
    expect(R.sftkResultNeedsScroll(820, 880, 900)).toBe(false);   // a short result, all of it showing
  });
});

describe('the page', () => {
  it('a finished dry run puts the bars of its objects above the table and the notes one fold deeper', () => {
    expect(REC).toContain("const bars = rest.filter(n => n.nodeType === 1 && n.classList.contains('ds-prog-card'));");
    expect(REC).toContain("if (tbl) top.insertBefore(box, tbl); else top.appendChild(box);");
    expect(REC).toContain("nd.className = 'ds-prog-notes';");
    expect(REC).not.toContain("nd.open = true");
  });
  it('a finished dry run brings its result into view', () => {
    expect(REC).toContain('setTimeout(_recShowResult, 80);');
    expect(REC).toContain("if (sftkResultNeedsScroll(r.top, r.bottom, window.innerHeight)) v.scrollIntoView({ block: 'start', behavior: 'smooth' });");
  });
  it('the Automation panel is inside the run\'s card, still above the log', () => {
    const bar = DEP.indexOf('<div class="ds-dep-actionbar">'), panel = DEP.indexOf('<div id="dsDepPausePanel" class="ds-dep-foot"></div>'), log = DEP.indexOf('<div id="dsRecProgress" class="ds-rec-progress"></div>');
    expect(bar).toBeGreaterThan(0);
    expect(panel).toBeGreaterThan(bar);
    expect(log).toBeGreaterThan(panel);
    expect(DEP.slice(panel, log)).toMatch(/^<div id="dsDepPausePanel" class="ds-dep-foot"><\/div>\s*<\/div>/);
    expect(CSS).toContain('.ds-dep-actionbar .ds-dep-pause { border: none; padding: 0; background: transparent; }');
  });
});
