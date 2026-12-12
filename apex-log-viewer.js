// ============================================================
// Standalone Apex Log Viewer (new-tab fullscreen)
//
// Loads from chrome.storage.local under a one-shot key passed in the
// URL (?key=...). Renders the same chunked log viewer + Notepad++-style
// search / filter / goto experience the popup uses, but with the whole
// browser viewport.
//
// The popup's apex-debugger.js stashes:
//   { raw, report, fileName, meta: {Id, Operation, StartTime, LogLength,
//     DurationMilliseconds, Status, LogUser } }
// We read it, render, then delete the key so storage doesn't grow.
// ============================================================
(() => {
  'use strict';

  const LOG_CHUNK  = 700;
  const FILTER_CAP = 4000;
  const SEARCH_CAP = 5000;

  let _state    = null;     // { lines, shown, filter }
  let _payload  = null;     // raw stash from storage
  let _search   = null;     // { matches, idx, opts }
  let _rp       = null;     // Replay, while it is on: { model, n, since, sel, bps, say } (sftk-apex-replay.js)

  // ── HTML escape ─────────────────────────────────────────
  // '=' → &#61; (renders identically): the page-wide Trusted Types sanitizer
  // strips inline-handler-shaped patterns (" onclick=…"), which can match
  // inside raw LOG TEXT and silently delete it — every strip pattern needs a
  // literal '='. Same fix as apex-debugger.js sftkEscLogLine.
  const _esc = s => String(s ?? '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/=/g,'&#61;');

  // ── Per-line CSS class (matches apex-debugger.js _logLineClass) ──
  function _logLineClass(line) {
    const i = line.indexOf('|');
    if (i === -1) return 'adbg-ll-dim';
    const rest = line.slice(i + 1);
    const j    = rest.indexOf('|');
    const ev   = j === -1 ? rest : rest.slice(0, j);
    if (/EXCEPTION|FATAL_ERROR|_FAULT|_ERROR\b/.test(ev))                              return 'adbg-ll-err';
    if (/^FLOW_|^PROCESS_|^WF_/.test(ev))                                              return 'adbg-ll-flow';
    if (/^SOQL_|^SOSL_|^DML_/.test(ev))                                                return 'adbg-ll-data';
    if (/^CODE_UNIT_|^METHOD_|^CONSTRUCTOR_|^SYSTEM_METHOD/.test(ev))                  return 'adbg-ll-code';
    if (ev === 'USER_DEBUG')                                                           return 'adbg-ll-debug';
    if (/LIMIT_USAGE|CUMULATIVE_|HEAP_|STATEMENT_EXECUTE|VARIABLE_|SYSTEM_/.test(ev))  return 'adbg-ll-dim';
    return '';
  }

  // DML op pill — same treatment as the inline panel (apex-debugger.js
  // _logDmlOp); this page advertises "the same controls", so a log must not
  // lose its pills the moment the user pops it out.
  function _logDmlOp(line) {
    const i = line.indexOf('|');
    if (i === -1) return null;
    const rest = line.slice(i + 1);
    const j = rest.indexOf('|');
    if (j === -1 || rest.slice(0, j) !== 'DML_BEGIN') return null;
    const m = rest.slice(j).match(/\|Op:([A-Za-z]+)/);
    return m ? m[1].toUpperCase() : null;
  }

  function _oneLogLine(ln, i) {
    const cls = _logLineClass(ln);
    const op  = _logDmlOp(ln);
    return `<div class="adbg-log-line${cls ? ' ' + cls : ''}${_replayLineCls(i)}" data-ln="${i}">` +
           `<span class="adbg-ln-num">${i + 1}</span>` +
           `<span class="adbg-ln-txt">${op ? `<span class="adbg-op adbg-op-${op.toLowerCase()}" title="DML operation">${op}</span>` : ''}${_esc(ln) || '&nbsp;'}</span></div>`;
  }

  function _logLinesHtml(lines, from, to) {
    let html = '';
    const end = Math.min(to, lines.length);
    for (let i = from; i < end; i++) html += _oneLogLine(lines[i], i);
    return html;
  }

  function _logMoreBar(shown, total) {
    return `<div class="adbg-log-more" id="alvLogMore">` +
           `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} lines — scroll to load more` +
           `</div>`;
  }

  // ── Initial render ──────────────────────────────────────
  function _renderInitial(raw) {
    const view = document.getElementById('alvLogView');
    if (!raw) { view.innerHTML = '<div class="adbg-detail-none">Log body is empty.</div>'; _state = null; return; }
    const lines = raw.split('\n');
    const shown = Math.min(LOG_CHUNK, lines.length);
    _state = { lines, shown, filter: '' };
    let html = _logLinesHtml(lines, 0, shown);
    if (lines.length > shown) html += _logMoreBar(shown, lines.length);
    view.innerHTML = html;
  }

  function _appendChunk() {
    const st = _state, view = document.getElementById('alvLogView');
    if (!st || !view || st.filter) return;
    if (st.shown >= st.lines.length) return;
    const next   = Math.min(st.shown + LOG_CHUNK, st.lines.length);
    const moreEl = document.getElementById('alvLogMore');
    const html   = _logLinesHtml(st.lines, st.shown, next);
    if (moreEl) moreEl.insertAdjacentHTML('beforebegin', html);
    else        view.insertAdjacentHTML('beforeend', html);
    st.shown = next;
    if (moreEl) {
      if (st.shown >= st.lines.length) moreEl.remove();
      else moreEl.textContent =
        `Showing ${st.shown.toLocaleString('en-US')} of ${st.lines.length.toLocaleString('en-US')} lines — scroll to load more`;
    }
  }

  // ── Filter (substring) ──────────────────────────────────
  function _filter(q) {
    const st = _state, view = document.getElementById('alvLogView');
    if (!st || !view) return;
    st.filter = q;
    view.scrollTop = 0;
    if (!q) {
      st.shown = Math.min(LOG_CHUNK, st.lines.length);
      let html = _logLinesHtml(st.lines, 0, st.shown);
      if (st.lines.length > st.shown) html += _logMoreBar(st.shown, st.lines.length);
      view.innerHTML = html;
      return;
    }
    const ql = q.toLowerCase();
    let html = '', matches = 0;
    for (let i = 0; i < st.lines.length && matches < FILTER_CAP; i++) {
      if (st.lines[i].toLowerCase().includes(ql)) {
        html += _oneLogLine(st.lines[i], i);
        matches++;
      }
    }
    if (!html) {
      view.innerHTML = '<div class="adbg-log-empty-filter">No lines match the filter.</div>';
      return;
    }
    if (matches >= FILTER_CAP) {
      html += `<div class="adbg-log-more">First ${FILTER_CAP.toLocaleString('en-US')} matches shown — narrow your filter.</div>`;
    }
    view.innerHTML = html;
  }

  // ── Goto line ───────────────────────────────────────────
  function _goto(lineNum) {
    const st = _state, view = document.getElementById('alvLogView');
    if (!st || !view) return;
    const idx = Math.max(0, Math.min(st.lines.length - 1, (parseInt(lineNum, 10) || 1) - 1));
    if (st.filter) {
      document.getElementById('alvLogFilter').value = '';
      _filter('');
    }
    let guard = 0;
    while (st.shown <= idx && st.shown < st.lines.length && guard++ < 10000) _appendChunk();
    const el = view.querySelector(`.adbg-log-line[data-ln="${idx}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('adbg-log-line-hl');
      setTimeout(() => el.classList.remove('adbg-log-line-hl'), 1800);
    }
  }

  // ── Find-in-log (Notepad++ style) ───────────────────────
  function _runSearch(opts) {
    const st = _state, view = document.getElementById('alvLogView');
    const cntE = document.getElementById('alvLogSearchCount');
    if (!st || !view) return;

    // Clear old highlights
    view.querySelectorAll('.adbg-log-search-hit').forEach(el => {
      const t = document.createTextNode(el.textContent);
      el.parentNode?.replaceChild(t, el);
    });
    view.querySelectorAll('.adbg-log-line-search-cur').forEach(el =>
      el.classList.remove('adbg-log-line-search-cur'));

    if (!opts.query) {
      _search = null;
      if (cntE) cntE.textContent = '—';
      return;
    }
    let re;
    try {
      let pat = opts.query;
      if (!opts.regex)    pat = pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (opts.wholeWord) pat = `\\b(?:${pat})\\b`;
      re = new RegExp(pat, opts.caseSensitive ? 'g' : 'gi');
    } catch (err) {
      if (cntE) { cntE.textContent = 'regex err'; cntE.title = err.message; }
      return;
    }
    const matches = [];
    for (let i = 0; i < st.lines.length && matches.length < SEARCH_CAP; i++) {
      const line = st.lines[i];
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line)) !== null) {
        matches.push({ ln: i, start: m.index, end: m.index + m[0].length });
        if (m[0].length === 0) re.lastIndex++;
        if (matches.length >= SEARCH_CAP) break;
      }
    }
    _search = { matches, idx: 0, opts };
    if (cntE) cntE.textContent = matches.length ? `1 / ${matches.length}` : '0 matches';
    _paintHighlights();
    if (matches.length) _stepMatch(0);
  }

  function _paintHighlights() {
    const view = document.getElementById('alvLogView');
    const st = _search;
    if (!view || !st || !st.matches.length) return;
    const byLine = new Map();
    for (const m of st.matches) {
      if (!byLine.has(m.ln)) byLine.set(m.ln, []);
      byLine.get(m.ln).push(m);
    }
    for (const [ln, ms] of byLine) {
      const lineEl = view.querySelector(`.adbg-log-line[data-ln="${ln}"] .adbg-ln-txt`);
      if (!lineEl) continue;
      // Offsets were computed against the RAW line — DOM text carries the
      // DML pill prefix, which would shift offsets and lose the pill on
      // rebuild (same fix as the inline panel, QA sweep 2026-08-10).
      const pill = lineEl.querySelector('.adbg-op');
      const text = (_state && _state.lines[ln] != null) ? _state.lines[ln] : lineEl.textContent;
      const frag = document.createDocumentFragment();
      let cursor = 0;
      const sorted = [...ms].sort((a, b) => a.start - b.start);
      for (const m of sorted) {
        if (m.start > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, m.start)));
        const span = document.createElement('span');
        span.className = 'adbg-log-search-hit';
        span.textContent = text.slice(m.start, m.end);
        frag.appendChild(span);
        cursor = m.end;
      }
      if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
      lineEl.innerHTML = '';
      if (pill) lineEl.appendChild(pill);
      lineEl.appendChild(frag);
    }
  }

  function _stepMatch(delta) {
    const view = document.getElementById('alvLogView');
    const st = _search;
    const cntE = document.getElementById('alvLogSearchCount');
    if (!view || !st || !st.matches.length) return;
    st.idx = ((st.idx + delta) % st.matches.length + st.matches.length) % st.matches.length;
    const m = st.matches[st.idx];
    let guard = 0;
    while (_state && _state.shown <= m.ln && _state.shown < _state.lines.length && guard++ < 10000) _appendChunk();
    _paintHighlights();
    view.querySelectorAll('.adbg-log-line-search-cur').forEach(el =>
      el.classList.remove('adbg-log-line-search-cur'));
    const lineEl = view.querySelector(`.adbg-log-line[data-ln="${m.ln}"]`);
    if (lineEl) {
      lineEl.classList.add('adbg-log-line-search-cur');
      lineEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    if (cntE) cntE.textContent = `${st.idx + 1} / ${st.matches.length}`;
  }

  // ── Replay ──────────────────────────────────────────────
  // The log stepped through like a debugger. sftk-apex-replay.js holds the
  // model and answers every question (where a press goes, the stack, the
  // variables); this part only draws. Log text reaches the page through
  // textContent, never as markup.
  const _el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const _num = x => Number(x).toLocaleString('en-US');

  // the marks of one line of the log view: the current step, a breakpoint
  function _replayLineCls(i) {
    if (!_rp || !_rp.model.count) return '';
    const at = sftkReplayStepAtLine(_rp.model, i + 1);
    if (at === -1) return '';
    return (at === _rp.n ? ' alv-replay-cur' : '') + (_rp.bps.has(sftkReplayBpKey(_rp.model, at)) ? ' alv-bp' : '');
  }

  // put the marks on the lines already drawn (a breakpoint may sit on many lines: every pass of a loop)
  function _replayMarks() {
    const view = document.getElementById('alvLogView');
    if (!view) return;
    view.querySelectorAll('.adbg-log-line').forEach(el => {
      const cls = _rp ? _replayLineCls(Number(el.dataset.ln)) : '';
      el.classList.toggle('alv-replay-cur', cls.includes('alv-replay-cur'));
      el.classList.toggle('alv-bp', cls.includes('alv-bp'));
    });
  }

  function _replayToggle() {
    const btn = document.getElementById('alvReplayBtn');
    const bar = document.getElementById('alvReplayBar'), side = document.getElementById('alvReplaySide');
    const view = document.getElementById('alvLogView');
    if (!bar || !side || !view || typeof sftkReplayBuild !== 'function') return;
    if (_rp) {
      _rp = null;
      bar.hidden = true; side.hidden = true;
      view.classList.remove('alv-replay-on');
      btn?.setAttribute('aria-pressed', 'false');
      _replayMarks();
      return;
    }
    const model = sftkReplayBuild((_payload && _payload.raw) || '');
    _rp = { model, n: model.count ? 0 : -1, since: -1, sel: null, bps: new Map(), say: '' };
    bar.hidden = false; side.hidden = false;
    view.classList.add('alv-replay-on');
    btn?.setAttribute('aria-pressed', 'true');
    btn?.focus();   // out of the search box, where a key would be typed instead of stepping
    bar.querySelectorAll('button[data-replay]').forEach(b => { b.disabled = !model.count; });
    const notes = document.getElementById('alvReplayNotes');
    notes.textContent = '';
    for (const t of sftkReplayNotes(model)) notes.appendChild(_el('p', 'alv-replay-note', t));
    _replayPaint(true);
  }

  // one press of the bar, or its key
  function _replayGo(how) {
    if (!_rp || !_rp.model.count) return;
    if (how === 'bp') { _replayBp(_rp.model.ln[_rp.n] - 1); return; }
    const from = _rp.n;
    _rp.n = sftkReplayMove(_rp.model, from, how, _rp.bps);
    _rp.since = from;
    _rp.sel = null;
    // C and Shift+C with no breakpoint that way stop at the end of the log: say so, or it reads as a breakpoint hit
    const ranOut = (how === 'continue' || how === 'rewind') && _rp.n !== from && !_rp.bps.has(sftkReplayBpKey(_rp.model, _rp.n));
    _rp.say = ranOut ? (how === 'continue'
        ? 'No breakpoint was ahead, so this is the last step of the log. Set one with P or a click on a line number, then run back (Shift+C).'
        : 'No breakpoint was behind, so this is the first step of the log. Set one with P or a click on a line number, then run forward (C).')
      : _rp.n !== from ? ''
      : (how === 'back' || how === 'rewind') ? 'This is the first step of the log: there is nothing before it. Step forward (N) from here.'
      : 'This is the last step of the log: there is nothing after it. Step back (B), or run back to a breakpoint (Shift+C).';
    _replayPaint(true);
  }

  // set or remove a breakpoint on one line of the log view (0-based, as data-ln)
  function _replayBp(lnIdx) {
    if (!_rp || !_rp.model.count) return;
    const m = _rp.model;
    let at = sftkReplayStepAtLine(m, lnIdx + 1), moved = false;
    if (at === -1) { at = sftkReplayNearestStep(m, lnIdx + 1); moved = true; }
    if (at === -1) {
      _rp.say = `Log line ${_num(lnIdx + 1)} is not a step and no step follows it, so no breakpoint was set. Click the number of an earlier line.`;
      _replayPaint(false);
      return;
    }
    const key = sftkReplayBpKey(m, at);
    if (_rp.bps.has(key)) {
      _rp.bps.delete(key);
      _rp.say = 'Breakpoint removed: ' + sftkReplayStepText(m, at) + '.';
    } else {
      _rp.bps.set(key, sftkReplayStepText(m, at));
      _rp.say = (moved ? `Log line ${_num(lnIdx + 1)} is not a step: the breakpoint is on the next step, log line ${_num(m.ln[at])}. ` : '') +
        'Breakpoint set: ' + sftkReplayStepText(m, at) + '. Run to it with C.';
    }
    _replayMarks();
    _replayPaint(false);
  }

  function _replayPaint(scroll) {
    const rp = _rp;
    if (!rp) return;
    const m = rp.model, view = document.getElementById('alvLogView');
    const status = document.getElementById('alvReplayStatus');
    const stackEl = document.getElementById('alvReplayStack'), varsEl = document.getElementById('alvReplayVars');
    const bpsEl = document.getElementById('alvReplayBps'), varsH = document.getElementById('alvReplayVarsH');
    stackEl.textContent = ''; varsEl.textContent = ''; bpsEl.textContent = '';
    if (!m.count) {
      status.textContent = 'Nothing to step through in this log: the note beside the log says what to set.';
      stackEl.appendChild(_el('div', 'alv-replay-empty', 'No Apex steps in this log.'));
      return;
    }
    // the current line: drawn (a filter hides it, so the filter is cleared; a far line needs its chunks), marked, in view
    if (scroll && view && _state) {
      const idx = m.ln[rp.n] - 1;
      if (_state.filter) { document.getElementById('alvLogFilter').value = ''; _filter(''); }
      let guard = 0;
      while (_state.shown <= idx && _state.shown < _state.lines.length && guard++ < 10000) _appendChunk();
      view.querySelectorAll('.alv-replay-cur').forEach(el => el.classList.remove('alv-replay-cur'));
      const el = view.querySelector(`.adbg-log-line[data-ln="${idx}"]`);
      if (el) { el.classList.add('alv-replay-cur'); el.scrollIntoView({ block: 'nearest' }); }
    }
    status.textContent = `Step ${_num(rp.n + 1)} of ${_num(m.count)} · log line ${_num(m.ln[rp.n])} · ${sftkReplayStepText(m, rp.n)}` + (rp.say ? ' · ' + rp.say : '');

    // Call stack — the running frame first; a row shows that frame's variables
    const stack = sftkReplayStack(m, rp.n);
    const selId = rp.sel != null ? rp.sel : (stack.length ? stack[0].id : 0);
    if (!stack.length) stackEl.appendChild(_el('div', 'alv-replay-empty', 'This step is outside any method or code unit.'));
    stack.forEach((f, i) => {
      const row = _el('button', 'alv-replay-row' + (f.id === selId ? ' is-sel' : ''));
      row.type = 'button';
      row.title = 'Show the variables of this frame';
      row.appendChild(_el('span', '', f.n));
      row.appendChild(_el('small', '', (f.src ? ' line ' + f.src : '') + (f.x ? ' · ' + f.x : '') + (i === 0 ? ' · running' : '')));
      row.addEventListener('click', () => { rp.sel = f.id; _replayPaint(false); });
      stackEl.appendChild(row);
    });

    // Variables — of the selected frame, then the statics; what changed since the step the user came from is marked
    const selFrame = stack.find(f => f.id === selId);
    varsH.textContent = selFrame ? 'Variables of ' + selFrame.n : 'Variables';
    const vars = m.assigns ? sftkReplayVars(m, rp.n, rp.since, selId) : [];
    if (!m.assigns) {
      varsEl.appendChild(_el('div', 'alv-replay-empty', "No variable values in this log. Set Apex Code to FINEST in the Debugger's log levels, run the action again and open the new log."));
    } else if (!vars.length) {
      varsEl.appendChild(_el('div', 'alv-replay-empty', 'No variable exists yet at this step. Step forward (N) until one is declared or assigned.'));
    }
    for (const v of vars) {
      const row = _el('div', 'alv-var' + (v.changed ? ' alv-var-changed' : ''));
      row.appendChild(_el('span', 'alv-var-name', v.name));
      row.appendChild(_el('small', '', (v.type ? ' ' + v.type : '') + (v.scope === 'static' ? ' · static' : '')));
      if (v.changed) row.appendChild(_el('span', 'alv-var-tag', 'changed'));
      const val = v.set ? v.value : '(nothing assigned yet)';
      row.appendChild(_el('span', 'alv-var-val', val.length > 4000 ? val.slice(0, 4000) + ` … (${_num(val.length - 4000)} more characters; find the line in the log for all of it)` : val));
      if (v.changed && v.wasSet) row.appendChild(_el('span', 'alv-var-was', (rp.since > rp.n ? 'at the later step: ' : 'was: ') + (v.was.length > 600 ? v.was.slice(0, 600) + ' …' : v.was)));
      varsEl.appendChild(row);
    }

    // Breakpoints
    if (!rp.bps.size) {
      bpsEl.appendChild(_el('div', 'alv-replay-empty', 'None. Click a line number in the log, or press P on the current step. A breakpoint on a line of code stops every time that line runs.'));
    }
    for (const [key, label] of rp.bps) {
      const row = _el('div', 'alv-bp-row');
      row.appendChild(_el('span', '', label));
      const rm = _el('button', '', 'Remove');
      rm.type = 'button';
      rm.addEventListener('click', () => { rp.bps.delete(key); rp.say = 'Breakpoint removed: ' + label + '.'; _replayMarks(); _replayPaint(false); });
      row.appendChild(rm);
      bpsEl.appendChild(row);
    }
  }

  function _bindReplay() {
    document.getElementById('alvReplayBtn')?.addEventListener('click', _replayToggle);
    document.getElementById('alvReplayBar')?.addEventListener('click', e => {
      const b = e.target.closest('button[data-replay]');
      if (b) _replayGo(b.dataset.replay);
    });
    // a click on a line number sets or removes a breakpoint there
    document.getElementById('alvLogView')?.addEventListener('click', e => {
      if (!_rp) return;
      const num = e.target.closest('.adbg-ln-num');
      const line = num && num.closest('.adbg-log-line');
      if (line) _replayBp(Number(line.dataset.ln));
    });
    // the keys of the bar — only while Replay is on, and never while typing in a box
    const KEYS = { n: 'forward', b: 'back', o: 'over', u: 'out', c: 'continue', p: 'bp' };
    document.addEventListener('keydown', e => {
      if (!_rp || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const how = KEYS[String(e.key || '').toLowerCase()];
      if (!how) return;
      e.preventDefault();
      _replayGo(how === 'continue' && e.shiftKey ? 'rewind' : how);
    });
  }

  // ── Header / actions ────────────────────────────────────
  function _renderHeader(p) {
    const meta = p.meta || {};
    const titleEl = document.getElementById('alvTitle');
    const metaEl  = document.getElementById('alvMeta');
    const op = meta.Operation || meta.Request || meta.Application || 'Apex Log';
    titleEl.textContent = op;
    document.title = `${op} — Apex Log`;

    const parts = [];
    if (meta.StartTime)            parts.push(new Date(meta.StartTime).toLocaleString());
    if (meta.LogLength != null)    parts.push((meta.LogLength / 1024).toFixed(1) + ' KB');
    if (meta.DurationMilliseconds != null) {
      parts.push(meta.DurationMilliseconds >= 1000
        ? (meta.DurationMilliseconds / 1000).toFixed(2) + 's'
        : meta.DurationMilliseconds + 'ms');
    }
    if (meta.Status && meta.Status !== 'Success') parts.push(meta.Status);
    if (meta.LogUser?.Name)        parts.push('User: ' + meta.LogUser.Name);
    metaEl.innerHTML = parts.map(s => `<span>${_esc(s)}</span>`).join('');
  }

  function _bindActions(p) {
    document.getElementById('alvCopyReportBtn')?.addEventListener('click', async e => {
      // Capture the button BEFORE awaiting — e.currentTarget is nulled once
      // event dispatch completes, so reading it after the await threw and the
      // catch turned every SUCCESSFUL copy into a "Copy failed" alert.
      const btn = e.currentTarget;
      try {
        await navigator.clipboard.writeText(p.report || '');
        const orig = btn.textContent;
        btn.dataset.adbgIcon = 'check';
        btn.textContent = 'Copied';
        setTimeout(() => {
          btn.dataset.adbgIcon = 'copy';
          btn.textContent = orig;
        }, 1400);
      } catch {
        alert('Copy failed. Use Download Report instead.');
      }
    });
    document.getElementById('alvDlReportBtn')?.addEventListener('click', () => {
      const fname = (p.fileName || 'apex-log') + '.report.md';
      _download(fname, p.report || '', 'text/markdown');
    });
    document.getElementById('alvDlRawBtn')?.addEventListener('click', () => {
      const fname = (p.fileName || 'apex-log') + '.log';
      _download(fname, p.raw || '', 'text/plain');
    });
  }

  function _download(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  // ── Wire search/filter/goto controls ────────────────────
  function _bindControls() {
    const view = document.getElementById('alvLogView');
    view.addEventListener('scroll', () => {
      if (view.scrollTop + view.clientHeight >= view.scrollHeight - 240) _appendChunk();
    });

    let ft = null;
    const fi = document.getElementById('alvLogFilter');
    fi.addEventListener('input', () => {
      clearTimeout(ft);
      ft = setTimeout(() => _filter(fi.value.trim()), 160);
    });

    const gt = document.getElementById('alvLogGoto');
    gt.addEventListener('keydown', e => { if (e.key === 'Enter') _goto(gt.value); });
    gt.addEventListener('change', () => _goto(gt.value));

    const sInp   = document.getElementById('alvLogSearch');
    const sCase  = document.getElementById('alvLogCase');
    const sRegex = document.getElementById('alvLogRegex');
    const sWord  = document.getElementById('alvLogWord');
    const sPrev  = document.getElementById('alvLogSearchPrev');
    const sNext  = document.getElementById('alvLogSearchNext');
    let st = null;
    const run = () => {
      clearTimeout(st);
      st = setTimeout(() => _runSearch({
        query: sInp.value,
        caseSensitive: !!sCase.checked,
        regex:         !!sRegex.checked,
        wholeWord:     !!sWord.checked,
      }), 140);
    };
    sInp.addEventListener('input', run);
    [sCase, sRegex, sWord].forEach(el => el.addEventListener('change', run));
    sInp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); _stepMatch(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { sInp.value = ''; _runSearch({ query: '' }); }
    });
    sPrev.addEventListener('click', () => _stepMatch(-1));
    sNext.addEventListener('click', () => _stepMatch(1));

    // Ctrl+F focuses search
    document.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        sInp.focus(); sInp.select();
      }
    });

    // Font-size controls (shares the same localStorage key as the popup
    // debugger so the user's preferred size is consistent across both).
    document.getElementById('alvFontDown') ?.addEventListener('click', () => _bumpFont(-1));
    document.getElementById('alvFontUp')   ?.addEventListener('click', () => _bumpFont(+1));
    document.getElementById('alvFontReset')?.addEventListener('click', () => _bumpFont(0));
  }

  // ── Log font-size (mirrors apex-debugger.js) ────────────
  const FONT_MIN = 9, FONT_MAX = 26, FONT_DEFAULT = 12, FONT_KEY = 'adbg_log_font_px';
  function _getFont() {
    const v = parseInt(localStorage.getItem(FONT_KEY), 10);
    return (v >= FONT_MIN && v <= FONT_MAX) ? v : FONT_DEFAULT;
  }
  function _applyFont(px) {
    const size = px != null ? px : _getFont();
    const view = document.getElementById('alvLogView');
    if (view) { view.style.fontSize = size + 'px'; view.style.lineHeight = (size + 6) + 'px'; }
  }
  function _bumpFont(delta) {
    const next = delta === 0
      ? FONT_DEFAULT
      : Math.max(FONT_MIN, Math.min(FONT_MAX, _getFont() + delta));
    localStorage.setItem(FONT_KEY, String(next));
    _applyFont(next);
  }

  // ── Boot ────────────────────────────────────────────────
  async function boot() {
    // Licence gate — this page opens directly in its own tab, so it carries
    // its own gate rather than trusting whoever opened it (user 2026-08-26).
    if (typeof sftkTermsGate !== 'function') {   // the licence step did not load: say so and stop, instead of a page whose every action the background refuses (audit 2026-11-28)
      document.body.insertAdjacentHTML('afterbegin', '<div role="alert" style="margin:16px;padding:14px 16px;border:1px solid #c23934;border-radius:8px;background:#fff;color:#181818;font:14px/1.5 system-ui,sans-serif"><strong>The Toolkit did not start.</strong> Its licence step (sftk-terms.js) could not be loaded, so nothing was read or changed. Reload the extension at chrome://extensions; if this stays, install it again.</div>');
      return;
    }
    if (typeof sftkTermsGate === 'function' && !(await sftkTermsGate())) return;
    // Honor the Toolkit's persisted theme (shared styles.css palette) —
    // including OLED: one toolkit-wide preference, and this page must not be
    // the lone gray-dark surface in an otherwise pure-black toolkit.
    try {
      const d = await chrome.storage.local.get(['sftk_dark', 'sftk_oled']);
      if (d?.sftk_dark) {
        document.body.classList.add('sftk-dark');
        if (d?.sftk_oled) document.body.classList.add('sftk-oled');
      }
    } catch (_) {}
    const params = new URLSearchParams(location.search);
    const key = params.get('key');
    if (!key) {
      document.getElementById('alvLogView').innerHTML =
        '<div class="adbg-detail-none">No log key in URL. Open this viewer from the Apex Debugger.</div>';
      return;
    }
    const storeKey = 'apex_log_viewer_' + key;
    let payload = null;
    try {
      const r = await chrome.storage.local.get(storeKey);
      payload = r[storeKey];
    } catch (err) {
      document.getElementById('alvLogView').innerHTML =
        `<div class="adbg-detail-none">Failed to load log: ${_esc(err.message)}</div>`;
      return;
    }
    if (!payload) {
      document.getElementById('alvLogView').innerHTML =
        '<div class="adbg-detail-none">Log not found — the entry expired or was already consumed. Reopen from the Apex Debugger.</div>';
      return;
    }
    _payload = payload;
    _renderHeader(payload);
    _bindActions(payload);
    _bindControls();
    _bindReplay();
    _renderInitial(payload.raw || '');
    _applyFont();   // restore the user's preferred log text size
    if (params.get('replay') === '1') _replayToggle();   // opened by the debugger's Replay button: Replay is on from the start

    // One-shot: delete the storage key so we don't leak data across sessions.
    try { await chrome.storage.local.remove(storeKey); } catch {}

    // Autofocus search
    setTimeout(() => document.getElementById('alvLogSearch')?.focus(), 50);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
