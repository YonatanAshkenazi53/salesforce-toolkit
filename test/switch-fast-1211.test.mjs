// 2026-12-11 — the ticked flows and validation rules are switched off and back on several at a time (four), not one
// after the other. What must hold: results in input order, never more than the bound in flight, two rules of one
// object never together, a packaged rule (a deploy) alone, one failure does not stop the others, and what went off
// is remembered and switched back on when another could not be switched off.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const W = extractFunctions('sftk-write.js', ['sftkRunBounded', 'sftkWriteLockRefusal', 'sftkWriteVerified', '_sftkWriteVerifiedCore', 'sftkWriteVerifiedAll']);
const WRITE = { 'sftk-write.js': ['sftkWriteVerified', '_sftkWriteVerifiedCore', 'sftkWriteVerifiedAll', 'sftkRunBounded', 'sftkWriteLockRefusal'] };
const VP = extractFunctions('sftk-vrpause.js',
  ['_sftkVpLit', '_sftkVpReadPkg', 'sftkVrPausePkgInner', 'sftkVrPausePkgFiles', '_sftkVpWriteMsg', '_sftkVpMemory', '_sftkVpBody', 'sftkVrPauseMaybeOff', 'sftkVrPauseLockOf', '_sftkVpSwitch', 'sftkVrPauseOff', 'sftkVrPauseOn', 'sftkVrPauseHydrate'], WRITE);
const FP = extractFunctions('sftk-flowpause.js', ['_sftkFpLit', '_sftkFpMemory', 'sftkFlowPauseMaybeOff', '_sftkFpSwitch', 'sftkFlowPauseOff', 'sftkFlowPauseOn'], WRITE);

const tick = (ms = 1) => new Promise(r => setTimeout(r, ms));
// a worker that records how many ran together, and which keys were in flight together
function meter(keyOf) {
  const m = { now: 0, peak: 0, starts: [], clash: [], live: new Map() };
  m.work = async (item, i) => {
    const k = keyOf ? keyOf(item, i) : null;
    if (k !== null && m.live.get(k)) m.clash.push(k);
    if (k !== null) m.live.set(k, true);
    m.now++; m.peak = Math.max(m.peak, m.now); m.starts.push(item);
    await tick(item && item.ms ? item.ms : 2);
    m.now--; if (k !== null) m.live.set(k, false);
    if (item && item.boom) throw new Error(`boom ${item.id}`);
    return `done ${item && item.id !== undefined ? item.id : item}`;
  };
  return m;
}

describe('sftkRunBounded — the runner (pure)', () => {
  it('results come back in input order, whatever finishes first', async () => {
    const items = [{ id: 0, ms: 12 }, { id: 1, ms: 1 }, { id: 2, ms: 6 }, { id: 3, ms: 1 }, { id: 4, ms: 3 }];
    const m = meter();
    const out = await W.sftkRunBounded(items, m.work, { limit: 3 });
    expect(out.map(x => x.value)).toEqual(['done 0', 'done 1', 'done 2', 'done 3', 'done 4']);
  });
  it('never more than the bound in flight — 4 by default, and it does reach it', async () => {
    const items = Array.from({ length: 13 }, (_, id) => ({ id }));
    const a = meter(); await W.sftkRunBounded(items, a.work);
    expect(a.peak).toBe(4);
    const b = meter(); await W.sftkRunBounded(items, b.work, { limit: 2 });
    expect(b.peak).toBe(2);
    const c = meter(); await W.sftkRunBounded(items, c.work, { limit: 1 });
    expect(c.peak).toBe(1);
    expect(c.starts.map(x => x.id)).toEqual(items.map(x => x.id));
    const d = meter(); await W.sftkRunBounded(items, d.work, { limit: 0 });   // a senseless bound falls back to the default
    expect(d.peak).toBe(4);
  });
  it('two items of one key go one after the other; different keys go side by side', async () => {
    const items = [{ id: 0, o: 'Account' }, { id: 1, o: 'Account' }, { id: 2, o: 'Account' }, { id: 3, o: 'Contact' }, { id: 4, o: 'Contact' }, { id: 5, o: 'Lead' }];
    const m = meter(x => x.o);
    const out = await W.sftkRunBounded(items, m.work, { limit: 4, lockOf: x => x.o });
    expect(m.clash).toEqual([]);
    expect(m.peak).toBe(3);                                  // three objects, so three at most
    expect(out.every(x => x.value)).toBe(true);
    // within one object the input order is kept
    expect(m.starts.filter(x => x.o === 'Account').map(x => x.id)).toEqual([0, 1, 2]);
  });
  it('several keys per item: all of them must be free', async () => {
    const items = [{ id: 0, k: ['a', 'b'] }, { id: 1, k: ['b', 'c'] }, { id: 2, k: ['c'] }, { id: 3, k: ['d'] }];
    const live = new Set(), clash = [];
    await W.sftkRunBounded(items, async it => {
      for (const k of it.k) { if (live.has(k)) clash.push(k); live.add(k); }
      await tick(3);
      for (const k of it.k) live.delete(k);
    }, { lockOf: x => x.k });
    expect(clash).toEqual([]);
  });
  it("the key '*' runs alone, in its turn, and is not overtaken for ever", async () => {
    const items = [{ id: 0 }, { id: 1 }, { id: 2, solo: true }, { id: 3 }, { id: 4 }, { id: 5 }];
    const withSolo = [];
    let now = 0;
    const startOrder = [];
    await W.sftkRunBounded(items, async it => {
      now++; startOrder.push(it.id);
      if (it.solo) withSolo.push(now);
      await tick(3);
      if (it.solo) withSolo.push(now);
      now--;
    }, { lockOf: x => (x.solo ? '*' : null) });
    expect(withSolo).toEqual([1, 1]);                        // alone when it started and alone when it ended
    expect(startOrder.indexOf(2)).toBe(2);                   // after 0 and 1, before 3, 4, 5
  });
  it('one failure — thrown or rejected — does not stop the others, and is reported in its own place', async () => {
    const items = [{ id: 0 }, { id: 1, boom: true }, { id: 2 }, { id: 3, boom: true }, { id: 4 }];
    const m = meter();
    const out = await W.sftkRunBounded(items, m.work, { limit: 2 });
    expect(out.map(x => (x.error ? x.error.message : x.value))).toEqual(['done 0', 'boom 1', 'done 2', 'boom 3', 'done 4']);
    const sync = await W.sftkRunBounded([1, 2, 3], x => { if (x === 2) throw new Error('sync'); return x; });
    expect(sync.map(x => (x.error ? 'E' : x.value))).toEqual([1, 'E', 3]);
  });
  it('a lockOf that throws puts that item alone; nothing to run answers at once', async () => {
    expect(await W.sftkRunBounded([], async () => 1)).toEqual([]);
    expect(await W.sftkRunBounded(null, async () => 1)).toEqual([]);
    let now = 0, peakAt1 = 0;
    await W.sftkRunBounded([0, 1, 2], async x => { now++; if (x === 1) peakAt1 = now; await tick(2); now--; }, { lockOf: x => { if (x === 1) throw new Error('no key'); return null; } });
    expect(peakAt1).toBe(1);
  });
});

describe('sftkWriteVerifiedAll with concurrency', () => {
  const item = (id, ms, answer) => ({ describe: `W${id}`, write: async () => { await tick(ms); return typeof answer === 'function' ? answer() : (answer || {}); } });
  it('results stay aligned with the items, and the one batched re-read sees them all', async () => {
    let seen = null;
    const r = await W.sftkWriteVerifiedAll([item(0, 9), item(1, 1, { error: 'HTTP 400: no' }), item(2, 4), item(3, 1)], {
      concurrency: 4,
      verifyAll: async results => { seen = results.map(x => x.accepted); return results.map((x, i) => ({ ok: true, text: `W${i} verified` })); },
    });
    expect(seen).toEqual([true, false, true, true]);
    expect(r.results.map(x => x.text)).toEqual(['W0 verified', 'W1: refused — HTTP 400: no', 'W2 verified', 'W3 verified']);
    expect(r.text).toBe('3 verified · 1 refused of 4');
  });
  it('a write refused for a Salesforce lock is sent once more, alone, after the pass', async () => {
    let now = 0, calls = 0, retryAlone = null;
    const locked = { describe: 'L', write: async () => {
      calls++; now++;
      if (calls === 2) retryAlone = now === 1;
      await tick(3); now--;
      return calls === 1 ? { error: 'HTTP 400: UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record' } : {};
    } };
    const other = id => ({ describe: `O${id}`, write: async () => { now++; await tick(6); now--; return {}; } });
    const r = await W.sftkWriteVerifiedAll([other(0), locked, other(2)], { concurrency: 4, verifyAll: async rs => rs.map(() => ({ ok: true })) });
    expect(calls).toBe(2);
    expect(retryAlone).toBe(true);
    expect(r.ok).toBe(3);
  });
  it('any other refusal is not sent again', async () => {
    let calls = 0;
    const r = await W.sftkWriteVerifiedAll([{ describe: 'X', write: async () => { calls++; return { error: 'HTTP 400: FIELD_INTEGRITY_EXCEPTION' }; } }], { concurrency: 4, verifyAll: async () => [] });
    expect(calls).toBe(1);
    expect(r.failed).toBe(1);
    expect(W.sftkWriteLockRefusal('ORG_ADMIN_LOCKED: admin operation already in progress')).toBe(true);
    expect(W.sftkWriteLockRefusal('Request timed out after 30 s')).toBe(false);
    expect(W.sftkWriteLockRefusal('')).toBe(false);
  });
  it('without concurrency — and with stopOnRefusal — the writes still go one after the other', async () => {
    let now = 0, peak = 0;
    const w = answer => ({ describe: 'S', write: async () => { now++; peak = Math.max(peak, now); await tick(2); now--; return answer || {}; } });
    await W.sftkWriteVerifiedAll([w(), w(), w()], { verifyAll: async rs => rs.map(() => ({ ok: true })) });
    expect(peak).toBe(1);
    const r = await W.sftkWriteVerifiedAll([w(), w({ error: 'no' }), w()], { concurrency: 4, stopOnRefusal: true, verifyAll: async rs => rs.map(() => ({ ok: true })) });
    expect(peak).toBe(1);
    expect(r.results.length).toBe(2);
  });
  it('the journal hears each item once, in input order', async () => {
    const heard = [];
    globalThis.sftkHistoryNote = (j, out, d) => heard.push(d);
    try {
      await W.sftkWriteVerifiedAll([item(0, 8), item(1, 1), item(2, 4)], { concurrency: 4, journal: {}, verifyAll: async rs => rs.map(() => ({ ok: true })) });
    } finally { delete globalThis.sftkHistoryNote; }
    expect(heard).toEqual(['W0', 'W1', 'W2']);
  });
  it('with a verify per item (no batched re-read) the journal still hears each item once — the verdict of the second try after a lock refusal', async () => {
    const heard = [];
    globalThis.sftkHistoryNote = (j, out, d) => heard.push(`${d}:${out.ok}`);
    let calls = 0;
    const own = (id, ms, write) => ({ describe: `W${id}`, write: write || (async () => { await tick(ms); return {}; }), verify: async () => ({ ok: true }) });
    try {
      const r = await W.sftkWriteVerifiedAll([own(0, 6), own(1, 1, async () => (++calls === 1 ? { error: 'HTTP 400: UNABLE_TO_LOCK_ROW' } : {})), own(2, 3)], { concurrency: 4, journal: {} });
      expect(r.ok).toBe(3);
    } finally { delete globalThis.sftkHistoryNote; }
    expect(calls).toBe(2);
    expect(heard).toEqual(['W0:true', 'W1:true', 'W2:true']);
  });
});

describe('the pause modules on the runner', () => {
  let store, history, live, peak, perObj, clash, patches;
  const ORG = 'https://t.my.salesforce.com', KEY = 't.my.salesforce.com', sess = { orgUrl: ORG, sid: 'S' };
  beforeEach(() => {
    store = {}; history = []; live = 0; peak = 0; perObj = new Map(); clash = []; patches = [];
    globalThis.sftkOrgKey = u => String(u).replace(/^https?:\/\//, '');
    globalThis.SFTK_VRPAUSE_KEY = 'sftk_vr_run_paused';
    globalThis.SFTK_FLOWPAUSE_KEY = 'sftk_flow_run_paused';
    globalThis.orgLabel = () => 't';
    globalThis.sftkMetaForPatch = md => ({ ...md });
    globalThis.sftkBuildStoredZip = files => files.map(f => new TextDecoder().decode(f.data)).join('|');
    globalThis.sftkHistoryBegin = () => ({});
    globalThis.sftkHistoryEnd = async (j, end) => { history.push(end); };
    globalThis.sftkHistoryNote = () => {};
    globalThis.chrome = { storage: { local: { get: async k => ({ [k]: store[k] }), set: async v => { Object.assign(store, JSON.parse(JSON.stringify(v))); } } } };
  });
  afterEach(() => { for (const k of ['SFTK_VRPAUSE_KEY', 'SFTK_FLOWPAUSE_KEY', 'sftkOrgKey', 'orgLabel', 'sftkMetaForPatch', 'sftkBuildStoredZip', 'sftkHistoryBegin', 'sftkHistoryEnd', 'sftkHistoryNote', 'chrome']) delete globalThis[k]; });

  const busy = async obj => {
    live++; peak = Math.max(peak, live);
    if (obj) { if (perObj.get(obj)) clash.push(obj); perObj.set(obj, true); }
    await tick(3);
    live--; if (obj) perObj.set(obj, false);
  };

  it('the lock of a rule: its object — a packaged rule and a rule with no object go alone', () => {
    expect(VP.sftkVrPauseLockOf({ id: '1', object: 'Account' })).toBe('obj:account');
    expect(VP.sftkVrPauseLockOf({ id: '2', object: 'ACCOUNT' })).toBe('obj:account');
    expect(VP.sftkVrPauseLockOf({ id: '3', object: 'Account', pkg: 'ns' })).toBe('*');
    expect(VP.sftkVrPauseLockOf({ id: '4' })).toBe('*');
    expect(VP.sftkVrPauseLockOf(null)).toBe('*');
  });

  // eight rules on three objects and one packaged rule; `refuse` names the ids whose switch-off Salesforce refuses
  const rulesOf = () => [
    ...['A1', 'A2', 'A3'].map(id => ({ id, name: id, object: 'Account', metadata: { active: true } })),
    ...['C1', 'C2'].map(id => ({ id, name: id, object: 'Contact', metadata: { active: true } })),
    ...['L1', 'L2', 'L3'].map(id => ({ id, name: id, object: 'Lead', metadata: { active: true } })),
    { id: 'P1', name: 'ns__P1', object: 'Case', pkg: 'ns', fullName: 'Case.ns__P1', xml: '<fullName>Case.ns__P1</fullName><active>true</active>' },
  ];
  const vrOrg = (rules, refuse) => {
    const on = new Map(rules.map(r => [r.id, true])), objOf = new Map(rules.map(r => [r.id, r.object]));
    let soloClash = 0;
    const send = async m => {
      if (m.type === 'SF_PATCH') {
        const id = m.path.split('/').pop(), want = m.body.Metadata.active;
        patches.push(`${id}:${want}`);
        await busy(objOf.get(id));
        if (!want && (refuse || []).includes(id)) return { error: 'HTTP 400: FIELD_INTEGRITY_EXCEPTION' };
        on.set(id, want); return {};
      }
      if (m.type === 'SF_METADATA_DEPLOY') {
        if (live > 0) soloClash++;
        const want = /<active>true<\/active>/.test(m.zipBase64);
        patches.push(`P1:${want}`);
        await busy('Case');
        if (live > 0) soloClash++;
        on.set('P1', want); return { success: true };
      }
      if (/SELECT Id, Active FROM ValidationRule WHERE Id IN/.test(String(m.query || ''))) return { records: [...on].map(([Id, Active]) => ({ Id, Active })) };
      return { error: 'unexpected ' + m.type };
    };
    return { on, send, solo: () => soloClash };
  };

  it('validation rules go off several at a time, never two of one object together, the packaged one alone; all remembered before the run', async () => {
    const rules = rulesOf(), o = vrOrg(rules);
    const r = await VP.sftkVrPauseOff(sess, rules, o.send);
    expect(r.ok).toBe(true);
    expect(r.off.map(x => x.id)).toEqual(rules.map(x => x.id));           // input order
    expect(clash).toEqual([]);
    expect(o.solo()).toBe(0);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);                                   // three objects with own rules
    expect([...o.on.values()].every(v => v === false)).toBe(true);
    expect(Object.keys(store.sftk_vr_run_paused[KEY]).sort()).toEqual(rules.map(x => x.id).sort());
    expect(history[0].undo.steps.length).toBe(9);
  });

  it('one rule refused: the others were still tried, the run does not start, and every rule that went off is back on and forgotten', async () => {
    const rules = rulesOf(), o = vrOrg(rules, ['A2']);
    const r = await VP.sftkVrPauseOff(sess, rules, o.send);
    expect(r.ok).toBe(false);
    expect(r.failed).toEqual(['A2 (Account): refused — HTTP 400: FIELD_INTEGRITY_EXCEPTION']);
    // every rule was asked to go off — the refusal of A2 stopped nothing
    expect(patches.filter(p => p.endsWith(':false')).map(p => p.split(':')[0]).sort()).toEqual(rules.map(x => x.id).sort());
    // restore: the eight that went off, in input order, all verified
    expect(r.restored.map(x => x.id)).toEqual(['A1', 'A3', 'C1', 'C2', 'L1', 'L2', 'L3', 'P1']);
    expect(r.restoreFailed).toEqual([]);
    expect([...o.on.values()].every(v => v === true)).toBe(true);
    expect(store.sftk_vr_run_paused).toEqual({});
    expect(clash).toEqual([]);
    expect(o.solo()).toBe(0);
  });

  it('a rule that cannot be switched back on is reported and stays remembered; the others still go back on', async () => {
    const rules = rulesOf().slice(0, 5), o = vrOrg(rules);
    const off = await VP.sftkVrPauseOff(sess, rules, o.send);
    expect(off.ok).toBe(true);
    const send = async m => (m.type === 'SF_PATCH' && m.path.endsWith('/C1') ? { error: 'HTTP 400: the formula no longer compiles' } : o.send(m));
    const back = await VP.sftkVrPauseOn(sess, off.off, send);
    expect(back.done.map(x => x.id)).toEqual(['A1', 'A2', 'A3', 'C2']);
    expect(back.failed).toEqual(['C1 (Contact): refused — HTTP 400: the formula no longer compiles']);
    expect(Object.keys(store.sftk_vr_run_paused[KEY])).toEqual(['C1']);
  });

  it('the definitions are read four at a time; the first unreadable rule in the list is the one named', async () => {
    const rules = Array.from({ length: 9 }, (_, i) => ({ id: `R${i}`, name: `R${i}`, object: 'Account' }));
    const send = bad => async m => { await busy(); return bad.includes(m.id) ? { error: 'HTTP 500' } : { Metadata: { active: true, n: m.id } }; };
    const out = await VP.sftkVrPauseHydrate(sess, rules, send([]));
    expect(out.map(r => r.metadata.n)).toEqual(rules.map(r => r.id));
    expect(peak).toBe(4);
    const again = rules.map(r => ({ id: r.id, name: r.name, object: r.object }));
    await expect(VP.sftkVrPauseHydrate(sess, again, send(['R6', 'R2']))).rejects.toThrow(/the definition of R2 \(Account\) could not be read/);
  });

  const flowsOf = n => Array.from({ length: n }, (_, i) => ({ apiName: `F${i}`, label: `F${i}`, defId: `300${i}`, version: i + 1, object: i % 2 ? 'Account' : 'Contact' }));
  const flowOrg = (flows, refuse) => {
    const ver = new Map(flows.map(f => [f.defId, f.version]));
    const send = async m => {
      if (m.type === 'SF_PATCH') {
        const id = m.path.split('/').pop(), v = m.body.Metadata.activeVersionNumber;
        patches.push(`${id}:${v}`);
        await busy(`def:${id}`);
        if (!v && (refuse || []).includes(id)) return { error: 'HTTP 400: this flow is referenced elsewhere' };
        ver.set(id, v); return {};
      }
      if (/FROM FlowDefinitionView WHERE DurableId IN/.test(String(m.query || ''))) return { records: [...ver].map(([DurableId, v]) => ({ DurableId, ActiveVersionId: v ? '301x' : null })) };
      return { error: 'unexpected ' + m.type };
    };
    return { ver, send };
  };

  it('flows go off four at a time, in input order in the answer, and back on at their own versions', async () => {
    const flows = flowsOf(10), o = flowOrg(flows);
    const off = await FP.sftkFlowPauseOff(sess, flows, o.send);
    expect(off.ok).toBe(true);
    expect(off.off.map(f => f.apiName)).toEqual(flows.map(f => f.apiName));
    expect(peak).toBe(4);
    expect(clash).toEqual([]);
    expect(Object.keys(store.sftk_flow_run_paused[KEY]).length).toBe(10);
    peak = 0;
    const back = await FP.sftkFlowPauseOn(sess, off.off, o.send);
    expect(back.failed).toEqual([]);
    expect(back.done.map(f => f.apiName)).toEqual(flows.map(f => f.apiName));
    expect(peak).toBe(4);
    expect([...o.ver.values()]).toEqual(flows.map(f => f.version));
    expect(store.sftk_flow_run_paused).toEqual({});
  });

  it('one flow refused: the others were tried, the run does not start, and the ones that went off are back on at their versions', async () => {
    const flows = flowsOf(6), o = flowOrg(flows, ['3002']);
    const off = await FP.sftkFlowPauseOff(sess, flows, o.send);
    expect(off.ok).toBe(false);
    expect(off.failed).toEqual(['F2 (Contact): refused — HTTP 400: this flow is referenced elsewhere']);
    expect(patches.filter(p => p.endsWith(':0')).length).toBe(6);
    expect(off.restored.map(f => f.apiName)).toEqual(['F0', 'F1', 'F3', 'F4', 'F5']);
    expect(off.restoreFailed).toEqual([]);
    expect([...o.ver.values()]).toEqual(flows.map(f => f.version));
    expect(store.sftk_flow_run_paused).toEqual({});
  });
});

describe('what the source must keep', () => {
  const FPS = readFileSync(new URL('../sftk-flowpause.js', import.meta.url), 'utf8');
  const VPS = readFileSync(new URL('../sftk-vrpause.js', import.meta.url), 'utf8');
  const PPS = readFileSync(new URL('../sftk-pausepanel.js', import.meta.url), 'utf8');
  const WS = readFileSync(new URL('../sftk-write.js', import.meta.url), 'utf8');
  it('both switch passes name a bound and a lock', () => {
    expect(FPS).toContain('concurrency: 4, lockOf: (it, k) => `flow:${flows[k].defId}`');
    expect(VPS).toContain('concurrency: 4, lockOf: (it, k) => sftkVrPauseLockOf(rules[k])');
  });
  it('the runner is guarded where a test may extract the caller alone', () => {
    expect(WS).toContain("typeof sftkRunBounded === 'function'");
    expect(VPS).toContain("typeof sftkRunBounded === 'function'");
  });
  it('a duplicate rule is still never written: the panel module sends no write', () => {
    expect(PPS).not.toMatch(/SF_PATCH|SF_METADATA_DEPLOY|sftkWriteVerified/);
  });
});
