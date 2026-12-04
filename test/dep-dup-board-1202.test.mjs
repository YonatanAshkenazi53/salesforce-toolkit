// 2026-12-02 — owner: "about duplicate records, please make sure we see them grouped by object, and we must say if
// they are at the source or the target. we should always offer to first handle dupes merge on the source and target
// grouped by object. because a deployment can hold multiple objects" / "they show under needs a decision only after
// the button is clicked". The names sat in a note (5 of 7), each child object in a card of its own, the merge behind
// a button that changed the object the records panel shows.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
globalThis.esc = s => String(s ?? '').replace(/</g, '&lt;'); globalThis.orgLabel = u => 'org ' + String(u);
globalThis._depFoldOpen = () => ' open';
const F = extractFunctions('studio-deploy.js', ['sftkDepDupBoard', '_depDupBoardHtml']);
const objects = [{ pathKey: '', obj: 'Account' }, { pathKey: '0', obj: 'Contact' }, { pathKey: '1', obj: 'Case' }];
const scan = {
  dupKeys: { rows: 4, keys: ['Acme'], groups: [{ key: 'Acme', src: ['a1', 'a2'], nSrc: 2, tgt: ['b1', 'b2'], nTgt: 2 }] },
  children: {
    '0': { dupKeys: { rows: 9, keys: ['Mia', 'Elena', 'Omer', 'x', 'y'], groups: [
      { key: 'Mia', src: ['s1', 's2'], nSrc: 2, tgt: ['t0'], nTgt: 1 },
      { key: 'Elena', src: [], nSrc: 0, tgt: ['t1', 't2'], nTgt: 40 },
      { key: 'Omer', src: [], nSrc: 0, tgt: ['t3', 't4', 't5'], nTgt: 3 }] } },
    '1': { dupKeys: null },
  },
};
const board = F.sftkDepDupBoard(scan, objects);

describe('one board for the deployment: every object, the source and the target apart', () => {
  it('an object is listed when its scan found a name held more than once; the others are not', () => {
    expect(board.map(b => b.obj)).toEqual(['Account', 'Contact']);
    expect(board.map(b => b.pathKey)).toEqual(['', '0']);
  });
  it('a name is under the org that holds the copies — under both when both do; one record is not a duplicate', () => {
    expect(board[0].src.map(g => g.key)).toEqual(['Acme']);
    expect(board[0].tgt.map(g => g.key)).toEqual(['Acme']);
    expect(board[1].src.map(g => g.key)).toEqual(['Mia']);
    expect(board[1].tgt.map(g => g.key)).toEqual(['Elena', 'Omer']);   // Mia has one record in the target
  });
  it('the count is what the org holds, the ids are what the scan kept; names the scan did not keep are counted', () => {
    expect(board[1].tgt[0]).toEqual({ key: 'Elena', ids: ['t1', 't2'], n: 40 });
    expect(board[1].names).toBe(5);
    expect(board[1].unlisted).toBe(2);
  });
  it('a scan stored by an earlier build (examples only) is still read, and marked', () => {
    const old = F.sftkDepDupBoard({ dupKeys: { rows: 2, keys: ['A'], examples: [{ key: 'A', src: ['1', '2'], tgt: [] }] } }, [objects[0]]);
    expect(old[0].stale).toBe(true);
    expect(old[0].src[0].n).toBe(2);
  });
  it('nothing held twice anywhere: no board', () => {
    expect(F.sftkDepDupBoard({ children: {} }, objects)).toEqual([]);
    expect(F._depDupBoardHtml({}, [], null)).toBe('');
  });
});

describe('the card', () => {
  const html = F._depDupBoardHtml({ sourceOrg: 'SRC', targetOrg: 'TGT' }, board, pk => (pk ? '' : '<div class="ds-rec-dup-fix">ways</div>'));
  it('says that duplicates were found and how many, names every object in its head, and is closed until opened (2026-12-03)', () => {
    expect(html).toContain('Duplicate records found');
    expect(html).toMatch(/6 names held more than once, [\d,]+ records, in Account, Contact — open to see them and merge/);
    expect(read('studio-deploy.js')).toContain("<details${_depFoldOpen('dups', false)} class=");
    expect(read('studio-deploy.js')).toContain('delete _settings.deployFolds.dups;');
    expect(read('studio.css')).toContain('.ds-dep-fold.ds-dupb:not([open]) > summary .ds-rec-card-hint.ds-dupb-sum { display: inline; }');
    expect(html).toContain('Merge the copies <b>before you deploy</b>, in the source and in the target, one object at a time');
  });
  it('a section per object, and in it the source and the target each under their own head with the org named', () => {
    expect((html.match(/<section class="ds-dupb-obj"/g) || []).length).toBe(2);
    const contact = html.slice(html.indexOf('data-dupb-obj="0"'));
    expect(contact).toContain('Contact <span class="ds-dep-muted">— 1 name in the source, 2 in the target</span>');
    expect(contact).toContain('<span class="ds-role ds-role-src">source</span> <b>org SRC</b> <span class="ds-dep-muted">— 1 name, 2 records</span>');
    expect(contact).toContain('<span class="ds-role ds-role-tgt">target</span> <b>org TGT</b> <span class="ds-dep-muted">— 2 names, 43 records</span>');
    expect(contact).toContain('<th scope="col">Copies in the target</th>');
  });
  it('every name carries its merge, on its own side and its own object', () => {
    expect(html).toContain('data-dupb-merge="src" data-dupb-path="0" data-dupb-i="0"');
    expect(html).toContain('data-dupb-merge="tgt" data-dupb-path="0" data-dupb-i="1"');
    expect(html).toContain('data-dupb-merge="src" data-dupb-path="" data-dupb-i="0"');
    expect((html.match(/data-dupb-merge="/g) || []).length).toBe(5);
  });
  it('more than one name on a side: all of them in one walk; one name: no such button', () => {
    expect(html).toContain('data-dupb-mergeall="tgt" data-dupb-path="0"');
    expect(html).toContain('🔀 Merge all 2 names in the target</button>');
    expect((html.match(/data-dupb-mergeall=/g) || []).length).toBe(1);
  });
  it('copies the scan did not keep and names it did not list are said, with what to do', () => {
    expect(html).toContain('38 more not listed — a scan keeps 2 of a name; merge these and read both orgs again');
    expect(html).toContain('2 more Contact names are held more than once and not listed — a scan keeps 100 names an object. Merge the ones above, then 🔄 Refresh state: the next ones are listed.');
  });
  it('a side with no duplicate says so and is not left out', () => {
    const only = F._depDupBoardHtml({ sourceOrg: 'SRC', targetOrg: 'TGT' }, F.sftkDepDupBoard({ dupKeys: { rows: 2, keys: ['A'], groups: [{ key: 'A', src: ['1', '2'], nSrc: 2, tgt: [], nTgt: 0 }] } }, [objects[0]]), null);
    expect(only).toContain('<span class="ds-role ds-role-tgt">target</span> <b>org TGT</b> <span class="ds-dep-muted">— no Account name is held more than once here.</span>');
  });
  it('the other ways (matching rule, review, stamp) are folded under the object they belong to', () => {
    expect(html).toContain('Not the same record? Other ways to tell Account records apart</summary><div class="ds-rec-dup-fix">ways</div>');
    expect(html).not.toContain('Other ways to tell Contact records apart');
  });
});

describe('the page', () => {
  const src = read('studio-deploy.js');
  it('draws the board above About this deployment, and no longer as notes', () => {
    expect(src.indexOf('${dupBoardHtml}')).toBeGreaterThan(0);
    expect(src.indexOf('${dupBoardHtml}')).toBeLessThan(src.indexOf("<details${_depFoldOpen('info')}"));
    expect(src).not.toContain('notes.push(sftkRecDupsHtml(');
    expect(src).not.toContain('class="ds-dep-childdup"');
  });
  it('wires the merges, folds with the rest, and marks the object buttons that hold duplicates', () => {
    expect(src).toContain('_depDupBoardWire(p, dupBoard);');
    expect(src).toContain("'lastlog', 'dups', 'opts'];");
    expect(src).toContain('duplicate name${d.names === 1 ? \'\' : \'s\'}</small>');
    expect(src).toContain("const r = await _depMergeCopies(p, side, lbl(g.key), g.ids, { ...opt(hit.b), rescan: false, walk: `${i} of ${plan.length}` });");
  });
  it('the styles follow the theme variables', () => {
    const css = read('studio.css'); const at = css.indexOf('.ds-dupb .ds-dupb-obj {');
    expect(at).toBeGreaterThan(0);
    expect(/#[0-9a-f]{3,6}\b/i.test(css.slice(at))).toBe(false);
  });
});
