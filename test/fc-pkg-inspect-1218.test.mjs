// Owner 2026-12-18 (screenshot): the inspect button on the packaged list view "All" answered "not found in the org".
// The view was read without its namespace. And: a package component that cannot be read loses its button quietly.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('field-cleaner.js', ['sftkFcNsFullName', 'sftkFcInspectFail', 'fcPkgOfFullName', 'fcListViewPkg']);
const src = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');

describe('inspecting a package component in Field Cleaner', () => {
  it('a packaged list view is named with its namespace', () => {
    expect(F.sftkFcNsFullName('animalshelters__Animal__c', 'All', 'animalshelters')).toBe('animalshelters__Animal__c.animalshelters__All');
    expect(F.sftkFcNsFullName('animalshelters__Animal__c', 'SFTK_Named_Animals', null)).toBe('animalshelters__Animal__c.SFTK_Named_Animals');
    expect(F.sftkFcNsFullName('Account', 'ns__Mine', 'ns')).toBe('Account.ns__Mine');
  });
  it('the read asks for the namespace', () => {
    expect(src).toContain('SELECT DeveloperName, SobjectType, NamespacePrefix FROM ${type} WHERE Id =');
    expect(src).toContain('sftkFcNsFullName(r.SobjectType, r.DeveloperName, r.NamespacePrefix)');
  });
  it('the scans of compact layouts and duplicate rules, the lookup field name and a Tooling child use it too (hunt 2026-12-18)', () => {
    expect(src).toContain("map(r => sftkFcNsFullName(obj, r.DeveloperName, r.NamespacePrefix));");
    expect(src).toContain("mdRead('DuplicateRule', rows.map(r => sftkFcNsFullName(obj, r.DeveloperName, r.NamespacePrefix)))");
    expect(src).toContain("sftkFcNsFullName(f.EntityDefinition?.QualifiedApiName || '?', f.DeveloperName, f.NamespacePrefix) + '__c'");
    expect(src).toContain("sftkFcNsFullName(ent, g.DeveloperName, g.NamespacePrefix)");
  });
  it('a row added by name is a package row when its name carries a namespace', () => {
    expect(F.fcPkgOfFullName('animalshelters__Animal__c.animalshelters__Default_Animal_View', '')).toBe('animalshelters');
    expect(F.fcPkgOfFullName('animalshelters__Animal__c.SFTK_Name_Not_Test', '')).toBe('');
    expect(F.fcPkgOfFullName('Account.Region__c', '')).toBe('');
    expect(F.fcPkgOfFullName('Account.ns__Region__c', '')).toBe('ns');
    expect(F.fcPkgOfFullName('ns__Thing', 'ns')).toBe('');          // a packaging org's own component
    expect(F.fcPkgOfFullName('My_Process', '')).toBe('');
    expect(F.fcPkgOfFullName('', '')).toBe('');
    // only for kinds named Object.Member; a search layout's row is never a package's
    expect(src).toContain("const FC_PKG_BY_NAME = new Set(['CompactLayout', 'ValidationRule', 'ValidationRuleInactive', 'ApprovalProcess', 'DuplicateRule']);");
    expect(src).toContain("FC_PKG_BY_NAME.has(d.MetadataComponentType) && String(d._fullName || d.MetadataComponentId || '').includes('.')");
  });
  it('a package component that cannot be read: the button goes, one line says where to look', () => {
    const f = F.sftkFcInspectFail('animalshelters');
    expect(f.hideBtn).toBe(true);
    expect(f.note).toContain('Open it with ↗ Setup');
    expect(F.sftkFcInspectFail('')).toEqual({ hideBtn: false, note: '' });
    expect(src).toContain('inspBtn.hidden = true;');
  });
});
