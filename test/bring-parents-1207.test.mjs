// Owner 2026-12-07, on a Contact that landed in the target without its Account: "because the contact record is part
// of the tree, if its account is missing, we should offer him before in the parents sync. so we are missing a step
// there maybe/?" — and, asked to choose between a gate on the parents card and the run inserting them: "Bring them
// along". A run now writes the parents OUTSIDE the deployment that its own records point at and the target does not
// have, before those records, and says so in its confirmation.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const eng = extractFunctions('background.js', ['sftkOutsideParentsPlan', 'sftkBringSteps', 'sftkBringableParent',
  'sftkEffectiveLookupResolutions', 'sftkLookupDefaultStrategy']);
const page = extractFunctions('studio-reconcile.js', ['sftkBringLegs', 'sftkBringPlanLines', 'sftkBringPiiNotes', 'sftkBringBlockHtml', 'sftkProbeVerdict']);
const BG = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
const RC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
const SRC = 'https://src.my.salesforce.com', TGT = 'https://tgt.my.salesforce.com';
const f = (name, type, x) => ({ name, label: name, type, createable: true, nillable: true, referenceTo: [], ...x });
const ref = (name, to) => f(name, 'reference', { referenceTo: [to], relationshipName: name.replace(/Id$|__c$/, '') });
const C1 = '003000000000001AAA', C2 = '003000000000002AAA', A1 = '001000000000001AAA', A2 = '001000000000002AAA', R1 = 'a01000000000001AAA', U1 = '005000000000001AAA';

// a small pair of orgs: describe per object, rows per org and object
function orgs(o) {
  const calls = [];
  globalThis.API_VERSION = 'v62.0';
  globalThis.sftkPiiMaskAnchorMap = async () => ({ map: null });
  globalThis.sfRestGet = async (org, sid, path) => {
    const obj = /sobjects\/(\w+)\/describe/.exec(path)[1];
    const d = ((org === SRC ? o.srcDesc : o.tgtDesc) || {})[obj];
    return d ? { createable: d.createable !== false, fields: d.fields || d } : { error: 'NOT_FOUND' };
  };
  globalThis.sfQueryAll = async (org, sid, soql) => {
    calls.push([org === SRC ? 'src' : 'tgt', soql]);
    const obj = / FROM (\w+) /.exec(soql)[1];
    const rows = ((org === SRC ? o.src : o.tgt) || {})[obj] || [];
    const idIn = /WHERE Id IN \(([^)]*)\)/.exec(soql);
    if (idIn) { const ids = idIn[1].split(',').map(x => x.replace(/'/g, '')); return { records: rows.filter(r => ids.includes(r.Id)) }; }
    const by = /WHERE (\w+) IN \(([^)]*)\)/.exec(soql);
    const vals = by[2].split("','").map(x => x.replace(/^'|'$/g, ''));
    return { records: rows.filter(r => vals.includes(String(r[by[1]]))) };
  };
  return calls;
}
afterEach(() => { for (const k of ['API_VERSION', 'sfRestGet', 'sfQueryAll', 'sftkPiiMaskAnchorMap']) delete globalThis[k]; });

const contactDesc = [f('Id', 'id'), f('LastName', 'string'), ref('AccountId', 'Account'), ref('Keeper__c', 'User')];
const accountDesc = [f('Id', 'id'), f('Name', 'string'), ref('Region__c', 'Region__c'), ref('ParentId', 'Account')];
const regionDesc = [f('Id', 'id'), f('Name', 'string')];
const plan = (legs, tree) => eng.sftkOutsideParentsPlan({}, legs, tree, SRC, 's', TGT, 't');

describe('which outside parents a run brings along', () => {
  it('the Account a ticked Contact points at, when the target has no Account of that name', async () => {
    orgs({ srcDesc: { Contact: contactDesc, Account: accountDesc }, tgtDesc: { Account: accountDesc },
      src: { Contact: [{ Id: C1, AccountId: A1 }, { Id: C2, AccountId: A1 }], Account: [{ Id: A1, Name: 'Shelter Org' }] }, tgt: { Account: [{ Id: 'x', Name: 'Other' }] } });
    const r = await plan([{ objType: 'Contact', recordIds: [C1, C2] }], ['Contact']);
    expect(r.steps).toEqual([{ refObj: 'Account', ids: [A1], level: 1, by: 'Name', neededBy: [{ obj: 'Contact', field: 'AccountId', n: 2 }] }]);
    expect(r.notes).toEqual([]);
  });
  it('nothing when the target has it, when the object is in the deployment, or when the lookup is set to stay empty', async () => {
    const o = { srcDesc: { Contact: contactDesc, Account: accountDesc }, tgtDesc: { Account: accountDesc },
      src: { Contact: [{ Id: C1, AccountId: A1 }], Account: [{ Id: A1, Name: 'Shelter Org' }] }, tgt: { Account: [{ Id: 'x', Name: 'Shelter Org' }] } };
    orgs(o);
    expect((await plan([{ objType: 'Contact', recordIds: [C1] }], ['Contact'])).steps).toEqual([]);
    orgs({ ...o, tgt: {} });
    expect((await plan([{ objType: 'Contact', recordIds: [C1] }], ['Account', 'Contact'])).steps).toEqual([]);
    expect((await plan([{ objType: 'Contact', recordIds: [C1], lookupResolutions: { AccountId: { strategy: 'skip' } } }], ['Contact'])).steps).toEqual([]);
  });
  it('never a user, a group or a record type: they are set up in an org, not copied into it', async () => {
    const calls = orgs({ srcDesc: { Contact: contactDesc }, src: { Contact: [{ Id: C1, Keeper__c: U1 }] }, tgt: {} });
    const r = await plan([{ objType: 'Contact', recordIds: [C1] }], ['Contact', 'Account']);
    expect(r.steps).toEqual([]);
    expect(calls.some(c => / FROM User /.test(c[1]))).toBe(false);
    for (const o of ['User', 'Group', 'RecordType', 'Profile', 'Pricebook2']) expect(eng.sftkBringableParent(o)).toBe(false);
    for (const o of ['Account', 'Product2', 'animalshelters__Animal__c']) expect(eng.sftkBringableParent(o)).toBe(true);
  });
  it('a parent of a parent goes in first', async () => {
    orgs({ srcDesc: { Contact: contactDesc, Account: accountDesc, Region__c: regionDesc }, tgtDesc: { Account: accountDesc, Region__c: regionDesc },
      src: { Contact: [{ Id: C1, AccountId: A1 }], Account: [{ Id: A1, Name: 'Shelter Org', Region__c: R1 }], Region__c: [{ Id: R1, Name: 'North' }] }, tgt: {} });
    const r = await plan([{ objType: 'Contact', recordIds: [C1] }], ['Contact']);
    expect(r.steps.map(s => [s.refObj, s.ids, s.level])).toEqual([['Region__c', [R1], 2], ['Account', [A1], 1]]);
    expect(r.steps[0].neededBy).toEqual([{ obj: 'Account', field: 'Region__c', n: 1 }]);
  });
  it('a parent with no value in the field it is found by is not brought, and the note says what to do', async () => {
    orgs({ srcDesc: { Contact: contactDesc, Account: accountDesc }, tgtDesc: { Account: accountDesc },
      src: { Contact: [{ Id: C1, AccountId: A1 }, { Id: C2, AccountId: A2 }], Account: [{ Id: A1, Name: null }, { Id: A2, Name: 'Shelter Org' }] }, tgt: {} });
    const r = await plan([{ objType: 'Contact', recordIds: [C1, C2] }], ['Contact']);
    expect(r.steps.map(s => s.ids)).toEqual([[A2]]);
    expect(r.notes.join(' ')).toMatch(/Account: 1 record\(s\) that Contact\.AccountId points at have no Name.*Fill Name on them in the source, or choose another field/);
  });
  it('an object this user cannot create in the target is not brought, and the note says what to do', async () => {
    orgs({ srcDesc: { Contact: contactDesc, Account: accountDesc }, tgtDesc: { Account: { createable: false, fields: accountDesc } },
      src: { Contact: [{ Id: C1, AccountId: A1 }], Account: [{ Id: A1, Name: 'Shelter Org' }] }, tgt: {} });
    const r = await plan([{ objType: 'Contact', recordIds: [C1] }], ['Contact']);
    expect(r.steps).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/this user cannot create Account there.*Ask for the permission to create Account in the target, or create them there by hand\./);
  });
  it('more than 2,000 records to bring: that object is left to the parents card, with the way there', async () => {
    const accts = Array.from({ length: 2001 }, (_, i) => ({ Id: '001' + String(i).padStart(12, '0') + 'AAA', Name: 'Acct ' + i }));
    const cons = accts.map((a, i) => ({ Id: '003' + String(i).padStart(12, '0') + 'AAA', AccountId: a.Id }));
    orgs({ srcDesc: { Contact: contactDesc, Account: accountDesc }, tgtDesc: { Account: accountDesc }, src: { Contact: cons, Account: accts }, tgt: {} });
    const r = await plan([{ objType: 'Contact', recordIds: cons.map(c => c.Id) }], ['Contact']);
    expect(r.steps).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/Account: 2,001 record\(s\) that Contact\.AccountId points at are not in the target.*more than 2,000.*Deploy Account first from "Start with parents first", then run this again\./);
  });
  it('the steps are ordered deepest first, then by name', () => {
    const found = new Map([['B', { ids: new Set(['1']), level: 1, neededBy: new Map([['X.B__c', 3]]), by: 'Name' }], ['A', { ids: new Set(['2']), level: 2, neededBy: new Map(), by: 'Code__c' }], ['Z', { ids: new Set(), level: 3, neededBy: new Map(), by: 'Name' }]]);
    expect(eng.sftkBringSteps(found).map(s => s.refObj)).toEqual(['A', 'B']);
    expect(eng.sftkBringSteps(found)[1].neededBy).toEqual([{ obj: 'X', field: 'B__c', n: 3 }]);
  });
});

describe('the engine links to a parent an earlier step of the same run wrote', () => {
  it('such a parent is not looked up by its key again, counted as unresolved, or a reason to stop', () => {
    expect(BG).toContain("return !!(idMap[v] || (probeEarlier && probeEarlier[v]) || known[v]");
    expect(BG).toContain("recs.filter(r => r[fieldName] && typeof r[fieldName] === 'string' && !filled(r)).map(r => r[fieldName])");
    expect(BG).toContain("case 'SF_OUTSIDE_PARENTS_PLAN': {");
  });
});

describe('what the run says and does about them', () => {
  const steps = [{ refObj: 'Account', ids: [A1], level: 1, by: 'Name', neededBy: [{ obj: 'Contact', field: 'AccountId', n: 2 }] },
    { refObj: 'Product2', ids: ['a', 'b'], level: 1, by: 'ProductCode', neededBy: [{ obj: 'Case', field: 'ProductId', n: 1 }, { obj: 'Asset', field: 'Product2Id', n: 4 }] }];
  it('the legs: every record the run inserts, per object', () => {
    const onePass = { ins: { '': new Set(['r1', 'r2']) } };
    const acts = [{ node: { objectType: 'Contact', lookupResolutions: { X: 1 } }, groupA: ['c1'], groupB: ['c2', 'c1'], groupC: [] }, { node: { childSObject: 'Case' }, groupA: [], groupB: [], groupC: [] }];
    expect(page.sftkBringLegs({ lookupResolutions: null }, 'Account', onePass, acts)).toEqual([
      { objType: 'Account', lookupResolutions: null, recordIds: ['r1', 'r2'] }, { objType: 'Contact', lookupResolutions: { X: 1 }, recordIds: ['c1', 'c2'] }]);
    expect(page.sftkBringLegs({}, 'Account', { ins: { '': new Set() } }, [])).toEqual([]);
  });
  it('one line per object: how many, what points at them, what they were looked up by', () => {
    expect(page.sftkBringPlanLines(steps)).toEqual([
      'Insert 1 Account — Contact.AccountId points at it (looked up by Name)',
      'Insert 2 Product2 — Case.ProductId, Asset.Product2Id point at them (looked up by ProductCode)']);
  });
  it('the block names them, says they roll back with the run, and carries every note; nothing to say is no block', () => {
    const html = page.sftkBringBlockHtml({ steps, notes: ['<b>note</b>'] }, 'Target <1>', x => String(x).replace(/</g, '&lt;'));
    expect(html).toContain('Brought along first — parents outside this deployment that Target &lt;1> does not have');
    expect(html).toContain('Insert 1 Account — Contact.AccountId points at it (looked up by Name)');
    expect(html).toContain('↩ Roll back takes them back with the run');
    expect(html).toContain('⚠ &lt;b>note&lt;/b>');
    expect(page.sftkBringBlockHtml({ steps: [], notes: [] }, 'T', x => x)).toBe('');
  });
  it('a deployment that blends data says when a brought object has no rule, with what to do', () => {
    expect(page.sftkBringPiiNotes(steps, { 'Contact.Email': {}, 'product2.Name': {} })).toEqual([
      'Account: this deployment blends data, and none of its rules is for Account — the 1 record(s) brought along are written with their real values. To blend them, add Account to the deployment and set its rules there, then run again.']);
    expect(page.sftkBringPiiNotes(steps, null)).toEqual([]);
  });
  it('the run asks before the confirmation, writes them before the root, and puts them in the restore point', () => {
    const ask = RC.indexOf("type: 'SF_OUTSIDE_PARENTS_PLAN'"), dlg = RC.indexOf('const bringBlock = sftkBringBlockHtml(bring'), step = RC.indexOf('// ── 2b. The parents this run brings along'), root = RC.indexOf('// ── 3. Push missing (insert)');
    expect(ask).toBeGreaterThan(0);
    expect(dlg).toBeGreaterThan(ask);
    expect(step).toBeGreaterThan(dlg);
    expect(root).toBeGreaterThan(step);
    expect(RC).toContain("bp.tree = { objectType: st.refObj, where: '', recordIds: st.ids, children: [] };");
    expect(RC).toContain("...bring.steps.map((x, i) => ({ objType: x.refObj, depth: i - bring.steps.length, mode: 'insert' }))");
    // an object the run brings along is no longer a reason for the "guaranteed to fail" stop
    expect(RC).toContain('const _doomed = ((_gap && _gap.doomed) || []).filter(o => !bringObjs.has(o))');
    // a dry run checks them too, and counts them
    expect(RC).toContain('for (const st of bring.steps) probeExpected[st.refObj] = (probeExpected[st.refObj] || 0) + st.ids.length;');
  });
});

describe('a dry run of a record whose parent the same run writes first', () => {
  it('is not said to have a refused parent: it could not be checked, the real run writes it, and the way to check it is named', () => {
    const v = page.sftkProbeVerdict({ probed: 2, would: 1, refused: 0, cascade: 1, earlier: 1, unreached: 0 }, { selected: 2 }).verdict;
    expect(v).toBe('1 of 2 would be written — 1 not checked (it points at a record this run writes first; a dry run rolls that record back, so it could not be checked — the real run writes it after it. To have it checked too, deploy that parent first and run the dry run again)');
    expect(v).not.toMatch(/would be refused|would not/);
  });
  it('a child of a refused parent keeps its own words, beside it', () => {
    const v = page.sftkProbeVerdict({ probed: 6, would: 1, refused: 1, cascade: 4, earlier: 3, unreached: 0 }, { selected: 6 }).verdict;
    expect(v).toContain('2 would not: 1 refused, 1 not checked (their parent would be refused, so a real run leaves them out too), 3 not checked (they point at a record this run writes first');
    expect(page.sftkProbeVerdict({ probed: 3, would: 1, refused: 1, cascade: 1, unreached: 0 }, { selected: 3 }).verdict)
      .toBe('1 of 3 would be written — 2 would not: 1 refused, 1 not checked (their parent would be refused, so a real run leaves them out too)');
  });
  it('the run hands the count over, and a run of the root alone says what follows the parents', () => {
    expect(RC).toContain('earlier: t.earlier + (a.earlier || 0),');
    expect(RC).toContain("planLines.push(`Then: insert ${onePass.ins[''].size} ${objType}, connected to the parents above`);");
    expect(RC).toContain('brought along from outside this deployment: ${bringNeed(st)}');
  });
});

