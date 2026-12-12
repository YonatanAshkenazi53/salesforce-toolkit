// Backlog cleanup, 2026-12-11: what the 2026-11-22 changes left behind is gone —
//   (a) the "match by" listeners and helpers of the Builder (nothing drew their controls; no engine read what they saved),
//   (b) the tree renderers of the removed Dependencies view in dependency-map.js,
//   (c) the dev scripts that opened the removed fold;
// and (found 2026-11-08) live-fix3.mjs writes the source folder it deploys.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const ROOT_JS = readdirSync(new URL('../', import.meta.url)).filter(f => f.endsWith('.js') || f.endsWith('.html'));

describe('(a) the Builder saves no owner "matching"', () => {
  const BL = read('studio-builder.js');
  it('the helpers, the listeners and their selectors are gone from every page file', () => {
    for (const f of ROOT_JS) { const s = read(f); for (const x of ['bldOwnerMatchHelp', 'bldOwnerMatchingDisplay', 'bldOwnerMatchingFromControls', 'data-owner-match-field', 'data-owner-match-norm', '_ownerMatchStore']) expect(s, `${f}: ${x}`).not.toContain(x); }
  });
  it('a new deployment and a switch to "match" write the mode and the fallback only', () => {
    expect(BL).toContain("ownerMapping: { mode: 'match', fallbackUserId: null, fallbackUserName: null },");
    const sw = BL.slice(BL.indexOf("eid('dsProfileOwnerMode')?.addEventListener('change'"), BL.indexOf("eid('dsProfileOwnerMode')?.addEventListener('change'") + 900);
    expect(sw).toContain("fallbackUserName: _editingProfile.ownerMapping?.fallbackUserName || null };");
    expect(sw).not.toContain('matching');
  });
  it('no engine reads ownerMapping.matching (a saved deployment that still carries it runs the same)', () => {
    for (const f of ROOT_JS) expect(read(f), f).not.toMatch(/ownerMapping\??\.matching/);
  });
});

describe('(b) the tree of the removed Dependencies view', () => {
  const DM = read('dependency-map.js'), PJ = read('popup.js');
  const GONE = ['renderDependencyTreeTab', 'renderFlowNode', 'showDepContextMenu', 'paintManagedSection', 'treeStaleForManaged', '_treePaintedBeforeManaged', '_depActiveFilter', 'depDatesHtml', 'depShortDate', 'DEP_TREE_MAX_DEPTH', 'depManagedSection', 'depRescanBtn', 'depExportBtn', 'depRefSearch'];
  it('is in no page file', () => {
    for (const f of ROOT_JS) { const s = read(f); for (const x of GONE) expect(s, `${f}: ${x}`).not.toContain(x); }
  });
  it('the popup asks for nothing that left: the scan offer of the tab and its progress widget went with it', () => {
    expect(PJ).not.toContain('buildDepScanOffer');
    expect(PJ).not.toContain('_depScanProg');
  });
  it('what the list reads stays: the scan, the chain, the blast radius, the search and the report', () => {
    const api = DM.slice(DM.lastIndexOf('\n  return {'));
    for (const x of ['buildDependencyMap', 'isMetadataFetched', 'searchReferences', 'loadManagedFlows', 'getManagedFlows', 'showChainPanel', 'showBlastRadius', 'exportReport', 'getDeadSubflows']) expect(api, x).toContain(x);
  });
});

describe('(c) the dev scripts', () => {
  it('dependencies.mjs drives the list: the row tools, the list search, the list report', () => {
    const s = read('scripts/dev/live/dependencies.mjs');
    for (const x of ['.flow-dep-btn', '#flowUsesInput', '#flowUsesGo', '#flowExportBtn', "metadataScanState === 'done'"]) expect(s, x).toContain(x);
    expect(s).not.toContain("setFlowView('deps')");
  });
  it('the selectors those scripts use are drawn by the page', () => {
    const PJ = read('popup.js'), HTML = read('popup.html');
    expect(PJ).toContain("b.className = 'flow-whole-btn flow-dep-btn';");
    expect(PJ).toContain("tool('🧨', "); expect(PJ).toContain("tool('⛓', ");
    expect(PJ).toContain("c.className = 'flow-uses-count';");
    for (const id of ['flowUsesInput', 'flowUsesGo', 'flowUsesClear', 'flowUsesNote', 'flowExportBtn', 'flowExportStatus', 'flowRescanBtn']) expect(HTML, id).toContain(`id="${id}"`);
  });
  it('flows-views.mjs has no Dependencies step', () => {
    const s = read('scripts/dev/live/flows-views.mjs');
    expect(s).not.toContain("process.env.VIEW !== 'versions'");
    expect(s).not.toContain('flows-deps.png');
  });
});

describe('live-fix3.mjs can run from the repo', () => {
  const s = read('scripts/dev/live/demo/live-fix3.mjs');
  it('writes the permission set it deploys before it deploys it, in a folder git ignores', () => {
    const w = s.indexOf('writeFileSync(`${D}/SFTK_Live_Access.permissionset-meta.xml`'), d = s.indexOf("deploySrc('deploy live5 (permset)', 'live5')");
    expect(s).toContain("const D = 'live5/force-app/main/default/permissionsets';");
    expect(s.indexOf('mkdirSync(D, { recursive: true });')).toBeGreaterThan(-1);
    expect(w).toBeGreaterThan(-1); expect(d).toBeGreaterThan(w);
    expect(read('.gitignore')).toContain('scripts/dev/live/demo/live*/');
  });
  it('starts from an empty folder: live-fix5.mjs builds other source under the same name', () => {
    expect(s.indexOf("rmSync('live5', { recursive: true, force: true });")).toBeLessThan(s.indexOf('mkdirSync(D, { recursive: true });'));
    expect(read('scripts/dev/live/demo/live-fix5.mjs')).toContain("const root = join(process.cwd(), 'live5');");
  });
  it('writes the report body it posts', () => {
    expect(s.indexOf("writeFileSync('live4-report.json'")).toBeGreaterThan(-1);
    expect(s.indexOf("writeFileSync('live4-report.json'")).toBeLessThan(s.indexOf("'--body', '@live4-report.json'"));
  });
  it('the permission set names the demo field and nothing else', () => {
    expect(s).toContain('<fieldPermissions><editable>true</editable><field>Account.${F}</field><readable>true</readable></fieldPermissions>');
    expect(s).toContain('<label>SFTK Live Access</label>');
  });
});
