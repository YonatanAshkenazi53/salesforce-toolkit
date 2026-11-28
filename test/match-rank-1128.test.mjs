// 2026-11-28 (owner): "we should improve the suggestion algorithm a lot" / "can we ask the user if he wants the most
// unique combination of 3 fields or just a generic one field match suggestion?" — keys ranked by the records.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const MT = readFileSync(new URL('../sftk-matching.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const DV = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const grab = name => { const a = MT.indexOf('function ' + name + '('); let d = 0, i = MT.indexOf('{', a); for (; i < MT.length; i++) { if (MT[i] === '{') d++; else if (MT[i] === '}' && --d === 0) break; } return MT.slice(a, i + 1); };
const rank = new Function(['sftkNormalizeValue', 'sftkPathValue', 'sftkCrossOrgPreview', 'sftkRankMatchKeys'].map(grab).join('\n') + '\nreturn sftkRankMatchKeys;')();

const C = [{ name: 'Name', kind: 'name' }, { name: 'City', kind: '' }, { name: 'Email', kind: '' }, { name: 'Code', kind: 'external ID' }];
const people = [
  { Name: 'Dana Levi', City: 'Haifa', Email: 'dana@a.com', Code: null },
  { Name: 'Dana Levi', City: 'Eilat', Email: 'dana@b.com', Code: null },
  { Name: 'Omer Paz',  City: 'Haifa', Email: null,         Code: null },
  { Name: 'Noa Bar',   City: 'Haifa', Email: 'noa@a.com',  Code: null },
];

describe('keys ranked by the records of both orgs', () => {
  it('one field: the field that names the most records alone comes first; a field no record holds is not listed', () => {
    const r = rank(people, people, C, { depth: 1 });
    expect(r.combos).toEqual([]);
    expect(r.singles.map(k => k.fields[0])).toEqual(['Email', 'Name', 'City']);
    expect(r.singles.map(k => k.score)).toEqual([75, 50, 25]);
  });
  it('a combination is listed only when every field earns its place, and it says what it adds', () => {
    const r = rank(people, people, C, { depth: 3 });
    const top = r.combos[0];
    expect(top.fields).toEqual(['Name', 'City']);            // the name first, then what tells the two Danas apart
    expect(top.score).toBe(100);
    expect(top.gain).toBeCloseTo(0.5);
    // Name + City + Email names no more records than Name + City: it is not offered
    expect(r.combos.some(k => k.fields.length === 3)).toBe(false);
    // Name + Email leaves the record without an e-mail out — a whole key or none — and names no more than Email alone
    expect(r.combos.some(k => k.fields.join() === 'Name,Email')).toBe(false);
  });
  it('the weaker org is the score; an org with no records does not weaken a key', () => {
    const tgt = [{ Name: 'A', City: 'x' }, { Name: 'A', City: 'x' }, { Name: 'B', City: 'y' }, { Name: 'C', City: 'y' }];
    const src = [{ Name: 'A', City: 'x' }, { Name: 'B', City: 'y' }];
    expect(rank(src, tgt, C, { depth: 1 }).singles.find(k => k.fields[0] === 'Name').score).toBe(50);
    expect(rank(src, [], C, { depth: 1 }).singles.find(k => k.fields[0] === 'Name').score).toBe(100);
  });
  it('the pairs across the orgs are counted with the same whole key', () => {
    const tgt = [{ Name: 'Dana Levi', City: 'Haifa' }, { Name: 'Dana Levi', City: 'Eilat' }, { Name: 'Else', City: 'Haifa' }];
    const top = rank(people, tgt, C, { depth: 2 }).combos[0];
    expect(top.fields).toEqual(['Name', 'City']);
    expect(top.cross).toEqual({ sourceTotal: 4, matchedUnique: 2, ambiguous: 0, unmatched: 2 });
  });
  it('nothing to rank: no records, or no candidates', () => {
    expect(rank([], [], C, { depth: 3 })).toEqual({ singles: [], combos: [], apart: [] });
    expect(rank(people, people, [], { depth: 3 })).toEqual({ singles: [], combos: [], apart: [] });
  });
  it('a field unique in each org whose values never meet is set apart when another field pairs records', () => {
    const CC = [{ name: 'Name', kind: 'name' }, { name: 'Photo', kind: '' }];
    const src = [{ Name: 'A', Photo: '/s/1' }, { Name: 'B', Photo: '/s/2' }, { Name: 'B', Photo: '/s/3' }];
    const tgt = [{ Name: 'A', Photo: '/t/1' }, { Name: 'B', Photo: '/t/2' }];
    const r = rank(src, tgt, CC, { depth: 3 });
    expect(r.apart).toEqual(['Photo']);
    expect(r.singles.map(k => k.fields[0])).toEqual(['Name']);
    expect(r.combos).toEqual([]);
    // with nothing pairing anywhere (a target that holds other records) nothing is set apart: it may all be new
    expect(rank(src, [{ Name: 'Z', Photo: '/t/9' }], CC, { depth: 1 }).apart).toEqual([]);
  });
  it('a combination that does not beat the best single field is not offered', () => {
    const CC = [{ name: 'Name', kind: 'name' }, { name: 'First', kind: '' }, { name: 'Title', kind: '' }];
    const recs = [{ Name: 'a b', First: 'a', Title: 'x' }, { Name: 'a c', First: 'a', Title: 'y' }, { Name: 'd e', First: 'd', Title: 'x' }];
    expect(rank(recs, recs, CC, { depth: 3 }).combos).toEqual([]);
  });
});

describe('the parent window asks which kind of key', () => {
  it('two choices, one read per org, the old list only as the fallback', () => {
    expect(DV).toContain('data-pm-kind="one"');
    expect(DV).toContain('data-pm-kind="combo"');
    expect(DV).toContain("{ depth: kind === 'combo' ? 3 : 1 }");
    expect(DV).toContain('if (_pmSample) return _pmSample;');
    expect(DV.indexOf('sftkRankMatchKeys(sample.src')).toBeLessThan(DV.indexOf('No single-field key stands out'));
  });
  it('a window with one field to match by is not asked; using a combination switches to Composite', () => {
    expect(DV).toContain('if (!noSecond && !ev.sftkKind) {');
    expect(DV).toContain("strategy = fields.length > 1 ? 'composite' :");
  });
});

// owner 2026-11-28, the folded ⏸ panel: "give a summary when minimized"
describe('the folded automation panel says what it holds', () => {
  const a = DV.indexOf('function sftkPauseFoldSummary('); let d = 0, i = DV.indexOf('{', a); for (; i < DV.length; i++) { if (DV[i] === '{') d++; else if (DV[i] === '}' && --d === 0) break; }
  const sum = new Function('return ' + DV.slice(a, i + 1))();
  const rows = [
    { object: 'Account', total: 3, written: true, flows: [{ on: true }], rules: [{ on: false }], dupes: [{ on: true }] },
    { object: 'Contact', total: 1, written: false, flows: [], rules: [{ on: true }], dupes: [] },
    { object: 'Case', total: 0, written: true },
  ];
  it('counts, and only what this run writes is switched off or bypassed', () => {
    expect(sum(rows, {})).toBe('4 automations on 2 objects · 1 switched off for this run');
    expect(sum(rows, { bypass: true })).toBe('4 automations on 2 objects · 1 switched off for this run · 1 duplicate rule bypassed');
    expect(sum([{ object: 'A', total: 1, written: true, rules: [{ on: false }] }], {})).toBe('1 automation on 1 object · all stay on');
  });
  it('nothing, reading, and a failed read are said', () => {
    expect(sum([], {})).toBe('no active automation on these objects');
    expect(sum([], { reading: true })).toBe('⏳ reading the automation…');
    expect(sum([], { errors: 1 })).toBe('⚠ the automation could not be read');
    expect(sum(rows, { reading: true })).toMatch(/still reading$/);
  });
  it('the line is in the summary and shown only when the panel is folded', () => {
    expect(DV).toContain('<span class="ds-dep-foldsum" id="dsDepPauseSum">');
  });
});


// owner 2026-11-28, the rows of the ⏸ panel: "if they are part of managed package say it here."
describe('a row of the automation panel says when it belongs to a package', () => {
  const PP = readFileSync(new URL('../sftk-pausepanel.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const g = name => { const a = PP.indexOf('function ' + name + '('); let d = 0, i = PP.indexOf('{', a); for (; i < PP.length; i++) { if (PP[i] === '{') d++; else if (PP[i] === '}' && --d === 0) break; } return new Function('return ' + PP.slice(a, i + 1))(); };
  it('a rule read with a namespace is a package rule; one without is not', () => {
    const pkg = g('sftkPausePkg');
    expect([pkg({ pkg: 'dlrs' }), pkg({ name: 'R' }), pkg(null)]).toEqual(['dlrs', '', '']);
  });
  it('a duplicate rule carries its namespace, and its read asks for it', () => {
    const sel = g('sftkDupeRuleSelect');
    const out = sel([{ Id: '1', DeveloperName: 'A', MasterLabel: 'A', SobjectType: 'O', NamespacePrefix: 'ns' }, { Id: '2', DeveloperName: 'B', MasterLabel: 'B', SobjectType: 'O', NamespacePrefix: null }]);
    expect(out.map(x => x.pkg)).toEqual(['ns', undefined]);
    expect(PP).toContain('SobjectType, NamespacePrefix FROM DuplicateRule');
  });
  it('the badge is drawn on the row, before the flow badges', () => {
    expect(DV).toContain('<span class="ds-dep-pause-meta">${pkgBadge(x)}${meta(kind, x)}</span>');
    expect(DV).toContain('📦 package ${esc(ns)}</span>');
  });
});

// owner 2026-11-28, the Sync status strip: "in this screen,, we should show the latest first"
describe('the Sync status tiles show the latest scan first', () => {
  const SC = readFileSync(new URL('../studio-core.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const a = SC.indexOf('function sftkSyncTileOrder('); let d = 0, i = SC.indexOf('{', a); for (; i < SC.length; i++) { if (SC[i] === '{') d++; else if (SC[i] === '}' && --d === 0) break; }
  const order = new Function('return ' + SC.slice(a, i + 1))();
  it('by the time of the scan, whatever differs; a tie goes to the one with more to do', () => {
    const tiles = [
      { id: 'old-big', at: '2026-11-28T10:00:00.000Z', drift: 900 },
      { id: 'new-clean', at: '2026-11-28T12:00:00.000Z', drift: 0 },
      { id: 'mid-ms', at: Date.parse('2026-11-28T11:00:00.000Z'), drift: 5 },
      { id: 'new-busy', at: '2026-11-28T12:00:00.000Z', drift: 1, kidNeed: 3 },
      { id: 'no-time', at: undefined, drift: 50 },
    ];
    expect(order(tiles).map(t => t.id)).toEqual(['new-busy', 'new-clean', 'mid-ms', 'old-big', 'no-time']);
  });
  it('the strip uses it and says so', () => {
    expect(SC).toContain('  sftkSyncTileOrder(tiles);');
    expect(SC).toContain('from your last scans · latest first');
  });
});

// owner 2026-11-28, pointing at the "How it works" box on Connected Orgs: "not sure we need this one"
describe('the How it works box leaves once two orgs are known', () => {
  it('it is drawn only below two known orgs', () => {
    const SC = readFileSync(new URL('../studio-core.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(SC).toContain("${allOrgUrls.length >= 2 ? '' : `<div class=\"ds-callout\">");
  });
});
