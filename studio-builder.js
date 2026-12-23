'use strict';
// ════════════════════════════════════════════════════════════════
// PROFILE BUILDER — Object Tree Editor
// ════════════════════════════════════════════════════════════════
function openProfileBuilder(existingProfile) {
  _editingProfile = existingProfile
    ? JSON.parse(JSON.stringify(existingProfile))
    : {
        id: genId('prof'),
        name: 'New Profile',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        // New profiles start from whatever the topbar SOURCE chip is showing
        // — same resolution, one helper — so a new deployment never opens
        // blank while a source is known. The target list
        // excludes it automatically (an org is never its own target).
        sourceOrg: (typeof currentSourceOrg === 'function' ? currentSourceOrg() : (_workingPair.src || '')),
        targetOrg: _workingPair.tgt || '',
        // owners: the same user in the target when there is one, else the user who runs the deployment (no fallback
        // user is set) — the owner's rule, 2026-11-19. Only a NEW deployment starts this way.
        ownerMapping: { mode: 'match', fallbackUserId: null, fallbackUserName: null },
        // Diff configuration — drives the "is record X already in target?"
        // signal in the Pick Records modal + the "drift" summary on cards.
        // matchField is the field used as cross-org record identity (since
        // Salesforce Ids differ between orgs). compareFields, if any, drive
        // the "changed" bucket — records present in both orgs but with
        // different values on these fields.
        scanConfig: { matchField: 'Name', compareFields: [] },
        // Populated by `runDiffScan` — kept on the profile so the badges
        // survive page reloads. Shape: see runDiffScan return value.
        lastScan:   null,
        tree: null
      };

  // Backfill defaults for older profiles that pre-date the org-on-profile move.
  // We try to pick something sensible: if the profile already has a schedule,
  // reuse its orgs; otherwise leave blank so the builder shows "— Select org —".
  if (_editingProfile.sourceOrg === undefined) {
    _editingProfile.sourceOrg = _editingProfile.schedule?.sourceOrg || '';
  }
  if (_editingProfile.targetOrg === undefined) {
    _editingProfile.targetOrg = _editingProfile.schedule?.targetOrg || '';
  }
  // Backfill scanConfig for legacy profiles
  if (!_editingProfile.scanConfig) {
    _editingProfile.scanConfig = { matchField: 'Name', compareFields: [] };
  }

  // Attach _meta to each node
  attachMeta(_editingProfile.tree);

  renderBuilder();
}

function attachMeta(node) {
  if (!node) return;
  node._meta = node._meta || {
    count: null, expanded: true, loading: false,
    relsLoaded: false, availableRels: [],
    fieldsLoaded: false, availableFields: []
  };
  (node.children || []).forEach(attachMeta);
}

// How many objects this profile actually deploys — the header's record count.
// Counts the SAME nodes renderTreeNode paints (root + every descendant), so
// the number in the header can never disagree with the tree under it.
function bldTreeNodeCount(node) {
  if (!node) return 0;
  return 1 + (node.children || []).reduce((n, c) => n + bldTreeNodeCount(c), 0);
}

function renderBuilder() {
  const p = _editingProfile;
  setMain(`
    ${dsViewHeader({
      icon: 'box',
      title: 'Profile Builder',
      // The builder's content column is capped at 900px, so a full-bleed
      // page header sat ~90px wider than every field under it.
      cls: 'ds-vh-narrow',
      // Truthful, and computed from the tree that is actually on screen:
      // countTreeNodes walks the same node graph the editor renders.
      subtitle: p.tree ? `${esc(p.tree.objectType || 'Untitled')} deployment` : 'New deployment',
      count: p.tree ? `${bldTreeNodeCount(p.tree)} object${bldTreeNodeCount(p.tree) !== 1 ? 's' : ''} in the tree` : '',
      // ONE primary in the region (Save &amp; Run). Save/Cancel are neutral,
      // and nothing here is destructive, so nothing here is red.
      actions: `${p.tree ? `<button class="ds-btn" id="dsPreviewAllBtn" title="Count records for every node in parallel">${dsIcon('eye')}Preview All</button>
        ${sftkShips('pii') ? `<button class="ds-btn" id="dsBldSuggestPii" title="Read every object in this tree — field types, names, compliance classification and 200 real rows — and propose a treatment per field: blended values that look real (names, phones, e-mails, cards, IDs), a pseudonym, or empty. Never the raw value.">${dsIcon('lock')}Suggest PII treatments</button>` : ''}
        <button class="ds-btn" id="dsBuilderCancel">Cancel</button>` : ''}
        <button class="ds-btn" id="dsBuilderSave">${dsIcon('save')}Save</button>
        ${p.tree ? `<button class="ds-btn ds-btn-primary" id="dsBuilderSaveRun"
          title="Save the profile and immediately jump to the Run screen">${dsIcon('play')}Save &amp; Run</button>` : ''}`,
    })}

    <div class="ds-builder-wrap">
      <div class="ds-builder-name-row">
        <label class="ds-lbl">Profile Name</label>
        <input id="dsProfileName" class="ds-input ds-input-lg" value="${esc(p.name)}" placeholder="e.g. Account + Contacts">
      </div>

      ${(() => {
        // Campaign 4 phase 2 (user 2026-10-01): a deployment is a SHAPE; the orgs
        // are picked on the Deploy page from the orgs open in Chrome. These two
        // selects only hold the last-used pair (and the field-mapping schema
        // reference). No lock, no pin, no follow mode.
        const ls = _liveOrgSet();
        if (p.targetOrg && _orgKey(p.targetOrg) === _orgKey(p.sourceOrg || '')) p.targetOrg = '';
        const orgOpts = (sel, skip) => allMapOrgs()
          .filter(o => !skip || _orgKey(o.url) !== _orgKey(skip))
          .map(o => `<option value="${esc(o.url)}" ${sel === o.url ? 'selected' : ''}>${esc(orgOptionLabel(o.url, o.label, ls))}</option>`).join('');
        const gone = u => u && !allMapOrgs().some(o => _orgKey(o.url) === _orgKey(u))
          ? `<option value="${esc(u)}" selected disabled>${esc(orgLabel(u))} — no longer in your org list</option>` : '';
        return `
      <div class="ds-builder-orgs-row">
        <div class="ds-builder-org-col ds-bld-col-src">
          <div class="ds-lbl ds-bld-col-hd">${dsIcon('database')}Source <span class="ds-builder-org-hint">where records come FROM</span></div>
          <select id="dsProfileSrcOrg" class="ds-select" aria-label="Source org — where records come from">
            <option value="">— Select source org —</option>${orgOpts(p.sourceOrg)}${gone(p.sourceOrg)}
          </select>
        </div>
        <div class="ds-builder-orgs-flow">
          <button class="ds-builder-orgs-swap" id="dsProfileSwapOrgs" aria-label="Swap source and target orgs"
            title="Swap source and target orgs — also inverts field mappings and clears picked records (they belong to the old source org)">${dsIcon('swap')}</button>
        </div>
        <div class="ds-builder-org-col ds-bld-col-tgt">
          <div class="ds-lbl ds-bld-col-hd">${dsIcon('box')}Target <span class="ds-builder-org-hint">where records are written</span></div>
          <select id="dsProfileTgtOrg" class="ds-select" aria-label="Default target org — where records are written">
            <option value="">— Select target org —</option>${orgOpts(p.targetOrg, p.sourceOrg)}${gone(p.targetOrg)}
          </select>
        </div>
      </div>`;
      })()}

      <div class="ds-builder-owner-row">
        <label class="ds-lbl">Record owners
          <span class="ds-builder-org-hint">(users differ between orgs — pick how owners transfer)</span>
        </label>
        <div class="ds-builder-owner-ctls">
          <select id="dsProfileOwnerMode" class="ds-select" aria-label="How record owners transfer">
            <option value="match" ${p.ownerMapping?.mode === 'match' ? 'selected' : ''}>Keep the source’s owner — the same user or queue in the target</option>
            <option value="skip"  ${p.ownerMapping?.mode !== 'match' ? 'selected' : ''}>Don't copy owners — every record belongs to you (the user who runs the deployment)</option>
          </select>
          <!-- display: is still an inline style on these two. The owner-mode
               change handler shows/hides them with el.style.display, so the
               attribute is the state channel, not decoration — switching to
               [hidden] here would leave them hidden when the handler cleared
               the inline value. -->
        </div>
        ${(() => {
          // 2026-11-22 (owner: "i dont think its a correct logic to match owners. just check and find the owner from
          // the source, this matching is confusing we need to check for it alone"): no "match by" boxes — the engine
          // finds the owner on its own (sftkOwnerAuto*), and this line says how.
          return `
        <div id="dsOwnerMatchBlock" class="ds-bld-owner-match" style="${p.ownerMapping?.mode === 'match' ? '' : 'display:none'}">
          <div class="ds-bld-owner-note">1. Each owner is looked for in the target on its own: by Federation ID, then by email and name, then by email, then by name. A queue is found by its API name. Nothing to set.</div>
          <label id="dsProfileOwnerFallbackWrap" class="ds-builder-owner-fb">
            <span class="ds-builder-owner-fb-lbl">2. Only when that finds no one, give the record to</span>
            <select id="dsProfileOwnerFallback" class="ds-select" aria-label="Who gets a record whose owner is not in the target">
              <option value="">${p.ownerMapping?.fallbackUserId ? esc(p.ownerMapping.fallbackUserName || 'the saved fallback') : 'You — the user who runs the deployment'}</option>
            </select>
          </label>
          <div class="ds-bld-owner-note">Two target users sharing the same key = no guess: those records go to the owner picked here.</div>
        </div>`;
        })()}
        <div id="dsProfileOwnerHint" class="ds-builder-owner-hint"></div>
      </div>

      <!-- Diff config is now DERIVED, not configured here.
           Match field defaults to Name and auto-falls-back to the object's
           describe-flagged nameField (e.g. ReturnOrderNumber, CaseNumber)
           when Name doesn't exist. Compare fields are taken from the root
           node's Field Mapping — the user already declared which fields
           matter when they mapped them, no need to ask again. -->

      <div class="ds-section-title">Object Tree</div>

      ${!p.tree ? `
        <div class="ds-builder-root-picker">
          <label class="ds-lbl">Root Object Type</label>
          <div class="ds-builder-root-row">
            <!-- ONE combobox (user 2026-08-05: "the best experience is to
                 type in the box and get suggestions"). Typing filters the
                 source org's object list; the same box accepts a raw API
                 name when the org isn't open. The old flow HID this input
                 behind a 1000-option native <select> once the list loaded —
                 which is exactly "you can't really type in the box". -->
            <div class="ds-autocomplete-wrap" style="flex:1">
              <input id="dsRootObj" class="ds-input" autocomplete="off" role="combobox"
                     aria-label="Root object — type to search" aria-expanded="false" aria-controls="dsRootObjAC"
                     placeholder="Loading objects from the source org…">
              <div id="dsRootObjAC" class="ds-autocomplete-list" role="listbox" style="display:none"></div>
            </div>
            <button class="ds-btn ds-btn-primary" id="dsSetRoot">Set Root</button>
          </div>
          <div class="ds-obj-sup-help">Any object the API can read and create can be deployed. A badge after a name marks one that needs care or cannot be deployed: hover it for the reason and what to do. Files travel with 📎 Files on the object they are attached to.</div>
        </div>` : `
        <div id="dsTreeArea" class="ds-tree-area">
          ${renderTreeNode(p.tree, [], true)}
        </div>
        <div id="dsPreviewBanner" class="ds-preview-banner" style="display:none"></div>
        <div id="dsSOQLPane" class="ds-soql-pane"></div>`}
    </div>
  `);

  eid('dsBuilderCancel')?.addEventListener('click', () => renderProfiles());
  eid('dsBuilderSave')?.addEventListener('click', () => saveProfile());
  eid('dsSetRoot')?.addEventListener('click', () => setRootObject());
  _bldWireRootCombo();
  eid('dsPreviewAllBtn')?.addEventListener('click', () => previewAll());
  // the builder's "Check all targets" button left on 2026-10-31 (user: "we don't check against multiple targets here —
  // it's done from the page of all open orgs"); _bldCheckAllTargets stays for the import dialog
  eid('dsBldSuggestPii')?.addEventListener('click', () => bldOpenPiiSuggestModal());

  // Save & Run — commit the profile, then jump straight to the Run page.
  // Saves two clicks for the most common path (you just configured it; you
  // want to run it).
  eid('dsBuilderSaveRun')?.addEventListener('click', async () => {
    const profileId = _editingProfile?.id;
    // Block if orgs aren't set — the Run page would refuse anyway
    if (!_editingProfile?.sourceOrg || !_editingProfile?.targetOrg) {
      showToast('Set source and target orgs before running.', 'error', 4000);
      return;
    }
    await commitEditingProfile();
    window.runProfile?.(profileId);
  });

  // Profile-level org selectors. These are the source of truth for which orgs
  // a transfer (or schedule) runs between — the old Transfer page used to ask
  // separately at run time, which both duplicated state and gave the user
  // accidental "wrong org" exposure.
  // The unsaved name lives only in the DOM until Save; every renderBuilder()
  // below would discard it. Bind it live so re-rendering is always safe.
  eid('dsProfileName')?.addEventListener('input', e => { _editingProfile.name = e.target.value; });

  // Source / default-target selects (campaign 4 phase 2, user 2026-10-01: a
  // deployment is a shape, the orgs are picked when you deploy). These two are
  // only the LAST-USED pair; nothing follows a crown any more.
  eid('dsProfileSrcOrg')?.addEventListener('change', e => {
    _editingProfile.sourceOrg = e.target.value || '';
    // An org can't deploy to itself.
    if (_editingProfile.sourceOrg && _editingProfile.targetOrg &&
        _orgKey(_editingProfile.targetOrg) === _orgKey(_editingProfile.sourceOrg)) {
      showToast(`${orgLabel(_editingProfile.sourceOrg)} is the source now — cleared it as the default target.`, 'info', 4500);
      const prevTgt = _editingProfile.targetOrg;
      _editingProfile.targetOrg = '';
      // 2026-11-15: no target any more — its fallback user goes with it (the next target is another org).
      if (sftkOwnerFallbackForTarget(_editingProfile, prevTgt)) _ownerFallbackSelectReset();
    }
    renderBuilder();         // repaint the target list without the new source
    _bldLoadRootObjects();   // the root-object list comes from the source org
  });
  eid('dsProfileTgtOrg')?.addEventListener('change', e => {
    const prevTgt = _editingProfile.targetOrg;
    _editingProfile.targetOrg = e.target.value || '';
    // 2026-11-14: the owner fallback user was read from the OLD target — forget it and reload the list.
    if (sftkOwnerFallbackForTarget(_editingProfile, prevTgt)) {
      _ownerFallbackSelectReset();
      showToast('Target changed — the owner fallback user belonged to the old target. Pick one again from the new target.', 'warning', 6000);
    }
    if (_editingProfile.ownerMapping?.mode === 'match') loadOwnerFallbackUsers();
  });
  _bldLoadRootObjects();

  // ── Owner handling ──────────────────────────────────────────────
  // 'skip' (default): owners never copy — target assigns its default.
  // 'match': the engine finds the source owner in the target on its own at
  // write time (sftkOwnerAuto*, nothing to set). Owners it does not find get
  // the fallback user picked here. The user list loads live from the TARGET
  // org (must be open in a tab).
  // 2026-11-14: a cleared fallback must not stay visible (and re-pickable) in
  // the select as the OLD target's user list when the new target cannot load.
  function _ownerFallbackSelectReset() {
    const sel = eid('dsProfileOwnerFallback');
    if (sel) sel.innerHTML = `<option value="">You — the user who runs the deployment</option>`;
  }
  async function loadOwnerFallbackUsers() {
    const sel  = eid('dsProfileOwnerFallback');
    const hint = eid('dsProfileOwnerHint');
    if (!sel) return;
    // the list belongs to one target: another target empties it first, also when that org cannot be read — the old
    // target's users stood there and a pick saved a User Id the new one does not have (release review 2026-12-19)
    const forTgt = _editingProfile.targetOrg, tgtKey = forTgt ? _orgKey(forTgt) : '';
    if (sel.dataset.org !== undefined && sel.dataset.org !== tgtKey) _ownerFallbackSelectReset();
    sel.dataset.org = tgtKey;
    const stale = () => !sel.isConnected || !_editingProfile || _editingProfile.targetOrg !== forTgt;   // a late answer of the target before
    if (!_editingProfile.targetOrg) {
      if (hint) hint.textContent = 'Pick a target org to choose another user or a queue.';
      return;
    }
    const sess = _resolveSession(_editingProfile.targetOrg, _buildAllSessions());
    if (!sess?.sid) {
      if (hint) hint.textContent = `Open ${orgLabel(_editingProfile.targetOrg)} in a Chrome tab to load its users.`;
      return;
    }
    if (hint) hint.textContent = 'Loading users…';
    // ONE page (SF_QUERY), no embedded LIMIT. The old query said
    // "SF_QUERY_ALL … LIMIT 500", which is a contradiction: the LIMIT means
    // the server returns a single page with no nextRecordsUrl, so paging
    // never happened and the list was silently truncated at 500. Dropping the
    // LIMIT also makes totalSize the org's REAL count (with a LIMIT it just
    // echoes the cap), so the cap below is stated with a measured number.
    // Still one round-trip — an org under the cap sees exactly what it saw.
    const q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
      query: `SELECT Id, Name, Username, Email, Alias FROM User WHERE IsActive = true AND UserType = 'Standard' ORDER BY Name` });
    if (stale()) return;
    if (q?.error || !Array.isArray(q?.records)) {
      if (hint) hint.textContent = `Couldn't load users: ${q?.error || 'no response'}`;
      return;
    }
    const list = bldOwnerFallbackList(q.records, q.totalSize, OWNER_FALLBACK_OPTION_LIMIT, q.done);
    // the target's queues (owner 2026-11-20: "a fallback user or queue"); a queue is used only on objects it takes
    const gq = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true,
      query: `SELECT Id, Name, DeveloperName FROM Group WHERE Type = 'Queue' ORDER BY Name` });
    const queues = (gq && !gq.error && Array.isArray(gq.records)) ? gq.records : [];
    // who "You" is today (owner 2026-11-22, seeing "You" and their own name in one list: "what is the different between
    // you and jonathan ashkenazy? they are both the same users"): the user of the open session — said on both options
    let me = null;
    try {
      const ui = await sendBg({ type: 'SF_REST_GET', orgUrl: sess.orgUrl, sid: sess.sid, path: 'services/oauth2/userinfo', _suppressError: true });
      if (ui && !ui.error && ui.user_id) me = { id: String(ui.user_id), name: ui.name || '' };
    } catch (_) { me = null; }
    const curAny = _editingProfile.ownerMapping?.fallbackUserId || '';
    const curIsQueue = /^00G/.test(curAny);
    const cur  = curIsQueue ? '' : curAny;   // the saved-USER checks below are about users only

    // Is the SAVED fallback user really gone, or just past the cap? Never
    // conclude "missing" from a truncated list — that false negative silently
    // changes owner mapping on the next deployment. Resolve the id directly
    // when (and ONLY when) the page can't answer it: no extra round-trip for
    // an org whose users all fit in one page.
    let saved = bldSavedFallbackPlan(cur, list.shown, q.records, list.pageComplete);
    if (saved.action === 'lookup') {
      // 'lookup' is only returned for an id that already passed the strict
      // 15/18-char alphanumeric test, so there is nothing quotable to inject.
      const one = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
        query: `SELECT Id, Name, Username, IsActive, UserType FROM User WHERE Id = '${cur}'` });
      saved = bldSavedFallbackFromLookup(one);
    }
    // 'restore' = a real, usable user the cap hid. Pin it at the top so the
    // select shows the truth instead of falling back to the placeholder.
    if (stale()) return;
    const pinned = saved.action === 'restore' && saved.user ? saved.user : null;
    const opt = u => `<option value="${esc(u.Id)}" data-name="${esc(u.Name)}"${u.Id === cur ? ' selected' : ''}>` +
      `${esc(u.Name)}${u.Username ? ` (${esc(u.Username)})` : ''}${bldOwnerIsMe(u.Id, me) ? ' — you today; stays this user whoever runs it' : ''}${pinned && u.Id === pinned.Id ? ' — not in the list below' : ''}</option>`;
    const qOpt = g => `<option value="${esc(g.Id)}" data-name="${esc(g.Name)} (queue)"${g.Id === curAny ? ' selected' : ''}>👥 ${esc(g.Name)}${g.DeveloperName && g.DeveloperName !== g.Name ? ` (${esc(g.DeveloperName)})` : ''}</option>`;
    const lostQueue = curIsQueue && !queues.some(g => g.Id === curAny);
    sel.innerHTML = `<option value="">${esc(bldOwnerYouLabel(me))}</option>` +
      (lostQueue ? `<option value="${esc(curAny)}" data-name="${esc(_editingProfile.ownerMapping.fallbackUserName || 'saved queue')}" selected>${esc(_editingProfile.ownerMapping.fallbackUserName || 'saved queue')} — not found in this org</option>` : '') +
      `<optgroup label="Users">` + (pinned ? opt(pinned) : '') + list.shown.map(opt).join('') + `</optgroup>` +
      (queues.length ? `<optgroup label="Queues — used on the objects each queue takes">${queues.map(qOpt).join('')}</optgroup>` : '');
    if (hint) hint.textContent = bldOwnerFallbackHint(list, orgLabel(_editingProfile.targetOrg), saved);
  }
  eid('dsProfileOwnerMode')?.addEventListener('change', e => {
    const mode = e.target.value;
    const sel  = eid('dsProfileOwnerFallbackWrap');
    const blk  = eid('dsOwnerMatchBlock');
    if (mode === 'match') {
      _editingProfile.ownerMapping = { mode: 'match',
        fallbackUserId:   _editingProfile.ownerMapping?.fallbackUserId   || null,
        fallbackUserName: _editingProfile.ownerMapping?.fallbackUserName || null };
      if (sel) sel.style.display = '';
      if (blk) blk.style.display = '';
      loadOwnerFallbackUsers();
    } else {
      delete _editingProfile.ownerMapping;
      if (sel) sel.style.display = 'none';
      if (blk) blk.style.display = 'none';
      const hint = eid('dsProfileOwnerHint');
      if (hint) hint.textContent = '';
    }
  });
  eid('dsProfileOwnerFallback')?.addEventListener('change', e => {
    if (!_editingProfile.ownerMapping) _editingProfile.ownerMapping = { mode: 'match' };
    const opt = e.target.selectedOptions?.[0];
    _editingProfile.ownerMapping.fallbackUserId   = e.target.value || null;
    _editingProfile.ownerMapping.fallbackUserName = opt?.dataset?.name || null;
  });
  if (_editingProfile.ownerMapping?.mode === 'match') loadOwnerFallbackUsers();

  // ⇄ Swap orgs — a REAL swap, not just two dropdown flips. Direction-
  // sensitive config has to follow the orgs or it silently points the
  // wrong way afterwards:
  //   • fieldMappings ({srcField → tgtField}) get INVERTED per node
  //   • matchField / matchFieldTgt swap per node
  //   • picked recordIds are CLEARED — they're record Ids from the old
  //     source org and match nothing in the new one (the "Records 20 but
  //     count 0" confusion)
  //   • lastScan is dropped (its buckets/ids are direction-specific)
  eid('dsProfileSwapOrgs')?.addEventListener('click', () => {
    const doSwap = () => {
      const prof = _editingProfile;
      const prevTgt = prof.targetOrg;
      [prof.sourceOrg, prof.targetOrg] = [prof.targetOrg || '', prof.sourceOrg || ''];
      // 2026-11-14: the owner fallback is a User Id of the OLD target — clear it, reload from the new one.
      const clearedFallback = sftkOwnerFallbackForTarget(prof, prevTgt);
      if (clearedFallback) _ownerFallbackSelectReset();
      let clearedPicks = 0;
      const droppedMappings = [];
      let carriedRules = 0;
      (function walk(node) {
        if (!node) return;
        const fm = node.fieldMappings || {};
        const inv = {};
        for (const [s, t] of Object.entries(fm)) {
          if (t === null) { inv[s] = null; continue; }   // exclusions keep their meaning
          if (!t) continue;
          // Collision: two source fields map to the SAME target — the inverse
          // is ambiguous, and silently overwriting used to shuffle names
          // between neighboring fields across swaps (MailingState ending up
          // mapped to MailingStreet…). Identity wins; the other rename is
          // dropped LOUDLY so the user knows to re-map it.
          if (Object.prototype.hasOwnProperty.call(inv, t)) {
            if (t === s) { droppedMappings.push(`${inv[t]} → ${t}`); inv[t] = s; }
            else droppedMappings.push(`${s} → ${t}`);
            continue;
          }
          inv[t] = s;                              // rename flips direction
        }
        // a blending rule is kept under the SOURCE field's name: a renamed field's rule follows it to its new source
        // name, or its real values are written (release review 2026-12-19). The old key stays: another node, or a
        // swap back, may need it.
        if (prof.piiPolicy && typeof prof.piiPolicy === 'object') for (const [s, t] of Object.entries(fm)) {
          if (!t || t === s) continue;
          const rule = bldPiiRuleFor(prof.piiPolicy, node.objectType, s);
          if (rule && !bldPiiRuleFor(prof.piiPolicy, node.objectType, t)) { prof.piiPolicy[`${node.objectType}.${t}`] = { ...rule }; carriedRules++; }
        }
        node.fieldMappings = inv;
        sftkSwapNodeMatching(node, fm);
        if (node.recordIds?.length) { clearedPicks += node.recordIds.length; node.recordIds = null; }
        if (node._meta) node._meta.count = null;   // stale — was counted in the old source
        (node.children || []).forEach(walk);
      })(prof.tree);
      delete prof.lastScan;
      // Reflect in the UI: dropdowns + tree badges.
      const s = eid('dsProfileSrcOrg'), t = eid('dsProfileTgtOrg');
      if (s) s.value = prof.sourceOrg || '';
      if (t) t.value = prof.targetOrg || '';
      refreshTree();
      if (prof.ownerMapping?.mode === 'match') loadOwnerFallbackUsers();
      showToast(`Orgs swapped ⇄ — field mappings inverted${carriedRules ? `, ${carriedRules} blending rule${carriedRules === 1 ? '' : 's'} carried to the renamed field${carriedRules === 1 ? '' : 's'}` : ''}${clearedFallback ? ', owner fallback user cleared (it belonged to the old target; pick one from the new target)' : ''}${clearedPicks ? `, ${clearedPicks} picked record(s) cleared (they belonged to the old source org)` : ''}${droppedMappings.length ? `. ⚠ ${droppedMappings.length} ambiguous mapping(s) dropped (${droppedMappings.slice(0, 3).join(', ')}${droppedMappings.length > 3 ? ', …' : ''}) — two fields mapped to the same target; re-map them in Fields & mapping` : ''}.`, droppedMappings.length ? 'warning' : 'info', droppedMappings.length ? 8000 : 5500);
    };
    // Picked records are destroyed by a swap — confirm when any exist.
    let pickCount = 0;
    (function count(node) { if (!node) return; pickCount += node.recordIds?.length || 0; (node.children || []).forEach(count); })(_editingProfile.tree);
    if (pickCount > 0) {
      sftkDialog({
      title: `⇄ Swap source and target?`,
      sev: 'amber',
      bodyHtml: `
          Field mappings will be inverted to match the new direction.<br><br>
          ⚠ <strong>${pickCount} picked record(s)</strong> will be cleared — record Ids belong
          to the old source org and won't exist in the new one. You can re-pick after swapping.
        `,
      actions: [{ label: `Cancel`, kind: 'secondary', attrs: 'data-dsaction="closeModal"' }, { id: 'dsSwapOrgsOk', label: `⇄ Swap`, kind: 'primary' }],
    });
      eid('dsSwapOrgsOk')?.addEventListener('click', () => { closeModal(); doSwap(); });
    } else {
      doSwap();
    }
  });

  // Diff config is no longer exposed as inputs — see deriveScanConfig() below.
  // The user configures field interest exactly once, via the Field Mapping
  // modal on the root node. Match field is auto-derived (defaults to Name
  // with describe-based fallback).

  if (p.tree) {
    wireTreeEvents();
    refreshSOQLPreview();
    if (p.tree._meta.relsLoaded) { /* already loaded */ }
    else loadNodeRels(p.tree, []);
  }
}

// ── Owner-fallback picker: cap + saved-id resolution (pure) ─────────────
// Top-level (column 0) and free-variable-free so test/scale-caps.test.mjs can
// materialize them via test/extract.mjs.
//
// The fallback picker is a <select>. In a 50k-user org an unbounded fetch
// would build a 50k-option dropdown nobody can use, so the OPTION list stays
// capped — but the query no longer carries an embedded LIMIT, which means the
// response's totalSize is the org's REAL count of active standard users
// (a LIMIT makes totalSize echo the cap). So the cap is stated with a
// measured number instead of being silent.

// How many users the fallback <select> renders. A cap on the OPTIONS only —
// never on what the code believes exists.
const OWNER_FALLBACK_OPTION_LIMIT = 500;

// Split one page of user records into "what the dropdown shows" and "what
// this org actually has". `totalSize` is the count Salesforce reported for
// the whole query; pass null/undefined when it wasn't reported.
//   shown        — the options to render (≤ limit)
//   total        — measured org total, or null when unknown (never guessed)
//   capped       — true when rows exist that the dropdown does NOT show
//   pageComplete — true when `records` is every matching row, so an id that
//                  is absent from it really is absent (no lookup needed)
// ⇄ The matching rule of a node, turned round with the orgs: every field of the rule by the name the new source calls it
// (the OLD mapping, fm: source → target), the first one by the target name set for it. It used to stay on the old
// source's names, and the scan asked the new source for them (release review 2026-12-19). Changes the node.
function sftkSwapNodeMatching(node, fm) {
  const map = fm || {}, mf = node.matchField, mft = node.matchFieldTgt;
  const rule = node.matching && Array.isArray(node.matching.fields) ? node.matching.fields.filter(Boolean) : [];
  const first = rule[0] || mf || null;
  const toNew = f => (f && f === first && mft) ? mft : (map[f] || f);   // excluded (null) and unmapped fields keep their name
  node.matchField = mf ? toNew(mf) : (mft || null);
  node.matchFieldTgt = first || mft || null;
  if (rule.length) node.matching = { ...node.matching, fields: rule.map(toNew) };
  if (node.upsert && node.upsert.field) node.upsert = { ...node.upsert, field: toNew(node.upsert.field) };
}
function bldOwnerFallbackList(records, totalSize, limit, pageDone) {
  const all = Array.isArray(records) ? records : [];
  const cap = Number.isFinite(limit) && limit > 0 ? limit : all.length;
  const shown = all.slice(0, cap);
  const t = Number(totalSize);
  // A totalSize below the rows in hand is not a total (that is what a LIMIT-ed
  // query reports) — treat it as "unknown" rather than publish it.
  const total = Number.isFinite(t) && t >= all.length ? t : null;
  // Completeness needs BOTH signals to agree: Salesforce saying it is done AND
  // the total (when known) fitting in what we hold. Either one saying "more"
  // wins, because claiming completeness wrongly is the expensive mistake.
  const pageComplete = pageDone !== false && (total == null || total <= all.length);
  const capped = (total != null && total > shown.length) || all.length > shown.length || !pageComplete;
  return { shown, total, capped, fetched: all.length, pageComplete };
}

// What can we honestly say about the SAVED fallback user id? Absence from a
// capped list proves nothing — that inference is the false negative this
// replaces. Returns the action the caller must take:
//   'none'    — nothing saved
//   'listed'  — already an option; render as-is (the common path)
//   'restore' — real user, just past the display cap; prepend it as selected
//   'absent'  — the page IS complete, so it genuinely is not an active
//               standard user here (deactivated / deleted / other type)
//   'lookup'  — the page is truncated; the id must be queried directly
//   'invalid' — not an 18/15-char Salesforce id; nothing to look up
function bldSavedFallbackPlan(savedId, shown, page, pageComplete) {
  const id = typeof savedId === 'string' ? savedId.trim() : '';
  if (!id) return { action: 'none', user: null };
  if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(id)) return { action: 'invalid', user: null };
  const inShown = (Array.isArray(shown) ? shown : []).find(u => u && u.Id === id);
  if (inShown) return { action: 'listed', user: inShown };
  const inPage = (Array.isArray(page) ? page : []).find(u => u && u.Id === id);
  if (inPage) return { action: 'restore', user: inPage };
  if (pageComplete) return { action: 'absent', user: null };
  return { action: 'lookup', user: null };
}

// Interpret the targeted "SELECT … WHERE Id = '…'" response. A failed lookup
// is reported as unverified — never as "the user is gone".
function bldSavedFallbackFromLookup(res) {
  if (!res || res.error) return { action: 'unverified', user: null, error: res && res.error ? String(res.error) : 'no response' };
  const rec = Array.isArray(res.records) ? res.records[0] : null;
  if (!rec) return { action: 'gone', user: null };
  if (rec.IsActive === false) return { action: 'inactive', user: rec };
  if (rec.UserType != null && rec.UserType !== 'Standard') return { action: 'othertype', user: rec };
  return { action: 'restore', user: rec };
}

// The one-line hint under the picker. Never claims a total it did not
// measure, and never reports the saved user as missing on the strength of a
// capped list alone.
// PURE. "You" is whoever runs the deployment — a different person on another day; a user picked by name stays that
// user. The option says who "You" is right now, so the two rows of the same person are told apart.
function bldOwnerYouLabel(me) {
  return 'You — the user who runs the deployment' + (me && me.name ? ` (today: ${me.name})` : '');
}
// PURE. Is this user the one of the open session? Ids are compared on their first 15 characters.
function bldOwnerIsMe(userId, me) {
  return !!(me && me.id && userId && String(userId).slice(0, 15) === String(me.id).slice(0, 15));
}
function bldOwnerFallbackHint(list, orgName, saved) {
  const group = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const shownN = list && Array.isArray(list.shown) ? list.shown.length : 0;
  const where = orgName ? ` in ${orgName}` : '';
  let base;
  if (!list || !list.capped) {
    base = `${group(shownN)} active standard user(s)${where}.`;
  } else if (list.total != null) {
    base = `Showing the first ${group(shownN)} of ${group(list.total)} active standard users${where}, by name.`;
  } else {
    base = `Showing the first ${group(shownN)} active standard users${where}, by name — this org has more.`;
  }
  const s = saved || { action: 'none' };
  const name = s.user && s.user.Name ? s.user.Name : 'the saved user';
  switch (s.action) {
    case 'restore':
      return `${base} Saved fallback user ${name} is outside that list — kept and pinned at the top.`;
    case 'absent':
      return `${base} ⚠ The saved fallback user is not among them (deactivated, deleted, or not a standard user) — pick another.`;
    case 'inactive':
      return `${base} ⚠ Saved fallback user ${name} is INACTIVE in this org — inactive users can't own records; pick another.`;
    case 'othertype':
      return `${base} ⚠ Saved fallback user ${name} is not a standard user in this org — pick another.`;
    case 'gone':
      return `${base} ⚠ The saved fallback user no longer exists in this org — pick another.`;
    case 'unverified':
      return `${base} ⚠ Couldn't check the saved fallback user (${s.error || 'lookup failed'}) — it is left unchanged; re-open this profile to retry.`;
    case 'invalid':
      return `${base} ⚠ The saved fallback user id is not a valid Salesforce id — pick another.`;
    default:
      return base;
  }
}

// Load the root-object list from the source org for the combobox.
// Cached per org key; the SAME input keeps accepting a raw API name when
// the source org has no live session (the list just stays empty).
let _bldObjCache = {};
let _bldRootObjList = [];
async function _bldLoadRootObjects() {
  const inp = eid('dsRootObj');
  if (!inp) return;   // tree already set — no root picker on screen
  _bldRootObjList = [];
  const srcUrl = _editingProfile?.sourceOrg;
  const fallback = msg => { inp.placeholder = msg; };
  if (!srcUrl) { fallback('Pick a source org first — or type the API name (Account, Case__c…)'); return; }
  const key = _orgKey(srcUrl);
  let list = _bldObjCache[key];
  if (!list) {
    const sess = await getOrgSession(srcUrl);
    if (!sess) { fallback(`${orgLabel(srcUrl)} isn't open in a tab — type the API name (Account, Case__c…)`); return; }
    const res = await sendBg({ type: 'SF_REST_GET', orgUrl: sess.orgUrl, sid: sess.sid,
      path: 'services/data/v62.0/sobjects' });
    if (res?.error || !Array.isArray(res?.sobjects)) { fallback('Object list unavailable — type the API name (Account, Case__c…)'); return; }
    list = bldObjectList(res.sobjects);
    _bldObjCache[key] = list;
  }
  if (!eid('dsRootObj')) return;   // view changed while loading
  _bldRootObjList = list;
  inp.placeholder = `Type to search ${list.filter(o => !o.sup || o.sup.level !== 'no').length} objects — Account, Case__c…`;
}

// Owner 2026-12-01: "how do i know if we support data deployments of contact roles … price books … etc".
// PURE. What a data deployment can do with one object, from its row in the org's object list (the global describe:
// name, queryable, createable, updateable, deletable) and from the special cases the engine holds.
//   → { level: 'yes' | 'note' | 'no', reason, todo }   yes = plainly supported (reason and todo are empty)
// Only what the code does is claimed: files travel in their own pass (sftkTransferFilesForNode, 35 MB a file), an
// object with no Name is keyed by sftkMatchingFallback, a price book entry by its two parents when it is a child
// (scan R1b), and the objects of SETUP are never brought along as parents (sftkBringableParent in the worker).
function bldObjectSupport(o) {
  const name = String((o && o.name) || '');
  const res = (level, reason, todo) => ({ level, reason, todo });
  if (!name) return res('yes', '', '');
  const FILES = new Set(['ContentDocument', 'ContentVersion', 'ContentDocumentLink']);
  const BODIES = new Set(['Attachment', 'Document']);
  const SETUP = new Set(['User', 'Group', 'Profile', 'UserRole', 'RecordType', 'Organization', 'BusinessHours', 'PermissionSet',
    'PermissionSetGroup', 'UserLicense', 'Network', 'Site', 'Folder', 'EmailTemplate', 'BrandTemplate', 'CollaborationGroup',
    'CurrencyType', 'Holiday', 'Period', 'FiscalYearSettings', 'Territory2', 'Territory2Model', 'Territory2Type', 'ApexClass', 'Report',
    'Dashboard', 'ContentWorkspace', 'Calendar', 'Community', 'CallCenter', 'ExternalDataSource', 'NamedCredential', 'ConnectedApplication',
    'DandBCompany']);
  const NO_NAME = new Set(['Case', 'Order', 'Contract', 'Task', 'Event', 'CaseComment', 'OrderItem', 'CampaignMember', 'EmailMessage',
    'FeedItem', 'Note', 'ReturnOrder', 'WorkOrder']);
  if (FILES.has(name)) return res('no', 'Files do not travel as an object of their own: Salesforce creates the document from its first version, and the body of a file is a separate download.',
    'Add the object the files are attached to and turn on 📎 Files on it. The latest version of each file is copied and linked, up to 35 MB a file; no file is copied while data blending is on.');
  if (BODIES.has(name)) return res('no', 'A record of this object holds a file body, and a deployment copies field values only: the body would not arrive.',
    'Move these with Data Loader, or convert them to Salesforce Files in the source org and use 📎 Files on the object they are attached to.');
  if (o.queryable === false) return res('no', 'Salesforce does not let the API read the records of this object.',
    'Nothing can be deployed from it. Deploy the objects around it, and set this one up in the target org by hand.');
  if (o.createable === false) {
    const why = /__mdt$/.test(name) ? 'Custom metadata records are metadata, not data: the data API cannot create them.'
      : /(__History|History|FieldHistory)$/.test(name) ? 'History is written by Salesforce itself, when a record changes or an event happens; the API cannot create it.'
      : /(__Feed|Feed|__Share|Share|ChangeEvent)$/.test(name) ? 'Salesforce writes the records of this object itself; the API cannot create them.'
      : 'Salesforce does not let the API create records of this object.';
    return res('no', why, /__mdt$/.test(name) ? 'Move custom metadata records with a change set or a metadata deployment.'
      : 'Deploy the records it belongs to; what Salesforce derives from them is written in the target by Salesforce.');
  }
  if (SETUP.has(name)) return res('note', 'Records of this object are set up in an org rather than copied. A run never creates one on its own when a lookup points at it: a user is found by the owner mapping of the deployment, a record type by its API name.',
    'Create these in the target org first, then deploy the records that point at them.');
  if (name === 'Pricebook2') return res('note', 'Price books can be deployed, but each org has its own standard price book, which cannot be created. A run never creates a price book on its own when a lookup points at one: it is found by name.',
    'Deploy the price books before their entries, or create them in the target org first with the same names.');
  if (name === 'PricebookEntry') return res('note', 'A price book entry carries the name of its product, so the entries of every price book share one Name. As a child of Product2 it is matched by its product and its price book together; as a root object it is matched by that shared Name. Salesforce also refuses a price in a custom price book until the product has a standard price.',
    'Add it as a child of Product2, or set its key in 🎯 Pick Records > Matching. Deploy the entries of the standard price book first (a filter on Pricebook2.IsStandard), then the others.');
  if (/ContactRole$/.test(name) || NO_NAME.has(name)) return res('note', 'This object has no name that identifies a record in both orgs. With no key set, the scan matches by what the object offers: an external ID, a unique field, or the records it points at by their names (for a contact role: its contact and the record it belongs to).',
    'Add it as a child of the object it belongs to and check its key in 🎯 Pick Records > Matching before the first run. An external ID field gives the surest match.');
  if (o.updateable === false) return res('note', 'Salesforce lets the API create records of this object but not change them.',
    'Deploy the inserts and leave the changed records unticked: Salesforce would refuse those updates.');
  if (o.deletable === false) return res('note', 'Salesforce does not let the API delete records of this object, so a rollback cannot remove what a run created.',
    'Run it in a sandbox first, and deploy only the records you are sure of.');
  return res('yes', '', '');
}

// PURE. The org's object list (the sobjects of a global describe) as the builder keeps it: every object by label,
// each with what a deployment can do with it. Until 2026-12-11 an object that cannot be deployed was left out of
// the list without a word; it is listed now, marked, and offered after the others.
function bldObjectList(sobjects) {
  return (Array.isArray(sobjects) ? sobjects : [])
    .filter(o => o && o.name)
    .map(o => ({ name: o.name, label: o.label || o.name, sup: bldObjectSupport(o) }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));
}

// PURE. The small badge after an object's name where it is picked; nothing for a plainly supported object. The
// title holds the reason and what to do about it. escFn = the page's esc().
function bldObjectSupportBadge(sup, escFn) {
  if (!sup || (sup.level !== 'note' && sup.level !== 'no')) return '';
  const e = typeof escFn === 'function' ? escFn : (x => String(x));
  return `<span class="ds-obj-sup ds-obj-sup--${sup.level}" title="${e(`${sup.reason} What to do: ${sup.todo}`)}">${sup.level === 'no' ? 'not deployable' : 'read the note'}</span>`;
}

// What the loaded object list says about one object of the source org; null when the list is not loaded or does
// not hold the object (then no badge is shown, and nothing is claimed).
function _bldObjSupportOf(objName) {
  const list = _bldObjCache[_orgKey((_editingProfile && _editingProfile.sourceOrg) || '')];
  if (!Array.isArray(list) || !objName) return null;
  // Set Root takes a typed API name, and Salesforce reads it in any case: "contentversion" is ContentVersion.
  const lc = String(objName).toLowerCase();
  const hit = list.find(o => o.name === objName) || list.find(o => String(o.name).toLowerCase() === lc);
  return hit ? hit.sup : null;
}

// The object list arrives a moment after a saved deployment's tree is on screen, and the tree is redrawn for its
// badges. A WHERE filter is written to the deployment when its box loses focus, and an open list (+ Add child
// relationship) is a plain <details>: a bare refreshTree() here would drop the filter being typed and close the
// list under the pointer. So the typed filter is written first, and focus, caret and open lists are put back.
function _bldRefreshTreeKeeping() {
  const area = eid('dsTreeArea');
  if (!area || !_editingProfile || !_editingProfile.tree) return;
  const act = document.activeElement;
  const typing = act && act.classList && act.classList.contains('ds-tree-where-input') && area.contains(act)
    ? { path: act.dataset.where, value: act.value, from: act.selectionStart, to: act.selectionEnd } : null;
  if (typing) {
    const node = getNodeByPath(_editingProfile.tree, typing.path);
    if (node) node.where = typing.value.trim() || null;
  }
  const open = [...area.querySelectorAll('details')].map(d => d.open === true);
  refreshTree();
  const after = [...area.querySelectorAll('details')];
  if (after.length === open.length) after.forEach((d, i) => { if (open[i] && !d.open) d.open = true; });
  if (typing) {
    const inp = [...area.querySelectorAll('.ds-tree-where-input')].find(i => i.dataset.where === typing.path);
    if (inp) {
      inp.value = typing.value;
      inp.focus();
      try { inp.setSelectionRange(typing.from, typing.to); } catch (_) { /* the caret goes to the end */ }
    }
  }
}

// A saved deployment opens on its tree, with no root picker to load the list: read it once for the badges of the
// tree and of "+ Add child relationship" (one API call per source org, kept while the page is open).
let _bldObjSupLoading = {};
async function _bldEnsureObjSupport() {
  const srcUrl = _editingProfile && _editingProfile.sourceOrg;
  if (!srcUrl) return;
  const key = _orgKey(srcUrl);
  if (_bldObjCache[key] || _bldObjSupLoading[key]) return;
  _bldObjSupLoading[key] = true;
  try {
    const sess = await getOrgSession(srcUrl);
    if (!sess) return;
    const res = await sendBg({ type: 'SF_REST_GET', orgUrl: sess.orgUrl, sid: sess.sid, path: 'services/data/v62.0/sobjects', _suppressError: true });
    if (!res || res.error || !Array.isArray(res.sobjects)) return;
    _bldObjCache[key] = bldObjectList(res.sobjects);
    if (_editingProfile && _orgKey(_editingProfile.sourceOrg || '') === key) _bldRefreshTreeKeeping();   // not the tree of another deployment opened meanwhile
  } catch (_) { /* no list: no badge is shown, and nothing is claimed */ }
  finally { delete _bldObjSupLoading[key]; }
}

// PURE — rank the object list for the combobox. Prefix hits on the API name
// outrank prefix hits on the label, which outrank contains-hits; ties stay
// alphabetical by label. Empty term → the whole list (the renderer caps).
function bldRankObjects(list, term) {
  const t = String(term || '').trim().toLowerCase();
  if (!t) return (list || []).slice();
  const tier = o => {
    const n = String(o.name || '').toLowerCase();
    const l = String(o.label || '').toLowerCase();
    if (n.startsWith(t)) return 0;
    if (l.startsWith(t)) return 1;
    if (n.includes(t) || l.includes(t)) return 2;
    return 3;
  };
  return (list || []).map(o => [tier(o), o]).filter(p => p[0] < 3)
    .sort((a, b) => a[0] - b[0] || String(a[1].label).localeCompare(String(b[1].label)))
    .map(p => p[1]);
}

// The combobox behavior: type → ranked suggestions, arrow keys + Enter,
// mousedown pick (fires before the input's blur), Escape/blur close. Enter
// with the list CLOSED and a value typed = Set Root (one less click).
function _bldWireRootCombo() {
  const inp = eid('dsRootObj');
  const ac  = eid('dsRootObjAC');
  if (!inp || !ac) return;
  const AC_CAP = 50;
  const close = () => { ac.style.display = 'none'; inp.setAttribute('aria-expanded', 'false'); };
  const rows  = () => [...ac.querySelectorAll('.ds-autocomplete-item')];
  const paint = () => {
    if (!_bldRootObjList.length) { close(); return; }   // no list — plain typing mode
    const noLast = o => (o.sup && o.sup.level === 'no') ? 1 : 0;
    const ranked = bldRankObjects(_bldRootObjList, inp.value).sort((a, b) => noLast(a) - noLast(b));   // a stable sort: the rank holds inside each group
    const shown  = ranked.slice(0, AC_CAP);
    ac.innerHTML = shown.map(o =>
      `<div class="ds-autocomplete-item" role="option" data-name="${esc(o.name)}">
         <span class="ds-autocomplete-item-api">${esc(o.name)}</span>
         ${bldObjectSupportBadge(o.sup, esc)}
         <span class="ds-autocomplete-item-label">${esc(o.label)}</span>
       </div>`).join('')
      + (ranked.length > shown.length ? `<div class="ds-autocomplete-note">+${ranked.length - shown.length} more — keep typing</div>` : '')
      + (!ranked.length ? `<div class="ds-autocomplete-note">No object matches — Set Root still accepts a raw API name.</div>` : '');
    ac.style.display = '';
    inp.setAttribute('aria-expanded', 'true');
    rows().forEach(el => el.addEventListener('mousedown', e => {
      e.preventDefault();
      inp.value = el.dataset.name;
      close();
    }));
  };
  const move = dir => {
    const list = rows();
    if (!list.length) return;
    const cur = list.findIndex(el => el.classList.contains('active'));
    const next = cur < 0 ? (dir > 0 ? 0 : list.length - 1)
      : Math.min(list.length - 1, Math.max(0, cur + dir));
    list.forEach(el => el.classList.remove('active'));
    list[next].classList.add('active');
    try { list[next].scrollIntoView({ block: 'nearest' }); } catch (_) {}
  };
  inp.addEventListener('input', paint);
  inp.addEventListener('focus', paint);
  inp.addEventListener('blur', close);
  inp.addEventListener('keydown', e => {
    const open = ac.style.display !== 'none';
    if (e.key === 'Escape' && open) { e.preventDefault(); close(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) paint();
      move(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (open) {
        const act = rows().find(el => el.classList.contains('active'));
        if (act) { inp.value = act.dataset.name; close(); return; }
        close();
      }
      if (inp.value.trim()) setRootObject();
    }
  });
}

function setRootObject() {
  const objType = (eid('dsRootObj')?.value || '').trim();
  if (!objType) return;
  const sup = _bldObjSupportOf(objType);
  if (sup && sup.level === 'no') showToast(`${objType} cannot be deployed as an object. ${sup.reason} What to do: ${sup.todo}`, 'warning', 12000);
  _editingProfile.tree = {
    objectType: objType,
    where: '',
    children: [],
    _meta: { count: null, expanded: true, loading: false, relsLoaded: false, availableRels: [] }
  };
  renderBuilder();
}

// Feature 4 — Field dependency warning helpers
// System lookup objects that are always "safe" (present in every org)
const SYSTEM_LOOKUP_OBJS = new Set([
  'User','Group','RecordType','Profile','Organization',
  'BusinessHours','UserRole','Territory2','Territory2Type',
]);

// Compare the tree against ONE org's describes (the multi-org schema check).
// describes: { objName: describeJson | null } — null = object missing there.
// Returns gaps: [{ object, missing:'object' } | { object, field, link? }].
// A null mapping means "excluded on purpose" and is never a gap; an
// unmapped/empty mapping assumes the same name on the target. Pure.
function bldSchemaGaps(tree, describes) {
  const gaps = [];
  const walk = node => {
    if (!node) return;
    const obj = node.objectType || node.childSObject;
    if (!obj) return;
    const d = describes[obj];
    if (!d) { gaps.push({ object: obj, missing: 'object' }); return; }
    const have = new Set((d.fields || []).map(f => f.name));
    for (const [srcF, tgtF] of Object.entries(node.fieldMappings || {})) {
      if (tgtF === null) continue;
      const name = (tgtF === undefined || tgtF === '') ? srcF : tgtF;
      if (!have.has(name)) gaps.push({ object: obj, field: name });
    }
    if (node.field && !have.has(node.field)) gaps.push({ object: obj, field: node.field, link: true });
    (node.children || []).forEach(walk);
  };
  walk(tree);
  return gaps;
}

// 🧪 Check the tree against the default target —
// which org would this deployment break in, before any run.
// Accepts an explicit profile (post-import check runs before any builder
// session exists); no argument = the builder's editing profile, as before.
async function _bldCheckAllTargets(profileArg) {
  const p = profileArg || _editingProfile;
  if (!p?.tree) return;
  const targets = profileTargets(p);
  if (!targets.length) { showToast('No default target set — pick one in the builder', 'warning', 5000); return; }
  const objs = [...collectTreeObjects(p.tree)];
  showModal(`
    <div class="ds-modal-header">🧪 Schema check — ${esc(p.name)}</div>
    <div class="ds-modal-body">
      <p style="font-size:12px;margin:0 0 8px">Verifying the tree's ${objs.length} object(s) and every mapped field against each target's schema…</p>
      <div id="dsBldChkRows">${window.sftkCatSm ? sftkCatSm('Describing targets…') : '…'}</div>
    </div>
    <div class="ds-modal-footer"><button class="ds-btn" data-dsaction="closeModal">Close</button></div>`);
  const rows = [];
  for (const url of targets) {
    const label = orgLabel(url);
    const sess = await getOrgSession(url);
    if (!sess) { rows.push(`<div class="ds-plan-org"><strong>${esc(label)}</strong> — ⏭ not open in a tab, skipped</div>`); continue; }
    const describes = {};
    for (const obj of objs) {
      try {
        const d = await describe(obj, sess.orgUrl, sess.sid);
        describes[obj] = (d && !d.error && Array.isArray(d.fields)) ? d : null;
      } catch (_) { describes[obj] = null; }
    }
    const gaps = bldSchemaGaps(p.tree, describes);
    rows.push(`<div class="ds-plan-org"><strong>${esc(label)}</strong> ${prodBadge(url)}
      ${gaps.length
        ? `<div style="margin-top:4px">${gaps.map(g => g.missing === 'object'
            ? `<div class="ds-plan-rrow">⚠ object <strong>${esc(g.object)}</strong> does not exist here — the whole node would fail</div>`
            : `<div class="ds-plan-rrow">⚠ ${esc(g.object)}.<strong>${esc(g.field)}</strong> missing${g.link ? ' (the parent link field!)' : ''} — records would ${g.link ? 'fail' : 'drop this field'}</div>`).join('')}
          </div>`
        : `<span class="ds-ring-clean">✓ compatible — every object &amp; mapped field exists</span>`}
    </div>`);
    const el = eid('dsBldChkRows');
    if (el) el.innerHTML = rows.join('');
  }
  const el = eid('dsBldChkRows');
  if (el) el.innerHTML = rows.join('') || '<div class="ds-pk-note">Nothing checked.</div>';
}

// Collect all objectType/childSObject values in a tree
function collectTreeObjects(node, set = new Set()) {
  if (!node) return set;
  const name = node.objectType || node.childSObject;
  if (name) set.add(name);
  (node.children || []).forEach(c => collectTreeObjects(c, set));
  return set;
}

// Compute lookup-dependency warnings for a node
// Returns array of { fieldName, fieldLabel, referenceTo[] }
function fieldDependencyWarnings(node) {
  if (!node.fields?.length || !node._meta?.availableFields?.length) return [];
  if (!_editingProfile?.tree) return [];
  const treeObjs   = collectTreeObjects(_editingProfile.tree);
  const warnings   = [];
  for (const fieldName of node.fields) {
    const meta = node._meta.availableFields.find(f => f.name === fieldName);
    if (!meta || meta.type !== 'reference') continue;
    // Skip system fields
    if (meta.referenceTo.every(r => SYSTEM_LOOKUP_OBJS.has(r))) continue;
    // Warn if none of the referenced objects are in the tree
    const covered = meta.referenceTo.some(r => treeObjs.has(r));
    if (!covered) warnings.push({ fieldName, fieldLabel: meta.label, referenceTo: meta.referenceTo });
  }
  return warnings;
}

// ════════════════════════════════════════════════════════════════
// LOOKUP RESOLUTION — returns reference fields that need explicit
// cross-org mapping (not system fields, not covered by the tree).
// ════════════════════════════════════════════════════════════════
function getResolvableReferenceFields(node) {
  if (!node._meta?.availableFields?.length) return [];

  // Objects already in the tree → auto-remapped via idMap in background.js
  const treeObjs = _editingProfile?.tree ? collectTreeObjects(_editingProfile.tree) : new Set();

  // When node.fields is set, only show selected reference fields;
  // otherwise all createable reference fields need potential resolution.
  const hasExplicitFields = Array.isArray(node.fields) && node.fields.length > 0;
  const selectedSet = hasExplicitFields ? new Set(node.fields) : null;

  return node._meta.availableFields.filter(f => {
    if (f.type !== 'reference') return false;
    if (!f.referenceTo?.length) return false;
    if (selectedSet && !selectedSet.has(f.name)) return false;
    // Skip fields whose ONLY references are system objects (auto-skipped in BG)
    if (f.referenceTo.every(r => SYSTEM_LOOKUP_OBJS.has(r))) return false;
    // Skip fields where ANY reference is already in the tree (auto-remapped)
    if (f.referenceTo.some(r => treeObjs.has(r))) return false;
    return true;
  });
}

// Returns the org/sid the Profile Builder should describe + query against.
// Prefers the profile's own sourceOrg (user explicitly set it on this
// profile, so its schema is what they're modelling). Falls back to the
// initially-detected page session — covers the case where a brand-new
// profile hasn't had a sourceOrg picked yet, or the user is operating
// outside the builder context.
function _builderSession() {
  if (_editingProfile?.sourceOrg) {
    try {
      const sess = _resolveSession(_editingProfile.sourceOrg, _buildAllSessions());
      if (sess?.sid) return { orgUrl: sess.orgUrl, sid: sess.sid };
    } catch (_) { /* _buildAllSessions/_resolveSession may not be loaded yet */ }
  }
  return { orgUrl: _orgUrl, sid: _sid };
}

// Asynchronously load anchor fields for a referenced object, then re-render.
async function loadRefObjectFields(objType) {
  if (!objType) return;
  // Already loading or loaded
  if (_refFieldCache[objType] && _refFieldCache[objType] !== 'error') return;
  const sess = _builderSession();
  if (!sess.orgUrl || !sess.sid) { _refFieldCache[objType] = null; return; }

  _refFieldCache[objType] = 'loading';

  try {
    const desc = await sendBg({
      type: 'SF_REST_GET', orgUrl: sess.orgUrl, sid: sess.sid,
      path: `services/data/v62.0/sobjects/${objType}/describe`
    });
    if (desc.error) { _refFieldCache[objType] = null; return; }

    // Keep only filterable, meaningful fields that make good anchor values
    const ANCHOR_TYPES = new Set([
      'string', 'email', 'phone', 'url', 'double', 'integer',
      'picklist', 'id', 'textarea', 'reference'
    ]);
    const SKIP_FIELDS = new Set([
      'Id', 'IsDeleted', 'CreatedDate', 'LastModifiedDate',
      'SystemModstamp', 'CreatedById', 'LastModifiedById'
    ]);
    _refFieldCache[objType] = (desc.fields || [])
      .filter(f => f.filterable && ANCHOR_TYPES.has(f.type) && !SKIP_FIELDS.has(f.name))
      .map(f => ({ name: f.name, label: f.label || f.name, type: f.type, externalId: f.externalId === true }))
      // External-ID fields FIRST — they're the reliable cross-org anchors
      // (user 2026-08-10: "inside the field picker we should mark them and
      // suggest them"); alphabetical within each group.
      .sort((a, b) => (b.externalId - a.externalId) || (a.label || a.name).localeCompare(b.label || b.name));
  } catch (_) {
    _refFieldCache[objType] = null;
  }

  refreshTree();  // Re-render with the loaded field list
}

// Render the match-field select (or text input fallback) for a reference field
function renderMatchFieldSelect(refObj, currentMatchField, fieldName, pathKey) {
  const cached = _refFieldCache[refObj];
  const dataAttrs = `data-lkp-match="${esc(pathKey)}" data-lkp-field="${esc(fieldName)}" data-lkp-ref-obj="${esc(refObj)}"`;

  if (!cached || cached === 'loading') {
    // Show a single-option select while loading — renders fast, replaced on next refreshTree()
    return `<select class="ds-select-sm ds-lkp-match-select" ${dataAttrs} disabled>
      <option value="${esc(currentMatchField || 'Name')}">${cached === 'loading' ? '⟳ Loading…' : esc(currentMatchField || 'Name')}</option>
    </select>`;
  }
  if (!Array.isArray(cached) || !cached.length) {
    // Describe failed — fall back to plain text input
    return `<input type="text" class="ds-input ds-input-sm ds-lkp-match-select" ${dataAttrs}
      value="${esc(currentMatchField || 'Name')}" placeholder="API field name, e.g. Name">`;
  }
  const options = cached.map(cf =>
    `<option value="${esc(cf.name)}" ${(currentMatchField || 'Name') === cf.name ? 'selected' : ''}>${cf.externalId ? '⚡ ' : ''}${esc(cf.label)} (${esc(cf.name)})${cf.externalId ? ' · External ID' : ''}</option>`
  ).join('');
  return `<select class="ds-select-sm ds-lkp-match-select" ${dataAttrs}>${options}</select>`;
}

// 🔍 Parent alignment check from the Builder (user 2026-08-10). Ephemeral
// scan of the parent object across the deployment's org pair; verdict in a
// modal so the Builder's unsaved in-memory edits are never blown away. The
// north star this serves: every org aligned to the source of truth —
// parents must align BEFORE children can.
async function bldCompareParent(refObj, btn) {
  const p = _editingProfile;
  if (!p?.sourceOrg || !p?.targetOrg) {
    showToast('Set this deployment’s source and target orgs first — the compare needs the pair', 'warning', 4500);
    return;
  }
  const prev = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ scanning…'; }
  try {
    const eph = {
      id: `gap_${Date.now()}`,
      name: `${refObj} — parents first`,
      sourceOrg: p.sourceOrg, targetOrg: p.targetOrg,
      ephemeral: true,
      scanConfig: { matchField: 'Name', compareFields: [] },
      tree: { objectType: refObj, where: '', children: [] },
      _parentOf: { profileId: p.id, objType: p.tree?.objectType || p.tree?.childSObject, ...(p.ephemeral ? { profile: p } : {}) },
    };
    const res = await runDiffScan(eph);
    if (res?.error) { showToast(`Scan failed: ${res.error}`, 'error', 6000); return; }
    eph.lastScan = res;
    // 2026-11-14: the verdict counts AMBIGUOUS keys too. Ambiguous rows sit
    // in no other bucket and are never deployed until resolved, and child
    // lookups onto them are refused — so "0 missing, 0 changed" alone is NOT
    // aligned, and saying "safe to deploy" there was a false green.
    const { missing: nMiss, changed: nChg, extra: nExt, same: nSame, ambiguous: nAmb, aligned } = sftkParentScanVerdict(res);
    // Feed the session sync map so the row chip (and the reconcile panel)
    // SHOW this verdict from now on. ambiguous is deposited like every other
    // caller does — leaving it out overwrote (newest-wins) a verdict that had
    // recorded it.
    try {
      sftkParentSyncPut(p.sourceOrg, p.targetOrg, refObj, {
        missing: nMiss, changed: nChg, extra: nExt, ambiguous: nAmb, at: res.runAt || new Date().toISOString(),
      });
      sftkBldFillParentSync();
    } catch (_) { /* advisory map only */ }
    showModal(`
      <div class="ds-modal-hdr">🔍 ${esc(refObj)} — ${esc(orgLabel(p.sourceOrg))} → ${esc(orgLabel(p.targetOrg))}</div>
      <div style="padding:14px 16px; font-size:13px; line-height:1.7">
        ${aligned
          ? `<div style="font-weight:600; color:var(--success)">✓ Parents aligned — ${nSame} record(s) match${nExt ? `, ${nExt} extra in target (review if unexpected)` : ''}. Safe to deploy objects that point at ${esc(refObj)}.</div>`
          : `<div style="font-weight:600; color:var(--warning)">Not aligned yet:</div>
             <div>🔴 ${nMiss} missing in target · 🟡 ${nChg} changed${nAmb ? ` · ⚠ ${nAmb} ambiguous (the key matches more than one record)` : ''} · 🔵 ${nExt} only in target · 🟢 ${nSame} in sync</div>
             <div style="margin-top:6px">Fix these BEFORE deploying — lookups pointing at missing/drifted parents land empty or wrong${nAmb ? ', and lookups onto an ambiguous parent are refused until it is resolved' : ''}.</div>`}
        <div style="margin-top:12px; display:flex; gap:8px; align-items:center">
          ${aligned ? '' : `<button class="ds-btn ds-btn-sm ds-btn-primary" id="bldParentCmpOpen">⚖ Open Transfer to fix</button>`}
          <button class="ds-btn ds-btn-sm" id="bldParentCmpClose">Close</button>
          ${aligned ? '' : `<span style="font-size:11px; color:var(--subtext)">unsaved Builder edits stay in memory — 💾 Save first if you want them persisted</span>`}
        </div>
      </div>`);
    eid('bldParentCmpClose')?.addEventListener('click', closeModal);
    eid('bldParentCmpOpen')?.addEventListener('click', () => {
      closeModal();
      _reconcileProfile = eph;
      _currentView = (typeof sftkDeployViewOn === 'function' && sftkDeployViewOn()) ? 'deploy' : 'reconcile';   // a door: it says where it goes (renderReconcile no longer assumes)
      renderReconcile();
    });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = prev; }
  }
}

// Parent-alignment verdict of one diff scan (2026-11-14). PURE — unit-tested.
// Aligned means nothing missing, nothing changed AND no ambiguous key: an
// ambiguous parent is never deployed until the user resolves it, and a child
// lookup onto it is refused, so it is not "safe to deploy" yet.
function sftkParentScanVerdict(res) {
  const n = k => (Array.isArray(res?.[k]) ? res[k].length : 0);
  const missing = n('missingInTarget'), changed = n('changed'), ambiguous = n('ambiguous');
  return { missing, changed, extra: n('onlyInTarget'), same: n('identical'), ambiguous,
    aligned: !missing && !changed && !ambiguous };
}

// The same rule read from a stored sync-map verdict ({missing, changed,
// ambiguous?}). A verdict saved before ambiguous was recorded reads as 0.
function sftkParentVerdictInSync(vd) {
  return !!vd && !vd.missing && !vd.changed && !vd.ambiguous;
}

// Owner fallback user follows the TARGET org (2026-11-14). The fallback is a
// User Id read from the target; after a swap or a target change it belongs to
// another org, and every unmatched owner would be written with it (rejected as
// an invalid cross-reference, or a different user when Ids collide). Clear it
// so the user picks again from the new target. PURE — returns true if cleared.
function sftkOwnerFallbackForTarget(prof, prevTarget) {
  const om = prof?.ownerMapping;
  if (!om || (!om.fallbackUserId && !om.fallbackUserName)) return false;
  const key = o => (typeof _orgKey === 'function' ? _orgKey(o || '') : String(o || ''));
  if (key(prevTarget) === key(prof.targetOrg)) return false;
  om.fallbackUserId = null;
  om.fallbackUserName = null;
  return true;
}

// ⧉ JUNCTION DETECTION (user 2026-08-10: "we might need to catch junction
// early?" — yes, at describe time). A junction's three traps: BOTH parents
// must exist before insert (two required edges, not one), child-first is
// physically impossible (master-detail), and — the silent one — junction
// rows usually carry autonumber/meaningless Names, so Name-matching is
// wrong and every re-run duplicates; the true identity is the PARENT PAIR.
// PURE — unit-tested.
function sftkJunctionInfo(descFields) {
  const fields = Array.isArray(descFields) ? descFields : [];
  const md = fields.filter(f => f && f.type === 'reference' && f.relationshipOrder != null);
  const reqRefs = fields.filter(f => f && f.type === 'reference' && f.createable &&
    f.nillable === false && f.relationshipOrder == null &&
    !['OwnerId', 'RecordTypeId', 'CreatedById', 'LastModifiedById'].includes(f.name));
  const parents = [...md, ...reqRefs];
  const isJunction = md.length >= 2 || (md.length + reqRefs.length) >= 2 && md.length >= 1;
  const nameFld = fields.find(f => f && f.nameField);
  return {
    isJunction,
    parents: parents.map(f => f.name),
    masterDetails: md.length,
    nameIsAuto: !!(nameFld && nameFld.autoNumber === true),
  };
}

// Fill every lookup row's sync chip from the session verdict map (user
// 2026-08-10: "since the parents are synced we need to show it"). Verdicts
// come from any reconcile scan of that object on this org pair — including
// the parents-first flow the user just ran. No probe, no cost: it shows
// what the session already learned; blank until a scan has run.
async function sftkBldFillParentSync() {
  const p = _editingProfile;
  if (!p?.sourceOrg || !p?.targetOrg) return;
  try { await sftkParentSyncLoad(); } catch (_) {}   // persisted verdicts survive reloads
  document.querySelectorAll('[data-lkp-syncstate]').forEach(elm => {
    let vd = null;
    try { vd = _parentSyncVerdicts[sftkParentSyncKey(p.sourceOrg, p.targetOrg, elm.dataset.lkpSyncstate)]; } catch (_) { vd = null; }
    if (!vd) {
      // A blank chip read as "not synced" (user 2026-08-11: "parents are not
      // showing synced but they are synced") — but blank really means NO
      // SCAN OF THIS PAIR IS ON RECORD. Say that, and say the one-click way
      // to verify; 🔍 compare parents deposits the verdict for this exact
      // source→target pair.
      elm.className = 'ds-psync';
      elm.textContent = 'state unknown for this org pair — 🔍 compare parents verifies it';
      elm.title = 'No scan of this object against THIS source→target pair is on record. Synced against a different target does not count — each pair is verified separately. Click 🔍 compare parents (one scan) and this chip fills in.';
      return;
    }
    // 2026-11-14: ambiguous keys keep the chip off "in sync" (see sftkParentScanVerdict).
    const inSync = sftkParentVerdictInSync(vd);
    elm.className = `ds-psync ${inSync ? 'ds-psync-ok' : 'ds-psync-bad'}`;
    elm.textContent = inSync
      ? `✓ in sync · ${timeAgo(vd.at)}`
      : `🔴 ${vd.missing || 0} missing · 🟡 ${vd.changed || 0} changed${vd.ambiguous ? ` · ⚠ ${vd.ambiguous} ambiguous` : ''} · ${timeAgo(vd.at)}`;
    elm.title = inSync
      ? `Last ${elm.dataset.lkpSyncstate} scan on this org pair found nothing missing and nothing changed — the name-bridges have parents to land on.`
      : `Last ${elm.dataset.lkpSyncstate} scan on this org pair still had work to do — compare & fix before deploying this object.`;
  });
}

// ⚡ External-ID suggestion (user 2026-08-10: "if we detect external id
// field with data we should offer it"). For every match-strategy lookup
// row: if the referenced object has an External ID field, probe the SOURCE
// org once for actual data in it (cached per org+object+field) and upgrade
// the passive tip line into an ACTIVE one-click offer. Already matching by
// an External ID → say so with a ✓. Empty External ID field → say that
// too, honestly, instead of suggesting an anchor that matches nothing.
const _extIdDataCache = {};
async function sftkBldSuggestExtIds() {
  const sess = _builderSession();
  if (!sess.orgUrl || !sess.sid) return;
  for (const slot of document.querySelectorAll('[data-lkp-extid-slot]')) {
    const [refObj, fieldName, pathKey] = (slot.dataset.lkpExtidSlot || '').split('|');
    const cached = _refFieldCache[refObj];
    if (!Array.isArray(cached)) continue;
    const extFields = cached.filter(cf => cf.externalId);
    if (!extFields.length) {
      // Telling the user to "pick an External ID field" when the object has
      // NONE was misleading (user 2026-08-10: "they dont show the suggested
      // state?") — say the true state and the way out.
      slot.innerHTML = `<span class="ds-lkp-hint" title="External IDs survive renames and duplicates, which makes them the most reliable cross-org anchor. Create one on ${esc(refObj)} in BOTH orgs (Setup → Object Manager → Fields — Text, ✓ External ID, ideally ✓ Unique), fill it in the source, and this row will offer it automatically.">no External ID field on ${esc(refObj)} yet — matching by Name (create one in both orgs for bulletproof matching)</span>`;
      continue;
    }
    const node = getNodeByPath(_editingProfile?.tree, pathKey);
    const current = node?.lookupResolutions?.[fieldName]?.matchField || 'Name';
    if (extFields.some(cf => cf.name === current)) {
      slot.innerHTML = `<span class="ds-psync ds-psync-ok" title="External IDs are stable across orgs — the most reliable anchor there is.">⚡ matching by External ID ✓</span>`;
      continue;
    }
    const ext = extFields[0];
    const ck = `${sftkOrgKey(sess.orgUrl)}|${refObj}|${ext.name}`;
    if (!(ck in _extIdDataCache)) {
      const probe = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
        _suppressError: true, query: `SELECT Id FROM ${refObj} WHERE ${ext.name} != null LIMIT 1` });
      _extIdDataCache[ck] = probe?.error ? null : (probe?.records || []).length > 0;
    }
    if (_extIdDataCache[ck] === true) {
      slot.innerHTML = `⚡ <strong>${esc(ext.label)}</strong> is an External ID with data — <button class="ds-btn ds-btn-xs ds-btn-primary" data-lkp-useext="${esc(refObj)}|${esc(fieldName)}|${esc(pathKey)}|${esc(ext.name)}" title="Match ${esc(refObj)} records by ${esc(ext.name)} instead of Name — External IDs survive renames and duplicates.">use it</button>`;
      slot.querySelector('[data-lkp-useext]')?.addEventListener('click', btn2 => {
        const [ro, fn, pk, ef] = btn2.currentTarget.dataset.lkpUseext.split('|');
        const n = getNodeByPath(_editingProfile?.tree, pk);
        if (!n) return;
        if (!n.lookupResolutions) n.lookupResolutions = {};
        n.lookupResolutions[fn] = { ...(n.lookupResolutions[fn] || {}), strategy: 'match', matchObject: ro, matchField: ef };
        refreshTree();
        showToast(`⚡ ${ro} now matches by ${ef}`, 'success', 3000);
      });
    } else if (_extIdDataCache[ck] === false) {
      slot.innerHTML = `<span class="ds-lkp-hint" title="An External ID anchor only helps when it holds values — matching on an empty field finds nothing.">⚡ ${esc(ext.label)} is an External ID but has NO data in the source — fill it, or keep matching by Name</span>`;
    }
  }
}

// Lookups that point INTO this deployment (the object itself included —
// Account.ParentId, Contact.ReportsToId — or a sibling object). Nothing to
// configure: the engine matches them at insert when the record is already in
// the target and connects them after insert when this run creates it. They
// used to be hidden, so a user could not tell whether a hierarchy travels.
function getInTreeReferenceFields(node) {
  if (!node || !node._meta || !Array.isArray(node._meta.availableFields)) return [];
  const treeObjs = _editingProfile?.tree ? collectTreeObjects(_editingProfile.tree) : new Set();
  const SYS = new Set(['OwnerId', 'CreatedById', 'LastModifiedById', 'RecordTypeId', 'MasterRecordId']);
  return node._meta.availableFields
    .filter(f => f && f.type === 'reference' && !SYS.has(f.name) && f.createable !== false && (f.referenceTo || []).some(r => treeObjs.has(r)))
    .map(f => ({ name: f.name, label: f.label || f.name, refObj: (f.referenceTo || []).find(r => treeObjs.has(r)), self: (f.referenceTo || []).includes(node.objectType || node.childSObject) }));
}

// Render the full Lookup Resolution section for a tree node
function renderLookupSection(node, pathKey) {
  const resolvable = getResolvableReferenceFields(node);
  const inTree = getInTreeReferenceFields(node);
  if (!resolvable.length && !inTree.length) return '';

  const rows = resolvable.map(f => {
    // Primary non-system referenced object
    const refObj = f.referenceTo.find(r => !SYSTEM_LOOKUP_OBJS.has(r)) || f.referenceTo[0] || '?';
    // Nothing configured = the engine's default: matched by Name in the target
    // (🚫 Set null only when that object has nothing to match by).
    const res = (node.lookupResolutions || {})[f.name]
      || { strategy: (typeof sftkLookupDefaultStrategy === 'function' ? sftkLookupDefaultStrategy(refObj) : 'skip'), matchField: 'Name', defaulted: true };
    const strategy = res.strategy || 'skip';
    const matchField = res.matchField || 'Name';

    const matchSelHtml = strategy === 'match'
      ? `<span class="ds-lkp-by">by</span>${renderMatchFieldSelect(refObj, matchField, f.name, pathKey)}`
      : '';

    // Treat any legacy 'passthrough' saved in a profile as 'skip'
    const effectiveStrategy = strategy === 'passthrough' ? 'skip' : strategy;

    const hintHtml =
      effectiveStrategy === 'skip'
        ? `<span class="ds-lkp-hint">field will be null in target — safe default</span>`
      : effectiveStrategy === 'match'
        ? (res.defaulted
          ? `<span class="ds-lkp-hint">default — matched by Name in the target; choose 🚫 Set null if this field must not be touched</span>`
          : `<span class="ds-lkp-hint" data-lkp-extid-slot="${esc(refObj)}|${esc(f.name)}|${esc(pathKey)}">tip: pick an External ID field for reliable cross-org matching</span>`)
      : '';

    return `<div class="ds-lkp-row">
      <span class="ds-lkp-field-pill" title="${esc(f.name)}">${esc(f.label || f.name)}</span>
      <span class="ds-lkp-arrow">→</span>
      <span class="ds-lkp-ref-pill">${esc(refObj)}</span>
      <select class="ds-select-sm ds-lkp-strategy-sel"
          data-lkp-path="${esc(pathKey)}"
          data-lkp-field="${esc(f.name)}"
          data-lkp-ref-obj="${esc(refObj)}">
        <option value="skip"  ${effectiveStrategy === 'skip'  ? 'selected' : ''}>🚫 Set null</option>
        <option value="match" ${effectiveStrategy === 'match' ? 'selected' : ''}>🔍 Match by field</option>
      </select>
      ${effectiveStrategy === 'match' ? matchSelHtml : ''}${hintHtml}
      <span class="ds-psync" data-lkp-syncstate="${esc(refObj)}"></span>
      <button class="ds-btn ds-btn-xs ds-lkp-parentcmp" data-lkp-parentcmp="${esc(refObj)}"
        title="Scan ${esc(refObj)} across this deployment's org pair RIGHT NOW and see whether the parents are aligned — missing or drifted parents there are exactly what makes lookups on ${esc(node.objectType || node.childSObject || 'this object')} land empty. Fix them first, then deploy this object.">🔍 compare parents</button>
    </div>`;
  });

  // ⧉ Junction badge — caught at describe time, where it's cheapest to warn.
  const jinfo = sftkJunctionInfo(node._meta?.availableFields);
  const junctionChip = jinfo.isJunction
    ? `<span class="ds-lkp-hdr-role ds-lkp-junction" title="This object joins ${jinfo.parents.slice(0, 2).join(' and ')} (many-to-many). Three things follow: BOTH parent objects must exist in the target before it deploys; child-first ordering is impossible (master-detail links are required at insert); and junction rows ${jinfo.nameIsAuto ? 'have an AUTONUMBER name, so' : 'often have meaningless names, so'} matching by Name across orgs is wrong — their true identity is the PARENT PAIR. Use Composite matching on the two parent lookups in 🎯 Pick Records → Matching, or re-runs will duplicate every row.">⧉ JUNCTION — both parents first · match by the pair, not the Name</span>`
    : '';
  return `<div class="ds-lkp-section">
    <div class="ds-lkp-hdr">
      <span class="ds-lkp-hdr-icon">🔗</span>
      <span class="ds-lkp-hdr-label">Lookup Resolution <span class="ds-lkp-hdr-role" title="Direction: these lookups point UP at parent records. The records they point at must already exist in the target org when this object deploys — deploy the parent objects first (or hand-pick targets in Transfer 🔗). Child objects are the opposite direction: they point AT this object and are added below with + Add child relationship — the engine orders those automatically.">⬆ these are this object's PARENTS</span>${junctionChip}</span>
      <span class="ds-lkp-hdr-hint">Each row is a record this object points at — it must exist in the target BEFORE this object deploys, or the lookup lands empty</span>
    </div>
    <div class="ds-lkp-rows">${rows.join('')}${inTree.map(f => `<div class="ds-lkp-row ds-lkp-row-intree">
      <span class="ds-lkp-field-pill" title="${esc(f.name)}">${esc(f.label)}</span>
      <span class="ds-lkp-arrow">→</span>
      <span class="ds-lkp-ref-pill">${esc(f.refObj)}</span>
      <span class="ds-lkp-hint">${f.self ? 'points at another record of this same object' : 'in this deployment'} — matched at insert when the record is already in the target, connected after insert when this run creates it. Nothing to set.</span>
    </div>`).join('')}</div>
  </div>`;
}

// ── Render one tree node (recursive) ─────────────────────────
const OBJ_ICONS = {
  Account:'🏢', Contact:'👤', Lead:'🎯', Opportunity:'💼',
  Case:'🎫', Task:'✅', Event:'📆', Campaign:'📣',
  Product2:'📦', Order:'🛒', Quote:'📝', Contract:'📋',
  User:'👤', Asset:'⚙️'
};

function renderTreeNode(node, path, isRoot, depth = 0) {
  const objName   = node.objectType || node.childSObject || '?';
  const pathKey   = path.join('.');
  const meta      = node._meta || {};
  const icon      = OBJ_ICONS[objName] || '🔷';
  const depthClass = isRoot ? 'ds-tree-node--root'
    : depth === 1 ? 'ds-tree-node--child-1'
    : depth === 2 ? 'ds-tree-node--child-2'
    : 'ds-tree-node--child-3';

  const countBadge   = meta.count !== null
    ? `<span class="ds-tree-count">${meta.count} records</span>` : '';
  const loadingBadge = meta.loading
    ? `<span class="ds-tree-loading"><span class="ds-spinner-xs"></span></span>` : '';

  const relBadge = !isRoot
    ? `<span class="ds-tree-rel-badge">${esc(node.relationshipName || '')}</span>
       <span class="ds-tree-via">via ${esc(node.field || '')}</span>`
    : '';

  const childrenHtml = (meta.expanded && (node.children || []).length > 0)
    ? `<div class="ds-tree-children">
        ${(node.children || []).map((c, i) =>
          renderTreeNode(c, [...path, i], false, depth + 1)
        ).join('')}
       </div>` : '';

  const addChildSection = meta.expanded ? `
    <div class="ds-tree-add-child" data-path="${esc(pathKey)}">
      ${meta.loading ? '<span class="ds-tree-rels-loading">Loading relationships…</span>' :
        !meta.relsLoaded ? '' :
        meta.availableRels.length === 0 ? '<span class="ds-tree-no-rels">No child relationships found</span>' :
        (() => {
          const candidates = meta.availableRels.filter(r =>
            !(node.children || []).some(c => c.relationshipName === r.relationshipName));
          return `<details class="ds-tree-rels-details">
            <summary class="ds-tree-rels-summary" title="Direction: CHILDREN point AT this object (the opposite of the Lookup Resolution parents above). A child added here deploys WITH this object — the engine inserts in the right order and wires the links automatically.">+ Add child relationship <span class="ds-tree-rels-role">⬇ objects that point AT this one — deploy together, auto-ordered</span> <span class="ds-tree-rels-count">${candidates.length} available</span></summary>
            <div class="ds-tree-rels-list">
              ${candidates.map(r => `
                  <div class="ds-tree-rel-row"
                       data-add-child="${esc(pathKey)}"
                       data-rel-name="${esc(r.relationshipName)}"
                       data-rel-obj="${esc(r.childSObject)}"
                       data-rel-field="${esc(r.field)}"
                       title="Click to add ${esc(r.childSObject)} as a child">
                    <button class="ds-btn ds-btn-xs ds-btn-primary ds-tree-rel-add-btn"
                            tabindex="-1" aria-label="Add ${esc(r.childSObject)}">+</button>
                    <span class="ds-rel-obj-name">${esc(r.childSObject)}</span>
                    ${bldObjectSupportBadge(_bldObjSupportOf(r.childSObject), esc)}
                    <span class="ds-rel-rel-name">${esc(r.relationshipName)}</span>
                    <span class="ds-rel-field-name">via ${esc(r.field)}</span>
                  </div>`).join('')}
            </div>
          </details>`;
        })()}
    </div>` : '';

  return `
    <div class="ds-tree-node ${depthClass}">
      <div class="ds-tree-node-card">
        <div class="ds-tree-node-header" data-path="${esc(pathKey)}">
          <button class="ds-tree-toggle" data-path="${esc(pathKey)}" aria-expanded="${meta.expanded ? 'true' : 'false'}" aria-label="${meta.expanded ? 'Collapse' : 'Expand'} ${esc(objName)}">${meta.expanded ? '▼' : '▶'}</button>
          <span class="ds-tree-node-icon">${icon}</span>
          <span class="ds-tree-obj-name">${esc(objName)}</span>
          ${bldObjectSupportBadge(_bldObjSupportOf(objName), esc)}
          ${relBadge}
          ${countBadge}${loadingBadge}
          ${!meta.expanded && (node.recordIds?.length || node.insertOrder === 'childFirst') ? (() => {
            // Collapsing a node hides its whole config row (🎯 Records,
            // mapping, insert order) — state the user set must never become
            // invisible (user report 2026-08-04: "couldn't locate the child
            // records picker"). These chips survive the collapse and click
            // through to expand.
            const bits = [];
            if (node.recordIds?.length) bits.push(`🎯 ${node.recordIds.length}`);
            if (node.insertOrder === 'childFirst') bits.push('⤴ child-first');
            const what = [
              node.recordIds?.length ? `${node.recordIds.length} hand-picked record(s)` : '',
              node.insertOrder === 'childFirst' ? 'child-first insert order' : '',
            ].filter(Boolean).join(' and ');
            return `<button class="ds-tree-collapsed-chips" data-expand-chip="${esc(pathKey)}"
              title="Collapsed — this node still has ${esc(what)}. Click to expand and edit.">${bits.join(' · ')}</button>`;
          })() : ''}
          <div class="ds-tree-node-actions">
            <button class="ds-btn ds-btn-xs" data-preview="${esc(pathKey)}" title="Count records">👁 Preview</button>
            ${!isRoot ? `<button class="ds-btn ds-btn-xs ds-btn-danger" data-remove="${esc(pathKey)}" aria-label="Remove ${esc(objName)} from the tree" title="Remove">${dsIcon('x')}</button>` : ''}
          </div>
        </div>
        <div class="ds-tree-where-row" data-path="${esc(pathKey)}" ${meta.expanded ? '' : 'style="display:none"'}>
          <span class="ds-tree-where-lbl">WHERE</span>
          <input class="ds-input ds-tree-where-input" data-where="${esc(pathKey)}"
                 value="${esc(node.where || '')}" placeholder="optional SOQL filter…">
        </div>
        ${meta.expanded ? (() => {
          const depWarnings = fieldDependencyWarnings(node);
          const warnHtml = depWarnings.length
            ? `<div class="ds-tree-dep-warning">
                <span class="ds-tree-dep-icon">⚠️</span>
                <span>Lookup field${depWarnings.length > 1 ? 's' : ''}
                  <strong>${esc(depWarnings.map(w => w.fieldLabel).join(', '))}</strong>
                  reference${depWarnings.length === 1 ? 's' : ''}
                  <strong>${esc(depWarnings.flatMap(w => w.referenceTo).join(', '))}</strong>
                  which is not in this profile — IDs may not resolve in target org.
                </span>
               </div>`
            : '';
          // "Created before parent" (child-first) is NO LONGER OFFERED (user
          // 2026-10-03: "take it out"): unverified on the Deploy page, and rarely
          // needed now that a whole tree deploys in one run and in-tree lookups
          // connect after insert. The engine still honours it, so a deployment
          // that ALREADY carries the setting (an older version, an imported
          // file) says so and offers the way back to the normal order; nothing
          // in the builder sets it any more.
          const cfOn = node.insertOrder === 'childFirst';
          const cfTitle = `These records are created BEFORE their parent (without ${node.field || 'the parent link'}) and connected afterwards — set in an earlier version or an imported file. This option is no longer offered: click to return to the normal order (parent first).`;
          return `
        <div class="ds-tree-config-row">
          ${(() => {
            // the matching field, said on the row (owner 2026-11-11, on a packaged object's tree: "no matching field? where did he go?") —
            // it was only inside 🎯 Records and on the Deploy page. The chip opens the same window.
            const mf = (node.matching && Array.isArray(node.matching.fields) && node.matching.fields.filter(Boolean).length) ? node.matching.fields.filter(Boolean) : [node.matchField || (isRoot && _editingProfile?.scanConfig?.matchField) || 'Name'];
            return `<button class="ds-btn ds-btn-xs ds-btn-config ds-tree-match-chip" data-records-btn="${esc(pathKey)}" title="How ${esc(objName)} records are recognised as the same record in both orgs. Click to change the matching field, or match on several fields.">🔗 Matched by <b>${esc(mf.join(' + '))}</b></button>`;
          })()}
          <button class="ds-btn ds-btn-xs ds-btn-config" data-records-btn="${esc(pathKey)}" title="Pick specific records to copy">
            🎯 Records${node.recordIds?.length ? ` <span class="ds-config-badge">${node.recordIds.length}</span>` : ''}
          </button>
          <button class="ds-btn ds-btn-xs ds-btn-config" data-map-btn="${esc(pathKey)}" title="Choose which fields to copy and how to map names between source and target">
            🔀 Fields &amp; mapping${Object.keys(node.fieldMappings || {}).length ? ` <span class="ds-config-badge ds-badge-map">${Object.keys(node.fieldMappings).length}</span>` : ''}
          </button>
          ${(() => {
            // "N masked" chip — rendered from the POLICY (profile.piiPolicy),
            // not from any modal state, so it survives modal cancel and
            // profile reload. Wording rule: masked/pseudonymized, never a
            // stronger claim (deterministic hashing is reversible by a
            // salt-holder with a guess list).
            const nMask = bldPiiCountForObject(_editingProfile?.piiPolicy, objName);
            // a button since 2026-10-27 (user: "when you masked fields you can't cancel it. also i dont understand how
            // the masking does"): it lists the masked fields, says what masking does, and unmasks one or all
            return nMask && sftkShips('pii') ? `<button class="ds-config-badge ds-badge-masked" data-pii-chip="${esc(objName)}" title="${nMask} ${esc(objName)} ${nMask === 1 ? 'field is' : 'fields are'} blended, on every record of this object the deployment writes — it counts fields, not records. Click to see which, what that means, and to write the real values again">${dsIcon('lock')}${nMask} ${nMask === 1 ? 'field' : 'fields'} blended</button>` : '';
          })()}
          ${!isRoot && cfOn ? `<button class="ds-btn ds-btn-xs ds-btn-config ds-btn-config--active" data-order-btn="${esc(pathKey)}" title="${esc(cfTitle)}">
            ⤴ Created before parent — click for the normal order
          </button>` : ''}
          <button class="ds-btn ds-btn-xs ds-btn-config ${node.includeFiles ? 'ds-btn-config--active' : ''}" data-files-btn="${esc(pathKey)}"
            title="${node.includeFiles
    ? 'Files ON: after these records land, their attached Files (latest version each) are copied and linked to the new records. Idempotent — a re-run skips files the target record already holds (same checksum). Files over ~35MB are skipped with a note; with a PII policy active, files are skipped entirely (bodies can’t be masked). Click to turn off.'
    : 'Also copy each record’s attached Files (Salesforce Files / ContentVersion, latest version each) and link them to the new records in the target. Click to turn on.'}">
            📎 Files${node.includeFiles ? ' ✓' : ''}
          </button>
        </div>${warnHtml}${renderLookupSection(node, pathKey)}`;
        })() : ''}
        ${childrenHtml}
        ${addChildSection}
      </div>
    </div>`;
}

// ── SOQL Preview ──────────────────────────────────────────────
// Mirrors what the run engine (executeProfileTransfer) actually sends to the
// SOURCE org: ONE query per tree node — the root filtered by your picks /
// WHERE, each child filtered by its parent-link field against the parent
// records fetched above it (the engine chunks those Ids 200 per query).
//
// This pane used to render a single nested relationship query whose WHERE
// clauses were walls of raw record Ids — right under the Lookup-resolution
// match-field pickers, it read exactly like "records are matched across orgs
// by Id". They never are: those Ids identify the picked records in the
// SOURCE org only; cross-org lookups resolve via the match fields, and
// upsert matches on the External ID field. The pane now says so.
function buildRunSOQL(node, parentObj, parentField) {
  if (!node) return '';
  const objName = node.objectType || node.childSObject || '?';

  // SELECT — the engine copies every createable field from the source
  // describe (honouring your Fields & mapping choices), not a typed list.
  const mapped = Object.keys(node.fieldMappings || {}).length;
  const selectTok = `<span class="ds-soql-note">⟨all copyable fields${mapped ? ` · ${mapped} mapped` : ''}⟩</span>`;

  // WHERE — picked records beat the free-form filter (engine rule), and a
  // child is ALWAYS additionally scoped to its parent's records. No raw Id
  // walls: they carry no information a count doesn't, and they mislead.
  const parts = [];
  if (node.recordIds?.length) {
    parts.push(`<span class="ds-soql-fld">Id</span> <span class="ds-soql-kw">IN</span> <span class="ds-soql-note">⟨the ${node.recordIds.length} record(s) you picked⟩</span>`);
  } else if ((node.where || '').trim()) {
    parts.push(`<span class="ds-soql-val">${esc(node.where.trim())}</span>`);
  }
  if (parentField && parentObj) {
    parts.push(`<span class="ds-soql-fld">${esc(parentField)}</span> <span class="ds-soql-kw">IN</span> <span class="ds-soql-note">⟨the ${esc(parentObj)} Ids fetched above — 200 per query⟩</span>`);
  }
  const whereHtml = parts.length
    ? `\n<span class="ds-soql-kw">WHERE</span> ${parts.join(' <span class="ds-soql-kw">AND</span> ')}`
    : '';

  // A child with no parent-link field runs unscoped — mirror the engine
  // instead of inventing a scope it won't apply.
  const label = parentField && parentObj
    ? `${esc(objName)} — separate query, scoped to the ${esc(parentObj)} records above`
    : `${esc(objName)} — fetched from the source org`;

  const block = `<div class="ds-soql-sep">${label}</div><pre class="ds-soql-code"><span class="ds-soql-kw">SELECT</span> ${selectTok}\n<span class="ds-soql-kw">FROM</span> <span class="ds-soql-obj">${esc(objName)}</span>${whereHtml}</pre>`;

  const childBlocks = (node.children || [])
    .filter(c => c.childSObject || c.objectType)
    .map(c => buildRunSOQL(c, c.field ? objName : null, c.field || null))
    .join('');
  return block + childBlocks;
}

function refreshSOQLPreview() {
  const pane = eid('dsSOQLPane');
  if (!pane || !_editingProfile?.tree) return;
  pane.innerHTML = `
    <div class="ds-soql-pane-header">
      <span class="ds-soql-pane-title">📋 SOQL Preview</span>
      <span class="ds-soql-pane-note">How records are read from the source org</span>
    </div>
    <div class="ds-soql-pane-body">
      ${buildRunSOQL(_editingProfile.tree, null, null)}
    </div>
    <div class="ds-soql-foot">Picked records are fetched by their <strong>source-org Ids</strong> — Ids are never used to match or write across orgs. Cross-org lookups resolve via your <strong>Lookup resolution</strong> match fields; Upsert matches on your <strong>External ID</strong> field.</div>`;
}

// ── Wire all tree events ──────────────────────────────────────
function wireTreeEvents() {
  const area = eid('dsTreeArea');
  if (!area) return;

  // Toggle expand/collapse
  area.querySelectorAll('.ds-tree-toggle').forEach(btn => {
    btn.addEventListener('click', () => {
      const node = getNodeByPath(_editingProfile.tree, btn.dataset.path);
      if (node) { node._meta.expanded = !node._meta.expanded; refreshTree(); }
    });
  });

  // Collapsed-state chips (🎯 N · ⤴) — click expands so the config row the
  // chip stands in for is one click away.
  area.querySelectorAll('[data-expand-chip]').forEach(btn => {
    btn.addEventListener('click', () => {
      const node = getNodeByPath(_editingProfile.tree, btn.dataset.expandChip);
      if (node) { node._meta.expanded = true; refreshTree(); }
    });
  });

  // WHERE input change (live, debounced)
  area.querySelectorAll('.ds-tree-where-input').forEach(input => {
    input.addEventListener('change', () => {
      const node = getNodeByPath(_editingProfile.tree, input.dataset.where);
      if (node) { node.where = input.value.trim() || null; }
    });
  });

  // Preview count
  area.querySelectorAll('[data-preview]').forEach(btn => {
    btn.addEventListener('click', () => previewNode(btn.dataset.preview));
  });

  // Remove child
  area.querySelectorAll('[data-remove]').forEach(btn => {
    btn.addEventListener('click', () => removeNode(btn.dataset.remove));
  });

  // Add child relationship
  area.querySelectorAll('[data-add-child]').forEach(btn => {
    btn.addEventListener('click', () => addChild(
      btn.dataset.addChild,
      btn.dataset.relName,
      btn.dataset.relObj,
      btn.dataset.relField
    ));
  });

  // Field picker removed — was redundant with the Field Mapping modal
  // (which already lets users include/exclude fields via the ✕ button).
  // Also `node.fields` was never read by the executor — the field set is
  // determined entirely by the source describe at runtime — so this picker
  // had no behavioural effect; it was UI noise. Legacy `node.fields` data
  // still loads from storage but isn't surfaced.

  // Record picker
  area.querySelectorAll('[data-records-btn]').forEach(btn => {
    btn.addEventListener('click', () => openRecordPickerModal(btn.dataset.recordsBtn));
  });

  // Field mapping. The modal (studio-builder-modals.js) owns mapping state;
  // the PII mask treatment is PROFILE state (piiPolicy), layered onto the
  // modal's rows from here once the modal's async open settles — see
  // bldPiiDecorateMappingModal for how it survives the modal's re-renders.
  area.querySelectorAll('[data-map-btn]').forEach(btn => {
    btn.addEventListener('click', () =>
      openFieldMappingModal(btn.dataset.mapBtn)
        .then(() => { if (sftkShips('pii')) bldPiiDecorateMappingModal(btn.dataset.mapBtn); }));
  });

  // The ⤴ chip of a node that still carries child-first (older versions,
  // imported files): one click returns it to the normal order. Nothing sets it.
  area.querySelectorAll('[data-order-btn]').forEach(btn => {
    btn.addEventListener('click', () => {
      const node = getNodeByPath(_editingProfile.tree, btn.dataset.orderBtn);
      if (!node) return;
      delete node.insertOrder;   // back to the normal order — the builder no longer sets child-first (2026-10-03)
      refreshTree();
    });
  });

  // 📎 Files toggle (W9) — per-node flag the engine's files pass reads.
  area.querySelectorAll('[data-pii-chip]').forEach(btn => btn.addEventListener('click', () => bldOpenPiiListModal(btn.dataset.piiChip)));
  area.querySelectorAll('[data-files-btn]').forEach(btn => {
    btn.addEventListener('click', () => {
      const node = getNodeByPath(_editingProfile.tree, btn.dataset.filesBtn);
      if (!node) return;
      if (node.includeFiles) delete node.includeFiles;
      else node.includeFiles = true;
      refreshTree();
    });
  });

  // ── Lookup Resolution ─────────────────────────────────────────
  // Strategy dropdown (skip / match)
  area.querySelectorAll('.ds-lkp-strategy-sel').forEach(sel => {
    sel.addEventListener('change', () => {
      const node = getNodeByPath(_editingProfile.tree, sel.dataset.lkpPath);
      if (!node) return;
      if (!node.lookupResolutions) node.lookupResolutions = {};
      const fn  = sel.dataset.lkpField;
      const ref = sel.dataset.lkpRefObj;
      const existing = node.lookupResolutions[fn] || {};
      node.lookupResolutions[fn] = {
        ...existing,
        strategy:    sel.value,
        matchObject: ref,
        matchField:  existing.matchField || 'Name'
      };
      // Start loading anchor fields when the user switches to 'match'
      if (sel.value === 'match') loadRefObjectFields(ref);
      refreshTree();
    });
  });

  // 🔍 compare parents (user 2026-08-10: "we dont offer it here… when
  // selecting the root") — the parents are VISIBLE right here the moment a
  // root is picked, so the alignment check lives here too. Scans the parent
  // object across the pair and reports in a MODAL (never navigates away —
  // the Builder holds unsaved in-memory edits); the modal's CTA opens the
  // full Transfer for a conscious jump.
  area.querySelectorAll('[data-lkp-parentcmp]').forEach(btn => {
    btn.addEventListener('click', () => bldCompareParent(btn.dataset.lkpParentcmp, btn));
  });
  sftkBldFillParentSync();
  sftkBldSuggestExtIds();

  // Match-field select (or text input fallback) — update without full re-render
  area.querySelectorAll('.ds-lkp-match-select').forEach(el => {
    el.addEventListener('change', () => {
      const node = getNodeByPath(_editingProfile.tree, el.dataset.lkpMatch);
      if (!node) return;
      if (!node.lookupResolutions) node.lookupResolutions = {};
      const fn  = el.dataset.lkpField;
      const ref = el.dataset.lkpRefObj;
      if (!node.lookupResolutions[fn]) {
        node.lookupResolutions[fn] = { strategy: 'match', matchObject: ref };
      }
      node.lookupResolutions[fn].matchField = el.value;
      // Don't refreshTree() — just store; avoids losing focus mid-selection
    });
    // Same for text inputs (fallback)
    el.addEventListener('blur', () => {
      const node = getNodeByPath(_editingProfile.tree, el.dataset.lkpMatch);
      if (!node || el.tagName !== 'INPUT') return;
      if (!node.lookupResolutions) node.lookupResolutions = {};
      const fn  = el.dataset.lkpField;
      const ref = el.dataset.lkpRefObj;
      if (!node.lookupResolutions[fn]) {
        node.lookupResolutions[fn] = { strategy: 'match', matchObject: ref };
      }
      node.lookupResolutions[fn].matchField = el.value.trim() || 'Name';
    });
  });

  // Kick off describe loads for any referenced objects not yet cached
  const neededRefObjs = new Set();
  area.querySelectorAll('[data-lkp-ref-obj]').forEach(el => {
    const obj = el.dataset.lkpRefObj;
    if (obj && !_refFieldCache[obj]) neededRefObjs.add(obj);
  });
  neededRefObjs.forEach(obj => loadRefObjectFields(obj));
}

// ── Path navigation in tree ───────────────────────────────────
// path = '' → root; '0' → first child; '0.1' → first child's second child
function getNodeByPath(root, pathStr) {
  if (!root) return null;
  if (!pathStr || pathStr === '') return root;
  const parts = pathStr.split('.').map(Number);
  let node = root;
  for (const i of parts) {
    if (!node.children || !node.children[i]) return null;
    node = node.children[i];
  }
  return node;
}

function getParentByPath(root, pathStr) {
  if (!pathStr) return null;            // the root itself has no parent
  const parts = pathStr.split('.');
  // A one-segment path ("0") is a FIRST-LEVEL child — its parent is the
  // root. The old `parts.length <= 1 → null` made removeNode silently
  // no-op for every direct child (the ✕ button "did nothing"); only
  // grandchildren could be removed.
  if (parts.length === 1) return root;
  return getNodeByPath(root, parts.slice(0, -1).join('.'));
}

function getChildIndex(pathStr) {
  return parseInt(pathStr.split('.').pop(), 10);
}

// ── Tree operations ───────────────────────────────────────────
function removeNode(pathStr) {
  const parent = getParentByPath(_editingProfile.tree, pathStr);
  const idx    = getChildIndex(pathStr);
  if (parent && Array.isArray(parent.children)) {
    parent.children.splice(idx, 1);
    // The scans of the child objects are kept by POSITION ("0", "1.0"). With a branch gone, the ones after it move
    // up, and a branch of the same object took the removed branch's scan: its records, under the other link field,
    // went to the wrong parent (2026-12-20). The child scans are dropped; the Deploy page asks for a new scan.
    if (_editingProfile.lastScan && _editingProfile.lastScan.children && Object.keys(_editingProfile.lastScan.children).length) {
      _editingProfile.lastScan = { ..._editingProfile.lastScan, children: {} };
    }
    refreshTree();
  }
}

function addChild(parentPath, relName, childSObject, field) {
  const parent = getNodeByPath(_editingProfile.tree, parentPath);
  if (!parent) return;
  const newChild = {
    relationshipName: relName,
    childSObject, field,
    where: null,
    children: [],
    _meta: { count: null, expanded: true, loading: false, relsLoaded: false, availableRels: [] }
  };
  if (!parent.children) parent.children = [];
  parent.children.push(newChild);
  refreshTree();
  // Load rels for the new child node
  const newPath = parentPath === '' ? `${parent.children.length - 1}` : `${parentPath}.${parent.children.length - 1}`;
  loadNodeRels(newChild, newPath.split('.').map(Number));
}

function refreshTree() {
  const area = eid('dsTreeArea');
  if (area && _editingProfile?.tree) {
    area.innerHTML = renderTreeNode(_editingProfile.tree, [], true);
    wireTreeEvents();
  }
  // The header's "N objects in the tree" chip is rendered once by
  // renderBuilder; every mutation (add child, remove node, set root) funnels
  // through here — repaint it here too, or bldTreeNodeCount's guarantee
  // ("the number in the header can never disagree with the tree under it")
  // is a lie between mutation and the next full re-render.
  const chip = document.querySelector('.ds-vh-count');
  if (chip && _editingProfile?.tree) {
    const n = bldTreeNodeCount(_editingProfile.tree);
    chip.textContent = `${n} object${n !== 1 ? 's' : ''} in the tree`;
  }
  refreshSOQLPreview();
}

// ── Load child relationships for a node ───────────────────────
async function loadNodeRels(node, _path) {
  const objType = node.objectType || node.childSObject;
  if (!objType || node._meta?.relsLoaded) return;
  if (node._meta) node._meta.loading = true;
  refreshTree();
  _bldEnsureObjSupport();   // not awaited: the badges arrive when the list does

  const desc = await describe(objType);
  if (!desc) {
    if (node._meta) { node._meta.loading = false; node._meta.relsLoaded = true; }
    refreshTree();
    return;
  }

  const SKIP = new Set([
    'ActivityHistories','OpenActivities','NoteAndAttachments','Attachments',
    'FeedSubscriptionsForEntity','RecordAssociatedGroups','ContentDocumentLinks',
    'ContentVersions','Histories','Shares','ProcessInstances','ProcessSteps',
    'Tags','UserRecordAccess','FlowRecordRelations','EmailMessageRelations',
    'ListEmailIndividualRecipients','TopicAssignments','Votes','EntitySubscriptions'
  ]);

  const rels = (desc.childRelationships || [])
    .filter(r => r.relationshipName && !r.deprecatedAndHidden && !SKIP.has(r.relationshipName))
    .map(r => ({ relationshipName: r.relationshipName, childSObject: r.childSObject, field: r.field }))
    .sort((a, b) => a.childSObject.localeCompare(b.childSObject));

  // Also cache available fields for the field picker (createable + Id/Name)
  const ALWAYS_INCLUDE = new Set(['Id', 'Name']);
  const fields = (desc.fields || [])
    .filter(f => f.createable || ALWAYS_INCLUDE.has(f.name))
    .map(f => ({
      name:       f.name,
      label:      f.label || f.name,
      type:       f.type,
      required:   !f.nillable && f.createable && f.defaultValue === null,
      custom:     f.name.endsWith('__c'),
      referenceTo: f.referenceTo || []
    }))
    .sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));

  if (node._meta) {
    node._meta.availableRels    = rels;
    node._meta.relsLoaded       = true;
    node._meta.loading          = false;
    node._meta.availableFields  = fields;
    node._meta.fieldsLoaded     = true;
  }
  refreshTree();
}

// ── Preview count ─────────────────────────────────────────────
async function previewNode(pathStr) {
  const node = getNodeByPath(_editingProfile.tree, pathStr);
  if (!node) return;
  const sess = _builderSession();
  if (!sess.orgUrl || !sess.sid) {
    showToast('Set a source org on this profile to preview record counts.', 'warning', 4000);
    return;
  }

  const objType = node.objectType || node.childSObject;
  node._meta.loading = true;
  refreshTree();

  const effectiveWhere = node.recordIds?.length
    ? `Id IN (${node.recordIds.map(id => `'${id}'`).join(',')})`
    : (node.where || '');
  const res = await sendBg({
    type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
    query: `SELECT COUNT() FROM ${objType}${effectiveWhere ? ' WHERE ' + effectiveWhere : ''}`
  });

  node._meta.loading = false;
  node._meta.count   = res.error ? null : (res.totalSize ?? 0);
  refreshTree();
}

// ── Preview All — counts every node in the tree simultaneously ─
// Uses SF_RELATIONSHIP_QUERY for the root + its direct children (1 round trip),
// then fires individual COUNT() queries for any deeper grandchild nodes.
async function previewAll() {
  const tree = _editingProfile?.tree;
  if (!tree) return;
  const sess = _builderSession();
  if (!sess.orgUrl || !sess.sid) {
    showToast('Set a source org on this profile to preview record counts.', 'warning', 4000);
    return;
  }

  const btn = eid('dsPreviewAllBtn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Counting…'; }

  try {
    // ── 1. Root + direct children via relationship query ────────
    const rootObj    = tree.objectType || tree.childSObject || '';
    const directRels = (tree.children || [])
      .map(c => ({ relationshipName: c.relationshipName, where: c.where || null }))
      .filter(r => r.relationshipName);

    if (directRels.length > 0) {
      // One call covers root count AND all direct-child counts
      const relRes = await sendBg({
        type:         'SF_RELATIONSHIP_QUERY',
        orgUrl:       sess.orgUrl,
        sid:          sess.sid,
        rootObject:   rootObj,
        rootWhere:    tree.where || null,
        childRels:    directRels,
        limit:        500
      });

      if (!relRes.error) {
        // Patch root count
        if (tree._meta) tree._meta.count = relRes.parentCount;

        // Patch each direct child's count from childCounts map
        for (const child of (tree.children || [])) {
          if (!child.relationshipName || !child._meta) continue;
          const c = relRes.childCounts?.[child.relationshipName];
          child._meta.count = c !== undefined ? c : null;
        }
      }
    } else {
      // No children — just count the root
      const rootRes = await sendBg({
        type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
        query: `SELECT COUNT() FROM ${rootObj}${tree.where ? ' WHERE ' + tree.where : ''}`
      });
      if (tree._meta) tree._meta.count = rootRes.error ? null : (rootRes.totalSize ?? 0);
    }

    // ── 2. Grandchildren and deeper — individual COUNT() in parallel ─
    const deepQueries = [];
    for (const child of (tree.children || [])) {
      for (const grand of (child.children || [])) {
        const objType = grand.objectType || grand.childSObject;
        if (!objType || !grand._meta) continue;
        deepQueries.push(
          sendBg({
            type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
            query: `SELECT COUNT() FROM ${objType}${grand.where ? ' WHERE ' + grand.where : ''}`
          }).then(res => {
            grand._meta.count = res.error ? null : (res.totalSize ?? 0);
          })
        );
      }
    }
    if (deepQueries.length) await Promise.all(deepQueries);

  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '👁 Preview All'; }
    refreshTree();
  }
}

// ════════════════════════════════════════════════════════════════
// FIELD PICKER MODAL — REMOVED 2026-05-16
// ════════════════════════════════════════════════════════════════
// The dedicated "Select Fields" picker was redundant with the Field Mapping
// modal (which already lets users include/exclude fields via the ✕ button)
// and — more critically — `node.fields` was never consulted by the executor
// in background.js. So the picker had no functional effect; it was UI noise.
//
// All field inclusion/exclusion now flows through the Field Mapping modal.
// Legacy `node.fields` data in saved profiles is loaded but no longer
// surfaced or honored at runtime.

// ════════════════════════════════════════════════════════════════
// E1 — DEPLOYMENT PROFILE EXPORT / IMPORT (team shareability)
// ════════════════════════════════════════════════════════════════
// Profiles are CONFIG (orgs, tree, mappings, owner rules — shareable) plus
// accumulated RUNTIME state (scan results, learned record pairs — machine-
// and session-scoped). Only config may travel: shipping runtime state would
// render another user's card chips and scan badges as if THEY had scanned.
// Pure helpers live at column 0 so test/ent-profile-io.test.mjs can
// materialize them via test/extract.mjs.

// The profile-level fields that never leave the machine. A function rather
// than a const so test extraction stays self-contained (extract.mjs only
// slices top-level functions).
function bldProfileRuntimeFields() {
  return [
    'lastScan',      // diff-scan buckets vs ONE target at ONE time on the exporter's machine — stale + record ids
    'matchMemory',   // learned {srcId→tgtId} pairs per target org — machine-learned state, not config
    'piiPlain',      // record ids marked as not blended, per target org — this machine's marks on its own orgs' records
    'ringScans',     // per-target ring scan summaries — the exporter's scan status, not the importer's
    'schedule',      // legacy schedule — its alarms live in the exporter's browser only; the chip would lie here
    'ephemeral',     // internal flag for unsaved org-compare/ring clones — never meaningful in a file
    'targetOrgs',    // retired (campaign 4 phase 2): deployments no longer pin or follow a set of targets
    'sourcePinned',  // retired with the crown — the source is just the org picked last
    '_srcCrownMoved',// retired with the crown
    '_ringOf',       // internal ring-clone provenance — never meaningful in a file
    'importedFrom',  // provenance of a PREVIOUS import on the exporter's machine — each import mints its own
    'piiSalt'        // MACHINE-LOCAL pseudonymization salt (sftk-pii.js contract): export strips it, import
                     // mints a fresh one — masked values differ per machine BY DESIGN. piiPolicy itself is
                     // config and travels.
  ];
}

// Deep-clone a profile and drop everything runtime/machine-local: the fields
// above plus per-node `_meta` (session describe/UI cache the builder attaches
// at edit time). Org URLs, the tree, field mappings (incl. per-target
// fieldMappingOverrides), owner mapping, matching config and picked recordIds
// are CONFIG and stay — they mean the same thing on a teammate's machine
// pointed at the same orgs. Pure.
function bldProfileStrip(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const clean = JSON.parse(JSON.stringify(profile));
  for (const f of bldProfileRuntimeFields()) delete clean[f];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    delete node._meta;
    // W2 — per-record lookup overrides hold org-local TARGET record ids
    // keyed by org identity: meaningless (and misleading) on a teammate's
    // machine. Config they should rebuild against their own orgs.
    delete node.lookupOverrides;
    delete node.valueOverrides;   // ✏ typed values: keyed by org-local source ids, same reason
    (Array.isArray(node.children) ? node.children : []).forEach(walk);
  })(clean.tree);
  return clean;
}

// The downloadable payload. `schema` is the FILE format version — bump it on
// any incompatible shape change so older Toolkits can refuse newer files by
// name instead of half-importing them. `exportedBy` records the extension
// version that wrote the file (chrome.runtime.getManifest().version) so a
// refusal can name both sides. Pure.
function bldProfileExportPayload(profile, version) {
  return {
    format: 'sftk-profile',
    schema: 1,
    exportedBy: String(version || 'unknown'),
    exportedAt: new Date().toISOString(),
    profile: bldProfileStrip(profile)
  };
}

// Parse + validate an imported profile file. Returns { profile, stripped }
// on success or { error } with a SPECIFIC reason — never a half-import.
//   • unknown NEWER schema → refusal naming the file's schema AND ours
//   • the file's id is NEVER reused: ids key history, match memory and
//     schedule lookups, and re-importing your own export next to the
//     original must not collide (existingIds guards the regeneration)
//   • runtime fields present in a hand-edited file are stripped again and
//     REPORTED in `stripped` so the UI can say so instead of silently eating
//   • old files may carry targetOrgs / sourcePinned (the retired ring fields):
//     they are stripped and reported like any runtime field, never applied
//   • provenance (importedFrom) is minted fresh — shown on the card
// Pure (needs bldProfileRuntimeFields + bldProfileStrip in scope).
function bldProfileImportParse(text, existingIds, fileName) {
  let payload;
  try {
    payload = JSON.parse(String(text));
  } catch (e) {
    return { error: `not valid JSON (${e && e.message ? e.message : 'parse error'}) — the file may be truncated or not a profile export` };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { error: 'not a profile export — expected a JSON object with format "sftk-profile"' };
  }
  if (payload.format !== 'sftk-profile') {
    return { error: `not a Toolkit profile export — the file says format ${payload.format === undefined ? '(none)' : JSON.stringify(payload.format)}, expected "sftk-profile"` };
  }
  if (!Number.isInteger(payload.schema) || payload.schema < 1) {
    return { error: 'the file has no valid schema number — it may be corrupted or hand-edited' };
  }
  if (payload.schema > 1) {
    const by = typeof payload.exportedBy === 'string' && payload.exportedBy ? ` (Toolkit v${payload.exportedBy})` : '';
    return { error: `this file is profile schema ${payload.schema}, written by a newer Toolkit${by}; this Toolkit reads schema 1 — update the extension and retry. Nothing was imported` };
  }
  const raw = payload.profile;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'the file contains no profile object — it may be truncated' };
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    return { error: 'the exported profile has no name — the file may be truncated or hand-edited' };
  }
  if (raw.tree !== null && raw.tree !== undefined && (typeof raw.tree !== 'object' || Array.isArray(raw.tree))) {
    return { error: 'the exported profile’s object tree is malformed — the file may be truncated or hand-edited' };
  }
  const stripped = bldProfileRuntimeFields().filter(f => raw[f] !== undefined && raw[f] !== null);
  const profile = bldProfileStrip(raw);
  const taken = new Set(Array.isArray(existingIds) ? existingIds : []);
  let id;
  do { id = `prof_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`; } while (taken.has(id));
  profile.id = id;
  const now = new Date().toISOString();
  profile.importedFrom = {
    fileName: (typeof fileName === 'string' && fileName.trim()) ? fileName.trim() : null,
    exportedBy: typeof payload.exportedBy === 'string' ? payload.exportedBy : null,
    exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : null,
    importedAt: now
  };
  if (!profile.createdAt) profile.createdAt = now;
  profile.updatedAt = now;
  return { profile, stripped };
}

// A list of exports in one file (a bundle): the parsed array when the text is a non-empty JSON
// array, else null (one export, or not JSON — bldProfileImportParse says which). Pure.
function bldProfileImportBundle(text) {
  let v;
  try { v = JSON.parse(String(text)); } catch (_) { return null; }
  return Array.isArray(v) && v.length ? v : null;
}

// ── E1 UI: per-card ⬇ Export + ⬆ Import (called from the profiles list) ──
window.exportProfile = function (profileId) {
  const p = _profiles.find(x => x.id === profileId);
  if (!p) return;
  let version = '';
  try { version = chrome?.runtime?.getManifest?.()?.version || ''; } catch (_) { /* non-extension context */ }
  const payload = bldProfileExportPayload(p, version);
  const slug = String(p.name || 'profile').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'profile';
  const fname = `sftk-profile-${slug}-${sftkLocalDay()}.json`;
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fname;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  const nMaskRules = p.piiPolicy && typeof p.piiPolicy === 'object' ? Object.keys(p.piiPolicy).length : 0;
  showToast(`Exported “${p.name}” — config only (orgs, tree, mappings, owner rules). Scan state and learned matches are machine-local and stay here.${nMaskRules ? ` ${nMaskRules} PII mask rule(s) travelled; the pseudonymization salt did NOT — it never leaves this machine.` : ''}`, 'success', nMaskRules ? 7000 : 5500);
};

// After an import the page shows its first card: the one(s) just imported.
function _bldImportedToTop() { const m = document.getElementById('dsMain'); if (m) m.scrollTop = 0; }
window.importProfileFromFile = function () {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.json,application/json';
  inp.style.display = 'none';
  inp.addEventListener('cancel', () => inp.remove());
  inp.addEventListener('change', async () => {
    const file = inp.files && inp.files[0];
    inp.remove();
    if (!file) return;
    let text;
    try { text = await file.text(); }
    catch (e) { showToast(`Couldn't read ${file.name}: ${e?.message || e}`, 'error', 6000); return; }
    // A file may hold ONE export or a LIST of them (a bundle, like the repository's fixture
    // profiles.json; user 2026-10-23: "Import failed: not a profile export" on that file). A list
    // is imported item by item: every good one lands, every refused one is named — nothing silent.
    const bundle = bldProfileImportBundle(text);
    if (bundle) {
      const got = [], bad = [];
      const ids = _profiles.map(p => p.id);
      bundle.forEach((item, i) => {
        const r = bldProfileImportParse(JSON.stringify(item), ids, file.name);
        if (r.error) bad.push(`item ${i + 1}: ${r.error}`);
        else { ids.push(r.profile.id); got.push(r.profile); }
      });
      if (!got.length) { showToast(`Import failed: none of the ${bundle.length} items in ${file.name} is a profile export — ${bad[0]}.`, 'error', 9000); return; }
      for (const prof of got) {
        if (!sftkShips('pii')) delete prof.piiPolicy;   // PII masking is not in this build (cut 2026-10-31) — the policy does not travel in
        if (prof.piiPolicy && typeof prof.piiPolicy === 'object' && Object.keys(prof.piiPolicy).length) bldPiiEnsureSalt(prof);
      }
      // an imported deployment stands first on the page, a bundle in the order of its file (owner 2026-12-06, on one
      // that landed under every older card: "when something is imported it should apear on top of the page.")
      _profiles.unshift(...got);
      await storageSaveProfiles();
      if (_currentView === 'profiles') { renderProfiles(); _bldImportedToTop(); }
      showModal(`
        <div class="ds-modal-header">⬆ Imported ${got.length} deployment${got.length === 1 ? '' : 's'} from ${esc(file.name)}</div>
        <div class="ds-modal-body" style="font-size:12.5px">
          <ul style="margin:0 0 8px 18px;padding:0">${got.map(p => `<li><strong>${esc(p.name)}</strong> — ${esc(p.sourceOrg ? orgLabel(p.sourceOrg) : '— not set —')} → ${esc(p.targetOrg ? orgLabel(p.targetOrg) : 'no default target')}</li>`).join('')}</ul>
          ${bad.length ? `<div style="color:var(--danger);margin-bottom:8px">Not imported: ${esc(bad.join(' · '))}.</div>` : ''}
          <div style="color:var(--subtext)">These were written against the exporter's orgs — nothing has been validated against <em>your</em> targets yet. Open each deployment to read both orgs.</div>
        </div>
        <div class="ds-modal-footer"><button class="ds-btn ds-btn-primary" data-dsaction="closeModal">OK</button></div>`);
      return;
    }
    const res = bldProfileImportParse(text, _profiles.map(p => p.id), file.name);
    if (res.error) { showToast(`Import failed: ${res.error}.`, 'error', 9000); return; }
    const prof = res.profile;
    // piiPolicy travels; the salt NEVER does (machine-local by the sftk-pii
    // contract — the parse strip list already dropped any smuggled one).
    // Mint this machine's salt BEFORE saving so the first masked run can't
    // race an absent salt.
    if (!sftkShips('pii')) delete prof.piiPolicy;   // PII masking is not in this build (cut 2026-10-31)
    const nMaskRules = prof.piiPolicy && typeof prof.piiPolicy === 'object' ? Object.keys(prof.piiPolicy).length : 0;
    if (nMaskRules) bldPiiEnsureSalt(prof);
    _profiles.unshift(prof);   // first on the page (2026-12-06)
    await storageSaveProfiles();
    if (_currentView === 'profiles') { renderProfiles(); _bldImportedToTop(); }
    // The file was written against the EXPORTER's orgs . Say plainly
    // that nothing has been validated against this machine's targets, and
    // offer the existing schema-gap check right here — an import is exactly
    // the "which org will this break in?" moment.
    const tgtDesc = prof.targetOrg ? `default target ${orgLabel(prof.targetOrg)}` : 'no default target';
    showModal(`
      <div class="ds-modal-header">⬆ Imported “${esc(prof.name)}”</div>
      <div class="ds-modal-body" style="font-size:12.5px">
        <div style="margin-bottom:8px">Source: <strong>${esc(prof.sourceOrg ? orgLabel(prof.sourceOrg) : '— not set —')}</strong> · ${esc(tgtDesc)}.</div>
        ${nMaskRules ? `<div style="color:var(--subtext);margin-bottom:8px">${dsIcon('lock')} ${nMaskRules} PII masking rule(s) travelled with the profile. The pseudonymization salt is machine-local and is never imported — a fresh one was generated here, so masked values on this machine will differ from the exporter's.</div>` : ''}
        ${res.stripped.length ? `<div style="color:var(--subtext);margin-bottom:8px">Machine-local state in the file was not imported (it belongs to the exporter's machine): ${esc(res.stripped.join(', '))}.</div>` : ''}
        <div style="color:var(--subtext)">This file was written against the exporter's orgs — nothing has been validated against <em>your</em> targets yet.${prof.tree ? ' Run the schema check to see which of your orgs it would break in.' : ' It has no object tree yet — open ✏ Edit to build one.'}</div>
      </div>
      <div class="ds-modal-footer">
        <button class="ds-btn" data-dsaction="closeModal">Later</button>
        ${prof.tree ? `<button class="ds-btn ds-btn-primary" id="dsImpCheckTargets" title="Verify every object and mapped field in the imported tree exists in each of YOUR targets">🧪 Check all targets</button>` : ''}
      </div>`);
    eid('dsImpCheckTargets')?.addEventListener('click', () => { sftkForgetOrgReads(); _bldCheckAllTargets(prof); });
  });
  document.body.appendChild(inp);
  inp.click();
};

// ════════════════════════════════════════════════════════════════
// PII MASKING v1 — builder UI for profile.piiPolicy
// ════════════════════════════════════════════════════════════════
// The policy ({ "<ObjectApi>.<FieldApi>": { strategy, value? } }, SOURCE API
// names) and salt live on the PROFILE; the engine (sftk-pii.js and its
// background.js copies) is the one masking implementation. This section only
// edits the policy and keeps three surfaces honest about it: the Fields &
// mapping modal (🎭 per-field treatment + 🔒 lock), the tree config row
// ("N masked" chip) and the Suggest-PII modal. WORDING CONTRACT everywhere:
// masked / pseudonymized — deterministic hashing is reversible by anyone
// holding the salt and a guess list, so no copy may claim more.
// Pure helpers sit at column 0 for test/pii-ui.test.mjs (test/extract.mjs).

// The rule covering one field, or null. Object/field parts compare
// case-INSENSITIVELY — the engine (sftkPiiRulesForObject) folds case, so a
// hand-edited or imported policy key cased differently would otherwise mask
// at write time while the UI shows the field as unmasked (review finding).
function bldPiiRuleFor(policy, objectApi, fieldApi) {
  if (!policy || typeof policy !== 'object' || !objectApi || !fieldApi) return null;
  const want = (objectApi + '.' + fieldApi).toLowerCase();
  for (const [k, r] of Object.entries(policy)) {
    if (r && typeof r === 'object' && k.toLowerCase() === want) return r;
  }
  return null;
}

// How many policy entries cover this object — the tree chip's number.
// Case-insensitive prefix; the dot boundary keeps "Contact." from swallowing
// ContactPointEmail keys, and empty/null rule entries don't count.
function bldPiiCountForObject(policy, objectApi) {
  if (!policy || typeof policy !== 'object' || !objectApi) return 0;
  const prefix = (objectApi + '.').toLowerCase();
  return Object.keys(policy).filter(k => policy[k] && k.toLowerCase().startsWith(prefix)).length;
}

// Toggle the hash rule for one field → 'added' | 'removed'. Creates
// profile.piiPolicy on first add and deletes it again when the last rule
// goes, so a profile that never masked exports without an empty stub.
// Removal matches case-insensitively (same folding as the engine) so a
// differently-cased imported key can't survive an untick AND get duplicated
// by the next tick. Salt lifecycle is the CALLER's job (bldPiiEnsureSalt on
// 'added') — kept out so this stays crypto-free and extractable.
function bldPiiToggleHashRule(profile, objectApi, fieldApi) {
  const key = objectApi + '.' + fieldApi;
  const policy = (profile.piiPolicy && typeof profile.piiPolicy === 'object') ? profile.piiPolicy : null;
  const existing = policy
    ? Object.keys(policy).filter(k => policy[k] && k.toLowerCase() === key.toLowerCase())
    : [];
  if (existing.length) {
    for (const k of existing) delete policy[k];
    if (!Object.keys(policy).length) delete profile.piiPolicy;
    return 'removed';
  }
  (profile.piiPolicy = policy || {})[key] = { strategy: 'hash' };
  return 'added';
}

// Bulk-apply hash rules for "<Object>.<Field>" keys (the Suggest modal's
// Apply). Existing rules are never overwritten — a hand-tuned 'fixed' or
// 'null' rule must survive a re-run of Suggest. Returns the number of NEW
// rules only, because the disclosure toast counts what this click changed.
function bldPiiApplyHashRules(profile, keys) {
  if (!profile || typeof profile !== 'object' || !Array.isArray(keys)) return 0;
  let added = 0;
  for (const key of keys) {
    if (typeof key !== 'string' || key.indexOf('.') < 1) continue;
    const policy = (profile.piiPolicy && typeof profile.piiPolicy === 'object')
      ? profile.piiPolicy : (profile.piiPolicy = {});
    if (policy[key]) continue;
    policy[key] = { strategy: 'hash' };
    added++;
  }
  return added;
}

// profile.piiSalt — MACHINE-LOCAL by contract (export strips it, import
// regenerates): 16 crypto.getRandomValues bytes as 32 hex chars, minted
// lazily when the first rule lands. An existing salt is NEVER rotated here:
// rotation changes every masked value and breaks re-seed idempotence.
function bldPiiEnsureSalt(profile) {
  if (!profile || typeof profile !== 'object') return null;
  if (typeof profile.piiSalt === 'string' && profile.piiSalt.length) return profile.piiSalt;
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  profile.piiSalt = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return profile.piiSalt;
}

// What the 🎭 control may honestly claim for one describe type.
// Maskable types (sftkPiiMaskable's set) hash to a same-shaped string; every
// other type under a hash rule is NULLED by the engine (counted, never raw) —
// so the control disables there and says that consequence out loud instead of
// implying a pretty masked value. An EXISTING rule stays clickable regardless
// of type: the user must always be able to remove it.
function bldPiiMaskTitle(fieldType, active) {
  const maskable = sftkPiiMaskable({ type: fieldType });
  if (active) {
    return { enabled: true, title: maskable
      ? 'Blended at write time: a blended value is written in place of the real one — the same source value always gives the same blended value, so joins and match keys survive. Click to stop blending this field.'
      : `Blended at write time: a ${fieldType || 'value of this type'} has no blended form, so the field is written empty (the run summary counts it). Click to stop blending this field.` };
  }
  if (!maskable) {
    return { enabled: false, title: `A ${fieldType || 'value of this type'} has no blended form — blending this field would write it empty at deploy time (counted, never the real value). Use ✕ to leave the field out of the transfer instead.` };
  }
  return { enabled: true, title: 'Blend this field at write time — a blended value is written in place of the real one, which never reaches the target. Click to blend it.' };
}

// ── 🎭 in the Fields & mapping modal ──────────────────────────────
// The modal (studio-builder-modals.js) re-renders its row list from local
// state on every filter/org/skip/auto-map interaction, and replaces the whole
// modal box on Clear. The mask treatment is PROFILE state, not mapping state,
// so it is layered on from here with the two mechanisms that survive both:
// a delegated click listener and a childList observer on the persistent
// #dsModalBox element (showModal swaps its innerHTML, never the box itself).
let _bldPiiModalCtx = null;        // { node, objType } while a mapping modal is decorated
let _bldPiiModalObserver = null;   // lazy singleton — no-ops whenever #dsFmList is absent

function bldPiiDecorateMappingModal(pathStr) {
  const node = getNodeByPath(_editingProfile?.tree, pathStr);
  const objType = node ? (node.objectType || node.childSObject || '') : '';
  if (!node || !objType) return;
  _bldPiiModalCtx = { node, objType };
  const box = eid('dsModalBox');
  if (box && !_bldPiiModalObserver) {
    box.addEventListener('click', bldPiiMaskBtnClick);
    _bldPiiModalObserver = new MutationObserver(() => bldPiiDecorateRows());
    // childList only: bldPiiDecorateRows' own attribute/class syncs must not
    // re-trigger it; its node insertions do, and its second pass inserts
    // nothing, which terminates the loop.
    _bldPiiModalObserver.observe(box, { childList: true, subtree: true });
  }
  bldPiiDecorateRows();
}

function bldPiiDecorateRows() {
  const ctx = _bldPiiModalCtx;
  const list = eid('dsFmList');
  if (!ctx || !list) return;   // some other modal is up — nothing to decorate
  const typeByField = {};
  for (const f of (ctx.node._meta?.availableFields || [])) typeByField[f.name] = f.type;
  list.querySelectorAll('.ds-fm-row').forEach(row => {
    const skipBtn = row.querySelector('.ds-fm-skip-btn');
    const field = skipBtn ? skipBtn.dataset.skip : '';
    if (!field) return;
    const active = !!bldPiiRuleFor(_editingProfile?.piiPolicy, ctx.objType, field);
    const wrap = row.querySelector('.ds-fm-tgt-wrap');
    let btn = row.querySelector('.ds-fm-mask-btn');
    if (!btn && wrap) {
      btn = document.createElement('button');
      btn.className = 'ds-fm-mask-btn';
      btn.dataset.mask = field;
      btn.textContent = '🎭';
      wrap.appendChild(btn);   // CSS order:99 pins it visually last in the cell
    }
    if (!btn) return;
    const t = bldPiiMaskTitle(typeByField[field], active);
    btn.disabled = !t.enabled;
    btn.title = t.title;
    btn.classList.toggle('ds-fm-mask-on', active);
    row.classList.toggle('ds-fm-row-masked', active);
    // 🔒 on the source cell — the policy must be visible without hovering the
    // control (the lock indicator the mapping modal owes the user).
    const meta = row.querySelector('.ds-fm-src-meta');
    const lockEl = meta ? meta.querySelector('.ds-fm-mask-lock') : null;
    if (active && meta && !lockEl) {
      const lock = document.createElement('span');
      lock.className = 'ds-fm-mask-lock';
      lock.title = `${ctx.objType}.${field} is masked at write time (pseudonymized or nulled — never the raw value)`;
      lock.innerHTML = dsIcon('lock');
      meta.appendChild(lock);
    } else if (!active && lockEl) {
      lockEl.remove();
    }
  });
}

function bldPiiMaskBtnClick(e) {
  const btn = e.target && e.target.closest ? e.target.closest('.ds-fm-mask-btn') : null;
  if (!btn || btn.disabled) return;
  const ctx = _bldPiiModalCtx;
  if (!ctx || !_editingProfile) return;
  const field = btn.dataset.mask;
  // v2: the chooser — every treatment the field's type can take, with three
  // real values and what they become; Apply mints the salt, Remove lifts the rule.
  // The chooser takes the one modal box, so the Fields & mapping window is set
  // aside whole and comes back when the chooser closes — its unapplied edits,
  // its per-target exceptions and its Apply button with it.
  bldOpenPiiFieldModal(ctx.objType, field, { returnToMapping: true });
}

// ── The Fields & mapping window, set aside while the 🎭 chooser is up ──
// showModal() replaces the content of the single #dsModalBox. The mapping
// window keeps state that reaches the node only on its Apply (the per-target
// exceptions of a node that had none), so replacing it would drop that work.
// The live nodes are lifted out instead — listeners and typed values stay on
// them — and put back, however the chooser is closed (Apply, Remove, Cancel,
// ✕, Escape).
let _bldPiiParked = null;          // { nodes, scroll } while the chooser is up
let _bldPiiParkObserver = null;    // lazy singleton on #dsModal's style

function bldPiiParkModal(box) {
  const list = box.querySelector('#dsFmList');
  const parked = { nodes: [], scroll: list ? list.scrollTop : 0 };
  while (box.firstChild) parked.nodes.push(box.removeChild(box.firstChild));
  return parked;
}

function bldPiiUnparkModal(box, parked) {
  while (box.firstChild) box.removeChild(box.firstChild);
  for (const n of parked.nodes) box.appendChild(n);
  const list = box.querySelector('#dsFmList');
  if (list) list.scrollTop = parked.scroll;
}

// What a closing of the modal means for the parked mapping window:
// 'wait' — nothing is parked, or the modal is still open; 'restore' — the
// chooser has just closed, bring the mapping window back; 'drop' — something
// else took the box meanwhile, so the parked copy is no longer what the user left.
function bldPiiParkedNext(hasParked, overlayHidden, chooserInBox) {
  if (!hasParked || !overlayHidden) return 'wait';
  return chooserInBox ? 'restore' : 'drop';
}

function bldPiiReturnToMapping() {
  const overlay = eid('dsModal'), box = eid('dsModalBox');
  if (!overlay || !box) return;
  const next = bldPiiParkedNext(!!_bldPiiParked, overlay.style.display === 'none', !!box.querySelector('#dsPiiFieldApply'));
  if (next === 'wait') return;
  const parked = _bldPiiParked;
  _bldPiiParked = null;
  if (next === 'drop') return;
  bldPiiUnparkModal(box, parked);
  overlay.style.display = 'flex';
  bldPiiDecorateRows();
}

// ── The masked fields of one object: what masking does, and a way out of it ──
// (user 2026-10-27: "when you masked fields you can't cancel it. also i dont understand how the masking does")
function bldPiiRulesForObjectList(policy, objectApi) {
  if (!policy || typeof policy !== 'object' || !objectApi) return [];
  const prefix = (objectApi + '.').toLowerCase();
  return Object.keys(policy).filter(k => policy[k] && k.toLowerCase().startsWith(prefix))
    .map(k => ({ key: k, field: k.slice(k.indexOf('.') + 1), strategy: (policy[k] && policy[k].strategy) || 'hash' }))
    .sort((a, b) => a.field.localeCompare(b.field));
}
// An example for EVERY masked field (owner 2026-11-15: "we need to show an example for every field marked for pii"):
// the newest record of the source that holds a value in the field — the real value struck through, what Deploy
// writes instead, and the record it comes from. Read-only; one small query per field. A field the source cannot
// filter on (long text) is read without the filter and the first value found is used.
// The columns a fabricated persona and its e-mail domain are hashed from (sftkPiiPersonaSeed, sftkPiiDomainSeed):
// the name parts, and the Account — or, on a Lead, the Company — the domain follows. Every read behind an example
// asks for the ones the object has, so the example is seeded like the run (QA 1.1, finding 48: without Company a
// Lead's example showed another domain than Deploy writes). PURE.
function bldPiiPersonaCols(has, field) {
  return ['FirstName', 'LastName', 'Name', 'AccountId', 'Company'].filter(n => n !== field && has(n));
}
function bldPiiExampleQuery(objectApi, field, desc, fieldNames) {
  const extra = bldPiiPersonaCols(n => (fieldNames || []).includes(n), field);
  const cols = [field, ...extra].join(', ');
  return desc && desc.filterable === false
    ? `SELECT ${cols} FROM ${objectApi} ORDER BY LastModifiedDate DESC LIMIT 50`
    : `SELECT ${cols} FROM ${objectApi} WHERE ${field} != null ORDER BY LastModifiedDate DESC LIMIT 3`;
}
// what the example cell says when there is no pair to show — never a blank, never a guess
function bldPiiExampleWhy(o) {
  if (o.noSession) return 'no example — the source org is not open in a Chrome tab';
  if (o.error) return `no example — the source could not be read: ${o.error}`;
  return 'no example — no record of the source holds a value in this field';
}
async function bldPiiFillListExamples(p, objectApi, rules) {
  if (!rules || !rules.length) return;
  const cellOf = key => document.querySelector(`#dsModalBox [data-pii-ex="${CSS.escape(key)}"]`);
  const say = (key, text) => { const c = cellOf(key); if (c) c.innerHTML = `<span class="ds-pii-prev-none">${esc(text)}</span>`; };
  const sess = _builderSession();
  if (!sess.orgUrl || !sess.sid) { rules.forEach(r => say(r.key, bldPiiExampleWhy({ noSession: true }))); return; }
  bldPiiEnsureSalt(p);
  let d = null;
  try { d = await describe(objectApi); } catch (_) { d = null; }
  const names = d && Array.isArray(d.fields) ? d.fields.map(f => f.name) : [];
  for (const r of rules) {
    if (!cellOf(r.key)) return;   // the window was closed or redrawn
    const desc = (d && Array.isArray(d.fields) ? d.fields.find(f => f.name === r.field) : null) || { name: r.field, type: 'string' };
    let q;
    try { q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true, query: bldPiiExampleQuery(objectApi, r.field, desc, names) }); }
    catch (e) { q = { error: String((e && e.message) || e) }; }
    if (!q || q.error) { say(r.key, bldPiiExampleWhy({ error: sftkFriendlyError(String((q && q.error) || 'no answer')).message })); continue; }
    const pairs = await bldPiiPreviewPairs(p, objectApi, r.field, desc, (p.piiPolicy || {})[r.key], q.records || [], 1);
    const c = cellOf(r.key);
    if (!c) return;
    if (pairs.length) c.innerHTML = `<span class="ds-pii-row-ex-lbl">Example</span> ${bldPiiPreviewHtml(pairs)}`; else say(r.key, bldPiiExampleWhy({}));
  }
}
function bldOpenPiiListModal(objectApi) {
  const p = _editingProfile;
  if (!p) return;
  const rules = bldPiiRulesForObjectList(p.piiPolicy, objectApi);
  const what = key => bldPiiRuleWords((p.piiPolicy || {})[key]);
  showModal(`<div class="ds-modal-header">${dsIcon('lock')} Blended fields of ${esc(objectApi)}<button class="ds-btn ds-btn-xs ds-dc-modal-close" data-dsaction="closeModal" title="Close">✕</button></div>
    <div class="ds-modal-body">
      <div class="ds-pii-how"><b>What a treatment does.</b> When ▶ Deploy writes a record, a treated field never gets the real value: it gets a <b>blended</b> value of the same kind (a name that is a name, a phone in the same shape, an e-mail made from the blended name on a domain that cannot receive mail), a <b>pseudonym</b> (a code made from the value) or it is <b>written empty</b>. Every blended value derives from a hash of the real value with a key kept on this PC — the same value always becomes the same blended value, so re-runs still match — and nothing in the target can be turned back without the key. The source org is never changed. After the write the run reads a sample back and says whether anything still looks like PII.</div>
      <div class="ds-pii-list" id="dsPiiList">${rules.length ? rules.map(r => `<div class="ds-pii-row" data-pii-row="${esc(r.key)}"><code>${esc(r.field)}</code><span class="ds-dep-muted">${esc(what(r.key))}</span><button class="ds-btn ds-btn-xs" data-pii-unmask="${esc(r.key)}" title="Stop blending this field: it is written with its real value again">✕ Write the real value</button><span class="ds-pii-row-ex" data-pii-ex="${esc(r.key)}"><span class="ds-pii-prev-none">reading an example…</span></span></div>`).join('') : '<div class="ds-dep-muted">No field of this object is blended. Pick fields below to blend them.</div>'}</div>
      <div class="ds-pii-foot">${rules.length ? `<button class="ds-btn ds-btn-sm" id="dsPiiUnmaskAll">${rules.length === 1 ? '✕ Stop blending this field — write its real value' : `✕ Stop blending all ${rules.length} — write the real values`}</button>` : ''}<span class="ds-dep-sp"></span><span class="ds-dep-muted">Pick fields: 🎭 in Fields &amp; mapping, or Suggest PII treatments. Changes count when you Save the deployment.</span></div>
    </div>`);
  bldPiiFillListExamples(p, objectApi, rules);   // one real value of each field and what it is written as
  const policy = () => (p.piiPolicy && typeof p.piiPolicy === 'object') ? p.piiPolicy : null;
  const drop = keys => { const pol = policy(); if (!pol) return; for (const k of keys) delete pol[k]; if (!Object.keys(pol).length) delete p.piiPolicy; };
  document.querySelectorAll('[data-pii-unmask]').forEach(x => x.addEventListener('click', () => {
    drop([x.dataset.piiUnmask]);
    showToast(`${objectApi}.${x.dataset.piiUnmask.slice(x.dataset.piiUnmask.indexOf('.') + 1)} will be written with its real value.`, 'warning', 4000);
    refreshTree(); bldOpenPiiListModal(objectApi);
  }));
  eid('dsPiiUnmaskAll')?.addEventListener('click', () => {
    drop(rules.map(r => r.key));
    showToast(rules.length === 1 ? `The one blended field of ${objectApi} is written with its real value from now on.` : `All ${rules.length} blended fields of ${objectApi} are written with their real values from now on.`, 'warning', 4500);
    refreshTree(); closeModal();
  });
}

// ── Suggest PII masks — candidates across the whole tree ─────────
// ═══════════════════════════════════════════════════════════════════════════
// PII v2 — FABRICATION in the builder (1.1, 2026-11-04)
// ═══════════════════════════════════════════════════════════════════════════
// v1 offered one treatment (a hash) and read nothing but field names. v2:
// Suggest reads 200 real rows of every object in the tree and proposes a
// treatment per field from what the VALUES look like, each row shows two
// real values and what they become, and the user changes the treatment per
// row. The 🎭 control in Fields & mapping opens the same chooser for one
// field. Wording everywhere: "fabricated" / "pseudonymized", never a stronger claim.

// The treatments a field of this type can take: [{ value, label, title }].
// 'hash' and 'null' are always there; patterns come from the shared list.
function bldPiiTreatmentOptions(fieldType) {
  const t = String(fieldType || 'string');
  const by = {
    email:    ['email-person', 'email'],
    phone:    ['phone-keep', 'il-mobile', 'il-phone'],
    string:   ['person-name', 'first-name', 'last-name', 'company', 'street', 'city', 'postal', 'postal-area', 'phone-keep', 'email-person', 'il-id', 'us-ssn', 'credit-card', 'card-last4', 'iban', 'digits', 'scrub'],
    textarea: ['scrub', 'street'],
    date:     ['date-shift'],
    datetime: ['date-shift'],
    picklist: ['picklist-pick'],   // 2026-12-01: Salutation and its like — another value of the field's own list
    url:      [],
  };
  const ids = by[t] || (sftkPiiMaskable({ type: t }) ? [] : []);
  const list = (typeof sftkPiiPatternListV2 === 'function') ? sftkPiiPatternListV2() : [];
  const out = [];
  for (const id of ids) {
    const p = list.find(x => x.id === id);
    if (p) out.push({ value: id, label: `🎭 ${p.label}`, caveat: p.caveat || '' });
  }
  if (sftkPiiMaskable({ type: t })) out.push({ value: 'hash', label: '# pseudonym — a code made from the value', caveat: 'A text becomes letters and digits, an e-mail a code at masked.invalid, a phone ten digits, a number a whole number above zero. Nobody can read the result: use it where the value must stay different for every record and need not look real.' });
  out.push({ value: 'null', label: '∅ write empty', caveat: 'A required field cannot be emptied — the run says so. Choose another treatment for a required field.' });
  // what the option does, its note, an example — the hover of the option, and the lines under the list
  const guide = bldPiiTreatmentGuide();
  for (const o of out) {
    const g = guide[o.value] || null;
    o.how = g ? g.how : '';
    o.example = bldPiiGuideExample(g);
    o.title = `${o.how ? o.how + ' ' : ''}${o.caveat ? o.caveat + ' ' : ''}Example: ${o.example || 'none for this treatment'}`;
  }
  return out;
}

// 2026-12-11 (owner 2026-11-29, on the treatment list: the screen has to explain each method) — WHAT EACH
// TREATMENT DOES: one sentence of how the value is made, and one example, source value → blended value. Each
// sentence was written from the engine (sftkPiiMaskValue, sftkPiiPatternFormatV2, sftkPiiFormat and, for what a
// run adds, sftkPiiMaskRows in background.js); each example is what the engine writes for that value with the
// key "example" — test/pii-blend-ui-1211.test.mjs runs it and fails when the engine and the screen disagree.
// `of` names the record or the field the example assumes, where the value alone does not decide it. PURE.
function bldPiiTreatmentGuide() {
  return {
    'email-person': { how: 'Built from the blended first and last name of the same record, on a .invalid domain named after a made-up company that follows the record\'s Account, so the address agrees with the name fields and cannot receive mail; two people with the same name on the same Account get the same address.',
      from: 'dana.levi@acme.com', to: 'oded.iyer@harvest.invalid', of: 'on the record of Dana Levi, whose name is blended to Oded Iyer' },
    'email': { how: 'A ten-character code computed from the address, at masked.invalid, a domain that cannot receive mail.',
      from: 'dana.levi@acme.com', to: '31pe5f0q9w@masked.invalid' },
    'phone-keep': { how: 'Every separator and the opening digits stay (up to the first three digits of a number written with +, the area code of a ten-digit US number, the 05X or area prefix of an Israeli number) and the other digits are computed from the number; a US number lands on 555-01xx, a range that is never issued.',
      from: '(415) 867-5309', to: '(415) 555-0125' },
    'il-mobile': { how: 'A new Israeli mobile number: one of the prefixes 050, 052, 053, 054, 055 or 058, a dash and seven digits, all computed from the value.',
      from: '052-8461930', to: '052-4979178' },
    'il-phone': { how: 'A new Israeli landline: an area code (02, 03, 04, 08 or 09), a dash and seven digits, all computed from the value.',
      from: '03-7241905', to: '04-6692813' },
    'person-name': { how: 'Another first and last name from built-in lists, chosen by the name parts of the record; in a run every different person gets a full name of their own, the same person always gets the same one, and a Hebrew name becomes a Hebrew name.',
      from: 'Dana Levi', to: 'Oded Iyer' },
    'first-name': { how: 'The first name of the new full name chosen for the record\'s person, so it agrees with a blended last name and e-mail of the same record; two people can get the same first name.',
      from: 'Dana', to: 'Oded', of: 'on the record of Dana Levi, whose name is blended to Oded Iyer' },
    'last-name': { how: 'The last name of the new full name chosen for the record\'s person, so it agrees with a blended first name and e-mail of the same record; two people can get the same last name.',
      from: 'Levi', to: 'Iyer', of: 'on the record of Dana Levi, whose name is blended to Oded Iyer' },
    'company': { how: 'A made-up company name, a word and an ending such as Ltd or Inc from built-in lists, chosen by the value; in a run every different company gets a name of its own.',
      from: 'Acme Corp', to: 'Prairie Inc' },
    'street': { how: 'A house number and a street name from a built-in list, chosen by the value; a Hebrew address becomes a Hebrew street.',
      from: '1 Market St', to: '33 Forest Ave' },
    'city': { how: 'Another city name from a built-in list (30 names, 10 in Hebrew), chosen by the value, so the same city always becomes the same one and two cities can become the same one.',
      from: 'Austin', to: 'Ashford' },
    'postal': { how: 'Every digit is replaced by a digit and every letter by a letter, computed from the value; spaces, dashes and the length stay.',
      from: '78767', to: '80048' },
    'postal-area': { how: 'The opening part that names the area stays (everything before the space or dash, else the first three characters) and the rest is replaced, a digit by a digit and a letter by a letter.',
      from: 'SW1A 1AA', to: 'SW1A 5EH' },
    'il-id': { how: 'Eight digits computed from the value and a ninth, the check digit, worked out from them, so the number passes the Israeli ID check.',
      from: '039128053', to: '450761556' },
    'us-ssn': { how: 'A number that opens with 900 to 999, an area that is never issued, with the other digits computed from the value.',
      from: '123-45-6789', to: '901-02-4533' },
    'credit-card': { how: 'A 16-digit number that opens with 4: fourteen digits computed from the value and a last digit that makes the card check (Luhn) pass.',
      from: '4539578763621486', to: '4884620527510273' },
    'card-last4': { how: 'The first digit (the brand) stays when it is 3 to 6 and is written as 4 otherwise, and the length and the last four digits stay; the digits between are computed from the value, and one of them is set so the card check (Luhn) passes.',
      from: '4539 5787 6362 1486', to: '4112 0399 5840 1486' },
    'iban': { how: 'The country and the length stay, the account part becomes digits computed from the value, and the two check digits are worked out again.',
      from: 'DE44500105175407324931', to: 'DE83768440664544525645' },
    'digits': { how: 'As many digits as the value holds, all computed from the value; letters and separators are not kept.',
      from: '4820193', to: '5022947' },
    'scrub': { how: 'The text is searched for e-mails, Israeli and US phone numbers, card numbers, IBANs, US SSNs and Israeli IDs; each one found is replaced by a blended value of its own kind, and every other word stays as written.',
      from: 'Call Dana on 052-8461930 or dana@acme.com', to: 'Call Dana on 052-4979178 or 68yad4afbc@masked.invalid' },
    'date-shift': { how: 'The date is moved by 1 to 180 days, earlier or later, by a number of days computed from the value, so the same date always moves the same way.',
      from: '1988-01-30', to: '1988-05-13' },
    'picklist-pick': { how: 'Another active value of the field\'s own list, chosen by the value; a title such as Mr. beside a blended first name follows the new name instead.',
      from: 'Gold', to: 'Silver', of: 'in a list of Gold, Silver and Bronze' },
    'hash': { how: 'A code computed from the value with the key kept on this PC (SHA-256): the same value always gives the same code, so records still match and join, and the code cannot be turned back into the value.',
      from: 'Austin', to: '5khg7k4qc9cm', of: 'in a text field of 12 characters; a longer field takes a longer code, up to 50' },
    'null': { how: 'Nothing is written: the field is empty in the target record.',
      from: 'Austin', to: '(empty)' },
  };
}
// "Austin → Ashford" · "Gold → Silver (in a list of Gold, Silver and Bronze)". PURE.
function bldPiiGuideExample(g) {
  return g ? `${g.from} → ${g.to}${g.of ? ` (${g.of})` : ''}` : '';
}

// 2026-12-11 (owner 2026-12-02: "do we recommend this by default?") — the note under a treatment that repeats by
// design when the field must be unique or is an external ID: what goes wrong, and which treatment to take instead
// (the ones this field's list really offers). '' when there is nothing to say. PURE.
function bldPiiUniqueWarning(desc, treatment, options) {
  const d = desc || {};
  if (!d.unique && !d.externalId) return '';
  const words = (typeof sftkPiiRepeatWords === 'function') ? sftkPiiRepeatWords(treatment) : '';
  if (!words) return '';
  const has = v => (options || []).some(o => o && o.value === v);
  const alt = [has('hash') ? '"pseudonym"' : '', has('digits') ? '"Digits (keep length)"' : ''].filter(Boolean);
  const todo = alt.length
    ? `Choose ${alt.join(' or ')} instead: ${alt.length > 1 ? 'each gives' : 'it gives'} every different value a value of its own.`
    : 'Choose "write empty" instead, or leave the field out of the deployment.';
  return d.unique
    ? `This field must be unique. With this treatment ${words}, so two records can get the same value and the target refuses the second one. ${todo}`
    : `This field is an external ID. With this treatment ${words}, so two records can get the same value and an upsert that matches on this field then stops on the repeat. ${todo}`;
}

// A rule from a treatment value, and back.
function bldPiiRuleFromTreatment(value) {
  if (value === 'hash') return { strategy: 'hash' };
  if (value === 'null') return { strategy: 'null' };
  return value ? { strategy: 'pattern', pattern: String(value) } : null;
}
function bldPiiTreatmentOfRule(rule) {
  if (!rule) return null;
  if (rule.strategy === 'pattern' && rule.pattern) return rule.pattern;
  return rule.strategy === 'null' ? 'null' : rule.strategy === 'fixed' ? 'fixed' : 'hash';
}
// What a rule does, in words (the lists, the chips, the toasts).
function bldPiiRuleWords(rule) {
  const t = bldPiiTreatmentOfRule(rule);
  if (!t) return 'written as is';
  if (t === 'hash') return 'written as a pseudonym — a code made from the value: the same value gives the same code on every run from this PC, and it cannot be turned back';
  if (t === 'null') return 'written empty';
  if (t === 'fixed') return `written as a fixed value${rule.value != null ? ` (${rule.value})` : ''}`;
  const p = (typeof sftkPiiPatternListV2 === 'function' ? sftkPiiPatternListV2() : []).find(x => x.id === t);
  return p ? `blended — ${p.label}` : `blended (${t})`;
}

// Set (or replace) one rule. Returns 'added' | 'changed' | 'same'. The salt
// is the caller's job (bldPiiEnsureSalt) — minted once, never rotated.
function bldPiiSetRule(profile, objectApi, fieldApi, rule) {
  if (!profile || !objectApi || !fieldApi || !rule || typeof rule !== 'object') return 'same';
  const key = `${objectApi}.${fieldApi}`;
  const policy = (profile.piiPolicy && typeof profile.piiPolicy === 'object') ? profile.piiPolicy : (profile.piiPolicy = {});
  const prevKey = Object.keys(policy).find(k => k.toLowerCase() === key.toLowerCase());
  const prev = prevKey ? policy[prevKey] : null;
  if (prev && JSON.stringify(prev) === JSON.stringify(rule)) return 'same';
  if (prevKey && prevKey !== key) delete policy[prevKey];
  policy[key] = { ...rule };
  return prev ? 'changed' : 'added';
}
// Apply several at once (the Suggest modal's ✓). entries: [{ key, rule }].
// Returns { added, changed }.
function bldPiiApplyRules(profile, entries) {
  const out = { added: 0, changed: 0 };
  if (!profile || !Array.isArray(entries)) return out;
  for (const e of entries) {
    if (!e || typeof e.key !== 'string' || e.key.indexOf('.') <= 0 || !e.rule) continue;
    const dot = e.key.indexOf('.');
    const r = bldPiiSetRule(profile, e.key.slice(0, dot), e.key.slice(dot + 1), e.rule);
    if (r === 'added') out.added++; else if (r === 'changed') out.changed++;
  }
  return out;
}

// Two real values and what they become — the row's preview. records are the
// sampled rows (persona from the same row), desc the field's describe.
async function bldPiiPreviewPairs(profile, objectApi, field, desc, rule, records, max) {
  const out = [];
  const salt = profile && profile.piiSalt;
  if (!salt || !rule) return out;
  for (const r of (records || [])) {
    const v = r ? r[field] : undefined;
    if (v == null || v === '') continue;
    let ctx = null;
    try {
      // seeded exactly as the run seeds it (background.js sftkPiiMaskRows): a record with no name parts takes the
      // constant 'value|' seed, never one made of the field's own value — else the fallback domain differs
      const seed = sftkPiiPersonaSeed(r, '');
      const hebrew = sftkPiiHasHebrew([r.FirstName, r.LastName, r.Name].filter(Boolean).join(' '));
      const persona = sftkPiiPersona(await sftkPiiHashHex(seed, salt), hebrew);
      const dseed = sftkPiiDomainSeed(r);
      const domain = dseed ? sftkPiiPersona(await sftkPiiHashHex(dseed, salt), false).domain : persona.domain;
      ctx = /^persona\|/.test(seed) ? { persona, domain } : { domain };
    } catch (_) { ctx = null; }
    let res;
    try { res = await sftkPiiMaskValue(v, desc, salt, rule, ctx); } catch (e) { res = { value: `(${e && e.message || e})`, action: 'error' }; }
    out.push({ from: String(v), to: res.value == null ? '∅ (empty)' : String(res.value), action: res.action, rec: (r && (r.Name || [r.FirstName, r.LastName].filter(Boolean).join(' ') || r.Id)) || '' });
    if (out.length >= (max || 2)) break;
  }
  return out;
}

function bldPiiPreviewHtml(pairs) {
  if (!pairs || !pairs.length) return '<span class="ds-pii-prev-none">no value to show</span>';
  const cut = s => { const t = String(s); return t.length > 60 ? t.slice(0, 57) + '…' : t; };
  // the record an example comes from is named (user 2026-11-07: "show which record the example comes from")
  return pairs.map(p => `<span class="ds-pii-prev-pair"><span class="ds-pii-prev-from" title="${esc(p.from)}">${esc(cut(p.from))}</span> → <b class="ds-pii-prev-to" title="${esc(p.to)}">${esc(cut(p.to))}</b>${p.rec ? ` <span class="ds-pii-prev-rec" title="The record this example comes from">· from the record ${esc(cut(p.rec))}</span>` : ''}</span>`).join('');
}

// What the chosen treatment does, under the list: how the value is made, an example, then its note.
function bldPiiOptionHelpHtml(o) {
  if (!o) return '';
  return `${o.how ? `<b>How it works.</b> ${esc(o.how)}` : ''}${o.example ? `<span class="ds-pii-guide-ex"><b>Example</b> ${esc(o.example)}</span>` : ''}${o.caveat ? `<span class="ds-pii-guide-note">${esc(o.caveat)}</span>` : ''}`;
}
// Every treatment of a list (each once, in the order given), folded: its name, how the value is made, an example.
function bldPiiGuideHtml(options) {
  const seen = new Set(), rows = [];
  for (const o of (options || [])) {
    if (!o || !o.how || seen.has(o.value)) continue;
    seen.add(o.value);
    rows.push(`<div class="ds-pii-guide-row"><b>${esc(o.label)}</b> ${esc(o.how)}${o.example ? `<span class="ds-pii-guide-ex"><b>Example</b> ${esc(o.example)}</span>` : ''}</div>`);
  }
  if (!rows.length) return '';
  return `<details class="ds-pii-sug-more ds-pii-guide"><summary>What each treatment does (${rows.length})</summary>${rows.join('')}<div class="ds-pii-sug-note-line">The examples are computed with a sample key. The key kept on this PC gives other values: the lines under each field show what this deployment writes.</div></details>`;
}

// The hover of an option, with the example taken from THIS field (owner 2026-11-27: "for every option, i want
// to see an example for the specific masked field"): what the option does, then the first value read from the
// field and what that option writes for it. PURE.
function bldPiiOptionTitle(title, pair) {
  const what = String(title || '').replace(/ (Example|On this field): [\s\S]*$/, '');
  if (!pair) return String(title || '');
  const cut = s => { const t = String(s); return t.length > 48 ? t.slice(0, 45) + '…' : t; };
  return `${what} On this field: ${cut(pair.from)} → ${cut(pair.to)}`;
}
// Every option of one treatment list gets its example from the field's own values; the closed list then carries
// the hover of the option it shows.
async function bldPiiFillOptionExamples(profile, objectApi, field, desc, sel, records) {
  if (!sel || !(records || []).length) return;
  for (const opt of [...sel.options]) {
    let pairs = [];
    try { pairs = await bldPiiPreviewPairs(profile, objectApi, field, desc, bldPiiRuleFromTreatment(opt.value), records, 1); } catch (_) { pairs = []; }
    if (!sel.isConnected) return;
    opt.title = bldPiiOptionTitle(opt.title, pairs[0]);
  }
  if (sel.classList.contains('ds-pii-sug-treat') && sel.selectedOptions[0]) sel.title = sel.selectedOptions[0].title;
}

// Fill every [data-pii-prev] cell of the open modal, in sequence (hashing is
// cheap, the DOM paints as they land).
async function bldPiiFillPreviews(profile, sections) {
  for (const sec of sections) {
    if (!sec || !sec.records) continue;
    for (const s of (sec.sugg || [])) {
      const cell = document.querySelector(`#dsModalBox [data-pii-prev="${CSS.escape(sec.obj + '.' + s.field)}"]`);
      const sel = document.querySelector(`#dsModalBox [data-pii-treat="${CSS.escape(sec.obj + '.' + s.field)}"]`);
      if (!cell || !sel) continue;
      const rule = bldPiiRuleFromTreatment(sel.value);
      cell.innerHTML = '<span class="ds-pii-prev-none">…</span>';
      const pairs = await bldPiiPreviewPairs(profile, sec.obj, s.field, sec.descByField[s.field], rule, sec.records, 2);
      cell.innerHTML = bldPiiPreviewHtml(pairs);
    }
  }
  // second pass, after every row shows its preview: the hover of each option
  for (const sec of sections) {
    if (!sec || !sec.records) continue;
    for (const s of (sec.sugg || [])) {
      const sel = document.querySelector(`#dsModalBox [data-pii-treat="${CSS.escape(sec.obj + '.' + s.field)}"]`);
      if (sel) await bldPiiFillOptionExamples(profile, sec.obj, s.field, sec.descByField[s.field], sel, sec.records);
    }
  }
}

// How many of an object's records the suggestion window reads (200 ids a call).
const BLD_PII_READ_MAX = 2000;
function bldPiiIdChunks(ids, size) {
  const out = [], n = Math.max(1, size | 0);
  for (let i = 0; i < (ids || []).length; i += n) out.push(ids.slice(i, i + n));
  return out;
}
// "40 records read" · "2,000 of 5,300 records read" — never a count that reads as all of them when it is not
function bldPiiReadWords(sampled, asked) {
  const f = n => Number(n || 0).toLocaleString('en-US');
  return asked > sampled ? `${f(sampled)} of ${f(asked)} records read` : `${f(sampled)} record${sampled === 1 ? '' : 's'} read`;
}
// opts.recordsByObj { obj: [source ids] } (the Deploy page, user 2026-11-07: "suggest the policy for ALL inserted
// records with a good example per field, show which record the example comes from"): the values are read from THOSE
// records (up to 200 per object), not the newest rows; opts.scope words the header ("the 32 records this deployment
// inserts", "this record").
async function bldOpenPiiSuggestModal(opts) {
  const o = opts || {};
  const p = _editingProfile;
  if (!p?.tree) return;
  const byObj = o.recordsByObj && typeof o.recordsByObj === 'object' ? o.recordsByObj : null;
  const objs = byObj ? Object.keys(byObj).filter(k => (byObj[k] || []).length) : [...collectTreeObjects(p.tree)];
  showModal(`<div class="ds-modal-header">🎭 Suggest PII treatments${o.scope ? ` — ${esc(o.scope)}` : ''}</div>
    <div class="ds-modal-body ds-modal-wait" style="text-align:center;padding:40px;color:var(--subtext)">
      ${window.sftkCatSm ? sftkCatSm(byObj ? `Reading ${objs.length} object(s) — fields, classification and the values of the records themselves…` : `Reading ${objs.length} object(s) — fields, classification and 200 real rows each…`) : 'Reading…'}
    </div>`);
  const sess = _builderSession();
  bldPiiEnsureSalt(p);   // previews hash with the profile's own salt
  const sections = [];
  let anyCompliance = false, anySamples = false;
  const SAMPLE_TYPES = new Set(['string', 'textarea', 'email', 'phone', 'url', 'date', 'datetime']);
  for (const obj of objs) {
    const d = await describe(obj);
    if (!d || !Array.isArray(d.fields)) { sections.push({ obj, error: 'describe unavailable — no suggestions for this object' }); continue; }
    const complianceByField = {};
    let records = null, samplesByField = null, asked = 0;
    if (sess.orgUrl && sess.sid) {
      const q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
        query: `SELECT QualifiedApiName, ComplianceGroup, SecurityClassification FROM FieldDefinition WHERE EntityDefinitionId = ${soqlStrLit(obj)}` });
      if (!q?.error && Array.isArray(q.records)) for (const r of q.records) if (r.QualifiedApiName && r.ComplianceGroup) complianceByField[r.QualifiedApiName] = r.ComplianceGroup;
      // v2 — the VALUES: 200 recent rows of every text-like field (the strongest signal there is)
      const sampleFields = d.fields.filter(f => f && f.name && SAMPLE_TYPES.has(f.type) && !f.calculated && f.name !== 'Id').map(f => f.name).slice(0, 60);
      const personaFields = ['Id', ...bldPiiPersonaCols(() => true, '')].filter(n => d.fields.some(f => f.name === n) && !sampleFields.includes(n));
      const wanted = byObj ? (byObj[obj] || []).filter(x => /^[A-Za-z0-9]{15,18}$/.test(String(x))) : null;
      const only = wanted ? wanted.slice(0, BLD_PII_READ_MAX) : null;
      asked = wanted ? wanted.length : 0;
      if (sampleFields.length && (!only || only.length)) {
        const cols = [...sampleFields, ...personaFields].join(', ');
        const got = [];
        let failed = false;
        for (const part of (only ? bldPiiIdChunks(only, 200) : [null])) {
          const q2 = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true,
            query: part ? `SELECT ${cols} FROM ${obj} WHERE Id IN (${part.map(x => soqlStrLit(x)).join(',')})`
              : `SELECT ${cols} FROM ${obj} ORDER BY LastModifiedDate DESC LIMIT 200` });
          if (q2?.error || !Array.isArray(q2?.records)) { failed = true; break; }
          got.push(...q2.records);
        }
        if (!failed || got.length) {
          records = got; samplesByField = {};
          for (const f of sampleFields) samplesByField[f] = records.map(r => r[f]);
          if (records.length) anySamples = true;
        }
      }
    }
    if (Object.keys(complianceByField).length) anyCompliance = true;
    const typeByField = {}, descByField = {};
    for (const f of d.fields) { typeByField[f.name] = f.type; descByField[f.name] = f; }
    // only fields a payload can send — a compound Name or Address is never written (its parts are)
    const writable = d.fields.filter(f => f && f.createable);
    sections.push({ obj, sugg: sftkPiiSuggest(obj, writable, complianceByField, samplesByField), typeByField, descByField, records, sampled: records ? records.length : 0, asked });
  }

  const secHtml = sections.map(sec => {
    if (sec.error) return `<div class="ds-pii-sug-obj"><div class="ds-pii-sug-obj-hd">${esc(sec.obj)}</div><div class="ds-pii-sug-empty">⚠ ${esc(sec.error)}</div></div>`;
    const head = `<div class="ds-pii-sug-obj-hd"><span class="ds-pii-sug-obj-name">${esc(sec.obj)}</span><span class="ds-pii-sug-count">${sec.sugg.length} field${sec.sugg.length === 1 ? '' : 's'}${sec.sampled ? ` · ${bldPiiReadWords(sec.sampled, sec.asked)}` : ' · no records read'}</span>${sec.sugg.length > 1 ? `<span class="ds-pii-sug-objpick"><button class="ds-linkbtn" data-pii-objall="${esc(sec.obj)}" title="Tick every field of ${esc(sec.obj)}">all</button> · <button class="ds-linkbtn" data-pii-objnone="${esc(sec.obj)}" title="Untick every field of ${esc(sec.obj)}">none</button></span>` : ''}</div>`;
    if (!sec.sugg.length) return `<div class="ds-pii-sug-obj">${head}<div class="ds-pii-sug-empty">no likely-PII fields found${sec.sampled ? ' in the field names or the values' : ''}</div></div>`;
    return `<div class="ds-pii-sug-obj">${head}
      ${sec.sugg.map(s => {
        const key = sec.obj + '.' + s.field;
        const existing = bldPiiRuleFor(p.piiPolicy, sec.obj, s.field);
        const ftype = sec.typeByField[s.field];
        const options = bldPiiTreatmentOptions(ftype);
        const proposed = existing ? bldPiiTreatmentOfRule(existing) : (s.treatment && s.treatment.strategy === 'pattern' ? s.treatment.pattern : 'hash');
        const current = options.some(o => o.value === proposed) ? proposed : (options[0] ? options[0].value : 'null');
        // one row = tick · the field and why it is here · what it is written as; the examples under it. The object
        // is the section's header, not repeated per row (user 2026-11-10: the window "צריך להשתפר מבחינת ui")
        return `<div class="ds-pii-sug-row${existing ? ' ds-pii-sug-covered' : ''}" data-pii-obj="${esc(sec.obj)}">
          <label class="ds-pii-sug-pick"><input type="checkbox" data-pii-key="${esc(key)}" data-pii-sure="${s.sure ? '1' : ''}" data-pii-free="${s.freeText ? '1' : ''}" ${existing ? '' : (s.sure ? 'checked' : '')} title="${existing ? 'Already covered — tick to change its treatment' : 'Tick to apply the treatment on the right'}"></label>
          <span class="ds-pii-sug-field" title="${esc(key)} · ${esc(ftype || '?')}"><strong>${esc(s.field)}</strong>
            <span class="ds-pii-sug-reason">${esc(s.reason)}${existing ? ` · <em>now: ${esc(bldPiiRuleWords(existing))}</em>` : ''}</span></span>
          <select class="ds-select ds-select-sm ds-pii-sug-treat" data-pii-treat="${esc(key)}" title="${esc((options.find(o => o.value === current) || {}).title || 'What this field is written as')}">
            ${options.map(o => `<option value="${esc(o.value)}" title="${esc(o.title)}" ${o.value === current ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
          <span class="ds-pii-sug-prev" data-pii-prev="${esc(key)}">${sec.records ? '<span class="ds-pii-prev-none">…</span>' : '<span class="ds-pii-prev-none">no rows read</span>'}</span>
          ${(u => `<span class="ds-pii-sug-warn ds-pii-sug-uniq" data-pii-uniq="${esc(key)}"${u ? '' : ' hidden'}>${u ? '⚠ ' + esc(u) : ''}</span>`)(bldPiiUniqueWarning(sec.descByField[s.field], current, options))}
        </div>`;
      }).join('')}
    </div>`;
  }).join('');

  showModal(`
    <div class="ds-modal-header">🎭 Suggest PII treatments — ${esc(o.scope || p.name)}</div>
    <div class="ds-modal-body ds-pii-sug-body">
      <div class="ds-pii-sug-top">
        <div class="ds-pii-sug-lead"><strong>Tick the fields to blend.</strong> A ticked field is never written as it is — the target gets a blended look-alike value.${o.selected ? ' A treatment belongs to the field: it covers every record this deployment writes — the ones you selected and any you select later.' : ''}</div>
        <details class="ds-pii-sug-more"><summary>How data blending works</summary>
          <div class="ds-pii-sug-honesty"><strong>Blended, not erased.</strong> Every treatment derives from a hash of the real value with a key kept on this PC: the same value always becomes the same blended value (joins, match keys and re-seeds survive), a record's name parts and e-mail agree, the Contacts of one Account share a domain. E-mails land on <code>.invalid</code> domains that cannot receive mail. A blended value that is shape-valid can still coincide with someone's real number where a country reserves no test range — each treatment's hover text says so.</div>
          <div class="ds-pii-sug-note-line">Pre-ticked = a strong signal: the values themselves, the field type, a name part, the label or a compliance group. Each field shows two real values and what they become.</div>
          ${anyCompliance ? '' : '<div class="ds-pii-sug-note-line">This org has no compliance classification on these objects (FieldDefinition.ComplianceGroup is empty or unreadable).</div>'}
        </details>
        ${bldPiiGuideHtml(sections.flatMap(sec => (sec.sugg || []).flatMap(s => bldPiiTreatmentOptions(sec.typeByField[s.field]))))}
      </div>
      ${anySamples ? '' : '<div class="ds-pii-sug-warn">⚠ No records could be read from the source org — the suggestions come from field types, names and labels only, and there are no examples.</div>'}
      <div class="ds-pii-sug-bar"><span id="dsPiiSugCount" class="ds-pii-sug-barn"></span><span class="ds-dep-sp"></span><button class="ds-btn ds-btn-xs" id="dsPiiSugSure" title="Tick exactly the fields with a strong signal — the way the window opened">✓ Suggested</button>${sections.some(sec => (sec.sugg || []).some(s => s.freeText)) ? '<button class="ds-btn ds-btn-xs" id="dsPiiSugStrict" title="A name or an address written in a sentence is found by no detector. This ticks every long text field and sets it to be written empty. To keep the text of one field, set it back to “Free text: replace what looks like PII”, or untick it.">Long text: write empty</button>' : ''}<button class="ds-btn ds-btn-xs" id="dsPiiSugAll">All</button><button class="ds-btn ds-btn-xs" id="dsPiiSugNone">None</button></div>
      ${secHtml || '<div class="ds-picker-empty">No objects in the tree.</div>'}
    </div>
    <div class="ds-modal-footer">
      <span class="ds-dep-sp"></span>
      <button class="ds-btn" data-dsaction="closeModal">Cancel</button>
      <button class="ds-btn ds-btn-primary" id="dsPiiSugApply">✓ Apply</button>
    </div>`);

  // the count of ticked fields, on the bar and on the Apply button; the all / none / suggested shortcuts
  const piiBoxes = () => [...document.querySelectorAll('#dsModalBox [data-pii-key]')];
  const piiCount = () => {
    const all = piiBoxes(), n = all.filter(cb => cb.checked).length;
    const c = eid('dsPiiSugCount'); if (c) c.innerHTML = `<strong>${n}</strong> of ${all.length} field${all.length === 1 ? '' : 's'} ticked`;
    const b = eid('dsPiiSugApply'); if (b) { b.textContent = n ? `✓ Apply to ${n} field${n === 1 ? '' : 's'}` : '✓ Apply'; b.disabled = !n; }
    all.forEach(cb => cb.closest('.ds-pii-sug-row')?.classList.toggle('ds-pii-sug-on', cb.checked));
  };
  const piiSet = (list, on) => { list.forEach(cb => { cb.checked = typeof on === 'function' ? on(cb) : on; }); piiCount(); };
  document.querySelector('#dsModalBox .ds-pii-sug-body')?.addEventListener('change', e => { if (e.target?.matches?.('[data-pii-key]')) piiCount(); });
  eid('dsPiiSugAll')?.addEventListener('click', () => piiSet(piiBoxes(), true));
  eid('dsPiiSugNone')?.addEventListener('click', () => piiSet(piiBoxes(), false));
  // 2026-12-01 — the strict choice for free text: every long text field ticked and written empty
  eid('dsPiiSugStrict')?.addEventListener('click', () => {
    let n = 0;
    for (const cb of piiBoxes()) {
      if (cb.dataset.piiFree !== '1') continue;
      const sel = document.querySelector(`#dsModalBox [data-pii-treat="${CSS.escape(cb.dataset.piiKey)}"]`);
      if (!sel || ![...sel.options].some(o => o.value === 'null')) continue;
      cb.checked = true; n++;
      if (sel.value !== 'null') { sel.value = 'null'; sel.dispatchEvent(new Event('change')); }
    }
    piiCount();
    showToast(n ? `${n} long text field${n === 1 ? '' : 's'} set to be written empty — change a field back to keep its text, then Apply.` : 'No long text field in this list.', 'info', 5000);
  });
  eid('dsPiiSugSure')?.addEventListener('click', () => piiSet(piiBoxes(), cb => cb.dataset.piiSure === '1' && !cb.closest('.ds-pii-sug-covered')));
  document.querySelectorAll('#dsModalBox [data-pii-objall], #dsModalBox [data-pii-objnone]').forEach(b => b.addEventListener('click', () => {
    const obj = b.dataset.piiObjall || b.dataset.piiObjnone;
    piiSet(piiBoxes().filter(cb => cb.closest('.ds-pii-sug-row')?.dataset.piiObj === obj), !!b.dataset.piiObjall);
  }));
  piiCount();
  // previews land as they are computed; a changed treatment re-computes its row
  bldPiiFillPreviews(p, sections);
  document.querySelectorAll('#dsModalBox [data-pii-treat]').forEach(sel => sel.addEventListener('change', async () => {
    sel.title = (sel.selectedOptions[0] && sel.selectedOptions[0].title) || 'What this field is written as';
    const key = sel.dataset.piiTreat, dot = key.indexOf('.');
    const sec = sections.find(x => x.obj === key.slice(0, dot));
    const field = key.slice(dot + 1);
    const cell = document.querySelector(`#dsModalBox [data-pii-prev="${CSS.escape(key)}"]`);
    const cb = document.querySelector(`#dsModalBox [data-pii-key="${CSS.escape(key)}"]`);
    if (cb) { cb.checked = true; piiCount(); }   // changing the treatment means "apply it"
    // a unique field given a treatment that repeats: the row says so, and what to choose instead
    const uq = document.querySelector(`#dsModalBox [data-pii-uniq="${CSS.escape(key)}"]`);
    if (uq && sec) {
      const u = bldPiiUniqueWarning(sec.descByField[field], sel.value, bldPiiTreatmentOptions(sec.typeByField[field]));
      uq.textContent = u ? '⚠ ' + u : ''; uq.hidden = !u;
    }
    if (!sec || !cell) return;
    cell.innerHTML = bldPiiPreviewHtml(await bldPiiPreviewPairs(p, sec.obj, field, sec.descByField[field], bldPiiRuleFromTreatment(sel.value), sec.records, 2));
  }));
  eid('dsPiiSugApply')?.addEventListener('click', () => {
    const entries = [...document.querySelectorAll('#dsModalBox [data-pii-key]')].filter(cb => cb.checked).map(cb => {
      const sel = document.querySelector(`#dsModalBox [data-pii-treat="${CSS.escape(cb.dataset.piiKey)}"]`);
      return { key: cb.dataset.piiKey, rule: bldPiiRuleFromTreatment(sel ? sel.value : 'hash') };
    });
    const res = bldPiiApplyRules(_editingProfile, entries);
    if (res.added || res.changed) bldPiiEnsureSalt(_editingProfile);
    closeModal();
    refreshTree();   // paint the "N masked" chips
    const n = res.added + res.changed;
    showToast(n
      ? `${n} field(s) will be written blended — never the raw value${res.changed ? ` (${res.changed} treatment(s) changed)` : ''}. ${o.saved ? 'Saved on this deployment.' : 'Save the deployment to keep the rules.'}`
      : 'No change — nothing ticked, or everything ticked already had this treatment.', n ? 'success' : 'info', 5500);
  });
}

// One field: the 🎭 control's chooser. Three real values, every treatment
// the type can take, Apply / Remove.
async function bldOpenPiiFieldModal(objectApi, field, opts) {
  const p = _editingProfile;
  if (!p || !objectApi || !field) return;
  bldPiiEnsureSalt(p);
  const d = await describe(objectApi);
  const desc = (d && Array.isArray(d.fields) ? d.fields.find(f => f.name === field) : null) || { name: field, type: 'string' };
  const existing = bldPiiRuleFor(p.piiPolicy, objectApi, field);
  const options = bldPiiTreatmentOptions(desc.type);
  const natural = desc.type === 'email' ? 'email-person' : desc.type === 'phone' ? 'phone-keep' : (options[0] ? options[0].value : 'null');
  // a unique or external-ID field does not open on a treatment that repeats when its list holds a pseudonym
  const current = existing ? bldPiiTreatmentOfRule(existing) : ((bldPiiUniqueWarning(desc, natural, options) && options.some(o => o.value === 'hash')) ? 'hash' : natural);
  // three recent values, with the persona fields when the object has them
  let records = [];
  const sess = _builderSession();
  if (sess.orgUrl && sess.sid) {
    const extra = bldPiiPersonaCols(n => !!(d && Array.isArray(d.fields) && d.fields.some(f => f.name === n)), field);
    const q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true,
      query: `SELECT ${[field, ...extra].join(', ')} FROM ${objectApi} WHERE ${field} != null ORDER BY LastModifiedDate DESC LIMIT 3` });
    if (!q?.error && Array.isArray(q.records)) records = q.records;
  }
  // opened from Fields & mapping: set that window aside (only if it is still
  // the one up — the reads above take a moment) and watch for the chooser closing
  const mbox = eid('dsModalBox'), movl = eid('dsModal');
  if (opts && opts.returnToMapping && mbox && movl && movl.style.display !== 'none' && mbox.querySelector('#dsFmList')) {
    _bldPiiParked = bldPiiParkModal(mbox);
    if (!_bldPiiParkObserver) {
      _bldPiiParkObserver = new MutationObserver(bldPiiReturnToMapping);
      _bldPiiParkObserver.observe(movl, { attributes: true, attributeFilter: ['style'] });
    }
  }
  showModal(`<div class="ds-modal-header">🎭 ${esc(objectApi)}.${esc(field)} <span class="ds-pii-sug-type">${esc(desc.type || '')}</span><button class="ds-btn ds-btn-xs ds-dc-modal-close" data-dsaction="closeModal" title="Close">✕</button></div>
    <div class="ds-modal-body">
      <div class="ds-pii-how">${existing ? `<b>Now:</b> ${esc(bldPiiRuleWords(existing))}.` : '<b>Not treated:</b> the real value is written.'} At write time the real value never lands: it is replaced by what you choose here — the same way every run on this PC — and the source org is never changed.</div>
      <label class="ds-pii-field-treat">Write it as
        <select class="ds-select ds-select-sm" id="dsPiiFieldTreat">${options.map(o => `<option value="${esc(o.value)}" title="${esc(o.title)}" ${o.value === current ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
      </label>
      <div class="ds-pii-field-caveat" id="dsPiiFieldCaveat">${bldPiiOptionHelpHtml(options.find(o => o.value === current))}</div>
      ${(u => `<div class="ds-pii-sug-warn" id="dsPiiFieldUniq"${u ? '' : ' hidden'}>${u ? '⚠ ' + esc(u) : ''}</div>`)(bldPiiUniqueWarning(desc, current, options))}
      ${bldPiiGuideHtml(options)}
      <div class="ds-pii-field-prev-hd">${records.length ? 'Three recent values and what they become:' : 'No value could be read from the source org to preview.'}</div>
      <div class="ds-pii-field-prev" id="dsPiiFieldPrev"><span class="ds-pii-prev-none">…</span></div>
    </div>
    <div class="ds-modal-footer">
      ${existing ? '<button class="ds-btn" id="dsPiiFieldRemove" title="Write the real value again">✕ Remove — write the real value</button>' : ''}
      <span class="ds-dep-sp"></span>
      <button class="ds-btn" data-dsaction="closeModal">Cancel</button>
      <button class="ds-btn ds-btn-primary" id="dsPiiFieldApply">✓ Apply</button>
    </div>`);
  const paint = async () => {
    const sel = eid('dsPiiFieldTreat'); if (!sel) return;
    const o = options.find(x => x.value === sel.value);
    const cav = eid('dsPiiFieldCaveat'); if (cav) cav.innerHTML = bldPiiOptionHelpHtml(o);
    const uq = eid('dsPiiFieldUniq');
    if (uq) { const u = bldPiiUniqueWarning(desc, sel.value, options); uq.textContent = u ? '⚠ ' + u : ''; uq.hidden = !u; }
    const prev = eid('dsPiiFieldPrev');
    if (prev) prev.innerHTML = bldPiiPreviewHtml(await bldPiiPreviewPairs(p, objectApi, field, desc, bldPiiRuleFromTreatment(sel.value), records, 3));
  };
  paint();
  bldPiiFillOptionExamples(p, objectApi, field, desc, eid('dsPiiFieldTreat'), records);
  eid('dsPiiFieldTreat')?.addEventListener('change', paint);
  eid('dsPiiFieldApply')?.addEventListener('click', () => {
    const sel = eid('dsPiiFieldTreat');
    const rule = bldPiiRuleFromTreatment(sel ? sel.value : 'hash');
    const res = bldPiiSetRule(p, objectApi, field, rule);
    if (res === 'added') bldPiiEnsureSalt(_editingProfile);
    closeModal();
    showToast(`${objectApi}.${field} will be blended at write time: ${bldPiiRuleWords(rule)} — never the real value.`, 'info', 5000);
    bldPiiDecorateRows(); refreshTree();
  });
  eid('dsPiiFieldRemove')?.addEventListener('click', () => {
    bldPiiToggleHashRule(p, objectApi, field);   // a rule of any kind comes off
    closeModal();
    showToast(`Blending removed — ${objectApi}.${field} will be written with its real value.`, 'warning', 4500);
    bldPiiDecorateRows(); refreshTree();
  });
}
