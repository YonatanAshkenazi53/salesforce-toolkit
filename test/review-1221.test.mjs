// Review of the two fix commits (2026-12-21): what four reviewers found in the fixes themselves.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

describe('settings: a default the shape added survives the first save', () => {
  const sigs = extractFunction('studio-core.js', 'sftkStoreSigs');
  const mergeSrc = extractFunction('studio-core.js', 'sftkStoreMerge').toString();
  const merge = new Function('sftkStoreSigs', `return (${mergeSrc})`)(sigs);
  it('base taken from the stored object keeps the default', () => {
    const stored = { historyDays: 30 };                       // an older store without undoCapture
    const mine = { historyDays: 30, undoCapture: true };      // the shaped copy
    merge(mine, stored, sigs(stored));
    expect(mine).toEqual({ historyDays: 30, undoCapture: true });
  });
  it('base taken from the shaped copy is what deleted it', () => {
    const stored = { historyDays: 30 };
    const mine = { historyDays: 30, undoCapture: true };
    merge(mine, stored, sigs(mine));
    expect(mine.undoCapture).toBeUndefined();
  });
  it('storageLoad seeds the settings base from the store', () => {
    expect(read('studio-core.js')).toContain("_storeBase.ds_settings = sftkStoreSigs(d.ds_settings && typeof d.ds_settings === 'object' ? d.ds_settings : {});");
  });
});

describe('left-off automation toast: an org whose run holds the pause lock is not left off', () => {
  const core = read('studio-core.js');
  it('the lock is read and its orgs are taken out', () => {
    expect(core).toContain("const live = k => held.includes('sftk-autopause-' + k);");
    expect(core).toContain('sftkPausedLeftLines(notLive(m.sftk_flow_run_paused), notLive(m.sftk_vr_run_paused), label)');
    expect(read('studio-deploy.js')).toContain("const SFTK_PAUSE_LOCK = 'sftk-autopause-';");
  });
});

describe('dry run: the headline and the dialog', () => {
  const rec = read('studio-reconcile.js');
  it('the headline counts each record once', () => {
    expect(rec).toContain('selected: Math.max(ptab.total.inRun, new Set(treePushIds).size + sftkRecUniqueInserts(objType, treePushIds, childActs).childTotal + bringN)');
  });
  it('the bypass wording needs an object the bypass covers', () => {
    expect(rec).toContain('const _dpOn = !!_dp && (_dp.objects === null || !Array.isArray(_dp.objects) || _dp.objects.length > 0);');
    expect(rec).toContain("trigger${_dpOn ? ' and flow' : ', flow and duplicate rule'} of");
    expect(rec).not.toContain("trigger${_dp ? ' and flow'");
  });
});

describe('Flow switches: a flow one org refused keeps its tick', () => {
  const dm = read('dependency-map.js');
  it('the ticks are cleaned once, after every org, by what no org refused', () => {
    const loop = dm.slice(dm.indexOf('async function applyFlowBulk('), dm.indexOf('id="depFbReload"'));
    expect(loop).toContain('? okNamesAll : badNamesAll).add(j.apiName)');
    expect(loop.match(/_fbTicks\.names = sftkFlowBulkTicks/g)).toHaveLength(1);
    expect(loop.indexOf('_fbTicks.names = sftkFlowBulkTicks')).toBeGreaterThan(loop.indexOf('report.push('));
    expect(loop).toContain('[...okNamesAll].filter(n => !badNamesAll.has(n))');
  });
});

describe('Lightning Pages: the form ticks after a write', () => {
  const lp = read('lightning-pages.js');
  it('kept only after a partly failed add', () => {
    expect(lp).toContain("_lpFormKeep = failed.length ? lpFormSnap(document.getElementById('lpDetailBody'), page.Id) : null;");
  });
  it('taken at the start of openDetail, so an early return cannot leave them for a later open', () => {
    const od = lp.slice(lp.indexOf('async function openDetail('));
    expect(od.indexOf('const formKeep0 = _lpFormKeep; _lpFormKeep = null;')).toBeLessThan(od.indexOf("document.getElementById('lpContent')"));
    const call = od.slice(od.indexOf('_lpFormKeep = formKeep0;'), od.indexOf('function extractEmbeddedFlowNames'));
    expect(call).toMatch(/_lpFormKeep = formKeep0;[^\n]*\n\s*renderDetail\(page, metaRes[^\n]*\n\s*_lpFormKeep = null;/);
  });
});

describe('Debugger: levels accepted but not re-read are not called refused', () => {
  const ad = read('apex-debugger.js');
  it('the failed re-read has its own message with what to do', () => {
    expect(ad).toContain('if (!chk || chk.error) { lvNotRead = true; return { ok: false, text: null }; }');
    expect(ad).toContain('if (lvWr && lvWr.accepted && lvNotRead) {');
    expect(ad).toContain('Press Start Trace again.');
  });
});
