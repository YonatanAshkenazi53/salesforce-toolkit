// ============================================================
// Apex log — replay
//
// A debug log is the record of a run that is over. Replay reads it as a
// debugger would have seen it: one step at a time, forward or back, with the
// call stack and the variables as they stood at that step.
//
// PURE: no DOM, no chrome.*, nothing of the page. The log viewer
// (apex-log-viewer.js) draws what this file answers.
//
// The grammar, as the Debugger's execution tree reads it (apex-log-tree.js):
//   • a line is  HH:MM:SS.t (elapsed ns)|EVENT|data…
//   • CODE_UNIT_STARTED … CODE_UNIT_FINISHED and METHOD_ENTRY … METHOD_EXIT
//     (CONSTRUCTOR_ENTRY … _EXIT) nest: each is a FRAME of the call stack
//   • an exception unwinds without METHOD_EXIT lines: the next closing line of
//     an outer frame closes everything opened above it
//   • a hole in the log (Salesforce skipped bytes, or the size limit) or a
//     second EXECUTION_STARTED closes every open frame
// and what only replay reads:
//   • STATEMENT_EXECUTE|[line]                       (Apex Code at FINER and up)
//   • VARIABLE_SCOPE_BEGIN|[line]|name|type|isReference|isStatic   (FINEST)
//   • VARIABLE_ASSIGNMENT|[line]|name|value   or   …|value|0xaddress (FINEST)
//
// A step is one line a debugger could stop on. Its kind:
//   statement · entry · exit · assign · debug · exception · soql · dml · callout
//
// The model keeps the steps as parallel arrays (a FINEST log has hundreds of
// thousands) and the frames as a tree, so the stack of any step is a walk up
// from its frame and nothing is copied per step:
//   { count, kind[], ln[], fr[], sl[], nm[], frames[], assigns, statements,
//     cuts[], capped, lines, level }
//   ln: the step's line in the log, 1-based · fr: its frame's id
//   sl: the Apex source line of the step, 0 for none · nm: the variable an
//   assign step wrote; on an exit whose entry the log does not hold, the name
//   it left; '' otherwise
// A frame:  { id, p, dp, k, n, x, l, src, s, e, vars }
//   p parent id (-1 for the root) · dp depth (the root is 0) · k root / unit /
//   trigger / method / ctor · n its name · x detail · l its line in the log ·
//   src the source line it was called from · s / e its first and last step ·
//   vars Map name → { t type, sc static, d first step it exists at,
//                     st[] steps that wrote it, v[] the values, a[] addresses }
// The root frame (id 0) holds the steps outside any frame, and the static
// variables.
// ============================================================

// True when a line ends all open nesting — the same three cases as the
// Debugger's sftkLogNestingReset (test/debugger-replay-1211 holds the two
// against each other); said again here because the viewer page does not load
// apex-debugger.js.
function sftkReplayIsCut(line) {
  const s = String(line || '');
  if (s.includes('MAXIMUM DEBUG LOG SIZE REACHED')) return true;
  if (/\*+\s*Skipped\s+[\d,]+\s+bytes/i.test(s)) return true;
  return /\|EXECUTION_STARTED\s*$/.test(s);
}

// '[12]' → 12 · '[EXTERNAL]' and anything else → 0
function sftkReplaySrcLine(seg) {
  const m = /^\s*\[(\d+)\]/.exec(String(seg || ''));
  return m ? Number(m[1]) : 0;
}

// The data of a VARIABLE_ASSIGNMENT line:  [12]|name|value  or  [12]|name|value|0x1f3a
// A value may hold pipes of its own (a string, a JSON body): everything after
// the name is the value, less a trailing heap address.
// → { src, name, value, addr } or null when there is no name
function sftkReplayVarParse(data) {
  const d = String(data == null ? '' : data);
  const p1 = d.indexOf('|');
  if (p1 === -1) return null;
  const p2 = d.indexOf('|', p1 + 1);
  const name = (p2 === -1 ? d.slice(p1 + 1) : d.slice(p1 + 1, p2)).trim();
  if (!name) return null;
  let value = p2 === -1 ? '' : d.slice(p2 + 1), addr = '';
  const m = /\|(0x[0-9a-fA-F]+)\s*$/.exec(value);
  if (m) { addr = m[1]; value = value.slice(0, m.index); }
  return { src: sftkReplaySrcLine(d.slice(0, p1)), name, value, addr };
}

// The model of one log. opts.maxSteps caps the steps kept (default 600,000):
// past it the log is not read further — `capped` is the log line it stopped at
// and the viewer says so.
function sftkReplayBuild(text, opts) {
  const cap = (opts && opts.maxSteps > 0) ? Math.floor(opts.maxSteps) : 600000;
  const src = String(text == null ? '' : text);
  const root = { id: 0, p: -1, dp: 0, k: 'root', n: '', x: '', l: 0, src: 0, s: 0, e: -1, vars: new Map() };
  const frames = [root], stack = [root];
  const kind = [], ln = [], fr = [], sl = [], nm = [];
  const cuts = [];
  let assigns = 0, statements = 0, capped = 0, lineNo = 0;
  const lv = /APEX_CODE,(\w+)/.exec(src.slice(0, 400));

  const step = (k, frame, srcLine, name) => {
    kind.push(k); ln.push(lineNo); fr.push(frame.id); sl.push(srcLine || 0); nm.push(name || '');
    return kind.length - 1;
  };
  const open = (k, n, x, srcLine) => {
    const f = { id: frames.length, p: stack[stack.length - 1].id, dp: stack.length, k, n, x: x || '', l: lineNo, src: srcLine || 0, s: kind.length, e: -1, vars: new Map() };
    frames.push(f);
    stack.push(f);
    step('entry', f, srcLine, '');
  };
  // close the frame at stack index i and everything opened above it
  const closeAt = (i, at, cut) => {
    for (let j = stack.length - 1; j >= i && j >= 1; j--) {
      const f = stack[j];
      f.e = (j > i && !cut) ? at - 1 : at;
      if (j > i) f.im = 1;
      if (cut) f.cut = 1;
    }
    stack.length = Math.max(1, i);
  };
  const find = (kinds, label) => {
    for (let i = stack.length - 1; i >= 1; i--) {
      const f = stack[i];
      if (kinds.indexOf(f.k) !== -1 && (label == null || f.n === label)) return i;
    }
    return -1;
  };
  // a step that leaves the frame at stack index i; with none to leave (its entry is in a gap of the log, or before
  // the log starts) a step of the frame on top that carries the name
  const leave = (i, srcLine, label) => {
    if (i === -1) { step('exit', stack[stack.length - 1], srcLine, label || '(unknown)'); return; }
    closeAt(i, step('exit', stack[i], srcLine, ''), 0);
  };
  const declare = (frame, name, type, isStatic) => {
    let v = frame.vars.get(name);
    if (!v) { v = { t: '', sc: isStatic ? 1 : 0, d: kind.length, st: [], v: [], a: [] }; frame.vars.set(name, v); }
    if (type) v.t = type;
    return v;
  };
  const UNIT = ['unit', 'trigger'];
  const lastSeg = d => { const i = d.lastIndexOf('|'); return (i === -1 ? d : d.slice(i + 1)).trim(); };
  const trigName = d => {
    let m = d.match(/__sfdc_trigger\/(?:\w+\/)?(\w+)/);
    if (m) return m[1];
    m = d.match(/\bTrigger:(\w+)/);
    if (m) return m[1];
    m = d.match(/(?:^|\|)(\w+) on \w+ trigger event \w+/);
    return m ? m[1] : null;
  };
  const ctorName = d => {
    // data: [line]|01p…|<init>(args)|ClassName
    const parts = d.split('|');
    const cls = (parts[parts.length - 1] || '').trim(), init = (parts[parts.length - 2] || '').trim();
    return (cls ? cls + '.' : '') + (init || '<init>()');
  };

  const len = src.length;
  let pos = 0;
  while (pos <= len) {
    let nl = src.indexOf('\n', pos);
    if (nl === -1) nl = len;
    let line = src.slice(pos, nl);
    pos = nl + 1;
    lineNo++;
    if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);

    if (sftkReplayIsCut(line)) {
      if (stack.length > 1) closeAt(1, kind.length - 1, 1);
      if (line.indexOf('|') === -1) cuts.push(lineNo);
    }

    const p1 = line.indexOf('|');
    if (p1 === -1) { if (nl === len) break; continue; }
    // only a line that starts with a timestamp is an event: the second line of a
    // debug message may hold pipes of its own
    const a = line.lastIndexOf('(', p1), b = a === -1 ? -1 : line.indexOf(')', a);
    const ns = (a !== -1 && b > a && b < p1) ? Number(line.slice(a + 1, b)) : NaN;
    if (!(ns >= 0)) { if (nl === len) break; continue; }
    const p2 = line.indexOf('|', p1 + 1);
    const event = p2 === -1 ? line.slice(p1 + 1) : line.slice(p1 + 1, p2);
    const data = p2 === -1 ? '' : line.slice(p2 + 1);
    const top = stack[stack.length - 1];

    switch (event) {
      case 'CODE_UNIT_STARTED': {
        const trg = trigName(line);
        if (trg) {
          const m = data.match(/ on (\w+) trigger event (\w+)/);
          open('trigger', 'Trigger: ' + trg, m ? m[2] + ' on ' + m[1] : '', 0);
        } else {
          open('unit', lastSeg(data) || '(code unit)', '', 0);
        }
        break;
      }
      case 'CODE_UNIT_FINISHED': {
        const trg = trigName(line);
        const label = trg ? 'Trigger: ' + trg : lastSeg(data);
        let i = find(UNIT, label);
        if (i === -1) i = find(UNIT, null);
        leave(i, 0, label);
        break;
      }
      case 'METHOD_ENTRY':
        open('method', lastSeg(data) || '(method)', '', sftkReplaySrcLine(data));
        break;
      case 'CONSTRUCTOR_ENTRY':
        open('ctor', ctorName(data), 'constructor', sftkReplaySrcLine(data));
        break;
      case 'METHOD_EXIT':
      case 'CONSTRUCTOR_EXIT': {
        const label = event === 'CONSTRUCTOR_EXIT' ? ctorName(data) : lastSeg(data);
        const kinds = event === 'CONSTRUCTOR_EXIT' ? ['ctor'] : ['method'];
        let i = find(kinds, label);
        // an exit that names only the class (static initialisers): the topmost method of that class
        if (i === -1 && label) for (let j = stack.length - 1; j >= 1; j--) { if (stack[j].k === kinds[0] && stack[j].n.indexOf(label) === 0) { i = j; break; } }
        if (i === -1 && top.k === kinds[0]) i = stack.length - 1;
        leave(i, sftkReplaySrcLine(data), label);
        break;
      }
      case 'STATEMENT_EXECUTE':
        statements++;
        step('statement', top, sftkReplaySrcLine(data), '');
        break;
      case 'VARIABLE_SCOPE_BEGIN': {
        // data: [line]|name|type|isReference|isStatic
        const parts = data.split('|');
        const name = (parts[1] || '').trim();
        if (name) {
          const isStatic = (parts[4] || '').trim() === 'true';
          declare(isStatic ? root : top, name, (parts[2] || '').trim(), isStatic);
        }
        break;
      }
      case 'VARIABLE_ASSIGNMENT': {
        const va = sftkReplayVarParse(data);
        if (!va) break;
        // a static is kept once, on the root, whichever method writes it
        const own = top.vars.get(va.name), st = root.vars.get(va.name);
        const v = own || ((st && st.sc) ? st : declare(top, va.name, '', false));
        const at = step('assign', top, va.src, va.name);
        v.st.push(at); v.v.push(va.value); v.a.push(va.addr);
        assigns++;
        break;
      }
      case 'USER_DEBUG':
        step('debug', top, sftkReplaySrcLine(data), '');
        break;
      case 'EXCEPTION_THROWN':
      case 'FATAL_ERROR':
        top.er = 1;
        step('exception', top, sftkReplaySrcLine(data), '');
        break;
      case 'SOQL_EXECUTE_BEGIN':
        step('soql', top, sftkReplaySrcLine(data), '');
        break;
      case 'DML_BEGIN':
        step('dml', top, sftkReplaySrcLine(data), '');
        break;
      case 'CALLOUT_REQUEST':
        step('callout', top, sftkReplaySrcLine(data), '');
        break;
      default:
        break;
    }
    if (kind.length >= cap) { capped = lineNo; break; }
    if (nl === len) break;
  }
  if (stack.length > 1) closeAt(1, kind.length - 1, 1);   // the log ended with frames still open
  root.e = kind.length - 1;
  return { count: kind.length, kind, ln, fr, sl, nm, frames, assigns, statements, cuts, capped, lines: lineNo, level: lv ? lv[1].toUpperCase() : '' };
}

// How deep step n is: 0 outside any frame, 1 in the outermost code unit.
function sftkReplayDepth(model, n) {
  return (model && n >= 0 && n < model.count) ? model.frames[model.fr[n]].dp : 0;
}

// The call stack at step n, the running frame first. `src` is the Apex line
// the frame is on: the step's own line for the running frame, the line of the
// call for the frames under it (0 when the log does not say).
// → [{ id, k, n, x, src, l }]
function sftkReplayStack(model, n) {
  const out = [];
  if (!model || !(n >= 0 && n < model.count)) return out;
  let f = model.frames[model.fr[n]], line = model.sl[n];
  while (f && f.id !== 0) {
    out.push({ id: f.id, k: f.k, n: f.n, x: f.x, src: line, l: f.l });
    line = f.src;
    f = model.frames[f.p];
  }
  return out;
}

// Index of the last write of variable v at or before step n; -1 for none yet.
function sftkReplayVarAt(v, n) {
  let lo = 0, hi = v.st.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (v.st[mid] <= n) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at;
}

// The variables at step n: those of one frame (the running one unless frameId
// is given) and the statics. `since` is the step the user came from (n - 1
// unless given; it may be AFTER n when stepping back): a variable is `changed`
// when it was written between the two, and `was` is what it held there.
// → [{ name, type, value, set, changed, was, wasSet, addr, scope }]
//   set false: declared, nothing assigned yet · scope 'frame' | 'static'
function sftkReplayVars(model, n, since, frameId) {
  const out = [];
  if (!model || !(n >= 0 && n < model.count)) return out;
  const from = (since == null || !(since >= -1)) ? n - 1 : since;
  const frame = model.frames[frameId == null ? model.fr[n] : frameId] || model.frames[0];
  const groups = frame.id === 0 ? [[frame, 'static']] : [[frame, 'frame'], [model.frames[0], 'static']];
  for (const [f, scope] of groups) {
    for (const [name, v] of f.vars) {
      if (v.d > n) continue;   // not declared yet at this step
      // the root also holds what was assigned outside any frame (after a gap of the log the stack is empty): that is
      // not a static, and it is no variable of a method entered later
      if (f.id === 0 && !v.sc && frame.id !== 0) continue;
      const at = sftkReplayVarAt(v, n), was = sftkReplayVarAt(v, from);
      out.push({
        name, type: v.t, scope: (f.id === 0 && !v.sc) ? 'frame' : scope,
        value: at === -1 ? '' : v.v[at], set: at !== -1, addr: at === -1 ? '' : v.a[at],
        changed: at !== was, was: was === -1 ? '' : v.v[was], wasSet: was !== -1,
      });
    }
  }
  return out;
}

// What a breakpoint set on step n stops at. A statement, an assignment, a
// query, a DML statement, a debug message or an exception is keyed by its
// frame's name and its Apex line, so it stops EVERY time that line runs (each
// pass of a loop, each call of the method); an entry or an exit by the frame's
// name, so it stops every time that method is entered or left. A step with no
// Apex line is keyed by its own line of the log, and stops once.
function sftkReplayBpKey(model, n) {
  if (!model || !(n >= 0 && n < model.count)) return '';
  const k = model.kind[n], f = model.frames[model.fr[n]];
  if (k === 'exit' && model.nm[n]) return 'exit|' + model.nm[n];
  if (k === 'entry' || k === 'exit') return k + '|' + f.n;
  if (model.sl[n] > 0 && f.id !== 0) return k + '|' + f.n + '|' + model.sl[n] + (k === 'assign' ? '|' + model.nm[n] : '');
  return 'log|' + model.ln[n];
}

// The step written on one line of the log (1-based); -1 when that line is not a step.
function sftkReplayStepAtLine(model, line) {
  const i = sftkReplayNearestStep(model, line);
  return (i !== -1 && model.ln[i] === line) ? i : -1;
}

// The first step at or after one line of the log (1-based); -1 when there is none.
function sftkReplayNearestStep(model, line) {
  if (!model || !model.count) return -1;
  let lo = 0, hi = model.count - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (model.ln[mid] >= line) { at = mid; hi = mid - 1; } else lo = mid + 1;
  }
  return at;
}

// Where one press takes the replay from step n.
//   forward / back   the next / the previous step
//   over             the next step that is not deeper: a call made here is run through
//   out              the first step after the running frame has returned (a call its caller makes next is stopped in)
//   continue         the next step a breakpoint stops at; the last step when none does
//   rewind           the same, backwards; the first step when none does
//   first / last
// bps: a Set (or a Map) of sftkReplayBpKey keys.  → the new step, -1 for a log with no steps
function sftkReplayMove(model, n, how, bps) {
  const last = model ? model.count - 1 : -1;
  if (last < 0) return -1;
  const at = Math.max(0, Math.min(last, Number(n) || 0));
  const hit = m => !!(bps && bps.size && bps.has(sftkReplayBpKey(model, m)));
  switch (how) {
    case 'first': return 0;
    case 'last': return last;
    case 'forward': return Math.min(last, at + 1);
    case 'back': return Math.max(0, at - 1);
    case 'over': {
      const d = sftkReplayDepth(model, at);
      for (let m = at + 1; m <= last; m++) if (sftkReplayDepth(model, m) <= d) return m;
      return last;
    }
    case 'out': {
      // the step after the running frame's last one. Not "the next shallower step": a sibling call the caller
      // makes next (b() then c(), with no statement line between them) is as deep as this frame and would be run through.
      const f = model.frames[model.fr[at]];
      if (f.id !== 0 && f.e >= at) return Math.min(last, f.e + 1);
      return last;
    }
    case 'continue':
      for (let m = at + 1; m <= last; m++) if (hit(m)) return m;
      return last;
    case 'rewind':
      for (let m = at - 1; m >= 0; m--) if (hit(m)) return m;
      return 0;
    default:
      return at;
  }
}

// One step, said in words: "Statement at line 12 in Calc.add(Integer)".
function sftkReplayStepText(model, n) {
  if (!model || !(n >= 0 && n < model.count)) return '';
  const k = model.kind[n], f = model.frames[model.fr[n]], src = model.sl[n];
  if (k === 'entry') return 'Enters ' + f.n + (f.x ? ' (' + f.x + ')' : '') + (src ? ', called from line ' + src : '');
  if (k === 'exit') return model.nm[n] ? 'Leaves ' + model.nm[n] + ' (its entry is not in this log)' : 'Leaves ' + f.n;
  const word = { statement: 'Statement', assign: 'Assigns ' + model.nm[n], debug: 'Debug message', exception: 'Exception',
    soql: 'Query', dml: 'DML statement', callout: 'Callout' }[k] || k;
  return word + (src ? ' at line ' + src : '') + (f.id !== 0 ? ' in ' + f.n : '');
}

// What the user has to know about this log before stepping through it — each
// line says what is missing AND what to do to get it. [] for a whole FINEST log.
function sftkReplayNotes(model) {
  const out = [];
  if (!model) return out;
  const num = x => Number(x).toLocaleString('en-US');
  const finest = model.level === 'FINEST';
  const took = model.level ? ' Its header says Apex Code was logged at ' + model.level + '.' : '';
  // a FINEST log with nothing to show was cut down after Salesforce wrote it, or the code that ran had nothing to write
  const again = finest
    ? ' At that level Salesforce writes them, so either the code that ran had none or the lines were removed from this file: open the log as Salesforce wrote it, or run the action again and open the new log.'
    : ' In the Debugger\'s log levels set Apex Code to FINEST, run the action again and open the new log.';
  if (!model.count) {
    out.push('This log holds no Apex steps to replay: no code unit, method, statement or variable line was found in it.' + took + again);
    return out;
  }
  if (!model.assigns) {
    out.push('This log holds no variable values, so the Variables panel stays empty: Salesforce writes them only when Apex Code is logged at FINEST.' + took + again);
  }
  if (!model.statements) {
    out.push('This log holds no statement lines, so a step here is a method, a query, a DML statement or a debug message, not a line of code: Salesforce writes statements only when Apex Code is logged at FINER or FINEST.' + (model.assigns ? took + again : ' The same fix brings them.'));
  }
  if (model.cuts.length) {
    out.push((model.cuts.length === 1 ? 'Salesforce left part of this log out (at log line ' + num(model.cuts[0]) + ')' : 'Salesforce left parts of this log out ' + num(model.cuts.length) + ' times (first at log line ' + num(model.cuts[0]) + ')') +
      ': the call stack starts empty again after each gap, and a variable assigned inside a gap keeps its older value. For a whole log, lower the categories you do not need (for example Workflow, Validation and System to INFO), run the action again and open the new log.');
  }
  if (model.capped) {
    out.push('Replay holds the first ' + num(model.count) + ' steps, up to log line ' + num(model.capped) + '; the rest of the log is not stepped through. To replay all of it, trace a shorter action, or lower Apex Code from FINEST to FINE (methods only, no variables).');
  }
  return out;
}
