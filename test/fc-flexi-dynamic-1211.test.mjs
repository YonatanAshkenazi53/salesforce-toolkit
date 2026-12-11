// 2026-12-11 — backlog "Research 2026-11-10, NOT verified … leads only": Dynamic Related List / Related List -
// Single filters and dynamic-action visibility on Lightning pages. No new leg was needed: the Lightning-page leg
// (scanFlexiPages) reads EVERY page of the org and lists one that names the field anywhere but in free text. These
// fixtures pin that for the two leads. The shapes are the Tooling API's JSON of the Metadata API's FlexiPage
// (ComponentInstanceProperty: name, value, valueList; ComponentInstancePropertyListItem: value, visibilityRule;
// UiFormulaRule: booleanFilter, criteria[leftValue, operator, rightValue]). Built by hand from that reference —
// not read from an org.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const FC = read('field-cleaner.js'), MD = read('sftk-mdapi.js');
const nested = name => {
  const at = FC.indexOf(`\n  function ${name}(`);
  if (at < 0) throw new Error(`not found in field-cleaner.js: ${name}`);
  return FC.slice(at + 1, FC.indexOf('\n  }\n', at + 1) + 4);
};
const top = name => {
  const at = MD.indexOf(`\nfunction ${name}(`);
  if (at < 0) throw new Error(`not found in sftk-mdapi.js: ${name}`);
  return MD.slice(at + 1, MD.indexOf('\n}', at + 1) + 2);
};
const F = new Function(`${['sftkMdIsOwnObj', 'sftkMdFamObj'].map(top).join('\n')}
${['_flexiOnlyOtherPagesRecord', '_flexiNamesBeyondText', 'flexiPageReferencesField'].map(nested).join('\n')}
return { only: _flexiOnlyOtherPagesRecord, names: flexiPageReferencesField, beyond: _flexiNamesBeyondText };`)();
// the test the scan applies to each page it reads (scanFlexiPages)
const listed = (md, obj, field) => F.names(md, obj, field) && F.beyond(md, obj, field) && !F.only(md, obj, field, '');
const page = (sobjectType, ...components) => ({ sobjectType, masterLabel: 'A record page', type: 'RecordPage',
  flexiPageRegions: [{ name: 'main', type: 'Region', itemInstances: components.map(c => ({ componentInstance: c })) }] });

// an Account record page with a Dynamic Related List of its contacts: the columns and the filter name Contact's field
const dynamicRelatedList = (filterField, columns) => ({
  componentName: 'lst:dynamicRelatedList', identifier: 'lst_dynamicRelatedList',
  componentInstanceProperties: [
    { name: 'parentFieldApiName', value: 'Account.Id' },
    { name: 'relatedListApiName', value: 'Contacts' },
    { name: 'relatedListLabel', value: 'Contacts' },
    { name: 'relatedListFieldAliases', valueList: { valueListItems: columns.map(value => ({ value })) } },
    { name: 'filters', value: JSON.stringify([{ field: filterField, operator: 'equals', value: 'East' }]) },
    { name: 'sortFieldAlias', value: 'NAME' },
  ],
});
// the Highlights Panel with Dynamic Actions: an action that shows only when the field holds a value
const dynamicActions = leftValue => ({
  componentName: 'force:highlightsPanel', identifier: 'force_highlightsPanel',
  componentInstanceProperties: [
    { name: 'enableActionsConfiguration', value: 'true' },
    { name: 'actionNames', valueList: { valueListItems: [
      { value: 'Edit' },
      { value: 'Account.Escalate', visibilityRule: { criteria: [{ leftValue, operator: 'EQUAL', rightValue: 'East' }] } },
    ] } },
  ],
});

describe('a Dynamic Related List on a parent’s Lightning page', () => {
  it('a column of the child’s field lists the page', () => {
    expect(listed(page('Account', dynamicRelatedList('Level__c', ['NAME', 'Region__c'])), 'Contact', 'Region__c')).toBe(true);
  });
  it('a filter on the child’s field lists the page', () => {
    expect(listed(page('Account', dynamicRelatedList('Region__c', ['NAME', 'EMAIL'])), 'Contact', 'Region__c')).toBe(true);
  });
  it('a list that names neither does not', () => {
    expect(listed(page('Account', dynamicRelatedList('Level__c', ['NAME', 'EMAIL'])), 'Contact', 'Region__c')).toBe(false);
    // a longer name that only holds the field’s is another field
    expect(listed(page('Account', dynamicRelatedList('My_Region__c', ['NAME', 'Region__c_Old__c'])), 'Contact', 'Region__c')).toBe(false);
  });
  it('the list’s own label is free text: a label that says the field’s name alone does not list the page', () => {
    const c = dynamicRelatedList('Level__c', ['NAME']);
    c.componentInstanceProperties.find(p => p.name === 'relatedListLabel').value = 'Contacts by Region__c';
    expect(listed(page('Account', c), 'Contact', 'Region__c')).toBe(false);
  });
});

describe('the visibility of a dynamic action', () => {
  it('a rule on the page’s own record lists the page', () => {
    expect(listed(page('Account', dynamicActions('{!Record.Region__c}')), 'Account', 'Region__c')).toBe(true);
  });
  it('a rule that reaches the field through a lookup lists the page for the parent’s field', () => {
    expect(listed(page('Contact', dynamicActions('{!Record.Account.Region__c}')), 'Account', 'Region__c')).toBe(true);
  });
  it('a rule on another field does not', () => {
    expect(listed(page('Account', dynamicActions('{!Record.Level__c}')), 'Account', 'Region__c')).toBe(false);
  });
});

describe('the leg that applies it', () => {
  it('every Lightning page of the org is read, in every scope, and counted in the cost line', () => {
    expect(FC).toContain("query: 'SELECT Id, DeveloperName, MasterLabel FROM FlexiPage'");
    expect(FC).toContain('    flexiPages: true,');
    expect(FC).toContain("L.flexiPages     && { count: known(c.flexiPages),     what: 'Lightning page in the org' },");
  });
});
