// backlog 2026-12-01: "how do i know if we support data deployments of contact roles … price books … etc".
// bldObjectSupport says what a data deployment can do with an object (yes / note / no, a reason, what to do), and
// the deployment builder shows it as a badge where an object is picked: the root list, "+ Add child relationship",
// and the header of a node.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const B = read('studio-builder.js');
const { bldObjectSupport: sup, bldObjectSupportBadge: badge, bldObjectList, bldRankObjects } =
  extractFunctions('studio-builder.js', ['bldObjectSupport', 'bldObjectSupportBadge', 'bldObjectList', 'bldRankObjects']);
const { sftkBringableParent } = extractFunctions('background.js', ['sftkBringableParent']);
const { sftkLookupDefaultStrategy } = extractFunctions('sftk-matching.js', ['sftkLookupDefaultStrategy']);
const ok = name => ({ name, queryable: true, createable: true, updateable: true, deletable: true });
const setOf = n => [...B.slice(B.indexOf('function bldObjectSupport(')).match(new RegExp(`const ${n} = new Set\\(\\[([^\\]]+)\\]\\)`))[1].matchAll(/'([^']+)'/g)].map(m => m[1]);

describe('bldObjectSupport', () => {
  it('an object the API reads, creates, updates and deletes is plainly supported', () => {
    for (const n of ['Account', 'Contact', 'Opportunity', 'Product2', 'Invoice__c', 'ns__Thing__c', 'Settings__c'])
      expect(sup(ok(n)), n).toEqual({ level: 'yes', reason: '', todo: '' });
    expect(sup(null).level).toBe('yes'); expect(sup({}).level).toBe('yes');
    expect(sup({ name: 'Account' }).level).toBe('yes');   // a flag that was not read claims nothing
  });
  it('contact roles and objects with no name are supported with a note about the key', () => {
    for (const n of ['OpportunityContactRole', 'AccountContactRole', 'CaseContactRole', 'ContractContactRole', 'CampaignMember', 'Case', 'Task', 'Event', 'CaseComment', 'OrderItem']) {
      const r = sup(ok(n));
      expect(r.level, n).toBe('note');
      expect(r.reason).toContain('no name that identifies a record in both orgs');
      expect(r.todo).toContain('🎯 Pick Records > Matching');
    }
  });
  it('price books and their entries say what the engine does with them', () => {
    const pbe = sup(ok('PricebookEntry')), pb = sup(ok('Pricebook2'));
    expect(pbe.level).toBe('note'); expect(pb.level).toBe('note');
    expect(pbe.reason).toContain('As a child of Product2 it is matched by its product and its price book together');
    expect(pbe.todo).toContain('Add it as a child of Product2');
    expect(pb.reason).toContain('A run never creates a price book on its own');
    expect(sftkBringableParent('Pricebook2')).toBe(false);   // what that sentence stands on
    expect(read('studio-scan.js')).toContain('is a junction-like object (PricebookEntry: Name is the');
  });
  it('files and attachments are not deployed as objects, and the way that works is named', () => {
    for (const n of ['ContentVersion', 'ContentDocument', 'ContentDocumentLink']) {
      const r = sup(ok(n));
      expect(r.level, n).toBe('no'); expect(r.todo).toContain('📎 Files'); expect(r.todo).toContain('35 MB'); expect(r.todo).toContain('data blending');
    }
    expect(B).toContain('📎 Files${node.includeFiles');   // the button the note sends to
    expect(read('background.js')).toContain("Number(opts.maxBytes) : 35 * 1024 * 1024;");
    for (const n of ['Attachment', 'Document']) { const r = sup(ok(n)); expect(r.level, n).toBe('no'); expect(r.todo).toContain('Data Loader'); }
  });
  it('an object the API cannot read or create is not supported, with the reason its kind gives', () => {
    expect(sup({ ...ok('Order_Event__e'), queryable: false })).toMatchObject({ level: 'no', reason: 'Salesforce does not let the API read the records of this object.' });
    const no = n => sup({ ...ok(n), createable: false });
    expect(no('AccountHistory').reason).toContain('History is written by Salesforce itself');
    expect(no('Invoice__History').reason).toContain('History is written by Salesforce itself');
    expect(no('OpportunityFieldHistory').reason).toContain('History is written by Salesforce itself');
    expect(no('AccountFeed').reason).toContain('writes the records of this object itself');
    expect(no('Invoice__Share').reason).toContain('writes the records of this object itself');
    expect(no('AccountChangeEvent').reason).toContain('writes the records of this object itself');
    expect(no('Rate__mdt')).toMatchObject({ level: 'no', todo: 'Move custom metadata records with a change set or a metadata deployment.' });
    expect(no('LoginHistory').reason).toContain('History is written by Salesforce itself');
    expect(no('Vote').reason).toBe('Salesforce does not let the API create records of this object.');
    // a contact role or a setup object the API cannot create here is "no", not a note
    expect(no('OpportunityContactRole').level).toBe('no'); expect(no('User').level).toBe('no');
  });
  it('setup objects are a note, and every one of them is an object the run never brings along', () => {
    for (const n of setOf('SETUP')) { expect(sup(ok(n)).level, n).toBe('note'); expect(sftkBringableParent(n), n).toBe(false); }
    expect(sup(ok('User')).reason).toContain('a user is found by the owner mapping of the deployment, a record type by its API name');
    expect(sup(ok('RecordType')).todo).toBe('Create these in the target org first, then deploy the records that point at them.');
  });
  it('every object of the no-name list is one the engine cannot match by Name either', () => {
    for (const n of setOf('NO_NAME')) expect(sftkLookupDefaultStrategy(n), n).toBe('skip');
    expect(sftkLookupDefaultStrategy('OpportunityContactRole')).toBe('skip');
  });
  it('insert-only and undeletable objects get a note of their own', () => {
    expect(sup({ ...ok('Thing__c'), updateable: false })).toMatchObject({ level: 'note', todo: 'Deploy the inserts and leave the changed records unticked: Salesforce would refuse those updates.' });
    expect(sup({ ...ok('Thing__c'), deletable: false }).reason).toContain('a rollback cannot remove what a run created');
  });
  it('every verdict that is not a plain yes gives a reason and what to do, in English, with no word the app avoids', () => {
    const all = [...['Account', 'OpportunityContactRole', 'PricebookEntry', 'Pricebook2', 'ContentVersion', 'Attachment', 'User', 'Case'].map(ok),
      { ...ok('X__e'), queryable: false }, { ...ok('AccountHistory'), createable: false }, { ...ok('R__mdt'), createable: false }, { ...ok('AccountFeed'), createable: false },
      { ...ok('Vote'), createable: false }, { ...ok('T__c'), updateable: false }, { ...ok('T__c'), deletable: false }].map(sup);
    for (const r of all.filter(x => x.level !== 'yes')) {
      expect(r.reason.length).toBeGreaterThan(30); expect(r.todo.length).toBeGreaterThan(30);
      expect(r.reason + r.todo).not.toMatch(/fake|fabricat|masked|[֐-׿]/i);
    }
    expect(all.filter(x => x.level !== 'yes').length).toBe(all.length - 1);
  });
});

describe('the badge and the list', () => {
  const e = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  it('no badge on a plainly supported object or an unknown one', () => {
    expect(badge(sup(ok('Account')), e)).toBe(''); expect(badge(null, e)).toBe(''); expect(badge(undefined)).toBe('');
  });
  it('a note and a no each get their class, their words, and reason + what to do in the title', () => {
    const n = sup(ok('OpportunityContactRole')), x = sup({ ...ok('AccountHistory'), createable: false });
    expect(badge(n, e)).toBe(`<span class="ds-obj-sup ds-obj-sup--note" title="${e(`${n.reason} What to do: ${n.todo}`)}">read the note</span>`);
    expect(badge(x, e)).toContain('class="ds-obj-sup ds-obj-sup--no"'); expect(badge(x, e)).toContain('>not deployable<');
    expect(badge({ level: 'no', reason: 'a "quoted" <b>', todo: 'x' }, e)).not.toMatch(/title="[^"]*<b>/);
  });
  it('the list holds every object of the org by label, each with its verdict', () => {
    const L = bldObjectList([{ ...ok('Zed__c'), label: 'Zed' }, { ...ok('AccountHistory'), label: 'Account History', createable: false }, { ...ok('Account'), label: 'Account' }, { label: 'no name' }, null]);
    expect(L.map(o => o.name)).toEqual(['Account', 'AccountHistory', 'Zed__c']);
    expect(L.map(o => o.sup.level)).toEqual(['yes', 'no', 'yes']);
    expect(bldObjectList(null)).toEqual([]);
    // the ranking of the combobox still works on it
    expect(bldRankObjects(L, 'acc').map(o => o.name)).toEqual(['Account', 'AccountHistory']);
  });
});

describe('the builder shows it where an object is picked', () => {
  it('the root list, the child relationships and the node header carry the badge; the root picker carries one help line', () => {
    expect(B).toContain('${bldObjectSupportBadge(o.sup, esc)}');
    expect(B).toContain('${bldObjectSupportBadge(_bldObjSupportOf(r.childSObject), esc)}');
    expect(B).toContain('${bldObjectSupportBadge(_bldObjSupportOf(objName), esc)}');
    expect(B.split('class="ds-obj-sup-help"').length).toBe(2);
    expect(B).toContain('A badge after a name marks one that needs care or cannot be deployed: hover it for the reason and what to do.');
  });
  it('objects that cannot be deployed come after the others in the list and are left out of the count', () => {
    expect(B).toContain("const noLast = o => (o.sup && o.sup.level === 'no') ? 1 : 0;");
    expect(B).toContain('bldRankObjects(_bldRootObjList, inp.value).sort((a, b) => noLast(a) - noLast(b))');
    expect(B).toContain("list.filter(o => !o.sup || o.sup.level !== 'no').length} objects");
  });
  it('Set Root on one that cannot be deployed says why and what to do', () => {
    expect(B).toContain("if (sup && sup.level === 'no') showToast(`${objType} cannot be deployed as an object. ${sup.reason} What to do: ${sup.todo}`, 'warning', 12000);");
  });
  it('a saved deployment reads the list once for its badges, quietly', () => {
    const fn = B.slice(B.indexOf('async function _bldEnsureObjSupport('), B.indexOf('\n}', B.indexOf('async function _bldEnsureObjSupport(')));
    expect(fn).toContain('if (_bldObjCache[key] || _bldObjSupLoading[key]) return;');
    expect(fn).toContain('_suppressError: true');
    expect(B).toContain('_bldEnsureObjSupport();   // not awaited');
  });
  it('the badge is styled on the warn and critical tokens, no colour of its own', () => {
    const css = read('studio.css');
    const rule = css.slice(css.indexOf('.ds-obj-sup {'), css.indexOf('.ds-obj-sup-help {'));
    expect(rule).toContain('var(--c-warn-bg)'); expect(rule).toContain('var(--c-critical-bg)');
    expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    const tokens = read('styles.css');
    expect(tokens.split('--c-critical-bg:').length).toBeGreaterThanOrEqual(3);   // light and dark
  });
});

// Review 2026-12-12. Two paths the first cut left open: a typed API name in another case got no verdict (no toast
// on Set Root, no badge on the node), and the redraw for the late badges dropped a WHERE being typed.
describe('the late badges do not cost the user what is on screen', () => {
  const body = name => { const i = B.indexOf(`function ${name}(`); return B.slice(i, B.indexOf('\n}', i) + 2); };
  it('a typed API name is found in any case, an exact name first', () => {
    const list = [{ name: 'ContentVersion', sup: { level: 'no' } }, { name: 'Account', sup: { level: 'yes' } }];
    const of = new Function('_bldObjCache', '_orgKey', '_editingProfile', `${body('_bldObjSupportOf')}\nreturn _bldObjSupportOf;`)({ k: list }, () => 'k', { sourceOrg: 'x' });
    expect(of('ContentVersion').level).toBe('no');
    expect(of('contentversion').level).toBe('no');
    expect(of('ACCOUNT').level).toBe('yes');
    expect(of('Nope__c')).toBe(null); expect(of('')).toBe(null);
    const none = new Function('_bldObjCache', '_orgKey', '_editingProfile', `${body('_bldObjSupportOf')}\nreturn _bldObjSupportOf;`)({}, () => 'k', { sourceOrg: 'x' });
    expect(none('Account')).toBe(null);   // no list: nothing is claimed
  });
  it('the redraw writes the WHERE being typed, and puts focus, caret and open lists back', () => {
    const mkInput = (path, value) => ({ classList: { contains: c => c === 'ds-tree-where-input' }, dataset: { where: path }, value, selectionStart: 3, selectionEnd: 5,
      focused: false, sel: null, focus() { this.focused = true; }, setSelectionRange(a, b) { this.sel = [a, b]; } });
    const typed = mkInput('0', " Name LIKE 'A%' ");
    let details = [{ open: false }, { open: true }], inputs = [mkInput('', ''), typed];
    const area = { contains: el => inputs.includes(el), querySelectorAll: s => (s === 'details' ? details : inputs) };
    const tree = { where: null, children: [{ where: null }] };
    let redrawn = 0, whereAtRedraw;
    const refreshTree = () => { redrawn++; whereAtRedraw = tree.children[0].where; details = [{ open: false }, { open: false }]; inputs = [mkInput('', ''), mkInput('0', "Name LIKE 'A%'")]; };
    const run = (active, profile) => new Function('eid', 'document', '_editingProfile', 'getNodeByPath', 'refreshTree', `${body('_bldRefreshTreeKeeping')}\n_bldRefreshTreeKeeping();`)(
      () => area, { activeElement: active }, profile, (root, p) => (p === '' ? root : root.children[Number(p)]), refreshTree);
    run(typed, { tree });
    expect(redrawn).toBe(1);
    expect(whereAtRedraw).toBe("Name LIKE 'A%'");                 // written BEFORE the redraw, so the new box holds it
    expect(tree.where).toBe(null);
    expect(details.map(d => d.open)).toEqual([false, true]);      // the open list is open again
    expect(inputs[1]).toMatchObject({ value: " Name LIKE 'A%' ", focused: true, sel: [3, 5] });
    expect(inputs[0].focused).toBe(false);
    // nothing focused in the tree: a plain redraw, no box is focused
    run({ classList: { contains: () => false } }, { tree });
    expect(redrawn).toBe(2); expect(inputs.some(i => i.focused)).toBe(false);
    // no tree on screen: nothing is drawn
    run(null, null); expect(redrawn).toBe(2);
  });
  it('the late list redraws through it, and only for the deployment it was read for', () => {
    const fn = body('_bldEnsureObjSupport');
    expect(fn).toContain("if (_editingProfile && _orgKey(_editingProfile.sourceOrg || '') === key) _bldRefreshTreeKeeping();");
    expect(fn).not.toMatch(/\brefreshTree\(\)/);
  });
});
