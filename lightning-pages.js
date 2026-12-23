// ============================================================
// Lightning Pages Manager
// List all FlexiPages, inspect per-profile assignments,
// add / remove profile assignments, show impacted users.
// ============================================================
const LightningPages = (() => {
  let _orgUrl    = null;
  let _sid       = null;
  let _container = null;

  let allPages         = [];   // FlexiPage records
  let allProfiles      = [];   // Profile records (cached after first load)
  let profileUserCache = {};   // profileId -> [User records]
  let allApps          = [];   // AppDefinition records (cached after first load)
  let recordTypeCache  = {};   // sObjectType → [RecordType records]

  // ── N3: assignment → users resolution ────────────────────
  // _wswScan   — the (expensive) full Tooling scan of every FlexiPage's
  //              assignments. Shared by "Who sees what?" and the reverse
  //              "Which pages does a user see?" lens so we scan once.
  // _lpAudience — resolved user data for the profiles named in assignments:
  //              { byProfile: {lowercased profile name → [User]},
  //                missingProfiles: [names not found in this org],
  //                totalActive: n|null, capped: bool, cap: n, error: string|null }
  let _wswScan   = null;
  // After an assignment change only the pages of THAT object are out of date (an org default, an app default and an
  // app + record type + profile slot are all per object). The rest of the last scan is kept here and the next scan
  // reads only the object's pages (owner 2026-12-21/22: "why should we rescan the whole org" — one assignment used to
  // cost a read of every record page and every object of the org on the next "Who sees what?").
  let _wswKeep   = null;         // the rows of the last scan, while some of them are out of date
  let _wswDirty  = new Set();    // lower-cased object names and page ids to read again
  let _wswGen    = 0;            // moves on every change, so a scan that was running does not store what it read before it
  function _wswInvalidate(sobject, pageIds) {
    _wswGen++;
    const have = _wswScan || _wswKeep;
    _wswScan = null;
    if (!have || !sobject) { _wswKeep = null; _wswDirty = new Set(); return; }   // nothing to keep, or the object is not known: everything is read again
    _wswKeep = have;
    _wswDirty.add(String(sobject).toLowerCase());
    for (const id of (pageIds || [])) if (id) _wswDirty.add(String(id));
  }
  let _lpAudience = null;
  // E-quota: what the LAST completed assignment scan cost, in API calls —
  // computed by lpAssignmentsScanPlan from MEASURED inputs (real page count,
  // the real post-dedupe describe list), never from the pre-run estimate, so
  // "used ≈N" can only disagree with "≈N" when the scan discovered work the
  // list query could not see. null until a scan has run.
  let _wswScanCost = null;
  const LP_USER_CAP      = 2000;  // hard cap on users pulled for profile audiences
  const LP_USER_SHOW     = 25;    // users listed inline before "and N more"
  const LP_LENS_USER_CAP = 200;   // users listed in the reverse-lens picker
  const LP_CTX_CAP       = 120;   // app × record-type × form-factor rows in the lens

  // ── P2: org-default resolution sizing ────────────────────
  // fetchOrgDefaults() costs one Tooling GET per unmanaged FlexiPage plus one
  // sObject describe per unique object. In a dev org that is a few dozen calls
  // and worth paying on open. In an enterprise org it is hundreds of calls the
  // user never asked for — so above LP_OD_AUTO_MAX we do NOT run it, we state
  // the exact cost and let the user press the button. Sizing arithmetic lives
  // in lpOrgDefaultsPlan() (column 0, unit-tested) so the number the UI quotes
  // and the work the pool actually does can never disagree.
  const LP_OD_CONCURRENCY = 5;    // same width as the old batch-of-5, now rolling
  const LP_OD_AUTO_MAX    = 150;  // total org-default calls paid without asking
  const LP_ENTITY_CHUNK   = 200;  // ids per EntityDefinition resolution query

  // ── L5: the "Who sees what?" scan, batched ────────────────
  // composite/batch caps a call at 25 subrequests, but that is a limit on COUNT,
  // not on SIZE — and these two reads are the largest in the file. A FlexiPage's
  // Metadata compound carries its whole component tree, and an enterprise
  // object's describe carries every field, record type and layout. 25 of either
  // in one response is how you discover the response ceiling as a 500, so the
  // chunk sizes below are deliberately conservative: still 10× / 5× fewer
  // round-trips than one call per item, with headroom.
  //
  // A batch that fails AS A CALL (the whole response, not one subrequest) is
  // re-read item by item rather than reported as unread pages — see _lpBatchRead.
  // Worst case that costs one wasted round-trip per chunk on top of the old
  // per-item count; the alternative is a size ceiling silently becoming "this
  // page has no assignments", which is the failure mode this file exists to
  // avoid.
  const LP_SCAN_PAGE_CHUNK  = 10;  // FlexiPage metadata reads per batch call
  const LP_SCAN_DESC_CHUNK  = 5;   // sObject describes per batch call
  const LP_SCAN_CONCURRENCY = 3;   // batch calls in flight (matches sfRunBatchedReads)
  const LP_WSW_RENDER_STEP  = 30;  // cards appended per viewport fill
  const LP_WSW_LOOKAHEAD_PX = 600; // distance from the bottom that triggers the next fill

  // Live coverage of the org-default check. Every number here is MEASURED —
  // nothing is estimated, and `unresolved` is what drives the "?" row chips.
  const _lpOpenGroups = new Set();   // the collapsed groups the user opened: kept across repaints of the list
  let _odRunToken  = 0;           // bumped by init()/refresh — invalidates a run
  let _odAbort     = false;       // user pressed Stop
  let _odPassDone  = new Set();   // FlexiPage ids whose Pass-1 GET has settled
  let _odObjDone   = new Set();   // EntityDefinitionIds whose describe has settled
  let _odStatusDone = new Set();  // FlexiPage ids whose Pass-3 status read has settled
  let _odState     = null;        // see _odResetState()
  let _odRepaintAt = 0;           // throttle for the incremental list repaint

  // Page types with NO activation concept the org-default check could ever
  // resolve: flow/login pages live in their own assignment worlds. They get
  // a neutral dot and a collapsed group instead of a forever-orange "not
  // checked". (Utility bars — same class — are filtered out of the tool
  // entirely at load; user 2026-08-19: "utility bar is useless for admins".)
  const LP_TYPES_NO_ACTIVATION = new Set(['FlowPage', 'LoginPage']);

  function _odResetState(status) {
    _odRunToken++;
    _odAbort    = false;
    _odPassDone = new Set();
    _odObjDone  = new Set();
    _odStatusDone = new Set();
    _odRepaintAt = 0;
    _odState = {
      status: status || 'idle',   // idle | skipped | running | partial | done
      pagesDone: 0, pagesTotal: 0,
      objectsDone: 0, objectsTotal: 0,
      pagesFailed: 0, objectsFailed: 0,
      unresolved: 0,
      msPerCall: 0
    };
  }
  _odResetState('idle');

  // ActionOverride is NOT a SOQL-queryable sObject in any Salesforce org —
  // querying it always returns HTTP 400. Org-default detection relies on the
  // sObject describe endpoint's `actionOverrides` array instead (Strategy in
  // fetchCustomObjectOrgDefaults + Pass 2 of fetchOrgDefaults). This flag is
  // kept permanently false so the broken SOQL query is never attempted.
  let _actionOverrideSupported = false;
  let _aoStorageKey = '';   // set in init() once orgUrl is known

  // App-level assignments (see the note above ensureApps): every Lightning
  // app's definition, kept for the session as the index of who holds what.
  let _appMeta      = new Map();   // CustomApplication Id → Metadata
  let _appListErr   = null;        // why the list of Lightning apps could not be read
  let _appIndexErr  = null;        // why some app definitions could not be read (assignments then UNKNOWN)
  const _profFullById = new Map(); // Profile Id → metadata FullName ("Admin", "Standard", …)
  let _stdProfilesRead = false;    // the standard profiles' metadata names were read once
  function _appStateReset() {
    _appMeta = new Map(); _appListErr = null; _appIndexErr = null;
    _profFullById.clear(); _stdProfilesRead = false;
  }

  // ── Public API ───────────────────────────────────────────
  function init(container, orgUrl, sid) {
    _orgUrl    = orgUrl;
    _sid       = sid;
    _container = container;
    allPages                  = [];
    allProfiles               = [];
    profileUserCache          = {};
    allApps                   = [];
    recordTypeCache           = {};
    _appStateReset();
    _wswScan                  = null; _wswKeep = null; _wswDirty = new Set(); _wswGen++;
    _wswScanCost              = null;
    _lpAudience               = null;
    // init() can be re-entered for a DIFFERENT org. A 01I… id means a different
    // object there, so a cached name would send Pass 2 to describe the wrong
    // object and badge the wrong page as the org default.
    _lpEntityNames.clear();
    _odResetState('idle');   // also invalidates any org-default run still in flight

    // ActionOverride SOQL is never supported — keep the flag off (see decl).
    _aoStorageKey = `sftk_ao_${String(orgUrl || '').replace(/[^a-z0-9]/gi, '_')}`;   // never throw on a missing org — the popup guards, this is the second line
    _actionOverrideSupported = false;
    renderShell();
    // C5c: one delegated listener for every "↗ open in X" cross-link —
    // survives all the innerHTML re-renders inside the container. Guarded so
    // repeated init() calls never stack duplicate listeners.
    if (!container.dataset.lpXlinkWired) {
      container.addEventListener('click', ev => {
        const link = ev.target.closest?.('.lp-xlink');
        if (link?.dataset.xtab) jumpToTab(link.dataset.xtab);
      });
      container.dataset.lpXlinkWired = '1';
    }
    loadPages();
  }

  function updateSession(orgUrl, sid) {
    _orgUrl = orgUrl;
    _sid    = sid;
  }

  // ── C5c: cross-links into sibling Toolkit tabs ────────────
  // Lightning Pages findings often continue in another tool (Field Cleaner,
  // Copy Permissions, Flows, Flow Access). HOME_FEATURES actions (popup.js)
  // both navigate AND kick off the target tab's first data load; bare
  // navigateToTab is the fallback. typeof-guarded so the module stays inert
  // if it ever loads outside the popup shell. No prefill — the target tabs
  // have no handoff state (same convention as field-cleaner.js C5a).
  function jumpToTab(tabId) {
    try {
      const feat = (typeof HOME_FEATURES !== 'undefined')
        ? HOME_FEATURES.find(f => f.id === tabId) : null;
      if (feat) { feat.action(); return; }
      if (typeof navigateToTab === 'function') navigateToTab(tabId);
    } catch (e) { /* a broken convenience link must never break the tab */ }
  }

  // Small link-styled "↗ open in X" button. Clicks inside the container are
  // handled by ONE delegated listener wired in init(); links rendered in a
  // modal (outside the container) are wired directly. Escapes everything.
  const _LP_XLINK_CSS =
    'background:none;border:none;padding:0;margin-left:8px;' +
    'color:#0176d3;font:inherit;font-size:11px;font-weight:600;' +
    'cursor:pointer;text-decoration:underline;white-space:nowrap;';
  function xlinkHtml(tabId, label, title) {
    return `<button type="button" class="lp-xlink" data-xtab="${esc(tabId)}"` +
           ` title="${esc(title || '')}" style="${_LP_XLINK_CSS}">${esc(label)}</button>`;
  }

  // ── Shell ────────────────────────────────────────────────
  function renderShell() {
    _container.innerHTML = `
      <div class="lp-wrap">
        <div class="lp-toolbar" style="flex-wrap:wrap">
          <input class="search-input lp-search" id="lpSearch"
            placeholder="🔍 Search pages…" autocomplete="off" style="min-width:140px">
          <button class="btn-icon" id="lpRefreshBtn" title="Reload pages">🔄</button>
          <button class="btn btn-secondary btn-sm lp-profile-map-btn" id="lpProfileMapBtn" title="Show which page each profile sees">👤 Who sees what?</button>
          <button class="btn btn-secondary btn-sm" id="lpUserLensBtn" style="white-space:nowrap" title="Pick a user → the page they get for each object, and which assignment rule won">🔎 What a user sees</button>
        </div>
        <div id="lpLoading" style="display:none">
          ${sftkCat('Loading Lightning pages…')}
        </div>
        <div id="lpContent" class="lp-content"></div>
      </div>
    `;

    document.getElementById('lpSearch').addEventListener('input', () => {
      // Only filter in list mode (detail header won't exist in list mode)
      if (!document.getElementById('lpDetailHeader')) renderPageList();
    });

    document.getElementById('lpRefreshBtn').addEventListener('click', () => {
      allPages                  = [];
      allProfiles               = [];
      profileUserCache          = {};
      allApps                   = [];
      recordTypeCache           = {};
      // ActionOverride is never SOQL-queryable (always HTTP 400) — keep the flag
      // off on refresh too, matching init(). See the flag declaration comment.
      _actionOverrideSupported  = false;
      _appStateReset();
      _wswScan                  = null; _wswKeep = null; _wswDirty = new Set(); _wswGen++;
      _wswScanCost              = null;
      _lpAudience               = null;
      _odResetState('idle');   // cancels an org-default run still in flight
      loadPages();
    });

    document.getElementById('lpProfileMapBtn').addEventListener('click', () => openProfileMap());
    document.getElementById('lpUserLensBtn').addEventListener('click', () => openUserLens());
  }

  // ── Entity-name resolution ─────────────────────────────────
  // FlexiPage.EntityDefinitionId is an API name for STANDARD objects
  // ("Account") but the raw CustomObject id (01I…) for CUSTOM objects —
  // describing that id 404s (and custom-object record pages never got their
  // org-default detection). Resolve ids → QualifiedApiName once per load.
  const _lpEntityNames = new Map();   // '01I…' (15-char) → 'MyObj__c'
  function _lpEntityName(entity) {
    if (!entity) return entity;
    if (!/^01I/i.test(entity)) return entity;                 // already an API name
    return _lpEntityNames.get(entity.substring(0, 15)) || null;
  }
  // Ids still needing a name — exposed so the cost estimate counts the exact
  // number of resolution queries the run will actually issue.
  function _lpPendingEntityIds(entities) {
    return [...new Set((entities || []).filter(e => e && /^01I/i.test(e)).map(e => e.substring(0, 15)))]
      .filter(id => !_lpEntityNames.has(id));
  }
  // Chunked on purpose: one org-wide IN list of every custom-object id is a
  // multi-kilobyte query that fails outright past a few hundred ids — and the
  // catch below would swallow that, leaving EVERY custom record page silently
  // unresolvable. An org under LP_ENTITY_CHUNK ids still costs exactly one query.
  // Returns the number of ids left unresolved so callers can report it.
  async function _lpResolveEntityNames(entities, shouldStop) {
    const ids = _lpPendingEntityIds(entities);
    if (!ids.length) return 0;
    for (let i = 0; i < ids.length; i += LP_ENTITY_CHUNK) {
      if (shouldStop && shouldStop()) break;
      const chunk = ids.slice(i, i + LP_ENTITY_CHUNK);
      try {
        const res = await bg({
          type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
          query: `SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE DurableId IN (${chunk.map(x => lpSoqlLit(x)).join(',')})`
        });
        for (const r of (res.records || [])) _lpEntityNames.set(r.DurableId, r.QualifiedApiName);
      } catch (_) { /* this chunk stays unresolved and is counted below */ }
    }
    return ids.filter(id => !_lpEntityNames.has(id)).length;
  }

  // ── L5: N reads → ceil(N/chunk) round-trips ────────────────
  // `paths` are ordinary REST paths — the exact strings a per-item SF_REST_GET
  // would take. background.js's composite primitive strips the /services/data/
  // prefix itself and rewrites the version, so ONE string per item serves both
  // the batched call and the per-item fallback and the two can never address
  // different records.
  //
  // Returns an array aligned 1:1 with `paths`: { ok, body, error }. A slot is
  // `undefined` ONLY when shouldStop cut the run short before its batch was
  // dispatched — absent is not the same as failed, and no caller may read it as
  // an empty result.
  //
  // Failure handling is deliberately two-tier, because the two failures mean
  // different things:
  //   • one subrequest failed  → that item carries the error, the rest are real
  //     answers (this is the whole point of the per-item shape)
  //   • the CALL failed        → nothing in the chunk was read, so it is re-read
  //     one request at a time. That covers a chunk too large for the response
  //     ceiling, a proxy hiccup, and an org where composite/batch is unavailable
  //     — all of which would otherwise turn into "these pages have no
  //     assignments", the exact lie this module must never tell.
  async function _lpBatchRead(paths, chunkSize, opts) {
    const list = Array.isArray(paths) ? paths : [];
    const o = opts || {};
    const out = new Array(list.length);
    if (!list.length) return out;
    const shouldStop = typeof o.shouldStop === 'function' ? o.shouldStop : null;
    const onProgress = typeof o.onProgress === 'function' ? o.onProgress : null;
    const chunks = lpBatchChunkPlan(list.length, chunkSize);
    let settled = 0;

    // One item, the old way. Also the fallback for a dead batch call.
    const readOne = async (path) => {
      const r = await bg({ type: 'SF_REST_GET', orgUrl: _orgUrl, sid: _sid, path });
      return (r && r.error)
        ? { ok: false, body: undefined, error: r.error }
        : { ok: true,  body: r,         error: undefined };
    };

    await lpRunPool(chunks, async (c) => {
      const slice = list.slice(c.start, c.start + c.len);
      let items = null;
      try {
        const res = await bg({
          type: 'SF_COMPOSITE_BATCH', orgUrl: _orgUrl, sid: _sid,
          subrequests: slice.map(p => ({ method: 'GET', url: p }))
        });
        // The dispatcher answers with the per-item array, or the usual { error }
        // envelope. A short/long array is background.js refusing to guess which
        // slot went missing — treat it as a dead call, same as an error.
        if (Array.isArray(res) && res.length === slice.length) items = res;
      } catch (_) { items = null; }

      const dead = !items || items.some(it => it && it.batchError);
      if (dead) {
        for (let i = 0; i < slice.length; i++) {
          if (shouldStop && shouldStop()) break;
          try { out[c.start + i] = await readOne(slice[i]); }
          catch (e) { out[c.start + i] = { ok: false, body: undefined, error: String(e?.message || e) }; }
        }
      } else {
        for (let i = 0; i < items.length; i++) {
          const it = items[i] || {};
          out[c.start + i] = { ok: !!it.ok, body: it.body, error: it.ok ? undefined : (it.error || 'read failed') };
        }
      }
      // Counted in ITEMS, not batches, so an existing "n of m" stays literally
      // true. It can jump by a whole chunk — those items really did settle
      // together, and staggering the callback would be a lie about when.
      settled += c.len;
      if (onProgress) onProgress(settled, list.length);
      return true;
    }, {
      concurrency: Math.max(1, Math.floor(Number(o.concurrency) || LP_SCAN_CONCURRENCY)),
      shouldStop
    });

    return out;
  }

  // ── Load all FlexiPages ───────────────────────────────────
  async function loadPages() {
    setLoading(true);
    setContent('');
    // the cat, a sweeping bar, the seconds and how long this took last time here (user 2026-11-08)
    const prog = window.sftkProgress ? sftkProgress(document.getElementById('lpLoading'), { what: 'Listing every Lightning page of this org…', key: 'lpages', orgUrl: _orgUrl }) : null;

    // PublishStatus is NOT a queryable SOQL field on FlexiPage in all org types
    // (fails with HTTP 400 in Developer Edition, Scratch orgs, etc.).
    // We fetch it instead from the Tooling REST GET per-page (/sobjects/FlexiPage/{id})
    // which always returns it. This avoids a noisy error in the debug log.
    const res = await bg({
      type: 'SF_QUERY_ALL', orgUrl: _orgUrl, sid: _sid, tooling: true,
      // NamespacePrefix (2026-11-15): Clone Page must tell an installed package's page from the org's own, see lpPageIsPackaged
      query: `SELECT Id,DeveloperName,MasterLabel,Type,EntityDefinitionId,ManageableState,NamespacePrefix ` +
             `FROM FlexiPage ORDER BY MasterLabel`
    });

    if (prog) { if (res.error) prog.fail(); else prog.done(); }
    setLoading(false);

    if (res.error) {
      const fe = sftkFriendlyError(res.error);
      const userMsg = res.error === 'SESSION_EXPIRED'
        ? 'Session expired — log back into Salesforce, then click 🔄'
        : `Failed to load pages: ${esc(fe.message + (fe.hint ? ' — ' + fe.hint : ''))}`;
      setContent(sftkCat(userMsg, true));
      return;
    }

    // Utility bars are OUT of this tool entirely (user 2026-08-19: "utility
    // bar is useless for admins — we don't need it"): their activation lives
    // in app definitions, none of the page tooling here applies to them, and
    // they were half the list in a stock org. Filtered at the source so
    // every count, plan, and scan downstream agrees.
    allPages = (res.records || []).filter(p => p.Type !== 'UtilityBar');
    _odResetState('idle');

    // P2 — org-default resolution is now SIZE-AWARE.
    //
    // It used to be fired here un-awaited, after setLoading(false) had already
    // told the user the view was done: in a large org that is hundreds of
    // Tooling GETs nobody asked for, mutating the list minutes later while the
    // org gets hammered. Now:
    //   • small org (calls <= LP_OD_AUTO_MAX) — still automatic, still after
    //     first paint, so nothing about a small org gets slower. The difference
    //     is that the status strip above the list ATTRIBUTES the late arrival
    //     with real numbers and offers Stop.
    //   • large org — not run at all. The strip states the exact call count and
    //     offers a button, and every row that has not been resolved says so.
    const plan = orgDefaultsPlan();
    if (plan.auto) {
      // First paint is unchanged and immediate; fetchOrgDefaults repaints with
      // the status strip on its first synchronous step, in this same task, so
      // the browser never shows the intermediate frame.
      renderPageList();
      startOrgDefaults();
    } else {
      _odState.status = 'skipped';
      renderPageList();
    }
  }

  // Exact cost of an org-default resolution for the CURRENT allPages, using only
  // measured counts. Single source of truth: the strip quotes this and the pools
  // below spend it, so the quote can never drift from the real cost.
  // `remaining` — count only the work a resume would still have to pay for.
  function orgDefaultsPlan(remaining) {
    const pageTargets = allPages.filter(p =>
      (p.ManageableState || 'unmanaged') === 'unmanaged' &&
      (!remaining || !_odPassDone.has(p.Id)));
    const objects = [...new Set(allPages.filter(p => p.EntityDefinitionId).map(p => p.EntityDefinitionId))]
      .filter(t => !remaining || !_odObjDone.has(t));
    const pendingIds = _lpPendingEntityIds(objects);
    // Pass 3 (status retrieves for still-unknown pages) is part of the same
    // run, so it must be part of the same quoted cost.
    // It is answered from the Lightning apps' own definitions — one batched
    // read of the apps not read yet, however many pages are waiting (it used
    // to be one read PER page, of a field that does not exist).
    const needStatus = allPages.some(p =>
      !p.PublishStatus && p.Type === 'RecordPage'
      && (!remaining || !_odStatusDone.has(p.Id)));
    const statusReads = !needStatus ? 0
      : allApps.length ? lpBatchChunkPlan(allApps.filter(a => !_appMeta.has(a.Id)).length, LP_SCAN_PAGE_CHUNK).length
      : 5;   // the app list is not read yet: 1 query + a few batches — the strip prints "≈" 
    return lpOrgDefaultsPlan(pageTargets.length, objects.length, {
      autoMax:     LP_OD_AUTO_MAX,
      concurrency: LP_OD_CONCURRENCY,
      msPerCall:   _odState.msPerCall || undefined,
      extraCalls:  Math.ceil(pendingIds.length / LP_ENTITY_CHUNK) + statusReads
    });
  }

  // E-quota: pre-run cost of the "Who sees what?" scan, from the SAME
  // dedupe/batch arithmetic scanAllPageAssignments pays with
  // (lpDescribePlan + lpBatchChunkPlan via lpAssignmentsScanPlan), so the
  // number quoted before the scan and the round-trips it issues cannot drift.
  // It is still a floor, and is always shown hedged: Pass 1 can discover
  // objects the list query does not carry (Metadata.sobjectType).
  function assignmentsScanPlan() {
    return lpAssignmentsScanPlan({
      pages: allPages.length,
      describeKeys: allPages.map(p => p.EntityDefinitionId
        ? (_lpEntityName(p.EntityDefinitionId) || p.EntityDefinitionId) : null),
      pendingEntityIds: _lpPendingEntityIds(allPages.map(p => p.EntityDefinitionId)).length,
      profilesLoaded: allProfiles.length > 0,
      pageChunk:   LP_SCAN_PAGE_CHUNK,
      descChunk:   LP_SCAN_DESC_CHUNK,
      entityChunk: LP_ENTITY_CHUNK
    });
  }

  // E-quota: fill a rendered span with the org's daily API budget, TOLERANTLY.
  // The local "≈N calls" estimate is already on screen before this runs — it
  // needs no helper. window.sftkApiBudget (built by studio-transfer.js; not
  // loaded in every context this file runs in) only ever APPENDS:
  //   • helper absent        → nothing happens, the estimate stands alone
  //   • helper returns null  → "API budget unavailable" — said, not hidden
  //   • helper returns meter → "org has R of M daily API calls remaining",
  //     with ⚠ when the estimate EXCEEDS remaining. Informational only —
  //     nothing here blocks or disables anything.
  // Last-write-wins token: renders re-create the span, and a stale fetch must
  // not overwrite a newer render's numbers.
  let _lpBudgetSeq = 0;
  async function _lpFillBudgetSpan(spanId, calls, opts) {
    if (typeof window.sftkApiBudget !== 'function') return;
    const seq = ++_lpBudgetSeq;
    let budget = null;
    try { budget = await window.sftkApiBudget(_orgUrl, _sid); } catch (_) { budget = null; }
    if (seq !== _lpBudgetSeq) return;
    const el = document.getElementById(spanId);
    if (!el) return;
    const line = lpApiBudgetText(calls, budget, opts);
    if (!line.text) return;
    // opts.lead — caller's framing sentence, re-applied because this write
    // replaces the whole span. opts.noEstimate — the count is already in the
    // surrounding text, so the fill reads as a continuation ("· …").
    el.textContent = (opts && opts.noEstimate ? '· ' : '') + ((opts && opts.lead) || '') + line.text;
    el.style.color = line.warn ? '#b45309' : '';
  }

  // The one place an org-default run is started. Never awaited by the caller,
  // so it must never throw and must never leave the strip mid-sentence.
  function _odNoteFailedObject(name, why) {
    const list = _odState.failedObjects || (_odState.failedObjects = []);
    if (list.length < 50) list.push({ name: String(name), why: String(why).slice(0, 160) });
  }

  function startOrgDefaults() {
    if (_odState.status === 'running') return;
    fetchOrgDefaults().catch(() => {
      // A crash must not leave the strip claiming a check is still running.
      if (_odState.status === 'running') { _odState.status = 'partial'; renderPageList(); }
    });
  }

  function cancelOrgDefaults() {
    if (_odState.status !== 'running') return false;
    _odAbort = true;
    return true;
  }

  // How many pages the check has NOT conclusively resolved. Measured, not
  // guessed: a page counts as resolved only once every pass that applies to it
  // has settled. Drives both the "?" chips and the number in the strip.
  function odUnresolvedCount() {
    let n = 0;
    for (const p of allPages) {
      if (lpOdRowState(p, odRowCoverage(p)).state === 'unknown') n++;
    }
    return n;
  }

  function odRowCoverage(p) {
    return {
      status:    _odState.status,
      pass1Done: _odPassDone.has(p.Id),
      pass2Done: !p.EntityDefinitionId || _odObjDone.has(p.EntityDefinitionId)
    };
  }

  // Determines which pages are set as the org-wide default.
  //
  // Both passes run through lpRunPool: a bounded ROLLING pool, so one slow call
  // no longer stalls the rest (Pass 1 used a batch-of-5 barrier, Pass 2 was
  // strictly sequential — concurrency exactly 1 — which is where the minutes
  // went in a large org). Both are cancellable, and neither ever reports
  // coverage it did not reach.
  async function fetchOrgDefaults() {
    const myToken = ++_odRunToken;
    // Clear the previous run's Stop, or "Finish the check" would abort on its
    // very first item and report a resume that never resumed.
    _odAbort = false;
    const stop = () => _odAbort || myToken !== _odRunToken;
    const startedAt = Date.now();
    let calls = 0;

    // ── Pass 1: pageAssignments scan ─────────────────────────────────────────
    // Standard FlexiPage org defaults store their assignment in
    // Metadata.pageAssignments. Scope to unmanaged pages (ManageableState IS
    // in the list query). The old filter used p.PublishStatus — a field the
    // list query deliberately does NOT select (it 400s in some orgs) — so it
    // was undefined on every record, targets was always [], and this entire
    // pass silently never ran: org-default badges for Home/App pages were
    // never detected.
    // A stopped run left a record of what it already covered — resume instead of
    // re-paying for it. `already` keeps the reported progress against the FULL
    // total, so "120 / 300 pages" always means the same thing.
    const allTargets = allPages.filter(p => (p.ManageableState || 'unmanaged') === 'unmanaged');
    const targets    = allTargets.filter(p => !_odPassDone.has(p.Id));
    const pagesAlready = allTargets.length - targets.length;

    // ── Pass 2 candidates ────────────────────────────────────────────────────
    // Custom-object org defaults are stored in the CustomObject actionOverrides,
    // NOT in FlexiPage.Metadata.pageAssignments. The describe endpoint returns the
    // current active pageId for each sObject action, so one call per unique
    // EntityDefinitionId tells us which page is the org default without fetching
    // full metadata for every record page.
    //
    // There is deliberately NO PublishStatus filter here. The old code excluded
    // `PublishStatus === 'draft' || 'obsolete'`, but loadPages() does not SELECT
    // PublishStatus (it 400s in some org types), so the field was undefined on
    // every record and both comparisons were against '': the predicate passed
    // 100% of rows while implying it had filtered out drafts. Removed rather
    // than repaired — selecting the field would break the list query in exactly
    // the orgs the comment above says it breaks in, and the describe is the
    // authority on which page is live anyway.
    const allObjects   = [...new Set(allPages.filter(p => p.EntityDefinitionId).map(p => p.EntityDefinitionId))];
    const sObjectTypes = allObjects.filter(t => !_odObjDone.has(t));
    const objsAlready  = allObjects.length - sObjectTypes.length;

    _odState.status       = 'running';
    _odState.pagesTotal   = allTargets.length;
    _odState.objectsTotal = allObjects.length;
    _odState.pagesDone    = pagesAlready;
    _odState.objectsDone  = objsAlready;
    _odState.pagesFailed  = 0;
    _odState.objectsFailed = 0;
    // Which objects failed and why, and how many runs there have been: a second
    // press of "Finish the check" that ends exactly like the first must say so
    // (user 2026-10-07: "the button here doesn't do anything when i click it").
    _odState.failedObjects = [];
    _odState.attempts = (_odState.attempts || 0) + 1;
    odRepaint(true);

    const p1 = await lpRunPool(targets, async (p) => {
      const r = await bg({ type: 'SF_TOOLING_GET', orgUrl: _orgUrl, sid: _sid,
                           sobject: 'FlexiPage', id: p.Id });
      // A Stop / refresh only halts the pool at the next item boundary, so the
      // calls already in flight still land here. They must not write into the
      // counters of whatever run owns the module now.
      if (myToken !== _odRunToken) return false;
      calls++;
      // Settled either way — a failed read is a read we already paid for, and
      // retrying it would fail the same way. It is recorded as FAILED so the
      // row keeps its "?" instead of silently reading as "not the org default".
      if (!r || r.error) { _odState.pagesFailed++; return false; }
      _odPassDone.add(p.Id);
      const assignments = r.Metadata?.pageAssignments || [];
      // An org-wide default has no app and no profile
      const isOrgDefault = assignments.some(a => !a.app && !a.profile);
      const idx = allPages.findIndex(x => x.Id === p.Id);
      if (idx !== -1 && !!allPages[idx]._isOrgDefault !== isOrgDefault) {
        allPages[idx] = { ...allPages[idx], _isOrgDefault: isOrgDefault };
        return true;
      }
      return false;
    }, {
      concurrency: LP_OD_CONCURRENCY,
      shouldStop:  stop,
      onProgress:  (done) => {
        if (myToken !== _odRunToken) return;
        _odState.pagesDone = pagesAlready + done;
        odRepaint();
      }
    });
    if (myToken !== _odRunToken) return;   // superseded by a refresh / org switch

    // Custom-object entries are 01I… ids — resolve them to API names first
    // (describing the raw id 404s). Cancellable, and it reports how many ids
    // it could not resolve so those objects are not counted as covered.
    let unresolvedIds = 0;
    if (!stop()) unresolvedIds = await _lpResolveEntityNames(sObjectTypes, stop);
    if (myToken !== _odRunToken) return;

    const p2 = await lpRunPool(sObjectTypes, async (sObjectType) => {
      const apiName = _lpEntityName(sObjectType);
      if (!apiName) { _odState.objectsFailed++; _odNoteFailedObject(String(sObjectType), 'its API name could not be resolved'); return false; }   // unresolved id — nothing to describe
      try {
        const descRes = await bg({
          type: 'SF_REST_GET', orgUrl: _orgUrl, sid: _sid,
          path: `services/data/v62.0/sobjects/${apiName}/describe/?_=${Date.now()}`
        });
        if (myToken !== _odRunToken) return false;   // superseded mid-call (see Pass 1)
        calls++;
        if (!descRes || descRes.error) { _odState.objectsFailed++; _odNoteFailedObject(apiName, (descRes && descRes.error) || 'no answer'); return false; }
        // A describe with no actionOverrides array is a CONCLUSIVE "no override
        // on this object", so the object counts as covered.
        _odObjDone.add(sObjectType);
        if (!Array.isArray(descRes.actionOverrides)) return false;

        const viewOverrides = descRes.actionOverrides.filter(o =>
          (o.name || '').toLowerCase() === 'view' && o.pageId
        );
        if (!viewOverrides.length) return false;

        // Collect unique pageIds the describe says are the org default for this object
        const defaultPageIds = [...new Set(viewOverrides.map(o => o.pageId.toLowerCase()))];

        let changed = false;
        for (const oPidLower of defaultPageIds) {
          const oPid15 = oPidLower.substring(0, 15);
          const idx = allPages.findIndex(p => {
            const pIdLower = (p.Id || '').toLowerCase();
            return pIdLower === oPidLower ||
                   pIdLower.startsWith(oPid15) ||
                   oPidLower.startsWith(pIdLower.substring(0, 15));
          });
          if (idx === -1) continue;
          // Mark as Active + org default so the green dot appears in the list
          const needsUpdate = allPages[idx].PublishStatus !== 'Active' ||
                              !allPages[idx]._isOrgDefault;
          if (needsUpdate) {
            allPages[idx] = { ...allPages[idx], PublishStatus: 'Active', _isOrgDefault: true };
            changed = true;
          }
        }
        return changed;
      } catch (_) {
        // One sObject failing must not abort the pass — but it is NOT covered.
        _odState.objectsFailed++;
        return false;
      }
    }, {
      concurrency: LP_OD_CONCURRENCY,
      shouldStop:  stop,
      onProgress:  (done) => {
        if (myToken !== _odRunToken) return;
        _odState.objectsDone = objsAlready + done;
        odRepaint();
      }
    });
    if (myToken !== _odRunToken) return;

    // ── Pass 3: publish-status resolution ────────────────────────────────
    // The list query can't SELECT PublishStatus (400s in some org types), so
    // any page the first two passes didn't prove Active kept an orange
    // "not checked" dot forever (user 2026-08-19: "some lightning pages
    // won't resolve and stay orange"). The page's own Metadata carries
    // publishStatus — one retrieve per still-unknown page settles the dot
    // for good. No-activation types are excluded: they get the neutral dot.
    // A record page that is nobody's org default can still be shown through an
    // app (app default, app + record type + profile). FlexiPage metadata has
    // NO pageAssignments and no publishStatus (read live 2026-10-04: neither
    // key exists) — this pass used to read the former per page, so every
    // app-assigned page was called "not activated". The Lightning apps' own
    // definitions hold those assignments: one batched read answers every page.
    // Other page types (Home, App…) are not read by this tool: no claim, a
    // neutral dot.
    const statusTargets = allPages.filter(p =>
      !p.PublishStatus && p.Type === 'RecordPage' && !_odStatusDone.has(p.Id));
    const p3 = { complete: true };
    if (statusTargets.length && !stop()) {
      await ensureAppIndex();
      if (myToken !== _odRunToken) return;
      const viaApp = new Set();
      for (const app of allApps) {
        const m = _appMeta.get(app.Id);
        for (const o of [...((m && m.actionOverrides) || []), ...((m && m.profileActionOverrides) || [])]) {
          if (o && String(o.type || '').toLowerCase() === 'flexipage' && o.content) viaApp.add(String(o.content).toLowerCase());
        }
      }
      // 2026-11-15 (close-out review): the match was "the name, or anything ending in __name" on the DeveloperName
      // alone — the rule the Org Health card was fixed for the same day. See lpAppNamesPage.
      for (const pg of statusTargets) {
        if (lpAppNamesPage(viaApp, pg, allPages)) syncPageStatus(pg.Id, 'Active');
        // "Not assigned" needs BOTH reads to have answered: its object's describe
        // (not the org default) and every app (not assigned there either).
        else if (!_appIndexErr && pg.EntityDefinitionId && _odObjDone.has(pg.EntityDefinitionId)) syncPageStatus(pg.Id, 'Unassigned');
        else continue;                       // stays unknown — the strip counts it
        _odStatusDone.add(pg.Id);
      }
      if (_appIndexErr) p3.complete = false;
      odRepaint();
    } else if (statusTargets.length) p3.complete = false;
    if (myToken !== _odRunToken) return;

    // `complete` is decided by the pools' own counts, never by the absence of a
    // Stop press: a cancel that landed after the last item still covered
    // everything, and calling that partial would under-report coverage just as
    // dishonestly as over-reporting it.
    _odState.status = (p1.complete && p2.complete && p3.complete && !unresolvedIds) ? 'done' : 'partial';
    _odAbort = false;
    if (calls > 0) {
      // Feed the next estimate this org's REAL latency instead of the default.
      _odState.msPerCall = Math.round(((Date.now() - startedAt) * LP_OD_CONCURRENCY) / calls);
    }
    odRepaint(true);
  }

  // Incremental repaint of the list while a pass runs. Throttled: the old code
  // rebuilt the whole list every 5 pages, which in a 900-page org is 180 full
  // innerHTML rebuilds. Progress text is patched in place (no rebuild) and the
  // list itself is rebuilt at most ~2×/second, plus once at the end.
  function odRepaint(force) {
    if (document.getElementById('lpDetailHeader')) return;   // user is in a detail panel
    const now = Date.now();
    if (!force && now - _odRepaintAt < 500) {
      const msg = document.getElementById('lpOdMsg');
      // Progress-only patch — the 'running' sentence needs neither the plan nor
      // a full unresolved recount, so a tick stays O(1) instead of O(pages).
      if (msg) msg.textContent = lpOdSummary(_odState, null);
      return;
    }
    _odRepaintAt = now;
    renderPageList();
  }

  // The measured state the strip describes. unresolved is recomputed here so it
  // can never drift from what the rows are actually showing.
  function odSummaryState() {
    return { ..._odState, unresolved: odUnresolvedCount() };
  }

  // The org-default status strip above the page list. This is the honest
  // affordance that replaces the old eager fan-out: it attributes a check that
  // is still running, states the exact cost of one that has not run, and says
  // how many pages a stopped/failed check left unresolved. It renders NOTHING
  // when every page is resolved — so a small org, where the automatic check
  // completes cleanly, looks exactly as it did before.
  function odStripHtml() {
    const st   = odSummaryState();
    const plan = orgDefaultsPlan(true);   // what a run from here would still cost
    const text = lpOdSummary(st, plan);
    if (!text) return '';

    let btn = '';
    let budget = '';
    if (st.status === 'running') {
      btn = `<button class="btn btn-secondary btn-sm" id="lpOdStopBtn" style="flex-shrink:0">Stop</button>`;
    } else if (plan.calls > 0) {
      const label = st.status === 'skipped' ? 'Check org defaults' : (st.attempts > 1 ? 'Try again' : 'Finish the check');
      btn = `<button class="btn btn-secondary btn-sm" id="lpOdRunBtn" style="flex-shrink:0"` +
            ` title="Runs ${plan.calls} Salesforce API call${plan.calls !== 1 ? 's' : ''} — ${esc(plan.estLabel)}">` +
            `${esc(label)} (${plan.calls} call${plan.calls !== 1 ? 's' : ''})</button>`;
      // E-quota: sits right beside the strip's call count AND the run button.
      // Empty until (and unless) the budget helper answers — the exact call
      // count above needs no helper and is already on screen.
      budget = `<span id="lpOdBudget" data-calls="${plan.calls}" style="flex-basis:100%"></span>`;
    }
    return `<div class="lp-od-strip" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;` +
           `margin:0 0 8px;padding:5px 8px;border:1px solid rgba(128,128,128,.35);border-radius:4px;` +
           `font-size:11px;line-height:1.45;color:var(--subtext)">` +
           `<span id="lpOdMsg" style="flex:1;min-width:170px">${esc(text)}</span>${btn}${budget}</div>`;
  }

  function wireOdStrip() {
    document.getElementById('lpOdStopBtn')?.addEventListener('click', () => {
      // The pools poll shouldStop before each item, so in-flight calls finish
      // and nothing beyond them is issued. Status becomes 'partial', never 'done'.
      cancelOrgDefaults();
    });
    document.getElementById('lpOdRunBtn')?.addEventListener('click', () => startOrgDefaults());
    // The strip already states the exact call count, so the fill only appends
    // the meter ("· org has R of M daily API calls remaining" / "· API budget
    // unavailable") — and nothing at all when no helper is loaded.
    const b = document.getElementById('lpOdBudget');
    if (b) _lpFillBudgetSpan('lpOdBudget', Number(b.dataset.calls) || 0, { noEstimate: true });
  }

  // Keep allPages in sync after status-changing operations so the list
  // shows fresh dots without a full reload.
  function syncPageStatus(pageId, publishStatus) {
    const idx = allPages.findIndex(p => p.Id === pageId);
    if (idx !== -1) allPages[idx] = { ...allPages[idx], PublishStatus: publishStatus };
  }

  // ── Page list (grouped by type) ───────────────────────────
  function renderPageList() {
    const content = document.getElementById('lpContent');
    if (!content) return;

    // Switch back to list layout
    content.className = 'lp-content';

    const q = (document.getElementById('lpSearch')?.value || '').toLowerCase().trim();
    const filtered = allPages.filter(p =>
      !q ||
      (p.MasterLabel  || '').toLowerCase().includes(q) ||
      (p.DeveloperName || '').toLowerCase().includes(q)
    );

    if (allPages.length === 0) {
      content.innerHTML = `<div class="lp-empty">No Lightning pages found in this org.</div>`;
      return;
    }
    if (filtered.length === 0) {
      content.innerHTML = odStripHtml() +
        `<div class="lp-empty">No pages match "<strong>${esc(q)}</strong>".</div>`;
      wireOdStrip();
      return;
    }

    const TYPE_ORDER = ['RecordPage','AppPage','HomePage','UtilityBar','FlowPage','LoginPage'];

    // Group
    const groups = {};
    for (const p of filtered) {
      const key = TYPE_ORDER.includes(p.Type) ? p.Type : 'Other';
      if (!groups[key]) groups[key] = [];
      groups[key].push(p);
    }
    const keys = [
      ...TYPE_ORDER.filter(t => groups[t]),
      ...Object.keys(groups).filter(k => !TYPE_ORDER.includes(k) && k !== 'Other'),
      ...(groups['Other'] ? ['Other'] : [])
    ];

    let html = odStripHtml();
    for (const typeKey of keys) {
      const pages = groups[typeKey];
      // No-activation types collapse into a closed fold — they're reference
      // material, not pages to manage (user 2026-08-19: "not sure we need to
      // show utility bar items"). Rows stay reachable inside.
      const isNA = LP_TYPES_NO_ACTIVATION.has(typeKey);
      html += isNA ? `
        <details class="lp-group" data-type="${esc(typeKey)}"${_lpOpenGroups.has(typeKey) ? ' open' : ''}>
          <summary class="lp-group-hdr" style="cursor:pointer">
            <span class="lp-type-icon">${typeIcon(typeKey)}</span>
            <span class="lp-type-label">${esc(humanType(typeKey))}</span>
            <span class="lp-type-count">${pages.length}</span>
            <span style="font-weight:400;font-size:11px;color:var(--subtext);margin-left:6px">activation lives in each app — collapsed</span>
          </summary>` : `
        <div class="lp-group">
          <div class="lp-group-hdr">
            <span class="lp-type-icon">${typeIcon(typeKey)}</span>
            <span class="lp-type-label">${esc(humanType(typeKey))}</span>
            <span class="lp-type-count">${pages.length}</span>
          </div>`;
      // Several pages can share one label (Nonprofit Cloud ships three
      // "Account Record Page"s, some from packages). A row that shows only the
      // label reads as a duplicate (user 2026-09-14) — when labels collide, the
      // API name tells them apart, and a package page says so.
      const labelCount = {};
      for (const p of pages) labelCount[p.MasterLabel || ''] = (labelCount[p.MasterLabel || ''] || 0) + 1;
      for (const p of pages) {
        const obj = p.EntityDefinitionId
          ? `<span class="lp-obj-tag">${esc(_lpEntityName(p.EntityDefinitionId) || p.EntityDefinitionId)}</span>` : '';
        const collides = labelCount[p.MasterLabel || ''] > 1;
        const managed = (p.ManageableState || '').toLowerCase() === 'installed';
        const devTag = collides || managed
          ? `<span class="lp-obj-tag" style="opacity:.75" title="${collides ? 'Another page has the same label — this is the API name' : 'Installed by a managed package'}">${managed ? '🔒 ' : ''}${esc(p.DeveloperName || '')}</span>`
          : '';
        const ps  = (p.PublishStatus || '').toLowerCase();
        const notRead = !isNA && p.Type !== 'RecordPage';   // Home / App / … pages: activation not read here
        const dotCls = (isNA || notRead) && !ps ? 'lp-dot-na'
                     : ps === 'active'      ? 'lp-dot-active'
                     : ps === 'unassigned'  ? 'lp-dot-na'
                     : ps === 'obsolete'    ? 'lp-dot-obsolete'
                     : ps === 'draft'       ? 'lp-dot-draft'
                     : 'lp-dot-unknown'; // null/empty = not established yet
        // "Checking…" is only true while a check is actually running. When the
        // org-default run was never started or was stopped, nothing is checking
        // and the status is simply not known — say that instead.
        const dotTitle = isNA && !ps ? `Org-default activation doesn't apply to this page type — it is active wherever its app includes it.`
                       : notRead && !ps ? 'This tool reads the activation of record pages only — a Home or App page is activated in Lightning App Builder, and nothing is claimed about it here.'
                       : ps === 'active' ? 'Active' : ps === 'obsolete' ? 'Obsolete'
                       : ps === 'unassigned' ? 'Not assigned — it is not the org default, and no Lightning app assigns it. Users never see it.'
                       : ps === 'draft'  ? 'Draft'
                       : _odState.status === 'running' ? 'Checking…'
                       : 'Status not checked';
        // Org-default badge. A page that has NOT been resolved gets an explicit
        // "?" rather than the same blank space a confirmed non-default gets —
        // blank there would read as "we checked, it isn't the default".
        const od = lpOdRowState(p, odRowCoverage(p));
        const defBadge = od.state === 'default'
          ? `<span class="lp-badge lp-badge-default" title="${esc(od.title)}">${esc(od.label)}</span>`
          : od.state === 'unknown'
            ? `<span class="lp-badge" style="background:transparent;border:1px dashed rgba(128,128,128,.55);color:var(--subtext)" title="${esc(od.title)}">org default ${esc(od.label)}</span>`
            : '';
        html += `
          <div class="lp-row" data-id="${esc(p.Id)}">
            <span class="lp-status-dot ${dotCls}" title="${esc(dotTitle)}"></span>
            <div class="lp-row-info">
              <span class="lp-row-name">${esc(p.MasterLabel)}</span>
              ${obj}
              ${devTag}
              ${defBadge}
            </div>
            <span class="lp-row-arrow">›</span>
          </div>`;
      }
      html += isNA ? `</details>` : `</div>`;
    }

    content.innerHTML = html;
    wireOdStrip();
    content.querySelectorAll('details.lp-group[data-type]').forEach(d => {
      d.addEventListener('toggle', () => { if (d.open) _lpOpenGroups.add(d.dataset.type); else _lpOpenGroups.delete(d.dataset.type); });
    });
    content.querySelectorAll('.lp-row').forEach(row => {
      row.addEventListener('click', () => {
        const page = allPages.find(p => p.Id === row.dataset.id);
        if (page) openDetail(page);
      });
    });
  }

  // ── Page → Assignments map view ──────────────────────────
  // Shows every Lightning Page with its active status, org-default flag,
  // and all profile / app assignments. Replaces the old profile-centric view.
  async function openProfileMap() {
    const content = document.getElementById('lpContent');
    if (!content) return;
    content.className = 'lp-content lp-content--detail';

    // E-quota: state the scan's cost BEFORE paying it. hadCache means this
    // open pays nothing new for the scan — no estimate line, and the post-run
    // line says "reused" instead of quoting a cost that was never incurred.
    // The estimate is a hedged floor ("more if…"): Pass 1 can name objects
    // the list query does not carry, and a dead batch call is re-read
    // per item — mid-scan discoveries, so no fake precision.
    const hadCache = !!_wswScan;
    const WSW_MORE_IF = 'page metadata names more objects';
    let preHtml = '', preCalls = 0;
    if (!hadCache && _wswKeep && _wswDirty.size && allPages.length) {
      // an assignment changed since the last scan: only that object's pages are read, the rest is kept
      preHtml = `<div id="lpWswBudget" style="font-size:11px;color:var(--subtext);margin:0 0 8px">` +
                `${esc('Reading again only the pages of the object whose assignments changed — the rest is kept from the last scan.')}</div>`;
    } else if (!hadCache && allPages.length) {
      preCalls = assignmentsScanPlan().calls;
      const line = lpApiBudgetText(preCalls, undefined, { moreIf: WSW_MORE_IF });
      preHtml = `<div id="lpWswBudget" style="font-size:11px;color:var(--subtext);margin:0 0 8px">` +
                `${esc(`Scanning every page's assignments — ${line.text}`)}</div>`;
    }

    content.innerHTML = `
      <div class="lp-detail-hdr" id="lpDetailHeader">
        <button class="lp-back-btn" id="lpBackBtn">‹ Back</button>
        <div class="lp-detail-title">
          <div class="lp-detail-name">Who sees what?</div>
          <div class="lp-detail-sub"><span>All pages — status, org default &amp; profile assignments</span></div>
        </div>
      </div>
      <div id="lpDetailBody" class="lp-detail-body">
        ${preHtml}<div id="lpWswLoad">${sftkCat('Loading pages…')}</div>
      </div>`;
    document.getElementById('lpBackBtn').addEventListener('click', () => renderPageList());

    const body = document.getElementById('lpDetailBody');

    // Estimate is already painted; append the org's daily meter when readable.
    if (preHtml) {
      _lpFillBudgetSpan('lpWswBudget', preCalls,
        { moreIf: WSW_MORE_IF, lead: "Scanning every page's assignments — " });
    }

    try {
      const pageDataArr = await scanAllPageAssignments(
        pct => { const l = document.getElementById('lpWswLoad'); if (l) l.innerHTML = sftkCat(`Loading pages… ${pct}%`); },
        () => !!document.getElementById('lpDetailBody')
      );
      if (pageDataArr === null) return;   // navigated away mid-scan

      if (!document.getElementById('lpDetailBody')) return;

      // ── N3: resolve assignments → real users ──────────────
      if (body) body.innerHTML = sftkCat('Resolving users…');
      const audience = await ensureAudience(pageDataArr);
      // Object → every active assignment on that object (across all pages).
      // Needed for the org-default subtraction: "everyone EXCEPT the users a
      // more specific assignment already captured for this same object".
      const objIndex = lpBuildObjectIndex(pageDataArr);
      if (!document.getElementById('lpDetailBody')) return;

      // Helper: render one page card
      const renderCard = ({ page, meta, assignments, orgDefaults, orgDefaultDebug, scanError }) => {
        // PublishStatus (when a pass established it) wins; otherwise the
        // ASSIGNMENTS are the truth — Metadata.publishStatus is a phantom
        // (verified live 2026-08-19: FlexiPage metadata has no such field),
        // so the old fallback always read undefined and dots stuck orange.
        const ps     = (page.PublishStatus || (assignments.length ? 'Active' : 'Unassigned')).toLowerCase();
        const dotCls = ps === 'active'      ? 'lp-dot-active'
                     : ps === 'unassigned'  ? 'lp-dot-na'
                     : ps === 'obsolete'    ? 'lp-dot-obsolete'
                     : ps === 'draft'       ? 'lp-dot-draft'
                     : 'lp-dot-unknown'; // empty string = genuinely unknown
        const isOrgDefault = orgDefaults.length > 0 ||
                             assignments.some(a => !a.profile && !a.app);
        const orgBadge = isOrgDefault
          ? '<span class="lp-badge lp-badge-default">Org Default</span>' : '';
        const objTag = page.EntityDefinitionId
          ? `<span class="lp-obj-tag">${esc(_lpEntityName(page.EntityDefinitionId) || page.EntityDefinitionId)}</span>` : '';

        // Build assignments HTML
        let assignHtml = '';

        // ── N3: resolve each assignment to the users it actually reaches ──
        // Only ACTIVE pages reach anyone; a Draft/Obsolete page is shown to
        // nobody no matter what assignments it carries, so we say that plainly
        // instead of printing a user count that would be a lie.
        const isActivePage = ps === 'active';
        const objKey  = lpObjectKeyOf({ page, meta });
        const sameObj = objIndex.get(objKey) || [];
        // Card-header badge: users this page reaches summed across its rows.
        // Org-default and profile rows never overlap (the org-default count
        // already subtracts every profile that has its own assignment on the
        // same object), so a plain sum is correct. App-scoped rows add nothing
        // to the total — we cannot confirm app visibility per profile — they
        // only flip pageCountSure so the badge is marked as a lower bound.
        let pageAudience  = 0;
        let pageCountSure = true;

        // Org-default rows
        for (const a of assignments.filter(a => !a.profile && !a.app)) {
          const ffKey = (a.formFactor || 'Large');
          const ff    = ffKey === 'Small' ? '📱 Mobile' : '🖥 Desktop';
          // Profiles captured by a MORE SPECIFIC, app-independent assignment on
          // the SAME object + form factor never reach the org default.
          // App-scoped assignments are deliberately NOT subtracted: they only
          // win inside their app, so those users still land here everywhere else.
          const overridingProfiles = [...new Set(sameObj
            .filter(x => x.assignment?.profile && !x.assignment.app
                      && (x.assignment.formFactor || 'Large') === ffKey)
            .map(x => x.assignment.profile))];
          const excl  = lpSumProfileCounts(audience, overridingProfiles);
          const total = audience.totalActive;
          const net   = (total == null || !excl.exact) ? null : Math.max(0, total - excl.count);

          let countBit;
          if (!isActivePage) {
            countBit = `<span style="font-size:11px;color:var(--subtext)">page inactive — 0 users</span>`;
          } else if (net != null) {
            countBit = `<span class="lp-pm-user-count">👥 ${net} user${net !== 1 ? 's' : ''}</span>`;
          } else {
            countBit = `<span style="font-size:11px;color:#c0392b" title="${esc(audience.countError || excl.reason || 'user count unavailable')}">👥 count unavailable</span>`;
          }
          if (isActivePage) {
            if (net != null) pageAudience += net; else pageCountSure = false;
          }

          const exclIds = overridingProfiles
            .map(n => lpProfileIdByName(n)).filter(Boolean);
          const expander = isActivePage
            ? `<details style="margin:2px 0 2px 18px" class="lp-od-users" data-ff="${esc(ffKey)}" data-excl="${esc(JSON.stringify(exclIds))}">
                 <summary style="cursor:pointer;font-size:11px;color:#0176d3">Show users</summary>
                 <div style="padding:3px 0 3px 8px;border-left:2px solid rgba(128,128,128,.35);max-height:220px;overflow:auto">
                   <span style="font-size:11px;color:var(--subtext)">Not loaded yet.</span>
                 </div>
               </details>`
            : '';
          const exclNote = overridingProfiles.length
            ? `<div style="font-size:10px;color:var(--subtext);padding-left:18px">Excludes ${overridingProfiles.length} profile${overridingProfiles.length !== 1 ? 's' : ''} with their own ${esc(objKey.startsWith('__page:') ? 'page' : objKey)} assignment: ${esc(overridingProfiles.slice(0, 6).join(', '))}${overridingProfiles.length > 6 ? `, +${overridingProfiles.length - 6} more` : ''}.</div>`
            : '';
          const appNote = sameObj.some(x => x.assignment?.app)
            ? `<div style="font-size:10px;color:var(--subtext);padding-left:18px">⚠ App-specific assignments exist for this object. Those users still see this org-default page <em>outside</em> that app, so they are counted here. App visibility per profile is not queried.</div>`
            : '';
          assignHtml += `<div class="lp-wsw-row">
            <span class="lp-wsw-who">🌐 Org Default</span>
            <span class="lp-wsw-ff">${ff}</span>
            ${countBit}
          </div>${exclNote}${appNote}${expander}`;
        }

        // Profile-specific rows (no app context)
        for (const a of assignments.filter(a => a.profile && !a.app)) {
          const ff   = (a.formFactor || 'Large') === 'Small' ? '📱' : '🖥';
          const aud  = lpProfileAudience(audience, a.profile);
          let countBit, expander;
          if (!isActivePage) {
            countBit = `<span style="font-size:11px;color:var(--subtext)">page inactive — 0 users</span>`;
            expander = '';
          } else if (!aud.resolved) {
            countBit = `<span style="font-size:11px;color:#c0392b">profile not found in this org — cannot resolve users</span>`;
            expander = '';
          } else {
            countBit = `<span class="lp-pm-user-count">👥 ${aud.count} user${aud.count !== 1 ? 's' : ''}${aud.exact ? '' : ' (approx.)'}</span>`;
            expander = lpUsersBlockHtml(aud.users, aud.count,
              audience.capped ? `Sample only — the org-wide user pull hit the ${LP_USER_CAP}-user cap.` : '');
            pageAudience += (aud.count || 0);
            if (!aud.exact) pageCountSure = false;
          }
          assignHtml += `<div class="lp-wsw-row">
            <span class="lp-wsw-who">👤 ${esc(a.profile)}</span>
            <span class="lp-wsw-ff">${ff}</span>
            ${countBit}
          </div>${expander}`;
        }

        // App-context rows
        for (const a of assignments.filter(a => a.app)) {
          const ff  = (a.formFactor || 'Large') === 'Small' ? '📱' : '🖥';
          const rt  = a.recordType ? ` · RT ${esc(a.recordType)}` : '';
          const who = a.profile ? `⚡ ${esc(a.app)} · ${esc(a.profile)}${rt}` : `⚡ ${esc(a.app)}${rt}`;
          let countBit, expander = '', note = '';
          // App-scoped rows never contribute to the header total (we cannot
          // confirm who actually has the app), so the badge becomes a floor.
          if (isActivePage) pageCountSure = false;
          if (!isActivePage) {
            countBit = `<span style="font-size:11px;color:var(--subtext)">page inactive — 0 users</span>`;
          } else if (a.profile) {
            const aud = lpProfileAudience(audience, a.profile);
            if (!aud.resolved) {
              countBit = `<span style="font-size:11px;color:#c0392b">profile not found in this org — cannot resolve users</span>`;
            } else {
              countBit = `<span class="lp-pm-user-count">👥 up to ${aud.count} user${aud.count !== 1 ? 's' : ''}</span>`;
              expander = lpUsersBlockHtml(aud.users, aud.count, '');
              note = `<div style="font-size:10px;color:var(--subtext);padding-left:18px">Only while these users are inside the <strong>${esc(a.app)}</strong> app${a.recordType ? ` viewing a <strong>${esc(a.recordType)}</strong> record` : ''}. We do <em>not</em> query app visibility per profile, so some of them may not have this app at all.</div>`;
            }
          } else {
            countBit = `<span style="font-size:11px;color:var(--subtext)">every user of this app</span>`;
            note = `<div style="font-size:10px;color:var(--subtext);padding-left:18px">App-default assignment — reaches whoever can open the <strong>${esc(a.app)}</strong> app. App visibility per profile is not queried, so this cannot be resolved to a user list.</div>`;
          }
          assignHtml += `<div class="lp-wsw-row">
            <span class="lp-wsw-who">${who}</span>
            <span class="lp-wsw-ff">${ff}</span>
            ${countBit}
          </div>${note}${expander}`;
        }

        if (!assignHtml) {
          assignHtml = `<div class="lp-wsw-none">No assignments${isActivePage ? ' — no user reaches this page through an assignment' : ''}</div>`;
        }
        if (scanError) {
          // The Tooling GET for this page failed, so its assignment list is
          // EMPTY BECAUSE WE COULD NOT READ IT — not because nobody sees it.
          assignHtml = `<div style="font-size:10px;color:#c0392b;padding:2px 0">⚠ Could not read this page's assignments (${esc(sftkFriendlyError(String(scanError)).message)}). Its audience is <strong>unknown</strong>, not zero — and any user it captures is still being counted in some other page's org-default number below.</div>` + assignHtml;
        }
        if (audience.error) {
          assignHtml = `<div style="font-size:10px;color:#c0392b;padding:2px 0">⚠ User lookup failed (${esc(sftkFriendlyError(audience.error).message)}) — counts below are incomplete.</div>` + assignHtml;
        }
        const badgeUsers = isActivePage && (pageAudience > 0 || !pageCountSure)
          ? `<span class="lp-pm-user-count" title="${pageCountSure
                ? 'Active users this page reaches (org default + profile assignments)'
                : 'Lower bound — some rows could not be resolved to users (app-scoped assignment, missing profile, or a failed count). Expand the rows for the detail.'}">👥 ${pageAudience}${pageCountSure ? '' : '+'}</span>`
          : '';

        // Show the debug panel ONLY for genuine errors — not for the normal case where
        // describe succeeded but found no View overrides (which conclusively means
        // "not org default" and is a correct, successful determination, not a failure).
        // Also suppress when ActionOverride was simply skipped because it is unsupported
        // in this org type (Dev Edition, some sandboxes) — that is expected, not an error.
        const aoSkipped      = !!orgDefaultDebug?.strategy1Skipped;
        const hasDescribeErr = !!orgDefaultDebug?.describeError && orgDefaultDebug.describeError !== 'ok';
        const hasDescribeExc = !!orgDefaultDebug?.describeException;
        const hasAoErr       = !!orgDefaultDebug?.aoError && orgDefaultDebug.aoError !== 'ok'
          && !/ActionOverride.*not supported|sObject type.*ActionOverride/i.test(orgDefaultDebug.aoError || '');
        const hasTopExc      = !!orgDefaultDebug?.exception;
        const showDebugPanel = !!orgDefaultDebug && !aoSkipped
          && (hasDescribeErr || hasDescribeExc || hasAoErr || hasTopExc);
        const debugPanel = showDebugPanel
          ? `<details style="margin-top:6px;font-size:10px;border:1px solid #e07b39;border-radius:3px;padding:2px 6px;background:#fff8f4;color:#7c2d12;">
               <summary style="cursor:pointer;font-weight:600;color:#c0392b;">⚠ Org-default detection failed</summary>
               <pre style="margin:4px 0;white-space:pre-wrap;word-break:break-all;max-height:150px;overflow:auto;">${esc(JSON.stringify(orgDefaultDebug, null, 2))}</pre>
             </details>`
          : '';

        return `<div class="lp-wsw-card">
          <div class="lp-wsw-card-hdr">
            <span class="lp-status-dot ${dotCls}" title="${ps === 'active' ? 'Active' : ps === 'obsolete' ? 'Obsolete' : ps === 'draft' ? 'Draft' : ps === 'unassigned' ? 'Not assigned — shown to nobody' : 'Unknown'}"></span>
            <span class="lp-wsw-page-name">${esc(page.MasterLabel)}</span>
            ${orgBadge}${objTag}${badgeUsers}
            <span class="lp-wsw-type">${esc(humanType(page.Type))}</span>
            <button class="lp-wsw-open btn-link" data-id="${esc(page.Id)}" title="Open in Salesforce">↗</button>
          </div>
          <div class="lp-wsw-card-body">${assignHtml}${debugPanel}</div>
        </div>`;
      };

      // Separate active vs unassigned — PublishStatus when established, else
      // assignments are the truth (Metadata.publishStatus is a phantom field).
      const getStatus = d => (d.page.PublishStatus || ((d.assignments || []).length ? 'active' : 'unassigned')).toLowerCase();
      const activePages   = pageDataArr.filter(d => getStatus(d) === 'active');
      const inactivePages = pageDataArr.filter(d => getStatus(d) !== 'active');

      // ── L5: viewport-lazy RENDER ─────────────────────────────────────────
      // The DATA is whole-org and stays that way — see the note on
      // scanAllPageAssignments and lpBuildObjectIndex: an org-default row's user
      // count subtracts every profile that has its own assignment on the same
      // object ANYWHERE in the org, and the two section counts below depend on a
      // PublishStatus the scan itself corrects. Resolving only what is on screen
      // would make those numbers start wrong and quietly change as the user
      // scrolls, which is worse than slow.
      //
      // What IS deferred is DOM creation, which has no such coupling. A 900-page
      // org used to build every card into one string and hand the browser a
      // single multi-megabyte innerHTML before showing anything; now the first
      // screenful lands immediately and the rest is appended as the user scrolls
      // toward it. Both header counts are complete from the first frame: the
      // list is windowed, the numbers are not.
      const blocks = [];   // deferred thunks — the string cost is paid on append too
      if (activePages.length) {
        blocks.push(() => `<div class="lp-pm-section-hdr">✅ Active Pages (${activePages.length})</div>`);
        for (const d of activePages) blocks.push(() => renderCard(d));
      }
      if (inactivePages.length) {
        blocks.push(() => `<div class="lp-pm-section-hdr" style="margin-top:14px">○ Not assigned (${inactivePages.length})</div>`);
        for (const d of inactivePages) blocks.push(() => renderCard(d));
      }
      if (!activePages.length && !inactivePages.length) {
        blocks.push(() => `<div class="lp-empty-sm">No Lightning Pages found.</div>`);
      }

      if (!body) return;
      // E-quota post-run: what the scan actually cost, from measured inputs
      // (_wswScanCost — see scanAllPageAssignments). "≈" because a batch call
      // that dies as a CALL is re-read per item, which costs more than the
      // plan counted. A cached open pays nothing for the scan and says so —
      // the caveat is scoped to the scan because resolving users costs its
      // own (small) set of queries on top.
      const costText = hadCache
        ? 'Reused the last assignment scan — no new API calls for the scan.'
        : (_wswScanCost != null
            ? `Scan used ≈${Number(_wswScanCost).toLocaleString('en-US')} API call${_wswScanCost === 1 ? '' : 's'}.`
            : '');
      const costHtml = costText
        ? `<div style="font-size:11px;color:var(--subtext);margin:0 0 6px">${esc(costText)}</div>` : '';
      const otherTypes = allPages.filter(p => p.Type !== 'RecordPage').length;
      const scopeHtml = (otherTypes || _appIndexErr)
        ? `<div class="lp-unknown-note">${otherTypes ? esc(`This audit covers record pages. ${otherTypes} Home, App, Flow and other pages are not in it: they are activated another way that this tool does not read, so nothing is claimed about who sees them.`) : ''}${_appIndexErr ? esc(` ⚠️ App-level assignments may be incomplete: ${_appIndexErr}.`) : ''}</div>` : '';
      body.innerHTML = costHtml + scopeHtml + lpAudienceCaveatHtml(audience, pageDataArr);

      // Wiring runs after every append and only touches elements it has not seen
      // (data-lpw). Delegation is not an option for the expanders: `toggle` does
      // not bubble.
      const wireCards = () => {
        // Wire: org-default "Show users" expanders — the "everyone except the
        // profiles with their own assignment" list is fetched lazily on first
        // open (one query per row) so opening the view stays cheap.
        body.querySelectorAll('details.lp-od-users:not([data-lpw])').forEach(det => {
          det.dataset.lpw = '1';
          det.addEventListener('toggle', async () => {
            if (!det.open || det.dataset.loaded) return;
            det.dataset.loaded = '1';
            const slot = det.querySelector('div');
            if (slot) slot.innerHTML = sftkCatSm('Loading users…');
            let exclIds = [];
            try { exclIds = JSON.parse(det.dataset.excl || '[]'); } catch (_) { exclIds = []; }
            const res = await fetchOrgDefaultUsers(exclIds);
            if (!slot) return;
            if (res.error) {
              const fe = sftkFriendlyError(res.error);
              slot.innerHTML = `<span style="font-size:11px;color:#c0392b">Could not load users: ${esc(fe.message)}</span>`;
              return;
            }
            slot.innerHTML = lpUserRowsHtml(res.users, res.total,
              res.capped ? `Showing the first ${res.users.length} by name — ${res.total != null ? res.total : 'the full set'} match in total.` : '');
          });
        });

        // Wire: open-in-LAB buttons
        body.querySelectorAll('.lp-wsw-open:not([data-lpw])').forEach(btn => {
          btn.dataset.lpw = '1';
          btn.addEventListener('click', () => {
            chrome.tabs.create({
              url: `${_orgUrl}/visualEditor/appBuilder.app?id=${btn.dataset.id}`
            });
          });
        });
      };

      // Append until lpAppendTarget stops asking for more. It keeps growing
      // while the content does not fill the scroll container, so a short list
      // renders completely and never waits for a scroll event that cannot come.
      let shown = 0;
      const fillCards = () => {
        for (;;) {
          const want = lpAppendTarget({
            scrollTop:    body.scrollTop,
            clientHeight: body.clientHeight,
            scrollHeight: body.scrollHeight,
            shown, total: blocks.length,
            step:      LP_WSW_RENDER_STEP,
            threshold: LP_WSW_LOOKAHEAD_PX
          });
          if (want <= shown) return;
          let chunk;
          try {
            chunk = blocks.slice(shown, want).map(fn => fn()).join('');
          } catch (err) {
            // Only the first fill runs inside openProfileMap's try — a later one
            // is called from the scroll listener, where a throw would leave the
            // list simply STOPPING mid-org with no explanation. Say so instead.
            const remaining = blocks.length - shown;
            shown = blocks.length;
            body.removeEventListener('scroll', fillCards);
            body.insertAdjacentHTML('beforeend',
              `<div style="font-size:11px;color:#c0392b;padding:8px 0">⚠ ${remaining} more page${remaining !== 1 ? 's were' : ' was'} scanned but could not be rendered (${esc(sftkFriendlyError(String(err?.message || err)).message)}). They are missing from the list below this point — this is a display failure, not an empty result.</div>`);
            return;
          }
          body.insertAdjacentHTML('beforeend', chunk);
          shown = want;
          wireCards();
        }
      };
      body.addEventListener('scroll', fillCards);
      fillCards();

    } catch (e) {
      const fe = sftkFriendlyError(e.message);
      if (body) body.innerHTML = sftkCat(esc(fe.message + (fe.hint ? ' — ' + fe.hint : '')), true);
    }
  }

  // ══════════════════════════════════════════════════════════
  // N3 — assignment → users resolution
  // ══════════════════════════════════════════════════════════

  // Full Tooling scan of every FlexiPage's assignments.  Extracted from
  // openProfileMap so the reverse "What does a user see?" lens reuses the exact
  // same data (and the same cache) instead of scanning the org twice.
  //
  // onProgress(pct)   — 0-100, counted in ITEMS (one page read or one deduped
  //                     object describe), monotonic. See lpScanPct.
  // stillAlive()      — return false to abort (view navigated away); the
  //                     function then returns null so callers can bail cleanly.
  //
  // ── L5: what this used to cost, and why ──────────────────────────────────
  // Three separate per-page fan-outs used to run INTERLEAVED inside one loop:
  //   1. one SF_TOOLING_GET per FlexiPage, in a batch-of-5 barrier
  //   2. one sObject describe per PAGE — fetchCustomObjectOrgDefaults memoized
  //      nothing, so 600 record pages over 200 objects paid for 600 describes
  //      where 200 answer the question, at concurrency exactly 1
  //   3. one EntityDefinition SOQL query per page carrying an unresolved 01I…
  //      id, issued one id at a time from inside that same describe
  // Now the three run as three passes: every page read is batched, the describes
  // are DEDUPED BY OBJECT before any of them is issued, and the id resolution is
  // one chunked query for the whole org. Same reads, same verdicts, same shape
  // out — a small org just makes two or three round-trips instead of a dozen,
  // and a 600-page org makes ~100 instead of ~1,400.
  //
  // ── the describe cache-buster ────────────────────────────────────────────
  // This is the ONLY module in the repo that describes with `?_=${Date.now()}`;
  // the other ~28 describe call sites do not, and nothing in background.js sets
  // `cache: 'no-store'`. It is here because this is also the only module that
  // WRITES what it then reads back: activating a page as the org default is a
  // Metadata deploy, and the very next thing the UI does is re-read the
  // describe's actionOverrides to confirm it. A response served from Chrome's
  // HTTP cache would report the PRE-deploy org default and the user would be
  // told their activation did nothing. (The same staleness class is called out
  // twice more in this file — see the ActionOverride strategy comment and the
  // publishStatus override in openDetail.) So it stays.
  // The dedupe therefore lives INSIDE ONE RUN, never across runs: every write
  // path (doAdd / doRemove / activation) already drops _wswScan, so a run-local
  // map cannot outlive a write, while a module-level describe cache could.
  async function scanAllPageAssignments(onProgress, stillAlive) {
    if (_wswScan) return _wswScan;

    const alive = () => !stillAlive || !!stillAlive();
    const stop  = () => !alive();

    // E-quota: captured BEFORE the ensure below — whether THIS run paid the
    // profile query is part of what it cost.
    const profilesWereLoaded = allProfiles.length > 0;

    // Ensure profiles loaded — assignments name profiles, we need Ids.
    if (!allProfiles.length) {
      const pRes = await bg({ type: 'SF_QUERY_ALL', orgUrl: _orgUrl, sid: _sid,
        tooling: false, query: 'SELECT Id,Name FROM Profile ORDER BY Name' });
      if (!pRes.error && pRes.records) allProfiles = pRes.records;
    }

    // RECORD pages only. A Home / App / Flow page is activated another way that
    // this tool does not read — listing it here as "inactive, 0 users" (as the
    // scan did) was a claim nothing supported. The view says how many were left out.
    const allTargets = allPages.filter(p => p.Type === 'RecordPage').sort((a, b) =>
      (a.MasterLabel || '').localeCompare(b.MasterLabel || '')
    );
    // Only what an assignment change made out of date, when the rest of the last scan is still held
    const genAtStart = _wswGen, keepAtStart = _wswKeep;
    const reread = (keepAtStart && _wswDirty.size)
      ? lpWswRereadIds(allTargets, keepAtStart, _wswDirty, id => _lpEntityName(id) || id) : null;
    const targets = reread ? allTargets.filter(p => reread.has(p.Id)) : allTargets;
    // the rows of this run joined with the kept ones, in the list's order; stored only if nothing changed meanwhile
    const store = freshRows => {
      const out = reread ? lpWswMerge(allTargets, keepAtStart, freshRows) : freshRows;
      if (_wswGen === genAtStart) { _wswScan = out; _wswKeep = null; _wswDirty = new Set(); }
      return out;
    };
    if (!targets.length) {
      _wswScanCost = profilesWereLoaded ? 0 : 1;   // nothing to scan ≠ nothing was paid
      return store([]);
    }

    // Progress is per ITEM. The describe count is not knowable until every
    // page's metadata is in (a page's object can come from its Metadata
    // compound, not only from the list query), so the denominator starts at the
    // measured count of distinct objects in the list and is revised to the real
    // figure once Pass 1 has settled. lpScanPct floors the result so a revised
    // total can never make the number run backwards.
    let pagesDone = 0, objsDone = 0, pctFloor = 0;
    let itemsTotal = targets.length + new Set(
      targets.filter(p => p.EntityDefinitionId)
             .map(p => _lpEntityName(p.EntityDefinitionId) || p.EntityDefinitionId)
    ).size;
    const report = () => {
      if (!onProgress) return;
      pctFloor = lpScanPct(pagesDone + objsDone, itemsTotal, pctFloor);
      onProgress(pctFloor);
    };
    report();

    // ── Pass 1: every page's Tooling metadata, batched ───────────────────────
    const metaReads = await _lpBatchRead(
      targets.map(p => `services/data/v62.0/tooling/sobjects/FlexiPage/${encodeURIComponent(p.Id)}`),
      LP_SCAN_PAGE_CHUNK,
      {
        concurrency: LP_SCAN_CONCURRENCY,
        shouldStop:  stop,
        onProgress:  (done) => { pagesDone = done; report(); }
      }
    );
    if (!alive()) return null;   // navigated away

    // App default / app + record type + profile live in the Lightning apps' own
    // definitions (a FlexiPage's metadata has NO pageAssignments — read live
    // 2026-10-04; this scan read that missing key and so showed org defaults
    // only). One batched read of the apps answers every page.
    await ensureAppIndex();
    if (!alive()) return null;
    const appRowsOf = (devName, sobject) => {
      const out = [];
      for (const app of allApps) {
        const m = _appMeta.get(app.Id);
        if (m) out.push(...lpAppAssignments(appInfo(app), m, devName, sobject));
      }
      return out;
    };

    // Rows in INPUT order — the position of a page in this array is fixed here
    // and never inferred from anything the server sends back.
    const rows = targets.map((p, i) => {
      const r = metaReads[i];
      if (!r || !r.ok) {
        // An ABSENT slot is a page whose batch was never dispatched (the view was
        // navigated away from and then re-entered mid-run). It is not a failed
        // read and it is certainly not an empty one — the card says so.
        return { page: p, meta: null, assignments: [], orgDefaults: [], orgDefaultDebug: null,
                 scanError: r ? (r.error || 'unknown')
                              : 'the scan was interrupted before this page was read' };
      }
      const meta = r.body || {};
      // Use sobjectType from Metadata compound field first, then fall back to
      // EntityDefinitionId from the initial SOQL list — critical for custom Record
      // Pages where Metadata.sobjectType may return null.
      const sobjectType = meta.Metadata?.sobjectType || p.EntityDefinitionId || null;
      // The assignments are the truth (a FlexiPage has no publish status).
      // `app` carries the app's LABEL here — this view only displays it.
      const appAsg = appRowsOf(meta.FullName || p.DeveloperName, sobjectType)
        .map(a => ({ ...a, app: a.appLabel || a.app }));
      const pageStatus  = (appAsg.length ? 'active' : (p.PublishStatus || 'unassigned')).toLowerCase();
      return {
        page: p, meta,
        assignments: appAsg,
        orgDefaults: [], orgDefaultDebug: null,
        _devName:     meta.FullName || p.DeveloperName,
        _sobjectType: sobjectType,
        // Only SKIP the describe check when the page is explicitly Draft or
        // Obsolete. Unknown/null status (managed or recently-created pages)
        // still gets checked — same predicate as before, just hoisted.
        _wantsDescribe: !!(sobjectType && pageStatus !== 'draft' && pageStatus !== 'obsolete')
      };
    });

    // An assignment stores a profile by its METADATA name; the audience is
    // resolved by the name people know.
    await resolveProfileNames(rows.flatMap(r => r.assignments.map(a => a.profileFull)));
    if (!alive()) return null;
    for (const r of rows) for (const a of r.assignments) {
      if (a.kind === 'artp') a.profile = profileNameOfFull(a.profileFull) || a.profileFull;
    }

    // ── Pass 2: ONE describe per unique OBJECT ───────────────────────────────
    // 01I… ids are resolved to API names FIRST, in one chunked query for the
    // whole org rather than one query per page, because the dedupe key has to be
    // the resolved name: "01I5g000000XyzA" and "MyObj__c" are the same object
    // under two spellings and would otherwise be described twice.
    const rawDescTargets = rows.filter(r => r._wantsDescribe).map(r => r._sobjectType);
    // E-quota: the id-resolution query count is knowable only BEFORE the
    // resolution runs — measure it here for the cost record below.
    const pendingIdCount = _lpPendingEntityIds(rawDescTargets).length;
    await _lpResolveEntityNames(rawDescTargets, stop);
    if (!alive()) return null;

    const descKeys = rows.map(r =>
      r._wantsDescribe ? (_lpEntityName(r._sobjectType) || r._sobjectType) : null
    );
    const plan = lpDescribePlan(descKeys);
    itemsTotal = targets.length + plan.describes;   // measured, replaces the estimate
    report();

    // E-quota: this run's cost, recorded through the SAME plan function the
    // pre-run estimate uses — but with measured inputs (real page count, the
    // real post-Pass-1 describe keys), so the "used ≈N" the view prints is
    // arithmetic over what actually happened, not a re-quote of the guess.
    _wswScanCost = lpAssignmentsScanPlan({
      pages: targets.length,
      describeKeys: descKeys,
      pendingEntityIds: pendingIdCount,
      profilesLoaded: profilesWereLoaded,
      pageChunk:   LP_SCAN_PAGE_CHUNK,
      descChunk:   LP_SCAN_DESC_CHUNK,
      entityChunk: LP_ENTITY_CHUNK
    }).calls;

    // One timestamp for the whole run: the cache-buster's job is "not a response
    // cached from before this scan started", not "different from the last item".
    const bust = Date.now();
    const descReads = await _lpBatchRead(
      plan.targets.map(k => `services/data/v62.0/sobjects/${encodeURIComponent(k)}/describe/?_=${bust}`),
      LP_SCAN_DESC_CHUNK,
      {
        concurrency: LP_SCAN_CONCURRENCY,
        shouldStop:  stop,
        onProgress:  (done) => { objsDone = done; report(); }
      }
    );
    if (!alive()) return null;

    // ── Assemble ─────────────────────────────────────────────────────────────
    // One describe answers every page on that object: the per-page verdict is
    // replayed from the shared payload by the same pure function the single-page
    // detail view uses, so the two can never disagree.
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const t = plan.byIndex[i];
      if (t < 0) continue;    // no describe applies — page keeps orgDefaultDebug null

      const read = descReads[t];
      const descRes = (read && read.ok)
        ? read.body
        : { error: (read && read.error) || 'describe not read' };

      let out = lpOrgDefaultsFromDescribe(descRes, r.page.Id, r._devName, allPages);
      if (!out.conclusive && _actionOverrideSupported) {
        // The describe settled nothing and this org still has the ActionOverride
        // SOQL strategy available. That path is per-page by nature, so pay for it
        // per page rather than duplicate it here (in practice unreachable — the
        // flag is permanently false, see its declaration).
        const defaults = await fetchCustomObjectOrgDefaults(r._sobjectType, r._devName, r.page.Id);
        out = { defaults, log: _orgDefaultDebug, conclusive: !_orgDefaultDebug };
      } else if (!out.conclusive) {
        out.log.strategy1Skipped = 'ActionOverride not supported in this org';
      }

      // The org default joins the app-level assignments read above.
      r.orgDefaults = out.defaults;
      for (const co of out.defaults) r.assignments.push({ ...co, kind: 'org' });
      // Salesforce enforces: a page can only be an org default while Active.
      // Unconditionally set status to Active when org-default is confirmed —
      // this corrects stale Tooling API data without any extra round-trip.
      if (out.defaults.length > 0) {
        r.page = { ...r.page, PublishStatus: 'Active' };
        syncPageStatus(r.page.Id, 'Active');
      }
      // Debug is attached PER ROW, from that row's own verdict. It used to be
      // read back off the module-level _orgDefaultDebug after each await, which
      // is why the old code needed a guard against a page inheriting the
      // previous page's debug data.
      r.orgDefaultDebug = out.conclusive ? null : out.log;
    }

    // Assigned through an app only (nobody's org default) is ACTIVE too.
    for (const r of rows) {
      if (r.assignments.length > 0 && String(r.page.PublishStatus || '').toLowerCase() !== 'active') {
        r.page = { ...r.page, PublishStatus: 'Active' };
        syncPageStatus(r.page.Id, 'Active');
      }
    }

    pagesDone = targets.length;
    objsDone  = plan.describes;
    report();

    const pageDataArr = rows.map(r => ({
      page: r.page, meta: r.meta, assignments: r.assignments,
      orgDefaults: r.orgDefaults, orgDefaultDebug: r.orgDefaultDebug,
      ...(r.scanError ? { scanError: r.scanError } : {})
    }));
    return store(pageDataArr);
  }

  // Object bucket for a scanned page. Record pages group by their object so the
  // org-default subtraction only ever compares assignments that actually compete.
  // Pages with no object (Home / App / Utility Bar) get their own private bucket.
  function lpObjectKeyOf(d) {
    const raw   = d?.meta?.Metadata?.sobjectType || d?.page?.EntityDefinitionId || null;
    const named = raw ? (_lpEntityName(raw) || raw) : null;
    return named || `__page:${d?.page?.Id || ''}`;
  }

  // object key → [{ page, assignment }] for ACTIVE pages only.
  // A Draft/Obsolete page is shown to nobody, so its assignments must not
  // subtract anyone from another page's org-default audience.
  function lpBuildObjectIndex(pageDataArr) {
    const idx = new Map();
    for (const d of (pageDataArr || [])) {
      const st = (d.page?.PublishStatus || ((d.assignments || []).length ? 'active' : 'unassigned')).toLowerCase();
      if (st !== 'active') continue;
      const key = lpObjectKeyOf(d);
      if (!idx.has(key)) idx.set(key, []);
      const bucket = idx.get(key);
      for (const a of (d.assignments || [])) bucket.push({ page: d.page, assignment: a });
    }
    return idx;
  }

  function lpProfileIdByName(name) {
    const n = String(name || '').toLowerCase();
    const rec = allProfiles.find(p => (p.Name || '').toLowerCase() === n);
    return rec ? rec.Id : null;
  }

  // Resolve every profile named by any assignment to its active users.
  // Two queries per 100 profiles:
  //   • GROUP BY ProfileId  → EXACT per-profile counts (never capped)
  //   • the user rows       → the sample list we can actually display (capped)
  // Plus one COUNT() for the org-wide active-user denominator.
  async function ensureAudience(pageDataArr) {
    // kept for the session, unless an assignment now names a profile it was never asked about: a profile first
    // assigned after the counts were read had no users in "Who sees what?" until a refresh (review 2026-12-22)
    if (_lpAudience && !lpAudienceLacks(_lpAudience, pageDataArr)) return _lpAudience;
    _lpAudience = null;

    const out = {
      byProfile: {},        // lowercased profile name → [User] (null = profile not in org)
      countByProfile: {},   // lowercased profile name → exact active-user count
      missingProfiles: [],
      totalActive: null,
      capped: false,
      cap: LP_USER_CAP,
      error: null,
      countError: null,
      groupError: null
    };

    const names = new Set();
    for (const d of (pageDataArr || [])) {
      for (const a of (d.assignments || [])) {
        if (a && a.profile) names.add(String(a.profile));
      }
    }
    out.asked = [...names].map(n => n.toLowerCase());

    const idByName = new Map();
    const nameById = new Map();
    for (const n of names) {
      const id = lpProfileIdByName(n);
      if (id) {
        idByName.set(n, id);
        // Index under both the 18- and 15-char forms: the aggregate query can
        // come back with either casing/length depending on API version.
        nameById.set(id, n);
        nameById.set(String(id).substring(0, 15), n);
        out.byProfile[n.toLowerCase()] = [];
      } else {
        out.missingProfiles.push(n);
        out.byProfile[n.toLowerCase()] = null;
      }
    }

    // Org-wide denominator for the org-default rows.
    const cRes = await bg({ type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
      query: 'SELECT COUNT() FROM User WHERE IsActive = true', _silentError: true });
    if (cRes && !cRes.error && typeof cRes.totalSize === 'number') out.totalActive = cRes.totalSize;
    else out.countError = cRes?.error || 'COUNT() returned no total';

    const ids = [...idByName.values()];
    let pulled = 0;
    for (let i = 0; i < ids.length; i += 100) {
      const chunk   = ids.slice(i, i + 100);
      const inList  = chunk.map(x => lpSoqlLit(x)).join(',');

      // Exact counts (aggregate — unaffected by the row cap below).
      const gRes = await bg({ type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
        query: `SELECT ProfileId, COUNT(Id) cnt FROM User ` +
               `WHERE IsActive = true AND ProfileId IN (${inList}) GROUP BY ProfileId`,
        _silentError: true });
      if (gRes?.error) {
        out.groupError = gRes.error;
      } else {
        for (const g of (gRes?.records || [])) {
          const nm = nameById.get(g.ProfileId) || nameById.get(String(g.ProfileId || '').substring(0, 15));
          if (nm) out.countByProfile[nm.toLowerCase()] = Number(g.cnt) || 0;
        }
      }

      // The displayable rows.
      const remaining = LP_USER_CAP - pulled;
      if (remaining <= 0) { out.capped = true; continue; }
      const res = await bg({ type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
        query: `SELECT Id,Name,Username,Profile.Name FROM User ` +
               `WHERE IsActive = true AND ProfileId IN (${inList}) ` +
               `ORDER BY Name LIMIT ${remaining}` });
      if (res?.error) { out.error = res.error; break; }
      const recs = res?.records || [];
      pulled += recs.length;
      if (recs.length >= remaining) out.capped = true;
      for (const u of recs) {
        const pn = String(u.Profile?.Name || '').toLowerCase();
        if (!Array.isArray(out.byProfile[pn])) out.byProfile[pn] = [];
        out.byProfile[pn].push(u);
      }
    }

    // Seed the legacy per-profile cache only when the pull was complete —
    // caching a truncated list would make later "show users" views silently wrong.
    if (!out.capped && !out.error) {
      for (const [n, id] of idByName) {
        const lst = out.byProfile[n.toLowerCase()];
        if (Array.isArray(lst)) profileUserCache[id] = lst;
      }
    }

    _lpAudience = out;
    return out;
  }

  function lpProfileAudience(audience, profileName) {
    const key   = String(profileName || '').toLowerCase();
    const users = audience?.byProfile?.[key];
    const exact = audience?.countByProfile?.[key];
    const resolved = Array.isArray(users);
    return {
      resolved,
      users: resolved ? users : [],
      count: (typeof exact === 'number') ? exact : (resolved ? users.length : null),
      exact: typeof exact === 'number'
    };
  }

  // Sum of active users across a list of profile names.
  // exact=false when any profile could not be resolved or had no exact count —
  // the caller must then refuse to print a number rather than print a guess.
  function lpSumProfileCounts(audience, profileNames) {
    let total = 0, exact = true, reason = '';
    for (const n of (profileNames || [])) {
      const a = lpProfileAudience(audience, n);
      if (!a.resolved)   { exact = false; reason = `profile "${n}" not found in this org`; continue; }
      if (!a.exact)      { exact = false; reason = `no exact user count for profile "${n}"`; }
      total += (a.count || 0);
    }
    return { count: total, exact, reason };
  }

  // Plain user rows: name · username · profile. `total` is the true count when
  // known so the "and N more" line is honest about what is being hidden.
  function lpUserRowsHtml(users, total, note) {
    const list  = users || [];
    const shown = list.slice(0, LP_USER_SHOW);
    const real  = (typeof total === 'number') ? total : list.length;
    if (!real) return `<span style="font-size:11px;color:var(--subtext)">No active users.</span>`;
    let inner = shown.map(u =>
      `<div style="font-size:11px;padding:1px 0;display:flex;gap:6px;flex-wrap:wrap">` +
        `<span style="font-weight:600">${esc(u.Name)}</span>` +
        `<span style="color:var(--subtext)">${esc(u.Username)}</span>` +
        `<span style="color:var(--subtext)">· ${esc(u.Profile?.Name || 'unknown profile')}</span>` +
      `</div>`).join('');
    const more = real - shown.length;
    if (more > 0) {
      inner += `<div style="font-size:11px;color:var(--subtext);padding-top:3px">…and ${more} more (only the first ${shown.length} by name are listed)</div>`;
    }
    if (note) inner += `<div style="font-size:10px;color:var(--subtext);padding-top:3px">${esc(note)}</div>`;
    return inner;
  }

  function lpUsersBlockHtml(users, exactCount, note) {
    const real = (typeof exactCount === 'number') ? exactCount : (users || []).length;
    if (!real) return `<div style="font-size:11px;color:var(--subtext);padding:1px 0 1px 18px">No active users on this profile.</div>`;
    return `<details style="margin:2px 0 2px 18px">
      <summary style="cursor:pointer;font-size:11px;color:#0176d3">Show ${real} user${real !== 1 ? 's' : ''}</summary>
      <div style="padding:3px 0 3px 8px;border-left:2px solid rgba(128,128,128,.35);max-height:220px;overflow:auto">
        ${lpUserRowsHtml(users, exactCount, note)}
      </div></details>`;
  }

  // Up-front honesty panel: what these numbers do and do NOT account for.
  function lpAudienceCaveatHtml(audience, pageDataArr) {
    const bits = [];
    const failed = (pageDataArr || []).filter(d => d.scanError);
    if (failed.length) {
      bits.push(`<span style="color:#c0392b">${failed.length} page${failed.length !== 1 ? 's' : ''} could not be read from the Tooling API — their assignments are unknown, so every number below may be missing users those pages capture.</span>`);
    }
    bits.push('Counts are <strong>active users only</strong>. Inactive pages are shown to nobody, so their rows read 0.');
    bits.push('<strong>App visibility per profile is not queried</strong> — an “App + Profile” row is an upper bound (only the users who actually have that app see the page there), and an “App default” row cannot be resolved to a user list at all.');
    bits.push('Precedence used: <em>App + Record Type + Profile</em> &gt; <em>App + Profile</em> &gt; <em>App default</em> &gt; <em>Profile</em> &gt; <em>Org default</em>.');
    if (audience?.totalActive == null) {
      bits.push(`<span style="color:#c0392b">Org-wide active-user count unavailable (${esc(audience?.countError || 'unknown error')}) — org-default rows cannot show a number.</span>`);
    } else {
      bits.push(`Org has <strong>${audience.totalActive}</strong> active users.`);
    }
    if (audience?.capped) {
      bits.push(`<span style="color:var(--warning)">User lists were capped at ${LP_USER_CAP} rows — per-profile <em>counts</em> stay exact (aggregate query), but the expandable lists are samples.</span>`);
    }
    if (audience?.groupError) {
      bits.push(`<span style="color:var(--warning)">Exact per-profile counts unavailable (${esc(audience.groupError)}) — falling back to the length of the fetched sample, which may undercount.</span>`);
    }
    if (audience?.missingProfiles?.length) {
      bits.push(`<span style="color:#c0392b">${audience.missingProfiles.length} assigned profile${audience.missingProfiles.length !== 1 ? 's are' : ' is'} not present in this org and could not be resolved: ${esc(audience.missingProfiles.slice(0, 8).join(', '))}${audience.missingProfiles.length > 8 ? '…' : ''}.</span>`);
    }
    return `<details style="margin:0 0 8px;border:1px solid rgba(128,128,128,.35);border-radius:4px;padding:4px 8px">
      <summary style="cursor:pointer;font-size:11px;font-weight:600">ℹ️ How these user counts are worked out (and what they can't tell you)</summary>
      <ul style="margin:6px 0 2px 16px;padding:0;font-size:10px;line-height:1.5;color:var(--subtext)">
        ${bits.map(b => `<li style="margin-bottom:3px">${b}</li>`).join('')}
      </ul></details>`;
  }

  // Users who fall through to an org default: every active user EXCEPT those on
  // a profile that already has its own app-independent assignment for the same
  // object. Fetched on demand (one query per expander).
  async function fetchOrgDefaultUsers(excludeProfileIds) {
    const ids  = (excludeProfileIds || []).filter(Boolean);
    const where = ['IsActive = true'];
    if (ids.length) where.push(`ProfileId NOT IN (${ids.map(x => lpSoqlLit(x)).join(',')})`);
    const clause = where.join(' AND ');

    const cRes = await bg({ type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
      query: `SELECT COUNT() FROM User WHERE ${clause}`, _silentError: true });
    const total = (cRes && !cRes.error && typeof cRes.totalSize === 'number') ? cRes.totalSize : null;

    const res = await bg({ type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
      query: `SELECT Id,Name,Username,Profile.Name FROM User WHERE ${clause} ORDER BY Name LIMIT ${LP_USER_SHOW}` });
    if (res?.error) return { users: [], total, capped: false, error: res.error };
    const users = res.records || [];
    return { users, total, capped: total != null && total > users.length, error: null };
  }

  // ══════════════════════════════════════════════════════════
  // N3 — reverse lens: pick a user → which page do they get, and why
  // ══════════════════════════════════════════════════════════
  async function openUserLens() {
    const content = document.getElementById('lpContent');
    if (!content) return;
    content.className = 'lp-content lp-content--detail';
    content.innerHTML = `
      <div class="lp-detail-hdr" id="lpDetailHeader">
        <button class="lp-back-btn" id="lpBackBtn">‹ Back</button>
        <div class="lp-detail-title">
          <div class="lp-detail-name">What does a user see?</div>
          <div class="lp-detail-sub"><span>Pick a user → the page they get per object, and which assignment rule won</span></div>
        </div>
      </div>
      <div id="lpDetailBody" class="lp-detail-body">
        <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px">
          <input class="search-input" id="lpUlSearch" placeholder="🔍 Search users by name or username…" autocomplete="off" style="flex:1">
          <button class="btn btn-secondary btn-sm" id="lpUlSearchBtn">Search</button>
        </div>
        <div id="lpUlList">${sftkCat('Loading users…')}</div>
      </div>`;
    document.getElementById('lpBackBtn').addEventListener('click', () => renderPageList());

    const run = () => loadLensUsers(document.getElementById('lpUlSearch')?.value || '');
    document.getElementById('lpUlSearchBtn').addEventListener('click', run);
    document.getElementById('lpUlSearch').addEventListener('keydown', ev => {
      if (ev.key === 'Enter') run();
    });
    loadLensUsers('');
  }

  // Searchable, click-to-select user list (same click-a-row pattern as the page list).
  async function loadLensUsers(term) {
    const listEl = document.getElementById('lpUlList');
    if (!listEl) return;
    listEl.innerHTML = sftkCat('Loading users…');

    const t = String(term || '').trim();
    const where = ['IsActive = true'];
    if (t) {
      const like = lpSoqlLike(t);
      where.push(`(Name LIKE ${like} OR Username LIKE ${like})`);
    }
    const clause = where.join(' AND ');

    const cRes = await bg({ type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
      query: `SELECT COUNT() FROM User WHERE ${clause}`, _silentError: true });
    const total = (cRes && !cRes.error && typeof cRes.totalSize === 'number') ? cRes.totalSize : null;

    const res = await bg({ type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
      query: `SELECT Id,Name,Username,ProfileId,Profile.Name FROM User WHERE ${clause} ` +
             `ORDER BY Name LIMIT ${LP_LENS_USER_CAP}` });
    if (!document.getElementById('lpUlList')) return;
    if (res?.error) {
      const fe = sftkFriendlyError(res.error);
      listEl.innerHTML = sftkCat(`Could not load users: ${esc(fe.message + (fe.hint ? ' — ' + fe.hint : ''))}`, true);
      return;
    }
    const users = res.records || [];
    if (!users.length) {
      listEl.innerHTML = `<div class="lp-empty-sm">No active user matches “${esc(t)}”.</div>`;
      return;
    }

    const capped = (total != null && total > users.length) || users.length >= LP_LENS_USER_CAP;
    let html = '';
    if (capped) {
      html += `<div style="font-size:10px;color:var(--warning);padding:2px 0 6px">Showing the first ${users.length}${total != null ? ` of ${total}` : ''} matching active users — narrow the search to reach the rest.</div>`;
    } else {
      html += `<div style="font-size:10px;color:var(--subtext);padding:2px 0 6px">${users.length} active user${users.length !== 1 ? 's' : ''}.</div>`;
    }
    for (const u of users) {
      html += `<div class="lp-row" data-uid="${esc(u.Id)}">
        <div class="lp-row-info">
          <span class="lp-row-name">${esc(u.Name)}</span>
          <span class="lp-obj-tag">${esc(u.Profile?.Name || 'no profile')}</span>
          <span style="font-size:10px;color:var(--subtext);margin-left:6px">${esc(u.Username)}</span>
        </div>
        <span class="lp-row-arrow">›</span>
      </div>`;
    }
    listEl.innerHTML = html;
    listEl.querySelectorAll('.lp-row').forEach(row => {
      row.addEventListener('click', () => {
        const u = users.find(x => x.Id === row.dataset.uid);
        if (u) renderUserLens(u);
      });
    });
  }

  // For one user: every object that has an active Lightning page assignment,
  // and which page wins in each app / record-type context — naming the rule.
  async function renderUserLens(user) {
    const body = document.getElementById('lpDetailBody');
    if (!body) return;
    body.innerHTML = sftkCat('Scanning page assignments…');

    const scan = await scanAllPageAssignments(
      pct => { const b = document.getElementById('lpDetailBody'); if (b) b.innerHTML = sftkCat(`Scanning page assignments… ${pct}%`); },
      () => !!document.getElementById('lpDetailBody')
    );
    if (scan === null) return;
    const bodyEl = document.getElementById('lpDetailBody');
    if (!bodyEl) return;

    const profileName = user.Profile?.Name || '';
    const objIndex    = lpBuildObjectIndex(scan);
    const pageById    = new Map();
    for (const d of scan) pageById.set(d.page.Id, d.page);

    let html = `<div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;margin-bottom:6px">
      <button class="btn btn-secondary btn-sm" id="lpUlBack">‹ Pick another user</button>
      <strong>${esc(user.Name)}</strong>
      <span style="font-size:11px;color:var(--subtext)">${esc(user.Username)}</span>
      <span class="lp-obj-tag">${esc(profileName || 'no profile')}</span>
    </div>`;

    if (!profileName) {
      html += `<div style="font-size:11px;color:#c0392b;padding:4px 0">This user record has no readable Profile name, so profile-scoped assignments cannot be matched. Only org defaults below are reliable.</div>`;
    }

    html += `<div style="font-size:10px;color:var(--subtext);border:1px solid rgba(128,128,128,.35);border-radius:4px;padding:5px 8px;margin-bottom:8px;line-height:1.5">
      <strong>What this can and cannot tell you.</strong>
      Only <strong>active</strong> Lightning pages are considered — a draft page reaches nobody.
      Rows are generated for every app and record type <em>named by an assignment</em> on that object;
      we do <strong>not</strong> query which apps this user's profile can open, nor which record types they can access,
      so an “inside app X” row only applies if they actually have app X.
      Permission-set-based page overrides are not part of the FlexiPage assignment model and are not shown.
      Precedence: App + Record Type + Profile &gt; App + Profile &gt; App default &gt; Profile &gt; Org default.
    </div>`;

    const scanFailed = scan.filter(d => d.scanError);
    if (scanFailed.length) {
      html += `<div style="font-size:10px;color:#c0392b;padding:0 0 6px">⚠ ${scanFailed.length} page${scanFailed.length !== 1 ? 's' : ''} could not be read from the Tooling API (${esc(scanFailed.slice(0, 4).map(d => d.page.MasterLabel || d.page.Id).join(', '))}${scanFailed.length > 4 ? '…' : ''}). If one of them carries a more specific assignment for this user, the winner shown below is wrong.</div>`;
    }

    const keys = [...objIndex.keys()].sort((a, b) => a.localeCompare(b));
    let rendered = 0;
    let ctxBudget = LP_CTX_CAP;
    let ctxTruncated = false;

    for (const key of keys) {
      const entries     = objIndex.get(key) || [];
      const assignments = entries.map(e => ({ ...e.assignment, _pageId: e.page.Id, _pageLabel: e.page.MasterLabel || e.page.DeveloperName || e.page.Id }));
      if (!assignments.length) continue;

      // Contexts worth evaluating: every app / record type / form factor that
      // some assignment on this object actually names, plus the "none" case.
      const apps = [null, ...new Set(assignments.map(a => a.app).filter(Boolean))];
      const rts  = [null, ...new Set(assignments.map(a => a.recordType).filter(Boolean))];
      const ffs  = [...new Set(assignments.map(a => a.formFactor || 'Large'))];
      if (!ffs.length) ffs.push('Large');

      const rows = [];
      for (const ff of ffs) {
        for (const app of apps) {
          for (const rt of rts) {
            if (ctxBudget <= 0) { ctxTruncated = true; break; }
            ctxBudget--;
            const r = lpResolveWinner(assignments, { profile: profileName, app, recordType: rt, formFactor: ff });
            rows.push({ ff, app, rt, r });
          }
          if (ctxBudget <= 0) break;
        }
        if (ctxBudget <= 0) break;
      }

      if (!rows.length) continue;   // budget ran out before this object

      const objLabel = key.startsWith('__page:')
        ? (pageById.get(key.slice(7))?.MasterLabel || 'Page with no object')
        : key;

      // Collapse identical outcomes — most contexts resolve to the same page
      // for the same reason, and one line per combination is unreadable noise.
      const groups = new Map();
      for (const row of rows) {
        const winKey = row.r.winner ? (row.r.winner._pageId || row.r.winner._pageLabel || '') : '(none)';
        const k = `${winKey}|${row.r.scope}|${row.r.reason}`;
        if (!groups.has(k)) groups.set(k, { r: row.r, contexts: [] });
        groups.get(k).contexts.push(row);
      }

      let rowsHtml = '';
      for (const g of groups.values()) {
        const r = g.r;
        const ctxLabels = g.contexts.map(({ ff, app, rt }) => [
          ff === 'Small' ? '📱 Mobile' : '🖥 Desktop',
          app ? `⚡ ${esc(app)}` : 'any app',
          rt ? `RT ${esc(rt)}` : 'any record type'
        ].join(' · '));
        const ctxTxt = ctxLabels.slice(0, 6).join('<br>') +
          (ctxLabels.length > 6 ? `<br>+${ctxLabels.length - 6} more combination${ctxLabels.length - 6 !== 1 ? 's' : ''}` : '');
        const winTxt = r.winner
          ? `<strong>${esc(r.winner._pageLabel || '')}</strong> <span class="lp-obj-tag">${esc(r.scope)}</span>`
          : `<span style="color:var(--subtext)">Salesforce standard page (no assignment matches)</span>`;
        rowsHtml += `<div style="padding:4px 0;border-top:1px solid rgba(128,128,128,.2)">
          <div style="font-size:11px">${winTxt}</div>
          <div style="font-size:10px;color:var(--subtext);padding-top:2px">${ctxTxt}</div>
          <div style="font-size:10px;color:var(--subtext);padding-top:2px"><strong>Why:</strong> ${esc(r.reason)}</div>`;
        if (r.beaten.length) {
          rowsHtml += `<div style="font-size:10px;color:var(--subtext);padding-top:2px">Beat: ${
            r.beaten.slice(0, 4).map(b => `${esc(b.assignment._pageLabel || '')} <em>(${esc(b.scope)}, specificity ${b.rank})</em>`).join('; ')
          }${r.beaten.length > 4 ? `; +${r.beaten.length - 4} more` : ''}.</div>`;
        }
        rowsHtml += `</div>`;
      }

      html += `<div class="lp-wsw-card">
        <div class="lp-wsw-card-hdr">
          <span class="lp-wsw-page-name">${esc(objLabel)}</span>
          <span class="lp-wsw-type">${groups.size} outcome${groups.size !== 1 ? 's' : ''} across ${rows.length} combination${rows.length !== 1 ? 's' : ''}</span>
        </div>
        <div class="lp-wsw-card-body">${rowsHtml}</div>
      </div>`;
      rendered++;
    }

    if (!rendered && !ctxTruncated) {
      html += `<div class="lp-empty-sm">No active Lightning page carries any assignment in this org — every object falls back to the Salesforce standard page.</div>`;
    }
    if (ctxTruncated) {
      html += `<div style="font-size:10px;color:var(--warning);padding:6px 0">⚠ Stopped after ${LP_CTX_CAP} app × record-type × form-factor combinations — later objects are incomplete. Use “Who sees what?” for the full assignment inventory.</div>`;
    }

    bodyEl.innerHTML = html;
    document.getElementById('lpUlBack')?.addEventListener('click', () => openUserLens());
  }

  // ── Lightning apps, and the assignments each one holds ─────
  // Where a record page's app-level assignments REALLY live (proved by CLI on
  // trailheads5, 2026-10-04 — the tool had this wrong in four ways and no
  // app-level assignment it wrote had ever been accepted):
  //   • an App Default is an entry of CustomApplication.actionOverrides;
  //     App + Record Type + Profile is an entry of .profileActionOverrides
  //     (an entry there without a profile is refused: "Required field profile");
  //   • the profile is written by its METADATA name ("Admin", "Standard"), not
  //     the name people see — the display name is INVALID_CROSS_REFERENCE_KEY;
  //   • the record type is written as Object.DeveloperName;
  //   • a Tooling PATCH MERGES the two override lists (an entry that is left
  //     out stays; an entry is removed by sending type "Default" for its slot)
  //     while every other field of the app is REPLACED — so a PATCH carries the
  //     app's whole current definition plus only the changed entry;
  //   • FlexiPage.Metadata has NO pageAssignments: a page's app-level
  //     assignments can only be read from the apps themselves.
  // So the apps are read from CustomApplication (the record that is written),
  // and their definitions are kept for the session as the assignment index.
  async function ensureApps() {
    if (allApps.length > 0) return;
    const r = await bg({ type: 'SF_QUERY_ALL', orgUrl: _orgUrl, sid: _sid, tooling: true, _suppressError: true,
      query: "SELECT Id, DeveloperName, NamespacePrefix, Label FROM CustomApplication WHERE UiType = 'Lightning' ORDER BY Label" });
    if (!r || r.error) { _appListErr = (r && r.error) || 'no answer'; return; }
    _appListErr = null;
    allApps = (r.records || []).map(a => ({
      Id: a.Id, DeveloperName: a.DeveloperName, NamespacePrefix: a.NamespacePrefix || '',
      MasterLabel: a.Label || a.DeveloperName,
    }));
  }

  // Every Lightning app's definition, read once (batched) and kept. A failed
  // read is remembered as a reason: the page's app assignments are then
  // UNKNOWN, never "none".
  async function ensureAppIndex(onProgress) {
    await ensureApps();
    if (_appListErr) { _appIndexErr = `the list of Lightning apps could not be read (${_appListErr})`; return; }
    const todo = allApps.filter(a => !_appMeta.has(a.Id));
    if (todo.length) {
      const res = await _lpBatchRead(
        todo.map(a => `services/data/v62.0/tooling/sobjects/CustomApplication/${a.Id}`),
        LP_SCAN_PAGE_CHUNK, { onProgress });
      res.forEach((r, i) => { if (r && r.ok && r.body && r.body.Metadata) _appMeta.set(todo[i].Id, r.body.Metadata); });
    }
    const missing = allApps.filter(a => !_appMeta.has(a.Id));
    _appIndexErr = missing.length
      ? `${missing.length} of ${allApps.length} Lightning app(s) could not be read (${missing.slice(0, 3).map(a => a.MasterLabel).join(', ')}${missing.length > 3 ? '…' : ''})`
      : null;
  }
  // One app, read fresh — before a write (its whole definition travels with
  // the PATCH) and after it (the re-read that judges the write).
  async function refreshApp(appId) {
    const r = await bg({ type: 'SF_TOOLING_GET', orgUrl: _orgUrl, sid: _sid, _suppressError: true, sobject: 'CustomApplication', id: appId });
    if (!r || r.error || !r.Metadata) throw new Error((r && r.error) || 'the app’s definition was not returned');
    _appMeta.set(appId, r.Metadata);
    return r.Metadata;
  }
  const appInfo = a => ({ id: a.Id, name: a.DeveloperName, label: a.MasterLabel });

  // A profile's METADATA name (what an assignment stores). One Tooling query
  // per profile — FullName is only returned for a single row.
  async function profileFullName(profileId) {
    if (_profFullById.has(profileId)) return _profFullById.get(profileId);
    const r = await bg({ type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: true, _suppressError: true,
      query: `SELECT Id, FullName FROM Profile WHERE Id = '${profileId}'` });
    if (r && r.error) throw new Error(r.error);
    const full = r && r.records && r.records[0] && r.records[0].FullName;
    if (!full) throw new Error('Salesforce did not return the profile’s metadata name');
    _profFullById.set(profileId, full);
    return full;
  }
  // The name people know, for a metadata name — or null when it is not known yet.
  function profileNameOfFull(full) {
    if (!full) return null;
    const low = String(full).toLowerCase();
    for (const [id, f] of _profFullById) {
      if (String(f).toLowerCase() === low) { const p = allProfiles.find(x => x.Id === id); if (p) return p.Name; }
    }
    let dec = String(full);
    try { dec = decodeURIComponent(dec); } catch (_) { /* not encoded */ }
    const p = allProfiles.find(x => String(x.Name).toLowerCase() === dec.toLowerCase());
    return p ? p.Name : null;
  }
  // A custom profile's metadata name IS its name; a standard one's is not
  // ("Admin" = System Administrator). When an assignment names a profile that
  // matches no profile by name, read the standard profiles' metadata names —
  // once, batched.
  async function resolveProfileNames(fulls) {
    const unknown = (fulls || []).filter(f => f && !profileNameOfFull(f));
    if (!unknown.length || _stdProfilesRead) return;
    _stdProfilesRead = true;
    const q = await bg({ type: 'SF_QUERY_ALL', orgUrl: _orgUrl, sid: _sid, tooling: false, _suppressError: true,
      query: 'SELECT ProfileId FROM PermissionSet WHERE IsOwnedByProfile = true AND IsCustom = false' });
    if (!q || q.error) return;
    const ids = [...new Set((q.records || []).map(r => r.ProfileId).filter(Boolean))].filter(id => !_profFullById.has(id));
    const res = await _lpBatchRead(
      ids.map(id => `services/data/v62.0/tooling/query/?q=${encodeURIComponent(`SELECT Id, FullName FROM Profile WHERE Id = '${id}'`)}`), 25);
    res.forEach((r, i) => {
      const full = r && r.ok && r.body && r.body.records && r.body.records[0] && r.body.records[0].FullName;
      if (full) _profFullById.set(ids[i], full);
    });
  }

  // ── Org-default assignment detection ─────────────────────
  // Org-default FlexiPage assignments are stored as ActionOverride records (one per
  // formFactor) and in CustomObject.actionOverrides — NOT in FlexiPage.pageAssignments.
  // The Tooling API's pageAssignments field aggregates only assignments made through
  // the FlexiPage path; CustomObject-based org defaults (our activation mechanism)
  // are invisible to it.
  //
  // Strategy:
  //   1. Query Tooling API ActionOverride — direct, single query, works for any object.
  //   2. Fallback: read CustomObject Metadata compound (works for custom objects,
  //      may not work for standard objects like Contact).
  //
  // Returns an array of synthetic assignment objects {formFactor, default:true} or [].
  // Debug log — surfaced in UI when page shows Draft but strategies all fail
  let _orgDefaultDebug = null;

  // pageId: FlexiPage record Id (15 or 18 char) — used to match describe actionOverrides
  //         and ActionOverride.Content (which can be either devName or pageId depending on org)
  // Set by fetchCustomObjectOrgDefaults: null when the probe answered (even
  // with nothing), the reason when it could not — the detail tells the two
  // apart (live 2026-09-23: a page with no assignment read "Unknown … could
  // not determine assignments", which an admin reads as a broken tool).
  let _lpProbeFailed = null;
  async function fetchCustomObjectOrgDefaults(sObjectType, devName, pageId = null) {
    _lpProbeFailed = null;
    if (!sObjectType || !devName) return [];
    _orgDefaultDebug = null;
    const log = {};
    // devName from FullName may be 'ObjectName-DevName'; keep both the full and
    // short (post-hyphen) lowercase forms. Function-scoped so every matching
    // strategy below (perm-set, ActionOverride) can use them — a later strategy
    // referenced these out of an earlier block's scope (caught by no-undef).
    const devNameLower = devName.toLowerCase();
    const devNameShort = devNameLower.includes('-')
      ? devNameLower.split('-').slice(1).join('-')
      : devNameLower;

    try {
      // ── Strategy 0: sObject describe — most reliable (direct live read) ───────
      // GET /services/data/v62.0/sobjects/{SObjectType}/describe/ returns
      // actionOverrides[{name, type, formFactor, pageId}] showing the CURRENT
      // active FlexiPage for each action + formFactor.
      //
      // The MATCHING is lpOrgDefaultsFromDescribe (column 0, unit-tested) — the
      // same function the whole-org scan replays against its ONE describe per
      // object. Two copies of this ID-matching would be two places for the
      // 15/18-char and casing rules to drift apart.
      //
      // The `?_=` cache-buster is load-bearing, not cargo: this module deploys
      // org-default changes and then reads them straight back, so a describe
      // served from Chrome's HTTP cache would report the pre-deploy state. See
      // the long note on scanAllPageAssignments.
      try {
        // Resolve a 01I… custom-object id to its API name before describing.
        // Free after the scan has run — _lpEntityNames memoizes for the org.
        await _lpResolveEntityNames([sObjectType]);
        const descApiName = _lpEntityName(sObjectType) || sObjectType;
        const descRes = await bg({
          type: 'SF_REST_GET', orgUrl: _orgUrl, sid: _sid,
          path: `services/data/v62.0/sobjects/${descApiName}/describe/?_=${Date.now()}`
        });
        // bg() answers { error } and never throws — the catch below could not fire, so a describe that FAILED read
        // "Not assigned" (QA 2026-11-11). Said as a failed probe: the page's status is then "unknown", not "unassigned".
        if (!descRes || descRes.error) _lpProbeFailed = String((descRes && descRes.error) || 'no answer');
        const verdict = lpOrgDefaultsFromDescribe(descRes, pageId, devName, allPages);
        Object.assign(log, verdict.log);
        if (verdict.conclusive) {
          // Either this page IS the org default, or the describe named a
          // DIFFERENT page and is authoritative about it. Both are successful
          // determinations, so no warning is surfaced and Strategy 1 is skipped
          // (its SOQL is redundant here and 400s noisily in some orgs).
          _orgDefaultDebug = null;
          return verdict.defaults;
        }
        // Not conclusive — fall through to Strategy 1.
      } catch (descErr) {
        _lpProbeFailed = (descErr && descErr.message) || String(descErr);
        log.describeException = descErr.message;
        // Describe failed entirely — fall through to SOQL strategy
      }

      // ── Strategy 1: Standard REST SOQL ActionOverride ───────────────────
      // ActionOverride is a standard (non-Tooling) SOQL object — querying it
      // via the standard REST endpoint avoids the Tooling API cache entirely.
      // ContentName stores the FlexiPage DeveloperName OR record ID, depending
      // on org / API version — we try both in a single pass.
      // Skipped when _actionOverrideSupported is false (first 400 sets it permanently).
      if (!_actionOverrideSupported) {
        log.strategy1Skipped = 'ActionOverride not supported in this org';
        _orgDefaultDebug = log;
        return [];
      }
      try {
        const aoRes = await bg({
          type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: false,
          _suppressError: true,  // HTTP 400 is expected in Dev Edition orgs — don't flash red
          query: `SELECT Id,Name,SObjectType,ContentName,FormFactor,Type ` +
                 `FROM ActionOverride ` +
                 `WHERE Name = 'View' AND SObjectType = '${sObjectType}'`
        });
        log.aoError = aoRes.error || 'ok';
        // Self-healing: if the org doesn't support ActionOverride, disable all future attempts
        // and persist so the next popup open skips it immediately (no more 400 on every init).
        if (aoRes.error && /ActionOverride.*not supported|sObject type.*ActionOverride/i.test(aoRes.error)) {
          _actionOverrideSupported = false;
          try { sessionStorage.setItem(_aoStorageKey, 'false'); } catch (_) {}
        }
        if (!aoRes.error && Array.isArray(aoRes.records)) {
          log.aoRecords = aoRes.records.map(r => ({
            ContentName: r.ContentName, FormFactor: r.FormFactor, Type: r.Type
          }));
          const pageIdLower   = (pageId || '').toLowerCase();
          const pageIdLower15 = pageIdLower.substring(0, 15);
          const aoMatches = aoRes.records.filter(r => {
            const t  = (r.Type || '').toLowerCase();
            // Only consider flexipage-type overrides (ignore VF, Aura, standard, etc.)
            if (t && t !== 'flexipage' && t !== 'default') return false;
            const cn = (r.ContentName || '').toLowerCase();
            // Match by DeveloperName (most common) or by pageId (some orgs store the ID)
            if (cn === devNameLower || cn === devNameShort) return true;
            if (pageIdLower && (
              cn === pageIdLower ||
              cn === pageIdLower15 ||
              cn.startsWith(pageIdLower15) ||
              pageIdLower15.startsWith(cn.substring(0, 15))
            )) return true;
            return false;
          });
          log.aoMatches = aoMatches.length;
          if (aoMatches.length > 0) {
            return aoMatches.map(r => ({
              formFactor: (r.FormFactor || 'LARGE').toUpperCase() === 'SMALL' ? 'Small' : 'Large',
              default:    true,
              _source:    'actionOverride'
            }));
          }
        }
      } catch (aoErr) {
        log.aoException = aoErr.message;
      }

      // All strategies exhausted with no match → page is genuinely not the org default.
      _orgDefaultDebug = log;
      return [];
    } catch (e) {
      _orgDefaultDebug = { ...log, exception: e.message };
      return [];
    }
  }

  // ── Page detail ───────────────────────────────────────────
  // errorMsg: shown as a banner above the detail (a write that failed).
  // note:     shown as a plain result line (what a write did, in words).
  // The assignments shown are ALWAYS what the org answers now: the org default
  // from the object's describe, the app-level ones from the apps themselves.
  // Nothing is drawn from what a write was supposed to have done.
  // The ticks of the Add Assignment tabs, kept across the rebuild that follows a write: a partly failed add or the
  // removal of one assignment must not make the user tick every app, record type and profile again (hunt 2026-12-20).
  let _lpFormKeep = null;
  function lpFormSnap(bodyEl, pageId) {
    if (!bodyEl) return null;
    const vals = sel => [...bodyEl.querySelectorAll(sel)].map(cb => cb.value);
    const withFf = sel => [...bodyEl.querySelectorAll(sel)].map(cb => ({ id: cb.value, ff: cb.closest('.lp-app-item')?.querySelector('.lp-app-ff-sel')?.value || 'Large' }));
    return {
      pageId, tab: bodyEl.querySelector('.lp-atab-active')?.dataset.tab || 'orgdefault',
      appdef: withFf('#lpAppDefList .lp-appdef-cb:checked'), artpApps: withFf('#lpARTPAppList .lp-artp-app-cb:checked'),
      rts: vals('#lpARTPRTList .lp-artp-rt-cb:checked'), profs: vals('#lpARTPProfileList .lp-artp-profile-cb:checked'),
    };
  }
  function lpFormApply(bodyEl, snap) {
    if (!bodyEl || !snap) return;
    const tick = (sel, list) => {
      for (const cb of bodyEl.querySelectorAll(sel)) {
        const hit = list.find(x => (x && x.id !== undefined ? x.id : x) === cb.value);
        if (!hit) continue;
        cb.checked = true;
        const ffSel = cb.closest('.lp-app-item')?.querySelector('.lp-app-ff-sel');
        if (ffSel && hit.ff) ffSel.value = hit.ff;
        cb.dispatchEvent(new Event('change'));
      }
    };
    tick('#lpAppDefList .lp-appdef-cb', snap.appdef || []);
    tick('#lpARTPAppList .lp-artp-app-cb', snap.artpApps || []);
    tick('#lpARTPRTList .lp-artp-rt-cb', snap.rts || []);
    tick('#lpARTPProfileList .lp-artp-profile-cb', snap.profs || []);
    const allRt = document.getElementById('lpARTPRTAll');
    const rtCbs = [...bodyEl.querySelectorAll('#lpARTPRTList .lp-artp-rt-cb')];
    if (allRt && rtCbs.length && rtCbs.every(c => c.checked)) allRt.checked = true;
    if (snap.tab && snap.tab !== 'orgdefault') bodyEl.querySelector(`.lp-atab[data-tab="${snap.tab}"]`)?.click();
  }
  // PURE. What is missing for the ARTP button to work, as a short line ('' when nothing is).
  function lpArtpMissing(appCount, profileCount, rtCount, hasRecordTypes, rtTotal) {
    const need = [];
    if (!appCount) need.push('an app');
    if (hasRecordTypes && !rtCount) need.push(`a record type (or All ${rtTotal} record types)`);
    if (!profileCount) need.push('a profile');
    return need.length ? `Tick at least one: ${need.join(', ')}.` : '';
  }
  async function openDetail(page, errorMsg = null, note = null) {
    // taken here, not where it is applied: an open that ends early used to leave it for a later open of the page (review 2026-12-21)
    const formKeep0 = _lpFormKeep; _lpFormKeep = null;
    const content = document.getElementById('lpContent');
    if (!content) return;

    // Switch to detail layout (pinned header + scrollable body)
    content.className = 'lp-content lp-content--detail';
    content.innerHTML = `
      <div class="lp-detail-hdr" id="lpDetailHeader">
        <button class="lp-back-btn" id="lpBackBtn">‹ Back</button>
        <div class="lp-detail-title">
          <div class="lp-detail-name">${esc(page.MasterLabel)}</div>
          <div class="lp-detail-sub">
            <span>${esc(humanType(page.Type))}</span>
            ${page.EntityDefinitionId
              ? `<span class="lp-obj-tag">${esc(_lpEntityName(page.EntityDefinitionId) || page.EntityDefinitionId)}</span>` +
                xlinkHtml('fields', '↗ Field Cleaner',
                  'Open Field Cleaner to scan and clean fields on this same object')
              : ''}
          </div>
        </div>
        <div class="lp-hdr-actions">
          <button class="lp-clone-btn" id="lpCloneBtn" title="Clone this page" disabled>📋 Clone</button>
          <button class="lp-open-sf-btn" id="lpOpenSfBtn" title="Open in Salesforce">↗ Open in Salesforce</button>
        </div>
      </div>
      <div id="lpDetailBody" class="lp-detail-body">
        ${sftkCat('Loading assignments…')}
      </div>
    `;

    document.getElementById('lpBackBtn').addEventListener('click', () => renderPageList());
    document.getElementById('lpOpenSfBtn').addEventListener('click', () => {
      chrome.tabs.create({ url: `${_orgUrl}/visualEditor/appBuilder.app?id=${page.Id}` });
    });
    const say = msg => { const b = document.getElementById('lpDetailBody'); if (b) b.innerHTML = sftkCat(msg); };

    await ensureApps();

    // Page metadata, profiles and record types in parallel.
    const sObjectType = page.EntityDefinitionId || null;
    // RecordType.SObjectType is the object's API NAME; a custom object's page carries its 01I… entity id here, so the
    // query found no record type for any custom object's record page (QA 2026-11-11). Resolved to the name first.
    if (sObjectType) { try { await _lpResolveEntityNames([sObjectType]); } catch (_) { /* the id is tried as it is */ } }
    const rtObject = sObjectType ? (_lpEntityName(sObjectType) || sObjectType) : '';
    const [metaRes, profileRes, rtRes] = await Promise.all([
      bg({ type: 'SF_TOOLING_GET', orgUrl: _orgUrl, sid: _sid,
           sobject: 'FlexiPage', id: page.Id }),
      allProfiles.length > 0
        ? Promise.resolve({ records: allProfiles, error: null })
        : bg({ type: 'SF_QUERY_ALL', orgUrl: _orgUrl, sid: _sid, tooling: false,
               query: `SELECT Id,Name FROM Profile ORDER BY Name` }),
      sObjectType && !recordTypeCache[sObjectType]
        ? bg({ type: 'SF_QUERY_ALL', orgUrl: _orgUrl, sid: _sid, tooling: false,
               query: `SELECT DeveloperName,Name,NamespacePrefix FROM RecordType WHERE SObjectType='${String(rtObject).replace(/'/g, '')}' AND IsActive=true ORDER BY Name` })
        : Promise.resolve({ records: recordTypeCache[sObjectType] || [], error: null }),
    ]);

    if (!allProfiles.length && profileRes.records) allProfiles = profileRes.records;
    if (sObjectType && !recordTypeCache[sObjectType] && !rtRes.error && rtRes.records) {
      // a package's record type goes by its full name, as an app's assignment names it (hunt 2026-12-19)
      recordTypeCache[sObjectType] = rtRes.records.map(r => (r.NamespacePrefix ? { ...r, DeveloperName: `${r.NamespacePrefix}__${r.DeveloperName}` } : r));
    }
    const recordTypes = sObjectType ? (recordTypeCache[sObjectType] || []) : [];

    const body = document.getElementById('lpDetailBody');
    if (!body) return;

    if (metaRes.error) {
      const fe = sftkFriendlyError(metaRes.error);
      body.innerHTML = sftkCat(`Could not load page: ${esc(fe.message + (fe.hint ? ' — ' + fe.hint : ''))}`, true) +
        `<details style="margin:8px 0;font-size:10px;color:var(--subtext)">
           <summary style="cursor:pointer">Raw error (for copy/paste)</summary>
           <pre style="margin:4px 0;white-space:pre-wrap;word-break:break-all;max-height:150px;overflow:auto;">${esc(metaRes.error)}</pre>
         </details>`;
      return;
    }

    const devName = metaRes.FullName || page.DeveloperName;
    const sobject = metaRes.Metadata?.sobjectType
      || (sObjectType ? (_lpEntityName(sObjectType) || sObjectType) : null);
    // This tool reads and writes the assignments of RECORD pages. A Home or
    // App page is activated another way (the app's own navigation, the Home
    // page assignment) that is not read here — its state is not guessed.
    const isRecordPage = page.Type === 'RecordPage' && !!sobject;

    const assignments = [];
    const unknown = [];
    if (isRecordPage) {
      // 1. Org default — the object's describe (cache-busted, see the probe).
      const orgDefaults = await fetchCustomObjectOrgDefaults(sobject, devName, page.Id);
      if (_lpProbeFailed) unknown.push(`the org default could not be read (${_lpProbeFailed})`);
      for (const o of orgDefaults) assignments.push({ kind: 'org', formFactor: o.formFactor || 'Large', default: true, sobject });
      // 2. App default / app + record type + profile — every Lightning app's own definition.
      await ensureAppIndex((done, total) => say(`Reading the Lightning apps’ assignments… ${done}/${total}`));
      if (_appIndexErr) unknown.push(_appIndexErr);
      const appRows = [];
      for (const app of allApps) {
        const meta = _appMeta.get(app.Id);
        if (meta) appRows.push(...lpAppAssignments(appInfo(app), meta, devName, sobject));
      }
      await resolveProfileNames(appRows.map(a => a.profileFull));
      for (const a of appRows) {
        if (a.kind === 'artp') a.profile = profileNameOfFull(a.profileFull) || a.profileFull;
        assignments.push(a);
      }
    }

    // A record page's activation IS its assignments (Salesforce keeps no
    // publish status). null = at least one read failed: unknown, not "none".
    const status = isRecordPage ? lpPageStatus(assignments, unknown.length > 0) : null;
    page = { ...page, PublishStatus: status };
    if (status) syncPageStatus(page.Id, status);

    _lpFormKeep = formKeep0;   // renderDetail applies it at its end; cleared after, whichever way it returned
    renderDetail(page, metaRes, assignments, body, recordTypes, { sobject, devName, unknown, isRecordPage });
    _lpFormKeep = null;

    // Enable Clone button — data is now fully loaded
    const cloneBtn = document.getElementById('lpCloneBtn');
    if (cloneBtn) {
      cloneBtn.disabled = false;
      cloneBtn.addEventListener('click', () => openCloneDialog(page, metaRes, assignments, { sobject, devName }));
    }

    const freshBody = document.getElementById('lpDetailBody');
    if (note && freshBody) {
      const div = document.createElement('div');
      div.className = 'lp-result-note';
      div.id = 'lpResultNote';
      div.textContent = note;
      freshBody.insertBefore(div, freshBody.firstChild);
    }
    // Error banner at the top of the body when called after a write that failed
    if (errorMsg && freshBody) {
      const isAccessDenied = /INSUFFICIENT_ACCESS|cannot.*modify|managed.*component/i.test(errorMsg);
      const hint = isAccessDenied
        ? '<br><small style="opacity:0.8">💡 Use <strong>Setup → Lightning App Builder → Activation</strong> to manage assignments for this page.</small>'
        : '';
      const errDiv = document.createElement('div');
      errDiv.className = 'error-banner';
      errDiv.style.marginBottom = '12px';
      errDiv.style.whiteSpace = 'pre-line';
      errDiv.title = errorMsg;
      errDiv.innerHTML = `❌ ${esc(errorMsg)}${hint}`;
      freshBody.insertBefore(errDiv, freshBody.firstChild);
    }
  }

  // ── C5c: embedded-flow extraction ─────────────────────────
  // Flow components (flowruntime:interview / the App Builder "Flow"
  // component) store the flow they launch as a componentInstanceProperty
  // named 'flowName'. Walk the whole Metadata tree — component instances can
  // nest inside flexiPageRegions → itemInstances → componentInstance.
  function extractEmbeddedFlowNames(meta) {
    const names = new Set();
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (Array.isArray(node.componentInstanceProperties)) {
        for (const p of node.componentInstanceProperties) {
          if (p && typeof p.value === 'string' && p.value &&
              /^flow(Api)?Name$/i.test(p.name || '')) {
            names.add(p.value);
          }
        }
      }
      for (const v of Object.values(node)) walk(v);
    })(meta);
    return [...names];
  }

  // ── Detail body ───────────────────────────────────────────
  function renderDetail(page, metaRes, assignments, bodyEl, recordTypes = [], ctx = {}) {
    // Pages with ManageableState !== 'unmanaged' are standard or managed-package pages.
    // Salesforce's Metadata API rejects ANY modification to them — show a clear notice
    // instead of a form that will always fail.
    const canEdit  = !page.ManageableState || page.ManageableState === 'unmanaged';
    const unknown  = ctx.unknown || [];
    const isRecordPage = !!ctx.isRecordPage;
    const status   = page.PublishStatus || null;          // 'Active' | 'Unassigned' | null (not known)
    const isActive = status === 'Active';
    const isUnassigned = status === 'Unassigned';
    const ffLabel  = ff => (ff === 'Small' ? '📱 Mobile' : '🖥 Desktop');

    // ── Status bar ────────────────────────────────────────
    // A Lightning page has no "active" switch in Salesforce: being assigned
    // somewhere IS what makes it active. So there is no Activate button — the
    // form below is how a page gets shown — and Deactivate means exactly
    // "remove every assignment", each one named before anything is written.
    let html = '<div class="lp-status-bar">';
    if (!isRecordPage) {
      html += '<span class="lp-status-dot lp-dot-na" title="Not read by this tool"></span>';
      html += '<span class="lp-status-text">Activation not read here</span>';
    } else if (!status) {
      html += '<span class="lp-status-dot lp-dot-unknown" title="Status could not be determined"></span>';
      html += '<span class="lp-status-text lp-status-unknown" title="' + esc(unknown.join(' · ')) + '">Unknown — a check failed</span>';
    } else {
      const statusLabel = isActive ? 'Active' : 'Not assigned';
      html += '<span class="lp-status-dot ' + (isActive ? 'lp-dot-active' : 'lp-dot-na') + '" title="' + statusLabel + '"></span>';
      html += '<span class="lp-status-text">' + statusLabel + '</span>';
    }
    if (isRecordPage && canEdit && assignments.length > 0) {
      html += '<button class="btn btn-sm btn-secondary" id="lpDeactivateBtn" title="Remove every assignment listed below — the page stops being shown to anyone">⏸ Deactivate — remove ' +
        (assignments.length === 1 ? 'the assignment' : 'all ' + assignments.length + ' assignments') + '</button>';
    }
    html += '</div>';
    if (unknown.length) {
      html += '<div class="lp-unknown-note">⚠️ Part of this page’s assignments could not be read, so the list below may be incomplete: ' + esc(unknown.join('; ')) + '. Press 🔄 on the list to try again.</div>';
    }

    // ── C5c: embedded-flow cross-links ────────────────────
    // The page's Metadata already names the flow(s) it launches — surface
    // them with jumps to the Flows tab (version management) and Flow Access
    // (who can run it). No prefill — those tabs have no handoff state.
    const embeddedFlows = extractEmbeddedFlowNames(metaRes.Metadata);
    if (embeddedFlows.length > 0) {
      html += '<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:2px 0 6px;font-size:11px">';
      html += '<span style="color:var(--subtext)">⚡ Embedded flow' + (embeddedFlows.length !== 1 ? 's' : '') + ':</span>';
      for (const fn of embeddedFlows) {
        html += '<span class="lp-rt-tag" title="Flow API name">' + esc(fn) + '</span>';
      }
      html += xlinkHtml('flows', '↗ Flows',
        'Open the Flows tab to manage versions of this flow');
      html += xlinkHtml('flow-access', '↗ Flow Access',
        'Open Flow Access to control which users and profiles can run this flow');
      html += '</div>';
    }

    if (!isRecordPage) {
      html += '<div class="lp-managed-notice">';
      html += 'This tool reads and changes the assignments of <strong>record pages</strong> (org default, app default, app + record type + profile). ';
      html += 'A ' + esc(humanType(page.Type)) + ' is activated in a different way that is not read here, so nothing is said about who sees it.<br>';
      html += 'Use <strong>Lightning App Builder → Activation</strong> (↗ Open in Salesforce, above) for this page.';
      html += '</div>';
      bodyEl.innerHTML = html;
      return;
    }

    // ── Current assignments ──────────────────────────────
    html += '<div class="lp-section-hdr">';
    html += '<span>Assignments</span>';
    html += '<span class="lp-badge">' + assignments.length + '</span>';
    html += '</div>';

    if (assignments.length === 0) {
      const emptyMsg = unknown.length
        ? '⚠️ No assignment was found, but not everything could be read (see above) — treat this as unknown, not as “not assigned”.'
        : 'No assignments — this page is not shown to anyone yet. Add one below: org default, app default, or app + record type + profile.';
      html += '<div class="lp-empty-sm">' + emptyMsg + '</div>';
    } else {
      for (let i = 0; i < assignments.length; i++) {
        const a = assignments[i];
        const L = lpAssignmentWords(a);
        const pRec = a.kind === 'artp' ? allProfiles.find(p => p.Name.toLowerCase() === String(a.profile || '').toLowerCase()) : null;
        html += '<div class="lp-asgn-row" id="lpAsgn' + i + '" data-kind="' + esc(a.kind) + '">';
        html += '<div class="lp-asgn-info">';
        html += '<div class="lp-asgn-profile">';
        html += '<span class="lp-profile-icon">' + L.icon + '</span>';
        html += '<strong>' + esc(L.title) + '</strong>';
        html += '<span class="lp-rt-tag">' + ffLabel(a.formFactor) + '</span>';
        if (a.kind !== 'org') html += '<span class="lp-rt-tag">App: ' + esc(a.appLabel || a.app) + '</span>';
        if (a.kind === 'artp') {
          const rtRec = a.recordType ? recordTypes.find(r => String(r.DeveloperName).toLowerCase() === String(a.recordType).toLowerCase()) : null;
          html += '<span class="lp-rt-tag"' + (a.recordType ? ' title="' + esc(a.recordTypeFull || a.recordType) + '"' : '') + '>' + (a.recordType ? 'Record type: ' + esc(rtRec ? rtRec.Name : a.recordType) : 'Any record type') + '</span>';
        }
        html += '</div>';
        html += '<div class="lp-asgn-users" id="lpUsers' + i + '">';
        if (a.kind !== 'artp') {
          html += '<span class="lp-users-na">' + esc(L.who) + '</span>';
        } else if (pRec) {
          html += '<button class="lp-users-btn" data-pid="' + esc(pRec.Id) + '" data-slot="' + i + '" data-name="' + esc(a.profile) + '">👥 Show affected users</button>';
        } else {
          html += '<span class="lp-users-na">Profile “' + esc(a.profile) + '” — its users could not be looked up (the name Salesforce stores for it matches no profile here)</span>';
        }
        html += '</div></div>';
        if (canEdit) {
          html += '<button class="lp-rm-btn" data-idx="' + i + '" title="Remove this assignment">✕</button>';
        }
        html += '</div>';
      }
    }

    // ── Add assignment ───────────────────────────────────
    html += '<div class="lp-section-hdr" style="margin-top:16px"><span>Add Assignment</span></div>';

    if (!canEdit) {
      html += '<div class="lp-managed-notice">';
      html += '🔒 This is a <strong>standard or managed</strong> Lightning page. ';
      html += 'Salesforce does not allow modifying it via the Metadata API.<br>';
      html += 'Use <strong>Setup → Lightning App Builder → Activation</strong> to manage assignments.';
      html += '</div>';
    } else {
      // ── 3-tab assignment form matching Lightning App Builder ──
      let addHtml = '';
      if (isUnassigned) {
        addHtml += '<div class="lp-draft-hint">ℹ️ An assignment is what activates a page: the page is shown to exactly the audience you assign it to, and to nobody else.</div>';
      }
      addHtml += '<div class="lp-assign-tabs">';
      addHtml += '<button class="lp-atab lp-atab-active" data-tab="orgdefault">🌐 Org Default</button>';
      addHtml += '<button class="lp-atab" data-tab="appdefault">⚡ App Default</button>';
      addHtml += '<button class="lp-atab" data-tab="artp">📋 App, Record Type &amp; Profile</button>';
      addHtml += '</div>';

      // ─ Tab 1: Org Default ─ a form factor this page already holds is not offered again
      const alreadyDesktop = assignments.some(a => a.kind === 'org' && a.formFactor === 'Large');
      const alreadyMobile  = assignments.some(a => a.kind === 'org' && a.formFactor === 'Small');
      const dskAlready = alreadyDesktop ? ' <strong class="lp-already">already</strong>' : '';
      const mobAlready = alreadyMobile  ? ' <strong class="lp-already">already</strong>' : '';
      addHtml += '<div class="lp-atab-pane lp-atab-pane-active" id="lpTabOrgDefault">';
      addHtml += '<p class="lp-tab-desc">Displays for all users in the org unless a more specific assignment overrides it. It takes the place of the page that is the org default now — the confirmation names that page.</p>';
      addHtml += '<div class="lp-ff-group" style="margin-bottom:10px">';
      addHtml += `<label class="lp-ff-lbl"><input type="checkbox" id="lpOrgDefDesktop"${alreadyDesktop ? ' checked disabled' : ' checked'}> 🖥 Desktop${dskAlready}</label>`;
      addHtml += `<label class="lp-ff-lbl"><input type="checkbox" id="lpOrgDefMobile"${alreadyMobile  ? ' checked disabled' : ''}> 📱 Mobile${mobAlready}</label>`;
      addHtml += '</div>';
      addHtml += '<div class="lp-add-action">';
      addHtml += `<button class="btn btn-primary btn-sm" id="lpAddBtnOrgDef"${alreadyDesktop && alreadyMobile ? ' disabled' : ''}>Set as Org Default</button>`;
      addHtml += '<span id="lpAddErrOrgDef" class="lp-add-err" style="display:none"></span>';
      addHtml += '</div></div>';

      const appRow = (cls, a) => {
        let s = `<div class="lp-app-item">`;
        s += `<label class="lp-app-item-lbl"><input type="checkbox" class="${cls}" value="${esc(a.Id)}"> ${esc(a.MasterLabel)}</label>`;
        s += `<select class="lp-app-ff-sel" data-app="${esc(a.Id)}" disabled>`;
        s += `<option value="Large">🖥 Desktop</option>`;
        s += `<option value="Small">📱 Mobile</option>`;
        s += `</select></div>`;
        return s;
      };
      const noApps = _appListErr
        ? '<div class="lp-empty-hint">⚠️ The Lightning apps could not be read (' + esc(lpWhy(_appListErr)) + ') — press 🔄 on the list to try again.</div>'
        : '<div class="lp-empty-hint">No Lightning apps found in this org.</div>';

      // ─ Tab 2: App Default ─
      addHtml += '<div class="lp-atab-pane" id="lpTabAppDefault" style="display:none">';
      addHtml += '<p class="lp-tab-desc">Overrides the org default for users within the selected app(s). Choose form factor per app.</p>';
      if (allApps.length === 0) addHtml += noApps;
      else addHtml += '<div class="lp-multi-list" id="lpAppDefList">' + allApps.map(a => appRow('lp-appdef-cb', a)).join('') + '</div>';
      addHtml += '<div class="lp-add-action">';
      addHtml += '<button class="btn btn-primary btn-sm" id="lpAddBtnAppDef" disabled title="Tick at least one app first.">⚡ Assign App Default</button>';
      addHtml += '<span id="lpAddErrAppDef" class="lp-add-err" style="display:none"></span>';
      addHtml += '</div></div>';

      // ─ Tab 3: App + Record Type + Profile ─
      addHtml += '<div class="lp-atab-pane" id="lpTabARTP" style="display:none">';
      addHtml += '<p class="lp-tab-desc">Most specific level. Overrides org and app defaults. Creates one assignment per combination selected.</p>';
      addHtml += '<div class="lp-artp-grid">';
      addHtml += '<div class="lp-artp-col">';
      addHtml += '<div class="lp-artp-col-hdr">Apps</div>';
      addHtml += allApps.length === 0 ? noApps : '<div class="lp-multi-list" id="lpARTPAppList">' + allApps.map(a => appRow('lp-artp-app-cb', a)).join('') + '</div>';
      addHtml += '</div>';

      // Record types (only when the object has them). Each is written by name:
      // an entry without a record type is only written for an object that has none.
      if (recordTypes.length > 0) {
        addHtml += '<div class="lp-artp-col">';
        addHtml += '<div class="lp-artp-col-hdr">Record Types</div>';
        addHtml += '<div class="lp-multi-list" id="lpARTPRTList">';
        addHtml += '<div class="lp-multi-item"><label><input type="checkbox" id="lpARTPRTAll"> All ' + recordTypes.length + ' record types</label></div>';
        for (const rt of recordTypes) {
          addHtml += `<div class="lp-multi-item"><label><input type="checkbox" class="lp-artp-rt-cb" value="${esc(rt.DeveloperName)}"> ${esc(rt.Name)}</label></div>`;
        }
        addHtml += '</div></div>';
      }

      addHtml += '<div class="lp-artp-col">';
      addHtml += '<div class="lp-artp-col-hdr">Profiles</div>';
      addHtml += '<div class="lp-multi-list" id="lpARTPProfileList">';
      for (const p of allProfiles) {
        addHtml += `<div class="lp-multi-item"><label><input type="checkbox" class="lp-artp-profile-cb" value="${esc(p.Id)}"> ${esc(p.Name)}</label></div>`;
      }
      addHtml += '</div></div>';

      addHtml += '</div>'; // close lp-artp-grid
      addHtml += '<div class="lp-add-action">';
      addHtml += '<button class="btn btn-primary btn-sm" id="lpAddBtnARTP" disabled title="' + (recordTypes.length > 0 ? 'Tick at least one app, one record type and one profile.' : 'Tick at least one app and one profile.') + '">+ Add Assignments</button>';
      addHtml += '<span id="lpAddErrARTP" class="lp-add-err" style="display:none"></span>';
      addHtml += '</div></div>';

      html += addHtml;
    }

    bodyEl.innerHTML = html;

    // ── Wire: deactivate (= remove every assignment) ─────
    document.getElementById('lpDeactivateBtn')?.addEventListener('click', () => confirmRemove(page, metaRes, assignments, assignments.map((_, i) => i), ctx));

    // ── Wire: remove buttons ─────────────────────────────
    bodyEl.querySelectorAll('.lp-rm-btn').forEach(btn => {
      btn.addEventListener('click', () => confirmRemove(page, metaRes, assignments, [parseInt(btn.dataset.idx)], ctx));
    });

    // ── Wire: show-users buttons ─────────────────────────
    bodyEl.querySelectorAll('.lp-users-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const { pid, slot, name } = btn.dataset;
        const slotEl = document.getElementById(`lpUsers${slot}`);
        if (slotEl) slotEl.innerHTML = sftkCatSm('Loading users…');
        const res = await fetchUsers(pid);
        if (res.error) {
          // A failed read is not "no users" — say it, and let the user try again.
          if (slotEl) {
            slotEl.innerHTML = `<span class="lp-users-na" style="color:#c0392b" title="${esc(res.error)}">Could not load users: ${esc(lpWhy(res.error))}</span> <button class="lp-users-btn lp-users-retry">↻ Try again</button>`;
            slotEl.querySelector('.lp-users-retry')?.addEventListener('click', () => btn.click());
          }
          return;
        }
        renderUserBadges(slot, res.users, name);
      });
    });

    // ── Wire: assignment tab switching ────────────────────
    // NOTE: use explicit 'block'/'none' via inline style — NOT style.display = ''
    // because the base class .lp-atab-pane has display:none in CSS, so clearing
    // the inline style would just re-hide the pane instead of showing it.
    bodyEl.querySelectorAll('.lp-atab').forEach(tab => {
      tab.addEventListener('click', () => {
        bodyEl.querySelectorAll('.lp-atab').forEach(t => t.classList.remove('lp-atab-active'));
        bodyEl.querySelectorAll('.lp-atab-pane').forEach(p => { p.style.display = 'none'; });
        tab.classList.add('lp-atab-active');
        const paneMap = { orgdefault: 'lpTabOrgDefault', appdefault: 'lpTabAppDefault', artp: 'lpTabARTP' };
        const pane = document.getElementById(paneMap[tab.dataset.tab]);
        if (pane) pane.style.display = 'block';  // explicit — not '' (CSS class hides it)
      });
    });

    // ── Wire: Org Default tab ─────────────────────────────
    const orgFfs = () => [
      (!alreadyDesktopNow() && document.getElementById('lpOrgDefDesktop')?.checked) ? 'Large' : null,
      (!alreadyMobileNow()  && document.getElementById('lpOrgDefMobile')?.checked)  ? 'Small' : null,
    ].filter(Boolean);
    function alreadyDesktopNow() { return assignments.some(a => a.kind === 'org' && a.formFactor === 'Large'); }
    function alreadyMobileNow()  { return assignments.some(a => a.kind === 'org' && a.formFactor === 'Small'); }
    document.getElementById('lpAddBtnOrgDef')?.addEventListener('click', () => {
      const ffs = orgFfs();
      if (!ffs.length) {
        const e = document.getElementById('lpAddErrOrgDef');
        if (e) { e.textContent = 'Tick Desktop or Mobile.'; e.style.display = ''; }
        return;
      }
      doAdd(page, metaRes, assignments, 'orgdefault', ffs.map(ff => ({ kind: 'org', formFactor: ff, sobject: ctx.sobject })), ctx);
    });

    // ── Wire: App Default tab — checkbox enables FF select ─
    const ffOf = cb => cb.closest('.lp-app-item')?.querySelector('.lp-app-ff-sel')?.value || 'Large';
    const appOf = id => allApps.find(a => a.Id === id);
    function updateAppDefBtn() {
      const checked = bodyEl.querySelectorAll('#lpAppDefList .lp-appdef-cb:checked');
      const btn = document.getElementById('lpAddBtnAppDef');
      if (!btn) return;
      btn.disabled = checked.length === 0;
      btn.title = checked.length === 0 ? 'Tick at least one app first.' : '';
      btn.textContent = checked.length === 0
        ? '⚡ Assign App Default'
        : `⚡ Assign ${checked.length} App Default${checked.length !== 1 ? 's' : ''}`;
    }
    bodyEl.querySelectorAll('.lp-appdef-cb').forEach(cb => {
      cb.addEventListener('change', () => {
        const sel = cb.closest('.lp-app-item')?.querySelector('.lp-app-ff-sel');
        if (sel) sel.disabled = !cb.checked;
        updateAppDefBtn();
      });
    });
    document.getElementById('lpAddBtnAppDef')?.addEventListener('click', () => {
      const want = [...bodyEl.querySelectorAll('#lpAppDefList .lp-appdef-cb:checked')].map(cb => {
        const app = appOf(cb.value);
        return app ? { kind: 'app', app: app.DeveloperName, appId: app.Id, appLabel: app.MasterLabel, formFactor: ffOf(cb), sobject: ctx.sobject } : null;
      }).filter(Boolean);
      doAdd(page, metaRes, assignments, 'appdefault', want, ctx);
    });

    // ── Wire: ARTP tab — selection count → button label ───
    const rtAll = document.getElementById('lpARTPRTAll');
    rtAll?.addEventListener('change', () => {
      bodyEl.querySelectorAll('#lpARTPRTList .lp-artp-rt-cb').forEach(cb => { cb.checked = rtAll.checked; });
      updateARTPBtn();
    });
    function updateARTPBtn() {
      const appCount     = bodyEl.querySelectorAll('#lpARTPAppList .lp-artp-app-cb:checked').length;
      const profileCount = bodyEl.querySelectorAll('#lpARTPProfileList .lp-artp-profile-cb:checked').length;
      const rtCount      = recordTypes.length > 0
        ? bodyEl.querySelectorAll('#lpARTPRTList .lp-artp-rt-cb:checked').length
        : 1; // no record types on the object = one assignment per app × profile
      const btn = document.getElementById('lpAddBtnARTP');
      if (!btn) return;
      const total = appCount * profileCount * rtCount;
      btn.disabled = total === 0;
      btn.textContent = total === 0 ? '+ Add Assignments' : `+ Add ${total} Assignment${total !== 1 ? 's' : ''}`;
      const missing = lpArtpMissing(appCount, profileCount, rtCount, recordTypes.length > 0, recordTypes.length);
      btn.title = missing;
      const hint = document.getElementById('lpAddErrARTP');
      if (hint && !hint.dataset.sticky) { hint.textContent = (total === 0 && (appCount || profileCount || (recordTypes.length > 0 && rtCount))) ? missing : ''; hint.style.display = hint.textContent ? '' : 'none'; }
    }
    bodyEl.querySelectorAll('.lp-artp-app-cb').forEach(cb => {
      cb.addEventListener('change', () => {
        const sel = cb.closest('.lp-app-item')?.querySelector('.lp-app-ff-sel');
        if (sel) sel.disabled = !cb.checked;
        updateARTPBtn();
      });
    });
    bodyEl.querySelectorAll('.lp-artp-rt-cb, .lp-artp-profile-cb').forEach(cb =>
      cb.addEventListener('change', updateARTPBtn)
    );
    document.getElementById('lpAddBtnARTP')?.addEventListener('click', () => {
      const apps = [...bodyEl.querySelectorAll('#lpARTPAppList .lp-artp-app-cb:checked')].map(cb => ({ app: appOf(cb.value), ff: ffOf(cb) })).filter(x => x.app);
      const profs = [...bodyEl.querySelectorAll('#lpARTPProfileList .lp-artp-profile-cb:checked')].map(cb => allProfiles.find(p => p.Id === cb.value)).filter(Boolean);
      const rts = recordTypes.length > 0
        ? [...bodyEl.querySelectorAll('#lpARTPRTList .lp-artp-rt-cb:checked')].map(cb => cb.value)
        : [null];
      const want = [];
      for (const { app, ff } of apps) for (const p of profs) for (const rt of rts) {
        want.push({ kind: 'artp', app: app.DeveloperName, appId: app.Id, appLabel: app.MasterLabel, formFactor: ff, sobject: ctx.sobject,
          profile: p.Name, profileId: p.Id, profileFull: null,
          recordType: rt, recordTypeFull: rt ? `${ctx.sobject}.${rt}` : null });
      }
      doAdd(page, metaRes, assignments, 'artp', want, ctx);
    });
    // after a write: the ticks the user had come back (only on the same page)
    const keep = _lpFormKeep; _lpFormKeep = null;
    if (keep && keep.pageId === page.Id) lpFormApply(bodyEl, keep);
  }

  // ── Render user chips for an assignment row ───────────────
  function renderUserBadges(slot, users, profileName) {
    const el = document.getElementById(`lpUsers${slot}`);
    if (!el) return;

    if (users.length === 0) {
      el.innerHTML = `<span class="lp-users-na">No active users on this profile</span>`;
      return;
    }

    const chips = users.slice(0, 4)
      .map(u => `<span class="lp-user-chip">${esc(u.Name)}</span>`).join('');
    const moreCount = users.length - 4;
    const moreBtn   = moreCount > 0
      ? `<button class="lp-chip-more-btn">+${moreCount} more</button>` : '';
    // C5c: these chips name concrete users — one click to Copy Permissions
    // when the fix is "give this user the same access as that one".
    const copyLink = xlinkHtml('copy-perms', '↗ Copy Permissions',
      'Open Copy Permissions to copy permission sets and profiles between these users');

    el.innerHTML = `<div class="lp-chip-row">${chips}${moreBtn}${copyLink}</div>`;

    if (moreCount > 0) {
      el.querySelector('.lp-chip-more-btn').addEventListener('click', () =>
        showUsersModal(users, profileName)
      );
    }
  }

  // ── Modal: full user list ─────────────────────────────────
  function showUsersModal(users, profileName) {
    if (typeof showModal !== 'function') return;

    const rows = users.map(u => `
      <div class="lp-modal-row">
        <span class="lp-modal-name">${esc(u.Name)}</span>
        <span class="lp-modal-uname">${esc(u.Username)}</span>
      </div>`).join('');

    showModal(`
      <div class="modal-header" style="color:var(--draft-color)">
        <span class="modal-icon">👥</span>
        <h2>${esc(profileName)}</h2>
      </div>
      <div class="modal-body">
        <p style="margin-bottom:8px;font-size:11px;color:var(--subtext)">
          ${users.length} active user${users.length !== 1 ? 's' : ''} assigned to this profile:
        </p>
        <div class="lp-modal-list">${rows}</div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="lpUsersCopyPerms"
          title="Open Copy Permissions to copy permission sets and profiles between these users">👥 Copy Permissions</button>
        <button class="btn btn-secondary" id="modalCancel">Close</button>
      </div>
    `);
    document.getElementById('modalCancel').addEventListener('click', () => {
      if (typeof closeModal === 'function') closeModal();
    });
    // C5c: the modal renders outside _container, so the delegated cross-link
    // listener never sees this click — wire it directly. Close first so the
    // overlay isn't left covering the Copy Permissions tab.
    document.getElementById('lpUsersCopyPerms')?.addEventListener('click', () => {
      if (typeof closeModal === 'function') closeModal();
      jumpToTab('copy-perms');
    });
  }

  // ── Add assignments ───────────────────────────────────────
  // want: the assignments the form asked for, as objects
  //   { kind:'org',  formFactor, sobject }
  //   { kind:'app',  app, appId, appLabel, formFactor, sobject }
  //   { kind:'artp', … + profile, profileId, recordType, recordTypeFull }
  // ONE confirmation names every one of them and, where the slot is taken,
  // the page that will be replaced. ONE History entry holds every write.
  // Nothing else is written: an app or profile assignment does NOT also make
  // the page the org default (it used to, silently — live 2026-10-04).
  async function doAdd(page, metaRes, currentAssignments, mode, want, ctx) {
    _wswInvalidate(ctx && ctx.sobject, [page && page.Id]);    // "Who sees what?": the pages of this object are read again after any write
    const devName = ctx.devName, sobject = ctx.sobject;
    const btnId = mode === 'orgdefault' ? 'lpAddBtnOrgDef' : mode === 'appdefault' ? 'lpAddBtnAppDef' : 'lpAddBtnARTP';
    const errId = mode === 'orgdefault' ? 'lpAddErrOrgDef' : mode === 'appdefault' ? 'lpAddErrAppDef' : 'lpAddErrARTP';
    const addBtn = document.getElementById(btnId);
    const errEl  = document.getElementById(errId);
    const fail = msg => { if (errEl) { errEl.textContent = '❌ ' + msg; errEl.style.display = ''; } };
    if (errEl) errEl.style.display = 'none';
    if (!want || !want.length) { fail('Nothing is selected.'); return; }
    if (!sobject) { fail('Assignments can only be set for record pages (pages of an object).'); return; }
    const origLabel = addBtn ? addBtn.textContent : '';
    if (addBtn) { addBtn.disabled = true; addBtn.textContent = '🔎 Checking what is there now…'; }
    const restoreBtn = () => { if (addBtn) { addBtn.disabled = false; addBtn.textContent = origLabel; } };

    // What holds each slot NOW (read fresh): the confirmation says what is replaced.
    let holders;
    try { holders = await currentHolders(want, sobject); }
    catch (e) { restoreBtn(); fail(`Could not read what is assigned now (${lpWhy(e.message)}) — nothing was changed.`); return; }
    const pageName = idOrName => {
      const key = String(idOrName || '').toLowerCase();
      const p = allPages.find(x => String(x.Id).toLowerCase().substring(0, 15) === key.substring(0, 15) || String(x.DeveloperName).toLowerCase() === key);
      return p ? p.MasterLabel : String(idOrName);
    };
    const thisPage = h => !!h && (String(h).toLowerCase().substring(0, 15) === String(page.Id).toLowerCase().substring(0, 15) || String(h).toLowerCase() === String(devName).toLowerCase());
    const todo = want.filter((a, i) => !thisPage(holders[i]));   // already this page → nothing to write
    if (!todo.length) { restoreBtn(); fail('This page already holds every assignment you selected — nothing to change.'); return; }
    const items = want.map((a, i) => {
      const L = lpAssignmentWords(a);
      const h = holders[i];
      const what = thisPage(h) ? 'already this page — not written'
        : h ? `REPLACES “${pageName(h)}” there` : 'nothing is assigned there now';
      return { label: `${L.title} · ${a.formFactor === 'Small' ? 'Mobile' : 'Desktop'}${a.kind !== 'org' ? ` · ${a.appLabel}` : ''}${a.kind === 'artp' ? ` · ${a.recordType || 'any record type'}` : ''}`, sub: what };
    });
    const replaced = want.filter((a, i) => holders[i] && !thisPage(holders[i])).length;
    const gate = await sftkOrgWriteGate(_orgUrl);
    const sure = await sftkConfirmDestructive({
      title: `Assign “${page.MasterLabel}”`,
      icon: mode === 'orgdefault' ? '🌐' : mode === 'appdefault' ? '⚡' : '📋',
      items,
      revOverride: {
        html: `Shows <strong>${esc(page.MasterLabel)}</strong> to exactly the audience listed above — nothing else is assigned.` +
          '<div class="sftk-cf-plan"><ol class="sftk-cf-rows">' +
          (replaced ? `<li><b>Replaces</b><span><strong>${replaced}</strong> of them ${replaced === 1 ? 'takes' : 'take'} the place of another page, which stops being shown there</span></li>` : '') +
          '<li><b>Verified</b><span>Each one is re-read after it is written</span></li>' +
          '<li><b>Undo</b><span>Remove an assignment any time with its ✕</span></li></ol></div>',
        needsCheckbox: replaced > 0,
        ack: 'I understand the pages named above stop being shown there',
      },
      confirmLabel: `Assign ${todo.length}`,
      production: gate.production ? { label: gate.label } : null,
    });
    if (!sure) { restoreBtn(); return; }

    if (addBtn) addBtn.textContent = '⏳ Saving…';
    let progEl = null;
    if (addBtn) {
      progEl = document.createElement('div');
      progEl.className = 'lp-add-progress';
      addBtn.insertAdjacentElement('afterend', progEl);
    }
    const say = msg => { if (progEl) progEl.innerHTML = sftkCatSm(msg); };

    // History (sftk-history.js): one journal for this button press.
    const j = sftkHistoryBegin({ tool: 'Lightning Pages', title: `➕ “${page.MasterLabel}” — ${todo.length} assignment${todo.length === 1 ? '' : 's'}`, orgUrl: _orgUrl });
    const done = [], failed = [], undoSteps = [];
    try {
      for (let i = 0; i < todo.length; i++) {
        const a = todo[i];
        const tag = `${i + 1}/${todo.length}`;
        try {
          if (a.kind === 'org') {
            const prev = holders[want.indexOf(a)];
            const r = await writeOrgDefault(sobject, a.formFactor, { id: page.Id, devName }, j, m => say(`${tag} · ${m}`));
            if (!r.accepted) throw new Error(r.why);
            (r.ok ? done : failed).push(r.text);
            if (r.ok) undoSteps.push(orgUndoStep(sobject, a.formFactor, prev ? allPages.find(p => String(p.Id).substring(0, 15) === String(prev).substring(0, 15)) : null, prev));
          } else {
            say(`${tag} · ${esc(a.appLabel)}…`);
            if (a.kind === 'artp' && !a.profileFull) a.profileFull = await profileFullName(a.profileId);
            const r = await writeAppAssignment(a, devName, false, j);
            if (!r.accepted) throw new Error(r.why);
            (r.ok ? done : failed).push(r.text);
          }
        } catch (e) {
          failed.push(`${lpAssignmentWords(a).title}${a.kind !== 'org' ? ` in ${a.appLabel}` : ''}${a.kind === 'artp' && a.recordType ? `, record type ${a.recordType}` : ''} (${a.formFactor === 'Small' ? 'Mobile' : 'Desktop'}): ${lpWhy(e.message)}`);
        }
      }
    } finally {
      _wswInvalidate(ctx && ctx.sobject, [page && page.Id]);    // again once the write is over: a scan begun while it ran read the old assignment (review 2026-12-22)
      await sftkHistoryEnd(j, { undo: undoSteps.filter(Boolean).length
        ? { steps: undoSteps.filter(Boolean), note: 'App and profile assignments are not part of this undo — remove them with ✕ on the page.' }
        : { none: done.length ? 'an app or profile assignment is taken back on the page itself: open it here and press ✕ on the assignment (an automatic undo would have to write the app’s whole definition back and could overwrite changes made since)' : 'nothing was confirmed changed, so there is nothing to undo' } });
    }
    // only after a partly failed add: when every one was written the form opens clean, or the same add stays armed (review 2026-12-21)
    _lpFormKeep = failed.length ? lpFormSnap(document.getElementById('lpDetailBody'), page.Id) : null;
    await openDetail(page,
      failed.length ? `${failed.length} of ${todo.length} could not be assigned:\n• ${failed.join('\n• ')}` : null,
      done.length ? `✅ ${done.length} assignment${done.length === 1 ? '' : 's'} written and verified by re-reading the org.` : null);
  }

  // What holds each wanted slot right now: a FlexiPage Id (org default), a page
  // API name (app-level), or null. Read fresh — never from the screen.
  async function currentHolders(want, sobject) {
    const out = new Array(want.length).fill(null);
    if (want.some(a => a.kind === 'org')) {
      const desc = await readDescribe(sobject);
      want.forEach((a, i) => { if (a.kind === 'org') out[i] = lpOrgSlotHolder(desc, a.formFactor); });
    }
    const appIds = [...new Set(want.filter(a => a.kind !== 'org').map(a => a.appId))];
    for (const id of appIds) await refreshApp(id);
    for (let i = 0; i < want.length; i++) {
      const a = want[i];
      if (a.kind === 'org') continue;
      if (a.kind === 'artp' && !a.profileFull) a.profileFull = await profileFullName(a.profileId);
      out[i] = lpAppSlotHolder(_appMeta.get(a.appId), a);
    }
    return out;
  }

  // ── Remove assignments (one ✕, or all of them = Deactivate) ─────────────
  // idxs: indexes into the assignments on screen. The confirmation names each;
  // every one is checked against the org again right before it is removed
  // (a slot that another page holds by now is left alone), written through its
  // own path, and re-read.
  async function confirmRemove(page, metaRes, assignments, idxs, ctx) {
    if (typeof showModal !== 'function') return;
    const list = idxs.map(i => assignments[i]).filter(Boolean);
    if (!list.length) return;
    const all = list.length === assignments.length && list.length > 1;
    const hasOrg = list.some(a => a.kind === 'org');
    const gate = await sftkOrgWriteGate(_orgUrl);
    const sure = await sftkConfirmDestructive({
      title: all ? `Deactivate “${page.MasterLabel}”?` : 'Remove assignment?',
      icon: '⚠️',
      items: list.map(a => { const L = lpAssignmentWords(a); return { label: `${L.title} · ${a.formFactor === 'Small' ? 'Mobile' : 'Desktop'}${a.kind !== 'org' ? ` · ${a.appLabel || a.app}` : ''}${a.kind === 'artp' && a.recordType ? ` · ${a.recordType}` : ''}`, sub: L.fallback }; }),
      revOverride: {
        html: (all ? `Deactivating a page means removing every assignment it has: <strong>${esc(page.MasterLabel)}</strong> stops being shown to anyone.` : `<strong>${esc(page.MasterLabel)}</strong> stops being shown to this audience.`) +
          '<div class="sftk-cf-plan"><ol class="sftk-cf-rows">' +
          (hasOrg ? '<li><b>Fallback</b><span>Where it is the org default, users get Salesforce’s standard page for the object</span></li>' : '') +
          '<li><b>Scope</b><span>Only assignments this page still holds are removed — each is checked again first</span></li>' +
          '<li><b>Undo</b><span>Add them back any time from this screen</span></li></ol></div>',
        needsCheckbox: all,
        ack: 'I understand this page stops being shown to these users',
      },
      confirmLabel: all ? `⏸ Remove all ${list.length}` : 'Remove',
      production: gate.production ? { label: gate.label } : null,
    });
    if (!sure) return;
    await doRemove(page, list, ctx);
  }

  async function doRemove(page, list, ctx) {
    _wswInvalidate(ctx && ctx.sobject, [page && page.Id]);
    const bodyEl = document.getElementById('lpDetailBody');
    const formKeep = lpFormSnap(bodyEl, page.Id);
    const say = msg => { const b = document.getElementById('lpDetailBody'); if (b) b.innerHTML = sftkCat(msg); };
    if (bodyEl) say(list.length === 1 ? 'Removing assignment…' : `Removing ${list.length} assignments…`);
    const devName = ctx.devName, sobject = ctx.sobject;
    // History (sftk-history.js): one journal for this press.
    const j = sftkHistoryBegin({ tool: 'Lightning Pages', title: `✕ “${page.MasterLabel}” — ${list.length} assignment${list.length === 1 ? '' : 's'} removed`, orgUrl: _orgUrl });
    const done = [], failed = [], undoSteps = [];
    try {
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const tag = list.length > 1 ? `${i + 1}/${list.length} · ` : '';
        try {
          if (a.kind === 'org') {
            const r = await writeOrgDefault(sobject, a.formFactor, null, j, m => say(`${tag}${m}`), { id: page.Id, devName });
            if (!r.accepted) throw new Error(r.why);
            (r.ok ? done : failed).push(r.text);
            if (r.ok && !r.skipped) undoSteps.push(orgUndoStep(sobject, a.formFactor, page, page.Id));
          } else {
            say(`${tag}${esc(a.appLabel || a.app)}…`);
            const r = await writeAppAssignment(a, devName, true, j);
            if (!r.accepted) throw new Error(r.why);
            (r.ok ? done : failed).push(r.text);
          }
        } catch (e) {
          failed.push(`${lpAssignmentWords(a).title}${a.kind !== 'org' ? ` in ${a.appLabel || a.app}` : ''} (${a.formFactor === 'Small' ? 'Mobile' : 'Desktop'}): ${lpWhy(e.message)}`);
        }
      }
    } finally {
      _wswInvalidate(ctx && ctx.sobject, [page && page.Id]);    // again once the write is over (see doAdd)
      await sftkHistoryEnd(j, { undo: undoSteps.filter(Boolean).length
        ? { steps: undoSteps.filter(Boolean), note: 'App and profile assignments are not part of this undo — add them again from the page.' }
        : { none: done.length ? 'an app or profile assignment is put back on the page itself: open it here and add it again (an automatic undo would have to write the app’s whole definition back and could overwrite changes made since)' : 'nothing was confirmed changed, so there is nothing to undo' } });
    }
    _lpFormKeep = formKeep;
    await openDetail(page,
      failed.length ? `${failed.length} of ${list.length} could not be removed:\n• ${failed.join('\n• ')}` : null,
      done.length ? `✅ ${done.join(' · ')}` : null);
  }

  // ── Clone page ────────────────────────────────────────────

  // Convert a human label to a valid Salesforce API name:
  // strip non-alphanumeric chars, replace spaces with underscores, ensure starts with letter.
  function labelToApiName(label) {
    return (label || '')
      .trim()
      .replace(/[^A-Za-z0-9 _]/g, '')   // strip anything that isn't a letter, digit, space, or _
      .replace(/\s+/g, '_')             // spaces → underscores
      .replace(/_{2,}/g, '_')           // collapse repeated underscores
      .replace(/^[^A-Za-z]+/, '')       // must start with a letter
      .substring(0, 80)                 // max 80 characters
      || 'New_Page';                    // final fallback
  }

  // Show a modal dialog letting the user configure the clone (label, API name)
  // and, as a separate and deliberate choice, MOVE the original's assignments
  // to the copy. A slot shows one page: giving an assignment to the copy takes
  // it from the original. So that box starts unticked, says what it does, and
  // ticking it leads through the shared confirmation before anything moves.
  function openCloneDialog(page, metaRes, assignments, ctx) {
    if (typeof showModal !== 'function') return;

    const origLabel      = page.MasterLabel || page.DeveloperName || 'Page';
    const defaultLabel   = origLabel + ' Copy';
    const defaultApiName = labelToApiName(defaultLabel);
    const rowOf = a => {
      const L = lpAssignmentWords(a);
      return `${L.icon} ${esc(L.title)}${a.kind !== 'org' ? ' · ' + esc(a.appLabel || a.app) : ''}${a.kind === 'artp' && a.recordType ? ' · ' + esc(a.recordType) : ''} <span class="lp-rt-tag">${a.formFactor === 'Small' ? '📱' : '🖥'}</span>`;
    };
    const assignHtml = assignments.length > 0
      ? `<div class="lp-clone-asgn-list">${assignments.map(a => `<div class="lp-clone-asgn-row">${rowOf(a)}</div>`).join('')}</div>`
      : '';

    showModal(`
      <div class="modal-header">
        <span class="modal-icon">📋</span>
        <h2>Clone Page</h2>
      </div>
      <div class="modal-body">
        <p style="margin-bottom:12px;font-size:11px;color:var(--subtext)">
          Creates a copy of <strong>${esc(origLabel)}</strong> with the same layout and components. The copy is not shown to anyone until you assign it.
        </p>

        <label class="lp-clone-field-lbl">New Label</label>
        <input type="text" id="cloneLabel" class="lp-clone-input"
               value="${esc(defaultLabel)}" placeholder="Enter page label…" autocomplete="off">

        <label class="lp-clone-field-lbl" style="margin-top:10px">API Name</label>
        <input type="text" id="cloneApiName" class="lp-clone-input"
               value="${esc(defaultApiName)}" placeholder="New_Page_Name" autocomplete="off">
        <div class="lp-clone-hint">Letters, numbers, underscores only — must start with a letter.</div>

        ${assignments.length > 0 ? `
        <label class="lp-clone-field-lbl" style="margin-top:12px;display:flex;align-items:center;gap:6px;cursor:pointer">
          <input type="checkbox" id="cloneCopyAssignments">
          Also move the original’s ${assignments.length === 1 ? 'assignment' : assignments.length + ' assignments'} to the copy
        </label>
        <div id="cloneAssignPreview" style="display:none">
          <div class="lp-clone-hint" style="color:#b45309">⚠ The copy TAKES OVER these: users see the copy there, and <strong>${esc(origLabel)}</strong> stops being shown. You are asked to confirm before anything moves.</div>
          ${assignHtml}
        </div>` : '<input type="checkbox" id="cloneCopyAssignments" style="display:none">'}

        <div id="cloneError" class="lp-add-err" style="display:none;margin-top:8px"></div>
        <div id="cloneStatus" style="margin-top:8px"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modalCancel">Cancel</button>
        <button class="btn btn-primary"   id="cloneConfirmBtn">📋 Clone Page</button>
      </div>
    `);

    // Label → auto-update API name (until user manually edits the API name field)
    const labelInput   = document.getElementById('cloneLabel');
    const apiInput     = document.getElementById('cloneApiName');
    const copyAssignCb = document.getElementById('cloneCopyAssignments');
    const preview      = document.getElementById('cloneAssignPreview');
    let apiEdited = false;

    labelInput.addEventListener('input', () => {
      if (!apiEdited) apiInput.value = labelToApiName(labelInput.value);
    });
    apiInput.addEventListener('input', () => { apiEdited = true; });

    copyAssignCb?.addEventListener('change', () => {
      if (preview) preview.style.display = copyAssignCb.checked ? '' : 'none';
    });

    document.getElementById('modalCancel').addEventListener('click', () => {
      if (typeof closeModal === 'function') closeModal();
    });

    document.getElementById('cloneConfirmBtn').addEventListener('click', async () => {
      const label   = document.getElementById('cloneLabel').value.trim();
      const apiName = document.getElementById('cloneApiName').value.trim();
      const copyA   = !!document.getElementById('cloneCopyAssignments')?.checked && assignments.length > 0;
      const errEl   = document.getElementById('cloneError');

      errEl.style.display = 'none';
      if (!label)   { errEl.textContent = 'Label is required.'; errEl.style.display = ''; return; }
      if (!apiName) { errEl.textContent = 'API Name is required.'; errEl.style.display = ''; return; }
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(apiName)) {
        errEl.textContent = 'API Name must start with a letter and contain only letters, numbers, and underscores.';
        errEl.style.display = '';
        return;
      }
      // 2026-11-14: a Metadata deploy is an upsert — an API name that is
      // already taken would silently OVERWRITE that page (undo 'none'), and
      // no DUPLICATE_DEVELOPER_NAME error ever comes back. Refuse up front
      // from the loaded list; doClone re-checks the org right before writing.
      if (lpCloneNameTaken(allPages, apiName)) {
        errEl.textContent = `A page with the API name "${apiName}" already exists — choose a different API name.`;
        errEl.style.display = '';
        return;
      }
      const friendly = raw => {
        if (/DUPLICATE_DEVELOPER_NAME|duplicate.*developer.?name/i.test(raw)) return `A page with the API name "${apiName}" already exists — choose a different API name.`;
        if (/invalid.*(?:character|name)|INVALID_NAME/i.test(raw)) return 'The API name is not valid — use letters, numbers, and underscores, starting with a letter.';
        return lpWhy(raw);
      };

      if (copyA) {
        // Moving assignments changes what users see: the shared confirmation
        // (and the typed org name on production) comes first. It replaces
        // this dialog; progress then shows on the page itself.
        const gate = await sftkOrgWriteGate(_orgUrl);
        const sure = await sftkConfirmDestructive({
          title: `Clone “${origLabel}” and move its assignments`,
          icon: '📋',
          items: assignments.map(a => { const L = lpAssignmentWords(a); return { label: `${L.title} · ${a.formFactor === 'Small' ? 'Mobile' : 'Desktop'}${a.kind !== 'org' ? ` · ${a.appLabel || a.app}` : ''}${a.kind === 'artp' && a.recordType ? ` · ${a.recordType}` : ''}`, sub: `moves from “${origLabel}” to “${label}”` }; }),
          revOverride: { html: `<strong>${esc(origLabel)}</strong> stops being shown at every assignment listed above.` +
              `<div class="sftk-cf-plan"><ol class="sftk-cf-rows"><li><b>Writes</b><span>Creates <strong>${esc(label)}</strong> (${esc(apiName)}), then gives it every assignment listed above</span></li>` +
              '<li><b>If it fails</b><span>If the copy cannot be created, nothing is moved</span></li></ol></div>',
            needsCheckbox: true, ack: 'I understand users will see the copy instead of the original' },
          confirmLabel: '📋 Clone and move',
          production: gate.production ? { label: gate.label } : null,
        });
        if (!sure) return;
        const say = msg => { const b = document.getElementById('lpDetailBody'); if (b) b.innerHTML = sftkCat(msg); };
        try { await doClone(page, metaRes, assignments, label, apiName, true, ctx, say); }
        catch (e) { await openDetail(page, `The page was not cloned: ${friendly(e.message || String(e))}. Nothing was moved.`); }
        return;
      }

      const btn      = document.getElementById('cloneConfirmBtn');
      const statusEl = document.getElementById('cloneStatus');
      btn.disabled    = true;
      btn.textContent = '⏳ Cloning…';
      const say = msg => { const el = document.getElementById('cloneStatus'); if (el) el.innerHTML = sftkCatSm(msg); };
      say('Cloning page…');

      try {
        await doClone(page, metaRes, assignments, label, apiName, false, ctx, say);
        if (typeof closeModal === 'function') closeModal();
      } catch (e) {
        btn.disabled    = false;
        btn.textContent = '📋 Clone Page';
        if (statusEl) statusEl.innerHTML = '';
        const raw = e.message || String(e);
        errEl.title = raw;
        errEl.textContent = '❌ ' + friendly(raw);
        errEl.style.display = '';
      }
    });
  }

  // Deploy a cloned FlexiPage and, when asked and confirmed, move the
  // original's assignments to it.
  async function doClone(page, metaRes, assignments, newLabel, newApiName, moveAssignments, ctx, say) {
    // ── 1. Build the clone metadata ──────────────────────────
    const cloneMeta = JSON.parse(JSON.stringify(metaRes.Metadata || {}));
    cloneMeta.masterLabel = newLabel;
    delete cloneMeta.pageAssignments;  // not a field of a FlexiPage
    delete cloneMeta.publishStatus;    // not a field of a FlexiPage

    // Create a fake metaRes-shape so buildFlexiPageZip uses the new developer name
    const cloneMetaRes = { FullName: newApiName, Metadata: cloneMeta };
    const zipBase64    = buildFlexiPageZip(cloneMetaRes);

    // 2026-11-14: the deploy below is an upsert, so a taken API name would
    // overwrite that page and the verify would find it and say "created".
    // allPages can be stale (another tab, App Builder), so ask the org right
    // before writing. A failed check refuses too — never guess it is free.
    say('Checking the API name is free…');
    const taken = await bg({
      type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: true,
      query: `SELECT Id,DeveloperName,NamespacePrefix,ManageableState FROM FlexiPage WHERE DeveloperName='${newApiName}'`
    });
    if (!taken || taken.error) throw new Error(`Could not check whether the API name "${newApiName}" is free (${lpWhy(taken?.error)}) — nothing was written.`);
    // 2026-11-15: an installed package's page ns__X does not hold the name X — the deploy makes a separate page.
    if (lpCloneNameTaken(taken.records, newApiName)) throw new Error('DUPLICATE_DEVELOPER_NAME');

    // History: one journal for this Clone Page click. Undo is `none` —
    // cloning only ever CREATES a page; there is no previous copy to go
    // back to.
    const journal = sftkHistoryBegin({ tool: 'Lightning Pages', title: `📋 Clone → "${newApiName}"`, orgUrl: _orgUrl });
    say('Deploying cloned page…');
    let newPage = null;
    let wr;
    try {
    // confirmed-by: openCloneDialog's Clone Page form (the only caller —
    // label/API name are reviewed there before the Clone Page button writes;
    // moving assignments goes through sftkConfirmDestructive there first)
    // The write discipline (sftk-write.js): the deploy is the write, the
    // FlexiPage lookup below is the verify — never trust the deploy's own
    // answer for whether the clone actually exists.
    wr = await sftkWriteVerified({
      describe: `"${newApiName}" clone`,
      journal,
      write: () => bg({ type: 'SF_METADATA_DEPLOY', orgUrl: _orgUrl, sid: _sid, zipBase64 }),
      verify: async () => {
        say('Locating new page…');
        const findRes = await bg({
          type: 'SF_QUERY', orgUrl: _orgUrl, sid: _sid, tooling: true,
          query: `SELECT Id,DeveloperName,MasterLabel,Type,EntityDefinitionId,ManageableState,NamespacePrefix ` +
                 `FROM FlexiPage WHERE DeveloperName='${newApiName}'`
        });
        if (findRes.error) return { ok: false, text: 'Could not locate cloned page: ' + findRes.error };
        // 2026-11-15: never an installed package's page of the same name — that one is not the clone.
        newPage = lpCloneFindOwn(findRes.records);
        return { ok: !!newPage, text: newPage ? null : `Cloned page "${newApiName}" not found after deploy — it may have been created under a different namespace.` };
      },
    });
    } finally {
      await sftkHistoryEnd(journal, { undo: { none: `cloning creates a new page — there is no previous copy to undo to; delete "${newApiName}" by hand in Lightning App Builder if you no longer want it` } });
    }
    if (!wr.accepted) throw new Error((wr.raw && wr.raw.error) || 'refused');
    if (!wr.ok) throw new Error(wr.text);

    // Add to the in-memory list so it appears without a full reload
    allPages.push({ ...newPage, PublishStatus: 'Unassigned', _isOrgDefault: false });

    // ── 2. Move the assignments (confirmed in the dialog) ─────
    if (!moveAssignments || !assignments.length) { await openDetail(newPage, null, `✅ “${newLabel}” created. It is not shown to anyone yet — assign it below.`); return; }
    _wswInvalidate(ctx && ctx.sobject, [page && page.Id, newPage && newPage.Id]);
    const sobject = ctx.sobject;
    // History: one journal for the move; an org default can be handed back to
    // the original, app-level ones are re-assigned from the original's page.
    const j2 = sftkHistoryBegin({ tool: 'Lightning Pages', title: `📋 “${newLabel}” takes over ${assignments.length} assignment${assignments.length === 1 ? '' : 's'} of “${page.MasterLabel}”`, orgUrl: _orgUrl });
    const done = [], failed = [], undoSteps = [];
    try {
      for (let i = 0; i < assignments.length; i++) {
        const a = assignments[i];
        const tag = `${i + 1}/${assignments.length}`;
        try {
          let r;
          if (a.kind === 'org') {
            r = await writeOrgDefault(sobject, a.formFactor, { id: newPage.Id, devName: newApiName }, j2, m => say(`${tag} · ${m}`));
            if (r.accepted && r.ok) undoSteps.push(orgUndoStep(sobject, a.formFactor, page, page.Id));
          } else {
            say(`${tag} · ${esc(a.appLabel || a.app)}…`);
            r = await writeAppAssignment(a, newApiName, false, j2);
          }
          if (!r.accepted) throw new Error(r.why);
          (r.ok ? done : failed).push(r.text);
        } catch (e) {
          failed.push(`${lpAssignmentWords(a).title}${a.kind !== 'org' ? ` in ${a.appLabel || a.app}` : ''}: ${lpWhy(e.message)}`);
        }
      }
    } finally {
      _wswInvalidate(ctx && ctx.sobject, [page && page.Id, newPage && newPage.Id]);    // again once the move is over (see doAdd)
      await sftkHistoryEnd(j2, { undo: undoSteps.filter(Boolean).length
        ? { steps: undoSteps.filter(Boolean), note: 'App and profile assignments are not part of this undo — assign them to the original again from its page.' }
        : { none: done.length ? 'app and profile assignments are handed back on the original page itself: open it here and assign them again' : 'nothing was confirmed changed, so there is nothing to undo' } });
    }
    await openDetail(newPage,
      failed.length ? `${failed.length} of ${assignments.length} assignments could not be moved (the original keeps them):\n• ${failed.join('\n• ')}` : null,
      `✅ “${newLabel}” created${done.length ? ` and now holds ${done.length} assignment${done.length === 1 ? '' : 's'} of “${page.MasterLabel}” — verified by re-reading the org` : ''}.`);
  }

  // ── Fetch users for a profile ─────────────────────────────
  // Returns { users, error }. A failed read is NEVER remembered as an empty
  // list (it used to be: a 404 then read "No active users on this profile"
  // until the next refresh).
  async function fetchUsers(profileId) {
    if (profileUserCache[profileId]) return { users: profileUserCache[profileId], error: null };
    const res = await bg({
      type: 'SF_QUERY_ALL', orgUrl: _orgUrl, sid: _sid, tooling: false, _suppressError: true,
      query: `SELECT Id,Name,Username FROM User ` +
             `WHERE ProfileId='${profileId}' AND IsActive=true ORDER BY Name`
    });
    if (!res || res.error) return { users: [], error: (res && res.error) || 'no answer' };
    profileUserCache[profileId] = res.records || [];
    return { users: profileUserCache[profileId], error: null };
  }

  // ── Assignment writes ───────────────────────────────────────
  // Two places, two mechanics (see the note above ensureApps):
  //   • Org default            → a Metadata deploy of CustomObject.actionOverrides
  //                              (type Flexipage + the page, or type Default to clear)
  //   • App default / app + record type + profile
  //                            → a Tooling PATCH of the CustomApplication
  // Both are judged by RE-READING the org, never by the request's own answer.

  // The object's describe, fresh (the `?_=` defeats the browser's HTTP cache —
  // this module writes an org default and reads it straight back).
  async function readDescribe(sobject) {
    await _lpResolveEntityNames([sobject]);
    const api = _lpEntityName(sobject) || sobject;
    const d = await bg({ type: 'SF_REST_GET', orgUrl: _orgUrl, sid: _sid, _suppressError: true,
      path: `services/data/v62.0/sobjects/${api}/describe/?_=${Date.now()}` });
    if (!d || d.error || !Array.isArray(d.actionOverrides)) throw new Error((d && d.error) || 'the object could not be described');
    return d;
  }

  // The deploy package for ONE org-default slot. devName = the page to show;
  // null = back to Salesforce's standard page (type Default carries no content).
  function orgOverrideZip(sobject, formFactor, devName) {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">',
      '    <actionOverrides>',
      '        <actionName>View</actionName>',
    ];
    if (devName) lines.push(`        <content>${escXml(devName)}</content>`);
    lines.push(
      `        <formFactor>${escXml(formFactor)}</formFactor>`,
      '        <skipRecordTypeSelect>false</skipRecordTypeSelect>',
      `        <type>${devName ? 'Flexipage' : 'Default'}</type>`,
      '    </actionOverrides>',
      '</CustomObject>'
    );
    const pkgLines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
      '    <types>',
      `        <members>${escXml(sobject)}</members>`,
      '        <name>CustomObject</name>',
      '    </types>',
      '    <version>62.0</version>',
      '</Package>',
    ];
    const enc = new TextEncoder();
    return buildStoredZip([
      { name: 'package.xml',               data: enc.encode(pkgLines.join('\n')) },
      { name: `objects/${sobject}.object`, data: enc.encode(lines.join('\n'))   },
    ]);
  }

  // Set (target = { id, devName }) or clear (target = null) the org default of
  // one form factor. Clearing happens ONLY while `holder` still holds the slot:
  // a "Default" deploy resets whatever page is the org default at that moment,
  // so it is never sent blind (it used to be: ⏸ Deactivate on a page that was
  // active through an app reset ANOTHER page's org default).
  // Returns { accepted, ok, text, why, skipped }.
  async function writeOrgDefault(sobject, formFactor, target, journal, say, holder) {
    const ffWord = formFactor === 'Small' ? 'Mobile' : 'Desktop';
    const id15 = x => String(x || '').substring(0, 15).toLowerCase();
    if (!target) {
      const now = lpOrgSlotHolder(await readDescribe(sobject), formFactor);
      if (!now || id15(now) !== id15(holder.id)) {
        return { accepted: true, ok: true, skipped: true,
          text: `Org default (${ffWord}): this page no longer holds it${now ? ' — another page does, and it was left alone' : ''}; nothing to remove` };
      }
    }
    const zipBase64 = orgOverrideZip(sobject, formFactor, target ? target.devName : null);
    // confirmed-by: doAdd's / confirmRemove's / the clone's sftkConfirmDestructive (the only callers)
    // The write discipline (sftk-write.js): the deploy is the write; the verify
    // re-reads the object's describe until it shows the intended page in the
    // slot. Salesforce can take a few seconds to reflect a deploy — the wait is
    // shown, counted, and bounded.
    const wr = await sftkWriteVerified({
      describe: `${sobject} org default (${ffWord})`,
      journal,
      write: () => bg({ type: 'SF_METADATA_DEPLOY', orgUrl: _orgUrl, sid: _sid, zipBase64 }),
      verify: async () => {
        for (let n = 1; n <= 8; n++) {
          if (say) say(`Org default (${ffWord}): written — re-reading the org to confirm it (${n} of 8)…`);
          let seen;
          try { seen = lpOrgSlotHolder(await readDescribe(sobject), formFactor); } catch (_) { seen = undefined; }
          const good = seen === undefined ? false
            : target ? (!!seen && id15(seen) === id15(target.id))
            : !(seen && id15(seen) === id15(holder.id));
          if (good) return { ok: true, text: null };
          await new Promise(r => setTimeout(r, 2500));
        }
        return { ok: false, text: null };
      },
    });
    if (!wr.accepted) return { accepted: false, why: (wr.raw && wr.raw.error) || wr.text || 'refused' };
    return { accepted: true, ok: wr.ok,
      text: wr.ok ? `Org default (${ffWord}) ${target ? 'set' : 'removed'}`
        : `Org default (${ffWord}): Salesforce accepted the change, but 20 seconds later the org still does not show it — open the page again in a minute to check` };
  }

  // The History undo step for one org-default slot: put back what held it.
  // prevId set but the page not in this tool's list → no step (it cannot be named).
  function orgUndoStep(sobject, formFactor, prevPage, prevId) {
    if (prevId && !prevPage) return null;
    const ffWord = formFactor === 'Small' ? 'Mobile' : 'Desktop';
    return {
      describe: prevPage
        ? `Make “${prevPage.MasterLabel}” the org default of ${sobject} (${ffWord}) again`
        : `Clear the org default of ${sobject} (${ffWord}) again`,
      // verified-by: sftkHistoryUndo runs this step through sftkWriteVerified with the re-read below
      msg: { type: 'SF_METADATA_DEPLOY', zipBase64: orgOverrideZip(sobject, formFactor, prevPage ? (lpPageIsPackaged(prevPage) && prevPage.NamespacePrefix ? `${prevPage.NamespacePrefix}__${prevPage.DeveloperName}` : prevPage.DeveloperName) : null) },
      // An org default is not in SOQL: the re-read is the object's describe
      // (the same read this tool judges its own write by), repeated while the
      // deploy settles.
      verify: { path: `services/data/v62.0/sobjects/${sobject}/describe/`, pick: 'actionOverrides',
        where: [{ field: 'name', equals: 'View' }, { field: 'formFactor', equals: formFactor === 'Small' ? 'SMALL' : 'LARGE' }],
        ...(prevPage ? { field: 'pageId', equals: prevPage.Id } : { absent: true }),
        retries: 8,
        text: { ok: `${sobject} org default (${ffWord}) is ${prevPage ? `“${prevPage.MasterLabel}”` : 'Salesforce’s standard page'} again — verified by re-reading the org`,
                bad: `${sobject} org default (${ffWord}): accepted by Salesforce, but the org does not show ${prevPage ? `“${prevPage.MasterLabel}”` : 'the standard page'} there` } },
    };
  }

  // Assign (remove = false) or clear (remove = true) ONE app-level slot.
  // The PATCH carries the app's whole current definition (every field but the
  // two override lists is replaced by a PATCH) plus only the changed entry (the
  // lists are merged). The re-read of the app is the verdict.
  // Returns { accepted, ok, text, why }.
  async function writeAppAssignment(a, devName, remove, journal) {
    const what = `${lpAssignmentWords(a).title} in ${a.appLabel || a.app} (${a.formFactor === 'Small' ? 'Mobile' : 'Desktop'}${a.kind === 'artp' && a.recordType ? `, record type ${a.recordType}` : ''})`;
    const before = await refreshApp(a.appId);
    if (remove && !lpAppHas(before, a, devName)) {
      return { accepted: true, ok: true, text: `${what}: this page no longer holds it — nothing to remove` };
    }
    const body = { Metadata: { ...sftkMetaForPatch(before), ...lpAppDelta(a, devName, remove) } };
    // confirmed-by: doAdd's / confirmRemove's / the clone's sftkConfirmDestructive (the only callers)
    const wr = await sftkWriteVerified({
      describe: what,
      journal,
      write: () => bg({ type: 'SF_PATCH', orgUrl: _orgUrl, sid: _sid, _suppressError: true,
        path: `services/data/v62.0/tooling/sobjects/CustomApplication/${a.appId}`, body }),
      verify: async () => {
        const now = await refreshApp(a.appId);
        return { ok: lpAppHas(now, a, devName) === !remove, text: null };
      },
    });
    if (!wr.accepted) return { accepted: false, why: (wr.raw && wr.raw.error) || wr.text || 'refused' };
    return { accepted: true, ok: wr.ok,
      text: wr.ok ? `${what} ${remove ? 'removed' : 'assigned'}`
        : `${what}: Salesforce accepted the change, but the app does not show it on re-read — check it in Lightning App Builder` };
  }

  // ── Metadata Deploy helpers ──────────────────────────────

  // Escape XML special characters in text content
  function escXml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Keys that must be stripped from the Metadata Deploy XML payload.
  // 'attributes' is a Tooling API sObject descriptor injected on every nested object
  // and is never a valid XSD element — always skip it.
  // NOTE: 'identifier' is intentionally NOT skipped here.  It is a valid FlexiPage
  // XSD field (unique per componentInstance) and is REQUIRED by certain components
  // such as 'flowruntime:interview'.  Stripping it causes a deploy error:
  //   "The '...' component instance doesn't have an identifier specified."
  // 'identifier' IS stripped for Tooling API PATCH payloads via TOOLING_INTERNAL_KEYS.
  const XML_SKIP_KEYS = new Set(['attributes']);

  // XSD-defined child-element orderings for FlexiPage nested types.
  // Key = the XML element name whose children follow this specific order.
  // ONLY needed where the XSD order differs from alphabetical — most nested types
  // (FlexiPageRegion, FlexiPageComponentProperty, UiFormulaCriterion, etc.) happen
  // to be alphabetical. The critical exception is FlexiPageComponentInstance where
  // 'componentName' (the identifier) must come BEFORE 'componentInstanceProperties'
  // even though 'componentI' < 'componentN' alphabetically.
  const ELEMENT_CHILD_ORDERS = {
    // FlexiPageComponentInstance — componentName is the XSD identifier and MUST come
    // before componentInstanceProperties even though alphabetically 'componentI' < 'componentN'.
    // Two keys are needed:
    //   'componentInstance'  — the singular element inside itemInstances arrays
    //   'componentInstances' — the top-level FlexiPage array element (same XSD type)
    componentInstance: [
      'componentName',
      'componentInstanceProperties',
      'identifier',        // valid XSD field — required by some components (e.g. flowruntime:interview)
      'visibilityRule',
    ],
    componentInstances: [
      'componentName',
      'componentInstanceProperties',
      'identifier',        // same as above — both key names map to the same XSD type
      'visibilityRule',
    ],
    // FlexiPageEventHandler (each pageAssignment item) — alphabetical = correct
    pageAssignments: [
      'app', 'default', 'formFactor', 'profile', 'recordType',
    ],
  };

  // Recursively converts a JSON value to XML lines for the given element name.
  // Arrays → repeated sibling elements; objects → nested children; primitives → text nodes.
  // Null / undefined / empty-string values are skipped.
  // Tooling-internal keys (XML_SKIP_KEYS) are skipped at every level.
  // Nested object keys are ordered by ELEMENT_CHILD_ORDERS when a known ordering exists,
  // otherwise sorted alphabetically.
  function valueToXmlLines(key, value, indent) {
    if (XML_SKIP_KEYS.has(key)) return [];
    if (value === null || value === undefined) return [];
    if (Array.isArray(value)) {
      return value.flatMap(item => valueToXmlLines(key, item, indent));
    }
    if (typeof value === 'object') {
      const knownOrder = ELEMENT_CHILD_ORDERS[key];
      const rawKeys    = Object.keys(value).filter(k => !XML_SKIP_KEYS.has(k));
      const orderedKeys = knownOrder
        ? [
            ...knownOrder.filter(k => rawKeys.includes(k)),
            ...rawKeys.filter(k => !knownOrder.includes(k)).sort(),
          ]
        : rawKeys.sort();
      const children = orderedKeys.flatMap(k => valueToXmlLines(k, value[k], indent + '    '));
      if (children.length === 0) return [];
      return [`${indent}<${key}>`, ...children, `${indent}</${key}>`];
    }
    const str = String(value);
    if (str === '') return [];
    return [`${indent}<${key}>${escXml(str)}</${key}>`];
  }

  // The complete set of valid top-level FlexiPage fields in the Metadata XSD,
  // in the exact schema-defined order (mostly alphabetical, with pageAssignments last
  // because it was added to the schema later and lives after 'template').
  //
  // The Tooling API GET response injects extra fields (e.g. 'type', 'namespace',
  // 'manageableState', internal IDs, etc.) that the Metadata XSD rejects.
  // Using an explicit ordered list means we never accidentally include them,
  // regardless of what the Tooling API decides to return in the future.
  const FLEXIPAGE_FIELD_ORDER = [
    'actionOverrides',
    'availableQuickActions',
    'component',
    'componentInstances',
    'componentName',
    'description',
    'events',              // API v53.0+ — dynamic interactions / LWC event broadcasting
    'flexiPageRegions',
    'isTemplate',
    'masterLabel',
    'parentFlexiPage',
    'platformActionlist',
    // publishStatus is intentionally omitted — a FlexiPage has no such field (read
    // live: the key does not exist). A page is "active" exactly when something
    // assigns it; there is nothing to write here.
    'quickActionList',
    'sobjectType',
    'summaryLayout',
    'template',
    'type',                // RecordPage | AppPage | HomePage | UtilityBar | etc.
    // pageAssignments is intentionally omitted — not a valid FlexiPage XSD write target.
    // Assignments live in ActionOverride (org default) and CustomApplication (app default).
  ];

  // Build FlexiPage XML from the Tooling API Metadata object.
  // Only fields listed in FLEXIPAGE_FIELD_ORDER are emitted (whitelist approach) to
  // prevent Tooling-API-internal fields from breaking XSD sequence validation.
  //
  // NOTE: pageAssignments is intentionally NOT included here.
  // Page assignments are stored in CustomObject.actionOverrides (Org Default) and
  // CustomApplication.profileActionOverrides (App Default / Profile), NOT in the
  // FlexiPage metadata XML.  Including pageAssignments causes XSD validation to fail
  // because it is not a valid element in the FlexiPage XSD schema.
  function buildFlexiPageXml(metadata) {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">'
    ];

    for (const key of FLEXIPAGE_FIELD_ORDER) {
      if (key in metadata && metadata[key] != null) {
        lines.push(...valueToXmlLines(key, metadata[key], '    '));
      }
    }

    lines.push('</FlexiPage>');
    return lines.join('\n');
  }

  function buildPackageXml(developerName) {
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
      '    <types>',
      `        <members>${escXml(developerName)}</members>`,
      '        <name>FlexiPage</name>',
      '    </types>',
      '    <version>62.0</version>',
      '</Package>'
    ].join('\n');
  }

  // Fields the Tooling API injects into its JSON responses that do NOT exist in the
  // Metadata XSD schema. Sending these back in a PATCH causes the server-side XSD
  // validator to go out of sequence, which manifests as a cascade of misleading
  // "X invalid at this location" errors on the NEXT valid field it encounters.
  // Known offenders:
  //   'attributes'  — sObject descriptor { type, url } on every nested object
  //   'identifier'  — internal UUID on componentInstances entries
  const TOOLING_INTERNAL_KEYS = new Set(['attributes', 'identifier']);

  // Recursively remove all Tooling-API-internal keys from a metadata object so the
  // payload is clean for a PATCH write (Tooling API validates Metadata compound
  // against the same XSD schema as Metadata Deploy).
  function stripToolingFields(obj) {
    if (Array.isArray(obj)) return obj.map(stripToolingFields);
    if (obj && typeof obj === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(obj)) {
        if (TOOLING_INTERNAL_KEYS.has(k)) continue;         // drop Tooling-internal keys
        if (v === null || v === undefined) continue;         // drop null/undefined — non-nillable XSD fields reject them
        if (Array.isArray(v) && v.length === 0) continue;   // drop empty arrays at ALL levels — Tooling API serialises
                                                             // them as empty XML elements whose required children then
                                                             // fail XSD validation, cascading as a misleading error on
                                                             // the next valid field (publishStatus, etc.)
        out[k] = stripToolingFields(v);
      }
      return out;
    }
    return obj;
  }

  // Prepare a FlexiPage Metadata object for a Tooling API PATCH.
  //
  // The Tooling API validates the Metadata compound field against the FlexiPage XSD.
  // Two problems if we just forward the raw GET response:
  //   1. The GET injects extra fields (type, namespace, manageableState, sobjectType as
  //      an ID, etc.) that are NOT in the XSD.  They trigger cascade "X invalid at this
  //      location" errors on the NEXT valid field the validator sees.
  //   2. pageAssignments is NONCREATABLE/NONUPDATABLE on FlexiPage — it must be omitted.
  //
  // Solution: use FLEXIPAGE_FIELD_ORDER as both a whitelist and an ordering guide,
  // exactly like buildFlexiPageXml does.  Only known-valid fields are emitted, in
  // XSD-defined order, with Tooling-internal keys stripped from nested objects.
  function prepareMetadata(meta) {
    const stripped = stripToolingFields(meta);
    if (!stripped || typeof stripped !== 'object' || Array.isArray(stripped)) return stripped;

    // Emit only the fields listed in FLEXIPAGE_FIELD_ORDER, in schema order.
    // Any field the Tooling API injected that isn't in this list is silently dropped.
    const result = {};
    for (const k of FLEXIPAGE_FIELD_ORDER) {
      const v = stripped[k];
      if (v == null) continue;                             // skip null/undefined
      if (Array.isArray(v) && v.length === 0) continue;   // skip empty arrays — XSD rejects them
      result[k] = v;
    }
    return result;
  }

  // Build an uncompressed (stored) ZIP and return it as a base64 string.
  // files: [{ name: string, data: Uint8Array }]. Delegates to the shared
  // builder in sftk-zip.js (loaded before this module in popup.html).
  function buildStoredZip(files) {
    return window.sftkBuildStoredZip(files);
  }

  // Build a ready-to-deploy base64 ZIP for a FlexiPage Metadata Deploy.
  // Used for any future FlexiPage-level metadata changes (not page assignments —
  // those are managed via ActionOverride / CustomApplication separately).
  function buildFlexiPageZip(metaRes) {
    const developerName = metaRes.FullName;
    const metadata      = metaRes.Metadata;
    const enc = new TextEncoder();
    return buildStoredZip([
      { name: 'package.xml',
        data: enc.encode(buildPackageXml(developerName)) },
      { name: `flexipages/${developerName}.flexipage`,
        data: enc.encode(buildFlexiPageXml(metadata)) }
    ]);
  }

  // ── Helpers ──────────────────────────────────────────────

  function humanType(type) {
    const map = {
      RecordPage: 'Record Page', AppPage:    'App Page',
      HomePage:   'Home Page',   UtilityBar: 'Utility Bar',
      FlowPage:   'Flow Page',   LoginPage:  'Login Page',
      Other:      'Other'
    };
    return map[type] || type || 'Other';
  }

  function typeIcon(type) {
    const map = {
      RecordPage: '📋', AppPage:    '🖥',
      HomePage:   '🏠', UtilityBar: '🔧',
      FlowPage:   '⚡', LoginPage:  '🔐',
      Other:      '📄'
    };
    return map[type] || '📄';
  }

  function setLoading(show) {
    const el = document.getElementById('lpLoading');
    if (el) el.style.display = show ? '' : 'none';
  }

  function setContent(html) {
    const el = document.getElementById('lpContent');
    if (el) el.innerHTML = html;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function bgRaw(msg) {
    return new Promise(resolve => {
      chrome.runtime.sendMessage(msg, resp => {
        resolve(resp || { error: chrome.runtime.lastError?.message || 'No response' });
      });
    });
  }

  // bg — sends a message to the background worker.
  // background.js already retries once on SESSION_EXPIRED with a fresh cookie read.
  // If that retry also fails, this function reads the session itself, updates
  // the module's own _orgUrl/_sid, and retries once more — no user action needed
  // as long as the Salesforce org tab is still open.
  async function bg(msg) {
    const _t   = window.SFToolkitDebug?.enabled ? Date.now() : null;
    const resp = await bgRaw(msg);
    // ── Debug logging ────────────────────────────────────────
    if (window.SFToolkitDebug?.enabled) {
      const dur = _t !== null ? Date.now() - _t : null;
      const tag = msg.query?.substring(0, 80) || msg.path || msg.sobject || '';
      window.SFToolkitDebug.log('pages',
        resp?.error === 'SESSION_EXPIRED' ? 'session'
          : resp?.error ? (msg._suppressError ? 'warn' : 'error')
          : 'api',
        `${msg.type}${tag ? '  ' + tag : ''}`, resp?.error || null, dur);
    }
    if (resp?.error !== 'SESSION_EXPIRED') return resp;

    const fresh = await bgRaw({ type: 'GET_SF_SESSION', activeTabUrl: _orgUrl });
    // 2026-11-14: pinned to the org this tab was opened on. GET_SF_SESSION
    // falls back to ANY open org tab when this org has none, and the retried
    // message can be a write (an org-default deploy is name-based, so it would
    // land in the other org, verify there, and leave Undo aimed at this one).
    // A different org, or the same dead sid, ends here as SESSION_EXPIRED —
    // the same rule as popup.js sendBg (freshIsCorrectOrg) and background.js.
    if (lpSessionRetryOk(_orgUrl, msg.sid !== undefined ? msg.sid : _sid, fresh)) {
      _orgUrl = fresh.orgUrl;
      _sid    = fresh.sid;
      const retry = msg.sid !== undefined
        ? { ...msg, orgUrl: fresh.orgUrl, sid: fresh.sid }
        : msg;
      return bgRaw(retry);
    }
    return resp;
  }

  return { init, updateSession };
})();

// ============================================================
// N3 — Lightning page assignment precedence (PURE, unit-tested)
//
// These live at column 0 (outside the IIFE) on purpose: test/extract.mjs can
// only materialize top-level `function NAME(` declarations, and the whole
// point of N3 is that the precedence rule is testable rather than buried in a
// render function. They reference no file-level state — everything they need
// arrives as arguments. Function declarations hoist, so the IIFE above can
// call them even though it is evaluated first.
//
// Salesforce resolves competing FlexiPage assignments by SPECIFICITY: the
// assignment naming the most dimensions wins. We score the three dimensions
// independently so the documented chain falls out of the arithmetic:
//
//   app(4) + profile(2) + recordType(1)
//
//     App + Record Type + Profile   7   ← most specific
//     App + Profile                 6
//     App + Record Type             5
//     App default                   4
//     Record Type + Profile         3
//     Profile                       2
//     Record Type                   1
//     Org default                   0   ← least specific
//
// This satisfies the required chain
//   record-type + app + profile > app + profile > app default > org default
// and gives the in-between combinations a defensible, deterministic slot
// instead of an arbitrary one.
// ============================================================

// Specificity score for a single page assignment. -1 for a non-object input so
// a malformed assignment can never outrank a real one.
function lpAssignmentRank(a) {
  if (!a || typeof a !== 'object') return -1;
  const has = v => !!(v !== null && v !== undefined && String(v).trim() !== '');
  return (has(a.app) ? 4 : 0) + (has(a.profile) ? 2 : 0) + (has(a.recordType) ? 1 : 0);
}

// Human name for the rule tier an assignment sits in — used verbatim in the UI
// so the reason string names the rule the user would recognise in App Builder.
function lpScopeLabel(a) {
  const has = v => !!(v !== null && v !== undefined && String(v).trim() !== '');
  const hasApp = has(a && a.app), hasProfile = has(a && a.profile), hasRt = has(a && a.recordType);
  if (!hasApp && !hasProfile && !hasRt) return 'Org default';
  if (hasApp && !hasProfile && !hasRt) return 'App default';
  const bits = [];
  if (hasApp) bits.push('App');
  if (hasRt) bits.push('Record Type');
  if (hasProfile) bits.push('Profile');
  return bits.join(' + ');
}

// Does this assignment apply to a user in this context?
// An assignment constrains only the dimensions it names: an assignment with no
// app applies in every app, one with no record type applies to every record
// type. A dimension the assignment DOES name must match the context exactly.
// A context dimension left null/'' means "not in that app / no record type",
// so an assignment that names one does not apply.
function lpMatchesUser(a, ctx) {
  if (!a || typeof a !== 'object' || !ctx || typeof ctx !== 'object') return false;
  const norm = v => (v === null || v === undefined) ? '' : String(v).trim().toLowerCase();
  const aApp = norm(a.app), aProf = norm(a.profile), aRt = norm(a.recordType), aFf = norm(a.formFactor);
  const cApp = norm(ctx.app), cProf = norm(ctx.profile), cRt = norm(ctx.recordType), cFf = norm(ctx.formFactor);
  if (aProf && aProf !== cProf) return false;
  if (aApp  && aApp  !== cApp)  return false;
  if (aRt   && aRt   !== cRt)   return false;
  // Form factor: only compared when BOTH sides state one. Salesforce defaults a
  // missing formFactor to Large, but an unstated context means "either", and we
  // would rather over-report a row than silently hide a page a user can see.
  if (aFf && cFf && aFf !== cFf) return false;
  return true;
}

// Pick the winning assignment for a user context.
//
// Returns { winner, rank, scope, reason, matched, beaten }:
//   winner  — the assignment object that wins, or null if none matches
//   rank    — its specificity score (-1 when nothing matched)
//   scope   — lpScopeLabel of the winner ('None' when nothing matched)
//   reason  — plain-English sentence naming the rule that won and what it beat
//   matched — every applicable assignment, already sorted winner-first
//   beaten  — matched.slice(1)
//
// Ties (two assignments at the same specificity) are broken deterministically:
//   1. an assignment explicitly flagged `default: true` wins
//   2. then alphabetically on app / record type / profile / page label
//   3. then original array order
// Salesforce does not document its own tie-break, so `reason` says so out loud
// rather than implying we know which one the org will really render.
function lpResolveWinner(assignments, userContext) {
  const ctx  = userContext || {};
  const list = Array.isArray(assignments) ? assignments : [];
  const matched = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!lpMatchesUser(a, ctx)) continue;
    const label = (a._pageLabel || a.pageLabel || a._pageId || a.pageId || '');
    matched.push({
      assignment: a,
      index: i,
      rank:  lpAssignmentRank(a),
      scope: lpScopeLabel(a),
      tieKey: [a.app, a.recordType, a.profile, label]
        .map(v => String(v === null || v === undefined ? '' : v).toLowerCase())
        .join('\u0000')
    });
  }
  matched.sort((x, y) => {
    if (y.rank !== x.rank) return y.rank - x.rank;
    const xd = x.assignment.default ? 0 : 1;
    const yd = y.assignment.default ? 0 : 1;
    if (xd !== yd) return xd - yd;
    if (x.tieKey !== y.tieKey) return x.tieKey < y.tieKey ? -1 : 1;
    return x.index - y.index;
  });

  const top    = matched.length ? matched[0] : null;
  const beaten = matched.slice(1);
  let reason;
  if (!top) {
    reason = 'No assignment matches this user here — Salesforce falls back to the standard page for this object.';
  } else if (!beaten.length) {
    reason = 'Only matching assignment: ' + top.scope + ' (specificity ' + top.rank + ').';
  } else if (beaten[0].rank < top.rank) {
    reason = top.scope + ' (specificity ' + top.rank + ') beats ' + beaten[0].scope +
             ' (specificity ' + beaten[0].rank + ') — the more specific assignment wins.';
  } else {
    const tied = matched.filter(m => m.rank === top.rank).length;
    reason = tied + ' assignments tie at ' + top.scope + ' (specificity ' + top.rank +
             '). Broken deterministically: "Default"-flagged first, then app / record type / profile / page name alphabetically. ' +
             'Salesforce does not document its tie-break, so confirm this one in Lightning App Builder.';
  }

  return {
    winner: top ? top.assignment : null,
    rank:   top ? top.rank : -1,
    scope:  top ? top.scope : 'None',
    reason,
    matched,
    beaten
  };
}

// ============================================================
// P2 — org-default resolution sizing (PURE, unit-tested)
//
// Resolving "which page is the org default" costs real Salesforce API calls:
//   • Pass 1 — one Tooling GET per UNMANAGED FlexiPage (Metadata.pageAssignments)
//   • Pass 2 — one sObject describe per unique object (actionOverrides, which is
//              where CUSTOM-object org defaults actually live)
//   • plus one EntityDefinition query per LP_ENTITY_CHUNK custom-object ids that
//     still need their 01I… id turned into an API name.
// In a small org that is a few dozen calls, worth paying automatically on open.
// In an enterprise org it is hundreds, so above autoMax we do not run it — we
// state the cost and wait to be asked.
//
// Column 0 on purpose: test/extract.mjs can only materialize top-level
// `function NAME(` declarations, and these are exactly the parts worth testing.
// No free variables — everything arrives as an argument.
// ============================================================

// Cost of resolving org defaults for `pageCount` pages over `objectCount`
// objects. Every field is derived from counts the caller MEASURED; estMs is the
// only estimate and it is labelled as one everywhere it is shown.
function lpOrgDefaultsPlan(pageCount, objectCount, opts) {
  const o = opts || {};
  const num = (v, d) => (Number.isFinite(v) && v > 0 ? v : d);
  const autoMax     = Number.isFinite(o.autoMax) && o.autoMax >= 0 ? o.autoMax : 150;
  const concurrency = num(o.concurrency, 5);
  // Wall-clock per call as seen by the pool. 300 ms is the default until a
  // completed run measures the real figure for this org/session.
  const msPerCall   = num(o.msPerCall, 300);
  const pages   = Math.max(0, Math.floor(Number(pageCount)   || 0));
  const objects = Math.max(0, Math.floor(Number(objectCount) || 0));
  const extra   = Math.max(0, Math.floor(Number(o.extraCalls) || 0));
  const calls   = pages + objects + extra;
  const estMs   = Math.round((calls * msPerCall) / concurrency);
  return {
    pages, objects, extraCalls: extra, calls, concurrency, msPerCall, autoMax,
    auto: calls <= autoMax,
    measured: !!(Number.isFinite(o.msPerCall) && o.msPerCall > 0),
    estMs,
    estLabel: lpFormatEta(estMs)
  };
}

// Human ETA. Deliberately hedged ("about") — it is an estimate, and the UI
// always prints the hard call count next to it.
function lpFormatEta(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (s < 1)  return 'under a second';
  if (s < 60) return `about ${s}s`;
  const m = Math.floor(s / 60), rem = s % 60;
  return rem ? `about ${m}m ${rem}s` : `about ${m}m`;
}

// Rolling concurrency pool. Replaces Pass 1's batch-of-5 barrier (which drained
// to zero every 5 items, letting one slow GET stall the other four) and Pass 2's
// fully sequential loop (concurrency exactly 1). `limit` workers stay in flight
// until the queue empties.
//   opts.shouldStop — polled before each item; true stops the pool and reports
//                     stopped:true rather than pretending completion.
//   opts.onProgress — (done, total) after every settled item, monotonic.
// Results keep INPUT order regardless of completion order. `complete` is decided
// by the count alone, not by `stopped`: a Stop pressed after the last item
// settled still left every item covered, and calling that partial would
// under-report coverage just as dishonestly as over-reporting it.
async function lpRunPool(items, worker, opts) {
  const list = Array.isArray(items) ? items : [];
  const o = opts || {};
  const total = list.length;
  const limit = Math.max(1, Math.min(Math.floor(o.concurrency) || 5, total || 1));
  const onProgress = typeof o.onProgress === 'function' ? o.onProgress : null;
  const shouldStop = typeof o.shouldStop === 'function' ? o.shouldStop : null;
  const results = new Array(total);
  let next = 0, done = 0, stopped = false;

  async function runner() {
    for (;;) {
      if (shouldStop && shouldStop()) { stopped = true; return; }
      const i = next++;
      if (i >= total) return;
      try { results[i] = await worker(list[i], i); }
      catch (_) { results[i] = undefined; }   // a failed item is still a done item
      done++;
      if (onProgress) onProgress(done, total);
    }
  }

  const runners = [];
  for (let k = 0; k < limit; k++) runners.push(runner());
  await Promise.all(runners);
  return { results, done, total, stopped, complete: done === total };
}

// ============================================================
// L5 — the "Who sees what?" scan at enterprise scale (PURE, unit-tested)
//
// scanAllPageAssignments() used to cost one Tooling GET per FlexiPage (in a
// batch-of-5 barrier) PLUS, inside the same loop, one sObject describe per PAGE
// at concurrency 1 — 600 record pages over 200 objects paid for 600 describes
// where 200 answer the question, and one EntityDefinition query per page on top
// of that. These four functions are the arithmetic behind the fix, at column 0
// so test/extract.mjs can materialize them standalone. No free variables.
// ============================================================

// How a flat list of N reads is cut into composite/batch calls.
// Mirrors background.js's sftkBatchChunks EXACTLY (25 is the server's ceiling on
// COUNT, junk sizes fall back to 25) but returns offsets instead of slices, so
// the caller can drive the chunks through lpRunPool and still know which input
// positions each call covers. Chunk k covers [start, start+len).
//   0 items  → []            (zero HTTP calls)
//   25 @ 25  → 1 chunk
//   26 @ 25  → 25 + 1
//   600 @ 10 → 60 chunks
function lpBatchChunkPlan(total, size) {
  const MAX = 25;
  const t = Math.max(0, Math.floor(Number(total) || 0));
  let n = Math.floor(Number(size));
  if (!Number.isFinite(n) || n < 1) n = MAX;
  if (n > MAX) n = MAX;
  const out = [];
  for (let start = 0; start < t; start += n) {
    out.push({ index: out.length, start, len: Math.min(n, t - start) });
  }
  return out;
}

// PURE. Do these pages' assignments name a profile the kept audience was never asked about?
function lpAudienceLacks(audience, pageDataArr) {
  const asked = new Set((audience && audience.asked) || []);
  for (const d of (pageDataArr || [])) {
    for (const a of ((d && d.assignments) || [])) {
      if (a && a.profile && !asked.has(String(a.profile).toLowerCase())) return true;
    }
  }
  return false;
}
// The dedupe. `keys[i]` is the describe key for page i — the RESOLVED object API
// name — or null/'' for a page no describe applies to (no object, or Draft /
// Obsolete, where the old code skipped the check too).
//
// Returns the unique keys to actually describe, plus byIndex[i] → the position
// of page i's describe in that list (-1 when none applies). One describe result
// then answers every page on that object, which is the whole point: `describes`
// is what the run pays, `saved` is what the dedupe removed, and both are counted
// here rather than estimated anywhere else.
//
// Key identity is by string, and the caller must resolve 01I… ids to API names
// BEFORE building the keys — "01I5g000000XyzA" and "MyObj__c" are the same
// object under two spellings, and deduping on the raw value would describe it
// twice and count that as two objects.
// PURE. Which record pages a scan reads again when the rest of the last scan is kept: a page the kept scan does not
// hold, a page whose kept row was not read, a page named in `dirty`, and every page of an object named in `dirty`
// (lower-cased API names). A page whose object cannot be told is read again. nameOf: 01I… id -> API name, if known.
function lpWswRereadIds(pages, kept, dirty, nameOf) {
  const by = new Map((kept || []).filter(r => r && r.page).map(r => [r.page.Id, r]));
  const d = dirty || new Set(), out = new Set();
  const low = v => String(v || '').toLowerCase();
  for (const p of (pages || [])) {
    const r = by.get(p.Id);
    if (!r || !r.meta || r.scanError || d.has(String(p.Id))) { out.add(p.Id); continue; }
    const raw = (r.meta.Metadata && r.meta.Metadata.sobjectType) || p.EntityDefinitionId || '';
    const names = [raw, typeof nameOf === 'function' ? nameOf(raw) : ''].map(low).filter(Boolean);
    if (!names.length || names.some(n => d.has(n))) out.add(p.Id);
  }
  return out;
}
// PURE. The pages in the list's order: the row read now, else the kept one. A page that is gone drops out.
function lpWswMerge(pages, kept, fresh) {
  const f = new Map((fresh || []).filter(r => r && r.page).map(r => [r.page.Id, r]));
  const k = new Map((kept || []).filter(r => r && r.page).map(r => [r.page.Id, r]));
  return (pages || []).map(p => f.get(p.Id) || k.get(p.Id)).filter(Boolean);
}
if (typeof globalThis !== 'undefined') { globalThis.lpWswRereadIds = lpWswRereadIds; globalThis.lpWswMerge = lpWswMerge; }
function lpDescribePlan(keys) {
  const list = Array.isArray(keys) ? keys : [];
  const targets = [];
  const seen = new Map();
  const byIndex = new Array(list.length);
  let applicable = 0;
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    if (k === null || k === undefined || k === '') { byIndex[i] = -1; continue; }
    applicable++;
    const key = String(k);
    if (!seen.has(key)) { seen.set(key, targets.length); targets.push(key); }
    byIndex[i] = seen.get(key);
  }
  return {
    targets, byIndex,
    pages:      list.length,
    applicable,                       // pages a describe applies to
    describes:  targets.length,       // calls the run will actually pay for
    saved:      applicable - targets.length   // calls the dedupe removed
  };
}

// Scan progress, in ITEMS. One item is one read the run pays for: one page
// metadata GET, or one deduped object describe. The denominator is not fully
// knowable until every page's metadata is in (a page's object can come from its
// Metadata compound, not just the list query), so it is revised once the real
// figure is measured — and `floor` keeps the number the user sees monotonic, so
// a revised total can never make the bar run backwards. It never reports 100
// until every item has settled.
function lpScanPct(done, total, floor) {
  const d = Math.max(0, Math.floor(Number(done)  || 0));
  const t = Math.max(0, Math.floor(Number(total) || 0));
  const f = Math.min(100, Math.max(0, Math.floor(Number(floor) || 0)));
  if (!t) return 100;                       // nothing to read is nothing to wait for
  // 100 is reserved for "every item settled". Rounding 799/800 up to 100 would
  // park the number on "done" with a read still outstanding — the same class of
  // lie as reporting coverage a pass never reached, just three digits smaller.
  const pct = d >= t ? 100 : Math.min(99, Math.floor((d / t) * 100));
  return Math.max(f, pct);
}

// How many list blocks should be in the DOM right now.
//
// This windows the RENDER, never the data: every card's numbers are computed
// before the first block is appended (see the note in openProfileMap for why a
// viewport-scoped RESOLUTION would make those numbers change under the user's
// scroll). It answers "given where the scroll bar is, how many blocks should
// exist", and is called in a loop until it stops asking for more.
//
//   shown → total     already rendered / available
//   step              blocks appended per fill
//   threshold         px from the bottom at which the next step is appended
//
// Two degenerate cases must GROW rather than wait, or the list would stall with
// no scrollbar left to move and no scroll event ever coming: nothing rendered
// yet, and content that does not fill (or a container with no measured height).
function lpAppendTarget(v) {
  const s = v || {};
  const num = x => { const k = Number(x); return Number.isFinite(k) ? k : 0; };
  const total = Math.max(0, Math.floor(num(s.total)));
  let shown = Math.max(0, Math.floor(num(s.shown)));
  if (shown > total) shown = total;
  if (shown >= total) return total;
  let step = Math.floor(num(s.step));
  if (!(step > 0)) step = 30;
  const grow = Math.min(total, shown + step);
  const clientHeight = num(s.clientHeight);
  const scrollHeight = num(s.scrollHeight);
  if (shown === 0 || clientHeight <= 0 || scrollHeight <= clientHeight) return grow;
  const remaining = scrollHeight - num(s.scrollTop) - clientHeight;
  return remaining <= Math.max(0, num(s.threshold)) ? grow : shown;
}

// PURE. The org-default verdict for ONE page, read out of ONE sObject describe.
//
// Lifted verbatim out of fetchCustomObjectOrgDefaults' Strategy 0 so the batched
// whole-org scan and the single-page detail view cannot drift: the scan issues
// one describe per OBJECT and replays this function once per PAGE on that
// object, which is exactly what the old per-page describe was computing.
//
//   descRes  the parsed describe payload, or { error } when the read failed
//   pageId   this FlexiPage's 15/18-char id
//   devName  its FullName / DeveloperName (may be 'Object-Name')
//   pages    every FlexiPage in the org — {Id, DeveloperName} is all that is read
//
// Returns { defaults, log, conclusive }:
//   defaults    synthetic assignments [{formFactor, default:true, _source}]
//   conclusive  the describe settled the question — the caller must NOT fall
//               through to the ActionOverride SOQL strategy, and must clear the
//               debug log (a describe naming a DIFFERENT page is a successful
//               "no", not a failure)
//   log         the debug record the UI surfaces when it is NOT conclusive
function lpOrgDefaultsFromDescribe(descRes, pageId, devName, pages) {
  const log = {};
  const res = descRes || { error: 'no describe result' };
  const all = Array.isArray(pages) ? pages : [];
  log.describeError = res.error || 'ok';
  if (res.error || !Array.isArray(res.actionOverrides)) {
    return { defaults: [], log, conclusive: false };
  }

  const devNameLower = String(devName || '').toLowerCase();
  const devNameShort = devNameLower.includes('-')
    ? devNameLower.split('-').slice(1).join('-')
    : devNameLower;
  const pageIdLower = String(pageId || '').toLowerCase();

  log.describeOverrides = res.actionOverrides.length;
  log.allViewOverrides  = res.actionOverrides
    .filter(o => (o.name || '').toLowerCase() === 'view')
    .map(o => ({ name: o.name, type: o.type, formFactor: o.formFactor, pageId: o.pageId }));
  log.pageIdUsed  = pageId;
  log.devNameUsed = devName;

  // Normalise IDs to lowercase for case-insensitive comparison — the describe
  // endpoint and Tooling SOQL can return different casing for the same
  // Salesforce ID, causing === to fail silently.
  const matches = res.actionOverrides.filter(o => {
    if ((o.name || '').toLowerCase() !== 'view') return false;
    // Must have a non-empty pageId — the ID/devName matching below is what
    // guarantees we only match FlexiPage records.
    if (!o.pageId) return false;
    const oPidLower = String(o.pageId).toLowerCase();
    const oPid15    = oPidLower.substring(0, 15);
    // Primary: match by pageId, handling 15/18-char variants both ways.
    if (pageIdLower && (
      oPidLower === pageIdLower ||
      oPidLower === pageIdLower.substring(0, 15) ||
      pageIdLower.startsWith(oPid15)
    )) return true;
    // Fallback: look the describe's pageId up in the page list and confirm by
    // DeveloperName — covers orgs where describe and Tooling disagree on ID form.
    const matchedPage = all.find(p => {
      const pIdLower = String((p && p.Id) || '').toLowerCase();
      return pIdLower === oPidLower ||
             pIdLower.startsWith(oPid15) ||
             oPidLower.startsWith(pIdLower.substring(0, 15));
    });
    if (!matchedPage) return false;
    const mpDev = String(matchedPage.DeveloperName || '').toLowerCase();
    return mpDev === devNameLower || mpDev === devNameShort;
  });
  log.describeMatches = matches.length;

  if (matches.length > 0) {
    return {
      defaults: matches.map(o => ({
        formFactor: String(o.formFactor || 'LARGE').toUpperCase() === 'SMALL' ? 'Small' : 'Large',
        default:    true,
        _source:    'describe'
      })),
      log,
      conclusive: true
    };
  }

  // The describe succeeded and named View overrides, just not this page. The
  // describe API is authoritative, so that is a conclusive "a DIFFERENT page is
  // the org default" — a successful determination, not an error, and the caller
  // must not surface a warning for it.
  if ((log.allViewOverrides || []).some(o => o.pageId)) {
    return { defaults: [], log, conclusive: true };
  }

  // No View override carried a pageId — nothing was settled either way.
  log.describeNoMatch = true;
  return { defaults: [], log, conclusive: false };
}

// Org-default badge state for ONE row of the page list.
//   cov.status    — 'idle' | 'skipped' | 'running' | 'partial' | 'done'
//   cov.pass1Done — this page's Tooling pageAssignments GET has settled OK
//   cov.pass2Done — the describe for this page's object has settled OK
//
// A page is only conclusively "not the org default" once EVERY pass that applies
// to it has settled: Pass 1 finds standard org defaults, Pass 2 finds the
// custom-object ones, and a page with an object needs both before a blank badge
// means anything. Anything short of that returns 'unknown', because rendering
// the same blank space a confirmed non-default gets would assert a check that
// never happened.
function lpOdRowState(page, cov) {
  const p = page || {};
  if (p._isOrgDefault) {
    return { state: 'default', label: 'Org Default', title: 'This page is the org-wide default.' };
  }
  const c  = cov || {};
  const st = String(c.status || 'idle');
  const p1Applies = String(p.ManageableState || 'unmanaged') === 'unmanaged';
  const p2Applies = !!p.EntityDefinitionId;
  const covered   = (p1Applies || p2Applies) &&
                    (!p1Applies || !!c.pass1Done) &&
                    (!p2Applies || !!c.pass2Done);
  if (covered) return { state: 'none', label: '', title: '' };
  // While the check is running, the status strip above the list already accounts
  // for every row still in flight, with real numbers. Per-row marks that clear
  // themselves seconds later would be noise, not honesty.
  if (st === 'running') return { state: 'none', label: '', title: '' };

  const why = (!p1Applies && !p2Applies)
    ? 'This is a managed-package page with no object, so neither org-default check applies to it.'
    : st === 'skipped' || st === 'idle'
      ? 'The org-default check has not been run in this org — use the button above the list.'
      : 'The org-default check did not cover this page: it was stopped, or the read failed.';
  return { state: 'unknown', label: '?', title: 'Org default not resolved. ' + why };
}

// One accurate sentence for the status strip. Returns '' when there is nothing
// to say (every page resolved) so the strip disappears entirely.
// Plain text on purpose — the caller escapes it and sets it as textContent.
// Every number here is MEASURED; the only estimate is plan.estLabel, which is
// always printed beside the exact call count.
function lpOdSummary(state, plan) {
  const s  = state || {};
  const pl = plan  || {};
  const n  = v => Math.max(0, Math.floor(Number(v) || 0));
  const st = String(s.status || 'idle');
  const pagesDone = n(s.pagesDone), pagesTotal = n(s.pagesTotal);
  const objDone   = n(s.objectsDone), objTotal = n(s.objectsTotal);
  const unresolved = n(s.unresolved);
  const plural = (k, one, many) => k === 1 ? one : (many || one + 's');

  if (st === 'running') {
    return `Checking which pages are the org default… ${pagesDone} / ${pagesTotal} ` +
           `${plural(pagesTotal, 'page')}, ${objDone} / ${objTotal} ${plural(objTotal, 'object')}. ` +
           `Rows update as results arrive.`;
  }

  if (st === 'skipped' || st === 'idle') {
    const calls = n(pl.calls);
    if (!calls) return '';
    const eta = pl.estLabel ? `, ${pl.estLabel}` : '';
    return `Org defaults have not been checked. This org needs ${calls} Salesforce API ` +
           `${plural(calls, 'call')} to resolve them (${n(pl.pages)} page ` +
           `${plural(n(pl.pages), 'read')} + ${n(pl.objects)} object ` +
           `${plural(n(pl.objects), 'describe')}${n(pl.extraCalls) ? ` + ${n(pl.extraCalls)} name ${plural(n(pl.extraCalls), 'lookup')}` : ''})${eta}. ` +
           `Until it runs, no page here can be shown as the org default — pages marked "?" are UNCHECKED, not "not the default".`;
  }

  const failures = [];
  if (n(s.pagesFailed))   failures.push(`${n(s.pagesFailed)} page ${plural(n(s.pagesFailed), 'read')} failed`);
  if (n(s.objectsFailed)) failures.push(`${n(s.objectsFailed)} object ${plural(n(s.objectsFailed), 'describe', 'describes')} failed`);
  const failBit = failures.length ? ` ${failures.join(' and ')}.` : '';

  if (st === 'partial') {
    return `Org-default check stopped at ${pagesDone} / ${pagesTotal} ${plural(pagesTotal, 'page')} ` +
           `and ${objDone} / ${objTotal} ${plural(objTotal, 'object')}.${failBit} ` +
           `${unresolved} ${plural(unresolved, 'page')} still marked "?" — that means UNCHECKED, not "not the org default".`;
  }

  // st === 'done'
  if (!unresolved && !failures.length) return '';
  // QA 2026-10-07: a second run that ends like the first looked like a dead
  // button — the sentence now says it ran again, and names what failed and why.
  const failed = Array.isArray(s.failedObjects) ? s.failedObjects : [];
  const named = failed.length
    ? ` Could not be described: ${failed.slice(0, 4).map(f => `${f.name} (${f.why})`).join('; ')}${failed.length > 4 ? ` and ${failed.length - 4} more` : ''}.`
    : '';
  const again = n(s.attempts) > 1 ? `Tried again just now (run ${n(s.attempts)}) — the same result. ` : '';
  return `${again}Org-default check finished: ${pagesDone} / ${pagesTotal} ${plural(pagesTotal, 'page')} ` +
         `and ${objDone} / ${objTotal} ${plural(objTotal, 'object')}.${failBit}${named} ` +
         `${unresolved} ${plural(unresolved, 'page')} could not be resolved and stay marked "?" — UNCHECKED, not "not the org default".`;
}

// SOQL string literal. Backslash first, then the single quote — reversing the
// order would double-escape the backslash we just inserted.
function lpSoqlLit(v) {
  return "'" + String(v === null || v === undefined ? '' : v)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'") + "'";
}

// SOQL LIKE literal with %…% wrapping. Escapes the LIKE wildcards too, so a
// user searching for "50%" does not accidentally match everything.
function lpSoqlLike(v) {
  const body = String(v === null || v === undefined ? '' : v)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
  return "'%" + body + "%'";
}

// ============================================================
// E-quota — API cost vs the org's daily budget (PURE, unit-tested)
//
// Every fan-out in this file states its cost in Salesforce API calls before it
// runs. These two functions are the arithmetic and the sentence, at column 0 so
// test/ent-quota-lp.test.mjs can materialize them. lpAssignmentsScanPlan calls
// lpDescribePlan and lpBatchChunkPlan — the SAME functions the scan itself is
// driven by — so tests must extract the three together (extractFunctions, one
// shared scope), and the quoted number and the paid number share one source.
//
// The daily-budget meter comes from window.sftkApiBudget (studio-transfer.js)
// and is OPTIONAL everywhere: the estimate needs no helper, the meter only
// appends, and an unreadable meter is said out loud, never guessed.
// ============================================================

// Cost of one scanAllPageAssignments run, in HTTP round-trips:
//   • 1 profile query, unless profiles are already cached
//   • ceil(pages / pageChunk) composite/batch calls for Pass-1 metadata
//   • ceil(pendingEntityIds / entityChunk) id→name resolution queries
//   • ceil(uniqueObjects / descChunk) batch calls for the deduped describes,
//     where uniqueObjects comes from lpDescribePlan over `describeKeys`
//     (one entry per page: resolved object API name, or null when no
//     describe applies) — the same dedupe the run pays with.
// Pre-run this is a FLOOR: Pass 1 can discover objects the page list does not
// carry, and a batch call that dies as a call is re-read per item. Callers
// must present it hedged ("≈", "more if…") — see lpApiBudgetText.
function lpAssignmentsScanPlan(input) {
  const o = input || {};
  const chunk = (v, d) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : d);
  const pages  = Math.max(0, Math.floor(Number(o.pages) || 0));
  const dedupe = lpDescribePlan(Array.isArray(o.describeKeys) ? o.describeKeys : []);
  const pageCalls     = lpBatchChunkPlan(pages, chunk(o.pageChunk, 10)).length;
  const describeCalls = lpBatchChunkPlan(dedupe.describes, chunk(o.descChunk, 5)).length;
  const pendingIds    = Math.max(0, Math.floor(Number(o.pendingEntityIds) || 0));
  const entityCalls   = Math.ceil(pendingIds / chunk(o.entityChunk, 200));
  const profileCalls  = o.profilesLoaded ? 0 : 1;
  return {
    pages,
    describes: dedupe.describes,        // unique objects the run will describe
    saved:     dedupe.saved,            // describes the dedupe removed
    pageCalls, describeCalls, entityCalls, profileCalls,
    calls: pageCalls + describeCalls + entityCalls + profileCalls
  };
}

// The one-line cost/budget sentence. Returns { text, warn, calls }.
//   calls   — the local estimate. Always shown (unless opts.noEstimate, for
//             callers whose surrounding text already states the count).
//   budget  — three states, matching the sftkApiBudget contract:
//               undefined         → no helper in this context: estimate only
//               null / malformed  → helper answered but the meter could not be
//                                   read: "API budget unavailable" — SAID,
//                                   never silently dropped
//               { max, remaining }→ "org has R of M daily API calls remaining"
//   opts.moreIf — hedge for costs that depend on mid-run discoveries:
//             "≈N API calls now, more if <moreIf>". No fake precision.
// warn flips only when the estimate EXCEEDS remaining (equal is not over),
// and the sentence informs — nothing anywhere blocks a run because of it.
function lpApiBudgetText(calls, budget, opts) {
  const o = opts || {};
  const fmt = v => Number(v).toLocaleString('en-US');
  const n = Math.max(0, Math.floor(Number(calls) || 0));
  const parts = [];
  if (!o.noEstimate) {
    let est = `≈${fmt(n)} API call${n === 1 ? '' : 's'}`;
    if (o.moreIf) est += ` now, more if ${String(o.moreIf)}`;
    parts.push(est);
  }
  let warn = false;
  if (budget !== undefined) {
    if (budget && Number.isFinite(budget.remaining) && Number.isFinite(budget.max)) {
      parts.push(`org has ${fmt(budget.remaining)} of ${fmt(budget.max)} daily API calls remaining`);
      if (n > budget.remaining) warn = true;
    } else {
      parts.push('API budget unavailable');
    }
  }
  let text = parts.join(' · ');
  if (warn) text = `⚠ ${text} — this may exhaust the org's remaining daily API budget`;
  return { text, warn, calls: n };
}

// ══ A record page's assignments — the real model (pure) ═══════════════════
// Proved by CLI on a live org, 2026-10-04 (see the note above ensureApps):
// an App Default is an entry of the app's `actionOverrides`; App + Record
// Type + Profile is an entry of `profileActionOverrides` whose profile is the
// profile's METADATA name and whose record type is Object.DeveloperName; a
// slot is cleared by sending type "Default" for it.

// Is raw override entry `o` in the slot assignment `a` describes?
function lpSameSlot(o, a) {
  const low = v => String(v == null ? '' : v).toLowerCase();
  if (!o || low(o.actionName || 'View') !== 'view') return false;
  if ((o.formFactor || 'Large') !== (a.formFactor || 'Large')) return false;
  if (low(o.pageOrSobjectType) !== low(a.sobject)) return false;
  if (a.kind === 'artp') return low(o.profile) === low(a.profileFull) && low(o.recordType) === low(a.recordTypeFull);
  return true;
}
// The assignments of page `devName` that ONE Lightning app holds.
// app: { id, name, label }; meta: the CustomApplication's Metadata.
function lpAppAssignments(app, meta, devName, sobject) {
  const out = [];
  const dn = String(devName || '').toLowerCase();
  const mine = o => o && String(o.actionName || 'View').toLowerCase() === 'view'
    && String(o.type || '').toLowerCase() === 'flexipage' && String(o.content || '').toLowerCase() === dn;
  const base = o => ({ app: app.name, appId: app.id, appLabel: app.label, formFactor: o.formFactor || 'Large', sobject: o.pageOrSobjectType || sobject || null });
  for (const o of ((meta && meta.actionOverrides) || [])) if (mine(o)) out.push({ kind: 'app', ...base(o) });
  for (const o of ((meta && meta.profileActionOverrides) || [])) {
    if (!mine(o)) continue;
    const rt = o.recordType || null;
    out.push({ kind: 'artp', ...base(o), profileFull: o.profile || null, profile: o.profile || null,
      recordTypeFull: rt, recordType: rt ? String(rt).split('.').pop() : null });
  }
  return out;
}
// The API name of the page that holds a's slot in this app now (any page), or null.
function lpAppSlotHolder(meta, a) {
  const list = (meta && (a.kind === 'artp' ? meta.profileActionOverrides : meta.actionOverrides)) || [];
  const hit = list.find(o => lpSameSlot(o, a) && String(o.type || '').toLowerCase() === 'flexipage' && o.content);
  return hit ? String(hit.content) : null;
}
// Does this app show page `devName` in a's slot?
function lpAppHas(meta, a, devName) {
  const h = lpAppSlotHolder(meta, a);
  return !!h && h.toLowerCase() === String(devName || '').toLowerCase();
}
// The two override lists to PATCH for ONE change: the single changed entry in
// its list, the other list empty (a PATCH merges these lists — entries that
// are not sent stay as they are). remove → the "Default" entry that clears it.
function lpAppDelta(a, devName, remove) {
  const e = { actionName: 'View', formFactor: a.formFactor || 'Large', pageOrSobjectType: a.sobject, type: remove ? 'Default' : 'Flexipage' };
  if (!remove) e.content = devName;
  if (a.kind === 'artp') {
    e.profile = a.profileFull;
    if (a.recordTypeFull) e.recordType = a.recordTypeFull;
    return { actionOverrides: [], profileActionOverrides: [e] };
  }
  e.skipRecordTypeSelect = false;
  return { actionOverrides: [e], profileActionOverrides: [] };
}
// The FlexiPage Id that is the org default of one form factor, from the
// object's describe — or null when Salesforce's standard page is shown.
function lpOrgSlotHolder(describe, formFactor) {
  const want = formFactor === 'Small' ? 'SMALL' : 'LARGE';
  const hit = ((describe && describe.actionOverrides) || []).find(o =>
    o && String(o.name || '').toLowerCase() === 'view' && String(o.formFactor || 'LARGE').toUpperCase() === want && o.pageId);
  return hit ? String(hit.pageId) : null;
}
// A record page's activation IS its assignments. unknown = a read failed:
// then "none found" proves nothing.
function lpPageStatus(assignments, unknown) {
  if (Array.isArray(assignments) && assignments.length > 0) return 'Active';
  return unknown ? null : 'Unassigned';
}
// The words for one assignment: its name, who it reaches, what they see without it.
function lpAssignmentWords(a) {
  if (!a || a.kind === 'org') return { icon: '🌐', title: 'Org default',
    who: 'Every user, unless an app or profile assignment wins',
    fallback: 'users fall back to Salesforce’s standard page for the object' };
  if (a.kind === 'app') return { icon: '⚡', title: 'App default',
    who: 'Every user of this app, unless an app + record type + profile assignment wins',
    fallback: 'users of this app fall back to the org default' };
  return { icon: '👤', title: String(a.profile || a.profileFull || 'Profile'),
    who: 'Users with this profile, in this app',
    fallback: 'these users fall back to the app default, then the org default' };
}
// Salesforce's own words for a refusal, without the HTTP prefix. Not the
// shared translator: its hints are written for data deployments ("map them
// from a source field"), which is the wrong advice on this screen.
// 2026-11-14: bg()'s own SESSION_EXPIRED retry may only re-send to the SAME
// org (sftkOrgKey) and only with a sid that differs from the one that just
// failed. Anything else (GET_SF_SESSION fell back to another org's tab, or
// the same dead cookie) is refused so the caller sees SESSION_EXPIRED.
function lpSessionRetryOk(origOrgUrl, failedSid, fresh) {
  if (!fresh || !fresh.sid || !fresh.orgUrl || !origOrgUrl) return false;
  const a = sftkOrgKey(origOrgUrl), b = sftkOrgKey(fresh.orgUrl);
  if (!a || a !== b) return false;
  return fresh.sid !== failedSid;
}

// PURE. 2026-11-15: does this page belong to an INSTALLED package? Such a
// page is ns__X: its DeveloperName X is not taken in the org's own space, and
// a deploy of X makes a separate page beside it. Both facts are needed: a
// namespaced Developer Edition or packaging org carries its own prefix on its
// own pages (ManageableState unmanaged / beta / released), and there the name
// IS taken. A row whose NamespacePrefix or state was not read counts as the
// org's own — refusing a free name is the safe mistake, overwriting is not.
function lpPageIsPackaged(p) {
  return !!(p && p.NamespacePrefix && /^installed/i.test(String(p.ManageableState || '')));
}

// PURE. 2026-11-15 (close-out review): does a Lightning app's override name THIS page? names: the lower-case
// <content> of every app's Flexipage override. A page is named by its full name only — X for the org's own page,
// ns__X for a namespaced one. The loose "X, or anything ending in __X" marked the org's own unassigned X Active
// whenever an app named an installed package's pkg__X (and pkg's X borrowed the assignment of the org's own X),
// while the Org Health card called the same page unassigned and sent the user here. A bare X is taken for a
// namespaced page only when no OTHER own page (lpPageIsPackaged false) has that DeveloperName — a namespaced dev
// org may write its own pages without the prefix. The same rule as studio-orghealth.js sftkOhAppCount.
function lpAppNamesPage(names, page, pages) {
  const d = String((page && page.DeveloperName) || '').toLowerCase();
  if (!d || !names) return false;
  const has = c => (typeof names.has === 'function' ? names.has(c) : Array.from(names).includes(c));
  const ns = String((page && page.NamespacePrefix) || '').toLowerCase();
  if (!ns) return has(d);
  if (has(`${ns}__${d}`)) return true;
  const localSameName = (pages || []).some(q => q && q !== page && !lpPageIsPackaged(q) && String(q.DeveloperName || '').toLowerCase() === d);
  return has(d) && !localSameName;
}

// 2026-11-14: is this API name already used by a loaded page? Salesforce
// DeveloperNames are unique case-insensitively. 2026-11-15: an installed
// package's page of the same name does not count (lpPageIsPackaged).
function lpCloneNameTaken(pages, apiName) {
  const want = String(apiName || '').toLowerCase();
  if (!want) return false;
  return (pages || []).some(p => String((p && p.DeveloperName) || '').toLowerCase() === want && !lpPageIsPackaged(p));
}

// PURE. The clone among the rows found by its API name after the deploy: the
// org's own page, never an installed package's page of the same name.
function lpCloneFindOwn(records) {
  return (records || []).find(r => r && !lpPageIsPackaged(r)) || null;
}

function lpWhy(raw) {
  return String(raw == null ? '' : raw).replace(/^HTTP\s*\d+:\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 400) || 'no reason given';
}
