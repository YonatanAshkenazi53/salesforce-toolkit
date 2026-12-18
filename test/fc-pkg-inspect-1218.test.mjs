// Owner 2026-12-18 (screenshot): the inspect button on the packaged list view "All" answered "not found in the org".
// The view was read without its namespace. And: a package component that cannot be read loses its button quietly.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('field-cleaner.js', ['sftkFcNsFullName', 'sftkFcInspectFail']);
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
  it('a package component that cannot be read: the button goes, one line says where to look', () => {
    const f = F.sftkFcInspectFail('animalshelters');
    expect(f.hideBtn).toBe(true);
    expect(f.note).toContain('Open it with ↗ Setup');
    expect(F.sftkFcInspectFail('')).toEqual({ hideBtn: false, note: '' });
    expect(src).toContain('inspBtn.hidden = true;');
  });
});
