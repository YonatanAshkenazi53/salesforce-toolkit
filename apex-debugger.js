// ============================================================
// Automation Debugger
// Real-time monitor for Salesforce automations:
//   • Flows, Apex Triggers, Process Builder, Workflow Rules
//   • Recursion / loop detection across one transaction
//   • Trace flag management (create / extend / stop)
//   • ApexLog list with auto-poll, bulk delete, raw download
//
// Uses Tooling API: TraceFlag, DebugLevel, ApexLog
// ============================================================

// ── Pure log-grammar helpers ─────────────────────────────────
// Top-level (column 0) so test/extract.mjs can slice + unit-test them.

// Trigger name from a CODE_UNIT_STARTED log line. Live grammar:
//   …|CODE_UNIT_STARTED|[EXTERNAL]|01q…|AccountTrigger on Account trigger event AfterInsert|__sfdc_trigger/AccountTrigger
// Managed-package triggers carry the namespace as a middle path segment
// (__sfdc_trigger/ns/Name). Very old logs used "Trigger:Name on Object…".
// Returns the bare trigger name, or null for non-trigger lines.
function sftkTriggerName(line) {
  const s = String(line || '');
  let m = s.match(/__sfdc_trigger\/(?:\w+\/)?(\w+)/);
  if (m) return m[1];
  m = s.match(/\bTrigger:(\w+)/);
  if (m) return m[1];
  m = s.match(/(?:^|\|)(\w+) on \w+ trigger event \w+/);
  if (m) return m[1];
  return null;
}

// True when a log line invalidates all open nesting: Salesforce truncation
// markers (the lines between them and the next event are simply missing from
// the file) and a new top-level EXECUTION_STARTED (a second transaction in
// the same log) — stack entries opened before either point close in lines
// the log doesn't contain, so nesting derived from them is garbage.
function sftkLogNestingReset(line) {
  const s = String(line || '');
  if (s.includes('MAXIMUM DEBUG LOG SIZE REACHED')) return true;
  if (/\*+\s*Skipped\s+[\d,]+\s+bytes/i.test(s)) return true;
  return /\|EXECUTION_STARTED\s*$/.test(s);
}

// Shown-line target for a goto: every chunk up to (and including) the one
// containing lineIdx, capped at totalLines. Lets the viewer render ONE big
// slice instead of looping chunk-sized DOM appends until the target is in.
function sftkChunkShownFor(lineIdx, chunkSize, totalLines) {
  const idx   = Math.max(0, parseInt(lineIdx, 10) || 0);
  const chunk = Math.max(1, parseInt(chunkSize, 10) || 1);
  return Math.min(totalLines, Math.ceil((idx + 1) / chunk) * chunk);
}

// HTML-escape ONE log line for innerHTML insertion. Beyond the standard
// entities, '=' becomes &#61; (renders identically): the page-wide Trusted
// Types sanitizer (trusted-types-policy.js) strips inline-handler-shaped
// patterns (" onclick=…"), so log TEXT containing one would be silently
// removed — or, with an unpaired quote, swallow neighbouring markup too.
// Without '=' none of the sanitizer's strip patterns can match.
function sftkEscLogLine(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/=/g, '&#61;');
}

// ── N+1 overflow probe (honest truncation) ───────────────────
// Ask the server for ONE more row than the UI intends to show. Getting the
// extra row back is PROOF that more matches exist — no second COUNT query, no
// extra round-trip for an org that was never near the cap. It deliberately
// never reveals HOW MANY more, so callers must say "more exist" and must never
// invent a total.
// Returns { rows: the first `shown` records, more: true when an extra came back }.
function sftkOverflowRows(records, shown) {
  const all = Array.isArray(records) ? records : [];
  const n   = Number.isFinite(+shown) ? Math.max(0, Math.floor(+shown)) : 0;
  return { rows: all.slice(0, n), more: all.length > n };
}

// Footer text for a dropdown whose N+1 probe came back full. Returns '' when
// nothing was truncated, so the caller renders no footer at all — an org that
// fits under the cap sees exactly the UI it saw before.
function sftkMoreMatchesNote(more, isSuggest) {
  if (!more) return '';
  return isSuggest
    ? 'More active users exist — type part of a name or username to narrow'
    : 'More matches — keep typing to narrow';
}

// Release QA 2026-11-14: a list cut into runs of `size` (min 1). The batch
// delete's ONE re-read sent every id in a single Tooling IN (…) GET; past
// about 700 ids the URL crossed the 16 KB request-line limit, the re-read
// failed, and a purge that had deleted every log reported all of them failed.
// Tooling queries get no composite-POST backstop, so callers chunk their own.
function sftkDbgChunks(list, size) {
  const all = Array.isArray(list) ? list : [];
  const n = Math.max(1, Math.floor(+size) || 1);
  const out = [];
  for (let i = 0; i < all.length; i += n) out.push(all.slice(i, i + n));
  return out;
}

// Release QA 2026-11-14: may the cross-log search keep this body for the next
// search? Bodies are up to 20 MB each and the list holds up to 200 logs, so
// keeping every body pinned hundreds of MB in the popup until an org switch.
// A body is kept only when it is small enough AND the running total stays
// inside the budget; anything else is scanned and dropped (a later search
// downloads it again — slower, never wrong). Sizes are in string characters.
function sftkDbgCacheAdmit(usedChars, len, perLogMax, budget) {
  const u = Number(usedChars) || 0, l = Number(len);
  if (!Number.isFinite(l) || l < 0) return false;
  return l <= perLogMax && u + l <= budget;
}

// 2026-11-30: why a text is not a debug log this tool can read, with what to do — '' when it is one.
// A Salesforce log has event lines "HH:MM:SS.t (elapsed)|EVENT|…"; without one there is nothing to analyse.
function sftkDbgLocalRefusal(text, maxChars) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return 'Choose a file or paste the text of a log first.';
  if (maxChars > 0 && s.length > maxChars) return 'This text is ' + (s.length / 1048576).toFixed(1) + ' MB. A Salesforce debug log is at most 20 MB — paste one log, not several.';
  if (!/^\d\d:\d\d:\d\d\.\d+ \(\d+\)\|[A-Z_]+/m.test(s)) return 'This does not look like a Salesforce debug log: no line of the form 10:00:00.0 (1234567)|EVENT was found. Download the log from Setup, Debug Logs (or with Raw .log here) and open that file.';
  return '';
}

// Release QA 2026-11-14: is this DebugLevel one the Toolkit created? Every
// built-in and custom profile is named SFTK_… (see PROFILES / custom
// profiles). Start Trace on a user who already had a trace flag used to
// take it over and Stop / undo then DELETED it — a colleague's own level and
// expiry were lost. Only a flag on a Toolkit level may be deleted; any other
// (or one whose level could not be read — the safe answer) is put back.
function sftkDbgIsToolkitLevel(developerName) {
  return typeof developerName === 'string' && /^SFTK_/.test(developerName);
}

// Release QA 2026-11-14: a datetime as a SOQL literal (whole seconds, Z) —
// Salesforce hands back "2026-11-14T10:00:00.000+0000", which SOQL rejects.
// Returns '' for anything that is not a date.
function sftkDbgSoqlDateTime(v) {
  const t = Date.parse(String(v || '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  if (!Number.isFinite(t)) return '';
  return new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');
}

// 2026-11-15 (review of f0334a0): the values a taken-over (foreign) trace flag
// had before Start Trace re-pointed it lived only in the popup's memory. The
// popup closes on focus loss, so the next Start found the flag already on a
// Toolkit level, took it for its own, and Stop / undo DELETED the colleague's
// flag after all. The record is kept in chrome.storage.local per org + flag
// Id and read back when the flag is found on a Toolkit level.
// PURE: the storage key of one flag's record.
function sftkDbgPriorKey(orgKey, flagId) {
  return `${String(orgKey || '')}|${String(flagId || '')}`;
}
// PURE: is a stored record still worth putting back? Only a complete one
// whose own expiry is still ahead — past it the original flag captured
// nothing anyway, so there is nothing left to restore.
function sftkDbgPriorLive(rec, nowMs) {
  if (!rec || typeof rec !== 'object' || !rec.DebugLevelId || !rec.ExpirationDate) return false;
  const t = Date.parse(String(rec.ExpirationDate).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  return Number.isFinite(t) && t > nowMs;
}

const ApexDebugger = (() => {
  'use strict';

  // ── Constants ─────────────────────────────────────────────
  const TAPI         = `services/data/v62.0/tooling`;
  const POLL_MS      = 4000;    // poll interval while trace is active
  const TRACE_HOURS  = 1;       // default trace expiry (hours)
  const MAX_LOGS     = 200;     // max ApexLog records to fetch
  const VERIFY_CHUNK = 200;     // ids per delete re-read (Release QA 2026-11-14: one IN list overflowed the URL)
  // Rows the trace-flag user dropdown renders. The SOQL asks for
  // USER_DROP_SHOWN + 1 so an 11th row proves the org has more matches than
  // fit — see sftkOverflowRows / sftkMoreMatchesNote.
  const USER_DROP_SHOWN = 10;

  // ── Debug log categories ──────────────────────────────────
  // Each Salesforce debug-log category supports only a specific subset of
  // levels — used by the custom debug-level builder to constrain choices.
  const LOG_LEVELS_ALL = ['NONE','ERROR','WARN','INFO','DEBUG','FINE','FINER','FINEST'];

  // Per-level help text shown inline next to each <select> so users know what
  // they're picking without consulting Salesforce docs. Sourced from the
  // official Salesforce documentation on debug log levels (Apex Developer
  // Guide → Debug Log Levels).
  const LOG_LEVEL_HELP = {
    NONE:   'Off — this category is not captured in the log.',
    ERROR:  'Only error-level events: Apex unhandled exceptions and similar critical issues.',
    WARN:   'Warnings + errors. Catches non-fatal issues that could indicate a problem.',
    INFO:   'Basic events — DML/SOQL counts, methods entered, validation results, flow entry/exit.',
    DEBUG:  'Developer detail — System.debug() output, variable values, decision branches.',
    FINE:   'More detail — query row counts, callout payloads, governor limit accumulators.',
    FINER:  'Even more detail — variable initialisation, internal branch decisions.',
    FINEST: 'Maximum detail — every internal statement. Very large logs; use sparingly.',
  };
  const LOG_CATEGORIES = [
    { key:'ApexCode',      label:'Apex Code',       hint:'Apex execution, methods & variables',
      levels:['NONE','ERROR','WARN','INFO','DEBUG','FINE','FINER','FINEST'] },
    { key:'Database',      label:'Database',        hint:'SOQL, SOSL & DML statements',
      levels:['NONE','INFO','FINEST'] },
    { key:'Workflow',      label:'Workflow & Flow', hint:'Flows, Process Builder & workflow rules',
      levels:['NONE','ERROR','WARN','INFO','FINE','FINER','FINEST'] },
    { key:'Validation',    label:'Validation',      hint:'Validation rules',
      levels:['NONE','INFO','FINEST'] },
    { key:'Callout',       label:'Callouts',        hint:'HTTP & web-service callouts',
      levels:['NONE','ERROR','INFO','FINEST'] },
    { key:'ApexProfiling', label:'Apex Profiling',  hint:'Governor limits & cumulative profiling',
      levels:['NONE','INFO','FINE','FINEST'] },
    { key:'Visualforce',   label:'Visualforce',     hint:'Visualforce page lifecycle & view state',
      levels:['NONE','INFO','FINE','FINEST'] },
    { key:'System',        label:'System',          hint:'System-namespace method calls',
      levels:['NONE','INFO','DEBUG','FINE','FINEST'] },
  ];
  // Snap a desired level down to the nearest valid level for a category.
  function _validLevel(catKey, wanted) {
    const cat = LOG_CATEGORIES.find(c => c.key === catKey);
    if (!cat) return wanted || 'NONE';
    if (cat.levels.includes(wanted)) return wanted;
    // Walk down the global order until we hit one the category supports.
    let idx = LOG_LEVELS_ALL.indexOf(wanted);
    if (idx < 0) return cat.levels[0];
    for (; idx >= 0; idx--) {
      if (cat.levels.includes(LOG_LEVELS_ALL[idx])) return LOG_LEVELS_ALL[idx];
    }
    return 'NONE';
  }

  // ── Debug profile presets ─────────────────────────────────
  // Each preset maps to a named DebugLevel in the org. Levels chosen to be
  // valid for their category (see LOG_CATEGORIES above).
  const PROFILES = {
    flows: {
      label: 'Flows Only',
      desc:  'Flows, Process Builder & workflow rules. Skips Apex — smallest logs.',
      devName: 'SFTK_FlowsOnly',
      levels: { Workflow:'FINEST', ApexCode:'NONE', Database:'NONE',
                System:'NONE', Callout:'NONE', Validation:'INFO',
                Visualforce:'NONE', ApexProfiling:'NONE' }
    },
    apex: {
      label: 'Flows + Apex',
      desc:  'Flows AND Apex triggers/classes. Best all-rounder.',
      devName: 'SFTK_FlowsApex',
      levels: { Workflow:'FINEST', ApexCode:'FINEST', Database:'INFO',
                System:'DEBUG', Callout:'INFO', Validation:'INFO',
                Visualforce:'NONE', ApexProfiling:'NONE' }
    },
    callouts: {
      label: 'Integrations & Callouts',
      desc:  'HTTP callouts & web-service calls — for debugging integrations.',
      devName: 'SFTK_Callouts',
      levels: { Workflow:'INFO', ApexCode:'FINE', Database:'INFO',
                System:'FINE', Callout:'FINEST', Validation:'INFO',
                Visualforce:'NONE', ApexProfiling:'INFO' }
    },
    performance: {
      label: 'Performance & Limits',
      desc:  'Governor limits, slow SOQL & CPU — for hunting performance issues.',
      devName: 'SFTK_Performance',
      levels: { Workflow:'INFO', ApexCode:'FINE', Database:'FINEST',
                System:'FINE', Callout:'INFO', Validation:'NONE',
                Visualforce:'NONE', ApexProfiling:'FINEST' }
    },
    database: {
      label: 'Database & SOQL',
      desc:  'Every SOQL, SOSL & DML statement — for query / DML debugging.',
      devName: 'SFTK_Database',
      levels: { Workflow:'INFO', ApexCode:'INFO', Database:'FINEST',
                System:'INFO', Callout:'NONE', Validation:'INFO',
                Visualforce:'NONE', ApexProfiling:'FINE' }
    },
    validation: {
      label: 'Validation & Errors',
      desc:  'Validation rules & exceptions — for "why did my save fail?" issues.',
      devName: 'SFTK_Validation',
      levels: { Workflow:'INFO', ApexCode:'ERROR', Database:'INFO',
                System:'NONE', Callout:'NONE', Validation:'FINEST',
                Visualforce:'NONE', ApexProfiling:'NONE' }
    },
    vf: {
      label: 'Visualforce',
      desc:  'Visualforce page lifecycle, controllers & view state.',
      devName: 'SFTK_Visualforce',
      levels: { Workflow:'INFO', ApexCode:'FINE', Database:'INFO',
                System:'FINE', Callout:'INFO', Validation:'INFO',
                Visualforce:'FINEST', ApexProfiling:'NONE' }
    },
    full: {
      label: 'Full Debug',
      desc:  'Everything at FINEST. Large logs — use for short bursts only.',
      devName: 'SFTK_FullDebug',
      levels: { Workflow:'FINEST', ApexCode:'FINEST', Database:'FINEST',
                System:'FINEST', Callout:'FINEST', Validation:'FINEST',
                Visualforce:'FINEST', ApexProfiling:'FINEST' }
    },
    minimal: {
      label: 'Errors Only',
      desc:  'Just exceptions & errors — tiny logs, lowest overhead.',
      devName: 'SFTK_ErrorsOnly',
      levels: { Workflow:'ERROR', ApexCode:'ERROR', Database:'NONE',
                System:'NONE', Callout:'ERROR', Validation:'NONE',
                Visualforce:'NONE', ApexProfiling:'NONE' }
    },
  };

  // ── Module state ──────────────────────────────────────────
  let _orgUrl = null;
  let _sid    = null;
  let _container = null;

  let _selUser    = null;   // { Id, Name, Username } — user to trace
  let _selProfile = 'apex'; // active profile key

  let _traceFlag   = null;  // { Id, ExpirationDate } or null
  let _traceUser   = null;  // user for whom the active trace was started
  let _debugLevels = {};    // profileKey → DebugLevel Id (cached)
  let _customProfiles = []; // user-created profiles [{key,label,desc,devName,levels,custom:true}]

  // ── Profile registry helpers ──────────────────────────────
  // Built-in PROFILES + user custom profiles, looked up by the same key space.
  function _getProfile(key) {
    if (PROFILES[key]) return PROFILES[key];
    return _customProfiles.find(p => p.key === key) || null;
  }
  async function _loadCustomProfiles() {
    try {
      const d = await chrome.storage.local.get('adbg_custom_profiles');
      _customProfiles = Array.isArray(d.adbg_custom_profiles) ? d.adbg_custom_profiles : [];
    } catch (_) { _customProfiles = []; }
  }
  // 2026-11-15: the taken-over trace flag records (see sftkDbgPriorKey).
  // One small map under one key; a storage failure reads as "no record" —
  // then Start falls back to what the org itself shows.
  const TF_PRIOR_KEY = 'adbg_tf_prior';
  async function _tfPriorMap() {
    try {
      const d = await chrome.storage.local.get(TF_PRIOR_KEY);
      const m = d && d[TF_PRIOR_KEY];
      return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
    } catch (_) { return {}; }
  }
  async function _tfPriorLoad(flagId) {
    const rec = (await _tfPriorMap())[sftkDbgPriorKey(_orgKeyOf(_orgUrl), flagId)];
    return sftkDbgPriorLive(rec, Date.now())
      ? { DebugLevelId: rec.DebugLevelId, StartDate: rec.StartDate || null, ExpirationDate: rec.ExpirationDate } : null;
  }
  // rec = null removes the flag's record. Records past their own expiry are
  // dropped on every write, so the map cannot grow for good.
  async function _tfPriorSave(flagId, rec) {
    try {
      const m = await _tfPriorMap();
      const now = Date.now();
      Object.keys(m).forEach(k => { if (!sftkDbgPriorLive(m[k], now)) delete m[k]; });
      const key = sftkDbgPriorKey(_orgKeyOf(_orgUrl), flagId);
      if (rec) m[key] = { DebugLevelId: rec.DebugLevelId, StartDate: rec.StartDate || null, ExpirationDate: rec.ExpirationDate };
      else delete m[key];
      await chrome.storage.local.set({ [TF_PRIOR_KEY]: m });
      return true;
    } catch (_) { return false; }
  }

  async function _saveCustomProfiles() {
    try { await chrome.storage.local.set({ adbg_custom_profiles: _customProfiles }); } catch (_) {}
  }

  // Build <option> markup for the profile <select>: built-ins, custom levels,
  // then a "create new" sentinel.
  function _profileSelectHtml() {
    // title= shows the scenario's description as a hover tooltip per option
    // (the only help-text channel a native <select> offers) — the inline
    // description row still updates after selection.
    const opt = (k, label, tip) =>
      `<option value="${k}" ${k === _selProfile ? 'selected' : ''}${tip ? ` title="${_esc(tip)}"` : ''}>${label}</option>`;
    let html = '<optgroup label="Built-in scenarios">';
    html += Object.entries(PROFILES).map(([k, p]) => opt(k, p.label, p.desc)).join('');
    html += '</optgroup>';
    if (_customProfiles.length) {
      html += '<optgroup label="My custom levels">';
      html += _customProfiles.map(p => opt(p.key, _esc(p.label), p.desc)).join('');
      html += '</optgroup>';
    }
    html += '<optgroup label="Manage">';
    // No glyph: a native <option> cannot host the mask-image icon system, and
    // the <optgroup> label already says these entries are management, not
    // scenarios. Emoji-as-icon here was the one place it could not be fixed.
    html += '<option value="__new__" title="Build your own debug-level combination per log category">Create custom level…</option>';
    html += '</optgroup>';
    return html;
  }

  // Re-render the profile <select> in place (after load / create / edit / delete).
  function _refreshProfileSelect() {
    const sel = document.getElementById('adbgProfile');
    if (!sel) return;
    if (!_getProfile(_selProfile)) _selProfile = 'apex'; // selected one was deleted
    sel.innerHTML = _profileSelectHtml();
    sel.value = _selProfile;
    const desc = document.getElementById('adbgProfileDesc');
    const prof = _getProfile(_selProfile);
    if (desc) desc.textContent = prof ? prof.desc : '';
    _syncProfileEditBtn();
  }

  function _syncProfileEditBtn() {
    const btn = document.getElementById('adbgProfileEdit');
    if (!btn) return;
    const prof = _getProfile(_selProfile);
    const isCustom = prof && prof.custom;
    // The glyph is a data attribute, not a text node, so it survives any
    // later textContent write. title alone is not an accessible name for an
    // icon-only control — aria-label is what a screen reader announces.
    btn.dataset.adbgIcon = isCustom ? 'pencil' : 'plus';
    btn.title = isCustom ? 'Edit this custom debug level'
                         : 'Create a new custom debug level';
    btn.setAttribute('aria-label', btn.title);
  }

  // ── Custom debug-level builder modal ──────────────────────
  function _showLevelBuilder(editKey) {
    const editing = editKey ? _getProfile(editKey) : null;
    // Seed from the profile being edited, or the current selection as a template.
    const tmpl = editing || _getProfile(_selProfile) || PROFILES.apex;
    const cur  = { ...(tmpl.levels || {}) };

    document.getElementById('adbgLevelModal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'adbgLevelModal';
    overlay.className = 'adbg-modal-overlay';

    const catRows = LOG_CATEGORIES.map(c => {
      const selLvl = _validLevel(c.key, cur[c.key] || 'NONE');
      // Per-option title attribute → native browser tooltip on hover. Some
      // browsers (Chrome, Firefox) honour it for <option>; even where they
      // don't, the live description below picks up the slack.
      const opts = c.levels.map(lv =>
        `<option value="${lv}" ${lv === selLvl ? 'selected' : ''}
          title="${_esc(LOG_LEVEL_HELP[lv] || '')}">${lv}</option>`
      ).join('');
      return `<div class="adbg-lvl-row">
        <div class="adbg-lvl-info">
          <span class="adbg-lvl-name">${c.label}</span>
          <span class="adbg-lvl-hint">${c.hint}</span>
        </div>
        <div class="adbg-lvl-pick">
          <select class="adbg-lvl-sel" data-cat="${c.key}">
            ${opts}
          </select>
          <div class="adbg-lvl-help" data-help-for="${c.key}">${_esc(LOG_LEVEL_HELP[selLvl] || '')}</div>
        </div>
      </div>`;
    }).join('');

    overlay.innerHTML = `
      <div class="adbg-modal">
        <div class="adbg-modal-hdr">
          <span>${editing ? 'Edit Custom Debug Level' : 'New Custom Debug Level'}</span>
          <button class="adbg-modal-x" id="adbgLvlClose" title="Close" aria-label="Close"
            ><span class="adbg-i" data-i="x" aria-hidden="true"></span></button>
        </div>
        <div class="adbg-modal-body">
          <label class="adbg-lvl-field">
            <span>Name</span>
            <input type="text" id="adbgLvlName" maxlength="40"
                   placeholder="e.g. My Integration Debug"
                   value="${editing ? _esc(editing.label) : ''}">
          </label>
          <label class="adbg-lvl-field">
            <span>Description <em>(optional)</em></span>
            <input type="text" id="adbgLvlDesc" maxlength="120"
                   placeholder="What is this level for?"
                   value="${editing ? _esc(editing.desc || '') : ''}">
          </label>
          <div class="adbg-lvl-grid-hdr">Category levels</div>
          <div class="adbg-lvl-grid">${catRows}</div>
          <div class="adbg-lvl-tip">
            <span class="adbg-i" data-i="bulb" aria-hidden="true"></span>
            <span>Each category only allows the levels Salesforce supports for it.
            Higher levels (FINE up to FINEST) capture more detail but produce bigger
            logs — keep categories you don't need at <strong>NONE</strong>.</span>
          </div>
          <div id="adbgLvlErr" class="adbg-lvl-err" style="display:none"></div>
        </div>
        <div class="adbg-modal-ftr">
          ${editing
            ? '<button class="btn btn-danger btn-sm" id="adbgLvlDelete" data-adbg-icon="trash">Delete</button>'
            : '<span></span>'}
          <div class="adbg-modal-ftr-right">
            <button class="btn btn-secondary btn-sm" id="adbgLvlCancel">Cancel</button>
            <button class="btn btn-success btn-sm" id="adbgLvlSave">${editing ? 'Save Changes' : 'Create Level'}</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    document.getElementById('adbgLvlClose').addEventListener('click', close);
    document.getElementById('adbgLvlCancel').addEventListener('click', close);

    // Live help text — when the user changes a level dropdown, swap the help
    // line below it with the description of the newly-picked level. Lets a
    // user evaluate "what would FINEST actually do here?" without leaving the
    // form.
    overlay.querySelectorAll('.adbg-lvl-sel').forEach(sel => {
      sel.addEventListener('change', () => {
        const help = overlay.querySelector(`.adbg-lvl-help[data-help-for="${sel.dataset.cat}"]`);
        if (help) help.textContent = LOG_LEVEL_HELP[sel.value] || '';
      });
    });

    document.getElementById('adbgLvlSave').addEventListener('click', async () => {
      const errEl = document.getElementById('adbgLvlErr');
      const name  = document.getElementById('adbgLvlName').value.trim();
      const desc  = document.getElementById('adbgLvlDesc').value.trim();
      if (!name) {
        errEl.textContent = 'Please enter a name for this debug level.';
        errEl.style.display = '';
        return;
      }
      const levels = {};
      overlay.querySelectorAll('.adbg-lvl-sel').forEach(s => {
        levels[s.dataset.cat] = _validLevel(s.dataset.cat, s.value);
      });
      if (Object.values(levels).every(v => v === 'NONE')) {
        errEl.textContent = 'Set at least one category above NONE.';
        errEl.style.display = '';
        return;
      }

      if (editing) {
        editing.label  = name;
        editing.desc   = desc || 'Custom debug level.';
        editing.levels = levels;
        delete _debugLevels[editing.key]; // force re-apply on next trace
      } else {
        const stamp   = Date.now().toString(36);
        _customProfiles.push({
          key:     'custom_' + stamp,
          devName: 'SFTK_C_' + stamp,
          label:   name,
          desc:    desc || 'Custom debug level.',
          levels,
          custom:  true,
        });
        _selProfile = 'custom_' + stamp;
      }
      await _saveCustomProfiles();
      _refreshProfileSelect();
      close();
    });

    const delBtn = document.getElementById('adbgLvlDelete');
    if (delBtn) {
      delBtn.addEventListener('click', async () => {
        if (!delBtn.dataset.armed) {
          delBtn.dataset.armed = '1';
          delBtn.dataset.adbgIcon = 'warn';
          delBtn.textContent   = 'Confirm Delete';
          setTimeout(() => {
            if (delBtn.dataset.armed) {
              delete delBtn.dataset.armed;
              delBtn.dataset.adbgIcon = 'trash';
              delBtn.textContent = 'Delete';
            }
          }, 3000);
          return;
        }
        _customProfiles = _customProfiles.filter(p => p.key !== editKey);
        delete _debugLevels[editKey];
        if (_selProfile === editKey) _selProfile = 'apex';
        await _saveCustomProfiles();
        _refreshProfileSelect();
        close();
      });
    }
  }

  let _logs        = [];    // current ApexLog record list
  let _selLogId    = null;  // log whose detail is open
  let _checked     = new Set(); // log Ids selected for bulk ops
  let _bodyCache   = {};    // logId → parsed result
  let _exec        = null;  // the mounted Execution views of the log on screen (apex-log-exec.js), or null
  let _localSeq    = 0;     // local logs opened this session (a file or pasted text) — ids local-1, local-2, …
  let _newIds      = new Set(); // Ids that arrived since last render
  // D1: peak governor-limit % per already-analysed log → badges its list row.
  const _logPeak   = {};        // logId → peak limit percent (0–100)
  const _logCompare = new Set(); // D7: log Ids picked for side-by-side compare

  // Cross-log search — populated by _searchAcrossLogs. Each value is the
  // first few matching lines so we can show a snippet under the row.
  let _xSearchQuery   = '';
  let _xSearchSaid    = '';          // the last search's result sentence (_updateCount keeps it while the search is on)
  let _xListed        = new Set();   // the logs that search was asked over
  let _xSearchHits    = new Map();  // logId → [{ ln, text }]
  let _xSearchRunning = false;
  let _xSearchCancel  = false;
  let _xRawCache      = {};         // logId → raw body string (caches HTTP fetch)
  // Release QA 2026-11-14: the body cache is bounded (sftkDbgCacheAdmit) —
  // _xRawChars is what it holds now; _xScanned is what THIS search has
  // already scanned (a body too big to keep is scanned, then dropped, so the
  // cache alone can no longer say "scanned").
  const XRAW_PER_LOG_MAX = 2 * 1048576;    // characters; bigger bodies are scanned, not kept
  const XRAW_BUDGET      = 32 * 1048576;   // characters kept across all cached bodies
  let _xRawChars      = 0;
  let _xScanned       = new Set();
  // 2026-11-15 (review of f0334a0): the budget was never given back — a
  // deleted or rotated-out log kept its body and its share of XRAW_BUDGET
  // until an org switch, so after 32M characters no live log was cached any
  // more. A deleted log releases its body; a reloaded list drops the rest.
  function _xRawDrop(id) {
    if (!(id in _xRawCache)) return;
    _xRawChars = Math.max(0, _xRawChars - String(_xRawCache[id] || '').length);
    delete _xRawCache[id];
  }
  function _xRawPrune() {
    const live = new Set(_logs.map(l => l && l.Id));
    Object.keys(_xRawCache).forEach(id => { if (!live.has(id)) _xRawDrop(id); });
  }

  let _pollTimer   = null;
  let _cdTimer     = null;  // countdown timer
  let _lastPoll    = null;  // ISO timestamp of last poll
  let _pollErrMsg  = null;  // first poll failure — shown in the status line until a poll succeeds
  let _openLogSeq  = 0;     // _openLog request token — stale responses are discarded

  // ── Public API ────────────────────────────────────────────
  function init(container, orgUrl, sid) {
    _orgUrl    = orgUrl;
    _sid       = sid;
    _container = container;
    _reset();
    _renderShell();
    _wireEvents();
    // Load user custom profiles, then refresh the profile dropdown
    _loadCustomProfiles().then(() => _refreshProfileSelect());
    _loadLogs();
  }

  function updateSession(orgUrl, sid) {
    const prev = _orgUrl;
    _orgUrl = orgUrl;
    _sid    = sid;
    // Release QA 2026-11-14: an org switch from the topbar lands here, not in
    // init(). Without a reset, org A's TraceFlag id, countdown and poll kept
    // running against org B — Stop DELETEd A's id in B and the poll merged
    // B's logs into A's list. A fresh session for the SAME org keeps state.
    if (prev && orgUrl && _orgKeyOf(prev) !== _orgKeyOf(orgUrl)) _reset();
  }

  function _orgKeyOf(u) {
    if (typeof sftkOrgKey === 'function') return sftkOrgKey(u);
    return String(u || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  }

  // ── Reset ─────────────────────────────────────────────────
  function _reset() {
    _stopPolling();
    _stopCountdown();
    _selUser   = null;
    _traceFlag = null;
    _traceUser = null;
    _logs      = [];
    _selLogId  = null;
    _checked.clear();
    _bodyCache = {};
    _newIds.clear();
    _lastPoll  = null;
    _pollErrMsg = null;
    _openLogSeq++;          // discard any in-flight _openLog response
    // QA 2026-07-26: DebugLevel record Ids are ORG-SPECIFIC. Without this,
    // an org switch reused the previous org's cached Id and every Start
    // Trace failed with a cross-reference error until full popup reload.
    _debugLevels = {};
    // QA 2026-07-27: cross-log search state is per-org too — hits, query and
    // the raw-body cache are all keyed by the previous org's log Ids, so an
    // org/profile switch leaked its search marks and cached bodies. A search
    // still running is told to stop; its workers clear _xSearchRunning.
    _xSearchQuery = '';
    _xSearchHits  = new Map();
    _xRawCache    = {};
    _xRawChars    = 0;
    _xScanned     = new Set();
    if (_xSearchRunning) _xSearchCancel = true;
  }

  // ── C5b: cross-links into sibling Toolkit tabs ────────────
  // A log already names the exact user/flow the next investigative step
  // needs (who can run this flow? what re-triggers it? what can this user
  // see?), so analysis rows and the detail header offer one-click jumps.
  // HOME_FEATURES actions (popup.js) both navigate AND kick off the target
  // tab's first data load; bare navigateToTab is the fallback. typeof-guarded
  // so the module stays inert if it ever loads outside the popup shell.
  function _jumpToTab(tabId, prefill) {
    try {
      const feat = (typeof HOME_FEATURES !== 'undefined')
        ? HOME_FEATURES.find(f => f.id === tabId) : null;
      if (feat) feat.action();
      else if (typeof navigateToTab === 'function') navigateToTab(tabId);
      else return;
      if (prefill) _xlinkPrefill(tabId, prefill);
    } catch (e) { /* a broken convenience link must never break the tab */ }
  }

  // Best-effort prefill of the target tab's own search/picker inputs — all
  // existing sibling-module DOM, no cross-module state. Every target render
  // reads its input live, so setting the value even BEFORE the tab's async
  // data arrives still filters its first paint. Silently a no-op if the
  // input isn't there (markup changed / module missing).
  function _xlinkPrefill(tabId, q) {
    const fill = el => {
      if (!el) return;
      el.value = q;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    if (tabId === 'flow-access') {
      fill(document.getElementById('fpFlowSearch'));           // flow-permissions.js
    } else if (tabId === 'flows') {
      fill(document.getElementById('searchInput'));            // popup.js flow list
    } else if (tabId === 'copy-perms') {
      // Source-user picker (user-copy.js). Don't clobber an already-picked
      // source user — when one is chosen the input is hidden behind a chip.
      const inp = document.getElementById('ucSourceInput');
      if (inp && inp.style.display !== 'none') {
        fill(inp);
        inp.focus();   // focus opens the filtered dropdown for one-click pick
      }
    }
    // 'dependencies' has no handoff state (same as Field Cleaner's C5a) —
    // plain navigation only.
  }

  // Small link-styled "open in X" button (same visual as Field Cleaner's
  // C5a links). Clicks are handled by ONE delegated listener wired in
  // _wireEvents(), so links keep working across every innerHTML re-render.
  // The style= blob that used to be stamped onto every one of these (up to
  // ~20 per rendered log) now lives in .adbg-xlink; the hard-coded #0176d3
  // came with it, which is why these links never followed dark mode.
  function _xlink(tabId, label, title, prefill) {
    return `<button type="button" class="adbg-xlink" data-xtab="${_esc(tabId)}"` +
           (prefill ? ` data-xq="${_esc(prefill)}"` : '') +
           ` title="${_esc(title || '')}"><span class="adbg-i" data-i="link-out" aria-hidden="true"></span>${_esc(label)}</button>`;
  }

  // ── Shell HTML ────────────────────────────────────────────
  function _renderShell() {
    _container.innerHTML = `
      <div class="adbg-wrap">

        <!-- ── Toolbar ─────────────────────────────────── -->
        <div class="adbg-toolbar">
          <div class="adbg-toolbar-row">

            <!-- User picker -->
            <div class="adbg-cell adbg-user-cell">
              <span class="adbg-lbl">User</span>
              <div class="adbg-user-wrap" id="adbgUserWrap">
                <div class="adbg-user-inp-row">
                  <input id="adbgUserInput" class="adbg-user-input"
                         placeholder="Search active user…" autocomplete="off">
                  <button id="adbgUserClear" class="adbg-clear-x" title="Clear"
                          aria-label="Clear the user search" style="display:none"
                    ><span class="adbg-i" data-i="x" aria-hidden="true"></span></button>
                </div>
                <div id="adbgUserDrop" class="adbg-user-drop" style="display:none"></div>
              </div>
            </div>

            <!-- Profile picker -->
            <div class="adbg-cell">
              <span class="adbg-lbl">Profile</span>
              <div class="adbg-profile-row">
                <select id="adbgProfile" class="adbg-profile-sel">
                  ${_profileSelectHtml()}
                </select>
                <button id="adbgProfileEdit" class="adbg-profile-edit" data-adbg-icon="plus"
                        title="Create or edit a custom debug level"
                        aria-label="Create or edit a custom debug level"></button>
              </div>
            </div>

            <!-- Trace controls -->
            <div class="adbg-cell adbg-trace-cell">
              <button id="adbgStartBtn" class="btn btn-success btn-sm" data-adbg-icon="play" disabled>Start Trace</button>
              <button id="adbgStopBtn"  class="btn btn-danger  btn-sm" data-adbg-icon="stop" style="display:none">Stop</button>
            </div>

            <!-- Live status -->
            <div class="adbg-cell adbg-status-cell" id="adbgStatusCell"></div>

          </div>
          <div class="adbg-profile-desc" id="adbgProfileDesc">${(_getProfile(_selProfile) || {}).desc || ''}</div>
        </div>

        <!-- ── Log list bar — the SLDS page-header shape: icon + title +
             record count on the left, actions right-aligned. Only the two
             buttons that actually destroy data are red; Search and Refresh
             were red-adjacent noise in a row where 4 of 6 shouted. -->
        <div class="adbg-log-bar">
          <label class="adbg-sel-all-lbl" title="Select all">
            <input type="checkbox" id="adbgSelAll" aria-label="Select all logs">
          </label>
          <span class="adbg-bar-title">
            <span class="adbg-i" data-i="doc" aria-hidden="true"></span>Debug Logs
          </span>
          <span class="adbg-log-count" id="adbgLogCount"></span>
          <span class="adbg-live-dot" id="adbgLiveDot" title="Live — polling for new logs" style="display:none"></span>
          <span class="adbg-bar-spacer"></span>
          <div class="adbg-xsearch-wrap" title="Search across every log body — marks logs that contain the keyword">
            <input type="text" id="adbgXSearch" class="adbg-xsearch-input"
              placeholder="Search across all logs…" autocomplete="off"
              aria-label="Search across all logs">
            <button id="adbgXSearchClear" class="adbg-xsearch-clear" title="Clear search"
                    aria-label="Clear the cross-log search" style="display:none"
              ><span class="adbg-i" data-i="x" aria-hidden="true"></span></button>
          </div>
          <button id="adbgXSearchBtn" class="btn btn-secondary btn-sm" data-adbg-icon="search"
            title="Search every log body for this keyword">Search</button>
          <button id="adbgRefreshBtn" class="btn btn-secondary btn-sm adbg-btn-icon" data-adbg-icon="refresh"
            title="Refresh log list" aria-label="Refresh log list"></button>
          <button id="adbgLocalBtn" class="btn btn-secondary btn-sm" data-adbg-icon="doc"
            title="Analyse a debug log you already have — a .log file, or text you paste. It is read on this computer; the org is not asked for anything.">Open a log…</button>
          <button id="adbgCompareBtn" class="btn btn-secondary btn-sm" data-adbg-icon="compare" style="display:none"
            title="Compare the two checked logs side by side — before vs after your fix">Compare 2</button>
          <span class="adbg-bar-sep" aria-hidden="true"></span>
          <button id="adbgDelSelBtn"  class="btn btn-danger btn-sm" data-adbg-icon="trash" disabled>Delete Selected</button>
          <button id="adbgPurgeOldBtn" class="btn btn-secondary btn-sm" data-adbg-icon="clock"
            title="Delete logs older than 24 hours">Purge &gt;24h</button>
          <button id="adbgDelAllBtn"  class="btn btn-danger btn-sm" data-adbg-icon="trash">Delete All</button>
        </div>

        <!-- ── Split: list | detail ───────────────── -->
        <div class="adbg-split">
          <div class="adbg-log-list" id="adbgLogList">
            <div class="adbg-list-ph">${sftkCat('Loading logs…')}</div>
          </div>
          <div class="adbg-detail" id="adbgDetail">
            <div class="adbg-detail-empty">
              <div class="adbg-detail-icon adbg-i" data-i="search" aria-hidden="true"></div>
              <div>Select a log to inspect automations</div>
              <div class="adbg-detail-hint">Flows, Apex Triggers, Process Builder, and<br>recursion loops are all detected automatically.</div>
            </div>
          </div>
        </div>

      </div>`;
  }

  // ── Wire events ───────────────────────────────────────────
  function _wireEvents() {
    // ── User search ──
    const inp   = () => document.getElementById('adbgUserInput');
    const drop  = () => document.getElementById('adbgUserDrop');
    const clearX = () => document.getElementById('adbgUserClear');

    let _searchT = null;
    document.getElementById('adbgUserInput').addEventListener('input', () => {
      const q = inp().value.trim();
      clearX().style.display = q ? '' : 'none';
      clearTimeout(_searchT);
      if (q.length < 2) { drop().style.display = 'none'; return; }
      _searchT = setTimeout(() => _searchUsers(q), 280);
    });
    document.getElementById('adbgUserInput').addEventListener('focus', () => {
      const q = inp().value.trim();
      if (q.length >= 2) { drop().style.display = ''; return; }
      // Empty box → suggest straight away instead of demanding 2 characters.
      if (!q) _searchUsers('');
    });
    document.addEventListener('click', e => {
      if (!document.getElementById('adbgUserWrap')?.contains(e.target))
        drop().style.display = 'none';
    });
    document.getElementById('adbgUserClear').addEventListener('click', () => {
      _selUser = null;
      inp().value = '';
      clearX().style.display = 'none';
      drop().style.display   = 'none';
      document.getElementById('adbgStartBtn').disabled = true;
      _loadLogs(); // reload without user filter
    });

    // ── Profile ──
    document.getElementById('adbgProfile').addEventListener('change', e => {
      if (e.target.value === '__new__') {
        // "Create custom level…" sentinel — open the builder, revert select
        e.target.value = _selProfile;
        _showLevelBuilder(null);
        return;
      }
      _selProfile = e.target.value;
      const prof = _getProfile(_selProfile);
      document.getElementById('adbgProfileDesc').textContent = prof ? prof.desc : '';
      _syncProfileEditBtn();
    });

    // ── Custom level builder (✏️ button) ──
    document.getElementById('adbgProfileEdit').addEventListener('click', () => {
      const prof = _getProfile(_selProfile);
      // Edit the current profile if it's custom; otherwise start a new one
      _showLevelBuilder(prof && prof.custom ? _selProfile : null);
    });

    // ── Trace ──
    document.getElementById('adbgStartBtn').addEventListener('click', _startTrace);
    document.getElementById('adbgStopBtn').addEventListener('click',  _stopTrace);

    // ── Log bar ──
    document.getElementById('adbgRefreshBtn').addEventListener('click', _loadLogs);
    document.getElementById('adbgLocalBtn')?.addEventListener('click', _openLocalDialog);
    document.getElementById('adbgSelAll').addEventListener('change', e => {
      _checked.clear();
      if (e.target.checked) _logs.forEach(l => _checked.add(l.Id));
      _renderLogList();
      _updateDelBtn();
    });
    document.getElementById('adbgDelSelBtn').addEventListener('click', _deleteSelected);
    document.getElementById('adbgDelAllBtn').addEventListener('click', _deleteAll);
    document.getElementById('adbgPurgeOldBtn').addEventListener('click', _purgeOld);   // D8
    document.getElementById('adbgCompareBtn').addEventListener('click', _compareLogs); // D7

    // ── Cross-log search ──
    const xInp = document.getElementById('adbgXSearch');
    const xBtn = document.getElementById('adbgXSearchBtn');
    const xClr = document.getElementById('adbgXSearchClear');
    xInp?.addEventListener('input', () => {
      xClr.style.display = xInp.value ? '' : 'none';
    });
    xInp?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); _searchAcrossLogs(xInp.value.trim()); }
      else if (e.key === 'Escape') { _clearXSearch(); }
    });
    xBtn?.addEventListener('click', () => _searchAcrossLogs(xInp.value.trim()));
    xClr?.addEventListener('click', _clearXSearch);

    // ── C5b: cross-links (↗ Deps / Access / Flows / Permissions) ──
    // One delegated listener on the persistent container so links keep
    // working across every detail/list re-render. dataset-guarded: an
    // org-switch re-init calls _wireEvents() again on the same container.
    if (!_container.dataset.adbgXlinkWired) {
      _container.addEventListener('click', e => {
        const link = e.target.closest?.('.adbg-xlink');
        if (link?.dataset.xtab) {
          e.stopPropagation();   // some links live inside clickable rows
          _jumpToTab(link.dataset.xtab, link.dataset.xq || '');
        }
      });
      _container.dataset.adbgXlinkWired = '1';
    }
  }

  // ── User search dropdown ──────────────────────────────────
  // q = '' → the default suggestion list (recently-active users first), shown
  // the moment the box is clicked (user 2026-07-22: "when i click on the box
  // i want the search box to already suggest users"). Typing filters it.
  async function _searchUsers(q) {
    const d = document.getElementById('adbgUserDrop');
    const isSuggest = !q;
    d.innerHTML = '<div class="adbg-drop-msg">' + sftkCatSm(isSuggest ? 'Loading users…' : 'Searching users…') + '</div>';
    d.style.display = '';
    const res = await _bg({
      type: 'SF_QUERY', tooling: false,
      query: (() => {
        // Backslashes FIRST, then quotes — quote-only escaping is defeated by
        // a term ending in '\' (audit S2).
        const safe = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        // N+1: ask for one MORE row than we render. The extra row is the only
        // evidence we need that this org has more matches than the dropdown
        // shows — cheaper than a COUNT() and it keeps small orgs at exactly
        // one query, same as before.
        const lim = USER_DROP_SHOWN + 1;
        if (isSuggest) {
          // No term yet — the most useful default is who has been active
          // lately (that is whose debug logs you are about to collect).
          return `SELECT Id,Name,Username FROM User WHERE IsActive=true ` +
                 `ORDER BY LastLoginDate DESC NULLS LAST LIMIT ${lim}`;
        }
        return `SELECT Id,Name,Username FROM User WHERE IsActive=true AND ` +
               `(Name LIKE '%${safe(q)}%' OR Username LIKE '%${safe(q.toLowerCase())}%') ` +
               `ORDER BY Name LIMIT ${lim}`;
      })()
    });
    if (res.error || !res.records?.length) {
      if (res.error) {
        const fe = sftkFriendlyError(res.error);
        d.innerHTML = `<div class="adbg-drop-msg" title="${_esc(fe.raw)}"><span class="adbg-i" data-i="warn" aria-hidden="true"></span>${_esc(fe.message)}${fe.hint ? `<br><small>${_esc(fe.hint)}</small>` : ''}</div>`;
      } else {
        d.innerHTML = '<div class="adbg-drop-msg">' + (isSuggest ? 'No active users in this org' : 'No active user matches that search') + '</div>';
      }
      return;
    }
    // Render the first USER_DROP_SHOWN; the (n+1)th row is never rendered as a
    // pickable option — it only tells us to print the "more exist" footer, so
    // the list never passes itself off as the complete set of matches.
    const { rows, more } = sftkOverflowRows(res.records, USER_DROP_SHOWN);
    const moreNote = sftkMoreMatchesNote(more, isSuggest);
    d.innerHTML = rows.map(u =>
      `<div class="adbg-uopt" data-id="${u.Id}" data-name="${_esc(u.Name)}" data-uname="${_esc(u.Username)}">
         <div class="adbg-uopt-name">${_esc(u.Name)}</div>
         <div class="adbg-uopt-uname">${_esc(u.Username)}</div>
       </div>`
    ).join('')
      // Footer is a .adbg-drop-msg, NOT a .adbg-uopt — the click wiring below
      // only binds .adbg-uopt, so it is non-selectable by construction.
      + (moreNote ? `<div class="adbg-drop-msg adbg-drop-more">${_esc(moreNote)}</div>` : '');
    d.querySelectorAll('.adbg-uopt').forEach(el => {
      el.addEventListener('click', () => {
        _selUser = { Id: el.dataset.id, Name: el.dataset.name, Username: el.dataset.uname };
        document.getElementById('adbgUserInput').value  = _selUser.Name;
        document.getElementById('adbgUserClear').style.display = '';
        d.style.display = 'none';
        document.getElementById('adbgStartBtn').disabled = false;
        _loadLogs();
      });
    });
  }

  // ── Trace management ──────────────────────────────────────
  async function _ensureDebugLevel(journal) {
    if (_debugLevels[_selProfile]) return _debugLevels[_selProfile];

    const prof = _getProfile(_selProfile);
    if (!prof) throw new Error('Unknown debug profile: ' + _selProfile);
    const devName = prof.devName;
    const lvls    = prof.levels;

    // Category values — snapped to levels Salesforce accepts for each category.
    const catBody = {
      Workflow:      _validLevel('Workflow',      lvls.Workflow)      || 'NONE',
      ApexCode:      _validLevel('ApexCode',      lvls.ApexCode)      || 'NONE',
      Database:      _validLevel('Database',      lvls.Database)      || 'NONE',
      System:        _validLevel('System',        lvls.System)        || 'NONE',
      Callout:       _validLevel('Callout',       lvls.Callout)       || 'NONE',
      Validation:    _validLevel('Validation',    lvls.Validation)    || 'NONE',
      Visualforce:   _validLevel('Visualforce',   lvls.Visualforce)   || 'NONE',
      ApexProfiling: _validLevel('ApexProfiling', lvls.ApexProfiling) || 'NONE',
      Wave: 'NONE', Nba: 'NONE'
    };

    // Check if a DebugLevel with this DeveloperName already exists.
    const qRes = await _bg({
      type: 'SF_QUERY', tooling: true,
      query: `SELECT Id FROM DebugLevel WHERE DeveloperName='${devName}' LIMIT 1`
    });
    if (!qRes.error && qRes.records?.length) {
      const id = qRes.records[0].Id;
      // Custom levels can be edited — re-apply current levels so edits take effect.
      if (prof.custom) {
        // The write discipline (sftk-write.js): the PATCH is the write, a
        // re-read of the level is the verify. Best-effort (as before): a
        // failure here does not block the trace, but it is no longer silent.
        // not-destructive: starting / extending / stopping a debug trace (TraceFlag, DebugLevel) is temporary, expires on its own and is undone by the same button — no confirmation, by design
        // History (sftk-history.js): a step of _startTrace's journal — its
        // undo (below _startTrace) covers the whole "Start Trace" action;
        // the DebugLevel itself is reusable config, left as configured.
        let lvNotRead = false;   // the update was accepted and only the re-read failed: said as that, not as a refusal
        const lvWr = await sftkWriteVerified({
          describe: 'DebugLevel',
          journal,
          write: () => _bg({
            type: 'SF_PATCH',
            path: `${TAPI}/sobjects/DebugLevel/${id}`,
            body: catBody
          }),
          verify: async () => {
            const chk = await _bg({ type: 'SF_TOOLING_GET', tooling: true, _suppressError: true,
              sobject: 'DebugLevel', id });
            if (!chk || chk.error) { lvNotRead = true; return { ok: false, text: null }; }
            return { ok: Object.keys(catBody).every(k => chk[k] === catBody[k]), text: null };   // every category, not Apex Code alone
          },
        });
        // 2026-12-20: the answer was dropped, so a refused update started the trace on the levels the org still
        // had, under a healthy countdown. The levels were chosen on purpose: no update, no trace.
        if (lvWr && lvWr.accepted && lvNotRead) {
          throw new Error('Salesforce accepted the debug levels you chose, but the org could not be read again to confirm them, so the trace was not started. Press Start Trace again. If it happens twice, open Setup, Debug Levels and check the level there.');
        }
        if (!lvWr || !lvWr.ok) {
          throw new Error(`the debug levels you chose could not be saved in the org${lvWr && lvWr.raw && lvWr.raw.error ? ` (${lvWr.raw.error})` : ''}, so the trace was not started: it would have run on the old levels. Check in Setup, Debug Logs that your user may edit debug levels (if not, ask an administrator), then press Start Trace again`);
        }
      }
      _debugLevels[_selProfile] = id;
      return id;
    }

    // Create it.
    // The write discipline (sftk-write.js): the create is the write, the
    // same existence query used above is the verify.
    // not-destructive: starting / extending / stopping a debug trace (TraceFlag, DebugLevel) is temporary, expires on its own and is undone by the same button — no confirmation, by design
    // History (sftk-history.js): a step of _startTrace's journal (see the
    // undo built there) — the DebugLevel itself is reusable config, left as
    // configured.
    const wr = await sftkWriteVerified({
      describe: 'DebugLevel',
      journal,
      write: () => _bg({
        type: 'SF_REST_POST',
        path: `${TAPI}/sobjects/DebugLevel`,
        body: {
          MasterLabel:   `SF Toolkit — ${(prof.label || 'Custom').replace(/[^\w\s-]/g, '').trim() || 'Custom'}`,
          DeveloperName: devName,
          ...catBody
        }
      }),
      verify: async () => {
        const q = await _bg({ type: 'SF_QUERY', tooling: true, _suppressError: true,
          query: `SELECT Id FROM DebugLevel WHERE DeveloperName='${devName}' LIMIT 1` });
        if (!q || q.error || !q.records?.length) return { ok: false, text: null };
        return { ok: true, detail: q.records[0].Id, text: null };
      },
    });
    if (!wr.accepted) throw new Error('Could not create DebugLevel: ' + ((wr.raw && wr.raw.error) || 'refused'));
    if (!wr.ok) throw new Error('DebugLevel was created but could not be confirmed on re-read — try again.');
    _debugLevels[_selProfile] = wr.detail || (wr.raw && (wr.raw.id || wr.raw.Id));
    return _debugLevels[_selProfile];
  }

  // PURE. Two timestamps name the same second? (Salesforce returns
  // "+0000" with whole seconds; we send an ISO string with milliseconds.)
  function sftkDbgSameInstant(a, b) {
    const ta = Date.parse(String(a || '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    const tb = b instanceof Date ? b.getTime() : Date.parse(String(b || '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false;
    return Math.abs(ta - tb) < 1000;
  }
  if (typeof globalThis !== 'undefined') globalThis.sftkDbgSameInstant = sftkDbgSameInstant;

  async function _startTrace() {
    if (!_selUser) return;
    const traceFor = _selUser.Name || _selUser.Username || _selUser.Id;   // read now: the pick can be gone by the end
    const startBtn = document.getElementById('adbgStartBtn');
    const stopBtn  = document.getElementById('adbgStopBtn');
    startBtn.disabled = true;
    startBtn.textContent = 'Starting…';
    // Up to 4 sequential API calls follow — show a busy cat in the status cell
    // instead of leaving only the button text as feedback.
    const statusCell = document.getElementById('adbgStatusCell');
    if (statusCell) statusCell.innerHTML = sftkCatSm('Starting trace…');

    // History (sftk-history.js): one journal for this whole Start Trace
    // click (DebugLevel setup + the TraceFlag write are both steps of it —
    // see the `journal,` passed into each above/below). The undo (in the
    // finally below) deletes the TraceFlag; the DebugLevel is left as
    // configured, since it is reusable, inert config, not itself a trace.
    const journal = sftkHistoryBegin({ tool: 'Apex Debugger', title: `Trace for ${_selUser.Name || _selUser.Username || _selUser.Id}`, orgUrl: _orgUrl });
    let confirmedThisCall = false;
    try {
      const debugLevelId = await _ensureDebugLevel(journal);
      const now = new Date();
      const exp = new Date(now.getTime() + TRACE_HOURS * 3600_000);

      // Check for existing TraceFlag on this user
      const existing = await _bg({
        type: 'SF_QUERY', tooling: true,
        query: `SELECT Id,DebugLevelId,StartDate,ExpirationDate FROM TraceFlag ` +
               `WHERE TracedEntityId='${_selUser.Id}' AND LogType='USER_DEBUG' LIMIT 1`
      });

      if (!existing.error && existing.records?.length) {
        // Release QA 2026-11-14: the flag may be someone else's (an admin's
        // trace on an integration user, with its own level and up to 24h).
        // Keep its values BEFORE the PATCH so Stop and the History undo put
        // it back instead of deleting it. Only a flag on a Toolkit level
        // (SFTK_…) is ours to delete; a level that cannot be read counts as
        // foreign — restoring is the safe direction.
        const ex = existing.records[0];
        // 2026-11-15 (second review): a level whose name could NOT be read
        // (the query errored, no row) is only GUESSED foreign. When a record
        // of this flag is already stored — an earlier Start took it over, so
        // the flag now carries a Toolkit level and Toolkit dates — that guess
        // overwrote the colleague's stored values with the Toolkit's own, and
        // Stop "put back" the Toolkit level. The stored record wins unless
        // the level name was really read and is not a Toolkit level.
        const stored = await _tfPriorLoad(ex.Id);
        let prior = null;
        if (ex.DebugLevelId && ex.DebugLevelId !== debugLevelId) {
          const lv = await _bg({ type: 'SF_QUERY', tooling: true, _suppressError: true,
            query: `SELECT DeveloperName FROM DebugLevel WHERE Id = '${ex.DebugLevelId}'` });
          const row = lv && !lv.error && lv.records && lv.records[0];
          const dn = row && row.DeveloperName;
          if (!sftkDbgIsToolkitLevel(dn)) {
            if (dn || !stored) prior = { DebugLevelId: ex.DebugLevelId, StartDate: ex.StartDate || null, ExpirationDate: ex.ExpirationDate };
            // A flag that had already expired is not put back (2026-12-20): Stop would write an expiry in the
            // past, the org refuses it, and every Stop after that failed the same way while the trace ran on.
            // With no prior, Stop deletes the flag, which is what an expired flag amounts to.
            if (prior && !sftkDbgPriorLive(prior, Date.now())) prior = null;
          }
        }
        // 2026-11-15: keep the foreign values where a closed popup cannot
        // lose them — written BEFORE the PATCH, so a popup that closes right
        // after it still knows. A flag found on a Toolkit level may be one an
        // earlier Start (another popup lifetime) took over: its record is
        // read back, so Stop and the undo still put it back.
        if (prior) await _tfPriorSave(ex.Id, prior);
        else prior = stored;
        // Extend existing flag. QA 2026-07-26: the result MUST be checked —
        // an ignored PATCH failure (expired session, bad DebugLevelId) used
        // to fake a live 60-minute countdown while the org captured nothing.
        // The write discipline (sftk-write.js): the PATCH is the write, a
        // re-read of the flag's own ExpirationDate is the verify.
        // not-destructive: starting / extending / stopping a debug trace (TraceFlag, DebugLevel) is temporary, expires on its own and is undone by the same button — no confirmation, by design
        const pWr = await sftkWriteVerified({
          describe: 'TraceFlag',
          journal,
          write: () => _bg({
            type: 'SF_PATCH',
            path: `${TAPI}/sobjects/TraceFlag/${existing.records[0].Id}`,
            body: { DebugLevelId: debugLevelId,
                    StartDate: now.toISOString(),
                    ExpirationDate: exp.toISOString() }
          }),
          verify: async () => {
            const chk = await _bg({ type: 'SF_QUERY', tooling: true, _suppressError: true,
              query: `SELECT ExpirationDate FROM TraceFlag WHERE Id = '${existing.records[0].Id}'` });
            if (!chk || chk.error || !chk.records?.length) return { ok: false, text: null };
            // QA 2026-10-09 (live): the org answers "2026-10-09T18:07:06.000+0000" for a
            // value sent as "…06.123Z" — a string compare called every EXTENDED trace
            // unverified ("accepted, but the org still shows the old expiration").
            // Compare the instants, to the second.
            return { ok: sftkDbgSameInstant(chk.records[0].ExpirationDate, exp), text: null };
          },
        });
        if (!pWr.accepted) throw new Error((pWr.raw && pWr.raw.error) || 'refused');
        if (!pWr.ok) throw new Error('the trace extension was accepted, but the org still shows the old expiration on re-read — treat this as UNVERIFIED.');
        _traceFlag = { Id: existing.records[0].Id, ExpirationDate: exp.toISOString(), prior };
        confirmedThisCall = true;
      } else {
        // Create new. The write discipline (sftk-write.js): the create is
        // the write, a re-read of the new flag by Id is the verify.
        // not-destructive: starting / extending / stopping a debug trace (TraceFlag, DebugLevel) is temporary, expires on its own and is undone by the same button — no confirmation, by design
        const cWr = await sftkWriteVerified({
          describe: 'TraceFlag',
          journal,
          write: () => _bg({
            type: 'SF_REST_POST',
            path: `${TAPI}/sobjects/TraceFlag`,
            body: {
              TracedEntityId: _selUser.Id,
              LogType:        'USER_DEBUG',
              DebugLevelId:   debugLevelId,
              StartDate:      now.toISOString(),
              ExpirationDate: exp.toISOString()
            }
          }),
          verify: async cRes => {
            const newId = cRes && (cRes.id || cRes.Id);
            if (!newId) return { ok: false, text: null };
            const chk = await _bg({ type: 'SF_QUERY', tooling: true, _suppressError: true,
              query: `SELECT Id FROM TraceFlag WHERE Id = '${newId}'` });
            return { ok: !!(chk && !chk.error && chk.records?.length), detail: newId, text: null };
          },
        });
        if (!cWr.accepted) throw new Error((cWr.raw && cWr.raw.error) || 'refused');
        if (!cWr.ok) throw new Error('the trace was accepted, but the new TraceFlag could not be confirmed on re-read — treat this as UNVERIFIED.');
        _traceFlag = { Id: cWr.detail, ExpirationDate: exp.toISOString() };
        confirmedThisCall = true;
      }

      _traceUser = _selUser;
      startBtn.style.display = 'none';
      stopBtn.style.display  = '';
      _renderStatus();
      _startCountdown();
      _startPolling();

    } catch (err) {
      const fe = sftkFriendlyError(err.message || String(err));
      _renderStatus('Error: ' + fe.message + (fe.hint ? ' — ' + fe.hint : ''), 'error');
      const cell = document.getElementById('adbgStatusCell');
      if (cell) cell.title = fe.raw;   // raw error kept for copy/paste
      startBtn.disabled    = false;
      startBtn.textContent = 'Start Trace';
    } finally {
      // Undo: stop the trace this call confirmed started/extended — the
      // DebugLevel config it may also have written is left in place (it is
      // reusable, inert config; not itself a running trace).
      // Release QA 2026-11-14: a flag that was already there and is not the
      // Toolkit's is PUT BACK (its own level, start and expiry), never deleted.
      const tfPrior = confirmedThisCall && _traceFlag && _traceFlag.prior;
      const priorLit = tfPrior ? sftkDbgSoqlDateTime(tfPrior.ExpirationDate) : '';
      await sftkHistoryEnd(journal, {
        undo: (tfPrior && priorLit) ? { steps: [{
          describe: `Put back the trace flag that was already set for ${traceFor}`,
          // verified-by: sftkHistoryUndo runs this step through sftkWriteVerified with the re-read below
          msg: { type: 'SF_PATCH', path: `${TAPI}/sobjects/TraceFlag/${_traceFlag.Id}`,
                 body: { DebugLevelId: tfPrior.DebugLevelId, StartDate: tfPrior.StartDate, ExpirationDate: tfPrior.ExpirationDate } },
          verify: { query: `SELECT Id FROM TraceFlag WHERE Id = '${_traceFlag.Id}' AND DebugLevelId = '${tfPrior.DebugLevelId}' AND ExpirationDate = ${priorLit}`, tooling: true, count: 1,
            text: { ok: 'trace flag put back to its own level and expiry — verified by re-reading the org',
                    bad: 'accepted by Salesforce, but the org does not show the original level and expiry' } },
        }] } : tfPrior ? { none: 'the trace flag that was already set could not be read back exactly, so it cannot be put back automatically' }
        : (confirmedThisCall && _traceFlag && _traceFlag.Id) ? { steps: [{
          describe: `Stop the trace for ${traceFor}`,
          // verified-by: sftkHistoryUndo runs this step through sftkWriteVerified with the re-read below
          msg: { type: 'SF_TOOLING_DELETE', sobject: 'TraceFlag', id: _traceFlag.Id },
          verify: { query: `SELECT Id FROM TraceFlag WHERE Id = '${_traceFlag.Id}'`, tooling: true, count: 0,
            text: { ok: 'trace stopped — verified by re-reading the org',
                    bad: 'accepted by Salesforce, but the org still shows this TraceFlag' } },
        }] } : { none: 'nothing was confirmed started, so there is nothing to undo' },
      });
    }
  }

  async function _stopTrace() {
    _stopPolling();
    _stopCountdown();
    let note = null;   // the status line after a stop that ended a different way
    if (_traceFlag?.Id) {
      // Release QA 2026-11-14: work on a local handle — an org switch during
      // the request resets _traceFlag under us.
      const tf = _traceFlag;
      // 2026-11-15: what the re-read after a REFUSED write showed — true (the
      // row is there), false (no row), null (the read did not answer). The
      // failure sentence below is built from this, not from dWr.verified:
      // a refused write never reaches verify, so "verified" was false even
      // when the org had just been read and showed the flag.
      let seen = null;
      // Visual state while the TraceFlag delete is in flight.
      const stopping = document.getElementById('adbgStopBtn');
      if (stopping) { stopping.disabled = true; stopping.textContent = 'Stopping…'; }
      // QA 2026-07-26: _bg never rejects — errors come back as {error}. A
      // swallowed delete failure left the TraceFlag ACTIVE in the org (still
      // generating FINEST logs) while the UI claimed the trace was stopped,
      // and nulling _traceFlag threw away the only handle for a retry.
      // The write discipline (sftk-write.js): the DELETE is the write, a
      // Tooling re-query of the flag id is the verify — gone = ok.
      // Release QA 2026-11-14: a flag Start Trace took over from someone else
      // (tf.prior) is PUT BACK with a PATCH of its own level / start / expiry,
      // not deleted. And a refused write is no longer the verdict by itself:
      // a flag deleted elsewhere (Setup, Developer Console, another window)
      // answers the DELETE with NOT_FOUND, which used to read as "STILL
      // ACTIVE" forever. The org is re-read; only a re-read that answers
      // and shows NO row turns the refusal into "already gone".
      // not-destructive: starting / extending / stopping a debug trace (TraceFlag, DebugLevel) is temporary, expires on its own and is undone by the same button — no confirmation, by design
      // History (sftk-history.js): one journal for this Stop click. Undo is
      // `none` — the same TraceFlag row cannot be recreated; starting a new
      // trace from the tool does the same job.
      const restore = tf.prior ? { DebugLevelId: tf.prior.DebugLevelId, StartDate: tf.prior.StartDate || null, ExpirationDate: tf.prior.ExpirationDate } : null;
      const readFlag = () => _bg({ type: 'SF_QUERY', tooling: true, _suppressError: true,
        query: `SELECT Id,DebugLevelId,ExpirationDate FROM TraceFlag WHERE Id = '${tf.Id}'` });
      const journal = sftkHistoryBegin({ tool: 'Apex Debugger', title: `Trace stopped for ${_traceUser?.Name || _traceUser?.Username || _traceUser?.Id || ''}`, orgUrl: _orgUrl });
      const dWr = await sftkWriteVerified({
        describe: 'TraceFlag',
        journal,
        write: async () => {
          const r = restore
            ? await _bg({ type: 'SF_PATCH', path: `${TAPI}/sobjects/TraceFlag/${tf.Id}`, body: restore })
            : await _bg({ type: 'SF_TOOLING_DELETE', sobject: 'TraceFlag', id: tf.Id });
          if (r && r.error) {
            const chk = await readFlag();
            if (chk && !chk.error && Array.isArray(chk.records)) {
              seen = chk.records.length > 0;
              if (!seen) return { alreadyGone: true };
            }
          }
          return r;
        },
        verify: async r => {
          const chk = await readFlag();
          // 2026-11-15: a re-read that did not answer is NOT "the org shows
          // the old state" — throwing leaves the write unverified, which is
          // what happened ({ ok:false } read as "STILL ACTIVE", unread).
          if (!chk || chk.error) throw new Error(String((chk && chk.error) || 'no answer'));
          const recs = chk.records || [];
          if (!recs.length) {
            return { ok: true, detail: 'gone',
              text: r && r.alreadyGone ? 'TraceFlag was already gone from the org (removed elsewhere) — verified by re-reading the org' : null };
          }
          if (!restore) return { ok: false, text: null };
          const f = recs[0];
          return { ok: f.DebugLevelId === restore.DebugLevelId && sftkDbgSameInstant(f.ExpirationDate, restore.ExpirationDate),
            detail: 'restored', text: null };
        },
      });
      await sftkHistoryEnd(journal, { undo: { none: 'stopping a trace is undone by starting a new one from the tool — the same TraceFlag row cannot be recreated' } });
      if (stopping) { stopping.disabled = false; stopping.textContent = 'Stop'; }
      // 2026-11-15: the flag is gone or back on its own level — its
      // taken-over record has done its job. (Skipped after an org switch:
      // the record's key is built from the current org's URL.)
      if (dWr.ok && _traceFlag === tf) await _tfPriorSave(tf.Id, null);
      if (_traceFlag !== tf) return;   // the org was switched meanwhile — that reset owns the UI now
      if (!dWr.ok) {
        const fe = sftkFriendlyError((dWr.raw && dWr.raw.error) || dWr.text || 'not confirmed stopped on re-read');
        const until = tf.ExpirationDate ? new Date(tf.ExpirationDate).toLocaleTimeString() : '';
        // Release QA 2026-11-14: past its expiry the flag captures nothing,
        // so there is nothing left to stop. Restarting the countdown here made
        // its next tick call Stop again — one DELETE and one History entry
        // per second for as long as the page stayed open. Say what is true
        // and stop retrying.
        if (Date.parse(tf.ExpirationDate) <= Date.now()) {
          note = { msg: `The trace expired${until ? ` at ${until}` : ''} and captures nothing now, but its TraceFlag could not be ${restore ? 'put back' : 'removed'}: ${fe.message}. Check it in Setup > Debug Logs.`, type: 'error' };
        } else {
          // Only a re-read that answered can say the flag is still there:
          // the one after a refused write (seen), or verify's own.
          const state = (seen === true || (dWr.verified && !dWr.ok)) ? 'the flag is STILL ACTIVE in the org' : 'the org could not be re-read, so the flag may still be active';
          _renderStatus(`Couldn't stop the trace: ${fe.message} — ${state}${until ? ` until ${until}` : ''}. Fix the session (open the org tab) and click Stop again.`, 'error');
          _startCountdown();   // keep showing the truth: it may still be running
          _startPolling();
          return;              // keep _traceFlag so Stop can retry
        }
      } else if (dWr.detail === 'restored') {
        note = { msg: 'Trace stopped — the trace flag that was already set on this user is back on its own debug level and expiry.', type: 'info' };
      } else if (dWr.raw && dWr.raw.alreadyGone) {
        note = { msg: 'Trace stopped — its TraceFlag had already been removed from the org.', type: 'info' };
      }
    }
    _traceFlag = null;
    _traceUser = null;

    const startBtn = document.getElementById('adbgStartBtn');
    const stopBtn  = document.getElementById('adbgStopBtn');
    if (startBtn) { startBtn.style.display = ''; startBtn.disabled = !_selUser; startBtn.textContent = 'Start Trace'; }
    if (stopBtn)  stopBtn.style.display = 'none';
    const dot = document.getElementById('adbgLiveDot');
    if (dot) dot.style.display = 'none';
    if (note) _renderStatus(note.msg, note.type); else _renderStatus();
  }

  function _renderStatus(msg, type) {
    const cell = document.getElementById('adbgStatusCell');
    if (!cell) return;
    // A failing poll outranks the countdown — the countdown interval redraws
    // this cell every second, so the error must win here or it would flash
    // for under a second and vanish while the trace looks healthily live.
    if (!msg && _pollErrMsg) {
      msg  = _pollErrMsg;
      type = 'error';
    } else if (!msg && _traceFlag) {
      const rem  = Math.max(0, new Date(_traceFlag.ExpirationDate) - Date.now());
      const mins = Math.floor(rem / 60000);
      const secs = Math.floor((rem % 60000) / 1000);
      msg  = `${_traceUser?.Name || '?'} — ${mins}m ${String(secs).padStart(2,'0')}s left`;
      type = 'active';
    }
    // msg is escaped, so the icon cannot ride inside it — it is chosen from
    // the pill's own state instead. (Server error text lands here verbatim;
    // _esc stays the only thing between it and innerHTML.)
    const pillIcon = type === 'active' ? 'clock' : type === 'error' ? 'warn' : '';
    cell.innerHTML = msg
      ? `<span class="adbg-status-pill adbg-spill-${type || 'info'}">${
          pillIcon ? _ICON(pillIcon) : ''}${_esc(msg)}</span>`
      : '';
  }

  function _startCountdown() {
    _stopCountdown();
    _cdTimer = setInterval(() => {
      if (!_traceFlag) { _stopCountdown(); return; }
      _renderStatus();
      if (new Date(_traceFlag.ExpirationDate) <= Date.now()) _stopTrace();
    }, 1000);
  }
  function _stopCountdown() { clearInterval(_cdTimer); _cdTimer = null; }

  // ── Polling ───────────────────────────────────────────────
  function _startPolling() {
    _stopPolling();
    _pollErrMsg = null;   // a fresh polling session starts with a clean status
    const dot = document.getElementById('adbgLiveDot');
    if (dot) dot.style.display = '';
    _pollTimer = setInterval(_pollForNew, POLL_MS);
  }
  function _stopPolling() {
    clearInterval(_pollTimer); _pollTimer = null;
    const dot = document.getElementById('adbgLiveDot');
    if (dot) dot.style.display = 'none';
  }

  async function _pollForNew() {
    if (!_lastPoll) { _loadLogs(); return; }
    // QA 2026-07-26: ApexLog rows only APPEAR at transaction END but carry
    // the transaction START time — so `StartTime > lastPoll` permanently
    // missed any transaction longer than one poll interval (exactly the
    // slow batches/flows being debugged). Query with a 15-minute LOOKBACK;
    // the Id-dedup below makes the overlap free.
    const ts = new Date(Date.parse(_lastPoll) - 15 * 60 * 1000)
      .toISOString().replace(/\.\d+Z$/, 'Z');
    // Show ALL new logs in the org (no user filter on the list view; the
    // user picker is for setting trace flags, not for filtering the list).
    // StartTime is ApexLog's canonical creation timestamp — the Tooling
    // endpoint rejects CreatedDate filters on ApexLog with HTTP 400.
    const where = `WHERE StartTime > ${ts}`;
    const res = await _bg({
      type: 'SF_QUERY', tooling: true,
      query: _logQuery(where) + ' LIMIT 50'
    });
    // SOQL DateTime literals reject the millisecond suffix (.NNNZ) — Salesforce
    // returns HTTP 400 if we pass it. Drop the fraction before storing.
    _lastPoll = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    // QA 2026-07-27: a swallowed poll error left the interval spinning forever
    // — live dot on, countdown ticking — while every tick failed. Surface the
    // FIRST failure in the status line (no toast spam: it's set once and the
    // countdown redraw keeps it visible); a dead session never heals on its
    // own, so stop the interval and say how to reconnect.
    if (res.error) {
      const fe = sftkFriendlyError(res.error);
      if (fe.type === 'session') {
        _stopPolling();
        _pollErrMsg = 'Session expired — live updates stopped. Open the org in a tab to refresh the session, then Stop and Start Trace to reconnect.';
      } else if (!_pollErrMsg) {
        _pollErrMsg = `Live updates failing: ${fe.message}${fe.hint ? ' — ' + fe.hint : ''}`;
      }
      _renderStatus();
      return;
    }
    if (_pollErrMsg) { _pollErrMsg = null; _renderStatus(); }   // recovered
    if (!res.records?.length) return;
    const existing = new Set(_logs.map(l => l.Id));
    res.records.forEach(l => {
      if (!existing.has(l.Id)) {
        _logs.unshift(l);
        _newIds.add(l.Id);
      }
    });
    _renderLogList();
    _updateCount();
  }

  // ── Load logs ─────────────────────────────────────────────
  async function _loadLogs() {
    const listEl = document.getElementById('adbgLogList');
    if (!listEl) return;
    listEl.innerHTML = '<div class="adbg-list-ph">' + sftkCat('Loading logs…') + '</div>'   // the full cat: the list is a wide, tall pane (owner 2026-11-22: "the kitty when loading debug logs is too small");

    // List view shows ALL logs in the org. The user picker drives trace-flag
    // management (Start Trace), not log filtering.
    const where = '';
    const res = await _bg({
      type: 'SF_QUERY', tooling: true,
      query: _logQuery(where) + ` LIMIT ${MAX_LOGS}`
    });
    // Strip the .NNN fraction — SOQL DateTime literals reject milliseconds.
    _lastPoll = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

    if (res.error) {
      const fe = sftkFriendlyError(res.error);
      listEl.innerHTML = `<div class="adbg-list-ph adbg-list-err" title="${_esc(fe.raw)}"><span class="adbg-i" data-i="warn" aria-hidden="true"></span>${_esc(fe.message)}${fe.hint ? `<br><small>${_esc(fe.hint)}</small>` : ''}</div>`;
      const cnt = document.getElementById('adbgLogCount');
      if (cnt) cnt.textContent = 'Error';
      return;
    }
    _logs = res.records || [];
    _xRawPrune();   // 2026-11-15: bodies of logs no longer listed give their budget back
    // QA 2026-07-26: checked ids can outlive their rows (deleted elsewhere,
    // fallen past the cap) — prune so the Delete button can't claim
    // selections that no longer exist in the list.
    {
      const live = new Set(_logs.map(l => l.Id));
      for (const id of [..._checked]) if (!live.has(id)) _checked.delete(id);
      _updateDelBtn();
    }
    _renderLogList();
    // D8: org log-storage meter. Tooling SOQL has no aggregates, so sum the
    // fetched rows — exact when under the cap, a labelled floor when at it.
    const bytes = _logs.reduce((s, l) => s + (l.LogLength || 0), 0);
    const mb    = (bytes / 1048576).toFixed(bytes > 10485760 ? 0 : 1);
    const capped = _logs.length >= MAX_LOGS;
    const cnt = document.getElementById('adbgLogCount');
    if (cnt) cnt.textContent =
      `${_logs.length}${capped ? '+' : ''} log${_logs.length !== 1 ? 's' : ''} · ${capped ? '≥' : ''}${mb} MB`;
  }

  function _logQuery(where) {
    return `SELECT Id,Application,DurationMilliseconds,Location,LogLength,` +
           `LogUser.Name,LogUser.Username,Operation,Request,StartTime,Status ` +
           `FROM ApexLog ${where} ORDER BY StartTime DESC`;
  }

  // ── Render log list ───────────────────────────────────────
  function _renderLogList() {
    const listEl = document.getElementById('adbgLogList');
    if (!listEl) return;
    if (!_logs.length) {
      listEl.innerHTML = `<div class="adbg-list-ph">
        No logs${_traceUser ? ' yet — trigger an action in Salesforce.' : '.'}<br>
        <small>Every log your user may see is shown${_selUser ? ` — the user picker only controls whose trace flag Start Trace creates (currently ${_esc(_selUser.Name)})` : '. Select a user and start a trace to capture new logs'}. Salesforce lists another user's logs only for a user with the View All Data permission: if you trace someone else and nothing appears here, ask an administrator for that permission, or trace your own user.</small>
      </div>`;
      return;
    }
    // If a cross-log search is active, filter to matching logs first so
    // non-matches drop out of the list entirely (clearer than "everything
    // is grey except matches"). Logs that haven't been scanned yet still
    // appear during the in-progress phase.
    const xActive  = !!_xSearchQuery;
    const visible = xActive
      ? _logs.filter(l => _xSearchHits.has(l.Id) || (_xSearchRunning && !_xScanned.has(l.Id) && !(l.Id in _xRawCache) && !_bodyCache[l.Id]))
      : _logs;

    // A real header row. The list is a data table in everything but tag name:
    // it has four columns and every row repeats them, so name them once at the
    // top instead of making the reader infer "10.2 KB / 4.8s" from position.
    // Column widths are pinned in CSS (.adbg-list-hdr / .adbg-row-*), and the
    // two numeric columns are right-aligned with tabular figures so digits
    // stack. Not sortable — see the note in styles.css §4.
    const listHdr =
      `<div class="adbg-list-hdr" aria-hidden="true">` +
        `<span></span>` +
        `<span>Operation</span>` +
        `<span class="adbg-list-hdr-num">Size</span>` +
        `<span class="adbg-list-hdr-num">Duration</span>` +
        `<span></span>` +
      `</div>`;

    listEl.innerHTML = listHdr + visible.map(log => {
      const isNew  = _newIds.has(log.Id);
      const isSel  = log.Id === _selLogId;
      const isCk   = _checked.has(log.Id);
      const dt     = new Date(log.StartTime);
      const time   = dt.toTimeString().substring(0, 8);
      const kb     = log.LogLength ? (log.LogLength / 1024).toFixed(1) + ' KB' : '—';
      const durMs  = log.DurationMilliseconds;
      const dur    = durMs != null ? (durMs >= 1000 ? (durMs/1000).toFixed(1)+'s' : durMs+'ms') : '';
      const op     = (log.Operation || log.Request || log.Application || '').substring(0, 48);
      const user   = log.LogUser?.Name || '';
      const cached = _bodyCache[log.Id];
      const hasLoop = cached?.recursions?.length > 0;
      const hasFault = Object.values(cached?.flows || {}).some(f => f.faulted);
      const xHits = _xSearchHits.get(log.Id);
      // D1: badge logs already analysed this session whose transaction ran a
      // governor limit high. Only appears once a log has been opened (parsing
      // every log on list-load would mean a fetch per row).
      const peak = _logPeak[log.Id] || 0;

      // First matching line snippet — shown under the op when cross-log
      // search is active. We highlight the matched keyword inside the line.
      let xSnippet = '';
      if (xHits?.length) {
        const re = new RegExp(_xSearchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig');
        const h = xHits[0];
        // sftkEscLogLine — snippets are raw log text; see _oneLogLine.
        const safe = sftkEscLogLine(h.text).replace(re, m => `<mark class="adbg-row-hit-mark">${_esc(m)}</mark>`);
        xSnippet = `<div class="adbg-row-hit" title="${sftkEscLogLine(h.text)}">
          <span class="adbg-row-hit-ln">L${h.ln}</span>
          <span class="adbg-row-hit-txt">${safe}</span>
          ${xHits.length > 1 ? `<span class="adbg-row-hit-more">+${xHits.length - 1}</span>` : ''}
        </div>`;
      }

      return `<div class="adbg-log-row${isSel ? ' adbg-row-sel' : ''}${isNew ? ' adbg-row-new' : ''}${xHits ? ' adbg-row-xhit' : ''}" data-id="${log.Id}">
        <label class="adbg-row-ck">
          <input type="checkbox" class="adbg-cb" data-id="${log.Id}" ${isCk ? 'checked' : ''}>
        </label>
        <div class="adbg-row-body">
          <div class="adbg-row-top">
            <span class="adbg-row-time">${time}</span>
            ${isNew     ? '<span class="adbg-badge-new">NEW</span>'  : ''}
            ${xHits     ? `<span class="adbg-badge-xhit" title="${xHits.length} matching line${xHits.length === 1 ? '' : 's'}"><span class="adbg-i" data-i="search" aria-hidden="true"></span>${xHits.length}</span>` : ''}
            ${hasLoop   ? '<span class="adbg-badge-loop"><span class="adbg-i" data-i="repeat" aria-hidden="true"></span>LOOP</span>' : ''}
            ${hasFault  ? '<span class="adbg-badge-fault"><span class="adbg-i" data-i="warn" aria-hidden="true"></span>FAULT</span>' : ''}
            ${peak >= 80 ? `<span class="adbg-badge-limit${peak >= 95 ? ' adbg-badge-limit-crit' : ''}" title="Governor limit peaked at ${peak}% in this transaction">${_ICON('warn')}${peak}%</span>` : ''}
            <span class="adbg-row-size">${kb}</span>
            ${dur ? `<span class="adbg-row-dur">${dur}</span>` : ''}
          </div>
          <div class="adbg-row-op" title="${_esc(op)}">${_esc(op) || '<i>Unknown</i>'}</div>
          ${user ? `<div class="adbg-row-user">${_esc(user)}</div>` : ''}
          ${log.Status && log.Status !== 'Success'
              ? `<div class="adbg-row-fail">${_esc(log.Status)}</div>` : ''}
          ${xSnippet}
        </div>
        <button class="adbg-row-del" data-id="${log.Id}" title="Delete this log" aria-label="Delete this log"><span class="adbg-i" data-i="trash" aria-hidden="true"></span></button>
      </div>`;
    }).join('');

    // Cross-log-search empty state — show only when search finished with 0 hits
    if (xActive && !_xSearchRunning && !_xSearchHits.size) {
      listEl.innerHTML = `<div class="adbg-list-ph">
        No logs match <strong>"${_esc(_xSearchQuery)}"</strong>.<br>
        <small>Clear the search or try a different keyword.</small>
      </div>`;
    }

    // Row → open detail
    listEl.querySelectorAll('.adbg-log-row').forEach(row => {
      row.addEventListener('click', e => {
        if (e.target.closest('.adbg-row-ck') || e.target.closest('.adbg-row-del')) return;
        _newIds.delete(row.dataset.id);
        _openLog(row.dataset.id);
      });
    });
    // Checkboxes
    listEl.querySelectorAll('.adbg-cb').forEach(cb => {
      cb.addEventListener('change', () => {
        cb.checked ? _checked.add(cb.dataset.id) : _checked.delete(cb.dataset.id);
        _updateDelBtn();
      });
    });
    // Per-row delete
    listEl.querySelectorAll('.adbg-row-del').forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); _deleteLog(btn.dataset.id); });
    });
  }

  function _updateDelBtn() {
    const btn = document.getElementById('adbgDelSelBtn');
    if (!btn) return;
    btn.disabled    = _checked.size === 0;
    btn.textContent = _checked.size > 0 ? `Delete (${_checked.size})` : 'Delete Selected';
    _syncCompareBtn();   // D7: ⚖ Compare appears when exactly two logs are checked
  }

  // ── Cross-log search ──────────────────────────────────────
  // Fetches every log body (with concurrency) and marks rows whose body
  // contains the keyword. Hits are kept in _xSearchHits → the list
  // renderer adds a "🔍 N" badge and a snippet of the first matching line.
  // Subsequent searches reuse _xRawCache so we don't re-download bodies —
  // within a byte budget (Release QA 2026-11-14: it used to keep every body).
  async function _searchAcrossLogs(query) {
    query = (query || '').trim();
    if (!query) { _clearXSearch(); return; }
    if (_xSearchRunning) { _xSearchCancel = true; return; }
    if (!_logs.length)   { return; }

    _xRawPrune();   // 2026-11-15: e.g. a body a worker cached after its log was deleted
    _xSearchQuery   = query;
    _xSearchHits    = new Map();
    _xScanned       = new Set();
    _xSearchCancel  = false;
    _xSearchRunning = true;

    const btn = document.getElementById('adbgXSearchBtn');
    const cnt = document.getElementById('adbgLogCount');
    if (btn) { btn.dataset.adbgIcon = 'x'; btn.textContent = 'Cancel'; btn.classList.add('adbg-xsearch-busy'); }

    _renderLogList(); // clear previous marks immediately

    // the list as it stands now: a live trace adds logs on top while the bodies are read, which moved every index
    const list  = _logs.slice();
    _xListed    = new Set(list.map(l => l.Id));
    _xSearchSaid = '';
    const total = list.length;
    const ql    = query.toLowerCase();
    let done = 0, idx = 0, unreachable = 0;
    const CONC = 4;

    const updateProgress = () => {
      if (cnt) cnt.textContent = `Searching ${done}/${total} — ${_xSearchHits.size} match${_xSearchHits.size === 1 ? '' : 'es'}`;
    };
    updateProgress();

    async function worker() {
      while (!_xSearchCancel && idx < total) {
        const my = idx++;
        const log = list[my];
        if (!log) break;
        let raw = _xRawCache[log.Id] ?? _bodyCache[log.Id]?.raw;
        if (raw == null) {
          const res = await _bg({
            type: 'SF_REST_GET_TEXT',
            path: `${TAPI}/sobjects/ApexLog/${log.Id}/Body`
          });
          if (!res.error && typeof res.text === 'string') {
            raw = res.text;
            // Cache SUCCESSES only. QA 2026-07-27: caching a failed fetch as
            // '' reported the log as "scanned, no match" — a lie — and the
            // poisoned cache blocked every retry. Failures stay uncached so
            // the next search re-attempts them; the count is surfaced below.
            // (Skip the write if a reset/cancel swapped the cache mid-fetch.)
            // Release QA 2026-11-14: kept only inside the byte budget — a
            // big body is scanned below and then dropped (sftkDbgCacheAdmit).
            if (!_xSearchCancel && sftkDbgCacheAdmit(_xRawChars, raw.length, XRAW_PER_LOG_MAX, XRAW_BUDGET)) {
              _xRawCache[log.Id] = raw;
              _xRawChars += raw.length;
            }
          } else {
            unreachable++;
          }
        }
        if (raw != null && !_xSearchCancel) {
          const lines = raw.split('\n');
          const hits = [];
          for (let i = 0; i < lines.length && hits.length < 5; i++) {
            if (lines[i].toLowerCase().includes(ql)) {
              hits.push({ ln: i + 1, text: lines[i].length > 240 ? lines[i].slice(0, 240) + '…' : lines[i] });
            }
          }
          if (hits.length) _xSearchHits.set(log.Id, hits);
          _xScanned.add(log.Id);
        }
        raw = null;   // Release QA 2026-11-14: drop this worker's handle on the body
        done++;
        // Re-render every few completions so the user sees marks appear live
        if (done % 3 === 0 || done === total) {
          updateProgress();
          _renderLogList();
        }
      }
    }
    await Promise.all(Array.from({ length: CONC }, worker));

    _xSearchRunning = false;
    if (btn) { btn.dataset.adbgIcon = 'search'; btn.textContent = 'Search'; btn.classList.remove('adbg-xsearch-busy'); }
    // If the user cleared the search mid-run, _clearXSearch already restored
    // the count message — don't overwrite it.
    if (_xSearchQuery !== query) return;
    _renderLogList();
    if (cnt) {
      // A log whose body fetch failed was NOT scanned — saying "no match"
      // for it would be a lie, so the unreachable count is spelled out.
      const scanned = unreachable
        ? ` — searched ${total - unreachable} of ${total} logs (${unreachable} unreachable)` : '';
      if (_xSearchCancel) {
        _xSearchSaid = `Cancelled — ${_xSearchHits.size} match${_xSearchHits.size === 1 ? '' : 'es'} (${done}/${total} scanned)`;
      } else {
        _xSearchSaid = `${_xSearchHits.size} of ${total} log${total === 1 ? '' : 's'} match "${query}"${scanned}`;
      }
      _updateCount();
    }
  }

  function _clearXSearch() {
    _xSearchSaid = '';
    _xSearchQuery = '';
    _xSearchHits  = new Map();
    _xSearchCancel = _xSearchRunning;  // signal in-flight workers to stop
    const inp = document.getElementById('adbgXSearch');
    const clr = document.getElementById('adbgXSearchClear');
    if (inp) inp.value = '';
    if (clr) clr.style.display = 'none';
    _renderLogList();
    _updateCount();
  }

  // ── A local log: a .log file or pasted text ───────────────
  // (owner 2026-11-30.) Read on this computer: nothing is asked of the org and nothing is written to it. It is
  // parsed and shown like a log of the list; it is not ON the list, which holds the org's logs.
  const LOCAL_MAX = 26 * 1024 * 1024;   // Salesforce cuts a log at 20 MB; a little above, for line endings
  function _openLocalDialog() {
    if (typeof showModal !== 'function') return;
    showModal(`
      <div class="modal-header">
        <span class="modal-icon adbg-i adbg-i-lg" data-i="doc" aria-hidden="true"></span>
        <h2>Open a debug log</h2>
      </div>
      <div class="modal-body adbg-local">
        <p>A log you downloaded from Salesforce, or one a colleague sent. It is read on this computer: the org is not asked for anything, and nothing is uploaded.</p>
        <label class="adbg-local-lbl" for="adbgLocalFile">A .log or .txt file</label>
        <input type="file" id="adbgLocalFile" accept=".log,.txt,text/plain">
        <label class="adbg-local-lbl" for="adbgLocalText">or paste the text of the log</label>
        <textarea id="adbgLocalText" class="adbg-local-text" rows="7" spellcheck="false"
          placeholder="64.0 APEX_CODE,FINEST;…&#10;10:00:00.0 (1234567)|EXECUTION_STARTED&#10;…"></textarea>
        <div class="adbg-local-msg" id="adbgLocalMsg" role="status"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modalCancel">Cancel</button>
        <button class="btn btn-primary" id="adbgLocalGo">Analyse</button>
      </div>
    `);
    const msg = t => { const m = document.getElementById('adbgLocalMsg'); if (m) m.textContent = t; };
    document.getElementById('modalCancel')?.addEventListener('click', () => closeModal());
    document.getElementById('adbgLocalGo')?.addEventListener('click', async () => {
      const file = document.getElementById('adbgLocalFile')?.files?.[0];
      let text = document.getElementById('adbgLocalText')?.value || '', name = 'Pasted log';
      if (file) {
        if (file.size > LOCAL_MAX) { msg('This file is ' + (file.size / 1048576).toFixed(1) + ' MB. A Salesforce debug log is at most 20 MB — choose the log file itself, not an archive of several.'); return; }
        try { text = await file.text(); name = file.name; }
        catch (e) { msg('The file could not be read: ' + (e && e.message || e) + '. Open it in a text editor and paste its text here.'); return; }
      }
      const why = sftkDbgLocalRefusal(text, LOCAL_MAX);
      if (why) { msg(why); return; }
      closeModal();
      _openLocal(text, name);
    });
  }
  function _openLocal(text, name) {
    const id = 'local-' + (++_localSeq);
    const parsed = _parseLog(text);
    parsed.id   = id;
    parsed.raw  = text;
    parsed.meta = { Operation: name, LogLength: text.length, local: true };
    _bodyCache[id] = parsed;
    _openLogSeq++;            // a log of the list still loading must not paint over this one
    _selLogId = id;
    _renderLogList();
    _renderDetail(parsed);
  }

  // ── Open log → parse + render detail ─────────────────────
  async function _openLog(id) {
    // QA 2026-07-27: request token. Two quick clicks race their body fetches
    // — without this, the FIRST log's (slower) response rendered over the
    // second's, showing the wrong body under the second log's highlight.
    const seq = ++_openLogSeq;
    _selLogId = id;
    _renderLogList(); // refresh active highlight

    const detail = document.getElementById('adbgDetail');
    if (!detail) return;

    if (_bodyCache[id]) { _renderDetail(_bodyCache[id]); return; }

    detail.innerHTML = `<div class="adbg-detail-loading">${sftkCat('Parsing log…')}</div>`;

    const res = await _bg({
      type: 'SF_REST_GET_TEXT',
      path: `${TAPI}/sobjects/ApexLog/${id}/Body`
    });
    if (seq !== _openLogSeq) return;   // superseded by a newer click — discard
    if (res.error) {
      const fe = sftkFriendlyError(res.error);
      detail.innerHTML = `<div class="adbg-detail-err" title="${_esc(fe.raw)}">Failed to load log: ${_esc(fe.message)}<br><small>${_esc(fe.hint || 'The log may have been deleted — refresh the list.')}</small></div>`;
      return;
    }

    const parsed = _parseLog(res.text || '');
    parsed.id   = id;
    parsed.raw  = res.text || '';   // keep the full text for the inline viewer
    parsed.meta = _logs.find(l => l.Id === id) || {};
    _bodyCache[id] = parsed;

    // D1: record this log's peak governor-limit % so its list row gets a badge.
    _logPeak[id] = Math.max(0, ...Object.values(parsed.limits || {})
      .map(l => l.max > 0 ? Math.round(l.used / l.max * 100) : 0));

    // Re-render list to show LOOP / FAULT / limit badges
    if (parsed.recursions.length || Object.values(parsed.flows).some(f => f.faulted) || _logPeak[id] >= 80) {
      _renderLogList();
    }
    _renderDetail(parsed);
  }

  // ── Inline log viewer ────────────────────────────────────
  // Classify a raw log line by its event type → CSS colour class.
  function _logLineClass(line) {
    const i = line.indexOf('|');
    if (i === -1) return 'adbg-ll-dim';
    const rest = line.slice(i + 1);
    const j    = rest.indexOf('|');
    const ev   = j === -1 ? rest : rest.slice(0, j);
    if (/EXCEPTION|FATAL_ERROR|_FAULT|_ERROR\b/.test(ev))                       return 'adbg-ll-err';
    if (/^FLOW_|^PROCESS_|^WF_/.test(ev))                                       return 'adbg-ll-flow';
    if (/^SOQL_|^SOSL_|^DML_/.test(ev))                                         return 'adbg-ll-data';
    if (/^CODE_UNIT_|^METHOD_|^CONSTRUCTOR_|^SYSTEM_METHOD/.test(ev))            return 'adbg-ll-code';
    if (ev === 'USER_DEBUG')                                                    return 'adbg-ll-debug';
    if (/LIMIT_USAGE|CUMULATIVE_|HEAP_|STATEMENT_EXECUTE|VARIABLE_|SYSTEM_/.test(ev)) return 'adbg-ll-dim';
    return '';
  }

  // ── Chunked log viewer ───────────────────────────────────
  // Multi-MB "Full Debug" logs can be hundreds of thousands of lines — far too
  // many to put in the DOM at once. We keep the full line array in memory and
  // render it in chunks: an initial window, then more as the user scrolls.
  const LOG_CHUNK = 700;          // lines rendered per chunk
  const FILTER_CAP = 4000;        // max matches shown when filtering
  let _logViewState = null;       // { lines:[], shown:0, filter:'' }

  // HTML for a single log line — line-number gutter + colour-coded text.
  // `i` is the 0-based line index; the gutter shows the 1-based number.
  // sftkEscLogLine (not _esc): log text can contain inline-handler-shaped
  // fragments (" onclick='…'") that the Trusted Types sanitizer would strip
  // from the rendered log — with an unpaired quote, markup along with it.
  function _oneLogLine(ln, i) {
    const cls = _logLineClass(ln);
    const op  = _logDmlOp(ln);
    return `<div class="adbg-log-line${cls ? ' ' + cls : ''}" data-ln="${i}">` +
           `<span class="adbg-ln-num">${i + 1}</span>` +
           `<span class="adbg-ln-txt">${op ? `<span class="adbg-op adbg-op-${op.toLowerCase()}" title="DML operation">${op}</span>` : ''}${sftkEscLogLine(ln) || '&nbsp;'}</span></div>`;
  }

  // "Mark the operation" (user 2026-08-10): a DML_BEGIN line carries
  // Op:Delete|Type:X|Rows:N — surface the op as a coloured pill so a DELETE
  // jumps out of a wall of same-coloured data lines instead of hiding in
  // pipe-delimited text.
  function _logDmlOp(line) {
    // Parse the actual EVENT token (like _logLineClass does) — substring
    // containment would pill a USER_DEBUG line whose message merely QUOTES
    // '|DML_BEGIN|' text (QA sweep 2026-08-10).
    const i = line.indexOf('|');
    if (i === -1) return null;
    const rest = line.slice(i + 1);
    const j = rest.indexOf('|');
    if (j === -1 || rest.slice(0, j) !== 'DML_BEGIN') return null;
    const m = rest.slice(j).match(/\|Op:([A-Za-z]+)/);
    return m ? m[1].toUpperCase() : null;
  }

  // Build the HTML for a slice of lines [from, to).
  function _logLinesHtml(lines, from, to) {
    let html = '';
    const end = Math.min(to, lines.length);
    for (let i = from; i < end; i++) html += _oneLogLine(lines[i], i);
    return html;
  }

  function _logMoreBar(shown, total) {
    return `<div class="adbg-log-more" id="adbgLogMore">` +
           `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} lines — scroll to load more` +
           `</div>`;
  }

  // ── Log font-size ─────────────────────────────────────────
  const LOG_FONT_MIN = 9, LOG_FONT_MAX = 26, LOG_FONT_DEFAULT = 12;
  const LOG_FONT_KEY = 'adbg_log_font_px';
  function _getLogFontSize() {
    const v = parseInt(localStorage.getItem(LOG_FONT_KEY), 10);
    return (v >= LOG_FONT_MIN && v <= LOG_FONT_MAX) ? v : LOG_FONT_DEFAULT;
  }
  // Apply the stored (or given) size to the log view. Line height tracks the
  // font so big text stays readable. Returns the size applied.
  function _applyLogFontSize(px) {
    const size = px != null ? px : _getLogFontSize();
    const view = document.getElementById('adbgLogView');
    if (view) {
      view.style.fontSize   = size + 'px';
      view.style.lineHeight = (size + 6) + 'px';
    }
    return size;
  }
  // delta: -1 smaller, +1 larger, 0 reset to default. Persists + applies.
  function _bumpLogFont(delta) {
    const next = delta === 0
      ? LOG_FONT_DEFAULT
      : Math.max(LOG_FONT_MIN, Math.min(LOG_FONT_MAX, _getLogFontSize() + delta));
    localStorage.setItem(LOG_FONT_KEY, String(next));
    _applyLogFontSize(next);
  }

  // Initial render — sets up state and returns the first chunk only.
  function _renderLogLines(raw) {
    if (!raw) { _logViewState = null; return '<div class="adbg-detail-none">Log body is empty.</div>'; }
    const lines = raw.split('\n');
    const shown = Math.min(LOG_CHUNK, lines.length);
    _logViewState = { lines, shown, filter: '', cat: '' };
    let html = _logLinesHtml(lines, 0, shown);
    if (lines.length > shown) html += _logMoreBar(shown, lines.length);
    return html;
  }

  // D4: category predicates over the Apex log's event grammar. A log line is
  // `timestamp|EVENT|…`; we test the EVENT token. 'nonoise' hides the
  // high-volume low-signal events that bury the interesting ones.
  const _LOG_NOISE = /\|(HEAP_ALLOCATE|STATEMENT_EXECUTE|SYSTEM_METHOD_ENTRY|SYSTEM_METHOD_EXIT|SYSTEM_CONSTRUCTOR_ENTRY|SYSTEM_CONSTRUCTOR_EXIT|VARIABLE_SCOPE_BEGIN|VARIABLE_ASSIGNMENT)\|/;
  // WHICH LINES "Hide noise" HIDES (owner 2026-11-20: "when i click hide noise here nothing happens" — a short
  // DEBUG-level log has none of the events above; its bulk is the governor-limits block, which was never counted as
  // noise). Noise is: the high-volume events above; the limits and profiling blocks from their first line to their
  // END line; and every line WITHOUT a timestamp that continues a noise line (the indented "Number of SOQL
  // queries: 1 out of 100" rows). PURE. → one boolean per line, true = hidden.
  function _logNoiseMask(lines) {
    const out = [];
    const EV = /^\d\d:\d\d:\d\d[.\d]*\s*\(\d+\)\|([A-Z_]+)/;
    const BLOCK_OPEN = { CUMULATIVE_LIMIT_USAGE: 'CUMULATIVE_LIMIT_USAGE_END', CUMULATIVE_PROFILING_BEGIN: 'CUMULATIVE_PROFILING_END' };
    const ONE = /^(HEAP_ALLOCATE|STATEMENT_EXECUTE|SYSTEM_METHOD_ENTRY|SYSTEM_METHOD_EXIT|SYSTEM_CONSTRUCTOR_ENTRY|SYSTEM_CONSTRUCTOR_EXIT|VARIABLE_SCOPE_BEGIN|VARIABLE_ASSIGNMENT|LIMIT_USAGE_FOR_NS|LIMIT_USAGE|CUMULATIVE_PROFILING|TESTING_LIMITS)$/;
    let closeOn = '', prev = false;
    for (const line of (Array.isArray(lines) ? lines : [])) {
      const m = EV.exec(String(line));
      let noise;
      if (!m) noise = prev || !!closeOn;                 // a continuation line follows the line it continues
      else if (closeOn) { noise = true; if (m[1] === closeOn) closeOn = ''; }
      else if (BLOCK_OPEN[m[1]]) { noise = true; closeOn = BLOCK_OPEN[m[1]]; }
      else noise = ONE.test(m[1]);
      out.push(noise);
      prev = noise;
    }
    return out;
  }
  function _logMatchesCat(line, cat) {
    switch (cat) {
      case 'debug':   return line.includes('|USER_DEBUG|');
      case 'soqldml': return /\|(SOQL_EXECUTE_BEGIN|SOQL_EXECUTE_END|DML_BEGIN|DML_END)\|/.test(line);
      case 'errors':  return /\|(FATAL_ERROR|EXCEPTION_THROWN|FLOW_ELEMENT_FAULT|VALIDATION_FAIL)\|/.test(line);
      case 'nonoise': return !_LOG_NOISE.test(line);
      default:        return true;
    }
  }

  // Append the next chunk — called when the user scrolls near the bottom.
  function _logViewAppendChunk() {
    const st   = _logViewState;
    const view = document.getElementById('adbgLogView');
    // QA 2026-07-26: st.cat (the D4 category chip) is a filtered view too —
    // without it, scrolling/search-stepping appended raw unfiltered lines
    // into a category-filtered log (duplicates + wrong-category rows).
    if (!st || !view || st.filter || st.cat) return;  // filtered view: no chunking
    if (st.shown >= st.lines.length) return;
    const next   = Math.min(st.shown + LOG_CHUNK, st.lines.length);
    const moreEl = document.getElementById('adbgLogMore');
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

  // Render every chunk up to the one containing 0-based line `idx` in ONE
  // DOM insertion. QA 2026-07-27: goto/match-step used to loop
  // _logViewAppendChunk one chunk at a time — a jump deep into a
  // multi-hundred-thousand-line log froze the UI for seconds.
  function _logViewEnsureShown(idx) {
    const st   = _logViewState;
    const view = document.getElementById('adbgLogView');
    if (!st || !view || st.filter || st.cat) return;  // filtered view: no chunking
    const need = sftkChunkShownFor(idx, LOG_CHUNK, st.lines.length);
    if (need <= st.shown) return;
    const moreEl = document.getElementById('adbgLogMore');
    const html   = _logLinesHtml(st.lines, st.shown, need);
    if (moreEl) moreEl.insertAdjacentHTML('beforebegin', html);
    else        view.insertAdjacentHTML('beforeend', html);
    st.shown = need;
    if (moreEl) {
      if (st.shown >= st.lines.length) moreEl.remove();
      else moreEl.textContent =
        `Showing ${st.shown.toLocaleString('en-US')} of ${st.lines.length.toLocaleString('en-US')} lines — scroll to load more`;
    }
  }

  // Filter — scans ALL lines (not just rendered ones), renders matches (capped).
  // Combines the text query (st.filter) with the D4 category predicate (st.cat).
  function _logViewFilter(q) {
    const st = _logViewState;
    if (st) st.filter = q;
    _logViewApply();
  }

  // D4: set the active category chip and re-render with both filters applied.
  function _logViewSetCat(cat) {
    const st = _logViewState;
    if (st) st.cat = cat || '';
    _logViewApply();
  }

  function _logViewApply() {
    const st   = _logViewState;
    const view = document.getElementById('adbgLogView');
    if (!st || !view) return;
    view.scrollTop = 0;
    const q   = st.filter || '';
    const cat = st.cat || '';

    // No active filter of either kind → restore the chunked (lazy) view.
    if (!q && !cat) {
      st.shown = Math.min(LOG_CHUNK, st.lines.length);
      let html = _logLinesHtml(st.lines, 0, st.shown);
      if (st.lines.length > st.shown) html += _logMoreBar(st.shown, st.lines.length);
      view.innerHTML = html;
      return;
    }

    const ql = q.toLowerCase();
    let html = '', matches = 0;
    // Hide noise knows blocks and continuation lines, so it is decided over the whole log, once
    const noise = cat === 'nonoise' ? _logNoiseMask(st.lines) : null;
    const hidden = noise ? noise.filter(Boolean).length : 0;
    if (noise) html = `<div class="adbg-log-more adbg-log-noise-note">${hidden
      ? `${hidden.toLocaleString('en-US')} of ${st.lines.length.toLocaleString('en-US')} lines hidden: the limits and profiling blocks, heap, statement and system-method lines. Line numbers are the log’s own.`
      : 'This log has no noise lines to hide: no limits or profiling block, no heap, statement or system-method lines.'}</div>`;
    for (let i = 0; i < st.lines.length && matches < FILTER_CAP; i++) {
      const line = st.lines[i];
      if (noise ? noise[i] : (cat && !_logMatchesCat(line, cat))) continue;
      if (ql && !line.toLowerCase().includes(ql)) continue;
      html += _oneLogLine(line, i);   // keeps original line numbers
      matches++;
    }
    if (!matches) {
      view.innerHTML = '<div class="adbg-log-empty-filter">No lines match the current filter.</div>';
      return;
    }
    if (matches >= FILTER_CAP) {
      html += `<div class="adbg-log-more">First ${FILTER_CAP.toLocaleString('en-US')} matches shown — narrow your filter.</div>`;
    }
    view.innerHTML = html;
  }

  // Jump the viewer to a specific 1-based line number — rendering more chunks
  // first if the target hasn't been loaded yet, then scrolling + highlighting.
  function _logViewGoto(lineNum) {
    const st   = _logViewState;
    const view = document.getElementById('adbgLogView');
    if (!st || !view) return;
    const idx = Math.max(0, Math.min(st.lines.length - 1, (parseInt(lineNum, 10) || 1) - 1));

    // A goto on a filtered view doesn't make sense — restore the full chunked
    // view first (clear BOTH the text filter and the D4 category chip).
    if (st.filter || st.cat) {
      const fi = document.getElementById('adbgLogFilter');
      if (fi) fi.value = '';
      st.filter = ''; st.cat = '';
      document.querySelectorAll('#adbgLogCats .adbg-log-cat').forEach(b =>
        b.classList.toggle('adbg-log-cat-on', b.dataset.cat === ''));
      _logViewApply();
    }
    // Render everything up to the target line in one DOM insertion.
    _logViewEnsureShown(idx);
    const el = view.querySelector(`.adbg-log-line[data-ln="${idx}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('adbg-log-line-hl');
      setTimeout(() => el.classList.remove('adbg-log-line-hl'), 1800);
    }
  }

  // ── Detail panel ─────────────────────────────────────────
  function _renderDetail(p) {
    const detail = document.getElementById('adbgDetail');
    if (!detail) return;
    const log      = p.meta || {};
    const flows    = Object.entries(p.flows    || {});
    const triggers = Object.entries(p.triggers || {});
    const procs    = Object.entries(p.processes|| {});
    const wfRules  = Object.entries(p.wfRules  || {});
    const hasLoop  = p.recursions.length > 0;
    const hasErr   = p.errors.length  > 0;
    const hasAny   = flows.length || triggers.length || procs.length || wfRules.length;

    const timeStr = log.StartTime ? new Date(log.StartTime).toLocaleTimeString() : '';
    const kb      = log.LogLength  ? (log.LogLength/1024).toFixed(1)+' KB' : '—';
    const dur     = log.DurationMilliseconds != null
      ? (log.DurationMilliseconds >= 1000
          ? (log.DurationMilliseconds/1000).toFixed(1)+'s'
          : log.DurationMilliseconds+'ms') : '';

    // ── Transaction summary — always rendered, even for "empty" logs ──
    const st = p.stats || { soql: 0, dml: 0, codeUnits: 0 };
    const statCells = [
      { v: st.soql,        l: 'SOQL queries'   },
      { v: st.dml,         l: 'DML statements' },
      { v: flows.length,   l: 'Flows'          },
      { v: triggers.length,l: 'Apex triggers'  },
      { v: st.codeUnits,   l: 'Code units'     },
      { v: p.errors.length,l: 'Exceptions', err: p.errors.length > 0 },
    ];
    const cutNote = p.cuts ? `<div class="adbg-ex-note adbg-cut-note" role="note">This log is incomplete: Salesforce left out part of it ${p.cuts} time${p.cuts === 1 ? '' : 's'} (it does that above its size limit). An exception or a limit in the missing part is not counted below, so 0 exceptions here is not proof that none was thrown. Trace again with a lower debug level (for example Apex Code at DEBUG instead of FINEST) to get the whole log.</div>` : '';
    const statGrid = cutNote + `<div class="adbg-stat-grid">${statCells.map(c =>
      `<div class="adbg-stat${c.err ? ' adbg-stat-err' : ''}">
         <span class="adbg-stat-val">${c.v}</span>
         <span class="adbg-stat-lbl">${c.l}</span>
       </div>`).join('')}</div>`;

    // Governor-limit usage bars (only the meaningful limits, if captured)
    const LIMIT_KEYS = [
      ['Number of SOQL queries',   'SOQL queries'],
      ['Number of query rows',     'Query rows'],
      ['Number of DML statements', 'DML statements'],
      ['Number of DML rows',       'DML rows'],
      ['Maximum CPU time',         'CPU time'],
      ['Number of callouts',       'Callouts'],
    ];
    const limitRows = LIMIT_KEYS
      .filter(([k]) => p.limits && p.limits[k])
      .map(([k, lbl]) => {
        const lim = p.limits[k];
        const pct = lim.max > 0 ? Math.min(100, Math.round(lim.used / lim.max * 100)) : 0;
        const cls = pct >= 80 ? ' adbg-limit-danger' : (pct >= 50 ? ' adbg-limit-warn' : '');
        return `<div class="adbg-limit-row">
          <span class="adbg-limit-lbl">${lbl}</span>
          <span class="adbg-limit-bar"><span class="adbg-limit-fill${cls}" style="width:${pct}%"></span></span>
          <span class="adbg-limit-val">${lim.used.toLocaleString('en-US')} / ${lim.max.toLocaleString('en-US')}</span>
        </div>`;
      }).join('');
    const limitsBlock = limitRows ? `<div class="adbg-limits">${limitRows}</div>` : '';

    // ── D1: governor-limit proximity alerts ──────────────────────────────
    // The limit block is already parsed into p.limits (used/max). Surface the
    // dangerous ones loudly instead of leaving them as a passive bar: an admin
    // scanning ANALYSIS should SEE "97 of 100 SOQL — one more kills it".
    const limitAlerts = Object.entries(p.limits || {})
      .map(([name, l]) => ({ name, used: l.used, max: l.max,
        pct: l.max > 0 ? Math.round(l.used / l.max * 100) : 0 }))
      .filter(a => a.pct >= 80)
      .sort((a, b) => b.pct - a.pct);
    const peakPct = limitAlerts.length ? limitAlerts[0].pct : 0;
    if (p.id) _logPeak[p.id] = peakPct;   // D1: badge this log's list row
    const limitAlertBlock = limitAlerts.length ? `
      <div class="adbg-limit-alert${peakPct >= 95 ? ' adbg-limit-alert-crit' : ''}">
        <span class="adbg-limit-alert-icon adbg-i" data-i="warn" aria-hidden="true"></span>
        <div class="adbg-limit-alert-body">
          <strong>${peakPct >= 95 ? 'Governor limit almost hit' : 'Governor limit running high'}</strong>
          ${limitAlerts.map(a => `<div class="adbg-limit-alert-row">
            <code>${_esc(a.name)}</code> — <b>${a.used.toLocaleString('en-US')} of ${a.max.toLocaleString('en-US')}</b>
            <span class="adbg-limit-alert-pct">${a.pct}%</span>
          </div>`).join('')}
          <div class="adbg-limit-alert-hint">${peakPct >= 95
            ? 'This transaction is one iteration away from failing — look for a query or DML inside a loop.'
            : 'Headroom is thin; a larger data volume could push this over the limit.'}</div>
        </div>
      </div>` : '';

    // Compact stat chips shown in the collapsed Analysis summary row.
    const chip = (v, l, danger) =>
      `<span class="adbg-chip${danger ? ' adbg-chip-err' : ''}"><b>${v}</b> ${l}</span>`;
    const analysisChips =
      chip(st.soql, 'SOQL') +
      chip(st.dml, 'DML') +
      chip(flows.length, 'Flows') +
      chip(triggers.length, 'Triggers') +
      chip(st.codeUnits, 'Code units') +
      chip(p.errors.length, 'Exceptions', hasErr) +
      (hasLoop ? '<span class="adbg-chip adbg-chip-loop"><span class="adbg-i" data-i="repeat" aria-hidden="true"></span>Recursion</span>' : '');

    detail.innerHTML = `
      <div class="adbg-detail-inner">

        <!-- Compact header — click the title bar to minimize/expand.
             The bar is the single source of op-name + time/size/duration/
             status so it never duplicates the body. The body holds only the
             things the bar doesn't: user, entry point, and the action row. -->
        <div class="adbg-det-hdr" id="adbgDetHdr">
          <div class="adbg-det-hdr-bar" id="adbgDetHdrToggle"
            title="Click to minimize / expand the header">
            <span class="adbg-det-hdr-caret adbg-i" data-i="chevron" aria-hidden="true"></span>
            <span class="adbg-det-hdr-bar-title">${_esc(log.Operation || log.Request || log.Application || 'Unknown operation')}</span>
            ${timeStr   ? `<span class="adbg-det-hdr-bar-meta">${timeStr}</span>` : ''}
            ${kb !== '—'? `<span class="adbg-det-hdr-bar-meta">${kb}</span>` : ''}
            ${dur       ? `<span class="adbg-det-hdr-bar-meta">${dur}</span>` : ''}
            ${log.local ? '<span class="adbg-pill-local" title="Opened from this computer — it is not one of the org\'s logs, and the list on the left does not hold it">local file</span>' : ''}
            ${log.Status && log.Status !== 'Success'
                ? `<span class="adbg-pill-fail">${_esc(log.Status)}</span>` : ''}
          </div>
          <div class="adbg-det-hdr-body">
            ${log.LogUser?.Name
                ? `<div class="adbg-det-user"><span class="adbg-i" data-i="user" aria-hidden="true"></span>${_esc(log.LogUser.Name)}${
                    // C5b: "automation behaves differently for THIS user"
                    // debugging usually ends in a permissions diff — jump to
                    // Copy Permissions with this user prefilled as the source.
                    _xlink('copy-perms', 'Permissions',
                      `Inspect or compare ${log.LogUser.Name}'s profile, permission sets & groups in the Copy Permissions tool`,
                      log.LogUser.Name)}</div>` : ''}
            ${p.entryPoint ? `<div class="adbg-det-entry"><span class="adbg-i" data-i="chevron" aria-hidden="true"></span>Entry point: <code>${_esc(p.entryPoint)}</code></div>` : ''}
            <!-- Six equally-loud brand-blue buttons gave the primary no
                 dominance and could not fit one row in an 800px popup. Now:
                 one filled primary, two labelled exports, then the three
                 view-manipulation controls as icon buttons (each with a real
                 aria-label, so nothing is announced as "button"). -->
            <div class="adbg-det-actions">
              <button class="btn btn-primary btn-sm"   id="adbgCopyReportBtn" data-adbg-icon="copy"
                title="Copy the analysis report to the clipboard">Copy Report</button>
              <button class="btn btn-secondary btn-sm" id="adbgDlReportBtn" data-adbg-icon="doc"
                title="Download the ANALYSIS as a Markdown file — the parsed report you see here (SOQL, DML, limits, errors), readable anywhere">Report .md</button>
              <button class="btn btn-secondary btn-sm" id="adbgDlBtn" data-adbg-icon="download"
                title="Download the ORIGINAL untouched Salesforce log (.log) — exactly what the org returned, for sharing or other log tools">Raw .log</button>
              <button class="btn btn-secondary btn-sm" id="adbgReplayBtn"
                title="Step through this log like a debugger, in a new tab: forward, back, over, out, the call stack, the variables and what changed, breakpoints. Variables need a log taken at the FINEST level for Apex code.">Replay</button>
              <span class="adbg-bar-sep" aria-hidden="true"></span>
              <button class="btn btn-secondary btn-sm adbg-btn-icon" id="adbgCollapseAllBtn"
                data-adbg-icon="expand" aria-label="Collapse all sections"
                title="Collapse all expandable sections in this view"></button>
              <button class="btn btn-secondary btn-sm adbg-btn-icon" id="adbgFullLogBtn"
                data-adbg-icon="fullscreen" aria-label="Fullscreen log"
                title="Hide the trace summary panel — give the log viewer the entire screen"></button>
              <button class="btn btn-secondary btn-sm adbg-btn-icon" id="adbgNewTabBtn"
                data-adbg-icon="popout" aria-label="Open this log in a new tab"
                title="Open this log in a new browser tab with all search/filter/goto controls"></button>
            </div>
          </div>
        </div>

        <!-- Embedded analysis — collapsible; collapsed by default so the log
             gets the screen. Collapsed state still shows the compact chips. -->
        <details class="adbg-analysis">
          <summary class="adbg-analysis-sum">
            <span class="adbg-analysis-title"><span class="adbg-i" data-i="chart" aria-hidden="true"></span>Analysis</span>
            <span class="adbg-analysis-chips">${analysisChips}</span>
          </summary>
          <div class="adbg-analysis-body">

        <!-- D1: governor-limit proximity alert (loud, above everything) -->
        ${limitAlertBlock}

        <!-- Transaction summary -->
        <div class="adbg-section">
          ${statGrid}
          ${limitsBlock}
        </div>

        <!-- D3: execution timeline — where the wall time went -->
        ${(p.timeline || []).length ? (() => {
          const top = p.timeline.slice(0, 5);
          const maxMs = top[0].ms || 1;
          const fmt = ms => ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : Math.round(ms) + 'ms';
          const icon = t => _ICON(t === 'flow' ? 'flow' : t === 'method' ? 'code' : 'bolt');
          return `
          <div class="adbg-section">
            <div class="adbg-sec-hdr"><span class="adbg-i" data-i="clock" aria-hidden="true"></span>Where the time went
              <span class="adbg-cnt-badge">top ${top.length}</span>
            </div>
            ${top.map(u => `
              <div class="adbg-time-row" title="${_esc(u.label)} — ${fmt(u.ms)} total across ${u.count} execution(s)">
                <span class="adbg-time-lbl">${icon(u.type)} ${_esc(u.label.length > 58 ? u.label.slice(0, 58) + '…' : u.label)}</span>
                <span class="adbg-time-bar"><span class="adbg-time-fill" style="width:${Math.max(2, Math.round(u.ms / maxMs * 100))}%"></span></span>
                <span class="adbg-time-val">${fmt(u.ms)}${u.count > 1 ? ` <em>×${u.count}</em>` : ''}</span>
              </div>`).join('')}
            ${p.timeline.length > 5 ? `
              <details class="adbg-time-more"><summary>…${p.timeline.length - 5} more timed units</summary>
                ${p.timeline.slice(5).map(u => `
                  <div class="adbg-time-row">
                    <span class="adbg-time-lbl">${icon(u.type)} ${_esc(u.label.length > 58 ? u.label.slice(0, 58) + '…' : u.label)}</span>
                    <span class="adbg-time-val">${fmt(u.ms)}${u.count > 1 ? ` <em>×${u.count}</em>` : ''}</span>
                  </div>`).join('')}
              </details>` : ''}
          </div>`;
        })() : ''}

        <!-- D2: repeated-query (N+1) detector -->
        ${(() => {
          const repeats = Object.entries(p.soqlShapes || {})
            .filter(([, s]) => s.count >= 5)
            .sort((a, b) => b[1].count - a[1].count);
          if (!repeats.length) return '';
          return `
          <div class="adbg-section">
            <div class="adbg-sec-hdr"><span class="adbg-i" data-i="repeat" aria-hidden="true"></span>Repeated queries
              <span class="adbg-cnt-badge adbg-cnt-err">${repeats.length}</span>
            </div>
            <div class="adbg-nplus-hint">The same query shape ran many times in one transaction — the classic
              query-inside-a-loop pattern that burns the SOQL governor limit. Bulkify: query once before the loop.</div>
            ${repeats.map(([shape, s]) => `
              <div class="adbg-nplus-row adbg-err-jump" data-err-line="${s.firstLine}" title="Jump to the first execution (line ${s.firstLine})">
                <span class="adbg-nplus-count">×${s.count}</span>
                <code class="adbg-nplus-q">${_esc(s.sample.length > 90 ? s.sample.slice(0, 90) + '…' : s.sample)}</code>
                <span class="adbg-nplus-rows">${s.rows} row${s.rows === 1 ? '' : 's'} total${s.count ? ` (~${(s.rows / s.count).toFixed(1)}/query)` : ''}</span>
              </div>`).join('')}
          </div>`;
        })()}

        <!-- Recursion / loop banner -->
        ${hasLoop ? `
          <div class="adbg-loop-banner">
            <span class="adbg-loop-icon adbg-i" data-i="repeat" aria-hidden="true"></span>
            <div>
              <strong>Recursion / Loop Detected</strong>
              <div class="adbg-loop-items">
                ${p.recursions.map(r => `
                  <div class="adbg-loop-item adbg-loop-jump" role="button" tabindex="0" data-loop-type="${r.type}" data-loop-name="${_esc(r.name)}"
                       title="Shows where it started again, in the call tree">
                    ${_ICON(r.type === 'flow' ? 'flow' : 'bolt')}
                    <strong>${_esc(r.name)}</strong>
                    — ran <strong>${r.count}×</strong>
                    ${r.depth > 0
                        ? `and triggered <em>itself</em> while already running (nesting depth: ${r.depth})`
                        : `in a single transaction — possible cascade loop`}
                  </div>`).join('')}
              </div>
            </div>
          </div>` : ''}

        <!-- Flows -->
        ${flows.length ? `
          <div class="adbg-section">
            <div class="adbg-sec-hdr"><span class="adbg-i" data-i="flow" aria-hidden="true"></span>Flows <span class="adbg-cnt-badge">${flows.length}</span></div>
            ${flows.map(([name, info]) => `
              <div class="adbg-auto-row${info.recursed ? ' adbg-auto-loop' : ''}">
                <span class="adbg-auto-name">${_esc(name)}</span>
                ${info.recordTriggered ? '<span class="adbg-tag-rt">RECORD-TRIGGERED</span>' : ''}
                ${info.parents?.length ? `<span class="adbg-tag-sub" title="Sub-flow called by ${_esc(info.parents.join(', '))}">SUB-FLOW</span>` : ''}
                <span class="adbg-auto-count">${info.count}×</span>
                ${info.faulted   ? '<span class="adbg-tag-fault"><span class="adbg-i" data-i="warn" aria-hidden="true"></span>Fault</span>'  : ''}
                ${info.recursed  ? '<span class="adbg-tag-loop">LOOP</span>'       : ''}
                ${
                  // C5b: jump links (the Deps link went with the Dependencies fold, 2026-11-22).
                  // Flow Access only for flows that could be screen flows —
                  // that tab manages Screen Flows only, so a RECORD-TRIGGERED
                  // flow would just dead-end into an empty filter; Flows
                  // (version cleaner) for faulted flows, where remediation
                  // (inspect versions / deactivate a bad one) lives.
                  ''}
                ${!info.recordTriggered
                  ? _xlink('flow-access', 'Access',
                      'See who can run this flow in the Flow Access tool (screen flows only) — list prefiltered to this name', name)
                  : ''}
                ${info.faulted
                  ? _xlink('flows', 'Flows',
                      'This flow faulted — inspect, back up, or clean its versions in the Flows tool (list prefiltered to this name)', name)
                  : ''}
              </div>
              ${(info.triggeringObjects?.length || info.parents?.length) ? `
                <div class="adbg-auto-sub">
                  ${info.triggeringObjects?.length ? `Triggered by: ${_esc(info.triggeringObjects.join(', '))}` : ''}
                  ${info.parents?.length ? `${info.triggeringObjects?.length ? ' · ' : ''}Called by: ${_esc(info.parents.join(', '))}` : ''}
                </div>` : ''}
              ${(info.path || []).length ? `
                <details class="adbg-flow-path">
                  <summary><span class="adbg-i" data-i="compass" aria-hidden="true"></span>path taken — ${info.path.length} step${info.path.length === 1 ? '' : 's'}${info.path.truncated ? ' (first 80)' : ''}</summary>
                  <div class="adbg-flow-path-crumbs">
                    ${info.path.map(s => `<span class="adbg-fp-step${/decision/i.test(s.t) ? ' adbg-fp-decision' : ''}${/loop/i.test(s.t) ? ' adbg-fp-loop' : ''}" title="${_esc(s.t)}">${_esc(s.n)}${s.c > 1 ? `<b>×${s.c}</b>` : ''}</span>`).join('<span class="adbg-fp-arrow adbg-i" data-i="chevron" aria-hidden="true"></span>')}
                  </div>
                  <div class="adbg-fp-hint">Decisions are highlighted; ×N = loop iterations. Needs the Workflow category at FINER+ (Flows Only / Flows + Apex profiles).</div>
                </details>` : ''}`).join('')}
          </div>` : ''}

        <!-- Apex Triggers -->
        ${triggers.length ? `
          <div class="adbg-section">
            <div class="adbg-sec-hdr"><span class="adbg-i" data-i="bolt" aria-hidden="true"></span>Apex Triggers <span class="adbg-cnt-badge">${triggers.length}</span></div>
            ${triggers.map(([name, info]) => `
              <div class="adbg-auto-row${info.count > 1 ? ' adbg-auto-loop' : ''}">
                <span class="adbg-auto-name">${_esc(name)}</span>
                ${info.operations?.length ? `<span class="adbg-tag-op">${_esc(info.operations.join(', '))}</span>` : ''}
                <span class="adbg-auto-count">${info.count}×</span>
                ${info.count > 1 ? '<span class="adbg-tag-loop">MULTI</span>' : ''}
              </div>`).join('')}
          </div>` : ''}

        <!-- Process Builder -->
        ${procs.length ? `
          <div class="adbg-section">
            <div class="adbg-sec-hdr"><span class="adbg-i" data-i="list" aria-hidden="true"></span>Process Builder <span class="adbg-cnt-badge">${procs.length}</span></div>
            ${procs.map(([name, info]) => `
              <div class="adbg-auto-row">
                <span class="adbg-auto-name">${_esc(name)}</span>
                <span class="adbg-auto-count">${info.count}×</span>
              </div>`).join('')}
          </div>` : ''}

        <!-- Workflow Rules -->
        ${wfRules.length ? `
          <div class="adbg-section">
            <div class="adbg-sec-hdr"><span class="adbg-i" data-i="gear" aria-hidden="true"></span>Workflow Rules <span class="adbg-cnt-badge">${wfRules.length}</span></div>
            ${wfRules.map(([name, info]) => `
              <div class="adbg-auto-row">
                <span class="adbg-auto-name">${_esc(name)}</span>
                <span class="adbg-auto-count">${info.count}×</span>
              </div>`).join('')}
          </div>` : ''}

        <!-- Nothing found -->
        ${!hasAny ? `
          <div class="adbg-section">
            <div class="adbg-detail-none">
              No Flows, Apex Triggers, Process Builder or Workflow Rules ran in this transaction.<br>
              <small>${st.soql || st.dml || st.codeUnits
                ? 'The transaction did run database operations / Apex (see summary above).'
                : 'This looks like a lightweight request (e.g. a page or component load).'}
              For more detail, capture with the <strong>Full Debug</strong> profile.</small>
            </div>
          </div>` : ''}

        <!-- Exceptions — D5: each row jumps the viewer to its log line -->
        ${hasErr ? `
          <div class="adbg-section">
            <div class="adbg-sec-hdr"><span class="adbg-i" data-i="alert" aria-hidden="true"></span>Exceptions
              <span class="adbg-cnt-badge adbg-cnt-err">${p.errors.length}</span>
            </div>
            ${p.errors.slice(0, 8).map(e =>
              `<div class="adbg-err-row${e.fatal ? ' adbg-err-row-fatal' : ''} adbg-err-jump"
                    data-err-line="${e.line || ''}"
                    title="${e.line ? 'Jump to line ' + e.line + ' in the log' : ''}">
                ${e.fatal ? '<span class="adbg-err-tag">FATAL</span>' : ''}
                ${sftkEscLogLine(e.msg) /* raw log text — see _oneLogLine */}
                ${e.line ? `<span class="adbg-err-goto">line ${e.line}</span>` : ''}
              </div>`
            ).join('')}
            ${p.errors.length > 8
                ? `<div class="adbg-err-more">…and ${p.errors.length - 8} more</div>` : ''}
          </div>` : ''}

          </div><!-- /adbg-analysis-body -->
        </details>

        <!-- Execution — the call tree and the flame graph (apex-log-tree.js, apex-log-exec.js). Built when this
             is opened for the first time, never before: a log that is only read pays nothing for it. -->
        <details class="adbg-analysis adbg-exec" id="adbgExec">
          <summary class="adbg-analysis-sum">
            <span class="adbg-analysis-title"><span class="adbg-i" data-i="clock" aria-hidden="true"></span>Execution</span>
            <span class="adbg-exec-hint">call tree and flame graph — what ran inside what, and for how long</span>
          </summary>
          <div class="adbg-exec-body" id="adbgExecBody"></div>
        </details>

        <!-- Log content — fills the whole remaining right side. Collapsible
             via the title bar so the user can minimize it (and expand the
             analysis) when they want. -->
        <div class="adbg-logsec" id="adbgLogsec">
          <div class="adbg-log-title-bar" id="adbgLogToggle" title="Click to minimize / expand the log">
            <span class="adbg-log-caret adbg-i" data-i="chevron" aria-hidden="true"></span>
            <span class="adbg-i" data-i="doc" aria-hidden="true"></span>Log Content
            <span class="adbg-cnt-badge">${(p.stats?.lines || 0).toLocaleString('en-US')} lines</span>
          </div>
          <div class="adbg-sec-hdr adbg-log-hdr">
            <input type="number" id="adbgLogGoto" class="adbg-log-goto" placeholder="Go to line #" min="1">

            <!-- Notepad++-style search row: query + options + match nav -->
            <div class="adbg-log-search-row">
              <input type="text" id="adbgLogSearch" class="adbg-log-search"
                placeholder="Find in log (Ctrl+F)… Enter = next, Shift+Enter = prev"
                autocomplete="off">
              <label class="adbg-log-search-opt" title="Match case — e.g. searching 'Account' finds Account but NOT ACCOUNT_TRIGGER; off, 'soql' also finds SOQL_EXECUTE_BEGIN">
                <input type="checkbox" id="adbgLogCase"> Aa
              </label>
              <label class="adbg-log-search-opt" title="Regex search — e.g. 'SOQL|DML' finds lines with either word; 'LIMIT.*100' finds LIMIT followed by 100 on the same line; off, text matches literally">
                <input type="checkbox" id="adbgLogRegex"> .*
              </label>
              <label class="adbg-log-search-opt" title="Whole word — e.g. 'Case' finds the Case object but NOT CaseNumber or uppercase(); off, it matches inside words too">
                <input type="checkbox" id="adbgLogWord"> W
              </label>
              <span class="adbg-log-search-count" id="adbgLogSearchCount" title="Match navigation">—</span>
              <button class="adbg-log-search-btn" id="adbgLogSearchPrev" title="Previous match (Shift+Enter)" aria-label="Previous match"><span class="adbg-i" data-i="arrow-up" aria-hidden="true"></span></button>
              <button class="adbg-log-search-btn" id="adbgLogSearchNext" title="Next match (Enter)" aria-label="Next match"><span class="adbg-i" data-i="arrow-down" aria-hidden="true"></span></button>
            </div>

            <input type="text" id="adbgLogFilter" class="adbg-log-filter" placeholder="Filter to matching lines only…">

            <!-- D4: one-click category filters (composable with the text filter) -->
            <div class="adbg-log-cats" id="adbgLogCats">
              ${[['', 'All', ''], ['debug', 'Debug', 'speech'], ['soqldml', 'SOQL/DML', 'database'],
                 ['errors', 'Errors', 'alert'], ['nonoise', 'Hide noise', 'mute']].map(([c, lbl, ic], i) =>
                `<button class="adbg-log-cat${i === 0 ? ' adbg-log-cat-on' : ''}" data-cat="${c}">${ic ? _ICON(ic) : ''}${lbl}</button>`).join('')}
              <!-- Text size, at the right end of this row, named (owner 2026-11-21). No inline onclick: MV3 pages
                   block inline handlers (CSP); the buttons are wired by id. -->
              <span class="adbg-log-fontctl" role="group" aria-label="Text size of the log">
                <span class="adbg-log-fontlbl">Text size</span>
                <button class="adbg-log-font-btn" id="adbgLogFontDown" title="Smaller text" aria-label="Smaller text">A−</button>
                <button class="adbg-log-font-btn" id="adbgLogFontReset" title="Reset text size" aria-label="Reset text size">A</button>
                <button class="adbg-log-font-btn" id="adbgLogFontUp" title="Larger text" aria-label="Larger text">A+</button>
              </span>
            </div>
          </div>
          <div class="adbg-log-view" id="adbgLogView">${_renderLogLines(p.raw || '')}</div>
        </div>

      </div>`;

    document.getElementById('adbgDlBtn')?.addEventListener('click', () => _downloadRaw(p.id));
    document.getElementById('adbgCopyReportBtn')?.addEventListener('click', e => _copyReport(p, e.currentTarget));
    document.getElementById('adbgDlReportBtn')?.addEventListener('click', () => _downloadReport(p));
    document.getElementById('adbgNewTabBtn')?.addEventListener('click', e => _openLogInNewTab(p, e.currentTarget));
    // Owner 2026-12-12, in front of this toolbar with a FINEST log open: "where is the replay?" It was only behind the
    // icon that opens the log in a new tab. Its own button opens that tab with Replay already on.
    document.getElementById('adbgReplayBtn')?.addEventListener('click', e => _openLogInNewTab(p, e.currentTarget, true));

    // ── Execution: the tree is built and the views mounted the first time the section opens ──
    if (_exec) { try { _exec.destroy(); } catch (_) {} _exec = null; }
    const execEl = document.getElementById('adbgExec');
    const execOpen = () => {
      const body = document.getElementById('adbgExecBody');
      if (!body || _exec) return _exec;
      if (!p.tree) {
        p.tree = sftkLogTreeMeasure(sftkLogTreeBuild(p.raw || ''));
        p.treeLoops = sftkLogTreeRecursion(p.tree);   // marks the units the Recursion / Loop detection lists
      }
      _exec = sftkExecMount(body, p.tree, { gotoLine: n => {
        document.getElementById('adbgLogsec')?.classList.remove('adbg-logsec-collapsed');
        _logViewGoto(n);
      } });
      return _exec;
    };
    execEl?.addEventListener('toggle', () => { if (execEl.open) execOpen(); });
    // a line of the Recursion banner → where it started again, in the call tree
    const loopJump = row => {
      if (!execEl) return;
      execEl.open = true;
      const ex = execOpen();
      if (!ex) return;
      ex.showTab('tree');
      const nd = sftkLogTreeFindLoop(p.tree, row.dataset.loopType, row.dataset.loopName);
      if (nd) ex.showPath(sftkLogTreePathTo(nd));
      execEl.scrollIntoView({ block: 'start' });
    };
    document.getElementById('adbgDetail')?.querySelectorAll('.adbg-loop-jump').forEach(row => {
      row.addEventListener('click', () => loopJump(row));
      row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); loopJump(row); } });
    });

    // If a cross-log search is active, pre-fill the in-log search box and run
    // it so the user can immediately step through the matches in this log.
    if (_xSearchQuery) {
      const inp = document.getElementById('adbgLogSearch');
      if (inp) {
        inp.value = _xSearchQuery;
        // Defer to after our event wiring at the bottom of _renderDetail
        // hooks the input → that wiring uses 140ms debounce, so just dispatch.
        setTimeout(() => inp.dispatchEvent(new Event('input', { bubbles: true })), 0);
      }
    }

    // Collapse / Expand all <details> sections in the trace detail panel.
    // Useful when ANALYSIS is open with lots of children and you just want to
    // skim the log content. Toggles between "all open" and "all closed".
    document.getElementById('adbgCollapseAllBtn')?.addEventListener('click', e => {
      const detail = document.getElementById('adbgDetail');
      if (!detail) return;
      const allDetails = [...detail.querySelectorAll('details')];
      if (!allDetails.length) return;
      const anyOpen = allDetails.some(d => d.open);
      // If anything is open → close everything. If nothing is open → expand everything.
      allDetails.forEach(d => { d.open = !anyOpen; });
      // Icon-only button: its state lives in the accessible name + tooltip,
      // not in a text node (which would break the 28px square).
      const label = anyOpen ? 'Expand all sections' : 'Collapse all sections';
      e.currentTarget.setAttribute('aria-label', label);
      e.currentTarget.title = label;
    });

    // Fullscreen log — hide everything in .adbg-detail-inner EXCEPT the
    // log content section, giving the log viewer the entire panel height.
    // Toggles back when clicked again. We move the action toolbar (with this
    // button) above the log section using a CSS body-class so the user can
    // always click "Exit fullscreen".
    document.getElementById('adbgFullLogBtn')?.addEventListener('click', e => {
      const detail = document.getElementById('adbgDetail');
      if (!detail) return;
      const isFull = detail.classList.toggle('adbg-detail-fulllog');
      e.currentTarget.setAttribute('aria-label',
        isFull ? 'Exit fullscreen log (Esc)' : 'Fullscreen log');
      e.currentTarget.title = isFull
        ? 'Restore the trace summary panel — or press Esc'
        : 'Hide the trace summary panel — give the log viewer the entire screen';
      // In fullscreen, the log view should never be collapsed, and the
      // search box gets focus so the user can start typing immediately.
      if (isFull) {
        document.getElementById('adbgLogsec')?.classList.remove('adbg-logsec-collapsed');
        setTimeout(() => document.getElementById('adbgLogSearch')?.focus(), 0);
      }
    });

    // Esc exits fullscreen-log mode (comfortable code search: enter
    // fullscreen, search/scroll, hit Esc to return). Registered once per
    // detail render; harmless if fullscreen isn't active.
    if (!window._adbgEscBound) {
      window._adbgEscBound = true;
      document.addEventListener('keydown', ev => {
        if (ev.key !== 'Escape') return;
        const d = document.getElementById('adbgDetail');
        if (d?.classList.contains('adbg-detail-fulllog')) {
          d.classList.remove('adbg-detail-fulllog');
          const btn = document.getElementById('adbgFullLogBtn');
          if (btn) {
            btn.setAttribute('aria-label', 'Fullscreen log');
            btn.title = 'Hide the trace summary panel — give the log viewer the entire screen';
          }
        }
      });
    }

    // Log section minimize / expand — click the title bar to collapse the
    // search + log view down to just the bar, freeing space for Analysis.
    document.getElementById('adbgLogToggle')?.addEventListener('click', (e) => {
      // Ignore clicks born inside the font controls (incl. their gaps) —
      // adjusting text size must never collapse the log.
      if (e.target.closest('.adbg-log-fontctl')) return;
      const sec = document.getElementById('adbgLogsec');
      if (!sec) return;
      const collapsed = sec.classList.toggle('adbg-logsec-collapsed');
      const caret = sec.querySelector('.adbg-log-caret');
      if (caret) caret.classList.toggle('adbg-caret-closed', collapsed);
    });

    // ── Log font-size controls ──────────────────────────────
    // Lets the user scale the log text (esp. handy in fullscreen). The
    // chosen size persists across logs + sessions via localStorage.
    _applyLogFontSize();   // apply the stored size to the freshly-rendered view
    document.getElementById('adbgLogFontDown') ?.addEventListener('click', (e) => { e.stopPropagation(); _bumpLogFont(-1); });
    document.getElementById('adbgLogFontUp')   ?.addEventListener('click', (e) => { e.stopPropagation(); _bumpLogFont(+1); });
    document.getElementById('adbgLogFontReset')?.addEventListener('click', (e) => { e.stopPropagation(); _bumpLogFont(0); });

    // Detail header minimize / expand — click the title bar to collapse the
    // entire upper section (meta + op + user + entry-point + buttons AND
    // the Analysis section), leaving just the title bar + the log content.
    // The bar still shows op + time + duration + status so you keep the key
    // context at a glance. Re-click to restore everything.
    document.getElementById('adbgDetHdrToggle')?.addEventListener('click', () => {
      const hdr = document.getElementById('adbgDetHdr');
      const inner = hdr?.closest('.adbg-detail-inner');
      if (!hdr) return;
      const collapsed = hdr.classList.toggle('adbg-det-hdr-collapsed');
      // Mirror the state on the inner wrapper so we can also hide the
      // analysis section (which is a sibling of the header, not a child).
      inner?.classList.toggle('adbg-detail-min', collapsed);
      // Close the <details class="adbg-analysis"> if it's currently open
      // (so re-expanding doesn't reveal a half-open state).
      const analysis = inner?.querySelector('.adbg-analysis');
      if (analysis && collapsed) analysis.open = false;
      const caret = hdr.querySelector('.adbg-det-hdr-caret');
      if (caret) caret.classList.toggle('adbg-caret-closed', collapsed);
    });

    // ── Log viewer: chunked scroll-load + filter + goto ──
    const logView   = document.getElementById('adbgLogView');
    const logFilter = document.getElementById('adbgLogFilter');
    const logGoto   = document.getElementById('adbgLogGoto');
    if (logView) {
      // Load the next chunk when the user scrolls near the bottom.
      logView.addEventListener('scroll', () => {
        if (logView.scrollTop + logView.clientHeight >= logView.scrollHeight - 240) {
          _logViewAppendChunk();
        }
      });
    }
    if (logFilter) {
      let _ft = null;
      logFilter.addEventListener('input', () => {
        clearTimeout(_ft);
        _ft = setTimeout(() => _logViewFilter(logFilter.value.trim()), 160);
      });
    }

    // ── D4: category filter chips ───────────────────────────────────
    document.getElementById('adbgLogCats')?.addEventListener('click', e => {
      const btn = e.target.closest('.adbg-log-cat');
      if (!btn) return;
      document.querySelectorAll('#adbgLogCats .adbg-log-cat')
        .forEach(b => b.classList.toggle('adbg-log-cat-on', b === btn));
      _logViewSetCat(btn.dataset.cat);
    });

    // ── D5: exception jump-list — click a row → jump the viewer to its line ──
    document.getElementById('adbgDetail')?.querySelectorAll('.adbg-err-jump').forEach(row => {
      const line = parseInt(row.dataset.errLine, 10);
      if (!line) return;
      row.addEventListener('click', () => {
        document.getElementById('adbgLogsec')?.classList.remove('adbg-logsec-collapsed');
        _logViewGoto(line);
      });
    });

    // ── D5: opening a log with a FATAL error auto-scrolls to the first one ──
    const firstFatal = (_bodyCache[p.id]?.errors || p.errors || []).find(e => e.fatal && e.line);
    if (firstFatal) setTimeout(() => _logViewGoto(firstFatal.line), 300);
    if (logGoto) {
      const go = () => {
        const v = parseInt(logGoto.value, 10);
        if (v >= 1) _logViewGoto(v);
      };
      logGoto.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      logGoto.addEventListener('change', go);
    }

    // ── Notepad++-style search ──────────────────────────────────────
    // Highlights all matches across the whole log (not just rendered chunks),
    // shows "N of M" counter, and lets the user step through matches with
    // ↑/↓ buttons or Enter / Shift+Enter. Ctrl+F focuses the search box.
    const sInp   = document.getElementById('adbgLogSearch');
    const sCase  = document.getElementById('adbgLogCase');
    const sRegex = document.getElementById('adbgLogRegex');
    const sWord  = document.getElementById('adbgLogWord');
    const sCnt   = document.getElementById('adbgLogSearchCount');
    const sPrev  = document.getElementById('adbgLogSearchPrev');
    const sNext  = document.getElementById('adbgLogSearchNext');
    if (sInp) {
      const run = () => {
        clearTimeout(_searchTmr);
        _searchTmr = setTimeout(() => _runLogSearch({
          query:        sInp.value,
          caseSensitive: !!sCase?.checked,
          regex:         !!sRegex?.checked,
          wholeWord:     !!sWord?.checked,
        }), 140);
      };
      sInp.addEventListener('input', run);
      [sCase, sRegex, sWord].forEach(el => el?.addEventListener('change', run));
      sInp.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          _stepLogSearchMatch(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
          sInp.value = '';
          _runLogSearch({ query: '' });
        }
      });
      sPrev?.addEventListener('click', () => _stepLogSearchMatch(-1));
      sNext?.addEventListener('click', () => _stepLogSearchMatch(1));
    }
    // Global Ctrl+F → focus the search input (browser's own find dialog is
    // less useful here because matches in unrendered chunks would be invisible).
    if (!_ctrlFHooked) {
      _ctrlFHooked = true;
      document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          const inp = document.getElementById('adbgLogSearch');
          if (inp) { e.preventDefault(); inp.focus(); inp.select(); }
        }
      });
    }
  }

  // ── Search state + implementation ──────────────────────────────────
  let _searchTmr     = null;
  let _ctrlFHooked   = false;
  let _searchState   = null; // { regex, matches:[{ln,start,end}], idx, query }

  function _runLogSearch(opts) {
    const st   = _logViewState;
    const view = document.getElementById('adbgLogView');
    const cntE = document.getElementById('adbgLogSearchCount');
    if (!st || !view) return;
    // Clear any previous highlights
    view.querySelectorAll('.adbg-log-search-hit').forEach(el => {
      const t = document.createTextNode(el.textContent);
      el.parentNode?.replaceChild(t, el);
    });
    view.querySelectorAll('.adbg-log-line-search-cur').forEach(el =>
      el.classList.remove('adbg-log-line-search-cur'));

    if (!opts.query) {
      _searchState = null;
      if (cntE) cntE.textContent = '—';
      return;
    }

    // Build the regex used for matching
    let re;
    try {
      let pat = opts.query;
      if (!opts.regex) {
        pat = pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
      if (opts.wholeWord) pat = `\\b(?:${pat})\\b`;
      re = new RegExp(pat, opts.caseSensitive ? 'g' : 'gi');
    } catch (err) {
      if (cntE) { cntE.textContent = 'regex err'; cntE.title = err.message; }
      return;
    }

    // Scan ALL lines (not just rendered ones) and collect match positions.
    const cap = 5000; // upper bound to keep things responsive on giant logs
    const matches = [];
    for (let i = 0; i < st.lines.length && matches.length < cap; i++) {
      const line = st.lines[i];
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line)) !== null) {
        matches.push({ ln: i, start: m.index, end: m.index + m[0].length });
        if (m[0].length === 0) re.lastIndex++; // avoid zero-width infinite loop
        if (matches.length >= cap) break;
      }
    }

    _searchState = { matches, idx: 0, query: opts.query, opts };
    if (cntE) cntE.textContent = matches.length ? `1 / ${matches.length}` : '0 matches';

    // Render highlights inside whatever's currently in the DOM, then jump to first match.
    _paintSearchHighlights();
    if (matches.length) _stepLogSearchMatch(0);
  }

  // Paint search hits into the currently-rendered log lines. Matches in
  // not-yet-loaded chunks become visible only when those chunks are scrolled
  // into view — same trade-off as the existing filter.
  function _paintSearchHighlights() {
    const view = document.getElementById('adbgLogView');
    const st   = _searchState;
    if (!view || !st || !st.matches.length) return;
    // Group matches by line for O(matches) work instead of O(lines × matches)
    const byLine = new Map();
    for (const m of st.matches) {
      if (!byLine.has(m.ln)) byLine.set(m.ln, []);
      byLine.get(m.ln).push(m);
    }
    for (const [ln, ms] of byLine) {
      const lineEl = view.querySelector(`.adbg-log-line[data-ln="${ln}"] .adbg-ln-txt`);
      if (!lineEl) continue; // line not rendered yet
      // Match offsets were computed against the RAW line (search loop above)
      // — the DOM text now carries the DML op pill prefix, so slicing
      // textContent would shift every offset on DML lines AND destroy the
      // pill on rebuild (QA sweep 2026-08-10). Slice the raw line; keep the
      // pill element and re-attach it after the rebuild.
      const pill = lineEl.querySelector('.adbg-op');
      const text = (_logViewState && _logViewState.lines[ln] != null)
        ? _logViewState.lines[ln] : lineEl.textContent;
      // Build a fragment with <span> highlights at each match span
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

  // Move to match `idx + delta`, wrapping around. Ensures the target line is
  // rendered (forces chunk-loading), scrolls to it, and updates the counter.
  function _stepLogSearchMatch(delta) {
    const view = document.getElementById('adbgLogView');
    const st   = _searchState;
    const cntE = document.getElementById('adbgLogSearchCount');
    if (!view || !st || !st.matches.length) return;
    st.idx = ((st.idx + delta) % st.matches.length + st.matches.length) % st.matches.length;
    const m = st.matches[st.idx];

    // Render everything up to the target line in one DOM insertion
    _logViewEnsureShown(m.ln);
    // Re-paint highlights now that more lines may be present
    _paintSearchHighlights();

    view.querySelectorAll('.adbg-log-line-search-cur').forEach(el =>
      el.classList.remove('adbg-log-line-search-cur'));
    const lineEl = view.querySelector(`.adbg-log-line[data-ln="${m.ln}"]`);
    if (lineEl) {
      lineEl.classList.add('adbg-log-line-search-cur');
      lineEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    if (cntE) cntE.textContent = `${st.idx + 1} / ${st.matches.length}`;
  }

  // ── Human-readable report builder ─────────────────────────
  // Produces a clean Markdown summary of the transaction — safe to paste into
  // a ticket, PR description, commit message, or Slack. Explains what each
  // automation did, surfaces every exception, and spells out recursion.
  function _buildReport(p) {
    const log   = p.meta || {};
    const L     = [];
    const dur   = log.DurationMilliseconds;
    const durS  = dur != null
      ? (dur >= 1000 ? (dur / 1000).toFixed(2) + 's' : dur + 'ms') : '—';
    const time  = log.StartTime ? new Date(log.StartTime).toLocaleString() : 'Unknown time';

    L.push('# Salesforce Automation Debug Report');
    L.push('');
    L.push(`- **Operation:** ${log.Operation || log.Request || log.Application || 'Unknown'}`);
    if (p.entryPoint)       L.push(`- **Entry point:** ${p.entryPoint}`);
    L.push(`- **Time:** ${time}`);
    if (log.LogUser?.Name)  L.push(`- **User:** ${log.LogUser.Name}`);
    L.push(`- **Duration:** ${durS}`);
    if (log.LogLength)      L.push(`- **Log size:** ${(log.LogLength / 1024).toFixed(1)} KB`);
    L.push(`- **Status:** ${log.Status || 'Unknown'}`);
    L.push('');

    const hasLoop = p.recursions.length > 0;
    const hasErr  = p.errors.length > 0;

    // ── Verdict ──
    if (hasLoop || hasErr) {
      L.push('## Issues Found');
      if (hasLoop) L.push(`- Recursion / loop detected in ${p.recursions.length} automation(s).`);
      if (hasErr)  L.push(`- ${p.errors.length} exception(s) thrown during this transaction.`);
    } else if (p.cuts) {
      // 2026-12-20: a log Salesforce cut for size said "nothing detected" although the exception and the limits are
      // written at the END of a log, in the part that is missing.
      L.push('## Log is incomplete: no recursion or exception in the part that was kept');
      L.push(`- Salesforce left out part of this log ${p.cuts} time${p.cuts === 1 ? '' : 's'} (it does that above its size limit). An exception or a limit in the missing part is not shown here.`);
      L.push('- To get the whole log: trace again with a lower debug level (for example Apex Code at DEBUG instead of FINEST).');
    } else {
      L.push('## No recursion or exceptions detected');
    }
    L.push('');

    // ── Transaction summary ──
    const st = p.stats || {};
    L.push('## Transaction Summary');
    L.push(`- SOQL queries: ${st.soql || 0}${st.soqlRows ? ` (${st.soqlRows} rows)` : ''}`);
    L.push(`- DML statements: ${st.dml || 0}${st.dmlRows ? ` (${st.dmlRows} rows)` : ''}`);
    L.push(`- Code units: ${st.codeUnits || 0}`);
    if (st.callouts)        L.push(`- Callouts: ${st.callouts}`);
    if (st.validationFails) L.push(`- Validation rule failures: ${st.validationFails}`);
    if (p.limits && Object.keys(p.limits).length) {
      Object.entries(p.limits).forEach(([k, v]) => {
        if (v.used > 0) L.push(`- ${k}: ${v.used} / ${v.max}`);
      });
    }
    L.push('');

    // ── Database operations ──
    if (p.dmlOps.length) {
      const grouped = {};
      p.dmlOps.forEach(d => {
        const k = `${d.op || 'DML'} ${d.type || ''}`.trim();
        grouped[k] = (grouped[k] || 0) + 1;
      });
      L.push('## Database Operations');
      Object.entries(grouped).forEach(([k, n]) => L.push(`- ${k} ×${n}`));
      L.push('');
    }

    // ── Recursion ──
    if (hasLoop) {
      L.push('## Recursion / Loop Detection');
      p.recursions.forEach(r => {
        const kind = r.type === 'flow' ? 'Flow' : 'Apex Trigger';
        if (r.depth > 0) {
          L.push(`- **${r.name}** (${kind}) — ran ${r.count}× and re-entered itself while still running (nesting depth ${r.depth}). True recursion: add a recursion guard or a "run once" static flag.`);
        } else {
          L.push(`- **${r.name}** (${kind}) — ran ${r.count}× in one transaction. Likely a cascade: one automation's update re-triggers another. Review entry criteria / conditions.`);
        }
      });
      L.push('');
    }

    // ── Flows ──
    const flows = Object.entries(p.flows);
    if (flows.length) {
      L.push('## Flows');
      flows.forEach(([name, info]) => {
        const tags = [];
        if (info.recordTriggered) tags.push('record-triggered');
        if (info.parents?.length) tags.push(`sub-flow of ${info.parents.join(', ')}`);
        if (info.recursed)        tags.push('RECURSED');
        if (info.faulted)         tags.push('FAULTED');
        L.push(`- **${name}** — ran ${info.count}×${tags.length ? ` _(${tags.join('; ')})_` : ''}`);
        if (info.triggeringObjects?.length)
          L.push(`  - Triggered by: ${info.triggeringObjects.join(', ')}`);
        if (info.faulted)
          L.push(`  - A flow element hit a fault path — check the flow's fault connectors.`);
      });
      L.push('');
    }

    // ── Apex Triggers ──
    const triggers = Object.entries(p.triggers);
    if (triggers.length) {
      L.push('## Apex Triggers');
      triggers.forEach(([name, info]) => {
        const ops = info.operations?.length ? ` _(${info.operations.join(', ')})_` : '';
        L.push(`- **${name}** — fired ${info.count}×${ops}${info.count > 1 ? ' — fired more than once; verify this is intended bulk behaviour and not a re-entry.' : ''}`);
      });
      L.push('');
    }

    // ── Process Builder ──
    const procs = Object.entries(p.processes);
    if (procs.length) {
      L.push('## Process Builder');
      procs.forEach(([name, info]) => L.push(`- **${name}** — ran ${info.count}×`));
      L.push('');
    }

    // ── Workflow Rules ──
    const wfRules = Object.entries(p.wfRules);
    if (wfRules.length) {
      L.push('## Workflow Rules');
      wfRules.forEach(([name, info]) => L.push(`- **${name}** — evaluated ${info.count}×`));
      L.push('');
    }

    if (!flows.length && !triggers.length && !procs.length && !wfRules.length) {
      L.push('_No automations detected in this log. Try the "Flows + Apex" or "Full Debug" profile to capture more detail._');
      L.push('');
    }

    // ── Exceptions ──
    if (hasErr) {
      L.push('## Exceptions');
      p.errors.forEach((e, i) => L.push(`${i + 1}. ${e.msg}`));
      L.push('');
    }

    L.push('---');
    L.push('_Generated by Salesforce Toolkit — Automation Debugger_');
    return L.join('\n');
  }

  async function _copyReport(p, btn) {
    const report = _buildReport(p);
    try {
      await navigator.clipboard.writeText(report);
      if (btn) {
        const orig = btn.textContent;
        btn.dataset.adbgIcon = 'check';
        btn.textContent = 'Copied';
        btn.disabled = true;
        setTimeout(() => {
          btn.dataset.adbgIcon = 'copy';
          btn.textContent = orig;
          btn.disabled = false;
        }, 1800);
      }
    } catch (_) {
      // Clipboard API blocked — fall back to a download
      _downloadReport(p);
    }
  }

  function _downloadReport(p) {
    const report = _buildReport(p);
    const blob   = new Blob([report], { type: 'text/markdown' });
    const url    = URL.createObjectURL(blob);
    const id     = (p.id || 'log').slice(0, 8);
    const a      = Object.assign(document.createElement('a'), {
      href: url, download: `automation-report-${id}.md`
    });
    a.click();
    URL.revokeObjectURL(url);
  }

  // ── Log parser ────────────────────────────────────────────
  // Parses a raw Salesforce debug log and extracts:
  //   • flows      — {name → {count, maxDepth, faulted, recursed,
  //                           recordTriggered, parents:[], triggeringObjects:[]}}
  //   • triggers   — {name → {count, operations:[]}}
  //   • processes  — {name → {count}} (Process Builder)
  //   • wfRules    — {name → {count}} (Workflow Rules)
  //   • errors     — [{msg}]
  //   • recursions — [{type, name, count, depth}]
  //   • dmlOps     — [{op, type, rows}]  (database operations in this transaction)
  //   • entryPoint — first CODE_UNIT_STARTED label (what kicked off the txn)
  //
  // Format: "HH:MM:SS.N (ns)|EVENT_TYPE|[line]|data..."
  function _parseLog(text) {
    const result = {
      flows:      {},
      triggers:   {},
      processes:  {},
      wfRules:    {},
      errors:     [],
      recursions: [],
      dmlOps:     [],
      entryPoint: null,
      codeUnits:  [],   // [{label, count}] — every CODE_UNIT_STARTED
      limits:     {},   // limitName → {used, max} — governor-limit summary
      soqlShapes: {},   // D2: normalizedQuery → {count, rows, firstLine, sample}
      timeline:   [],   // D3: [{label, type, ms, count}] slowest units (filled at end)
      stats: {          // raw transaction counters (always populated)
        lines: 0, soql: 0, soqlRows: 0, dml: 0, dmlRows: 0,
        callouts: 0, codeUnits: 0, validationFails: 0
      },
    };

    const flowStack = []; // stack of currently-executing flow names
    // 2026-11-30, read off live FINEST logs: FLOW_START_INTERVIEW_BEGIN / _END bracket only the START of an
    // interview — what it saves runs after that END, and the whole batch (the cascade its save fires included) sits
    // between FLOW_START_INTERVIEWS_BEGIN / _END. flowStack alone is therefore empty by the time a flow's own save
    // fires it again, and the re-entry was never seen. The batches still open are the flows still running.
    // (The execution tree — apex-log-tree.js — reads the same lines the same way.)
    const flowBatches = []; // [{ names: Set }] open FLOW_START_INTERVIEWS batches, outermost first
    const dmlStack  = []; // stack of active DML contexts {op, type}
    let   inLimits  = false; // inside a LIMIT_USAGE_FOR_NS summary block
    // D2: the query shape currently between BEGIN/END (to attach its row count).
    let   pendingSoql = null;
    // D3: unit-duration tracking. Each log line carries an elapsed-nanoseconds
    // value in parens ("10:00:00.1 (1234)|…"); pairing START/FINISH events by
    // that value gives exact durations. Aggregated by label so an N+1 method
    // shows its TOTAL cost. Unbalanced pairs (truncated logs) are ignored.
    const unitStack = [];              // [{label, type, startNs}]
    const durByLabel = new Map();      // label → {type, totalNs, count}
    const addDur = (label, type, ns) => {
      if (!label || !(ns >= 0)) return;
      const e = durByLabel.get(label) || { type, totalNs: 0, count: 0 };
      e.totalNs += ns; e.count++; durByLabel.set(label, e);
    };
    const _normSoql = q => String(q)
      .replace(/'[^']*'/g, '?')            // string literals
      .replace(/\b\d{4}-\d\d-\d\d[^\s,)]*/g, '?')  // date/datetime literals
      .replace(/\b\d+\b/g, '?')            // numbers / ids-in-bind
      .replace(/\bIN\s*\([^)]*\)/gi, 'IN (?)')     // IN lists
      .replace(/\s+/g, ' ').trim().slice(0, 300);

    for (const line of text.split('\n')) {
      result.stats.lines++;

      // QA 2026-07-27: truncation markers ("*** Skipped N bytes", MAXIMUM
      // DEBUG LOG SIZE REACHED) and a new EXECUTION_STARTED invalidate every
      // open stack entry — its closing line is in the part of the log that
      // doesn't exist (or in the previous transaction), so nesting/depth
      // derived after this point was garbage. Checked BEFORE the '|' guard:
      // the truncation markers carry no '|' at all.
      if (sftkLogNestingReset(line)) {
        // a part Salesforce left out (not a second transaction): what is missing may hold the exception and the limits
        if (!/\|EXECUTION_STARTED\s*$/.test(line)) result.cuts = (result.cuts || 0) + 1;
        flowStack.length = 0;
        flowBatches.length = 0;
        dmlStack.length  = 0;
        unitStack.length = 0;   // D3 durations: orphaned opens must not pair
        pendingSoql = null;     // a BEGIN whose END was truncated away
      }

      // ── Governor-limit summary block — these lines have no '|' delimiter ──
      if (inLimits) {
        if (line.includes('|')) {
          inLimits = false; // hit a real event line — fall through to parse it
        } else {
          const lm = line.match(/^\s+(.+?):\s*([\d,]+)\s+out of\s+([\d,]+)/);
          if (lm) {
            result.limits[lm[1].trim()] = {
              used: parseInt(lm[2].replace(/,/g, ''), 10) || 0,
              max:  parseInt(lm[3].replace(/,/g, ''), 10) || 0,
            };
          }
          continue;
        }
      }

      if (!line.includes('|')) continue;
      // Skip the timestamp prefix — find first '|'
      const p1    = line.indexOf('|');
      if (p1 === -1) continue;
      const rest  = line.slice(p1 + 1);
      const p2    = rest.indexOf('|');
      const event = p2 === -1 ? rest : rest.slice(0, p2);
      const data  = p2 === -1 ? '' : rest.slice(p2 + 1);

      // D3: elapsed nanoseconds from the timestamp prefix "HH:MM:SS.m (12345)".
      const nsM = line.slice(0, p1).match(/\((\d+)\)/);
      const ns  = nsM ? parseInt(nsM[1], 10) : NaN;

      // D3: pair *_STARTED/_FINISHED (code units) and METHOD_ENTRY/EXIT into
      // durations. Matching is LIFO by label when possible, else top-of-stack —
      // truncated logs with unbalanced pairs simply drop the orphan.
      if (Number.isFinite(ns)) {
        // Trigger units get a normalized "Trigger: Name" label on BOTH ends:
        // STARTED's last segment is "__sfdc_trigger/Name" while FINISHED's
        // varies by API version, so raw .pop() labels wouldn't pair.
        if (event === 'CODE_UNIT_STARTED' || event === 'METHOD_ENTRY' || event === 'FLOW_START_INTERVIEW_BEGIN') {
          const type = event === 'CODE_UNIT_STARTED' ? 'unit' : event === 'METHOD_ENTRY' ? 'method' : 'flow';
          const trg  = event === 'CODE_UNIT_STARTED' ? sftkTriggerName(line) : null;
          const label = event === 'FLOW_START_INTERVIEW_BEGIN'
            ? 'Flow: ' + (data.split('|')[1] || 'Unknown')
            : trg ? 'Trigger: ' + trg
                  : (data.split('|').pop() || '').trim();
          unitStack.push({ label, type, startNs: ns });
        } else if (event === 'CODE_UNIT_FINISHED' || event === 'METHOD_EXIT' || event === 'FLOW_START_INTERVIEW_END') {
          const trg = event === 'CODE_UNIT_FINISHED' ? sftkTriggerName(line) : null;
          const closeLabel = event === 'FLOW_START_INTERVIEW_END'
            ? 'Flow: ' + (data.split('|')[1] || 'Unknown')
            : trg ? 'Trigger: ' + trg
                  : (data.split('|').pop() || '').trim();
          let idx = -1;
          for (let i = unitStack.length - 1; i >= 0; i--) {
            if (unitStack[i].label === closeLabel) { idx = i; break; }
          }
          if (idx === -1 && unitStack.length) idx = unitStack.length - 1;
          if (idx !== -1) {
            const open = unitStack.splice(idx, 1)[0];
            addDur(open.label, open.type, ns - open.startNs);
          }
        }
      }

      switch (event) {

        case 'LIMIT_USAGE_FOR_NS': {
          // data: (default)|   OR  (namespace)|  — only capture the default ns
          const ns = (data.split('|')[0] || '').trim();
          inLimits = (ns === '(default)' || ns === '');
          break;
        }
        case 'CUMULATIVE_LIMIT_USAGE_END':
          inLimits = false;
          break;

        case 'SOQL_EXECUTE_BEGIN': {
          result.stats.soql++;
          // D2: group queries by SHAPE (bind values stripped) so the same
          // query running 47× in a loop shows up as one row with a count.
          const qm = data.match(/\|(SELECT[\s\S]*)$/i);
          if (qm) {
            const shape = _normSoql(qm[1]);
            if (!result.soqlShapes[shape]) {
              result.soqlShapes[shape] = { count: 0, rows: 0, firstLine: result.stats.lines, sample: qm[1].slice(0, 200) };
            }
            const sh = result.soqlShapes[shape];
            sh.count++;
            pendingSoql = sh;
          } else {
            pendingSoql = null;
          }
          break;
        }
        case 'SOQL_EXECUTE_END': {
          const rm = data.match(/Rows:(\d+)/);
          const rows = rm ? (parseInt(rm[1], 10) || 0) : 0;
          if (rm) result.stats.soqlRows += rows;
          if (pendingSoql) { pendingSoql.rows += rows; pendingSoql = null; }
          break;
        }
        case 'CALLOUT_REQUEST':
          result.stats.callouts++;
          break;
        case 'VALIDATION_FAIL':
          result.stats.validationFails++;
          break;

        case 'DML_BEGIN': {
          // data: [line]|Op:Insert|Type:Account|Rows:1
          const op   = (data.match(/Op:(\w+)/)      || [])[1] || '';
          const type = ((data.match(/Type:([^|]+)/) || [])[1] || '').trim();
          const rows = (data.match(/Rows:(\d+)/)     || [])[1] || '';
          const ctx  = { op, type, rows };
          dmlStack.push(ctx);
          result.dmlOps.push(ctx);
          result.stats.dml++;
          result.stats.dmlRows += parseInt(rows, 10) || 0;
          break;
        }

        case 'DML_END': {
          dmlStack.pop();
          break;
        }

        case 'FLOW_START_INTERVIEW_BEGIN': {
          // data: [lineNum]|FlowApiName|InterviewId|...
          const parts = data.split('|');
          const name  = parts[1] || 'Unknown Flow';
          // already running: an interview of it not yet started through, or a batch of it OUTSIDE the one this
          // interview belongs to (the innermost batch is its own — 200 interviews of one batch are not a re-entry)
          const depth = flowStack.filter(n => n === name).length +
            flowBatches.slice(0, -1).filter(b => b.names.has(name)).length;
          if (flowBatches.length) flowBatches[flowBatches.length - 1].names.add(name);
          if (!result.flows[name]) result.flows[name] = {
            count: 0, maxDepth: 0, faulted: false, recursed: false,
            recordTriggered: false, parents: [], triggeringObjects: []
          };
          const f = result.flows[name];
          f.count++;
          f.maxDepth = Math.max(f.maxDepth, depth);

          // Sub-flow? Record the parent flow it was launched from.
          if (flowStack.length) {
            const parent = flowStack[flowStack.length - 1];
            if (parent && !f.parents.includes(parent)) f.parents.push(parent);
          } else if (dmlStack.length) {
            // Top-level flow running inside a DML save → record-triggered.
            f.recordTriggered = true;
            const dc  = dmlStack[dmlStack.length - 1];
            const tag = `${dc.op || 'DML'} ${dc.type || ''}`.trim();
            if (tag && !f.triggeringObjects.includes(tag)) f.triggeringObjects.push(tag);
          }

          if (depth > 0) {
            f.recursed = true;
            const existing = result.recursions.find(r => r.type === 'flow' && r.name === name);
            if (existing) { existing.count = f.count; existing.depth = Math.max(existing.depth, depth); }
            else result.recursions.push({ type: 'flow', name, count: f.count, depth });
          }
          flowStack.push(name);
          break;
        }

        case 'FLOW_START_INTERVIEWS_BEGIN':
          flowBatches.push({ names: new Set() });
          break;
        case 'FLOW_START_INTERVIEWS_END':
          flowBatches.pop();
          break;

        case 'FLOW_START_INTERVIEW_END': {
          const name = data.split('|')[1] || '';
          const idx  = flowStack.lastIndexOf(name);
          if (idx !== -1) flowStack.splice(idx, 1);
          break;
        }

        case 'FLOW_ELEMENT_BEGIN': {
          // D6: record the path the interview actually took. data:
          // [interviewId]|ElementType|ElementName — attach to the innermost
          // running flow; consecutive repeats collapse into ×N (loop turns).
          const top = flowStack[flowStack.length - 1];
          const f   = top ? result.flows[top] : null;
          if (f) {
            const parts = data.split('|');
            const etype = (parts[1] || '').trim();
            const ename = (parts[2] || parts[1] || '').trim();
            if (ename) {
              if (!f.path) f.path = [];
              const last = f.path[f.path.length - 1];
              if (last && last.n === ename && last.t === etype) last.c++;
              else if (f.path.length < 80) f.path.push({ n: ename, t: etype, c: 1 });
              else f.path.truncated = true;
            }
          }
          break;
        }

        case 'FLOW_ELEMENT_FAULT':
        case 'FLOW_INTERVIEW_FINISHED_NOT_RESUMED': {
          const top = flowStack[flowStack.length - 1];
          if (top && result.flows[top]) result.flows[top].faulted = true;
          break;
        }

        case 'CODE_UNIT_STARTED': {
          // data: [EXTERNAL]|01q…|Name on Object trigger event AfterUpdate|__sfdc_trigger/Name
          //   OR  [EXTERNAL]|01p…|Class.method  OR  [EXTERNAL]|VF:...  etc.
          // (Old API versions labelled triggers "Trigger:Name on Object …".)
          result.stats.codeUnits++;
          const label = (data.split('|').pop() || '').trim();
          if (label) {
            if (!result.entryPoint) result.entryPoint = label;
            const cu = result.codeUnits.find(c => c.label === label);
            if (cu) cu.count++;
            else if (result.codeUnits.length < 50) result.codeUnits.push({ label, count: 1 });
          }
          const name = sftkTriggerName(line);
          if (name) {
            if (!result.triggers[name]) result.triggers[name] = { count: 0, operations: [] };
            result.triggers[name].count++;
            // Capture the DML event (BeforeInsert / AfterUpdate / …)
            const opM = data.match(/\b(Before|After)\s?(Insert|Update|Delete|Undelete)/i);
            if (opM) {
              const opLabel = `${opM[1]} ${opM[2]}`;
              if (!result.triggers[name].operations.includes(opLabel)) {
                result.triggers[name].operations.push(opLabel);
              }
            }
          }
          break;
        }

        case 'PROCESS_STARTED':
        case 'PROCESS_CONTINUE': {
          const parts = data.split('|');
          const name  = (parts[1] || parts[0] || 'Unknown Process').trim();
          if (name) {
            if (!result.processes[name]) result.processes[name] = { count: 0 };
            result.processes[name].count++;
          }
          break;
        }

        case 'WF_RULE_EVAL_VALUE': {
          // data: [line]|RuleName|...  (varies by org version)
          const parts = data.split('|');
          const name  = (parts[1] || parts[0] || '').trim();
          if (name) {
            if (!result.wfRules[name]) result.wfRules[name] = { count: 0 };
            result.wfRules[name].count++;
          }
          break;
        }

        case 'EXCEPTION_THROWN':
        case 'FATAL_ERROR': {
          if (result.errors.length < 25) {
            // result.stats.lines is the current 1-based line number (D5:
            // click an exception → jump the viewer to it).
            result.errors.push({
              msg: data.substring(0, 360),
              line: result.stats.lines,
              fatal: event === 'FATAL_ERROR'
            });
          }
          break;
        }
      }
    }

    // Triggers that fired multiple times suggest cascading behavior
    for (const [name, info] of Object.entries(result.triggers)) {
      if (info.count > 1 && !result.recursions.find(r => r.type === 'trigger' && r.name === name)) {
        result.recursions.push({ type: 'trigger', name, count: info.count, depth: 0 });
      }
    }

    // D3: finalize the timeline — top units by total wall time. Methods under
    // 1ms total are noise; drop them. ms = ns / 1e6.
    result.timeline = [...durByLabel.entries()]
      .map(([label, e]) => ({ label, type: e.type, ms: e.totalNs / 1e6, count: e.count }))
      .filter(u => u.ms >= 1)
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 25);

    return result;
  }

  // ── D8: purge logs older than 24h ─────────────────────────
  async function _purgeOld() {
    const btn = document.getElementById('adbgPurgeOldBtn');
    if (!btn) return;
    btn.disabled = true;
    const cutoff = new Date(Date.now() - 86400000).toISOString().replace(/\.\d+Z$/, 'Z');
    const res = await _bg({ type: 'SF_QUERY_ALL', tooling: true,
      query: `SELECT Id FROM ApexLog WHERE StartTime < ${cutoff}` });
    // QA 2026-07-27: a FAILED list query used to read as "0 logs to purge"
    // and report silent success — surface it instead.
    if (res?.error) {
      btn.disabled = false;
      _showErrorModal('Could not query old logs', res.error);
      return;
    }
    const ids = (res.records || []).map(r => r.Id);
    btn.disabled = false;
    if (!ids.length) { _loadLogs(); _renderStatus(_purgeNothingText(), 'info'); return; }

    const gate = await sftkOrgWriteGate(_orgUrl);
    const sure = await sftkConfirmDestructive({
      title: `Purge ${ids.length} log(s) older than 24h`,
      items: [{ label: `${ids.length} Apex debug log(s)`, sub: 'older than 24 hours' }],
      reversibility: 'permanent',
      confirmLabel: 'Confirm purge',
      production: gate.production ? { label: gate.label } : null,
    });
    if (!sure) return;

    // confirmed-by: the sftkConfirmDestructive right above
    btn.disabled = true; btn.textContent = 'Purging…';
    // Deletes run one-by-one and can far exceed the 200 listed — show a busy
    // cat in the list plus a live n/N counter so it never looks frozen.
    const listEl = document.getElementById('adbgLogList');
    if (listEl) listEl.innerHTML = '<div class="adbg-list-ph">' + sftkCat('Purging old logs…') + '</div>';
    const cnt = document.getElementById('adbgLogCount');
    let failed = 0, firstErr = null;
    const results = await _deleteApexLogsVerified(ids, (done, total) => {
      if (cnt) cnt.textContent = `Deleting ${done}/${total}`;
    });
    results.forEach(r => {
      if (!r.ok) {
        failed++;
        if (!firstErr) firstErr = (r.raw && r.raw.error) || r.text || 'not confirmed deleted on re-read';
      }
    });
    btn.disabled = false; btn.dataset.adbgIcon = 'clock'; btn.textContent = 'Purge >24h';
    if (failed) _showErrorModal(`Purge: ${ids.length - failed} deleted, ${failed} failed`, firstErr);
    _loadLogs();   // reloads from the org, so surviving rows reappear
  }

  // PURE. What "Purge >24h" says when no log is older than 24 hours.
  function _purgeNothingText() {
    return 'No log is older than 24 hours, so there was nothing to purge.';
  }

  // ── D7: compare two logs side by side ─────────────────────
  function _syncCompareBtn() {
    const btn = document.getElementById('adbgCompareBtn');
    if (btn) btn.style.display = _checked.size === 2 ? '' : 'none';
  }

  async function _ensureParsed(id) {
    if (_bodyCache[id]) return _bodyCache[id];
    const res = await _bg({ type: 'SF_REST_GET_TEXT', path: `${TAPI}/sobjects/ApexLog/${id}/Body` });
    if (res.error) return { error: String(res.error), id };
    const parsed = _parseLog(res.text || '');
    parsed.id = id; parsed.raw = res.text || '';
    parsed.meta = _logs.find(l => l.Id === id) || {};
    _bodyCache[id] = parsed;
    return parsed;
  }

  // The detail panel when a log of a comparison could not be read: which log, why, and what to do.
  function _compareFailHtml(meta, fe, both) {
    const which = `${meta.Operation || 'one of the logs'}${meta.StartTime ? ' from ' + new Date(meta.StartTime).toLocaleString() : ''}`;
    return `<div class="adbg-detail-err" title="${_esc(fe.raw)}">Could not compare: the log ${_esc(which)} could not be read${both ? ' (the other one failed too)' : ''}. ${_esc(fe.message)}<br><small>${_esc(fe.hint || 'The log may have been deleted.')} Refresh the list, then tick two logs again.</small></div>`;
  }

  async function _compareLogs() {
    const [aId, bId] = [..._checked];
    const detail = document.getElementById('adbgDetail');
    if (!detail || !aId || !bId) return;
    detail.innerHTML = `<div class="adbg-detail-loading">${sftkCat('Comparing logs…')}</div>`;
    const [A, B] = await Promise.all([_ensureParsed(aId), _ensureParsed(bId)]);
    if (A.error || B.error) {
      const bad = A.error ? A : B;
      const meta = _logs.find(l => l.Id === bad.id) || {};
      detail.innerHTML = _compareFailHtml(meta, sftkFriendlyError(bad.error), !!(A.error && B.error));
      return;
    }

    // Older log on the left = "before". StartTime from meta.
    const [L, R] = (Date.parse(A.meta.StartTime || 0) <= Date.parse(B.meta.StartTime || 0)) ? [A, B] : [B, A];
    const peak = p => Math.max(0, ...Object.values(p.limits || {}).map(l => l.max > 0 ? Math.round(l.used / l.max * 100) : 0));
    const topMs = p => (p.timeline && p.timeline[0]) ? p.timeline[0].ms : 0;
    const rows = [
      ['Duration',        p => p.meta.DurationMilliseconds ?? '—', v => typeof v === 'number' ? (v >= 1000 ? (v/1000).toFixed(1)+'s' : v+'ms') : v, true],
      ['Log lines',       p => p.stats.lines,      v => v.toLocaleString('en-US'), true],
      ['SOQL queries',    p => p.stats.soql,       v => v, true],
      ['Query rows',      p => p.stats.soqlRows,   v => v.toLocaleString('en-US'), true],
      ['DML statements',  p => p.stats.dml,        v => v, true],
      ['Exceptions',      p => p.errors.length,    v => v, true],
      ['Peak limit %',    p => peak(p),            v => v + '%', true],
      ['Slowest unit',    p => topMs(p),           v => v >= 1000 ? (v/1000).toFixed(2)+'s' : Math.round(v)+'ms', true],
    ];
    const fmtDelta = (a, b) => {
      if (typeof a !== 'number' || typeof b !== 'number') return '';
      const d = b - a;
      if (d === 0) return '<span class="adbg-cmp-same">=</span>';
      const better = d < 0;   // lower is better for every metric here
      return `<span class="${better ? 'adbg-cmp-better' : 'adbg-cmp-worse'}">${_ICON(better ? 'arrow-down' : 'arrow-up')}${Math.abs(Math.round(d * 10) / 10).toLocaleString('en-US')}</span>`;
    };
    const name = p => `${_esc((p.meta.Operation || 'log').slice(0, 34))}<br><small>${p.meta.StartTime ? new Date(p.meta.StartTime).toLocaleTimeString() : ''}</small>`;
    detail.innerHTML = `
      <div class="adbg-detail-inner">
        <div class="adbg-cmp">
          <div class="adbg-cmp-hdr"><span class="adbg-cmp-hdr-title"><span class="adbg-i" data-i="compare" aria-hidden="true"></span>Before / after comparison</span>
            <button class="btn btn-secondary btn-sm" id="adbgCmpClose" data-adbg-icon="x">Close</button>
          </div>
          <table class="adbg-cmp-table">
            <tr><th></th><th>${name(L)}</th><th>${name(R)}</th><th>Δ</th></tr>
            ${rows.map(([lbl, get, fmt]) => {
              const a = get(L), b = get(R);
              return `<tr><td>${lbl}</td><td>${fmt(a)}</td><td>${fmt(b)}</td><td>${fmtDelta(a, b)}</td></tr>`;
            }).join('')}
          </table>
          <div class="adbg-cmp-hint">Older log on the left. <span class="adbg-i" data-i="arrow-down" aria-hidden="true"></span> = improved (lower), <span class="adbg-i" data-i="arrow-up" aria-hidden="true"></span> = regressed. Click a log row to leave compare view.</div>
        </div>
      </div>`;
    document.getElementById('adbgCmpClose')?.addEventListener('click', () => {
      detail.innerHTML = '<div class="adbg-detail-empty"><div class="adbg-detail-icon adbg-i" data-i="search" aria-hidden="true"></div><div>Select a log to inspect automations</div></div>';
    });
  }

  // ── Delete operations ─────────────────────────────────────
  // The write discipline (sftk-write.js): one DELETE per log, ONE re-read
  // for the whole batch (verifyAll) — a Tooling query of the ids: gone = ok,
  // never the DELETE's own answer. onProgress(done, total) is called after
  // each delete request so callers can keep their live n/N counter.
  // A log whose DELETE was refused but that the org no longer shows was deleted elsewhere: it counts as deleted, said so.
  function _markAlreadyGone(results, ids, gone) {
    let n = 0;
    (results || []).forEach((r, i) => {
      if (!r || r.accepted || !gone || gone.get(ids[i]) !== true) return;
      r.accepted = true; r.verified = true; r.ok = true; r.alreadyGone = true;
      r.text = `${ids[i]}: the log was already gone from the org (deleted elsewhere), confirmed by re-reading the org`;
      n++;
    });
    return n;
  }
  async function _deleteApexLogsVerified(ids, onProgress) {
    let done = 0;
    // History (sftk-history.js): one journal for this whole delete click —
    // deleted debug logs are gone for good (Tooling deletes skip the
    // Recycle Bin, and Salesforce keeps no separate copy of a log), so the
    // undo is always `none`.
    const journal = sftkHistoryBegin({ tool: 'Apex Debugger', title: `${ids.length} debug log${ids.length === 1 ? '' : 's'} deleted`, orgUrl: _orgUrl });
    // confirmed-by: every caller confirms first — _deleteLog's, _deleteSelected's,
    // _deleteAll's, or _purgeOld's sftkConfirmDestructive (each is the only
    // caller of its own delete path)
    let goneMap = new Map();
    const batch = await sftkWriteVerifiedAll(ids.map(id => ({
      describe: id,
      write: async () => {
        const r = await _bg({ type: 'SF_TOOLING_DELETE', sobject: 'ApexLog', id });
        done++;
        if (onProgress) onProgress(done, ids.length);
        return r;
      },
    })), { journal,
      verifyAll: async results => {
        const okIds = ids.filter((id, i) => results[i] && results[i].accepted);
        // a log the DELETE refused may already be gone (deleted elsewhere): re-read those too
        const refusedIds = ids.filter((id, i) => results[i] && !results[i].accepted);
        if (!okIds.length && !refusedIds.length) return [];
        // Release QA 2026-11-14: one re-read per 200 ids. A single IN list of
        // every purged id (700+) overflowed the GET URL, the re-read failed,
        // and "Purge >24h" reported every deleted log as failed. A chunk whose
        // re-read fails leaves only ITS ids unverified (null), never "ok".
        const gone = new Map();   // id → true (gone) / false (still there)
        for (const chunk of sftkDbgChunks(okIds.concat(refusedIds), VERIFY_CHUNK)) {
          const q = await _bg({ type: 'SF_QUERY_ALL', tooling: true, _suppressError: true,
            query: `SELECT Id FROM ApexLog WHERE Id IN (${chunk.map(x => `'${x}'`).join(',')})` });
          if (!q || q.error) continue;
          const stillThere = new Set((q.records || []).map(r => r.Id));
          chunk.forEach(id => gone.set(id, !stillThere.has(id)));
        }
        goneMap = gone;
        return ids.map(id => (gone.has(id) ? { ok: gone.get(id), text: null } : null));
      },
    });
    _markAlreadyGone(batch.results, ids, goneMap);
    await sftkHistoryEnd(journal, { undo: { none: 'deleted debug logs are gone — Salesforce keeps no copy' } });
    return batch.results;   // aligned with `ids`; each { ok, accepted, raw, text }
  }

  async function _deleteLog(id) {
    const meta = _logs.find(l => l.Id === id);
    const gate = await sftkOrgWriteGate(_orgUrl);
    const sure = await sftkConfirmDestructive({
      title: 'Delete log',
      items: [{ label: (meta && meta.Operation) || id, sub: meta && meta.StartTime ? new Date(meta.StartTime).toLocaleString() : '' }],
      reversibility: 'permanent',
      confirmLabel: 'Delete',
      production: gate.production ? { label: gate.label } : null,
    });
    if (!sure) return;
    const row = document.querySelector(`.adbg-log-row[data-id="${id}"]`);
    if (row) row.style.opacity = '0.35';
    // confirmed-by: the sftkConfirmDestructive right above
    // _bg never rejects — failures come back as {error}. QA 2026-07-27: the
    // old .catch() was dead code and the row was pruned even when the org
    // still holds the log.
    const [r] = await _deleteApexLogsVerified([id]);
    if (!r.ok) {
      if (row) row.style.opacity = '';
      _showErrorModal('Could not delete log', (r.raw && r.raw.error) || r.text || 'not confirmed deleted on re-read');
      return;
    }
    _logs = _logs.filter(l => l.Id !== id);
    _checked.delete(id);
    _newIds.delete(id);
    delete _bodyCache[id];
    _xRawDrop(id);
    if (_selLogId === id) {
      _selLogId = null;
      const d = document.getElementById('adbgDetail');
      if (d) d.innerHTML = '<div class="adbg-detail-empty"><div class="adbg-detail-icon adbg-i" data-i="trash" aria-hidden="true"></div><div>Log deleted</div></div>';
    }
    _renderLogList();
    _updateCount();
    _updateDelBtn();
  }

  async function _deleteSelected() {
    const ids = [..._checked];
    if (!ids.length) return;
    const btn = document.getElementById('adbgDelSelBtn');

    const gate = await sftkOrgWriteGate(_orgUrl);
    const sure = await sftkConfirmDestructive({
      title: `Delete ${ids.length} log(s)`,
      items: ids.map(id => { const l = _logs.find(x => x.Id === id);
        return { label: (l && l.Operation) || id, sub: l && l.StartTime ? new Date(l.StartTime).toLocaleString() : '' }; }),
      reversibility: 'permanent',
      confirmLabel: 'Delete Selected',
      production: gate.production ? { label: gate.label } : null,
    });
    if (!sure) return;

    if (btn) { btn.disabled = true; btn.textContent = 'Deleting…'; }
    // confirmed-by: the sftkConfirmDestructive right above
    // Live n/N progress in the count span — deletes run sequentially.
    // Per-record results ARE checked (QA 2026-07-27): a failed delete keeps
    // its row (and checkbox) so the user can see + retry what's still there.
    const cnt = document.getElementById('adbgLogCount');
    let failed = 0, firstErr = null;
    const results = await _deleteApexLogsVerified(ids, (done, total) => {
      if (cnt) cnt.textContent = `Deleting ${done}/${total}`;
    });
    ids.forEach((id, i) => {
      const r = results[i];
      if (!r.ok) {
        failed++;
        if (!firstErr) firstErr = (r.raw && r.raw.error) || r.text || 'not confirmed deleted on re-read';
      } else {
        _logs = _logs.filter(l => l.Id !== id);
        _checked.delete(id);
        _newIds.delete(id);
        delete _bodyCache[id];
        _xRawDrop(id);
        if (_selLogId === id) {
          _selLogId = null;
          const d = document.getElementById('adbgDetail');
          if (d) d.innerHTML = '<div class="adbg-detail-empty"><div class="adbg-detail-icon adbg-i" data-i="trash" aria-hidden="true"></div><div>Logs deleted</div></div>';
        }
      }
    });
    _renderLogList();
    _updateCount();
    _updateDelBtn();
    if (failed) _showErrorModal(`${ids.length - failed} deleted, ${failed} failed`, firstErr);
  }

  async function _deleteAll() {
    if (!_logs.length) return;
    const btn = document.getElementById('adbgDelAllBtn');
    if (!btn) return;

    const gate = await sftkOrgWriteGate(_orgUrl);
    const capped = _logs.length >= MAX_LOGS;   // the list holds the newest ones only
    const sure = await sftkConfirmDestructive({
      title: `Delete ${capped ? 'the' : 'All —'} ${_logs.length} ${capped ? 'listed ' : ''}log(s)`,
      items: [{ label: `${_logs.length} Apex debug log(s)${capped ? ' — the newest ones, as listed. The org holds more: the next ones are listed afterwards, and Purge >24h deletes the older ones at once' : ''}` }],
      reversibility: 'permanent',
      confirmLabel: 'Delete All',
      production: gate.production ? { label: gate.label } : null,
    });
    if (!sure) return;

    // confirmed-by: the sftkConfirmDestructive right above
    btn.disabled    = true;
    btn.textContent = 'Deleting…';

    const ids = _logs.map(l => l.Id);
    // Up to 200 sequential deletes (30+ seconds) — busy cat in the list body
    // plus a live n/N counter in the count span.
    const listEl = document.getElementById('adbgLogList');
    if (listEl) listEl.innerHTML = '<div class="adbg-list-ph">' + sftkCat('Deleting logs…') + '</div>';
    const cnt = document.getElementById('adbgLogCount');
    // Per-record results ARE checked (QA 2026-07-27): rows whose delete
    // failed stay in the list instead of vanishing while the org keeps them.
    let failed = 0, firstErr = null;
    const results = await _deleteApexLogsVerified(ids, (done, total) => {
      if (cnt) cnt.textContent = `Deleting ${done}/${total}`;
    });
    ids.forEach((id, i) => {
      const r = results[i];
      if (!r.ok) {
        failed++;
        if (!firstErr) firstErr = (r.raw && r.raw.error) || r.text || 'not confirmed deleted on re-read';
      } else {
        _logs = _logs.filter(l => l.Id !== id);
        _checked.delete(id);
        _newIds.delete(id);
        delete _bodyCache[id];
        _xRawDrop(id);
        if (_selLogId === id) _selLogId = null;
      }
    });

    if (!_selLogId) {
      const d = document.getElementById('adbgDetail');
      if (d) d.innerHTML = `<div class="adbg-detail-empty"><div class="adbg-detail-icon adbg-i" data-i="trash" aria-hidden="true"></div><div>${failed || capped ? 'Logs deleted' : 'All logs deleted'}</div></div>`;
    }

    _renderLogList();
    _updateCount();
    _updateDelBtn();
    btn.disabled    = false;
    btn.dataset.adbgIcon = 'trash'; btn.textContent = 'Delete All';
    if (capped) await _loadLogs();   // what the 200 listed ones hid (hunt 2026-12-19: "0 logs" while the org held the rest)
    if (failed) _showErrorModal(`${ids.length - failed} deleted, ${failed} failed`, firstErr);
  }

  // ── Download raw log ──────────────────────────────────────
  async function _downloadRaw(id) {
    const cached = _bodyCache[id];
    // a local log has no copy in the org; and a log already read is saved as it was read
    const res = (cached && typeof cached.raw === 'string' && (cached.meta && cached.meta.local))
      ? { text: cached.raw }
      : await _bg({ type: 'SF_REST_GET_TEXT', path: `${TAPI}/sobjects/ApexLog/${id}/Body` });
    if (res.error) { _showErrorModal('Download failed', res.error); return; }
    const blob = new Blob([res.text], { type: 'text/plain' });
    const url  = URL.createObjectURL(blob);
    const a    = Object.assign(document.createElement('a'), {
      href: url, download: `apex-${id.slice(0, 8)}.log`
    });
    a.click();
    URL.revokeObjectURL(url);
  }

  // ── Open this log in a standalone new-tab viewer ──────────
  // Stashes the parsed log payload in chrome.storage.local under a one-shot
  // key, then opens apex-log-viewer.html?key=… in a new tab. The standalone
  // page reads + deletes the key on load, giving the user a real fullscreen
  // log experience (whole viewport, no popup chrome) with the same search /
  // filter / goto controls as the inline panel.
  async function _openLogInNewTab(p, btn, replay) {
    // Icon-only button: the busy state is disabled + the busy cat prepended
    // to the header below, and the accessible name says what's happening.
    // Writing a text node here would blow out the 28px square.
    const orig = btn?.getAttribute('aria-label');
    if (btn) { btn.disabled = true; btn.setAttribute('aria-label', 'Opening the log viewer…'); }
    // May refetch a multi-MB log body and write it to chrome.storage — show a
    // busy cat in the detail header while it works.
    const hdr = document.getElementById('adbgDetHdr');
    let busy = null;
    if (hdr) {
      busy = document.createElement('div');
      busy.innerHTML = sftkCatSm('Preparing log viewer…');
      hdr.prepend(busy);
    }
    try {
      let raw = p.raw;
      // p.raw is set by _renderDetail but defensive: refetch if missing.
      if (!raw) {
        const res = await _bg({ type: 'SF_REST_GET_TEXT', path: `${TAPI}/sobjects/ApexLog/${p.id}/Body` });
        if (res.error) throw new Error(res.error);
        raw = res.text || '';
      }
      const key = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const storeKey = 'apex_log_viewer_' + key;
      const payload = {
        raw,
        report:   _buildReport(p),
        fileName: `apex-${(p.id || 'log').slice(0, 8)}`,
        meta: p.meta || {},
      };
      await chrome.storage.local.set({ [storeKey]: payload });
      const url = chrome.runtime.getURL(`apex-log-viewer.html?key=${encodeURIComponent(key)}${replay ? '&replay=1' : ''}`);
      await chrome.tabs.create({ url });
    } catch (err) {
      const raw = err.message || String(err);
      // Huge logs can blow the chrome.storage quota — give a specific hint.
      const quotaHint = /quota/i.test(raw)
        ? 'This log is too large for the new-tab viewer — use Raw Log to download it instead.'
        : null;
      _showErrorModal('Could not open log in new tab', raw, quotaHint);
    } finally {
      busy?.remove();
      if (btn) {
        btn.disabled = false;
        if (orig || !replay) btn.setAttribute('aria-label', orig || 'Open this log in a new tab'); else btn.removeAttribute('aria-label');
      }
    }
  }

  // ── Helpers ───────────────────────────────────────────────
  function _updateCount() {
    const cnt = document.getElementById('adbgLogCount');
    if (!cnt || (_xSearchRunning && _xSearchQuery)) return;
    // with a search on, its sentence stays, and the logs that came after it are said (hunt 2026-12-19)
    if (_xSearchQuery && _xSearchSaid) {
      const fresh = _logs.filter(l => _newIds.has(l.Id) && !_xListed.has(l.Id)).length;
      cnt.textContent = _xSearchSaid + (fresh ? ` · ${fresh} new log${fresh === 1 ? '' : 's'} not searched — press Search again` : '');
      return;
    }
    cnt.textContent = `${_logs.length}${_logs.length >= MAX_LOGS ? '+' : ''} log${_logs.length !== 1 ? 's' : ''}`;
  }

  // Friendly-error modal — replaces native alert(). Raw error kept in the
  // title attribute for copy/paste; hintOverride wins over the generic hint.
  function _showErrorModal(title, rawError, hintOverride) {
    const fe   = sftkFriendlyError(rawError);
    const hint = hintOverride || fe.hint;
    if (typeof showModal !== 'function') {   // defensive — popup.js provides it
      alert(title + ': ' + fe.message + (hint ? ' — ' + hint : ''));
      return;
    }
    showModal(`
      <div class="modal-header modal-warn">
        <span class="modal-icon adbg-i adbg-i-lg" data-i="warn" aria-hidden="true"></span>
        <h2>${_esc(title)}</h2>
      </div>
      <div class="modal-body">
        <p title="${_esc(fe.raw)}">${_esc(fe.message)}${hint ? ` — ${_esc(hint)}` : ''}</p>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modalCancel">Close</button>
      </div>
    `);
    document.getElementById('modalCancel')?.addEventListener('click', () => closeModal());
  }

  function _esc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // One monochrome icon, as markup. The glyph itself is a CSS mask keyed off
  // data-i (see the "APEX DEBUGGER — DESIGN REFRESH" block in styles.css), so
  // it paints in currentColor and follows the theme. Always aria-hidden: an
  // icon here is decoration for an adjacent label, never the only cue.
  // `name` is always a literal from this file, never user data.
  function _ICON(name) {
    return `<span class="adbg-i" data-i="${name}" aria-hidden="true"></span>`;
  }

  function _bg(msg) {
    return new Promise(resolve =>
      chrome.runtime.sendMessage({ orgUrl: _orgUrl, sid: _sid, ...msg }, r =>
        resolve(r || { error: chrome.runtime.lastError?.message || 'No response' })
      )
    );
  }

  // ── Export ────────────────────────────────────────────────
  // Test-only surface (harness/unit tests). Harmless in production — just refs.
  const _test = { openLocal: _openLocal, exec: () => _exec, parseLog: _parseLog, matchesCat: _logMatchesCat, noiseMask: _logNoiseMask, renderDetail: _renderDetail,
    setLogs: (l) => { _logs = l; }, peak: _logPeak,
    // Release QA 2026-11-14: the trace / delete paths, for the regression tests.
    stopTrace: _stopTrace, deleteLogs: _deleteApexLogsVerified,
    setTrace: (tf, u) => { _traceFlag = tf; _traceUser = u || null; },
    trace: () => _traceFlag, timers: () => ({ countdown: _cdTimer, poll: _pollTimer }),
    setSession: (orgUrl, sid) => { _orgUrl = orgUrl; _sid = sid; },
    // 2026-11-15: Start Trace, the cross-log search and the delete paths were
    // only ever checked as source text — the regression tests run them.
    startTrace: _startTrace, setUser: (u) => { _selUser = u; },
    search: _searchAcrossLogs, deleteLog: _deleteLog, deleteSelected: _deleteSelected, deleteAll: _deleteAll,
    check: (ids) => { _checked.clear(); (ids || []).forEach(id => _checked.add(id)); },
    logs: () => _logs, xHits: () => _xSearchHits,
    xCache: () => ({ ids: Object.keys(_xRawCache), chars: _xRawChars, perLogMax: XRAW_PER_LOG_MAX, budget: XRAW_BUDGET }) };
  // the org switchers of popup.js ask: a trace left running in the org that is switched away from has no Stop here
  return { init, updateSession, tracing: () => !!(_traceFlag && _traceFlag.Id), _test };
})();
