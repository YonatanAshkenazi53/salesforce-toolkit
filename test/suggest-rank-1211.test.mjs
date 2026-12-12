// 2026-12-11 (follow-up of the owner ask of 2026-11-28, "improve the suggestion algorithm a lot"): the builder's
// 💡 Suggestions (1 to 4 fields) come from sftkRankMatchKeys - one ranking, measured on the records - and the parents'
// window can hold a date or a number as a later field of a key. The old list (sftkMatchSuggestionsOfDepth, built from
// field names and types) stays as what is shown when the records cannot be read; the tests below set the two side by side.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const { sftkRankMatchKeys: rank, sftkMatchKeyCandidates: candsOf, sftkSuggestionsFromRank: fromRank, sftkRecordsAs: recordsAs, sftkMatchSuggestionsOfDepth: oldList, sftkCandidatesToMeasure: toMeasure } =
  extractFunctions('sftk-matching.js', ['sftkRankMatchKeys', 'sftkMatchKeyCandidates', 'sftkSuggestionsFromRank', 'sftkRecordsAs', 'sftkMatchSuggestionsOfDepth', 'sftkCandidatesToMeasure', 'sftkNormalizeValue', 'sftkPathValue', 'sftkCrossOrgPreview']);
const { sftkParentKeyCandidates: parentCands, sftkParentKeyOrder: keyOrder } = extractFunctions('studio-deploy.js', ['sftkParentKeyCandidates', 'sftkParentKeyOrder']);
const { bldRankNotes: notes, bldRankedRowScore: rowScore } = extractFunctions('studio-builder-modals.js', ['bldRankNotes', 'bldRankedRowScore']);
const M = readFileSync(new URL('../studio-builder-modals.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const DV = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const f = (name, type, more) => ({ name, label: name, type, createable: true, length: 80, ...(more || {}) });
const FORGIVE = { caseFold: true, trim: true, collapseWs: true, emailLower: true, phoneDigits: true };
// the builder's list of a depth, as the window builds it: the describe's candidates, ranked on the records
const newList = (fields, src, tgt, depth) => {
  const cands = candsOf(fields);
  const ranked = rank(src, tgt, cands.map(c => ({ name: c.name, kind: c.kind, later: c.later })), { depth, normalize: FORGIVE });
  return { ...fromRank(ranked, depth, cands), ranked, cands };
};

// ── Contact ──────────────────────────────────────────────────────────────────────────────────────────────────────
const CONTACT = [
  f('Id', 'id'), f('Name', 'string', { nameField: true, createable: false }), f('FirstName', 'string'), f('LastName', 'string'),
  f('Email', 'email'), f('Phone', 'phone'), f('MailingCity', 'string'), f('Title', 'string'), f('Description', 'textarea', { length: 32000 }),
  f('AccountId', 'reference', { relationshipName: 'Account', referenceTo: ['Account'] }),
  f('OwnerId', 'reference', { relationshipName: 'Owner', referenceTo: ['User'] }),
  f('Birthdate', 'date'), f('CreatedDate', 'datetime', { createable: false }),
];
const contact = (Name, Email, Phone, MailingCity, Title, acct) => ({ Id: Name + Email, Name, FirstName: Name.split(' ')[0], LastName: Name.split(' ')[1], Email, Phone, MailingCity, Title, Account: acct ? { Name: acct } : null });
// two people called Dana Levi (one has no e-mail), a shared office phone, everybody in two cities
const CONTACTS = [
  contact('Dana Levi', 'dana@acme.com', '03-5551234', 'Haifa', 'CEO', 'Acme'),
  contact('Dana Levi', null,            '03-5551234', 'Eilat', 'CFO', 'Beta'),
  contact('Omer Paz',  'omer@acme.com', '03-5551234', 'Haifa', 'CTO', 'Acme'),
  contact('Noa Bar',   null,            '03-5559999', 'Haifa', 'CEO', 'Beta'),
  contact('Gil Ron',   'gil@beta.com',  null,         'Eilat', 'COO', 'Beta'),
  contact('Tal Shir',  null,            null,         'Eilat', 'CEO', 'Acme'),
];

describe('Contact: the old list and the ranked list', () => {
  it('one field - the old list is an order of field kinds; the ranked list is the order of what the records say', () => {
    const old = oldList(CONTACT, 1).map(s => s.fields[0]);
    expect(old).toEqual(['Name', 'Email', 'Phone', 'MailingCity', 'FirstName', 'LastName']);   // the name, e-mail, phone, a field called city, then two text fields - whatever they hold
    const now = newList(CONTACT, CONTACTS, CONTACTS, 1);
    // Name names 4 of 6 alone, FirstName and LastName the same 4, Email 3 (three have none), Phone 1, Title 3; a city names nobody.
    // The account by its name is measured for the combinations and is never a key alone (as in the old list).
    expect(now.list.map(s => `${s.fields[0]}:${s.score}`)).toEqual(['Name:67', 'FirstName:67', 'LastName:67', 'Email:50', 'Title:50', 'Phone:17', 'MailingCity:0']);
    expect(now.cands.find(c => c.name === 'Account.Name').later).toBe(true);
    expect(now.list.every(s => s.ranked && s.score === s.rankScore)).toBe(true);
    // the old list never held Title or the city: nothing in their names says "identity"
    expect(old).not.toContain('Title');
    expect(now.list[0]).toMatchObject({ strategy: 'field', fields: ['Name'], why: 'name field', sig: 'field:Name', normalize: { caseFold: true, trim: true, collapseWs: true } });
    expect(now.list.find(s => s.fields[0] === 'Email').normalize).toEqual({ caseFold: true, trim: true, collapseWs: true, emailLower: true });
    expect(now.list.find(s => s.fields[0] === 'Phone').normalize.phoneDigits).toBe(true);
  });
  it('two fields - the old list pairs the name with e-mail then phone; the ranked list offers only pairs that tell more records apart', () => {
    const old = oldList(CONTACT, 2).map(s => s.fields.join('+'));
    expect(old.slice(0, 2)).toEqual(['Name+Email', 'Name+Phone']);   // Name + Email leaves the three people without an e-mail with no key
    const now = newList(CONTACT, CONTACTS, CONTACTS, 2);
    const keys = now.list.map(s => s.fields.join('+'));
    expect(keys).not.toContain('Name+Email');
    expect(keys).not.toContain('Name+Phone');
    // the two Danas differ by account, by city and by title: any of the three with the name names all six alone
    expect(now.list[0].score).toBe(100);
    expect(keys.slice(0, 3)).toEqual(['Name+Account.Name', 'Name+MailingCity', 'Name+Title']);
    expect(now.list.every(s => s.fields[0] !== 'Account.Name')).toBe(true);   // the account's name never leads a key
    expect(now.list[0]).toMatchObject({ strategy: 'composite', tiered: true, ranked: true });
    expect(now.list[0].sig).toBe('composite:' + now.list[0].fields.join(',') + ':t');
    expect(now.list[0].why).toBe('+33 over fewer of these fields');
    expect(now.list.every(s => s.fields.length === 2)).toBe(true);
  });
  it('three and four fields - the old list always fills the number asked; the ranked list says when no key of that size is better', () => {
    expect(oldList(CONTACT, 3)[0].fields).toEqual(['Name', 'Email', 'Phone']);
    expect(oldList(CONTACT, 4)[0].fields).toEqual(['Name', 'Email', 'Phone', 'MailingCity']);
    // three fields: one key in which each of the three earns its place (no two of them name every record alone)
    const three = newList(CONTACT, CONTACTS, CONTACTS, 3);
    expect(three.list.map(s => `${s.fields.join('+')}:${s.score}`)).toEqual(['Title+MailingCity+Account.Name:100']);
    expect(three.fewer).toEqual([]);
    // four fields: none - the list holds the best keys of fewer fields, and the window says a key of fewer fields does as well
    const four = newList(CONTACT, CONTACTS, CONTACTS, 4);
    expect(four.list).toEqual([]);
    expect(four.fewer.map(s => `${s.fields.join('+')}:${s.score}`)).toEqual(['Name+Account.Name:100', 'Name+MailingCity:100', 'Name+Title:100']);
    expect(four.best).toEqual({ fields: ['Name'], score: 67 });
  });
});

// ── Account ──────────────────────────────────────────────────────────────────────────────────────────────────────
const ACCOUNT = [
  f('Id', 'id'), f('Name', 'string', { nameField: true }), f('AccountNumber', 'string'), f('Site', 'string'), f('Phone', 'phone'), f('Website', 'url'),
  f('BillingCity', 'string'), f('Ext_Id__c', 'string', { externalId: true, unique: true }), f('PhotoUrl', 'url', { createable: false }),
  f('AnnualRevenue', 'currency'), f('ParentId', 'reference', { relationshipName: 'Parent', referenceTo: ['Account'] }),
];
const acct = (Name, AccountNumber, Site, Ext_Id__c, BillingCity) => ({ Id: Name + Site, Name, AccountNumber, Site, Ext_Id__c, BillingCity, Phone: null, Website: null });
const ACC_SRC = [acct('Acme', 'A-1', 'North', null, 'Haifa'), acct('Acme', 'A-2', 'South', null, 'Eilat'), acct('Beta', 'B-1', 'North', null, 'Haifa'), acct('Gama', null, 'North', null, 'Haifa')];
const ACC_TGT = [acct('Acme', 'A-1', 'North', null, 'Haifa'), acct('Acme', 'A-2', 'South', null, 'Eilat'), acct('Beta', 'B-1', 'North', null, 'Haifa')];

describe('Account: an external ID nobody fills, and an account number that does the work', () => {
  it('the old list puts the external ID first because it is one; the ranked list leaves a field no record holds out', () => {
    expect(oldList(ACCOUNT, 1)[0]).toMatchObject({ fields: ['Ext_Id__c'], strategy: 'externalId' });
    const now = newList(ACCOUNT, ACC_SRC, ACC_TGT, 1);
    expect(now.list.map(s => s.fields[0])).not.toContain('Ext_Id__c');
    // AccountNumber names 3 of 4 alone in the source (one account has none) and all 3 of the target
    expect(now.list[0]).toMatchObject({ fields: ['AccountNumber'], score: 75, strategy: 'field' });
    expect(now.list[1]).toMatchObject({ fields: ['Name'], score: 33 });   // Acme twice in a target of three
  });
  it('an external ID the records do hold is first, with the external-ID strategy and an exact comparison', () => {
    const fill = rs => rs.map((r, i) => ({ ...r, Ext_Id__c: 'X' + i }));
    const now = newList(ACCOUNT, fill(ACC_SRC), fill(ACC_TGT), 1);
    expect(now.list[0]).toMatchObject({ fields: ['Ext_Id__c'], strategy: 'externalId', normalize: {}, score: 100, why: 'external ID — built for cross-org identity', sig: 'externalId:Ext_Id__c' });
  });
  it('two fields: the name with what tells the two Acmes apart; the old list offers the empty external ID with the name', () => {
    expect(oldList(ACCOUNT, 2)[0].fields).toEqual(['Name', 'Ext_Id__c']);
    const now = newList(ACCOUNT, ACC_SRC, ACC_TGT, 2);
    expect(now.list.length).toBeGreaterThan(0);
    expect(now.list[0].score).toBe(100);
    expect(now.list[0].fields[0]).toBe('Name');
    expect(now.list.some(s => s.fields.includes('Ext_Id__c'))).toBe(false);
  });
  it('the candidates: no field Salesforce fills itself, no number, the parent account by its name', () => {
    const names = candsOf(ACCOUNT).map(c => c.name);
    expect(names).toEqual(['Ext_Id__c', 'Name', 'AccountNumber', 'Site', 'Phone', 'Website', 'BillingCity', 'Parent.Name']);
    expect(candsOf(ACCOUNT).find(c => c.name === 'Ext_Id__c').kind).toBe('external ID');
    expect(candsOf(ACCOUNT).find(c => c.name === 'Name').kind).toBe('name');
    expect(candsOf(null)).toEqual([]);
  });
});

// ── a custom child with a date and a parent ──────────────────────────────────────────────────────────────────────
const VISIT = [
  f('Id', 'id'), f('Name', 'string', { nameField: true, autoNumber: true, createable: false }),
  f('Visit_Date__c', 'date'), f('Score__c', 'double'), f('Reason__c', 'string'), f('Notes__c', 'textarea', { length: 32000 }),
  f('Patient__c', 'reference', { relationshipName: 'Patient__r', referenceTo: ['Contact'], nillable: false }),
  f('Total__c', 'currency', { calculated: true, createable: false }), f('Done__c', 'boolean'), f('Stage__c', 'picklist'),
  f('CreatedDate', 'datetime', { createable: false }), f('LastActivityDate', 'date', { createable: false }),
];
const visit = (n, patient, date, reason, score) => ({ Id: 'v' + n, Name: 'V-' + n, Visit_Date__c: date, Score__c: score, Reason__c: reason, Patient__r: { Name: patient } });
const VISITS = [
  visit(1, 'Dana Levi', '2026-01-05', 'Checkup', 7), visit(2, 'Dana Levi', '2026-02-09', 'Checkup', 8), visit(3, 'Dana Levi', '2026-03-02', 'Follow-up', 7.5),
  visit(4, 'Omer Paz',  '2026-01-05', 'Checkup', 6), visit(5, 'Omer Paz',  '2026-02-09', 'Follow-up', 9),
];

describe('a custom child with a date and a parent (the object\'s own key, in the builder)', () => {
  it('the builder ranks the fields its rule can hold: text and the parent by name - an autonumber name and the date are not candidates', () => {
    expect(candsOf(VISIT).map(c => c.name)).toEqual(['Reason__c', 'Patient__r.Name']);
    expect(candsOf(VISIT).find(c => c.name === 'Patient__r.Name')).toMatchObject({ label: 'Patient__c (by name)', type: 'reference', kind: '' });
  });
  it('old: the one text field, and one pair because it can be built; new: the same keys, with what they are worth', () => {
    expect(oldList(VISIT, 1).map(s => s.fields[0])).toEqual(['Reason__c']);
    expect(oldList(VISIT, 2).map(s => s.fields.join('+'))).toEqual(['Reason__c+Patient__r.Name']);
    const one = newList(VISIT, VISITS, VISITS, 1);
    expect(one.list.map(s => `${s.fields[0]}:${s.score}`)).toEqual(['Reason__c:0']);   // it names no visit alone, and the list says so
    const two = newList(VISIT, VISITS, VISITS, 2);
    // Dana has two checkups, so the pair names 3 of 5 visits alone: the score says the key is weak instead of a list that looks fine
    expect(two.list.map(s => `${s.fields.join('+')}:${s.score}`)).toEqual(['Reason__c+Patient__r.Name:60']);
  });
  it('the records of the target are read by the target\'s names (the field mapping) and ranked under the source\'s', () => {
    const tgt = recordsAs([{ Id: 't1', Why__c: 'Checkup', Person__r: { Name: 'Dana Levi' } }], [['Reason__c', 'Why__c'], ['Patient__r.Name', 'Person__r.Name']]);
    expect(tgt).toEqual([{ Id: 't1', Reason__c: 'Checkup', 'Patient__r.Name': 'Dana Levi' }]);
    const r = rank(VISITS, tgt, candsOf(VISIT), { depth: 2 });
    expect(r.combos[0].cross.ambiguous + r.combos[0].cross.matchedUnique).toBeGreaterThan(0);   // the renamed fields meet
    expect(recordsAs(null, null)).toEqual([]);
  });
});

describe('the same child as a PARENT outside the deployment: a date or a number in its key', () => {
  const cands = parentCands(VISIT, new Set(['Name', 'Visit_Date__c', 'Reason__c']));
  it('text leads; a date and a number are offered as later fields; what the engine cannot compare stays out', () => {
    expect(cands.map(c => `${c.name}${c.later ? ':' + c.later : ''}`)).toEqual(['Name', 'Reason__c', 'Score__c:number', 'Visit_Date__c:date']);
    // not offered: the parent's own parent by name, a formula, a long text, a checkbox, a picklist, the dates Salesforce fills
    for (const out of ['Patient__c', 'Patient__r.Name', 'Total__c', 'Notes__c', 'Done__c', 'Stage__c', 'CreatedDate', 'LastActivityDate']) expect(cands.map(c => c.name)).not.toContain(out);
    expect(cands.find(c => c.name === 'Score__c').inTgt).toBe(false);
    expect(cands.find(c => c.name === 'Visit_Date__c').inTgt).toBe(true);
    expect(parentCands(VISIT, null).every(c => c.inTgt)).toBe(true);
    expect(parentCands(null, null)).toEqual([]);
  });
  it('an external ID that is a number is a later field too: the target is asked with quoted text', () => {
    const c = parentCands([f('Name', 'string', { nameField: true }), f('Legacy_No__c', 'double', { externalId: true, unique: true }), f('Code__c', 'string', { externalId: true })], null);
    expect(c.map(x => `${x.name}:${x.why}:${x.later}`)).toEqual(['Code__c:external ID:', 'Legacy_No__c:external ID:number', 'Name:name:']);
  });
  it('the ranking never offers a date alone, and a combination has a text field in front', () => {
    const recs = VISITS.map(v => ({ ...v, Name: v.Patient__r.Name }));   // a parent named after a person, told apart by the date
    const C = [{ name: 'Name', kind: 'name' }, { name: 'Reason__c', kind: '' }, { name: 'Visit_Date__c', kind: '', later: true }, { name: 'Score__c', kind: '', later: true }];
    const r = rank(recs, recs, C, { depth: 3 });
    expect(r.singles.map(k => k.fields[0])).toEqual(['Name', 'Reason__c']);   // Score__c names all 5 alone and is still not a key alone
    expect(r.combos.map(k => `${k.fields.join('+')}:${k.score}`)).toEqual(['Name+Score__c:100', 'Name+Visit_Date__c:100', 'Reason__c+Score__c:100', 'Name+Reason__c:60', 'Reason__c+Visit_Date__c:60']);
    expect(r.combos.every(k => k.fields[0] === 'Name' || k.fields[0] === 'Reason__c')).toBe(true);
    expect(r.combos.some(k => k.fields.every(x => x === 'Visit_Date__c' || x === 'Score__c'))).toBe(false);
    // the same candidates without the mark: the date-and-number pair is a key like any other (the builder's rule compares in memory)
    const free = rank(recs, recs, C.map(c => ({ name: c.name, kind: c.kind })), { depth: 3 });
    expect(free.singles[0]).toMatchObject({ fields: ['Score__c'], score: 100 });
  });
  it('a key is saved with a text field in front; a key of dates and numbers only is refused', () => {
    expect(keyOrder(['Visit_Date__c', 'Name', 'Score__c'], cands)).toEqual(['Name', 'Visit_Date__c', 'Score__c']);
    expect(keyOrder(['Name', 'Visit_Date__c'], cands)).toEqual(['Name', 'Visit_Date__c']);
    expect(keyOrder(['Visit_Date__c', 'Score__c'], cands)).toBe(null);
    expect(keyOrder([], cands)).toBe(null);
  });
  it('the window: the first field lists text only, the ranking is told which fields are later, and a date in front is refused with what to do', () => {
    expect(DV).toContain("const cands = sftkParentKeyCandidates(desc.fields, tDesc ? tgtNames : null);");
    expect(DV).toContain("cands.filter(f => (strategy !== 'externalId' || f.ext) && (!f.later || f.name === chosen))");
    expect(DV).toContain("sample.flds.map(f => ({ name: f.name, kind: f.why, later: !!f.later })), { depth: kind === 'combo' ? 3 : 1 })");
    expect(DV).toContain('const fields = sftkParentKeyOrder(picked, cands) || picked;');
    expect(DV).toContain('Pick a text field as the first field');
    expect(DV).toContain('A date or a number can be the second or third field of a Composite key, not the first');
  });
  it('the engine reads a later field of a parent\'s key as text in every place a parent is found (what the rule above rests on)', () => {
    const BG = readFileSync(new URL('../background.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const RC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const TR = readFileSync(new URL('../studio-transfer.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const SC = readFileSync(new URL('../studio-scan.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const asText = "if (v == null || v === '') return null; parts.push(String(v)); }";
    expect(BG.split(asText).length - 1).toBe(2);   // the run's lookup bridge and the parents brought along
    expect(RC).toContain(asText);                   // the update path
    expect(TR).toContain(asText);                   // the dry run
    expect(SC).toContain("const parts = mfs.map(mf => (parent[mf] == null ? '' : String(parent[mf])));");   // the scan's compare
    // and the target is asked by the FIRST field with quoted values - why a date or a number cannot lead
    expect(BG).toContain("const r = await q(tgtOrgUrl, tgtSid, `SELECT Id, ${mFields.join(', ')} FROM ${refObj} WHERE ${mFields[0]} IN (${list})`);");
    expect(RC).toContain("query: `SELECT Id, ${rp.matchFields.join(', ')} FROM ${rp.parentObj} WHERE ${rp.matchFields[0]} IN (${lit})` });");
  });
});

describe('the ranking: four fields, and nothing changed for the keys it ranked before', () => {
  it('a key of four fields is offered only when each of the four earns its place', () => {
    const C = ['A', 'B', 'C', 'D'].map(name => ({ name, kind: '' }));
    const recs = [];
    for (let i = 0; i < 16; i++) recs.push({ A: 'a' + (i & 1), B: 'b' + ((i >> 1) & 1), C: 'c' + ((i >> 2) & 1), D: 'd' + ((i >> 3) & 1) });
    const r3 = rank(recs, recs, C, { depth: 3 });
    expect(r3.combos).toEqual([]);                                   // no three of them name a record alone
    const r4 = rank(recs, recs, C, { depth: 4 });
    expect(r4.combos.map(k => k.fields.join(''))).toEqual(['ABCD']);
    expect(r4.combos[0].score).toBe(100);
    expect(rank(recs, recs, C, { depth: 9 }).combos.length).toBe(1);   // 4 is the most
    expect(fromRank(r4, 4, C).list[0]).toMatchObject({ fields: ['A', 'B', 'C', 'D'], strategy: 'composite', tiered: true, score: 100 });
    const f3 = fromRank(r4, 3, C);   // three fields asked of a ranking that holds none: the keys of fewer fields, with the ranking's own scores
    expect(f3.list).toEqual([]);
    expect(f3.fewer.map(s => `${s.fields.join('+')}:${s.score}`)).toEqual(['A:0', 'B:0', 'C:0']);
  });
  it('nothing to rank gives nothing to list', () => {
    expect(fromRank(null, 2, null)).toEqual({ list: [], fewer: [], best: null });
    expect(fromRank(rank([], [], candsOf(CONTACT), { depth: 2 }), 2, candsOf(CONTACT))).toEqual({ list: [], fewer: [], best: null });
  });
});

describe('the builder\'s window', () => {
  it('the list is the ranking; the list built from the fields is the fallback, and it says so with what to do', () => {
    expect(M).toContain('let cands = sftkCandidatesToMeasure(sftkMatchKeyCandidates(desc?.fields || []).filter(inTgt), 30, 6);');
    expect(M).toContain('const view = ranked ? sftkSuggestionsFromRank(ranked, n, sample.cands) : null;');
    expect(M).toContain("if (boxEl) { boxEl.innerHTML = suggestListHtml(); wireSuggestRows(); _rankSuggest(); }");
    expect(M).toContain("if (matchSuggestOpen) { wireSuggestRows(); _rankSuggest(); }");
    expect(M).toContain("if (matchRankInfo && matchRankInfo.state !== 'schema') return;");
    expect(M).toContain("if (matchRankInfo.state === 'schema') _autoGradeTop();");
    expect(M).toContain('const _rankRead = () => _rankSample || (_rankSample = (async () => {');   // one read per org for the window
    expect(M).toContain('})().catch(e => { _rankSample = null; throw e; }));');                    // a failed read is tried again
  });
  it('a ranked row keeps the ranking\'s score through a grade; only another, weaker target lowers it', () => {
    expect(rowScore(80, null)).toBe(80);
    expect(rowScore(80, 95)).toBe(80);
    expect(rowScore(80, 40)).toBe(40);
    expect(M).toContain('if (s.ranked) s.score = bldRankedRowScore(s.rankScore,');
    expect(M).toContain('suggestions.forEach(s => { if (s.ranked) s.score = s.rankScore; else delete s.score; });');
  });
  it('the sentences above the list', () => {
    const w = { obj: 'Contact', src: 'Prod' };
    expect(notes(null, w)).toEqual([]);
    expect(notes({ state: 'reading' }, w)).toEqual([]);
    expect(notes({ state: 'ranked' }, w)).toEqual(['Ranked on the records of both orgs: the score is the share of records a key names alone, in the weaker org.']);
    expect(notes({ state: 'ranked', capped: true }, w)[0]).toContain('(the first 2,000 of each org)');
    const only = notes({ state: 'ranked', tgtErr: 'UAT is not open — open it in a Chrome tab, then close this list and open it again (💡 Try another rule) to measure both orgs' }, w);
    expect(only[0]).toBe('Ranked on the records of Prod only: UAT is not open — open it in a Chrome tab, then close this list and open it again (💡 Try another rule) to measure both orgs.');
    const none = notes({ state: 'ranked', none: true, depth: 3, best: { label: 'Name', score: 67 } }, w);
    expect(none[1]).toBe('No combination of 3 fields names more records alone than Name does on its own (67/100): a key of fewer fields does as well. The best of them are listed — choose a smaller number above to see every key of that size.');
    const apart = notes({ state: 'ranked', apart: ['Photo URL'] }, w);
    expect(apart[1]).toBe('Left out: Photo URL — unique in each org, but no value of it is in both orgs, so no record would be matched by it. To use one anyway, pick it in the rule above.');
    expect(notes({ state: 'ranked', apart: ['A', 'B', 'C', 'D', 'E'] }, w)[1]).toContain('Left out: A, B, C and 2 more — ');
    expect(notes({ state: 'schema', why: 'the records could not be read (session expired)', fix: 'Check that both orgs are open in Chrome tabs, then press 💡 Try another rule again.' }, w))
      .toEqual(['This list is built from the fields of Contact, not ranked on its records: the records could not be read (session expired). Check that both orgs are open in Chrome tabs, then press 💡 Try another rule again.']);
  });
});

// ── review of 2026-12-12 ─────────────────────────────────────────────────────────────────────────────────────────
describe('review: what the window says is true, and what it tells the user to do works', () => {
  it('no key of three fields: the sentence names the best key of FEWER fields, not the best single field a three-field key does beat', () => {
    const C = ['Name', 'Email', 'Phone'].map(name => ({ name, kind: '' }));
    const recs = [{ Name: 'Dana', Email: 'a@x', Phone: '1' }, { Name: 'Dana', Email: 'b@x', Phone: '1' }, { Name: 'Omer', Email: 'b@x', Phone: '2' }, { Name: 'Noa', Email: 'c@x', Phone: '2' }];
    const r = rank(recs, recs, C, { depth: 3 });
    const v = fromRank(r, 3, C);
    expect(v.list).toEqual([]);
    expect(v.best).toEqual({ fields: ['Email'], score: 50 });               // the best single field: 50
    expect(v.fewer[0]).toMatchObject({ fields: ['Email', 'Name'], score: 100 });   // and all three together name every record alone - more than 50
    expect(M).toContain('const none = n > 1 && !view.list.length, top = none ? rows[0] : view.best;');
    expect(notes({ state: 'ranked', none: true, depth: 3, best: { label: 'Email + Name', score: 100, n: 2 } }, { obj: 'Contact', src: 'Prod' })[1])
      .toBe('No combination of 3 fields names more records alone than Email + Name does (100/100): a key of fewer fields does as well. The best of them are listed — choose a smaller number above to see every key of that size.');
  });
  it('an object with more than 30 text fields still has its lookups by name, its dates and its numbers measured', () => {
    const many = [f('Name', 'string', { nameField: true })];
    for (let i = 0; i < 34; i++) many.push(f('T' + String(i).padStart(2, '0') + '__c', 'string'));
    many.push(f('AccountId', 'reference', { relationshipName: 'Account', referenceTo: ['Account'] }), f('Birthdate', 'date'));
    const b = candsOf(many);
    expect(b.slice(0, 30).some(c => c.name === 'Account.Name')).toBe(false);          // what the plain first 30 did
    const kept = toMeasure(b, 30, 6);
    expect(kept.length).toBe(30);
    expect(kept.map(c => c.name)).toContain('Account.Name');
    expect(kept[0].name).toBe('Name');
    const pc = parentCands(many, null);
    expect(pc.slice(0, 30).some(c => c.name === 'Birthdate')).toBe(false);
    expect(toMeasure(pc, 30, 8).map(c => c.name)).toContain('Birthdate');
    // nothing is dropped below the cap, the order is kept, and room is only kept for what is there
    expect(toMeasure(b.slice(0, 5), 30, 6)).toEqual(b.slice(0, 5));
    expect(toMeasure([{ name: 'A' }, { name: 'D', later: true }, { name: 'B' }], 2, 1).map(c => c.name)).toEqual(['A', 'D']);
    expect(toMeasure([{ name: 'D1', later: true }, { name: 'D2', later: true }, { name: 'A' }], 3, 1).map(c => c.name)).toEqual(['D1', 'D2', 'A']);
    expect(toMeasure(null, 30, 6)).toEqual([]);
    expect(DV).toContain("const flds = (typeof sftkCandidatesToMeasure === 'function') ? sftkCandidatesToMeasure(inT, 30, 8) : inT.slice(0, 30);");
  });
  it('a target opened after the window: the next opening of the list reads it (the session is asked for again, the one-org sample is not kept)', () => {
    expect(M).toContain("const sS = await _now(_editingProfile?.sourceOrg || '', sess), tS = await _now(tgtUrl, tgtSess);");
    expect(M).toContain('if (tgtErr) _rankSample = null;');
    expect(M).toContain('else if (!tS?.sid) tgtErr = ');
    expect(M).not.toContain('press 💡 Try another rule again');   // the button closes the list first: the sentence says close and open
  });
});
