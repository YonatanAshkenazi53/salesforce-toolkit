'use strict';
// ============================================================
// Salesforce Data Studio
// Full-page multi-org data management tool.
//
// Views:
//   Org Map   — all detected orgs, sync status, drift badges
//   Profiles  — saved deployment profiles (object tree configs)
//   Transfer  — run a profile transfer with live progress
//   Schedule  — automate profile runs on a cron interval
//   History   — log of past transfer runs
//
// The profile data model (stored in chrome.storage.local):
//   Profile {
//     id, name, createdAt, updatedAt,
//     tree: TreeNode               ← root node
//   }
//
//   TreeNode {
//     objectType,                  ← API name (root) or childSObject (children)
//     where?,                      ← SOQL WHERE clause fragment
//     children: ChildNode[]
//   }
//
//   ChildNode extends TreeNode {
//     relationshipName,            ← e.g. "Contacts"
//     field,                       ← lookup field on child, e.g. "AccountId"
//   }
//
// Tree runtime state (_meta fields — never stored):
//   _count, _expanded, _loading, _relsLoaded, _availableRels[]
// ============================================================

// ── State ─────────────────────────────────────────────────────
let _orgUrl      = null;
let _sid         = null;
let _allSessions = [];
// TRUE once a GET_ALL_SF_SESSIONS round-trip actually completed (even with
// zero sessions). Liveness consumers read _liveKnown(), never `set.size > 0`:
// the active-tab session alone puts one entry in the live set while
// enumeration may have FAILED — inferring knowledge from size re-disables
// every genuinely-open target (the pre-e9d8f0f symptom, reintroduced for
// the partial-knowledge state). Never reset — stale knowledge is still
// knowledge; a failed refresh keeps the last good answer.
let _allSessionsOk = false;
let _currentView = 'orgs';
let _profiles    = [];
let _history     = [];
let _orgs        = {};
// Sequences — ordered chains of saved profiles run as one pipeline against a
// single org pair, sharing one idMap so a later profile's lookups to records
// created by an earlier profile remap automatically (e.g. CPQ price rules →
// lookup queries). Each: { id, name, sourceOrg, targetOrg, steps:[profileId…],
// createdAt, updatedAt }.
let _sequences   = [];
// Working org pair (topbar) — the pair every view defaults to: Org Compare,
// Deploy Readiness, Schema View (source), new deployment profiles, new
// sequences, and Run Transfer when the profile has no orgs. Views can still
// override locally; this is the default, not a lock.
let _workingPair = { src: '', tgt: '' };

// Feature 15 — Dark mode
let _darkMode    = false;
let _oledMode    = false;   // absolute-black variant, only active with dark

// Feature 14 — Activity log { viewKey: ISO timestamp }
let _activityLog = {};

// Profile builder state
let _editingProfile  = null;  // Profile being built / edited (in-memory)
let _describeCache   = {};    // objectType → describe result
let _refFieldCache   = {};    // Lookup resolution: refObjectType → [{ name, label }] | 'loading' | null

// Transfer state
let _transferProfile      = null;
let _transferSrc          = null;
let _transferTgt          = null;
let _transferDryRun       = false;   // Feature 5 — dry run
// Dry-run-first guidance: profile|src|tgt keys that passed a dry run this
// session — flips which footer button is the primary CTA.
let _validatedRuns        = new Set();
// Auto-count state: last counted setup key + the total it produced (drives
// the Run button label and the big-run confirmation threshold).
let _trAutoCountKey       = null;
let _trLastTotal          = null;
let _trBigRunConfirmed    = false;
// Write mode — 'insert' (always create) or 'upsert' (match on an external-Id
// field, update existing target records instead of duplicating). Upsert
// applies to the ROOT object of the profile (v1).
let _transferWriteMode    = 'insert';
let _transferUpsertField  = '';
// Per-run record filter overrides — pathKey → { where, recordIds }.
// These override the saved profile for a single run without mutating it.
// Cleared whenever the selected profile changes.
let _transferNodeFilters  = {};
// Per-run ORG overrides — let the user switch source/target on the Run
// Transfer page (or via the org card's Transfer button) without editing
// the saved profile. null = use the profile's org. Cleared on profile change.
let _transferOrgOverride  = { src: null, tgt: null };

// Phase 3A — Transfer view. The profile currently being reconciled (root
// object only in v1). Selection state lives in the render closure.
let _reconcileProfile = null;

// Data-retention settings (Security S5). historyDays: purge run history older
// than N days on load (0 = keep forever). countsOnly: strip per-record
// ids/labels from history when saving (disables History record links).
let _settings = { historyDays: 30, countsOnly: false };

// M2 — Sync Ring: the org group being kept in sync + which org is the source
// of truth. Replaces the old two-org "working pair" as the global context
// (user decision 2026-07-14: "a global two-org context is the wrong shape for
// a 5-org ring"). _workingPair.src stays mirrored to ring.sourceUrl so every
// existing default-seeding path keeps working unchanged.
let _ring = null;   // DERIVED view { orgs: [open org urls], sourceUrl: the preferred source } — see sftkRingView(); never persisted (campaign 4 phase 2)

// ── DOM helpers ───────────────────────────────────────────────
const esc = s => String(s ?? '')
  .replace(/&/g,'&amp;').replace(/</g,'&lt;')
  .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const eid = id => document.getElementById(id);
const setMain = html => {
  const m = eid('dsMain');
  if (!m) return;
  m.innerHTML = html;
  // (?) help badges render inert HTML — the bubble behavior wires here, the
  // one chokepoint every view paints through. Idempotent (data-wired guard).
  try { window.SFTKOnboard?.wireHelp?.(m); } catch (_) {}
};

// ── THE SHARED VIEW HEADER ────────────────────────────────────
// The SLDS audit's headline finding was that every one of the 13 views
// hand-rolls its own title markup, so none of them has the page-header shape
// a Salesforce admin recognises: an icon container, a title, a record count,
// and right-aligned actions. This builds that shape ONCE.
//
//   dsIcon('sliders')                 → a decorative mask icon (aria-hidden)
//   dsViewHeader({ icon, title, … })  → the whole header
//
// Icons are the debugger's mask table (styles.css declares `[data-i="…"]`
// unscoped, studio.css adds the Studio-only glyphs to the same custom
// property) so an icon is always currentColor and always inverts in dark
// mode. See "DATA STUDIO — DESIGN REFRESH LAYER" in studio.css.
//
// HONESTY: `count` is printed verbatim. Pass a string you have actually
// computed from the data on screen — never an estimate, never a rounded
// "~N". If you don't have a real number, omit it.
//
// title/subtitle/count/actions are raw HTML (callers already interpolate
// esc()'d values and inline <strong>), so escape at the call site as before.
// Adoption is opt-in: the header only changes shape once .ds-vh is on it, so
// views that still emit a bare .ds-view-header are untouched.
const dsIcon = (name, cls) =>
  `<span class="ds-i${cls ? ' ' + cls : ''}" data-i="${esc(name)}" aria-hidden="true"></span>`;

function dsViewHeader({ icon, title, subtitle, count, actions, back, cls, help } = {}) {
  const sub = [subtitle || '', count ? `<span class="ds-vh-count">${count}</span>` : '']
    .filter(Boolean).join('');
  // `help` — plain text behind a hoverable/focusable (?) badge next to the
  // title (the shared SFTKOnboard bubble; falls back to a title attr if the
  // onboarding script ever fails to load). Use it to say what a SURFACE is
  // and how it relates to its siblings — the scan/reconcile/tree-diff trio
  // confused a real user precisely because each screen only described
  // itself (2026-08-04).
  const helpHtml = help
    ? (typeof SFTKOnboard !== 'undefined' && SFTKOnboard.help
        ? SFTKOnboard.help(help)
        : `<span class="sftk-help" title="${esc(help)}" tabindex="0">?</span>`)
    : '';
  return `<div class="ds-view-header ds-vh${cls ? ' ' + cls : ''}">
      <div class="ds-vh-lead">
        ${icon ? `<span class="ds-vh-icon">${dsIcon(icon)}</span>` : ''}
        <div class="ds-vh-titles">
          ${back || ''}
          <h2 class="ds-view-title">${title || ''}${helpHtml}</h2>
          ${sub ? `<div class="ds-view-subtitle">${sub}</div>` : ''}
        </div>
      </div>
      ${actions ? `<div class="ds-vh-actions">${actions}</div>` : ''}
    </div>`;
}

// ── E4: Professional mode ─────────────────────────────────────
// Emoji-dense chrome reads as hobbyist in procurement screenshot reviews.
// Professional mode (default OFF — existing users keep today's look) swaps
// decorative emoji for plain-text labels (or nothing), tightens density and
// mutes accents. Mechanism: body.ds-pro + the CSS variables in studio.css.
//
// THE PATTERN — adopt this in any render function you touch:
//   · JS-built HTML:   ${window.sftkGlyph('🔌 ', '')} before a text label
//                      (drops the emoji in pro mode), or
//                      ${window.sftkGlyph(' 👑', ' — source')} when a plain-
//                      text stand-in must replace it.
//   · static HTML (studio.html): give the emoji span class="ds-glyph"
//     (hidden by .ds-pro), plus an optional sibling
//     <span class="ds-pro-only">Label</span> (shown only under .ds-pro).
//   · purely decorative icon slots with their own class (nav icons, welcome
//     card icons…) are hidden wholesale in the .ds-pro CSS block.
// Views are stateless full re-renders, so toggling re-renders and every
// baked-in glyph updates.
//
// CONVERTED so far (highest-visibility chrome): studio.html topbar (logo,
// trust lock, What's New) + sidebar nav icons, and in this file: welcome
// hero/cards/get-started, security modal, Connected Orgs panel, toasts,
// session banner, dark toggle, org <option> labels (🟢/⚪/👑 — the 👑 source
// chip becomes " — source").
// REMAINING EMOJI SITES for a later sweep (do NOT sweep other agents' files
// in this task): studio-profiles.js (card chips ⚠/✏/📌/🔄, sequence rows),
// studio-builder.js + studio-builder-modals.js, studio-transfer.js (progress
// rows, run buttons), studio-history.js, studio-reconcile.js,
// studio-scan.js, studio-compare.js, studio-readiness.js, studio-schema.js,
// studio-fields.js, studio-picklists.js, studio-ring.js,
// studio-whatsnew.js (🎉 view header), sftk-confirm.js, debug-modal.js
// (#dbgBtn 🐛 label — it rewrites the button text itself), and the popup app
// (separate shell, out of studio scope). Intentionally KEPT in both modes:
// the cat SVG empty states (brand illustration, not emoji) and plain text
// symbols (‹ › ⦿ ⚙ ● ○ ✕ →).
function sftkGlyphFor(pro, emoji, label) {
  return pro ? String(label ?? '') : String(emoji ?? '');
}
window.sftkGlyph = (emoji, label) => sftkGlyphFor(!!_settings.proMode, emoji, label);

// Normalize the persisted ds_settings blob: defaults for missing keys,
// unknown keys preserved (forward/backward compat across agents' features),
// proMode coerced to a real boolean.
// ═══ W12 — MASS EDIT: the PURE planner ═══════════════════════════════════
// Validates + coerces ONE new value against the field's describe, then
// plans per-record updates: records already holding the value are SKIPPED
// (idempotent by construction — a re-run touches nothing), everything else
// gets { id, before } so the CSV backup and the before→after preview both
// come straight from the plan. A bad value fails HERE, not 3,000 rows deep.
//   records:   [{ Id, <field>: currentValue, ... }]
//   fieldDesc: the describe entry for the field being set
//   rawValue:  what the user typed ('' + setNull:true → explicit null)
//   opts:      { setNull }
// Returns { ok, value, updates: [{id, before}], unchanged, errors, warnings }
function sftkMassEditPlan(records, fieldDesc, rawValue, opts) {
  const out = { ok: false, value: null, updates: [], unchanged: 0, errors: [], warnings: [] };
  if (!fieldDesc || !fieldDesc.name) { out.errors.push('no field selected'); return out; }
  if (fieldDesc.updateable === false) {
    out.errors.push(`${fieldDesc.name} is not updateable — Salesforce will reject every row`);
    return out;
  }
  const t = fieldDesc.type;
  let value = null;
  if (opts?.setNull) {
    if (fieldDesc.nillable === false) {
      out.errors.push(`${fieldDesc.name} is REQUIRED — it cannot be set to empty`);
      return out;
    }
    value = null;
  } else {
    const s = String(rawValue ?? '').trim();
    if (s === '') { out.errors.push('no value entered — use "set to empty" to clear the field deliberately'); return out; }
    if (t === 'boolean') {
      if (!/^(true|false)$/i.test(s)) { out.errors.push(`${fieldDesc.name} is a checkbox — the value must be true or false`); return out; }
      value = /^true$/i.test(s);
    } else if (['double', 'currency', 'percent', 'int', 'integer'].includes(t)) {
      const n = Number(s);
      if (!Number.isFinite(n)) { out.errors.push(`"${s}" is not a number (${fieldDesc.name} is ${t})`); return out; }
      if ((t === 'int' || t === 'integer') && !Number.isInteger(n)) { out.errors.push(`${fieldDesc.name} takes whole numbers only`); return out; }
      value = n;
    } else if (t === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) { out.errors.push(`${fieldDesc.name} is a date — use YYYY-MM-DD`); return out; }
      value = s;
    } else if (t === 'datetime') {
      // Year first, always: "03/04/2026 10:00" is 3 April to most of the world and Chrome reads it as 4 March, so
      // every selected record was written a month off with no word (2026-12-20). A date alone is that day's midnight here.
      if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(s) || Number.isNaN(Date.parse(s.length === 10 ? `${s}T00:00` : s.replace(' ', 'T')))) {
        out.errors.push(`"${s}" is not a date and time ${fieldDesc.name} can take. Write the year first: YYYY-MM-DD HH:MM, for example 2026-04-03 10:00 for 3 April 2026 at ten in the morning, in this computer's time zone.`); return out;
      }
      value = new Date(s.length === 10 ? `${s}T00:00` : s.replace(' ', 'T')).toISOString();
    } else if (t === 'reference') {
      if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(s)) { out.errors.push(`${fieldDesc.name} is a lookup — the value must be a 15/18-character record Id FROM THIS ORG`); return out; }
      value = s;
      out.warnings.push(`${fieldDesc.name} is a lookup — make sure ${s} is an Id in the org being edited (Ids never transfer between orgs)`);
    } else if (t === 'picklist' || t === 'multipicklist') {
      const allowed = (fieldDesc.picklistValues || []).filter(v => v.active !== false).map(v => v.value);
      const parts = t === 'multipicklist' ? s.split(';').map(x => x.trim()).filter(Boolean) : [s];
      const bad = allowed.length ? parts.filter(pv => !allowed.includes(pv)) : [];
      if (bad.length && fieldDesc.restrictedPicklist) {
        out.errors.push(`"${bad.join('", "')}" is not an active value of ${fieldDesc.name} (restricted picklist) — every row would fail`);
        return out;
      }
      if (bad.length) out.warnings.push(`"${bad.join('", "')}" is not currently a value of ${fieldDesc.name} — Salesforce will accept it (unrestricted) but filters and reports won't know it`);
      value = t === 'multipicklist' ? parts.join(';') : s;
    } else {
      if (fieldDesc.length && s.length > fieldDesc.length) {
        out.errors.push(`the value is ${s.length} characters but ${fieldDesc.name} holds at most ${fieldDesc.length}`);
        return out;
      }
      value = s;
    }
  }
  const norm = v => (v == null || v === '') ? '' : String(v);
  for (const r of (records || [])) {
    if (!r || !r.Id) continue;
    if (norm(r[fieldDesc.name]) === norm(value)) { out.unchanged++; continue; }
    out.updates.push({ id: r.Id, before: r[fieldDesc.name] ?? null });
  }
  out.ok = true;
  out.value = value;
  return out;
}

function sftkSettingsShape(raw) {
  // undoCapture: read a restore point before every data deployment (↩ Roll
  // back in History). Default ON — a production mistake is the case it exists for.
  const s = { historyDays: 30, countsOnly: false, proMode: false, undoCapture: true, ...(raw || {}) };
  s.proMode = !!s.proMode;
  return s;
}

// Apply (not persist) professional mode. Persisting is the caller's job —
// storageLoad calls this with the stored value; the toggle saves explicitly.
function applyProMode(on) {
  _settings.proMode = !!on;
  document.body.classList.toggle('ds-pro', _settings.proMode);
  const btn = eid('dsProToggle');
  if (btn) {
    btn.classList.toggle('ds-pro-toggle--on', _settings.proMode);
    btn.setAttribute('aria-pressed', _settings.proMode ? 'true' : 'false');
    btn.title = _settings.proMode
      ? 'Professional mode is on — plain-text labels, tighter density. Click to switch back.'
      : 'Professional mode — replaces emoji with plain text and tightens density (presentation-friendly)';
  }
  // The dark toggle's label is emoji written from JS (not CSS-hideable) —
  // refresh it here so flipping pro mode doesn't leave a stale 🌙/☀️ behind.
  const dk = eid('dsDarkToggle');
  if (dk) _syncThemeBtn();
}

// Kick off the ds_settings read IMMEDIATELY at script evaluation — the same
// fire-and-forget early read the dark-mode class uses in the popup shell
// (popup.js initDarkTheme). Scripts sit at the end of <body>, so
// document.body already exists here, and this single get() resolves before
// storageLoad()'s migration-check round-trips do — the earliest an MV3 page
// (no inline scripts) can get body.ds-pro on, so pro users don't see the
// emoji chrome flash. storageLoad() re-applies from the same key right after.
chrome.storage?.local?.get('ds_settings')
  .then(d => { if (sftkSettingsShape(d?.ds_settings).proMode) applyProMode(true); })
  .catch(() => {});

// ── Background bridge ─────────────────────────────────────────
function _sendBgOne(msg) {
  return new Promise(r =>
    chrome.runtime.sendMessage(msg, res =>
      r(res || { error: chrome.runtime.lastError?.message || 'No response' })
    )
  );
}
// "Every record of this query" arrives in PARTS and is put together here: Chrome refuses one message past 64 MiB,
// and a whole object in one answer passed it at 100,000 records (live, two scratch orgs, 2026-11-30 — "source query
// failed: Message exceeded maximum allowed size of 64MiB"). The answer has the shape SF_QUERY_ALL always had,
// the completeness check included: Salesforce's own count from the first part against what arrived.
// PURE but for `send`.
async function sftkQueryAllInParts(msg, send) {
  const records = []; let serverTotal = null, next = null, first = true;
  do {
    const res = await send({ ...msg, type: 'SF_QUERY_ALL_PART', ...(next ? { next } : {}) });
    if (!res || res.error || !Array.isArray(res.records)) return res || { error: 'No response' };
    if (first && typeof res.serverTotal === 'number') serverTotal = res.serverTotal;
    // 2026-12-15 — a caller that cannot hold more than `abortAbove` records is told so after the FIRST part
    // (Salesforce's own count rides on it) instead of being handed all of them: { tooLarge: count }. The scan reads
    // such an object another way (studio-scan.js, LARGE_AT). The cursor is left to expire.
    if (first && Number(msg.abortAbove) > 0 && serverTotal !== null && serverTotal > Number(msg.abortAbove)) return { tooLarge: serverTotal, serverTotal };
    first = false;
    for (const r of res.records) records.push(r);
    next = res.next || null;
  } while (next);
  const incomplete = (serverTotal !== null && records.length !== serverTotal) ? { expected: serverTotal, got: records.length } : null;
  return { records, totalSize: records.length, serverTotal, done: true, ...(incomplete ? { incomplete } : {}) };
}
function sendBg(msg) {
  if (msg && msg.type === 'SF_QUERY_ALL') return sftkQueryAllInParts(msg, _sendBgOne);
  return _sendBgOne(msg);
}

// Field types that count as "string-displayable" — used by the Pick Records
// modal + Transfer record-filter modal to pick which fields to show.
// Hoisted to module scope so the same set is shared instead of duplicated.
const STRING_TYPES = new Set([
  'string', 'email', 'phone', 'url', 'textarea', 'picklist', 'id', 'reference', 'autonumber'
]);

// SOQL string-literal — wraps the value in single quotes and escapes
// embedded backslashes + single quotes so values like O'Brien or paths
// don't break the query. Use whenever a Salesforce-record value flows
// into a SOQL `WHERE field = '…'` or `IN ('…')` clause.
function soqlStrLit(v) {
  return "'" + String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

// ── Session error detection & recovery ────────────────────────
// Match any string that Salesforce or the background script uses for a stale SID.
function isSessionError(errStr) {
  if (!errStr) return false;
  const s = String(errStr).toLowerCase();
  return s.includes('session_expired')           // background: data = "SESSION_EXPIRED"
    || s.includes('session expired')             // background: result = "Session expired"
    || s.includes('invalid_session_id')          // Salesforce API errorCode
    || s.includes('invalid session')
    || s.includes('session invalid')
    || s.includes('expired session')
    || s.includes('"errorcode":"invalid_session')
    || s === '401'
    || s.includes('http 401')
    || s.includes('unauthorized');
}

// Check the *full* response object — background may put the code in .data, .result,
// or .error depending on which path produced the response.
function isSessionResult(res) {
  if (!res) return false;
  return isSessionError(res.error)
    || isSessionError(res.data)
    || isSessionError(res.result)
    || isSessionError(res.status);
}

// Show a sticky recovery banner at the top of ds-main.
// Replaces any existing banner.  Calling reconnectSession() refreshes
// all open-tab sessions; caller can pass onReconnect to re-run their action.
function showSessionBanner(orgUrl, onReconnect = null) {
  eid('dsSessionBanner')?.remove();

  const label = orgLabel(orgUrl || _orgUrl || '');
  const banner = document.createElement('div');
  banner.id = 'dsSessionBanner';
  banner.className = 'ds-session-banner';
  banner.innerHTML = `
    <span class="ds-session-banner-icon">${window.sftkGlyph('🔑', '')}</span>
    <div class="ds-session-banner-body">
      <strong>Salesforce session expired — ${esc(label)}</strong>
      <span>Open that org in any Chrome tab (even just the home page), then click Reconnect.</span>
    </div>
    <button class="ds-btn ds-btn-primary ds-btn-sm" id="dsSessionReconnect">${window.sftkGlyph('🔄 ', '')}Reconnect</button>
    <button class="ds-btn ds-btn-sm ds-btn-xs" id="dsSessionDismiss">✕</button>`;

  const main = eid('dsMain');
  if (main) main.insertAdjacentElement('afterbegin', banner);

  eid('dsSessionDismiss')?.addEventListener('click', () => banner.remove());

  eid('dsSessionReconnect')?.addEventListener('click', async () => {
    const reconnBtn = eid('dsSessionReconnect');
    if (reconnBtn) { reconnBtn.disabled = true; reconnBtn.textContent = `${window.sftkGlyph('🔄 ', '')}Reconnecting…`; }

    // Re-detect all open SF sessions
    const allRes = await sendBg({ type: 'GET_ALL_SF_SESSIONS' });
    _allSessions = allRes?.sessions || [];
    _allSessionsOk = _allSessionsOk || Array.isArray(allRes?.sessions);
    _ring = sftkRingView();
    _allSessions.forEach(s => upsertOrg(s.orgUrl, s.label));

    const session = await sendBg({ type: 'GET_SF_SESSION' });
    if (session?.orgUrl && session?.sid) {
      _orgUrl = session.orgUrl;
    window._sftkOrgUrl = _orgUrl;   // debug-modal reads this for exports
      window._sftkOrgUrl = _orgUrl;   // debug-modal reads this for exports
      _sid    = session.sid;
    }

    banner.remove();
    showToast('Session refreshed — retrying…', 'success', 3000);

    if (onReconnect) {
      await onReconnect();
    } else {
      renderView(_currentView);
    }
  });
}

// Convenience: detect session error in a result and show banner if so.
// Returns true if it was a session error (caller should abort).
function handleSessionError(result, orgUrl, onReconnect = null) {
  if (!isSessionResult(result)) return false;
  showSessionBanner(orgUrl, onReconnect);
  showToast('Session expired — see the banner above', 'error', 5000);
  return true;
}

// ── Storage helpers ───────────────────────────────────────────

// Storage schema version. Bump when a stored shape changes and add a
// migration to SFTK_MIGRATIONS below. Each migration receives the raw
// chrome.storage.local snapshot and returns an object of keys to write
// (or null for no-op). Migrations run in order, exactly once, before the
// first storageLoad() consumer sees the data.
const SFTK_SCHEMA_VERSION = 1;
const SFTK_MIGRATIONS = [
  // v0 → v1: baseline — nothing to transform, just stamps the version.
  // Example of a future entry:
  // async (snap) => ({ sftk_profiles: (snap.sftk_profiles || []).map(fixShape) }),
  async () => null
];

async function runStorageMigrations() {
  const { sftk_schema_version } = await chrome.storage.local.get('sftk_schema_version');
  let from = Number.isInteger(sftk_schema_version) ? sftk_schema_version : 0;
  if (from >= SFTK_SCHEMA_VERSION) return;

  const snap = await chrome.storage.local.get(null);
  for (let v = from; v < SFTK_SCHEMA_VERSION; v++) {
    try {
      const writes = await SFTK_MIGRATIONS[v]?.(snap);
      if (writes && typeof writes === 'object') {
        await chrome.storage.local.set(writes);
        Object.assign(snap, writes);
      }
    } catch (e) {
      console.warn(`[SFTK] storage migration v${v}→v${v + 1} failed:`, e);
      break; // don't stamp past a failed step — retry next load
    }
    await chrome.storage.local.set({ sftk_schema_version: v + 1 });
  }
}

async function storageLoad() {
  await runStorageMigrations();
  const d = await chrome.storage.local.get([
    'sftk_profiles','sftk_history','sftk_orgs',
    'ds_dark_mode','sftk_dark','sftk_oled','ds_activity_log','sftk_sequences','sftk_active_run','sftk_run_interrupted',
    'ds_working_pair','ds_settings'
  ]);
  _profiles     = d.sftk_profiles   || [];
  _history      = d.sftk_history    || [];
  _histBase     = _historySig(_history);
  _orgs         = d.sftk_orgs       || {};
  // X5: one shared dark-mode preference across both apps. Read the canonical
  // key (sftk_dark, also used by the popup + log viewer), falling back to the
  // legacy studio-only key for users who set it before unification.
  _darkMode     = (d.sftk_dark ?? d.ds_dark_mode) || false;
  _oledMode     = d.sftk_oled || false;
  _activityLog  = d.ds_activity_log || {};
  _sequences    = d.sftk_sequences  || [];
  _workingPair  = d.ds_working_pair || { src: '', tgt: '' };
  _settings     = sftkSettingsShape(d.ds_settings);
  _storeBaseInit();   // what the store held at load: a later save keeps what another tab saved since (sftkStoreMerge)
  // settings: the base is what was STORED, not the shaped copy. A default the shape added is not in the store, and
  // the merge read that as removed in another tab and deleted it at the first save (review 2026-12-21)
  _storeBase.ds_settings = sftkStoreSigs(d.ds_settings && typeof d.ds_settings === 'object' ? d.ds_settings : {});
  // E4: professional mode rides the SAME early storage read dark mode uses
  // (this get() call) — body.ds-pro lands here, before the first view render,
  // so no rendered content ever flashes emoji at a pro-mode user. The static
  // topbar/nav glyphs are CSS-hidden the moment the class lands.
  applyProMode(_settings.proMode);

  // Campaign 4 phase 2 (user 2026-10-01): there is no ring to configure and
  // no crown. _ring is a DERIVED view — the orgs open in Chrome plus the
  // preferred source (the last one picked) — recomputed whenever the session
  // list or the pick changes. Nothing re-points a deployment, ever.
  _ring = sftkRingView();

  // Retention (S5): purge history entries older than the configured window.
  // "Delete after N days" means DELETE — the on-PC archive purges too, not
  // just the hot tier (the archive must never become a hidden copy).
  if (_settings.historyDays > 0) {
    const cutoff = Date.now() - _settings.historyDays * 86400000;
    if (_history.length) {
      const kept = _history.filter(h => {
        const t = new Date(h.startedAt || h.finishedAt || 0).getTime();
        return !Number.isFinite(t) || t === 0 || t >= cutoff;   // keep undated entries
      });
      if (kept.length !== _history.length) {
        _history = kept;
        storageSaveHistory().catch(() => {});
      }
    }
    if (typeof sftkArchDeleteOlderThan === 'function') {
      sftkArchDeleteOlderThan(new Date(cutoff).toISOString()).catch(() => {});
      if (typeof sftkFcSweep === 'function') sftkFcSweep({ olderThanIso: new Date(cutoff).toISOString() }).catch(() => {});   // the runs' before/after lists follow the same retention
    }
    // ↩ restore points hold record data about the orgs — same retention.
    if (typeof sftkUndoStoreDeleteOlderThan === 'function') {
      sftkUndoStoreDeleteOlderThan(new Date(cutoff).toISOString()).catch(() => {});
    }
  }

  // Retention (S5): drop stale apex-log-viewer handoff payloads (raw log
  // bodies parked in storage for the viewer tab). Keys embed Date.now() in
  // base36 (first 8 chars until 2059); older than 7 days → gone. Unparseable
  // keys are treated as ancient and removed too.
  chrome.storage.local.get(null).then(all => {
    const stale = Object.keys(all).filter(k => {
      if (!k.startsWith('apex_log_viewer_')) return false;
      const ts = parseInt(k.slice('apex_log_viewer_'.length, -6), 36);
      return !Number.isFinite(ts) || ts < Date.now() - 7 * 86400000;
    });
    if (stale.length) chrome.storage.local.remove(stale).catch(() => {});
  }).catch(() => {});

  // A leftover active-run marker means a previous run was interrupted
  // (studio tab closed / worker killed mid-run) — say so instead of silence.
  // The run ledger: a deployment that never reached its end has its entry in History (↩ Roll back, ▶ Continue).
  // Asked of the worker first: a run still writing — another tab's, or one finishing its batch in flight after its
  // page closed — is not an interrupted run; it is looked at again every 5 seconds, for 10 minutes.
  const _ledgerOpen = () => _history.some(h => h && h.running === true);
  const _ledgerClose = async (tries) => {
    if (!_ledgerOpen()) return;
    // a run of another tab still holds its lock: it ends its own entry, however long it takes
    for (const h of _history) if (h && h.running === true && await sftkRunLockHeld(h.id)) { setTimeout(() => _ledgerClose(tries), 5000); return; }
    const st = await _sendBgOne({ type: 'SFTK_RUN_ACTIVE' });
    if (st && st.active === true) { if (tries > 0) setTimeout(() => _ledgerClose(tries - 1), 5000); return; }
    // it may have ended since this page loaded its copy: what storage holds now is the truth
    try {
      const cur = (await chrome.storage.local.get('sftk_history')).sftk_history;
      if (Array.isArray(cur)) for (let i = _history.length - 1; i >= 0; i--) {
        if (!_history[i] || _history[i].running !== true) continue;
        const saved = cur.find(e => e && e.id === _history[i].id);
        if (!saved) _history.splice(i, 1); else if (saved.running !== true) _history[i] = saved;
      }
    } catch (_) { /* not readable: closed as before */ }
    if (!_ledgerOpen()) { if (_currentView === 'history' && typeof renderHistory === 'function') renderHistory(); return; }
    let line = '';
    try { const x = (await chrome.storage.local.get('sftk_run_interrupted')).sftk_run_interrupted; line = (x && x.line) || ''; chrome.storage.local.remove(['sftk_run_interrupted', 'sftk_active_run']).catch(() => {}); } catch (_) { /* no line */ }
    const closed = sftkRunLedgerClose(_history, new Date().toISOString(), line.replace(/ — ▶ Continue from History\.$/, ''));
    if (!closed.length) return;
    await storageSaveHistory();
    if (_currentView === 'history' && typeof renderHistory === 'function') renderHistory();
    showToast(`${window.sftkGlyph('⏹ ', '')}A deployment did not reach its end (${closed[0].profileName || 'a deployment'}, started ${timeAgo(closed[0].startedAt)}). What it wrote is in the target. It is in History: ↩ Roll back takes back what it wrote, ▶ Continue deploys what is left.`, 'warning', 15000);
  };
  if (_ledgerOpen()) {
    setTimeout(() => _ledgerClose(120), 1200);
  } else if (d.sftk_run_interrupted && d.sftk_run_interrupted.line) {
    // The engine stopped a deployment because its page closed (it carries on
    // only to the end of the batch in flight — nothing half-written). The page
    // that closed could not write History, so this is the one place it is said.
    const ri = d.sftk_run_interrupted;
    // a wipe leaves its own line (what is gone, what is left, what to do): the deployment words do not fit it
    const wipe = /: the wipe stopped /.test(ri.line);
    setTimeout(() => showToast(wipe
      ? `${window.sftkGlyph('⏹ ', '')}An Org Seeder wipe stopped ${timeAgo(ri.at)}. ${ri.line}`
      : `${window.sftkGlyph('⏹ ', '')}A deployment stopped when its page was closed (${timeAgo(ri.at)}): ${ri.line.replace(/ — ▶ Continue from History\.$/, '')}. The records written before the stop are in the target. Open the deployment and 🔍 Scan: the Insert list is what is still to deploy.`,
      'warning', wipe ? 20000 : 15000), 1200);
    chrome.storage.local.remove(['sftk_run_interrupted', 'sftk_active_run']).catch(() => {});
  } else if (d.sftk_active_run) {
    const ar = d.sftk_active_run;
    // Asked of the worker first: a wipe or a sequence of ANOTHER tab that is still writing has this marker too.
    // A second tab used to call it interrupted and remove the marker of the live run (2026-12-20).
    setTimeout(async () => {
      const st = await _sendBgOne({ type: 'SFTK_RUN_ACTIVE' }).catch(() => null);
      if (st && st.active === true) return;
      showToast(`${window.sftkGlyph('⚠ ', '')}A previous ${ar.kind || 'run'} looks interrupted (started ${timeAgo(ar.startedAt)}). Check History and re-scan before re-running.`, 'warning', 8000);
      chrome.storage.local.remove('sftk_active_run').catch(() => {});
    }, 1200);
  }

  // A tool action whose page closed mid-write (sftk-history.js): written to History now, and said.
  setTimeout(async () => {
    try {
      const cut = typeof sftkHistoryCloseInterrupted === 'function' ? await sftkHistoryCloseInterrupted() : [];
      if (cut.length) { showToast(`${window.sftkGlyph('⏹ ', '')}${sftkHistoryInterruptedLine(cut)}`, 'warning', 20000); if (_currentView === 'history' && typeof renderHistory === 'function') renderHistory(); }
    } catch (_) { /* looked at again on the next load */ }
  }, 3500);

  // Automation a run switched off and never switched back on (its page closed mid-run). The card that switches it
  // back on is on the Deploy page of that org only: said here, at every Data Studio load, with where to go.
  setTimeout(async () => {
    try {
      const st = await _sendBgOne({ type: 'SFTK_RUN_ACTIVE' }).catch(() => null);
      if (st && st.active === true) return;   // a live run switches its own automation back on
      const m = await chrome.storage.local.get(['sftk_flow_run_paused', 'sftk_vr_run_paused']);
      const label = key => { const u = Object.keys(_orgs || {}).find(x => _orgKey(x) === key); return u ? orgLabel(u) : key; };
      // a run that is switching off or back on right now holds the pause lock of its org (studio-deploy.js) while the
      // worker does not count it as running yet, or any more: that org is not left off (review 2026-12-21)
      let held = [];
      try { held = ((await navigator.locks.query()).held || []).map(l => l.name); } catch (_) { held = []; }
      const live = k => held.includes('sftk-autopause-' + k);
      const notLive = mem => Object.fromEntries(Object.entries(mem || {}).filter(([k]) => !live(k)));
      const lines = sftkPausedLeftLines(notLive(m.sftk_flow_run_paused), notLive(m.sftk_vr_run_paused), label);
      if (lines.length) showToast(`${window.sftkGlyph('⏸ ', '')}${lines.join(' ')}`, 'warning', 30000);
    } catch (_) { /* not readable: the Deploy page still lists them */ }
  }, 2500);

  // One-time purge of storage keys orphaned by the feature trim
  // (credential vault, schedule, scan map, snapshots, manual connections).
  // Harmless if absent; fire-and-forget so it doesn't slow first paint.
  chrome.storage.local.remove([
    'ds_stored_orgs', 'ds_connections', 'ds_scans', 'ds_scan_results',
    'org_snapshots',  'sftk_debug_enabled_legacy'
  ]).catch(() => {});
}


// ── SHARED LISTS, SAVED FROM MORE THAN ONE TAB ──────────────────────────────
// Deployments, sequences, connected orgs and settings were each read once at load and written back WHOLE. With two
// Data Studio tabs open, a save in the tab that loaded first erased what the other had saved since: an org marked
// read-only or guarded as production lost the mark (and its write protection), a deployment created in the other
// tab was gone (search of untested situations 2026-12-20). Now a save reads what is stored first and keeps every
// record THIS tab did not touch as the store has it; a change another tab saves is taken into memory the same way.
//   mine   — this tab's list (array of { id } records) or object (key → value); changed IN PLACE
//   stored — what the store holds now
//   base   — Map(id → JSON) of what the store held when this tab last read or wrote it
// A record is "touched here" when it differs from the base. Touched here: this tab's copy stays. Not touched: the
// stored copy is taken (a record removed there is removed here, one added there is added here). Returns whether
// `mine` changed. PURE.
function sftkStoreSigs(v) {
  const m = new Map();
  if (Array.isArray(v)) { for (const r of v) if (r && r.id != null) m.set(String(r.id), JSON.stringify(r)); }
  else if (v && typeof v === 'object') { for (const [k, r] of Object.entries(v)) m.set(k, JSON.stringify(r)); }
  return m;
}
function sftkStoreMerge(mine, stored, base) {
  if (!mine || typeof mine !== 'object' || !stored || typeof stored !== 'object' || !(base instanceof Map)) return false;
  if (Array.isArray(mine) !== Array.isArray(stored)) return false;
  const sSig = sftkStoreSigs(stored);
  let changed = false;
  const adopt = (cur, next) => {   // same object, new content: a view that holds the record keeps a live one
    if (cur && next && typeof cur === 'object' && typeof next === 'object' && !Array.isArray(cur) && !Array.isArray(next)) {
      for (const k of Object.keys(cur)) delete cur[k];
      Object.assign(cur, next);
      return cur;
    }
    return next;
  };
  if (Array.isArray(mine)) {
    const byId = new Map(stored.filter(r => r && r.id != null).map(r => [String(r.id), r]));
    for (let i = mine.length - 1; i >= 0; i--) {
      const r = mine[i]; if (!r || r.id == null) continue;
      const id = String(r.id), sig = JSON.stringify(r);
      if (!base.has(id) || base.get(id) !== sig) continue;                    // added or changed here
      if (!byId.has(id)) { mine.splice(i, 1); changed = true; }               // removed there
      else if (sSig.get(id) !== sig) { mine[i] = adopt(r, JSON.parse(sSig.get(id))); changed = true; }
    }
    const have = new Set(mine.filter(r => r && r.id != null).map(r => String(r.id)));
    for (const [id, r] of byId) if (!have.has(id) && !base.has(id)) { mine.push(JSON.parse(sSig.get(id))); changed = true; }   // added there
    return changed;
  }
  for (const k of Object.keys(mine)) {
    const sig = JSON.stringify(mine[k]);
    if (!base.has(k) || base.get(k) !== sig) continue;
    if (!sSig.has(k)) { delete mine[k]; changed = true; }
    else if (sSig.get(k) !== sig) { mine[k] = adopt(mine[k], JSON.parse(sSig.get(k))); changed = true; }
  }
  for (const k of sSig.keys()) if (!(k in mine) && !base.has(k)) { mine[k] = JSON.parse(sSig.get(k)); changed = true; }
  return changed;
}
const _storeBase = {};   // storage key → Map of what the store held at this tab's last read or write
const _storeMine = {
  sftk_profiles: () => _profiles, sftk_sequences: () => _sequences, sftk_orgs: () => _orgs, ds_settings: () => _settings,
};
function _storeBaseInit() { for (const k of Object.keys(_storeMine)) _storeBase[k] = sftkStoreSigs(_storeMine[k]()); }
async function _storageSaveMerged(key) {
  const run = async () => {
    const mine = _storeMine[key]();
    if (_storeBase[key]) {
      let stored;
      try { stored = (await chrome.storage.local.get(key))[key]; } catch (_) { stored = undefined; }
      if (stored !== undefined) sftkStoreMerge(mine, stored, _storeBase[key]);
    }
    await chrome.storage.local.set({ [key]: mine });
    _storeBase[key] = sftkStoreSigs(mine);
  };
  if (typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request) await navigator.locks.request('sftk-store-' + key, run);
  else await run();
}
function _storeOnChanged(changes, area) {
  if (area !== 'local') return;
  for (const key of Object.keys(_storeMine)) {
    if (!changes[key] || !_storeBase[key] || changes[key].newValue === undefined) continue;
    sftkStoreMerge(_storeMine[key](), changes[key].newValue, _storeBase[key]);
    _storeBase[key] = sftkStoreSigs(changes[key].newValue);
  }
}
if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) { try { chrome.storage.onChanged.addListener(_storeOnChanged); } catch (_) { /* no storage events outside the extension page */ } }

async function storageSaveProfiles() {
  await _storageSaveMerged('sftk_profiles');
}

async function storageSaveSequences() {
  await _storageSaveMerged('sftk_sequences');
}

async function storageSaveWorkingPair() {
  await chrome.storage.local.set({ ds_working_pair: _workingPair });
}

// One sentence per org that still has automation a run switched off: what, where, and the page that switches it
// back on. `flowMem` / `vrMem` are the two pause memories ({ orgKey: { name: … } }). PURE.
function sftkPausedLeftLines(flowMem, vrMem, labelOf) {
  const keys = [...new Set([...Object.keys(flowMem || {}), ...Object.keys(vrMem || {})])];
  const out = [];
  for (const k of keys) {
    const f = Object.keys((flowMem || {})[k] || {}).length, r = Object.keys((vrMem || {})[k] || {}).length;
    if (!f && !r) continue;
    const what = [f ? `${f} record-triggered flow${f === 1 ? '' : 's'}` : '', r ? `${r} validation rule${r === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    const org = labelOf ? labelOf(k) : k;
    out.push(`${what} in ${org} ${f + r === 1 ? 'is' : 'are'} still OFF: a deployment switched ${f + r === 1 ? 'it' : 'them'} off and its page closed before it could switch ${f + r === 1 ? 'it' : 'them'} back on. Open a deployment into ${org} and go to its Deploy page: the card at the top switches ${f + r === 1 ? 'it' : 'them'} back on.`);
  }
  return out;
}

// THE RUN LEDGER, closing side (see sftkRunLedgerEntry in studio-reconcile.js). An entry still marked running while
// no run is writing belongs to a run that never reached its end: the page, the browser or the computer stopped.
// It becomes an entry that says so and keeps its restore point and what was ticked. `closedLine` is the engine's
// own stop line when it outlived its page and stopped after the batch in flight. Returns the entries it closed.
// PURE.
function sftkRunLedgerClose(history, nowIso, closedLine) {
  const closed = [];
  for (const h of (history || [])) {
    if (!h || h.running !== true) continue;
    delete h.running;
    h.status = 'partial';
    h.stopped = closedLine ? 'closed' : 'interrupted';
    h.countsLost = true;
    h.completedAt = nowIso;
    h.errors = [...(h.errors || []), closedLine
      ? `ℹ The page of this run was closed while it was writing. The engine finished the batch in flight and stopped: ${closedLine}`
      : 'ℹ This run did not reach its end: the browser, the extension or the computer stopped while it was writing. How many records it wrote was not saved. A Bulk upload Salesforce had already received is finished there without the browser (live, 2026-11-30: the whole 50,000 arrived): give it a few minutes before ↩ Roll back or ▶ Continue, so both see everything the run wrote.'];
    closed.push(h);
  }
  return closed;
}

// Counts-only mode (S5): strip per-record ids/labels before anything hits
// disk. Counts, errors, and org URLs stay; record links disappear. Applied
// to BOTH tiers — the archive stores exactly what the hot tier would.
function _historyStripCountsOnly(entries) {
  if (!_settings.countsOnly) return;
  if (typeof sftkFcSweep === 'function') sftkFcSweep({ all: true }).catch(() => {});   // counts-only keeps no values: the runs' before/after lists go too
  for (const h of (entries || [])) {
    delete h.failedSourceIds;
    // what was ticked, per tree path, is a list of record ids too (QA 2026-11-13: counts-only left them in storage —
    // the price is that a stopped run cannot offer Continue in counts-only mode)
    delete h.selected;
    // the dry run against the run, record by record: names and ids too. Copied, never emptied in place: the page still
    // draws the rows it holds after the save (release review 2026-12-19)
    if (h.dryCompare && Array.isArray(h.dryCompare.rows)) h.dryCompare = { ...h.dryCompare, rows: h.dryCompare.rows.map(r => ({ ...r, onlyReal: [], onlyDry: [] })) };
    if (h.summary) for (const obj of Object.values(h.summary)) {
      if (obj && typeof obj === 'object') {
        delete obj.targetRecords; delete obj.failedRecords; delete obj.failedSourceIds;
        // a rollback's records by name are record names too (found 2026-10-05:
        // they stayed in History with counts-only on)
        delete obj.deletedRecords; delete obj.restoredRecords; delete obj.recordsCapped;
      }
    }
  }
}

// SEVERAL DATA STUDIO TABS, ONE HISTORY (release review 2026-12-19). Each page held its own copy and wrote all of it,
// so one tab's deployments vanished from History when another tab saved anything. What CHANGED in storage — base: what
// it held before (id → its text), incoming: what it holds now — is applied to this page's list, for every kind of entry:
//   a new id is added, in order · an id that went is removed (a run still writing here stays) · a changed entry is
//   taken when this page has not changed its own copy.
// A difference, not a merge: what this page deleted does not come back.
function _historyText(v) {
  // chrome.storage gives an object back with its keys in another order
  return JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)) ? Object.fromEntries(Object.keys(x).sort().map(n => [n, x[n]])) : x);
}
function _historySig(list) {
  return new Map((Array.isArray(list) ? list : []).filter(e => e && e.id).map(e => [e.id, _historyText(e)]));
}
function _historyMergeStored(local, base, incoming) {
  if (!Array.isArray(local) || !Array.isArray(incoming) || !base) return false;
  const now = _historySig(incoming);
  let changed = false;
  for (const e of incoming) {
    if (!e || !e.id) continue;
    const was = base.get(e.id), is = now.get(e.id);
    if (was === is) continue;
    const i = local.findIndex(h => h && h.id === e.id);
    if (i >= 0) { if (was !== undefined && _historyText(local[i]) === was) { local[i] = e; changed = true; } continue; }
    if (was !== undefined) continue;   // this page dropped it
    let at = local.length;
    while (at > 0 && String((local[at - 1] || {}).startedAt || '') > String(e.startedAt || '')) at--;
    local.splice(at, 0, e); changed = true;
  }
  for (let i = local.length - 1; i >= 0; i--) {
    const h = local[i];
    if (h && h.id && h.running !== true && base.has(h.id) && !now.has(h.id)) { local.splice(i, 1); changed = true; }
  }
  return changed;
}
let _histBase = new Map();   // what storage held when this page last saw it

// A DEPLOYMENT HOLDS A LOCK from its first History entry until its final one is saved. Chrome lets go of it when the
// page is gone, so another tab can tell a run that is still writing (its updates are sent by the page, and the worker
// knows nothing of them) from one that never reached its end.
let _runLock = null;   // { id, free }
function sftkRunLockTake(runId) {
  if (typeof navigator === 'undefined' || !navigator.locks) return;
  sftkRunLockFree();
  let free;
  const held = new Promise(r => { free = r; });
  _runLock = { id: runId, free };
  navigator.locks.request(`sftk-run-${runId}`, () => held).catch(() => { /* no lock: the worker is asked as before */ });
}
function sftkRunLockFree() { if (_runLock) { _runLock.free(); _runLock = null; } }
async function sftkRunLockHeld(runId) {
  if (typeof navigator === 'undefined' || !navigator.locks) return false;
  try { return ((await navigator.locks.query()).held || []).some(l => l.name === `sftk-run-${runId}`); } catch (_) { return false; }
}

// Phase 3 — the popup's tools write History entries (kind 'tool') straight
// to chrome.storage while this page may hold its own copy in memory. Merge
// what arrives from elsewhere so the next storageSaveHistory keeps it and
// the History view shows it without a reload.
//
// 2026-11-14: an EXISTING tool entry can come back changed too: the popup's
// Undo rewrites it with toolUndo.done. Only new ids used to be taken, so this
// page kept its stale copy (no done) and its next storageSaveHistory wrote
// that copy back, the popup offered Undo again, and the link to the undo's own
// entry was lost. Nothing ever clears a done mark, so adopting the copy that
// carries one is always the safe direction. addNew is false on the save-time
// re-read: an id only storage still holds may be one this page dropped
// (purge / retention) and must not come back.
function _historyAdoptToolUpdates(local, incoming, addNew) {
  if (!Array.isArray(local) || !Array.isArray(incoming)) return false;
  let changed = false;
  for (const e of incoming) {
    if (!e || e.kind !== 'tool' || !e.id) continue;
    const i = local.findIndex(h => h && h.id === e.id);
    if (i < 0) { if (addNew) { local.push(e); changed = true; } continue; }
    const mine = local[i];
    const theirsDone = !!(e.toolUndo && e.toolUndo.done);
    const mineDone = !!(mine && mine.toolUndo && mine.toolUndo.done);
    if (theirsDone && !mineDone) { local[i] = e; changed = true; }
  }
  return changed;
}

try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.sftk_history) return;
    const now = changes.sftk_history.newValue || [];
    const other = _historyMergeStored(_history, _historySig(changes.sftk_history.oldValue), now);
    _histBase = _historySig(now);
    if (!_historyAdoptToolUpdates(_history, now, true) && !other) return;
    if (_currentView === 'history' && typeof renderHistory === 'function') renderHistory();
  });
} catch (_) { /* no storage events outside the extension page */ }

// One page at a time reads, merges and writes the list.
async function storageSaveHistory() {
  if (typeof navigator !== 'undefined' && navigator.locks) await navigator.locks.request('sftk-history-save', _storageSaveHistoryNow);
  else await _storageSaveHistoryNow();
  // the run's final entry is saved: another tab may read it now
  if (_runLock && !_history.some(h => h && h.id === _runLock.id && h.running === true)) sftkRunLockFree();
}
async function _storageSaveHistoryNow() {
  // 2026-11-14: re-read before writing, so a done mark the popup set since the
  // last storage event is never written over with this page's stale copy.
  try {
    const cur = (await chrome.storage.local.get('sftk_history')).sftk_history;
    _historyMergeStored(_history, _histBase, cur);
    _historyAdoptToolUpdates(_history, cur, false);
  } catch (_) { /* no storage to read: nothing to keep */ }
  // Two tiers (user 2026-08-11: "we can hit limits there very fast") — the
  // hot tier stays the newest 100 in chrome.storage; overflow runs are
  // ARCHIVED to IndexedDB (on-PC, GB-scale) instead of deleted forever.
  const split = (typeof sftkHistorySplit === 'function')
    ? sftkHistorySplit(_history, 100)
    : { keep: _history.slice(-100), overflow: [] };
  _history = split.keep;
  _historyStripCountsOnly(_history);
  if (split.overflow.length && typeof sftkArchPut === 'function') {
    _historyStripCountsOnly(split.overflow);
    sftkArchPut(split.overflow).catch(() => { /* archive is best-effort */ });
  }
  try {
    await chrome.storage.local.set({ sftk_history: _history });
  } catch (e) {
    // QUOTA path: spill the older half of the hot tier to the archive and
    // retry ONCE — losing the newest runs silently is the one outcome this
    // feature exists to prevent.
    const spill = _history.slice(0, Math.ceil(_history.length / 2));
    _history = _history.slice(spill.length);
    if (typeof sftkArchPut === 'function') { try { await sftkArchPut(spill); } catch (_) {} }
    try {
      await chrome.storage.local.set({ sftk_history: _history });
      showToast?.('Storage quota hit — older runs were moved to the on-PC archive (Deployment history page → 📦).', 'warning', 6000);
    } catch (e2) {
      showToast?.(`History could not be saved (${e2?.message || 'storage quota'}) — export it from the Deployment history page before it is lost.`, 'error', 8000);
    }
  }
}

async function storageSaveSettings() {
  await _storageSaveMerged('ds_settings');
}

async function storageSaveOrgs() {
  await _storageSaveMerged('sftk_orgs');
}

// ── Modal helpers ─────────────────────────────────────────────
function showModal(html) {
  const overlay = eid('dsModal');
  const box     = eid('dsModalBox');
  if (!overlay || !box) return;
  box.innerHTML = html;
  overlay.style.display = 'flex';
  // Same (?) help wiring as setMain — modals are the other paint chokepoint.
  try { window.SFTKOnboard?.wireHelp?.(box); } catch (_) {}
}

function closeModal() {
  // ↩ A rollback (or any flow that sets the lock) is writing: Escape and
  // stray close calls must not hide a destructive operation in flight.
  if (window._sftkModalLock) return;
  const overlay = eid('dsModal');
  if (overlay) overlay.style.display = 'none';
}

// A run in progress: the browser asks before the tab closes or reloads (the
// text is the browser's own; ours sits beside the live run view). The engine
// stops after the batch in flight when the page goes — see background.js.
window.addEventListener('beforeunload', e => {
  if (window._sftkRunActive || window._sftkSeedActive) { e.preventDefault(); e.returnValue = ''; }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
    e.preventDefault();
    openCommandPalette();
  }
});

// ── Utility ───────────────────────────────────────────────────
// Stable per-org identity key, shared across every domain form Salesforce
// hands out for the SAME org: my.salesforce.com (API origin), lightning.force.com
// (UI), salesforce-setup.com (Setup), and trailing-slash / scheme variants all
// collapse to the org's myDomain prefix, e.g.:
//   https://acme-dev.develop.my.salesforce.com  →  acme-dev.develop
//   https://acme-dev.develop.lightning.force.com → acme-dev.develop
// Live sessions are always reported as the my.salesforce.com form, but stored
// profile URLs may have been captured in any form — so equality on the raw
// string falsely reports an open org as "offline". Match on this key instead.
function _orgKey(orgUrl) {
  return sftkOrgKey(orgUrl);   // canonical implementation: sftk-org-identity.js
}

function orgLabel(orgUrl) {
  if (!orgUrl) return 'Unknown';
  const stored = _orgs[orgUrl]?.label;
  if (stored) return stored;
  try { return new URL(orgUrl).hostname.replace('.my.salesforce.com','').replace('.salesforce.com',''); }
  catch { return orgUrl; }
}

function timeAgo(iso) {
  if (!iso) return 'never';
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1)  return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h/24)}d ago`;
}

function genId(prefix) { return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2,6)}`; }

// ── Describe (cached) ─────────────────────────────────────────
// Default org/sid: if a profile is currently being edited, use its sourceOrg
// (so the builder describes against the org the profile actually targets).
// Otherwise fall back to the initially-detected page session.
// The user pressed Rescan / Refresh / Load: what the page read ONCE from the orgs is read again (owner
// 2026-12-23, the scan for lists read once per page). Example: a field deployed to the target after the first
// scan stayed out of the compare, so records differing only in it read Synced until another view was opened.
// Called only from a button the user pressed — a re-read the page starts by itself keeps the describes it has.
function sftkForgetOrgReads() {
  _describeCache = {};
  try { if (typeof _recRuleMsgs !== 'undefined') _recRuleMsgs.clear(); } catch (_) {}
}
// The small lists a picker or a hint reads once are read again after the user has been away from this tab
// (owner 2026-12-23: "the hint said create an External ID and this row will offer it; I created it in Setup,
// came back, and the row did not"). Coming back to the tab is the only signal there is: these lists have no
// button of their own. Each one is filled on demand, so emptying it costs one read where it is next needed.
// NOT emptied: the object tick-lists of Org compare and Readiness, which hold the user's ticks.
function sftkAwayLongEnough(hiddenAt, now, ms = 5000) {
  return !!hiddenAt && (now - hiddenAt) >= ms;
}
function sftkForgetPickLists() {
  _refFieldCache = {};
  try { if (typeof _extIdDataCache !== 'undefined') for (const k of Object.keys(_extIdDataCache)) delete _extIdDataCache[k]; } catch (_) {}
  try { if (typeof _pkObjCache !== 'undefined') _pkObjCache = {}; } catch (_) {}
  try { if (typeof _bldObjCache !== 'undefined') _bldObjCache = {}; } catch (_) {}
  try { if (typeof _faObjList !== 'undefined') { _faObjList = null; _faObjListOrg = ''; } } catch (_) {}
}
let _sftkHiddenAt = 0;
try {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { _sftkHiddenAt = Date.now(); return; }
    if (sftkAwayLongEnough(_sftkHiddenAt, Date.now())) sftkForgetPickLists();
    _sftkHiddenAt = 0;
  });
} catch (_) {}
async function describe(objectType, orgUrl = null, sid = null) {
  if (!orgUrl || !sid) {
    const sess = (typeof _builderSession === 'function') ? _builderSession() : null;
    orgUrl = orgUrl || sess?.orgUrl || _orgUrl;
    sid    = sid    || sess?.sid    || _sid;
  }
  const key = `${orgUrl}:${objectType}`;
  if (_describeCache[key]) return _describeCache[key];
  const res = await sendBg({
    type: 'SF_REST_GET',
    orgUrl,
    sid,
    path:  `services/data/v62.0/sobjects/${objectType}/describe`
  });
  if (res.error) return null;
  _describeCache[key] = res;
  return res;
}

// ── Init ──────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  // Licence gate first — before storage, before any org session, before a
  // single API call. Declining leaves the page blocked and the orgs
  // untouched (user 2026-08-26).
  if (typeof sftkTermsGate !== 'function') {   // the licence step did not load: say so and stop, instead of a page whose every action the background refuses (audit 2026-11-28)
    document.body.insertAdjacentHTML('afterbegin', '<div role="alert" style="margin:16px;padding:14px 16px;border:1px solid #c23934;border-radius:8px;background:#fff;color:#181818;font:14px/1.5 system-ui,sans-serif"><strong>The Toolkit did not start.</strong> Its licence step (sftk-terms.js) could not be loaded, so nothing was read or changed. Reload the extension at chrome://extensions; if this stays, install it again.</div>');
    return;
  }
  if (typeof sftkTermsGate === 'function' && !(await sftkTermsGate())) return;

  // ── Debug recorder (shared debug-modal.js) ────────────────
  // initDebugMode looks for #dbgBtn (added to studio.html top bar).
  // debug-modal.js reads window._orgUrl for the org label in exports.
  if (typeof initDebugMode === 'function') initDebugMode();

  await storageLoad();

  // Detect current session
  const session = await sendBg({ type: 'GET_SF_SESSION' });
  if (session?.orgUrl && session?.sid) {
    _orgUrl = session.orgUrl;
    _sid    = session.sid;
    upsertOrg(_orgUrl);
  }

  // All open org sessions
  const allRes = await sendBg({ type: 'GET_ALL_SF_SESSIONS' });
  _allSessions = (allRes?.sessions || []);
  _allSessionsOk = _allSessionsOk || Array.isArray(allRes?.sessions);
  _ring = sftkRingView();
  _allSessions.forEach(s => upsertOrg(s.orgUrl, s.label));
  await storageSaveOrgs();

  // Org chip removed 2026-05-16 — the chip had no meaningful effect anymore.
  // Every Data Studio view that does work now reads its orgs from the
  // selected profile: Data Deployment / Run Transfer / Schedule / Field
  // Mapping all use `profile.sourceOrg` + `profile.targetOrg`. The Profile
  // Builder still needs *an* org to describe against, but it now uses
  // `_editingProfile.sourceOrg` directly. `_orgUrl`/`_sid` are kept in
  // memory for places that haven't fully migrated yet, but they're set
  // once from the initial session detection and never user-switchable.

  // Wire nav — routes through the hash (U6) so Back/Forward/refresh work and
  // views are linkable. Clicking a tab just sets location.hash; the single
  // hashchange handler below does the actual render.
  document.querySelectorAll('.ds-nav-btn').forEach(btn => {
    btn.addEventListener('click', () => navigateToView(btn.dataset.view));
  });

  // U6: hash routing. #/<view> is the single source of truth for which top-
  // level view is showing. Sub-views opened via functions (openReconcile,
  // openProfileBuilder…) don't participate — they're transient and set their
  // own _currentView; the hash still reflects the last real nav so Back
  // returns somewhere sane.
  window.addEventListener('hashchange', () => {
    const v = _viewFromHash();
    if (v && v !== _currentView) _applyView(v);
  });

  // ── Global action delegate — replaces all inline onclick= (blocked by CSP) ──
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-dsaction]');
    if (!el) return;
    e.preventDefault();
    const action = el.dataset.dsaction;
    const arg    = el.dataset.arg  || '';
    switch (action) {
      case 'closeModal':            closeModal(); break;
      case 'editOrgLabel':          window.editOrgLabel?.(arg); break;
      case 'startTransferFrom':     window.startTransferFrom?.(arg); break;
      case 'removeOrg':             window.removeOrg?.(arg); break;
      case 'runProfile':            window.runProfile?.(arg); break;
      case 'editProfile':           window.editProfile?.(arg); break;
      case 'cloneProfile':          window.cloneProfile?.(arg); break;
      case 'deleteProfile':         window.deleteProfile?.(arg); break;
      case 'refreshState':          window.refreshProfileState?.(arg); break;
      case 'openReconcile':         window.openReconcile?.(arg); break;
      case 'retryFailed':           window.retryFailedRun?.(arg); break;
      case 'continueRun':           window.continueRun?.(arg); break;
      case 'runAgain':              window.runAgain?.(arg); break;
      case 'rollbackRun':           window.rollbackRun?.(arg); break;
      case 'rollbackReport':        window.openRollback?.(arg, { report: true }); break;   // 📋 which records a rollback touched
      case 'undoTool':              window.undoTool?.(arg); break;
      case 'openOrgTab':            chrome.tabs.create({ url: arg }); break;
      case 'compareOrgFrom':        window.compareOrgFrom?.(arg); break;
      case 'toggleReadOnly':        window.toggleOrgReadOnly?.(arg); break;
      case 'toggleGuardProd':       window.toggleOrgGuardProd?.(arg); break;
      case 'saveEphemeralProfile':  window.saveEphemeralProfile?.(); break;
      case 'openDeployView':        window.sftkOpenDeployView?.(); break;
      case 'deployToClassic':       window.sftkDeployToClassic?.(); break;
      case 'showSecurity':          showSecurityModal(); break;
      case 'showTerms':             if (typeof sftkTermsShow === 'function') sftkTermsShow(); break;
      case 'switchView': {
        // Generic data-dsaction view switcher — routes through the hash (U6).
        if (arg) navigateToView(arg);
        break;
      }
    }
  });

  // Apply persisted dark mode immediately (OLED variant rides on it)
  applyDarkMode(_darkMode);
  applyOledMode(_oledMode);

  // Wire dark mode + OLED toggles
  // ONE button, the Toolkit's cycle (user 2026-10-18: "instead of these buttons i want the one button we have
  // in the toolkit"): light → dark → OLED black → light
  eid('dsDarkToggle')?.addEventListener('click', () => {
    if (!_darkMode) { applyOledMode(false); applyDarkMode(true); }
    else if (!_oledMode) applyOledMode(true);
    else { applyOledMode(false); applyDarkMode(false); }
  });

  // E4: professional-mode toggle — persists in ds_settings, then re-renders
  // the current view so JS-baked glyphs update (views are stateless full
  // re-renders; static chrome is handled purely by the body.ds-pro CSS).
  eid('dsProToggle')?.addEventListener('click', async () => {
    applyProMode(!_settings.proMode);
    try { await storageSaveSettings(); } catch (_) {}
    // The Profile Builder holds unsaved in-memory edits — don't blow it away.
    // Its baked-in glyphs update on its next render.
    if (document.querySelector('.ds-builder-wrap')) return;
    if (document.querySelector('.ds-welcome-wrap')) { renderWelcome(); return; }
    renderView(_currentView);
  });

  // Wire command palette button
  eid('dsCmdPaletteBtn')?.addEventListener('click', () => openCommandPalette());

  // Wire security badge
  eid('dsSecurityBtn')?.addEventListener('click', showSecurityModal);

  // ── Back to Toolkit button ────────────────────────────────────
  // "‹ Toolkit" — actually take the user to the Toolkit. The old behaviour
  // just closed this tab, which only "went back" if the popup happened to
  // still be open underneath (it never is — popups close on focus loss).
  // Chrome can't reliably reopen the toolbar popup from a page, but the
  // Focus an already-open Toolkit tab if there is one, else open one.
  // already open, otherwise open it as a popup window.
  eid('dsBackToToolkit')?.addEventListener('click', () => openToolkit(null));

  // Brand name = home button → Connected Orgs (the landing view).
  document.querySelector('.ds-brand')?.addEventListener('click', () => navigateToView('orgs'));

  // First-run: if no orgs known, show welcome instead of an empty list.
  const isFirstRun = !_orgUrl && !_allSessions.length
    && !Object.keys(_orgs).length;
  if (isFirstRun) {
    renderWelcome();
  } else {
    // U6: honor a deep-link hash (#/compare etc.) on load; else land on orgs.
    const hashView = _viewFromHash();
    const initView = hashView || 'orgs';
    _applyView(initView);
    // Stamp the hash so refresh/Back are stable — replaceState doesn't fire
    // hashchange, so no double render.
    if (location.hash !== `#/${initView}`) {
      try { history.replaceState(null, '', `#/${initView}`); } catch (_) { location.hash = `#/${initView}`; }
    }
  }

  // First-run guided tour — shown once, ever
  maybeRunStudioTour();
});

// ── First-run guided tour (Data Studio) ───────────────────────
function maybeRunStudioTour() {
  if (!window.SFTKOnboard) return;
  window.SFTKOnboard.firstRun('studio', [
    {
      title: 'Welcome to Data Studio',
      text:  'A quick tour of how to move and compare data across your Salesforce orgs.'
    },
    {
      selector: '.ds-nav',
      title: 'Navigate',
      text:  'Connected Orgs, Data Deployment, History, Org Compare, Deploy Readiness and Schema View — all from here.'
    },
    {
      selector: '#dsCmdPaletteBtn',
      title: 'Command palette',
      text:  'Press Ctrl+K to jump to any view or action instantly — no clicking around.'
    },
    {
      title: "You're ready",
      text:  'Open a Salesforce org in a Chrome tab to begin. Everything stays local to your browser.'
    }
  ]);
}

function upsertOrg(orgUrl, label = null) {
  if (!orgUrl) return;
  if (!_orgs[orgUrl]) _orgs[orgUrl] = { label: label || orgLabel(orgUrl), firstSeen: new Date().toISOString() };
  _orgs[orgUrl].lastSeen = new Date().toISOString();
  if (label) _orgs[orgUrl].label = label;
}

// ════════════════════════════════════════════════════════════════
// TOAST NOTIFICATIONS
// ════════════════════════════════════════════════════════════════
// a11y: toasts are the Studio's only transient status surface. The live-region
// attributes must be on the container BEFORE any toast is appended — a region
// born in the same tick as its first content is not announced by most screen
// readers. The container is static markup (studio.html) and scripts load at
// the end of <body>, so it is already in the DOM at script evaluation.
{
  const tc = eid('dsToastContainer');
  if (tc) {
    tc.setAttribute('role', 'status');
    tc.setAttribute('aria-live', 'polite');
  }
}

function showToast(message, type = 'info', durationMs = 3500) {
  const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
  // E4: plain-text stand-ins in professional mode — the icon carries state
  // (success/error), so it's swapped rather than dropped.
  const plain = { success: '✓', error: '✕', warning: '!', info: 'i' };
  const container = eid('dsToastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `ds-toast ds-toast-${type}`;
  // NO role=alert on the toast node: an alert nested inside the polite
  // live-region container above is TWO live regions announcing one
  // insertion — double-spoken on some screen reader/browser pairs. One
  // region, one announcement; errors are announced politely like the rest,
  // which still beats the silence they had before.
  toast.innerHTML = `<span class="ds-toast-icon">${window.sftkGlyph(icons[type] || 'ℹ️', plain[type] || 'i')}</span><span>${esc(message)}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('ds-toast-out');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
    // where animations are off (a stylesheet with `animation: none`, a browser flag) the
    // event never comes: the toast goes anyway (store screenshots showed it stuck, 2026-11-02)
    setTimeout(() => toast.remove(), 700);
  }, durationMs);
}

// ════════════════════════════════════════════════════════════════
// DARK MODE — Feature 15
// ════════════════════════════════════════════════════════════════
function applyDarkMode(on) {
  _darkMode = on;
  document.documentElement.classList.toggle('ds-dark', on);
  // OLED rides on dark: the class pair is only ever applied together, and
  // the OLED pill only shows while dark is on (it's a no-op in light mode).
  document.documentElement.classList.toggle('ds-oled', on && _oledMode);
  _syncThemeBtn();
  // X5: write the canonical shared key (sftk_dark) so the popup + log viewer
  // pick up the same choice; keep ds_dark_mode in sync for back-compat.
  chrome.storage.local.set({ sftk_dark: on, ds_dark_mode: on });
}

// OLED — absolute black riding on dark mode (user 2026-08-09: "dark for
// oled screens"). Pure-black token overrides live in .ds-dark.ds-oled; the
// class pair is only applied together, so light mode never carries it.
function applyOledMode(on) {
  _oledMode = on;
  document.documentElement.classList.toggle('ds-oled', _darkMode && on);
  _syncThemeBtn();
  chrome.storage.local.set({ sftk_oled: on });
}
// The one theme button: an icon only, the label says what the NEXT click does — the Toolkit's words exactly.
function _syncThemeBtn() {
  const btn = eid('dsDarkToggle');
  if (!btn) return;
  const dark = !!_darkMode, oled = dark && !!_oledMode;
  // plain-text mode (the icon is hidden there) shows the word of the NEXT state, as before — the empty button of 2026-10-19
  btn.textContent = window.sftkGlyph('', !dark ? 'Dark' : (!oled ? 'OLED' : 'Light'));
  btn.setAttribute('data-i', oled ? 'sun' : 'moon');
  const label = !dark ? 'Switch to dark mode'
    : (!oled ? 'Switch to OLED black — pure-black dark for OLED screens' : 'Switch to light mode');
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

// ════════════════════════════════════════════════════════════════
// ACTIVITY LOG — Feature 14
// ════════════════════════════════════════════════════════════════
function recordActivity(view) {
  _activityLog[view] = new Date().toISOString();
  chrome.storage.local.set({ ds_activity_log: _activityLog });
}

// ════════════════════════════════════════════════════════════════
// COMMAND PALETTE — Feature 16
// ════════════════════════════════════════════════════════════════
// Mirrors the CURRENT sidebar — Org Map / Schedule / Scan Map were removed
// in the feature trim; their palette entries were dead links to blank views.
// `i` is a data-i mask name from the shared glyph table (styles.css declares
// it unscoped, studio.css §1 appends the Studio glyphs) and must be the SAME
// name the view's sidebar-nav button carries in studio.html (What's New: the
// topbar megaphone) — a palette row and its nav row are one feature and must
// wear one icon.
const CMD_VIEWS = [
  { i: 'plug',      label: 'Connected Orgs',   view: 'orgs',      desc: 'Manage connections' },
  { i: 'box',       label: 'Data Deployment',  view: 'profiles',  desc: 'Profiles + run transfer' },
  { i: 'repeat',    label: 'All open orgs',    view: 'ring',      desc: 'Every deployment vs every open org' },
  { i: 'sliders',   label: 'Picklist Manager', view: 'picklists', desc: 'Values & record types across orgs' },
  { i: 'search',    label: 'Org Compare',      view: 'compare',   desc: 'Diff data across many objects' },
  { i: 'shield',    label: 'Deploy Readiness', view: 'readiness', desc: 'Schema compatibility' },
  { i: 'chart',     label: 'Org health',       view: 'orghealth', desc: 'What needs attention in one org' },
  { i: 'flow',      label: 'Schema View',      view: 'schema',    desc: 'Flow & object graph' },
  { i: 'megaphone', label: "What's New",       view: 'whatsnew',  desc: 'Changelog — what shipped, per version' },
  // History is a panel of the top bar, not a view — Quick nav opens it the way its button does (owner 2026-11-13:
  // "activity is missing from quick nav")
  { i: 'clock',     label: 'History',         view: '__activity', desc: 'Everything the Toolkit and Data Studio did, and when — history, undo, export' },
  // Report a problem (sftk-report.js) — the same action as the topbar flag: a prefilled GitHub issue, nothing from the org.
  // It is an action that opens github.com, not a view, so it renders under its own "Help" header after the views
  // (group). The desc is the SAME string as the Toolkit palette row (popup.js); `keys` are extra search words the
  // label and desc do not carry (bug, feedback, support…) — design review 2026-11-14. Must stay LAST: the render
  // and the Enter handler index navItems in this order, and the Help header opens at the first grouped row.
  { i: 'flag',      label: 'Report a problem', view: '__report',  desc: 'Report a bug — prefilled GitHub issue (GitHub account needed), nothing from your org', group: 'Help', keys: 'bug feedback issue support help github' },
];

// Toolkit (popup) features — selecting one opens/focuses the Toolkit
// window deep-linked to that tab. Ids match popup.js HOME_FEATURES, and so
// must the `i` mask names — the popup's own palette renders these features
// from HOME_FEATURES, so a name drift here shows the same feature with two
// different icons depending on which app's palette is open.
const CMD_TOOLKIT = [
  { i: 'nodes',   label: 'Flows',            tab: 'flows',        desc: 'Versions · dependencies · switches · API versions' },
  { i: 'bug',     label: 'Apex Debugger',    tab: 'debugger',     desc: 'Trace flows, triggers, recursion' },
  { i: 'layout',  label: 'Lightning Pages',  tab: 'pages',        desc: 'Assignments & org defaults' },
  { i: 'sliders', label: 'Field Cleaner',    tab: 'fields',       desc: 'Scan deps, fix flows, delete fields' },
  { i: 'users',   label: 'Copy Permissions', tab: 'copy-perms',   desc: 'Copy perms between users' },
  { i: 'key',     label: 'Licenses',         tab: 'licenses',     desc: 'Manage license assignments' },
  { i: 'shield',  label: 'Flow Access',      tab: 'flow-access',  desc: 'Grant flows to permission sets' },
];

// Open (or focus) the Toolkit; when `tab` is given, deep-link to that feature
// — a fresh tab gets it via the ?tab= URL param, an already-open one via a
// TOOLKIT_NAVIGATE runtime message.
//
// This used to spawn a chromeless `type:'popup'` WINDOW (the "popout"
// feature). The user removed the Toolkit's own Popout button as "annoying and
// doesn't work good" (2026-07-30), and a back-button that conjures a second
// chromeless window is the same feature wearing a different hat — so this
// opens an ordinary tab now, matching what clicking the extension icon does.
async function openToolkit(tab) {
  const base = chrome.runtime.getURL('popup.html');

  // Find an already-open Toolkit by ASKING it (TOOLKIT_PING) instead of
  // tabs.query({url}) — URL-filtered queries silently stopped matching when
  // the "tabs" permission was dropped (security S9), which made this button
  // open a NEW Toolkit every time instead of focusing the one you came from.
  // Pinging needs no permission: the page answers with its tab id
  // (tabs.getCurrent) and focusing by id is always allowed.
  const existing = await new Promise(resolve => {
    let settled = false;
    const done = v => { if (!settled) { settled = true; resolve(v); } };
    try {
      chrome.runtime.sendMessage({ type: 'TOOLKIT_PING' }, resp => {
        void chrome.runtime.lastError;   // "no receiver" — that's an answer too
        done(resp && resp.tabId != null ? resp : null);
      });
    } catch (_) { done(null); }
    setTimeout(() => done(null), 400);   // no listener responded in time
  });

  try {
    if (existing) {
      await chrome.windows.update(existing.windowId, { focused: true });
      await chrome.tabs.update(existing.tabId, { active: true });
      if (tab) chrome.runtime.sendMessage({ type: 'TOOLKIT_NAVIGATE', tab }, () => chrome.runtime.lastError);
      return;
    }
    await chrome.tabs.create({ url: `${base}${tab ? `?tab=${encodeURIComponent(tab)}` : ''}` });
  } catch (_) { /* the tab could not be opened; nothing else to fall back to */ }
}

function openCommandPalette() {
  // Remove any existing palette
  eid('dsCmdOverlay')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'dsCmdOverlay';
  overlay.className = 'ds-cmd-overlay';

  let activeIdx = 0;

  function buildItems(filter) {
    const q = filter.toLowerCase().trim();
    const navItems = CMD_VIEWS.filter(v => _viewAvailable(v.view)).filter(v =>
      !q || v.label.toLowerCase().includes(q) || v.desc.toLowerCase().includes(q) || (v.keys || '').includes(q)
    );
    // a Toolkit tab this build does not carry is not offered (sftk-build.js)
    const toolkitItems = CMD_TOOLKIT.filter(t => typeof sftkShips !== 'function' || sftkShips(t.tab)).filter(t =>
      !q || t.label.toLowerCase().includes(q) || t.desc.toLowerCase().includes(q)
    );
    const profileItems = q
      ? _profiles.filter(p => p.name.toLowerCase().includes(q))
      : [];
    return { navItems, toolkitItems, profileItems };
  }

  function render(filter = '') {
    const { navItems, toolkitItems, profileItems } = buildItems(filter);
    const total = navItems.length + toolkitItems.length + profileItems.length;
    if (activeIdx >= total) activeIdx = Math.max(0, total - 1);

    let html = '';

    if (navItems.length) {
      // views under Navigate; grouped actions (Report a problem → Help) under their own header after them
      let hdr = '';
      navItems.forEach((v, i) => {
        const want = v.group || 'Navigate';
        if (want !== hdr) { hdr = want; html += `<div class="ds-cmd-section-hdr">${esc(hdr)}</div>`; }
        const cls = i === activeIdx ? ' ds-cmd-active' : '';
        html += `<div class="ds-cmd-item${cls}" data-cmd-view="${esc(v.view)}">
          <span class="ds-cmd-item-icon">${dsIcon(v.i)}</span>
          <span class="ds-cmd-item-label">${esc(v.label)}</span>
          <span class="ds-cmd-item-desc">${esc(v.desc)}</span>
        </div>`;
      });
    }

    if (toolkitItems.length) {
      html += `<div class="ds-cmd-section-hdr">Toolkit</div>`;
      toolkitItems.forEach((t, i) => {
        const idx = navItems.length + i;
        const cls = idx === activeIdx ? ' ds-cmd-active' : '';
        html += `<div class="ds-cmd-item${cls}" data-cmd-toolkit="${esc(t.tab)}">
          <span class="ds-cmd-item-icon">${dsIcon(t.i)}</span>
          <span class="ds-cmd-item-label">${esc(t.label)}</span>
          <span class="ds-cmd-item-desc">${esc(t.desc)}</span>
        </div>`;
      });
    }

    if (profileItems.length) {
      html += `<div class="ds-cmd-section-hdr">Run Profile</div>`;
      profileItems.forEach((p, i) => {
        const idx = navItems.length + toolkitItems.length + i;
        const cls = idx === activeIdx ? ' ds-cmd-active' : '';
        html += `<div class="ds-cmd-item${cls}" data-cmd-profile="${esc(p.id)}">
          <span class="ds-cmd-item-icon">${dsIcon('play')}</span>
          <span class="ds-cmd-item-label">${esc(p.name)}</span>
          <span class="ds-cmd-item-badge">Run</span>
        </div>`;
      });
    }

    if (!html) {
      html = `<div class="ds-cmd-empty">No results for "<strong>${esc(filter)}</strong>"</div>`;
    }

    list.innerHTML = html;

    // Re-wire click handlers
    list.querySelectorAll('[data-cmd-view]').forEach(el => {
      el.addEventListener('click', () => navigateTo(el.dataset.cmdView));
    });
    list.querySelectorAll('[data-cmd-toolkit]').forEach(el => {
      el.addEventListener('click', () => {
        closePalette();
        openToolkit(el.dataset.cmdToolkit);
      });
    });
    list.querySelectorAll('[data-cmd-profile]').forEach(el => {
      el.addEventListener('click', () => {
        closePalette();
        window.runProfile?.(el.dataset.cmdProfile);
      });
    });
  }

  function navigateTo(view) {
    closePalette();
    if (view === '__activity') { eid('sftkFeedBtn')?.click(); return; }
    if (view === '__report') { if (typeof sftkReportOpen === 'function') sftkReportOpen({ app: 'studio', where: _currentView }); return; }
    navigateToView(view);   // U6: through the hash so Back/Forward work
  }

  function closePalette() {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
    const { navItems, toolkitItems, profileItems } = buildItems(input.value);
    const total = navItems.length + toolkitItems.length + profileItems.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % Math.max(1, total);
      render(input.value);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + Math.max(1, total)) % Math.max(1, total);
      render(input.value);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx < navItems.length) {
        navigateTo(navItems[activeIdx].view);
      } else if (activeIdx < navItems.length + toolkitItems.length) {
        const t = toolkitItems[activeIdx - navItems.length];
        if (t) { closePalette(); openToolkit(t.tab); }
      } else {
        const p = profileItems[activeIdx - navItems.length - toolkitItems.length];
        if (p) { closePalette(); window.runProfile?.(p.id); }
      }
    }
  }

  overlay.innerHTML = `
    <div class="ds-cmd-box">
      <div class="ds-cmd-search-row">
        <span class="ds-cmd-search-icon">${dsIcon('search')}</span>
        <input id="dsCmdInput" class="ds-cmd-input" placeholder="Go to view or run profile…" autocomplete="off" spellcheck="false">
        <span class="ds-cmd-shortcut-hint">ESC to close</span>
      </div>
      <div class="ds-cmd-list" id="dsCmdList"></div>
      <div class="ds-cmd-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
        <span><kbd>Enter</kbd> Select</span>
        <span><kbd>Esc</kbd> Close</span>
      </div>
    </div>`;

  document.body.appendChild(overlay);

  const input = eid('dsCmdInput');
  const list  = eid('dsCmdList');

  render('');
  input.focus();

  input.addEventListener('input', () => {
    activeIdx = 0;
    render(input.value);
  });

  document.addEventListener('keydown', onKey, true);

  // Click outside to close
  overlay.addEventListener('mousedown', e => {
    if (e.target === overlay) closePalette();
  });
}

// ════════════════════════════════════════════════════════════════
// SECURITY MODAL
// ════════════════════════════════════════════════════════════════
function showSecurityModal() {
  showModal(`
    <div class="sec-hero">
      <span class="sec-hero-icon">🔒</span>
      <div class="sec-hero-title">Your data never leaves your browser</div>
      <div class="sec-hero-sub">Salesforce Data Studio is a read-first, locally-executed tool.<br>Here's exactly what it does — and what it never does.</div>
    </div>

    <div class="sec-body">

      <div class="sec-section-title">${window.sftkGlyph('✅ ', '')}What it DOES</div>
      <div class="sec-yes-list">
        <div class="sec-yes-row">
          <span class="sec-yes-icon">🔑</span>
          <span class="sec-yes-text">Uses your <strong>existing Salesforce browser session</strong> — the same cookie your browser already has. No username or password is ever typed into this tool.</span>
        </div>
        <div class="sec-yes-row">
          <span class="sec-yes-icon">📖</span>
          <span class="sec-yes-text">Calls <strong>Salesforce REST &amp; Tooling APIs</strong> on your behalf — purely to read schema, record counts, and flow metadata for the features you activate.</span>
        </div>
        <div class="sec-yes-row">
          <span class="sec-yes-icon">💾</span>
          <span class="sec-yes-text">Saves <strong>only to Chrome's local storage</strong> on this machine: org labels you set, transfer profiles you create, and run history. Nothing is ever uploaded.</span>
        </div>
        <div class="sec-yes-row">
          <span class="sec-yes-icon">✍️</span>
          <span class="sec-yes-text">Writes records to Salesforce <strong>only when you explicitly start a Transfer</strong> — and only to the target org you select, using the profile you reviewed.</span>
        </div>
      </div>

      <div class="sec-section-title">${window.sftkGlyph('🚫 ', '')}What it NEVER does</div>
      <div class="sec-never-list">
        <div class="sec-never-row">
          <span class="sec-never-icon">✗</span>
          <span class="sec-never-text"><strong>Send any data to external servers</strong> — there are no analytics, no telemetry, no backend. Zero third-party requests.</span>
        </div>
        <div class="sec-never-row">
          <span class="sec-never-icon">✗</span>
          <span class="sec-never-text"><strong>Store passwords anywhere</strong> — there's no credential login at all. The tool relies entirely on your existing Chrome Salesforce session.</span>
        </div>
        <div class="sec-never-row">
          <span class="sec-never-icon">✗</span>
          <span class="sec-never-text"><strong>Execute any write operation without your confirmation</strong> — every DML action requires you to pick source, target, and run explicitly.</span>
        </div>
        <div class="sec-never-row">
          <span class="sec-never-icon">✗</span>
          <span class="sec-never-text"><strong>Share data between orgs silently</strong> — Schema View and Deploy Readiness are 100% read-only.</span>
        </div>
        <div class="sec-never-row">
          <span class="sec-never-icon">✗</span>
          <span class="sec-never-text"><strong>Access orgs you haven't opened</strong> — it can only reach orgs that have an active session in your Chrome tabs.</span>
        </div>
      </div>

      <div class="sec-storage-note">
        <strong>${window.sftkGlyph('🔍 ', '')}Fully inspectable:</strong> This is a Chrome extension — you can review every line of code at
        <code>chrome://extensions</code> → Details → Inspect views. All network requests appear in the DevTools Network tab.
        There is no minified or obfuscated code.
      </div>

    </div>

    <div class="ds-modal-footer">
      <button class="ds-btn" data-dsaction="showTerms" title="Read the licence agreement and privacy notes you accepted">📜 Licence &amp; privacy</button>
      <button class="ds-btn ds-btn-primary" data-dsaction="closeModal">Got it — I trust this tool</button>
    </div>`);
}

// ════════════════════════════════════════════════════════════════
// CREDENTIAL VAULT — UI
// ════════════════════════════════════════════════════════════════
function renderWelcome() {
  // Helper: activity footer for a card
  function activityBadge(view) {
    const ts = _activityLog[view];
    const dotCls = ts ? '' : ' ds-act-never';
    const label  = ts ? `Last used ${timeAgo(ts)}` : 'Not used yet';
    return `<div class="ds-welcome-card-activity">
      <span class="ds-welcome-card-activity-dot${dotCls}"></span>
      <span>${label}</span>
    </div>`;
  }

  setMain(`
    <div class="ds-welcome-wrap">
      <div class="ds-welcome-hero">
        <div class="ds-welcome-hero-icon" data-i="cat" aria-hidden="true"></div>
        <div class="ds-welcome-hero-text">
          <div class="ds-welcome-hero-title">Welcome to Salesforce Data Studio</div>
          <div class="ds-welcome-hero-sub">
            A privacy-first toolkit for comparing, transferring, and visualizing data across your Salesforce orgs.
            Open any Salesforce org in Chrome to get started.
          </div>
        </div>
      </div>

      ${_getStartedHtml()}

      <div class="ds-welcome-grid">
        <div class="ds-welcome-card" data-gotoview="orgs">
          <div class="ds-welcome-card-icon">🔌</div>
          <div class="ds-welcome-card-title">Connected Orgs</div>
          <div class="ds-welcome-card-desc">See every Salesforce org you have open in Chrome. The starting point for transfers and reconcile.</div>
          <span class="ds-welcome-card-badge ds-badge-read">Read-only</span>
          ${activityBadge('orgs')}
        </div>
        <div class="ds-welcome-card" data-gotoview="profiles">
          <div class="ds-welcome-card-icon">📦</div>
          <div class="ds-welcome-card-title">Data Deployment</div>
          <div class="ds-welcome-card-desc">Define deployment profiles (objects, orgs, mappings) and run transfers or reconcile between orgs.</div>
          <span class="ds-welcome-card-badge ds-badge-write">Writes records</span>
          ${activityBadge('transfer')}
        </div>
        ${_viewAvailable('readiness') ? `<div class="ds-welcome-card" data-gotoview="readiness">
          <div class="ds-welcome-card-icon">🛡</div>
          <div class="ds-welcome-card-title">Deploy Readiness</div>
          <div class="ds-welcome-card-desc">Compare schemas between orgs — spot missing fields, picklist gaps, and validation rules before a load fails.</div>
          <span class="ds-welcome-card-badge ds-badge-read">Read-only</span>
          ${activityBadge('readiness')}
        </div>` : ''}
        ${_viewAvailable('schema') ? `<div class="ds-welcome-card" data-gotoview="schema">
          <div class="ds-welcome-card-icon">🕸</div>
          <div class="ds-welcome-card-title">Schema View</div>
          <div class="ds-welcome-card-desc">Visualize how objects relate to each other and which flows run on them.</div>
          <span class="ds-welcome-card-badge ds-badge-read">Read-only</span>
          ${activityBadge('schema')}
        </div>` : ''}
      </div>

      <div class="ds-welcome-trust">
        <span class="ds-welcome-trust-icon">🔒</span>
        <span>All operations run <strong>locally in your browser</strong>. No data is ever sent to external servers. ${_viewAvailable('schema') ? 'Schema View and Deploy Readiness are' : 'Deploy Readiness is'} completely read-only.</span>
        <span class="ds-welcome-trust-link" id="dsWelcomeSecBtn">Security details →</span>
      </div>
    </div>
  `);

  // Wire card navigation (U6: through the hash)
  document.querySelectorAll('[data-gotoview]').forEach(card => {
    card.addEventListener('click', () => navigateToView(card.dataset.gotoview));
  });

  eid('dsWelcomeSecBtn')?.addEventListener('click', showSecurityModal);

  // U3: get-started checklist — each step deep-links; dismiss hides it forever.
  eid('dsGsDismiss')?.addEventListener('click', async () => {
    _settings.getStartedDone = true;
    try { await storageSaveSettings(); } catch (_) {}
    eid('dsGetStarted')?.remove();
  });
  document.querySelectorAll('[data-gs-view]').forEach(el =>
    el.addEventListener('click', () => navigateToView(el.dataset.gsView)));
}

// U3: compute the onboarding checklist from REAL state — each step checks
// itself off as the user does the underlying thing. Hidden once every step is
// done or the user dismisses it (persisted in _settings.getStartedDone).
function _getStartedHtml() {
  if (_settings.getStartedDone) return '';
  const orgCount   = allMapOrgs().length;
  const hasProfile = _profiles.length > 0;
  const hasScan    = _profiles.some(p => p.lastScan && (p.lastScan.buckets || p.lastScan.runAt));
  const hasRun     = _history.length > 0;
  const hasCompare = _history.some(h => h.kind === 'compare');

  const steps = [
    { done: orgCount >= 2, view: 'orgs',      label: 'Connect two orgs',       hint: orgCount ? `${orgCount} open` : 'Open two Salesforce tabs' },
    { done: hasCompare,    view: 'compare',   label: 'Compare them',           hint: 'See what differs across objects' },
    { done: hasProfile,    view: 'profiles',  label: 'Create a deployment',    hint: 'Pick objects, orgs & field mapping' },
    { done: hasRun,        view: 'profiles',  label: 'Dry-run, then run it',   hint: 'Validate before writing anything' },
  ];
  const doneN = steps.filter(s => s.done).length;
  if (doneN === steps.length) return '';   // fully onboarded — retire the card

  return `
    <div class="ds-get-started" id="dsGetStarted">
      <div class="ds-gs-head">
        <span class="ds-gs-title">${window.sftkGlyph('🚀 ', '')}Get started <span class="ds-gs-progress">${doneN} of ${steps.length}</span></span>
        <button class="ds-gs-dismiss" id="dsGsDismiss" title="Hide this checklist">✕</button>
      </div>
      <div class="ds-gs-steps">
        ${steps.map((s, i) => `
          <div class="ds-gs-step${s.done ? ' ds-gs-done' : ''}" data-gs-view="${s.view}" title="Go to ${esc(s.label)}">
            <span class="ds-gs-check">${s.done ? window.sftkGlyph('✅', '✓') : (i + 1)}</span>
            <span class="ds-gs-step-body">
              <span class="ds-gs-step-label">${esc(s.label)}</span>
              <span class="ds-gs-step-hint">${esc(s.hint)}</span>
            </span>
          </div>`).join('')}
      </div>
    </div>`;
}

// ── U6: hash routing helpers ────────────────────────────────────
// The set of top-level views that own a sidebar tab (transient sub-views like
// reconcile/builder are NOT hash-routed).
const DS_HASH_VIEWS = new Set([
  'orgs', 'profiles', 'ring', 'picklists', 'history', 'compare', 'readiness', 'schema', 'fields', 'transfer',
  'whatsnew', 'orghealth',
]);

function _viewFromHash() {
  const m = /^#\/([a-z-]+)/.exec(location.hash || '');
  return m && DS_HASH_VIEWS.has(m[1]) && _viewAvailable(m[1]) ? m[1] : null;
}

// Apply a view without touching the hash (used by the hashchange handler and
// initial load). Highlights the tab and renders.
function _applyView(view) {
  document.querySelectorAll('.ds-nav-btn').forEach(b => {
    const on = b.dataset.view === view;
    b.classList.toggle('active', on);
    // E4 a11y: aria-current mirrors the visual active state for screen readers.
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  _currentView = view;
  renderView(view);
}

// Nav entry point: set the hash (which fires hashchange → _applyView). If the
// hash is already this view (e.g. re-click), render directly so it still works.
function navigateToView(view) {
  if (!view) return;
  const target = `#/${view}`;
  if (location.hash === target) _applyView(view);
  else location.hash = target;   // hashchange handler renders
}

// Store builds ship WITHOUT the Labs files — a view whose render function
// isn't loaded falls back to home.
// Palette/hash entries for absent views are filtered by this same check.
function _viewAvailable(view) {
  const need = { readiness: 'renderReadiness', schema: 'renderSchemaView', fields: 'renderFieldAudit',
                 whatsnew: 'renderWhatsNew', orghealth: 'renderOrgHealth', rollback: 'renderRollback',
                 picklists: 'renderPicklists' };   // not in the public build (2026-10-03)
  return !need[view] || typeof window[need[view]] === 'function';
}

// ── Deployment targets: FOLLOW THE RING unless pinned ─────────────────────
// (user decision 2026-07-20). p.targetOrgs === null/undefined means the
// deployment follows the ring — its target set is resolved LIVE here, so
// growing the ring grows every following deployment. An array means the
// user pinned a specific set in the builder. p.targetOrg (the schema
// reference every engine path reads) is kept in sync by syncRingFollowers().
// Campaign 4 phase 2: a deployment never "follows" anything — its orgs are
// picked on the Deploy page from the orgs open in Chrome; sourceOrg/targetOrg
// are the LAST-USED pair. Kept as functions because many callers resolve the
// target through them; `targetOrgs` (the old pinned set) is ignored.
function profileFollowsRing() { return false; }
function profileTargets(p) {
  if (!p) return [];
  // An org is NEVER a target of itself — every record would match itself and
  // a "sync" would write the source onto the source. (2026-07-30)
  const notSelf = u => _orgKey(u) !== _orgKey(p.sourceOrg || '');
  return (p.targetOrg && notSelf(p.targetOrg)) ? [p.targetOrg] : [];
}
// The derived "ring": the preferred source first, then every other org open in
// Chrome. Readers that used to need a configured ring (Deploy Readiness,
// Schema View, Fields audit, the picklist sweep, Org health) keep working on
// exactly this — all open orgs, nothing to configure.
function sftkRingView() {
  const src = currentSourceOrg();
  const open = (typeof sftkOpenOrgs === 'function') ? sftkOpenOrgs().map(x => x.url) : [];
  const others = open.filter(u => !src || _orgKey(u) !== _orgKey(src));
  return { orgs: src ? [src, ...others] : others, sourceUrl: src };
}
// ── Per-target field-mapping overrides (user 2026-07-20) ──────────────────
// node.fieldMappingOverrides = { [orgKey]: { srcField: tgtName|null } } — a
// SPARSE overlay on the base node.fieldMappings for targets whose schema
// genuinely differs (renamed fields). null = exclude for that org only.
// Resolution happens at scan/run launch (treeForTarget) — the engine and
// every downstream consumer keep seeing one plain fieldMappings map.
function sftkResolveMappings(base, overrides, orgKey) {
  const out = { ...(base || {}) };
  const ov = (overrides || {})[orgKey];
  if (ov) for (const k of Object.keys(ov)) out[k] = ov[k];
  return out;
}
function treeForTarget(tree, tgtUrl) {
  if (!tree || !tgtUrl) return tree;
  const key = _orgKey(tgtUrl);
  const hasOv = n => n && n.fieldMappingOverrides && n.fieldMappingOverrides[key];
  const anyOv = (function scan(n) { return !!n && (hasOv(n) || (n.children || []).some(scan)); })(tree);
  if (!anyOv) return tree;   // fast path — nothing to resolve
  const walk = n => ({
    ...n,
    fieldMappings: sftkResolveMappings(n.fieldMappings, n.fieldMappingOverrides, key),
    children: (n.children || []).map(walk),
  });
  return walk(tree);
}

// syncRingFollowers() is gone (campaign 4 phase 2): nothing re-points a deployment.

function renderView(view) {
  if (!_viewAvailable(view)) view = 'orgs';
  _describeCache = {};   // clear per-view to stay fresh
  _refFieldCache = {};   // clear lookup field cache on view switch (may have stale org data)
  renderWorkingPair();   // topbar pair options track newly-detected orgs

  // Sidebar is always visible now (the full-width Org Map home was removed).
  document.querySelector('.ds-body')?.classList.remove('ds-home');

  // Record activity for the welcome screen tiles
  recordActivity(view);

  switch (view) {
    case 'orgs':     renderOrgsPanel();  break;
    case 'profiles': renderProfiles();   break;
    case 'transfer': renderTransfer();   break;
    case 'history':  renderHistory();    break;
    case 'readiness': renderReadiness();   break;
    case 'schema':    renderSchemaView();  break;
    case 'fields':    renderFieldAudit();  break;
    case 'reconcile': renderReconcile();   break;
    case 'deploy':    renderReconcile();   break;   // the seam in renderReconcile routes to renderDeploy
    case 'compare':   renderOrgCompare(); break;
    case 'picklists': renderPicklists();  break;
    case 'ring':      renderRing();       break;
    case 'rollback':  if (typeof window.renderRollback === 'function') window.renderRollback(); else renderHistory(); break;   // ↩ the rollback page (campaign 4 phase 7)
    // The Org Seeder ships only in the dev build while it is hardened
    // (user 2026-08-31: "I dont want the org seeder to be available now.
    // we need to test it more") — the packer strips its file and nav. A
    // remembered last-view of 'seed' must land somewhere real, not on a
    // blank page.
    case 'seed':
      if (typeof window.renderSeed === 'function') window.renderSeed();
      else { _currentView = 'profiles'; renderProfiles(); }
      break;
    case 'whatsnew':  renderWhatsNew();     break;   // T10 — studio-whatsnew.js
    case 'orghealth': renderOrgHealth();    break;   // campaign 3 phase 8 — studio-orghealth.js
  }
}

// U5: sync-status strip — answers "is anything out of sync?" right on the
// landing page, aggregating deployments that already have a fresh scan. Zero
// new API calls: reads profile.lastScan buckets. Each tile → Transfer.
function _syncStatusStripHtml() {
  const tiles = [];
  for (const p of _profiles) {
    const s = p.lastScan;
    if (!s || !s.runAt) continue;
    // A lastScan stamped for a DIFFERENT pair describes an older
    // configuration — its counts must never render under the current
    // pair's label (same stamp law as the ring matrix and the chooser).
    const stale = !!((s.sourceOrg && sftkOrgKey(s.sourceOrg) !== sftkOrgKey(p.sourceOrg || ''))
      || (s.targetOrg && sftkOrgKey(s.targetOrg) !== sftkOrgKey(p.targetOrg || '')));
    const missing = (s.missingInTarget || []).length;
    const changed = (s.changed || []).length;
    const extra   = (s.onlyInTarget || []).length;
    const drift   = missing + changed + extra;
    // CHILDREN gate this tile too (user 2026-08-18, live: the tile said
    // "✓ in sync" over 463 wrong child links — it read ROOT buckets only).
    // Fresh child scans with work count against sync; child sections with
    // no fresh scan make the pair UNVERIFIED, never silently clean.
    let kidNeed = 0, kidUnscanned = 0;
    const walkKid = (node, pathKey) => {
      const obj = node.objectType || node.childSObject || '?';
      const cs = s.children?.[pathKey];
      const fresh = !!(cs && cs.status === 'success' && cs.rootRunAt === s.runAt && cs.objectType === obj);
      if (!fresh) kidUnscanned++;
      else kidNeed += (cs.missingInTarget || []).length + (cs.changed || []).length
        + (cs.linkMismatch || []).length + (cs.onlyInTarget || []).length;
      (node.children || []).forEach((g, j) => walkKid(g, `${pathKey}.${j}`));
    };
    (p.tree?.children || []).forEach((c, i) => walkKid(c, String(i)));
    // 📎 Files gate the verdict everywhere — this tile included.
    const fMiss = (s.fileDrift && !s.fileDrift.error && s.fileDrift.records) || 0;
    const fErr  = !!s.fileDrift?.error;
    tiles.push({ id: p.id, name: p.name, missing, changed, extra, drift,
      kidNeed, kidUnscanned, fMiss, fErr, stale,
      src: p.sourceOrg, tgt: p.targetOrg, at: s.runAt });
  }
  if (!tiles.length) return '';
  sftkSyncTileOrder(tiles);
  return `
    <div class="ds-sync-strip">
      <div class="ds-sync-strip-title">Sync status <span class="ds-sync-strip-sub">from your last scans · latest first</span></div>
      <div class="ds-sync-tiles">
        ${tiles.slice(0, 6).map(t => {
          const clean = !t.stale && t.drift === 0 && !t.kidNeed && !t.fMiss;
          let stats;
          if (t.stale) {
            stats = '<span class="ds-sync-c">scan is for a different org pair — rescan</span>';
          } else if (clean) {
            stats = t.fErr ? '<span class="ds-sync-c">✓ fields · 📎 file check failed</span>'
              : t.kidUnscanned
                ? `<span class="ds-sync-clean" title="Root object in sync — ${t.kidUnscanned} child section(s) have no fresh scan, so child records are UNVERIFIED. Open Transfer and scan them.">✓ root · children unverified</span>`
                : '<span class="ds-sync-clean">✓ in sync</span>';
          } else {
            stats = `${t.missing ? `<span class="ds-sync-m">${t.missing} missing</span>` : ''}
                   ${t.changed ? `<span class="ds-sync-c">${t.changed} changed</span>` : ''}
                   ${t.extra ? `<span class="ds-sync-e">${t.extra} only in target</span>` : ''}
                   ${t.kidNeed ? `<span class="ds-sync-c">${t.kidNeed} child record(s)</span>` : ''}
                   ${t.fMiss ? `<span class="ds-sync-c">📎 ${t.fMiss} missing files</span>` : ''}`;
          }
          return `
          <div class="ds-sync-tile${clean && !t.kidUnscanned && !t.fErr ? ' ds-sync-ok' : ''}" data-sync-profile="${esc(t.id)}"
               title="Open Transfer for ${esc(t.name)}">
            <div class="ds-sync-tile-name">${esc(t.name)}</div>
            <div class="ds-sync-tile-pair">${esc(orgLabel(t.src))} → ${esc(orgLabel(t.tgt))}</div>
            <div class="ds-sync-tile-stats">${stats}</div>
            <div class="ds-sync-tile-age">${t.at ? esc(timeAgo(t.at)) : ''}</div>
          </div>`;
        }).join('')}
      </div>
    </div>`;
}

// ════════════════════════════════════════════════════════════════
// CONNECTED ORGS PANEL
// ════════════════════════════════════════════════════════════════
function renderOrgsPanel() {
  // Orgs are detected purely from open Salesforce browser tabs now —
  // credential-based stored orgs were removed. We still remember orgs seen
  // before (in _orgs) so they show as "not open" with their last-seen time.
  const allOrgUrls = [
    ...new Set([
      ..._allSessions.map(s => s.orgUrl),
      ...(_orgUrl ? [_orgUrl] : []),
      ...Object.keys(_orgs)
    ])
  ].filter(Boolean);

  const rowsHtml = allOrgUrls.map(url => {
    const urlKey     = _orgKey(url);
    const isOnline   = _allSessions.some(s => _orgKey(s.orgUrl) === urlKey) || _orgKey(_orgUrl) === urlKey;
    const isCurrent  = url === _orgUrl;
    const orgData    = _orgs[url] || {};
    const label      = orgLabel(url);
    const host       = (() => { try { return new URL(url).hostname; } catch { return url; } })();
    const lastSeen   = timeAgo(orgData.lastSeen);
    const syncCount  = _history.filter(h => h.sourceOrg === url || h.targetOrg === url).length;

    return `
      <div class="ds-org-row ${isCurrent ? 'ds-org-row--active' : ''}">
        <div class="ds-org-row-icon">${window.sftkGlyph(isOnline ? '🟢' : '⚫', '')}</div>
        <div class="ds-org-row-info">
          <div class="ds-org-row-label">
            ${esc(label)}
            ${prodBadge(url)}
            ${orgData.readOnly ? `<span class="ds-org-badge-current ds-badge-warn" title="Writes are locked: no tool in this extension can insert, update, delete or deploy into this org until you unlock it">${dsIcon('lock')}writes locked</span>` : ''}
            ${isCurrent ? '<span class="ds-org-badge-current">current tab</span>' : ''}
          </div>
          <div class="ds-org-row-url">${esc(host)}</div>
          <div class="ds-org-row-meta">
            Last seen ${lastSeen} · ${syncCount} transfer${syncCount !== 1 ? 's' : ''} logged
          </div>
        </div>
        <div class="ds-org-row-status ${isOnline ? 'ds-org-row-status--online' : 'ds-org-row-status--offline'}">
          ${isOnline ? '● Connected' : '○ Not open'}
        </div>
        <div class="ds-org-row-actions">
          ${!isOnline ? `<button class="ds-btn ds-btn-sm" data-dsaction="openOrgTab" data-arg="${esc(url)}" title="Open this org in a new Chrome tab — refreshes its session so the Studio can reach it">↗ Open</button>` : ''}
          <button class="ds-btn ds-btn-sm" data-dsaction="compareOrgFrom" data-arg="${esc(url)}" title="Compare this org's data against another org (opens Org Compare with this org as the source)">${window.sftkGlyph('🔍 ', '')}Compare with…</button>
          <button class="ds-btn ds-btn-sm" data-dsaction="editOrgLabel" data-arg="${esc(url)}">${window.sftkGlyph('✏ ', '')}Rename</button>
          <button class="ds-btn ds-btn-sm${orgData.guardAsProd ? ' ds-btn-config--active' : ''}" data-dsaction="toggleGuardProd" data-arg="${esc(url)}" title="${orgData.guardAsProd ? 'Stop treating this org like production (its real type is used again)' : 'Treat this org like PRODUCTION everywhere: every write asks you to type the org name, hard delete is refused, the badge shows. For a full-copy or UAT sandbox — or to see the production gates before you have a production org.'}">${orgData.guardAsProd ? '🛑 Guarded as production' : '🛑 Guard as production'}</button>
          <button class="ds-btn ds-btn-sm" data-dsaction="toggleReadOnly" data-arg="${esc(url)}" title="${orgData.readOnly ? 'Allow writes to this org again' : 'A safety lock, not a mode: while it is on, NOTHING in this extension can write to this org — not a deployment, not ← “target wins” into a source, not a delete, not a picklist or metadata deploy. Use it on production and on any org you only ever read from.'}">${orgData.readOnly ? `${window.sftkGlyph('🔓 ', '')}Unlock writes` : `${window.sftkGlyph('🔒 ', '')}Lock writes`}</button>
          ${!isOnline
            ? `<button class="ds-btn ds-btn-sm ds-btn-danger" data-dsaction="removeOrg" data-arg="${esc(url)}">✕</button>` : ''}
        </div>
      </div>`;
  }).join('');

  setMain(`
    ${dsViewHeader({
      icon: 'plug',
      title: 'Connected Orgs',
      // Same two numbers as before, in the same order, from the same arrays —
      // the count moves into the header's count slot, its meaning unchanged.
      subtitle: `${allOrgUrls.length} org${allOrgUrls.length !== 1 ? 's' : ''} known`,
      count: `${_allSessions.length} currently open in Chrome`,
      actions: `<button class="ds-btn ds-btn-primary" id="dsRefreshOrgsBtn">${dsIcon('refresh')}Refresh from open tabs</button>`,
    })}

    <!-- Was five hardcoded hex values in an inline style, so this panel stayed
         a light-blue card with #014486 text in DARK mode — the one element on
         this screen that never flipped. It is a class on the brand tokens now,
         which re-point per theme.
         Shown only until two orgs are known (owner 2026-11-28, pointing at it: "not sure we need this one"):
         it explains how an org gets here, and with a source and a target on the list that is known. -->
    ${allOrgUrls.length >= 2 ? '' : `<div class="ds-callout">
      <strong>${dsIcon('bulb')}How it works:</strong> The Studio auto-detects any Salesforce org you have open in a Chrome tab.
      Open an org in Chrome, then click <em>Refresh from open tabs</em> to add it. No Connected App or passwords —
      your existing browser session is used securely. Transfers and reconcile run against orgs that are open in a tab.
    </div>`}

    ${_syncStatusStripHtml()}

    ${!allOrgUrls.length ? `
      <div class="ds-empty-page">
        <div class="ds-empty-icon">${window.sftkCatSvg('sleep', 72)}</div>
        <div class="ds-empty-title">No orgs detected yet</div>
        <div class="ds-empty-sub">Open a Salesforce org in any Chrome tab, then click <strong>Refresh from open tabs</strong>.</div>
      </div>` : `
      <div class="ds-orgs-grid">
        ${rowsHtml}
      </div>`}
  `);

  // U5: sync tiles deep-link into Transfer for that profile.
  eid('dsMain')?.querySelectorAll('[data-sync-profile]').forEach(t =>
    t.addEventListener('click', () => window.openReconcile?.(t.dataset.syncProfile)));

  eid('dsRefreshOrgsBtn')?.addEventListener('click', async () => {
    const btn = eid('dsRefreshOrgsBtn');
    if (btn) { btn.disabled = true; btn.textContent = `${window.sftkGlyph('🔄 ', '')}Refreshing…`; }
    const allRes = await sendBg({ type: 'GET_ALL_SF_SESSIONS' });
    _allSessions = allRes?.sessions || [];
    _allSessionsOk = _allSessionsOk || Array.isArray(allRes?.sessions);
    _ring = sftkRingView();
    _allSessions.forEach(s => upsertOrg(s.orgUrl, s.label));
    await storageSaveOrgs();
    renderOrgsPanel();
  });

  // Detect org types (prod / sandbox / dev) for online orgs that don't have
  // a cached answer yet. Fire-and-forget; re-renders once when something new
  // comes back. ensureOrgType caches results, so this settles quickly and
  // can't loop (offline orgs stay 'unknown' and are simply skipped).
  (async () => {
    let changed = false;
    for (const url of allOrgUrls) {
      if (cachedOrgType(url) !== 'unknown') continue;
      const live = _allSessions.some(s => _orgKey(s.orgUrl) === _orgKey(url));
      if (!live) continue;
      const t = await ensureOrgType(url);
      if (t !== 'unknown') changed = true;
    }
    if (changed && _currentView === 'orgs') renderOrgsPanel();
  })();
}

window.editOrgLabel = function(orgUrl) {
  const current = _orgs[orgUrl]?.label || orgLabel(orgUrl);
  sftkDialog({
      title: `${window.sftkGlyph('✏ ', '')}Rename Org`,
      sev: 'neutral',
      bodyHtml: `
      <div class="ds-org-edit-row">
        <label class="ds-lbl">Friendly label</label>
        <input id="dsOrgLabelInput" class="ds-input" value="${esc(current)}" placeholder="e.g. Production, QA Sandbox">
      </div>
      <div style="font-size:11px;color:var(--subtext)">${esc(orgUrl)}</div>
    `,
      actions: [{ label: `Cancel`, kind: 'secondary', attrs: 'data-dsaction="closeModal"' }, { id: 'dsOrgLabelSave', label: `Save`, kind: 'primary' }],
    });
  setTimeout(() => {
    eid('dsOrgLabelInput')?.focus();
    eid('dsOrgLabelSave')?.addEventListener('click', async () => {
      const newLabel = eid('dsOrgLabelInput')?.value.trim();
      if (!newLabel) return;
      if (!_orgs[orgUrl]) _orgs[orgUrl] = {};
      _orgs[orgUrl].label = newLabel;
      await storageSaveOrgs();
      closeModal();
      renderOrgsPanel();
    });
  }, 50);
};

// Per-org read-only lock (Security S4). The flag lives on _orgs[url].readOnly;
// enforcement is in the service worker at the fetch chokepoint (any non-GET
// to a locked org throws), so every write path — transfers, reconcile,
// deletes, metadata deploys, popup tools — is covered by one gate.
// Is this org write-locked? Matched by org IDENTITY (a profile may store the
// URL in another domain form than Connected Orgs does). Pages use it to say so
// up front; the service-worker chokepoint stays the enforcement.
window.sftkOrgLocked = function(orgUrl) {
  const want = _orgKey(orgUrl);
  if (!want) return false;
  return Object.entries(_orgs || {}).some(([u, o]) => o && o.readOnly && _orgKey(u) === want);
};

window.toggleOrgReadOnly = async function(orgUrl) {
  if (!_orgs[orgUrl]) _orgs[orgUrl] = {};
  const on = !_orgs[orgUrl].readOnly;
  _orgs[orgUrl].readOnly = on;
  await storageSaveOrgs();
  showToast(on
    ? `${window.sftkGlyph('🔒 ', '')}Writes to ${orgLabel(orgUrl)} are locked — nothing in this extension can change it until you unlock`
    : `${window.sftkGlyph('🔓 ', '')}${orgLabel(orgUrl)} is writable again`, on ? 'warning' : 'success');
  renderOrgsPanel();
};

window.toggleOrgGuardProd = async function(orgUrl) {
  if (!_orgs[orgUrl]) _orgs[orgUrl] = {};
  const on = !_orgs[orgUrl].guardAsProd;
  _orgs[orgUrl].guardAsProd = on;
  await storageSaveOrgs();
  showToast(on
    ? `🛑 ${orgLabel(orgUrl)} is now treated like PRODUCTION — every write will ask you to type its name`
    : `${orgLabel(orgUrl)} is back to its real org type`, on ? 'warning' : 'success');
  renderOrgsPanel();
};

window.removeOrg = function(orgUrl) {
  sftkDialog({
      title: `Remove Org`,
      sev: 'red',
      bodyHtml: `
Remove <strong>${esc(orgLabel(orgUrl))}</strong> from the org list? This only removes it from the Studio's memory — it won't affect your Salesforce account.`,
      actions: [{ label: `Cancel`, kind: 'secondary', attrs: 'data-dsaction="closeModal"' }, { id: 'dsOrgRemoveConfirm', label: `Remove`, kind: 'danger' }],
    });
  eid('dsOrgRemoveConfirm')?.addEventListener('click', async () => {
    delete _orgs[orgUrl];
    // The ring must not keep pointing at an org the map no longer knows —
    // a removed source used to survive as _ring.sourceUrl, so new
    // deployments silently seeded sourceOrg with an org whose select showed
    // "— Select source org —" (Fable recheck, behaviour audit).
    // The topbar mirror must fall with the crown (review w703wnvrm): a
    // surviving _workingPair.src keeps currentSourceOrg() returning the
    // removed org — the closed <select> then displays whichever candidate
    // sorts first (impersonation), and new deployments seed from a ghost.
    if (typeof _workingPair === 'object' && _workingPair) {
      let wpDirty = false;
      if (_workingPair.src && _orgKey(_workingPair.src) === _orgKey(orgUrl)) { _workingPair.src = ''; wpDirty = true; }
      if (_workingPair.tgt && _orgKey(_workingPair.tgt) === _orgKey(orgUrl)) { _workingPair.tgt = ''; wpDirty = true; }
      if (wpDirty) { try { await storageSaveWorkingPair(); } catch (_) {} }
    }
    await storageSaveOrgs();
    closeModal();
    renderOrgsPanel();
    renderWorkingPair();
  });
};

// ════════════════════════════════════════════════════════════════
// ORG MAP — SVG visual flowchart with draggable nodes + connections
// ════════════════════════════════════════════════════════════════

// Build a list of all known orgs from browser sessions + remembered orgs.
// (Credential-based stored orgs were removed.) Used by EVERY org dropdown
// (profile builder, transfer/reconcile, Deploy Readiness, Schema View,
// Org Compare, sequences). Each entry: { url, label }.
// The URL is the org's ONE identity everywhere — the old base64 `id`
// indirection (only Readiness/Schema used it) is gone.
function allMapOrgs() {
  const map = new Map();   // keyed by URL — the only truly unique key
  // Remembered orgs (sftk_orgs) — everything seen in Chrome before.
  for (const [url, data] of Object.entries(_orgs)) {
    if (!map.has(url)) map.set(url, { url, label: data.label || orgLabel(url) });
  }
  // Current browser sessions — anything open right now, even if never seen.
  const liveUrls = [...(_orgUrl ? [_orgUrl] : []), ..._allSessions.map(s => s.orgUrl)];
  for (const url of liveUrls) {
    if (!url || map.has(url)) continue;
    map.set(url, { url, label: orgLabel(url) });
  }
  return [...map.values()];
}

// ── Org-status option labels ─────────────────────────────────────────
// Native <select> options can't render HTML, so emoji is the one styling
// channel available: 🟢 = org open in Chrome with a live session, ⚪ = known
// but not currently open. Used by every org picklist (Profile Builder,
// Run Transfer, Readiness, Schema View, Field Mapping, Org Compare).
// Set of org-identity keys (not raw URLs) for every org open in a tab, so an
// org counts as "online" no matter which domain form its dropdown value was
// stored in. Matches the same key logic _resolveSession uses.
function _liveOrgSet() {
  return new Set(_buildAllSessions().filter(s => s.sid).map(s => _orgKey(s.orgUrl)));
}
// Whether the live set is KNOWLEDGE or a partial guess — true only after a
// GET_ALL_SF_SESSIONS round-trip completed. Consumers must branch on this,
// not on set size (the active-tab session alone makes size 1 while
// enumeration may have failed, silently disabling every open target).
function _liveKnown() { return _allSessionsOk; }
// The orgs open in Chrome RIGHT NOW, deduped by org key — the only orgs a
// deployment can run between (campaign 4 phase 2, user 2026-10-01: "run and
// compare just between all open orgs in the browser"). Each: { url, key,
// label }. Empty until the session enumeration completed (see _liveKnown).
function sftkOpenOrgs() {
  if (typeof _buildAllSessions !== 'function') return [];
  const seen = new Map();
  for (const s of _buildAllSessions()) {
    if (!s || !s.sid || !s.orgUrl) continue;
    const key = _orgKey(s.orgUrl);
    if (!seen.has(key)) seen.set(key, { url: s.orgUrl, key, label: orgLabel(s.orgUrl) });
  }
  return [...seen.values()];
}
function orgOptionLabel(url, label, liveSet) {
  const live = liveSet || _liveOrgSet();
  // Liveness markers only when the live set is KNOWLEDGE (enumeration
  // completed), not a partial guess. Painting '⚪ … (not open)' on unknown
  // data contradicted the fan-out advice on the very same row, which
  // correctly lets unknown targets through. Unknown → no marker at all.
  // (typeof guard: tests extract this function standalone.)
  const known = (typeof _liveKnown === 'function') ? _liveKnown() : live.size > 0;
  const on = known && live.has(_orgKey(url));
  // E4 pro mode: status dots drop (the "(not open)" suffix already carries
  // the offline state). The 👑 crown suffix is gone with the crown (campaign 4).
  return `${known ? window.sftkGlyph(on ? '🟢 ' : '⚪ ', '') : ''}${label || orgLabel(url)}${known && !on ? ' (not open)' : ''}`;
}

// ── Working org pair (topbar control) ─────────────────────────────
// Lives in the static topbar (outside #dsMain) so it survives every view
// re-render; renderView() repaints it so the options track newly-detected
// orgs. Changing the pair persists it and re-renders the current view —
// views are stateless full re-renders, so that's the whole propagation.
// M2: the topbar control is now a single SOURCE-OF-TRUTH chip (the old
// two-org PAIR was the wrong shape for a multi-org ring — user decision).
// It shows the ring's golden org; clicking picks a different source; the
// gear opens the Sync Ring view. _workingPair.src mirrors the choice so all
// existing default-seeding paths keep working; _workingPair.tgt is retired.
// THE one answer to "which org is the source right now" — the ring's source of
// truth, else the working pair. Everything that needs a default source must
// call this: the topbar chip resolved it one way and the Profile Builder
// another (_workingPair.src alone), so a new deployment could open with an
// empty source while the topbar plainly showed one (user 2026-07-30).
function currentSourceOrg() {
  return (typeof _workingPair === 'object' && _workingPair?.src) || '';
}

// ── The preferred source ──────────────────────────────────────────────────
// Campaign 4 phase 2: there is no crown. The "preferred source" is only the
// org the user picked last (on the Deploy page, the All-orgs page or in the
// Builder) — the default the next pick starts from. Setting it re-points
// NOTHING and rescans nothing (user 2026-10-01: "profiles are getting broken
// when we change a source").
async function dsSetPreferredSource(url, opts = {}) {
  if (!url) return { changed: false };
  if (_workingPair.src && _orgKey(_workingPair.src) === _orgKey(url)) return { changed: false };
  _workingPair.src = url;
  try { storageSaveWorkingPair(); } catch (_) {}
  _ring = sftkRingView();
  renderWorkingPair();
  if (opts.rerender !== false) {
    if (eid('dsProfileName') && typeof renderBuilder === 'function') renderBuilder();
    else renderView(_currentView);
  }
  return { changed: true };
}
window.dsSetPreferredSource = dsSetPreferredSource;

function renderWorkingPair() {
  const el = eid('dsWorkingPair');
  if (!el) return;
  // Read-only: the orgs open in Chrome right now. Picking happens where it
  // matters — on the Deploy page (From → To) and the All-orgs page.
  const open = (typeof sftkOpenOrgs === 'function') ? sftkOpenOrgs() : [];
  const known = (typeof _liveKnown === 'function') ? _liveKnown() : open.length > 0;
  if (!known) { el.innerHTML = ''; return; }
  const names = open.map(o => esc(o.label)).join(' · ');
  el.innerHTML = `<button id="dsOpenOrgsChip" class="ds-pair-chip" title="${open.length ? `Open in Chrome: ${names.replace(/"/g, '&quot;')} — deployments run between these. Click for all open orgs at a glance.` : 'No Salesforce org is open in a Chrome tab'}">${window.sftkGlyph('🟢 ', '')}${open.length} org${open.length === 1 ? '' : 's'} open${open.length ? `<span class="ds-pair-chip-names"> · ${names}</span>` : ''}</button>`;
  eid('dsOpenOrgsChip')?.addEventListener('click', () => navigateToView('ring'));
}

// Resolve an org URL (the value of every org <select>) to a live session
// { orgUrl, sid } — or null when that org isn't open in any Chrome tab.
// Used by Deploy Readiness + Schema View before each check/load.
async function getOrgSession(orgUrl) {
  if (!orgUrl) return null;
  // Refresh open-tab sessions so we hand back the freshest SID available.
  const freshRes = await sendBg({ type: 'GET_ALL_SF_SESSIONS' });
  if (Array.isArray(freshRes?.sessions)) _allSessionsOk = true;
  if (freshRes?.sessions?.length) _allSessions = freshRes.sessions;
  _ring = sftkRingView();
  const sess = _resolveSession(orgUrl, _buildAllSessions());
  return (sess && sess.sid) ? sess : null;
}

// Called from org card button — "Transfer" on an org means "copy data INTO
// this org" (user-confirmed intent): seed it as the run-time TARGET override
// so it survives renderTransfer's profile-org resolution. The user can still
// switch or swap orgs on the Run Transfer page.
window.startTransferFrom = function(targetOrg) {
  if (typeof sftkDeployViewOn === 'function' && sftkDeployViewOn()) {
    _currentView = 'profiles'; renderProfiles();
    return showToast(`Pick a deployment and press 🚀 Deploy — ${orgLabel(targetOrg)} can be chosen as its target there.`, 'info', 7000);
  }
  _transferOrgOverride = { src: null, tgt: targetOrg };
  // Transfer is now reachable as a sub-page of Data Deployment, not as
  // its own sidebar item. Highlight Data Deployment so the nav stays
  // consistent with where the user is.
  document.querySelectorAll('.ds-nav-btn').forEach(b => { b.classList.remove('active'); b.removeAttribute('aria-current'); });
  const profBtn = document.querySelector('[data-view="profiles"]');
  if (profBtn) { profBtn.classList.add('active'); profBtn.setAttribute('aria-current', 'page'); }
  _currentView = 'profiles';
  renderTransfer();
};


// ── The dry run's mark is the flask icon, everywhere (owner 2026-11-27: "old icon is here as well. use something
// new") ── The run log, the progress cards, the chips, the toasts and the dialogs all write the test-tube emoji in
// their text. Instead of touching every string, the Studio draws it: each one that reaches the page is wrapped,
// the flask icon is shown and the character stays in the text (hidden), so what reads the log's text still finds it.
const SFTK_FLASK_CH = '\u{1F9EA}';
function sftkFlaskify(root) {
  if (!root || (root.nodeType !== 1 && root.nodeType !== 3)) return 0;
  const todo = [];
  if (root.nodeType === 3) { if (root.nodeValue.includes(SFTK_FLASK_CH)) todo.push(root); }
  else { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue.includes(SFTK_FLASK_CH)) todo.push(n); }
  let made = 0;
  for (const t of todo) {
    const p = t.parentElement;
    if (!p || p.closest('.ds-flask, script, style, textarea, option, title, [contenteditable]')) continue;
    const frag = document.createDocumentFragment();
    t.nodeValue.split(SFTK_FLASK_CH).forEach((part, i) => {
      if (i) {
        const s = document.createElement('span'); s.className = 'ds-flask';
        s.innerHTML = `${dsIcon('flask')}<span class="ds-flask-t">${SFTK_FLASK_CH}</span>`;
        frag.appendChild(s); made++;
      }
      if (part) frag.appendChild(document.createTextNode(part));
    });
    t.replaceWith(frag);
  }
  return made;
}
if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {
  new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'characterData') sftkFlaskify(m.target);
      else for (const n of m.addedNodes) sftkFlaskify(n);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  if (document.body) sftkFlaskify(document.body);
}

// PURE. The Sync status tiles, the latest scan first (owner 2026-11-28, the strip on Connected Orgs: "we should show the
// latest first" — it was ordered by how much differs, so a scan of a minute ago could sit last, or past the six shown).
// Two scans of the same moment: the one with more to do first. Sorts in place and returns the list.
function sftkSyncTileOrder(tiles) {
  const t = x => { const n = typeof x.at === 'number' ? x.at : Date.parse(x.at); return Number.isFinite(n) ? n : 0; };
  const work = x => (x.drift || 0) + (x.kidNeed || 0) + (x.fMiss || 0);
  return (tiles || []).sort((a, b) => t(b) - t(a) || work(b) - work(a));
}
