// 2026-11-30, two asks of the owner on the Deploy page:
//  1. "here we offer to merge them but when clicked it leads to empty window. needs a decision is empty" — the card
//     counted names used by more than one record; every copy was already paired (the pairs of earlier runs), so no
//     list of the scan held them as a group and the tab the button opened was empty.
//  2. "can we do another tab in the deployment page for the remembered?" / "like we have on synced … with help text"
//     — the paired lists can be narrowed to how the pair was found, each row says it, and the lists say what they mean.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractFunction, extractFunctions } from './extract.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');
const DP = read('studio-deploy.js'), SC = read('studio-scan.js'), RC = read('studio-reconcile.js');
const key = r => String(r.matchKey ?? '');

describe('names held more than once whose copies are already paired', () => {
  const { sftkDepPairedDups: paired, sftkDepOneSidedDups: oneSided } = extractFunctions('studio-deploy.js', ['sftkDepPairedDups', 'sftkDepOneSidedDups']);
  const scan = {
    changed: [{ matchKey: 'Elena', sourceId: 's1', targetId: 't1', viaMemory: true }, { matchKey: 'Omer', sourceId: 's3', targetId: 't3' }],
    identical: [{ matchKey: 'Other', sourceId: 's2', targetId: 't2', viaMemory: true }],
    missingInTarget: [{ matchKey: 'Mia', sourceId: 's8' }, { matchKey: 'Twin', sourceId: 's10' }, { matchKey: 'Twin', sourceId: 's11' }],
    onlyInTarget: [{ matchKey: 'Omer', targetId: 't4' }],
    dupKeys: { rows: 9, keys: ['Elena', 'Omer', 'Mia', 'Twin'], groups: [
      { key: 'Elena', src: ['s1'], nSrc: 1, tgt: ['t1', 't2'], nTgt: 2 },          // both copies paired, each with its own record
      { key: 'Omer', src: ['s3'], nSrc: 1, tgt: ['t3', 't4'], nTgt: 2 },           // one paired, one left over
      { key: 'Mia', src: ['s8', 's9'], nSrc: 2, tgt: [], nTgt: 0 },                // one listed, one in no list of the scan
      { key: 'Twin', src: ['s10', 's11'], nSrc: 2, tgt: [], nTgt: 0 },             // two unpaired: the one-sided list has it
    ] },
  };
  it('lists the names no list of the scan holds as a group, with what the scan did with each copy', () => {
    const known = oneSided(scan, key);
    expect(known.map(g => g.name)).toEqual(['Twin']);
    expect(paired(scan, key, known)).toEqual([
      { name: 'Elena', side: 'tgt', ids: ['t1', 't2'], total: 2, paired: 2, unpaired: 0, other: 0 },
      { name: 'Omer', side: 'tgt', ids: ['t3', 't4'], total: 2, paired: 1, unpaired: 1, other: 0 },
      { name: 'Mia', side: 'src', ids: ['s8', 's9'], total: 2, paired: 0, unpaired: 1, other: 1 },
    ]);
  });
  it('a name the one-sided list already shows is not listed twice; a scan that kept no copies lists nothing', () => {
    expect(paired(scan, key, oneSided(scan, key)).some(g => g.name === 'Twin')).toBe(false);
    expect(paired({ ...scan, dupKeys: { rows: 9 } }, key, [])).toEqual([]);
    expect(paired(null, key, [])).toEqual([]);
  });
  it('the org may hold more copies than the scan kept: the total is the org’s', () => {
    const s = { changed: [], dupKeys: { groups: [{ key: 'Many', src: [], nSrc: 0, tgt: ['a', 'b'], nTgt: 40 }] } };
    expect(paired(s, key, [])[0].total).toBe(40);
  });

  const draw = () => {
    globalThis.esc = s => String(s ?? ''); globalThis.orgLabel = u => String(u);
    return extractFunction('studio-deploy.js', '_depPairedDupsHtml');
  };
  const p = { sourceOrg: 'SRC', targetOrg: 'TGT' };
  it('the line says what a run does with every copy, and offers the merge of all of them', () => {
    const html = draw()(p, paired(scan, key, oneSided(scan, key)), 3);
    expect(html).toContain('3 names that one org holds more than once, with nothing to decide.');
    expect(html).toContain('2 already paired with their own record in');
    expect(html).toContain('1 already paired with its own record in');
    expect(html).toContain('1 with no pair — a run leaves it as it is');
    expect(html).toContain('1 with no pair — a run creates it in');
    expect(html).toContain('1 not in the lists of this scan');
    expect(html).toContain('data-dep-dup-merge="tgt" data-dep-dup-key="Elena"');
    expect(html).toContain('Leave them: each is deployed as its own record.');   // 2026-12-02: blended names no longer repeat
    expect(draw()(p, [], 0)).toBe('');
  });
  it('the scan keeps every duplicated name with its copies, capped', () => {
    expect(SC).toContain('groups: [..._dupKeys].slice(0, 100).map(k => ({ key: k,');
    expect(SC).toContain('src: (sMap.get(k) || []).slice(0, 12), nSrc: (sMap.get(k) || []).length,');
  });
  it('the tab draws them, the merge finds them, and a tab with only them is not "empty"', () => {
    expect(DP).toContain('${_depPairedDupsHtml(p, pairedDups, pairedDupsAll.length)}');
    expect(DP).toContain('const g = [...oneSidedAll, ...pairedDupsAll].find(x => x.side === b.dataset.depDupMerge && x.name === b.dataset.depDupKey);');
    expect(DP).toContain("(pairedDups.length || dupStale ? '' : (oneSided.length || tgtCopiesAmb.length ? '' : `<div class=\"ds-dep-empty\">");   // 2026-12-11: a copy under In target only is listed here too (sftkDepTargetCopies)
    expect(DP).toContain('held more than once, below`');
  });
  it('a scan made before the copies were kept says so and what to do, never an empty tab', () => {
    expect(DP).toContain("const dupStale = tabDef.k === 'amb' && !all.length && !oneSidedAll.length && !!(s.dupKeys && s.dupKeys.rows) && !Array.isArray(s.dupKeys.groups);");
    expect(DP).toContain('<b>🔄 Refresh state</b> reads both orgs again and lists them, each with its merge.');
  });
  it('the card of a child object promises what the tab holds', () => {
    expect(RC).toContain('Every name above is listed there, with what the scan did with each copy and its merge.');
    expect(RC).not.toContain('A name that only one org holds more than once is listed there with its merge.');
  });
});

describe('the paired lists say how each pair was found', () => {
  const { sftkDepHowCounts: counts, sftkDepHowIs: is } = extractFunctions('studio-deploy.js', ['sftkDepHowCounts', 'sftkDepHowIs']);
  const rows = [{ viaMemory: true }, { viaMemory: true }, { viaStamp: true }, {}, {}, {}];
  it('counts the three ways', () => {
    expect(counts(rows, '')).toEqual({ mem: 2, stamp: 1, key: 3, how: '' });
  });
  it('a filter holds only while the list has such a pair', () => {
    expect(counts(rows, 'mem').how).toBe('mem');
    expect(counts([{}, {}], 'mem').how).toBe('');
    expect(counts([{}, {}], 'key').how).toBe('');          // every pair is by the rule: nothing to narrow
    expect(counts(rows, 'key').how).toBe('key');
    expect(counts(null, 'stamp')).toEqual({ mem: 0, stamp: 0, key: 0, how: '' });
  });
  it('the filter itself', () => {
    expect(rows.filter(x => is(x, 'mem')).length).toBe(2);
    expect(rows.filter(x => is(x, 'stamp')).length).toBe(1);
    expect(rows.filter(x => is(x, 'key')).length).toBe(3);
    expect(rows.filter(x => is(x, '')).length).toBe(6);
  });
  it('the chips are on the paired lists only, each row says how, and the lists say what they mean', () => {
    expect(DP).toContain("const paired = ['chg', 'same', 'link'].includes(tabDef.k);");
    expect(DP).toContain('data-dep-how="${c[0]}"');
    expect(DP).toContain('🧠 paired in an earlier run</span>');
    expect(DP).toContain('🪪 identity field</span>');
    expect(DP).toContain('Synced: every compared field holds the same value in both orgs.');
    expect(DP).toContain('How a pair was found does not decide which list it is on.');
  });
  it('the chip on the plan says matched, not remembered', () => {
    expect(DP).toContain('matched from earlier runs` : \'\'');
    expect(DP).not.toContain('${num(s.memoryMatched)} remembered');
  });
});

// 2026-11-30 (owner, on the Package flows tab of the Flows page: "can we group them by package and by abc ?")
describe('Package flows stand under their package', () => {
  const groups = extractFunction('popup.js', 'sftkFlowPkgGroups');
  const PJ = read('popup.js');
  it('packages by name, the rows of each by name, a package with no namespace last', () => {
    const g = groups([{ label: 'Zed', ns: 'omni' }, { label: 'beta', ns: 'cms_orch' }, { label: 'Alpha', ns: 'omni' }, { label: 'Solo', ns: '' }, { label: 'Able', ns: 'cms_orch' }]);
    expect(g.map(x => x.ns)).toEqual(['cms_orch', 'omni', '']);
    expect(g[0].items.map(x => x.label)).toEqual(['Able', 'beta']);
    expect(g[1].items.map(x => x.label)).toEqual(['Alpha', 'Zed']);
    expect(groups(null)).toEqual([]);
  });
  it('only the Package flows tab is grouped; each heading counts its rows', () => {
    expect(PJ).toContain('if (OWN_PKG) {\n    for (const g of sftkFlowPkgGroups(items)) {');
    expect(PJ).toContain("n.textContent = g.items.length.toLocaleString('en-US');");
    expect(PJ).toContain('} else for (const it of items) list.appendChild(it.el);');
  });
});

// 2026-12-01 (owner, on "Show them with their merge": "leads no where") — the records panel lives inside the plan
// section; with that section folded the button had nothing to show. Reproduced headless on npc → npc2.
import { readFileSync as rf1201 } from 'node:fs';
describe('a button that leads to the records panel opens the section that holds it', () => {
  const SD = rf1201(new URL('../studio-deploy.js', import.meta.url), 'utf8');
  it('the jump, the tree and the door from the classic page all open the fold before they paint', () => {
    expect(SD).toContain("_depTab = b.dataset.depTabGo; _depFilter = '';\n    _depOpenRecordsFold();");
    expect(SD.split('_depOpenRecordsFold();').length - 1).toBe(3);   // +1 on 2026-12-11: sftkOpenDeployTab, the classic page's button
    expect(SD).toContain('function sftkDepFoldsShowingRecords(folds) { return { ...(folds || {}), plan: true }; }');
  });
});
