// ============================================================
// Apex log — the execution tree
//
// One pass over a raw Salesforce debug log builds the tree of the transaction:
// what ran inside what, and for how long. The call tree and the flame graph of
// the Debugger are two views of it (owner 2026-11-30).
//
// PURE: no DOM, no chrome.*, nothing of the page. Loaded before
// apex-debugger.js, whose two grammar helpers it shares — sftkTriggerName and
// sftkLogNestingReset — so the tree and the Recursion / Loop detection read
// nesting the same way and cannot disagree about what ran inside what
// (owner 2026-11-30: "This and our recursion feature should not colide and
// work together").
//
// The grammar below was read off real FINEST logs of a scratch org
// (2026-11-30), not written from memory:
//   • a line is  HH:MM:SS.t (elapsed ns)|EVENT|data…
//   • CODE_UNIT_STARTED … CODE_UNIT_FINISHED, METHOD_ENTRY … METHOD_EXIT,
//     DML_BEGIN … DML_END, SOQL_EXECUTE_BEGIN … SOQL_EXECUTE_END nest properly;
//     a trigger a DML fires is logged INSIDE that DML's BEGIN / END
//   • FLOW_START_INTERVIEW_BEGIN / _END bracket only the START of an
//     interview. What the interview saves runs AFTER that END, inside
//     FLOW_BULK_ELEMENT_BEGIN / _END, and the whole batch — the cascade
//     included — sits between FLOW_START_INTERVIEWS_BEGIN / _END (plural).
//     So the unit a flow is in the tree is the BATCH.
//   • a flow line carries the flow's label, not its API name
//   • an exception unwinds without METHOD_EXIT lines: the next closing line
//     of an outer unit closes everything opened above it
//
// A node:  { k, n, s, e, l, c, p, x }
//   k kind: root · txn · unit · trigger · valid · wf · method · flow · el ·
//           soql · dml · callout
//   n label · s / e start and end, elapsed nanoseconds · l its line (1-based)
//   c children, in the order they ran (null for none) · p parent · x detail
// After sftkLogTreeMeasure: d duration, sf self time, q queries, m DML
// statements, rw rows, dp depth, er an exception was thrown inside it.
// After sftkLogTreeRecursion: lp how many times the same flow or trigger was
// already running when this one started (true re-entry), rp it ran more than
// once in the transaction.
// ============================================================

// The tree of one log. opts.maxNodes caps the nodes kept (default 400,000):
// past it the units are still read, so nesting stays right, but not kept —
// `dropped` counts them and the views say so.
// → { root, nodes, dropped, lines, cuts, pins, endNs }
//   cuts: how many times the log had a hole (Salesforce skipped bytes, or the
//   size limit) — every unit open at that point is closed there
//   pins: [{ ns, l, msg, fatal }] exceptions, in order (first 300)
function sftkLogTreeBuild(text, opts) {
  const cap = (opts && opts.maxNodes > 0) ? Math.floor(opts.maxNodes) : 400000;
  const src = String(text == null ? '' : text);
  const root = { k: 'root', n: '', s: 0, e: 0, l: 0, c: null, p: null, x: '' };
  const stack = [root];
  const pins = [];
  let nodes = 0, dropped = 0, lastNs = 0, firstNs = -1, lineNo = 0, cuts = 0;

  const open = (k, n, ns, x) => {
    // a query or a callout runs nothing inside it: whatever starts next ended it (seen live: a refused callout has
    // no CALLOUT_RESPONSE line, and without this it swallowed the DML that followed)
    while (stack.length > 1 && (stack[stack.length - 1].k === 'callout' || stack[stack.length - 1].k === 'soql')) closeAt(stack.length - 1, ns, 0);
    const parent = stack[stack.length - 1];
    if (nodes >= cap || parent.ghost) {          // read, not kept: the stack still balances
      dropped++;
      const g = { k, n, ghost: true };
      stack.push(g);
      return g;
    }
    const node = { k, n, s: ns, e: ns, l: lineNo, c: null, p: parent, x: x || '' };
    if (parent.c) parent.c.push(node); else parent.c = [node];
    nodes++;
    stack.push(node);
    return node;
  };
  // close the unit at stack index i and everything opened above it
  const closeAt = (i, ns, cut) => {
    for (let j = stack.length - 1; j >= i && j >= 1; j--) {
      const nd = stack[j];
      if (!nd.ghost) { nd.e = ns; if (j > i) nd.im = 1; if (cut) nd.cut = 1; }
    }
    stack.length = Math.max(1, i);
  };
  // topmost open unit of one of `kinds`; with a label, the topmost that carries it
  const find = (kinds, label) => {
    for (let i = stack.length - 1; i >= 1; i--) {
      const nd = stack[i];
      if (kinds.indexOf(nd.k) !== -1 && (label == null || nd.n === label)) return i;
    }
    return -1;
  };
  const UNIT = ['unit', 'trigger', 'valid', 'wf'];
  const lastSeg = d => { const i = d.lastIndexOf('|'); return (i === -1 ? d : d.slice(i + 1)).trim(); };

  const len = src.length;
  let pos = 0;
  while (pos <= len) {
    let nl = src.indexOf('\n', pos);
    if (nl === -1) nl = len;
    let line = src.slice(pos, nl);
    pos = nl + 1;
    lineNo++;
    if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);

    // the same test the Recursion detection uses: a hole in the log, or a second
    // transaction, closes every open unit
    if (sftkLogNestingReset(line)) {
      if (stack.length > 1) closeAt(1, lastNs, 1);
      if (line.indexOf('|') === -1) cuts++;
    }

    const p1 = line.indexOf('|');
    if (p1 === -1) { if (nl === len) break; continue; }
    const a = line.lastIndexOf('(', p1), b = a === -1 ? -1 : line.indexOf(')', a);
    const ns = (a !== -1 && b > a && b < p1) ? Number(line.slice(a + 1, b)) : NaN;
    if (!(ns >= 0)) { if (nl === len) break; continue; }
    if (firstNs < 0) firstNs = ns;
    if (ns > lastNs) lastNs = ns;
    const p2 = line.indexOf('|', p1 + 1);
    const event = p2 === -1 ? line.slice(p1 + 1) : line.slice(p1 + 1, p2);
    const data = p2 === -1 ? '' : line.slice(p2 + 1);

    switch (event) {
      case 'EXECUTION_STARTED':
        open('txn', 'Transaction', ns, '');
        break;
      case 'EXECUTION_FINISHED': {
        const i = find(['txn'], null);
        if (i !== -1) closeAt(i, ns, 0);
        break;
      }
      case 'CODE_UNIT_STARTED': {
        const trg = sftkTriggerName(line);
        if (trg) {
          const m = data.match(/ on (\w+) trigger event (\w+)/);
          open('trigger', 'Trigger: ' + trg, ns, m ? m[2] + ' on ' + m[1] : '');
        } else {
          const label = lastSeg(data);
          open(/^Validation:/.test(label) ? 'valid' : /^Workflow:/.test(label) ? 'wf' : 'unit', label || '(code unit)', ns, '');
        }
        break;
      }
      case 'CODE_UNIT_FINISHED': {
        const trg = sftkTriggerName(line);
        const label = trg ? 'Trigger: ' + trg : lastSeg(data);
        let i = find(UNIT, label);
        if (i === -1) i = find(UNIT, null);
        if (i !== -1) closeAt(i, ns, 0);
        break;
      }
      case 'METHOD_ENTRY':
        open('method', lastSeg(data) || '(method)', ns, '');
        break;
      case 'CONSTRUCTOR_ENTRY': {
        // data: [line]|01p…|<init>(args)|ClassName
        const parts = data.split('|');
        const cls = (parts[parts.length - 1] || '').trim(), init = (parts[parts.length - 2] || '').trim();
        open('method', (cls ? cls + '.' : '') + (init || '<init>()'), ns, 'constructor');
        break;
      }
      case 'METHOD_EXIT':
      case 'CONSTRUCTOR_EXIT': {
        let label = lastSeg(data);
        if (event === 'CONSTRUCTOR_EXIT') {
          const parts = data.split('|');
          const cls = (parts[parts.length - 1] || '').trim(), init = (parts[parts.length - 2] || '').trim();
          label = (cls ? cls + '.' : '') + (init || '<init>()');
        }
        let i = find(['method'], label);
        // an exit that names only the class (static initialisers): the topmost method of that class
        if (i === -1 && label) for (let j = stack.length - 1; j >= 1; j--) { if (stack[j].k === 'method' && stack[j].n.indexOf(label) === 0) { i = j; break; } }
        if (i === -1 && stack[stack.length - 1].k === 'method') i = stack.length - 1;
        if (i !== -1) closeAt(i, ns, 0);
        break;
      }
      case 'SOQL_EXECUTE_BEGIN': {
        const m = data.match(/\|(SELECT[\s\S]*)$/i);
        open('soql', (m ? m[1] : lastSeg(data)).replace(/\s+/g, ' ').trim().slice(0, 240) || 'SOQL', ns, '');
        break;
      }
      case 'SOQL_EXECUTE_END': {
        const i = find(['soql'], null);
        if (i !== -1) {
          const m = data.match(/Rows:(\d+)/);
          if (m && !stack[i].ghost) stack[i].rows = Number(m[1]) || 0;
          closeAt(i, ns, 0);
        }
        break;
      }
      case 'DML_BEGIN': {
        const op = (data.match(/Op:(\w+)/) || [])[1] || 'DML';
        const type = ((data.match(/Type:([^|]+)/) || [])[1] || '').trim();
        const nd = open('dml', (op + ' ' + type).trim(), ns, '');
        if (!nd.ghost) nd.rows = Number((data.match(/Rows:(\d+)/) || [])[1]) || 0;
        break;
      }
      case 'DML_END': {
        const i = find(['dml'], null);
        if (i !== -1) closeAt(i, ns, 0);
        break;
      }
      case 'CALLOUT_REQUEST': {
        const ep = (data.match(/Endpoint=([^,\]]+)/) || [])[1] || '';
        const me = (data.match(/Method=(\w+)/) || [])[1] || '';
        open('callout', ((me ? me + ' ' : '') + ep).trim() || 'Callout', ns, '');
        break;
      }
      case 'CALLOUT_RESPONSE': {
        const i = find(['callout'], null);
        if (i !== -1) closeAt(i, ns, 0);
        break;
      }
      case 'FLOW_START_INTERVIEWS_BEGIN': {
        const nd = open('flow', '', ns, '');
        if (!nd.ghost) { nd.batch = 1; nd.fl = {}; }
        break;
      }
      case 'FLOW_START_INTERVIEW_BEGIN': {
        // data: interviewId|Flow label
        const name = (data.split('|')[1] || 'Unknown Flow').trim();
        const top = stack[stack.length - 1];
        let i = -1;
        for (let j = stack.length - 1; j >= 1; j--) { if (stack[j].k === 'flow' && stack[j].batch) { i = j; break; } if (stack[j].k !== 'el') break; }
        if (i !== -1 && !stack[i].ghost) {
          const bt = stack[i];
          bt.fl[name] = (bt.fl[name] || 0) + 1;
          if (!bt.n) bt.n = 'Flow: ' + name;
        } else if (i === -1 && !top.ghost) {
          // no batch line (an interview started on its own): the interview itself is the unit
          const nd = open('flow', 'Flow: ' + name, ns, '');
          if (!nd.ghost) { nd.solo = 1; nd.fl = {}; nd.fl[name] = 1; }
        }
        break;
      }
      case 'FLOW_START_INTERVIEW_END': {
        const name = (data.split('|')[1] || '').trim();
        const top = stack[stack.length - 1];
        if (top.k === 'flow' && top.solo && top.n === 'Flow: ' + name) closeAt(stack.length - 1, ns, 0);
        break;
      }
      case 'FLOW_START_INTERVIEWS_END': {
        let i = -1;
        for (let j = stack.length - 1; j >= 1; j--) { if (stack[j].k === 'flow' && stack[j].batch) { i = j; break; } }
        if (i !== -1) { if (!stack[i].ghost && !stack[i].n) stack[i].n = 'Flow'; closeAt(i, ns, 0); }
        break;
      }
      case 'FLOW_ELEMENT_BEGIN':
      case 'FLOW_BULK_ELEMENT_BEGIN': {
        // FLOW_ELEMENT_BEGIN: interviewId|ElementType|ElementName · FLOW_BULK_ELEMENT_BEGIN: ElementType|ElementName
        const parts = data.split('|');
        const bulk = event === 'FLOW_BULK_ELEMENT_BEGIN';
        const type = (parts[bulk ? 0 : 1] || '').trim(), name = (parts[bulk ? 1 : 2] || type || 'element').trim();
        open('el', name, ns, type.replace(/^Flow/, '') + (bulk ? ' (the save)' : ''));
        break;
      }
      case 'FLOW_ELEMENT_END':
      case 'FLOW_BULK_ELEMENT_END': {
        const parts = data.split('|');
        const name = (parts[event === 'FLOW_BULK_ELEMENT_END' ? 1 : 2] || '').trim();
        let i = find(['el'], name);
        if (i === -1) i = find(['el'], null);
        if (i !== -1) closeAt(i, ns, 0);
        break;
      }
      case 'EXCEPTION_THROWN':
      case 'FATAL_ERROR': {
        const top = stack[stack.length - 1];
        if (!top.ghost && top !== root) top.er = 1;
        if (top.k === 'callout') closeAt(stack.length - 1, ns, 0);   // the callout threw: it is over
        if (pins.length < 300) pins.push({ ns, l: lineNo, msg: data.replace(/^\[[^\]]*\]\|/, '').slice(0, 300), fatal: event === 'FATAL_ERROR' });
        break;
      }
      default:
        break;
    }
    if (nl === len) break;
  }
  if (stack.length > 1) closeAt(1, lastNs, 1);   // the log ended with units still open
  root.s = firstNs < 0 ? 0 : firstNs;
  root.e = lastNs;
  return { root, nodes, dropped, lines: lineNo, cuts, pins, endNs: lastNs };
}

// Durations and totals, bottom up, without recursion (a tree can be as deep as
// the Apex stack). Sets on every node: d, sf (d less its children), q, m, rw,
// dp, and er when an exception was thrown anywhere inside it.
// → the tree it was given, with maxDepth and totalNs.
function sftkLogTreeMeasure(tree) {
  const root = tree && tree.root;
  if (!root) return tree;
  let maxDepth = 0;
  root.dp = 0;
  const st = [root], seen = [];
  while (st.length) {
    const nd = st.pop();
    seen.push(nd);
    if (nd.dp > maxDepth) maxDepth = nd.dp;
    if (nd.c) for (let i = 0; i < nd.c.length; i++) { nd.c[i].dp = nd.dp + 1; st.push(nd.c[i]); }
  }
  for (let i = seen.length - 1; i >= 0; i--) {
    const nd = seen[i];
    let kids = 0, q = nd.k === 'soql' ? 1 : 0, m = nd.k === 'dml' ? 1 : 0, rw = nd.rows || 0, er = nd.er ? 1 : 0;
    if (nd.c) for (let j = 0; j < nd.c.length; j++) { const ch = nd.c[j]; kids += ch.d; q += ch.q; m += ch.m; rw += ch.rw; if (ch.er) er = 1; }
    nd.d = Math.max(0, (nd.e || 0) - (nd.s || 0));
    nd.sf = Math.max(0, nd.d - kids);
    nd.q = q; nd.m = m; nd.rw = rw;
    if (er) nd.er = 1;
  }
  tree.maxDepth = maxDepth;
  tree.totalNs = root.d;
  return tree;
}

// Recursion, read off the tree — the same question the Debugger's Recursion /
// Loop detection answers from the lines, so the two can be held against each
// other (test/apex-log-tree-1130).
//   flow:    it started while a batch of the SAME flow was still running
//            (its own save fired it again)        → depth > 0
//   trigger: it ran more than once in the transaction → depth 0 in the list,
//            as the detection reports it; a trigger that was already running
//            when it started again also gets lp on its node
// Marks nodes: lp (how deep the re-entry is) and rp (ran more than once).
// → [{ type: 'flow' | 'trigger', name, count, depth }]
function sftkLogTreeRecursion(tree) {
  const root = tree && tree.root;
  const flows = new Map(), trigs = new Map();
  if (!root) return [];
  // depth-first with an explicit path: [node, index of the next child]
  const path = [[root, 0]];
  const openFlow = new Map(), openTrig = new Map();   // name → how many are open above
  const enter = nd => {
    if (nd.k === 'flow' && nd.fl) {
      let deep = 0;
      for (const name of Object.keys(nd.fl)) {
        const d = openFlow.get(name) || 0;
        if (d > deep) deep = d;
        const f = flows.get(name) || { count: 0, depth: 0, nodes: [] };
        f.count += nd.fl[name]; if (d > f.depth) f.depth = d; f.nodes.push(nd);
        flows.set(name, f);
      }
      if (deep > 0) nd.lp = deep;
      for (const name of Object.keys(nd.fl)) openFlow.set(name, (openFlow.get(name) || 0) + 1);
    } else if (nd.k === 'trigger') {
      const name = nd.n.replace(/^Trigger: /, '');
      const d = openTrig.get(name) || 0;
      if (d > 0) nd.lp = d;
      const t = trigs.get(name) || { count: 0, depth: 0, nodes: [] };
      t.count++; if (d > t.depth) t.depth = d; t.nodes.push(nd);
      trigs.set(name, t);
      openTrig.set(name, d + 1);
    }
  };
  const leave = nd => {
    if (nd.k === 'flow' && nd.fl) for (const name of Object.keys(nd.fl)) openFlow.set(name, (openFlow.get(name) || 1) - 1);
    else if (nd.k === 'trigger') { const name = nd.n.replace(/^Trigger: /, ''); openTrig.set(name, (openTrig.get(name) || 1) - 1); }
  };
  while (path.length) {
    const top = path[path.length - 1];
    const nd = top[0];
    if (top[1] === 0) enter(nd);
    if (nd.c && top[1] < nd.c.length) { path.push([nd.c[top[1]++], 0]); continue; }
    leave(nd);
    path.pop();
  }
  const out = [];
  for (const [name, f] of flows) if (f.depth > 0) { out.push({ type: 'flow', name, count: f.count, depth: f.depth }); for (const nd of f.nodes) nd.rp = 1; }
  for (const [name, t] of trigs) if (t.count > 1) { out.push({ type: 'trigger', name, count: t.count, depth: 0, nested: t.depth }); for (const nd of t.nodes) nd.rp = 1; }
  return out;
}

// The call tree's rows for one level: the children of `parents` (the instances
// of one row), the same unit merged into one row — a method called 4,000 times
// in a loop is one row "× 4,000" with its total.
// → [{ k, n, x, count, d, sf, q, m, rw, lp, rp, er, l, inst }] slowest first
function sftkLogTreeGroups(parents) {
  const by = new Map();
  for (const pn of (parents || [])) {
    if (!pn || !pn.c) continue;
    for (let i = 0; i < pn.c.length; i++) {
      const ch = pn.c[i];
      const key = ch.k + '\u0001' + ch.n;
      let g = by.get(key);
      if (!g) { g = { k: ch.k, n: ch.n, x: ch.x || '', count: 0, d: 0, sf: 0, q: 0, m: 0, rw: 0, lp: 0, rp: 0, er: 0, l: ch.l, inst: [] }; by.set(key, g); }
      g.count++; g.d += ch.d || 0; g.sf += ch.sf || 0; g.q += ch.q || 0; g.m += ch.m || 0; g.rw += ch.rw || 0;
      if ((ch.lp || 0) > g.lp) g.lp = ch.lp;
      if (ch.rp) g.rp = 1;
      if (ch.er) g.er = 1;
      g.inst.push(ch);
    }
  }
  return [...by.values()].sort((a, b) => (b.d - a.d) || (a.l - b.l));
}

// The slowest path: from the top, the row that took the longest, then the
// slowest of ITS rows, and so on — until a row spent more time in itself than
// in anything it ran: that row is where the time went, and the path ends on it
// (seen live: a 334 ms delete whose only child took 0.02 ms).
// → [{ k, n }] top down (at most 60 steps)
function sftkLogTreeSlowest(root) {
  const out = [];
  let level = sftkLogTreeGroups([root]);
  while (level.length && out.length < 60) {
    const g = level[0];
    if (!(g.d > 0) && out.length) break;
    out.push({ k: g.k, n: g.n });
    level = sftkLogTreeGroups(g.inst);
    if (level.length && level[0].d < g.sf) break;
  }
  return out;
}

// The chain of rows that leads to one node — what the call tree opens to show
// it (the Recursion banner jumps to the first re-entry). → [{ k, n }] top down
function sftkLogTreePathTo(node) {
  const out = [];
  for (let nd = node; nd && nd.p; nd = nd.p) out.push({ k: nd.k, n: nd.n });
  return out.reverse();
}

// The first node that re-entered (flow) or ran again (trigger) for one line of
// the Recursion banner — the deepest mark wins, then the earliest.
function sftkLogTreeFindLoop(tree, type, name) {
  const root = tree && tree.root;
  if (!root) return null;
  const want = type === 'trigger' ? 'Trigger: ' + name : null;
  const hits = [];
  const st = [root];
  while (st.length) {
    const nd = st.pop();
    const hit = type === 'trigger' ? (nd.k === 'trigger' && nd.n === want) : (nd.k === 'flow' && !!nd.fl && Object.prototype.hasOwnProperty.call(nd.fl, name));
    if (hit) hits.push(nd);
    if (nd.c) for (let i = nd.c.length - 1; i >= 0; i--) st.push(nd.c[i]);
  }
  hits.sort((a, b) => (a.s - b.s) || (a.l - b.l));
  // the first that started while the same one was running; else its second run; else the only one
  return hits.find(nd => nd.lp) || hits[1] || hits[0] || null;
}

// What the flame graph draws for one window of time: every unit that overlaps
// [t0, t1] and is at least minPx wide, top down. A unit narrower than that is
// not drawn; its place is kept as a thin mark so a busy stretch does not look
// empty. Nothing here depends on how many units the log has — only on how many
// are wide enough to see.
// → { rects: [{ nd, x, w, dp }], dust: [{ x, dp }], maxDp }
function sftkFlameLayout(root, t0, t1, width, minPx) {
  const rects = [], dust = [];
  let maxDp = 0;
  const span = Math.max(1, t1 - t0), px = width / span, min = minPx > 0 ? minPx : 1;
  if (!root || !(width > 0)) return { rects, dust, maxDp };
  const st = [];
  const pushKids = (nd, dp) => {
    const c = nd.c;
    if (!c) return;
    // children are in time order and do not overlap: binary search the first that ends after t0
    let lo = 0, hi = c.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (c[mid].e < t0) lo = mid + 1; else hi = mid; }
    let lastDust = -2;
    for (let i = lo; i < c.length; i++) {
      const ch = c[i];
      if (ch.s > t1) break;
      const w = (Math.min(ch.e, t1) - Math.max(ch.s, t0)) * px;
      if (w < min) {
        const x = Math.round((Math.max(ch.s, t0) - t0) * px);
        if (x !== lastDust) { dust.push({ x, dp }); lastDust = x; if (dp > maxDp) maxDp = dp; }
        continue;
      }
      st.push([ch, dp]);
    }
  };
  pushKids(root, 0);
  while (st.length) {
    const it = st.pop(), nd = it[0], dp = it[1];
    const x = (Math.max(nd.s, t0) - t0) * px, w = (Math.min(nd.e, t1) - Math.max(nd.s, t0)) * px;
    rects.push({ nd, x, w, dp });
    if (dp > maxDp) maxDp = dp;
    pushKids(nd, dp + 1);
  }
  return { rects, dust, maxDp };
}

// The unit under a point of the flame graph (hover, click): the deepest unit at
// depth row `dp` that holds the time `t`. null when the point is empty.
function sftkFlameHit(root, t, dp) {
  let nd = root, depth = -1;
  while (nd && depth < dp) {
    const c = nd.c;
    if (!c) return null;
    let lo = 0, hi = c.length - 1, found = null;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (c[mid].e < t) lo = mid + 1; else if (c[mid].s > t) hi = mid - 1; else { found = c[mid]; break; } }
    if (!found) return null;
    nd = found; depth++;
  }
  return depth === dp ? nd : null;
}

// Nanoseconds, said so a person reads it: 1.24 s · 318 ms · 0.42 ms
function sftkLogNsText(ns) {
  const ms = (Number(ns) || 0) / 1e6;
  if (ms >= 1000) return (ms / 1000).toFixed(2) + ' s';
  if (ms >= 10) return Math.round(ms).toLocaleString('en-US') + ' ms';
  if (ms >= 1) return ms.toFixed(1) + ' ms';
  return ms.toFixed(2) + ' ms';
}
