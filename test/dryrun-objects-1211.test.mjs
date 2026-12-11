// 2026-12-11 — three dry run rows of the backlog:
//  (1) "and allow the selection of objects for dry run": a tick per object in the dialog; an object left out is not
//      sent, a new parent still travels with its ticked children, the result names what was left out.
//  (2) "we need to dry run all the child objects as well": more than 5 objects are dealt into several rolled-back
//      transactions (it was "nothing was checked"); a child of a refused parent and a child-first child say so
//      themselves; only a record more than 5 object levels deep stays unchecked, and it is named.
//  (3) "i did a dry run with validation rule working and it didn't fail.": the updates of the source a dry run does
//      not send are said per object, with what to do.
import { describe, it, expect, afterEach } from 'vitest';
import { extractFunctions } from './extract.mjs';

const page = extractFunctions('studio-reconcile.js', ['sftkProbePickSel', 'sftkProbeObjPickHtml', 'sftkProbeLeftOutLine', 'sftkProbeSrcUpdLine',
  'sftkProbeSkippedLine', 'sftkProbeTableNotes', 'sftkRecOnePassPlan', 'sftkProbeTable', 'sftkProbeVerdict', 'sftkProbeLine', 'sftkRunRecsAdd', 'sftkProbeDrawers', 'sftkDryVsReal']);
const dep = extractFunctions('studio-deploy.js', ['sftkDeployNextStep', 'sftkDeployProbeKind', 'sftkProbeHint']);
const eng = extractFunctions('background.js', [
  'executeProfileTransfer', 'sftkUnconfirmedRows', 'sftkIsUnconfirmed', 'sftkFailureMeansInTarget', '_runDupBypassFor', 'sftkRunStopLine', '_runStopReason', '_runNoteStop', 'sftkVanillaPayloadRules', 'sftkEffectiveLookupResolutions', 'sftkLookupDefaultStrategy', 'buildCopyFields', 'sftkFieldsFromError', 'sftkOrgKey',
  'sftkTruncValue', 'sftkBuildOwnerIndex', 'sftkQueueOwnerMap', 'sftkOwnerFallbackFor', 'sftkMatchKey', 'sftkPathValue',
  'sftkPiiHashHex', 'sftkPiiMaskable', 'sftkPiiFormat', 'sftkPiiMaskValue',
  'sftkPiiRulesForObject', 'sftkPiiMaskRows', 'sftkPiiMaskAnchorMap', 'sftkRtaImageCount',
  'sftkProbeToken', 'sftkProbeParseToken', 'sftkProbePoison', 'sftkProbeCompositeBody', 'sftkProbeParseRound', 'sftkProbeCascade', 'sftkProbeWindows', 'sftkProbeStatus', 'sftkProbeLimits',
  'sftkProbeChildVerdicts', 'sftkProbeNoLinkNote',
]);

// ── row 1: which records are sent, given the object ticks ─────────────────
describe('the object ticks of the dry run dialog (sftkProbePickSel)', () => {
  const sel = () => ({ push: new Set(['A1', 'A2']), overwrite: new Set(['A3']), updSrc: new Set(['A4']), del: new Set(['T1']), pull: new Set(['T2']) });
  const kids = () => ({ '0': { push: new Set(['C1', 'C2']), relink: new Set(['C9']), overwrite: new Set(['C3']), del: new Set() },
    '0.0': { push: new Set(['K1']), relink: new Set(), overwrite: new Set(), del: new Set() } });
  const objOf = k => ({ '0': 'Contact', '0.0': 'Case' }[k] || '');

  it('nothing unticked: the very same selection, nothing left out', () => {
    const r = sel(), c = kids();
    for (const off of [null, new Set()]) {
      const p = page.sftkProbePickSel(r, c, off, 'Account', objOf);
      expect(p.root).toBe(r); expect(p.child).toBe(c); expect(p.left).toEqual([]);
    }
  });

  it('an unticked child object: none of its inserts and updates is sent, the others are untouched', () => {
    const r = sel(), c = kids();
    const p = page.sftkProbePickSel(r, c, new Set(['Contact']), 'Account', objOf);
    expect(p.root).toBe(r);
    expect([...p.child['0'].push]).toEqual([]);
    expect([...p.child['0'].overwrite]).toEqual([]);
    expect([...p.child['0'].relink]).toEqual(['C9']);   // not a dry run's: it stays for the "not checked" line
    expect(p.child['0.0']).toBe(c['0.0']);
    expect(p.left).toEqual([{ obj: 'Contact', ins: 2, upd: 1 }]);
    // the page's own selection is never changed: the real run still has it
    expect([...c['0'].push]).toEqual(['C1', 'C2']);
  });

  it('the unticked root: its ticks are not sent, and the other kinds of write stay where they were', () => {
    const r = sel();
    const p = page.sftkProbePickSel(r, kids(), new Set(['Account']), 'Account', objOf);
    expect([...p.root.push]).toEqual([]); expect([...p.root.overwrite]).toEqual([]);
    expect([...p.root.updSrc]).toEqual(['A4']); expect([...p.root.del]).toEqual(['T1']); expect([...p.root.pull]).toEqual(['T2']);
    expect(p.left).toEqual([{ obj: 'Account', ins: 2, upd: 1 }]);
    expect([...r.push]).toEqual(['A1', 'A2']);
  });

  it('a NEW parent still travels with its ticked children: the run\'s plan pulls it in, and no other record of the unticked object', () => {
    const p = page.sftkProbePickSel(sel(), kids(), new Set(['Account']), 'Account', objOf);
    const plan = page.sftkRecOnePassPlan({
      rootSel: [...p.root.push], rootMissing: new Set(['A1', 'A2', 'A7']),
      nodes: { '0': { missing: new Map([['C1', 'A7'], ['C2', 'A7']]), parentMissing: new Set(['A1', 'A2', 'A7']), parentExists: new Set() } },
      sel: { '0': p.child['0'].push },
    });
    expect([...plan.ins['']]).toEqual(['A7']);        // the parent of the ticked Contacts, not A1 / A2
    expect(plan.auto['']).toBe(1);
    expect([...plan.ins['0']].sort()).toEqual(['C1', 'C2']);
  });

  it('with the child unticked and the root ticked, only the root is sent', () => {
    const p = page.sftkProbePickSel(sel(), kids(), new Set(['Contact', 'Case']), 'Account', objOf);
    const plan = page.sftkRecOnePassPlan({
      rootSel: [...p.root.push], rootMissing: new Set(['A1', 'A2']),
      nodes: { '0': { missing: new Map([['C1', 'A1'], ['C2', 'A1']]), parentMissing: new Set(['A1', 'A2']), parentExists: new Set() } },
      sel: { '0': p.child['0'].push },
    });
    expect([...plan.ins['']].sort()).toEqual(['A1', 'A2']);
    expect(plan.ins['0'].size).toBe(0);
    expect(p.left).toEqual([{ obj: 'Contact', ins: 2, upd: 1 }, { obj: 'Case', ins: 1, upd: 0 }]);
  });
});

describe('the ticks as the dialog shows them, and the line of the result', () => {
  it('one object: no ticks (nothing to choose between)', () => {
    expect(page.sftkProbeObjPickHtml([{ obj: 'Account', ins: 3, upd: 0 }], 'Account')).toBe('');
    expect(page.sftkProbeObjPickHtml([{ obj: 'Account', ins: 3, upd: 0 }, { obj: 'Contact', ins: 0, upd: 0 }], 'Account')).toBe('');
  });
  it('a tick per object, all on, with its counts, and the rule about new parents with an example', () => {
    const h = page.sftkProbeObjPickHtml([{ obj: 'Account', ins: 4, upd: 2 }, { obj: 'Contact', ins: 1200, upd: 0 }], 'Account');
    expect(h.match(/type="checkbox" name="sftkProbeObj"/g)).toHaveLength(2);
    expect(h.match(/ checked>/g)).toHaveLength(2);
    expect(h).toContain('value="Account"'); expect(h).toContain('value="Contact"');
    expect(h).toContain('4 insert(s), 2 update(s)'); expect(h).toContain('1,200 insert(s)');
    expect(h).toContain('A new parent is still sent with its ticked children');
    expect(h).toContain('Example: with Account unticked and Contact ticked');
    expect(h).toContain('they stay selected for the real run');
  });
  it('an object name is escaped', () => {
    const h = page.sftkProbeObjPickHtml([{ obj: 'A"<b>', ins: 1, upd: 0 }, { obj: 'B', ins: 1, upd: 0 }], 'A"<b>');
    expect(h).not.toContain('<b>'); expect(h).toContain('A&quot;&lt;b&gt;');
  });
  it('the result names what was left out, what travelled all the same, and how to include it', () => {
    expect(page.sftkProbeLeftOutLine([])).toBe('');
    const l = page.sftkProbeLeftOutLine([{ obj: 'Account', ins: 4, upd: 2, sent: 1 }, { obj: 'Case', ins: 0, upd: 3, sent: 0 }]);
    expect(l).toContain('Left out of this dry run, and still selected for the real run: Account (4 insert(s), 2 update(s)) · Case (3 update(s))');
    expect(l).toContain('1 Account record(s) were sent all the same: they are new parents of ticked records');
    expect(l).toContain('press Dry run again and leave the object ticked');
    expect(page.sftkProbeLeftOutLine([{ obj: 'Case', ins: 2, upd: 0, sent: 0 }])).not.toContain('sent all the same');
  });
});

// ── row 3: the updates of the source ──────────────────────────────────────
describe('the updates of the source a dry run does not send (sftkProbeSrcUpdLine)', () => {
  it('per object, why, and what to do', () => {
    expect(page.sftkProbeSrcUpdLine({})).toBe('');
    expect(page.sftkProbeSrcUpdLine({ Account: 0 })).toBe('');
    const l = page.sftkProbeSrcUpdLine({ Parent__c: 1, Account: 1200 });
    expect(l.startsWith('1 Parent__c, 1,200 Account update(s) of the source (target wins)')).toBe(true);
    expect(l).toContain('a dry run sends nothing to the source org');
    expect(l).toContain('select it source wins and run the dry run again');
    expect(l).toContain('the real run is the first check');
  });
  it('it is one part of the "Not checked by a dry run" sentence under the result', () => {
    const notes = page.sftkProbeTableNotes({ rows: [], leftOut: [] }, 200, [page.sftkProbeSrcUpdLine({ Parent__c: 1 })]);
    expect(notes).toHaveLength(1);
    expect(notes[0].startsWith('Not checked by a dry run, and still selected for the real run: 1 Parent__c update(s) of the source (target wins)')).toBe(true);
  });
  it('never says a dry run switches nothing off', () => {
    const all = [page.sftkProbeSrcUpdLine({ A: 1 }), page.sftkProbeLeftOutLine([{ obj: 'A', ins: 1, upd: 0, sent: 1 }]), page.sftkProbeObjPickHtml([{ obj: 'A', ins: 1 }, { obj: 'B', ins: 1 }], 'A')].join(' ');
    expect(all).not.toMatch(/switch(es|ed)? nothing off|nothing is switched/i);
  });
});

// ── row 2, case 1: more than 5 objects ────────────────────────────────────
const tok = (ref, id) => eng.sftkProbeToken(ref, id);
describe('more object levels than one transaction takes (sftkProbeWindows with maxSubs)', () => {
  const wide = n => [{ ref: 'n0', objType: 'Account', rows: [{ srcId: 'A1', payload: { Name: 'a' } }] },
    ...Array.from({ length: n }, (_, i) => ({ ref: `n${i + 1}`, objType: `Kid${i + 1}`, rows: [{ srcId: `K${i + 1}`, payload: { AccountId: tok('n0', 'A1') } }] }))];
  const chain = n => Array.from({ length: n }, (_, i) => ({ ref: `n${i}`, objType: `L${i}`, rows: [{ srcId: `R${i}`, payload: i ? { Parent: tok(`n${i - 1}`, `R${i - 1}`) } : { Name: 'top' } }] }));

  it('without the limit the answer has its old shape', () => {
    expect(Object.keys(eng.sftkProbeWindows(wide(2), 200, 25)).sort()).toEqual(['left', 'windows']);
  });

  it('a parent and 7 child objects: every record is in a transaction, none holds more than 5 objects, each child travels with its parent', () => {
    const subs = wide(7);
    const p = eng.sftkProbeWindows(subs, 200, 25, 5);
    expect(p.windows).toHaveLength(2);
    expect(p.left).toEqual({}); expect(p.deep).toEqual({});
    const seen = new Set();
    for (const w of p.windows) {
      const used = w.filter(s => s.rows.length);
      expect(used.length).toBeLessThanOrEqual(5);
      expect(used[0].ref).toBe('n0');   // the parent first, in every transaction that holds a child
      for (const s of used) for (const r of s.rows) seen.add(s.ref + '#' + r.srcId);
    }
    expect(seen.size).toBe(8);
  });

  it('5 levels deep fit one transaction', () => {
    const p = eng.sftkProbeWindows(chain(5), 200, 25, 5);
    expect(p.windows).toHaveLength(1); expect(p.deep).toEqual({});
  });

  it('7 levels deep: the first 5 are checked, the two below are named as too deep (not "nothing checked")', () => {
    const p = eng.sftkProbeWindows(chain(7), 200, 25, 5);
    expect(p.windows).toHaveLength(1);
    expect(p.windows[0].filter(s => s.rows.length).map(s => s.ref)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
    expect(p.deep).toEqual({ n5: ['R5'], n6: ['R6'] });
    expect(p.left).toEqual({ n5: ['R5'], n6: ['R6'] });
  });
});

// ── row 2, cases 2 and 3: the verdict of each child ───────────────────────
describe('a verdict of its own for every record that was not sent (sftkProbeChildVerdicts)', () => {
  const subs = [
    { ref: 'n0', objType: 'Account', rows: [{ srcId: 'A1', label: 'Acme', payload: { Name: 'Acme' } }, { srcId: 'A2', label: 'Good', payload: { Name: 'Good' } }] },
    { ref: 'n1', objType: 'Contact', earlier: [], rows: [
      { srcId: 'C1', label: 'Ann', payload: { AccountId: tok('n0', 'A1') } },
      { srcId: 'C2', label: 'Bob', payload: { AccountId: tok('n0', 'A2') } },
      { srcId: 'C3', label: 'Cy', payload: { AccountId: tok('n9', 'X1') } }] },
    { ref: 'n2', objType: 'Case', rows: [{ srcId: 'K1', label: '00001', payload: { ContactId: tok('n1', 'C1') } }, { srcId: 'K2', label: '00002', payload: { ContactId: tok('n1', 'C2') } }] },
    { ref: 'n9', objType: 'Campaign', earlier: ['X1'], rows: [] },
  ];
  const verdict = new Map([
    ['n0', new Map([['A1', { state: 'refused', errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Total may not\n be 7' }] }], ['A2', { state: 'ok' }]])],
    ['n1', new Map([['C1', { state: 'cascade' }], ['C2', { state: 'ok' }], ['C3', { state: 'cascade' }]])],
    ['n2', new Map([['K1', { state: 'cascade' }], ['K2', { state: 'deep' }]])],
    ['n9', new Map()],
  ]);
  const out = eng.sftkProbeChildVerdicts(subs, verdict, 5);

  it('the child of a refused parent: which parent, Salesforce\'s reason, and what to do', () => {
    expect(out.n1.C1).toBe('not sent: its parent Account Acme was refused (Total may not be 7) — fix the parent and check again');
  });
  it('a grandchild names its own parent and the record that was refused above it', () => {
    expect(out.n2.K1).toBe('not sent: its parent Contact Ann was not sent either, because Account Acme above it was refused (Total may not be 7) — fix Account Acme and check again');
  });
  it('a record behind a parent an earlier step writes is "not checked", not "refused"', () => {
    expect(out.n1.C3).toContain('not checked: it points at a Campaign record an earlier step of this run writes');
    expect(out.n1.C3).toContain('deploy that parent first, then check again');
    expect(out.n1.C3).not.toContain('refused');
  });
  it('a record deeper than one transaction says so and what to do', () => {
    expect(out.n2.K2).toContain('more than 5 object levels');
    expect(out.n2.K2).toContain('deploy the upper levels first');
  });
  it('a record that was checked has no such line', () => {
    expect(out.n0).toBeUndefined(); expect(out.n1.C2).toBeUndefined();
  });
  it('a refusal without a message still reads as a sentence', () => {
    const v = new Map([['n0', new Map([['A1', { state: 'refused', errors: [] }]])], ['n1', new Map([['C1', { state: 'cascade' }]])]]);
    expect(eng.sftkProbeChildVerdicts(subs.slice(0, 2), v, 5).n1.C1).toContain('was refused (Salesforce gave no reason)');
  });
});

describe('a child-first record says its parent link was not part of the check (sftkProbeNoLinkNote)', () => {
  it('only for a child-first node with a link field', () => {
    expect(eng.sftkProbeNoLinkNote(null)).toBe('');
    expect(eng.sftkProbeNoLinkNote({ objectType: 'Contact', field: 'AccountId' })).toBe('');
    expect(eng.sftkProbeNoLinkNote({ objectType: 'Contact', insertOrder: 'childFirst' })).toBe('');
    const n = eng.sftkProbeNoLinkNote({ objectType: 'Contact', field: 'AccountId', insertOrder: 'childFirst' });
    expect(n).toContain('checked without its parent link (AccountId)');
    expect(n).toContain('inserted before its parent and linked afterwards');
    expect(n).toContain('set this object to parent first');
  });
});

// ── the engine, end to end against a stand-in for Salesforce ──────────────
const SRC = 'https://src.my.salesforce.com', TGT = 'https://tgt.my.salesforce.com';
const fld = (name, label, type, extra) => Object.assign({ name, label, type, createable: true, updateable: true, nillable: true, defaultValue: null, referenceTo: [], custom: false, length: 255 }, extra || {});
const OBJS = ['Account', 'Contact', 'Opportunity', 'Case', 'Asset', 'Contract', 'Order', 'Quote'];
const DESC = { Account: { name: 'Account', fields: [fld('Id', 'Account ID', 'id', { createable: false, updateable: false }), fld('Name', 'Account Name', 'string', { nillable: false, nameField: true })] } };
for (const o of OBJS.slice(1)) DESC[o] = { name: o, fields: [fld('Id', `${o} ID`, 'id', { createable: false, updateable: false }), fld('Name', 'Name', 'string', { nameField: true }), fld('AccountId', 'Account ID', 'reference', { referenceTo: ['Account'], relationshipName: 'Account' })] };
const SRC_ROWS = { Account: [{ Id: 'A1', Name: 'Holding' }] };
for (const o of OBJS.slice(1)) SRC_ROWS[o] = [{ Id: `${o}1`, Name: `${o} one`, AccountId: 'A1' }];
const WORLD = ['API_VERSION', '_runCancelled', 'postRunProgress', 'sfQuery', 'sfQueryAll', 'sfRestGet', 'sfCollectionsCreate', 'sfCollectionsUpdate', 'sfCollectionsUpsert', 'sfCollectionsDelete', 'sfBulkIngest', 'sfBulkQuery', 'sfProbeComposite', '__sftkRunDupBypass', '__sftkRunDupBypassObjs'];
let composites;
function installWorld(refuse) {
  composites = [];
  globalThis.API_VERSION = 'v62.0'; globalThis._runCancelled = false; globalThis.postRunProgress = () => {};
  const answer = (orgUrl, q) => {
    const obj = (/FROM (\w+)/.exec(q) || [])[1];
    let out = orgUrl === SRC ? (SRC_ROWS[obj] || []) : [];
    for (const m of q.matchAll(/(\w+) IN \(([^)]*)\)/g)) { const set = new Set([...m[2].matchAll(/'([^']+)'/g)].map(x => x[1])); out = out.filter(r => set.has(r[m[1]])); }
    if (/SELECT COUNT\(\)/.test(q)) return { totalSize: out.length, records: [] };
    return { records: out, totalSize: out.length, serverTotal: out.length };
  };
  globalThis.sfQuery = async (o, s, q) => answer(o, q);
  globalThis.sfQueryAll = async (o, s, q) => answer(o, q);
  globalThis.sfRestGet = async (o, s, path) => { const m = /sobjects\/(\w+)\/describe/.exec(path); return (m && DESC[m[1]]) || { error: 'unexpected ' + path }; };
  for (const k of ['sfCollectionsCreate', 'sfCollectionsUpdate', 'sfCollectionsUpsert', 'sfBulkIngest', 'sfBulkQuery']) globalThis[k] = async () => { throw new Error('a dry run must never call ' + k); };
  globalThis.sfCollectionsDelete = async (o, s, ids) => ids.map(id => ({ id, success: true }));
  const halted = [{ errorCode: 'PROCESSING_HALTED', message: 'rolled back' }];
  globalThis.sfProbeComposite = async (o, s, body) => {
    composites.push(JSON.parse(JSON.stringify(body)));
    const subs = body.compositeRequest.filter(r => r.referenceId !== 'poison');
    // Salesforce's own rule: more than 5 Collections subrequests and the whole request is refused
    if (subs.filter(r => /\/composite\/sobjects/.test(r.url)).length > 5) throw new Error('HTTP 400: too many sObject Collections subrequests');
    const bad = refuse ? subs.findIndex(r => r.body.records.some(x => x.attributes.type === refuse)) : -1;
    const out = subs.map((r, i) => ({ referenceId: r.referenceId, httpStatusCode: 400,
      body: i === bad ? r.body.records.map(() => ({ success: false, errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Total may not be 7', fields: [] }] })) : halted }));
    out.push({ referenceId: 'poison', httpStatusCode: 400, body: [{ errorCode: 'REQUIRED_FIELD_MISSING', message: 'Required fields are missing: [Name]' }] });
    return { compositeResponse: out };
  };
}
afterEach(() => { for (const k of WORLD) delete globalThis[k]; });
const tree = (kids, extra) => ({ id: 'p', name: 'wide', probe: true, tree: { objectType: 'Account', recordIds: ['A1'],
  children: kids.map(o => ({ objectType: o, field: 'AccountId', recordIds: [`${o}1`], children: [], ...(extra || {}) })) } });

describe('the engine: every selected child record ends with a verdict of its own', () => {
  it('a parent and 7 child objects: two rolled-back transactions, every record checked (it was "nothing was checked")', async () => {
    installWorld();
    const r = await eng.executeProfileTransfer(tree(OBJS.slice(1)), SRC, 'S', TGT, 'T');
    expect(composites).toHaveLength(2);
    for (const c of composites) {
      const cols = c.compositeRequest.filter(x => /\/composite\/sobjects/.test(x.url));
      expect(cols.length).toBeLessThanOrEqual(5);
      expect(cols[0].body.records[0].attributes.type).toBe('Account');   // each child travels with its parent
    }
    expect(r.errors.some(e => /nothing was checked/.test(e))).toBe(false);
    expect(r.status).toBe('success');
    for (const o of OBJS) expect(r.summary[o].probe).toMatchObject({ probed: 1, wouldWrite: 1, refused: 0, cascade: 0, unreached: 0 });
  });

  it('a refused parent: each child is named, with the parent, the reason and what to do', async () => {
    installWorld('Account');
    const r = await eng.executeProfileTransfer(tree(['Contact', 'Case']), SRC, 'S', TGT, 'T');
    expect(r.summary.Account.probe).toMatchObject({ refused: 1 });
    for (const o of ['Contact', 'Case']) {
      expect(r.summary[o].probe).toMatchObject({ probed: 1, cascade: 1, wouldWrite: 0 });
      expect(r.summary[o].unsentSourceIds).toHaveLength(1);
      expect(r.summary[o].unsentSourceIds[0].id).toBe(`${o}1`);
      expect(r.summary[o].unsentSourceIds[0].error).toMatch(/^not sent: its parent Account .+ was refused \(Total may not be 7\) — fix the parent and check again$/);
    }
    expect(r.status).not.toBe('success');
  });

  it('a record that would be written has no "not sent" line', async () => {
    installWorld();
    const r = await eng.executeProfileTransfer(tree(['Contact']), SRC, 'S', TGT, 'T');
    expect(r.summary.Contact.unsentSourceIds).toBeUndefined();
    expect(r.summary.Contact.wouldSourceIds[0].note).toBeUndefined();
  });

  it('a child-first child: its verdict says the parent link was not part of the check, and the count is kept', async () => {
    installWorld();
    const r = await eng.executeProfileTransfer(tree(['Contact'], { insertOrder: 'childFirst' }), SRC, 'S', TGT, 'T');
    const sent = composites.flatMap(c => c.compositeRequest).filter(x => x.body && x.body.records).flatMap(x => x.body.records).find(x => x.attributes.type === 'Contact');
    expect(sent).toBeTruthy();
    expect(sent.AccountId).toBeUndefined();   // the fact the note states
    expect(r.summary.Contact.probe.noLink).toBe(1);
    expect(r.summary.Contact.wouldSourceIds[0].note).toContain('checked without its parent link (AccountId)');
    expect(r.errors.some(d => /Contact: 1 child-first record\(s\) were checked without their parent link/.test(d))).toBe(true);
  });

  it('the status counts a record too deep to check as not clean', () => {
    expect(eng.sftkProbeStatus({ byObj: { A: { wouldWrite: 3 }, B: { wouldWrite: 0, deep: 2 } } }, [])).toBe('partial');
  });
});

// ── the page's words for the new counts ───────────────────────────────────
describe('the result of the page: too deep, child-first, not sent', () => {
  it('the table: "too deep" counts as not checked and says what to do; "without the link" is said beside the checked', () => {
    const t = page.sftkProbeTable({ Case: { probed: 5, wouldWrite: 3, deep: 2 }, Contact: { probed: 4, wouldWrite: 4, noLink: 4 } }, {}, {});
    const k = t.rows.find(r => r.obj === 'Case'), c = t.rows.find(r => r.obj === 'Contact');
    expect(k.notChecked).toBe(2);
    expect(k.why.join(' ')).toContain('2: more than 5 object levels deep — deploy the upper levels first, then run the dry run again');
    expect(c.notChecked).toBe(0);
    expect(c.why.join(' ')).toContain('4 checked without their parent link (child-first)');
  });
  it('the headline of a run with records too deep is complete, and names them', () => {
    const v = page.sftkProbeVerdict({ probed: 5, would: 3, deep: 2 }, {});
    expect(v.incomplete).toBe(false);
    expect(v.head).toBe('Dry run complete');
    expect(v.verdict).toBe('3 of 5 would be written — 2 not checked (more than 5 object levels deep: deploy the upper levels first, then run the dry run again)');
  });
  it('the log line of an object', () => {
    const l = page.sftkProbeLine('Case', { probed: 5, wouldWrite: 3, deep: 2 });
    expect(l.icon).toBe('⚠');
    expect(l.text).toContain('2 not checked (more than 5 object levels deep)');
    expect(page.sftkProbeLine('Contact', { probed: 4, wouldWrite: 4, noLink: 4 }).text).toContain('4 checked without their parent link (child-first)');
  });
  it('a real run after such a dry run is not expected to match it record for record', () => {
    const c = page.sftkDryVsReal({ probe: { byObj: { Case: { probed: 5, wouldWrite: 3, deep: 2 } } }, summary: {} }, { summary: { Case: { inserted: 5 } } });
    expect(c.rows[0].partial).toBe(true);
  });
  it('the drawer of an object lists the records that were not sent, each with its reason', () => {
    const map = {};
    page.sftkRunRecsAdd(map, 'Account', 'failed', [{ id: 'A1', label: 'Acme', error: 'Total may not be 7' }], { side: 'src' });
    expect(Object.keys(map.Account)).not.toContain('unsent');   // only where there is one
    page.sftkRunRecsAdd(map, 'Contact', 'unsent', [{ id: 'C1', label: 'Ann', error: 'not sent: its parent Account Acme was refused (Total may not be 7) — fix the parent and check again' }], { side: 'src' });
    page.sftkRunRecsAdd(map, 'Contact', 'written', [{ id: 'C2', label: 'Bob', note: 'checked without its parent link (AccountId)' }], { side: 'src' });
    expect(map.Contact.unsent).toHaveLength(1);
    expect(map.Contact.written[0].note).toBe('checked without its parent link (AccountId)');
    const d = page.sftkProbeDrawers(map, { rows: [{ obj: 'Contact', op: 'Insert', inRun: 2, would: 1, refused: 0, notChecked: 1 }] });
    const g = d[0].groups.find(x => x.kind === 'unsent');
    expect(g.title).toBe('Not sent or not checked');
    expect(g.recs[0].error).toContain('its parent Account Acme was refused');
  });
  it('the next step and the chip after a dry run that refused nothing and left records unchecked', () => {
    const last = { status: 'partial', totals: { probed: 5, would: 3, refused: 0, cascade: 0, deep: 2 } };
    const pk = dep.sftkDeployProbeKind(last);
    const s = dep.sftkDeployNextStep({ selected: 5, probe: pk.kind, out: pk.out, tgt: 'UAT' });
    expect(s.text).toContain('refused none of the 5 records, and could not check every one of them');
    expect(s.text).toContain('The result names the ones it did not check and what to do');
    expect(dep.sftkProbeHint(last).text).toContain('2 not checked');
    // a refusal still reads as before
    expect(dep.sftkDeployNextStep({ selected: 5, probe: 'refused', out: 2, tgt: 'UAT' }).text).toContain('2 of the 5 records would be left out');
  });
});
