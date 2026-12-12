// Apex Debugger — replay (owner 2026-11-30: step forward / back / over / out, call stack, variables and what changed,
// breakpoints). The engine is sftk-apex-replay.js, pure; the log viewer draws it.
//
// The sample is test/fixtures/apex-logs/replay-finest.synthetic.log — written to the FINEST grammar, not taken from an
// org (the README there says so): a loop of nested calls, a static, a constructor, an insert that fires a trigger, an
// exception that unwinds two methods with no METHOD_EXIT line. The real fixtures (cut to their structural lines) stand
// in for a log with no variable lines.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { extractFunction } from './extract.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');
const fx = n => read('test/fixtures/apex-logs/' + n);
const ENGINE = read('sftk-apex-replay.js'), VIEWER = read('apex-log-viewer.js'), PAGE = read('apex-log-viewer.html'), CSS = read('apex-log-viewer.css');

const R = (() => {
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(ENGINE + '\n;globalThis.R = { sftkReplayIsCut, sftkReplaySrcLine, sftkReplayVarParse, sftkReplayBuild, sftkReplayDepth, sftkReplayStack, sftkReplayVarAt, sftkReplayVars, sftkReplayBpKey, sftkReplayStepAtLine, sftkReplayNearestStep, sftkReplayMove, sftkReplayStepText, sftkReplayNotes };', ctx);
  return ctx.R;
})();

const LOG = fx('replay-finest.synthetic.log');
const LINES = LOG.split('\n');
const M = R.sftkReplayBuild(LOG);
// the step written on the nth log line that holds `text` (1st unless said)
const at = (text, nth = 1, m = M, lines = LINES) => {
  let seen = 0;
  for (let i = 0; i < lines.length; i++) if (lines[i].includes(text) && ++seen === nth) return R.sftkReplayStepAtLine(m, i + 1);
  return -1;
};
const names = (m, n) => R.sftkReplayStack(m, n).map(f => f.n);
const vars = (m, n, since, frame) => Object.fromEntries(R.sftkReplayVars(m, n, since, frame).map(v => [v.name, v]));
const text = n => R.sftkReplayStepText(M, n);

describe('the lines replay reads', () => {
  it('a source line', () => {
    expect(R.sftkReplaySrcLine('[12]')).toBe(12);
    expect(R.sftkReplaySrcLine('[EXTERNAL]')).toBe(0);
    expect(R.sftkReplaySrcLine('')).toBe(0);
  });
  it('a variable assignment: the value keeps its own pipes, a trailing heap address is taken off', () => {
    expect(R.sftkReplayVarParse('[4]|total|7')).toEqual({ src: 4, name: 'total', value: '7', addr: '' });
    expect(R.sftkReplayVarParse('[5]|box|{"label":"a|b"}|0x5c1a2b')).toEqual({ src: 5, name: 'box', value: '{"label":"a|b"}', addr: '0x5c1a2b' });
    expect(R.sftkReplayVarParse('[3]|label|"a|b"')).toEqual({ src: 3, name: 'label', value: '"a|b"', addr: '' });
    expect(R.sftkReplayVarParse('[EXTERNAL]|this|{}|0x1f')).toEqual({ src: 0, name: 'this', value: '{}', addr: '0x1f' });
    expect(R.sftkReplayVarParse('[3]|empty|')).toEqual({ src: 3, name: 'empty', value: '', addr: '' });
    expect(R.sftkReplayVarParse('[3]')).toBe(null);
    expect(R.sftkReplayVarParse('[3]||x')).toBe(null);
  });
  it('what ends all nesting is what the Debugger’s own detection says ends it', () => {
    const reset = extractFunction('apex-debugger.js', 'sftkLogNestingReset');
    for (const l of ['*********** MAXIMUM DEBUG LOG SIZE REACHED ***********', '*** Skipped 2,345,678 bytes of detailed log', '10:00:00.0 (1)|EXECUTION_STARTED',
      '10:00:00.0 (1)|EXECUTION_FINISHED', '10:00:00.0 (2)|METHOD_ENTRY|[1]|01p|A.b()', '', 'Execute Anonymous: Integer i;'])
      expect(R.sftkReplayIsCut(l)).toBe(reset(l));
  });
});

describe('the model of a whole FINEST log', () => {
  it('every line a debugger could stop on is a step, in the order of the log; the rest is not', () => {
    expect(M.count).toBe(74);
    expect(M.lines).toBe(LINES.length);
    expect(M.level).toBe('FINEST');
    expect(M.assigns).toBe(23);
    expect(M.statements).toBe(23);
    expect(M.cuts).toEqual([]);
    expect(M.capped).toBe(0);
    for (let i = 1; i < M.count; i++) expect(M.ln[i]).toBeGreaterThan(M.ln[i - 1]);
    const kinds = {};
    for (const k of M.kind) kinds[k] = (kinds[k] || 0) + 1;
    expect(kinds).toEqual({ entry: 12, exit: 10, statement: 23, assign: 23, soql: 1, dml: 1, debug: 1, exception: 3 });
    // not steps: the header, HEAP_ALLOCATE, VARIABLE_SCOPE_BEGIN, SOQL_EXECUTE_END, DML_END, the second line of a debug message
    for (const t of ['APEX_CODE,FINEST', 'HEAP_ALLOCATE', 'VARIABLE_SCOPE_BEGIN|[1]|total', 'SOQL_EXECUTE_END', 'DML_END', 'second line of the message', 'EXECUTION_FINISHED'])
      expect(at(t)).toBe(-1);
  });
  it('a whole FINEST log needs no note', () => {
    expect(R.sftkReplayNotes(M)).toEqual([]);
  });
  it('a step is said in words', () => {
    expect(text(0)).toBe('Enters execute_anonymous_apex');
    expect(text(at('STATEMENT_EXECUTE|[1]'))).toBe('Statement at line 1 in execute_anonymous_apex');
    expect(text(at('METHOD_ENTRY|[3]'))).toBe('Enters Calc.add(Integer, Integer), called from line 3');
    expect(text(at('VARIABLE_ASSIGNMENT|[4]|a|0'))).toBe('Assigns a at line 4 in Calc.add(Integer, Integer)');
    expect(text(at('METHOD_EXIT|[5]'))).toBe('Leaves Calc.bump()');
    expect(text(at('CODE_UNIT_STARTED|[EXTERNAL]|01q'))).toBe('Enters Trigger: AccTrg (BeforeInsert on Account)');
    expect(text(at('SOQL_EXECUTE_BEGIN'))).toBe('Query at line 4 in AccHandler.check(List<Account>)');
    expect(text(at('DML_BEGIN'))).toBe('DML statement at line 6 in execute_anonymous_apex');
    expect(text(at('USER_DEBUG'))).toBe('Debug message at line 5 in AccHandler.check(List<Account>)');
    expect(text(at('FATAL_ERROR'))).toBe('Exception in execute_anonymous_apex');
    expect(text(-1)).toBe('');
    expect(text(M.count)).toBe('');
  });
});

describe('the call stack of a step', () => {
  it('nested calls: the running frame first, each with the Apex line it is on', () => {
    const n = at('STATEMENT_EXECUTE|[9]');                      // inside Calc.bump(), first pass of the loop
    expect(R.sftkReplayStack(M, n).map(f => [f.n, f.src, f.k])).toEqual([
      ['Calc.bump()', 9, 'method'],
      ['Calc.add(Integer, Integer)', 5, 'method'],
      ['execute_anonymous_apex', 3, 'unit'],
    ]);
    expect(R.sftkReplayDepth(M, n)).toBe(3);
  });
  it('the entry step is already inside the method; its exit step is still inside it; the next one is back in the caller', () => {
    const en = at('METHOD_ENTRY|[5]'), ex = at('METHOD_EXIT|[5]');
    expect(names(M, en)[0]).toBe('Calc.bump()');
    expect(names(M, ex)[0]).toBe('Calc.bump()');
    expect(names(M, ex + 1)).toEqual(['Calc.add(Integer, Integer)', 'execute_anonymous_apex']);
  });
  it('a static initialiser that exits by its class name alone is closed', () => {
    const ex = at('METHOD_EXIT|[1]|Calc');
    expect(names(M, ex)).toEqual(['Calc.Calc()', 'execute_anonymous_apex']);
    expect(names(M, ex + 1)).toEqual(['Calc.add(Integer, Integer)', 'execute_anonymous_apex']);
  });
  it('a constructor is a frame', () => {
    expect(R.sftkReplayStack(M, at('VARIABLE_ASSIGNMENT|[4]|this.label')).map(f => [f.n, f.k, f.x])).toEqual([
      ['Box.<init>(String)', 'ctor', 'constructor'], ['execute_anonymous_apex', 'unit', '']]);
    expect(names(M, at('VARIABLE_ASSIGNMENT|[5]|box'))).toEqual(['execute_anonymous_apex']);
  });
  it('a trigger: fired inside the insert, with its event, under the code that ran the insert', () => {
    const n = at('SOQL_EXECUTE_BEGIN');
    expect(R.sftkReplayStack(M, n).map(f => [f.n, f.x, f.src])).toEqual([
      ['AccHandler.check(List<Account>)', '', 4],
      ['Trigger: AccTrg', 'BeforeInsert on Account', 2],
      ['execute_anonymous_apex', '', 0],
    ]);
  });
  it('an exception unwinds two methods with no METHOD_EXIT: the trigger’s end closes them', () => {
    const boom = at('EXCEPTION_THROWN|[10]');
    expect(names(M, boom)).toEqual(['AccHandler.fail(Account)', 'AccHandler.check(List<Account>)', 'Trigger: AccTrg', 'execute_anonymous_apex']);
    const end = at('CODE_UNIT_FINISHED|AccTrg');
    expect(end).toBe(boom + 1);
    expect(names(M, end)).toEqual(['Trigger: AccTrg', 'execute_anonymous_apex']);
    expect(names(M, end + 1)).toEqual(['execute_anonymous_apex']);
    const fail = M.frames.find(f => f.n === 'AccHandler.fail(Account)'), check = M.frames.find(f => f.n === 'AccHandler.check(List<Account>)');
    expect([fail.im, fail.e, fail.er]).toEqual([1, boom, 1]);
    expect([check.im, check.e]).toEqual([1, boom]);
    expect(M.frames.find(f => f.n === 'Trigger: AccTrg').e).toBe(end);
  });
  it('every frame closed, and its steps lie inside it', () => {
    for (const f of M.frames) { expect(f.e).toBeGreaterThanOrEqual(f.s); expect(f.e).toBeLessThan(M.count); }
    expect(names(M, M.count - 1)).toEqual(['execute_anonymous_apex']);
    expect(R.sftkReplayStack(M, -1)).toEqual([]);
    expect(R.sftkReplayStack(M, M.count)).toEqual([]);
  });
});

describe('where a press goes', () => {
  const go = (n, how, bps) => R.sftkReplayMove(M, n, how, bps);
  it('forward and back are one step, and stop at the two ends', () => {
    expect(go(0, 'forward')).toBe(1);
    expect(go(5, 'back')).toBe(4);
    expect(go(0, 'back')).toBe(0);
    expect(go(M.count - 1, 'forward')).toBe(M.count - 1);
    expect(go(40, 'first')).toBe(0);
    expect(go(40, 'last')).toBe(M.count - 1);
    expect(go(40, 'nonsense')).toBe(40);
    // every step is reached going forward, and the same ones going back
    let n = 0, seen = 1;
    while (go(n, 'forward') !== n) { n = go(n, 'forward'); seen++; }
    expect(seen).toBe(M.count);
    while (go(n, 'back') !== n) { n = go(n, 'back'); seen--; }
    expect([n, seen]).toEqual([0, 1]);
  });
  it('step over runs a call through: from the statement that calls, to the next step of the same method', () => {
    const call = at('STATEMENT_EXECUTE|[5]');                   // in Calc.add: calls Calc.bump()
    expect(text(go(call, 'forward'))).toBe('Enters Calc.bump(), called from line 5');
    const over = go(call, 'over');
    expect(over).toBe(at('STATEMENT_EXECUTE|[6]'));
    expect(names(M, over)[0]).toBe('Calc.add(Integer, Integer)');
    // on a plain statement it is one step
    const plain = at('STATEMENT_EXECUTE|[1]');
    expect(go(plain, 'over')).toBe(plain + 1);
    // from the anonymous block's own statement, over the whole of Calc.add (and the static initialiser before it)
    expect(text(go(at('STATEMENT_EXECUTE|[3]'), 'over'))).toBe('Assigns total at line 3 in execute_anonymous_apex');
  });
  it('step over never lands deeper than where it was pressed', () => {
    for (let n = 0; n < M.count - 1; n++) expect(R.sftkReplayDepth(M, go(n, 'over'))).toBeLessThanOrEqual(R.sftkReplayDepth(M, n));
  });
  it('step over on a method’s last step goes back to the caller', () => {
    const ex = at('METHOD_EXIT|[5]');
    expect(go(ex, 'over')).toBe(ex + 1);
    expect(names(M, ex + 1)[0]).toBe('Calc.add(Integer, Integer)');
  });
  it('step out: the first step after the running method has returned', () => {
    const inBump = at('STATEMENT_EXECUTE|[9]');
    const out1 = go(inBump, 'out');
    expect(out1).toBe(at('STATEMENT_EXECUTE|[6]'));
    const out2 = go(out1, 'out');
    expect(text(out2)).toBe('Assigns total at line 3 in execute_anonymous_apex');
    // out of the outermost code unit there is nothing left: the last step
    expect(go(out2, 'out')).toBe(M.count - 1);
    // out of a method an exception unwound: the step that closed it
    expect(go(at('STATEMENT_EXECUTE|[10]'), 'out')).toBe(at('CODE_UNIT_FINISHED|AccTrg'));
  });
  it('step out stops in the call the caller makes next, it does not run through it', () => {
    // b() then c() with no statement line between them (a FINE log, or one expression that calls both)
    const m = R.sftkReplayBuild([
      '10:00:00.0 (100)|CODE_UNIT_STARTED|[EXTERNAL]|execute_anonymous_apex',
      '10:00:00.0 (200)|METHOD_ENTRY|[1]|01p|A.run()',
      '10:00:00.0 (300)|METHOD_ENTRY|[2]|01p|A.b()',
      '10:00:00.0 (400)|USER_DEBUG|[8]|DEBUG|in b',
      '10:00:00.0 (500)|METHOD_EXIT|[2]|01p|A.b()',
      '10:00:00.0 (600)|METHOD_ENTRY|[2]|01p|A.c()',
      '10:00:00.0 (700)|USER_DEBUG|[9]|DEBUG|in c',
      '10:00:00.0 (800)|METHOD_EXIT|[2]|01p|A.c()',
      '10:00:00.0 (900)|METHOD_EXIT|[1]|01p|A.run()',
      '10:00:00.0 (950)|CODE_UNIT_FINISHED|execute_anonymous_apex',
    ].join('\n'));
    expect(R.sftkReplayStepText(m, 3)).toBe('Debug message at line 8 in A.b()');
    const out = R.sftkReplayMove(m, 3, 'out');
    expect(R.sftkReplayStepText(m, out)).toBe('Enters A.c(), called from line 2');
    expect(R.sftkReplayStepText(m, R.sftkReplayMove(m, out, 'out'))).toBe('Leaves A.run()');
  });
  it('a log with no steps answers -1', () => {
    const empty = R.sftkReplayBuild('');
    expect(empty.count).toBe(0);
    for (const how of ['forward', 'back', 'over', 'out', 'continue', 'rewind', 'first', 'last']) expect(R.sftkReplayMove(empty, 0, how)).toBe(-1);
    expect(R.sftkReplayMove(null, 0, 'forward')).toBe(-1);
  });
});

describe('breakpoints', () => {
  const go = (n, how, bps) => R.sftkReplayMove(M, n, how, bps);
  it('a breakpoint on a line of code stops at every pass of the loop', () => {
    const first = at('STATEMENT_EXECUTE|[5]', 1), second = at('STATEMENT_EXECUTE|[5]', 2), third = at('STATEMENT_EXECUTE|[5]', 3);
    const key = R.sftkReplayBpKey(M, first);
    expect(key).toBe('statement|Calc.add(Integer, Integer)|5');
    expect(R.sftkReplayBpKey(M, second)).toBe(key);
    expect(R.sftkReplayBpKey(M, third)).toBe(key);
    const bps = new Set([key]);
    // …and the variables there are those of that pass
    const stops = [];
    for (let n = go(0, 'continue', bps); n !== M.count - 1; n = go(n, 'continue', bps)) stops.push([n, vars(M, n).a.value, vars(M, n).b.value]);
    expect(stops).toEqual([[first, '0', '0'], [second, '0', '1'], [third, '1', '2']]);
    // backwards the same three, then the first step
    expect(go(M.count - 1, 'rewind', bps)).toBe(third);
    expect(go(third, 'rewind', bps)).toBe(second);
    expect(go(first, 'rewind', bps)).toBe(0);
  });
  it('the statement at line 5 of the anonymous block is another breakpoint than line 5 of Calc.add', () => {
    expect(R.sftkReplayBpKey(M, at('STATEMENT_EXECUTE|[5]', 4))).toBe('statement|execute_anonymous_apex|5');
  });
  it('on an entry it stops every time the method is entered; on an assignment, every time that variable is written there', () => {
    const en = new Set([R.sftkReplayBpKey(M, at('METHOD_ENTRY|[5]'))]);
    expect([...en]).toEqual(['entry|Calc.bump()']);
    let hits = 0;
    for (let n = go(0, 'continue', en); n !== M.count - 1; n = go(n, 'continue', en)) { hits++; expect(text(n)).toBe('Enters Calc.bump(), called from line 5'); }
    expect(hits).toBe(3);
    expect(R.sftkReplayBpKey(M, at('VARIABLE_ASSIGNMENT|[3]|total'))).toBe('assign|execute_anonymous_apex|3|total');
    expect(R.sftkReplayBpKey(M, at('METHOD_EXIT|[5]'))).toBe('exit|Calc.bump()');
  });
  it('a step with no Apex line is its own line of the log', () => {
    const fatal = at('FATAL_ERROR');
    expect(R.sftkReplayBpKey(M, fatal)).toBe('log|' + M.ln[fatal]);
    expect(go(0, 'continue', new Map([[R.sftkReplayBpKey(M, fatal), 'x']]))).toBe(fatal);
    expect(R.sftkReplayBpKey(M, -1)).toBe('');
  });
  it('with no breakpoint, continue runs to the last step and rewind to the first', () => {
    expect(go(10, 'continue', new Set())).toBe(M.count - 1);
    expect(go(10, 'continue')).toBe(M.count - 1);
    expect(go(10, 'rewind', new Set())).toBe(0);
  });
  it('a line of the log that is not a step: the next step is found for it', () => {
    const scope = LINES.findIndex(l => l.includes('VARIABLE_SCOPE_BEGIN|[1]|total')) + 1;
    expect(R.sftkReplayStepAtLine(M, scope)).toBe(-1);
    expect(R.sftkReplayNearestStep(M, scope)).toBe(at('STATEMENT_EXECUTE|[1]'));
    expect(R.sftkReplayNearestStep(M, 1)).toBe(0);
    expect(R.sftkReplayNearestStep(M, LINES.length + 5)).toBe(-1);
    for (let n = 0; n < M.count; n++) expect(R.sftkReplayStepAtLine(M, M.ln[n])).toBe(n);
  });
});

describe('variables at a step, and what changed', () => {
  it('declared and not yet assigned is said so, and a variable does not exist before it is declared', () => {
    expect(R.sftkReplayVars(M, 0)).toEqual([]);                                   // the code unit was only just entered
    const s1 = at('STATEMENT_EXECUTE|[1]');
    expect(vars(M, s1).total).toMatchObject({ type: 'Integer', set: false, value: '', changed: false, scope: 'frame' });
    expect(Object.keys(vars(M, s1))).toEqual(['total', 'i', 'box']);
    expect(vars(M, s1 + 1).total).toMatchObject({ set: true, value: '0', changed: true, wasSet: false });
  });
  it('the step that assigns marks that variable and no other, with what it held before', () => {
    const n = at('VARIABLE_ASSIGNMENT|[3]|total|1');                               // the second pass: 0 + 1
    const v = vars(M, n);
    expect(v.total).toMatchObject({ value: '1', changed: true, was: '0', wasSet: true });
    expect(v.i).toMatchObject({ value: '1', changed: false });
    expect(R.sftkReplayVars(M, n).filter(x => x.changed).map(x => x.name)).toEqual(['total']);
    // a step that assigns nothing marks nothing
    expect(R.sftkReplayVars(M, at('STATEMENT_EXECUTE|[3]', 2)).filter(x => x.changed)).toEqual([]);
  });
  it('after a step over, everything written during the call is marked — the static too', () => {
    const from = at('STATEMENT_EXECUTE|[3]', 2), to = R.sftkReplayMove(M, from, 'over');
    const v = vars(M, to, from);
    expect(v.total).toMatchObject({ changed: true, was: '0', value: '1' });
    expect(v['Calc.calls']).toMatchObject({ scope: 'static', type: 'Integer', changed: true, was: '1', value: '2' });
    expect(v.i.changed).toBe(false);
  });
  it('stepping back marks what the step undid, and shows the value it had after it', () => {
    const n = at('VARIABLE_ASSIGNMENT|[2]|i|2');                                  // the step before it assigned total = 1
    expect(text(n - 1)).toBe('Assigns total at line 3 in execute_anonymous_apex');
    const v = vars(M, n - 1, n);
    expect(v.i).toMatchObject({ value: '1', changed: true, was: '2', wasSet: true });
    expect(v.total).toMatchObject({ value: '1', changed: false });
    // back over a whole call: from the assignment after Calc.add returned to the statement that called it
    const call = at('STATEMENT_EXECUTE|[3]', 2), w = vars(M, call, n - 1);
    expect(w.total).toMatchObject({ value: '0', changed: true, was: '1' });
    expect(w['Calc.calls']).toMatchObject({ value: '1', changed: true, was: '2' });
    expect(w.i.changed).toBe(false);
  });
  it('each call of a method has its own variables', () => {
    const a = [1, 2, 3].map(k => vars(M, at('STATEMENT_EXECUTE|[6]', k === 3 ? 3 : k)).a.value);
    // line 6 runs in Calc.add on each pass; the 4th STATEMENT_EXECUTE|[6] is the anonymous block's insert
    expect(a).toEqual(['0', '0', '1']);
    expect(vars(M, at('STATEMENT_EXECUTE|[6]', 4)).a).toBeUndefined();
    // the caller's variables are not the callee's, and the other way round
    const inAdd = at('STATEMENT_EXECUTE|[5]', 2);
    expect(Object.keys(vars(M, inAdd))).toEqual(['a', 'b', 'Calc.calls']);
    const caller = R.sftkReplayStack(M, inAdd)[1];
    expect(caller.n).toBe('execute_anonymous_apex');
    expect(vars(M, inAdd, undefined, caller.id)).toMatchObject({ total: { value: '0' }, i: { value: '1' }, box: { set: false } });
  });
  it('a static is kept once, whichever method writes it, and is seen from every frame', () => {
    const calls = M.frames[0].vars.get('Calc.calls');
    expect(calls.sc).toBe(1);
    expect(calls.v).toEqual(['0', '1', '2', '3']);
    expect(M.frames.filter(f => f.id !== 0 && f.vars.has('Calc.calls'))).toEqual([]);
    expect(vars(M, M.count - 1)['Calc.calls']).toMatchObject({ value: '3', scope: 'static' });
    expect(vars(M, at('STATEMENT_EXECUTE|[9]', 2))['Calc.calls'].value).toBe('1');   // before the 2nd bump wrote it
    expect(vars(M, at('STATEMENT_EXECUTE|[1]'))['Calc.calls']).toBeUndefined();      // not initialised yet
  });
  it('a value with pipes of its own, and the heap address of an object', () => {
    const inCtor = at('VARIABLE_ASSIGNMENT|[4]|this.label');
    expect(vars(M, inCtor)).toMatchObject({
      this: { type: 'Box', value: '{}', addr: '0x5c1a2b' },
      label: { type: 'String', value: '"a|b"', addr: '' },
      'this.label': { value: '"a|b"', addr: '0x5c1a2b', changed: true },
    });
    expect(vars(M, at('VARIABLE_ASSIGNMENT|[5]|box')).box).toMatchObject({ type: 'Box', value: '{"label":"a|b"}', addr: '0x5c1a2b', changed: true, wasSet: false });
  });
  it('the last write at or before a step is found without reading them all', () => {
    const v = { st: [3, 8, 8, 20], v: ['a', 'b', 'c', 'd'] };
    expect([0, 3, 7, 8, 19, 20, 99].map(n => R.sftkReplayVarAt(v, n))).toEqual([-1, 0, 0, 2, 2, 3, 3]);
    expect(R.sftkReplayVarAt({ st: [], v: [] }, 5)).toBe(-1);
  });
});

describe('a log with no variable lines', () => {
  const FINE = [
    '64.0 APEX_CODE,FINE;APEX_PROFILING,INFO;DB,INFO;SYSTEM,DEBUG;WORKFLOW,INFO',
    '10:00:00.0 (100)|EXECUTION_STARTED',
    '10:00:00.0 (200)|CODE_UNIT_STARTED|[EXTERNAL]|execute_anonymous_apex',
    '10:00:00.0 (300)|METHOD_ENTRY|[1]|01p|Svc.run()',
    '10:00:00.0 (400)|SOQL_EXECUTE_BEGIN|[4]|Aggregations:0|SELECT Id FROM Account',
    '10:00:00.0 (500)|SOQL_EXECUTE_END|[4]|Rows:2',
    '10:00:00.0 (600)|USER_DEBUG|[5]|DEBUG|two rows',
    '10:00:00.0 (700)|METHOD_EXIT|[1]|01p|Svc.run()',
    '10:00:00.0 (800)|CODE_UNIT_FINISHED|execute_anonymous_apex',
    '10:00:00.0 (900)|EXECUTION_FINISHED',
  ].join('\n');
  const m = R.sftkReplayBuild(FINE);
  it('is still stepped through: methods, queries, debug messages', () => {
    expect(m.kind).toEqual(['entry', 'entry', 'soql', 'debug', 'exit', 'exit']);
    expect([m.assigns, m.statements, m.level]).toEqual([0, 0, 'FINE']);
    expect(R.sftkReplayStack(m, 2).map(f => f.n)).toEqual(['Svc.run()', 'execute_anonymous_apex']);
    expect(R.sftkReplayMove(m, 1, 'out')).toBe(5);
    expect(R.sftkReplayVars(m, 2)).toEqual([]);
  });
  it('says plainly that it holds no variable values, at what level it was taken, and what to set', () => {
    const notes = R.sftkReplayNotes(m);
    expect(notes).toEqual([
      'This log holds no variable values, so the Variables panel stays empty: Salesforce writes them only when Apex Code is logged at FINEST. Its header says Apex Code was logged at FINE. In the Debugger\'s log levels set Apex Code to FINEST, run the action again and open the new log.',
      'This log holds no statement lines, so a step here is a method, a query, a DML statement or a debug message, not a line of code: Salesforce writes statements only when Apex Code is logged at FINER or FINEST. The same fix brings them.',
    ]);
  });
  it('a real log cut to its structural lines says FINEST in its header: the note does not ask for a level it already has', () => {
    const real = R.sftkReplayBuild(fx('exceptions-callout.log'));
    expect(real.assigns).toBe(0);
    expect(real.count).toBeGreaterThan(20);
    expect(real.kind).toContain('callout');
    const note = R.sftkReplayNotes(real)[0];
    expect(note).toContain('This log holds no variable values');
    expect(note).toContain('Its header says Apex Code was logged at FINEST.');
    expect(note).toContain('open the log as Salesforce wrote it, or run the action again and open the new log.');
    expect(note).not.toContain('set Apex Code to FINEST');
  });
  it('the real fixtures all build, every frame closed, and stepping forward reaches the end', () => {
    for (const f of ['trigger-reenters.log', 'flow-then-trigger.log', 'exceptions-callout.log', 'flow-reenters.synthetic.log']) {
      const r = R.sftkReplayBuild(fx(f));
      expect(r.count).toBeGreaterThan(0);
      for (const fr of r.frames) expect(fr.e).toBeGreaterThanOrEqual(fr.id === 0 ? -1 : fr.s);
      let n = 0, guard = 0;
      while (R.sftkReplayMove(r, n, 'over') !== n && guard++ < r.count + 5) n = R.sftkReplayMove(r, n, 'over');
      expect(n).toBe(r.count - 1);
    }
  });
  it('the trigger that fires itself is six frames deep in the stack', () => {
    const r = R.sftkReplayBuild(fx('trigger-reenters.log'));
    let deepest = 0;
    for (let n = 0; n < r.count; n++) deepest = Math.max(deepest, R.sftkReplayStack(r, n).filter(f => f.k === 'trigger').length);
    expect(deepest).toBe(6);
  });
  it('text that is not a log, and a log with no Apex in it', () => {
    for (const t of ['', 'this is not a log', '64.0 APEX_CODE,DEBUG;WORKFLOW,INFO\n10:00:00.0 (1)|EXECUTION_STARTED\n10:00:00.0 (2)|FLOW_START_INTERVIEWS_BEGIN|1\n10:00:00.0 (3)|EXECUTION_FINISHED']) {
      const r = R.sftkReplayBuild(t);
      expect(r.count).toBe(0);
      const notes = R.sftkReplayNotes(r);
      expect(notes.length).toBe(1);
      expect(notes[0]).toContain('This log holds no Apex steps to replay');
      expect(notes[0]).toContain('set Apex Code to FINEST, run the action again and open the new log.');
    }
    expect(R.sftkReplayNotes(null)).toEqual([]);
    expect(R.sftkReplayBuild(null).count).toBe(0);
  });
});

describe('a truncated log', () => {
  // a hole in the middle of the second pass of the loop (inside Calc.add), and the size limit before the trigger ends
  const holeAt = LINES.findIndex((l, i) => l.includes('STATEMENT_EXECUTE|[5]') && LINES.slice(0, i).filter(x => x.includes('STATEMENT_EXECUTE|[5]')).length === 1);
  const endAt = LINES.findIndex(l => l.includes('STATEMENT_EXECUTE|[10]'));
  const cutLines = [...LINES.slice(0, holeAt), '*** Skipped 4,096 bytes of detailed log', ...LINES.slice(holeAt + 3, endAt + 1), '*********** MAXIMUM DEBUG LOG SIZE REACHED ***********'];
  const C = R.sftkReplayBuild(cutLines.join('\n'));
  const cat = (t, nth = 1) => at(t, nth, C, cutLines);
  it('counts the two cuts and where they are', () => {
    expect(C.cuts).toEqual([holeAt + 1, cutLines.length]);
  });
  it('every frame open at a hole is closed there: the stack starts empty after it', () => {
    const before = cat('VARIABLE_ASSIGNMENT|[4]|b|1');
    expect(names(C, before)).toEqual(['Calc.add(Integer, Integer)', 'execute_anonymous_apex']);
    const after = before + 1;                                   // the first step after the hole: Calc.bump() writes the static
    expect(C.ln[after]).toBeGreaterThan(holeAt + 1);
    expect(R.sftkReplayStepText(C, after)).toBe('Assigns Calc.calls at line 9');
    expect(R.sftkReplayStack(C, after)).toEqual([]);
    expect(R.sftkReplayDepth(C, after)).toBe(0);
    const add = C.frames.filter(f => f.n === 'Calc.add(Integer, Integer)')[1];
    expect([add.cut, add.e]).toEqual([1, before]);
    expect(C.frames[1].cut).toBe(1);                            // the anonymous block too
  });
  it('an exit whose entry fell in the hole is a step that says so, and pops nothing', () => {
    const ex = cat('METHOD_EXIT|[5]', 2);
    expect(R.sftkReplayStepText(C, ex)).toBe('Leaves Calc.bump() (its entry is not in this log)');
    expect(R.sftkReplayBpKey(C, ex)).toBe('exit|Calc.bump()');
    expect(R.sftkReplayStack(C, ex)).toEqual([]);
    expect(R.sftkReplayMove(C, ex, 'out')).toBe(C.count - 1);   // outside any frame there is nothing to step out of
  });
  it('a static keeps its value across the hole; what follows the hole nests again', () => {
    expect(vars(C, cat('STATEMENT_EXECUTE|[6]', 2))['Calc.calls']).toMatchObject({ value: '2', scope: 'static' });
    expect(names(C, cat('STATEMENT_EXECUTE|[9]', 2))).toEqual(['Calc.bump()', 'Calc.add(Integer, Integer)']);   // the third pass, entered after the hole
  });
  it('a variable assigned after a hole, outside any frame, is not called a static and does not follow into later methods', () => {
    const m = R.sftkReplayBuild([
      '10:00:00.0 (100)|CODE_UNIT_STARTED|[EXTERNAL]|execute_anonymous_apex',
      '10:00:00.0 (200)|VARIABLE_SCOPE_BEGIN|[1]|Cfg.limitRows|Integer|false|true',
      '10:00:00.0 (300)|VARIABLE_ASSIGNMENT|[1]|Cfg.limitRows|5',
      '*** Skipped 2,048 bytes of detailed log',
      '10:00:00.0 (400)|VARIABLE_ASSIGNMENT|[7]|orphan|1',
      '10:00:00.0 (500)|METHOD_ENTRY|[8]|01p|A.later()',
      '10:00:00.0 (600)|STATEMENT_EXECUTE|[20]',
      '10:00:00.0 (700)|METHOD_EXIT|[8]|01p|A.later()',
    ].join('\n'));
    const orphanAt = m.kind.lastIndexOf('assign'), inLater = m.kind.indexOf('statement');
    expect(R.sftkReplayStack(m, orphanAt)).toEqual([]);
    expect(vars(m, orphanAt).orphan).toMatchObject({ value: '1', scope: 'frame' });
    expect(vars(m, orphanAt)['Cfg.limitRows']).toMatchObject({ value: '5', scope: 'static' });
    expect(Object.keys(vars(m, inLater))).toEqual(['Cfg.limitRows']);
  });
  it('the log ends inside a method: its frames are closed on the last step', () => {
    const last = C.count - 1;
    expect(C.ln[last]).toBe(cutLines.length - 1);
    expect(names(C, last)).toEqual(['AccHandler.fail(Account)', 'AccHandler.check(List<Account>)', 'Trigger: AccTrg']);
    for (const f of C.frames.filter(x => ['AccHandler.fail(Account)', 'Trigger: AccTrg'].includes(x.n))) expect([f.cut, f.e]).toEqual([1, last]);
    expect(R.sftkReplayMove(C, last, 'over')).toBe(last);
    expect(R.sftkReplayMove(C, last - 1, 'out')).toBe(last);
  });
  it('the note says the log has gaps, what that does to the replay, and how to get a whole log', () => {
    expect(R.sftkReplayNotes(C)).toEqual([
      'Salesforce left parts of this log out 2 times (first at log line ' + (holeAt + 1) + '): the call stack starts empty again after each gap, and a variable assigned inside a gap keeps its older value. For a whole log, lower the categories you do not need (for example Workflow, Validation and System to INFO), run the action again and open the new log.',
    ]);
    const one = R.sftkReplayBuild(cutLines.slice(0, -1).join('\n'));
    expect(R.sftkReplayNotes(one)[0]).toContain('Salesforce left part of this log out (at log line ' + (holeAt + 1) + '): the call stack starts empty again');
  });
  it('a second transaction in one log starts with an empty stack, and is not counted as a gap', () => {
    const two = R.sftkReplayBuild(['10:00:00.0 (1)|EXECUTION_STARTED', '10:00:00.0 (2)|CODE_UNIT_STARTED|[EXTERNAL]|first', '10:00:00.0 (3)|METHOD_ENTRY|[1]|01p|A.a()',
      '10:00:00.0 (4)|EXECUTION_STARTED', '10:00:00.0 (5)|CODE_UNIT_STARTED|[EXTERNAL]|second', '10:00:00.0 (6)|CODE_UNIT_FINISHED|second'].join('\n'));
    expect(two.cuts).toEqual([]);
    expect(R.sftkReplayStack(two, 2).map(f => f.n)).toEqual(['second']);
    expect(two.frames.filter(f => f.cut).map(f => f.n)).toEqual(['first', 'A.a()']);
  });
  it('past the cap the log is not read further, and the note says how to replay all of it', () => {
    const capped = R.sftkReplayBuild(LOG, { maxSteps: 10 });
    expect(capped.count).toBe(10);
    expect(capped.capped).toBe(M.ln[9]);
    for (const f of capped.frames) expect(f.e).toBeLessThan(10);
    expect(R.sftkReplayNotes(capped)).toEqual(['Replay holds the first 10 steps, up to log line ' + M.ln[9] + '; the rest of the log is not stepped through. To replay all of it, trace a shorter action, or lower Apex Code from FINEST to FINE (methods only, no variables).']);
    expect(R.sftkReplayBuild(LOG, { maxSteps: 0 }).count).toBe(M.count);
  });
  it('Windows line ends read the same', () => {
    const w = R.sftkReplayBuild(LOG.replace(/\n/g, '\r\n'));
    expect([w.count, w.assigns, w.lines]).toEqual([M.count, M.assigns, M.lines]);
    expect(vars(w, w.count - 1).total.value).toBe('3');
  });
});

describe('the viewer draws it', () => {
  const ICONISH = /\p{Extended_Pictographic}|[←-⇿⌀-⏿■-◿⬀-⯿✀-➿]/gu;
  const code = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
  it('the engine is loaded by the viewer page before the viewer, and by no other page', () => {
    expect(PAGE.indexOf('<script src="sftk-apex-replay.js"></script>')).toBeGreaterThan(0);
    expect(PAGE.indexOf('<script src="sftk-apex-replay.js"></script>')).toBeLessThan(PAGE.indexOf('<script src="apex-log-viewer.js"></script>'));
    for (const page of ['popup.html', 'studio.html']) expect(read(page)).not.toContain('sftk-apex-replay.js');
    expect(read('scripts/pack_store.py')).not.toContain('sftk-apex-replay');     // the packer ships every root .js it does not exclude
    expect(VIEWER).toContain("typeof sftkReplayBuild !== 'function'");
  });
  it('the engine is pure: no page, no extension API, no network', () => {
    expect(code(ENGINE)).not.toMatch(/\b(document|window|chrome|fetch|localStorage|innerHTML)\b/);
  });
  it('no emoji and no arrow glyph: the Replay bar is text labels with their keys', () => {
    expect(code(ENGINE).match(ICONISH) || []).toEqual([]);
    expect(code(VIEWER).match(ICONISH) || []).toEqual([]);
    expect(PAGE.replace(/<!--[\s\S]*?-->/g, '').match(ICONISH) || []).toEqual([]);
    const bar = PAGE.slice(PAGE.indexOf('id="alvReplayBar"'), PAGE.indexOf('id="alvReplayStatus"'));
    const buttons = [...bar.matchAll(/data-replay="(\w+)" title="([^"]+)">([^<]+)<kbd>([^<]+)<\/kbd>/g)].map(m => [m[1], m[3].trim(), m[4]]);
    expect(buttons).toEqual([
      ['back', 'Step back', 'B'], ['forward', 'Step forward', 'N'], ['over', 'Step over', 'O'], ['out', 'Step out', 'U'],
      ['continue', 'Run to breakpoint', 'C'], ['rewind', 'Run back', 'Shift+C'], ['bp', 'Breakpoint', 'P'],
    ]);
    expect(bar).not.toContain('data-i=');
    expect(bar).not.toContain('data-adbg-icon');
  });
  it('the keys of the bar are the keys the viewer listens for, and typing in a box is left alone', () => {
    // a run that found no breakpoint says so (it stops at the end of the log, which would read as a hit)
    expect(VIEWER).toContain("const ranOut = (how === 'continue' || how === 'rewind') && _rp.n !== from && !_rp.bps.has(sftkReplayBpKey(_rp.model, _rp.n));");
    expect(VIEWER).toContain('No breakpoint was ahead, so this is the last step of the log. Set one with P or a click on a line number, then run back (Shift+C).');
    expect(VIEWER).toContain('No breakpoint was behind, so this is the first step of the log. Set one with P or a click on a line number, then run forward (C).');
    expect(VIEWER).toContain("const KEYS = { n: 'forward', b: 'back', o: 'over', u: 'out', c: 'continue', p: 'bp' };");
    expect(VIEWER).toContain("_replayGo(how === 'continue' && e.shiftKey ? 'rewind' : how);");
    expect(VIEWER).toContain("if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;");
    expect(VIEWER).toContain('if (!_rp || e.ctrlKey || e.metaKey || e.altKey) return;');
  });
  it('the page has the two panels and the breakpoint list, hidden until Replay is on', () => {
    expect(PAGE).toContain('<div class="alv-replay-bar" id="alvReplayBar" role="toolbar" aria-label="Replay" hidden>');
    expect(PAGE).toMatch(/<aside class="alv-replay-side" id="alvReplaySide"[^>]* hidden>/);
    for (const id of ['alvReplayNotes', 'alvReplayStack', 'alvReplayVars', 'alvReplayBps', 'alvReplayStatus', 'alvReplayBtn']) expect(PAGE).toContain(`id="${id}"`);
    expect(PAGE).toContain('<h2 class="alv-replay-h">Call stack</h2>');
    expect(PAGE).toContain('<h2 class="alv-replay-h" id="alvReplayVarsH">Variables</h2>');
    expect(CSS).toContain('.alv-replay-bar[hidden], .alv-replay-side[hidden] { display: none; }');
  });
  it('the current line and a breakpoint are marked on the log line itself, on lines drawn later too', () => {
    expect(VIEWER).toContain('return `<div class="adbg-log-line${cls ? \' \' + cls : \'\'}${_replayLineCls(i)}" data-ln="${i}">` +');
    expect(VIEWER).toContain("return (at === _rp.n ? ' alv-replay-cur' : '') + (_rp.bps.has(sftkReplayBpKey(_rp.model, at)) ? ' alv-bp' : '');");
    expect(CSS).toContain('.adbg-log-line.alv-replay-cur {');
    expect(CSS).toContain('.adbg-log-line.alv-bp .adbg-ln-num {');
  });
  it('a changed variable is marked in words, and log text is never markup', () => {
    expect(VIEWER).toContain("if (v.changed) row.appendChild(_el('span', 'alv-var-tag', 'changed'));");
    const replay = VIEWER.slice(VIEWER.indexOf('// ── Replay ──'), VIEWER.indexOf('// ── Header / actions ──'));
    expect(replay.length).toBeGreaterThan(2000);
    expect(replay).not.toContain('innerHTML');
    expect(replay).not.toContain('insertAdjacentHTML');
  });
  it('with no variable lines the Variables panel says so and what to set', () => {
    expect(VIEWER).toContain(`"No variable values in this log. Set Apex Code to FINEST in the Debugger's log levels, run the action again and open the new log."`);
  });
  it('the Replay styles take the theme variables: no colour is written out', () => {
    const css = CSS.slice(CSS.indexOf('/* ── Replay (sftk-apex-replay.js)'));
    expect(css.length).toBeGreaterThan(1500);
    expect(css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) || []).toEqual([]);
    expect(css).toContain('var(--c-warn-bg)');
    expect(css).toContain('var(--brand)');
  });
  it('every message the Replay shows says what to do next', () => {
    for (const t of [
      'This is the first step of the log: there is nothing before it. Step forward (N) from here.',
      'This is the last step of the log: there is nothing after it. Step back (B), or run back to a breakpoint (Shift+C).',
      'is not a step and no step follows it, so no breakpoint was set. Click the number of an earlier line.',
      'No variable exists yet at this step. Step forward (N) until one is declared or assigned.',
      'None. Click a line number in the log, or press P on the current step. A breakpoint on a line of code stops every time that line runs.',
      'Nothing to step through in this log: the note beside the log says what to set.',
    ]) expect(VIEWER).toContain(t);
  });
});
