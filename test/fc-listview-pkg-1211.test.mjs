// 2026-12-11 — rows that came with an installed package are marked since 2026-12-09 (test/fc-package-rows-1209), but
// "Not marked: list views and search layouts (their kind does not answer the state)". A list view has no Tooling row
// and no ManageableState; its ListView record does hold the view's own NamespacePrefix, so the scan reads that.
// Search layouts stay unmarked on purpose: they have no namespace of their own, and a packaged object's search
// layouts are the org's to change. NOT proven here: a live org with a packaged list view.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const { fcListViewPkg } = extractFunctions('field-cleaner.js', ['fcListViewPkg']);
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');

describe('which list view came with a package', () => {
  it('a view with a namespace that is not the org’s own', () => {
    expect(fcListViewPkg('dlrs', '')).toBe('dlrs');
    expect(fcListViewPkg('dlrs', null)).toBe('dlrs');
    expect(fcListViewPkg('animalshelters', 'myns')).toBe('animalshelters');
  });
  it('the org’s own views: no namespace, or the org’s own namespace (a packaging org)', () => {
    expect(fcListViewPkg(null, '')).toBe('');
    expect(fcListViewPkg('', 'myns')).toBe('');
    expect(fcListViewPkg(undefined, undefined)).toBe('');
    expect(fcListViewPkg('myns', 'myns')).toBe('');
    expect(fcListViewPkg('MyNs', 'myns')).toBe('');
  });
});

describe('the scan asks for it, cheaply', () => {
  const at = FC.indexOf('// …and the LIST VIEWS (2026-12-11)');
  const block = FC.slice(at, FC.indexOf('// A scoping rule and a restriction rule are one kind', at));
  it('the block exists, after the kinds that answer ManageableState', () => {
    expect(at).toBeGreaterThan(FC.indexOf('SELECT Id, NamespacePrefix, ManageableState FROM ${type} WHERE Id IN'));
    expect(block.length).toBeGreaterThan(200);
  });
  it('only the list views the scan found (the index’s and the scan’s own), by record Id, 100 a query', () => {
    expect(block).toContain("[...(existingDeps || []), ...hits].filter(d => d && !d._pkg && d.MetadataComponentType === 'ListView' && /^00B[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(String(d.MetadataComponentId || '')))");
    expect(block).toContain('for (let i = 0; i < lvs.length; i += 100) {');
    expect(block).toContain('SELECT Id, NamespacePrefix FROM ListView WHERE Id IN (');
  });
  it('the org’s own namespace is read only when a view carries one', () => {
    expect(block).toMatch(/if \(pref\.size\) \{\s*const o = await sfQ\('SELECT NamespacePrefix FROM Organization LIMIT 1', false\);/);
  });
  it('a marked view gets the same mark as every package row: the pill, and no fix button', () => {
    expect(block).toContain('const ns = fcListViewPkg(pref.get(id15(d.MetadataComponentId)), own);');
    expect(block).toContain('if (ns) { d._pkg = ns; d._tag = `package ${ns}`; }');
    expect(FC).toContain('if (dep._pkg) fixable = false;');
    expect(FC).toContain("const canDel = !dep._pkg && !fixable &&");
  });
  it('a read that fails leaves the views unmarked with their buttons, and the scan goes on', () => {
    expect(block).toMatch(/\} catch \(_\) \{\/\* non-fatal: the views stay unmarked and keep their buttons/);
  });
  it('the scan sliced out alone (as other tests do) runs without the helper', () => {
    expect(block).toContain("const lvs = typeof fcListViewPkg !== 'function' ? [] : ");
  });
});

describe('search layouts are not marked', () => {
  it('their rows are built from the object’s own metadata and carry no package mark', () => {
    expect(FC).toContain("add('SearchLayout', `sl_${obj}_${h.tag}`, h.label);");
    expect(FC).toContain('Search layouts are not marked: they have no namespace of their');
  });
});
