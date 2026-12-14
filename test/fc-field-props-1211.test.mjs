// 2026-12-11 — backlog "Research 2026-11-10, ideas beyond coverage", parts (2) and (3):
//   (3) history tracking, feed tracking and encryption are shown as properties of the field in the data box, read
//       from the field's own Tooling record (CustomField.Metadata — one read);
//   (2) the delete dialog says what an undelete within the 15 days does NOT bring back. Every line is Salesforce's
//       own statement (Salesforce Help: "Manage Deleted Custom Fields", "Manually Restore Attributes of Deleted
//       Fields"). The backlog's lead "field history is not restored" is NOT said: the two Help pages disagree.
// Nothing here was run against an org.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const F = extractFunctions('field-cleaner.js', ['fcFieldProps', 'fcFieldPropsView', 'fcUndeleteLosses']);

// CustomField.Metadata as the Tooling API hands it back (the keys of the Metadata API's CustomField)
const text = { type: 'Text', length: 80, label: 'Region', required: false, unique: false, externalId: false, trackHistory: false, trackFeedHistory: false, encryptionScheme: 'None' };

describe('the field’s properties, from its own record', () => {
  it('history tracking, feed tracking and encryption are read as they are written', () => {
    expect(F.fcFieldProps(text)).toMatchObject({ history: false, feed: false, encryption: '', required: false, unique: false, masterDetail: false, formula: false, picklist: false });
    expect(F.fcFieldProps({ ...text, trackHistory: true, trackFeedHistory: true })).toMatchObject({ history: true, feed: true });
  });
  it('Shield Platform Encryption is told by its scheme, Classic Encryption by the field type', () => {
    expect(F.fcFieldProps({ ...text, encryptionScheme: 'ProbabilisticEncryption' }).encryption).toBe('probabilistic');
    expect(F.fcFieldProps({ ...text, encryptionScheme: 'CaseSensitiveDeterministicEncryption' }).encryption).toBe('deterministic');
    expect(F.fcFieldProps({ ...text, encryptionScheme: 'CaseInsensitiveDeterministicEncryption' }).encryption).toBe('deterministic');
    expect(F.fcFieldProps({ ...text, type: 'EncryptedText', encryptionScheme: null }).encryption).toBe('classic');
    expect(F.fcFieldProps({ ...text, encryptionScheme: null }).encryption).toBe('');
  });
  it('what the undelete note needs: required, unique, master-detail, formula, picklist', () => {
    expect(F.fcFieldProps({ ...text, required: true, unique: true })).toMatchObject({ required: true, unique: true });
    expect(F.fcFieldProps({ type: 'MasterDetail', referenceTo: 'Account' }).masterDetail).toBe(true);
    expect(F.fcFieldProps({ type: 'Lookup', referenceTo: 'Account' }).masterDetail).toBe(false);
    expect(F.fcFieldProps({ type: 'Number', formula: 'Amount__c * 2' }).formula).toBe(true);
    expect(F.fcFieldProps({ type: 'Number', formula: null }).formula).toBe(false);
    expect(F.fcFieldProps({ type: 'Picklist' }).picklist).toBe(true);
    expect(F.fcFieldProps({ type: 'MultiselectPicklist' }).picklist).toBe(true);
  });
  it('a record that was not read gives no properties — never a guess; a missing flag is off, not on', () => {
    expect(F.fcFieldProps(null)).toBe(null);
    expect(F.fcFieldProps(undefined)).toBe(null);
    expect(F.fcFieldProps('x')).toBe(null);
    expect(F.fcFieldProps({ type: 'Text', trackHistory: null })).toMatchObject({ history: false, feed: false, encryption: '' });
  });
});

describe('the line in the data box', () => {
  it('always the three facts, in words', () => {
    expect(F.fcFieldPropsView(F.fcFieldProps(text), null)).toEqual({ parts: ['History tracking off', 'Feed tracking off', 'Not encrypted'], notes: [] });
    const v = F.fcFieldPropsView(F.fcFieldProps({ ...text, trackFeedHistory: true, encryptionScheme: 'ProbabilisticEncryption' }), null);
    expect(v.parts).toEqual(['History tracking off', 'Feed tracking on', 'Encrypted (Shield Platform Encryption, probabilistic)']);
    expect(F.fcFieldPropsView(F.fcFieldProps({ type: 'EncryptedText' }), null).parts[2]).toBe('Encrypted (Classic Encryption, an Encrypted Text field)');
  });
  it('history tracking on comes with what to do about it', () => {
    const v = F.fcFieldPropsView(F.fcFieldProps({ ...text, trackHistory: true }), null);
    expect(v.notes).toHaveLength(1);
    expect(v.notes[0]).toMatch(/^History tracking is on: .* export the field’s history first if it must be kept\.$/);
  });
  it('a picklist on an object with record types says each keeps its own list of values, and where to note it', () => {
    const p = F.fcFieldProps({ type: 'Picklist' });
    expect(F.fcFieldPropsView(p, 3).notes[0]).toBe('3 record types on this object each keep their own list of this picklist’s values. That list goes with the field: note it first if the field may be rebuilt (Object Manager → Record Types → the record type → this picklist).');
    expect(F.fcFieldPropsView(p, 1).notes[0]).toMatch(/^1 record type on this object keeps its own list/);
    expect(F.fcFieldPropsView(p, 0).notes).toEqual([]);          // no record types: nothing to say
    expect(F.fcFieldPropsView(p, null).notes).toEqual([]);       // the count was not read: nothing is claimed
    expect(F.fcFieldPropsView(F.fcFieldProps(text), 3).notes).toEqual([]);   // not a picklist
  });
  it('no properties, no line', () => {
    expect(F.fcFieldPropsView(null, 3)).toEqual({ parts: [], notes: [] });
  });
  it('the box reads the field’s record once, asks for the record types of a picklist only, and drops a late answer', () => {
    const f = FC.slice(FC.indexOf('  async function renderFieldProps(fieldId) {'), FC.indexOf('  async function runDataUsage() {'));
    expect(f.match(/await bg\(/g)).toHaveLength(2);
    expect(f).toContain("sobject: 'CustomField', id: fieldId, _suppressError: true");
    expect(f).toContain('if (props.picklist) {');
    expect(f).toContain('query: `SELECT COUNT(Id) n FROM RecordType WHERE SobjectType = ${fcSoqlLit(_selObj.api)}`');
    expect(f.match(/if \(stale\(\) \|\| !el\(\)\) return;/g)).toHaveLength(2);
    // a failed read is said, with where to look instead
    expect(f).toContain('The field’s properties could not be read');
    expect(f).toContain('Open the field in Object Manager → Fields &amp; Relationships');
    // both views of the results hold the line, and both ask for it
    expect(FC.match(/<div id="fcFieldProps"><\/div>/g)).toHaveLength(2);
    expect(FC.match(/\n\s+renderFieldProps\(fieldId\);/g)).toHaveLength(2);
  });
});

describe('what an undelete within the 15 days does not bring back', () => {
  it('every field: the _del name, the layouts edited meanwhile, the packages — each with what to do', () => {
    const l = F.fcUndeleteLosses(F.fcFieldProps(text), 'Region__c');
    expect(l).toEqual([
      'Its API name comes back as Region_del__c: rename it to Region__c after the undelete, or nothing that names the field finds it.',
      'It is not put back on a page layout or a report that was edited while it was deleted: add it to those layouts and reports again.',
      'It leaves every package that held it: add it to the package again.',
    ]);
  });
  it('only what this field has: required, unique, master-detail, formula, history tracking', () => {
    const of = md => F.fcUndeleteLosses(F.fcFieldProps(md), 'X__c').slice(3);
    expect(of({ ...text, required: true })).toEqual(['Required is switched off: tick Required on the field again.']);
    expect(of({ ...text, unique: true })).toEqual(['Unique is switched off: tick Unique on the field again.']);
    expect(of({ ...text, required: true, unique: true })).toEqual(['Required and Unique are both switched off: tick them on the field again.']);
    expect(of({ type: 'MasterDetail' })[0]).toMatch(/^The master-detail relationship comes back as a lookup: /);
    expect(of({ type: 'Number', formula: 'A__c + 1' })[0]).toMatch(/^The formula comes back disabled and shows #Error!: open the field, press Edit, then Save\.$/);
    expect(of({ ...text, trackHistory: true })[0]).toMatch(/the field is no longer tracked: tick it again under Set History Tracking\.$/);
  });
  it('a picklist or a checkbox can be part of a field dependency, which the delete removes; another type cannot', () => {
    const last = md => F.fcUndeleteLosses(F.fcFieldProps(md), 'X__c').pop();
    for (const type of ['Picklist', 'MultiselectPicklist', 'Checkbox']) expect(last({ type }), type).toBe('A field dependency it controls or depends on is removed: define it again (Fields & Relationships → Field Dependencies).');
    expect(F.fcUndeleteLosses(F.fcFieldProps(text), 'X__c').join(' ')).not.toMatch(/dependency/);
  });
  it('properties not read: the same lines, said as "if" — nothing is claimed about this field', () => {
    const l = F.fcUndeleteLosses(null, 'Region__c');
    expect(l).toHaveLength(8);
    expect(l[7]).toMatch(/^If it was the controlling or the dependent field of a field dependency, the dependency is removed: define it again/);
    expect(l[3]).toMatch(/^If it was Required or Unique/);
    expect(l[6]).toMatch(/^If the object’s list of history-tracked fields was changed/);
  });
  it('every line says what to do, and none says the field’s history is lost (Salesforce’s pages disagree)', () => {
    for (const p of [null, F.fcFieldProps({ ...text, required: true, unique: true, trackHistory: true }), F.fcFieldProps({ type: 'MasterDetail' }), F.fcFieldProps({ type: 'Text', formula: 'x' }), F.fcFieldProps({ type: 'Picklist' })]) {
      for (const line of F.fcUndeleteLosses(p, 'Region__c')) {
        expect(line, line).toMatch(/: \S/);                       // "what happens: what to do"
        expect(line, line).not.toMatch(/history (data )?is (lost|deleted|gone)/i);
      }
    }
  });
  it('a name that is not a custom field’s still gets a line, without an invented name', () => {
    expect(F.fcUndeleteLosses(null, '')[0]).toBe('Its API name comes back with _del at the end: rename it to its old name after the undelete, or nothing that names the field finds it.');
  });
  it('the delete dialog shows the list before the delete, for the field it names, beside the backup offer', () => {
    const f = FC.slice(FC.indexOf('  async function confirmDelete(fieldId) {'), FC.indexOf('  async function backupFieldValues(btn) {'));
    expect(FC).toContain('return fcUndeleteLosses((_fieldProps && _fieldProps.subject === `${target.objApi}.${target.fldApi}`) ? _fieldProps.props : null, target.fldApi);');
    expect(f).toContain('<strong>An undelete within the 15 days does not bring everything back:</strong>');
    expect(f).toContain('<ul>${_undeleteLost(target).map(t => `<li>${esc(t)}</li>`).join(\'\')}</ul>');
    expect(f).toContain('</div>` + (hasValues ? `');
    expect(f.indexOf('fc-undelete-note')).toBeLessThan(f.indexOf('id="fcBackupBtn"'));
    expect(CSS).toContain('.fc-undelete-note ul {');
  });
});

describe('the note under the list says what is read today', () => {
  const i = FC.indexOf('Not read, and not a blocker');
  const note = FC.slice(i, i + 700);
  it('related-list columns, dependent picklists, custom settings and dynamic Apex are no longer called unread — each has a leg', () => {
    expect(note).not.toMatch(/related-list columns|dependent-picklist|custom settings|dynamic Apex|only in its HTML/);
    for (const leg of ["add('LayoutRelatedList', l.Id,", "add('DependentPicklist',", 'relatedLists: mentions, childListViews: mentions,', 'customSettings: mentions,', 'apexText: mentions,', 'lwcText: mentions,']) expect(FC, leg).toContain(leg);
  });
  it('what is left names where it is read: the full metadata text scan', () => {
    const said = note.replace(/\s+/g, ' ');
    // 2026-12-14: record-type value lists and custom labels joined the regular scan, so the note no longer calls them unread
    expect(said).toContain('dashboards, Experience Cloud pages and text static resources that hold the field’s name');
    expect(said).toContain('the 🧭 full metadata text scan below reads all three');
    expect(said).not.toMatch(/custom labels|each record type keeps/);
    for (const leg of ["add('CustomLabel', x.id,", "goes.push(['RecordTypePicklist',", 'customLabels: mentions,']) expect(FC, leg).toContain(leg);
    const SW = readFileSync(new URL('../sftk-sweep.js', import.meta.url), 'utf8');
    for (const k of ['RecordTypePicklist:', 'Dashboard:', 'ExperienceBundle:', 'CustomLabel:', 'StaticResource:', "case 'recordTypes': return K('RecordTypePicklist',"]) expect(SW, k).toContain(k);
  });
});
