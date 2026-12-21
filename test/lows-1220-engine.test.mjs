// The low findings of the 2026-12-19 hunt in the engine, the run result, Field Cleaner and the switches table
// (backlog: "fix all of them now", 2026-12-20). The Data Studio pages are in lows-1220-studio, the Toolkit pages in
// lows-1220-toolkit.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction, extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BG = read('background.js'), RC = read('studio-reconcile.js'), FC = read('field-cleaner.js'), CF = read('sftk-confirm.js');

describe('a refusal whose words carry a note sign is still a failure (24)', () => {
  const { sftkOrgWords, sftkIsNoteLine } = extractFunctions('background.js', ['sftkOrgWords', 'sftkIsNoteLine']);
  it('the org words lose the two signs the engine marks its own lines with', () => {
    expect(sftkOrgWords('ℹ️ Phone is required for customers')).toBe('Phone is required for customers');
    expect(sftkOrgWords('⚠ Close date is in the past')).toBe('Close date is in the past');
    expect(sftkOrgWords('Plain message')).toBe('Plain message');
  });
  it('a note is a line the engine marked at its start, or after the object name', () => {
    expect(sftkIsNoteLine('ℹ Account: duplicate rules bypassed')).toBe(true);
    expect(sftkIsNoteLine('Account: ℹ record type(s) X have no match')).toBe(true);
    expect(sftkIsNoteLine('Account: Phone is required ℹ see the policy')).toBe(false);
  });
  it('the status of a run also reads the failed counts, and the refusal lines pass through sftkOrgWords', () => {
    expect(BG).toContain(".length === 0 && !Object.values(summary).some(s => s && s.failed > 0) ? 'success'");
    expect(BG).not.toContain("errors.filter(e => !String(e).includes('ℹ')).length === 0 ? 'success'");
    expect(BG).toContain(".map(m => (typeof sftkOrgWords === 'function' ? sftkOrgWords(m) : m)).join('; ');");
    expect(extractFunction('sftk-friendly-error.js', 'sftkOrgWords')('⚠️ x')).toBe('x');
    expect(RC).toContain("(r.errors || []).map(e => (typeof sftkOrgWords === 'function' ? sftkOrgWords(e.message) : e.message)).join('; ')");
  });
});

describe('the blending audit counts the records that came back (70), in the product words (15, 54)', () => {
  it('the count said is of the rows returned, and a short read is said with what to do', () => {
    expect(BG).toContain('SELECT Id, ${part.join(\', \')} FROM ${objType} WHERE Id IN (${lit})');
    expect(BG).toContain('PII audit after the write — ${got} record(s)${ofAll} read back');
    expect(BG).toContain('came back: the other ${short.toLocaleString(\'en-US\')}');
    expect(BG).toContain('read none of the ${ids.length.toLocaleString(\'en-US\')} written record(s) back, so nothing was checked');
    expect(BG).toContain("if (got || hitLines.length) summary[objType].piiAudit = { records: got,");
  });
  it('no engine line says masking', () => {
    for (const old of ['PII masking is active', 'the masking counts above', 'file bodies cannot be masked', 'masked targets have null']) expect(BG).not.toContain(old);
  });
});

describe('the dry run dialog (94, 121) and the stopped dry run (31)', () => {
  const sftkProbeDupLine = extractFunction('studio-reconcile.js', 'sftkProbeDupLine');
  it('a bypass of duplicate rules is said, with the objects', () => {
    expect(sftkProbeDupLine(null)).toBe('');
    expect(sftkProbeDupLine({ objects: [] })).toBe('');
    expect(sftkProbeDupLine({ objects: ['Account', 'Contact'], kept: ['Lead'] })).toBe('Duplicate rules are bypassed on Account, Contact, as in the real run: a record a duplicate rule would only warn about is let through, and one it blocks is still refused. Still checked: Lead.');
    expect(sftkProbeDupLine({ objects: null })).toContain('on every object it writes');
    expect(RC).toContain("trigger${_dpOn ? ' and flow' : ', flow and duplicate rule'} of");
  });
  it('the scope choice no longer says every rule runs', () => {
    expect(RC).not.toContain('Every flow, trigger and rule of the target runs for each record');
    expect(RC).toContain('the ones ticked in the Automation panel are switched off for the dry run');
  });
  it('updates that were not checked are in the headline total, as in the table', () => {
    expect(RC).toContain('probeTotals.probed += u.probed + (u.unchecked || 0);');
  });
});

describe('the drawer of an object counts what the table counts as failed (32)', () => {
  const { sftkRunOtherFailed, sftkRunDrawers } = extractFunctions('studio-reconcile.js', ['sftkRunOtherFailed', 'sftkRunDrawers']);
  it('relinks and deletes that failed are named', () => {
    const o = sftkRunOtherFailed({ relinkFailed: 3, deletedFailed: 1, insertedFailed: 9 });
    expect(o.n).toBe(4);
    expect(o.text).toContain('4 failed outside insert and update (relink: 3, delete: 1)');
    expect(o.text).toContain('History');
    expect(sftkRunOtherFailed(null)).toEqual({ n: 0, text: '' });
  });
  it('the reported case: 10 created and 3 relinks refused is not a clean drawer', () => {
    const [d] = sftkRunDrawers({}, { Contact: { created: 10, updated: 0, failed: 0, other: sftkRunOtherFailed({ relinkFailed: 3 }) } });
    expect(d.state).toBe('10 written, 3 failed');
    expect(d.note).toContain('relink: 3');
    const only = sftkRunDrawers({}, { Case: { created: 0, updated: 0, failed: 0, other: sftkRunOtherFailed({ deletedFailed: 2 }) } });
    expect(only[0].state).toBe('2 failed');
    expect(sftkRunDrawers({}, { A: { created: 2, updated: 0, failed: 0, other: sftkRunOtherFailed({}) } })[0].note).toBeUndefined();
  });
});

describe('the roll back confirmation says what this roll back does (114)', () => {
  const sftkRbBanner = extractFunction('studio-rollback.js', 'sftkRbBanner');
  it('a restore-only roll back does not speak of deleted records', () => {
    const b = sftkRbBanner(false, true);
    expect(b.html).toContain('nothing is deleted');
    expect(b.html).not.toContain('Recycle Bin');
    expect(b.needsCheckbox).toBe(true);
    expect(sftkRbBanner(true, false).html).toContain('Recycle Bin');
    expect(sftkRbBanner(true, true).html).toContain('Restored values are not');
  });
  it('the chip says Permanent only when the banner does', () => {
    expect(CF).toContain("!/permanent|cannot be (undone|restored|recovered|got back)|irreversibl/i.test(String(opts.revOverride.html || ''))) ? 'Permanent'");
  });
});

describe('Field Cleaner (6, 14, 52, 58, 72, 74, 75, 78, 98, 120)', () => {
  it('a blocker with its own button is counted once in Salesforce answer', () => {
    const f = extractFunction('field-cleaner.js', 'fcAskCountsButton');
    expect(f({ sev: 'blocker', fixable: true }, false)).toBe(true);     // a flow: only its button counts it
    expect(f({ sev: 'blocker', fixable: false }, false)).toBe(false);   // a validation rule: already in the list of blockers
    expect(f({ sev: 'blocker', fixable: true }, true)).toBe(false);     // a Process Builder card: already in that list
    expect(f({ sev: 'silent', fixable: true }, false)).toBe(false);
  });
  it('package rows of more kinds are marked, and a package report type gets the pill', () => {
    expect(FC).toContain("'CustomMetadataRecord', 'CustomMetadataText', 'SharingCriteriaRule', 'EntitlementProcess']);");
    expect(FC).toContain('...(fcPkgOfState(t.manageableState, t.namespacePrefix) ? { _pkg: fcPkgOfState(t.manageableState, t.namespacePrefix)');
  });
  it('one record, one change: singular words', () => {
    expect(FC).toContain("v.sampled ? 'sampled' : v.total === 1 ? 'record' : 'records'");
    expect(FC).toContain("${list.length === 1 ? '↩ Undo' : `↩ Undo all ${list.length}`}</button>");
    expect(FC).toContain("picked.size === list.length ? (list.length === 1 ? '↩ Undo' : `↩ Undo all ${list.length}`)");
  });
  it('the counts leave package rows out and count a Process Builder card as deletable here', () => {
    expect(FC).toContain('+ pbCards;   // a Process Builder card draws');
    expect(FC).toContain('.reduce((n, [, arr]) => n + arr.filter(d => !d._pkg).length, 0);   // a package');
  });
  it('the delete note agrees with the note above it', () => {
    expect(FC).not.toContain('simply go with the field).');
    expect(FC).toContain('working after the delete: fix ${silentManual === 1 ? \'it\' : \'them\'} first');
  });
  it('Setup on a row of another object opens that object', () => {
    expect(FC).toContain('{ _setupObj: x.child }');
    expect(FC).toContain("openSetup(btn.dataset.type, btn.dataset.obj)");
    expect(FC).toContain("const obj = encodeURIComponent(ofObj || _selObj?.api || '');");
  });
});

describe('the ticks of the switches table survive a redraw (106), and one record reads as one (56)', () => {
  it('saved ticks still in the table stay, switched ones go', () => {
    const t = extractFunction('sftk-flowbulk.js', 'sftkFlowBulkTicks');
    expect(t(['A', 'B', 'C'], ['A', 'C', 'D'], [])).toEqual(['A', 'C']);
    expect(t(['A', 'B', 'C'], ['A', 'B', 'C'], ['B'])).toEqual(['A', 'C']);
    expect(t(null, ['A'], null)).toEqual([]);
  });
  it('the Recycle Bin verdict with one record', () => {
    const SU = read('sftk-undo.js');
    expect(SU).toContain("The other ${c - f === 1 ? 'one is' : `${N(c - f)} are`} no longer in the Recycle Bin");
    expect(SU).toContain("${f - c === 1 ? 'One of these was' : `${N(f - c)} of these were`} deleted by something else");
  });
});
