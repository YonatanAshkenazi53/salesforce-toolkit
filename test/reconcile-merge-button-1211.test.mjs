// Backlog (noted by the 2026-11-22 fix run): the button "Show them with their merge" that sftkRecDupsHtml draws
// on the classic Reconcile page had no listener there — only the Deploy page wired [data-dep-tab-go].
// The merge lives on the Deploy page, so the classic page's button opens that page on the tab the button names.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const RC = read('studio-reconcile.js'), DP = read('studio-deploy.js');

describe('what a button asks for', () => {
  const { sftkDepTabAsk: ask } = extractFunctions('studio-deploy.js', ['sftkDepTabAsk']);
  it('the root object: the tab, and no object', () => { expect(ask({ depTabGo: 'amb' })).toEqual({ tab: 'amb', obj: '' }); });
  it('a child object: the tab and its path', () => { expect(ask({ depTabGo: 'amb', depTabObj: '0.1' })).toEqual({ tab: 'amb', obj: '0.1' }); });
  it('nothing readable: the first tab of the root', () => { expect(ask(null)).toEqual({ tab: 'ins', obj: '' }); expect(ask({})).toEqual({ tab: 'ins', obj: '' }); });
});

describe('the classic page wires the button it draws', () => {
  it('sftkRecDupsHtml still draws it, for the root and for a child', () => {
    const fn = RC.slice(RC.indexOf('function sftkRecDupsHtml('));
    expect(fn).toContain('data-dep-tab-go="amb" data-dep-tab-obj="${esc(childPath)}"');
    expect(fn).toContain('data-dep-tab-go="amb" title="Opens the ⚠ Needs a decision tab of the Deploy page">🔀 Show them with their merge</button>');
  });
  it('renderReconcile gives every such button a click that opens the Deploy page on that tab', () => {
    const fn = RC.slice(RC.indexOf('async function renderReconcile()'), RC.indexOf("eid('dsMatchReviewBtn')?.addEventListener('click'"));
    expect(fn).toContain("document.querySelectorAll('[data-dep-tab-go]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); window.sftkOpenDeployTab(sftkDepTabAsk(b.dataset)); }));");
    // guarded: the Deploy page's file may not be loaded where renderReconcile is run alone
    expect(fn).toContain("if (typeof window.sftkOpenDeployTab === 'function' && typeof sftkDepTabAsk === 'function') {");
  });
});

describe('the door into the Deploy page', () => {
  it('opens the records section, switches the view, and leaves the tab for renderDeploy to take', () => {
    const fn = DP.slice(DP.indexOf('window.sftkOpenDeployTab = function (ask) {'), DP.indexOf('window.sftkDeployToClassic = function () {'));
    expect(fn).toContain('if (!_reconcileProfile) return;');
    expect(fn).toContain('_depTabAsk = ask || null;');
    expect(fn).toContain('_depOpenRecordsFold();');
    expect(fn).toContain("_currentView = 'deploy';");
    expect(fn).toContain("eid('dsDepRecords')?.scrollIntoView(");
  });
  it('renderDeploy takes the asked tab AFTER its opening reset, once', () => {
    const fn = DP.slice(DP.indexOf('async function renderDeploy()'));
    const reset = fn.indexOf("if (opening) { _depForProfile = p.id; _depObjPath = ''; _depTab = 'ins';");
    const take = fn.indexOf("if (_depTabAsk) { _depObjPath = _depTabAsk.obj || ''; _depTab = _depTabAsk.tab || 'ins'; _depFilter = ''; _depTabAsk = null; }");
    expect(reset).toBeGreaterThan(-1);
    expect(take).toBeGreaterThan(reset);
  });
  it('the state behaves: an opening resets to Insert, then the asked tab wins and is forgotten', () => {
    const fn = DP.slice(DP.indexOf('async function renderDeploy()'));
    const line = fn.slice(fn.indexOf('if (_depTabAsk) {'), fn.indexOf('_depTabAsk = null; }') + '_depTabAsk = null; }'.length);
    const run = new Function('ask', `let _depObjPath = 'x', _depTab = 'ins', _depFilter = 'acme', _depTabAsk = ask;\n${line}\nreturn { o: _depObjPath, t: _depTab, f: _depFilter, left: _depTabAsk };`);
    expect(run({ tab: 'amb', obj: '0' })).toEqual({ o: '0', t: 'amb', f: '', left: null });
    expect(run({ tab: 'amb', obj: '' })).toEqual({ o: '', t: 'amb', f: '', left: null });
    expect(run(null)).toEqual({ o: 'x', t: 'ins', f: 'acme', left: null });
  });
});
