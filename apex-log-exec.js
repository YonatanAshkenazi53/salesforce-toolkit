// ============================================================
// Apex log — the Execution views: call tree and flame graph
//
// Two views of the execution tree (apex-log-tree.js), mounted by the Debugger
// when its Execution section is opened for the first time — never before, so a
// log that is only read costs nothing (owner 2026-11-30, on low-end PCs).
//
//   Call tree    the same unit merged into one row at each level, slowest
//                first: total time, self time, queries and DML inside it.
//   Flame graph  the transaction over time on ONE canvas. A unit narrower
//                than a pixel at the current zoom is not drawn, so the cost of
//                a frame follows what is visible, not the size of the log.
//
// Everything is built with DOM calls and textContent: log text never becomes
// markup. Our own code, written for this extension.
// ============================================================

// What each kind of unit is called, and the CSS variable that paints it.
const SFTK_EXEC_KINDS = {
  txn:     { label: 'Transaction',     v: '--ex-unit' },
  unit:    { label: 'Code unit',       v: '--ex-unit' },
  trigger: { label: 'Apex trigger',    v: '--ex-trigger' },
  method:  { label: 'Apex method',     v: '--ex-method' },
  flow:    { label: 'Flow',            v: '--ex-flow' },
  el:      { label: 'Flow element',    v: '--ex-el' },
  soql:    { label: 'SOQL query',      v: '--ex-soql' },
  dml:     { label: 'DML',             v: '--ex-dml' },
  callout: { label: 'Callout',         v: '--ex-callout' },
  valid:   { label: 'Validation rule', v: '--ex-valid' },
  wf:      { label: 'Workflow',        v: '--ex-valid' },
};

// PURE. The one line that says what a unit is — the call tree's tooltip and the
// flame graph's info line. `g` is a tree node or a call-tree row.
function sftkExecDescribe(g, totalNs) {
  const kind = (SFTK_EXEC_KINDS[g.k] || { label: 'Unit' }).label;
  const pct = totalNs > 0 ? ' (' + Math.max(0, Math.min(100, (g.d || 0) / totalNs * 100)).toFixed(1) + '% of the log)' : '';
  const bits = [kind + ' · ' + g.n + (g.x ? ' — ' + g.x : ''), 'total ' + sftkLogNsText(g.d) + pct, 'self ' + sftkLogNsText(g.sf)];
  if (g.count > 1) bits.push('ran ' + g.count.toLocaleString('en-US') + ' times');
  if (g.q) bits.push(g.q.toLocaleString('en-US') + (g.q === 1 ? ' query' : ' queries'));
  if (g.m) bits.push(g.m.toLocaleString('en-US') + ' DML');
  if (g.lp) bits.push('started while it was already running (depth ' + g.lp + ')');
  else if (g.rp) bits.push('ran more than once in this transaction');
  if (g.er) bits.push('an exception was thrown inside it');
  return bits.join(' · ');
}

// PURE. A label cut to what fits `w` pixels at `cw` pixels a character.
function sftkExecFit(label, w, cw) {
  const n = Math.floor((w - 6) / (cw > 0 ? cw : 6.2));
  const s = String(label == null ? '' : label);
  if (n < 3) return '';
  return s.length <= n ? s : s.slice(0, Math.max(1, n - 1)) + '…';
}

// Mounts both views into `host`. tree: a measured tree with its recursion marks.
// api.gotoLine(n) shows line n of the log. → { showPath(path), showTab(name), destroy() }
function sftkExecMount(host, tree, api) {
  const doc = host.ownerDocument;
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const total = Math.max(1, tree.totalNs || 1);
  const root = tree.root;
  host.textContent = '';

  // ── the bar: what the tree holds, the two tabs ──────────────
  const bar = el('div', 'adbg-ex-bar');
  const tabs = el('div', 'adbg-ex-tabs'); tabs.setAttribute('role', 'tablist');
  const tabTree = el('button', 'adbg-ex-tab adbg-ex-tab-on', 'Call tree'); tabTree.type = 'button'; tabTree.setAttribute('role', 'tab');
  const tabFlame = el('button', 'adbg-ex-tab', 'Flame graph'); tabFlame.type = 'button'; tabFlame.setAttribute('role', 'tab');
  tabs.append(tabTree, tabFlame);
  const sum = el('span', 'adbg-ex-sum', tree.nodes.toLocaleString('en-US') + ' unit' + (tree.nodes === 1 ? '' : 's') + ' · ' + sftkLogNsText(tree.totalNs) + ' · ' + (tree.maxDepth || 0) + ' deep');
  bar.append(tabs, sum);
  host.append(bar);

  if (!tree.nodes) {
    host.append(el('div', 'adbg-ex-note', 'This log has no timed units to draw: it holds no code unit, method, flow, query or DML line. Capture it again with a debug level that logs them — the Full Debug profile does.'));
    return { showPath() {}, showTab() {}, destroy() {} };
  }
  // what the views cannot show is said, with what to do about it
  if (tree.dropped) host.append(el('div', 'adbg-ex-note', 'This log has more units than are kept (' + tree.nodes.toLocaleString('en-US') + ' kept, ' + tree.dropped.toLocaleString('en-US') + ' not). Times and counts above the missing ones are whole; the missing ones are the last and deepest. To see them, capture a shorter transaction or a lower Apex Code level.'));
  if (tree.cuts) host.append(el('div', 'adbg-ex-note', 'Salesforce left out part of this log ' + tree.cuts + ' time' + (tree.cuts === 1 ? '' : 's') + ' (it does that above its size limit). Every unit open at such a point ends there, so its time is short of the truth. A lower debug level makes a log that fits.'));

  const paneTree = el('div', 'adbg-ex-pane');
  const paneFlame = el('div', 'adbg-ex-pane'); paneFlame.hidden = true;
  host.append(paneTree, paneFlame);

  // ── call tree ───────────────────────────────────────────────
  const ctTools = el('div', 'adbg-ct-tools');
  const btnSlow = el('button', 'btn btn-secondary btn-sm', 'Open the slowest path'); btnSlow.type = 'button';
  btnSlow.title = 'From the top, opens the row that took the longest, then the slowest of its rows, and so on';
  const btnFold = el('button', 'btn btn-secondary btn-sm', 'Close all'); btnFold.type = 'button';
  ctTools.append(btnSlow, btnFold, el('span', 'adbg-ct-help', 'The same unit is one row at each level. Total: the time between its start and its end. Self: that time less what ran inside it.'));
  const ctHead = el('div', 'adbg-ct-head');
  ctHead.append(el('span', 'adbg-ct-h-name', 'Unit'), el('span', 'adbg-ct-h-num', 'Total'), el('span', 'adbg-ct-h-num', 'Self'), el('span', 'adbg-ct-h-cnt', 'Inside it'), el('span', 'adbg-ct-h-go', 'Log'));
  const ctList = el('div', 'adbg-ct-list'); ctList.setAttribute('role', 'tree');
  paneTree.append(ctTools, ctHead, ctList);

  const LEVEL_MAX = 200;
  // one level of rows under `into`, for the instances `parents`
  const renderLevel = (into, parents, depth) => {
    const groups = sftkLogTreeGroups(parents);
    const draw = list => {
      for (const g of list) {
        const wrap = el('div', 'adbg-ct-item'); wrap.setAttribute('role', 'treeitem');
        const row = el('div', 'adbg-ct-row' + (g.rp || g.lp ? ' adbg-ct-loop' : '') + (g.er ? ' adbg-ct-err' : ''));
        row.style.setProperty('--ct-ind', depth);
        const hasKids = g.inst.some(nd => nd.c && nd.c.length);
        const tw = el('button', 'adbg-ct-tw'); tw.type = 'button';
        // the Debugger's own chevron mask (styles.css), turned when the row is open — no glyph characters
        if (hasKids) { const ch = el('span', 'adbg-i'); ch.dataset.i = 'chevron'; ch.setAttribute('aria-hidden', 'true'); tw.append(ch); }
        if (hasKids) { tw.setAttribute('aria-expanded', 'false'); tw.setAttribute('aria-label', 'Show what ran inside ' + g.n); } else { tw.disabled = true; tw.setAttribute('aria-hidden', 'true'); }
        const dot = el('span', 'adbg-ex-dot'); dot.style.background = 'var(' + (SFTK_EXEC_KINDS[g.k] || SFTK_EXEC_KINDS.unit).v + ')';
        dot.title = (SFTK_EXEC_KINDS[g.k] || { label: 'Unit' }).label;
        const name = el('span', 'adbg-ct-name', g.n); name.title = sftkExecDescribe(g, total);
        const cell = el('span', 'adbg-ct-cell');
        cell.append(tw, dot, name);
        if (g.x) cell.append(el('span', 'adbg-ct-x', g.x));
        if (g.count > 1) cell.append(el('span', 'adbg-ct-times', '×' + g.count.toLocaleString('en-US')));
        if (g.rp || g.lp) { const t = el('span', 'adbg-tag-loop', 'LOOP'); t.title = g.lp ? 'Started while it was already running — true recursion, ' + g.lp + ' deep' : 'Ran more than once in this transaction — the Recursion / Loop detection lists it'; cell.append(t); }
        if (g.er) { const t = el('span', 'adbg-ct-errtag', 'exception'); t.title = 'An exception was thrown inside it'; cell.append(t); }
        const tot = el('span', 'adbg-ct-num');
        const fill = el('span', 'adbg-ct-fill'); fill.style.width = Math.max(0, Math.min(100, g.d / total * 100)).toFixed(2) + '%';
        tot.append(fill, el('span', 'adbg-ct-numtxt', sftkLogNsText(g.d)));
        const self = el('span', 'adbg-ct-num adbg-ct-self', sftkLogNsText(g.sf));
        const cnt = el('span', 'adbg-ct-cnt', [g.q ? g.q.toLocaleString('en-US') + ' SOQL' : '', g.m ? g.m.toLocaleString('en-US') + ' DML' : ''].filter(Boolean).join(' · '));
        const go = el('button', 'adbg-ct-go', 'line ' + g.l.toLocaleString('en-US')); go.type = 'button';
        go.title = g.count > 1 ? 'Shows its first run in the log (line ' + g.l + ')' : 'Shows it in the log (line ' + g.l + ')';
        go.addEventListener('click', () => api && api.gotoLine && api.gotoLine(g.l));
        row.append(cell, tot, self, cnt, go);
        const kids = el('div', 'adbg-ct-kids'); kids.hidden = true; kids.setAttribute('role', 'group');
        wrap.append(row, kids);
        wrap._g = g;
        wrap._open = on => {
          if (!hasKids) return;
          if (on && !kids._done) { kids._done = true; renderLevel(kids, g.inst, depth + 1); }
          kids.hidden = !on;
          tw.classList.toggle('adbg-ct-open', on);
          tw.setAttribute('aria-expanded', on ? 'true' : 'false');
        };
        tw.addEventListener('click', () => wrap._open(kids.hidden));
        name.addEventListener('dblclick', () => wrap._open(kids.hidden));
        into.append(wrap);
      }
    };
    draw(groups.slice(0, LEVEL_MAX));
    if (groups.length > LEVEL_MAX) {
      const more = el('button', 'adbg-ct-more', 'Show the other ' + (groups.length - LEVEL_MAX).toLocaleString('en-US') + ' rows of this level'); more.type = 'button';
      more.style.setProperty('--ct-ind', depth);
      more.addEventListener('click', () => { more.remove(); draw(groups.slice(LEVEL_MAX)); });
      into.append(more);
    }
  };
  renderLevel(ctList, [root], 0);

  // opens the rows of a path ([{ k, n }] top down) and shows the last one
  const showPath = path => {
    let level = ctList, last = null;
    for (const step of (path || [])) {
      let hit = null;
      for (const w of level.children) { if (w._g && w._g.k === step.k && w._g.n === step.n) { hit = w; break; } }
      if (!hit) { const more = [...level.children].find(c => c.classList && c.classList.contains('adbg-ct-more')); if (more) { more.click(); for (const w of level.children) { if (w._g && w._g.k === step.k && w._g.n === step.n) { hit = w; break; } } } }
      if (!hit) break;
      last = hit;
      hit._open(true);
      level = hit.lastElementChild;
    }
    ctList.querySelectorAll('.adbg-ct-here').forEach(r => r.classList.remove('adbg-ct-here'));
    if (last) { const row = last.firstElementChild; row.classList.add('adbg-ct-here'); if (row.scrollIntoView) row.scrollIntoView({ block: 'center' }); }
    return !!last;
  };
  btnSlow.addEventListener('click', () => showPath(sftkLogTreeSlowest(root)));
  btnFold.addEventListener('click', () => { for (const w of ctList.querySelectorAll('.adbg-ct-item')) if (w._open && !w.lastElementChild.hidden) w._open(false); });
  // the top levels open by default while they are a single row each (Transaction › the entry point)
  { let level = ctList; for (let i = 0; i < 3 && level.children.length === 1 && level.firstElementChild._open; i++) { level.firstElementChild._open(true); level = level.firstElementChild.lastElementChild; } }

  // ── flame graph ─────────────────────────────────────────────
  const ROW = 18, AXIS = 22;
  const fgTools = el('div', 'adbg-fg-tools');
  const mk = (txt, title) => { const b = el('button', 'btn btn-secondary btn-sm', txt); b.type = 'button'; b.title = title; b.setAttribute('aria-label', title); return b; };
  const bIn = mk('+', 'Zoom in'), bOut = mk('−', 'Zoom out'), bAll = mk('Whole log', 'Show the whole log again');
  const legend = el('span', 'adbg-fg-legend');
  for (const k of ['trigger', 'method', 'flow', 'el', 'soql', 'dml', 'callout', 'valid', 'unit']) {
    const it = el('span', 'adbg-fg-key'); const d = el('span', 'adbg-ex-dot'); d.style.background = 'var(' + SFTK_EXEC_KINDS[k].v + ')';
    it.append(d, doc.createTextNode(SFTK_EXEC_KINDS[k].label)); legend.append(it);
  }
  fgTools.append(bIn, bOut, bAll, legend);
  const fgWrap = el('div', 'adbg-fg-wrap');
  const canvas = el('canvas', 'adbg-fg-canvas'); canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Flame graph of the transaction: time runs left to right, each bar is a unit, what it ran is under it. The Call tree tab holds the same information as rows.');
  fgWrap.append(canvas);
  const info = el('div', 'adbg-fg-info');
  const infoTxt = el('span', 'adbg-fg-infotxt', 'Move over a bar to read it. Click a bar to zoom into it. Drag to move. Ctrl + wheel, or + and −, to zoom; 0 for the whole log.');
  const infoGo = el('button', 'adbg-ct-go', ''); infoGo.type = 'button'; infoGo.hidden = true;
  const infoTree = el('button', 'adbg-ct-go', 'in the call tree'); infoTree.type = 'button'; infoTree.hidden = true;
  info.append(infoTxt, infoGo, infoTree);
  paneFlame.append(fgTools, fgWrap, info);

  const view = { t0: root.s, t1: Math.max(root.e, root.s + 1), sel: null, hover: null };
  const depthRows = Math.min((tree.maxDepth || 1), 400);
  let cssW = 0, raf = 0, colors = null, cw = 6.2, lastLayout = null;
  const readColors = () => {
    const cs = doc.defaultView.getComputedStyle(fgWrap);
    const get = v => (cs.getPropertyValue(v) || '').trim();
    colors = { text: get('--ex-text') || '#111', sub: get('--ex-sub') || '#666', grid: get('--ex-grid') || '#ddd', loop: get('--ex-loop') || '#d97706', err: get('--ex-err') || '#dc2626', sel: get('--ex-sel') || '#2563eb', ink: get('--ex-ink') || '#111' };
    for (const k of Object.keys(SFTK_EXEC_KINDS)) colors[k] = get(SFTK_EXEC_KINDS[k].v) || '#999';
  };
  const draw = () => {
    raf = 0;
    const w = fgWrap.clientWidth;
    if (!(w > 0)) return;
    const dpr = doc.defaultView.devicePixelRatio || 1;
    const h = AXIS + depthRows * ROW + 4;
    if (cssW !== w || canvas.height !== Math.round(h * dpr)) {
      cssW = w; canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    if (!colors) readColors();
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    cw = g.measureText('abcdefghij').width / 10 || 6.2;
    // the time axis: five marks, as time since the start of the log
    g.fillStyle = colors.sub; g.strokeStyle = colors.grid; g.lineWidth = 1;
    for (let i = 0; i <= 5; i++) {
      const x = Math.round(w * i / 5) + 0.5, t = view.t0 + (view.t1 - view.t0) * i / 5;
      g.beginPath(); g.moveTo(x, AXIS - 6); g.lineTo(x, h); g.stroke();
      const label = sftkLogNsText(t - root.s);
      g.textAlign = i === 0 ? 'left' : i === 5 ? 'right' : 'center';
      g.fillText(label, i === 0 ? 2 : i === 5 ? w - 2 : x, 8);
    }
    g.textAlign = 'left';
    const lay = sftkFlameLayout(root, view.t0, view.t1, w, 0.8);
    lastLayout = lay;
    for (const d of lay.dust) { if (d.dp >= depthRows) continue; g.fillStyle = colors.grid; g.fillRect(d.x, AXIS + d.dp * ROW + 2, 1, ROW - 4); }
    for (const r of lay.rects) {
      if (r.dp >= depthRows) continue;
      const nd = r.nd, y = AXIS + r.dp * ROW, x = r.x, bw = Math.max(0.8, r.w - 1);
      g.fillStyle = colors[nd.k] || colors.unit;
      g.fillRect(x, y + 1, bw, ROW - 2);
      if (nd.er) { g.fillStyle = colors.err; g.fillRect(x, y + 1, bw, 2); }
      if (nd.rp || nd.lp) { g.strokeStyle = colors.loop; g.lineWidth = 2; g.strokeRect(x + 1, y + 2, Math.max(0, bw - 2), ROW - 4); }
      if (nd === view.sel) { g.strokeStyle = colors.sel; g.lineWidth = 2; g.strokeRect(x + 1, y + 2, Math.max(0, bw - 2), ROW - 4); }
      if (bw > 26) { const t = sftkExecFit(nd.n, bw, cw); if (t) { g.fillStyle = colors.ink; g.fillText(t, x + 4, y + ROW / 2 + 0.5); } }
    }
    // exceptions, as marks on the axis
    g.fillStyle = colors.err;
    for (const p of tree.pins) { if (p.ns < view.t0 || p.ns > view.t1) continue; const x = (p.ns - view.t0) / (view.t1 - view.t0) * w; g.beginPath(); g.moveTo(x - 4, AXIS - 8); g.lineTo(x + 4, AXIS - 8); g.lineTo(x, AXIS - 1); g.closePath(); g.fill(); }
  };
  const redraw = () => { if (!raf) raf = doc.defaultView.requestAnimationFrame(draw); };
  const clamp = () => {
    const full = Math.max(1, root.e - root.s), min = Math.min(full, 1000);   // never narrower than a microsecond
    let span = Math.max(min, Math.min(full, view.t1 - view.t0));
    let t0 = Math.max(root.s, Math.min(view.t0, root.e - span));
    view.t0 = t0; view.t1 = t0 + span;
  };
  const zoom = (factor, at) => {
    const span = view.t1 - view.t0, pivot = at == null ? view.t0 + span / 2 : at;
    const ns = span * factor;
    view.t0 = pivot - (pivot - view.t0) * factor; view.t1 = view.t0 + ns;
    clamp(); redraw();
  };
  const nodeAt = ev => {
    const rc = canvas.getBoundingClientRect(), x = ev.clientX - rc.left, y = ev.clientY - rc.top;
    const dp = Math.floor((y - AXIS) / ROW);
    if (dp < 0 || !(rc.width > 0)) return null;
    return sftkFlameHit(root, view.t0 + (view.t1 - view.t0) * (x / rc.width), dp);
  };
  const say = nd => {
    if (!nd) { infoGo.hidden = true; infoTree.hidden = true; return; }
    infoTxt.textContent = sftkExecDescribe(nd, total);
    infoGo.hidden = false; infoGo.textContent = 'line ' + nd.l.toLocaleString('en-US'); infoGo.onclick = () => api && api.gotoLine && api.gotoLine(nd.l);
    infoTree.hidden = false; infoTree.onclick = () => { showTab('tree'); showPath(sftkLogTreePathTo(nd)); };
  };
  let drag = null;
  canvas.addEventListener('mousedown', ev => { drag = { x: ev.clientX, t0: view.t0, t1: view.t1, moved: false }; });
  const dragEnd = () => { drag = null; };
  doc.addEventListener('mouseup', dragEnd);
  canvas.addEventListener('mousemove', ev => {
    if (drag) {
      const dx = ev.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (drag.moved) { const span = drag.t1 - drag.t0, shift = -dx / Math.max(1, canvas.getBoundingClientRect().width) * span; view.t0 = drag.t0 + shift; view.t1 = drag.t1 + shift; clamp(); redraw(); }
      return;
    }
    const nd = nodeAt(ev);
    if (nd !== view.hover) { view.hover = nd; canvas.style.cursor = nd ? 'pointer' : 'default'; if (nd) say(nd); else if (view.sel) say(view.sel); }
  });
  canvas.addEventListener('click', ev => {
    if (drag && drag.moved) return;
    const nd = nodeAt(ev);
    if (!nd) return;
    view.sel = nd; say(nd);
    const pad = Math.max(1, (nd.e - nd.s) * 0.04);
    view.t0 = nd.s - pad; view.t1 = nd.e + pad; clamp(); redraw();
  });
  canvas.addEventListener('dblclick', () => { view.t0 = root.s; view.t1 = Math.max(root.e, root.s + 1); redraw(); });
  canvas.addEventListener('wheel', ev => {
    if (!(ev.ctrlKey || ev.metaKey)) return;       // a plain wheel scrolls the page
    ev.preventDefault();
    const rc = canvas.getBoundingClientRect();
    zoom(ev.deltaY < 0 ? 0.8 : 1.25, view.t0 + (view.t1 - view.t0) * ((ev.clientX - rc.left) / Math.max(1, rc.width)));
  }, { passive: false });
  canvas.addEventListener('keydown', ev => {
    const span = view.t1 - view.t0;
    if (ev.key === '+' || ev.key === '=') zoom(0.8);
    else if (ev.key === '-' || ev.key === '_') zoom(1.25);
    else if (ev.key === '0') { view.t0 = root.s; view.t1 = Math.max(root.e, root.s + 1); redraw(); }
    else if (ev.key === 'ArrowLeft') { view.t0 -= span * 0.1; view.t1 -= span * 0.1; clamp(); redraw(); }
    else if (ev.key === 'ArrowRight') { view.t0 += span * 0.1; view.t1 += span * 0.1; clamp(); redraw(); }
    else return;
    ev.preventDefault();
  });
  bIn.addEventListener('click', () => zoom(0.6));
  bOut.addEventListener('click', () => zoom(1 / 0.6));
  bAll.addEventListener('click', () => { view.t0 = root.s; view.t1 = Math.max(root.e, root.s + 1); view.sel = null; redraw(); });
  const RO = doc.defaultView.ResizeObserver;
  const ro = RO ? new RO(() => redraw()) : null;
  if (ro) ro.observe(fgWrap);

  const showTab = name => {
    const flame = name === 'flame';
    paneTree.hidden = flame; paneFlame.hidden = !flame;
    tabTree.classList.toggle('adbg-ex-tab-on', !flame); tabFlame.classList.toggle('adbg-ex-tab-on', flame);
    tabTree.setAttribute('aria-selected', String(!flame)); tabFlame.setAttribute('aria-selected', String(flame));
    if (flame) { colors = null; redraw(); }
  };
  tabTree.addEventListener('click', () => showTab('tree'));
  tabFlame.addEventListener('click', () => showTab('flame'));
  showTab('tree');

  return {
    showPath, showTab,
    // for the harness: how much one frame draws, and how long it takes
    frame: () => { const t = doc.defaultView.performance.now(); draw(); return { ms: doc.defaultView.performance.now() - t, rects: lastLayout ? lastLayout.rects.length : 0, dust: lastLayout ? lastLayout.dust.length : 0 }; },
    zoomTo: (a, b) => { view.t0 = a; view.t1 = b; clamp(); },
    destroy: () => { doc.removeEventListener('mouseup', dragEnd); if (ro) ro.disconnect(); if (raf) doc.defaultView.cancelAnimationFrame(raf); },
  };
}
