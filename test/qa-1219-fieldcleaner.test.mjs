// The release review's Field Cleaner findings (2026-12-19): wrong rows, missed rows, and replaces that reported done.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const ALL = new Function(`${read('sftk-relmap.js')}\n${read('sftk-mdapi.js')}\n${read('sftk-emailtpl.js')}\n${read('sftk-sweep.js')}
  return { sftkFormulaReadsField, sftkMdMentionsField, sftkMdEditField, sftkMdCodeReplace, sftkTplReplace, sftkTplRemove, sftkSweepForms, sftkSweepRun, sftkSweepKind, sftkSweepCompare, sftkSweepJoinKind, sftkSweepIdQuery };`)();
const FC = read('field-cleaner.js');
const F = extractFunctions('field-cleaner.js', ['fcListViewReads', 'fcPromptNamesField', 'fcApexStringNames', 'fcDepKey', 'fcFieldUpdateReadsField']);

describe('a formula that names a same-named field of another object', () => {
  const r = f => ALL.sftkFormulaReadsField(f, 'Account', 'Account', 'Region__c');
  it('is not a use when the path positively ends elsewhere', () => {
    for (const f of ['Owner.Region__c = "x"', 'ISBLANK($User.Region__c)', 'Contact.Region__c', 'Other__c.Region__c', '$Label.Region__c']) expect(r(f), f).toBe(false);
  });
  it('is a use when bare, qualified, through a self-lookup, or when it cannot be told', () => {
    for (const f of ['Region__c = 1', 'ISCHANGED( Region__c )', 'Account.Region__c', 'Parent.Region__c', 'Custom__r.Region__c', '$ObjectType.Account.Fields.Region__c', 'Owner.Region__c && Region__c', 'Odd.Region__c']) expect(r(f), f).toBe(true);
  });
  it('a lookup read through is a use of the lookup', () => {
    expect(ALL.sftkFormulaReadsField('Main__r.Name', 'Account', 'Account', 'Main__c')).toBe(true);
    expect(ALL.sftkFormulaReadsField('Main__rx', 'Account', 'Account', 'Main__c')).toBe(false);
  });
  it('the XML test and the field-update test follow it', () => {
    expect(ALL.sftkMdMentionsField('<formula>Owner.Region__c</formula>', 'Account', 'Region__c')).toBe(false);
    expect(ALL.sftkMdMentionsField('<criteriaItems><field>Owner.Region__c</field></criteriaItems>', 'Account', 'Region__c')).toBe(false);
    expect(ALL.sftkMdMentionsField('<criteriaItems><field>Account.Region__c</field></criteriaItems>', 'Account', 'Region__c')).toBe(true);
    expect(F.fcFieldUpdateReadsField({ formula: 'Region__c' }, 'Region__c', 'Account')).toBe(true);
  });
});

describe('⇄ onto a field the list already holds', () => {
  const ed = (t, x, o = 'Account') => ALL.sftkMdEditField(t, x, o, 'Old__c', 'New__c');
  it('list view, compact layout and field set: the old one goes, the new one stands once', () => {
    const lv = ed('ListView', '<fullName>Account.V</fullName><columns>NAME</columns><columns>Old__c</columns><columns>New__c</columns>');
    expect(lv.refused).toBeNull();
    expect(lv.xml.match(/New__c/g)).toHaveLength(1); expect(lv.xml).not.toContain('Old__c');
    const cl = ed('CompactLayout', '<fullName>Account.C</fullName><fields>Name</fields><fields>New__c</fields><fields>Old__c</fields>');
    expect(cl.xml.match(/New__c/g)).toHaveLength(1);
    const fs = ed('FieldSet', '<fullName>Account.S</fullName><displayedFields><field>Old__c</field></displayedFields><availableFields><field>New__c</field></availableFields>');
    expect(fs.xml.match(/New__c/g)).toHaveLength(1);
  });
  it('without the new field the old one is renamed in place', () => {
    expect(ed('CompactLayout', '<fullName>Account.C</fullName><fields>Name</fields><fields>Old__c</fields>').xml).toContain('<fields>New__c</fields>');
  });
  it('a path keeps the field once per step, in every step', () => {
    const r = ed('PathAssistant', '<entityName>Account</entityName><fieldName>Stage__c</fieldName><pathAssistantSteps><fieldNames>Old__c</fieldNames><fieldNames>New__c</fieldNames></pathAssistantSteps><pathAssistantSteps><fieldNames>Old__c</fieldNames></pathAssistantSteps>');
    expect(r.xml.match(/New__c/g)).toHaveLength(2); expect(r.xml).not.toContain('Old__c');
  });
  it('two predefined values: refused with the reason', () => {
    const r = ed('QuickAction', '<fullName>Account.A</fullName><fieldOverrides><field>Old__c</field><literalValue>a</literalValue></fieldOverrides><fieldOverrides><field>New__c</field><literalValue>b</literalValue></fieldOverrides>');
    expect(r.refused).toContain('which of the two stays is yours');
  });
});

describe('⇄ and ✂ of a lookup that is read through', () => {
  it('field set, prompt and email template refuse instead of reporting done', () => {
    const fs = ALL.sftkMdEditField('FieldSet', '<fullName>Account.S</fullName><displayedFields><field>Old__c</field></displayedFields><displayedFields><field>Old__r.Name</field></displayedFields>', 'Account', 'Old__c', 'New__c');
    expect(fs.refused).toContain('Old__r.Field'); expect(fs.unsure).toBe(true);
    const inp = '<inputs><apiName>X</apiName><definition>SOBJECT://Account</definition><referenceName>Input:X</referenceName></inputs>';
    const p = ALL.sftkMdEditField('GenAiPromptTemplate', `${inp}<content>{!$Input:X.Old__c} {!$Input:X.Old__r.Name}</content>`, 'Account', 'Old__c', 'New__c');
    expect(p.refused).toContain('Old__r.Field'); expect(p.unsure).toBe(true);
    const ok = ALL.sftkMdEditField('GenAiPromptTemplate', `${inp}<content>{!$Input:X.Old__c}</content>`, 'Account', 'Old__c', 'New__c');
    expect(ok.xml).toContain('{!$Input:X.New__c}');
    const t = { TemplateType: 'text', Subject: '{!Account.Old__c}', Body: '{!Account.Old__r.Name}' };
    expect(ALL.sftkTplReplace(t, 'Old__c', 'New__c', 'Account').refused).toContain('Old__r.Field');
    expect(ALL.sftkTplRemove(t, 'Old__c', 'Account').refused).toContain('Old__r.Field');
    expect(ALL.sftkTplReplace({ ...t, Body: '{!Contact.Old__r.Name}' }, 'Old__c', 'New__c', 'Account').n).toBe(1);
  });
  it('a prompt that only reads through the lookup is listed', () => {
    const x = '<inputs><apiName>X</apiName><definition>SOBJECT://Account</definition><referenceName>Input:X</referenceName></inputs><content>{!$Input:X.Old__r.Name}</content>';
    expect(F.fcPromptNamesField(x, 'Account', 'Old__c')).toBe(true);
    expect(F.fcPromptNamesField(x.replace('//Account', '//Contact'), 'Account', 'Old__c')).toBe(false);
  });
});

describe('⇄ in code that names another object’s field', () => {
  const n = (src, path = 'a.cls') => ALL.sftkMdCodeReplace([{ path, source: src }], 'Region__c', 'Area__c', 'Account').other;
  it('counts it', () => {
    expect(n("import R from '@salesforce/schema/Contact.Region__c';", 'a.js')).toBe(1);
    expect(n("List<Contact> c = [SELECT Id, Region__c FROM Contact];")).toBe(1);
    expect(n("String q = 'SELECT Region__c FROM Contact WHERE Id = :x';")).toBe(1);
    expect(n('SObjectField f = Contact.Region__c;')).toBe(1);
    expect(n('SObjectField f = Other__c.Region__c;')).toBe(1);
  });
  it('and nothing else', () => {
    expect(n("acc.Region__c = 'x'; [SELECT Region__c FROM Account]; Account.Region__c")).toBe(0);
    expect(n("import R from '@salesforce/schema/Account.Region__c';", 'a.js')).toBe(0);
    expect(n('[SELECT Id, (SELECT Region__c FROM Contacts) FROM Account]')).toBe(0);
    expect(FC).toContain('if (r.other) {');
  });
});

describe('the scan legs', () => {
  it('a list view: bare and self-lookup columns are ours, a parent’s are not', () => {
    const self = new Set(['parent']);
    expect(F.fcListViewReads({ query: 'SELECT Name, Region__c FROM Account' }, 'Region__c', self)).toBe(true);
    expect(F.fcListViewReads({ query: 'SELECT Name, toLabel(Region__c) FROM Account' }, 'Region__c', self)).toBe(true);
    expect(F.fcListViewReads({ query: 'SELECT Parent.Region__c FROM Account' }, 'Region__c', self)).toBe(true);
    expect(F.fcListViewReads({ query: 'SELECT Account.Region__c FROM Contact', columns: [{ fieldNameOrPath: 'Account.Region__c' }] }, 'Region__c', new Set())).toBe(false);
    expect(F.fcListViewReads({ query: 'SELECT Account.Region__c FROM Contact' }, 'Region__c', null)).toBe(true);
  });
  it('an Apex string: a field after a line break is seen', () => {
    expect(F.fcApexStringNames("String q = 'SELECT\\nRegion__c FROM Account';", 'Account', 'Region__c')).toBe(true);
    expect(F.fcApexStringNames("String q = 'x\\'Region__c\\' Account';", 'Account', 'Region__c')).toBe(true);
  });
  it('two names of 18 letters that share 15 are two components; an id is still cut', () => {
    expect(F.fcDepKey('GenAiPromptTemplate', 'SummarizeAccountV1')).not.toBe(F.fcDepKey('GenAiPromptTemplate', 'SummarizeAccountV2'));
    expect(F.fcDepKey('ListView', '00B000000000001AAA')).toBe(F.fcDepKey('ListView', '00B000000000001'));
  });
  it('what could not be read is said, and a run is not wiped by a scan or an undo', () => {
    expect(FC).toContain("miss('service channels', e)");
    expect(FC).toContain('miss(`the custom setting ${st.Label');
    expect(FC).toContain('if (_walkRunning || _fixSwap !== null) return;');
    expect(FC).toContain('const flows = rows.filter(r => r.type ===');
    expect(FC).toContain('const err = new Error(`Not finished: ${String(wr.text');
    expect(FC).toContain("WHERE TargetSobjectType = '${obj}'");
    expect(FC).not.toContain('is not among them');
  });
});

describe('the full text scan', () => {
  const run = (o, f, files) => ALL.sftkSweepRun(new Map(files), ALL.sftkSweepForms(o, f));
  const types = r => r.hits.map(h => `${h.type}/${h.sev}`);
  it('a lookup named like its object: the object’s own uses are no hits', () => {
    const r = run('Contact', 'Project__c', [
      ['unpackaged/classes/A.cls', 'class A {\nContact c;\nProject__c p = new Project__c();\nList<Project__c> l = [SELECT Id FROM Project__c];\nMap<Id, Project__c> m;\nvoid go(Project__c x) {}\n}'],
      ['unpackaged/permissionsets/P.permissionset', '<PermissionSet>\n<object>Project__c</object>\n</PermissionSet>'],
      ['unpackaged/classes/B.cls', "class B {\nContact c;\nvoid go() { c.Project__c = null; }\nString q = 'SELECT Project__c FROM Contact';\n}"]]);
    expect(r.hits.map(h => h.path)).toEqual(['classes/B.cls', 'classes/B.cls']);
  });
  it('prompt templates and entitlement processes block; an inactive rule does not', () => {
    const r = run('Case', 'Tier__c', [
      ['unpackaged/genAiPromptTemplates/T.genAiPromptTemplate', '<GenAiPromptTemplate>\n<definition>SOBJECT://Case</definition>\n<content>{!$Input:C.Tier__c}</content>\n</GenAiPromptTemplate>'],
      ['unpackaged/genAiPromptTemplates/U.genAiPromptTemplate', '<GenAiPromptTemplate>\n<definition>SOBJECT://Contact</definition>\n<content>{!$Input:C.Tier__c}</content>\n</GenAiPromptTemplate>'],
      ['unpackaged/entitlementProcesses/E.entitlementProcess', '<EntitlementProcess>\n<SObjectType>Case</SObjectType>\n<exitCriteriaFormula>Tier__c = 1</exitCriteriaFormula>\n</EntitlementProcess>'],
      ['unpackaged/entitlementProcesses/W.entitlementProcess', '<EntitlementProcess>\n<SObjectType>WorkOrder</SObjectType>\n<exitCriteriaFormula>Tier__c = 1</exitCriteriaFormula>\n</EntitlementProcess>'],
      ['unpackaged/objects/Case.object', '<?xml version="1.0"?>\n<CustomObject>\n<validationRules>\n<fullName>Off</fullName>\n<active>false</active>\n<errorConditionFormula>Tier__c = 1</errorConditionFormula>\n</validationRules>\n</CustomObject>']]);
    expect(types(r)).toEqual(['GenAiPromptTemplate/blocker', 'SameNameOtherObject/mention', 'EntitlementProcess/blocker', 'SameNameOtherObject/mention', 'ValidationRuleInactive/mention']);
  });
  it('one scan row accounts for one rule, the picked object’s first', () => {
    const t = { ValidationRule: { items: [{ component: 'Contact.Status_Required' }, { component: 'Account.Status_Required' }] } };
    expect(ALL.sftkSweepCompare(t, [{ type: 'ValidationRule', name: 'Status_Required' }], 'Account')).toEqual({ known: 1, fresh: 1 });
    expect(t.ValidationRule.items.map(i => i.inScan)).toEqual([false, true]);
    expect(ALL.sftkSweepCompare(t, [{ type: 'ValidationRule', name: 'Status_Required' }, { type: 'ValidationRule', name: 'Status_Required' }], 'Account')).toEqual({ known: 2, fresh: 0 });
  });
  it('a class the scan listed as text is known, and text-only kinds join as that', () => {
    expect(ALL.sftkSweepCompare({ ApexClass: { items: [{ component: 'Q' }] } }, [{ type: 'ApexClassText', name: 'Q' }], 'Account').known).toBe(1);
    expect(ALL.sftkSweepJoinKind('LwcMarkup')).toBe('LwcText');
    expect(ALL.sftkSweepIdQuery('LwcText', 'card')).toContain('LightningComponentBundle');
  });
});
