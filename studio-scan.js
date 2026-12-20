'use strict';
// ── Production-org guard (Phase 5) ────────────────────────────
// prod = a real production org: NOT a sandbox, NOT a Developer Edition, NOT
// a trial. Detected once per org via the Organization object and cached on
// _orgs[url] for a week. Everything reads the CACHE synchronously (badges);
// destructive paths await ensureOrgType before writing.
// PURE. Has the user asked for this org to be treated like production
// (Connected Orgs → 🛑 Guard as production)? Matched by org identity, like
// the write lock. A full-copy UAT sandbox earns the same typed gates as
// production; it is also the only way to exercise those gates without one
// (user 2026-09-22: "i dont have production org").
function sftkOrgGuardedAsProd(orgs, orgUrl) {
  const want = _orgKey(orgUrl);
  if (!want) return false;
  return Object.entries(orgs || {}).some(([u, o]) => o && o.guardAsProd === true && _orgKey(u) === want);
}

async function ensureOrgType(orgUrl) {
  if (!orgUrl) return 'unknown';
  if (sftkOrgGuardedAsProd(_orgs, orgUrl)) return 'production';
  const key = _orgKey(orgUrl);
  const hit = Object.entries(_orgs).find(([u, v]) =>
    _orgKey(u) === key && v.orgType && (Date.now() - (v.orgTypeAt || 0)) < 7 * 864e5);
  if (hit) return hit[1].orgType;
  const sess = _resolveSession(orgUrl, _buildAllSessions());
  if (!sess?.sid) return cachedOrgType(orgUrl);   // offline → best effort
  const q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
    query: 'SELECT IsSandbox, OrganizationType, TrialExpirationDate FROM Organization' });
  const o = q?.records?.[0];
  if (!o) return cachedOrgType(orgUrl);
  const type = o.IsSandbox ? 'sandbox'
    : (o.OrganizationType === 'Developer Edition' || o.TrialExpirationDate) ? 'dev'
    : 'production';
  if (!_orgs[orgUrl]) _orgs[orgUrl] = {};
  _orgs[orgUrl].orgType   = type;
  _orgs[orgUrl].orgTypeAt = Date.now();
  await storageSaveOrgs();
  return type;
}
// Cache-only read (synchronous) — for badges in render paths.
function cachedOrgType(orgUrl) {
  if (!orgUrl) return 'unknown';
  if (sftkOrgGuardedAsProd(_orgs, orgUrl)) return 'production';
  const key = _orgKey(orgUrl);
  const hit = Object.entries(_orgs).find(([u, v]) => _orgKey(u) === key && v.orgType);
  return hit ? hit[1].orgType : 'unknown';
}
function prodBadge(orgUrl) {
  const t = cachedOrgType(orgUrl);
  if (t === 'production' && sftkOrgGuardedAsProd(_orgs, orgUrl)) return '<span class="ds-org-badge-prod" title="You asked for this org to be GUARDED like production (Connected Orgs) — every write asks you to type its name, hard delete is refused.">guarded</span>';
  if (t === 'production') return '<span class="ds-org-badge-prod" title="This is a PRODUCTION org — writes here affect real users. Destructive operations require typed confirmation; hard delete is disabled.">PROD</span>';
  if (t === 'sandbox')    return '<span class="ds-org-badge-sbx" title="Sandbox org">sandbox</span>';
  return '';
}

// 🎯 match-accuracy chip for a graded scan (acc = sftkScanAccuracy(scan)).
// compact=true → just "🎯 97%" (Tree Diff cells); full → fields + wording.
// Shared by the Transfer header and Tree Diff (both load after this file).
function accuracyChip(acc, compact) {
  if (!acc) return '';
  const tone = acc.grade === 'high' ? 'background:#dcfce7;color:#166534'
             : acc.grade === 'ok'   ? 'background:#fef3c7;color:#92400e'
             :                        'background:#fee2e2;color:#991b1b';
  const why = [];
  if (acc.blank)  why.push(`${acc.blank} row(s) have a blank key (unmatchable)`);
  if (acc.dup)    why.push(`${acc.dup} row(s) share duplicated keys (ambiguous)`);
  if (acc.memory) why.push(`${acc.memory} pair(s) matched from 🧠 memory (Id-exact)`);
  const kind = acc.strategy === 'externalId' ? ' (external ID)'
             : acc.fields.length > 1 ? ' (composite key)' : '';
  const title = `Matched by ${acc.fields.join(' + ')}${kind} — ${acc.pct}% of the `
    + `${acc.total} row(s) scanned have a usable, unambiguous key.`
    + (why.length ? ` ${why.join('; ')}.` : '')
    + ` Improve it: deployment ✏ Edit → 🔎 Pick records → Matching (combine up to 4 fields, or use an external ID).`;
  return `<span class="ds-acc-chip" style="font-size:11px;padding:1px 7px;border-radius:9px;white-space:nowrap;${tone}" title="${esc(title)}">🎯 ${compact ? '' : esc(acc.fields.join(' + ')) + ' · '}${acc.pct}%${compact ? '' : ' key confidence'}</span>`;
}

// Typed confirmation for destructive writes into a production org: the user
// must type the org's label exactly before Proceed enables.
function confirmTypedProd(orgLabelStr, actionSummary) {
  return new Promise(resolve => {
    sftkDialog({
      title: `🛑 Production org`,
      sev: 'red',
      bodyHtml: `
        <p>You're about to <strong>${esc(actionSummary)}</strong> in <strong>${esc(orgLabelStr)}</strong> — which looks like a <strong>PRODUCTION</strong> org.</p>
        <p style="margin-top:8px">Type the org name to confirm: <code>${esc(orgLabelStr)}</code></p>
        <input id="dsProdConfirmInput" class="ds-input" autocomplete="off" placeholder="${esc(orgLabelStr)}">
      `,
      actions: [{ id: 'dsProdCancel', label: `Cancel`, kind: 'secondary' }, { id: 'dsProdGo', label: `Proceed`, kind: 'danger', disabled: true }],
    });
    const inp = eid('dsProdConfirmInput'), go = eid('dsProdGo');
    inp?.addEventListener('input', () => { if (go) go.disabled = inp.value.trim() !== orgLabelStr; });
    inp?.focus();
    eid('dsProdCancel')?.addEventListener('click', () => { closeModal(); resolve(false); });
    go?.addEventListener('click', () => { closeModal(); resolve(true); });
  });
}

// ── Run progress channel (Phase 3) ────────────────────────────
// Connects a Port to the service worker before a transfer/sequence/reconcile.
// The engine streams progress events through it (which also keeps the MV3
// worker alive during long runs) and honors {cmd:'cancel'} between batches.
function _openRunPort(onEvent) {
  try {
    const port = chrome.runtime.connect({ name: 'sftk-run-progress' });
    if (onEvent) port.onMessage.addListener(onEvent);
    return port;
  } catch (_) { return null; }
}

// Renders progress events into a log element: one LIVE line per object
// (updated in place per batch) + a step line per sequence step.
// _runProgressHandler moved to sftk-run-progress.js (sftkRunProgressHandler,
// plus an alias under the old name) — campaign 4 phase 1.

// ── Save profile ──────────────────────────────────────────────
// Write the in-memory _editingProfile to _profiles + chrome.storage, without
// navigating away from the builder. Used by Apply handlers (field mapping,
// lookup resolution) so partial edits stick to disk immediately — otherwise
// users hit "Apply" and assume it saved, then close the builder and lose it.
async function commitEditingProfile() {
  if (!_editingProfile) return;
  const nameEl = eid('dsProfileName');
  if (nameEl) _editingProfile.name = nameEl.value.trim() || _editingProfile.name || 'Unnamed';
  _editingProfile.updatedAt = new Date().toISOString();

  function stripMeta(node) {
    if (!node) return node;
    const { _meta, ...clean } = node;
    clean.children = (node.children || []).map(stripMeta);
    return clean;
  }
  const toSave = { ..._editingProfile, tree: stripMeta(_editingProfile.tree) };

  const idx = _profiles.findIndex(p => p.id === toSave.id);
  // MACHINE-WRITTEN scan state is never edited in the Builder, so the SAVED
  // object is always the fresher truth for it — background scans (👑
  // re-baseline, ring 🔎, post-run writebacks) deposit onto _profiles[idx]
  // while the Builder holds a clone taken at open time; a wholesale replace
  // would discard every deposit made since (QA sweep 2026-08-16: promote
  // fires the re-baseline from INSIDE an open Builder, so Save right after
  // reverted the whole N×M sweep to "not scanned").
  if (idx !== -1) {
    const prev = _profiles[idx];
    toSave.ringScans = { ...(toSave.ringScans || {}), ...(prev.ringScans || {}) };
    if (!Object.keys(toSave.ringScans).length) delete toSave.ringScans;
    if (prev.matchMemory) toSave.matchMemory = prev.matchMemory;
    // the records marked as not blended on the Deploy page: the saved deployment holds the fresher list (or none)
    if (prev.piiPlain) toSave.piiPlain = prev.piiPlain; else delete toSave.piiPlain;
    if (new Date(prev.lastScan?.runAt || 0) > new Date(toSave.lastScan?.runAt || 0)) {
      toSave.lastScan = prev.lastScan;
    }
    _profiles[idx] = toSave;
  } else {
    _profiles.push(toSave);
  }

  // Keep the active transfer profile reference in sync so the Run button
  // picks up the change without the user re-selecting the profile.
  if (_transferProfile && _transferProfile.id === toSave.id) {
    _transferProfile = _profiles[idx !== -1 ? idx : _profiles.length - 1];
  }

  await storageSaveProfiles();
}

async function saveProfile() {
  await commitEditingProfile();
  renderProfiles();
}

// ════════════════════════════════════════════════════════════════
// SCAN CONFIG DERIVATION
// ════════════════════════════════════════════════════════════════
// Profiles used to have explicit matchField + compareFields inputs in
// the Profile Builder. That was redundant — users already declare which
// fields matter when they configure the Field Mapping modal on the root
// node. This helper derives scanConfig at runtime so callers don't need
// to read profile.scanConfig directly.
//
//   matchField     ← profile.scanConfig.matchField (legacy backwards-compat)
//                    or 'Name' (with describe-based fallback at use time)
//   compareFields  ← keys of node.fieldMappings that map to a non-null target
//                    or profile.scanConfig.compareFields (legacy backwards-compat)
//                    or []  (presence-only diff)
//
// Backward compat: if a profile has the old scanConfig values set explicitly,
// they still take effect — we don't want to silently change behavior for
// existing profiles that had custom config.
// PURE — the field pairs a scan must COMPARE (and Overwrite must WRITE) to
// be honest about what a RUN does. Mirrors the engine's buildCopyFields
// semantics: fieldMappings is an EXCLUDE/RENAME overlay (null = excluded,
// ''/absent = copy under the same name) and the engine copies EVERY
// createable field — so comparing only the mapping's keys let drift in any
// unmapped field pass as "in sync" (user 2026-08-05: changed records "not
// captured by the engine"). Reference fields are left OUT here: lookups
// compare through the resolution plan (org-local Ids never match), and
// base64/address/location shapes can't be value-diffed honestly.
function sftkEngineCompareSet(describeFields, fieldMappings) {
  const SKIP = new Set(['Id', 'SFTK_ID__c', 'CreatedDate', 'LastModifiedDate', 'SystemModstamp',
    'CreatedById', 'LastModifiedById', 'IsDeleted', 'OwnerId',
    'LastActivityDate', 'LastViewedDate', 'LastReferencedDate',
    'MasterRecordId', 'IsArchived']);
  const fm = fieldMappings || {};
  const out = [];
  for (const f of (describeFields || [])) {
    if (!f || !f.name || SKIP.has(f.name)) continue;
    if (!f.createable) continue;
    if (f.type === 'reference' || f.type === 'base64' || f.type === 'address' || f.type === 'location') continue;
    if (fm[f.name] === null) continue;
    const tgt = (fm[f.name] && fm[f.name] !== '') ? fm[f.name] : f.name;
    out.push({ srcField: f.name, tgtField: tgt });
  }
  return out;
}

function deriveScanConfig(profile, node) {
  const legacyMatch   = profile?.scanConfig?.matchField;
  const legacyCompare = (profile?.scanConfig?.compareFields || []).filter(Boolean);

  const mappings = node?.fieldMappings || {};
  // Strip system identity fields from compareFields. Id, CreatedDate, etc.
  // aren't copyable — if they leak into fieldMappings (from legacy profiles
  // or aggressive Auto-Map), they break SOQL with "duplicate field selected"
  // and pollute drift comparison since Ids ALWAYS differ across orgs.
  const SYSTEM_NEVER_COMPARE = new Set([
    'Id', 'SFTK_ID__c',   // 🪪 the identity field holds the other org's record Id by design — never drift, never overwritten
    'CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById',
    'SystemModstamp', 'LastActivityDate', 'LastViewedDate', 'LastReferencedDate',
    'IsDeleted', 'MasterRecordId', 'IsArchived',
    // OwnerId: the transfer engine NEVER copies owners (different user sets
    // per org — target defaults to the running user), so comparing owners by
    // name is permanent false drift: it kept whole result sets "drifted"
    // forever with nothing able to sync them.
    'OwnerId'
  ]);
  const fromMappings = Object.keys(mappings).filter(k =>
    mappings[k] !== null && mappings[k] !== '' && !SYSTEM_NEVER_COMPARE.has(k)
  );

  // Source-side matchField — picked via "Match on source" in Pick Records,
  // persisted as node.matchField. Falls back to legacy profile.scanConfig
  // (no Pick Records visit yet) then 'Name' (auto-corrected at use time).
  const matchField = node?.matchField || legacyMatch || 'Name';

  // Target-side matchField — picked via "Match on target" in Pick Records,
  // persisted as node.matchFieldTgt. Defaults to the field mapping for the
  // source matchField (so a Name→Full_Name__c mapping auto-pairs identity
  // without a second config step). If neither, mirrors the source field
  // name and lets runtime auto-correct via target's describe.
  const matchFieldTgt = node?.matchFieldTgt
    || (mappings[matchField] && mappings[matchField] !== null ? mappings[matchField] : matchField);

  return {
    matchField,
    matchFieldTgt,
    compareFields: fromMappings.length ? fromMappings : legacyCompare
  };
}

// ════════════════════════════════════════════════════════════════
// T7 — PHANTOM DRIFT (State & Country picklist normalization)
// ════════════════════════════════════════════════════════════════
// When an org has State and Country Picklists ENABLED, Salesforce OWNS the
// label field: on every write it rewrites `BillingState` from the value of
// `BillingStateCode`. So if the source says "TX" and the target renders that
// same code as "Texas", pushing "TX" is normalized straight back to "Texas" —
// the row shows as drift again on the very next scan, FOREVER, and an
// overwrite can never converge. (Worse, Salesforce often rejects the write
// outright: "There's a problem with this state, even though it may appear
// correct. Please select a state from the list of valid states.")
//
// The tell is the CODE. Same `${field}Code` on both sides = the two orgs agree
// on the actual value and only the rendered label differs → phantom. Different
// codes = a REAL value difference → reported as drift exactly as before.
//
// `tgtField` covers a field mapping that renames the field on the target side;
// it defaults to `field`, so the 3-argument call behaves identically.
//
// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkPhantomStateCountry(field, srcRec, tgtRec, tgtField) {
  if (!field || !srcRec || !tgtRec) return false;
  if (typeof srcRec !== 'object' || typeof tgtRec !== 'object') return false;
  const sName = String(field);
  const tName = String(tgtField || field);
  // BillingState, ShippingCountry, MailingState, OtherCountry, State, Country…
  if (!/^[A-Za-z]*(State|Country)$/.test(sName)) return false;
  const sCode = srcRec[sName + 'Code'];
  const tCode = tgtRec[tName + 'Code'];
  // The `${field}Code` sibling has to be present on BOTH sides (i.e. in the
  // compare set) for this to be knowable. When it isn't, we CANNOT tell a
  // label normalization from a real value change — so never guess: return
  // false and let the difference be reported as ordinary drift.
  if (sCode == null || sCode === '') return false;
  if (tCode == null || tCode === '') return false;
  return String(sCode) === String(tCode);
}

// ════════════════════════════════════════════════════════════════
// T6 — PICKLIST READINESS for a data deployment
// ════════════════════════════════════════════════════════════════
// Today a data run only discovers a missing picklist value when Salesforce
// rejects the record mid-run. This answers the question BEFORE the run: of the
// values these records actually carry, which ones don't exist in the TARGET
// org's picklist?
//
//   records            — the source records that would be pushed/overwritten
//   comparePlanOrFields— compare plan entries ({srcField,tgtField}) or plain
//                        field-name strings (same name on both sides)
//   tgtDescribeFieldsMap — target describe fields, as a plain object or a Map
//                        keyed by field API name ({ type, picklistValues, … })
//   opts               — cap overrides (all optional)
//
// Returns { gaps, … cap telemetry } where gaps is
//   [{ field, tgtField, missing:[values], affected:n, multi, restricted, … }]
// for fields WITH gaps only. Everything is capped and every cap is reported
// back so the UI can say what was NOT examined.
//
// Deliberately conservative — it never invents a gap it can't prove:
//   • target field absent from the describe        → skipped
//   • target field isn't a (multi)picklist         → skipped
//   • target picklist has no values in the describe (dependent picklist,
//     unreadable describe)                          → skipped
//   • matching is case-INSENSITIVE, because Salesforce accepts picklist
//     writes case-insensitively and normalizes them
//
// ── R3 orphan-cap wording (PURE) ────────────────────────────────────────
// The "possible orphan" probe reads ONE page of NULL-link target rows. That
// page is a cap, and a capped bucket presented as a total is a lie: an
// orphanCount of 2,000 in an org with 9,000 orphans reads as "there are
// 2,000". These two builders are the only place that wording lives, so every
// display site says the same true thing. `total` is the count Salesforce
// reported for the query (measured); pass null when it wasn't reported —
// neither builder ever invents one.
// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkOrphanLabel(shown, total, capped) {
  const group = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const s = Number(shown) || 0;
  if (!capped) return `${group(s)} possible orphan(s)`;
  const t = Number(total);
  return Number.isFinite(t) && t > s
    ? `${group(s)} of ${group(t)} possible orphan(s) shown`
    : `${group(s)} possible orphan(s) shown — more exist`;
}

// The banner above the buckets. '' when the list is complete: nothing to say.
// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkOrphanCapNote(shown, total, capped) {
  if (!capped) return '';
  const group = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const s = Number(shown) || 0;
  const t = Number(total);
  const head = Number.isFinite(t) && t > s
    ? `⚠ Possible orphans: showing the first ${group(s)} of ${group(t)} — ${group(t - s)} more are NOT listed here.`
    : `⚠ Possible orphans: showing the first ${group(s)} — this target has more that are NOT listed here.`;
  return `${head} Treat the count as a floor, not a total: clear the listed ones (⇄ Relink or 🗑) and re-scan to reach the rest.`;
}

// ── L6 — DIFF-BUCKET CAPS (PURE) ────────────────────────────────────────
// The four diff buckets SHIP capped at 5,000 rows each (linkMismatch at
// 2,000) so a scan of a huge object doesn't blow the chrome.storage payload.
// The ROWS are a cap; the COUNT never had to be. runDiffScan pages both
// sides in full — SF_QUERY_ALL follows every nextRecordsUrl and returns the
// complete record set — so the exact size of every bucket is already in
// memory, measured, one line before the slice. A `SELECT COUNT()` here would
// buy nothing and cost a round-trip: it would be a SECOND, weaker source of
// truth (a different point in time, a different query) for a number the scan
// already holds. What was missing was carrying it: every display site read
// `bucket.length` off the SLICED array, so 5,000 was printed as a total when
// it was a floor.
//
//   sftkBucketCap        — the MEASURING end: full array in hand, exact total.
//   sftkBucketCapShipped — the READING end for a scan that predates this
//                          change (profiles persist lastScan, so stored scans
//                          arrive with sliced arrays and no measured totals)
//                          or any consumer holding only the shipped slice.
//                          With no total, `length >= cap` is the only honest
//                          signal — the same detection user-copy.js uses for
//                          its capped user list — and `total` stays null
//                          rather than being invented.
//
// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkBucketCap(list, cap) {
  const c = Number(cap) > 0 ? Math.floor(Number(cap)) : 5000;
  const total = Array.isArray(list) ? list.length : 0;
  return { shown: total > c ? c : total, total, capped: total > c, cap: c };
}

// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkBucketCapShipped(shownLen, cap) {
  const c = Number(cap) > 0 ? Math.floor(Number(cap)) : 5000;
  const s = Number(shownLen) > 0 ? Math.floor(Number(shownLen)) : 0;
  // No measured total: "the slice is exactly as long as the cap allowed" is
  // the only evidence there is. `>=`, not `>`, so a server/array that lands
  // exactly on the cap is treated as possibly-more (user-copy.js rule).
  return { shown: s, total: null, capped: s >= c, cap: c, totalIsFloor: false, measured: false };
}

// THE resolver every display site calls. Prefers the totals the scan measured
// (scan.bucketCaps, written only when at least one bucket reached its cap —
// a small org's result stays byte-identical), and degrades to the shipped-
// length rule for scans stored before L6. Never invents a total.
// PURE — depends on sftkBucketCapShipped (extract them together).
function sftkScanBucketInfo(scan, bucket, cap) {
  const s = scan || {};
  const caps = (s.bucketCaps && typeof s.bucketCaps === 'object') ? s.bucketCaps : null;
  const dflt = bucket === 'linkMismatch'
    ? (caps && Number(caps.linkCap) > 0 ? Math.floor(Number(caps.linkCap)) : 2000)
    : (caps && Number(caps.cap)     > 0 ? Math.floor(Number(caps.cap))     : (Number(s.listCap) > 0 ? Math.floor(Number(s.listCap)) : 5000));
  const c = Number(cap) > 0 ? Math.floor(Number(cap)) : dflt;
  const rec = caps ? caps[bucket] : null;
  if (rec && Number.isFinite(Number(rec.total))) {
    return {
      shown:        Number(rec.shown) || 0,
      total:        Number(rec.total),
      capped:       !!rec.capped,
      totalIsFloor: !!rec.totalIsFloor,
      cap:          Number(rec.cap) > 0 ? Math.floor(Number(rec.cap)) : c,
      measured:     true
    };
  }
  const arr = Array.isArray(s[bucket]) ? s[bucket] : [];
  return sftkBucketCapShipped(arr.length, c);
}

// The number as it may be SPOKEN. Never "5,000" when 5,000 is a floor.
//   complete            → "47,213"
//   capped, total known → "5,000 of 47,213"
//   capped, total not   → "5,000+"
//   totalIsFloor        → a trailing "+" on the total (the total itself is a
//                         lower bound — onlyInTarget when the one-page orphan
//                         probe was itself capped)
// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkBucketCountLabel(shown, total, capped, totalIsFloor) {
  const group = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const s = Number(shown) > 0 ? Math.floor(Number(shown)) : 0;
  const t = Number(total);
  // total == null means "not measured" — guard it BEFORE Number(), because
  // Number(null) is 0, which read as a KNOWN total of zero and printed "0"
  // over a visibly populated column (user screenshots 2026-08-09: "Insert 0"
  // above 401 rows, "Changed 0" above a drift row).
  const known = total != null && Number.isFinite(t) && t >= 0;
  if (!capped) return known ? `${group(t)}${totalIsFloor ? '+' : ''}` : group(s);
  if (known && t > s) return `${group(s)} of ${group(t)}${totalIsFloor ? '+' : ''}`;
  return `${group(s)}+`;
}

// Tooltip for a capped number. '' when there is nothing to disclose, so a
// small org renders no title attribute at all.
// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkBucketCapTitle(shown, total, capped, totalIsFloor, what) {
  if (!capped && !totalIsFloor) return '';
  const group = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const s = Number(shown) > 0 ? Math.floor(Number(shown)) : 0;
  const t = Number(total);
  const known = Number.isFinite(t) && t >= 0;
  const label = what ? String(what) : 'record(s)';
  if (!capped) {
    return `${group(known ? t : s)} ${label} were classified, and the possible-orphan probe was itself capped — more exist that this scan never saw.`;
  }
  const head = known && t > s
    ? `This scan carries the first ${group(s)} of ${group(t)}${totalIsFloor ? '+' : ''} ${label} — ${group(t - s)}${totalIsFloor ? '+' : ''} more exist and are NOT listed or selectable here.`
    : `This scan carries the first ${group(s)} ${label} — the object has more that are NOT listed or selectable here.`;
  return `${head} Treat the number as a floor, not a total: run what is listed, re-scan, repeat until it stops shrinking — or narrow the deployment's WHERE filter so the set fits.`;
}

// The banner above the buckets: one line naming EVERY capped bucket. '' when
// nothing was capped, so a small org gets no banner and no layout shift.
// PURE — depends on sftkScanBucketInfo, sftkBucketCapShipped, sftkBucketCountLabel.
function sftkBucketCapNote(scan, objType) {
  const s = scan || {};
  const order = ['missingInTarget', 'changed', 'onlyInTarget', 'identical', 'linkMismatch'];
  const human = {
    missingInTarget: 'in source only',
    changed:         'changed',
    onlyInTarget:    'in target only',
    identical:       'in sync',
    linkMismatch:    'link differs'
  };
  const hits = [];
  for (const n of order) {
    if (!Array.isArray(s[n])) continue;
    const i = sftkScanBucketInfo(s, n);
    if (!i.capped) continue;
    // 2026-12-15: the records past the Insert list are carried as Ids (scan.moreInsert) and a run writes them
    if (n === 'missingInTarget' && typeof s.moreInsert === 'string' && s.moreInsert.length % 18 === 0 && s.moreInsert.length / 18 >= i.total - i.shown) continue;
    if (n === 'changed' && typeof s.moreChanged === 'string' && s.moreChanged.length % 36 === 0 && s.moreChanged.length / 36 >= i.total - i.shown) continue;
    hits.push(`${human[n]} ${sftkBucketCountLabel(i.shown, i.total, i.capped, i.totalIsFloor)}`);
  }
  if (!hits.length) return '';
  const obj = objType ? String(objType) : 'this object';
  return `⚠ This ${obj} scan is TRUNCATED — ${hits.join(' · ')}. `
    + `Only the rows listed below exist in this result; the rest were never loaded, so they cannot be shown, selected, or acted on. `
    + `Treat every count here as a floor: run what is listed, 🔄 Refresh state, and repeat until the counts stop shrinking — or narrow the deployment's WHERE filter so the set fits in one scan.`;
}

// L6 — THE WRITE GUARD. `kinds` are the action kinds the user actually has
// selected; each maps to the bucket the selection was PICKED FROM. A capped
// bucket means the picker only ever offered a slice, so "Insert 5,000" is not
// "insert everything missing" — and the run must say so BEFORE it writes.
// Returns { lines: [], text: '' } when nothing selected is capped (falsy
// `text`, so a caller can gate on it) — a small org sees no extra dialog.
// PURE — depends on sftkScanBucketInfo, sftkBucketCapShipped, sftkBucketCountLabel.
function sftkCappedWriteNote(scan, kinds, objType) {
  const s = scan || {};
  const want = Array.isArray(kinds) ? kinds : [];
  const map = {
    push:      { bucket: 'missingInTarget', verb: 'Insert',            what: 'in source only' },
    overwrite: { bucket: 'changed',         verb: '→ Update target',   what: 'changed' },
    updSrc:    { bucket: 'changed',         verb: '← Update source',   what: 'changed' },
    del:       { bucket: 'onlyInTarget',    verb: 'Delete',            what: 'in target only' },
    pull:      { bucket: 'onlyInTarget',    verb: '← Pull',            what: 'in target only' },
    relink:    { bucket: 'linkMismatch',    verb: '⇄ Relink',          what: 'link differs' }
  };
  const obj = objType ? ` ${String(objType)}` : '';
  const seen = {};
  const lines = [];
  for (const k of want) {
    const m = map[k];
    if (!m || seen[k]) continue;
    seen[k] = true;
    const i = sftkScanBucketInfo(s, m.bucket);
    if (!i.capped) continue;
    // 2026-12-15: the records past the Insert list are carried as Ids (scan.moreInsert) — whatever is selected of
    // them is written, so "Insert" was not picked from a cut list
    if (k === 'push' && typeof s.moreInsert === 'string' && s.moreInsert.length % 18 === 0 && s.moreInsert.length / 18 >= i.total - i.shown) continue;
    // …and so are the Changed pairs, for an update of the target (not for an update of the source: that reads the rows)
    if (k === 'overwrite' && typeof s.moreChanged === 'string' && s.moreChanged.length % 36 === 0 && s.moreChanged.length / 36 >= i.total - i.shown) continue;
    lines.push(`${m.verb} was picked from a TRUNCATED list: ${sftkBucketCountLabel(i.shown, i.total, i.capped, i.totalIsFloor)}${obj} "${m.what}" record(s) — only the ${sftkBucketCountLabel(i.shown, null, false, false)} listed could be selected.`);
  }
  if (!lines.length) return { lines: [], text: '' };
  return {
    lines,
    text: `This run acts on the listed rows ONLY — it is not "everything". `
      + `Re-scan after it finishes and run again until the counts stop shrinking, or narrow the deployment's WHERE filter so the whole set fits in one scan.`
  };
}

// L6 — a CHILD scan is scoped to the parent ids the parent scan LISTED. If
// the parent scan was capped, the child scan never saw the children of the
// parents that fell off the end: its own buckets are then a floor too, and
// nothing in the child's numbers reveals that. Returns null when the parent
// scan was complete (child scans of a small org are unchanged).
// PURE — depends on sftkScanBucketInfo, sftkBucketCapShipped.
function sftkParentScopeCap(basis) {
  const b = basis || {};
  // The buckets scanReconcileChild reads to build srcParentIds / tgtParentIds.
  const feeds = ['missingInTarget', 'changed', 'identical', 'onlyInTarget', 'linkMismatch'];
  const buckets = [];
  let parentsMissed = 0;
  let exact = true;
  for (const n of feeds) {
    const i = sftkScanBucketInfo(b, n);
    if (!i.capped) continue;
    // 2026-12-15: the parents past a list are carried by a root scan and are in the child's scope (scanReconcileChild)
    if (typeof sftkScanMoreCovers === 'function' && sftkScanMoreCovers(b, n, Number(i.total) - Number(i.shown))) continue;
    buckets.push(n);
    const t = Number(i.total);
    if (Number.isFinite(t) && t > Number(i.shown)) parentsMissed += t - Number(i.shown);
    else exact = false;
  }
  if (!buckets.length) return null;
  return { buckets, parentsMissed: (exact && parentsMissed > 0) ? parentsMissed : null };
}

// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkParentScopeNote(info, parentObj, childObj) {
  if (!info || !Array.isArray(info.buckets) || !info.buckets.length) return '';
  const group = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const p = parentObj ? String(parentObj) : 'parent';
  const c = childObj ? String(childObj) : 'child';
  const n = Number(info.parentsMissed);
  const miss = Number.isFinite(n) && n > 0
    ? `${group(n)} ${p} record(s)`
    : `some ${p} record(s)`;
  return `⚠ This ${c} scan is scoped to the ${p} records the ${p} scan LISTED, and that scan was truncated (${info.buckets.join(', ')}) — ${miss} were never in scope, so their ${c} rows are in no bucket below. Every count here is a floor, not a total. Clear the ${p} truncation first (narrower WHERE filter, or reconcile + 🔄 Refresh state) before trusting these numbers or acting on them.`;
}

// PURE — no free variables (materialized standalone by test/extract.mjs).
function sftkPicklistGaps(records, comparePlanOrFields, tgtDescribeFieldsMap, opts) {
  const o = opts || {};
  const MAX_FIELDS   = o.maxFields   > 0 ? o.maxFields   : 30;    // compare fields examined
  const MAX_RECORDS  = o.maxRecords  > 0 ? o.maxRecords  : 5000;  // records scanned
  const MAX_DISTINCT = o.maxDistinct > 0 ? o.maxDistinct : 500;   // distinct values per field
  const MAX_REPORT   = o.maxReport   > 0 ? o.maxReport   : 25;    // missing values listed
  const recs = Array.isArray(records) ? records : [];
  const plan = Array.isArray(comparePlanOrFields) ? comparePlanOrFields : [];
  const descOf = (name) => {
    if (!name || !tgtDescribeFieldsMap) return null;
    if (typeof tgtDescribeFieldsMap.get === 'function') return tgtDescribeFieldsMap.get(name) || null;
    return tgtDescribeFieldsMap[name] || null;
  };

  // Which compare pairs land on a picklist in the TARGET org — the target's
  // list is the one that decides whether the write is accepted.
  const eligible = [];
  const seenField = new Set();
  for (const e of plan) {
    const srcField = (typeof e === 'string') ? e : (e && e.srcField);
    if (!srcField) continue;
    const tgtField = (typeof e === 'string') ? e : (e.tgtField || e.srcField);
    if (seenField.has(srcField + '' + tgtField)) continue;
    seenField.add(srcField + '' + tgtField);
    const d = descOf(tgtField);
    if (!d) continue;
    if (d.type !== 'picklist' && d.type !== 'multipicklist') continue;
    const active = (d.picklistValues || []).filter(v => v && v.active !== false);
    if (!active.length) continue;   // nothing to compare against — don't guess
    const allowed = new Set();
    for (const v of active) allowed.add(String(v.value == null ? '' : v.value).trim().toLowerCase());
    eligible.push({ srcField, tgtField, allowed,
      multi: d.type === 'multipicklist',
      restricted: d.restrictedPicklist === true });
  }
  const cand     = eligible.slice(0, MAX_FIELDS);
  const scanRecs = recs.length > MAX_RECORDS ? recs.slice(0, MAX_RECORDS) : recs;

  const gaps = [];
  for (const c of cand) {
    const missing  = new Map();   // lowercased value → first-seen original casing
    const affected = new Set();
    const seenVal  = new Set();
    let distinctCapped = false;
    for (let i = 0; i < scanRecs.length; i++) {
      const r = scanRecs[i];
      if (!r || typeof r !== 'object') continue;
      const raw = r[c.srcField];
      if (raw == null || raw === '') continue;
      // Multipicklist values arrive ';'-separated ("Hot;Warm") — each part is
      // its own picklist value and each must exist in the target.
      const parts = c.multi ? String(raw).split(';') : [String(raw)];
      let hit = false;
      for (const part of parts) {
        const v = part.trim();
        if (!v) continue;
        const key = v.toLowerCase();
        if (!seenVal.has(key)) {
          if (seenVal.size >= MAX_DISTINCT) { distinctCapped = true; continue; }
          seenVal.add(key);
        }
        if (!c.allowed.has(key)) { if (!missing.has(key)) missing.set(key, v); hit = true; }
      }
      if (hit) affected.add(r.Id || ('#' + i));
    }
    if (!missing.size) continue;
    const vals = [...missing.values()];
    gaps.push({
      field: c.srcField,
      tgtField: c.tgtField,
      missing: vals.slice(0, MAX_REPORT),
      missingTotal: vals.length,
      affected: affected.size,
      multi: c.multi,
      restricted: c.restricted,
      ...(vals.length > MAX_REPORT ? { valuesTruncated: true } : {}),
      ...(distinctCapped ? { distinctCapped: MAX_DISTINCT } : {})
    });
  }
  return {
    gaps,
    fieldsExamined:  cand.length,
    fieldsTotal:     eligible.length,
    fieldsCapped:    eligible.length > cand.length,
    recordsExamined: scanRecs.length,
    recordsTotal:    recs.length,
    recordsCapped:   recs.length > scanRecs.length,
    valueCap:        MAX_DISTINCT,
    reportCap:       MAX_REPORT
  };
}

// ════════════════════════════════════════════════════════════════
// LIVE DIFF SCAN — the source of truth for "what's in each org"
// ════════════════════════════════════════════════════════════════
// Queries source AND target for the profile's root object, indexes both
// sides by the configured matchField, and computes four buckets:
//
//   missingInTarget — in source but not in target (candidate for deploy)
//   onlyInTarget    — in target but not in source (extras, optional delete)
//   changed         — in both, but a compareField differs (drift)
//   identical       — in both, all compareFields match (in sync)
//
// The result is stored on profile.lastScan so the picker + cards can show
// live state without re-querying every time the user opens a modal.
// node/scope (optional — CHILD-AWARE RECONCILE):
//   node  — which tree node to scan (default: the root). Child nodes use
//           their own matchField/compareFields via deriveScanConfig.
//   scope — { parentField, srcParentIds[], tgtParentIds[] }: restricts both
//           sides to children of those parents (chunked IN clauses) and adds
//           link tracking — each matched row's parent KEY is read on both
//           sides (dot-path via the lookup machinery) producing a fifth
//           bucket, linkMismatch: child exists in both orgs but points at a
//           different (or no) parent in the target. Missing rows also carry
//           parentSrcId + parentKey for the dependency UI.
// Root behavior with node/scope omitted is unchanged.
// 📎 Pure file-drift comparator: for matched record pairs, count source
// files (latest-version checksums) ABSENT from the paired target record.
// Push-directional on purpose — extra target files are not drift when the
// flow is source-of-truth → target. Multiset compare: two copies of the
// same checksum in the source need two in the target.
// Entries may be plain checksum strings (legacy/tests) or { checksum, title }
// — the UI needs titles so the user can SELECT individual files to move.
function sftkFileDriftCompare(pairs, srcFilesByRec, tgtFilesByRec) {
  const norm = e => (typeof e === 'string' ? { checksum: e, title: '' } : (e || { checksum: '', title: '' }));
  const rows = []; let missingFiles = 0; let extraFiles = 0; let extraRecords = 0;
  for (const p of (pairs || [])) {
    const src = ((srcFilesByRec && srcFilesByRec[p.sourceId]) || []).map(norm);
    const tgtList = ((tgtFilesByRec && tgtFilesByRec[p.targetId]) || []).map(norm);
    const tgt = new Map();
    for (const e of tgtList) tgt.set(e.checksum, (tgt.get(e.checksum) || 0) + 1);
    const files = [];
    for (const e of src) {
      const n = tgt.get(e.checksum) || 0;
      if (n > 0) tgt.set(e.checksum, n - 1);
      else files.push({ checksum: e.checksum, title: e.title });
    }
    if (files.length) {
      rows.push({ sourceId: p.sourceId, targetId: p.targetId, missing: files.length, files });
      missingFiles += files.length;
    }
    // Files the TARGET holds that the source doesn't — NOT drift (push never
    // deletes files), but staying silent hides real state: a leftover manual
    // upload sat invisible in a target for hours on 2026-08-11 until a raw
    // API query found it. Counted for the ℹ disclosure line.
    let leftover = 0;
    for (const n of tgt.values()) leftover += n;
    if (leftover > 0) { extraFiles += leftover; extraRecords++; }
  }
  return { rows, records: rows.length, missingFiles, extraFiles, extraRecords };
}

// PURE. The fields of one object that the deployment's data blending covers, lower case.
function sftkScanPiiCovered(policy, objType) {
  const pre = String(objType || '').toLowerCase() + '.';
  return Object.keys(policy || {}).filter(k => policy[k] && String(k).toLowerCase().startsWith(pre)).map(k => String(k).slice(pre.length).toLowerCase());
}
// PURE. Which fields this deployment's PII policy disguises that the scan needs raw to recognise a record in the
// target: components of the match key, and fields the record filter names. → { keys: [field], filter: [field] }
function sftkScanPiiBlind(policy, objType, keyFields, where) {
  const out = { keys: [], filter: [] };
  const obj = String(objType || '').toLowerCase();
  const covered = [];
  for (const [k, rule] of Object.entries(policy || {})) {
    const dot = k.indexOf('.');
    if (rule && dot > 0 && k.slice(0, dot).toLowerCase() === obj) covered.push(k.slice(dot + 1));
  }
  if (!covered.length) return out;
  const low = new Set(covered.map(c => c.toLowerCase()));
  for (const kf of (keyFields || [])) if (kf && low.has(String(kf).toLowerCase())) out.keys.push(String(kf));
  // text inside quotes is a value, not a field name
  const bare = String(where || '').replace(/'(?:[^'\\]|\\.)*'/g, "''");
  for (const c of covered) if (new RegExp('(^|[^A-Za-z0-9_.])' + c.replace(/[^A-Za-z0-9_]/g, '') + '($|[^A-Za-z0-9_])', 'i').test(bare)) out.filter.push(c);
  return out;
}
function sftkScanPiiBlindKeysMatter(blind, missingInTarget, onlyInTarget) {
  return !!(blind && blind.keys && blind.keys.length && missingInTarget > 0 && onlyInTarget > 0);
}
function sftkScanPiiBlindLine(objType, blind) {
  if (!blind || (!blind.keys.length && !blind.filter.length)) return '';
  const parts = [];
  if (blind.keys.length) parts.push(`${blind.keys.join(', ')} — the field${blind.keys.length === 1 ? '' : 's'} ${objType} records are matched by`);
  if (blind.filter.length) parts.push(`${blind.filter.join(', ')} — named in the record filter`);
  return `🎭 data blending covers ${parts.join('; and ')}. ${blind.filter.length ? 'If records listed under Insert are ones this deployment already wrote, the filter may not find them in the target under their blended value' : 'Some records are left over in both orgs. If those in the target are ones this deployment wrote before, they are held under their blended value and this scan cannot recognise them'}: they are listed under Insert again, and deploying them again creates duplicates. ${blind.keys.length ? 'Create the 🪪 identity field (Identity… on the Deploy page) and stamp after deploying, or match by a field the policy leaves alone. ' : ''}${blind.filter.length ? 'Filter by a field the policy leaves alone.' : ''}`.trim();
}
// PURE. How many Insert records past its list a root scan carries as packed Ids (scan.moreInsert).
function sftkScanMoreMax() { return 2000000; }
// PURE. The source Ids of the Insert records a root scan found past its list → [id] ([] when there are none, or the
// stored text is not whole Ids).
function sftkScanMoreInsertIds(scan) {
  const s = (scan && typeof scan.moreInsert === 'string') ? scan.moreInsert : '';
  if (!s || s.length % 18) return [];
  const out = new Array(s.length / 18);
  for (let i = 0; i < out.length; i++) out[i] = s.substr(i * 18, 18);
  return out;
}

// PURE. The Changed pairs a root scan found past its list → [{ sourceId, targetId }] — the shape a run reads a
// Changed row in ([] when there are none, or the stored text is not whole pairs).
function sftkScanMoreChangedPairs(scan) {
  const s = (scan && typeof scan.moreChanged === 'string') ? scan.moreChanged : '';
  if (!s || s.length % 36) return [];
  const out = new Array(s.length / 36);
  for (let i = 0; i < out.length; i++) out[i] = { sourceId: s.substr(i * 36, 18), targetId: s.substr(i * 36 + 18, 18) };
  return out;
}

// PURE. How many records past the Synced list and past the target-only list a root scan carries for its child
// scans (scan.moreSame, scan.moreExtra). Lower than sftkScanMoreMax(): these two are carried for EVERY large object
// that is mostly in step, and a scan is stored whole under one key — 400,000 pairs are 14 MB there.
function sftkScanMoreScopeMax() { return 400000; }
// PURE. The parents a root scan found past its lists, for the scope of a child scan → { src: [id], tgt: [id] }.
// Insert (moreInsert), Changed (moreChanged), Synced (moreSame: pairs of 36) and target-only (moreExtra: Ids of 18).
function sftkScanMoreParents(scan) {
  const sc = scan || {};
  const cut = (v, n) => { const t = (typeof v === 'string' && v.length % n === 0) ? v : ''; const out = new Array(t.length / n); for (let i = 0; i < out.length; i++) out[i] = t.substr(i * n, n); return out; };
  const src = [], tgt = [];
  for (const id of cut(sc.moreInsert, 18)) src.push(id);
  for (const k of ['moreChanged', 'moreSame']) for (const pr of cut(sc[k], 36)) { src.push(pr.slice(0, 18)); tgt.push(pr.slice(18)); }
  for (const id of cut(sc.moreExtra, 18)) tgt.push(id);
  return { src, tgt };
}
// PURE. The same carried parents as the callers that judge a child row need them (2026-12-15, live: the child scan
// listed 3,000 children and the page let 1,000 be ticked — the other 2,000 hung under parents past the Changed list
// and read "parent not tracked"): the source Ids of the parents to insert, of the parents that are in the target,
// and the source → target pairs of those. → { missing: [id], exists: [id], pairs: [[src, tgt]] }
function sftkScanMoreSrc(scan) {
  const sc = scan || {};
  const cut = (v, n) => { const t = (typeof v === 'string' && v.length % n === 0) ? v : ''; const out = new Array(t.length / n); for (let i = 0; i < out.length; i++) out[i] = t.substr(i * n, n); return out; };
  const pairs = [];
  for (const k of ['moreChanged', 'moreSame']) for (const pr of cut(sc[k], 36)) pairs.push([pr.slice(0, 18), pr.slice(18)]);
  return { missing: cut(sc.moreInsert, 18), exists: pairs.map(x => x[0]), pairs };
}
// PURE. Does a scan carry every record of one list past its cap? name = the bucket, rest = total − shown.
function sftkScanMoreCovers(scan, name, rest) {
  const sc = scan || {}, n = Number(rest);
  const key = { missingInTarget: ['moreInsert', 18], changed: ['moreChanged', 36], identical: ['moreSame', 36], onlyInTarget: ['moreExtra', 18] }[name];
  if (!key || !(n > 0)) return false;
  const v = sc[key[0]];
  return typeof v === 'string' && v.length > 0 && v.length % key[1] === 0 && v.length / key[1] >= n;
}

// PURE. How many records of one side a scan reads WHOLE (every compared field of both orgs in the page at once).
// 100,000 is what was run live (two scratch orgs, 2026-11-30); above it runDiffScan scans the object as a large
// object — see "AN OBJECT ABOVE WHAT ONE WHOLE READ HOLDS" inside it.
function sftkScanLargeAt() { return 100000; }

async function runDiffScan(profile, node = null, scope = null, opts = null) {
  if (!profile)                  return { error: 'no profile' };
  if (!profile.sourceOrg)        return { error: 'profile has no source org set' };
  if (!profile.targetOrg)        return { error: 'profile has no target org set' };
  // An org compared against itself is always a mistake upstream (seen live:
  // a mid-sweep crown change made the re-baseline scan the new crown as its
  // own target) — refuse instead of burning API calls on a junk verdict.
  if (typeof sftkOrgKey === 'function'
      && sftkOrgKey(profile.sourceOrg) === sftkOrgKey(profile.targetOrg)) {
    return { error: 'source and target are the same org' };
  }
  // Per-target mapping overrides resolve HERE — one chokepoint for every
  // scan path (card refresh, ring, tree diff, sync plan). Shallow profile
  // shadow: lastScan stays the caller's object, only the tree is the merged
  // view. Resolution is idempotent, so callers that pre-merged are fine.
  if (typeof treeForTarget === 'function' && profile.tree && !node) {
    const merged = treeForTarget(profile.tree, profile.targetOrg);
    if (merged !== profile.tree) profile = { ...profile, tree: merged };
  }
  node = node || profile.tree;
  const objType = node?.objectType || node?.childSObject;
  if (!objType)                  return { error: 'profile has no root object' };

  const derived = deriveScanConfig(profile, node);
  // M3a — resolved matching config. ONE shared key builder (sftk-matching.js)
  // produces every key in this scan; the SAME resolved config is stored on
  // the result (scan.matching) so writers can never build keys differently.
  // Nodes with node.matching use it verbatim; legacy nodes reduce to the
  // single derived matchField pair (identical to pre-M3a behavior).
  const hasMatchingCfg = !!(node?.matching && Array.isArray(node.matching.fields)
    && node.matching.fields.filter(Boolean).length);
  let nodeMatching = hasMatchingCfg
    ? sftkMatchingFromNode(node)
    : { strategy: 'field', fields: [derived.matchField], normalize: {} };
  let srcKeyFields = sftkMatchingFields(nodeMatching);
  // ⚙ per-target field-mapping exceptions apply to the KEY too — the pair
  // being scanned is profile.targetOrg, and a key field renamed for THAT
  // org must be measured under its name there (matching audit 2026-08-11:
  // sftkMatchingTgtFields read only the base mappings, so a chooser/ring
  // scan against a renamed-key target compared the wrong column).
  const nodeForTgt = (node && node.fieldMappingOverrides && typeof sftkResolveMappings === 'function')
    ? { ...node, fieldMappings: sftkResolveMappings(node.fieldMappings, node.fieldMappingOverrides, _orgKey(profile.targetOrg)) }
    : node;
  let tgtKeyFields = hasMatchingCfg
    ? sftkMatchingTgtFields(nodeForTgt, nodeMatching)
    : [derived.matchFieldTgt];
  let srcMatchField  = srcKeyFields[0];
  let tgtMatchField  = tgtKeyFields[0];
  let srcCompare     = derived.compareFields;
  let tgtCompare     = derived.compareFields.map(f => {
    // Per-side compareField names: a source field with a mapping uses the
    // mapped target name; unmapped fields assume same name on target.
    const fm = node?.fieldMappings || {};
    return (fm[f] && fm[f] !== null) ? fm[f] : f;
  });
  const where       = (node?.where || '').trim();

  // Target-side name of the parent link field (honors the node's mapping).
  // A null mapping = the user excluded the link → children can't be scoped
  // on the target side; child scanning is unsupported for that node.
  let tgtParentField = null;
  if (scope?.parentField) {
    const fmLink = node?.fieldMappings ? node.fieldMappings[scope.parentField] : undefined;
    if (fmLink === null) return { error: `the parent link field ${scope.parentField} is excluded by the field mapping — child records can't be matched to parents` };
    tgtParentField = fmLink || scope.parentField;
  }

  // Resolve sessions for both orgs. They must be reachable (open in Chrome
  // OR stored as credentialed orgs) — otherwise the scan can't query target.
  const allSess = _buildAllSessions();
  const srcSess = _resolveSession(profile.sourceOrg, allSess);
  const tgtSess = _resolveSession(profile.targetOrg, allSess);
  if (!srcSess?.sid) return { error: `source org session not active — open ${orgLabel(profile.sourceOrg)} in a tab` };
  if (!tgtSess?.sid) return { error: `target org session not active — open ${orgLabel(profile.targetOrg)} in a tab` };

  // Validate matchField + compareFields against EACH side's describe.
  // matchField corrects per side (Name might exist on source while the
  // target object uses ReturnOrderNumber). compareFields are validated as
  // PAIRS — (srcCompare[i], tgtCompare[i]) refer to the same logical field,
  // so a pair survives only when BOTH sides have the field. (The old code
  // filtered each side independently, which shifted the index pairing
  // whenever a field existed on only one side — comparing field A on
  // source to field B on target.)
  //
  // Pairs are ALSO dropped when either side's field is a lookup
  // (type 'reference'). Lookup fields hold org-local record Ids that can
  // NEVER match across orgs — after an insert-based transfer the target's
  // AccountId is a different Id (or null via Set-null resolution), so
  // counting them as drift flags every transferred record as "changed"
  // forever. Upsert/lookup-bridge runs resolve lookups at write time; the
  // drift scan compares real data fields only.
  async function describeFull(sess) {
    try { return await describe(objType, sess.orgUrl, sess.sid); } catch (_) { return null; }
  }
  const [srcDescFull, tgtDescFull] = await Promise.all([describeFull(srcSess), describeFull(tgtSess)]);
  const srcTypes = new Map((srcDescFull?.fields || []).map(f => [f.name, f.type]));
  // the fields of this object the deployment's data blending covers, lower case ('' = none)
  const _piiCov = typeof sftkScanPiiCovered === 'function' ? sftkScanPiiCovered(profile?.piiPolicy, objType) : [];
  const tgtTypes = new Map((tgtDescFull?.fields || []).map(f => [f.name, f.type]));
  const srcNameFld = (srcDescFull?.fields || []).find(f => f.nameField === true)?.name || null;
  const tgtNameFld = (tgtDescFull?.fields || []).find(f => f.nameField === true)?.name || null;
  // The parent's key (child scans) — a no-Name child's fallback key starts with it.
  let parentMatchingForKey = null;
  if (scope?.parentField) {
    try {
      const pm = scope.parentMatching || null;
      if (pm && Array.isArray(pm.fields) && pm.fields[0] && !String(pm.fields[0]).includes('.')) parentMatchingForKey = pm;
    } catch (_) { parentMatchingForKey = null; }
  }

  // W4 — expand the compare set to the ENGINE's copy set (see
  // sftkEngineCompareSet). Without this, template profiles (all-'' mappings)
  // compared NOTHING and any drift in an unmapped field was invisible. A
  // legacy profile whose ONLY config is an explicit scanConfig.compareFields
  // keeps its deliberate choice. The pair-validation and reference handling
  // below apply to the expanded set unchanged.
  const hasLegacyOnlyCompare = !Object.keys(node?.fieldMappings || {}).length
    && (profile?.scanConfig?.compareFields || []).filter(Boolean).length > 0;
  let compareExpanded = false;
  if (!hasLegacyOnlyCompare && (srcDescFull?.fields || []).length) {
    const enginePairs = sftkEngineCompareSet(srcDescFull.fields, node?.fieldMappings);
    // Lookups are NOT in the engine set (its comment says "compare through
    // the resolution plan") — but this expansion REPLACED the compare lists,
    // so the reference branch below never received a field to resolve and
    // lookup-only drift was filed as "identical" (user record-pair report
    // 2026-08-09: same Name, different Step_Order_Name__c lookup, in no
    // bucket). Append every steerable reference; the plan builder still
    // decides per field — dot-path compare by related name when BOTH sides
    // resolve, honest skip (no raw-Id compare) when not.
    const fmRef = node?.fieldMappings || {};
    const refPairs = (srcDescFull.fields || []).filter(f =>
      f && f.type === 'reference' && f.createable && fmRef[f.name] !== null &&
      !['OwnerId', 'CreatedById', 'LastModifiedById', 'RecordTypeId'].includes(f.name)
    ).map(f => ({ srcField: f.name,
      tgtField: (fmRef[f.name] && fmRef[f.name] !== '') ? fmRef[f.name] : f.name }));
    // W7 pattern audit — RECORD TYPE drift was invisible: two matched
    // records with different Record Types compared as identical (the field
    // is engine-owned for WRITES, but the SCAN must still see it). Compared
    // by RecordType.DeveloperName via the same dot-path plan; same name on
    // both sides → equal, regardless of the org-local ids.
    if ((srcDescFull.fields || []).some(f => f && f.name === 'RecordTypeId') &&
        fmRef.RecordTypeId !== null) {
      refPairs.push({ srcField: 'RecordTypeId', tgtField: 'RecordTypeId' });
    }
    // OWNER drift is only DRIFT when this deployment MATCHES owners
    // (ownerMapping 'match') — under "don't copy owners" a different owner
    // is expected and not actionable, so it stays out of the compare.
    if (profile?.ownerMapping?.mode === 'match' &&
        (srcDescFull.fields || []).some(f => f && f.name === 'OwnerId')) {
      refPairs.push({ srcField: 'OwnerId', tgtField: 'OwnerId' });
    }
    const allPairs = [...enginePairs, ...refPairs];
    if (allPairs.length) {
      srcCompare = allPairs.map(p => p.srcField);
      tgtCompare = allPairs.map(p => p.tgtField);
      compareExpanded = true;
    }
  }
  // A key component may be a relationship path ('Opportunity.Name'): it is
  // valid when the relationship exists on that side's describe.
  const srcRels = new Set((srcDescFull?.fields || []).map(f => f && f.relationshipName).filter(Boolean));
  const tgtRels = new Set((tgtDescFull?.fields || []).map(f => f && f.relationshipName).filter(Boolean));
  const sideHas = (types, rels, f) => String(f).includes('.') ? rels.has(String(f).split('.')[0]) : types.has(f);
  const keyFallbackWarnings = [];
  if (!hasMatchingCfg) {
    // Legacy single-field path — nameField auto-correct. The correction
    // itself stays (a scan that errors out here would brick pre-Matching
    // profiles), but it must be DISCLOSED: a swapped key silently changes
    // what "same record" means — on packaged objects whose configured field
    // doesn't exist, records pair by Name and new rows surface as "changed"
    // instead of "missing" (user hit exactly this in a live demo).
    if (srcTypes.size && !srcTypes.has(srcMatchField) && srcNameFld && !((srcDescFull?.fields || []).find(f => f && f.name === srcNameFld)?.autoNumber)) {
      keyFallbackWarnings.push(`match field ${srcMatchField} doesn't exist on ${objType} in the source org — matched by ${srcNameFld} instead. If those values aren't unique, records can pair wrongly (new records may show as "changed" instead of "missing"). Set an explicit key in 🎯 Pick Records → Matching.`);
      srcMatchField = srcNameFld; srcKeyFields = [srcMatchField];
    }
    if (tgtTypes.size && !tgtTypes.has(tgtMatchField) && tgtNameFld && !((tgtDescFull?.fields || []).find(f => f && f.name === tgtNameFld)?.autoNumber)) {
      keyFallbackWarnings.push(`match field ${tgtMatchField} doesn't exist on ${objType} in the target org — matched by ${tgtNameFld} instead. If those values aren't unique, records can pair wrongly (new records may show as "changed" instead of "missing"). Set an explicit key in 🎯 Pick Records → Matching.`);
      tgtMatchField = tgtNameFld; tgtKeyFields = [tgtMatchField];
    }
  } else {
    // Explicit matching config — a missing component would silently change
    // the key definition mid-scan, so fail loudly instead of auto-correcting.
    const missSrc = srcTypes.size ? srcKeyFields.filter(f => !sideHas(srcTypes, srcRels, f)) : [];
    const missTgt = tgtTypes.size ? tgtKeyFields.filter(f => !sideHas(tgtTypes, tgtRels, f)) : [];
    if (missSrc.length || missTgt.length) {
      return { error: `matching field(s) ${[...new Set([...missSrc, ...missTgt])].join(', ')} don't exist on ${objType} in the ${missSrc.length ? 'source' : 'target'} org — fix the Matching setup in 🎯 Pick Records` };
    }
  }
  // No Name at all (OpportunityContactRole, CaseComment, CampaignMember…):
  // the old path sent `Name` anyway and the scan died with an HTTP 400 in
  // the user's face (live run 2026-09-22). Pick the key the describe
  // offers — a junction's parents by name — and SAY so; with nothing
  // usable, stop with the fix instead of a raw error.
  const _srcNameIsAuto = !!(srcNameFld && (srcDescFull?.fields || []).find(f => f && f.name === srcNameFld)?.autoNumber);
  if (!hasMatchingCfg && srcTypes.size && !srcTypes.has(srcMatchField) && (!srcNameFld || _srcNameIsAuto)) {
    const parentRel = scope?.parentField ? (srcDescFull?.fields || []).find(f => f && f.name === scope.parentField)?.relationshipName : null;
    const parentKeyPath = parentRel && parentMatchingForKey ? `${parentRel}.${parentMatchingForKey.fields[0]}` : null;
    const fb = sftkMatchingFallback(srcDescFull?.fields, { lookupResolutions: node?.lookupResolutions, parentField: scope?.parentField, parentKeyPath });
    if (!fb) return { error: `${objType} has no Name field and no usable key — set a match key in ✏ Edit → Records → Matching (💡 Suggestions), then scan again` };
    nodeMatching = { strategy: fb.strategy, fields: fb.fields, normalize: fb.normalize };
    srcKeyFields = [...fb.fields]; tgtKeyFields = [...fb.fields]; srcMatchField = srcKeyFields[0]; tgtMatchField = tgtKeyFields[0];
    keyFallbackWarnings.push(`${objType} has no ${_srcNameIsAuto ? 'usable' : ''} Name field — matched by ${fb.fields.join(' + ')} for this scan (${fb.why}). Keep it, or pick another: ✏ Edit → Records → Matching → 💡 Suggestions${_srcNameIsAuto ? '; the 🪪 identity field (Identity… on the Deploy page) makes it exact' : ''}.`);
  }
  // Per-side key configs — same strategy + normalization, only the field
  // NAMES differ per side. Every key below comes from sftkMatchKey with one
  // of these two configs (THE invariant: scan and writers share this).
  const srcMatching = { strategy: nodeMatching.strategy, fields: srcKeyFields, normalize: nodeMatching.normalize || {}, tiered: nodeMatching.tiered === true && srcKeyFields.length > 1, requireAll: nodeMatching.requireAll === true };
  const tgtMatching = { strategy: nodeMatching.strategy, fields: tgtKeyFields, normalize: nodeMatching.normalize || {}, tiered: nodeMatching.tiered === true && tgtKeyFields.length > 1, requireAll: nodeMatching.requireAll === true };

  // Per-lookup compare maps (from the node's resolution config, else Name).
  // Reference fields are compared by the RELATED record's match field, not the
  // cross-org Id. Polymorphic / no-name lookups are skipped (excluded from drift).
  const srcLkp = buildLookupCompareMap(srcDescFull, node?.lookupResolutions);
  const tgtLkp = buildLookupCompareMap(tgtDescFull, node?.lookupResolutions);

  // Link tracking for scoped (child) scans — resolve each side's parent KEY
  // via the same dot-path machinery. Both sides must resolve for the
  // linkMismatch bucket to be trackable (polymorphic links can't).
  let linkInfoSrc = scope?.parentField && srcLkp[scope.parentField] && !srcLkp[scope.parentField].skip
    ? srcLkp[scope.parentField] : null;
  let linkInfoTgt = tgtParentField && tgtLkp[tgtParentField] && !tgtLkp[tgtParentField].skip
    ? tgtLkp[tgtParentField] : null;
  // M3a — when the caller hands over the PARENT's resolved matching config
  // (scanReconcileChild does), track parent keys by its FIRST component so
  // linkMismatch/relink and the parent scan's own key indexes stay aligned.
  // Dot-paths resolve one field, so composite parents track by component 1;
  // normalization is applied at COMPARE time (raw values stay stored for
  // relink's server-side queries).
  const pMatchCfg = scope?.parentMatching || null;
  if (linkInfoSrc && pMatchCfg?.fields?.[0]) {
    linkInfoSrc = { ...linkInfoSrc, matchField: pMatchCfg.fields[0] };
  }
  if (linkInfoTgt && (pMatchCfg?.tgtFields?.[0] || pMatchCfg?.fields?.[0])) {
    linkInfoTgt = { ...linkInfoTgt, matchField: pMatchCfg.tgtFields?.[0] || pMatchCfg.fields[0] };
  }
  const pkNorm = v => pMatchCfg ? sftkNormalizeValue(v, pMatchCfg.normalize || {}) : String(v ?? '');
  const linkTrackable = !!(linkInfoSrc && linkInfoTgt);

  // R2 — master-detail guardrail (child scans): detect whether the parent
  // link field is master-detail on the SOURCE describe. relationshipOrder is
  // non-null ONLY for master-detail fields (0 or 1, per the REST describe);
  // cascadeDelete is a belt-and-braces secondary signal. MD links are
  // required at insert (child-first is impossible) and can be re-parented
  // only when the field is reparentable (describe exposes that as
  // updateable=true on the detail-side field). Any failure here degrades to
  // v1 behavior: treated as a plain lookup.
  let linkMasterDetail = false, linkUpdateable = true;
  if (scope?.parentField) {
    try {
      const lf = (srcDescFull?.fields || []).find(f => f.name === scope.parentField);
      if (lf) {
        linkMasterDetail = lf.relationshipOrder != null || lf.cascadeDelete === true;
        linkUpdateable   = lf.updateable !== false;
      }
    } catch (_) { linkMasterDetail = false; linkUpdateable = true; }
  }

  // Build two compare plans. `enhanced` resolves references via SOQL dot-paths
  // (Account.Name); `plain` drops references entirely (the legacy "ids never
  // match" behavior). Each plan entry knows how to SELECT and EXTRACT its value.
  const enhanced = [], plain = [];
  const haveTypes = srcTypes.size && tgtTypes.size;
  for (let i = 0; i < Math.min(srcCompare.length, tgtCompare.length); i++) {
    const s = srcCompare[i], t = tgtCompare[i];
    if (haveTypes && (!srcTypes.has(s) || !tgtTypes.has(t))) continue;  // missing on a side
    const isRef = haveTypes && (srcTypes.get(s) === 'reference' || tgtTypes.get(t) === 'reference');
    if (isRef) {
      const si = srcLkp[s], ti = tgtLkp[t];
      // Only compare-by-name when BOTH sides resolve; otherwise exclude the
      // lookup from drift (don't compare raw Ids → no false drift).
      if (si && !si.skip && ti && !ti.skip) {
        enhanced.push({ srcField: s, tgtField: t,
          srcSel: _lookupSelectExpr(s, si), tgtSel: _lookupSelectExpr(t, ti),
          srcExtract: r => _lookupResolvedVal(r, si), tgtExtract: r => _lookupResolvedVal(r, ti) });
      }
      continue;  // skip lookups never enter `plain`
    }
    // W7 pattern audit — multi-select picklists store 'A;B' with NO order
    // significance: 'A;B' vs 'B;A' is the same selection, and raw string
    // compare called it drift. Compare them normalized (sorted).
    const isMulti = haveTypes &&
      (srcTypes.get(s) === 'multipicklist' || tgtTypes.get(t) === 'multipicklist');
    const entry = isMulti
      ? { srcField: s, tgtField: t, srcSel: s, tgtSel: t,
          srcExtract: r => sftkMultiSelNorm(r[s]), tgtExtract: r => sftkMultiSelNorm(r[t]) }
      : { srcField: s, tgtField: t, srcSel: s, tgtSel: t,
          srcExtract: r => r[s], tgtExtract: r => r[t] };
    enhanced.push(entry); plain.push(entry);
  }

  // 🪪 the identity field, where the target has it and this user can read it: read with every target row, so the
  // pre-pass below can pair a record with the source record whose Id it carries (2026-11-26).
  const _stampF = (typeof sftkIdFieldName === 'function' && tgtTypes.has(sftkIdFieldName())) ? sftkIdFieldName() : null;
  const fieldList = (plan, side) => {
    const base = [
      // M3a — SELECT every key component (composite keys need them all).
      'Id', ...(side === 'src' ? srcKeyFields : tgtKeyFields),
      // Person Account contacts are filtered out after the read (below);
      // the flag exists only in an org with Person Accounts on.
      ...(objType === 'Contact' && (side === 'src' ? srcTypes : tgtTypes).has('IsPersonAccount') ? ['IsPersonAccount'] : []),
      ...plan.map(p => side === 'src' ? p.srcSel : p.tgtSel),
      ...(side === 'tgt' && _stampF ? [_stampF] : []),
      // data blending: the fields a blended name is made from, so the compare below can ask what a run would write
      ...(side === 'src' && _piiCov.length ? ['FirstName', 'LastName', 'Name', 'AccountId', 'Company'].filter(f => srcTypes.has(f)) : [])
    ];
    // Child scans also read the raw parent id + the parent's KEY (dot-path)
    // on each side — feeds linkMismatch + the dependency annotations.
    if (scope?.parentField) {
      if (side === 'src') {
        base.push(scope.parentField);
        if (linkInfoSrc) base.push(_lookupSelectExpr(scope.parentField, linkInfoSrc));
      } else {
        base.push(tgtParentField);
        if (linkInfoTgt) base.push(_lookupSelectExpr(tgtParentField, linkInfoTgt));
      }
    }
    return [...new Set(base)].filter(Boolean).join(',');
  };

  // ── AN OBJECT ABOVE WHAT ONE WHOLE READ HOLDS (2026-12-15, owner: "Do B. But be very careful with it and check
  // regressions..make sure you don't ruin the engine somehow") ──────────────────────────────────────────────────
  // The scan below reads every record of both orgs WHOLE, with every compared field, and keeps both in the page
  // until the lists are made: measured (scripts/dev/volume-scan-measure.mjs) about 1.9 GB at 300,000 source
  // records of 1 KB and 2.8 GB at 500,000. That is what stopped a list at 100,000, not the matching, which was
  // exact at every size. So a read that would pass LARGE_AT records on either side is stopped (`abortAbove`: the
  // first part of the answer carries Salesforce's own count) and the scan goes on as a LARGE scan:
  //   1. both orgs are read again with the KEY fields only (Id, match key, parent link, the flags) — a record of
  //      about 100 bytes instead of every field;
  //   2. everything that decides WHO is WHOSE pair runs on those records, unchanged: the stamp, the memory, the
  //      key classes, twins, ambiguous keys, near misses;
  //   3. the matched pairs are then compared in WINDOWS: the whole records of a window are read by Id from both
  //      orgs, compared by the same code as below (_cmpMem / _cmpKey), and let go.
  // At or under LARGE_AT nothing of this runs: the read, the compare and the result are what they were
  // (test/scan-golden-1215.test.mjs pins them record by record), and the same data through both paths gives the
  // same lists (test/scan-large-1215.test.mjs).
  const LARGE_AT = (opts && Number.isFinite(opts.largeAt)) ? opts.largeAt : (typeof sftkScanLargeAt === 'function' ? sftkScanLargeAt() : 100000);
  const LARGE_WIN = (opts && Number(opts.window) > 0) ? Math.floor(Number(opts.window)) : 2000;
  let _large = false;
  const _abort = () => (_large ? {} : { abortAbove: LARGE_AT });
  // One query for root scans; chunked parentField IN (...) queries for child
  // scans (200 parent ids per chunk — same limit the executor uses).
  // `suppress` marks the request as an expected-may-fail attempt (the
  // dot-path plan has a designed fallback) so a 400 logs as ↻, not ✖.
  async function queryAllScoped(side, plan, suppress) {
    const sess = side === 'src' ? srcSess : tgtSess;
    const fl   = fieldList(plan, side);
    const base = `SELECT ${fl} FROM ${objType}`;
    if (!scope) {
      return sendBg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false,
        _suppressError: !!suppress, ..._abort(),
        query: `${base}${where ? ' WHERE ' + where : ''}` });
    }
    const ids   = side === 'src' ? (scope.srcParentIds || []) : (scope.tgtParentIds || []);
    const pf    = side === 'src' ? scope.parentField : tgtParentField;
    if (!ids.length) return { records: [] };
    let recs = [];
    for (let ci = 0; ci < ids.length; ci += 200) {
      const inClause = `${pf} IN (${ids.slice(ci, ci + 200).map(id => `'${id}'`).join(',')})`;
      const w = where ? `(${where}) AND ${inClause}` : inClause;
      const r = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false,
        _suppressError: !!suppress, ..._abort(),
        query: `${base} WHERE ${w}` });
      if (r?.error) return r;
      if (r?.tooLarge) return r;
      // A chunk that lost rows poisons the whole side — carry it forward
      // so the completeness gate below sees it, chunked or not.
      if (r?.incomplete) return { records: [], incomplete: r.incomplete };
      recs = recs.concat(r.records || []);
      if (!_large && recs.length > LARGE_AT) return { tooLarge: recs.length };
    }
    const seen = new Set();
    return { records: recs.filter(x => { if (seen.has(x.Id)) return false; seen.add(x.Id); return true; }) };
  }
  // THE COMPLETENESS GATE (user 2026-08-28: "we have to make sure we are
  // first getting all the chosen records from org a, and compare them to
  // all the records in org b"). A comparison built on a partial read calls
  // absent-but-existing records "missing in target" — or worse, deletes
  // them as extras. Refusing is the only honest answer.
  const runScanPair = async (plan, suppress) => {
    const [a, b] = await Promise.all([
      queryAllScoped('src', plan, suppress), queryAllScoped('tgt', plan, suppress)]);
    for (const [side, r] of [['source', a], ['target', b]]) {
      if (r && !r.error && r.incomplete) {
        // The refusal is returned on ITS side and flagged, so the dot-path
        // fallback below never mistakes it for a rejected relationship query
        // and quietly re-runs the scan without lookups (re-review 2026-09-12).
        const err = { incomplete: true, error: `the ${side} read came back INCOMPLETE — Salesforce says ${r.incomplete.expected} record(s) match, but only ${r.incomplete.got} arrived (a dropped page, or records changing mid-read). The comparison was refused rather than built on a partial read. Re-run the scan; if it repeats, export a 🐞 debug report.` };
        return side === 'source' ? [err, b] : [a, err];
      }
    }
    return [a, b];
  };

  let comparePlan = enhanced;
  let lookupCompareDegraded = false;
  let srcRes, tgtRes;
  try {
    // The enhanced (dot-path) attempt only has a fallback when it actually
    // differs from the plain plan — suppress its error styling only then.
    const canFallback = enhanced.length !== plain.length;
    [srcRes, tgtRes] = await runScanPair(enhanced, canFallback);
    // A bad relationship/match field 400s the dot-path query → fall back to the
    // plain plan (references dropped) so the scan still produces a result.
    if ((srcRes?.error || tgtRes?.error) && canFallback && !srcRes?.incomplete && !tgtRes?.incomplete) {
      // Record WHY at warn level with the FULL error — the truncated red row
      // used to hide which relationship Salesforce rejected.
      const reason = srcRes?.error || tgtRes?.error;
      window.SFToolkitDebug?.log('scan', 'warn',
        `Lookup-by-name compare not supported for ${objType} — falling back to plain compare (lookups excluded from drift)`,
        reason);
      lookupCompareDegraded = true;
      comparePlan = plain;
      [srcRes, tgtRes] = await runScanPair(plain, false);
    }
    if (srcRes?.tooLarge || tgtRes?.tooLarge) {
      // LARGE: the key fields of both orgs (the plan of compared fields is empty for this read) …
      const _tooMany = Math.max(Number(srcRes?.tooLarge) || 0, Number(tgtRes?.tooLarge) || 0);
      _large = true;
      window.SFToolkitDebug?.log('scan', 'info', `${objType}: ${_tooMany.toLocaleString('en-US')} records on one side — scanned as a large object (keys first, matched records compared ${LARGE_WIN.toLocaleString('en-US')} at a time)`);
      [srcRes, tgtRes] = await runScanPair([], false);
      // each record's `attributes` (its type and URL, two strings a record) is nothing the scan reads: let go of
      // it here, where a million records hold it (set, not deleted — a deleted property makes the object larger)
      for (const res of [srcRes, tgtRes]) for (const r of ((res && res.records) || [])) if (r && r.attributes) r.attributes = null;
      // … and which fields are compared is settled now, as the whole read settles it: a relationship Salesforce
      // refuses takes the lookups out of the compare (one record asked for, on each side)
      if (!srcRes?.error && !tgtRes?.error && canFallback && !lookupCompareDegraded) {
        const probe = side => { const sess = side === 'src' ? srcSess : tgtSess; return sendBg({ type: 'SF_QUERY', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false, _suppressError: true, query: `SELECT ${fieldList(enhanced, side)} FROM ${objType} LIMIT 1` }); };
        const [pa, pb] = await Promise.all([probe('src'), probe('tgt')]);
        if (pa?.error || pb?.error) {
          window.SFToolkitDebug?.log('scan', 'warn', `Lookup-by-name compare not supported for ${objType} — falling back to plain compare (lookups excluded from drift)`, pa?.error || pb?.error);
          lookupCompareDegraded = true;
          comparePlan = plain;
        }
      }
    }
  } catch (e) {
    return { error: `scan failed: ${e?.message || e}` };
  }
  if (srcRes?.error) return { error: `source query failed: ${srcRes.error}` };
  if (tgtRes?.error) return { error: `target query failed: ${tgtRes.error}` };
  // LARGE: every compared field of the records with these Ids → { map: Map(Id → record) } | { error }. 200 Ids a
  // query (the size every Id list in this file uses), three queries of a side at a time.
  const _fullById = async (side, ids) => {
    const sess = side === 'src' ? srcSess : tgtSess;
    const sel = fieldList(comparePlan, side);
    const map = new Map(), chunks = [];
    for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
    let err = null, next = 0;
    const worker = async () => {
      while (next < chunks.length && !err) {
        const c = chunks[next++];
        const r = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false,
          query: `SELECT ${sel} FROM ${objType} WHERE Id IN (${c.map(id => `'${id}'`).join(',')})` });
        if (!r || r.error || r.incomplete || !Array.isArray(r.records)) { err = String((r && r.error) || (r && r.incomplete ? 'a page of the answer did not arrive' : 'no answer')); return; }
        for (const x of r.records) if (x && x.Id) map.set(x.Id, x);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return err ? { error: err } : { map };
  };
  // what the reads AFTER the main one ask for: every compared field, or — large — the key fields
  const _selPlan = () => (_large ? [] : comparePlan);

  // Person Account CONTACTS are not records of their own: Salesforce creates
  // the Contact behind each Person Account and refuses it as an insert
  // (user 2026-09-16: "Cannot select a person account" ×10, right after the
  // Accounts went in and the target created its own). They still take part
  // in MATCHING — a matched, identical pair must read 🟢 Synced (user
  // 2026-09-18: "i dont see the contacts as synced") — and are taken out of
  // every ACTIONABLE bucket after the match-up (see the pass before the caps).
  let _paContacts = null;
  const _paSrc = new Set(), _paTgt = new Set();
  if (objType === 'Contact') {
    for (const r of (srcRes.records || [])) if (r && r.IsPersonAccount === true) _paSrc.add(r.Id);
    for (const r of (tgtRes.records || [])) if (r && r.IsPersonAccount === true) _paTgt.add(r.Id);
  }

  // Stored compareFields reflect the plan actually used (so the compare table
  // shows the same fields and re-resolves lookups by name on demand).
  srcCompare = comparePlan.map(p => p.srcField);
  tgtCompare = comparePlan.map(p => p.tgtField);

  // R1 — match-key collision detection. When two source (or two target)
  // records share the same match-key value, matching is ambiguous: an
  // overwrite/relink/delete could hit the WRONG record. CHILD scans exclude
  // those rows from every actionable bucket (they simply don't enter the key
  // indexes below — the `scope &&` guards) and report scan.keyCollisions. A
  // key that collides on EITHER side is excluded from BOTH sides — half-
  // matched pairs would be just as misleading. ROOT scans keep v1 matching
  // untouched (dup keys still pair arbitrarily) but the duplicates are now
  // COUNTED (scan.dupKeys) so the 🎯 accuracy grade can say how trustworthy
  // the matching was.
  let _dupKeys = new Set();
  let _keyCollisions = null;
  {
    try {
      // M3a — collision detection runs on the SAME keys the indexes use
      // (sftkMatchKey; normalization included), so "two different raw values
      // that normalize to the same key" counts as a collision too.
      // Collect IDS per key, not just counts — the UI must be able to show
      // WHICH records collide, linked, or the warning is unactionable
      // (user 2026-08-10: "where are the records").
      const collectKeys = (recs, cfg) => {
        const m = new Map();
        for (const r of recs) {
          const k = sftkMatchKey(r, cfg);
          if (k !== '') { if (!m.has(k)) m.set(k, []); m.get(k).push(r.Id); }
        }
        return m;
      };
      const sMap = collectKeys(srcRes.records || [], srcMatching);
      const tMap = collectKeys(tgtRes.records || [], tgtMatching);
      for (const [k, ids] of sMap) if (ids.length > 1) _dupKeys.add(k);
      for (const [k, ids] of tMap) if (ids.length > 1) _dupKeys.add(k);
      if (_dupKeys.size) {
        let rows = 0;
        for (const [k, ids] of sMap) if (_dupKeys.has(k)) rows += ids.length;
        for (const [k, ids] of tMap) if (_dupKeys.has(k)) rows += ids.length;
        _keyCollisions = { rows, keys: [..._dupKeys].slice(0, 50),
          // First few colliding keys WITH their record ids on each side —
          // capped to keep stored scans small.
          examples: [..._dupKeys].slice(0, 5).map(k => ({ key: k,
            src: (sMap.get(k) || []).slice(0, 5),
            tgt: (tMap.get(k) || []).slice(0, 5) })),
          // 2026-11-30 (owner: the card offers the merge, the tab it opens is empty): every duplicated name
          // WITH its copies on each side, so the Needs a decision tab lists the names the card counts — also
          // the ones whose copies are all paired already (by the identity field or by the pairs of earlier
          // runs), which no bucket shows as a group. Capped: 100 names, 12 copies a side.
          groups: [..._dupKeys].slice(0, 100).map(k => ({ key: k,
            src: (sMap.get(k) || []).slice(0, 12), nSrc: (sMap.get(k) || []).length,
            tgt: (tMap.get(k) || []).slice(0, 12), nTgt: (tMap.get(k) || []).length })) };
      }
    } catch (_) { _dupKeys = new Set(); _keyCollisions = null; }
  }
  // R1b — a CHILD scan whose single key collides for most rows, with nothing
  // configured, is a junction-like object (PricebookEntry: Name is the
  // product's name, shared by every price book's entry). Excluding every row
  // helps no one — re-key with the describe's composite (the parents by
  // name), once, and say so (live run 2026-09-22: 6 entries, zero in any bucket).
  if (scope && !hasMatchingCfg && !scope._rekeyed && _keyCollisions && (srcRes.records || []).length) {
    const srcRowsN = (srcRes.records || []).length;
    const collidingSrc = (srcRes.records || []).filter(r => _dupKeys.has(sftkMatchKey(r, srcMatching))).length;
    if (collidingSrc * 2 >= srcRowsN) {
      const parentRel = scope.parentField ? (srcDescFull?.fields || []).find(f => f && f.name === scope.parentField)?.relationshipName : null;
      const parentKeyPath = parentRel && parentMatchingForKey ? `${parentRel}.${parentMatchingForKey.fields[0]}` : null;
      const fb = sftkMatchingFallback((srcDescFull?.fields || []).filter(f => !(f && f.nameField && !f.autoNumber)),
        { lookupResolutions: node?.lookupResolutions, parentField: scope.parentField, parentKeyPath });
      if (fb && fb.fields.length > 1 && fb.fields.join('|') !== srcKeyFields.join('|')) {
        const res2 = await runDiffScan(profile, { ...node, matching: { strategy: fb.strategy, fields: fb.fields, normalize: fb.normalize, auto: true } }, { ...scope, _rekeyed: true }, opts);
        if (res2 && !res2.error) {
          res2.warnings = [`${objType}: ${collidingSrc} of ${srcRowsN} source records share the same ${srcKeyFields.join(' + ')} — matched by ${fb.fields.join(' + ')} instead for this scan. Keep it: ✏ Edit → Records → Matching → 💡 Suggestions.`, ...(res2.warnings || [])].slice(0, 10);
          return res2;
        }
      }
    }
  }

  // R3 — orphan detection (child scans only). The scoped target query can
  // only see children whose link field points at a tracked parent — children
  // with a NULL link (e.g. created by a prior partial child-first run whose
  // reconnect step failed) are invisible to it. Query them separately and
  // surface them as tagged "possible orphan" extras: they stay OUT of the
  // key match-up (missing/changed/identical are untouched) and get excluded
  // from bulk delete by default in the UI. Best-effort: any error here just
  // means no orphan rows (v1 behavior).
  //
  // The probe is deliberately ONE page: "children with no parent link" is
  // unbounded in principle (every Contact with a blank AccountId qualifies),
  // so paging it could pull six figures of rows into a scan the user did not
  // ask to be slow. What changed is honesty about that page. It used to read
  // `SF_QUERY_ALL … LIMIT 2000`, which is self-cancelling — the embedded
  // LIMIT means one page and no nextRecordsUrl, so the pager never paged, and
  // it also made totalSize echo 2000. Asking SF_QUERY for the un-LIMITed
  // query returns the same single page PLUS the true totalSize, so the cap is
  // now reported with a measured number. Same one round-trip as before; a
  // target with fewer orphans than a page sees no change at all.
  // The SOURCE side has the mirror-image blind spot, and it is worse
  // because nothing reported it: the scoped query is `parentField IN
  // (parents)`, so a source child whose parent link is BLANK can never
  // appear in any bucket — the scan looks complete while silently missing
  // them (user 2026-08-27: "it didn't pick up all the step orders"). One
  // COUNT() names how many exist; the warning tells the user why they are
  // absent and what actually deploys them.
  let _srcNoLink = null;
  if (scope && scope.parentField) {
    try {
      const w2 = where ? `(${where}) AND ${scope.parentField} = null` : `${scope.parentField} = null`;
      const q2 = await sendBg({ type: 'SF_QUERY', orgUrl: srcSess.orgUrl, sid: srcSess.sid, tooling: false,
        _suppressError: true, query: `SELECT COUNT() FROM ${objType} WHERE ${w2}` });
      if (q2 && !q2.error && Number.isFinite(q2.totalSize)) _srcNoLink = q2.totalSize;
    } catch (_) { _srcNoLink = null; }
  }

  const ORPHAN_ROW_CAP = 2000;
  let _orphanRecs = [];
  let _orphanTotal = null;     // measured org-side total; null = not reported
  let _orphanPageDone = true;  // false when Salesforce had more pages to give
  let _orphanErr = '';         // probe failure — reported, not swallowed
  if (scope && tgtParentField) {
    try {
      const nullClause = `${tgtParentField} = null`;
      const w = where ? `(${where}) AND ${nullClause}` : nullClause;
      const q = await sendBg({ type: 'SF_QUERY', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false,
        _suppressError: true,
        query: `SELECT ${fieldList(_selPlan(), 'tgt')} FROM ${objType} WHERE ${w}` });
      if (q && !q.error) {
        _orphanRecs     = (q.records || []).slice(0, ORPHAN_ROW_CAP);
        _orphanTotal    = Number.isFinite(q.totalSize) ? q.totalSize : null;
        _orphanPageDone = q.done !== false;
      } else {
        _orphanErr = String(q?.error || 'no response').slice(0, 200);
      }
    } catch (e) {
      _orphanRecs = []; _orphanTotal = null; _orphanPageDone = true;
      _orphanErr = String(e?.message || e).slice(0, 200);
    }
  }

  // ── M3c — MATCH-MEMORY PRE-PASS (root scans only) ───────────────────────
  // Records paired here are matched by REMEMBERED IDENTITY — persistent
  // srcId→tgtId pairs learned from successful transfers, prior confirmed
  // scans, and manual Match Review pairing (profile.matchMemory, keyed by
  // the TARGET org's identity key) — so a rename on either side can't break
  // the match. Matching is by Id ONLY (never by similarity). Both sides of a
  // memory pair are EXCLUDED from the key indexes below; everything else
  // flows through key matching exactly as before. Profiles without
  // matchMemory: empty mem → this whole block no-ops (byte-identical
  // legacy behavior). Any failure degrades to plain key matching with a
  // warning on the result.
  const isRootScan = !scope && node === profile.tree;
  let memoryMatched = 0, stampMatched = 0;   // pairs from the 🧠 memory · from the 🪪 identity field
  const memPairedSrc = new Set();
  const memPairedTgt = new Set();
  let memRows = [];                 // [{ sr, tr }] — classified with the buckets below
  let forcedNew = [];               // phase 5 — source rows the user marked ➕ insert as new (memory value SFTK_MEM_NEW)
  const memWarnings = [...keyFallbackWarnings];
  if (_srcNoLink) {
    memWarnings.push(`${_srcNoLink} source ${objType} record(s) have a BLANK ${scope.parentField} — a parent-scoped scan can never see them, so they are absent from every bucket above (they are NOT “in sync”). Populate the link, or deploy them with a flat ${objType} profile.`);
  }
  if (scope && _keyCollisions && _keyCollisions.rows) {
    const ks = (_keyCollisions.keys || []).slice(0, 3).map(k => `“${k}”`).join(', ') + ((_keyCollisions.keys || []).length > 3 ? ', …' : '');
    memWarnings.push(`${_keyCollisions.rows} ${objType} record(s) share a match key with another record (${ks}) — copies with no counterpart on the other side are listed normally; where both orgs hold the key, the scan cannot tell the copies apart, so they are under ⚠ Ambiguous and are never deployed from here. Add a second field to the match key (✏ Edit → Records → Matching), or rename one copy.`);
  }
  // AUTONUMBER match key (W7 pattern audit) — the values are org-generated
  // sequence numbers: 'A-0042' in two orgs are DIFFERENT records that happen
  // to share a counter position. Matching by them pairs records arbitrarily,
  // so every scan says so instead of letting the buckets look authoritative.
  try {
    const _autoKeys = (srcKeyFields || []).filter(k =>
      (srcDescFull?.fields || []).find(f => f && f.name === k)?.autoNumber === true);
    if (_autoKeys.length) {
      memWarnings.push(`match key ${_autoKeys.join(', ')} is an AUTONUMBER field — its values are org-generated sequence numbers, so the two orgs can never agree on them: a record deployed once shows as missing again on the next scan and would be inserted a second time (live run 2026-09-22: Contract and Order doubled). Create the 🪪 identity field (Identity… on the Deploy page) and stamp after deploying, or match by a field you control (🎯 Pick Records → Matching).`);
    }
  } catch (_) { /* advisory only */ }
  // 🎭 A policy that disguises a field the record filter names (live 2026-11-21: six Leads written disguised were
  // listed under Insert again on the next scan — the filter, on LastName, could not find them under their
  // fabricated names). The match key is asked about at the end, when the buckets say whether it matters.
  let _piiBlind = { keys: [], filter: [] };
  try {
    _piiBlind = sftkScanPiiBlind(profile.piiPolicy, objType, srcKeyFields, where);
  } catch (_) { /* advisory only */ }
  // 2026-11-26 — EVERY scan, root and child (a child written with data blending was listed under Insert again:
  // 192 Contacts, live), and the 🪪 stamp before the memory: sftkIdentityPrepass (sftk-matching.js, PURE).
  // "Insert as new" (⚠ Ambiguous, the memory value SFTK_MEM_NEW) goes straight into Insert below; a target
  // record that is gone, or already claimed, leaves its source record to key matching.
  {
    try {
      const mem = (profile.matchMemory && typeof profile.matchMemory === 'object'
        ? profile.matchMemory[_orgKey(profile.targetOrg)] : null) || {};
      // 2026-12-07 (owner, on a Contact written without its Account and then listed under Insert again, with its
      // own copy under In target only: "why the contact didn't match"). A child scan reads the target children of
      // the parents it tracks, so a child under NO parent, or under another one, was outside the identity check.
      // Identity is exact (the stamp on the record, the pair this deployment kept), so those records join the
      // check: the ones the no-parent read above already holds, and the remembered ones asked for by Id. They
      // take no part in key matching. A pair found this way lands under Link differs.
      const identityExtra = [];
      if (scope) {
        const have = new Set((tgtRes.records || []).map(r => r.Id));
        const add = tr => { if (tr && tr.Id && !have.has(tr.Id)) { have.add(tr.Id); identityExtra.push(tr); if (tr.IsPersonAccount === true) _paTgt.add(tr.Id); } };
        for (const tr of _orphanRecs) add(tr);
        const stray = sftkIdentityStrays(srcRes.records || [], have, mem, SFTK_MEM_NEW, 2000);
        for (let i = 0; i < stray.ids.length; i += 200) {
          const q = await sendBg({ type: 'SF_QUERY', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true,
            query: `SELECT ${fieldList(_selPlan(), 'tgt')} FROM ${objType} WHERE Id IN (${stray.ids.slice(i, i + 200).map(x => `'${x}'`).join(',')})` });
          if (q && !q.error) for (const tr of (q.records || [])) add(tr);
          else memWarnings.push(`${objType}: the records this deployment remembers outside the tracked parents could not be read (${String(q?.error || 'no response').slice(0, 160)}) — a record written earlier and moved since may be listed under Insert. Press 🔄 Rescan; if it stays, pair it by hand in Match Review.`);
        }
        if (stray.more) memWarnings.push(`${objType}: ${stray.more} more remembered record(s) sit outside the tracked parents than one scan reads (2,000) — they may be listed under Insert though the target holds them. Deploy the parents first and rescan, or narrow the record filter.`);
      } else if (where && typeof sftkIdentityStrays === 'function' && typeof sftkIdentityStampAsk === 'function') {
        // 2026-12-11 — a ROOT scan with a record filter. The target read is filtered too, so a record this
        // deployment wrote and the filter no longer finds there (it names a blended field: LastName = 'Levi' in the
        // source, a blended name in the target) was listed under Insert again. Identity is exact, so the open
        // source records are asked for outside the filter: the remembered pair by Id, the stamp by its value.
        // A record found this way is compared like any pair (Synced / Changed); one that is gone stays Insert.
        const have = new Set((tgtRes.records || []).map(r => r.Id));
        const add = tr => { if (tr && tr.Id && !have.has(tr.Id)) { have.add(tr.Id); identityExtra.push(tr); if (tr.IsPersonAccount === true) _paTgt.add(tr.Id); } };
        const pre0 = sftkIdentityPrepass(srcRes.records || [], tgtRes.records || [], mem, _stampF, SFTK_MEM_NEW);
        const open = (srcRes.records || []).filter(r => r && !pre0.srcIds.has(r.Id));
        const ask = async (clause, what) => {
          const q = await sendBg({ type: 'SF_QUERY', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true,
            query: `SELECT ${fieldList(_selPlan(), 'tgt')} FROM ${objType} WHERE ${clause}` });
          if (q && !q.error) { for (const tr of (q.records || [])) add(tr); return true; }
          memWarnings.push(`${objType}: the records ${what} outside the record filter could not be read (${String(q?.error || 'no response').slice(0, 160)}) — a record written earlier may be listed under Insert though the target holds it. Press 🔄 Rescan before deploying; if it stays, pair it by hand in Match Review.`);
          return false;
        };
        const inList = ids => ids.map(x => `'${x}'`).join(',');
        const stray = sftkIdentityStrays(open, have, mem, SFTK_MEM_NEW, 2000);
        for (let i = 0; i < stray.ids.length; i += 200) if (!await ask(`Id IN (${inList(stray.ids.slice(i, i + 200))})`, 'this deployment remembers')) break;
        if (stray.more) memWarnings.push(`${objType}: ${stray.more} more remembered record(s) sit outside the record filter in the target than one scan reads (2,000) — they may be listed under Insert though the target holds them. Narrow the record filter, or filter by a field the target holds unchanged.`);
        if (_stampF && open.length) {
          // one COUNT says whether the target holds stamped records the filtered read did not return; only then ask
          // (a COUNT that does not answer says nothing, so the records are asked for)
          const stamped = recs => recs.filter(r => r && typeof r[_stampF] === 'string' && r[_stampF].length >= 15);
          const c = await sendBg({ type: 'SF_QUERY', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, tooling: false, _suppressError: true, query: `SELECT COUNT() FROM ${objType} WHERE ${_stampF} != null` });
          const hidden = c && !c.error && Number.isFinite(c.totalSize) ? c.totalSize - stamped(tgtRes.records || []).length - stamped(identityExtra).length : Infinity;
          if (hidden > 0) {
            const want = sftkIdentityStampAsk(open, new Set(stamped(identityExtra).map(r => r[_stampF].slice(0, 15))), 2000);
            const n0 = identityExtra.length;
            for (let i = 0; i < want.ids.length; i += 200) if (!await ask(`${_stampF} IN (${inList(want.ids.slice(i, i + 200))})`, 'that carry the 🪪 identity field')) break;
            if (want.more && identityExtra.length - n0 < hidden) memWarnings.push(`${objType}: the target holds 🪪 stamped record(s) outside the record filter, and this scan has ${want.more} more source record(s) to ask about than one scan asks for (2,000) — they may be listed under Insert though the target holds them. Narrow the record filter, or filter by a field the target holds unchanged.`);
          }
        }
      }
      const pre = sftkIdentityPrepass(srcRes.records || [], identityExtra.length ? (tgtRes.records || []).concat(identityExtra) : (tgtRes.records || []), mem, _stampF, SFTK_MEM_NEW);
      for (const id of pre.srcIds) memPairedSrc.add(id);
      for (const id of pre.tgtIds) memPairedTgt.add(id);
      memRows = pre.pairs; forcedNew = pre.forcedNew;
      memoryMatched = pre.memory; stampMatched = pre.stamp;
    } catch (e) {
      memPairedSrc.clear(); memPairedTgt.clear(); memRows = []; memoryMatched = 0; stampMatched = 0; forcedNew = [];
      memWarnings.push(`match memory skipped (fell back to key matching): ${e?.message || e}. Press 🔄 Rescan; until it reads, records are matched by the match key only`);
      window.SFToolkitDebug?.log('scan', 'warn',
        'M3c memory pre-pass failed — falling back to key matching', e?.message || String(e));
    }
  }

  // Index each side by its own matchField — KEYS are the values themselves,
  // which match across orgs even when the field names that hold them differ
  // (Name="Andy Young" on source, Full_Name__c="Andy Young" on target both
  // key to "Andy Young"). Coerce to string so "123" (number) and "123"
  // (text) cross-org don't accidentally land in different buckets.
  // M3a — blank keys (ALL components empty) are unmatchable: excluded from
  // the indexes and COUNTED so the UI can say why rows are missing.
  let _blankSrc = 0, _blankTgt = 0;
  // Campaign 3 phase 5 — group each side by key FIRST, then decide per key
  // (sftkScanKeyClasses). Before, the indexes were "last copy wins": on a
  // root scan one twin paired arbitrarily and the other vanished from every
  // bucket; a child scan dropped every twin. Now a key held once is matched
  // as before, copies with no counterpart are listed normally, and a key
  // both orgs hold more than once goes to ⚠ Ambiguous — never guessed.
  const _sGrp = new Map(), _tGrp = new Map();
  const srcByKey = new Map();
  const tgtByKey = new Map();
  const _twinsNew = [], _twinsExtra = [], _ambKeys = [];
  if (srcMatching.tiered && typeof sftkTieredPairs === 'function') {
    // Most specific first (user 2026-10-23): the components are evidence, the best unique claim
    // wins, what is left with a candidate is one ⚠ group per anchor (sftkTieredPairs, pure).
    const tp = sftkTieredPairs((srcRes.records || []).filter(r => !memPairedSrc.has(r.Id)), (tgtRes.records || []).filter(r => !memPairedTgt.has(r.Id)), srcMatching, tgtMatching);
    _blankSrc += tp.blankSrc; _blankTgt += tp.blankTgt;
    for (const [k, sr, tr] of tp.pairs) { srcByKey.set(k, sr); tgtByKey.set(k, tr); }
    for (const [k, sr] of tp.inserts) _twinsNew.push([k, sr]);
    for (const [k, tr] of tp.extras) _twinsExtra.push([k, tr]);
    for (const [anchor, g] of tp.groups) { _ambKeys.push(anchor); _sGrp.set(anchor, g.srcs); _tGrp.set(anchor, g.tgts); }
  } else {
  // "every field must be filled" (release review 2026-12-19): a record with an empty part equals no other record, so it
  // is listed as missing or as extra and never paired — two John Smiths with no phone were taken for one person
  const partKey = (r, cfg) => (cfg.requireAll ? sftkMatchKey(r, { ...cfg, requireAll: false }) : '');
  const _partSrc = new Map(), _partTgt = new Set();
  for (const r of (srcRes.records || [])) {
    if (memPairedSrc.has(r.Id)) continue;     // M3c — matched from memory (or ➕ insert as new)
    const k = sftkMatchKey(r, srcMatching);
    if (k === '') { const pk = partKey(r, srcMatching); if (pk) { _twinsNew.push([pk, r, true]); _partSrc.set(pk, (_partSrc.get(pk) || 0) + 1); } else _blankSrc++; continue; }
    if (!_sGrp.has(k)) _sGrp.set(k, []);
    _sGrp.get(k).push(r);
  }
  for (const r of (tgtRes.records || [])) {
    if (memPairedTgt.has(r.Id)) continue;     // M3c — matched from memory
    const k = sftkMatchKey(r, tgtMatching);
    if (k === '') { const pk = partKey(r, tgtMatching); if (pk) { _twinsExtra.push([pk, r, true]); _partTgt.add(pk); } else _blankTgt++; continue; }
    if (!_tGrp.has(k)) _tGrp.set(k, []);
    _tGrp.get(k).push(r);
  }
  const _partBoth = [..._partSrc].filter(([k]) => _partTgt.has(k));
  if (_partBoth.length) {
    const n = _partBoth.reduce((t, x) => t + x[1], 0);
    memWarnings.push(`${objType}: ${n} source record${n === 1 ? ' leaves' : 's leave'} a field of the match key (${srcKeyFields.join(' + ')}) empty, and the target holds ${n === 1 ? 'a record' : 'records'} with the same other values, for example "${sftkMatchKeyLabel(_partBoth[0][0]).replace(/^(?: · )+|(?: · )+$/g, '')}". Your rule asks for every field to be filled, so ${n === 1 ? 'it is' : 'they are'} listed as missing in the target and deploying inserts ${n === 1 ? 'it' : 'them'} beside. To match by the fields that are filled: ✏ Edit → Records → Matching, and answer Yes.`);
  }
  const _keyClass = sftkScanKeyClasses(new Map([..._sGrp].map(([k, a]) => [k, a.length])), new Map([..._tGrp].map(([k, a]) => [k, a.length])));
  for (const [k, cls] of _keyClass) {
    if (cls === 'pair') {
      if (_sGrp.has(k)) srcByKey.set(k, _sGrp.get(k)[0]);
      if (_tGrp.has(k)) tgtByKey.set(k, _tGrp.get(k)[0]);
    } else if (cls === 'insertAll') { for (const r of _sGrp.get(k)) _twinsNew.push([k, r]); }
    else if (cls === 'extraAll') { for (const r of _tGrp.get(k)) _twinsExtra.push([k, r]); }
    else _ambKeys.push(k);
  }
  }

  const missingInTarget = []; // present in source, absent in target → "deploy"
  const onlyInTarget    = []; // present in target, absent in source → "extras"
  const changed         = []; // present in both, compareFields differ → "drift"
  const identical       = []; // present in both, all compareFields match → "in sync"
  const linkMismatch    = []; // child scans: in both, but pointing at a different parent
  // T7 — how many field differences were dropped as PHANTOM drift (State /
  // Country label rewritten by the target org's picklists, same code on both
  // sides). Counted across BOTH compare loops, surfaced on the scan result.
  let phantomFields = 0;

  // A FIELD THE DEPLOYMENT BLENDS IS COMPARED AS THE RUN WOULD WRITE IT (found live 2026-11-21 and again 2026-11-26:
  // every record written with data blending read Changed for ever - real source value against blended target value).
  // The background blends the matched source rows with the run's own engine; a field whose blended value is what the
  // target holds is not a difference, and one whose source value changed since still is.
  let _largeInfo = null;
  let _blend = null;
  const _piiCmp = _piiCov.length && profile?.piiSalt ? comparePlan.filter(cp => _piiCov.includes(String(cp.srcField).toLowerCase())).map(cp => cp.srcField) : [];
  // a record marked as not blended (owner 2026-12-01) is written with its real values, so it is compared with them:
  // it is left out of what the background blends
  const _plain = (typeof sftkRecPiiPlain === 'function' && typeof _orgKey === 'function') ? sftkRecPiiPlain(profile.piiPlain, _orgKey(profile.targetOrg || '')) : new Set();
  // the blended values of these matched source rows → Map(Id → the row as a run would write it); null, and one
  // warning, when the background cannot say
  const _blendFor = async matched => {
    const slim = sr => { const o = { Id: sr.Id }; for (const f of ['FirstName', 'LastName', 'Name', 'AccountId', 'Company', ..._piiCmp]) if (f in sr) o[f] = sr[f]; return o; };
    const out = new Map();
    for (let i = 0; i < matched.length; i += 2000) {
      const part = matched.slice(i, i + 2000);
      const r = await sendBg({ type: 'SFTK_PII_BLEND_ROWS', orgUrl: srcSess.orgUrl, sid: srcSess.sid, tgtOrgUrl: tgtSess.orgUrl, objType, policy: profile.piiPolicy, salt: profile.piiSalt, recs: part.map(slim) });
      if (!r || r.error || !Array.isArray(r.rows)) {
        memWarnings.push(`${objType}: 🎭 the blended values could not be worked out (${String((r && r.error) || 'no answer').slice(0, 160)}) — records this deployment wrote with data blending may read Changed although nothing changed. Scan again; updating them meanwhile writes the same blended values again and harms nothing`);
        return null;
      }
      part.forEach((sr, j) => { const b = r.rows[j]; if (b && Object.keys(b).length) { const o = Object.assign({}, sr); for (const f of Object.keys(b)) o[f] = b[f].value; out.set(sr.Id, o); } });
    }
    return out;
  };
  if (_piiCmp.length && !_large) {
    const matched = memRows.map(m => m.sr).filter(sr => !_plain.has(String(sr.Id)));
    for (const [k, sr] of srcByKey) if (tgtByKey.has(k) && !_plain.has(String(sr.Id))) matched.push(sr);
    _blend = await _blendFor(matched);
  }
  const _cmpSrc = sr => (_blend && _blend.get(sr.Id)) || sr;

  // M3c — classify the memory-matched pairs with the SAME compare logic the
  // key-matched rows use below (memory decides WHO matches; the compare plan
  // still decides identical vs changed). Root scans only, so no link
  // tracking here. A per-row extraction failure degrades that row to
  // "identical, no drift detail" rather than dropping it.
  const _cmpMem = ({ sr, tr, via }) => {
    let diffFields = [];
    // a child scan: the same record on both sides — does it hang under the same parent? (as for key-matched rows)
    let linkDiff = false;
    const mk0 = sftkMatchKey(sr, srcMatching) || sftkMatchKey(tr, tgtMatching) || '(by identity)';
    const how = via === 'stamp' ? { viaStamp: true } : { viaMemory: true };
    try {
      if (linkTrackable) {
        const pkS = String(_lookupResolvedVal(sr, linkInfoSrc) ?? '');
        const pkT = String(_lookupResolvedVal(tr, linkInfoTgt) ?? '');
        if (pkNorm(pkS) !== pkNorm(pkT)) {
          linkDiff = true;
          linkMismatch.push({ matchKey: mk0, sourceId: sr.Id, targetId: tr.Id, parentKeySrc: pkS, parentKeyTgt: pkT, ...how });
        }
      }
    } catch (_) { linkDiff = false; }
    try {
      for (const cp of comparePlan) {
        if (linkTrackable && scope?.parentField && cp.srcField === scope.parentField) continue;
        if (String(cp.srcExtract(_cmpSrc(sr)) ?? '') !== String(cp.tgtExtract(tr) ?? '')) {
          // T7 — same State/Country CODE on both sides: the target's State &
          // Country Picklists rewrite the label on every write, so this
          // difference can NEVER converge. Not drift — don't flag it.
          if (sftkPhantomStateCountry(cp.srcField, sr, tr, cp.tgtField)) { phantomFields++; continue; }
          if (diffFields.length < 10) diffFields.push(cp.srcField);
          else break;
        }
      }
    } catch (e) {
      diffFields = [];
      memWarnings.push(`memory pair compare failed for ${sr.Id}: ${e?.message || e}. Press 🔄 Rescan to compare it again`);
    }
    if (diffFields.length) changed.push({ matchKey: mk0, sourceId: sr.Id, targetId: tr.Id, fields: diffFields, ...how });
    else if (!linkDiff)    identical.push({ matchKey: mk0, sourceId: sr.Id, targetId: tr.Id, ...how });
  };

  // Pair-aligned compare driven by comparePlan: each entry extracts the value
  // to compare (raw field for data fields, related record's match field for
  // resolved lookups). diffFields records the SOURCE field name for the UI.
  // One source row as the Insert column (and ⚠ Ambiguous) shows it.
  const _srcRow = (k, sr) => {
    const row = { matchKey: k, sourceId: sr.Id };
    if (scope?.parentField) {
      // Dependency context for the child Insert column: which parent does
      // this record belong to, and by what key?
      row.parentSrcId = sr[scope.parentField] || null;
      if (linkInfoSrc) row.parentKey = String(_lookupResolvedVal(sr, linkInfoSrc) ?? '');
    }
    return row;
  };
  // one key-matched pair: under Link differs, Changed or Synced
  const _cmpKey = (k, sr, tr) => {
    // Link check (child scans): same record on both sides — does it point
    // at the same parent? Compared by the parent's KEY, never by raw Id.
    let linkDiff = false;
    if (linkTrackable) {
      const pkS = String(_lookupResolvedVal(sr, linkInfoSrc) ?? '');
      const pkT = String(_lookupResolvedVal(tr, linkInfoTgt) ?? '');
      // M3a — compare NORMALIZED (per the parent's matching config) so a
      // case-only parent-name difference isn't flagged as a wrong link.
      if (pkNorm(pkS) !== pkNorm(pkT)) {
        linkDiff = true;
        linkMismatch.push({ matchKey: k, sourceId: sr.Id, targetId: tr.Id,
          parentKeySrc: pkS, parentKeyTgt: pkT });
      }
    }
    // Record WHICH fields differ (capped) — this is what lets the UI
    // answer "why is this drift?" without a live re-fetch, including
    // when one org isn't open in a tab.
    const diffFields = [];
    for (const p of comparePlan) {
      // A TRACKABLE link belongs to the Link-differs column ALONE (user
      // 2026-08-18: "I can select both" — one wrong parent double-listed
      // as changed AND link differs, inviting a double fix of a single
      // defect). Excluded from the field compare here, so every matched
      // pair lands in exactly one state bucket, and a record shows in
      // both columns only when BOTH defects genuinely exist.
      if (linkTrackable && scope?.parentField && p.srcField === scope.parentField) continue;
      if (String(p.srcExtract(_cmpSrc(sr)) ?? '') !== String(p.tgtExtract(tr) ?? '')) {
        // T7 — phantom State/Country normalization (see above): same code,
        // different label. A row whose ONLY differences are phantom lands
        // in `identical`, because an overwrite could never fix it anyway.
        if (sftkPhantomStateCountry(p.srcField, sr, tr, p.tgtField)) { phantomFields++; continue; }
        if (diffFields.length < 10) diffFields.push(p.srcField);
        else break;
      }
    }
    if (diffFields.length) changed.push({ matchKey: k, sourceId: sr.Id, targetId: tr.Id, fields: diffFields });
    // Link-only rows go to linkMismatch ONLY — never "changed" (no field
    // work to do), never "identical" (the connection is wrong).
    else if (!linkDiff)    identical.push({ matchKey: k, sourceId: sr.Id, targetId: tr.Id });
  };
  if (!_large) {
    for (const m of memRows) _cmpMem(m);
    for (const [k, sr] of srcByKey) {
      const tr = tgtByKey.get(k);
      if (!tr) missingInTarget.push(_srcRow(k, sr));
      else _cmpKey(k, sr, tr);
    }
  } else {
    // LARGE: the pairs in the order the lists are built (remembered and stamped pairs first, then by key), the
    // whole records of one window at a time. A record that was deleted in one org between the two reads is listed
    // by what is still there — its counterpart alone — and counted.
    const pairs = memRows.map(m => ({ k: null, sr: m.sr, tr: m.tr, via: m.via }));
    for (const [k, sr] of srcByKey) {
      const tr = tgtByKey.get(k);
      if (!tr) missingInTarget.push(_srcRow(k, sr));
      else pairs.push({ k, sr, tr });
    }
    let gone = 0, blendOff = false;
    for (let i = 0; i < pairs.length; i += LARGE_WIN) {
      const win = pairs.slice(i, i + LARGE_WIN);
      const [fs, ft] = await Promise.all([_fullById('src', win.map(p => p.sr.Id)), _fullById('tgt', win.map(p => p.tr.Id))]);
      if (fs.error || ft.error) return { error: `the ${fs.error ? 'source' : 'target'} records could not be read to compare them (${String(fs.error || ft.error).slice(0, 200)}) — ${i.toLocaleString('en-US')} of ${pairs.length.toLocaleString('en-US')} matched records were compared. Nothing was written. Scan again` };
      if (_piiCmp.length && !blendOff) {
        _blend = await _blendFor(win.map(p => fs.map.get(p.sr.Id)).filter(sr => sr && !_plain.has(String(sr.Id))));
        if (!_blend) blendOff = true;
      }
      for (const p of win) {
        const sr = fs.map.get(p.sr.Id), tr = ft.map.get(p.tr.Id);
        if (sr && tr) { if (p.k === null) _cmpMem({ sr, tr, via: p.via }); else _cmpKey(p.k, sr, tr); continue; }
        gone++;
        if (sr) missingInTarget.push(_srcRow(p.k !== null ? p.k : (sftkMatchKey(sr, srcMatching) || '(by identity)'), sr));
        else if (tr) onlyInTarget.push({ matchKey: p.k !== null ? p.k : (sftkMatchKey(tr, tgtMatching) || '(no key)'), targetId: tr.Id });
      }
      _blend = null;
    }
    if (gone) memWarnings.push(`${objType}: ${gone} record(s) were deleted in one of the orgs while this scan was reading — each is listed by what was still there (a source record under Insert, a target record under In target only). Press 🔄 Rescan to read both orgs again`);
    _largeInfo = { at: LARGE_AT, window: LARGE_WIN, compared: pairs.length };
  }
  for (const [k, tr] of tgtByKey) {
    if (!srcByKey.has(k)) onlyInTarget.push({ matchKey: k, targetId: tr.Id });
  }
  // Phase 5 — copies with no counterpart are ordinary records: every one is
  // an insert (source) or in-target-only (target); the user's ➕ insert-as-new
  // records join the inserts; a key both orgs hold more than once is listed
  // under ⚠ Ambiguous with its candidate target records, and nothing else.
  for (const [k, sr, part] of _twinsNew) missingInTarget.push({ ..._srcRow(k, sr), ...(part ? { partKey: true } : { dupKey: true }) });
  for (const sr of forcedNew) missingInTarget.push({ ..._srcRow(sftkMatchKey(sr, srcMatching) || '(insert as new)', sr), forcedNew: true });
  for (const [k, tr, part] of _twinsExtra) onlyInTarget.push({ matchKey: k, targetId: tr.Id, ...(part ? { partKey: true } : { dupKey: true }) });
  const ambiguous = [];
  for (const k of _ambKeys) {
    const srcs = _sGrp.get(k) || [], tgts = _tGrp.get(k) || [];
    for (const sr of srcs) {
      const row = { ..._srcRow(k, sr), candidates: tgts.map(t => t.Id) };
      if (srcs.length > 1) row.twins = srcs.filter(x => x !== sr).map(x => x.Id);
      ambiguous.push(row);
    }
  }
  // What makes a ⚠ group DECIDABLE (sftkAmbiguousInsight, sftk-matching.js —
  // user 2026-10-03: "we need to make the ambigious page more understandble"):
  // the compared-field values that tell the copies apart ride on each row and
  // each candidate, and a field that PROVES a pair suggests it. Advisory: the
  // user still decides, and a failure here never fails a scan.
  let ambiguousAdvice = [];
  const ambiguousCand = {};
  try {
    if (ambiguous.length && typeof sftkAmbiguousInsight === 'function') {
      const plan = comparePlan.slice(0, 30);
      // LARGE: the copies were read with their key fields only — the telling values need the whole records (up to
      // 2,000 a side; past that a copy shows no telling value, and the user still decides by the record itself)
      let _ambS = null, _ambT = null;
      if (_large) {
        const sIds = [], tIds = [];
        for (const k of _ambKeys) { for (const r of (_sGrp.get(k) || [])) if (sIds.length < 2000) sIds.push(r.Id); for (const r of (_tGrp.get(k) || [])) if (tIds.length < 2000) tIds.push(r.Id); }
        const [fa, fb2] = await Promise.all([_fullById('src', sIds), _fullById('tgt', tIds)]);
        _ambS = fa.map || null; _ambT = fb2.map || null;
      }
      const _whole = (m, r) => (m && m.get(r.Id)) || r;
      const val = (fn, rec) => { try { const v = fn(rec); return (v == null || typeof v === 'object') ? '' : String(v).slice(0, 60); } catch (_) { return ''; } };
      const groups = [..._ambKeys].map(k => ({ key: k,
        src: (_sGrp.get(k) || []).map(r => ({ id: r.Id, vals: plan.map(p => val(p.srcExtract, _whole(_ambS, r))) })),
        tgt: (_tGrp.get(k) || []).map(r => ({ id: r.Id, vals: plan.map(p => val(p.tgtExtract, _whole(_ambT, r))) })) }));
      const ins = sftkAmbiguousInsight(groups, plan.map(p => p.srcField));
      for (const row of ambiguous) {
        const x = ins.rows.get(row.sourceId);
        if (!x) continue;
        if (x.tell.length) row.tell = x.tell;
        if (x.suggest) { row.suggest = x.suggest; row.suggestBy = x.by; }
      }
      for (const [tid, tell] of ins.cands) if (tell.length) ambiguousCand[tid] = tell;
      ambiguousAdvice = ins.advice;
    }
  } catch (_) { ambiguousAdvice = []; }

  // NEAR-MISS pass (user bug 2026-08-04: one child's external-Id value
  // carried an invisible whitespace difference — the record showed as
  // "missing in target" AND its twin as an extra, with the two values
  // looking identical on screen). For every missing↔extra pair whose keys
  // differ ONLY by whitespace/case, name the difference on both rows so the
  // UI can say exactly why they didn't match and how to fix it. Detection
  // only — matching itself is untouched (the keys ARE different until the
  // user enables normalization or fixes the value).
  let nearMissCount = 0;
  try {
    const tgtByFold = new Map();
    for (const row of onlyInTarget) {
      if (row.orphan || !row.matchKey || row.matchKey === '(no key)') continue;
      const f = sftkNearMissFold(row.matchKey);
      if (!tgtByFold.has(f)) tgtByFold.set(f, row);
    }
    for (const row of missingInTarget) {
      const twin = tgtByFold.get(sftkNearMissFold(row.matchKey));
      if (!twin) continue;
      const reason = sftkNearMissReason(row.matchKey, twin.matchKey);
      if (!reason) continue;
      row.nearMiss  = { targetId: twin.targetId, reason };
      twin.nearMiss = { sourceId: row.sourceId, reason };
      nearMissCount++;
    }
  } catch (_) { nearMissCount = 0; /* detection is advisory — never fail a scan */ }
  // R3 — append the NULL-link target rows as tagged "possible orphan"
  // extras. They never joined the key match-up above, so every other bucket
  // is exactly what v1 produced.
  if (_orphanRecs.length) {
    try {
      const seenTgt = new Set((tgtRes.records || []).map(r => r.Id));
      for (const tr of _orphanRecs) {
        if (!tr?.Id || seenTgt.has(tr.Id) || memPairedTgt.has(tr.Id)) continue;   // paired by identity: it is under Link differs
        seenTgt.add(tr.Id);
        const k = sftkMatchKey(tr, tgtMatching);
        onlyInTarget.push({ matchKey: k || '(no key)', targetId: tr.Id, orphan: true });
      }
    } catch (_) { /* degrade — orphans just don't show */ }
  }
  // Person Account contacts: never OFFERED. Insert would be refused ("Cannot
  // select a person account"), and a difference on one is a difference on its
  // Account's Person fields — resolved there. What stays visible: matched,
  // identical pairs under Synced, tagged; everything else is counted.
  if (_paSrc.size || _paTgt.size) {
    const drop = (arr, isPa) => { let n = 0; for (let i = arr.length - 1; i >= 0; i--) if (isPa(arr[i])) { arr.splice(i, 1); n++; } return n; };
    const bySrc = r => !!r && _paSrc.has(r.sourceId), byTgt = r => !!r && _paTgt.has(r.targetId);
    const c = { src: _paSrc.size, tgt: _paTgt.size, synced: 0, waiting: 0, follows: 0, targetOnly: 0 };
    c.waiting    = drop(missingInTarget, bySrc);                       // arrives with its Person Account
    c.follows    = drop(changed, r => bySrc(r) || byTgt(r)) + drop(linkMismatch, r => bySrc(r) || byTgt(r));
    c.targetOnly = drop(onlyInTarget, byTgt);
    for (const r of identical) if (bySrc(r) || byTgt(r)) { r.personAccount = true; c.synced++; }
    _paContacts = c;
  }
  // L6 — the per-bucket SHIP caps. The buckets above are COMPLETE (both sides
  // were paged in full by SF_QUERY_ALL); these caps only decide how much of
  // each one travels into chrome.storage.
  // 50,000 since 2026-11-30 (owner: "I saw orgs with 100k records" / "we need as much as possible") — it was 5,000,
  // and a run writes only what a list holds, so 5,000 was the ceiling of a run. 50,000 is what a rollback can take
  // back (sftkUndoMaxRows). The page paints 300 rows at a time, so the length of a list costs storage, not paint.
  // 100,000 since the same day (owner: "Can we try 100k records?"), with the dry run and the restore point.
  const BUCKET_CAP = 100000;
  const LINK_CAP   = 2000;
  // What actually SHIPS is onlyInTarget capped at 5000, and orphans are
  // appended last — so that slice eats orphan rows first. Count the survivors,
  // not the intent, or the UI would name rows it never received.
  const onlyInTargetOut = onlyInTarget.slice(0, BUCKET_CAP);
  const orphanShown = onlyInTargetOut.reduce((n, r) => n + (r && r.orphan ? 1 : 0), 0);
  const orphanCapped = _orphanTotal != null
    ? _orphanTotal > orphanShown
    : (!_orphanPageDone || _orphanRecs.length > orphanShown);
  // One string for every display site: the probe's own failure outranks the
  // cap (a failed probe means NO orphan row is listed, which is the bigger
  // thing to say), otherwise the cap wording, otherwise nothing.
  const orphanNote = _orphanErr
    ? `⚠ The possible-orphan check couldn't run (${_orphanErr}) — children whose ${tgtParentField} link is empty are NOT listed below.`
    : sftkOrphanCapNote(orphanShown, _orphanTotal, orphanCapped);

  // T6 — PICKLIST READINESS. Before anything is written, check the DISTINCT
  // (multi)picklist values carried by the records this run would push or
  // overwrite against the TARGET org's allowed values. Uses the target
  // describe fetched (and cached) above — no extra queries, no Tooling calls.
  // A failure here NEVER fails the scan; it's reported as "couldn't check".
  let picklistGaps = [], picklistGapsCap = null, picklistGapsError = null;
  try {
    const wantIds = new Set();
    for (const r of missingInTarget) if (r.sourceId) wantIds.add(r.sourceId);
    for (const r of changed)         if (r.sourceId) wantIds.add(r.sourceId);
    // Nothing would be written → nothing to check (and nothing to warn about).
    if (wantIds.size) {
      if (!tgtDescFull?.fields?.length) {
        picklistGapsError = `the ${objType} describe on the target org couldn't be read`;
      } else {
        const plRecs = [];
        for (const r of (srcRes.records || [])) if (r?.Id && wantIds.has(r.Id)) plRecs.push(r);
        // LARGE: the check examines the first 5,000 of them (sftkPicklistGaps, MAX_RECORDS) — those are read whole
        if (_large && plRecs.length) {
          const head = plRecs.slice(0, 5000);
          const whole = await _fullById('src', head.map(r => r.Id));
          if (whole.error) throw new Error(whole.error);
          for (let i = 0; i < head.length; i++) plRecs[i] = whole.map.get(head[i].Id) || head[i];
        }
        const tgtFieldMap = {};
        for (const f of tgtDescFull.fields) tgtFieldMap[f.name] = f;
        const pg = sftkPicklistGaps(plRecs, comparePlan, tgtFieldMap);
        picklistGaps = pg.gaps || [];
        if (pg.fieldsCapped || pg.recordsCapped ||
            picklistGaps.some(g => g.valuesTruncated || g.distinctCapped)) {
          picklistGapsCap = {
            fieldsExamined: pg.fieldsExamined, fieldsTotal: pg.fieldsTotal,
            recordsExamined: pg.recordsExamined, recordsTotal: pg.recordsTotal,
            valueCap: pg.valueCap, reportCap: pg.reportCap
          };
        }
      }
    }
  } catch (e) {
    picklistGaps = []; picklistGapsCap = null;
    picklistGapsError = String(e?.message || e);
  }

  // M3c — AUTO-LEARN: this scan's confirmed 1:1 pairs (identical + changed
  // rows all carry sourceId + targetId; memory-matched pairs are included,
  // which refreshes their recency). NEVER persisted here — ring scans run on
  // clones, so CALLERS merge scan.learnedPairs into the real profile's
  // matchMemory (refreshProfileDiff / window.sftkLearnPairs). Root only, cap
  // 5000 to match the memory-map cap.
  // A pair on an AMBIGUOUS key (two source rows "SFTK CX Duplicate Name", one
  // target) is a guess, not a confirmed match — learning it pinned one twin
  // and turned the other into a confident "insert" on the next scan (live
  // 2026-09-23: the Ring said 7 missing, the Deploy page a minute later 8,
  // and that 8th would have created a duplicate). Ambiguous keys stay
  // flagged (dupKeys) and are never learned; Match Review can pin them by hand.
  let learnedPairs = [];
  if (isRootScan) {
    try {
      const learnable = r => r.sourceId && r.targetId && !_dupKeys.has(r.matchKey);
      for (const r of identical) {
        if (learnable(r)) learnedPairs.push([r.sourceId, r.targetId]);
        if (learnedPairs.length >= 5000) break;
      }
      if (learnedPairs.length < 5000) {
        for (const r of changed) {
          if (learnable(r)) learnedPairs.push([r.sourceId, r.targetId]);
          if (learnedPairs.length >= 5000) break;
        }
      }
    } catch (_) { learnedPairs = []; }
  }

  // ── 📎 FILE COMPARISON (opt-in via the node's Files toggle) ───────────
  // "They should say the file records are missing and suggest to move them"
  // (user 2026-08-11): field-identical records can still differ in ATTACHED
  // FILES, and a green "in sync" that hides that is a lie of omission. With
  // 📎 ON, compare latest-version checksums for every matched pair
  // (identical + changed), capped at 1,000 pairs with the cap disclosed.
  // Query cost only when opted in: 2 chunked queries per side.
  let fileDrift = null;
  if (node?.includeFiles === true && (identical.length + changed.length)) {   // the object being read, the root or a child (2026-12-19: only the root's button counted)
    try {
      const pairsAll = [...identical, ...changed]
        .filter(r => r.sourceId && r.targetId)
        .map(r => ({ sourceId: r.sourceId, targetId: r.targetId }));
      const FILE_PAIR_CAP = 1000;
      const fPairs = pairsAll.slice(0, FILE_PAIR_CAP);
      const filesByRec = async (sess, recIds) => {
        const out = {}; const docIds = new Set(); const docOwner = [];
        for (let i = 0; i < recIds.length; i += 200) {
          const lit = recIds.slice(i, i + 200).map(id => `'${id}'`).join(',');
          const q = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false,
            query: `SELECT ContentDocumentId, LinkedEntityId FROM ContentDocumentLink WHERE LinkedEntityId IN (${lit})` });
          if (q?.error) throw new Error(q.error);
          for (const l of (q.records || [])) { docIds.add(l.ContentDocumentId); docOwner.push([l.LinkedEntityId, l.ContentDocumentId]); }
        }
        const sumByDoc = {}; const ids = [...docIds];
        for (let i = 0; i < ids.length; i += 200) {
          const lit = ids.slice(i, i + 200).map(id => `'${id}'`).join(',');
          const q = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false,
            query: `SELECT ContentDocumentId, Checksum, Title FROM ContentVersion WHERE IsLatest = true AND ContentDocumentId IN (${lit})` });
          if (q?.error) throw new Error(q.error);
          for (const v of (q.records || [])) sumByDoc[v.ContentDocumentId] = { checksum: v.Checksum, title: v.Title || '' };
        }
        for (const [rec, doc] of docOwner) {
          (out[rec] = out[rec] || []).push(sumByDoc[doc] || { checksum: doc, title: '' });
        }
        return out;
      };
      const srcFiles = await filesByRec(srcSess, fPairs.map(fp => fp.sourceId));
      // No source files at all → nothing can be missing; skip the target read.
      const tgtFiles = Object.keys(srcFiles).length
        ? await filesByRec(tgtSess, fPairs.map(fp => fp.targetId)) : {};
      const cmp = sftkFileDriftCompare(fPairs, srcFiles, tgtFiles);
      fileDrift = { records: cmp.records, missingFiles: cmp.missingFiles,
        rows: cmp.rows.slice(0, 200),   // display slice — records/missingFiles are the truth
        // The FULL drifted-id list (max FILE_PAIR_CAP ids) — consumers that
        // classify records (the picker's idsFileMiss) must read THIS, not
        // rows: a record cut by the 200-row display slice would otherwise
        // downgrade to "🟢 in sync" (QA sweep 2026-08-16).
        driftIds: cmp.rows.map(r => r.sourceId),
        pairsChecked: fPairs.length,
        ...(cmp.extraFiles ? { extraFiles: cmp.extraFiles, extraRecords: cmp.extraRecords } : {}),
        ...(pairsAll.length > fPairs.length ? { capped: true, pairsTotal: pairsAll.length } : {}) };
    } catch (e) {
      // A failed file probe must not fail the scan — but it must SAY so,
      // never render as "no file drift".
      fileDrift = { error: e?.message || String(e) };
    }
  }

  // ── L6 — MEASURED BUCKET CAPS ─────────────────────────────────────────
  // Measured against the FULL arrays, one line before they are sliced, so
  // `total` is the number this scan actually counted — never estimated,
  // never a second query. onlyInTarget carries one extra caveat: its orphan
  // tail comes from the R3 one-page probe, so when THAT was capped even the
  // total is a lower bound (totalIsFloor), and the label says so with a "+".
  const _capMissing = sftkBucketCap(missingInTarget, BUCKET_CAP);
  const _capChanged = sftkBucketCap(changed,         BUCKET_CAP);
  const _capIdent   = sftkBucketCap(identical,       BUCKET_CAP);
  const _capOnly    = sftkBucketCap(onlyInTarget,    BUCKET_CAP);
  const _capLink    = sftkBucketCap(linkMismatch,    LINK_CAP);
  if (orphanCapped) _capOnly.totalIsFloor = true;
  // Attached ONLY when a bucket actually reached its cap. A small org's
  // result keeps the exact shape (and byte size) it had before L6, and the
  // `shown >= cap` fallback in sftkScanBucketInfo — which would otherwise
  // false-positive on a bucket that lands on exactly 5,000 — never runs,
  // because ">= cap" is also the condition for attaching this.
  const _anyCapped = [_capMissing, _capChanged, _capIdent, _capOnly].some(c => c.shown >= c.cap)
    || (!!scope && _capLink.shown >= _capLink.cap);
  const _bucketCaps = _anyCapped ? {
    cap:     BUCKET_CAP,
    linkCap: LINK_CAP,
    missingInTarget: _capMissing,
    changed:         _capChanged,
    identical:       _capIdent,
    onlyInTarget:    _capOnly,
    ...(scope ? { linkMismatch: _capLink } : {})
  } : null;
  // One ready-made string for every display site, same contract as
  // orphanNote: rendering it is not optional, and nobody re-words it.
  const _bucketCapNote = _bucketCaps
    ? sftkBucketCapNote({ ...{ missingInTarget, changed, identical, onlyInTarget, linkMismatch },
                          bucketCaps: _bucketCaps }, objType)
    : '';

  let _moreInsert = '';
  if (!scope && missingInTarget.length > BUCKET_CAP) {
    const rest = missingInTarget.slice(BUCKET_CAP, BUCKET_CAP + sftkScanMoreMax());
    // an Id that is not 18 characters cannot be packed: the list stays cut, as it was, and says so
    if (rest.every(r => r && typeof r.sourceId === 'string' && r.sourceId.length === 18)) _moreInsert = rest.map(r => r.sourceId).join('');
  }
  // …and THE CHANGED LIST PAST ITS CAP, the same way: source Id and target Id of each pair, 36 characters a pair
  // (an update needs both). A run updates the ones selected; which fields differ is not carried for them.
  let _moreChanged = '';
  if (!scope && changed.length > BUCKET_CAP) {
    const rest = changed.slice(BUCKET_CAP, BUCKET_CAP + sftkScanMoreMax());
    const ok = v => typeof v === 'string' && v.length === 18;
    if (rest.every(r => r && ok(r.sourceId) && ok(r.targetId))) _moreChanged = rest.map(r => r.sourceId + r.targetId).join('');
  }
  // …and THE PARENTS PAST THE SYNCED AND THE TARGET-ONLY LISTS, for the child scans only: a child scan is scoped to
  // its parents on both sides, and a parent in step has children like any other (live 2026-12-15: 120,000 parents,
  // the children of the 20,000 past the list were in no list). Nothing on the page selects these.
  let _moreSame = '', _moreExtra = '';
  if (!scope && typeof sftkScanMoreScopeMax === 'function') {
    const ok = v => typeof v === 'string' && v.length === 18, max = sftkScanMoreScopeMax();
    if (identical.length > BUCKET_CAP && identical.length - BUCKET_CAP <= max) {
      const rest = identical.slice(BUCKET_CAP);
      if (rest.every(r => r && ok(r.sourceId) && ok(r.targetId))) _moreSame = rest.map(r => r.sourceId + r.targetId).join('');
    }
    if (onlyInTarget.length > BUCKET_CAP && onlyInTarget.length - BUCKET_CAP <= max) {
      const rest = onlyInTarget.slice(BUCKET_CAP);
      if (rest.every(r => r && ok(r.targetId))) _moreExtra = rest.map(r => r.targetId).join('');
    }
  }
  return {
    runAt:         new Date().toISOString(),
    status:        'success',
    objectType:    objType,
    // Stamp the org pair into the scan result so the picker can detect
    // when the user has changed orgs since the scan ran. If the profile's
    // current sourceOrg/targetOrg don't match these, the scan is stale.
    sourceOrg:     profile.sourceOrg,
    targetOrg:     profile.targetOrg,
    matchField:    srcMatchField,
    matchFieldTgt: tgtMatchField,
    // M3a — the EXACT resolved key config this scan used. Writers (relink,
    // group-B bridge) read THIS, never re-derive from the node, so scan and
    // writers can't diverge even if the profile is edited between scan+run.
    matching: {
      strategy:  srcMatching.strategy,
      fields:    [...srcMatching.fields],
      tgtFields: [...tgtMatching.fields],
      normalize: { ...(srcMatching.normalize || {}) },
      ...(srcMatching.tiered ? { tiered: true } : {}),
      ...(srcMatching.requireAll ? { requireAll: true } : {})
    },
    // M3a — rows excluded because every key component was blank.
    ...((_blankSrc + _blankTgt) ? { blankKeys: { rows: _blankSrc + _blankTgt, src: _blankSrc, tgt: _blankTgt } } : {}),
    // W4 — what this scan actually compared: the engine copy set (expanded)
    // or a legacy explicit list. Consumers can say "compared N fields".
    ...(compareExpanded ? { compareExpanded: true } : {}),
    // Per-side fetch counts + the WHERE that scoped them — the record-A
    // triage (2026-08-09): a record in NO bucket almost always means a
    // filter excluded it BEFORE matching, and without these numbers that
    // failure mode is indistinguishable from a matching bug.
    fetched: { src: (srcRes.records || []).length, tgt: (tgtRes.records || []).length,
      // The server's own totals, when the fetch path carried them — the
      // header renders "read N of N", which is the PROOF of completeness,
      // not just a count of what happened to arrive.
      srcTotal: srcRes.serverTotal ?? null, tgtTotal: tgtRes.serverTotal ?? null },
    ...(where ? { where } : {}),
    // an object above what one whole read holds: keys first, matched records compared in windows (see LARGE_AT)
    ...(_largeInfo ? { largeScan: _largeInfo } : {}),
    // Missing↔extra pairs whose keys differ only by whitespace/case — the
    // per-row detail rides on the rows themselves (row.nearMiss).
    ...(nearMissCount ? { nearMisses: nearMissCount } : {}),
    // M3c — how many pairs matched from persistent memory (Id-based), this
    // scan's learnable 1:1 pairs, and any degraded-path warnings. All three
    // are absent when memory is empty/unused (legacy shape unchanged).
    ...(memoryMatched ? { memoryMatched } : {}),
    ...(stampMatched ? { stampMatched } : {}),
    ...(_stampF ? { stampField: _stampF } : {}),
    ...(learnedPairs.length ? { learnedPairs } : {}),
    // 🎭 a disguised match key matters only where records are left over on BOTH sides: a record this deployment
    // wrote is recognised from its own record of the run (match memory, every object since 2026-11-26) or from the
    // 🪪 stamp; one it does not remember and that carries no stamp — written before that date, on another PC, after
    // a cleared memory — cannot be told from a new one. (Evaluated before the line below.)
    ...((typeof sftkScanPiiBlindKeysMatter === 'function' && sftkScanPiiBlindKeysMatter(_piiBlind, missingInTarget.length, onlyInTarget.length)) ? (memWarnings.push(sftkScanPiiBlindLine(objType, { keys: _piiBlind.keys, filter: [] })), {}) : {}),
    // the filter: said only when records ARE listed under Insert, and as what may be (QA 2026-11-21: a filter like
    // "Email != null" finds a disguised record as well as a real one, and the line claimed a duplicate as fact)
    ...((typeof sftkScanPiiBlindLine === 'function' && _piiBlind.filter.length && missingInTarget.length) ? (memWarnings.push(sftkScanPiiBlindLine(objType, { keys: [], filter: _piiBlind.filter })), {}) : {}),
    ...(memWarnings.length ? { warnings: memWarnings.slice(0, 10) } : {}),
    // 📎 file comparison result (only when the node's Files toggle is ON):
    // records whose source files are absent from the paired target record.
    ...(fileDrift ? { fileDrift } : {}),
    // Duplicate-key info for ROOT scans — info-only (the rows stayed matched,
    // arbitrarily); child scans exclude instead and report keyCollisions below.
    // Root scans keep the copies matched (arbitrarily); child scans EXCLUDE
    // them — either way the user must be told who they are (live run
    // 2026-09-22: two same-name Contacts were in no bucket and nothing said so).
    ...(_keyCollisions ? { dupKeys: _keyCollisions } : {}),
    compareFields: srcCompare,
    compareFieldsTgt: tgtCompare,
    sourceCount:   srcByKey.size + memoryMatched + stampMatched + _twinsNew.length + forcedNew.length + ambiguous.length,
    targetCount:   tgtByKey.size + memoryMatched + stampMatched + _twinsExtra.length + new Set(ambiguous.flatMap(r => r.candidates)).size,
    // Phase 5 — ⚠ Ambiguous: one row per source copy of a key both orgs hold
    // more than once, with the target records it could be (candidates) and
    // its source twins. In no other bucket; never deployed until resolved.
    ambiguous:     ambiguous.slice(0, BUCKET_CAP),
    // the telling values of each candidate target record, and the fields that
    // would settle the most copies — what the ⚠ tab shows (campaign 4)
    ...(Object.keys(ambiguousCand).length ? { ambiguousCand } : {}),
    ...(ambiguousAdvice.length ? { ambiguousAdvice } : {}),
    // Caps to keep chrome.storage payload reasonable on big orgs. The
    // picker only needs source IDs to badge rows, and "extras in target"
    // is just informational for now.
    missingInTarget: missingInTarget.slice(0, BUCKET_CAP),
    // 2026-12-15 — THE INSERT LIST PAST ITS CAP (a root scan): the source Ids of the records after the listed ones,
    // packed (18 characters an Id, no separator: 20,000 more records are 360 KB, where a row each would be 1.4 MB
    // and every profile's scan is stored under one key). A run writes them like the listed ones; the page says how
    // many there are and selects them as a whole (studio-deploy.js). Child scans keep their cap: a child row
    // carries its parent, and the parents come from the lists of the scan above.
    ...(_moreInsert ? { moreInsert: _moreInsert } : {}),
    ...(_moreChanged ? { moreChanged: _moreChanged } : {}),
    ...(_moreSame ? { moreSame: _moreSame } : {}),
    ...(_moreExtra ? { moreExtra: _moreExtra } : {}),
    onlyInTarget:    onlyInTargetOut,
    changed:         changed.slice(0, BUCKET_CAP),
    identical:       identical.slice(0, BUCKET_CAP),
    // L6 — `truncated` (v1 key, unchanged meaning) said only THAT something
    // was cut, had no consumer anywhere in the extension, and carried no
    // number. bucketCaps is the per-bucket truth — { shown, total, capped }
    // measured off the full arrays — and bucketCapNote is the wording every
    // display site renders. Both are absent unless a bucket really hit its
    // cap, so a small org's stored scan is byte-for-byte what it was.
    truncated: (
      missingInTarget.length > BUCKET_CAP ||
      onlyInTarget.length    > BUCKET_CAP ||
      changed.length         > BUCKET_CAP ||
      identical.length       > BUCKET_CAP
    ),
    ...(_bucketCaps ? { bucketCaps: _bucketCaps } : {}),
    // A list of 5,000 or more that is COMPLETE carries the cap it was measured against: a reader with no bucketCaps
    // falls back to "as long as the cap = may be cut", and its default is the 5,000 of the scans stored before
    // 2026-11-30. Absent on a small org, whose result keeps its shape.
    ...((!_bucketCaps && [_capMissing, _capChanged, _capIdent, _capOnly].some(c => c.total >= 5000)) ? { listCap: BUCKET_CAP } : {}),
    ...(_bucketCapNote ? { bucketCapNote: _bucketCapNote } : {}),
    // Set when the dot-path (lookup-by-name) compare 400'd and the scan fell
    // back to the plain plan — lookups are excluded from drift in this result.
    ...(lookupCompareDegraded ? { lookupCompareDegraded: true } : {}),
    // Person Account contacts left out on each side (Contact scans only).
    ...(_paContacts ? { personContacts: _paContacts } : {}),
    // T7 — field differences dropped as phantom State/Country normalization
    // (same code on both sides). Rows whose ONLY differences were phantom are
    // in `identical`, not `changed`.
    ...(phantomFields ? { phantomFields } : {}),
    // T6 — (multi)picklist values these records carry that the TARGET org's
    // picklist doesn't have. Absent when there are none. picklistGapsCap says
    // what the check did NOT look at; picklistGapsError says it couldn't run.
    ...(picklistGaps.length ? { picklistGaps } : {}),
    ...(picklistGapsCap ? { picklistGapsCap } : {}),
    ...(picklistGapsError ? { picklistGapsError } : {}),
    // Child-scan extras (absent on root scans).
    ...(scope ? {
      scoped:        true,
      parentField:   scope.parentField,
      linkTrackable,
      linkMismatch:  linkMismatch.slice(0, LINK_CAP),
      // R2 — master-detail flags for the parent link field (source describe).
      linkMasterDetail,
      linkUpdateable,
      // R3 — how many NULL-link "possible orphan" rows this result CARRIES
      // (orphanCount, kept under its v1 name), whether that is all of them
      // (orphanCapped + the measured orphanTotal when Salesforce reported
      // one), and the ready-made wording every display site must use so none
      // of them can quietly present a floor as a total.
      ...(orphanShown ? { orphanCount: orphanShown } : {}),
      ...(orphanCapped ? { orphanCapped: true, orphanCap: ORPHAN_ROW_CAP } : {}),
      ...(_orphanTotal != null ? { orphanTotal: _orphanTotal } : {}),
      ...((orphanShown || orphanCapped) ? { orphanLabel: sftkOrphanLabel(orphanShown, _orphanTotal, orphanCapped) } : {}),
      ...(orphanNote ? { orphanNote } : {}),
      // R1 — rows excluded because their match key is duplicated on a side.
      ...(_keyCollisions ? { keyCollisions: _keyCollisions } : {})
    } : {})
  };
}

// Scan ONE child node of the profile's tree, scoped to the parents the root
// scan found (all of them — classification is independent of what the user
// later selects). Stores the result at profile.lastScan.children[pathKey],
// stamped with the root scan's runAt so staleness is detectable (root rescan
// → child scans need re-running).
async function scanReconcileChild(profile, pathKey) {
  // Per-target overrides — same shadow as runDiffScan (child nodes read
  // their fieldMappings for link scoping + compare planning).
  if (typeof treeForTarget === 'function' && profile?.tree) {
    const merged = treeForTarget(profile.tree, profile.targetOrg);
    if (merged !== profile.tree) profile = { ...profile, tree: merged };
  }
  const node = getNodeByPath(profile.tree, pathKey);
  if (!node)        return { error: 'child node not found in the profile tree' };
  if (!node.field)  return { error: 'child node has no parent link field' };
  const root = profile.lastScan;
  if (!root || root.status !== 'success') return { error: 'run the root scan first (🔄 Refresh state)' };

  // R5 — depth-aware scoping. Direct children ('0') scope by the ROOT scan's
  // ids (v1, unchanged). Grandchildren ('0.1') scope by their PARENT child
  // scan's ids — which therefore must exist and be fresh. Deeper nesting is
  // out of scope for v2.
  const segs = String(pathKey).split('.');
  if (segs.length > 2) {
    return { error: 'reconcile scans go two levels deep (children + grandchildren) in v2 — deeper nodes aren\'t supported yet' };
  }
  let scanBasis = root;   // whose buckets provide the parent ids
  if (segs.length === 2) {
    const parentKey = segs.slice(0, -1).join('.');
    const ps = root.children?.[parentKey];
    if (!ps || ps.status !== 'success' || ps.rootRunAt !== root.runAt) {
      const pNode = getNodeByPath(profile.tree, parentKey);
      const pObj  = pNode?.objectType || pNode?.childSObject || 'parent';
      return { error: `scan the parent first — this scan is scoped to the ${pObj} child scan's results (🔎 Scan on the ${pObj} section above)` };
    }
    scanBasis = ps;
  }

  // 2026-12-15: the parents a root scan carries past its lists are in scope too (sftkScanMoreParents) — without
  // them the children of every parent after the 100,000th of a list were in no list of the child scan.
  const _moreP = (typeof sftkScanMoreParents === 'function') ? sftkScanMoreParents(scanBasis) : { src: [], tgt: [] };
  const srcParentIds = [...new Set([
    ..._moreP.src,
    ...(scanBasis.missingInTarget || []).map(r => r.sourceId),
    ...(scanBasis.changed         || []).map(r => r.sourceId),
    ...(scanBasis.identical       || []).map(r => r.sourceId),
    ...(scanBasis.linkMismatch    || []).map(r => r.sourceId)   // 2026-12-07: a parent whose only difference is ITS parent is a pair too; its children were in no list
  ].filter(Boolean))];
  const tgtParentIds = [...new Set([
    ..._moreP.tgt,
    ...(scanBasis.changed      || []).map(r => r.targetId),
    ...(scanBasis.identical    || []).map(r => r.targetId),
    ...(scanBasis.linkMismatch || []).map(r => r.targetId),
    ...(scanBasis.onlyInTarget || []).map(r => r.targetId)
  ].filter(Boolean))];

  // M3a — hand the child scan the PARENT's key config so parent-link keys
  // (parentKey / linkMismatch) are built the same way the parent scan built
  // its own keys. Prefer the parent scan's STORED config (already validated
  // against both orgs' describes); fall back to resolving the parent node.
  let parentMatching = scanBasis.matching || null;
  if (!parentMatching) {
    try {
      const pNode = segs.length === 2
        ? getNodeByPath(profile.tree, segs.slice(0, -1).join('.'))
        : profile.tree;
      const pm = sftkMatchingFromNode(pNode);
      parentMatching = {
        strategy: pm.strategy, fields: pm.fields,
        tgtFields: sftkMatchingTgtFields(pNode, pm),
        normalize: pm.normalize, ...(pm.requireAll ? { requireAll: true } : {})
      };
    } catch (_) { parentMatching = null; }
  }

  const res = await runDiffScan(profile, node, {
    parentField: node.field, srcParentIds, tgtParentIds, parentMatching
  });
  if (res?.error) return res;
  res.rootRunAt = root.runAt;   // staleness stamp — must match the root scan
  // L6 — the id lists above come from the BASIS scan's buckets, which ship
  // capped. If the basis was truncated, the parents past its cap were never
  // in scope, so this child scan's own buckets are a floor and nothing in
  // its own numbers reveals that. Record it (and the ready-made wording) so
  // the section can't present a scoped-away count as a total. Absent when
  // the basis was complete — a small org's child scan is unchanged.
  try {
    const _pScope = sftkParentScopeCap(scanBasis);
    if (_pScope) {
      const _pNode = segs.length === 2
        ? getNodeByPath(profile.tree, segs.slice(0, -1).join('.'))
        : profile.tree;
      const _pObj = _pNode?.objectType || _pNode?.childSObject || 'parent';
      res.parentScopeCapped = _pScope;
      res.parentScopeNote    = sftkParentScopeNote(_pScope, _pObj,
        node.objectType || node.childSObject || 'child');
    }
  } catch (_) { /* degrade — the child scan itself is unaffected */ }
  if (!profile.lastScan.children) profile.lastScan.children = {};
  profile.lastScan.children[pathKey] = res;
  if (!profile.ephemeral) await storageSaveProfiles();
  return res;
}

// PURE. The sync-map verdict of one finished scan. 2026-11-15: ambiguous is part of it — this deposit
// left it out, and the map is newest-wins, so a run's own rescan erased the count another caller had
// recorded and the parent read "in sync" again while lookups to it were still refused.
function sftkScanSyncVerdict(res) {
  const n = k => ((res && res[k]) || []).length;
  return { missing: n('missingInTarget'), changed: n('changed'), extra: n('onlyInTarget'), ambiguous: n('ambiguous'), at: res && res.runAt };
}

// PURE. The sentence a failed read leaves on the Deploy page: the toast's words without its "Diff scan:" label, and
// the org that refused named in front when Salesforce's answer said which side it was.
function sftkScanFailWords(raw, toastMsg, srcLabel, tgtLabel) {
  const r = String(raw || ''), words = String(toastMsg || r).replace(/^Diff scan:\s*/, '');
  if (/SESSION_EXPIRED|INVALID_SESSION_ID/i.test(r)) return words;   // that sentence names its org already
  const side = /^source/i.test(r) ? srcLabel : /^target/i.test(r) ? tgtLabel : '';
  return side ? `${side} — ${words}` : words;
}
// Per deployment, for this window: why its last read did not finish (null = it finished).
function sftkScanFailRemember(profileId, words) {
  const m = window._sftkScanFailed || (window._sftkScanFailed = {});
  if (words) m[profileId] = { words: String(words), at: Date.now() }; else delete m[profileId];
}
// Run the diff scan for the given profileId, write the result back to the
// profile, persist, refresh whatever UI is open. Returns the result object
// so the caller can show a toast / error / counts inline.
async function refreshProfileDiff(profileId) {
  // Ephemeral profiles (from Org Compare → Transfer) aren't in _profiles —
  // fall back to the in-memory _reconcileProfile so the refresh button inside
  // Transfer still works on them. ephemeral profiles skip the storage save.
  let profile = _profiles.find(p => p.id === profileId);
  if (!profile && _reconcileProfile && _reconcileProfile.id === profileId) {
    profile = _reconcileProfile;
  }
  if (!profile) return null;
  const res = await runDiffScan(profile);
  if (res?.error) {
    // an expired session is said in words, naming the org to sign in to again (pre-ship QA 2026-10-31:
    // the toast read "source query failed: SESSION_EXPIRED"); other known codes go through the friendly text
    const raw = String(res.error);
    let msg = `Diff scan: ${raw}`;
    if (/SESSION_EXPIRED|INVALID_SESSION_ID/i.test(raw)) {
      const org = /^source/i.test(raw) ? profile.sourceOrg : /^target/i.test(raw) ? profile.targetOrg : '';
      msg = `Your session in ${org ? orgLabel(org) : 'one of the orgs'} has expired — open it in its Chrome tab and sign in again, then 🔄 Refresh state.`;
    } else if (typeof sftkFriendlyError === 'function') {
      const fe = sftkFriendlyError(raw);
      if (fe && fe.type && fe.type !== 'generic' && fe.message) msg = `Diff scan: ${fe.message}${fe.hint ? ` — ${fe.hint}` : ''}`;
    }
    showToast(msg, 'error', 9000);
    // the toast goes after nine seconds and the Deploy page then read "Nothing has been read yet", as if no read had
    // been tried (limit-sim.mjs, 2026-11-21): the reason stays on the page until a read succeeds
    sftkScanFailRemember(profile.id, sftkScanFailWords(raw, msg, orgLabel(profile.sourceOrg), orgLabel(profile.targetOrg)));
    if (typeof _depPaintReadFail === 'function') _depPaintReadFail(profile);
    return res;
  }
  sftkScanFailRemember(profile.id, null);
  // M3c — AUTO-LEARN: merge this scan's confirmed 1:1 pairs into the real
  // profile's match memory (skipped for ephemeral profiles — e.g. ring
  // reconcile clones, whose sourceOrg may be overridden). The raw pair list
  // is then stripped from the stored scan: it lives in matchMemory, not in
  // lastScan (keeps chrome.storage payloads lean).
  try {
    // Match memory is PER TARGET and SOURCE-SPECIFIC. Ephemeral pair clones
    // (⚖ ring cells, the Transfer target chooser) carry _ringOf — their
    // confirmed pairs belong to the REAL profile's memory for that target,
    // but ONLY when the clone scanned from the profile's own source org
    // (a ring clone from a different golden org must not seed it).
    const memProfileId = (() => {
      if (!profile.ephemeral) return profile.id;
      const realId = profile._ringOf?.profileId;
      if (!realId) return null;
      const realP = _profiles.find(x => x.id === realId);
      return (realP && _orgKey(realP.sourceOrg || '') === _orgKey(profile.sourceOrg || '')) ? realId : null;
    })();
    if (memProfileId && Array.isArray(res.learnedPairs) && res.learnedPairs.length) {
      await window.sftkLearnPairs?.(memProfileId, profile.targetOrg, res.learnedPairs);
    }
  } catch (e) {
    window.SFToolkitDebug?.log('scan', 'warn', 'match-memory auto-learn failed', e?.message || String(e));
  }
  delete res.learnedPairs;
  profile.lastScan  = res;
  profile.updatedAt = new Date().toISOString();
  if (!profile.ephemeral) await storageSaveProfiles();

  // Staleness law — this is the ONE chokepoint every native scan flows
  // through (reconcile refresh, POST-RUN auto-rescan, profile-card refresh).
  // Feed every sync surface from it: parent-sync verdicts (Builder chips,
  // advisor checklist) and the ring tile. User 2026-08-11: ran a transfer,
  // returned to the Builder, "the app didn't know we are synced" — the run's
  // own rescan HAD the fresh verdict and nothing consumed it. Ephemeral
  // scans deposit the verdict too (the pair they measured is real knowledge;
  // sftkParentSyncPut is newest-wins so double deposits are harmless);
  // the ring tile keeps its own non-ephemeral path.
  try {
    if (res.status === 'success' && res.objectType && typeof sftkParentSyncPut === 'function') {
      sftkParentSyncPut(profile.sourceOrg, profile.targetOrg, res.objectType, sftkScanSyncVerdict(res));
    }
    if (!profile.ephemeral && typeof sftkRingTileFromScan === 'function') {
      sftkRingTileFromScan(profile);
    } else if (profile.ephemeral && profile._ringOf && res.status === 'success'
               && typeof _ringScanKey === 'function') {
      // Ephemeral pair clones (⚖ cells, target chooser, the 📎 move's own
      // rescan) must update the REAL profile's ring tile in real time —
      // "after i ran the file transfer, the ring sync status wasn't updated
      // directly" (user 2026-08-11). Freshest-wins, same as everywhere.
      const realP = _profiles.find(x => x.id === profile._ringOf.profileId);
      if (realP && typeof _ring !== 'undefined' && _ring?.sourceUrl
          && _orgKey(_ring.sourceUrl) === _orgKey(profile.sourceOrg || '')) {
        realP.ringScans = realP.ringScans || {};
        const rk = _ringScanKey(profile.targetOrg, profile.sourceOrg);
        const prev = realP.ringScans[rk];
        if (!(prev?.runAt && res.runAt && new Date(prev.runAt).getTime() > new Date(res.runAt).getTime())) {
          realP.ringScans[rk] = {
            runAt: res.runAt, status: 'success',
            missing: (res.missingInTarget || []).length,
            changed: (res.changed || []).length,
            extra:   (res.onlyInTarget || []).length,
            ...(res.fileDrift && !res.fileDrift.error && res.fileDrift.records ? { fileMiss: res.fileDrift.records } : {}),
            ...(res.fileDrift?.error ? { fileErr: true } : {}),
          };
          storageSaveProfiles().catch(() => {});
        }
      }
    }
  } catch (_) { /* advisory surfaces only */ }

  // Keep the in-memory transfer profile aligned, mirroring commitEditingProfile.
  if (_transferProfile && _transferProfile.id === profile.id) _transferProfile = profile;

  // L6 — the toast is a display site too. On a complete scan these labels are
  // the plain numbers it always showed; on a capped one they read
  // "5,000 of 47,213" instead of quietly reporting the floor as the answer.
  const _lbl = k => {
    const i = sftkScanBucketInfo(res, k);
    return sftkBucketCountLabel(i.shown, i.total, i.capped, i.totalIsFloor);
  };
  showToast(
    `Diff refreshed — ${_lbl('missingInTarget')} missing, ${_lbl('changed')} drift, ${_lbl('identical')} in sync${res.bucketCaps ? ' · list truncated, see the ⚠ note on the Deploy page' : ''}`,
    'success', res.bucketCaps ? 7000 : 4000);
  // Re-render whichever view is open. Transfer included (user 2026-08-11:
  // "after an upsert operation, we need to show them… auto reload there") —
  // a post-run rescan that lands while Transfer is open repaints it, so
  // freshly-synced records appear in the 🟢 Synced tab without a click.
  if (_currentView === 'profiles') renderProfiles();
  else if ((_currentView === 'reconcile' || _currentView === 'deploy') && typeof renderReconcile === 'function'
           && _reconcileProfile && _reconcileProfile.id === profile.id) {
    renderReconcile();
  } else if (_currentView === 'ring' && typeof _ringRenderMatrix === 'function') {
    _ringRenderMatrix();   // a scan landing while the ring is open repaints its cells
  }
  return res;
}
window.refreshProfileDiff = refreshProfileDiff;

// M3c — merge learned [srcId, tgtId] pairs into the REAL profile's persistent
// match memory and save. THE single write path for match memory: called by
// refreshProfileDiff (auto-learn), the ring scans in studio-ring.js (which run
// on clones), the transfer/fan-out learn hooks, and Match Review's manual
// [Pair ⇒]. Memory is keyed per TARGET org identity:
//   profile.matchMemory = { [orgKey(tgtUrl)]: { [srcId]: tgtId } }   (cap sftkPairMemoryMax())
// No-ops safely for unknown/ephemeral profile ids, empty pair lists, or an
// unresolvable org key. Never throws.
// The pairs a deployment keeps for one target org. 500,000 since 2026-12-17 (it was 200,000): a run in parts hands
// over up to 250,000 pairs an object, and a parent with its children is two objects. The newest pairs are kept.
function sftkPairMemoryMax() {
  return 500000;
}
window.sftkLearnPairs = async function (profileId, tgtUrl, learnedPairs) {
  try {
    if (!Array.isArray(learnedPairs) || !learnedPairs.length) return;
    const p = _profiles.find(x => x.id === profileId);
    if (!p || p.ephemeral) return;
    const key = _orgKey(tgtUrl || '');
    if (!key) return;
    if (!p.matchMemory || typeof p.matchMemory !== 'object') p.matchMemory = {};
    p.matchMemory[key] = sftkMemoryMerge(p.matchMemory[key], learnedPairs, sftkPairMemoryMax());   // every object's pairs since 2026-11-26 (5,000 while it was the root's alone; 20,000 until a list held 50,000, 2026-11-30)
    await storageSaveProfiles();
  } catch (e) {
    window.SFToolkitDebug?.log('scan', 'warn', 'match-memory merge failed', e?.message || String(e));
  }
};

// Every pair an engine answer carries (all objects) → the deployment's memory; the pairs leave the summary either
// way. learn=false only strips them (a pull writes INTO the source: its pairs point the other way).
window.sftkLearnFromSummary = async function (profile, summary, srcOrgUrl, tgtOrgUrl, learn) {
  let pairs = [];
  try { pairs = sftkTakeIdPairs(summary); } catch (_) { pairs = []; }
  try {
    if (learn === false || !pairs.length || !profile || profile.ephemeral || !profile.id) return 0;
    if (_orgKey(srcOrgUrl || '') !== _orgKey(profile.sourceOrg || '')) return 0;   // a run-time source override never enters the memory
    await window.sftkLearnPairs(profile.id, tgtOrgUrl, pairs);
    return pairs.length;
  } catch (_) { return 0; }
};

// A decision taken back (⚠ Needs a decision → "Not decided" on a record whose
// answer was already remembered). Same guards as sftkLearnPairs; never throws.
window.sftkForgetPairs = async function (profileId, tgtUrl, srcIds) {
  try {
    if (!Array.isArray(srcIds) || !srcIds.length) return;
    const p = _profiles.find(x => x.id === profileId);
    if (!p || p.ephemeral) return;
    const key = _orgKey(tgtUrl || '');
    if (!key || !p.matchMemory || typeof p.matchMemory !== 'object' || !p.matchMemory[key]) return;
    p.matchMemory[key] = sftkMemoryForget(p.matchMemory[key], srcIds);
    await storageSaveProfiles();
  } catch (e) {
    window.SFToolkitDebug?.log('scan', 'warn', 'match-memory forget failed', e?.message || String(e));
  }
};

// "Refresh state" — now just the diff scan (drives Pick Records badges +
// profile card chips + Transfer columns). The snapshot capture that this
// used to bundle was removed along with the Org Map drift overlay (its only
// consumer). Kept as a thin alias so the profile-card button and the
// post-transfer auto-refresh keep working without changes.
window.refreshProfileState = async function(profileId) {
  return refreshProfileDiff(profileId);
};

// Open the Run Transfer page pre-filtered to ONLY the failed source IDs
// from a previous run. Walks the run's summary, builds per-node recordIds
// overrides via _transferNodeFilters, sets _transferProfile, then renders
// the transfer view. The user just clicks ▶ Run to retry.
// ▶ Continue a paused / interrupted run: the records that were ticked are offered
// again; the Deploy page's scan keeps only the ones still missing (what the run
// wrote is in the target now and drops out by itself).
window.continueRun = function(runId) {
  // a card loaded from the archive has the same buttons (hunt 2026-12-19: they answered "Run not found")
  const run = _history.find(h => h.id === runId) || (typeof _archShown !== 'undefined' && _archShown || []).find(h => h && h.id === runId);
  if (!run) return showToast('Run not found', 'error', 3000);
  const profile = _profiles.find(p => p.id === run.profileId);
  if (!profile) return showToast('Deployment no longer exists — cannot continue', 'error', 4000);
  const byPath = {};
  for (const [k, ids] of Object.entries(run.selected || {})) if (Array.isArray(ids) && ids.length) byPath[k] = ids;
  if (!Object.keys(byPath).length) return showToast('This run kept no record of what was ticked — open the deployment and tick again', 'info', 5000);
  if (typeof window.sftkDeployRetry === 'function') { window.sftkDeployRetry(profile.id, byPath, run.tgtOrgUrl || run.targetOrg || undefined, 'continue'); return; }
  window.openReconcile?.(profile.id);
};

// PURE. The failed records whose object is no longer in the deployment cannot be ticked: the sentence that names
// them and says what to do. failedByObj = { Object: [ids] }, mappedTypes = the Set of objects the walk found.
function sftkRetryUnmappedLine(failedByObj, mappedTypes) {
  const objs = Object.keys(failedByObj || {}).filter(o => !(mappedTypes && mappedTypes.has(o)));
  if (!objs.length) return '';
  const n = objs.reduce((s, o) => s + (failedByObj[o] || []).length, 0);
  const one = objs.length === 1, anyMapped = mappedTypes && mappedTypes.size > 0;
  const recs = n === 1 ? 'its one failed record' : `${one ? 'its' : 'their'} ${n.toLocaleString('en-US')} failed records`;
  return `${objs.join(', ')} ${one ? 'is' : 'are'} no longer in this deployment, so ${recs} ${anyMapped ? (n === 1 ? 'is' : 'are') + ' not ticked here' : 'cannot be ticked'}. Add ${one ? 'it' : 'them'} back in ✏ Profile, then press ↻ Retry failed again.`;
}
window.retryFailedRun = function(runId) {
  // a card loaded from the archive has the same buttons (hunt 2026-12-19: they answered "Run not found")
  const run = _history.find(h => h.id === runId) || (typeof _archShown !== 'undefined' && _archShown || []).find(h => h && h.id === runId);
  if (!run) return showToast('Run not found', 'error', 3000);
  const profile = _profiles.find(p => p.id === run.profileId);
  if (!profile) return showToast('Profile no longer exists — cannot retry', 'error', 4000);

  // Build a map of objectType → [failedIds]
  const failedByObj = {};
  for (const [obj, s] of Object.entries(run.summary || {})) {
    const ids = (s.failedSourceIds || []).map(f => typeof f === 'string' ? f : f.id).filter(Boolean);
    if (ids.length) failedByObj[obj] = ids;
  }
  if (!Object.keys(failedByObj).length) {
    return showToast('No failed records recorded for this run — nothing to retry', 'info', 4000);
  }

  // Walk the tree, find each node whose objectType has failures, and seed
  // a transferNodeFilter with the failed IDs for that exact tree path.
  const filters = {}, mappedTypes = new Set();
  function walk(node, path) {
    if (!node) return;
    const t = node.objectType || node.childSObject;
    const pathKey = path.join('.');
    if (t && failedByObj[t]) {
      filters[pathKey] = { recordIds: failedByObj[t] };
      mappedTypes.add(t);
    }
    (node.children || []).forEach((c, i) => walk(c, [...path, i]));
  }
  walk(profile.tree, []);
  // an object removed from the deployment since the run: its failed records have no place to be ticked
  const unmappedLine = sftkRetryUnmappedLine(failedByObj, mappedTypes);
  if (unmappedLine && !mappedTypes.size) return showToast(unmappedLine, 'warning', 12000);
  if (unmappedLine) showToast(unmappedLine, 'warning', 12000);

  // A failed CHILD whose parents were written cannot be retried as a tree
  // run: its ancestors carry no filter, so ▶ Run would insert the WHOLE parent
  // object again (user 2026-09-18: 10 failed Contacts → a plan reading
  // "Account 5,058"). Those go to ⚖ Transfer, which attaches children to the
  // parents that already exist in the target.
  if (typeof sftkDeployViewOn === 'function' && sftkDeployViewOn() && typeof window.sftkDeployRetry === 'function') {
    const byPath = Object.fromEntries(Object.entries(filters).map(([k, f]) => [k, f.recordIds || []]));
    return window.sftkDeployRetry(profile.id, byPath, run.tgtOrgUrl || run.targetOrg || undefined);
  }
  const split = sftkRetrySplit(filters);
  const lost = split.unsafe.reduce((n, k) => n + (filters[k].recordIds || []).length, 0);
  if (split.unsafe.length && !split.safe.length) {
    showToast(`↻ These ${lost} failed record(s) are children of records that are already in ${orgLabel(run.tgtOrgUrl || run.targetOrg || profile.targetOrg)} — a tree run would insert their parents again. Opening ⚖ Transfer: rescan, open the child section, and insert them under the existing parents.`, 'warning', 12000);
    window.openReconcile?.(profile.id, run.tgtOrgUrl || run.targetOrg || undefined);
    return;
  }
  for (const k of split.unsafe) delete filters[k];

  // Seed the transfer page state, then navigate.
  _transferProfile      = profile;
  _transferNodeFilters  = filters;
  document.querySelectorAll('.ds-nav-btn').forEach(b => b.classList.remove('active'));
  document.querySelector('[data-view="profiles"]')?.classList.add('active');
  _currentView = 'profiles';
  renderTransfer();
  const queued = Object.values(filters).reduce((n, f) => n + (f.recordIds || []).length, 0);
  showToast(`Retry queued — ${queued} record(s) across ${Object.keys(filters).length} object(s). Click ▶ Run to retry.${lost ? ` ${lost} failed child record(s) whose parents were already written are NOT in this retry — insert them from ⚖ Transfer.` : ''}`, lost ? 'warning' : 'info', lost ? 12000 : 5000);
};

// PURE. Which seeded retry filters are safe for a TREE run? A node is safe
// when it is the root, or when EVERY ancestor is filtered too. Keys are tree
// paths ('' = root, '0', '0.1', …).
function sftkRetrySplit(filters) {
  const keys = Object.keys(filters || {}).sort();   // '' (the root) first — object key order puts '0' before ''
  const safe = [], unsafe = [];
  for (const k of keys) {
    if (k === '') { safe.push(k); continue; }
    const parts = k.split('.');
    const ancestors = [''];
    for (let i = 1; i < parts.length; i++) ancestors.push(parts.slice(0, i).join('.'));
    (ancestors.every(a => a in filters) ? safe : unsafe).push(k);
  }
  return { safe, unsafe };
}

// ════════════════════════════════════════════════════════════════
// DRIFT FIELD COMPARE — used by the Pick Records picker + Transfer view
// ════════════════════════════════════════════════════════════════
// Fetches one record from each org on demand and renders a side-by-side
// field compare. No snapshot cache — queries live.
// ── Lookup-aware drift comparison ────────────────────────────────────────────
// Raw lookup Ids ALWAYS differ across orgs, so comparing them as drift is
// meaningless. Instead resolve each reference field to a human-comparable value
// — the related record's match field (the per-lookup matchField the user set on
// the Field Mapping screen, else "Name"). Returns:
//   { [fieldName]: { relName, matchField } | { skip:true } }
// skip:true fields are EXCLUDED from drift entirely (polymorphic lookups, or a
// reference with no relationshipName) rather than compared by raw Id.
function buildLookupCompareMap(describe, lookupResolutions) {
  const map = {};
  for (const f of (describe?.fields || [])) {
    if (f.type !== 'reference') continue;
    const cfg  = (lookupResolutions || {})[f.name];
    // W7 pattern audit — RecordTypeId resolves by DeveloperName, the same
    // cross-org identity the engine's RT remap writes by. (Its Name is a
    // translatable label; DeveloperName is the API identity.)
    if (f.name === 'RecordTypeId') {
      map[f.name] = { relName: 'RecordType', matchField: cfg?.matchField || 'DeveloperName' };
      continue;
    }
    // OwnerId is polymorphic (User/Group) but BOTH targets carry Name, so
    // the generic poly-skip is too cautious here. Only consulted when the
    // compare plan opts owners in (ownerMapping 'match').
    if (f.name === 'OwnerId') {
      map[f.name] = { relName: 'Owner', matchField: cfg?.matchField || 'Name' };
      continue;
    }
    const poly = f.polymorphicForeignKey || (f.referenceTo || []).length > 1;
    // No relationship to traverse, or polymorphic without an explicit match
    // field (parent name field varies per type) → can't safely resolve a name.
    if (!f.relationshipName || (poly && !cfg?.matchField)) { map[f.name] = { skip: true }; continue; }
    // several fields for a parent outside the deployment (2026-11-21): compared and pushed by all of them together
    const mfs = (Array.isArray(cfg?.matchFields) && cfg.matchFields.filter(Boolean).length > 1) ? cfg.matchFields.filter(Boolean) : null;
    map[f.name] = { relName: f.relationshipName, matchField: cfg?.matchField || 'Name', ...(mfs ? { matchFields: mfs } : {}) };
  }
  return map;
}
// The field(s) a lookup is resolved by, and the words for them ("Name", "LastName + FirstName").
function _lookupMatchFields(info) { return (info && Array.isArray(info.matchFields) && info.matchFields.length > 1) ? info.matchFields : [info.matchField]; }
function _lookupByWords(info) { return _lookupMatchFields(info).join(' + '); }

// Multi-select picklist values compare ORDER-INSENSITIVELY: Salesforce
// stores 'A;B' semicolon-joined in selection order, but the selection
// {A,B} === {B,A}. Sort the parts before comparing. PURE — unit-tested.
function sftkMultiSelNorm(v) {
  if (v == null || v === '') return v;
  return String(v).split(';').map(t => t.trim()).filter(Boolean).sort().join(';');
}

// SOQL dot-path for a reference field's resolved value, e.g. "Account.Name" or
// "SBQQ__PriceRule2__r.Name". Pulls the related record's match field inline so
// no extra per-record query is needed.
function _lookupSelectExpr(fieldName, info) {
  // self-contained (test sandboxes load this function by name)
  const mfs = (info && Array.isArray(info.matchFields) && info.matchFields.length > 1) ? info.matchFields : [info.matchField];
  return mfs.map(mf => `${info.relName}.${mf}`).join(',');
}

// Read the resolved value out of a record returned by a dot-path SELECT — SOQL
// nests the parent ("Account.Name" → rec.Account.Name). Null parent → ''.
function _lookupResolvedVal(rec, info) {
  const parent = rec ? rec[info.relName] : null;
  if (parent == null) return '';
  const mfs = (Array.isArray(info.matchFields) && info.matchFields.length > 1) ? info.matchFields : [info.matchField];   // self-contained, as above
  if (mfs.length === 1) return parent[mfs[0]] ?? '';
  // several fields: shown and compared as "A + B"; all empty is empty
  const parts = mfs.map(mf => (parent[mf] == null ? '' : String(parent[mf])));
  return parts.some(Boolean) ? parts.join(' + ') : '';
}

async function fetchDriftRowDetail(profile, objectType, srcId, tgtId, srcFields, tgtFields) {
  const allSess = _buildAllSessions();
  // Use the profile's org pair directly — the legacy schedule object (the
  // Schedule feature was removed) could carry a DIFFERENT org pair and made
  // this compare silently query the wrong orgs on old profiles.
  const srcUrl  = profile.sourceOrg;
  const tgtUrl  = profile.targetOrg;
  const srcSess = _resolveSession(srcUrl, allSess);
  const tgtSess = _resolveSession(tgtUrl, allSess);
  if (!srcSess?.sid || !tgtSess?.sid) {
    // Name the org(s) that are actually missing — "open both orgs" sent
    // users hunting when only one tab was needed.
    const offline = [
      !srcSess?.sid ? orgLabel(srcUrl || '') : null,
      !tgtSess?.sid ? orgLabel(tgtUrl || '') : null
    ].filter(Boolean).join(' and ');
    return { error: `Open ${offline} in a Chrome tab to fetch live field values for the diff.` };
  }
  // Build a lookup-compare map so reference fields are diffed by the related
  // record's name (not the cross-org Id). Describe against the source org; on
  // any describe failure lookupMap is empty → behaves exactly as before.
  let lookupMap = {};
  try {
    const desc = await describe(objectType, srcSess.orgUrl, srcSess.sid);
    const node = _findTreeNode(profile.tree, objectType);
    lookupMap = buildLookupCompareMap(desc, node?.lookupResolutions);
  } catch (_) { lookupMap = {}; }

  // For ref fields we can resolve, SELECT the dot-path (Account.Name) instead of
  // the raw Id field; for skip refs, drop them from the SELECT entirely.
  function buildSelect(fields) {
    const out = ['Id'];
    for (const f of (fields || [])) {
      if (!f) continue;
      const info = lookupMap[f];
      if (info?.skip) continue;
      out.push(info ? _lookupSelectExpr(f, info) : f);
    }
    return [...new Set(out)].join(',') || 'Id';
  }
  const srcSelectEnh = buildSelect(srcFields);
  const tgtSelectEnh = buildSelect(tgtFields);
  // Plain fallback (current behavior) — used if the dot-path query errors, e.g.
  // a parent object lacks the assumed match field.
  const srcSelectPlain = [...new Set(['Id', ...srcFields])].filter(Boolean).join(',') || 'Id';
  const tgtSelectPlain = [...new Set(['Id', ...tgtFields])].filter(Boolean).join(',') || 'Id';

  async function runPair(srcSel, tgtSel, suppress) {
    return Promise.all([
      sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: srcSess.orgUrl, sid: srcSess.sid,
        _suppressError: !!suppress,
        query: `SELECT ${srcSel} FROM ${objectType} WHERE Id = '${srcId}'` }),
      sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
        _suppressError: !!suppress,
        query: `SELECT ${tgtSel} FROM ${objectType} WHERE Id = '${tgtId}'` })
    ]);
  }

  try {
    // Suppress error styling on the dot-path attempt only when a plain
    // fallback actually exists (i.e. the selects differ).
    const canFallback = srcSelectEnh !== srcSelectPlain || tgtSelectEnh !== tgtSelectPlain;
    let [s, t] = await runPair(srcSelectEnh, tgtSelectEnh, canFallback);
    // Dot-path query failed (bad relationship/match field) → retry plain so the
    // diff still renders, just with raw Ids for the un-resolvable lookups.
    if ((s?.error || t?.error) && canFallback) {
      window.SFToolkitDebug?.log('scan', 'warn',
        `Lookup-by-name fetch not supported for ${objectType} row detail — showing raw values`,
        s?.error || t?.error);
      [s, t] = await runPair(srcSelectPlain, tgtSelectPlain, false);
      lookupMap = {};
    }
    if (s?.error) return { error: `Source query failed: ${s.error}` };
    if (t?.error) return { error: `Target query failed: ${t.error}` };
    // Per-ORG field types (user 2026-07-22: "say which type of field it is
    // exactly… number 0.2 in one org and something else in the target").
    // Describes are cached per org, so this costs nothing after the first row.
    let types = null;
    try {
      const [sd, td] = await Promise.all([
        describe(objectType, srcSess.orgUrl, srcSess.sid),
        describe(objectType, tgtSess.orgUrl, tgtSess.sid),
      ]);
      const idx = d => {
        const m = {};
        for (const f of (d?.fields || [])) m[f.name] = f;
        return m;
      };
      types = { src: idx(sd), tgt: idx(td) };
    } catch (_) { types = null; }   // types are additive — never fail the diff
    return { srcRec: s.records?.[0] || null, tgtRec: t.records?.[0] || null, lookupMap, types };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

// Exact field type for ONE org, from its describe entry: the type plus the
// precision that actually bites — Number(18,2) vs Number(18,0), Text(255) vs
// Text(80), Picklist, Lookup(Account). Pure — unit-testable.
function sftkFieldTypeLabel(f) {
  if (!f || !f.type) return '';
  const t = f.type;
  const num = ['double', 'currency', 'percent'].includes(t);
  const NAMES = { string: 'Text', textarea: 'Long text', boolean: 'Checkbox', double: 'Number',
    int: 'Number', integer: 'Number', currency: 'Currency', percent: 'Percent', date: 'Date',
    datetime: 'Date/Time', time: 'Time', email: 'Email', phone: 'Phone', url: 'URL',
    picklist: 'Picklist', multipicklist: 'Multi-picklist', reference: 'Lookup', id: 'Id',
    encryptedstring: 'Encrypted text', base64: 'File', address: 'Address', location: 'Geolocation' };
  const base = NAMES[t] || t;
  if (num) {
    const prec = f.precision != null ? f.precision : '';
    const scale = f.scale != null ? f.scale : '';
    return (prec !== '' || scale !== '') ? `${base}(${prec},${scale})` : base;
  }
  if (t === 'int' || t === 'integer') return f.digits ? `${base}(${f.digits})` : base;
  if (['string', 'textarea', 'email', 'phone', 'url', 'encryptedstring'].includes(t)) {
    return f.length ? `${base}(${f.length})` : base;
  }
  if (t === 'reference') {
    const to = (f.referenceTo || []).join('/');
    return to ? `${base}(${to})` : base;
  }
  return base;
}

// Side-by-side compareField table — highlights rows whose values differ.
// srcFields[i] pairs with tgtFields[i] (pair-aligned, same as snapshot
// captureOrgSnapshot writes them). `types` = { src: {name:describeField},
// tgt: {…} } → each side shows its EXACT type, and a type difference is
// called out even when the values happen to match.
function renderDriftCompareTable(srcRec, tgtRec, srcFields, tgtFields, lookupMap = {}, types = null, opts = null) {
  if (!srcRec || !tgtRec) {
    return `<div class="ds-drift-compare-err">⚠ Record not found on one or both orgs — may have been deleted since the last scan. Click 🔄 Refresh state to update.</div>`;
  }
  const pairs = [];
  const len = Math.min(srcFields.length, tgtFields.length);
  for (let i = 0; i < len; i++) {
    const sf = srcFields[i], tf = tgtFields[i];
    const info = lookupMap[sf];
    if (info?.skip) {
      // Reference we can't safely compare by name (polymorphic / no name field).
      // Show it, but never count a raw-Id difference as drift.
      pairs.push({ srcField: sf, tgtField: tf, srcVal: '—', tgtVal: '—',
        differs: false, note: 'lookup · not compared' });
      continue;
    }
    if (info) {
      // Compare the related record's match field, NOT the cross-org Id.
      const sv = _lookupResolvedVal(srcRec, info);
      const tv = _lookupResolvedVal(tgtRec, info);
      const sStr = (sv == null || sv === '') ? '∅' : String(sv);
      const tStr = (tv == null || tv === '') ? '∅' : String(tv);
      pairs.push({ srcField: sf, tgtField: tf, srcVal: sStr, tgtVal: tStr,
        differs: sStr !== tStr, note: `lookup · by ${_lookupByWords(info)}` });
      continue;
    }
    const sv = srcRec[sf], tv = tgtRec[tf];
    const sStr = (sv == null || sv === '') ? '∅' : String(sv);
    const tStr = (tv == null || tv === '') ? '∅' : String(tv);
    const rawDiffers = sStr !== tStr;
    // T7 — PHANTOM: State/Country whose CODE is identical on both sides. The
    // target org's State & Country Picklists rewrite the label from the code
    // on every write, so this is not drift and an overwrite can never fix it.
    // (Needs the `${field}Code` sibling in the compare set — without it we
    // don't guess and the difference shows as ordinary drift.)
    const phantom = rawDiffers && sftkPhantomStateCountry(sf, srcRec, tgtRec, tf);
    const differs = rawDiffers && !phantom;
    // Near-invisible differences get named — "Word of mouth" vs "Word of
    // Mouth" looks identical at a glance but is real drift.
    const subtle = differs && sStr.toLowerCase() === tStr.toLowerCase() ? 'case only'
                 : differs && sStr.trim() === tStr.trim() ? 'whitespace only'
                 : null;
    pairs.push({ srcField: sf, tgtField: tf, srcVal: sStr, tgtVal: tStr, differs, subtle,
      phantom, phantomCode: phantom ? String(srcRec[sf + 'Code']) : null });
  }
  // Per-org exact types — attached to every pair, plus a type-mismatch flag
  // (a Number(18,2) source into a Number(18,0) target rounds silently).
  if (types) {
    for (const p of pairs) {
      p.srcType = sftkFieldTypeLabel(types.src?.[p.srcField]);
      p.tgtType = sftkFieldTypeLabel(types.tgt?.[p.tgtField]);
      p.typeDiffers = !!(p.srcType && p.tgtType && p.srcType !== p.tgtType);
    }
  }
  const diffCount    = pairs.filter(p => p.differs).length;
  const phantomCount = pairs.filter(p => p.phantom).length;
  if (!pairs.length) {
    return `<div class="ds-drift-compare-empty">No compareFields configured for this profile — can't show field-by-field diff. Add fields to the Field Mapping on the root node to enable.</div>`;
  }

  // ── v2 (user 2026-08-27: "the field value compare screen UI can be
  // improved. it looks very old. and not intuitive" + "when updating i want
  // to be able to select lookups as well") ───────────────────────────────
  // Differences FIRST — they are what the user opened this for; matching
  // fields fold away under a native <details>, so the answer is one glance
  // with no scrolling past rows that agree. With opts.selectable, every row
  // that CAN be pushed carries a checkbox — lookups included: their value
  // shown and pushed is the related record's key, resolved in the target at
  // push time, never the raw cross-org Id. Rows that cannot be pushed say
  // WHY on the disabled control instead of silently lacking one.
  const canPush = p => p.differs && !p.phantom
    && !(lookupMap[p.srcField] && lookupMap[p.srcField].skip);
  const selectable = !!(opts && opts.selectable);
  const editable = !!(opts && opts.editable);   // 2026-10-27: ✏ per row → the record's values editor on that field
  const differing = pairs.filter(p => p.differs);
  const agreeing  = pairs.filter(p => !p.differs);
  const lkpOf = p => lookupMap[p.srcField] || null;

  const val = (v, side) => v === '∅'
    ? `<span class="ds-dc-empty" title="no value">empty</span>`
    : `<span class="ds-dc-v ds-dc-v-${side}" title="${esc(v)}">${esc(v)}</span>`;

  const tag = (txt, cls, tip) =>
    `<span class="ds-dc-tag${cls ? ' ' + cls : ''}"${tip ? ` title="${esc(tip)}"` : ''}>${txt}</span>`;

  const row = p => {
    const info = lkpOf(p);
    const pushable = selectable && canPush(p);
    const why = !p.differs ? '' : p.phantom
      ? 'Cannot be pushed: the target org rewrites this label from the code on every write.'
      : (info && info.skip) ? 'Cannot be pushed: this lookup cannot be safely resolved across orgs (polymorphic with no match field configured).'
      : '';
    return `
      <div class="ds-dc-row${p.differs ? ' ds-dc-diff' : ''}">
        ${selectable ? (pushable
          ? `<input type="checkbox" class="ds-dc-cb" data-dcp-src="${esc(p.srcField)}" data-dcp-tgt="${esc(p.tgtField)}" data-dcp-lkp="${info ? '1' : ''}" data-dcp-cur="${esc(String(p.tgtVal).slice(0, 120))}" data-dcp-new="${esc(String(p.srcVal).slice(0, 120))}" title="Select to update this field on the target record">`
          : `<span class="ds-dc-cb-slot"${why ? ` title="${esc(why)}"` : ''}>${p.differs ? '–' : ''}</span>`) : ''}
        <div class="ds-dc-field">
          <span class="ds-dc-fname" title="${p.srcField !== p.tgtField ? esc(p.srcField + ' → ' + p.tgtField) : esc(p.srcField)}">${esc(p.srcField)}${p.srcField !== p.tgtField ? ` <span class="ds-dc-rename">→ ${esc(p.tgtField)}</span>` : ''}${editable ? ` <button class="ds-dc-edit" data-dc-edit="${esc(p.srcField)}" title="Type the value this field is written with on ▶ Deploy — instead of the source's">✏</button>` : ''}</span>
          <span class="ds-dc-tags">
            ${info && !info.skip ? tag(`🔗 by ${esc(_lookupByWords(info))}`, 'ds-dc-tag-lkp', `Lookup — compared and pushed by the related record's ${_lookupByWords(info)}, never by the raw Id (Ids differ between orgs).`) : ''}
            ${info && info.skip ? tag('🔗 not compared', 'ds-dc-tag-mute', 'Polymorphic lookup with no match field configured — a raw-Id comparison across orgs would always differ, so it is not counted as drift.') : ''}
            ${p.phantom ? tag('≡ normalized by target', 'ds-dc-tag-phantom', `Both orgs hold the same code (${esc(p.phantomCode || '')}) — the target rewrites this label on every write, so it can never converge and is not drift.`) : ''}
            ${p.subtle ? tag(`≈ ${esc(p.subtle)}`, 'ds-dc-tag-subtle', 'The values differ only subtly — easy to miss by eye.') : ''}
            ${p.typeDiffers ? tag('⚠ type differs', 'ds-dc-tag-warn', `Defined differently in the two orgs (${esc(p.srcType)} vs ${esc(p.tgtType)}) — values can be truncated, rounded or rejected on write.`) : ''}
          </span>
        </div>
        <div class="ds-dc-vals">
          ${val(p.srcVal, 'src')}
          <span class="ds-dc-arrow">${p.differs ? '≠' : '='}</span>
          ${val(p.tgtVal, 'tgt')}
          ${p.srcType || p.tgtType ? `<span class="ds-dc-types">${esc(p.srcType || '?')}${p.typeDiffers ? ` → <b>${esc(p.tgtType || '?')}</b>` : ''}</span>` : ''}
        </div>
      </div>`;
  };

  return `
    <div class="ds-dc">
      <div class="ds-dc-hdr">
        <span class="ds-dc-pill${diffCount ? ' ds-dc-pill-diff' : ' ds-dc-pill-ok'}">${diffCount ? `${diffCount} field${diffCount !== 1 ? 's' : ''} differ` : 'all fields match'}</span>
        <span class="ds-dc-sub">${agreeing.length} match${phantomCount ? ` · ${phantomCount} normalized by the target org` : ''}</span>
        <span class="ds-dc-legend">source → target</span>
      </div>
      ${differing.map(row).join('')}
      ${agreeing.length ? `
        <details class="ds-dc-fold">
          <summary>Show the ${agreeing.length} matching field${agreeing.length !== 1 ? 's' : ''}</summary>
          ${agreeing.map(row).join('')}
        </details>` : ''}
      ${selectable && differing.some(canPush) ? `
        <div class="ds-dc-foot">
          <span class="ds-dc-count">0 selected</span>
          <button class="ds-btn ds-btn-xs ds-dc-all" type="button">✓ All different</button>
          <button class="ds-btn ds-btn-xs ds-btn-primary ds-dc-push" type="button" disabled
            title="Write the selected source values onto THIS target record. Lookups are re-pointed by matching the related record in the target — an ambiguous or missing match is reported, never guessed.">✍ Update selected on target</button>
        </div>` : ''}
    </div>
  `;
}

// ── Per-field push — what the compare screen's checkboxes DO ────────
// Writes ONLY the ticked fields onto ONE target record. Plain fields carry
// the source value. Lookups are the reason this exists (user 2026-08-27):
// the source's related-record KEY is resolved against the target — exactly
// one match wins; zero or several is that field's ERROR, never a guess and
// never a silent null. Production targets get the typed-name confirmation
// every other prod write gets.
async function sftkPushFieldsToTarget(profile, objType, srcId, tgtId, picks) {
  const out = { ok: false, applied: [], errors: [] };
  if (!picks || !picks.length) { out.errors.push('nothing selected — tick at least one field'); return out; }
  const allSess = _buildAllSessions();
  const srcSess = _resolveSession(profile.sourceOrg, allSess);
  const tgtSess = _resolveSession(profile.targetOrg, allSess);
  if (!srcSess?.sid || !tgtSess?.sid) { out.errors.push('both orgs must be open (or stored) to push — open the source and the target in Chrome tabs and try again'); return out; }

  const desc = await describe(objType, srcSess.orgUrl, srcSess.sid);
  const node = _findTreeNode(profile.tree, objType);
  const lkpMap = buildLookupCompareMap(desc, node?.lookupResolutions);
  const byName = {};
  for (const f of (desc?.fields || [])) byName[f.name] = f;

  // PII policy applies to EVERY write path (re-review 2026-09-12: this push
  // wrote raw source values into the very target the policy protects).
  // Same contract as Transfer's overwrite: rules keyed by this object's
  // field names, a policy without a salt is a hard stop, and a lookup whose
  // match field is covered is refused — resolving it would send the raw
  // value into a target-org SOQL.
  const piiRules = {};
  for (const [k, rule] of Object.entries(profile?.piiPolicy || {})) {
    if (!rule) continue;
    const dot = k.indexOf('.');
    if (dot < 0 || k.slice(0, dot).toLowerCase() !== String(objType).toLowerCase()) continue;
    piiRules[k.slice(dot + 1).toLowerCase()] = rule;
  }
  const piiCovered = (obj, field) => Object.keys(profile?.piiPolicy || {}).some(k =>
    profile.piiPolicy[k] && k.toLowerCase() === `${String(obj)}.${String(field)}`.toLowerCase());
  if (Object.keys(piiRules).length && !profile?.piiSalt) {
    out.errors.push('PII policy has no salt — open the deployment in the builder once'); return out;
  }

  // One read covers every pick: plain fields raw, lookups via dot-path.
  const sel = new Set(['Id']);
  for (const p of picks) {
    const info = p.lkp ? lkpMap[p.srcField] : null;
    if (info && !info.skip) for (const mf of _lookupMatchFields(info)) sel.add(`${info.relName}.${mf}`);
    else sel.add(p.srcField);
  }
  const sq = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: srcSess.orgUrl, sid: srcSess.sid,
    query: `SELECT ${[...sel].join(',')} FROM ${objType} WHERE Id = '${srcId}'` });
  if (sq?.error || !sq?.records?.length) { out.errors.push(`source read failed: ${sq?.error || 'record not found'} — press 🔄 Rescan and try again`); return out; }
  const srcRec = sq.records[0];

  const body = {};
  for (const p of picks) {
    const info = p.lkp ? lkpMap[p.srcField] : null;
    if (!info || info.skip) {
      let v = srcRec[p.srcField] === undefined ? null : srcRec[p.srcField];
      // a record marked as not blended is written with the source's real value, as a run writes it
      const rule = (typeof sftkRecPiiPlain === 'function' && sftkRecPiiPlain(profile.piiPlain, _orgKey(profile.targetOrg || '')).has(String(srcId))) ? null : piiRules[String(p.srcField).toLowerCase()];
      if (rule) {
        const m = await sftkPiiMaskValue(v, byName[p.srcField] || {}, profile.piiSalt, rule);
        if (m.action !== 'kept') {
          body[p.tgtField] = m.value;
          out.applied.push(`${p.tgtField} (masked — ${m.action})`);
          continue;
        }
      }
      body[p.tgtField] = v;
      out.applied.push(p.tgtField);
      continue;
    }
    const rel = srcRec[info.relName];
    const mfs = _lookupMatchFields(info), by = _lookupByWords(info);
    const vals = mfs.map(mf => (rel ? rel[mf] : null));
    // no parent in the source is "empty"; a parent that lacks ONE field of a several-field key cannot be found by it
    if (rel && mfs.length > 1 && vals.some(v => v == null || v === '') && vals.some(v => v != null && v !== '')) {
      out.errors.push(`${p.srcField}: the source's ${by} is not complete for this record (one of the fields is empty) — it cannot be found by that key in the target. Fill it on that record in the source, or pick another match field in Lookup Resolution`);
      continue;
    }
    const key = (!rel || vals[0] == null || vals[0] === '') ? null : (mfs.length === 1 ? vals[0] : vals.map(String).join(' + '));
    if (key == null || key === '') {
      // Source lookup is empty — pushing that state IS clearing the target's.
      body[p.tgtField] = null;
      out.applied.push(`${p.tgtField} (cleared — source is empty)`);
      continue;
    }
    const f = byName[p.srcField] || {};
    const cfg = (node?.lookupResolutions || {})[p.srcField];
    const parentObj = cfg?.matchObject || (f.referenceTo || [])[0];
    if (!parentObj) { out.errors.push(`${p.srcField}: cannot tell which object this lookup points at — set the object it is matched on in Lookup Resolution`); continue; }
    const coveredMf = mfs.find(mf => piiCovered(parentObj, mf));
    if (coveredMf) {
      out.errors.push(`${p.srcField}: refused — the match field ${parentObj}.${coveredMf} is under this deployment's PII policy, and resolving it would send the raw value to the target org. Match on a field that is not PII.`);
      continue;
    }
    const litOf = v => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const tq = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
      query: `SELECT Id FROM ${parentObj} WHERE ${mfs.map((mf, i) => `${mf} = '${litOf(vals[i])}'`).join(' AND ')} LIMIT 2` });
    if (tq?.error) { out.errors.push(`${p.srcField}: target lookup failed — ${tq.error}`); continue; }
    const hits = tq.records || [];
    if (!hits.length) { out.errors.push(`${p.srcField}: no ${parentObj} with ${by} “${key}” exists in the target — deploy it first, or pick a different match field`); continue; }
    if (hits.length > 1) { out.errors.push(`${p.srcField}: “${key}” matches MORE THAN ONE ${parentObj} in the target — linking to either would be a guess. Deduplicate the target or match on an External ID.`); continue; }
    body[p.tgtField] = hits[0].Id;
    out.applied.push(`${p.tgtField} → ${parentObj} “${key}”`);
  }

  if (!Object.keys(body).length) { return out; }
  // The one write discipline (sftk-write.js): the PATCH's own answer used to
  // BE the report ("written" the moment Salesforce accepted it) — the same
  // shape of lie the flow switches told. One re-read of exactly the fields
  // just pushed closes that gap.
  const fields = Object.keys(body);
  // History (sftk-history.js): one journal for this push. Its fields are a
  // mix of raw values, PII-masked values and lookup Ids resolved in THIS
  // target — the "current" values shown in the compare table are display
  // strings, not captured as raw API values, so writing them back could
  // itself corrupt a lookup or a masked field. See the `none` below.
  const journal = sftkHistoryBegin({ tool: 'Scan & Compare', title: `🔀 push ${fields.length} field(s) to ${objType} — ${orgLabel(tgtSess.orgUrl)}`, orgUrl: tgtSess.orgUrl });
  // confirmed-by: sftkWireDriftCompare's pushBtn confirms via sftkConfirmDestructive
  // (including the production typed-name step) before this ever runs.
  const w = await sftkWriteVerified({
    describe: `push to ${objType}`,
    write: () => sendBg({ type: 'SF_PATCH', orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
      path: `services/data/v62.0/sobjects/${objType}/${tgtId}`, body }),
    journal,
    verify: async () => {
      const vq = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid,
        query: `SELECT ${fields.join(',')} FROM ${objType} WHERE Id = '${tgtId}'` });
      if (vq?.error || !vq?.records?.length) return { ok: false, text: `push to ${objType}: accepted by Salesforce, but the org could not be re-read to confirm it (${vq?.error || 'record not found'})` };
      const rec = vq.records[0];
      const stale = fields.filter(f => String(rec[f] ?? '') !== String(body[f] ?? ''));
      return stale.length
        ? { ok: false, text: `push to ${objType}: accepted by Salesforce, but the target still shows the old value for ${stale.join(', ')}` }
        : { ok: true, text: `push to ${objType} — verified by re-reading the org` };
    },
  });
  await sftkHistoryEnd(journal, { undo: { none: `this push writes ${fields.join(', ')} on ${objType} ${tgtId} — some fields may hold blended values or lookup Ids resolved in the target rather than the source's real values, so this tool does not attempt to write the target's previous values back; if the push was a mistake, open the record in the target and correct the value by hand` } });
  if (!w.accepted) { out.errors.push(`target write failed: ${w.raw?.error || w.text}`); out.applied = []; return out; }
  if (!w.ok) { out.errors.push(w.text); out.applied = []; return out; }
  out.ok = true;
  return out;
}

// Wires one rendered compare table: checkbox counting, select-all, and the
// push itself. Shared by every caller so the behaviour cannot drift apart.
function sftkWireDriftCompare(expand, profile, objType, srcId, tgtId, refetch) {
  const cbs = [...expand.querySelectorAll('.ds-dc-cb')];
  const pushBtn = expand.querySelector('.ds-dc-push');
  const countEl = expand.querySelector('.ds-dc-count');
  if (!pushBtn || !cbs.length) return;
  const sync = () => {
    const n = cbs.filter(c => c.checked).length;
    if (countEl) countEl.textContent = `${n} selected`;
    pushBtn.disabled = !n;
  };
  cbs.forEach(c => c.addEventListener('change', sync));
  expand.querySelector('.ds-dc-all')?.addEventListener('click', () => {
    cbs.forEach(c => { c.checked = true; });
    sync();
  });
  pushBtn.addEventListener('click', async () => {
    const picks = cbs.filter(c => c.checked).map(c => ({
      srcField: c.dataset.dcpSrc, tgtField: c.dataset.dcpTgt, lkp: c.dataset.dcpLkp === '1',
      cur: c.dataset.dcpCur, next: c.dataset.dcpNew,
    }));
    if (!picks.length) return;
    // Show what each field HOLDS and what it BECOMES before writing — the
    // insert flow's 🔗 cards set that bar, and an update that replaces a
    // value the user never saw is below it (user 2026-08-30: "we need to
    // see the existing value, like we did on the insert").
    const showVal = v => (v === '∅' || v == null || v === '') ? '(empty)' : `“${v}”`;
    // The one confirmation (sftk-confirm.js, campaign 3 phase 2) — replaces the
    // hand-rolled window.confirm() and the confirmTypedProd() call that used to
    // live inside sftkPushFieldsToTarget itself.
    const items = picks.map(p => ({
      label: p.srcField,
      sub: p.lkp
        ? `🔗 now → ${showVal(p.cur)} · will point at → ${showVal(p.next)} (re-matched in the target — exactly one match required)`
        : `${showVal(p.cur)} → ${showVal(p.next)}`,
    }));
    const gate = await sftkOrgWriteGate(profile.targetOrg, _orgs);
    const ok = await sftkConfirmDestructive({
      title: `Update ${picks.length} field(s) on this target record`,
      icon: '✏',
      items,
      revOverride: { html: '⚠ <strong>Not reversible by this tool</strong> — only these fields are written on the target record.' +
        '<div class="sftk-cf-plan"><ol class="sftk-cf-rows"><li><b>Lookups</b><span>Ones that match zero or several target records are reported, never guessed</span></li></ol></div>', needsCheckbox: true },
      confirmLabel: 'Update',
      production: gate.production ? { label: gate.label } : null,
    });
    if (!ok) return;
    pushBtn.disabled = true;
    pushBtn.textContent = '⏳ updating…';
    const res = await sftkPushFieldsToTarget(profile, objType, srcId, tgtId, picks);
    if (res.ok && !res.errors.length) {
      showToast(`✓ ${res.applied.length} field(s) updated on the target record.`, 'success', 5000);
    } else if (res.ok) {
      showToast(`⚠ ${res.applied.length} field(s) updated; ${res.errors.length} could not be: ${res.errors.join(' · ')}`, 'warning', 9000);
    } else {
      showToast(`❌ Nothing was written: ${res.errors.join(' · ')}`, 'error', 9000);
    }
    // Re-read and repaint — the values on screen are stale the moment the
    // write lands, and showing them would claim a drift that is now fixed.
    if (typeof refetch === 'function') await refetch();
  });
}

// Manual "📸 Snapshot" for a single PROFILE — captures snapshots for every
// objectType in the profile's tree, on both sourceOrg and targetOrg. Uses
// profile.scanConfig for the root object, defaults to Name for children.
function _buildAllSessions() {
  const sessMap = new Map();
  if (_orgUrl) sessMap.set(_orgUrl, { orgUrl: _orgUrl, sid: _sid, label: orgLabel(_orgUrl) });
  for (const s of _allSessions) {
    if (!sessMap.has(s.orgUrl)) sessMap.set(s.orgUrl, { orgUrl: s.orgUrl, sid: s.sid, label: orgLabel(s.orgUrl) });
  }
  return [...sessMap.values()];
}

// Resolve a profile's org URL (a plain string) to a usable session object.
// Returns null if we have no session/credentials for that URL — caller is
// expected to show a "open this org in a tab or add credentials" warning.
function _resolveSession(orgUrl, allSess) {
  if (!orgUrl) return null;
  // Exact match first (fast path, also preserves the original URL when forms
  // already agree), then fall back to org-identity match so a profile URL
  // stored in a different domain form (lightning vs my.salesforce, trailing
  // slash, …) still resolves to its live open-tab session.
  const exact = allSess.find(s => s.orgUrl === orgUrl);
  if (exact) return exact;
  const key = _orgKey(orgUrl);
  return key ? (allSess.find(s => _orgKey(s.orgUrl) === key) || null) : null;
}

// ── L6 — bucket-cap contract, published explicitly ────────────────────────
// These are the ONLY sanctioned way to turn a diff bucket into a number a
// user reads, or to decide that a selection came from a truncated list. They
// are already globals (classic script), but the explicit attach is the
// contract: display sites in other files call window.sftk*, so a missing
// script shows up as a degraded label instead of a page-killing ReferenceError
// — and no site can quietly grow its own wording. Same convention as
// sftk-matching.js.
if (typeof window !== 'undefined') {
  window.sftkBucketCap         = sftkBucketCap;
  window.sftkBucketCapShipped  = sftkBucketCapShipped;
  window.sftkScanBucketInfo    = sftkScanBucketInfo;
  window.sftkBucketCountLabel  = sftkBucketCountLabel;
  window.sftkBucketCapTitle    = sftkBucketCapTitle;
  window.sftkBucketCapNote     = sftkBucketCapNote;
  window.sftkCappedWriteNote   = sftkCappedWriteNote;
  window.sftkParentScopeCap    = sftkParentScopeCap;
  window.sftkParentScopeNote   = sftkParentScopeNote;
}

