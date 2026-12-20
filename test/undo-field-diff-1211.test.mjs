// A RECORD EDITED AFTER THE RUN, FIELD BY FIELD (owner 2026-11-25: "If someone
// changed records before you undo, what will occur? Can we do a diff on their
// changes, roll them back, and resume the operation. And how this feature will
// work in mass").
//
// Until 2026-12-11 such a record was Left alone, whole. Now the rollback page
// offers, unticked, to restore only the fields that still hold the value the
// run wrote. These tests pin the per-field decision, the mass path (one pass
// in memory, no call per record) and — run for real against a stubbed org —
// that the default writes nothing to such a record and a tick writes only the
// untouched fields.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const PURE = read('sftk-undo.js');
const UI = read('studio-undo.js');
const RB = read('studio-rollback.js');

const F = extractFunctions('sftk-undo.js', [
  'sftkUndoSameValue', 'sftkUndoFieldVerdicts', 'sftkUndoVerdictText', 'sftkUndoVerdictShort', 'sftkUndoWrittenIndex',
  'sftkUndoPartPlan', 'sftkUndoPartChanged', 'sftkUndoPartVerify', 'sftkUndoPartText', 'sftkUndoWrittenComplete',
  'sftkUndoCapture', 'sftkUndoDiff', 'sftkUndoScopeByTime', 'sftkUndoRestorePayload', 'sftkUndoResultSummary',
  'sftkUndoMaxRows', 'sftkUndoLimits',
]);

// One Account: before the run, what the run wrote, and now.
const BEFORE = { Id: 'a1', Name: 'Acme', Phone: '111', Fax: '900', Industry: 'Banking', Website: 'acme.example' };
const WROTE = { Name: 'Acme Ltd', Phone: '222', Fax: null, Industry: 'Energy' };
const verdictOf = (v, f) => (v.fields.find(x => x.field === f) || {}).verdict;

describe('sftkUndoFieldVerdicts — the decision for one record', () => {
  it('an untouched field goes back, an edited field stays', () => {
    const now = { ...BEFORE, Name: 'Acme Ltd', Phone: '333', Fax: null, Industry: 'Energy' };   // Phone edited since
    const v = F.sftkUndoFieldVerdicts(BEFORE, now, WROTE, null);
    expect(v.state).toBe('fields');
    expect(v.restore).toEqual(['Name', 'Fax', 'Industry']);
    expect(v.kept).toEqual([{ field: 'Phone', verdict: 'edited' }]);
    const phone = v.fields.find(x => x.field === 'Phone');
    expect(phone).toEqual({ field: 'Phone', before: '111', wrote: '222', now: '333', verdict: 'edited' });
  });

  it('a field the run set to null: still null → goes back to its old value; filled in since → stays', () => {
    const still = F.sftkUndoFieldVerdicts(BEFORE, { ...BEFORE, Fax: null }, WROTE, null);
    expect(still.restore).toEqual(['Fax']);
    expect(still.fields[0]).toEqual({ field: 'Fax', before: '900', wrote: null, now: null, verdict: 'restore' });
    // an empty string read back is the same blank
    expect(F.sftkUndoFieldVerdicts(BEFORE, { ...BEFORE, Fax: '' }, WROTE, null).restore).toEqual(['Fax']);
    const filled = F.sftkUndoFieldVerdicts(BEFORE, { ...BEFORE, Fax: '555' }, WROTE, null);
    expect(filled.restore).toEqual([]);
    expect(filled.kept).toEqual([{ field: 'Fax', verdict: 'edited' }]);
  });

  it('a field the user can no longer edit is never put in the write, and says so', () => {
    const now = { ...BEFORE, Name: 'Acme Ltd', Industry: 'Energy' };
    const v = F.sftkUndoFieldVerdicts(BEFORE, now, WROTE, new Set(['Name', 'Phone', 'Fax']));   // Industry: no edit access now
    expect(v.restore).toEqual(['Name']);
    expect(v.kept).toEqual([{ field: 'Industry', verdict: 'locked' }]);
    expect(F.sftkUndoVerdictText('locked')).toMatch(/Ask an admin for edit access/);
    // unknown editability (the describe failed) leaves the answer to Salesforce: nothing is held back here
    expect(F.sftkUndoFieldVerdicts(BEFORE, now, WROTE, null).restore).toEqual(['Name', 'Industry']);
    // an array works like a Set
    expect(F.sftkUndoFieldVerdicts(BEFORE, now, WROTE, ['Name']).restore).toEqual(['Name']);
  });

  it('a deleted record: nothing to write', () => {
    const v = F.sftkUndoFieldVerdicts(BEFORE, null, WROTE, null);
    expect(v).toEqual({ state: 'gone', fields: [], restore: [], kept: [] });
  });

  it('edited back to the value before the run: nothing differs, nothing is written', () => {
    const v = F.sftkUndoFieldVerdicts(BEFORE, { ...BEFORE }, WROTE, null);
    expect(v.state).toBe('same');
    expect(v.restore).toEqual([]);
    // one field edited back by hand, the others still the run's: only the others go back
    const mixed = F.sftkUndoFieldVerdicts(BEFORE, { ...BEFORE, Name: 'Acme', Phone: '222' }, WROTE, null);
    expect(mixed.restore).toEqual(['Phone']);
    expect(mixed.fields.map(x => x.field)).toEqual(['Phone']);
  });

  it('edited away and back to the value the run wrote: it is the run\'s value again, so it goes back', () => {
    const v = F.sftkUndoFieldVerdicts(BEFORE, { ...BEFORE, Phone: '222' }, WROTE, null);
    expect(v.restore).toEqual(['Phone']);
  });

  it('a field that differs but the run never wrote is someone else\'s change: stays', () => {
    const v = F.sftkUndoFieldVerdicts(BEFORE, { ...BEFORE, Name: 'Acme Ltd', Website: 'new.example' }, WROTE, null);
    expect(v.restore).toEqual(['Name']);
    expect(v.kept).toEqual([{ field: 'Website', verdict: 'notRun' }]);
    expect(v.fields.find(x => x.field === 'Website').wrote).toBe(undefined);
  });

  it('no written values for the record: nothing is guessed, the record stays whole', () => {
    const v = F.sftkUndoFieldVerdicts(BEFORE, { ...BEFORE, Name: 'Acme Ltd' }, null, null);
    expect(v.state).toBe('unknown');
    expect(v.restore).toEqual([]);
    expect(v.kept).toEqual([{ field: 'Name', verdict: 'unknown' }]);
  });

  it('a Person Account\'s Name follows its parts and is never written', () => {
    const before = { Id: 'p1', Name: 'Ann Lee', FirstName: 'Ann', LastName: 'Lee', IsPersonAccount: true };
    const now = { Id: 'p1', Name: 'Ann Low', FirstName: 'Ann', LastName: 'Low', IsPersonAccount: true };
    const v = F.sftkUndoFieldVerdicts(before, now, { Name: 'Ann Low', LastName: 'Low' }, null);
    expect(v.restore).toEqual(['LastName']);
    expect(verdictOf(v, 'Name')).toBe('derived');
  });

  it('a field that was not read now is no evidence either way; Id and attributes are never fields', () => {
    const v = F.sftkUndoFieldVerdicts({ Id: 'a1', attributes: { type: 'Account' }, Name: 'A', Phone: '1' }, { Id: 'a1', attributes: { type: 'X' }, Name: 'B' }, { Name: 'B', Phone: '2' }, null);
    expect(v.fields.map(x => x.field)).toEqual(['Name']);
  });

  it('every verdict has words that say what happens, and the keeping ones say what to do', () => {
    for (const k of ['restore', 'edited', 'notRun', 'locked', 'derived', 'unknown']) {
      expect(F.sftkUndoVerdictText(k).length).toBeGreaterThan(20);
      expect(F.sftkUndoVerdictShort(k).length).toBeGreaterThan(3);
    }
    expect(F.sftkUndoVerdictText('edited')).toMatch(/set it by hand/);
  });
});

describe('sftkUndoSameValue — one value, two spellings', () => {
  it('text, blanks, datetimes and numbers', () => {
    expect(F.sftkUndoSameValue('a', 'a')).toBe(true);
    expect(F.sftkUndoSameValue(null, '')).toBe(true);
    expect(F.sftkUndoSameValue(undefined, null)).toBe(true);
    expect(F.sftkUndoSameValue('a', 'A')).toBe(false);
    expect(F.sftkUndoSameValue('2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000+0000')).toBe(true);
    expect(F.sftkUndoSameValue('2026-12-01T10:00:00.000Z', '2026-12-01T10:00:01.000+0000')).toBe(false);
    expect(F.sftkUndoSameValue(5, '5.0')).toBe(true);
    expect(F.sftkUndoSameValue('5', '5.0')).toBe(false);   // two texts are compared as text
    expect(F.sftkUndoSameValue(0, '')).toBe(false);
    expect(F.sftkUndoSameValue(true, 'true')).toBe(true);
  });
});

describe('sftkUndoWrittenIndex — what the run wrote, from its History lines', () => {
  it('by object, record and field; a later line wins; a null write is kept as null', () => {
    const idx = F.sftkUndoWrittenIndex([
      { object: 'Account', id: 'a1', field: 'Name', before: 'Acme', after: 'Acme Ltd' },
      { object: 'Account', id: 'a1', field: 'Fax', before: '900', after: null },
      { object: 'Contact', id: 'c1', field: 'Email', before: null, beforeHidden: 'the PII policy covers this field', after: 'blended@example.invalid' },
      { object: 'Account', id: 'a1', field: 'Name', before: 'Acme Ltd', after: 'Acme Inc' },   // a later step of a sequence
      null, { object: 'Account', id: '', field: 'X', after: 1 },
    ]);
    expect(idx).toEqual({ Account: { a1: { Name: 'Acme Inc', Fax: null } }, Contact: { c1: { Email: 'blended@example.invalid' } } });
    expect(F.sftkUndoWrittenIndex(null)).toEqual({});
  });
});

describe('in mass — one pass in memory, no call per record', () => {
  it('sftkUndoPartPlan counts records and fields; none and unknown are told apart', () => {
    const beforeById = { a1: BEFORE, a2: { ...BEFORE, Id: 'a2' }, a3: { ...BEFORE, Id: 'a3' }, a4: { ...BEFORE, Id: 'a4' } };
    const now = new Map([
      ['a1', { ...BEFORE, Name: 'Acme Ltd', Phone: '333' }],                 // 1 goes back, 1 edited
      ['a2', { ...BEFORE, Id: 'a2', Phone: '999' }],                         // every differing field edited since
      ['a3', { ...BEFORE, Id: 'a3', Name: 'Acme Ltd' }],                     // no written values
    ]);                                                                     // a4: deleted since
    const p = F.sftkUndoPartPlan(['a1', 'a2', 'a3', 'a4'], beforeById, now, { a1: WROTE, a2: WROTE }, null);
    expect(p.rows.map(r => r.state)).toEqual(['fields', 'fields', 'unknown', 'gone']);
    expect({ eligible: p.eligible, restoreFields: p.restoreFields, keptFields: p.keptFields, unknown: p.unknown, none: p.none })
      .toEqual({ eligible: 1, restoreFields: 1, keptFields: 1, unknown: 1, none: 2 });
    // a plain object works like a Map; no written index at all → every record unknown
    const q = F.sftkUndoPartPlan(['a1'], beforeById, { a1: now.get('a1') }, null, null);
    expect(q.unknown).toBe(1);
    expect(q.eligible).toBe(0);
  });

  // Review 2026-12-12: with the run's whole list in hand, a record that is not
  // on it is a record the run did not change. It used to be reported as
  // "cannot be judged: History holds no written values (counts-only mode...)",
  // which is untrue for the commonest Left alone record of all: one the run
  // never touched and a colleague edited the next day.
  it('the whole list is known: a record that is not on it is "not changed by the run", never "cannot be judged"', () => {
    const beforeById = { a1: BEFORE, a3: { ...BEFORE, Id: 'a3' } };
    const now = { a1: { ...BEFORE, Name: 'Acme Ltd', Phone: '333' }, a3: { ...BEFORE, Id: 'a3', Website: 'new.example' } };
    const p = F.sftkUndoPartPlan(['a1', 'a3'], beforeById, now, { a1: WROTE }, null, true);
    expect(p.rows.map(r => r.state)).toEqual(['fields', 'notRun']);
    expect({ eligible: p.eligible, unknown: p.unknown, none: p.none, notRun: p.notRun }).toEqual({ eligible: 1, unknown: 0, none: 0, notRun: 1 });
    expect(p.rows[1].restore).toEqual([]);                                   // nothing of it is ever written
    expect(p.rows[1].kept).toEqual([{ field: 'Website', verdict: 'notRun' }]);
    expect(F.sftkUndoPartChanged(p.rows, new Set(['a3']), beforeById)).toEqual([]);
    // no list at all for the object, but the run updated nothing: the same answer
    const q = F.sftkUndoPartPlan(['a3'], beforeById, now, null, null, true);
    expect(q.rows[0].state).toBe('notRun');
    // the list is not known to be whole → still "cannot be judged"
    const u = F.sftkUndoPartPlan(['a3'], beforeById, now, { a1: WROTE }, null, false);
    expect(u.rows[0].state).toBe('unknown');
    expect(u.unknown).toBe(1);
  });

  it('sftkUndoWrittenComplete: whole only when every step has its full list or updated nothing', () => {
    const upd = { id: 'r1', summary: { Account: { updated: 3 } } };
    const ins = { id: 'r2', summary: { Account: { created: 5, updated: 0 }, Contact: { inserted: 2 } } };
    expect(F.sftkUndoWrittenComplete([upd], { r1: [] })).toBe(true);          // the full list is stored
    expect(F.sftkUndoWrittenComplete([upd], {})).toBe(false);                 // counts-only, an older run, or a list swept away
    expect(F.sftkUndoWrittenComplete([ins], {})).toBe(true);                  // an insert-only run has nothing to list
    expect(F.sftkUndoWrittenComplete([upd, ins], { r1: [] })).toBe(true);
    expect(F.sftkUndoWrittenComplete([{ id: 'r3', summary: { Account: { updatedSource: 1 } } }], {})).toBe(false);
    expect(F.sftkUndoWrittenComplete([{ id: 'r4', summary: { Contact: { overwritten: 2 } } }], null)).toBe(false);
    expect(F.sftkUndoWrittenComplete([{ id: 'r5', summary: {}, fieldChangesNotStored: 40 }], {})).toBe(false);
    expect(F.sftkUndoWrittenComplete([], {})).toBe(false);
    expect(F.sftkUndoWrittenComplete(null, null)).toBe(false);
  });

  it('the planner asks whether the list is whole and the page words the two cases apart', () => {
    expect(UI).toContain("writtenComplete = typeof sftkUndoWrittenComplete === 'function' && sftkUndoWrittenComplete(sibs, full);");
    expect(UI).toContain('written[o.objType] || null, editable, writtenComplete)');
    expect(RB).toContain("part.state === 'notRun' ? 'edited after the run → left alone: History lists no field the run changed on this record");
    expect(RB).toContain("'are'} not among the records History lists as changed by the run");
    // a verdict never claims whose change it was: a relinked lookup is written by the run without a History line
    expect(F.sftkUndoVerdictText('notRun')).not.toMatch(/someone else/);
    expect(F.sftkUndoVerdictText('notRun')).toMatch(/set it by hand/);
    // what a completed rollback does to this choice is said before the user confirms
    expect(RB).toContain('closes this run, and this choice is not offered again: tick now every edited record you want restored in part');
  });

  it('100,000 records are decided without a call — the size a restore point holds', () => {
    expect(F.sftkUndoMaxRows()).toBe(250000);   // 100,000 until 2026-12-15; the pass below is still run on 100,000
    const n = F.sftkUndoMaxRows();
    const beforeById = {}; const now = new Map(); const written = {}; const ids = [];
    for (let i = 0; i < n; i++) {
      const id = `r${i}`; ids.push(id);
      beforeById[id] = { Id: id, Name: `Old ${i}`, Phone: '1' };
      now.set(id, { Id: id, Name: `New ${i}`, Phone: i % 2 ? '1' : '7' });   // every other one: Phone edited by someone
      written[id] = { Name: `New ${i}` };
    }
    const p = F.sftkUndoPartPlan(ids, beforeById, now, written, null);
    expect(p.eligible).toBe(n);
    expect(p.restoreFields).toBe(n);
    expect(p.keptFields).toBe(n / 2);
    const part = F.sftkUndoPartChanged(p.rows, new Set(ids), beforeById);
    const payload = F.sftkUndoRestorePayload('Account', part);
    expect(payload.length).toBe(n);
    expect(payload[0]).toEqual({ attributes: { type: 'Account' }, Id: 'r0', Name: 'Old 0' });   // Phone is not in the write
  });

  it('the plan path reads the org per object, never per record', () => {
    const plan = UI.slice(UI.indexOf('async function sftkUndoBuildPlan('), UI.indexOf('\nasync function sftkUndoExecute('));
    expect(plan).toContain('sftkUndoPartPlan(scoped.changedLaterIds, before.byId, nowById, written[o.objType] || null, editable, writtenComplete)');
    expect(plan).toContain('await sftkFcLoad(sibs.map(h => h.id))');
    // no query keyed on one record id anywhere in the planner
    expect(/WHERE Id = /.test(plan)).toBe(false);
    // a helper from another file is guarded: the planner is also sliced out alone by other tests
    expect(plan).toContain("typeof sftkUndoPartPlan === 'function'");
    expect(plan).toContain("typeof sftkUndoWrittenIndex === 'function'");
  });
});

describe('sftkUndoPartChanged / sftkUndoPartVerify', () => {
  const rows = [
    { id: 'a1', state: 'fields', restore: ['Name'], kept: [{ field: 'Phone', verdict: 'edited' }] },
    { id: 'a2', state: 'fields', restore: [], kept: [{ field: 'Phone', verdict: 'edited' }] },
    { id: 'a3', state: 'fields', restore: ['Name'], kept: [] },
  ];
  const beforeById = { a1: BEFORE, a2: { ...BEFORE, Id: 'a2' }, a3: { ...BEFORE, Id: 'a3' } };

  it('only ticked records with a field to restore become work; nothing ticked → nothing', () => {
    expect(F.sftkUndoPartChanged(rows, new Set(), beforeById)).toEqual([]);
    const part = F.sftkUndoPartChanged(rows, new Set(['a1', 'a2']), beforeById);
    expect(part).toEqual([{ id: 'a1', before: BEFORE, fields: ['Name'], kept: [{ field: 'Phone', verdict: 'edited' }], partial: true }]);
    expect(F.sftkUndoRestorePayload('Account', part)).toEqual([{ attributes: { type: 'Account' }, Id: 'a1', Name: 'Acme' }]);
  });

  it('verified on the fields written, not on the fields kept', () => {
    const part = F.sftkUndoPartChanged(rows, new Set(['a1', 'a3']), beforeById);
    // after the restore: a1 still differs in Phone (kept on purpose), a3 matches the restore point
    const ok = F.sftkUndoPartVerify({ changed: [{ id: 'a1', fields: ['Phone'] }], deleted: [] }, part);
    expect(ok).toEqual({ done: 2, failed: 0, stillDiffer: 1 });
    // the org refused a1: Name still differs → failed
    expect(F.sftkUndoPartVerify({ changed: [{ id: 'a1', fields: ['Name', 'Phone'] }], deleted: [] }, part)).toEqual({ done: 1, failed: 1, stillDiffer: 1 });
    // a3 was deleted while the rollback ran → not done
    expect(F.sftkUndoPartVerify({ changed: [], deleted: ['a3'] }, part)).toEqual({ done: 1, failed: 1, stillDiffer: 0 });
  });

  it('the words carry the three counts', () => {
    expect(F.sftkUndoPartText(1200, 3400, 56)).toBe('1,200 edited record(s) in part: 3,400 field(s) nobody touched go back, 56 field(s) changed since stay as they are');
  });

  it('the History summary counts them, and only when there are any', () => {
    expect(F.sftkUndoResultSummary({ A: { restored: 3, partRestored: 2 } }).A.partRestored).toBe(2);
    expect('partRestored' in F.sftkUndoResultSummary({ A: { restored: 3 } }).A).toBe(false);
  });
});

// ── sftkUndoExecute, run for real against a stubbed org ─────────────────────
const sliceFn = (src, name) => {
  const m = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(src);
  return src.slice(m.index, src.indexOf('\n}', m.index) + 2);
};
function harness(env) {
  const pure = ['sftkUndoPickCoverage', 'sftkUndoLeftText', 'sftkUndoKeptOnlyText', 'sftkUndoRowLabel', 'sftkUndoRunStatus',
    'sftkUndoResultSummary', 'sftkUndoVerifyLine', 'sftkUndoVerifyCounts', 'sftkUndoReadQuote', 'sftkUndoSnapshotSoql',
    'sftkUndoDiff', 'sftkUndoRestorePayload', 'sftkUndoCapture', 'sftkUndoScopeByTime',
    'sftkUndoSameValue', 'sftkUndoFieldVerdicts', 'sftkUndoPartPlan', 'sftkUndoPartChanged', 'sftkUndoPartVerify', 'sftkUndoPartText']
    .map(n => sliceFn(PURE, n)).join('\n');
  return new Function('env', `
    const { sendBg, showToast, _history, window } = env;
    const genId = p => p + '_test';
    const orgLabel = u => String(u).replace('https://', '');
    const _sftkUndoPersist = async () => {};
    const recordActivity = () => {};
    let _sftkUndoBusy = null; let _sftkUndoSeq = 0;
    ${pure}
    ${sliceFn(UI, 'sftkUndoExecute')}
    return { sftkUndoExecute, sftkUndoCapture, sftkUndoDiff, sftkUndoScopeByTime, sftkUndoPartPlan };
  `)(env);
}
// The org holds 3 Accounts. The run overwrote Name + Phone on all three; after
// it ended, someone changed Phone on e1 and e2 (so they are "edited after the
// run"); u1 was not touched since.
function scene() {
  const END = '2026-12-01T10:00:00.000Z';
  const beforeRows = [
    { Id: 'u1', Name: 'Old U', Phone: '1' }, { Id: 'e1', Name: 'Old E1', Phone: '1' }, { Id: 'e2', Name: 'Old E2', Phone: '1' },
  ];
  const rows = new Map([
    ['u1', { Id: 'u1', Name: 'Run U', Phone: '2', LastModifiedDate: '2026-12-01T09:59:00.000+0000' }],
    ['e1', { Id: 'e1', Name: 'Run E1', Phone: '777', LastModifiedDate: '2026-12-02T08:00:00.000+0000' }],
    ['e2', { Id: 'e2', Name: 'Run E2', Phone: '888', LastModifiedDate: '2026-12-02T08:00:00.000+0000' }],
  ]);
  const written = { u1: { Name: 'Run U', Phone: '2' }, e1: { Name: 'Run E1', Phone: '2' }, e2: { Name: 'Run E2', Phone: '2' } };
  const sent = [];
  const env = { _history: [], window: {}, showToast: () => {},
    sendBg: async msg => {
      sent.push(msg);
      if (msg.type === 'SF_COLLECTIONS_UPDATE') return msg.records.map(r => { const { attributes, Id, ...vals } = r; Object.assign(rows.get(Id), vals); return { id: Id, success: true }; });
      if (msg.type === 'SF_QUERY_ALL') return { records: [...rows.values()].map(r => ({ ...r })) };
      return { error: 'unexpected ' + msg.type };
    } };
  const h = harness(env);
  const before = h.sftkUndoCapture(beforeRows);
  const nowRows = [...rows.values()].map(r => ({ ...r }));
  const diff = h.sftkUndoDiff(before, nowRows);
  const scoped = h.sftkUndoScopeByTime(diff, nowRows, END);
  const nowById = new Map(nowRows.map(r => [r.Id, r]));
  const part = h.sftkUndoPartPlan(scoped.changedLaterIds, before.byId, nowById, written, null);
  const leg = { orgUrl: 'https://tgt.example', sid: 'x' };
  const item = { key: 'Account', objType: 'Account', leg, fields: ['Name', 'Phone'], before, nowCount: rows.size, nowById, scoped, part, keptIds: [] };
  const sibling = { id: 'run1', undo: { status: 'ready', objects: ['Account'] } };
  const ctx = { run: { id: 'run1', profileName: 'Accounts', summary: {} }, ev: {}, legs: [leg], plan: [item], siblings: [sibling] };
  const lines = [];
  return { h, env, ctx, item, rows, sent, lines, io: { log: (i, m) => lines.push(m) } };
}

describe('sftkUndoExecute — Leave alone stays the default; a tick restores only the untouched fields', () => {
  it('the scene: two records are edited after the run, each with one field to restore and one to keep', () => {
    const s = scene();
    expect(s.item.scoped.changed.map(c => c.id)).toEqual(['u1']);
    expect(s.item.scoped.changedLaterIds).toEqual(['e1', 'e2']);
    expect(s.item.part.eligible).toBe(2);
    expect(s.item.part.rows[0].restore).toEqual(['Name']);
    expect(s.item.part.rows[0].kept).toEqual([{ field: 'Phone', verdict: 'edited' }]);
  });

  it('default (no picks, and picks without a tick): the edited records are not written at all', async () => {
    for (const picks of [null, { Account: { del: new Set(), res: new Set(['u1']), force: new Set(), part: new Set() } }]) {
      const s = scene();
      const r = await s.h.sftkUndoExecute(s.ctx, picks, s.io);
      const upd = s.sent.filter(m => m.type === 'SF_COLLECTIONS_UPDATE').flatMap(m => m.records);
      expect(upd.map(x => x.Id)).toEqual(['u1']);
      expect(s.rows.get('e1')).toMatchObject({ Name: 'Run E1', Phone: '777' });
      expect(r.status).toBe('success');
      expect(r.results.Account.leftAlone).toBe(2);
      expect(r.results.Account.partRestored).toBe(undefined);
    }
  });

  it('ticked: only the field nobody touched is written; the edit stays; the result names both per record', async () => {
    const s = scene();
    const picks = { Account: { del: new Set(), res: new Set(['u1']), force: new Set(), part: new Set(['e1']) } };
    const r = await s.h.sftkUndoExecute(s.ctx, picks, s.io);
    const upd = s.sent.filter(m => m.type === 'SF_COLLECTIONS_UPDATE').flatMap(m => m.records);
    expect(upd).toEqual([
      { attributes: { type: 'Account' }, Id: 'u1', Name: 'Old U', Phone: '1' },
      { attributes: { type: 'Account' }, Id: 'e1', Name: 'Old E1' },            // Phone is NOT in the write
    ]);
    expect(s.rows.get('e1')).toMatchObject({ Name: 'Old E1', Phone: '777' });   // the person's edit is intact
    expect(s.rows.get('e2')).toMatchObject({ Name: 'Run E2', Phone: '888' });   // not ticked → untouched
    const res = r.results.Account;
    expect(res.restored).toBe(2);
    expect(res.partRestored).toBe(1);
    expect(res.remaining).toBe(0);              // e1's kept Phone is not "still differs"
    expect(res.leftAlone).toBe(1);              // e2 only
    expect(r.status).toBe('success');
    expect(res.restoredRecords).toEqual([
      { id: 'u1', name: 'Run U', fields: ['Name', 'Phone'] },
      { id: 'e1', name: 'Run E1', fields: ['Name'], partial: true, kept: [{ field: 'Phone', verdict: 'edited' }] },
    ]);
    // the History entry carries the same per-record detail
    expect(r.entry.summary.Account.partRestored).toBe(1);
    expect(r.entry.summary.Account.restoredRecords[1].kept).toEqual([{ field: 'Phone', verdict: 'edited' }]);
    expect(s.lines.some(m => /1 edited record\(s\) in part: 1 field\(s\) nobody touched go back, 1 field\(s\) changed since stay/.test(m))).toBe(true);
    expect(s.lines.some(m => /1 edited record\(s\) restored in part and verified/.test(m))).toBe(true);
  });

  it('only edited records ticked, nothing else: it still runs, and writes just those fields', async () => {
    const s = scene();
    const picks = { Account: { del: new Set(), res: new Set(), force: new Set(), part: new Set(['e1', 'e2']) } };
    const r = await s.h.sftkUndoExecute(s.ctx, picks, s.io);
    const upd = s.sent.filter(m => m.type === 'SF_COLLECTIONS_UPDATE').flatMap(m => m.records);
    expect(upd.map(x => Object.keys(x).filter(k => k !== 'attributes'))).toEqual([['Id', 'Name'], ['Id', 'Name']]);
    expect(r.results.Account.partRestored).toBe(2);
    // u1 was in the plan and left in place → the run is not closed as rolled back
    expect(r.status).toBe('partial');
  });

  it('a restore in part the org refuses is a failure, never "verified"', async () => {
    const s = scene();
    const real = s.env.sendBg;
    s.env.sendBg = async msg => msg.type === 'SF_COLLECTIONS_UPDATE'
      ? msg.records.map(r => ({ id: r.Id, success: false, errors: [{ message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION' }] })) : real(msg);
    const h = harness(s.env);
    const picks = { Account: { del: new Set(), res: new Set(), force: new Set(), part: new Set(['e1']) } };
    const r = await h.sftkUndoExecute(s.ctx, picks, s.io);
    expect(r.results.Account.restoreFailed).toBe(1);
    expect(r.results.Account.remaining).toBe(1);
    expect(r.status).toBe('failed');
  });
});

describe('the rollback page — an explicit choice, with counts before the confirmation', () => {
  it('the tick is never set by default and travels to the executor as picks.part', () => {
    expect(RB).toContain("force: new Set(), part: new Set() };   // part: never ticked by default");
    expect(RB).toContain('picks[k] = { del: s.del, res: s.res, force: s.force, part: s.part || new Set() };');
    expect(RB).toContain('data-rb-pick="part|');
  });
  it('the counts are on the tab, on the button and in the confirmation', () => {
    expect(RB).toContain('Ticked now: <b>${N(pc.records)}</b> record(s), ${N(pc.back)} field(s) go back, ${N(pc.stay)} stay.');
    expect(RB).toContain('restore in part ${n(t.part)}');
    expect(RB).toContain('if (pc.records) bits.push(`restore ${sftkUndoPartText(pc.records, pc.back, pc.stay)}`);');
    expect(RB).toContain('Restore the fields nobody touched');
  });
  it('the size it reaches is said, from the restore point limit', () => {
    expect(RB).toContain('up to ${N(sftkUndoMaxRows())} per object');
  });
  it('the report names, per record, the fields that went back and the ones kept', () => {
    expect(RB).toContain('in part · went back: ');
    expect(RB).toContain('sftkUndoVerdictShort(k.verdict)');
  });
  it('the limits list points at the choice', () => {
    expect(F.sftkUndoLimits().some(l => /restore only the fields nobody touched/.test(l))).toBe(true);
  });
});
