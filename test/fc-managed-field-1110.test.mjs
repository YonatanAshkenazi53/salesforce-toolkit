// A packaged field is never called "safe to delete" (user 2026-11-10: "ברחו לנו מלא מטאדאטה חבילתי … לוודא שגם
// האובייקטים החבילתיים נסרקים"). Live on npc: dlrs__LookupChild__c.dlrs__LookupParent__c read "No dependencies
// found — This field can be safely deleted" with a Delete button.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('field-cleaner.js', ['fcFieldNamespace', 'fcLayoutFieldNames']);
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');

describe('fcFieldNamespace', () => {
  it('reads the namespace of a packaged field', () => {
    expect(F.fcFieldNamespace('dlrs__Color__c')).toBe('dlrs');
    expect(F.fcFieldNamespace('npsp__Primary_Contact__c')).toBe('npsp');
    expect(F.fcFieldNamespace('Novidea_HPC__Policy_Number__c')).toBe('Novidea_HPC');
  });
  it('an org-built field has none — on a packaged object too', () => {
    expect(F.fcFieldNamespace('SFTK_Pkg_Tag__c')).toBe('');
    expect(F.fcFieldNamespace('My_Field__c')).toBe('');
    expect(F.fcFieldNamespace('Name')).toBe('');
    expect(F.fcFieldNamespace('')).toBe('');
  });
});

describe('a packaged field in the results', () => {
  it('the clean state says what was not read and offers no delete', () => {
    expect(FC).toContain('Nothing this org can read uses the field');
    expect(FC).toContain('this is not “unused”');
    const i = FC.indexOf('const pkgNs = fcFieldNamespace(_selField && _selField.api);');
    const part = FC.slice(i, FC.indexOf('fcDataVerdict', i));
    expect(part).toMatch(/pkgNs \? `[\s\S]*: `[\s\S]*id="fcDelFreeBtn"/);
  });
  it('the delete button stays locked with the reason', () => {
    expect(FC).toContain('a packaged field cannot be deleted here. Listed above: what this org built on it, and the package’s own validation rules and page layouts');
  });
});

describe('a child component of a custom object is read by the object’s API name', () => {
  it('the Tooling record names a custom object by ID (01I…): the name is resolved before the full name is built', () => {
    expect(FC).toContain("if (!g.FullName && /^01I[A-Za-z0-9]{12,15}$/.test(String(ent))) {");
    expect(FC).toContain('SELECT QualifiedApiName FROM EntityDefinition WHERE DurableId = ');
    const i = FC.indexOf('if (!g.FullName && /^01I');
    expect(FC.indexOf('const fn = g.FullName ||', i)).toBeGreaterThan(i);
  });
});

// 2026-11-30 (owner: "i just want to see a field that use package metadata"): live on npc the package rule dlrs
// Not_42 and the package layout "Lookup Parent Layout" both name dlrs__Total__c, and the scan listed nothing.
describe('what a package put on the object and the org can read', () => {
  it('fcLayoutFieldNames reads the items of the sections and the mini layout', () => {
    const m = { layoutSections: [{ layoutColumns: [{ layoutItems: [{ field: 'Name' }, { field: 'dlrs__Total__c' }, { emptySpace: true }] }, { layoutItems: null }] }, null],
      miniLayout: { fields: ['dlrs__Colours__c'] } };
    expect(F.fcLayoutFieldNames(m)).toEqual(['name', 'dlrs__total__c', 'dlrs__colours__c']);
    expect(F.fcLayoutFieldNames(null)).toEqual([]);
    expect(F.fcLayoutFieldNames({})).toEqual([]);
  });
  it('the scan reads the package’s validation rules and layouts of the object and marks the rows', () => {
    expect(FC).toContain("FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = '${obj}' AND NamespacePrefix != null");
    expect(FC).toContain("FROM Layout WHERE EntityDefinition.QualifiedApiName = '${obj}' AND NamespacePrefix != null");
    expect(FC).toContain('{ _tag: `package ${ns}`, _pkg: ns }');
  });
  it('a package’s row has no fix and no delete button', () => {
    expect(FC).toContain('if (dep._pkg) fixable = false;');
    expect(FC).toContain('const canDel = !dep._pkg && !fixable');
  });
  it('the notes name what is hidden and what to do about it', () => {
    expect(FC).toContain('Its Apex and flows are hidden by Salesforce and were not scanned');
    expect(FC).toContain('ask the package’s vendor what its code does with the field');
  });
});

// 2026-12-01 (owner, on ✎ Edit XML in the panel of the package rule Not_42: "because its a package validation rule,
// all we can do it turn it on and off, no?")
describe('the inspector of a package row is read-only', () => {
  it('no Edit XML, no Remove preview, and the panel says what can be done', () => {
    expect(FC).toContain('function _pkgOfRow(componentId)');
    expect(FC).toContain('const fixable = cfg.fixable && !pkgRow;');
    expect(FC).toContain('Salesforce lets an org switch a package’s validation rule on or off and change nothing else in it');
    expect(FC).toContain('To take the field off a package layout, edit the layout in Setup');
  });
});
