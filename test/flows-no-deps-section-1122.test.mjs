// 2026-11-22, the owner on the Flows page:
//   "this tab isn't needed." / "dependecies" / "what you did is just inserted the old tab into the backup delete tab.
//    i want to use only the backup delete restore tab because we can see hierarchies there."
//   "also we dont see package flows"
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { extractFunction } from './extract.mjs';
const rd = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const HTML = rd('popup.html'), PJ = rd('popup.js'), CSS = rd('styles.css');

describe('the Dependencies section is gone from the Flows page', () => {
  it('the page has no fold, no map host, and says nothing of dependency tools', () => {
    for (const x of ['flowDepsFold', 'flow-deps-fold', 'id="depTreeContainer"', 'id="depNoDataBanner"', 'and the dependency tools']) expect(HTML).not.toContain(x);
  });
  it('whatever still asks for the map draws nothing, and breaks nothing', () => {
    expect(PJ).toMatch(/function renderDependenciesTab\(\) \{\r?\n(\s*\/\/[^\n]*\n)+\}/);   // 2026-12-11: its tree renderer is gone from dependency-map.js, so it draws nothing
    expect(rd('dependency-map.js')).not.toContain('renderDependencyTreeTab');
    expect(PJ).toContain("if (tabName === 'dependencies') { navigateToTab('flows'); return; }");
  });
  it('no sentence and no link sends the user to it', () => {
    for (const f of ['popup.js', 'apex-debugger.js', 'field-cleaner.js']) {
      const s = rd(f);
      expect(s).not.toContain('Dependencies section');
      expect(s).not.toMatch(/xlink(Html)?\('dependencies'/);
    }
  });
  it('the scan stays: the list reads it for its markers, trees and kinds', () => {
    expect(PJ).toContain('🔗 subflow markers, flow trees and flow types cover only those');
    expect(PJ).toContain("btn.addEventListener('click', () => runDependencyScan(loadOrgUrl, loadSid));");
  });
});

describe('managed package flows are on the Flows list', () => {
  let shown;
  beforeAll(() => { globalThis.resolveFlowType = (p, t) => (p === 'AutoLaunchedFlow' && /^Record/.test(String(t || ''))) ? 'RecordTriggeredFlow' : p; shown = extractFunction('popup.js', 'sftkManagedFlowsShown'); });
  const rows = [
    { apiName: 'pkg__Send_Note', label: 'Send Note', processType: 'AutoLaunchedFlow', active: { versionNumber: 3, apiVersion: '68.0', status: 'Active' }, latest: { versionNumber: 3, apiVersion: '68.0', status: 'Active' } },
    { apiName: 'cms__Review', label: 'CMS: Review', processType: 'Flow', active: null, latest: { versionNumber: 1, apiVersion: '67.0', status: 'Draft' } },
  ];
  it('every one of them, by label, with its namespace, kind, status and version', () => {
    expect(shown(rows, '', 'all', {})).toEqual([
      { apiName: 'cms__Review', label: 'CMS: Review', ns: 'cms', kind: 'Flow', active: false, status: 'Draft', version: 1, apiVersion: '67.0' },
      { apiName: 'pkg__Send_Note', label: 'Send Note', ns: 'pkg', kind: 'AutoLaunchedFlow', active: true, status: 'Active', version: 3, apiVersion: '68.0' },
    ]);
  });
  it('the search and the kind tab narrow them as they narrow the list', () => {
    expect(shown(rows, 'send', 'all', {}).map(r => r.apiName)).toEqual(['pkg__Send_Note']);
    expect(shown(rows, 'CMS__', 'all', {}).map(r => r.apiName)).toEqual(['cms__Review']);
    expect(shown(rows, '', 'Flow', {}).map(r => r.apiName)).toEqual(['cms__Review']);
    expect(shown(rows, '', 'RecordTriggeredFlow', { pkg__Send_Note: 'RecordAfterSave' }).map(r => r.apiName)).toEqual(['pkg__Send_Note']);
    expect(shown(rows, '', 'ScheduledFlow', {})).toEqual([]);
  });
  it('not read yet is no row, not an error', () => { expect(shown(null, '', 'all', {})).toEqual([]); });
  // 2026-11-27 (owner: "show package flows with a lock but not a seperate tab … just say which flow is package
  // one"): rows of the list itself, in its alphabetical order, counted by the tabs — no fold at the end
  it('the list draws them in their place by name, read-only, and again when their read lands', () => {
    expect(PJ).toContain("items.push({ label: f.label, pkg: 1, ns: f.ns || '', el: buildManagedFlowRow(f) });");
    expect(PJ).toContain("items.sort((a, b) => ((a.pkg || 0) - (b.pkg || 0)) || String(a.label).localeCompare(String(b.label)));");   // 2026-11-28: package rows after the org's own
    expect(PJ).toContain("if (OWN_PKG) for (const f of mgEvery) { kindCounts.all++; kindCounts[sftkFlowKindTab(f.kind)]++; }");   // 2026-11-28: counted under the Package flows tab
    expect(PJ).not.toContain('buildManagedFlowsBox');
    expect(PJ).toContain("if (loadOrgUrl === orgUrl) renderFlowList();   // the 🔒 managed package flows, in their place in the list");
    const box = PJ.slice(PJ.indexOf('function buildManagedFlowRow('), PJ.indexOf('// One card for a flow tree'));
    expect(box).not.toContain('checkbox');
    expect(box).toContain('so it cannot be deleted, backed up or changed here');
    expect(box).toContain("f.ns ? `package · ${f.ns}` : 'package'");
    expect(CSS).toContain('.flow-managed-row {');
  });
});

describe('what the Dependencies view had, on the list', () => {
  it('the what-uses search narrows the list; the report and the rescan sit beside it', () => {
    for (const id of ['flowUsesInput', 'flowUsesGo', 'flowUsesClear', 'flowExportBtn', 'flowRescanBtn', 'flowUsesNote']) expect(HTML).toContain('id="' + id + '"');
    expect(PJ).toContain('const usesHit = row => !_flowUses || row.versions.some(v => _flowUses.counts[v.Id]);');
    expect(PJ).toContain("DependencyMap.exportReport(orgUrl, document.getElementById('flowExportStatus'));");
    expect(PJ).toContain('await window.sftkRescanDependencies();');
  });
  it('the line under the search says what was found and how much of the org was read', () => {
    const note = extractFunction('popup.js', 'sftkFlowUsesNote');
    expect(note('SLA__c', 2, { full: true, have: 43, total: 43 }, '')).toEqual({ text: "2 flows mention “SLA__c” — a literal match in the flow's metadata, capitals ignored.", warn: '' });
    expect(note('Gold', 1, { full: true }, '').text).toContain('1 flow mentions “Gold”');
    expect(note('X', 0, { full: true }, '').text).toBe('No flow that could be read mentions “X”.');
    const part = note('X', 0, { full: false, have: 0, total: 43 }, 'managed-package flows are listed but hidden');
    expect(part.text).toBe('No match for “X” in the flow versions that were read.');
    expect(part.warn).toBe('This search read the text of 0 of 43 flow versions; the others were not searched. ↻ Rescan reads them all. 🔒 Managed-package flows are listed but hidden.');
  });
  it('each flow opens its blast radius and its chain; each version says who made and changed it', () => {
    expect(PJ).toContain('() => DependencyMap.showBlastRadius(gov, orgUrl)');   // 2026-12-12: the panel is told its org, for its chain button
    expect(PJ).toContain('() => DependencyMap.showChainPanel(gov, orgUrl)');
    const dates = extractFunction('popup.js', 'sftkFlowVersionDates');
    expect(dates({ CreatedDate: '2026-10-07T09:00:00.000+0000', CreatedBy: { Name: 'Dana' }, LastModifiedDate: '2026-11-02T10:00:00.000+0000', LastModifiedBy: { Name: 'Avi' } })).toBe('created 2026-10-07 by Dana · modified 2026-11-02 by Avi');
    expect(dates({ LastModifiedDate: '2026-11-02T10:00:00.000+0000' })).toBe('modified 2026-11-02');
    expect(dates({})).toBe('');
  });
});

describe('the fallback owner: "You" and the same person by name are told apart', () => {
  const BL = rd('studio-builder.js');
  it('"You" says who it is today; the person\'s own row says it stays that user', () => {
    const you = extractFunction('studio-builder.js', 'bldOwnerYouLabel'), isMe = extractFunction('studio-builder.js', 'bldOwnerIsMe');
    expect(you({ id: '005xx0000012345AAA', name: 'Dana Levi' })).toBe('You — the user who runs the deployment (today: Dana Levi)');
    expect(you(null)).toBe('You — the user who runs the deployment');
    expect(isMe('005xx0000012345', { id: '005xx0000012345AAA' })).toBe(true);
    expect(isMe('005xx0000099999AAA', { id: '005xx0000012345AAA' })).toBe(false);
    expect(isMe('005xx0000012345AAA', null)).toBe(false);
    expect(BL).toContain("bldOwnerIsMe(u.Id, me) ? ' — you today; stays this user whoever runs it' : ''");
  });
});

describe('debug logs: the loading cat is the full one', () => {
  it('the list pane uses sftkCat, not the compact cat', () => {
    const D = rd('apex-debugger.js');
    expect(D).toContain("<div class=\"adbg-list-ph\">${sftkCat('Loading logs…')}</div>");
    expect(D).not.toMatch(/adbg-list-ph">'? ?\+? ?\$?\{?sftkCatSm/);
  });
});

describe('a managed package flow is marked on every view of the Flows page', () => {
  const DM = rd('dependency-map.js');
  it('⏻ Switches: the row carries the flag and draws it', () => {
    const matrix = extractFunction('sftk-flowbulk.js', 'sftkFlowBulkMatrix');
    const rows = matrix([{ key: 'a' }], { a: [{ apiName: 'pkg__F', label: 'F', kind: 'Screen', managed: true }, { apiName: 'Mine', label: 'Mine', kind: 'Screen', managed: false }] }, {});
    expect(rows.find(r => r.apiName === 'pkg__F').managed).toBe(true);
    expect('managed' in rows.find(r => r.apiName === 'Mine')).toBe(false);
    expect(DM).toContain('class="dep-fb-subtag dep-fb-pkgtag"');
    expect(DM).toContain('🔒 managed package</span>');
  });
  it('⚙ API versions: the chip it always had', () => { expect(DM).toMatch(/dep-pill dep-pill-hint" title="Managed package flow/); });
  it('🗂 Flows: a lock and a "package" badge on the row itself (2026-11-27: no section of their own)', () => { expect(PJ).toContain("add('flow-managed-lock', '🔒', 'Installed by a managed package."); expect(PJ).not.toContain('🔒 Managed package flows <b>'); });
});

// 2026-11-27, the owner: "can we also show package process builders, workflows, and also not package version of
// them if exists" — a process is a flow and was listed; a workflow RULE is now listed too, read-only, under Other.
describe('workflow rules are on the Flows list', () => {
  const row = extractFunction('popup.js', 'sftkWfRuleRow'), shown = extractFunction('popup.js', 'sftkWfRulesShown');
  const A = row({ Id: '01Q1', Name: 'Notify owner', TableEnumOrId: '01I000000000001', NamespacePrefix: null, ManageableState: 'unmanaged' }, { FullName: 'Case.Notify owner', Metadata: { active: true } });
  const B = row({ Id: '01Q2', Name: 'Sync', TableEnumOrId: 'pkg__Thing__c', NamespacePrefix: 'pkg', ManageableState: 'installed' }, null);
  it('the object comes from the full name where the row carries an id; the state is said only when it was read', () => {
    expect(A).toEqual({ id: '01Q1', name: 'Notify owner', object: 'Case', ns: '', managed: false, active: true });
    expect(B).toEqual({ id: '01Q2', name: 'Sync', object: 'pkg__Thing__c', ns: 'pkg', managed: true, active: null });
  });
  it('listed under All and Other only, by name, narrowed by the search on the name or the object', () => {
    expect(shown([B, A], '', 'all').map(r => r.name)).toEqual(['Notify owner', 'Sync']);
    expect(shown([B, A], '', 'wfrule').length).toBe(2); expect(shown([B, A], '', 'other').length).toBe(0);   // 2026-11-28: workflow rules have their own tab
    expect(shown([B, A], '', 'RecordTriggeredFlow')).toEqual([]);
    expect(shown([B, A], 'case', 'all').map(r => r.name)).toEqual(['Notify owner']);
    expect(shown(null, '', 'all')).toEqual([]);
  });
  it('a tick box for the org\'s own rule (2026-11-28), a lock only for a package rule, a link to Setup; the tabs count the rules', () => {
    const box = PJ.slice(PJ.indexOf('function buildWorkflowRuleRow('), PJ.indexOf('// ── Workflow rules: tick, back up, delete, restore'));
    expect(box).toContain("if (sftkWfTickable(f)) {");
    expect(box).toContain("} else add('flow-managed-lock', f.managed ? '🔒' : ''");
    expect(box).toContain('/lightning/setup/WorkflowRules/page?address=');
    expect(PJ).toContain('kindCounts.all += wfN; kindCounts.wfrule += wfN;');   // 2026-11-28: their own tab
    expect(PJ).toContain("loadWorkflowRules(loadOrgUrl, loadSid).then(() => { if (loadOrgUrl === orgUrl) renderFlowList(); });");
  });
});

// 2026-11-28 (owner): "maybe we can do two tabs here … one tab for regular flows and second one for package flows" ·
// "if its a process builder we need to say it"
describe('whose flows: two tabs, and a process says it is one', () => {
  const PJ2 = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');
  const grab = name => { const a = PJ2.indexOf('function ' + name + '('); let d = 0, i = PJ2.indexOf('{', a); for (; i < PJ2.length; i++) { if (PJ2[i] === '{') d++; else if (PJ2[i] === '}' && --d === 0) break; } return PJ2.slice(a, i + 1); };
  it('the package tab is open only while the org has package rows', () => {
    const f = new Function('return ' + grab('sftkFlowOwnTab'))();
    expect([f('pkg', 3), f('pkg', 0), f('org', 3), f(undefined, 3)]).toEqual(['pkg', 'org', 'org', 'org']);
  });
  it('the list draws one tab at a time, and the kind tabs count that tab', () => {
    expect(PJ2).toContain('const kindCounts = sftkFlowKindCounts(OWN_PKG ? [] : rows, trigMap);');
    expect(PJ2).toContain('for (const bk of (OWN_PKG ? [] : blocks)) {');
    expect(PJ2).toContain('for (const f of (_flowUses || !OWN_PKG ? [] : sftkManagedFlowsShown(mgAll, search, _flowTypeFilter, trigMap))) {');
    expect(PJ2).toContain(".filter(x => wfPkg(x) === OWN_PKG)");
    expect(PJ2).toContain("host.style.display = pkgN ? '' : 'none';");
  });
  it('a Process Builder process is named, a flow is not', () => {
    const f = new Function('return ' + grab('sftkFlowProcessWord'))();
    expect([f('Workflow'), f('CustomEvent'), f('InvocableProcess'), f('Flow'), f('AutoLaunchedFlow'), f('')]).toEqual(['process builder', 'process builder', 'process builder', '', '', '']);
  });
});

// 2026-11-28 (owner): "Maybe we should also display all process builders and workflow rules?" — a tab for each
describe('Process Builder and Workflow rules have their own kind tabs', () => {
  const PJ3 = readFileSync(new URL('../popup.js', import.meta.url), 'utf8'), H3 = readFileSync(new URL('../popup.html', import.meta.url), 'utf8');
  it('the two tabs exist and show only while the org has such rows', () => {
    expect(H3).toContain('data-ftype="process"'); expect(H3).toContain('data-ftype="wfrule"');
    expect(PJ3).toContain("if (k === 'other' || k === 'process' || k === 'wfrule') b.style.display = n || (k === 'wfrule' && _wfRulesNote) ? '' : 'none';");
  });
  it('a package process is under the Process Builder tab too', () => {
    globalThis.resolveFlowType = p => p;
    const shown = extractFunction('popup.js', 'sftkManagedFlowsShown');
    const rows = [{ apiName: 'p__PB', label: 'PB', processType: 'Workflow', active: null, latest: null }, { apiName: 'p__F', label: 'F', processType: 'Flow', active: null, latest: null }];
    expect(shown(rows, '', 'process', {}).map(r => r.apiName)).toEqual(['p__PB']);
    expect(shown(rows, '', 'other', {})).toEqual([]);
  });
});

// 2026-11-28 (owner): "And make sure they can be backed up, etc" — workflow rules: tick, back up, delete, restore
describe('workflow rules can be backed up, deleted and restored', () => {
  const PJ4 = readFileSync(new URL('../popup.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const fn = name => { const a = PJ4.indexOf('function ' + name + '('); let d = 0, i = PJ4.indexOf('{', a); for (; i < PJ4.length; i++) { if (PJ4[i] === '{') d++; else if (PJ4[i] === '}' && --d === 0) break; } return new Function('return ' + PJ4.slice(a, i + 1))(); };
  it('only the org\'s own rule can be ticked', () => {
    const t = fn('sftkWfTickable');
    expect([t({ id: '01Q1' }), t({ id: '01Q1', managed: true }), t({ id: '01Q1', ns: 'pkg' }), t({}), t(null)]).toEqual([true, false, false, false, false]);
  });
  it('a backup entry needs the metadata that was read; a restore sends it switched off and leaves the backup as it was', () => {
    const entry = fn('sftkWfBackupEntry'), body = fn('sftkWfRestoreBody');
    expect(entry({ name: 'R', object: 'Account' }, null)).toBe(null);
    expect(entry({ name: 'R', object: 'Account' }, { FullName: 'Account.R' })).toBe(null);
    const e = entry({ name: 'R', object: 'Account' }, { FullName: 'Account.R', Metadata: { active: true, triggerType: 'onCreateOnly' } });
    expect(e).toEqual({ FullName: 'Account.R', Name: 'R', Object: 'Account', Active: true, Metadata: { active: true, triggerType: 'onCreateOnly' } });
    expect(body(e)).toEqual({ FullName: 'Account.R', Metadata: { active: false, triggerType: 'onCreateOnly' } });
    expect(e.Metadata.active).toBe(true);
  });
  it('the rules of a bundle become rows of the Restore panel; a bundle of flows only has none', () => {
    const rows = fn('sftkWfRestoreRows');
    expect(rows({ flows: [{}] })).toEqual([]);
    expect(rows({ workflowRules: [{ FullName: 'Account.R', Name: 'R', Active: true, Metadata: { active: true } }, { FullName: 'x' }, null] }))
      .toEqual([{ _wf: true, MasterLabel: 'R', ApiName: 'Account.R', FullName: 'Account.R', VersionNumber: '', Status: 'Active', Metadata: { active: true } }]);
  });
  it('no backup, no delete; the zip goes down before the first delete; a restore never overwrites', () => {
    const del = PJ4.slice(PJ4.indexOf('async function onWfDeleteClick('), PJ4.indexOf('async function performWfRestore('));
    expect(del.indexOf('if (missed.length) {')).toBeLessThan(del.indexOf('sftkConfirmDestructive('));
    expect(del.indexOf('_wfDownloadZip(entries);')).toBeGreaterThan(del.indexOf('if (!ok) return;'));
    expect(del.indexOf('_wfDownloadZip(entries);')).toBeLessThan(del.indexOf("type: 'SF_TOOLING_DELETE'"));
    const res = PJ4.slice(PJ4.indexOf('async function performWfRestore('), PJ4.indexOf('// PURE. The managed package flows the list shows'));
    expect(res).toContain("type: 'SF_REST_POST'"); expect(res).not.toContain('SF_PATCH');
  });
  it('Select All takes nothing of the org\'s own under the Package flows tab, and Deselect All clears the rules too', () => {
    expect(PJ4).toContain("for (const [label, versions] of Object.entries(_flowOwnTab === 'pkg' ? {} : flowGroups)) {");
    expect(PJ4).toContain('selectedIds.clear(); selectedWf.clear();');
    expect(PJ4).toContain('const count = selectedIds.size + selectedWf.size;');
  });
});
