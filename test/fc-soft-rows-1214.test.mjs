// 2026-12-14 — the owner's two decisions on Field Cleaner's regular scan, and the rule for managed packages:
//   1. custom labels JOIN the regular scan: a label whose text names the field is a 👀 row that never blocks;
//   2. what Salesforce clears itself is LISTED, saying so: each record type's own list of the picklist's values, and
//      the field's dependency on the field that controls it ("goes with the field - nothing to do"), counted apart;
//   3. a component that came with a managed package is still listed, with the package pill, counted with the
//      package's rows, with no fix button.
// NOT proven here: a live org (the Tooling query of ExternalString, a packaged label, a packaged record type).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('field-cleaner.js', ['fcLabelsNaming', 'fcLabelRowName', 'fcNsOfDevName', 'fcGoesKind', 'fcGoesCount', 'fcGoesBadge', 'fcGoesSentence',
  'fcListViewPkg', 'fcFieldNamespace', 'fcScopeLegs', 'fcScopeNorm', 'fcEstimateScanCalls', 'fcAbsentFeatureError', 'fcDepKey', 'fcReadError']);
const M = extractFunctions('sftk-mdapi.js', ['sftkRecordTypeValueLists', 'sftkControllingFieldOf', 'sftkDependentPicklists', 'sftkSearchLayoutHits', 'sftkMdExtractRecords',
  'sftkMdChildren', 'sftkMdChildText', 'sftkMdFindElement', 'sftkMdUnescape', '_sftkMdFieldIs']);
const S = extractFunctions('sftk-sweep.js', ['sftkSweepForms']);
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');

const LABELS = [
  { Id: '101000000000001AAA', Name: 'Region_Field', Value: 'Region__c', NamespacePrefix: null },
  { Id: '101000000000002AAA', Name: 'Region_Path', Value: 'SELECT Id, Account.Region__c FROM Contact', NamespacePrefix: null },
  { Id: '101000000000003AAA', Name: 'Other', Value: 'Sub_Region__c and Region__c_old and XRegion__c', NamespacePrefix: null },
  { Id: '101000000000004AAA', Name: 'Pkg_Field', Value: 'Read Account.Region__c first', NamespacePrefix: 'dlrs' },
  { Id: '101000000000005AAA', Name: 'Empty', Value: null, NamespacePrefix: null },
];

describe('1. custom labels whose text names the field', () => {
  it('the API name as a whole word is a hit; a longer name that only contains it is not', () => {
    const hits = F.fcLabelsNaming(LABELS, 'Account', 'Region__c');
    expect(hits.map(h => h.api)).toEqual(['Region_Field', 'Region_Path', 'dlrs__Pkg_Field']);
    expect(hits.map(h => h.id)).toEqual(['101000000000001AAA', '101000000000002AAA', '101000000000004AAA']);
  });
  it('Object.Field is told from a bare name, and the row says which', () => {
    const [bare, qual] = F.fcLabelsNaming(LABELS, 'Account', 'Region__c');
    expect(bare.qualified).toBe(false);
    expect(qual.qualified).toBe(true);
    expect(F.fcLabelRowName(qual, 'Account', 'Region__c')).toBe('Region_Path — its text names Account.Region__c');
    expect(F.fcLabelRowName(bare, 'Account', 'Region__c')).toContain('Region_Field — its text names Region__c with no object beside it');
    expect(F.fcLabelRowName(bare, 'Account', 'Region__c')).toContain('read the label');   // what to do
  });
  it('the match is the text scan’s own: its forms also find a lookup written Parent__r', () => {
    const rows = [{ Id: '101000000000009AAA', Name: 'Rel', Value: 'Contact.Parent__r.Name' }];
    expect(F.fcLabelsNaming(rows, 'Contact', 'Parent__c')).toEqual([]);
    expect(F.fcLabelsNaming(rows, 'Contact', 'Parent__c', S.sftkSweepForms('Contact', 'Parent__c', 'Lookup(Account)')).map(h => h.api)).toEqual(['Rel']);
    // review 2026-12-14: Contact.Parent__r names the object too, so the row does not say "no object beside it"
    expect(F.fcLabelsNaming(rows, 'Contact', 'Parent__c', S.sftkSweepForms('Contact', 'Parent__c', 'Lookup(Account)'))[0].qualified).toBe(true);
    expect(F.fcLabelsNaming([{ Id: '2', Name: 'Bare', Value: 'Parent__r.Name' }], 'Contact', 'Parent__c', S.sftkSweepForms('Contact', 'Parent__c', 'Lookup(Account)'))[0].qualified).toBe(false);
  });
  it('case does not matter, as in Salesforce; no field, no rows', () => {
    expect(F.fcLabelsNaming([{ Id: '1', Name: 'L', Value: 'account.region__C' }], 'Account', 'Region__c')[0].qualified).toBe(true);
    expect(F.fcLabelsNaming(LABELS, 'Account', '')).toEqual([]);
    expect(F.fcLabelsNaming(null, 'Account', 'Region__c')).toEqual([]);
  });
  it('MANAGED: a label of a package is listed, and its namespace makes it a package row', () => {
    const pk = F.fcLabelsNaming(LABELS, 'Account', 'Region__c').find(h => h.api === 'dlrs__Pkg_Field');
    expect(pk.ns).toBe('dlrs');
    expect(F.fcListViewPkg(pk.ns, '')).toBe('dlrs');      // an org with no namespace: the package's
    expect(F.fcListViewPkg(pk.ns, 'dlrs')).toBe('');      // the packaging org itself: its own label
    expect(F.fcListViewPkg(F.fcLabelsNaming(LABELS, 'Account', 'Region__c')[0].ns, '')).toBe('');
  });
});

const OBJ = `<fullName>Account</fullName>
<fields><fullName>Region__c</fullName><type>Picklist</type><valueSet><controllingField>Zone__c</controllingField><valueSetDefinition><value><fullName>North</fullName></value></valueSetDefinition></valueSet></fields>
<fields><fullName>Zone__c</fullName><type>Picklist</type><valueSet><valueSetDefinition><value><fullName>A</fullName></value></valueSetDefinition></valueSet></fields>
<fields><fullName>Pk__c</fullName><type>Picklist</type><valueSet><controllingField>dlrs__Ctl__c</controllingField></valueSet></fields>
<recordTypes><fullName>Retail</fullName><active>true</active><label>Retail</label>
  <picklistValues><picklist>Industry</picklist><values><fullName>Banking</fullName><default>false</default></values></picklistValues>
  <picklistValues><picklist>Region__c</picklist><values><fullName>North</fullName><default>false</default></values><values><fullName>South</fullName><default>true</default></values></picklistValues>
</recordTypes>
<recordTypes><fullName>dlrs__Partner</fullName><active>true</active><label>Partner</label>
  <picklistValues><picklist>region__c</picklist><values><fullName>North</fullName><default>false</default></values></picklistValues>
</recordTypes>
<recordTypes><fullName>Plain</fullName><active>true</active><label>Plain</label></recordTypes>`;

describe('2. what goes with the field, from the object’s own metadata', () => {
  it('each record type that keeps its own list of the picklist’s values, with how many', () => {
    expect(M.sftkRecordTypeValueLists(OBJ, 'Region__c')).toEqual([{ recordType: 'Retail', values: 2 }, { recordType: 'dlrs__Partner', values: 1 }]);
    expect(M.sftkRecordTypeValueLists(OBJ, 'REGION__C')).toHaveLength(2);
    expect(M.sftkRecordTypeValueLists(OBJ, 'Zone__c')).toEqual([]);
    expect(M.sftkRecordTypeValueLists('', 'Region__c')).toEqual([]);
    expect(M.sftkRecordTypeValueLists(OBJ, '')).toEqual([]);
  });
  it('the field that controls this picklist: its own, not a controlling field of another picklist', () => {
    expect(M.sftkControllingFieldOf(OBJ, 'Region__c')).toBe('Zone__c');
    expect(M.sftkControllingFieldOf(OBJ, 'Zone__c')).toBe('');
    expect(M.sftkControllingFieldOf(OBJ, 'Pk__c')).toBe('dlrs__Ctl__c');
    expect(M.sftkControllingFieldOf(OBJ, 'Missing__c')).toBe('');
  });
  it('MANAGED: a record type and a controlling field of a package carry their namespace', () => {
    expect(F.fcNsOfDevName('dlrs__Partner')).toBe('dlrs');
    expect(F.fcNsOfDevName('Retail')).toBe('');
    expect(F.fcNsOfDevName('Retail_East')).toBe('');
    expect(F.fcNsOfDevName('')).toBe('');
    expect(F.fcFieldNamespace('dlrs__Ctl__c')).toBe('dlrs');
    expect(F.fcFieldNamespace('Zone__c')).toBe('');
  });
});

describe('3. the counts: what goes with the field is kept apart from every row that needs a hand', () => {
  const groups = {
    RecordTypePicklist: [{ MetadataComponentId: 'rtv_Account_Retail' }, { MetadataComponentId: 'rtv_Account_dlrs__Partner', _pkg: 'dlrs' }],
    FieldDependency: [{ MetadataComponentId: 'fd_Account_Zone__c' }],
    CustomLabel: [{ MetadataComponentId: '101000000000001AAA' }],
    DependentPicklist: [{ MetadataComponentId: 'dp_Account_Sub__c' }],
    ValidationRule: [{ MetadataComponentId: '03d000000000001AAA' }],
  };
  it('only the two kinds Salesforce clears itself; a label and a blocker are not among them', () => {
    expect(['RecordTypePicklist', 'FieldDependency', 'CustomLabel', 'DependentPicklist', 'PathAssistant', 'ValidationRule'].filter(F.fcGoesKind)).toEqual(['RecordTypePicklist', 'FieldDependency']);
  });
  it('MANAGED: a package’s row is counted with the package’s rows, not here', () => {
    expect(F.fcGoesCount(groups)).toBe(2);
    expect(F.fcGoesCount({ RecordTypePicklist: [{ _pkg: 'dlrs' }] })).toBe(0);
    expect(F.fcGoesCount({})).toBe(0);
    expect(F.fcGoesCount(null)).toBe(0);
  });
  it('the badge and the sentence say that nothing is to be done', () => {
    expect(F.fcGoesBadge(0)).toBe('');
    expect(F.fcGoesBadge(1)).toBe('🍃 1 goes with the field');
    expect(F.fcGoesBadge(3)).toBe('🍃 3 go with the field');
    expect(F.fcGoesSentence(0)).toBe('');
    expect(F.fcGoesSentence(1)).toContain('1 more goes with the field: Salesforce removes it together with it, so there is nothing to do');
    expect(F.fcGoesSentence(2)).toContain('They are listed below so you know what disappears.');
  });
  it('the header takes them out of “by hand”, and the gate’s 👀 sentence leaves them to their own', () => {
    expect(FC).toContain('const manualCount = shownCount - autoCount - delCount - pkgCount - goesCount;');
    expect(FC).toContain("return c.sev === 'silent' && !c.fixable && !c.goes; })");
    expect(FC).toContain('${esc(fcGoesSentence(goesCount))}');
    expect(FC).toContain('🍃 goes with the field</span>');
  });
  it('each new kind says what it means and what to do, never blocks, and has no fix of its own', () => {
    for (const k of ['CustomLabel', 'RecordTypePicklist', 'FieldDependency']) {
      const at = FC.indexOf(`    ${k}:`), cfg = FC.slice(at, FC.indexOf('\n    ', FC.indexOf('note:', at)));
      expect(cfg, k).toMatch(/fixable: false, sev: 'silent', say: true/);
      expect(cfg, k).toMatch(/package/);   // what holds for a package's component
    }
    expect(FC).toMatch(/RecordTypePicklist: \{[^}]*goes: true[^}]*goes with the field - nothing to do/);
    expect(FC).toMatch(/FieldDependency: \{[^}]*goes: true[^}]*goes with the field - nothing to do/);
    expect(FC).toMatch(/CustomLabel:\s+\{[^}]*What to do: open the label in Setup → Custom Labels/);
    expect(FC).toContain('${cfg.say && cfg.note ? `<div class="fc-group-note">${esc(cfg.note)}</div>` : \'\'}');
    for (const p of ["CustomLabel: '/lightning/setup/ExternalStrings/home'", 'RecordTypePicklist: `/lightning/setup/ObjectManager/${obj}/RecordTypes/view`']) expect(FC).toContain(p);
  });
});

describe('3b. a kind that never blocks does not answer for a line of Salesforce’s refusal (review 2026-12-14)', () => {
  const A = extractFunctions('field-cleaner.js', ['fcAskKindListed']);
  const label = k => new RegExp(`\\n    ${k}:\\s+\\{[^\\n]*label: '([^']+)'`).exec(FC)[1];
  it('the new groups’ long labels would swallow a kind-only line, so the join leaves them out', () => {
    expect(A.fcAskKindListed('Custom Field', [label('CustomLabel')])).toBe(true);          // why the filter is needed
    expect(A.fcAskKindListed('Record Types', [label('RecordTypePicklist')])).toBe(true);
    expect(FC).toContain('const labels = [...new Set(scan.deps.map(d => TYPE_CFG[d.MetadataComponentType] || TYPE_CFG_DEFAULT).filter(c => !c.say).map(c => c.label))];');
    for (const k of ['CustomLabel', 'RecordTypePicklist', 'FieldDependency']) expect(FC).toMatch(new RegExp(`\\n    ${k}:\\s+\\{[^\\n]*say: true`));
  });
});

describe('4. the legs', () => {
  it('custom labels are read by the scans that list mentions, for one call', () => {
    expect(F.fcScopeLegs('both', 'Account').customLabels).toBe(true);
    expect(F.fcScopeLegs('mentions', 'Account').customLabels).toBe(true);
    expect(F.fcScopeLegs('blockers', 'Account').customLabels).toBe(false);
    expect(FC).toContain("['customLabels', 'custom labels', 1]");
    expect(FC).toContain('L.entitlements, L.customSettings, L.customLabels].filter(Boolean).length');
  });

  // the scan's own function, run against a made-up org (the way test/regress-1115-field-cleaner runs it)
  const at = FC.indexOf('\n  async function scanSupplemental(');
  const body = FC.slice(at + 1, FC.indexOf('\n  }\n', at + 1) + 4);
  const names = ['bg', 'fcAbsentFeatureError', 'fcDepKey', 'fcReadError', 'fcLabelsNaming', 'fcLabelRowName', 'fcListViewPkg', 'fcNsOfDevName', 'fcFieldNamespace',
    'sftkRecordTypeValueLists', 'sftkControllingFieldOf', 'sftkDependentPicklists', 'sftkSearchLayoutHits', 'sftkMdExtractRecords', 'sftkMdChildText', 'sftkSweepForms'];
  const run = (bg, legs) => new Function(...names, `
    const _orgUrl = 'u', _sid = 's', _selObj = { api: 'Account' }, _selField = { api: 'Region__c', type: 'Picklist' };
    let _scanProg = null;
    const _scanMsg = () => {}, _scanProgFound = () => {}, _fieldTokenRe = () => /Region__c/i;
    ${body}
    return scanSupplemental;`)(bg, F.fcAbsentFeatureError, F.fcDepKey, F.fcReadError, F.fcLabelsNaming, F.fcLabelRowName, F.fcListViewPkg, F.fcNsOfDevName, F.fcFieldNamespace,
    M.sftkRecordTypeValueLists, M.sftkControllingFieldOf, M.sftkDependentPicklists, M.sftkSearchLayoutHits, M.sftkMdExtractRecords, M.sftkMdChildText, S.sftkSweepForms)([], '00N000000000001AAA', legs);
  const org = (over = {}) => {
    const asked = [];
    const bg = async m => {
      asked.push(m.query || `${m.type}:${m.mdType}`);
      if (m.type === 'SF_MD_READ') return over.md || { text: `<result><records>${OBJ}</records></result>` };
      if (/FROM ExternalString/.test(m.query || '')) return over.labels || { records: LABELS };
      if (/FROM Organization/.test(m.query || '')) return over.org || { records: [{ NamespacePrefix: null }] };
      return { records: [] };
    };
    return { bg, asked };
  };

  it('a label that names the field is a row; MANAGED: the package’s label carries the package mark and is still listed', async () => {
    const o = org();
    const hits = await run(o.bg, { customLabels: true });
    expect(hits.map(h => h.MetadataComponentType)).toEqual(['CustomLabel', 'CustomLabel', 'CustomLabel']);
    expect(hits[1].MetadataComponentName).toBe('Region_Path — its text names Account.Region__c');
    expect(hits[0]._pkg).toBeUndefined();
    expect(hits[2]).toMatchObject({ MetadataComponentId: '101000000000004AAA', _pkg: 'dlrs', _tag: 'package dlrs' });
    expect(hits.unread).toEqual([]);
    expect(o.asked.filter(q => /ExternalString/.test(q))).toEqual(['SELECT Id, Name, MasterLabel, Value, NamespacePrefix FROM ExternalString']);
    expect(o.asked.filter(q => /Organization/.test(q))).toHaveLength(1);   // asked once, and only because a row carries a namespace
  });
  it('no namespaced label, no question about the org’s namespace', async () => {
    const o = org({ labels: { records: LABELS.slice(0, 2) } });
    await run(o.bg, { customLabels: true });
    expect(o.asked.filter(q => /Organization/.test(q))).toEqual([]);
  });
  it('in the packaging org itself the label is the org’s own: no mark', async () => {
    const hits = await run(org({ org: { records: [{ NamespacePrefix: 'dlrs' }] } }).bg, { customLabels: true });
    expect(hits.find(h => h.MetadataComponentId === '101000000000004AAA')._pkg).toBeUndefined();
  });
  it('a label read that fails is said as not read, never shown as no label', async () => {
    const hits = await run(org({ labels: { error: 'HTTP 500: boom' } }).bg, { customLabels: true });
    expect(hits).toHaveLength(0);
    expect(hits.unread).toEqual([{ leg: 'custom labels (they never block the delete)', why: 'HTTP 500: boom' }]);
    const cut = await run(org({ labels: { records: [], incomplete: { got: 2000, expected: 4100 } } }).bg, { customLabels: true });
    expect(cut.unread[0].why).toContain('incomplete (2000 of 4100)');
  });
  it('the record types’ value lists and the dependency are rows of the object’s one read; MANAGED: the package’s record type is marked', async () => {
    const o = org();
    const hits = await run(o.bg, { searchLayouts: true });
    const by = Object.fromEntries(hits.map(h => [h.MetadataComponentId, h]));
    expect(Object.keys(by)).toEqual(['rtv_Account_Retail', 'rtv_Account_dlrs__Partner', 'fd_Account_Zone__c']);
    expect(by.rtv_Account_Retail.MetadataComponentName).toBe('Retail — its list of this picklist’s values (2 values): goes with the field - nothing to do');
    expect(by.rtv_Account_Retail._pkg).toBeUndefined();
    expect(by.rtv_Account_dlrs__Partner).toMatchObject({ MetadataComponentType: 'RecordTypePicklist', _pkg: 'dlrs', _tag: 'package dlrs' });
    expect(by.rtv_Account_dlrs__Partner.MetadataComponentName).toContain('(1 value): goes with the field - nothing to do');
    expect(by.fd_Account_Zone__c).toMatchObject({ MetadataComponentType: 'FieldDependency' });
    expect(by.fd_Account_Zone__c.MetadataComponentName).toContain('Zone__c controls which values this field offers: the dependency goes with the field - nothing to do');
    expect(o.asked.filter(q => /SF_MD_READ/.test(q))).toEqual(['SF_MD_READ:CustomObject']);   // no read of their own
    expect(hits.unread).toEqual([]);
  });
  it('the object’s metadata not read is said as not read, with the record-type values by name', async () => {
    const hits = await run(org({ md: { error: 'The request timed out' } }).bg, { searchLayouts: true });
    expect(hits).toHaveLength(0);
    expect(hits.unread).toEqual([{ leg: 'search layouts, dependent picklists and record-type values', why: 'The request timed out' }]);
  });
  it('the unread note above the list tells what to do', () => {
    expect(FC).toContain('could not be read in this scan</strong>');
    expect(FC).toMatch(/Press 🔍 Re-scan\. Delete Field stays locked until they are read/);
  });
});
