// Apex Debugger — the execution tree, the call tree, the flame graph and the local log (owner 2026-11-30).
// The fixtures are real FINEST logs of a scratch org cut to their structural lines (test/fixtures/apex-logs/README.md).
//
// The rule these tests hold the build to (owner 2026-11-30: "This and our recursion feature should not colide and
// work together"): the tree and the Recursion / Loop detection read nesting the same way. Every fixture goes through
// both, and a unit that is a recursion in one and not in the other, or with another count, fails the suite.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { extractFunction, extractFunctions } from './extract.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');
const fx = n => read('test/fixtures/apex-logs/' + n);
const DBG = read('apex-debugger.js'), TREE = read('apex-log-tree.js'), EXEC = read('apex-log-exec.js');

// the tree module in a vm, with the two grammar helpers it shares with the debugger
const slice = (src, name) => { const m = new RegExp('^function ' + name + '\\(', 'm').exec(src); return src.slice(m.index, src.indexOf('\n}', m.index) + 2); };
const T = (() => {
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(slice(DBG, 'sftkTriggerName') + '\n' + slice(DBG, 'sftkLogNestingReset') + '\n' + TREE +
    '\n;globalThis.T = { sftkLogTreeBuild, sftkLogTreeMeasure, sftkLogTreeRecursion, sftkLogTreeGroups, sftkLogTreeSlowest, sftkLogTreePathTo, sftkLogTreeFindLoop, sftkFlameLayout, sftkFlameHit, sftkLogNsText };', ctx);
  return ctx.T;
})();
const tree = text => { const t = T.sftkLogTreeMeasure(T.sftkLogTreeBuild(text)); t.loops = T.sftkLogTreeRecursion(t); return t; };

// the real debugger in a vm, for its own parser (the Recursion / Loop detection)
const parseLog = (() => {
  const ctx = { console, Date, Math, JSON, Promise, Map, Set, Array, Object, String, Number, RegExp, Error,
    setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {},
    document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, createElement: () => ({ style: {} }) },
    chrome: { runtime: { sendMessage: () => {}, lastError: null } } };
  ctx.globalThis = ctx; vm.createContext(ctx);
  vm.runInContext(DBG + '\n;globalThis.ApexDebugger = ApexDebugger;', ctx);
  return ctx.ApexDebugger._test.parseLog;
})();
const norm = list => list.map(r => `${r.type}|${r.name}|${r.count}|${r.depth}`).sort();
const find = (nd, pred, out = []) => { if (pred(nd)) out.push(nd); for (const c of (nd.c || [])) find(c, pred, out); return out; };

describe('the tree and the Recursion / Loop detection agree, on every fixture', () => {
  for (const f of ['trigger-reenters.log', 'flow-then-trigger.log', 'exceptions-callout.log', 'flow-reenters.synthetic.log']) {
    it(f, () => {
      const text = fx(f);
      expect(norm(tree(text).loops)).toEqual(norm(parseLog(text).recursions));
    });
  }
  it('…and the lists are not empty where the log loops', () => {
    expect(norm(parseLog(fx('trigger-reenters.log')).recursions)).toEqual(['trigger|SFTK_Dbg_Loop|6|0']);
    expect(norm(parseLog(fx('flow-reenters.synthetic.log')).recursions)).toEqual(['flow|Account Rollup|4|1']);
    expect(parseLog(fx('exceptions-callout.log')).recursions).toEqual([]);
  });
});

describe('a real trigger that updates its own record', () => {
  const t = tree(fx('trigger-reenters.log'));
  const trg = find(t.root, n => n.k === 'trigger');
  it('is in the tree six times, each inside the DML of the one before', () => {
    expect(trg.length).toBe(6);
    expect(trg.map(n => n.lp || 0)).toEqual([0, 1, 2, 3, 4, 5]);
    for (let i = 1; i < trg.length; i++) { expect(trg[i].p.k).toBe('dml'); expect(trg[i].p.p).toBe(trg[i - 1]); }
    expect(trg.every(n => n.rp === 1)).toBe(true);
    expect(trg[0].x).toBe('AfterUpdate on Account');
  });
  it('every unit ends at or after its start, inside its parent, and self time is what its children leave', () => {
    for (const n of find(t.root, n => n !== t.root)) {
      expect(n.e).toBeGreaterThanOrEqual(n.s);
      if (n.p !== t.root) { expect(n.s).toBeGreaterThanOrEqual(n.p.s); expect(n.e).toBeLessThanOrEqual(n.p.e); }
      expect(n.sf).toBe(Math.max(0, n.d - (n.c || []).reduce((a, c) => a + c.d, 0)));
    }
  });
  it('counts the queries and the DML under each unit', () => {
    const run = find(t.root, n => n.n === 'Helper.run(Id)')[0];
    expect([run.q, run.m]).toEqual([4, 6]);
    expect(find(t.root, n => n.k === 'txn')[0].m).toBe(8);
  });
  it('the call tree merges the same unit of a level into one row', () => {
    const bump = find(t.root, n => n.n === 'Helper.bump(List<Account>)');
    const rows = T.sftkLogTreeGroups(bump);
    const soql = rows.find(g => g.k === 'soql');
    expect(soql.count).toBe(3);
    expect(soql.d).toBe(soql.inst.reduce((a, n) => a + n.d, 0));
    expect(rows[0].d).toBeGreaterThanOrEqual(rows[1].d);   // slowest first
  });
  it('the banner’s line jumps to the first run that started inside itself', () => {
    const nd = T.sftkLogTreeFindLoop(t, 'trigger', 'SFTK_Dbg_Loop');
    expect(nd).toBe(trg[1]);
    expect(T.sftkLogTreePathTo(nd).map(s => s.k)).toEqual(['txn', 'unit', 'method', 'method', 'dml', 'trigger', 'dml', 'trigger']);
    expect(T.sftkLogTreeFindLoop(t, 'trigger', 'Nobody')).toBe(null);
  });
  it('the slowest path ends on the unit that spent its time in itself', () => {
    const path = T.sftkLogTreeSlowest(t.root);
    expect(path[path.length - 1]).toEqual({ k: 'dml', n: 'Delete Account' });
  });
});

describe('a flow, as Salesforce logs it', () => {
  const t = tree(fx('flow-then-trigger.log'));
  const flow = find(t.root, n => n.k === 'flow');
  it('is one unit for the whole batch, named by the flow’s label, holding what its save fired', () => {
    expect(flow.map(n => n.n)).toEqual(['Flow: SFTK Dbg Loop']);
    expect(flow[0].fl).toEqual({ 'SFTK Dbg Loop': 1 });
    expect(find(flow[0], n => n.k === 'trigger').length).toBe(5);
    expect(find(flow[0], n => n.k === 'el' && /the save/.test(n.x)).length).toBe(1);
    expect(flow[0].lp).toBeUndefined();
  });
  it('a flow started again inside its own save is a re-entry; three interviews of one batch are not', () => {
    const s = tree(fx('flow-reenters.synthetic.log'));
    const fl = find(s.root, n => n.k === 'flow');
    expect(fl.map(n => [n.n, n.lp || 0])).toEqual([['Flow: Account Rollup', 0], ['Flow: Contact Sync', 0], ['Flow: Account Rollup', 1]]);
    expect(fl[0].fl).toEqual({ 'Account Rollup': 3 });
    expect(T.sftkLogTreeFindLoop(s, 'flow', 'Account Rollup')).toBe(fl[2]);
    // the detection, from the lines: recursed, depth 1, four interviews
    const p = parseLog(fx('flow-reenters.synthetic.log'));
    expect(p.flows['Account Rollup'].recursed).toBe(true);
    expect(p.flows['Account Rollup'].count).toBe(4);
    expect(p.flows['Contact Sync'].recursed).toBe(false);
  });
  it('the detection reads the batch lines (before: the re-entry above was never seen)', () => {
    expect(DBG).toContain("case 'FLOW_START_INTERVIEWS_BEGIN':\n          flowBatches.push({ names: new Set() });");
    expect(DBG).toContain('flowBatches.slice(0, -1).filter(b => b.names.has(name)).length;');
    expect(DBG).toContain('flowBatches.length = 0;');
  });
});

describe('exceptions, a refused callout, a log with holes', () => {
  const t = tree(fx('exceptions-callout.log'));
  it('a callout with no response line ends where the next thing starts — it swallows nothing', () => {
    const co = find(t.root, n => n.k === 'callout')[0];
    expect(co.c).toBe(null);
    expect(co.er).toBe(1);
    expect(find(t.root, n => n.k === 'dml')[0].p.n).toBe('execute_anonymous_apex');
  });
  it('exceptions are kept in order with their line, and mark the units they were thrown in', () => {
    expect(t.pins.length).toBe(5);
    expect(t.pins[t.pins.length - 1].fatal).toBe(true);
    expect(find(t.root, n => n.n === 'Svc.boom()')[0].er).toBe(1);
    expect(find(t.root, n => n.n === 'Svc.work()')[0].er).toBeUndefined();
    expect(find(t.root, n => n.k === 'txn')[0].er).toBe(1);
  });
  it('a method called in a loop is one row with its count', () => {
    const work = find(t.root, n => n.n === 'Svc.work()');
    const rows = T.sftkLogTreeGroups(work);
    expect(rows.map(g => [g.n, g.count, g.q])).toEqual([['Svc.step(Integer)', 4, 4]]);
  });
  it('a hole in the log closes every open unit there, and is counted', () => {
    const text = ['10:00:00.0 (100)|EXECUTION_STARTED', '10:00:00.0 (200)|CODE_UNIT_STARTED|[EXTERNAL]|01q|A on Account trigger event BeforeInsert|__sfdc_trigger/A',
      '10:00:00.0 (300)|METHOD_ENTRY|[1]|01p|X.y()', '*** Skipped 12345 bytes of detailed log', '10:00:00.0 (900)|METHOD_ENTRY|[1]|01p|Z.w()', '10:00:00.0 (950)|METHOD_EXIT|[1]|01p|Z.w()'].join('\n');
    const h = tree(text);
    expect(h.cuts).toBe(1);
    const xy = find(h.root, n => n.n === 'X.y()')[0], zw = find(h.root, n => n.n === 'Z.w()')[0];
    expect([xy.e, xy.cut]).toEqual([300, 1]);
    expect(zw.p).toBe(h.root);            // nothing before the hole holds what comes after it
    expect(h.loops).toEqual([]);
  });
  it('past the cap units are read but not kept, and the count says so', () => {
    const lines = ['10:00:00.0 (1)|EXECUTION_STARTED'];
    for (let i = 0; i < 50; i++) { lines.push(`10:00:00.0 (${10 + i * 4})|METHOD_ENTRY|[1]|01p|A.m${i % 5}()`, `10:00:00.0 (${12 + i * 4})|METHOD_EXIT|[1]|01p|A.m${i % 5}()`); }
    lines.push('10:00:00.0 (999)|EXECUTION_FINISHED');
    const c = T.sftkLogTreeMeasure(T.sftkLogTreeBuild(lines.join('\n'), { maxNodes: 11 }));
    expect([c.nodes, c.dropped]).toEqual([11, 40]);
    expect(find(c.root, n => n.k === 'txn')[0].e).toBe(999);   // the transaction still closes on its own line
  });
  it('an empty or foreign text is an empty tree, not an error', () => {
    for (const s of ['', 'hello\nworld', null]) { const e = tree(s); expect(e.nodes).toBe(0); expect(e.loops).toEqual([]); }
  });
});

describe('the flame graph draws what is visible, whatever the size of the log', () => {
  // 20,000 calls of 100 ns under one unit: at 1,000 px each is a 20th of a pixel
  const lines = ['10:00:00.0 (0)|EXECUTION_STARTED', '10:00:00.0 (10)|CODE_UNIT_STARTED|[EXTERNAL]|Big'];
  for (let i = 0; i < 20000; i++) lines.push(`10:00:00.0 (${100 + i * 100})|METHOD_ENTRY|[1]|01p|A.tiny()`, `10:00:00.0 (${190 + i * 100})|METHOD_EXIT|[1]|01p|A.tiny()`);
  lines.push('10:00:00.0 (2000200)|CODE_UNIT_FINISHED|Big', '10:00:00.0 (2000300)|EXECUTION_FINISHED');
  const t = tree(lines.join('\n'));
  it('the whole log: two bars, and thin marks for the rest — never a bar for each call', () => {
    const lay = T.sftkFlameLayout(t.root, t.root.s, t.root.e, 1000, 0.8);
    expect(t.nodes).toBe(20002);
    expect(lay.rects.map(r => r.nd.n)).toEqual(['Transaction', 'Big']);
    expect(lay.dust.length).toBeGreaterThan(100);
    expect(lay.dust.length).toBeLessThanOrEqual(1001);          // at most one mark a pixel
  });
  it('zoomed in, the calls of that stretch are bars; the others are not looked at', () => {
    const lay = T.sftkFlameLayout(t.root, 100000, 101000, 1000, 0.8);
    expect(lay.rects.filter(r => r.nd.n === 'A.tiny()').length).toBe(10);
    expect(lay.rects.every(r => r.x >= 0 && r.x + r.w <= 1000.001)).toBe(true);
  });
  it('the unit under a point is found by time and row', () => {
    expect(T.sftkFlameHit(t.root, 100150, 2).n).toBe('A.tiny()');
    expect(T.sftkFlameHit(t.root, 100150, 1).n).toBe('Big');
    expect(T.sftkFlameHit(t.root, 100195, 2)).toBe(null);       // between two calls
    expect(T.sftkFlameHit(t.root, 100150, 3)).toBe(null);
  });
  it('times read as a person says them', () => {
    expect([T.sftkLogNsText(1.24e9), T.sftkLogNsText(318e6), T.sftkLogNsText(4.2e6), T.sftkLogNsText(420000)]).toEqual(['1.24 s', '318 ms', '4.2 ms', '0.42 ms']);
  });
});

describe('the views and the local log', () => {
  const { sftkExecDescribe: describeUnit, sftkExecFit: fit } = (() => {
    const ctx = {}; vm.createContext(ctx);
    vm.runInContext(slice(TREE, 'sftkLogNsText') + '\n' + EXEC.slice(EXEC.indexOf('const SFTK_EXEC_KINDS'), EXEC.indexOf('// Mounts both views')) + '\n;globalThis.X = { sftkExecDescribe, sftkExecFit };', ctx);
    return ctx.X;
  })();
  it('one line says what a unit is', () => {
    const line = describeUnit({ k: 'trigger', n: 'Trigger: T', x: 'AfterUpdate on Account', d: 110e6, sf: 2e6, q: 0, m: 5, lp: 2, rp: 1 }, 652e6);
    expect(line).toBe('Apex trigger · Trigger: T — AfterUpdate on Account · total 110 ms (16.9% of the log) · self 2.0 ms · 5 DML · started while it was already running (depth 2)');
    expect(describeUnit({ k: 'soql', n: 'SELECT Id FROM A', d: 10e6, sf: 10e6, q: 3, count: 3 }, 0)).toContain('ran 3 times · 3 queries');
  });
  it('a label is cut to its bar', () => {
    expect(fit('Helper.run(Id)', 200, 6)).toBe('Helper.run(Id)');
    expect(fit('Helper.bump(List<Account>)', 66, 6)).toBe('Helper.bu…');
    expect(fit('anything', 20, 6)).toBe('');
  });
  it('the tree is built when the Execution section is opened, not when the log is', () => {
    expect(DBG).toContain("execEl?.addEventListener('toggle', () => { if (execEl.open) execOpen(); });");
    expect(DBG).toContain('p.tree = sftkLogTreeMeasure(sftkLogTreeBuild(p.raw || \'\'));');
    expect(DBG.split('sftkLogTreeBuild(').length).toBe(2);       // one call, inside execOpen
    const pop = read('popup.html');
    expect(pop.indexOf('apex-log-tree.js')).toBeLessThan(pop.indexOf('apex-log-exec.js'));
    expect(pop.indexOf('apex-log-exec.js')).toBeLessThan(pop.indexOf('"apex-debugger.js"'));
  });
  it('the views use the Debugger’s icon masks: no glyph characters as icons', () => {
    const code = EXEC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
    expect(code.match(/\p{Extended_Pictographic}|[←-⇿⌀-⏿■-◿⬀-⯿✀-➿]/gu) || []).toEqual([]);
    expect(EXEC).toContain("ch.dataset.i = 'chevron';");
  });
  it('one canvas, and log text is never markup', () => {
    expect(EXEC.split("el('canvas'").length).toBe(2);
    expect(EXEC).not.toContain('innerHTML');
    expect(EXEC).toContain("if (!(ev.ctrlKey || ev.metaKey)) return;");   // a plain wheel scrolls the page
  });
  it('the Recursion banner’s lines open the call tree where it started again', () => {
    expect(DBG).toContain('class="adbg-loop-item adbg-loop-jump" role="button" tabindex="0" data-loop-type="${r.type}" data-loop-name="${_esc(r.name)}"');
    expect(DBG).toContain('const nd = sftkLogTreeFindLoop(p.tree, row.dataset.loopType, row.dataset.loopName);');
  });

  const refusal = extractFunction('apex-debugger.js', 'sftkDbgLocalRefusal');
  it('a local log: what is not a log is refused with what to do', () => {
    expect(refusal(fx('exceptions-callout.log'), 26e6)).toBe('');
    expect(refusal('', 26e6)).toBe('Choose a file or paste the text of a log first.');
    expect(refusal('this is not a log', 26e6)).toContain('Download the log from Setup, Debug Logs');
    expect(refusal('x'.repeat(200), 100)).toContain('paste one log, not several');
  });
  it('a local log is parsed like a log of the list, and saved from what was read — the org is not asked', () => {
    expect(DBG).toContain("parsed.meta = { Operation: name, LogLength: text.length, local: true };");
    expect(DBG).toContain("const res = (cached && typeof cached.raw === 'string' && (cached.meta && cached.meta.local))\n      ? { text: cached.raw }");
    expect(DBG).toContain('_openLogSeq++;            // a log of the list still loading must not paint over this one');
  });
});
