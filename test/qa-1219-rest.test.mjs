// Release review 2026-12-19, findings 60-86: the behaviour each fix promises.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const FC = read('field-cleaner.js'), POP = read('popup.js'), MD = read('CHANGELOG.md');

describe('popup: another org', () => {
  it('the what-uses result goes with the org it was read from', () => {
    const body = POP.slice(POP.indexOf('function resetOrgState()'), POP.indexOf('// sendBg — wraps'));
    const input = { value: 'Region__c' };
    const run = new Function('document', 'hideScanOfferBar', `
      let _flowsLoaded, allFlows, flowGroups, selectedIds, selectedWf, orgFlowCount, metadataScanState, restoreBackupFlows, restoreSelected, currentMode, flowListShortfall;
      let _flowUses = { term: 'Region__c', counts: {} };
      ${body}
      resetOrgState(); return _flowUses;`);
    expect(run({ getElementById: id => (id === 'flowUsesInput' ? input : null) }, () => {})).toBeNull();
    expect(input.value).toBe('');
  });
});

describe('org health: the guest user of a classic Salesforce Site', () => {
  const { sftkOhGuestVerdict: v } = extractFunctions('studio-orghealth.js', ['sftkOhGuestVerdict']);
  it('is checked although the org has no Experience Cloud site', () => {
    const r = v({ sites: [], profiles: ['Help Profile'], sys: [{ name: 'the profile Help Profile', api: true }], objs: [], sharing: { secureGuest: true } });
    expect(r.tone).toBe('bad');
    expect(r.headline).toContain('No Experience Cloud site, but 1 guest user profile of Salesforce Sites');
    expect(r.lines[0]).toContain('Setup > Sites > the site > Public Access Settings');
  });
});

describe('the update line', () => {
  const boot = async store => {
    const src = read('studio-whatsnew.js');
    const at = src.indexOf('async function sftkWnVersionBoot()');
    const { sftkWnUpdateNotice } = extractFunctions('studio-whatsnew.js', ['sftkWnUpdateNotice']);
    const seen = [];
    const chrome = { runtime: { getManifest: () => ({ version: '1.1.0' }) }, storage: { local: { get: async () => store, set: o => { Object.assign(store, o); } } } };
    const fn = new Function('chrome', 'document', 'sftkWnUpdateNotice', 'SFTK_WN_RAN_KEY', `${src.slice(at, src.indexOf('\n}', at) + 2)} return sftkWnVersionBoot();`);
    await fn(chrome, { querySelector: () => null, getElementById: () => null }, (a, b) => { const r = sftkWnUpdateNotice(a, b); seen.push(r); return { ...r, show: false }; }, 'sftk_last_run_version');
    return seen[0];
  };
  it('shows for 1.0.0, which never stored its version, and not on a first install', async () => {
    expect((await boot({ sftk_terms_accepted: { acceptedAt: 1 } })).text).toBe('Updated to version 1.1.0 (from 1.0.0).');
    expect(await boot({})).toMatchObject({ show: false, store: true });
    expect((await boot({ sftk_last_run_version: '1.1.0', sftk_terms_accepted: { acceptedAt: 1 } })).show).toBe(false);
  });
});

describe('time left', () => {
  const P = extractFunctions('sftk-progress.js', ['sftkProgFmtSec', 'sftkProgMedian', 'sftkProgUnits', 'sftkProgFromMemory', 'sftkProgEta']);
  it('a run of 2 items after a run of 60 that took 20 minutes: about 40 s, not 20 min', () => {
    const last = { mode: 'count', done: 60, total: 60 };
    const unitMs = 1200000 / P.sftkProgUnits(last, true);
    expect(P.sftkProgEta({ mode: 'count', startedAt: 1000, done: 0, total: 2, unitMs }, 1000)).toBe(40);
  });
  it('a run stopped at 10 of 100 remembers the time of the 10', () => {
    expect(P.sftkProgUnits({ mode: 'count', done: 10, total: 100 }, true)).toBe(10);
    expect(P.sftkProgUnits({ mode: 'count', done: 0, total: 100 }, true)).toBe(0);
  });
  it('a duration never says 60 min', () => {
    expect([59, 3569, 3599, 3600, 7190, 7200, 5400].map(P.sftkProgFmtSec)).toEqual(['59 s', '59 min', '1 h', '1 h', '2 h', '2 h', '1 h 30 min']);
  });
});

describe('a run that writes by upsert into a large object', () => {
  it('is asked first, with what to do', () => {
    const { sftkUpsertNoRestoreLine: line } = extractFunctions('studio-reconcile.js', ['sftkUpsertNoRestoreLine']);
    const t = line('Contact', 500, 250000, 'UAT', 300000);
    expect(t).toContain('UAT holds 300,000 Contact records');
    expect(t).toContain('cannot be rolled back from History');
    expect(t).toContain('write mode Insert');
    expect(read('studio-reconcile.js')).toContain('else if (!PROBE && _undoCap && !_undoTouch && pushIds.length && _tgtHeld > _undoCap)');
  });
});

describe('Field Cleaner', () => {
  it('a row fix is refused, with words, while All at once reads, and the plan’s own fixes pass', () => {
    const at = FC.indexOf('  async function fixOne(');
    const body = FC.slice(at, FC.indexOf('\n  }\n', at) + 4);
    const run = async (every, plan) => {
      let toast = '', ran = 0;
      const f = new Function('eid', 'appendInlineError', '_fixOneRun', '_every', '_plan', `
        let _fixSwap = null, _everyRunning = _every, _planRun = _plan, _fixingRow = '', _fixWay = '', _planOff = false, _restart = null;
        const _replOn = () => false, _subjectSync = () => {}, _refreshFixEvery = () => {}, _rowBusy = () => {}, _rowTrackEnd = () => {};
        ${body}
        return fixOne('Layout', '1', 'L', 'f').catch(() => 'err');`);
      await f(() => null, (id, t) => { toast = t; }, async () => { ran++; return 'ok'; }, every, plan);
      return { toast, ran };
    };
    return Promise.all([run(true, null), run(true, { stop: false }), run(false, null)]).then(([reading, plan, plain]) => {
      expect(reading.ran).toBe(0); expect(reading.toast).toContain('Wait for its plan to open');
      expect(plan.ran).toBe(1); expect(plain.ran).toBe(1);
    });
  });
  it('the plan asks for the org’s write gate inside its busy time', () => {
    const p = FC.slice(FC.indexOf('  async function planEverything('), FC.indexOf('All at once — ${_selObj.api}'));
    expect(p.indexOf('sftkOrgWriteGate')).toBeLessThan(p.indexOf('finally { _everyRunning = false'));
  });
  it('a change still running, or a version that could not be switched on, is listed as not finished', () => {
    const { fcPlanPartial: f } = extractFunctions('field-cleaner.js', ['fcPlanPartial']);
    expect(f('The update of the report type "X" was sent and Salesforce is still running it. Check Setup')).toBe(true);
    expect(f('Salesforce may still apply it')).toBe(true);
    expect(f('v8 of "X" was created but could NOT be activated — error')).toBe(true);
    expect(f('Salesforce refused the deploy: the formula does not compile')).toBe(false);
  });
  it('the scan bar only moves forward, through the messages of a real scan in their order', () => {
    const at = FC.indexOf('  function _scanLegsOf(');
    const legsSrc = FC.slice(at, FC.indexOf('\n  }\n', at) + 4);
    const b = FC.indexOf('  function _scanProgLeg('); const legSrc = FC.slice(b, FC.indexOf('\n  }\n', b) + 4);
    const supp = FC.slice(FC.indexOf("_scanMsg('Scanning Lightning pages…')"));
    const said = [...supp.matchAll(/\bmsg\(\s*['`](Scanning [^'`]+)/g)].map(m => m[1]);
    expect(said.length).toBeGreaterThan(25);
    const idx = new Function('said', `
      let _scanProg = null; const _scanProgPaint = () => {};
      ${legsSrc}${legSrc}
      const all = new Proxy({}, { get: () => true });
      _scanProg = { legs: _scanLegsOf(all), idx: 0, legAt: 0, doneMs: 0, doneW: 0 };
      const out = []; for (const m of ['Scanning Lightning pages…', ...said]) { _scanProgLeg(m); out.push(_scanProg.idx); }
      return { out, legs: _scanProg.legs.length, w: _scanProg.doneW, sum: _scanProg.legs.slice(0, -1).reduce((n, l) => n + l.weight, 0), at: t => { const i = said.indexOf(said.find(x => x.startsWith(t))); return _scanProg.legs[out[i + 1]].key; } };`)(said);
    expect(idx.out).toEqual([...idx.out].sort((a, c) => a - c));
    expect(idx.at('Scanning list views of child')).toBe('childListViews');
    expect(idx.out[idx.out.length - 1]).toBe(idx.legs - 1);
    expect(idx.w).toBe(idx.sum);   // no leg counted twice
  });
  it('the line by the Delete button counts only what holds the delete', () => {
    const at = FC.indexOf('  function _openRowSplit('), end = FC.indexOf('\n  }\n', FC.indexOf('  function checkEnableDelete()')) + 4;
    const note = { textContent: '⚠ Fix the 3 fixable items below first.' }, btn = { disabled: true };
    const run = btns => new Function('document', 'eid', 'TYPE_CFG', `const TYPE_CFG_DEFAULT = { sev: 'blocker' }, fcFieldNamespace = () => '', _selField = { api: 'Code__c' }, _manualBlockers = []; let _lastScan = null; ${FC.slice(at, end)} checkEnableDelete();`)(
      { querySelectorAll: () => btns.map(([id, type]) => ({ dataset: { id, type } })) }, id => (id === 'fcDelBtn' ? btn : note), { Flow: { sev: 'blocker' }, ListView: { sev: 'silent' } });
    run([['f', 'Flow'], ['a', 'ListView'], ['b', 'ListView']]);
    expect(note.textContent).toBe('⚠ Fix the 1 item below that blocks the delete first.');
    expect(btn.disabled).toBe(true);
  });
  it('the cost names what a package put on the object: 30 parts are 30 calls', () => {
    const E = extractFunctions('field-cleaner.js', ['fcScopeNorm', 'fcScopeLegs', 'fcEstimateScanCalls']);
    const a = E.fcEstimateScanCalls(null, 'both', 'Account'), c = E.fcEstimateScanCalls({ packageParts: 30 }, 'both', 'Account');
    expect(a.moreIf).toContain('validation rule or page layout a package put on this object');
    expect(c.now - a.now).toBe(30);
  });
});

describe('texts', () => {
  const V11 = MD.slice(MD.indexOf('## 1.1.0'), MD.indexOf('## 1.0.0')), V10 = MD.slice(MD.indexOf('## 1.0.0'));
  it('the limits stand under 1.1.0, and 1.0.0 keeps its own three', () => {
    expect(V11).toContain('### Known limits');
    expect(V10).not.toContain('How many records');
    expect(V10.slice(V10.indexOf('### Known limits')).match(/^- /gm)).toHaveLength(3);
  });
  it('the 1.1 notes no longer say what later 1.1 work changed', () => {
    for (const t of ['dialog: the first 200 records', 'checks inserts only', 'pauses are not applied', 'is folded below', 'where they said History', 'Disguise the N', 'up to 50,000 written records', 'not\n  offered yet']) expect(V11).not.toContain(t);
    expect(MD).not.toMatch(/^: /m);
  });
  it('no dark-red or light-blue literal where the dark theme has a token', () => {
    expect(read('studio.css')).not.toContain('--c-err-fg');
    const css = read('styles.css');
    expect(css).toContain('.flow-own-btn.active { color: var(--brand)');
    expect(css).toMatch(/\.fc-sweep-pill-lock \{[^}]*color: var\(--warning\)/);
  });
  it('no live script presses the scope switch that is gone', () => {
    const dir = new URL('../scripts/dev/live/', import.meta.url);
    expect(existsSync(new URL('field-cleaner-scope.mjs', dir))).toBe(false);
    for (const f of readdirSync(dir).filter(x => x.endsWith('.mjs'))) expect(readFileSync(new URL(f, dir), 'utf8'), f).not.toContain("'#fcScope [data-scope");
  });
});

describe('the full text scan, as seen live on 2026-12-19', () => {
  const S = extractFunctions('sftk-sweep.js', ['sftkSweepNothingThere', 'sftkSweepCompare']);
  it('an object nobody can customise is not a part that was missed; any other refusal still is', () => {
    expect(S.sftkSweepNothingThere("Can't retrieve non-customizable CustomObject named: FlowOrchestration")).toBe(true);
    expect(S.sftkSweepNothingThere("Entity of type 'Report' named 'B/r2' cannot be found")).toBe(false);
    expect(FC).toContain('s.total -= none;');
  });
  it('search layouts and labels the scan already lists are not listed again by hand', () => {
    const by = () => ({ SearchLayout: { items: [{ component: 'Animal__c' }, { component: 'Other__c' }] }, CustomLabel: { items: [{ component: 'CustomLabels' }] } });
    const scan = [{ type: 'SearchLayout', name: 'Lookup dialog' }, { type: 'CustomLabel', name: 'Hint — its text names Animal__c.Name__c' }];
    const a = by(); expect(S.sftkSweepCompare(a, scan, 'Animal__c')).toEqual({ known: 2, fresh: 1 });
    expect(a.SearchLayout.items[1].inScan).toBe(false);
    expect(S.sftkSweepCompare(by(), [], 'Animal__c')).toEqual({ known: 0, fresh: 3 });
  });
  it('Salesforce’s words are read as text', () => {
    const { sfMdText } = extractFunctions('background.js', ['sfMdText']);
    expect(sfMdText('Can&apos;t retrieve &amp;lt; &#39;x&#39;')).toBe("Can't retrieve &lt; 'x'");
  });
});

describe('a message of the Toolkit page', () => {
  it('stands on the page when the flow list is not on the screen', () => {
    const { _wfToast } = extractFunctions('popup.js', ['_wfToast']);
    const el = () => ({ className: '', style: {}, kids: [], set: {}, classList: { add(c) { this.c = c; } }, appendChild(x) { this.kids.push(x); }, insertBefore(x) { this.kids.push(x); }, setAttribute(k, v) { this.set[k] = v; }, remove() {} });
    for (const shown of [true, false]) {
      const list = { ...el(), parentElement: { offsetParent: shown ? {} : null } }, body = el(), D = globalThis.document, T = globalThis.setTimeout;
      globalThis.document = { getElementById: () => list, createElement: el, body }; globalThis.setTimeout = () => 0;
      try { _wfToast(false, 'The org was not switched'); } finally { globalThis.document = D; globalThis.setTimeout = T; }
      expect([list.kids.length, body.kids.length]).toEqual(shown ? [1, 0] : [0, 1]);
    }
  });
});

describe('files missing in the target, on the Deploy page', () => {
  const load = () => extractFunctions('studio-deploy.js', ['sftkDepFileGaps', 'sftkDeployScanFor', 'sftkDeployChildFresh']).sftkDepFileGaps;
  const O = [{ pathKey: '', obj: 'Account', depth: 0 }, { pathKey: '0', obj: 'Contact', depth: 1 }];
  it('lists every object with gaps, the child too, each file once with its record', () => {
    const child = { status: 'success', rootRunAt: 9, objectType: 'Contact', changed: [{ sourceId: 'c1', matchKey: 'Dana' }],
      fileDrift: { records: 1, missingFiles: 2, rows: [{ sourceId: 'c1', targetId: 'k1', files: [{ checksum: 'x', title: 'cv' }, { checksum: 'x', title: 'cv' }] }] } };
    const g = load()({ runAt: 9, identical: [{ sourceId: 'a1', matchKey: 'Acme' }], fileDrift: { records: 1, missingFiles: 1, rows: [{ sourceId: 'a1', targetId: 't1', files: [{ checksum: 'q', title: '' }] }] }, children: { 0: child } }, O);
    expect(g.map(x => [x.obj, x.missing, x.files.map(f => `${f.rec}:${f.title}:${f.key}`)])).toEqual([['Account', 1, ['Acme:(untitled):a1|q']], ['Contact', 2, ['Dana:cv:c1|x']]]);
  });
  it('says nothing when nothing is missing; a failed or a cut check is said', () => {
    const f = load();
    expect(f({ fileDrift: { records: 0, missingFiles: 0, rows: [] } }, O.slice(0, 1))).toEqual([]);
    expect(f({}, O.slice(0, 1))).toEqual([]);
    expect(f({ fileDrift: { error: 'no access' } }, O.slice(0, 1))[0].error).toBe('no access');
    expect(f({ fileDrift: { records: 0, capped: true, pairsChecked: 1000, pairsTotal: 1500, rows: [] } }, O.slice(0, 1))[0]).toMatchObject({ checked: 1000, pairs: 1500, files: [] });
  });
  it('is drawn on the page the engine sends to', () => {
    const D = readFileSync('studio-deploy.js', 'utf8');
    expect(D).toContain('${_depFilesHtml(p, fileGaps)}');
    expect(D).toContain('_depFilesWire(p, fileGaps);');
    expect(readFileSync('background.js', 'utf8')).toContain('the files still missing are listed at the top of its page');
  });
});
