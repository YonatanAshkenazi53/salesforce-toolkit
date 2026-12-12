// 2026-12-11 — the backlog row "custom settings - part 2, still owed", part (d): ✂ Remove inside an entitlement
// process (take the one criterion out), and ⇄ Replace beside it. Until now the kind had 🗑 only. The edit is the
// pure sftkMdEditField, as for an assignment / escalation rule; the page (fixEdit) shows its before/after, keeps the
// restore point and re-reads the org. The XML shapes are docs/fixtures/gap-kinds-fixture's, as readMetadata returns
// them. NOT proven here: that Salesforce accepts the deploy of an edited process (a live check).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
const M = extractFunctions('sftk-mdapi.js', ['sftkMdEditField', 'sftkMdEditWays', '_sftkMdFieldIs', '_sftkMdRenameVal', '_sftkMdWalk', '_sftkMdSwapToken', '_sftkMdHasLogic',
  'sftkMdFindElement', 'sftkMdUnescape', 'sftkMdEscape', 'sftkMdChildText', 'sftkMdMentionsField', 'sftkMdWellFormed', 'sftkFormulaDropField']);

const F = 'SFTK_Gap__c', NF = 'SFTK_Gap2__c';
const item = (tag, field, value) => `<${tag}><field>${field}</field><operation>equals</operation><value>${value}</value></${tag}>`;
const milestone = (name, inner) => `<milestones>${inner}<milestoneName>${name}</milestoneName><minutesToComplete>60</minutesToComplete><useCriteriaStartTime>false</useCriteriaStartTime></milestones>`;
const proc = (inner, start = 'Case.CreatedDate', obj = 'Case') => `<fullName>sftk gap ep</fullName><SObjectType>${obj}</SObjectType><active>false</active><entryStartDateField>${start}</entryStartDateField>${inner}<name>sftk gap ep</name><versionNumber>1</versionNumber>`;
const cut = (xml, o = 'Case') => M.sftkMdEditField('EntitlementProcess', xml, o, F, null);
const swap = (xml, o = 'Case') => M.sftkMdEditField('EntitlementProcess', xml, o, F, NF);
const names = (xml, n = F) => new RegExp(`(?<![A-Za-z0-9_])${n}(?![A-Za-z0-9_])`).test(xml);
const whole = (r, before, why) => { expect(r.refused).toMatch(why); expect(r.xml).toBe(before); expect(r.changed).toBe(false); expect(r.how).toEqual([]); };
// the page's "does it still name the field" probe (field-cleaner.js _editStillNames): a rename that is refused, and not as unsure
const stillNames = (xml, f = F) => { const r = M.sftkMdEditField('EntitlementProcess', xml, 'Case', f, '__SFTK_PROBE__'); return !r.refused || !!r.unsure; };

const EXIT_F = item('exitCriteriaFilterItems', `Case.${F}`, 'never'), EXIT_OTHER = item('exitCriteriaFilterItems', 'Case.Status', 'Closed');
const MS_F = item('milestoneCriteriaFilterItems', `Case.${F}`, 'never'), MS_OTHER = item('milestoneCriteriaFilterItems', 'Case.Priority', 'High');

describe('an entitlement process has ✂ and ⇄', () => {
  it('the kind is in the table of ways, so the row draws both buttons beside 🗑', () => {
    expect(M.sftkMdEditWays('EntitlementProcess')).toEqual({ remove: true, replace: true });
    expect(FC).toMatch(/EntitlementProcess: \{[^\n]*fixable: false, sev: 'blocker'/);
    expect(FC).toContain('✂ takes the field’s criterion out where another criterion is left beside it, ⇄ points the criteria at the replacement field, 🗑 deletes the process');
  });
});

describe('the page’s re-read of an edited process', () => {
  it('a comment or quoted text in a criteria formula is not read as naming the field (the mask knows both formula tags)', () => {
    expect(FC).toContain('(<(errorConditionFormula|formula|recordFilter|userCriteria|exitCriteriaFormula|milestoneCriteriaFormula)>)');
  });
});

describe('✂ Remove takes the field’s criterion out and keeps the rest byte for byte', () => {
  it('an exit criterion and a milestone criterion, each with another one beside it', () => {
    const xml = proc(EXIT_F + EXIT_OTHER + milestone('Close Case', MS_OTHER + MS_F));
    const r = cut(xml);
    expect(r.refused).toBeNull();
    expect(r.changed).toBe(true);
    expect(r.xml).toBe(proc(EXIT_OTHER + milestone('Close Case', MS_OTHER)));
    expect(r.how).toEqual(['exit and milestone criteria: 2 lines removed, 2 lines kept beside them']);
    expect(names(r.xml)).toBe(false);
    expect(M.sftkMdMentionsField(r.xml, 'Case', F)).toBe(false);
    expect(M.sftkMdWellFormed(`<r>${r.xml}</r>`)).toBeNull();
    expect(stillNames(xml)).toBe(true);
    expect(stillNames(r.xml)).toBe(false);          // the page's re-read then counts the row as done
  });
  it('only the milestone that names the field changes; a bare field name counts too', () => {
    const xml = proc(EXIT_OTHER + milestone('First', MS_OTHER) + milestone('Second', item('milestoneCriteriaFilterItems', F, 'x') + MS_OTHER));
    const r = cut(xml);
    expect(r.xml).toBe(proc(EXIT_OTHER + milestone('First', MS_OTHER) + milestone('Second', MS_OTHER)));
    expect(r.how).toEqual(['exit and milestone criteria: 1 line removed, 1 line kept beside it']);
  });
});

describe('✂ refuses as a whole, with the reason and what to do, where what is left would not mean the same', () => {
  it('the field is the only criterion of a milestone (the fixture as deployed)', () => {
    const xml = proc(EXIT_F + EXIT_OTHER + milestone('Close Case', MS_F));
    whole(cut(xml), xml, /^the field is the only criterion of the milestone “Close Case” — with none left the milestone would apply to every record of the process; ⇄ Replace it, or 🗑 delete the process$/);
  });
  it('the field is the only exit criterion', () => {
    const xml = proc(EXIT_F + milestone('Close Case', MS_OTHER));
    whole(cut(xml), xml, /^the field is the only criterion of the exit criteria — with none left the process would lose its own exit rule; ⇄ Replace it, or 🗑 delete the process$/);
  });
  it('numbered filter logic, of the exit criteria or of a milestone', () => {
    const a = proc('<exitCriteriaBooleanFilter>1 OR 2</exitCriteriaBooleanFilter>' + EXIT_F + EXIT_OTHER);
    whole(cut(a), a, /^the filter logic of the exit criteria numbers its criteria — taking one out changes what the others mean; ⇄ Replace, or edit the process in Setup → Entitlement Processes$/);
    const b = proc(EXIT_OTHER + milestone('Close Case', '<criteriaBooleanFilter>1 AND (2 OR 3)</criteriaBooleanFilter>' + MS_F + MS_OTHER + MS_OTHER));
    whole(cut(b), b, /^the filter logic of the milestone “Close Case” numbers its criteria/);
  });
  it('a criteria formula, and the start date field', () => {
    const a = proc(EXIT_OTHER + milestone('Close Case', `<milestoneCriteriaFormula>ISPICKVAL(${F}, &quot;Hot&quot;)</milestoneCriteriaFormula>`));
    whole(cut(a), a, /^a criteria formula of the process names the field — a formula cannot lose a reference; ⇄ Replace it, or edit the process in Setup → Entitlement Processes$/);
    const b = proc(EXIT_OTHER, `Case.${F}`);
    whole(cut(b), b, /^the process counts its start time from this field — a process cannot lose its start date; ⇄ Replace it with another date field, or 🗑 delete the process$/);
  });
  it('a process of another object, and a process that does not name the field', () => {
    const a = proc(item('exitCriteriaFilterItems', `WorkOrder.${F}`, 'never') + item('exitCriteriaFilterItems', 'WorkOrder.Status', 'Closed'), 'WorkOrder.CreatedDate', 'WorkOrder');
    whole(cut(a), a, /^the process runs on WorkOrder — its SFTK_Gap__c is WorkOrder’s same-named field, not this one/);
    expect(cut(a, 'WorkOrder').refused).toBeNull();
    const b = proc(EXIT_OTHER + milestone('Close Case', MS_OTHER));
    whole(cut(b), b, /^no criterion, formula or start date of the process names the field — edit it in Setup → Entitlement Processes$/);
    expect(cut(b).unsure).toBeUndefined();
  });
});

describe('⇄ Replace renames every place and drops nothing', () => {
  it('criteria, numbered logic kept, both formulas and the start date', () => {
    const xml = proc('<exitCriteriaBooleanFilter>1 OR 2</exitCriteriaBooleanFilter>' + EXIT_F + EXIT_OTHER
      + milestone('First', MS_F)
      + milestone('Second', `<milestoneCriteriaFormula>ISPICKVAL(${F}, &quot;Hot&quot;) &amp;&amp; NOT(IsClosed)</milestoneCriteriaFormula>`), `Case.${F}`);
    const r = swap(xml);
    expect(r.refused).toBeNull();
    expect(r.xml).toBe(xml.split(F).join(NF));
    expect(r.how).toEqual([`exit and milestone criteria: 2 lines now ${NF}`, `criteria formulas: 1 reference now ${NF}`, `start date field now ${NF}`]);
    expect(stillNames(r.xml)).toBe(false);
    expect(stillNames(r.xml, NF)).toBe(true);       // the page's re-read: the old name is gone, the new one is there
  });
  it('the fixture as deployed (the field alone in the exit criteria and in the milestone) is replaced where ✂ refuses', () => {
    const xml = proc(EXIT_F + milestone('Close Case', MS_F));
    expect(cut(xml).refused).toMatch(/only criterion/);
    const r = swap(xml);
    expect(r.xml).toBe(xml.split(F).join(NF));
    expect(r.how).toEqual([`exit and milestone criteria: 2 lines now ${NF}`]);
  });
  it('an exit formula is renamed; a field of this name reached through a custom lookup refuses as "cannot tell"', () => {
    const a = proc(`<exitCriteriaFormula>${F} = &quot;x&quot;</exitCriteriaFormula>`);
    expect(swap(a).xml).toBe(a.split(F).join(NF));
    const b = proc(`<exitCriteriaFormula>Partner__r.${F} = &quot;x&quot;</exitCriteriaFormula>`);
    const r = swap(b);
    expect(r.unsure).toBe(true);
    expect(r.xml).toBe(b);
  });
});
