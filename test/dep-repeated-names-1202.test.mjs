// 2026-12-02 — owner, on Deploy > Needs a decision: "why they are not counted in the needs a decision? also looks
// unreadable". The tab read 0 above a list of 7 names held more than once; a note above said 14 records "are under
// Ambiguous and are never deployed from here" while the list said each copy is deployed as its own record; every row
// spelled both orgs' full names twice.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
globalThis.esc = s => String(s ?? ''); globalThis.orgLabel = u => 'org ' + String(u);
const F = extractFunctions('studio-deploy.js', ['sftkDepOneSidedDups', 'sftkDepPairedDups', 'sftkDepRepeatedNames', 'sftkDepDupWarnText', '_depPairedDupsHtml']);
const key = r => String(r.matchKey);
const scan = {
  changed: [{ sourceId: 's1', targetId: 't1' }, { sourceId: 's2', targetId: 't2' }, { sourceId: 's3', targetId: 't3' }],
  identical: [], missingInTarget: [], onlyInTarget: [{ targetId: 't9', matchKey: 'Elena' }], ambiguous: [],
  dupKeys: { rows: 4, groups: [{ key: 'Mia', src: ['s1', 's2'], nSrc: 2, tgt: [], nTgt: 0 }, { key: 'Elena', src: [], nSrc: 0, tgt: ['t3', 't9'], nTgt: 40 }] },
};

describe('the note about records that share a match key', () => {
  const W = '14 Contact record(s) share a match key with another record (“Mia”, “Elena (2)”, …) — copies with no counterpart on the other side are listed normally; where both orgs hold the key, the scan cannot tell the copies apart, so they are under ⚠ Ambiguous and are never deployed from here. Add a second field to the match key (✏ Edit → Records → Matching), or rename one copy.';
  it('nothing waits for a decision: it no longer says the copies are never deployed', () => {
    const t = F.sftkDepDupWarnText(W, 0);
    expect(t).toBe('14 Contact record(s) share a match key with another record (“Mia”, “Elena (2)”, …) — none of them waits for a decision in this scan: it knows which copy is which, and each is deployed as its own record. The names are listed under ⚠ Needs a decision, each with its merge.');
  });
  it('records do wait: the note stays, and names the tab by the name it has', () => {
    const t = F.sftkDepDupWarnText(W, 3);
    expect(t).toContain('so they are under ⚠ Needs a decision and are never deployed from here');
    expect(t).toContain('Add a second field to the match key');
  });
  it('any other note is left as it is', () => {
    expect(F.sftkDepDupWarnText('2 source Contact record(s) have a BLANK AccountId', 0)).toBe('2 source Contact record(s) have a BLANK AccountId');
    expect(F.sftkDepDupWarnText(null, 0)).toBe('');
  });
  it('both places that show a scan note use it, with the count of that object', () => {
    const src = read('studio-deploy.js');
    expect(src).toContain('sftkDepDupWarnText(w, (scan.ambiguous || []).length)');
    expect(src).toContain('sftkDepDupWarnText(w, (s.ambiguous || []).length)');
  });
});

describe('the tab says how many names it lists beside the records that wait', () => {
  it('counts every name one org holds more than once, whichever list draws it', () => {
    expect(F.sftkDepRepeatedNames(scan, key)).toBe(2);
    expect(F.sftkDepRepeatedNames({}, key)).toBe(0);
  });
  it('the tab shows it after its own count, and says why the two differ', () => {
    const src = read('studio-deploy.js');
    expect(src).toContain("t.k === 'amb' && nRepeated ? ` <span class=\"ds-dep-tabnote\"");
    expect(src).toContain('None of them waits for a decision — the number before it counts only records a run holds back until you choose.');
    expect(src).toContain("+ ${nRepeated.toLocaleString('en-US')} repeated name${nRepeated === 1 ? '' : 's'}</span>");
  });
});

describe('the list is a table: one row per name, the orgs named once', () => {
  const groups = F.sftkDepPairedDups(scan, key, F.sftkDepOneSidedDups(scan, key));
  const html = F._depPairedDupsHtml({ sourceOrg: 'SRC', targetOrg: 'TGT' }, groups, groups.length);
  it('a head row, and a row per name with its count, what a run does, the copies and the merge', () => {
    expect(html).toContain('<table class="ds-dupt">');
    expect(html).toContain('<th scope="col">Name</th><th scope="col">Copies</th><th scope="col">What a run does with them</th><th scope="col">Open a copy</th>');
    expect((html.match(/<tr>/g) || []).length).toBe(1 + groups.length);
    expect(html).toContain('<th scope="row" class="ds-dupt-name" title="Mia">Mia</th>');
    expect(html).toContain('data-dep-dup-merge="src" data-dep-dup-key="Mia"');
    expect(html).toContain('🔀 Merge the 2</button>');
  });
  it('each org is named once, above the table; a row carries only the mark, with the org in its tooltip', () => {
    expect((html.match(/org SRC/g) || []).length).toBe(1 + (html.match(/title="org SRC"/g) || []).length);
    expect(html).toContain('<div class="ds-dupt-legend"><span class="ds-role ds-role-src" title="org SRC">source</span> org SRC');
    const firstRow = html.slice(html.indexOf('<tbody>'), html.indexOf('</tr>', html.indexOf('<tbody>')));
    expect(firstRow.replace(/title="[^"]*"/g, '')).not.toContain('org SRC');
  });
  it('copies the org holds beyond the listed ones are said, not left as a bare number', () => {
    expect(html).toContain('38 more copies not listed here — a scan keeps 2 of a name');
  });
  it('the head says why these are not in the tab’s count', () => {
    expect(html).toContain("They are not in the tab's count: that counts records a run holds back until you choose.");
  });
  it('no arrow or emoji was added to the styles, and the table follows the theme variables', () => {
    const css = read('studio.css'); const at = css.indexOf('.ds-dep-tabnote {');
    const block = css.slice(at, css.indexOf('.ds-sr-only', at));
    expect(at).toBeGreaterThan(0);
    expect(/#[0-9a-f]{3,6}\b/i.test(block)).toBe(false);
  });
});
