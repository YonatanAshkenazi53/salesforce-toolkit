// The Deploy page in order (owner 2026-12-04: "we have so many features it feels off when doing dry run and a
// deployment. how can we improve it and make it feel more fluid and in order?", then "do all ur suggestions"):
// one line at the top that says what to do next, a Deploy button that carries what the dry run found, and the
// options of a run on one line.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('studio-deploy.js', ['sftkDeployNextStep', 'sftkDeployProbeKind', 'sftkDeployRunLabel', 'sftkDeployOptsLine']);
const DP = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8');

describe('sftkDeployNextStep', () => {
  it('nothing ticked, duplicates in the scan: merge first', () => {
    const s = F.sftkDeployNextStep({ dupNames: 2, selected: 0 });
    expect(s.step).toBe(1);
    expect(s.text).toContain('2 names are held by more than one record');
    expect(s.go).toBe('dups');
  });
  it('nothing ticked: pick records', () => {
    const s = F.sftkDeployNextStep({ selected: 0 });
    expect(s.step).toBe(2);
    expect(s.go).toBe('records');
  });
  it('ticked, no dry run of this selection: dry run', () => {
    const s = F.sftkDeployNextStep({ selected: 318, dupNames: 2 });
    expect(s.step).toBe(3);
    expect(s.text).toBe('318 records selected. Run a dry run first: Salesforce checks every record and nothing is written.');
    expect(s.go).toBe('run');
  });
  it('the dry run refused some: how many, and both ways out', () => {
    const s = F.sftkDeployNextStep({ selected: 318, probe: 'refused', out: 2 });
    expect(s.step).toBe(3);
    expect(s.text).toBe('The dry run says 2 of the 318 records would be left out. Fix them from the result, or deploy the other 316.');
    expect(s.go).toBe('result');
  });
  it('the dry run passed: deploy, into the named org', () => {
    const s = F.sftkDeployNextStep({ selected: 1, probe: 'passed', tgt: 'npc2' });
    expect(s.step).toBe(4);
    expect(s.text).toBe('The dry run passed. Deploy the 1 record into npc2.');
  });
  it('a dry run that stopped says nothing; a run that is on says where it is', () => {
    expect(F.sftkDeployNextStep({ selected: 5, probe: 'stopped' }).text).toContain('Run it again');
    expect(F.sftkDeployNextStep({ selected: 5, running: true }).step).toBe(0);
  });
});

describe('sftkDeployProbeKind', () => {
  it('reads the last dry run the way the chip does', () => {
    expect(F.sftkDeployProbeKind(null).kind).toBe('');
    expect(F.sftkDeployProbeKind({ status: 'success', totals: { probed: 7 } }).kind).toBe('passed');
    expect(F.sftkDeployProbeKind({ status: 'partial', incomplete: true, totals: { probed: 3, refused: 1 } }).kind).toBe('stopped');
    expect(F.sftkDeployProbeKind({ status: 'partial', totals: { probed: 0 } }).kind).toBe('stopped');
    expect(F.sftkDeployProbeKind({ status: 'partial', totals: { probed: 32, refused: 1, cascade: 1 } })).toEqual({ kind: 'refused', out: 2, refused: 1, cascade: 1 });
  });
});

describe('sftkDeployRunLabel', () => {
  it('nothing ticked, and a selection with no finding', () => {
    expect(F.sftkDeployRunLabel(0, 'npc2', null).text).toBe('▶ Deploy');
    expect(F.sftkDeployRunLabel(1234, 'npc2', { kind: 'passed', out: 0 }).text).toBe('▶ Deploy 1,234 selected into npc2');
  });
  it('after a dry run that refused records the button says how many are left out', () => {
    const l = F.sftkDeployRunLabel(32, 'npc2', { kind: 'refused', out: 2, refused: 1, cascade: 1 });
    expect(l.text).toBe('▶ Deploy 32 selected into npc2 — 2 will be left out');
    expect(l.title).toContain('Salesforce would refuse 1, and 1 more would be left out because the parent would be refused');
    expect(l.title).toContain('Deploy writes the other 30');
  });
});

describe('sftkDeployOptsLine', () => {
  it('the defaults', () => {
    expect(F.sftkDeployOptsLine({ apiMode: 'auto', bulkThreshold: 2000, batch: '200', threads: '1', dup: 'respect', del: 'soft', restore: true }))
      .toBe('Auto (Bulk at 2,000 or more) · batch 200 · 1 thread · duplicate rules respected · Recycle Bin · restore point on');
  });
  it('everything changed', () => {
    expect(F.sftkDeployOptsLine({ apiMode: 'sync', batch: 1, threads: 4, dup: 'bypass', del: 'hard', restore: false, flows: true, rules: true }))
      .toBe('Collections · batch 1 · 4 threads · duplicate rules bypassed · hard delete · no restore point · flows paused · validation rules paused');
    expect(F.sftkDeployOptsLine({ apiMode: 'bulk' })).toContain('Bulk API 2.0');
  });
});

describe('the page', () => {
  it('the line is the first thing of the page, and the options are a fold of their own, closed', () => {
    expect(DP).toContain('<div class="ds-dep-page">\n    <div id="dsDepNext" class="ds-dep-next" role="status" aria-live="polite"></div>'.replace('\n', DP.includes('\r\n') ? '\r\n' : '\n'));
    expect(DP).toContain('<details class="ds-dep-opts ds-dep-fold" data-fold="opts"${_depFoldOpen(\'opts\', false)}>');
    expect(DP).toContain("'lastlog', 'dups', 'opts'];");
  });
  it('the hard-delete note stays outside the fold', () => {
    const a = DP.indexOf('<details class="ds-dep-opts'), z = DP.indexOf('</details>', a), h = DP.indexOf('<span id="dsDepHardNote"');
    expect(a).toBeGreaterThan(0);
    expect(h).toBeGreaterThan(z);
    for (const id of ['dsDepApiMode', 'dsDepBatch', 'dsDepDupRules', 'dsDepDeleteMode', 'dsDepUndoCapture']) {
      const i = DP.indexOf(`id="${id}"`);
      expect(i).toBeGreaterThan(a); expect(i).toBeLessThan(z);
    }
  });
});

// A refusal card offers its fix: the refused records open in the source org, and a refusal by a named validation rule
// or record-triggered flow can be switched off for the run from the card.
describe('the fix on a refusal card', () => {
  const R = extractFunctions('studio-reconcile.js', ['sftkRefusalFix']);
  const RC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
  it('a named validation rule or flow can be switched off for the run', () => {
    expect(R.sftkRefusalFix({ what: 'a validation rule', by: 'SFTK_Flow_Demo' })).toEqual({ kind: 'rule', name: 'SFTK_Flow_Demo', label: 'Switch SFTK_Flow_Demo off for the run' });
    expect(R.sftkRefusalFix({ what: 'a record-triggered flow that failed', by: 'My Flow' }).kind).toBe('flow');
  });
  it('nothing to switch: a duplicate rule (never switched), an unnamed rule, a required field', () => {
    expect(R.sftkRefusalFix({ what: 'a duplicate rule', by: '' })).toBe(null);
    expect(R.sftkRefusalFix({ what: 'a validation rule', by: '' })).toBe(null);
    expect(R.sftkRefusalFix({ what: 'a required field that is empty', by: 'Name' })).toBe(null);
  });
  it('the card links its records to the source org and carries the button; the page ticks the item', () => {
    expect(RC).toContain('/lightning/r/${esc(obj)}/${esc(g.ids[i])}/view" target="_blank" rel="noopener"');
    expect(RC).toContain('data-refuse-fix="${esc(fix.kind)}" data-refuse-name="${esc(fix.name)}" data-refuse-obj="${esc(obj)}"');
    expect(DP).toContain("_depPauseSkip.delete(sftkPauseKey(kind, x));");
    expect(DP).toContain('A 🧪 dry run does the same, so press 🧪 Dry run again to see the result without it.');   // 2026-12-06: the dry run goes through the pause wrappers (_depRun), so what is ticked is off for it too
  });
});

// The dry run and the run in one layout: a drawer per object, from the dry run's own table.
describe('sftkProbeDrawers', () => {
  // 2026-12-06: the records that would be written are listed too, under their own headings
  it('lists the records that would be written, a created one by its source record', () => {
    const R2 = extractFunctions('studio-reconcile.js', ['sftkProbeDrawers']);
    const t = { rows: [{ obj: 'O__c', op: 'Insert', inRun: 3, would: 2, refused: 1, notChecked: 0 }, { obj: 'O__c', op: 'Update', inRun: 1, would: 1, refused: 0, notChecked: 0 }] };
    const d2 = R2.sftkProbeDrawers({ O__c: { failed: [{ id: 's3', label: 'C', side: 'src' }], created: [{ id: 't1', label: 'A', side: 'tgt', srcId: 's1' }, { id: 't2', label: 'B', side: 'tgt', srcId: '' }], updated: [{ id: 't9', label: 'U', side: 'tgt', srcId: 's9' }], written: [{ id: 's5', label: 'W', side: 'src', srcId: 's5' }], more: { created: 4, updated: 0, written: 0, failed: 0 } } }, t);
    expect(d2[0].groups.map(g => g.title)).toEqual(['Would be refused', 'Would be created', 'Would be written', 'Would be updated']);
    expect(d2[0].groups[2].recs[0]).toEqual({ id: 's5', label: 'W', side: 'src', srcId: 's5', probe: true });
    expect(d2[0].groups[0].recs[0].side).toBe('src');
    expect(d2[0].groups[1].recs[0]).toEqual({ id: 's1', label: 'A', side: 'src', srcId: 's1', probe: true });
    expect(d2[0].groups[1].recs[1]).toEqual({ id: 't2', label: 'B', side: 'tgt', srcId: '', probe: true });
    expect(d2[0].groups[1].more).toBe(4);
    expect(d2[0].groups[3].recs[0]).toEqual({ id: 't9', label: 'U', side: 'tgt', srcId: 's9' });
    // the table's number wins over the list's length: 2 of the 5 inserts that would be written are listed
    const d3 = R2.sftkProbeDrawers({ O__c: { failed: [], created: [], updated: [], written: [{ id: 's1', label: 'A', side: 'src', srcId: 's1' }, { id: 's2', label: 'B', side: 'src', srcId: 's2' }], more: { created: 0, updated: 0, written: 0, failed: 0 } } }, { rows: [{ obj: 'O__c', op: 'Insert', inRun: 5, would: 5, refused: 0, notChecked: 0 }] });
    expect(d3[0].groups[0].more).toBe(3);
  });
  const R = extractFunctions('studio-reconcile.js', ['sftkProbeDrawers']);
  const table = { rows: [{ obj: 'Vol_Item__c', op: 'Insert', inRun: 5, would: 4, refused: 1, notChecked: 0 }, { obj: 'Vol_Item__c', op: 'Update', inRun: 3, would: 3, refused: 0, notChecked: 0 }, { obj: 'Contact', op: 'Insert', inRun: 2, would: 0, refused: 0, notChecked: 2 }, { obj: 'Case', op: 'Insert', inRun: 4, would: 4, refused: 0, notChecked: 0 }] };
  const d = R.sftkProbeDrawers({ Vol_Item__c: { failed: [{ id: 'a00000000000001', label: 'Vol Item 5', side: 'src' }] } }, table);
  it('one drawer per object, the operations in its numbers', () => {
    expect(d.map(x => x.obj)).toEqual(['Vol_Item__c', 'Contact', 'Case']);
    expect(d[0].state).toBe('7 would be written, 1 refused');
    expect(d[0].nums).toBe('Insert 5: 4 would be written, 1 refused · Update 3: 3 would be written');
    expect(d[0].failPct).toBe(13);
    expect(d[0].groups).toEqual([{ kind: 'failed', title: 'Would be refused', probe: true, recs: [{ id: 'a00000000000001', label: 'Vol Item 5', side: 'src' }], more: 0 }]);
  });
  it('records left out with their parent, and an object with nothing refused', () => {
    expect(d[1].state).toBe('0 would be written, 2 not checked');
    expect(d[1].failPct).toBe(100);
    expect(d[2].state).toBe('all 4 would be written');
    expect(d[2].emptyText).toContain('Nothing was refused');
  });
});

// The notes above a record list are chips: a few words, the whole note one click away.
describe('sftkDepNoteLabel', () => {
  const L = extractFunctions('studio-deploy.js', ['sftkDepNoteLabel']);
  it('the data blending line says how many', () => {
    expect(L.sftkDepNoteLabel('🎭 2 records of 3 differ only in fields data blending covers: the source holds')).toBe('2 differ only in blended fields');
    expect(L.sftkDepNoteLabel('🎭 All 117 records differ only in fields data blending covers: x')).toBe('117 differ only in blended fields');
    expect(L.sftkDepNoteLabel('🎭 This record differs only in fields data blending covers: x')).toBe('1 differs only in blended fields');
  });
  it('a truncated list, and any other note by its first clause', () => {
    expect(L.sftkDepNoteLabel('⚠ This list is truncated — only the 2,000 listed record(s) exist in this result')).toBe('This list is truncated');
    expect(L.sftkDepNoteLabel('⚠ 3 names are used by more than one record. Each is listed below.')).toBe('3 names are used by more than one record');
    const long = L.sftkDepNoteLabel('The contacts of person accounts are written by Salesforce itself when the account is written and so they are never deployed on their own');
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long.endsWith('…')).toBe(true);
  });
  it('the list is painted, then its notes are folded', () => {
    expect(DP).toContain('  _depNotesToChips(host);');
    expect(DP).toContain("!n.classList.contains('ds-dep-amb-intro') && !n.classList.contains('ds-dep-more')");
  });
});
