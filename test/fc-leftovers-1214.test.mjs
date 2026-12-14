// Field Cleaner, the leftovers of a refused delete (owner 2026-11-11: sending people to Setup is a problem, the
// removal has to happen in the tool). What Salesforce names and the scan did not find used to be a row "Named by
// Salesforce … Clear it in Setup". Now the kind in Salesforce's words is matched to the org's metadata types
// (describeMetadata), the members of those types are listed and read, and each one that writes the field's name is a
// row with 🔍, ✎ Edit XML and 🗑 Delete through the delete engine, its spec built from describe.
// Owner 2026-12-14: a component that came with a managed package is still LISTED, with the package pill, counted
// apart, without buttons, and with a line saying what can be done instead.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('field-cleaner.js', ['fcAskKindPhrase', 'fcAskWords', 'fcAskTypesFor', 'fcAskDescribe', 'fcAskMentions', 'fcAskHow', 'fcAskRowId', 'fcAskRows', 'fcPkgOfState', 'fcAskVerdict', 'fcAskOrder', 'fcAskNamed', 'fcAskKindListed']);
const SW = extractFunctions('sftk-sweep.js', ['sftkSweepJoinKind']);
const M = extractFunctions('sftk-mdapi.js', ['sftkMdDeleteSpec', 'sftkMdDescribedSpec', 'sftkMdDescribedRegister', 'sftkMdPackageFiles', 'sftkMdDestructiveFiles', 'sftkMdEditFiles',
  '_sftkMdDeleteTable', '_sftkPkgXml', 'sftkMdEscape', 'sftkMdRecordFileXml', 'sftkMdFindElement', 'sftkMdJsonKindEditSpec']);
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

// describeMetadata, as the Metadata API answers (the shape of a real answer, a handful of its types)
const mo = (xmlName, directoryName, suffix, o = {}) => `<metadataObjects>${(o.children || []).map(c => `<childXmlNames>${c}</childXmlNames>`).join('')}`
  + `<directoryName>${directoryName}</directoryName><inFolder>${!!o.inFolder}</inFolder><metaFile>${!!o.metaFile}</metaFile><suffix>${suffix}</suffix><xmlName>${xmlName}</xmlName></metadataObjects>`;
const DESCRIBE = `<soapenv:Envelope><soapenv:Body><describeMetadataResponse><result>`
  + mo('EntitlementProcess', 'entitlementProcesses', 'entitlementProcess')
  + mo('EntitlementTemplate', 'entitlementTemplates', 'entitlementTemplate')
  + mo('MilestoneType', 'milestoneTypes', 'milestoneType')
  + mo('GenAiPromptTemplate', 'genAiPromptTemplates', 'genAiPromptTemplate')
  + mo('GenAiPromptTemplateActv', 'genAiPromptTemplateActivations', 'genAiPromptTemplateActv')
  + mo('ServiceChannel', 'serviceChannels', 'serviceChannel')
  + mo('DuplicateRule', 'duplicateRules', 'duplicateRule')
  + mo('RestrictionRule', 'restrictionRules', 'rule')
  + mo('Territory2Rule', 'territory2Models', 'territory2Rule')
  + mo('Workflow', 'workflows', 'workflow', { children: ['WorkflowFieldUpdate', 'WorkflowRule', 'WorkflowOutboundMessage', 'WorkflowAlert'] })
  + mo('SharingRules', 'sharingRules', 'sharingRules', { children: ['SharingCriteriaRule', 'SharingOwnerRule'] })
  + mo('Report', 'reports', 'report', { inFolder: true })
  + mo('StaticResource', 'staticresources', 'resource', { metaFile: true })
  + mo('Profile', 'profiles', 'profile')
  + `<organizationNamespace></organizationNamespace></result></describeMetadataResponse></soapenv:Body></soapenv:Envelope>`;
const TYPES = F.fcAskDescribe(DESCRIBE);
const top = name => F.fcAskTypesFor(name, TYPES).map(t => t.name);

// Salesforce's refusal sentences, as the repo holds them (test/fc-ask-salesforce-1110, field-cleaner.js, BACKLOG)
const REF = 'This custom field is referenced elsewhere in salesforce.com. : ';
const DUPE = 'This field is used by the following duplicate rules: SFTK Live DR. Before you can delete the field, remove it from the duplicate rules.';
const CHANNEL = 'This custom field is used by the service channel: SFTK_Gap_Channel…';

describe('the kind in a line of Salesforce\'s refusal', () => {
  it('a kind alone, a kind with a name, and the sentences of another shape', () => {
    expect(F.fcAskKindPhrase('Entitlement Processes')).toEqual({ kind: 'Entitlement Processes', name: '' });
    expect(F.fcAskKindPhrase('Generative AI Prompt Template Version')).toEqual({ kind: 'Generative AI Prompt Template Version', name: '' });
    expect(F.fcAskKindPhrase('Apex Class - SFTK_Live_Cls')).toEqual({ kind: 'Apex Class', name: 'SFTK_Live_Cls' });
    expect(F.fcAskKindPhrase('Aura Component Bundle "c:sftkLiveAura" - COMPONENT - sftkLiveAura')).toEqual({ kind: 'Aura Component Bundle', name: 'c:sftkLiveAura' });
    expect(F.fcAskKindPhrase(DUPE)).toEqual({ kind: 'duplicate rules', name: 'SFTK Live DR' });
    expect(F.fcAskKindPhrase(CHANNEL)).toEqual({ kind: 'service channel', name: 'SFTK_Gap_Channel' });
    expect(F.fcAskKindPhrase('This custom field is used in at least one Restriction Rule.').kind).toBe('Restriction Rule');
  });
  it('the lines are the ones fcAskVerdict cuts out of a real answer', () => {
    const v = F.fcAskVerdict({ success: false, failures: [{ problem: REF + 'Entitlement Processes.' }, { problem: REF + 'Workflow Rules.' }] }, 0);
    expect(v.lines.map(l => F.fcAskKindPhrase(l).kind)).toEqual(['Entitlement Processes', 'Workflow Rules']);
  });
  it('a long sentence of a shape not seen yet gives no kind, so nothing is searched on a guess', () => {
    expect(F.fcAskKindPhrase('Cannot delete a field in a managed package').kind).toBe('');
    expect(F.fcAskKindPhrase('').kind).toBe('');
  });
});

describe('Salesforce\'s words matched to the org\'s metadata types', () => {
  it('words are lower case and singular, a CamelCase name is split', () => {
    expect(F.fcAskWords('Entitlement Processes')).toEqual(['entitlement', 'process']);
    expect(F.fcAskWords('EntitlementProcess')).toEqual(['entitlement', 'process']);
    expect(F.fcAskWords('GenAiPromptTemplate')).toEqual(['gen', 'ai', 'prompt', 'template']);
    expect(F.fcAskWords('Criteria-based Sharing Rules')).toEqual(['criteria', 'sharing', 'rule']);
    expect(F.fcAskWords('Generative AI Prompt Template Version')).toEqual(['generative', 'ai', 'prompt', 'template']);
  });
  it('each real kind phrase finds its type first', () => {
    expect(top('Entitlement Processes')[0]).toBe('EntitlementProcess');
    expect(top('Entitlement Processes')).not.toContain('EntitlementTemplate');
    expect(top('Generative AI Prompt Template Version')).toEqual(['GenAiPromptTemplate', 'GenAiPromptTemplateActv']);
    expect(top('Workflow Rules')[0]).toBe('WorkflowRule');
    expect(top('Field Updates')).toEqual(['WorkflowFieldUpdate']);
    expect(top('Outbound Messages')).toEqual(['WorkflowOutboundMessage']);
    expect(top('Criteria-based Sharing Rules')[0]).toBe('SharingCriteriaRule');
    expect(top(F.fcAskKindPhrase(DUPE).kind)).toEqual(['DuplicateRule']);
    expect(top(F.fcAskKindPhrase(CHANNEL).kind)).toEqual(['ServiceChannel']);
    expect(top('Restriction Rule')).toEqual(['RestrictionRule']);
    expect(top('Territory Rules')).toEqual(['Territory2Rule']);
    expect(top('Milestone Types')).toEqual(['MilestoneType']);
  });
  it('words no type carries match nothing, and one shared word is not a match', () => {
    expect(top('Something New')).toEqual([]);
    expect(top('Rules')).toEqual([]);            // one word that is half of many names is no match
    expect(top('Email Alerts')).toEqual([]);     // WorkflowAlert has "workflow", the phrase has "email": neither side is covered
    expect(F.fcAskTypesFor('', TYPES)).toEqual([]);
  });
  it('describe tells a file of its own from a part of another file, a folder kind and a kind with a content file', () => {
    const by = n => TYPES.find(t => t.name === n);
    expect(by('MilestoneType')).toEqual({ name: 'MilestoneType', directoryName: 'milestoneTypes', suffix: 'milestoneType', inFolder: false, metaFile: false, container: false });
    expect(by('WorkflowRule')).toEqual({ name: 'WorkflowRule', parent: 'Workflow' });
    expect(by('Workflow').container).toBe(true);
    expect(by('Report').inFolder).toBe(true);
    expect(by('StaticResource').metaFile).toBe(true);
  });
});

describe('the whole-word search for the field', () => {
  const X = (s) => F.fcAskMentions(s, 'Case', 'SFTK_Tag__c');
  it('the name alone or after this object\'s name is the field', () => {
    expect(X('<field>SFTK_Tag__c</field>')).toEqual({ own: 1, other: 0 });
    expect(X('<milestoneCriteriaFormula>ISPICKVAL(Case.SFTK_Tag__c, "a") &amp;&amp; sftk_tag__c != null</milestoneCriteriaFormula>')).toEqual({ own: 2, other: 0 });
    expect(X('{!SFTK_Tag__c}')).toEqual({ own: 1, other: 0 });
  });
  it('a longer name that holds it is not the field', () => {
    expect(X('<field>My_SFTK_Tag__c</field><field>SFTK_Tag__c2</field><field>SFTK_Tag__cx</field>')).toEqual({ own: 0, other: 0 });
    expect(X('<field>Case.Other__c</field>')).toEqual({ own: 0, other: 0 });
    expect(F.fcAskMentions('<a>SFTK_Tag__c</a>', 'Case', '')).toEqual({ own: 0, other: 0 });
  });
  it('after another name it is counted apart: another object\'s field of the same name, or this one through a lookup', () => {
    expect(X('<field>Contact.SFTK_Tag__c</field>')).toEqual({ own: 0, other: 1 });
    expect(X('<field>Parent__r.Case.SFTK_Tag__c</field><field>Owner__r.SFTK_Tag__c</field>')).toEqual({ own: 1, other: 1 });
  });
  it('a dot in the field name is not a wildcard', () => {
    expect(F.fcAskMentions('<f>AxB__c</f>', 'Case', 'A.B__c')).toEqual({ own: 0, other: 0 });
  });
});

describe('a spec built from describe works the delete engine', () => {
  beforeEach(() => { delete globalThis.__sftkMdDescribed; });
  const by = n => TYPES.find(t => t.name === n);
  it('a kind that is one file of its own gets a spec; the others get none', () => {
    expect(M.sftkMdDescribedSpec(by('MilestoneType'))).toEqual({ type: 'AskMd_MilestoneType', mdType: 'MilestoneType', folder: 'milestoneTypes', suffix: 'milestoneType', what: 'milestone type', described: true });
    expect(M.sftkMdDescribedSpec(by('WorkflowRule'))).toBe(null);     // a part of the object's workflow file
    expect(M.sftkMdDescribedSpec(by('Workflow'))).toBe(null);         // a container: deleting it deletes every rule of the object
    expect(M.sftkMdDescribedSpec(by('Report'))).toBe(null);           // kept in folders
    expect(M.sftkMdDescribedSpec(by('StaticResource'))).toBe(null);   // a content file beside its -meta.xml
    expect(M.sftkMdDescribedSpec({ name: 'Bad Name', directoryName: 'x', suffix: 'y' })).toBe(null);
    expect(M.sftkMdDescribedSpec({ name: 'NoFolder', directoryName: '', suffix: 'y' })).toBe(null);
    expect(M.sftkMdDescribedSpec({ name: 'Evil', directoryName: '../x', suffix: 'y' })).toBe(null);
    expect(M.sftkMdDescribedSpec(null)).toBe(null);
  });
  it('unregistered it is unknown to the engine; registered, sftkMdDeleteSpec answers for its row kind', () => {
    expect(M.sftkMdDeleteSpec('AskMd_MilestoneType')).toBe(null);
    expect(M.sftkMdDescribedRegister(M.sftkMdDescribedSpec(by('MilestoneType')))).toBe(true);
    expect(M.sftkMdDeleteSpec('AskMd_MilestoneType')).toMatchObject({ mdType: 'MilestoneType', folder: 'milestoneTypes', suffix: 'milestoneType', described: true });
    expect(M.sftkMdDeleteSpec('MilestoneType')).toBe(null);            // only the row kind, never a bare type name
    expect(M.sftkMdDeleteSpec('ValidationRule').parent).toBe('CustomObject');   // the table is as it was
    expect(M.sftkMdDescribedRegister({ type: 'ValidationRule', described: true })).toBe(false);   // never over a kind of the table
    expect(M.sftkMdDescribedRegister({ type: 'X' })).toBe(false);
  });
  it('the restore point is the component\'s own file, the delete names it by its metadata type', () => {
    M.sftkMdDescribedRegister(M.sftkMdDescribedSpec(by('MilestoneType')));
    const inner = '<fullName>Gold &amp; Silver</fullName><description>uses SFTK_Tag__c</description><recurrenceType>none</recurrenceType>';
    const files = M.sftkMdPackageFiles('AskMd_MilestoneType', 'Gold & Silver', inner);
    expect(files.map(f => f.name)).toEqual(['package.xml', 'milestoneTypes/Gold & Silver.milestoneType']);
    expect(files[0].text).toContain('<members>Gold &amp; Silver</members>');
    expect(files[0].text).toContain('<name>MilestoneType</name>');
    expect(files[1].text).toContain('<MilestoneType xmlns="http://soap.sforce.com/2006/04/metadata"');
    expect(files[1].text).toContain('<description>uses SFTK_Tag__c</description>');
    expect(files[1].text).not.toContain('<fullName>');
    // ✎ Edit XML deploys through the same builder
    expect(M.sftkMdEditFiles('AskMd_MilestoneType', 'Gold', '<fullName>Gold</fullName><description>x</description>')[1].name).toBe('milestoneTypes/Gold.milestoneType');
    const del = M.sftkMdDestructiveFiles([[M.sftkMdDeleteSpec('AskMd_MilestoneType').mdType, 'Gold']]);
    expect(del[1].name).toBe('destructiveChangesPost.xml');
    expect(del[1].text).toContain('<members>Gold</members>');
    expect(del[1].text).toContain('<name>MilestoneType</name>');
  });
});

describe('the rows of what was found — this org\'s and a managed package\'s', () => {
  const spec = { type: 'AskMd_MilestoneType', mdType: 'MilestoneType', what: 'milestone type', described: true };
  const listed = [
    { fullName: 'Gold', namespacePrefix: '', manageableState: 'unmanaged' },
    { fullName: 'Quiet', namespacePrefix: '', manageableState: 'unmanaged' },
    { fullName: 'acme__First_Reply', namespacePrefix: 'acme', manageableState: 'installed' },
    { fullName: 'Through', namespacePrefix: '', manageableState: '' },
  ];
  const records = [
    { fullName: 'Gold', innerXml: '<fullName>Gold</fullName><description>{!Case.SFTK_Tag__c}</description>' },
    { fullName: 'Quiet', innerXml: '<fullName>Quiet</fullName><description>My_SFTK_Tag__c only</description>' },
    { fullName: 'acme__First_Reply', innerXml: '<fullName>acme__First_Reply</fullName><description>SFTK_Tag__c</description>' },
    { fullName: 'Through', innerXml: '<fullName>Through</fullName><description>Contact.SFTK_Tag__c</description>' },
  ];
  const rows = F.fcAskRows(spec, listed, records, 'Case', 'SFTK_Tag__c');
  it('one row per component that writes the field, none for the one that does not', () => {
    expect(rows.map(r => r.MetadataComponentName)).toEqual(['Gold', 'acme__First_Reply', 'Through']);
    expect(rows[0]).toEqual({ MetadataComponentType: 'AskMd_MilestoneType', MetadataComponentId: 'askmd_MilestoneType_Gold', MetadataComponentName: 'Gold', _fullName: 'Gold', _tag: '🩺 found after Salesforce named its kind' });
    expect(rows[2]._tag).toContain('check in 🔍');
    expect(rows.every(r => /^[A-Za-z0-9_]+$/.test(r.MetadataComponentId))).toBe(true);   // an element id and a selector
  });
  it('a namespaced component of an installed package is LISTED, marked as the package\'s', () => {
    const p = rows[1];
    expect(p._pkg).toBe('acme');
    expect(p._tag).toBe('package acme');
    expect(p._fullName).toBe('acme__First_Reply');
    expect(rows[0]._pkg).toBeUndefined();
    expect(rows[2]._pkg).toBeUndefined();
  });
  it('a kind of the engine\'s own table keeps the full name as its id, like the scan\'s rows of it', () => {
    const r = F.fcAskRows({ type: 'EntitlementProcess', mdType: 'EntitlementProcess' }, [], [{ fullName: 'sftk_ep', innerXml: '<field>Case.SFTK_Tag__c</field>' }], 'Case', 'SFTK_Tag__c');
    expect(r[0].MetadataComponentId).toBe('sftk_ep');
  });
  it('the list draws the pill on a _pkg row, counts it apart and gives it no button; its 🔍 is read-only and says what can be done', () => {
    // the same three places every other kind uses (test/fc-package-rows-1209)
    expect(FC).toContain('if (dep._pkg) fixable = false;');
    expect(FC).toContain("const canDel = !dep._pkg && !fixable && typeof sftkMdDeleteSpec === 'function'");
    expect(FC).toContain("${dep._pkg ? _pkgPillHtml(dep._pkg) : dep._tag ?");
    expect(FC).toContain("reduce((n, [, arr]) => n + arr.filter(d => d._pkg).length, 0);");
    expect(FC).toContain('from a package</span>');
    const insp = FC.slice(FC.indexOf('async function _askInspect('), FC.indexOf('async function _xmlInspectMd('));
    expect(insp).toContain('const pkgRow = _pkgOfRow(componentId);');
    expect(insp).toContain("${pkgRow ? '<span class=\"fc-item-tag\">read-only</span>' :");
    expect(insp).toContain('it cannot be edited or deleted from this org. What you can do: ask the package’s vendor to take the field out of it, or uninstall the package');
  });
});

describe('the search rides the ask, and what is left says the way out', () => {
  const join = FC.slice(FC.indexOf('async function _askJoin('), FC.indexOf('function _paintAsk('));
  it('a line the list does not cover is searched before it becomes a row in Salesforce\'s words', () => {
    expect(join).toContain('try { f = await _askFind(scan, u); }');
    expect(join).toContain('if (f.rows.length || f.covered) {');
    expect(join).toContain("MetadataComponentType: 'AskNamed', MetadataComponentId: id, MetadataComponentName: u.line, _how: fcAskHow(f.kind, objField, f.why) });");
  });
  it('the existing messages do the reading: describe once per org, list, read ten at a time, three types and 300 members at most', () => {
    expect(join).toContain("await bg({ type: 'SF_MD_DESCRIBE', orgUrl: _orgUrl, sid: _sid, _suppressError: true });");
    expect(join).toContain("await bg({ type: 'SF_MD_LIST', orgUrl: _orgUrl, sid: _sid, mdType: t.name, _suppressError: true });");
    expect(join).toContain("await bg({ type: 'SF_MD_READ', orgUrl: _orgUrl, sid: _sid, mdType: t.name, fullNames: members.slice(i, i + per).map(x => x.fullName), _suppressError: true });");
    expect(join).toContain('fcAskTypesFor(kp.kind, types).slice(0, 3)');
    expect(join).toContain('const FC_ASK_CAP = 300;');
    expect(join).toContain('if (_askDesc.org === _orgUrl && _askDesc.types) return _askDesc.types;');
  });
  it('permissions, translations, objects and flows are never searched or offered for a delete', () => {
    const never = FC.slice(FC.indexOf('const FC_ASK_NEVER = new Set(['), FC.indexOf('// The fields a page layout shows'));
    for (const k of ['Profile', 'PermissionSet', 'CustomObject', 'Flow', 'Layout', 'Translations']) expect(never).toContain(`'${k}'`);
    expect(join).toContain('if (!t || FC_ASK_NEVER.has(t.name) ||');
  });
  it('a row that stays in Salesforce\'s words says why, where in Setup and what to take out — never just "Clear it in Setup"', () => {
    const how = F.fcAskHow('Milestone Types', 'Case.SFTK_Tag__c', 'Searched here: 4 MilestoneType components read, none writes SFTK_Tag__c as a word.');
    expect(how).toBe('Searched here: 4 MilestoneType components read, none writes SFTK_Tag__c as a word. What to do: in Setup, type “Milestone Types” in Quick Find and open that page, open each item that uses Case.SFTK_Tag__c, take the field out of it (or delete the item), then press ↻ Ask again in Salesforce’s answer above.');
    expect(F.fcAskHow('', 'Case.X__c', '')).toContain('open the page of the kind Salesforce names');
    const cfg = FC.slice(FC.indexOf("AskNamed:       { icon: '🩺'"), FC.indexOf('AuraDefinitionBundle: { icon:'));
    expect(cfg).not.toContain('Clear it in Setup');
    expect(FC).toContain("const howLine = dep._how ? `<div class=\"fc-item-how\">${esc(dep._how)}</div>` : '';");
    expect(CSS).toMatch(/\.fc-item-how\s*\{[^}]*color: var\(--subtext\)/);
  });
  it('a found row has 🔍 with ✎ Edit XML and 🗑, and no ↗ Setup; the row left in Salesforce\'s words keeps its link', () => {
    expect(FC).toContain("if (_inspectsByDescribed(type)) { await _askInspect(type, componentId, componentName, panel, inspBtn); return; }");
    expect(FC).toContain('const ownWay = canDel && _inspectsByDescribed(type);');
    expect(FC).toContain("${ownWay ? '' : `<button class=\"btn btn-sm fc-setup-btn\"");
    expect(FC).toContain("if (_inspectsByDescribed(type)) return '✎ edit XML · 🗑 delete';");
    const insp = FC.slice(FC.indexOf('async function _askInspect('), FC.indexOf('async function _xmlInspectMd('));
    expect(insp).toContain('_xmlEditorOpen(panel, { type, componentId, componentName, fullName, spec, xml, inspBtn, back });');
  });
});

// The search itself, RUN (review 2026-12-14): _askJoin, _askDescribe, _askSpecFor and _askFind are cut out of the page
// and run against an org made of plain objects — the messages they send are the ones the page sends.
describe('the search, run against a made-up org', () => {
  const src = FC.slice(FC.indexOf('  async function _askJoin(scan, lines) {'), FC.indexOf('  function _paintAsk(ask) {'));
  const TABLE = { WorkflowFieldUpdate: { parent: 'Workflow', what: 'field update', tooling: 'WorkflowFieldUpdate' }, EntitlementProcess: { what: 'entitlement process' },
    AssignmentRule: { parent: 'AssignmentRules', what: 'assignment rule' }, ValidationRule: { parent: 'CustomObject', what: 'validation rule', tooling: 'ValidationRule' } };
  // org: { types: [describe entries], members: { <Type>: [{ fullName, xml, namespacePrefix, manageableState }] } }
  function page(org, o = {}) {
    const sent = [], registry = {};
    const env = {
      bg: async m => {
        sent.push(m);
        if (o.onMsg) await o.onMsg(m);
        if (m.type === 'SF_MD_DESCRIBE') return { text: org.types };
        if (m.type === 'SF_MD_LIST') return { text: (org.members[m.mdType] || []) };
        if (m.type === 'SF_MD_READ') return { text: (org.members[m.mdType] || []).filter(x => m.fullNames.includes(x.fullName)) };
        return { records: [] };
      },
      _orgUrl: 'https://x.my.salesforce.com', _sid: 's', _selObj: { api: 'Case' }, _selField: { api: 'SFTK_Tag__c' },
      TYPE_CFG: { AskNamed: { label: 'Named by Salesforce' }, WorkflowFieldUpdate: { label: 'Workflow Field Updates' }, EntitlementProcess: { label: 'Entitlement Processes' },
        AssignmentRule: { label: 'Assignment Rules' }, ValidationRule: { label: 'Validation Rules' } },
      TYPE_CFG_DEFAULT: { label: 'Other' }, _INSPECT_SOBJECT: { ValidationRule: 'ValidationRule' }, _RULE_CONTAINERS: { AssignmentRule: ['AssignmentRules', 'assignmentRule'] },
      eid: () => null, esc: x => String(x), _feText: x => String(x), _lastScan: null,
      fcAskDescribe: x => x, sftkMdExtractListed: x => x, sftkMdExtractRecords: x => ({ records: x.map(r => ({ fullName: r.fullName, innerXml: r.xml })) }), sftkMdReadMax: () => 10,
      sftkMdDeleteSpec: t => TABLE[t] ? { type: t, mdType: t, ...TABLE[t] } : (registry[t] ? { ...registry[t] } : null),
      sftkMdDescribedSpec: M.sftkMdDescribedSpec, sftkMdDescribedRegister: sp => { registry[sp.type] = { ...sp }; return true; },
      sftkSweepJoinKind: SW.sftkSweepJoinKind,
      fcAskNamed: F.fcAskNamed, fcAskKindListed: F.fcAskKindListed, fcAskKindPhrase: F.fcAskKindPhrase, fcAskTypesFor: F.fcAskTypesFor, fcAskRows: F.fcAskRows,
      fcAskHow: F.fcAskHow, fcAskOrder: F.fcAskOrder, FC_ASK_NEVER: new Set(['Profile', 'Flow']),
    };
    const fn = new Function(...Object.keys(env), `${src}\n return { _askJoin, _askFind, _askSpecFor };`)(...Object.values(env));
    return { ...fn, sent, env };
  }
  const uses = '<x><field>Case.SFTK_Tag__c</field></x>', clean = '<x><field>Case.Other__c</field></x>';

  it('a part of another file the engine holds (a field update) is found by its full name and joins its own group', async () => {
    const p = page({ types: [{ name: 'Workflow', container: true }, { name: 'WorkflowFieldUpdate', parent: 'Workflow' }],
      members: { WorkflowFieldUpdate: [{ fullName: 'Case.Set_Tag', xml: uses }, { fullName: 'Case.Other', xml: clean }, { fullName: 'acme__Obj__c.acme__Upd', xml: uses, namespacePrefix: 'acme', manageableState: 'installed' }] } });
    const scan = { deps: [] };
    expect(await p._askJoin(scan, ['Field Updates'])).toBe(2);
    expect(scan.deps.map(d => [d.MetadataComponentType, d.MetadataComponentId, d._fullName, d._pkg || ''])).toEqual([
      ['WorkflowFieldUpdate', 'Case.Set_Tag', 'Case.Set_Tag', ''], ['WorkflowFieldUpdate', 'acme__Obj__c.acme__Upd', 'acme__Obj__c.acme__Upd', 'acme']]);
    expect(scan.deps.some(d => d.MetadataComponentType === 'AskNamed')).toBe(false);
    expect(p.sent.filter(m => m.type === 'SF_MD_LIST').map(m => m.mdType)).toEqual(['WorkflowFieldUpdate']);
  });
  it('a rule read only through its container, and a kind the 🔍 reads by its Tooling id, are not searched: the row says the way out', async () => {
    const p = page({ types: [{ name: 'AssignmentRule', parent: 'AssignmentRules' }, { name: 'ValidationRule', parent: 'CustomObject' }], members: {} });
    expect(p._askSpecFor({ name: 'AssignmentRule', parent: 'AssignmentRules' })).toBeNull();
    expect(p._askSpecFor({ name: 'ValidationRule', parent: 'CustomObject' })).toBeNull();
    const scan = { deps: [] };
    await p._askJoin(scan, ['Assignment Rules']);
    expect(scan.deps).toHaveLength(1);
    expect(scan.deps[0].MetadataComponentType).toBe('AskNamed');
    expect(scan.deps[0]._how).toContain('What to do: in Setup, type “Assignment Rules” in Quick Find');
    expect(p.sent.some(m => m.type === 'SF_MD_LIST')).toBe(false);
  });
  it('a kind the engine does not hold: this org\'s component gets a row of a described kind, a package\'s is listed with _pkg', async () => {
    const p = page({ types: [{ name: 'MilestoneType', directoryName: 'milestoneTypes', suffix: 'milestoneType' }],
      members: { MilestoneType: [{ fullName: 'First_Reply', xml: uses }, { fullName: 'acme__First_Reply', xml: uses, namespacePrefix: 'acme', manageableState: 'installed' }] } });
    const scan = { deps: [] };
    expect(await p._askJoin(scan, ['Milestone Types'])).toBe(2);
    expect(scan.deps.map(d => [d.MetadataComponentType, d._fullName, d._pkg || ''])).toEqual([['AskMd_MilestoneType', 'First_Reply', ''], ['AskMd_MilestoneType', 'acme__First_Reply', 'acme']]);
    expect(p.env.TYPE_CFG.AskMd_MilestoneType.label).toBe('Milestone Type — named by Salesforce');
    // asked again: nothing is added twice
    expect(await p._askJoin(scan, ['Milestone Types'])).toBe(0);
    expect(scan.deps).toHaveLength(2);
  });
  it('two asks that search at the same time do not list a component twice', async () => {
    const p = page({ types: [{ name: 'MilestoneType', directoryName: 'milestoneTypes', suffix: 'milestoneType' }], members: { MilestoneType: [{ fullName: 'First_Reply', xml: uses }] } });
    const scan = { deps: [] };
    await Promise.all([p._askFind(scan, { line: 'Milestone Types' }), p._askJoin(scan, ['Milestone Types']), p._askJoin(scan, ['Milestone Types'])]);
    expect(scan.deps.filter(d => d._fullName === 'First_Reply')).toHaveLength(1);
  });
  it('more components than are read: the field\'s own object goes first, and a row says the rest was not read', async () => {
    const many = [];
    for (let i = 0; i < 320; i++) many.push({ fullName: `Account.U${i}`, xml: clean });
    many.push({ fullName: 'Case.Set_Tag', xml: uses });
    expect(F.fcAskOrder(many, 'case')[0].fullName).toBe('Case.Set_Tag');
    expect(F.fcAskOrder(many, 'Case')).toHaveLength(321);
    const p = page({ types: [{ name: 'WorkflowFieldUpdate', parent: 'Workflow' }], members: { WorkflowFieldUpdate: many } });
    const scan = { deps: [] };
    await p._askJoin(scan, ['Field Updates']);
    expect(scan.deps.map(d => d.MetadataComponentType)).toEqual(['WorkflowFieldUpdate', 'AskNamed']);
    expect(scan.deps[1]._how).toContain('Only 300 of the org’s 321 WorkflowFieldUpdate components were read here (the ones of Case first)');
    expect(scan.deps[1]._how).toContain('What to do: in Setup');
    expect(p.sent.filter(m => m.type === 'SF_MD_READ')).toHaveLength(30);
  });
});
