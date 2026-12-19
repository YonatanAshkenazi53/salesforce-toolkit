// Owner 2026-12-09, after "Remove - flow keeps running" on an installed flow was refused by Salesforce ("Cannot modify
// managed object ... state=MANAGED_INSTALLED"): "suggesting to remove managed flows is not working. and i think it will
// never work. we need to tell which of the components are managed. if they are we can't do anything on them".
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('field-cleaner.js', ['fcPkgOfState']);
const src = readFileSync('field-cleaner.js', 'utf8');

describe('which rows of a scan came with a package', () => {
  it('installed states are a package; the org own states are not', () => {
    expect(F.fcPkgOfState('installed', 'animalshelters')).toBe('animalshelters');
    expect(F.fcPkgOfState('installedEditable', 'dlrs')).toBe('dlrs');
    expect(F.fcPkgOfState('unmanaged', null)).toBe('');
    expect(F.fcPkgOfState('released', 'myns')).toBe('');   // a packaging org's own component carries its namespace
    expect(F.fcPkgOfState(undefined, 'x')).toBe('');
    expect(F.fcPkgOfState('installed', '')).toBe('installed');
  });
  it('the flow versions are read with their state, and a card of a package flow has no fix button', () => {
    expect(src).toContain('ProcessType, ManageableState, Definition.NamespacePrefix FROM Flow WHERE Id IN');
    expect(src).toContain("if (card && card.pkg) return '';");
    expect(src).toContain("${c.pkg ? '' : `<span class=\"${c.pb ? 'fc-del-pair' : 'fc-fix-pair'}\"");
    expect(src).toContain('${c.pkg ? _pkgPillHtml(c.pkg) : \'\'}');
  });
  it('every other kind is asked for its state, because the index names no namespace', () => {
    expect(src).toContain("SELECT Id, NamespacePrefix, ManageableState FROM ${type === 'LayoutRelatedList' ? 'Layout' : type} WHERE Id IN");
    expect(src).toContain("if (ns) { d._pkg = ns; d._tag = `package ${ns}`; }");
    for (const k of ['FlexiPage', 'Layout', 'ValidationRule', 'ApexClass', 'ApexTrigger']) expect(src).toContain(`'${k}'`);
  });
  it('package rows are counted apart, kept out of the bulk button, and the list says once what can be done', () => {
    expect(src).toContain('- flowExtra - pbCards - pkgCards;');
    expect(src).toContain('const manualCount = shownCount - autoCount - delCount - pkgCount - goesCount;');   // 2026-12-14: what goes with the field has its own count
    expect(src).toContain('_flowCards.filter(c => !c.pb && !c.pkg).length : items.filter(d => !d._pkg).length');
    expect(src).toContain('from a package</span>');
    expect(src).toContain('cannot be changed or deleted from this org');
    expect(src).toContain('What you can do: fix the rows this org built');
  });
});
