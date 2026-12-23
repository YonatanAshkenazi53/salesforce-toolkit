'use strict';
// ════════════════════════════════════════════════════════════════
// FIELD MAPPING MODAL  — map source field names → target field names
// ════════════════════════════════════════════════════════════════
async function openFieldMappingModal(pathStr) {
  const node = getNodeByPath(_editingProfile.tree, pathStr);
  if (!node) return;
  const objType = node.objectType || node.childSObject || '';

  if (!node.fieldMappings) node.fieldMappings = {};
  const mappings = node.fieldMappings; // live reference — { srcApiName: tgtApiName }
  // Per-target exceptions — sparse overlay { orgKey: { srcField: tgtName|null } }.
  // Edited live like mappings; persisted on Apply (dropped when empty).
  const overrides = node.fieldMappingOverrides || {};
  // Id can never transfer (Salesforce assigns it on insert) — purge any
  // legacy mapping entry so it can't pollute SOQL/compareFields, and the
  // row filter below keeps it out of the UI even when the profile carries
  // a stale cached field list (node._meta.availableFields) from before
  // the Id exclusion existed.
  delete mappings.Id;

  // Diagnostic — log what the modal is loading so we can tell the difference
  // between "save didn't persist" and "load didn't restore". The previous bug
  // (strip identity → invisible save) is fixed; if a future report comes in
  // claiming the mapping was lost, this line plus the Apply-time round-trip
  // log together pinpoint exactly which step failed.
  const existingCount = Object.keys(mappings).length;
  window.SFToolkitDebug?.log('transfer', 'info',
    `Field mapping modal OPEN: node "${objType}" already has ${existingCount} saved entries ` +
    `(srcOrg=${node.fieldMappingOrgs?.src || '—'}, tgtOrg=${node.fieldMappingOrgs?.tgt || '—'})`);

  // ── Org list (all orgs detected from open browser tabs) ──────────────────
  function allOrgs() {
    const orgs = [];
    const seen = new Set();
    // _buildAllSessions() puts the CURRENT tab's org first; reading _allSessions
    // alone said "No connected orgs" while 46 fields of that very org were
    // listed underneath (headless live test 2026-09-22).
    const sessions = (typeof _buildAllSessions === 'function') ? _buildAllSessions() : _allSessions;
    for (const s of sessions) {
      if (!seen.has(s.orgUrl)) {
        seen.add(s.orgUrl);
        orgs.push({ url: s.orgUrl, sid: s.sid, label: s.label || s.orgUrl });
      }
    }
    return orgs;
  }

  // ── Per-org describe (reuses global cache) ────────────────────────────────
  async function loadFields(orgUrl, orgSid) {
    const desc = await describe(objType, orgUrl, orgSid);
    if (!desc) return null;
    // Id is never createable and never copyable — Salesforce assigns it on
    // insert. Don't list it in the Field Mapping modal at all; if it's in
    // fieldMappings it pollutes compareFields and breaks SOQL SELECT clauses
    // ("duplicate field selected: Id"). Name kept in ALWAYS so it still
    // appears on objects where the primary name field isn't strictly
    // createable (e.g. Case → CaseNumber would otherwise hide).
    const ALWAYS = new Set(['Name']);
    return (desc.fields || [])
      .filter(f => f.name !== 'Id' && (f.createable || ALWAYS.has(f.name)))
      .map(f => ({ name: f.name, label: f.label || f.name, type: f.type }))
      .sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));
  }

  // ── State — restore saved org pair if present ─────────────────────────────
  // Priority for default org URLs:
  //   1. Node-level field-mapping-specific override (legacy)
  //   2. Profile-level sourceOrg/targetOrg (the new source of truth)
  //   3. Current popup org (last-ditch fallback for source)
  let srcFields = node._meta?.availableFields || [];
  let tgtFields = [];
  let srcUrl    = node.fieldMappingOrgs?.src || _editingProfile?.sourceOrg || _orgUrl || '';
  let tgtUrl    = node.fieldMappingOrgs?.tgt || _editingProfile?.targetOrg || '';
  let srcLoaded = node._meta?.fieldsLoaded || false;
  let tgtLoaded = false;
  let srcLoadFailed = false;
  let tgtLoadFailed = false;
  // WHY a side failed: 'closed' = no live session for the org; 'describe' = the
  // org is open but the object could not be described there (it may not exist
  // in that org, or is not accessible). User 2026-10-02: both orgs were open
  // and the dialog still said "not open" — the object was from another org.
  let srcFailWhy = '', tgtFailWhy = '';

  // ── Auto-map: match by API name first, then by normalised label ───────────
  function normalise(s) { return (s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

  function runAutoMap() {
    if (!srcFields.length || !tgtFields.length) return;
    const byApi   = new Map(tgtFields.map(f => [f.name.toLowerCase(), f.name]));
    const byLabel = new Map(tgtFields.map(f => [normalise(f.label), f.name]));
    srcFields.forEach(sf => {
      const exactTgt = byApi.get(sf.name.toLowerCase());
      if (exactTgt) { mappings[sf.name] = exactTgt; return; }
      const labelTgt = byLabel.get(normalise(sf.label));
      if (labelTgt) { mappings[sf.name] = labelTgt; }
    });
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  function datalistHtml() {
    if (!tgtLoaded || !tgtFields.length) return '';
    return `<datalist id="dsFmTgtList">${tgtFields.map(f =>
      `<option value="${esc(f.name)}">${esc(f.label)} (${esc(f.name)})</option>`
    ).join('')}</datalist>`;
  }

  function mappingCount() {
    return Object.entries(mappings).filter(([k, v]) => v !== null && v && v.trim() && v.trim() !== k).length;
  }

  function skipCount() {
    return Object.values(mappings).filter(v => v === null).length;
  }

  function countLabel() {
    const diff  = mappingCount();
    const skips = skipCount();
    const parts = [];
    if (diff)  parts.push(`${diff} field${diff !== 1 ? 's' : ''} remapped`);
    if (skips) parts.push(`${skips} excluded`);
    if (!parts.length) return tgtLoaded ? 'All fields map identically' : 'No mappings set';
    return parts.join(' · ');
  }

  function rowClass(sf) {
    const v = mappings[sf.name];
    if (v === null) return ' ds-fm-row-skip';
    if (!v || !v.trim()) return '';
    if (v.trim() === sf.name) return ' ds-fm-row-same';
    return ' ds-fm-row-diff';
  }

  // Human-readable type labels
  const TYPE_LABEL = {
    string: 'Text', textarea: 'Text area', boolean: 'Checkbox',
    double: 'Number', integer: 'Integer', currency: 'Currency',
    percent: 'Percent', date: 'Date', datetime: 'Date/Time',
    time: 'Time', email: 'Email', phone: 'Phone', url: 'URL',
    picklist: 'Picklist', multipicklist: 'Multi-select', reference: 'Lookup',
    id: 'ID', base64: 'Base64', encryptedstring: 'Encrypted',
    address: 'Address', location: 'Location', combobox: 'Combobox',
  };
  function typeLbl(t) { return TYPE_LABEL[t] || t || ''; }

  function renderRows(filter = '') {
    const lc       = filter.toLowerCase();
    const tgtByApi = new Map(tgtFields.map(f => [f.name, f]));
    const pool = srcFields.filter(f => {
      // Id is never transferable — hide it even when a stale cached field
      // list (saved before the loadFields Id-exclusion) still contains it.
      if (f.name === 'Id') return false;
      // Keep explicitly excluded fields visible so users can restore them
      if (node.fields && !node.fields.includes(f.name) && !(f.name in mappings)) return false;
      if (filter && !f.label.toLowerCase().includes(lc) && !f.name.toLowerCase().includes(lc)) return false;
      return true;
    });
    if (!pool.length) return '<div class="ds-picker-empty">No fields to map.</div>';
    return pool.map(f => {
      const isSkip = mappings[f.name] === null;
      const val    = isSkip ? '' : (mappings[f.name] || '');
      const isDiff = !isSkip && val && val !== f.name;
      const isRef  = f.type === 'reference';
      const srcType = typeLbl(f.type);
      const tgtF    = !isSkip && tgtLoaded ? tgtByApi.get(val || f.name) : null;
      const tgtType = tgtF ? typeLbl(tgtF.type) : null;
      const mismatch = tgtType && tgtType !== srcType;

      const srcTypeBadge = `<span class="ds-fm-type-badge ds-fm-type-${esc(f.type)}" title="Source type: ${esc(f.type)}">${esc(srcType)}</span>`;
      const tgtTypeBadge = tgtType
        ? `<span class="ds-fm-type-badge ${mismatch ? 'ds-fm-type-mismatch' : 'ds-fm-type-ok'}"
             title="${mismatch ? `⚠ Type mismatch: source is ${esc(srcType)}, target is ${esc(tgtType)}` : `Target type: ${esc(tgtType)}`}"
           >${esc(tgtType)}${mismatch ? ' ⚠' : ''}</span>`
        : (!isSkip && tgtLoaded
          ? `<span class="ds-fm-type-badge ds-fm-type-mismatch"
               title="No field named ${esc(val || f.name)} exists on ${esc(objType)} in the TARGET org — this field will be skipped at run time (e.g. State/Country picklist fields when the feature is off in the target).">⚠ not in target</span>`
          : '');

      return `<div class="ds-fm-row${rowClass(f)}">
        <div class="ds-fm-src-cell">
          <span class="ds-fm-src-name" title="${esc(f.name)}">${esc(f.label)}</span>
          <span class="ds-fm-src-meta">
            <span class="ds-fm-src-api">${esc(f.name)}</span>
            ${srcTypeBadge}${isRef ? '<span class="ds-fm-ref-badge">🔗</span>' : ''}
          </span>
        </div>
        <span class="ds-fm-arrow">${isSkip ? '—' : '→'}</span>
        <div class="ds-fm-tgt-wrap">
          <input class="ds-input ds-input-sm ds-fm-tgt-input${isDiff ? ' ds-fm-tgt-diff' : ''}" type="text"
                 list="dsFmTgtList"
                 data-src="${esc(f.name)}"
                 placeholder="${isSkip ? '— not transferred —' : esc(f.name)}"
                 value="${esc(val)}"
                 autocomplete="off"
                 ${isSkip ? 'disabled' : ''}
                 title="${isSkip ? 'Field excluded from transfer' : 'Leave blank or enter same name to copy unchanged'}">
          ${!isSkip ? tgtTypeBadge : ''}
          ${isDiff ? `<button class="ds-fm-reset-btn" data-reset="${esc(f.name)}" title="Reset to source name">↺</button>` : ''}
        </div>
        ${(typeof profileTargets === 'function' && profileTargets(_editingProfile).length > 1)
          ? `<button class="ds-fm-ov-btn" data-ov="${esc(f.name)}" title="Per-target exceptions — map this field to a DIFFERENT name (or skip it) in specific target orgs">⚙</button>` : ''}
        <button class="ds-fm-skip-btn" data-skip="${esc(f.name)}"
                title="${isSkip ? 'Re-include this field' : 'Exclude field from transfer'}">${isSkip ? '↩' : '✕'}</button>
      </div>`;
    }).join('');
  }

  // ── Org selector options ──────────────────────────────────────────────────
  function orgOptions(selectedUrl, placeholder, targetsOnly) {
    let orgs = allOrgs();
    // The "validate against" selector only offers the deployment's own
    // targets — previewing against an org you don't deploy to is noise.
    if (targetsOnly && typeof profileTargets === 'function') {
      const keys = new Set(profileTargets(_editingProfile).map(u => _orgKey(u)));
      const filtered = orgs.filter(o => keys.has(_orgKey(o.url)));
      if (filtered.length) orgs = filtered;
    }
    if (!orgs.length) return `<span class="ds-fm-no-orgs">No connected orgs</span>`;
    return `<select class="ds-input ds-input-sm ds-fm-org-sel">
      <option value="">${esc(placeholder)}</option>
      ${orgs.map(o => `<option value="${esc(o.url)}" ${o.url === selectedUrl ? 'selected' : ''}>${esc(orgOptionLabel(o.url, o.label))}</option>`).join('')}
    </select>`;
  }

  // ── Multi-target cross-check (user 2026-07-20: "mapping looks broken
  // because we can have multi targets") — ONE mapping applies to EVERY
  // target, so load each CONNECTED target's field list and badge any mapped
  // name that doesn't exist somewhere. The "validate against" org is only
  // the previewed schema; these badges cover the rest (closed targets are
  // 🧪 Check all targets' job).
  let xtSets = null, xtLoading = false;
  async function loadCrossTargets() {
    if (xtSets || xtLoading) { xtAnnotate(); return; }
    const tgts = (typeof profileTargets === 'function') ? profileTargets(_editingProfile) : [];
    if (tgts.length < 2) return;
    xtLoading = true;
    const sets = [];
    const status = [];   // honest per-target check outcome — shown in the note
    for (const url of tgts) {
      const org = allOrgs().find(o => _orgKey(o.url) === _orgKey(url));
      if (!org) { status.push({ label: orgLabel(url), ok: 'closed' }); continue; }
      const fields = await loadFields(org.url, org.sid);
      if (fields) {
        sets.push({ label: orgLabel(url), key: _orgKey(url), names: new Set(fields.map(f => f.name)) });
        status.push({ label: orgLabel(url), ok: 'ok' });
      } else status.push({ label: orgLabel(url), ok: 'failed' });
    }
    xtSets = sets.length >= 2 ? sets : null;
    xtLoading = false;
    // Say EXACTLY which targets were verified — a closed target silently
    // skipping the check is how "multi-target" quietly becomes one target
    // (user report 2026-07-22).
    const note = eid('dsFmXtStatus');
    if (note) {
      const unchecked = status.filter(s => s.ok !== 'ok');
      note.innerHTML = `One mapping, <strong>all ${tgts.length} targets</strong> — cross-checked: `
        + status.map(s => s.ok === 'ok'
          ? `<strong>✓ ${esc(s.label)}</strong>`
          : `<strong style="color:#b91c1c">✗ ${esc(s.label)}</strong> (${s.ok === 'closed' ? 'not open in a tab — NOT checked' : 'schema load failed'})`).join(' · ')
        + (unchecked.length
          ? `<br>⚠ Open the unchecked org(s) in Chrome tabs and reopen this modal to validate against them. Until then, only the checked schemas are verified.`
          : ` — every mapped name below is verified against every target (⚠ badges mark the gaps; ⚙ sets per-target exceptions).`);
    }
    xtAnnotate();
  }
  // Effective target-side name for one source field in one org: per-target
  // override (may be null = excluded there) → base mapping → same name.
  function effFor(src, orgKey) {
    const ov = overrides[orgKey];
    if (ov && Object.prototype.hasOwnProperty.call(ov, src)) return ov[src];
    if (mappings[src] === null) return null;
    return (mappings[src] && mappings[src].trim()) || src;
  }
  function ovCount(src) {
    return Object.keys(overrides).filter(k =>
      overrides[k] && Object.prototype.hasOwnProperty.call(overrides[k], src)).length;
  }
  function xtAnnotate() {
    document.querySelectorAll('#dsFmList .ds-fm-tgt-input').forEach(inp => {
      const src = inp.dataset.src;
      if (!src) return;
      const wrap = inp.closest('.ds-fm-tgt-wrap');
      if (!wrap) return;
      wrap.querySelector('.ds-fm-xt-badge')?.remove();
      wrap.querySelector('.ds-fm-ov-chip')?.remove();
      const n = ovCount(src);
      if (n) {
        const c = document.createElement('span');
        c.className = 'ds-fm-type-badge ds-fm-ov-chip';
        c.title = `${n} per-target exception(s) set for this field — click ⚙ to edit.`;
        c.textContent = `🎯 ${n}`;
        wrap.appendChild(c);
      }
      if (!xtSets || mappings[src] === null) return;
      const missing = xtSets.filter(s => {
        const eff = effFor(src, s.key);
        return eff !== null && !s.names.has(eff);
      }).map(s => s.label);
      if (missing.length) {
        const b = document.createElement('span');
        b.className = 'ds-fm-type-badge ds-fm-type-mismatch ds-fm-xt-badge';
        b.title = `⚠ the mapped name does not exist on ${objType} in: ${missing.join(', ')} — runs into those orgs will skip this field. Set a per-target exception with ⚙ if the field has a DIFFERENT name there.`;
        b.textContent = `⚠ missing in ${missing.length} target${missing.length !== 1 ? 's' : ''}`;
        wrap.appendChild(b);
      }
    });
  }
  // ⚙ per-target exception editor — one inline panel at a time.
  function openOvPanel(src, rowEl) {
    document.querySelector('.ds-fm-ov-panel')?.remove();
    const tgts = (typeof profileTargets === 'function') ? profileTargets(_editingProfile) : [];
    if (!tgts.length) { showToast('No targets declared for this deployment', 'warning'); return; }
    const base = (mappings[src] && mappings[src].trim()) || src;
    const panel = document.createElement('div');
    panel.className = 'ds-fm-ov-panel';
    panel.innerHTML = `
      <div class="ds-fm-ov-hdr">🎯 Per-target exceptions for <strong>${esc(src)}</strong>
        <span class="ds-fm-ov-hint">blank = use the base mapping (${esc(base)})</span></div>
      ${tgts.map(u => {
        const k = _orgKey(u);
        const has = overrides[k] && Object.prototype.hasOwnProperty.call(overrides[k], src);
        const v = has ? overrides[k][src] : undefined;
        return `<div class="ds-fm-ov-row" data-ov-org="${esc(k)}">
          <span class="ds-fm-ov-org">${esc(orgLabel(u))}</span>
          <input class="ds-input ds-input-sm ds-fm-ov-input" type="text"
                 value="${esc(has && v !== null ? v : '')}" placeholder="${esc(base)}"
                 ${has && v === null ? 'disabled' : ''} autocomplete="off" list="dsFmTgtList">
          <label class="ds-fm-ov-skip"><input type="checkbox" class="ds-fm-ov-skipcb" ${has && v === null ? 'checked' : ''}> skip here</label>
        </div>`;
      }).join('')}
      <div class="ds-fm-ov-actions">
        <button class="ds-btn ds-btn-xs ds-btn-primary ds-fm-ov-done">✓ Done</button>
        <button class="ds-btn ds-btn-xs ds-fm-ov-cancel">Cancel</button>
      </div>`;
    rowEl.after(panel);
    panel.querySelectorAll('.ds-fm-ov-skipcb').forEach(cb =>
      cb.addEventListener('change', () => {
        const inp = cb.closest('.ds-fm-ov-row').querySelector('.ds-fm-ov-input');
        inp.disabled = cb.checked;
      }));
    panel.querySelector('.ds-fm-ov-cancel').addEventListener('click', () => panel.remove());
    panel.querySelector('.ds-fm-ov-done').addEventListener('click', () => {
      panel.querySelectorAll('.ds-fm-ov-row').forEach(row => {
        const k = row.dataset.ovOrg;
        const skip = row.querySelector('.ds-fm-ov-skipcb').checked;
        const val = row.querySelector('.ds-fm-ov-input').value.trim();
        if (skip) { (overrides[k] = overrides[k] || {})[src] = null; }
        else if (val && val !== base) { (overrides[k] = overrides[k] || {})[src] = val; }
        else if (overrides[k]) { delete overrides[k][src]; if (!Object.keys(overrides[k]).length) delete overrides[k]; }
      });
      panel.remove();
      xtAnnotate();
      updateCount();
    });
  }

  // srcLoadFailed / tgtLoadFailed distinguish "still loading" from "couldn't
  // load" — the source side used to show a permanent "Loading…" with no hint
  // when the profile's source org simply wasn't open in a Chrome tab.
  const failText = (url, why) => why === 'describe'
    ? `⚠ ${esc(objType)} could not be read in ${esc(orgLabel(url))} — the object may not exist in that org, or you cannot access it there`
    : `⚠ ${esc(orgLabel(url))} not open — open it in a Chrome tab, then reopen this modal`;
  function srcStatusHtml() {
    if (!srcUrl) return '';
    if (srcLoadFailed) return `<span class="ds-fm-warn-sm">${failText(srcUrl, srcFailWhy)}</span>`;
    if (!srcLoaded) return `<span class="ds-fm-loading-sm">Loading…</span>`;
    return `<span class="ds-fm-ok">✓ ${srcFields.length} fields</span>`;
  }
  function tgtStatusHtml() {
    if (!tgtUrl) return '';
    if (tgtLoadFailed) return `<span class="ds-fm-warn-sm">${failText(tgtUrl, tgtFailWhy)}</span>`;
    if (!tgtLoaded) return `<span class="ds-fm-loading-sm">Loading…</span>`;
    return `<span class="ds-fm-ok">✓ ${tgtFields.length} fields</span>`;
  }

  // ── Full modal HTML ───────────────────────────────────────────────────────
  function renderModal(filter = '') {
    const canAutoMap = srcLoaded && tgtLoaded;
    return `
      <div class="ds-modal-header">🔀 Field Mapping — <strong>${esc(objType)}</strong></div>
      <div class="ds-modal-body ds-fm-body">
        <div class="ds-fm-orgs-row">
          <div class="ds-fm-org-col">
            <span class="ds-fm-org-pill ds-fm-org-pill-src">Source</span>
            ${orgOptions(srcUrl, '— select source org —')}
            <span class="ds-fm-org-status" id="dsFmSrcStatus">${srcStatusHtml()}</span>
          </div>
          <span class="ds-fm-orgs-arrow">→</span>
          <div class="ds-fm-org-col">
            <span class="ds-fm-org-pill ds-fm-org-pill-tgt">Validate against</span>
            ${orgOptions(tgtUrl, '— pick a target schema —', true)}
            <span class="ds-fm-org-status" id="dsFmTgtStatus">${tgtStatusHtml()}</span>
          </div>
        </div>
        ${(() => {
          const tgts = (typeof profileTargets === 'function') ? profileTargets(_editingProfile) : [];
          return tgts.length > 1 ? `<div class="ds-fm-multi-note" id="dsFmXtStatus">One mapping, <strong>all ${tgts.length} targets</strong>. Loading every target's schema for the cross-check…</div>` : '';
        })()}
        <div class="ds-fm-toolbar">
          <input id="dsFmSearch" class="ds-input ds-input-sm" placeholder="Search fields…" value="${esc(filter)}" autocomplete="off">
          <button class="ds-btn ds-btn-xs ds-btn-brand" id="dsFmAutoMap"
                  ${canAutoMap ? '' : 'disabled'}
                  title="Auto-match fields by API name, then by label">
            🔀 Auto Map
          </button>
          <button class="ds-btn ds-btn-xs ds-btn-danger" id="dsFmClear" title="Clear all mappings">✕ Clear</button>
        </div>
        ${(() => {
          // Stale keys: mapped source fields that no longer exist in the org
          // (deleted since the mapping was saved). Runs skip them with
          // warnings; offer a one-click cleanup here at the source.
          if (!srcLoaded) return '';
          const live  = new Set(srcFields.map(f => f.name));
          const stale = Object.keys(mappings).filter(k => !live.has(k));
          if (!stale.length) return '';
          return `<div class="ds-fm-stale-banner">
            ⚠ ${stale.length} mapped field(s) no longer exist on ${esc(objType)} in the source org:
            <strong>${esc(stale.slice(0, 6).join(', '))}${stale.length > 6 ? ', …' : ''}</strong>
            <button class="ds-btn ds-btn-xs" id="dsFmStaleClean">🧹 Remove stale</button>
          </div>`;
        })()}
        <div class="ds-fm-legend">
          <span class="ds-fm-leg ds-fm-leg-diff">■</span> Remapped &nbsp;
          <span class="ds-fm-leg ds-fm-leg-same">■</span> Auto-matched (same name) &nbsp;
          <span class="ds-fm-leg ds-fm-leg-none">■</span> Unchanged
        </div>
        <div class="ds-fm-cols-hdr">
          <span>Source field &amp; type</span>
          <span></span>
          <span>Target field name${tgtLoaded ? ' &amp; type' : ''}</span>
        </div>
        ${datalistHtml()}
        <div class="ds-fm-list" id="dsFmList">${renderRows(filter)}</div>
      </div>
      <div class="ds-modal-footer">
        <span class="ds-fm-count" id="dsFmCount">${countLabel()}</span>
        <button class="ds-btn" data-dsaction="closeModal">Cancel</button>
        <button class="ds-btn ds-btn-primary" id="dsFmSave">✓ Apply</button>
      </div>`;
  }

  // ── Org load handler ──────────────────────────────────────────────────────
  async function handleOrgChange(isSource, url) {
    if (!url) return;
    const org = allOrgs().find(o => o.url === url);
    if (!org) return;
    if (isSource) {
      srcUrl = url; srcLoaded = false; srcLoadFailed = false;
      const statusEl = eid('dsFmSrcStatus');
      if (statusEl) statusEl.innerHTML = '<span class="ds-fm-loading-sm">Loading…</span>';
      const fields = await loadFields(org.url, org.sid);
      if (fields) {
        srcFields = fields; srcLoaded = true;
        node._meta.availableFields = fields; node._meta.fieldsLoaded = true;
      } else {
        srcLoadFailed = true; srcFailWhy = org.sid ? 'describe' : 'closed';   // say WHICH failure, not eternal "Loading…"
      }
      const el = eid('dsFmSrcStatus'); if (el) el.innerHTML = srcStatusHtml();
    } else {
      tgtUrl = url; tgtLoaded = false; tgtLoadFailed = false;
      const statusEl = eid('dsFmTgtStatus');
      if (statusEl) statusEl.innerHTML = '<span class="ds-fm-loading-sm">Loading…</span>';
      const fields = await loadFields(org.url, org.sid);
      if (fields) { tgtFields = fields; tgtLoaded = true; }
      else { tgtLoadFailed = true; tgtFailWhy = org.sid ? 'describe' : 'closed'; }
      const el = eid('dsFmTgtStatus'); if (el) el.innerHTML = tgtStatusHtml();
    }
    const autoBtn = eid('dsFmAutoMap');
    if (autoBtn) autoBtn.disabled = !(srcLoaded && tgtLoaded);
    // Refresh datalist
    const existing = document.getElementById('dsFmTgtList');
    if (existing) existing.remove();
    if (tgtLoaded) {
      const dl = document.createElement('div');
      dl.innerHTML = datalistHtml();
      if (dl.firstElementChild) eid('dsModalBox')?.appendChild(dl.firstElementChild);
    }
    const filter = eid('dsFmSearch')?.value || '';
    const list = eid('dsFmList');
    if (list) list.innerHTML = renderRows(filter);
    wireInputs();
    xtAnnotate();
  }

  // ── Wire ─────────────────────────────────────────────────────────────────
  function rerender(filter = '') {
    const box = eid('dsModalBox');
    if (box) { box.innerHTML = renderModal(filter); wireModal(filter); }
  }

  function wireModal(filter = '') {
    const [srcSel, tgtSel] = Array.from(eid('dsModalBox')?.querySelectorAll('.ds-fm-org-sel') || []);
    srcSel?.addEventListener('change', e => handleOrgChange(true,  e.target.value));
    tgtSel?.addEventListener('change', e => handleOrgChange(false, e.target.value));

    eid('dsFmSearch')?.addEventListener('input', e => {
      const val = e.target.value;
      const list = eid('dsFmList');
      if (list) list.innerHTML = renderRows(val);
      wireInputs();
      xtAnnotate();
      const inp = eid('dsFmSearch');
      if (inp) { inp.focus(); inp.setSelectionRange(val.length, val.length); }
    });

    // Multi-target badges track every mapping edit (bubbling from row inputs).
    eid('dsFmList')?.addEventListener('input', () => setTimeout(xtAnnotate, 60));
    // ⚙ per-target exception editor (delegated — rows re-render often).
    eid('dsFmList')?.addEventListener('click', e => {
      const b = e.target.closest('.ds-fm-ov-btn');
      if (b) openOvPanel(b.dataset.ov, b.closest('.ds-fm-row'));
    });

    eid('dsFmAutoMap')?.addEventListener('click', () => {
      const before = Object.keys(mappings).length;
      runAutoMap();
      const filter = eid('dsFmSearch')?.value || '';
      const list = eid('dsFmList');
      if (list) list.innerHTML = renderRows(filter);
      wireInputs();
      xtAnnotate();
      updateCount();
      const added = Object.keys(mappings).length - before;
      showToast(`Auto-mapped ${Object.keys(mappings).filter(k => mappings[k] !== null).length} field(s) — click Apply to save`, 'info', 3500);
    });

    eid('dsFmClear')?.addEventListener('click', () => {
      Object.keys(mappings).forEach(k => delete mappings[k]);
      rerender(filter);
    });

    // One-click cleanup for STALE mapping keys — source fields that no
    // longer exist (deleted since the mapping was saved). Runs tolerate
    // them with warnings; this removes the noise at the source.
    eid('dsFmStaleClean')?.addEventListener('click', () => {
      const live = new Set(srcFields.map(f => f.name));
      const stale = Object.keys(mappings).filter(k => !live.has(k));
      stale.forEach(k => delete mappings[k]);
      showToast(`Removed ${stale.length} stale mapping(s): ${stale.slice(0, 5).join(', ')}${stale.length > 5 ? ', …' : ''} — click Apply to save`, 'info', 4500);
      rerender(eid('dsFmSearch')?.value || '');
    });

    wireInputs();
    loadCrossTargets();   // async; annotates when all connected targets are in

    eid('dsFmSave')?.addEventListener('click', async () => {
      Object.keys(mappings).forEach(k => {
        if (mappings[k] === null) return; // keep explicit exclusions
        const v = (mappings[k] || '').trim();
        // Only strip TRULY empty values. Keep identity mappings (v === k) so
        // that re-opening the modal shows the user their config — otherwise it
        // looks like nothing saved (the previous strip-on-identity behaviour
        // caused exactly the "i saved it but it didn't remember" report).
        if (!v) delete mappings[k];
        else    mappings[k] = v;  // normalize whitespace
      });
      node.fieldMappings    = mappings;
      // Per-target exceptions — persist only when non-empty.
      if (Object.keys(overrides).length) node.fieldMappingOverrides = overrides;
      else delete node.fieldMappingOverrides;
      // Persist the org pair so the next modal open pre-loads both fields lists
      node.fieldMappingOrgs = { src: srcUrl, tgt: tgtUrl };

      const totalMappings = Object.keys(mappings).length;
      window.SFToolkitDebug?.log('transfer', 'info',
        `Field mapping Apply: ${totalMappings} entries on node "${objType}" (profile id=${_editingProfile?.id})`);

      closeModal();
      refreshTree();
      // Auto-persist so users don't have to remember to click the builder's
      // "Save" button afterwards. The Apply button now actually applies.
      try {
        await commitEditingProfile();

        // Verify the round-trip by reading back from chrome.storage.local.
        // If this disagrees with what we just put on the node, we'll know
        // the persistence path is the culprit (vs. the load-on-reopen path).
        let savedCount = -1;
        try {
          const d = await chrome.storage.local.get('sftk_profiles');
          const saved = (d.sftk_profiles || []).find(p => p.id === _editingProfile?.id);
          const savedNode = saved && findNodeMatching(saved.tree, node);
          savedCount = savedNode ? Object.keys(savedNode.fieldMappings || {}).length : -1;
        } catch (_) {}
        window.SFToolkitDebug?.log('transfer', 'info',
          `Field mapping persisted: chrome.storage round-trip shows ${savedCount} entries (expected ${totalMappings})`);

        const remapped = Object.entries(mappings).filter(([k, v]) => v !== null && v && v.trim() && v.trim() !== k).length;
        const excluded = Object.values(mappings).filter(v => v === null).length;
        const identity = totalMappings - remapped - excluded;
        const bits = [];
        if (remapped) bits.push(`${remapped} remapped`);
        if (identity) bits.push(`${identity} identity`);
        if (excluded) bits.push(`${excluded} excluded`);
        showToast(`✓ Field mapping saved${bits.length ? ' (' + bits.join(', ') + ')' : ''}`, 'success', 3500);
      } catch (e) {
        window.SFToolkitDebug?.log('transfer', 'error',
          `Field mapping persist FAILED: ${e?.message || e}`);
        showToast('Field mapping applied but failed to persist: ' + (e?.message || e), 'error', 6000);
      }
    });
  }

  // Walk `tree` looking for a node that points at the same object as `target`.
  // Used by the Apply-handler verification to confirm the storage round-trip
  // actually preserved fieldMappings on the right node. Matches by objectType +
  // child path (best-effort — handles single root + same-type nested cases).
  function findNodeMatching(tree, target) {
    if (!tree || !target) return null;
    const targetType = target.objectType || target.childSObject;
    function walk(n) {
      if (!n) return null;
      if ((n.objectType || n.childSObject) === targetType) return n;
      for (const c of (n.children || [])) {
        const hit = walk(c);
        if (hit) return hit;
      }
      return null;
    }
    return walk(tree);
  }

  function updateCount() {
    const el = eid('dsFmCount');
    if (el) el.textContent = countLabel();
  }

  function wireInputs() {
    const list = eid('dsFmList');
    if (!list) return;
    list.querySelectorAll('.ds-fm-tgt-input').forEach(inp => {
      inp.addEventListener('input', () => {
        const src = inp.dataset.src;
        const val = inp.value.trim();
        if (val) mappings[src] = val; else delete mappings[src];
        inp.classList.toggle('ds-fm-tgt-diff', !!(val && val !== src));
        const wrap  = inp.closest('.ds-fm-tgt-wrap');
        const reset = wrap?.querySelector('.ds-fm-reset-btn');
        if (val && val !== src) {
          if (!reset) {
            const btn = document.createElement('button');
            btn.className = 'ds-fm-reset-btn';
            btn.dataset.reset = src;
            btn.title = 'Reset to source name';
            btn.textContent = '↺';
            btn.addEventListener('click', () => {
              delete mappings[src];
              inp.value = '';
              inp.classList.remove('ds-fm-tgt-diff');
              btn.remove();
              updateCount();
            });
            wrap?.appendChild(btn);
          }
        } else {
          reset?.remove();
        }
        updateCount();
      });
    });
    list.querySelectorAll('.ds-fm-reset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const src = btn.dataset.reset;
        delete mappings[src];
        const inp = list.querySelector(`.ds-fm-tgt-input[data-src="${CSS.escape(src)}"]`);
        if (inp) { inp.value = ''; inp.classList.remove('ds-fm-tgt-diff'); }
        btn.remove();
        updateCount();
      });
    });

    // Skip / re-include toggle
    list.querySelectorAll('.ds-fm-skip-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const src = btn.dataset.skip;
        if (mappings[src] === null) {
          delete mappings[src]; // re-include
        } else {
          mappings[src] = null; // exclude
        }
        const filter = eid('dsFmSearch')?.value || '';
        const listEl = eid('dsFmList');
        if (listEl) listEl.innerHTML = renderRows(filter);
        wireInputs();
        updateCount();
      });
    });
  }

  // ── Initial load ──────────────────────────────────────────────────────────
  showModal(`<div class="ds-modal-header">🔀 Field Mapping — ${esc(objType)}</div>
    <div class="ds-modal-body" style="text-align:center;padding:40px;color:var(--subtext)">
      ${window.sftkCatSm ? sftkCatSm('Loading fields…') : 'Loading…'}
    </div>`);

  // Load source org fields
  if (!srcLoaded) {
    const srcOrg = allOrgs().find(o => o.url === srcUrl) ||
                   (srcUrl === _orgUrl && _sid ? { url: _orgUrl, sid: _sid } : null);
    if (srcOrg) {
      const fields = await loadFields(srcOrg.url, srcOrg.sid);
      if (fields) {
        srcFields = fields; srcLoaded = true;
        node._meta.availableFields = fields; node._meta.fieldsLoaded = true;
      } else {
        srcLoadFailed = true; srcFailWhy = srcOrg.sid ? 'describe' : 'closed';   // describe failed — surface it, don't hang
      }
    } else {
      srcLoadFailed = true; srcFailWhy = 'closed';     // source org not open in any Chrome tab
    }
  }

  // Auto-load target org fields if a target was previously saved
  if (tgtUrl && !tgtLoaded) {
    const tgtOrg = allOrgs().find(o => o.url === tgtUrl);
    if (tgtOrg) {
      const fields = await loadFields(tgtOrg.url, tgtOrg.sid);
      if (fields) { tgtFields = fields; tgtLoaded = true; }
      else { tgtLoadFailed = true; tgtFailWhy = tgtOrg.sid ? 'describe' : 'closed'; }   // keep the org visible + explain, don't silently clear
    } else {
      tgtLoadFailed = true; tgtFailWhy = 'closed';        // org not open in any Chrome tab
    }
  }

  showModal(renderModal());
  wireModal();
}

// ════════════════════════════════════════════════════════════════
// RECORD PICKER MODAL
// ════════════════════════════════════════════════════════════════
async function openRecordPickerModal(pathStr) {
  const node = getNodeByPath(_editingProfile.tree, pathStr);
  if (!node) return;
  const objType = node.objectType || node.childSObject || '';

  // Record picking queries source — uses the profile's sourceOrg, falling
  // back to the initial page session for legacy profiles without orgs set.
  const sess = _builderSession();
  if (!sess.orgUrl || !sess.sid) {
    showModal(`<div class="ds-modal-header">🎯 Pick Records — ${esc(objType)}</div>
      <div class="ds-modal-body" style="padding:24px;color:var(--warning)">
        Set a <strong>Source Org</strong> on this profile first — record picking needs to query the source.
      </div>
      <div class="ds-modal-footer"><button class="ds-btn" data-dsaction="closeModal">Close</button></div>`);
    return;
  }

  // ── Step 1: load describe to get candidate display fields ──────
  showModal(`<div class="ds-modal-header">🎯 Pick Records — ${esc(objType)}</div>
    <div class="ds-modal-body" style="text-align:center;padding:40px;color:var(--subtext)">Loading…</div>`);

  const desc = await describe(objType).catch(() => null);

  // Candidate "display" fields: string/text fields that are readable
  // Prefer Name, then common key fields, then any string field
  const candidateFields = (desc?.fields || [])
    .filter(f => STRING_TYPES.has(f.type) && !f.deprecatedAndHidden && f.name !== 'Id')
    .map(f => ({ name: f.name, label: f.label || f.name }))
    .sort((a, b) => {
      // Preferred fields float to top
      const PREF = ['Name','CaseNumber','Subject','OrderNumber','ContractNumber','Title','AssetName','ProductCode','EventSubtype'];
      const ai = PREF.indexOf(a.name), bi = PREF.indexOf(b.name);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return  1;
      return (a.label).localeCompare(b.label);
    });

  // ── Step 2: pick initial display field ────────────────────────
  // Priority: persisted node.matchField (cross-org identity, lives forever) >
  // transient session pick (_meta._recDisplayField) > best-guess (first
  // candidate, usually Name).
  const defaultField = candidateFields[0]?.name || null;
  let displayField   = node.matchField || node._meta._recDisplayField || defaultField;

  // ── Step 2b: load TARGET describe so the "Match on target" dropdown can
  // be populated. Best effort — if the target session is unavailable, we
  // fall back to a free-text input so the user can still declare the
  // target-side field name manually.
  const allSess  = _buildAllSessions();
  const tgtSess  = _editingProfile?.targetOrg ? _resolveSession(_editingProfile.targetOrg, allSess) : null;
  let tgtCandidates = null;   // null = unavailable (target session missing)
  let tgtFieldNames = null, tgtRelNames = null;   // every field of the object in the target and its relationship names: what a ranked key can be read by there
  if (tgtSess?.sid) {
    try {
      const tgtDesc = await describe(objType, tgtSess.orgUrl, tgtSess.sid);
      if (tgtDesc?.fields?.length) {
        tgtFieldNames = new Set(tgtDesc.fields.map(f => f.name));
        tgtRelNames = new Set(tgtDesc.fields.map(f => f.relationshipName).filter(Boolean));
        tgtCandidates = (tgtDesc.fields || [])
          .filter(f => STRING_TYPES.has(f.type) && !f.deprecatedAndHidden && f.name !== 'Id')
          .map(f => ({ name: f.name, label: f.label || f.name }))
          .sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));
      }
    } catch (_) { /* target describe failed — leave tgtCandidates null */ }
  }

  // Target match field — priority: persisted > field mapping for current
  // displayField > same name as source (auto-corrected at runtime).
  function deriveTgtMatchDefault(srcField) {
    if (node.matchFieldTgt)                                                                return node.matchFieldTgt;
    if (node.fieldMappings?.[srcField] && node.fieldMappings[srcField] !== null)           return node.fieldMappings[srcField];
    return srcField;
  }
  let tgtMatchField = deriveTgtMatchDefault(displayField);

  // ── M3a — per-node Matching config state ──────────────────────────────
  // node.matching { strategy, fields[≤4], normalize } is the new cross-org
  // identity config; sftkMatchingFromNode supplies the legacy single-field
  // fallback. node.matchField is kept in sync (first component) for
  // back-compat with anything that still reads it.
  const initialMatching = sftkMatchingFromNode(node);
  let matchStrategy  = initialMatching.strategy;
  let matchFields    = [...initialMatching.fields];
  let matchNormalize = {
    caseFold: false, trim: false, collapseWs: false, emailLower: false, phoneDigits: false,
    ...(initialMatching.normalize || {})
  };
  // W1 — per-node upsert rides the external-Id key. Session state mirrors
  // node.upsert; persisted on Apply alongside the matching config.
  // A rule that was never set is shown, and checked live, with what the scan really uses for it (an exact
  // comparison): Apply saves no rule the user did not touch, so nothing else may be on screen (QA 1.1 #5/#11).
  // The forgiving start of a new rule (owner 2026-11-20) happens at the first field the user picks - see the
  // [data-mq-field] handler - where it is saved in the same step. A saved key keeps exactly what it was saved with.
  // An object the legacy field does not exist on (Case, Task, CaseComment: no Name) starts from the key the scan
  // falls back to, not from a Name it does not have (QA 1.1 #15).
  {
    const seed = bldMatchSeedNoName(desc && desc.fields, node, (typeof sftkMatchingFallback === 'function') ? sftkMatchingFallback : null);
    if (seed) {
      matchStrategy  = seed.strategy;
      matchFields    = [...seed.fields];
      matchNormalize = { caseFold: false, trim: false, collapseWs: false, emailLower: false, phoneDigits: false, ...(seed.normalize || {}) };
    } else if (!node.matching && !node.matchField && defaultField && !((desc && desc.fields) || []).some(f => f && f.name === 'Name') && ((desc && desc.fields) || []).length) {
      matchFields = [defaultField];
    }
  }
  let upsertOn = !!(node.upsert && node.upsert.field);
  // Most specific first (user 2026-10-23): a composite key that falls back to the fields a record
  // has (sftkTieredPairs). A NEW composite key starts with it on; a saved one keeps its own choice.
  let matchTiered = initialMatching.tiered === true;
  // The key in the user's words: field labels, not API names ("Account Name + ID Number + Email").
  const matchLabelOf = f => { const x = candidateFields.find(y => y.name === f); return x ? (x.label || f) : f; };
  const matchReadsAs = (fields, tiered) => (typeof sftkMatchingReadsAs === 'function') ? sftkMatchingReadsAs((fields || []).map(matchLabelOf), tiered) : { key: (fields || []).join(' + '), how: '' };
  if (node.matching?.fields?.[0]) displayField = node.matching.fields[0];
  // External-ID candidates from the source describe. The user's orgs may
  // have NONE — the strategy stays visible (greyed) with a Setup hint.
  const extIdCandidates = (desc?.fields || [])
    .filter(f => (f.externalId === true || f.unique === true) && f.name !== 'Id' && f.type !== 'id')
    .map(f => ({ name: f.name, label: f.label || f.name, ext: f.externalId === true }));
  // M3b — analyzer state: cached results survive search-driven re-renders.
  let matchTestHtml    = '';
  // The Matching fold as the user left it; null = the default (open until the key is configured).
  // Every change inside the fold re-renders the modal, and the re-render folded it (user 2026-10-23:
  // "when selecting one of the options in the radio buttons it will minimize the section").
  let matchFoldOpen    = null;
  let matchSuggestOpen = false;
  // the live result of the rule on screen ({ sig, html }), and the folds as the user left them
  let matchLive = null, matchLiveSeq = 0, matchLiveTimer = null, matchLiveShown = null;
  let matchMoreOpen = false, matchFineOpen = false;
  const gradeCache     = new Map();   // suggestion sig → rendered mini-grade
  // 💡 Suggestions of a chosen depth (user 2026-10-23): 1 field = how many records hold it in
  // both orgs; 2–4 = the name plus the best other fields, most specific first.
  let matchSuggestDepth = matchStrategy === 'composite' ? Math.min(4, Math.max(1, matchFields.length)) : 1;
  const _suggestionsAt = n => {
    const list = (typeof sftkMatchSuggestionsOfDepth === 'function') ? sftkMatchSuggestionsOfDepth(desc?.fields || [], n, {}) : [];
    return (list.length || n > 1) ? list : _matchSuggestionsFromDescribe(desc);
  };
  let suggestions      = _suggestionsAt(matchSuggestDepth);
  // 2026-12-11: the list is ONE ranking of the records of both orgs (sftkRankMatchKeys, the ranking of the parents'
  // window) - the first 2,000 records of each org are read once for the window and every depth is measured on them.
  // The list built from the fields themselves (above) is shown only when the records cannot be read or hold nothing
  // to measure, and the list says so.
  let matchRankInfo = null;   // what the list on screen is: null | { state: 'reading' | 'ranked' | 'schema', ... } (bldRankNotes)
  let _rankSample = null, _rankSeq = 0;
  const _rankErr = e => (typeof sftkFriendlyError === 'function') ? sftkFriendlyError(e?.message || String(e)).message : String(e?.message || e);
  const _rankRead = () => _rankSample || (_rankSample = (async () => {
    const tgtUrl = _editingProfile?.targetOrg || '';
    // the sessions as they are NOW: an org opened (or signed in again) after this window was opened is read too
    const _now = async (url, held) => { if (!url || typeof getOrgSession !== 'function') return held; try { const s = await getOrgSession(url); return s?.sid ? s : held; } catch (_) { return held; } };
    const sS = await _now(_editingProfile?.sourceOrg || '', sess), tS = await _now(tgtUrl, tgtSess);
    if (tS?.sid && !tgtFieldNames) {
      try { const td = await describe(objType, tS.orgUrl, tS.sid); if (td?.fields?.length) { tgtFieldNames = new Set(td.fields.map(f => f.name)); tgtRelNames = new Set(td.fields.map(f => f.relationshipName).filter(Boolean)); } } catch (_) { /* measured without the target's field list */ }
    }
    const fm = (tgtUrl && node.fieldMappingOverrides && typeof sftkResolveMappings === 'function')
      ? sftkResolveMappings(node.fieldMappings, node.fieldMappingOverrides, _orgKey(tgtUrl)) : (node.fieldMappings || {});
    const tName = f => (fm[f] !== null && fm[f] !== undefined && fm[f] !== '') ? fm[f] : f;
    // a field the target does not hold cannot match a record there: it is not measured
    const inTgt = c => !tgtFieldNames || (c.name.includes('.') ? tgtRelNames.has(c.name.split('.')[0]) : tgtFieldNames.has(tName(c.name)));
    let cands = sftkCandidatesToMeasure(sftkMatchKeyCandidates(desc?.fields || []).filter(inTgt), 30, 6);   // room for the lookups by name: they sort last
    if (!cands.length) throw new Error('no field of this object can be part of a key');
    let src;
    try { src = await sftkMatchSampleRead(objType, sS, cands.map(c => c.name)); }
    catch (e) {
      // a record it points at that has no Name refuses the whole read: once more with the object's own fields
      const own = cands.filter(c => !c.name.includes('.'));
      if (!own.length || own.length === cands.length) throw e;
      cands = own;
      src = await sftkMatchSampleRead(objType, sS, cands.map(c => c.name));
    }
    let tgt = [], tgtErr = '';
    if (!tgtUrl) tgtErr = 'no target org is set on this deployment — pick one to measure both orgs';
    else if (!tS?.sid) tgtErr = `${orgLabel(tgtUrl)} is not open — open it in a Chrome tab, then close this list and open it again (💡 Try another rule) to measure both orgs`;
    else try { tgt = sftkRecordsAs(await sftkMatchSampleRead(objType, tS, cands.map(c => tName(c.name))), cands.map(c => [c.name, tName(c.name)])); }
    catch (e) { tgtErr = `${orgLabel(tgtUrl)} could not be read (${_rankErr(e)}) — check that this user may read ${objType} there, then close this list and open it again (💡 Try another rule)`; }
    if (tgtErr) _rankSample = null;   // a target that was not read is tried again the next time the list is opened
    return { cands, src, tgt, tgtErr, tgtUrl };
  })().catch(e => { _rankSample = null; throw e; }));
  // QA sweep 2026-08-10 — grading concurrency lives at MODAL scope, not
  // render scope: re-renders create new closures, and per-render guards let
  // two auto-grade loops issue duplicate live-org queries.
  const gradeInFlight  = new Map();   // sig → in-flight promise (dedupe)
  const gradeFailed    = new Set();   // sigs whose grade errored — retryable
  let _autoGradeActive = false;
  let _autoGradeAgain  = false;   // the depth changed while a grade loop ran: run once more for the new list
  const gradeReset = () => {
    gradeCache.clear(); gradeInFlight.clear(); gradeFailed.clear();
    // Scores without their evidence panels would still paint badges.
    suggestions.forEach(s => { if (s.ranked) s.score = s.rankScore; else delete s.score; });   // a ranked row keeps the ranking's score
  };

  // [key, label, what it forgives — one example each (user 2026-10-24: "no help text on these with examples")]
  const NORM_OPTS = [
    ['caseFold',    'Ignore case',         'ACME Ltd and acme ltd are the same value'],
    ['trim',        'Trim spaces',         '" Acme Ltd " and "Acme Ltd" are the same value (spaces at the ends)'],
    ['collapseWs',  'Collapse whitespace', '"Acme   Ltd" and "Acme Ltd" are the same value (runs of spaces, tabs, line breaks inside)'],
    ['emailLower',  'Lowercase emails',    'Dana@Acme.COM and dana@acme.com are the same value (e-mail fields only)'],
    ['phoneDigits', 'Digits-only phones',  '+972 (3) 555-1234 and 035551234 are the same value (phone fields only)']
  ];

  // Write the current Matching UI state onto the node. Legacy consumers keep
  // working: node.matchField mirrors the first key component.
  function persistMatching() {
    const fields = matchFields.filter(Boolean).slice(0, 4);
    if (!fields.length) fields.push(displayField || 'Name');
    node.matching = { strategy: matchStrategy, fields, normalize: { ...matchNormalize }, ...(matchStrategy === 'composite' && matchTiered ? { tiered: true } : {}) };
    node.matchField = fields[0];
    node._meta._recDisplayField = fields[0];
    // Composite/external-ID target-side names derive from the Field Mapping;
    // an explicit single-field target pick only applies to 'field' strategy.
    if (matchStrategy !== 'field') node.matchFieldTgt = null;
    // W1 — per-node upsert rides the external-Id key: config follows the
    // CURRENT key field, and leaving the externalId strategy clears it (an
    // upsert without an external Id is not a thing Salesforce can run).
    if (upsertOn && matchStrategy === 'externalId' && fields[0]) {
      node.upsert = { field: fields[0] };
    } else {
      delete node.upsert;
    }
  }

  // ── Step 3: query helper — fetches records using current displayField ─
  let records = [];
  let queryError = null;
  let selected   = new Set(node.recordIds || []);

  // Source IDs partitioned by their live state in target. Drawn from
  // `profile.lastScan` (set by runDiffScan), which queries both orgs
  // and is the source of truth for "what's actually there". Falls back
  // to the older history-derived `deployedIds` (cumulative successful
  // run history) for profiles that haven't been scanned yet.
  // A scan is "fresh" only when the profile's CURRENT object + org pair
  // matches what the scan was run against — protects against showing
  // stale state after the user changes orgs in the builder.
  // CHILD nodes read their OWN scan bucket — Transfer v2 stores per-node
  // results at lastScan.children[pathKey]. The old gate compared the
  // ROOT-shaped lastScan's objectType against the child's, which can never
  // match, so every child picker silently showed NO target comparison
  // (user report 2026-08-04: "doesn't pick child records correctly when
  // compared to another org"). A child bucket counts as fresh only while
  // its rootRunAt matches the current root scan (same staleness rule the
  // reconcile sections apply).
  const isRootPick = !String(pathStr || '').length;
  const rootScan   = _editingProfile?.lastScan;
  const liveScan   = isRootPick ? rootScan : (rootScan?.children || {})[pathStr];
  const scanFresh = !!(
    liveScan &&
    liveScan.status     === 'success' &&
    liveScan.objectType === objType &&
    (!liveScan.sourceOrg || liveScan.sourceOrg === _editingProfile?.sourceOrg) &&
    (!liveScan.targetOrg || liveScan.targetOrg === _editingProfile?.targetOrg) &&
    (isRootPick || liveScan.rootRunAt === rootScan?.runAt)
  );
  const idsMissingInTarget = new Set();  // source-only — need to deploy
  const idsInSync          = new Set();  // present in both, no drift
  const idsFileMiss        = new Set();  // 📎 field-identical but files missing in target
  const idsDrift           = new Set();  // present in both, fields differ
  // Drift→target-Id map so the click-to-expand can fetch from BOTH orgs.
  // Source Id alone (idsDrift) isn't enough — we need the matching target Id
  // to query the target record's compareField values.
  const driftTargetId      = new Map();  // sourceId → { targetId, matchKey }
  const nearMissById       = new Map();  // sourceId → { targetId, reason } (≈ near matches)
  if (scanFresh) {
    for (const r of (liveScan.missingInTarget || [])) {
      if (!r.sourceId) continue;
      idsMissingInTarget.add(r.sourceId);
      if (r.nearMiss) nearMissById.set(r.sourceId, r.nearMiss);
    }
    for (const r of (liveScan.identical       || [])) if (r.sourceId) idsInSync.add(r.sourceId);
    // 📎 Files gate the sync verdict HERE too (QA sweep 2026-08-11): a
    // field-identical record whose files haven't reached the target must
    // not read "no action needed", be hidden by Hide in-sync, or vanish
    // from Only needs-deploy.
    if (liveScan.fileDrift && !liveScan.fileDrift.error) {
      // driftIds is the FULL list; rows is a 200-row display slice — a
      // record cut by the slice must not downgrade to "🟢 in sync"
      // (QA sweep 2026-08-16). rows fallback covers pre-driftIds scans.
      for (const id of (liveScan.fileDrift.driftIds
          || (liveScan.fileDrift.rows || []).map(r => r.sourceId))) {
        if (id) idsFileMiss.add(id);
      }
    }
    for (const r of (liveScan.changed         || [])) {
      if (r.sourceId) {
        idsDrift.add(r.sourceId);
        if (r.targetId) driftTargetId.set(r.sourceId, { targetId: r.targetId, matchKey: r.matchKey, fields: r.fields || [] });
      }
    }
  }
  // Legacy history-derived "deployed" set — only used when no live scan
  // exists yet. Once the user clicks 🔍 Refresh diff, this is superseded.
  const deployedIds = new Set();
  if (!scanFresh && _editingProfile?.id) {
    for (const h of _history) {
      if (h.profileId !== _editingProfile.id) continue;
      if (h.tgtOrgUrl && _editingProfile.targetOrg && h.tgtOrgUrl !== _editingProfile.targetOrg) continue;
      const s = h.summary?.[objType];
      if (s && Array.isArray(s.transferredSourceIds)) {
        for (const id of s.transferredSourceIds) deployedIds.add(id);
      }
    }
  }
  let hideDeployed   = false;   // user-toggleable filter — hides in-sync rows
  let showOnlyTodo   = false;   // user-toggleable filter — shows ONLY missing+drift rows (Phase 2.5)

  // W3 (user 2026-08-05: "when we pick sub records we need to be able to
  // pick them like you pick lookup field records") — a CHILD picker whose
  // parent has hand-picked records scopes its list to THOSE parents' children
  // (the run is scoped identically, so anything else invites the silent-drop
  // trap) and groups rows under each parent with a per-parent select-all.
  const pickerParentNode  = !isRootPick ? getNodeByPath(_editingProfile.tree, String(pathStr).split('.').slice(0, -1).join('.')) : null;
  const pickerParentPicks = (pickerParentNode && Array.isArray(pickerParentNode.recordIds) && pickerParentNode.recordIds.length && node.field)
    ? pickerParentNode.recordIds.filter(Boolean) : null;
  let parentLabelById = new Map();   // parent Id → display label (best effort)

  // Pagination (user 2026-08-11: "hide in-sync is not checked — so why won't
  // they show?" — records past the first page were never FETCHED, which read
  // as a filter bug). OFFSET pages preserve the alphabetical ordering; SOQL
  // caps OFFSET at 2000, so the view tops out at 2,200 rows with the cap
  // said out loud.
  let recordsMore    = false;   // last page was full → more likely exist
  let recordsAtCap   = false;   // SOQL OFFSET ceiling reached
  let fetchedOffset  = 0;       // raw rows FETCHED (not kept) — OFFSET must
                                // advance by this, or a dedup-dropped row
                                // shifts every later page (QA 2026-08-16)
  async function fetchRecords(append) {
    const fld  = displayField && displayField !== 'Id' ? displayField : null;
    const linkSel = pickerParentPicks ? `,${node.field}` : '';
    const scopeW  = pickerParentPicks ? `${node.field} IN (${pickerParentPicks.map(id => `'${id}'`).join(',')})` : '';
    const w = [node.where, scopeW].filter(Boolean).map(x => `(${x})`).join(' AND ');
    const offset = append ? fetchedOffset : 0;
    // `,Id` tiebreaker: the display field (usually Name) is NOT unique, and
    // Salesforce guarantees no tie order across separate queries — without a
    // unique final sort key, OFFSET pages can re-serve or skip rows on ties
    // (QA sweep 2026-08-16).
    const soql = `SELECT Id${fld ? `,${fld}` : ''}${linkSel} FROM ${objType}${w ? ' WHERE ' + w : ''} ORDER BY ${pickerParentPicks ? node.field + ',' : ''}${fld ? `${fld},Id` : 'Id'} LIMIT 200${offset ? ` OFFSET ${offset}` : ''}`;
    const res  = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, query: soql });
    queryError = res.error || null;
    if (res.error && append) {
      // A failed Load-more must not erase the pagination state — keeping
      // recordsMore lets the button render again as a retry path instead of
      // the footer asserting "All N loaded" over a partial list.
      return;
    }
    const page = res.error ? [] : (res.records || []);
    if (append) {
      fetchedOffset += page.length;
      const seen = new Set(records.map(r => r.Id));
      records = records.concat(page.filter(r => !seen.has(r.Id)));   // concurrent-DML dup guard
    } else {
      fetchedOffset = page.length;
      records = page;
    }
    recordsAtCap = !res.error && page.length === 200 && fetchedOffset > 2000;
    recordsMore  = !res.error && page.length === 200 && !recordsAtCap;
  }

  await fetchRecords();

  // "Only needs-deploy" must show the records that need deploying — not the
  // ones that happen to sit in the first pages (user 2026-09-22: the one
  // changed Account was past row 400, so the filter showed nothing). The
  // scan knows their Ids; fetch them by Id and merge them into the list.
  let todoLoaded = false, todoNote = '';
  async function fetchTodoRecords() {
    const want = [...new Set([...idsMissingInTarget, ...idsDrift, ...idsFileMiss])];
    const have = new Set(records.map(r => r.Id));
    const missing = want.filter(id => !have.has(id));
    const CAP = 2000;
    const fld  = displayField && displayField !== 'Id' ? displayField : null;
    const linkSel = pickerParentPicks ? `,${node.field}` : '';
    const scopeW  = pickerParentPicks ? `${node.field} IN (${pickerParentPicks.map(id => `'${id}'`).join(',')})` : '';
    const w = [node.where, scopeW].filter(Boolean).map(x => `(${x})`).join(' AND ');
    let got = 0, failed = null;
    for (let i = 0; i < Math.min(missing.length, CAP); i += 200) {
      const ids = missing.slice(i, i + 200);
      const soql = `SELECT Id${fld ? `,${fld}` : ''}${linkSel} FROM ${objType} WHERE Id IN (${ids.map(id => `'${id}'`).join(',')})${w ? ` AND ${w}` : ''}`;
      const res = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, query: soql });
      if (res?.error) { failed = res.error; break; }
      const page = (res.records || []).filter(r => !have.has(r.Id));
      page.forEach(r => have.add(r.Id));
      records = records.concat(page); got += page.length;
    }
    todoLoaded = true;
    todoNote = failed
      ? `⚠ Could not load the needs-deploy records by Id: ${failed}`
      : `${want.length.toLocaleString('en-US')} record(s) need deploying according to the scan${got ? ` — ${got.toLocaleString('en-US')} loaded by Id` : ''}${missing.length > CAP ? ` (the first ${CAP.toLocaleString('en-US')} of ${missing.length.toLocaleString('en-US')} missing from the pages; narrow with a WHERE filter for the rest)` : ''}.`;
  }
  // A run or a rollback after this scan means these badges are stale. The
  // builder edits a copy, so the refresh writes to the saved deployment and
  // the picker reopens on the new scan.
  const staleRun  = scanFresh ? (() => { try { return sftkScanStaleRun(_history, _editingProfile, rootScan?.runAt); } catch (_) { return null; } })() : null;
  const canRescan = !!(staleRun && _profiles.some(x => x.id === _editingProfile?.id));

  // Parent display labels for the group headers — best effort, ids on failure.
  if (pickerParentPicks) {
    try {
      const pObj = pickerParentNode.objectType || pickerParentNode.childSObject;
      const pFld = pickerParentNode.matchField || 'Name';
      const pr = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid,
        query: `SELECT Id,${pFld} FROM ${pObj} WHERE Id IN (${pickerParentPicks.map(id => `'${id}'`).join(',')})` });
      for (const r of (pr?.records || [])) parentLabelById.set(r.Id, String(r[pFld] ?? r.Id));
    } catch (_) { /* headers fall back to raw ids */ }
  }

  // ── Render helpers ────────────────────────────────────────────
  function noteHtml() {
    return selected.size > 0
      ? `<strong>${selected.size}</strong> record${selected.size !== 1 ? 's' : ''} selected — only these will be transferred`
      : 'No records selected — WHERE filter (or all records) will be used';
  }

  function fieldOptions() {
    return candidateFields.map(f =>
      `<option value="${esc(f.name)}" ${displayField === f.name ? 'selected' : ''}>${esc(f.label)} (${esc(f.name)})</option>`
    ).join('');
  }

  // ── M3a — Matching section (strategy + fields + normalization) ────────
  function matchCfgHtml() {
    const extNames = new Set(extIdCandidates.map(f => f.name));
    const all = [...candidateFields];
    for (const x of extIdCandidates) if (!all.some(f => f.name === x.name)) all.push({ name: x.name, label: x.label });
    const cur = (matchFields.filter(Boolean).length ? matchFields.filter(Boolean) : [displayField || 'Name']).slice(0, 4);
    const optsFor = (val, i) => {
      const used = new Set(cur.filter((f, j) => j !== i));
      return all.filter(f => !used.has(f.name)).map(f => `<option value="${esc(f.name)}" ${val === f.name ? 'selected' : ''}>${esc(f.label)} (${esc(f.name)})${extNames.has(f.name) ? ' — unique ID' : ''}</option>`).join('')
        + (val && val !== 'Id' && !all.some(f => f.name === val) ? `<option value="${esc(val)}" selected>${esc(val)} — a related record's field</option>` : '');
    };
    const sel = (f, i) => `<select class="ds-select ds-select-sm ds-mq-sel" data-mq-field="${i}" aria-label="Field ${i + 1} of the rule">
        ${i > 0 ? '<option value="">— remove this field —</option>' : `<option value="Id" ${f === 'Id' ? 'selected' : ''}>Id (never the same in two orgs)</option>`}
        ${optsFor(f, i)}
      </select>`;
    const add = cur.length < 4 ? `<select class="ds-select ds-select-sm ds-mq-sel ds-mq-add" data-mq-field="${cur.length}" aria-label="Add a field to the rule">
        <option value="">+ and the same…</option>${optsFor('', cur.length)}
      </select>` : '';
    const normCount = NORM_OPTS.filter(([k]) => matchNormalize[k]).length;
    const emptyQ = cur.length > 1 ? `
        <div class="ds-mq-empty" role="radiogroup" aria-label="A record that leaves a later field empty">
          <span>A record with no <strong>${esc(cur.slice(1).map(matchLabelOf).join(' or '))}</strong>: match it by <strong>${esc(matchLabelOf(cur[0]))}</strong> alone?</span>
          <label><input type="radio" name="dsMqTiered" value="1" ${matchTiered ? 'checked' : ''}> Yes</label>
          <label><input type="radio" name="dsMqTiered" value="0" ${matchTiered ? '' : 'checked'}> No — every field must be filled</label>
        </div>` : '';
    // what only some rules need
    const more = [];
    if (matchStrategy === 'field') more.push(`
          <div class="ds-mq-more-row"><span>In the target this field is called</span>
            ${tgtCandidates && tgtCandidates.length
              ? `<select id="dsRecTgtMatchField" class="ds-select ds-select-sm" title="Only when the field has another API name in the target org">
                  <option value="Id" ${tgtMatchField === 'Id' ? 'selected' : ''}>Id</option>
                  ${tgtCandidates.map(f => `<option value="${esc(f.name)}" ${tgtMatchField === f.name ? 'selected' : ''}>${esc(f.label)} (${esc(f.name)})</option>`).join('')}
                 </select>`
              : `<input id="dsRecTgtMatchField" class="ds-input ds-input-sm" value="${esc(tgtMatchField)}" placeholder="${esc(displayField)}" title="Open the target org in a Chrome tab to pick from a list">`}
          </div>`);
    if (matchStrategy === 'externalId') more.push(`
          <label class="ds-mq-more-row" title="A record whose ID already exists in the target is updated in place; only new IDs are created. Without this, running the deployment twice creates the records twice.">
            <input type="checkbox" id="dsMatchUpsert" ${upsertOn ? 'checked' : ''}>
            <span><strong>Update instead of duplicate</strong> — a second run updates the records the first run created (Salesforce upsert on this ID)</span>
          </label>`);
    {
      // the field names the rule resolves to in every target (user 2026-07-26: "what will happen if the target
      // field is different on two orgs?")
      const tgts = (typeof profileTargets === 'function') ? profileTargets(_editingProfile) : [];
      if (tgts.length >= 2) {
        const m2 = sftkMatchingFromNode(node);
        more.push(`<div class="ds-mq-more-row ds-mq-pertgt"><strong>The rule in each target</strong>
            ${tgts.map(u => {
              const k = _orgKey(u);
              const hasOv = !!(node.fieldMappingOverrides && node.fieldMappingOverrides[k]);
              const nodeT = (hasOv && typeof sftkResolveMappings === 'function')
                ? { ...node, fieldMappings: sftkResolveMappings(node.fieldMappings, node.fieldMappingOverrides, k) }
                : node;
              return `<span>${esc(orgLabel(u))}: <strong>${esc(sftkMatchingTgtFields(nodeT, m2).join(' + '))}</strong>${hasOv ? ' <span title="This org has its own field-mapping exceptions">🎯</span>' : ''}</span>`;
            }).join('')}
          </div>`);
      }
    }
    return `
      <div class="ds-match-cfg ds-mq">
        <div class="ds-mq-q">How do we know a record is already in the target?</div>
        <div class="ds-mq-sentence">
          <span class="ds-mq-w">It has the same</span>
          ${cur.map((f, i) => (i ? '<span class="ds-mq-w">and the same</span>' : '') + sel(f, i)).join('')}
          ${add}
        </div>
        <div id="dsMatchLive" class="ds-mq-live" aria-live="polite">${matchLive ? matchLive.html : ''}</div>
        ${emptyQ}
        <div class="ds-mq-opts">
          <label class="ds-mq-switch" title="Applied to both sides before comparing. Example: “ACME Ltd ” and “acme ltd” are the same value.">
            <input type="checkbox" id="dsMqForgive" ${normCount ? 'checked' : ''}>
            <span><strong>Ignore small differences</strong> — capitals, extra spaces, phone punctuation</span>
          </label>
          <details class="ds-mq-fine" ${matchFineOpen ? 'open' : ''}>
            <summary>fine-tune${normCount && normCount < NORM_OPTS.length ? ` · ${normCount} of ${NORM_OPTS.length} on` : ''}</summary>
            <div class="ds-match-norm-row">
              ${NORM_OPTS.map(([k, lbl, ex]) => `<label title="${esc(ex)}"><input type="checkbox" data-match-norm="${esc(k)}" ${matchNormalize[k] ? 'checked' : ''}> ${lbl}</label>`).join('')}
            </div>
          </details>
        </div>
        ${more.length ? `<details class="ds-mq-more" ${matchMoreOpen ? 'open' : ''}><summary>More options</summary>${more.join('')}</details>` : ''}
        <div class="ds-mq-foot">
          <button class="ds-btn ds-btn-xs" id="dsMatchSuggestBtn" title="Other rules for this object, each checked against the live data of both orgs">💡 Try another rule</button>
          <button class="ds-btn ds-btn-xs" id="dsMatchTestBtn" title="The numbers behind the result above, for the source and every target: how many records hold a value, how many are unique">📊 Full report</button>
        </div>
        <div id="dsMatchTestResults">${matchTestHtml}</div>
        <div id="dsMatchSuggestBox" style="display:${matchSuggestOpen ? 'block' : 'none'};margin-top:6px">${matchSuggestOpen ? suggestListHtml() : ''}</div>
      </div>`;
  }

  // Plain-language score math (user 2026-08-11: "explain to the user how the
  // algorithm is calculating the percentage") — ONE shared explainer, shown
  // under both the 💡 grades and the 🧪 analysis. Collapsible so it teaches
  // without burying the numbers.
  function _matchScoreHelp() {
    return `<details class="ds-subtext" style="font-size:11px;margin-top:6px">
      <summary style="cursor:pointer">ⓘ How the match score is calculated</summary>
      <div style="margin-top:4px;line-height:1.55">
        For every org, two numbers are measured from that org's <strong>live data</strong> (not the schema):<br>
        · <strong>populated %</strong> — how many records have a value in the key field(s). A blank key can never match anything.<br>
        · <strong>unique %</strong> — of the populated records, how many hold a value no other record shares. A duplicated value is a coin flip, not an identity.<br>
        The org's score is <strong>populated % × unique %</strong> — both must be high: 100% populated but 50% unique still mis-matches half the org.
        A candidate's overall score is the <strong>lowest org's score</strong>, because matching runs in every org — a key that's blank or duplicated in ONE org will mis-match there no matter how clean it looks elsewhere.
        <strong>100/100</strong> means: every record has a value and no two records share it, in every graded org.
        The ★ best key badge only appears at 60+ — "least bad of the candidates" is not a recommendation.
        Normalize options (ignore case, trim spaces…) are applied <em>before</em> counting, so the score reflects the key exactly as the scan and every run will use it.<br>
        <strong>Do more fields make matching better?</strong> Only up to uniqueness. Each field multiplies distinctiveness — but the key IS the record's identity, so a key field that <em>drifts</em> between orgs stops the records from matching at all: instead of honest yellow "changed" drift you get a phantom missing + extra pair. Past 100% unique, an extra field adds zero matching power and one more way to break (blanks, formatting, drift). Rule of thumb: the FEWEST <em>stable</em> fields that reach uniqueness — External ID first, then a stable business key, composites only where identity genuinely spans fields (junction parent pairs, Name + Email).
      </div>
    </details>`;
  }

  // M3b — ranked suggestion rows; mini-grades are computed lazily per row
  // (never auto-run N analyses — API cost).
  function suggestListHtml() {
    const ri = matchRankInfo || {};
    const byRecords = ri.state === 'ranked' || ri.state === 'reading';
    const rankNotes = bldRankNotes(ri, { obj: objType, src: orgLabel(_editingProfile?.sourceOrg || '') }).map(t => `<div class="ds-subtext ds-match-rank-note" style="font-size:11.5px;margin-bottom:4px">${esc(t)}</div>`).join('');
    const depthRow = `<div class="ds-match-depth" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;margin-bottom:6px">
        <span class="ds-rec-display-lbl">How many fields in the key?</span>
        ${[1, 2, 3, 4].map(n => `<label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer"><input type="radio" name="dsMatchDepth" data-match-depth="${n}" ${n === matchSuggestDepth ? 'checked' : ''}> ${n}</label>`).join('')}
        <span class="ds-subtext" style="font-size:11px">${byRecords ? (matchSuggestDepth === 1 ? 'one field: the fields that name the most records alone' : 'the fields that together name more records alone than any fewer of them') : matchSuggestDepth === 1 ? 'one field: how many records hold a value for it, in both orgs' : 'the name first, then the fields that tell records apart — most specific first'}</span>
      </div>${rankNotes}`;
    if (ri.state === 'reading') return depthRow + `<div class="ds-subtext" style="font-size:12px"><span class="ds-mq-spin" style="display:inline-block;vertical-align:-2px" aria-hidden="true"></span> Reading ${esc(objType)} in both orgs and measuring every key…</div>`;
    if (!suggestions.length) return depthRow + `<div class="ds-subtext" style="font-size:12px">No key of ${matchSuggestDepth} field${matchSuggestDepth === 1 ? '' : 's'} can be built from this object's schema.</div>`;
    // one compact row per candidate (user 2026-11-08: "זה מאוד לא ברור"): the key, its score, a short reason, the
    // two buttons; the grade's detail under it. A reason the whole list shares (the depth sentence) is said once above.
    const shortWhy = s => { const w = String(s.why || ''); const n = Object.keys(s.normalize || {}).some(k => s.normalize[k]); return (w.length <= 44 ? w : '') + (n ? (w.length <= 44 ? ' · ' : '') + 'normalized' : ''); };
    return depthRow + `<table class="ds-match-sug"><thead><tr><th>Key</th><th>Score</th><th>Why</th><th></th></tr></thead><tbody>
      ${suggestions.map(s => `
        <tr class="ds-match-suggest-row" data-sig="${esc(s.sig)}">
          <td><strong>${esc(matchReadsAs(s.fields, false).key)}</strong>${s.tiered ? ' <span class="ds-subtext ds-match-sug-tier" title="A record that leaves a later field empty is matched by the fields it has">most specific first</span>' : ''}</td>
          <td><span data-match-score="${esc(s.sig)}"></span></td>
          <td class="ds-subtext">${esc(shortWhy(s))}</td>
          <td class="ds-match-sug-acts"><button class="ds-btn ds-btn-xs" data-match-adopt="${esc(s.sig)}" title="Use this as the matching config">Use</button> <button class="ds-btn ds-btn-xs" data-match-grade="${esc(s.sig)}" title="Run the key-quality analysis for this candidate (queries both orgs)">Grade</button></td>
        </tr>
        <tr class="ds-match-sug-detail"><td colspan="4"><div data-match-grade-out="${esc(s.sig)}">${gradeCache.get(s.sig) || ''}</div></td></tr>`).join('')}
    </tbody></table>${(() => {
      const tgts = (typeof profileTargets === 'function') ? (profileTargets(_editingProfile) || []).filter(Boolean) : [];
      return tgts.length > 1
        ? (ri.state === 'ranked'
          ? `<div class="ds-subtext" style="font-size:11px;margin-top:4px">The list is ranked on the source and ${esc(orgLabel(ri.tgtUrl || '') || 'the first target')}. Grade on a row reads the other ${tgts.length - 1 === 1 ? 'target' : `${tgts.length - 1} targets`} too: a weaker one lowers the score of that row.</div>`
          : `<div class="ds-subtext" style="font-size:11px;margin-top:4px">Each grade covers the source + all ${tgts.length} targets — the score is the WORST org's, so one weak org drags the ★ away from a key that only looks good somewhere.</div>`)
        : '';
    })()}${_matchScoreHelp()}`;
  }

  function renderModal(filter = '') {
    const lc   = filter.toLowerCase();
    let list = records;
    if (filter) {
      list = list.filter(r => {
        const val = (r[displayField] || r.Id || '').toLowerCase();
        return val.includes(lc) || r.Id.toLowerCase().includes(lc);
      });
    }
    // "Hide in-sync" filter — when a live diff exists, hide records that
    // match between source and target. Falls back to legacy history-derived
    // "deployed" filter for unscanned profiles.
    // 📎 file-drifted records are NOT "in sync" — Hide in-sync keeps them.
    const hideSet = scanFresh
      ? new Set([...idsInSync].filter(id => !idsFileMiss.has(id)))
      : deployedIds;
    if (hideDeployed && hideSet.size) {
      list = list.filter(r => !hideSet.has(r.Id));
    }
    // "Show only needs-deploy" filter — inverse of Hide in-sync. Shows ONLY
    // records badged missing-in-target or drift. Only meaningful with a fresh
    // live diff; without one, falls back to "anything not previously deployed".
    if (showOnlyTodo) {
      if (scanFresh) {
        list = list.filter(r => idsMissingInTarget.has(r.Id) || idsDrift.has(r.Id) || idsFileMiss.has(r.Id));
      } else {
        list = list.filter(r => !deployedIds.has(r.Id));
      }
    }

    return `
      <div class="ds-modal-header">🎯 Pick Records — <strong>${esc(objType)}</strong></div>
      <div class="ds-modal-body ds-picker-body">

        <!-- M3a — Matching section: strategy (single/composite/external ID) +
             normalization toggles + M3b key-quality analyzer. Drives what's
             displayed AND how records match across orgs (Salesforce IDs
             differ between orgs, so a non-Id key is the cross-org identity). -->
        ${(() => {
          // The Matching block grew a lot of legitimate height (help text,
          // score explainer, per-target grading) and starved the record list
          // to ~1 visible row (user 2026-08-13: "this page doesn't have
          // enough space to show the records"). An ALREADY-CONFIGURED node
          // collapses it to a one-line summary — the config is a decision
          // already made; the list is what this modal is FOR. Unconfigured
          // nodes keep it open: choosing the key is step one there.
          const cfgd = !!(node.matching && node.matching.fields && node.matching.fields.length);
          const summary = cfgd
            ? `the same <strong>${esc(node.matching.fields.map(matchLabelOf).join(' and '))}</strong>${node.upsert || upsertOn ? ' · a second run updates' : ''}`
            : `the same <strong>${esc(matchFields.filter(Boolean).map(matchLabelOf).join(' and ') || 'Name')}</strong> — not checked yet`;
          return `<details class="ds-match-fold" ${matchFoldOpen === null ? (cfgd ? '' : 'open') : (matchFoldOpen ? 'open' : '')}>
            <summary style="cursor:pointer;font-size:12.5px;padding:4px 0">
              <strong>Already in the target when it has</strong> <span>${summary}</span>
              <span style="opacity:.6;font-size:11px"> — click to ${cfgd ? 'review or change' : 'check'}</span>
            </summary>
            ${matchCfgHtml()}
          </details>`;
        })()}

        ${queryError ? `<div class="ds-error-banner" style="margin-bottom:8px">${esc(queryError)}</div>` : ''}

        <!-- Search + bulk actions -->
        <div class="ds-picker-toolbar">
          <input id="dsRecSearch" class="ds-input ds-input-sm" placeholder="Search…" value="${esc(filter)}" autocomplete="off">
          <button class="ds-btn ds-btn-xs" id="dsRecAll">All</button>
          <button class="ds-btn ds-btn-xs" id="dsRecNone">None</button>
          ${(scanFresh ? hideSet.size : deployedIds.size) ? `
            <label class="ds-pick-toggle" title="${scanFresh ? 'Hide records that already match between source and target according to the latest diff scan' : 'Hide records that were already successfully transferred to this target'}">
              <input type="checkbox" id="dsRecHideDeployed" ${hideDeployed ? 'checked' : ''}>
              <span>${scanFresh ? 'Hide in-sync' : 'Hide already deployed'}</span>
              <span class="ds-pick-deployed-count">${scanFresh ? hideSet.size : deployedIds.size}</span>
            </label>` : ''}
          ${scanFresh && (idsMissingInTarget.size || idsDrift.size || idsFileMiss.size) ? `
            <label class="ds-pick-toggle" title="Show only records that need to be deployed — missing in target, present-but-drifted, or field-synced with files still missing (📎). Hides everything fully in sync.">
              <input type="checkbox" id="dsRecShowOnlyTodo" ${showOnlyTodo ? 'checked' : ''}>
              <span>Only needs-deploy</span>
              <span class="ds-pick-deployed-count ds-pick-todo-count">${new Set([...idsMissingInTarget, ...idsDrift, ...idsFileMiss]).size}</span>
            </label>` : ''}
        </div>

        <div class="ds-picker-note" id="dsRecNote">${noteHtml()}</div>
        ${scanFresh ? `
          <div class="ds-pick-diff-legend">
            Live diff vs <strong>${esc(orgLabel(liveScan.targetOrg || _editingProfile?.targetOrg || 'target'))}</strong> (${esc(timeAgo(liveScan.runAt))}) — a multi-target deployment can be in sync with one target and missing from another; these badges are ONLY against the org named here:
            <span class="ds-pick-leg ds-diff-missing">🔴 Missing in target</span>
            <span class="ds-pick-leg ds-diff-drift">🟡 Changed</span>
            <span class="ds-pick-leg ds-diff-sync">🟢 In sync</span>
            ${staleRun ? `<div class="ds-picker-note" style="margin-top:6px">↻ ${staleRun.kind === 'rollback' ? 'A rollback' : 'A run'} changed these orgs ${esc(timeAgo(staleRun.completedAt || staleRun.startedAt))}, after this scan — these badges are older than the data.
              ${canRescan ? `<button class="ds-btn ds-btn-xs" id="dsRecRescan">🔄 Refresh state</button>` : 'Save the deployment, then 🔄 Refresh state.'}</div>` : ''}
            ${liveScan.fileDrift?.capped ? `<br><span style="font-size:11px">📎 file check covered the first ${liveScan.fileDrift.pairsChecked} of ${liveScan.fileDrift.pairsTotal} matched pairs — 🟢 on the unchecked rest does NOT verify their files.</span>` : ''}
          </div>` : !isRootPick ? `
          <div class="ds-picker-note ds-pick-noscan">
            No source ↔ target comparison for these ${esc(objType)} records yet${rootScan?.status === 'success'
              ? ` — compare them against ${esc(orgLabel(_editingProfile?.targetOrg || '') || 'the target')} (scoped to the root scan's parents).
                  <button class="ds-btn ds-btn-xs" id="dsRecChildScan">🔎 Compare with target</button>`
              : ' — run 🔄 Refresh state on the root object first, then reopen this picker.'}
          </div>` : ''}

        ${showOnlyTodo && todoNote ? `<div class="ds-picker-note">${esc(todoNote)}</div>` : ''}
        <div class="ds-picker-list" id="dsRecList">
          ${!records.length
            ? `<div class="ds-picker-empty">${queryError ? 'Query failed.' : 'No records found.'}</div>`
            : (() => {
              const rowHtml = r => {
                const label = (displayField && r[displayField]) ? r[displayField] : r.Id;
                const sub   = displayField && r[displayField] ? r.Id : '';
                // Live-scan state takes priority over history when available
                let rowCls = '', badgeHtml = '';
                const isDrift = scanFresh && idsDrift.has(r.Id);
                if (scanFresh) {
                  if (idsMissingInTarget.has(r.Id)) {
                    const nm = nearMissById.get(r.Id);
                    rowCls = ' ds-pick-row-missing';
                    badgeHtml = nm
                      ? `<span class="ds-pick-state-badge ds-diff-drift" title="A target record has the same key except for ${esc(nm.reason)} — exact matching kept them apart, so transferring would DUPLICATE it. Enable Trim spaces / Case-insensitive under Matching above, or fix the value in one org.">≈ near match — ${esc(nm.reason)}</span>`
                      : '<span class="ds-pick-state-badge ds-diff-missing" title="Not present in the target org — will be inserted if you transfer this record">🔴 missing in target</span>';
                  } else if (isDrift) {
                    rowCls = ' ds-pick-row-drift';
                    // Drift badge is clickable — opens inline compare table below.
                    // Tooltip names the differing fields from the scan so "why
                    // is this drift?" is answerable without the live fetch.
                    const dFields = driftTargetId.get(r.Id)?.fields || [];
                    const dTip = dFields.length
                      ? `Differs at last scan: ${dFields.join(', ')} — click for field-by-field comparison`
                      : 'Click to see field-by-field comparison';
                    badgeHtml = `<span class="ds-pick-state-badge ds-diff-drift ds-pick-drift-clickable" data-drift-id="${esc(r.Id)}" title="${esc(dTip)}">🟡 changed ▸</span>`;
                  } else if (idsFileMiss.has(r.Id)) {
                    badgeHtml = '<span class="ds-pick-state-badge ds-diff-drift" title="Fields match, but this record has file(s) the target lacks — NOT fully synced. Transfer → 🟢 Synced tab → select & move, or a 📎 Run carries them.">🟢📎 files missing</span>';
                  } else if (idsInSync.has(r.Id)) {
                    rowCls = ' ds-pick-row-deployed';
                    badgeHtml = '<span class="ds-pick-state-badge ds-diff-sync" title="Present in target and all compare fields match — no action needed">🟢 in sync</span>';
                  }
                } else if (deployedIds.has(r.Id)) {
                  rowCls = ' ds-pick-row-deployed';
                  badgeHtml = '<span class="ds-pick-deployed-badge" title="This record was successfully transferred to the target org in a previous run">✓ deployed</span>';
                }
                return `<div class="ds-pick-row-container">
                  <label class="ds-pick-row${rowCls}">
                    <input type="checkbox" value="${esc(r.Id)}" ${selected.has(r.Id) ? 'checked' : ''}>
                    <span class="ds-pick-label" title="${esc(label)}${sub ? ` — ${esc(sub)}` : ''}">${esc(label)}</span>
                    ${badgeHtml}
                    ${sub ? `<span class="ds-pick-api ds-pick-id">${esc(sub)}</span>` : ''}
                  </label>
                  ${isDrift ? `<div class="ds-pick-row-expand" data-expand-for="${esc(r.Id)}" style="display:none"></div>` : ''}
                </div>`;
              };
              if (!pickerParentPicks) return list.map(rowHtml).join('');
              // W3 — group by parent with a per-parent select-all, the way a
              // lookup picker reads: parent context first, children under it.
              const groups = new Map();
              for (const r of list) {
                const k = r[node.field] || '';
                if (!groups.has(k)) groups.set(k, []);
                groups.get(k).push(r);
              }
              return [...groups].map(([pid, rows]) => {
                const selN = rows.filter(r => selected.has(r.Id)).length;
                const pLbl = pid ? (parentLabelById.get(pid) || pid) : '(no parent set)';
                return `<div class="ds-pick-group-hdr">
                  <label title="Select every listed child of this parent">
                    <input type="checkbox" data-group-parent="${esc(pid)}" ${rows.length && selN === rows.length ? 'checked' : ''}>
                    <strong>${esc(pLbl)}</strong>
                  </label>
                  <span class="ds-pick-group-cnt">${selN}/${rows.length} selected</span>
                </div>` + rows.map(rowHtml).join('');
              }).join('');
            })()}
        </div>
        ${pickerParentPicks ? `<div class="ds-picker-note">Scoped to children of the ${pickerParentPicks.length} picked ${esc(pickerParentNode.objectType || pickerParentNode.childSObject || 'parent')} record(s) — the run fetches exactly this scope.</div>` : ''}
        ${recordsMore
          ? `<div class="ds-picker-limit">Showing the first ${records.length} —
              <button class="ds-btn ds-btn-xs" id="dsRecMore">⬇ Load 200 more</button>
              or narrow with a WHERE filter.</div>`
          : recordsAtCap
            ? `<div class="ds-picker-limit">Showing ${records.length} — Salesforce caps this pager at ~2,200 rows; use a WHERE filter to reach the rest.</div>`
            : records.length > 200 ? `<div class="ds-picker-limit">${records.length} record(s) loaded — the full pager result.</div>` : ''}
      </div>
      <div class="ds-modal-footer">
        <button class="ds-btn" data-dsaction="closeModal">Cancel</button>
        <button class="ds-btn ds-btn-primary" id="dsRecSave">✓ Apply</button>
      </div>`;
  }

  function wireModal(filter = '') {
    eid('dsModalBox')?.querySelector('.ds-match-fold')?.addEventListener('toggle', e => { matchFoldOpen = e.target.open; });
    const note = () => { const el = eid('dsRecNote'); if (el) el.innerHTML = noteHtml(); };

    // Source-side match field change → persist as node.matchField, re-query, re-render.
    // Also auto-update tgtMatchField if the user hasn't explicitly set one yet,
    // since the most common case is "same name on both sides".
    // Re-render the whole modal after a matching-config change. Config edits
    // invalidate cached analyzer output; the record list re-queries when the
    // FIRST key component (the display field) changed.
    async function matchCfgChanged(requery) {
      persistMatching();
      matchTestHtml = '';
      gradeReset();
      const box = eid('dsModalBox');
      const filterVal = eid('dsRecSearch')?.value || '';
      const first = node.matching.fields[0];
      if (requery && first && first !== displayField) {
        displayField = first;
        if (!node.matchFieldTgt) tgtMatchField = deriveTgtMatchDefault(displayField);
        if (box) box.innerHTML = `<div class="ds-modal-body" style="text-align:center;padding:40px;color:var(--subtext)">Loading…</div>`;
        await fetchRecords();
      }
      if (box) { box.innerHTML = renderModal(filterVal); wireModal(filterVal); }
    }

    // Target-side match field change → persist as node.matchFieldTgt.
    // Both dropdown (with session) and free-text input (without) share this handler.
    const tgtMfEl = eid('dsRecTgtMatchField');
    tgtMfEl?.addEventListener('change', e => {
      const v = (e.target.value || '').trim();
      tgtMatchField        = v || displayField;       // empty → mirror source
      node.matchFieldTgt   = v || null;               // null = "use source-side name on target too"
      matchTestHtml = ''; gradeReset();
      runMatchLive();
    });

    // ── the rule's sentence: its fields decide the strategy (bldMatchStrategyOf) ──
    document.querySelectorAll('[data-mq-field]').forEach(selEl => selEl.addEventListener('change', () => {
      const vals = [...document.querySelectorAll('[data-mq-field]')]
        .sort((a, b) => Number(a.dataset.mqField) - Number(b.dataset.mqField))
        .map(x => x.value).filter(Boolean);
      let next = [...new Set(vals)].slice(0, 4);
      if (!next.length) next = [displayField || 'Name'];
      const was = matchStrategy;
      // the first field picked for a rule that was never set: the new rule starts forgiving, and matchCfgChanged
      // below saves it with the rule, so the switch on screen is the switch in the deployment (QA 1.1 #5/#11)
      if (!node.matching) matchNormalize = { caseFold: true, trim: true, collapseWs: true, emailLower: true, phoneDigits: true };
      if (next[0] !== matchFields[0]) node.matchFieldTgt = null;   // another first field: its target name follows the field mapping again
      matchFields   = next;
      matchStrategy = bldMatchStrategyOf(next, extIdCandidates.map(f => f.name));
      // a rule of several fields starts by matching a record by the fields it has
      if (matchStrategy === 'composite' && was !== 'composite' && !(node.matching && node.matching.strategy === 'composite')) matchTiered = true;
      // a Salesforce upsert on a text ID ignores capitals, and data entry adds stray spaces (user bug 2026-08-04)
      if (matchStrategy === 'externalId' && was !== 'externalId' && !Object.values(matchNormalize).some(Boolean)) { matchNormalize.trim = true; matchNormalize.caseFold = true; }
      matchCfgChanged(true);
    }));
    eid('dsMqForgive')?.addEventListener('change', e => {
      for (const [k] of NORM_OPTS) matchNormalize[k] = e.target.checked;
      matchCfgChanged(false);
    });
    document.querySelectorAll('input[name="dsMqTiered"]').forEach(rb => rb.addEventListener('change', () => {
      if (!rb.checked) return;
      matchTiered = rb.value === '1';
      matchCfgChanged(false);
    }));
    eid('dsModalBox')?.querySelector('.ds-mq-fine')?.addEventListener('toggle', e => { matchFineOpen = e.target.open; });
    eid('dsModalBox')?.querySelector('.ds-mq-more')?.addEventListener('toggle', e => { matchMoreOpen = e.target.open; });

    document.querySelectorAll('[data-match-norm]').forEach(cb => cb.addEventListener('change', () => {
      matchNormalize[cb.dataset.matchNorm] = cb.checked;
      persistMatching();
      // Analyzer output is stale the moment the key definition changes.
      matchTestHtml = ''; gradeReset();
      const out = eid('dsMatchTestResults');
      if (out) out.innerHTML = '';
      document.querySelectorAll('[data-match-grade-out]').forEach(el => { el.innerHTML = ''; });
      const fg = eid('dsMqForgive'); if (fg) fg.checked = NORM_OPTS.some(([k]) => matchNormalize[k]);
      runMatchLive();
    }));

    // W1 — the per-node upsert toggle persists with the matching config.
    eid('dsMatchUpsert')?.addEventListener('change', () => {
      upsertOn = !!eid('dsMatchUpsert')?.checked;
      persistMatching();
    });

    // ── M3b — key-quality analyzer ("Test this key") ─────────────────────
    eid('dsMatchTestBtn')?.addEventListener('click', async () => {
      const btn = eid('dsMatchTestBtn');
      const out = eid('dsMatchTestResults');
      if (!out) return;
      persistMatching();
      if (btn) { btn.disabled = true; btn.textContent = '⏳ reading both orgs…'; }
      // Multi-target (user 2026-07-26: "I need to be able to compare with
      // both orgs"): grade the key against EVERY effective target, not just
      // the schema reference. Per-target field-mapping overrides apply to
      // the key's target-side names too.
      const tgts = (typeof profileTargets === 'function' ? profileTargets(_editingProfile) : [])
        .filter(Boolean);
      const list = tgts.length ? tgts : (_editingProfile.targetOrg ? [_editingProfile.targetOrg] : []);
      out.innerHTML = `<div class="ds-subtext" style="font-size:12px;margin-top:6px">Analyzing key quality — source + ${list.length} target${list.length !== 1 ? 's' : ''}…</div>`;
      try {
        const m = sftkMatchingFromNode(node);
        const blocks = [];
        for (const tgtUrl of list) {
          const nodeT = (typeof sftkResolveMappings === 'function')
            ? { ...node, fieldMappings: sftkResolveMappings(node.fieldMappings, node.fieldMappingOverrides, _orgKey(tgtUrl)) }
            : node;
          const tgtF  = sftkMatchingTgtFields(nodeT, m);
          const clone = { ..._editingProfile, targetOrg: tgtUrl };
          const res   = await sftkAnalyzeMatchKey(objType, clone, m.fields, tgtF, m.normalize, m.strategy, m.tiered === true);
          blocks.push(
            (list.length > 1 ? `<div style="font-weight:700;font-size:12px;margin-top:8px">→ ${esc(orgLabel(tgtUrl))}</div>` : '')
            + _matchAnalysisHtml(res, clone, false));
        }
        matchTestHtml = blocks.join('')
          + (list.length > 1 ? `<div class="ds-subtext" style="font-size:11px;margin-top:4px">Graded against all ${list.length} targets — a key can be strong in one org and weak in another (different data, different duplicates).</div>` : '')
          + _matchScoreHelp();
      } catch (e) {
        const fe = (typeof sftkFriendlyError === 'function') ? sftkFriendlyError(e?.message || String(e)) : { message: String(e?.message || e) };
        matchTestHtml = `<div class="ds-drift-compare-err" style="margin-top:6px">⚠ Key test failed: ${esc(fe.message)}</div>`;
      }
      out.innerHTML = matchTestHtml;
      if (btn) { btn.disabled = false; btn.textContent = '📊 Full report'; }
    });

    // ── M3b — ranked suggestions (adopt on click, grade lazily) ──────────
    function wireSuggestRows() {
      document.querySelectorAll('[data-match-depth]').forEach(rb => rb.addEventListener('change', () => {
        if (!rb.checked) return;
        matchSuggestDepth = Number(rb.dataset.matchDepth) || 1;
        suggestions = _suggestionsAt(matchSuggestDepth);
        gradeReset();
        const boxEl = eid('dsMatchSuggestBox');
        if (boxEl) { boxEl.innerHTML = suggestListHtml(); wireSuggestRows(); _rankSuggest(); }
      }));
      document.querySelectorAll('[data-match-adopt]').forEach(b => b.addEventListener('click', () => {
        const s = suggestions.find(x => x.sig === b.dataset.matchAdopt);
        if (!s) return;
        if (s.fields[0] !== matchFields[0]) node.matchFieldTgt = null;   // another first field: its target name follows the field mapping again
        matchStrategy  = s.strategy;
        matchFields    = [...s.fields];
        matchTiered    = s.tiered === true;
        matchNormalize = { caseFold: false, trim: false, collapseWs: false, emailLower: false, phoneDigits: false, ...(s.normalize || {}) };
        showToast(`Matching set to ${matchReadsAs(s.fields, false).key}${s.tiered ? ' (most specific first)' : ''} — click ✓ Apply to save`, 'info', 3500);
        matchCfgChanged(true);
      }));
      document.querySelectorAll('[data-match-grade]').forEach(b => b.addEventListener('click', async () => {
        const s = suggestions.find(x => x.sig === b.dataset.matchGrade);
        if (!s) return;
        const outEl = [...document.querySelectorAll('[data-match-grade-out]')].find(x => x.dataset.matchGradeOut === s.sig);
        if (!outEl) return;
        b.disabled = true; b.textContent = '⏳';
        outEl.innerHTML = `<div class="ds-subtext" style="font-size:11px">Grading…</div>`;
        await _gradeSuggestion(s);
        outEl.innerHTML = gradeCache.get(s.sig);
        b.disabled = false; b.textContent = 'Grade';
        _refreshSuggestBadges();
      }));
      _refreshSuggestBadges();
    }

    // One suggestion → live evidence. Sets s.score for the ★ ranking; grade
    // failures land in the cache as a note, never throw. In-flight grades
    // are deduped at modal scope: the manual Grade button racing the
    // auto-loop (or two auto-loops from successive re-renders) awaits the
    // SAME promise instead of re-querying the orgs.
    async function _gradeSuggestion(s) {
      if (gradeInFlight.has(s.sig)) return gradeInFlight.get(s.sig);
      const job = (async () => {
        try {
          // "The highest matching keys per source AND TARGETS and their
          // data" (user 2026-08-11): grade against EVERY effective target,
          // resolving ⚙ per-target field renames like the 🧪 flow — the
          // score is worst-org-wins, so a key clean in one target and
          // half-blank in another can't wear the ★. The source is queried
          // ONCE (first analyze); extra targets add one counts query each.
          const tgtsAll = (typeof profileTargets === 'function'
            ? profileTargets(_editingProfile) : []).filter(Boolean);
          const list = tgtsAll.length ? tgtsAll
            : (_editingProfile?.targetOrg ? [_editingProfile.targetOrg] : []);
          const GRADE_TGT_CAP = 5;
          const capped = list.slice(0, GRADE_TGT_CAP);
          const tgtFieldsFor = (u) => {
            const fm = (node.fieldMappingOverrides && typeof sftkResolveMappings === 'function')
              ? sftkResolveMappings(node.fieldMappings, node.fieldMappingOverrides, _orgKey(u))
              : (node.fieldMappings || {});
            return s.fields.map(f => (fm[f] !== null && fm[f] !== undefined && fm[f] !== '') ? fm[f] : f);
          };
          const first = capped[0] || '';
          const clone = { ..._editingProfile, targetOrg: first };
          const res   = await sftkAnalyzeMatchKey(objType, clone, s.fields, tgtFieldsFor(first), s.normalize || {}, s.strategy, s.tiered === true);
          const extras = [];
          for (const u of capped.slice(1)) {
            try {
              const sess = await getOrgSession(u);
              if (!sess?.sid) { extras.push({ org: u, counts: null, err: `org not open — open ${orgLabel(u)} in a Chrome tab` }); continue; }
              const c = await _matchOrgKeyCounts(objType, sess, tgtFieldsFor(u), s.normalize || {}, s.strategy, s.tiered === true);
              extras.push(c.error ? { org: u, counts: null, err: c.error } : { org: u, counts: c, err: null });
            } catch (e) {
              extras.push({ org: u, counts: null, err: e?.message || String(e) });
            }
          }
          s.score = (typeof sftkMatchKeyScore === 'function')
            ? sftkMatchKeyScore(res, extras.map(x => x.counts).filter(Boolean)) : null;
          // An org that wasn't reachable is a RETRYABLE state, not a verdict
          // — without this, a closed tab poisoned the cache forever and
          // auto-grade never tried again.
          if (res.srcErr || res.tgtErr || extras.some(x => x.err)) gradeFailed.add(s.sig);
          else gradeFailed.delete(s.sig);
          // a most-specific-first key with a field (almost) nobody fills: say so, and the key pays for it
          // (user 2026-10-23 — a key is suggested for the fields that tell records apart, not for empty ones)
          const weak = [];
          if (s.tiered) for (const side of [res.src, res.tgt, ...extras.map(x => x.counts)]) {
            if (!side || !side.tiers || !side.tiers.total) continue;
            side.tiers.levels.slice(1).forEach(l => { const held = typeof l.own === 'number' ? l.own : l.populated; if (held < side.tiers.total * 0.1 && !weak.some(w => w.field === l.field)) weak.push({ field: l.field, populated: held, total: side.tiers.total }); });   // the field's OWN count: a filled field after an empty one is not weak
          }
          if (weak.length && typeof s.score === 'number') s.score = Math.max(0, s.score - 30 * weak.length);
          // a row ranked on the records keeps the ranking's score: this grade is its evidence, not a second ranking.
          // Another target that is weaker (the ranking read the first one) still lowers it.
          if (s.ranked) s.score = bldRankedRowScore(s.rankScore, (typeof sftkMatchKeyScore === 'function') ? sftkMatchKeyScore({}, extras.map(x => x.counts).filter(Boolean)) : null);
          let html = _matchAnalysisHtml(res, clone, true, extras);
          // one line, not one sentence per field (user 2026-11-08: "זה מאוד לא ברור")
          if (weak.length) html = `<div class="ds-subtext ds-match-weak" style="font-size:11px;color:var(--warning,#b45309)">⚠ ${esc(weak.length === 1
            ? `${weak[0].field}: held by ${weak[0].populated.toLocaleString('en-US')} of ${weak[0].total.toLocaleString('en-US')} sampled records — adds almost nothing to the key`
            : `${weak.length} fields add almost nothing to the key — ${weak.map(w => w.field).join(', ')} (each held by at most ${Math.max(...weak.map(w => w.populated)).toLocaleString('en-US')} of ${weak[0].total.toLocaleString('en-US')} sampled records)`)}</div>` + html;
          if (list.length > capped.length) {
            html += `<div class="ds-subtext" style="font-size:11px">…${list.length - capped.length} more target(s) not auto-graded (cap ${GRADE_TGT_CAP}) — 🧪 Test this key grades them all.</div>`;
          }
          gradeCache.set(s.sig, html);
        } catch (e) {
          s.score = s.ranked ? s.rankScore : null;
          gradeFailed.add(s.sig);
          gradeCache.set(s.sig, `<div class="ds-drift-compare-err">⚠ ${esc(e?.message || String(e))}</div>`);
        }
      })();
      gradeInFlight.set(s.sig, job);
      try { await job; } finally { gradeInFlight.delete(s.sig); }
    }

    // Score chips + ★ best key on the strongest GRADED candidate. ★ needs a
    // real score (≥60) — a field can top the list and still be a bad key;
    // "least bad" must not read as an endorsement.
    function _refreshSuggestBadges() {
      const scored = suggestions.filter(s => typeof s.score === 'number');
      const best = scored.length ? scored.reduce((a, b) => (b.score > a.score ? b : a)) : null;
      suggestions.forEach(s => {
        const el = [...document.querySelectorAll('[data-match-score]')].find(x => x.dataset.matchScore === s.sig);
        if (!el) return;
        el.innerHTML = typeof s.score === 'number'
          ? `${s === best && s.score >= 60 ? `<b style="color:var(--ok,#16a34a)" title="Highest data-graded score of the candidates tried so far">★ best key</b> ` : ''}<span class="ds-subtext" title="populated% × unique% — the WORST org counts, across the source and every graded target. 100 = every record has this value and no two share it, in every org">${s.score}/100</span>`
          : '';
      });
    }

    // M3b+ (user 2026-08-10: "key suggestion should be a stronger feature")
    // — opening 💡 grades the top 3 candidates against LIVE data in both orgs
    // automatically (sequential, ≤2 queries each, cached), so the list opens
    // as evidence, not just schema guesswork. The rest stay lazy per row.
    async function _autoGradeTop() {
      if (matchRankInfo && matchRankInfo.state !== 'schema') return;   // a list ranked on the records has its scores: a row is graded only when asked
      if (_autoGradeActive) { _autoGradeAgain = true; return; }   // modal-scope guard — survives re-renders
      _autoGradeActive = true;
      const mine = suggestions;
      try {
        for (const s of mine.slice(0, 3)) {
          if (!matchSuggestOpen || suggestions !== mine) break;   // the list changed under the loop (a new depth)
          // Modal closed (element gone from the document) → stop issuing
          // live-org queries for a UI nobody is looking at.
          if (!document.getElementById('dsMatchSuggestBox')) break;
          if (gradeCache.has(s.sig) && !gradeFailed.has(s.sig)) continue;
          const busy = [...document.querySelectorAll('[data-match-grade-out]')].find(x => x.dataset.matchGradeOut === s.sig);
          if (busy) busy.innerHTML = `<div class="ds-subtext" style="font-size:11px">⏳ grading against live data…</div>`;
          await _gradeSuggestion(s);
          const outEl = [...document.querySelectorAll('[data-match-grade-out]')].find(x => x.dataset.matchGradeOut === s.sig);
          if (outEl) outEl.innerHTML = gradeCache.get(s.sig) || '';
          _refreshSuggestBadges();
        }
      } finally {
        _autoGradeActive = false;
        if (_autoGradeAgain) { _autoGradeAgain = false; _autoGradeTop(); }
      }
    }

    // 2026-12-11: the list of the chosen depth, ranked on the records (see _rankRead). The newest call paints; when
    // nothing can be measured the list built from the fields stays, says why, and is graded row by row as before.
    async function _rankSuggest() {
      const n = matchSuggestDepth, seq = ++_rankSeq;
      const repaint = () => { const boxEl = eid('dsMatchSuggestBox'); if (boxEl && matchSuggestOpen) { boxEl.innerHTML = suggestListHtml(); wireSuggestRows(); } };
      if (typeof sftkRankMatchKeys !== 'function' || typeof sftkSuggestionsFromRank !== 'function' || typeof sftkMatchKeyCandidates !== 'function' || typeof sftkCandidatesToMeasure !== 'function') { matchRankInfo = null; return _autoGradeTop(); }
      matchRankInfo = { state: 'reading' };
      repaint();
      let sample = null, err = '';
      try { sample = await _rankRead(); } catch (e) { err = _rankErr(e); }
      if (seq !== _rankSeq) return;
      const ranked = sample ? sftkRankMatchKeys(sample.src, sample.tgt, sample.cands.map(c => ({ name: c.name, kind: c.kind, later: c.later })),
        { depth: n, normalize: { caseFold: true, trim: true, collapseWs: true, emailLower: true, phoneDigits: true } }) : null;
      const view = ranked ? sftkSuggestionsFromRank(ranked, n, sample.cands) : null;
      const rows = view ? (view.list.length ? view.list : view.fewer) : [];
      const lab = f => { const c = sample.cands.find(x => x.name === f); return c ? c.label : f; };
      if (rows.length) {
        suggestions = rows;
        // no key of this size: what none of them beats is the best key of FEWER fields (rows[0]), not the best single field
        const none = n > 1 && !view.list.length, top = none ? rows[0] : view.best;
        matchRankInfo = { state: 'ranked', depth: n, none, best: top ? { label: top.fields.map(lab).join(' + '), score: top.score, n: top.fields.length } : null,
          capped: sample.src.length >= 2000 || sample.tgt.length >= 2000, tgtErr: sample.tgtErr, tgtUrl: sample.tgtUrl, apart: ranked.apart.map(lab) };
      } else {
        suggestions = _suggestionsAt(n);
        matchRankInfo = sample
          ? { state: 'schema', why: `no record of ${objType} read from the orgs holds a value in a field a key can be made of`, fix: 'Each row is graded on its own. Once the records are filled, close this list and open it again (💡 Try another rule).' }
          : { state: 'schema', why: `the records could not be read (${err})`, fix: 'Each row is graded on its own. Check that both orgs are open in Chrome tabs, then close this list and open it again (💡 Try another rule).' };
      }
      repaint();
      if (matchRankInfo.state === 'schema') _autoGradeTop();
    }

    // THE LIVE RESULT (owner 2026-11-20): what the rule on screen does to the records of both orgs, in words, with a
    // real example of each outcome — and, when the rule cannot tell records apart, a better rule checked the same way.
    // One read per rule (cached by its signature); a newer rule drops an older answer.
    async function runMatchLive() {
      const el0 = eid('dsMatchLive');
      if (!el0) return;
      const fields = (matchFields.filter(Boolean).length ? matchFields.filter(Boolean) : [displayField || 'Name']).slice(0, 4);
      const tmp = { ...node, matching: { strategy: matchStrategy, fields, normalize: { ...matchNormalize }, ...(matchStrategy === 'composite' && matchTiered ? { tiered: true } : {}) } };
      const m = sftkMatchingFromNode(tmp);
      const tgtUrl = _editingProfile && _editingProfile.targetOrg;
      // every call is a newer rule on screen: a read still on its way for an older one must not paint, also when
      // this call ends at the cache or at the missing target (QA 1.1 #6)
      const seq = ++matchLiveSeq;
      clearTimeout(matchLiveTimer);
      if (!tgtUrl) { matchLiveShown = null; el0.innerHTML = '<div class="ds-mq-res ds-mq-idle">Pick a target org in the deployment to see what this rule finds.</div>'; return; }
      const nodeT = (typeof sftkResolveMappings === 'function') ? { ...tmp, fieldMappings: sftkResolveMappings(node.fieldMappings, node.fieldMappingOverrides, _orgKey(tgtUrl)) } : tmp;
      const tgtF = sftkMatchingTgtFields(nodeT, m);
      const sig = JSON.stringify([objType, m.fields, tgtF, m.normalize, m.strategy, m.tiered === true, tgtUrl]);
      // the rule now on screen. The search for a better rule that follows a finished read belongs to its rule, not to
      // one call: a re-render of the same rule (a letter typed in the search box, the fold closed and opened) is
      // answered from the cache below and must not end it - only another rule on screen does.
      matchLiveShown = sig;
      if (matchLive && matchLive.sig === sig) { el0.innerHTML = matchLive.html; wireLive(); return; }
      el0.innerHTML = '<div class="ds-mq-res ds-mq-idle"><span class="ds-mq-spin" aria-hidden="true"></span> Checking this rule against the records of both orgs…</div>';
      await new Promise(r => { matchLiveTimer = setTimeout(r, 350); });
      if (seq !== matchLiveSeq) return;
      let res;
      try { res = await sftkAnalyzeMatchKey(objType, _editingProfile, m.fields, tgtF, m.normalize, m.strategy, m.tiered === true); }
      catch (e) { res = { srcErr: (e && e.message) || String(e) }; }
      if (seq !== matchLiveSeq) return;
      const keyWords = fields.map(matchLabelOf).join(' and ');
      const exLabel = k => String(k == null ? '' : k).split(String.fromCharCode(1)).map((p, i) => p === '' ? `no ${matchLabelOf(fields[i] || '') || 'value'}` : p).join(' · ');
      const live = bldMatchLive({
        cross: res.cross, srcErr: res.srcErr, tgtErr: res.tgtErr, sampled: !!(res.src && res.src.sampled),
        srcStats: res.src ? sftkKeyStats(res.src) : null,
        // a rule matched by the fields a record has: the examples come from that same pairing, not from equal full keys (QA 1.1 #7)
        ex: (res.cross && res.cross.tiered && res.src && res.tgt && res.src.parts && res.tgt.parts && typeof sftkTieredPairs === 'function')
          ? bldMatchTieredExamples(res.src.parts, res.tgt.parts, exLabel, sftkTieredPairs)
          : bldMatchExamples(res.src, res.tgt, exLabel),
      }, { tgt: orgLabel(tgtUrl), src: orgLabel(_editingProfile.sourceOrg || ''), key: keyWords });
      const html = bldMatchLiveHtml(live, esc);
      matchLive = { sig, html, score: (typeof sftkMatchKeyScore === 'function') ? sftkMatchKeyScore(res, []) : null, reco: '' };
      const mine = matchLive;
      const stale = () => matchLive !== mine || matchLiveShown !== sig;
      const paint = () => { const el = eid('dsMatchLive'); if (el && !stale()) { el.innerHTML = matchLive.html + (matchLive.reco || ''); wireLive(); } };
      paint();
      // a rule that leaves records it cannot tell apart: look for a better one, by the same live check
      if (live.tone !== 'bad' && live.tone !== 'warn') return;
      const curSig = JSON.stringify(fields);
      const cands = [..._suggestionsAt(1).slice(0, 3), ...(fields.length < 4 ? _suggestionsAt(fields.length + 1).slice(0, 2) : [])]
        .filter(c => JSON.stringify(c.fields) !== curSig);
      for (const c of cands) { if (stale()) return; await _gradeSuggestion(c); }
      if (stale()) return;
      const best = bldMatchBetter(matchLive.score, cands);
      if (!best) return;
      matchLive.best = best;
      matchLive.reco = `<div class="ds-mq-reco">💡 <span><strong>${esc(best.fields.map(matchLabelOf).join(' and '))}</strong> tells the records apart better: ${best.score} of 100 against ${matchLive.score == null ? 'no score' : matchLive.score} for this rule, on the live data of both orgs.</span> <button class="ds-btn ds-btn-xs ds-btn-primary" data-mq-use>Use it</button></div>`;
      paint();
    }
    function wireLive() {
      eid('dsMatchLive')?.querySelector('[data-mq-use]')?.addEventListener('click', () => {
        const b = matchLive && matchLive.best;
        if (!b) return;
        matchStrategy  = b.strategy;
        matchFields    = [...b.fields];
        matchTiered    = b.tiered === true;
        if (b.normalize && Object.keys(b.normalize).some(k => b.normalize[k])) matchNormalize = { caseFold: false, trim: false, collapseWs: false, emailLower: false, phoneDigits: false, ...b.normalize };
        node.matchFieldTgt = null;
        matchCfgChanged(true);
      });
    }

    wireSuggestRows();
    if (matchSuggestOpen) _autoGradeTop();
    if (eid('dsModalBox')?.querySelector('.ds-match-fold')?.open) runMatchLive();
    eid('dsModalBox')?.querySelector('.ds-match-fold')?.addEventListener('toggle', e => { if (e.target.open) runMatchLive(); });

    eid('dsMatchSuggestBtn')?.addEventListener('click', () => {
      matchSuggestOpen = !matchSuggestOpen;
      const boxEl = eid('dsMatchSuggestBox');
      if (boxEl) {
        boxEl.style.display = matchSuggestOpen ? 'block' : 'none';
        boxEl.innerHTML = matchSuggestOpen ? suggestListHtml() : '';
        if (matchSuggestOpen) { wireSuggestRows(); _rankSuggest(); }
      }
    });

    eid('dsRecSearch')?.addEventListener('input', e => {
      const val = e.target.value;
      const box = eid('dsModalBox');
      if (box) {
        box.innerHTML = renderModal(val);
        wireModal(val);
        const inp = eid('dsRecSearch');
        if (inp) { inp.focus(); inp.setSelectionRange(val.length, val.length); }
      }
    });

    eid('dsRecMore')?.addEventListener('click', async () => {
      const b = eid('dsRecMore');
      if (b) { b.disabled = true; b.textContent = '⏳ loading…'; }
      await fetchRecords(true);
      const box = eid('dsModalBox');
      if (box) { box.innerHTML = renderModal(filter); wireModal(filter); }
    });
    eid('dsRecAll')?.addEventListener('click', () => {
      selected = new Set(records.map(r => r.Id));
      // "All" is fetch-bounded (QA sweep 2026-08-11): with pages unloaded it
      // silently converts "everything" into "whatever happens to be loaded"
      // — and an EMPTY selection would run the full WHERE scope. Say it.
      if (recordsAtCap) {
        // No ⬇ Load-more button exists at the OFFSET ceiling — don't tell
        // the user to click one (QA sweep 2026-08-16).
        showToast(`Selected the ${records.length} LOADED record(s) — the pager is at Salesforce's OFFSET ceiling. Narrow with a WHERE filter, or select NONE to run the full WHERE scope instead.`, 'warning', 7000);
      } else if (recordsMore) {
        showToast(`Selected the ${records.length} LOADED record(s) — more exist that aren't loaded. ⬇ Load more first, or select NONE to run the full WHERE scope instead.`, 'warning', 7000);
      }
      const box = eid('dsModalBox');
      if (box) { box.innerHTML = renderModal(filter); wireModal(filter); }
    });

    eid('dsRecNone')?.addEventListener('click', () => {
      selected = new Set();
      const box = eid('dsModalBox');
      if (box) { box.innerHTML = renderModal(filter); wireModal(filter); }
    });

    // Hide already-deployed records filter — re-renders the list with deployed
    // rows removed so the user only sees "still to transfer".
    eid('dsRecHideDeployed')?.addEventListener('change', e => {
      hideDeployed = e.target.checked;
      // Mutually exclusive with "Only needs-deploy" — they conflict
      if (hideDeployed && showOnlyTodo) showOnlyTodo = false;
      const box = eid('dsModalBox');
      if (box) { box.innerHTML = renderModal(filter); wireModal(filter); }
    });
    // Show only records that need to be deployed (missing or drift). Inverse
    // of Hide in-sync — picks them by inclusion instead of exclusion. Useful
    // for "select what to transfer" in one click.
    eid('dsRecShowOnlyTodo')?.addEventListener('change', async e => {
      showOnlyTodo = e.target.checked;
      if (showOnlyTodo && hideDeployed) hideDeployed = false;
      if (showOnlyTodo && !todoLoaded) { e.target.disabled = true; await fetchTodoRecords(); }
      const box = eid('dsModalBox');
      if (box) { box.innerHTML = renderModal(filter); wireModal(filter); }
    });
    eid('dsRecRescan')?.addEventListener('click', async () => {
      const b = eid('dsRecRescan');
      if (b) { b.disabled = true; b.textContent = '⏳ reading both orgs…'; }
      sftkForgetOrgReads();
      try {
        await window.refreshProfileState(_editingProfile.id);
        const saved = _profiles.find(x => x.id === _editingProfile.id);
        if (saved?.lastScan) _editingProfile.lastScan = JSON.parse(JSON.stringify(saved.lastScan));
      } catch (err) { showToast(`Refresh failed: ${err?.message || err}`, 'error', 6000); if (b) { b.disabled = false; b.textContent = '🔄 Refresh state'; } return; }
      closeModal();
      openRecordPickerModal(pathStr);
    });

    eid('dsRecList')?.querySelectorAll('input[type=checkbox]').forEach(cb => {
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(cb.value); else selected.delete(cb.value);
        note();
      });
    });

    // Drift-badge click → fetch the specific record from both orgs and show
    // a field-by-field compare table inline below the row. Click again to
    // collapse. Stops the click from propagating up to the <label> so the
    // checkbox doesn't toggle just because the user wanted to see what's
    // drifting.
    eid('dsRecList')?.querySelectorAll('.ds-pick-drift-clickable').forEach(badge => {
      badge.addEventListener('click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const recId = badge.dataset.driftId;
        if (!recId) return;
        const driftInfo = driftTargetId.get(recId);
        if (!driftInfo?.targetId) {
          showToast('No target Id recorded for this drift entry — run 🔄 Refresh state to repopulate', 'error', 4500);
          return;
        }
        const expand = document.querySelector(`.ds-pick-row-expand[data-expand-for="${recId}"]`);
        if (!expand) return;
        // Toggle if already loaded
        if (expand.dataset.loaded === '1') {
          expand.style.display = expand.style.display === 'none' ? 'block' : 'none';
          return;
        }
        expand.style.display = 'block';
        expand.innerHTML = `<div class="ds-drift-compare-loading">Loading field values…</div>`;
        const srcFields = (liveScan?.compareFields    || []);
        const tgtFields = (liveScan?.compareFieldsTgt || liveScan?.compareFields || []);
        const result = await fetchDriftRowDetail(
          _editingProfile, objType, recId, driftInfo.targetId, srcFields, tgtFields);
        if (result.error) {
          // Live fetch unavailable — fall back to the scan-time answer so
          // "why is this drift?" still gets answered.
          const fieldsNote = (driftInfo.fields || []).length
            ? `<div class="ds-drift-compare-fallback">At the last scan these field(s) differed:
                 <strong>${esc(driftInfo.fields.join(', '))}</strong></div>`
            : '';
          expand.innerHTML = `${fieldsNote}<div class="ds-drift-compare-err">⚠ ${esc(result.error)}</div>`;
          return;
        }
        const paint = r => {
          expand.innerHTML = renderDriftCompareTable(
            r.srcRec, r.tgtRec, srcFields, tgtFields, r.lookupMap || {}, r.types || null, { selectable: true });
          sftkWireDriftCompare(expand, _editingProfile, objType, recId, driftInfo.targetId, async () => {
            const fresh = await fetchDriftRowDetail(_editingProfile, objType, recId, driftInfo.targetId, srcFields, tgtFields);
            if (!fresh.error) paint(fresh);
          });
        };
        paint(result);
        expand.dataset.loaded = '1';
      });
    });

    // Child-node compare: run the scoped child scan (Transfer v2), then
    // reopen so the badges paint from the fresh bucket. Session ticks made
    // BEFORE comparing don't survive the reopen — saved picks do.
    eid('dsRecChildScan')?.addEventListener('click', async () => {
      const b = eid('dsRecChildScan');
      if (b) { b.disabled = true; b.textContent = '⏳ comparing…'; }
      const res = await scanReconcileChild(_editingProfile, pathStr);
      if (res?.error) {
        showToast(res.error, 'error', 6000);
        if (b) { b.disabled = false; b.textContent = '🔎 Compare with target'; }
        return;
      }
      closeModal();
      openRecordPickerModal(pathStr);
    });

    // W3 — per-parent select-all toggles every listed child of that parent.
    eid('dsRecList')?.querySelectorAll('input[data-group-parent]').forEach(gcb => {
      gcb.addEventListener('change', () => {
        const pid = gcb.dataset.groupParent;
        const ids = records.filter(r => String(r[node.field] || '') === pid).map(r => r.Id);
        for (const id of ids) { if (gcb.checked) selected.add(id); else selected.delete(id); }
        const box = eid('dsModalBox');
        if (box) { box.innerHTML = renderModal(eid('dsRecSearch')?.value || ''); wireModal(eid('dsRecSearch')?.value || ''); }
      });
    });

    eid('dsRecSave')?.addEventListener('click', async () => {
      node.recordIds = selected.size > 0 ? [...selected] : null;
      closeModal();
      refreshTree();
      // M3a — matching edits were applied to the node live; persist them so
      // Apply actually saves (same pattern as the Field Mapping modal).
      try { await commitEditingProfile(); }
      catch (e) {
        showToast('Applied, but saving the profile failed: ' + (e?.message || e), 'error', 6000);
      }
    });
  }

  showModal(renderModal());
  wireModal();
}

// ════════════════════════════════════════════════════════════════
// TRANSFER RECORD FILTER MODAL
// Opens from the Transfer screen's plan rows. Saves run-time overrides
// to _transferNodeFilters[pathKey] without touching the saved profile.
// ════════════════════════════════════════════════════════════════
async function openTransferRecordFilterModal(pathKey, objType) {
  if (!_transferSrc?.orgUrl || !_transferSrc?.sid) {
    showModal(`
      <div class="ds-modal-header">🎯 Filter Records — ${esc(objType)}</div>
      <div class="ds-modal-body" style="padding:24px;color:var(--warning)">
        Select a Source Org first.
      </div>
      <div class="ds-modal-footer"><button class="ds-btn" data-dsaction="closeModal">Close</button></div>`);
    return;
  }

  // Profile-saved defaults for this node (read-only reference)
  const profileNode    = _transferProfile ? getNodeByPath(_transferProfile.tree, pathKey) : null;
  const profileWhere   = profileNode?.where     || null;
  const profileRecIds  = profileNode?.recordIds || null;

  // Current run-time override (undefined = not set, use profile defaults)
  const hasOverride  = pathKey in _transferNodeFilters;
  const curOverride  = _transferNodeFilters[pathKey] || {};

  let whereClause = hasOverride ? (curOverride.where || '') : (profileWhere || '');
  let selected    = new Set(hasOverride ? (curOverride.recordIds || []) : (profileRecIds || []));

  // Load describe to get candidate display fields from source org
  showModal(`
    <div class="ds-modal-header">🎯 Filter Records — ${esc(objType)}</div>
    <div class="ds-modal-body" style="text-align:center;padding:40px;color:var(--subtext)">
      Loading fields from ${esc(orgLabel(_transferSrc.orgUrl))}…
    </div>`);

  const desc = await sendBg({
    type: 'SF_REST_GET',
    orgUrl: _transferSrc.orgUrl, sid: _transferSrc.sid,
    path: `services/data/v62.0/sobjects/${objType}/describe`
  });

  const candidateFields = (desc.error ? [] : (desc.fields || []))
    .filter(f => STRING_TYPES.has(f.type) && !f.deprecatedAndHidden && f.name !== 'Id')
    .map(f => ({ name: f.name, label: f.label || f.name }))
    .sort((a, b) => {
      const PREF = ['Name','CaseNumber','Subject','OrderNumber','ContractNumber','Title','AssetName'];
      const ai = PREF.indexOf(a.name), bi = PREF.indexOf(b.name);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1; if (bi !== -1) return 1;
      return a.label.localeCompare(b.label);
    });

  let displayField  = candidateFields[0]?.name || null;
  let records       = [];
  let queryError    = null;
  let recordsLoaded = false;

  async function fetchRecords() {
    const fld  = displayField && displayField !== 'Id' ? displayField : null;
    const w    = whereClause.trim();
    const soql = `SELECT Id${fld ? `,${fld}` : ''} FROM ${objType}${w ? ' WHERE ' + w : ''} ORDER BY ${fld || 'Id'} LIMIT 200`;
    const res  = await sendBg({ type: 'SF_QUERY', tooling: false,
      orgUrl: _transferSrc.orgUrl, sid: _transferSrc.sid, query: soql });
    queryError    = res.error || null;
    records       = res.error ? [] : (res.records || []);
    recordsLoaded = true;
  }

  await fetchRecords();

  function noteHtml() {
    if (selected.size > 0)
      return `<strong>${selected.size}</strong> record${selected.size !== 1 ? 's' : ''} selected — only these will be transferred`;
    if (whereClause.trim())
      return `WHERE filter active — all matching records will be transferred`;
    return `No filter — all records will be transferred`;
  }

  function fieldOptions() {
    return candidateFields.map(f =>
      `<option value="${esc(f.name)}" ${displayField === f.name ? 'selected' : ''}>${esc(f.label)} (${esc(f.name)})</option>`
    ).join('');
  }

  function renderModal(filter = '') {
    const lc   = filter.toLowerCase();
    const list = filter
      ? records.filter(r => {
          const v = (r[displayField] || r.Id || '').toLowerCase();
          return v.includes(lc) || r.Id.toLowerCase().includes(lc);
        })
      : records;

    const profileHint = profileRecIds?.length
      ? `Profile default: ${profileRecIds.length} saved IDs`
      : profileWhere
        ? `Profile default: WHERE ${esc(profileWhere)}`
        : `Profile default: no filter`;

    return `
      <div class="ds-modal-header">🎯 Filter Records — <strong>${esc(objType)}</strong></div>
      <div class="ds-modal-body ds-picker-body">

        ${hasOverride ? `<div style="font-size:11px;color:#312E81;background:#EEF2FF;border:1px solid #C7D2FE;border-radius:4px;padding:6px 10px;margin-bottom:10px">
          ⚙️ <strong>Run-time override active</strong> — saved profile is unchanged.
          <button class="ds-btn ds-btn-xs" id="dsTrFltReset" style="margin-left:8px">↺ Reset to profile default</button>
        </div>` : `<div style="font-size:11px;color:var(--subtext);margin-bottom:10px">
          ${profileHint} · Changes here apply to this run only.
        </div>`}

        <!-- WHERE clause -->
        <div style="margin-bottom:10px">
          <label class="ds-lbl" style="font-size:12px;margin-bottom:4px">
            WHERE clause <span style="font-weight:400;color:var(--subtext)">(optional SOQL filter)</span>
          </label>
          <div style="display:flex;gap:8px;align-items:center">
            <input id="dsTrFltWhere" class="ds-input" style="flex:1"
              placeholder="e.g. IsActive = true AND CreatedDate = LAST_N_DAYS:30"
              value="${esc(whereClause)}" autocomplete="off">
            <button class="ds-btn ds-btn-sm" id="dsTrFltReload">🔄 Load Records</button>
          </div>
        </div>

        <!-- Display field selector -->
        <div class="ds-rec-display-row">
          <span class="ds-rec-display-lbl">Show field:</span>
          ${candidateFields.length
            ? `<select id="dsTrFltDisplayField" class="ds-select ds-select-sm">
                <option value="Id">Id (always unique)</option>
                ${fieldOptions()}
               </select>`
            : `<span class="ds-subtext">No label fields — showing Id only</span>`}
        </div>

        ${queryError ? `<div class="ds-error-banner" style="margin:8px 0">${esc(queryError)}</div>` : ''}

        <!-- Search + bulk actions -->
        <div class="ds-picker-toolbar" style="margin-top:8px">
          <input id="dsTrFltSearch" class="ds-input ds-input-sm" placeholder="Search…"
                 value="${esc(filter)}" autocomplete="off">
          <button class="ds-btn ds-btn-xs" id="dsTrFltAll">All</button>
          <button class="ds-btn ds-btn-xs" id="dsTrFltNone">None</button>
        </div>

        <div class="ds-picker-note" id="dsTrFltNote">${noteHtml()}</div>

        <div class="ds-picker-list" id="dsTrFltList">
          ${!recordsLoaded
            ? `<div class="ds-picker-empty">Loading…</div>`
            : !records.length
              ? `<div class="ds-picker-empty">${queryError ? 'Query failed — check WHERE clause.' : 'No records found.'}</div>`
              : list.map(r => {
                  const lbl = (displayField && r[displayField]) ? r[displayField] : r.Id;
                  const sub = displayField && r[displayField] ? r.Id : '';
                  return `<label class="ds-pick-row">
                    <input type="checkbox" value="${esc(r.Id)}" ${selected.has(r.Id) ? 'checked' : ''}>
                    <span class="ds-pick-label" title="${esc(lbl)}">${esc(lbl)}</span>
                    ${sub ? `<span class="ds-pick-api ds-pick-id">${esc(sub)}</span>` : ''}
                  </label>`;
                }).join('')}
        </div>
        ${records.length >= 200 ? `<div class="ds-picker-limit">Showing first 200 — use WHERE clause to narrow.</div>` : ''}
      </div>
      <div class="ds-modal-footer">
        <button class="ds-btn" data-dsaction="closeModal">Cancel</button>
        <button class="ds-btn ds-btn-primary" id="dsTrFltSave">✓ Apply</button>
      </div>`;
  }

  function wireModal(filter = '') {
    const note = () => { const el = eid('dsTrFltNote'); if (el) el.innerHTML = noteHtml(); };

    // WHERE input — track value without re-querying (press Load to reload)
    eid('dsTrFltWhere')?.addEventListener('input', e => { whereClause = e.target.value; note(); });

    // Load Records — re-query with updated WHERE
    eid('dsTrFltReload')?.addEventListener('click', async () => {
      whereClause = eid('dsTrFltWhere')?.value || '';
      const box = eid('dsModalBox');
      if (box) box.innerHTML = `<div class="ds-modal-body" style="text-align:center;padding:40px;color:var(--subtext)">Loading…</div>`;
      await fetchRecords();
      if (box) { box.innerHTML = renderModal(''); wireModal(''); }
    });

    // Display field → re-query
    eid('dsTrFltDisplayField')?.addEventListener('change', async e => {
      displayField = e.target.value;
      whereClause  = eid('dsTrFltWhere')?.value || whereClause;
      const box = eid('dsModalBox');
      if (box) box.innerHTML = `<div class="ds-modal-body" style="text-align:center;padding:40px;color:var(--subtext)">Loading…</div>`;
      await fetchRecords();
      if (box) { box.innerHTML = renderModal(''); wireModal(''); }
    });

    // Search with focus restore
    eid('dsTrFltSearch')?.addEventListener('input', e => {
      const val = e.target.value;
      const box = eid('dsModalBox');
      if (box) {
        box.innerHTML = renderModal(val);
        wireModal(val);
        const inp = eid('dsTrFltSearch');
        if (inp) { inp.focus(); inp.setSelectionRange(val.length, val.length); }
      }
    });

    // All / None
    eid('dsTrFltAll')?.addEventListener('click', () => {
      selected = new Set(records.map(r => r.Id));
      const box = eid('dsModalBox');
      if (box) { box.innerHTML = renderModal(filter); wireModal(filter); }
    });
    eid('dsTrFltNone')?.addEventListener('click', () => {
      selected = new Set();
      const box = eid('dsModalBox');
      if (box) { box.innerHTML = renderModal(filter); wireModal(filter); }
    });

    // Checkboxes
    eid('dsTrFltList')?.querySelectorAll('input[type=checkbox]').forEach(cb => {
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(cb.value); else selected.delete(cb.value);
        note();
      });
    });

    // Reset to profile default — remove the override
    eid('dsTrFltReset')?.addEventListener('click', () => {
      delete _transferNodeFilters[pathKey];
      closeModal();
      updateTransferPreview();
      _trLastTotal = null;   // scope changed → recount
      _maybeAutoCount();
    });

    // Apply — save override and refresh plan
    eid('dsTrFltSave')?.addEventListener('click', () => {
      const w    = whereClause.trim() || null;
      const rIds = selected.size > 0 ? [...selected] : null;
      _transferNodeFilters[pathKey] = { where: w, recordIds: rIds };
      closeModal();
      updateTransferPreview();
      _trLastTotal = null;   // scope changed → recount
      _maybeAutoCount();
    });
  }

  showModal(renderModal());
  wireModal();
}


// ════════════════════════════════════════════════════════════════
// M3b — KEY-QUALITY ANALYZER (used by the Matching section above)
// ════════════════════════════════════════════════════════════════
// Grades a matching config against BOTH live orgs: populated% + unique% per
// org and a cross-org match preview. Single-field configs use one GROUP BY
// aggregate per org (the picklist P1 pattern, ~2,000-group cap); composite
// configs sample up to 2,000 records per org and build keys client-side with
// sftkMatchKey — the SAME key builder the scan and writers use.

// Ranked suggestions from a describe: external-ID fields → unique fields →
// the name field → 2-3 discovered composites (name + email / phone / city,
// only when those fields exist on the object).
// THE MATCHING RULE IN WORDS (owner 2026-11-20). The user fills a sentence — "It has the same A and the same B" —
// and the engine's strategy follows from it. PURE.
function bldMatchStrategyOf(fields, extNames) {
  const f = (Array.isArray(fields) ? fields : []).filter(Boolean);
  if (f.length > 1) return 'composite';
  return f.length === 1 && (extNames || []).includes(f[0]) ? 'externalId' : 'field';
}
// One real key of each outcome, read from the two orgs' key counts ({ keyCounts: Map key → records }). PURE.
// → { both, onlySrc, clash: { label, src, tgt } | null }  (labels in words; '' when there is no such key)
function bldMatchExamples(src, tgt, labelOf) {
  const out = { both: '', onlySrc: '', clash: null };
  const sk = src && src.keyCounts, tk = tgt && tgt.keyCounts;
  if (!sk || typeof sk.entries !== 'function') return out;
  const lab = k => String(typeof labelOf === 'function' ? labelOf(k) : k);
  for (const [k, sc] of sk.entries()) {
    const tc = tk && typeof tk.get === 'function' ? (tk.get(k) || 0) : 0;
    if (!tc) { if (!out.onlySrc) out.onlySrc = lab(k); }
    else if (sc === 1 && tc === 1) { if (!out.both) out.both = lab(k); }
    else if (!out.clash) out.clash = { label: lab(k), src: sc, tgt: tc };
    if (out.both && out.onlySrc && out.clash) break;
  }
  return out;
}
// The same three examples for a rule that matches a record by the fields it has (tiered): taken from the pairing the
// counts come from, so a record counted as already in the target is never the example of one that is not.
// srcParts / tgtParts: one list of normalized key parts per record; pairsFn: sftkTieredPairs. PURE.
function bldMatchTieredExamples(srcParts, tgtParts, labelOf, pairsFn) {
  const out = { both: '', onlySrc: '', clash: null };
  if (typeof pairsFn !== 'function') return out;
  const S = Array.isArray(srcParts) ? srcParts : [], T = Array.isArray(tgtParts) ? tgtParts : [];
  let n = 0;
  for (const p of S) n = Math.max(n, (p || []).length);
  for (const p of T) n = Math.max(n, (p || []).length);
  const fields = Array.from({ length: n }, (_, i) => 'p' + i);
  const rec = (parts, i) => { const o = { Id: String(i) }; fields.forEach((f, k) => { o[f] = (parts && parts[k]) || ''; }); return o; };
  const r = pairsFn(S.map(rec), T.map(rec), { fields, normalize: {} }, { fields, normalize: {} }) || {};
  const lab = k => String(typeof labelOf === 'function' ? labelOf(k) : k);
  if (r.pairs && r.pairs.length) out.both = lab(r.pairs[0][0]);
  if (r.inserts && r.inserts.length) out.onlySrc = lab(r.inserts[0][0]);
  if (r.groups && typeof r.groups.entries === 'function') {
    for (const [anchor, g] of r.groups.entries()) { out.clash = { label: lab(anchor), src: (g.srcs || []).length, tgt: (g.tgts || []).length }; break; }
  }
  return out;
}
// The rule a never-configured node opens with when its legacy field (node.matchField, else Name) is not on the object:
// what the scan uses for such a node - the object's own name field when it is not an org-generated number, else the
// describe's fallback key (fallbackFn: sftkMatchingFallback). null = keep the legacy rule (the field exists, the node
// has a rule, or there is no describe to judge by). PURE.
function bldMatchSeedNoName(fields, node, fallbackFn) {
  const nd = node || {};
  if (nd.matching && Array.isArray(nd.matching.fields) && nd.matching.fields.filter(Boolean).length) return null;
  const fs = (Array.isArray(fields) ? fields : []).filter(Boolean);
  if (!fs.length) return null;
  const legacy = nd.matchField || 'Name';
  if (fs.some(f => f.name === legacy)) return null;
  const nameF = fs.find(f => f.nameField === true);
  if (nameF && !nameF.autoNumber) return { strategy: 'field', fields: [nameF.name], normalize: {} };
  const fb = typeof fallbackFn === 'function' ? fallbackFn(fs, { lookupResolutions: nd.lookupResolutions }) : null;
  if (!fb || !Array.isArray(fb.fields) || !fb.fields.filter(Boolean).length) return null;
  return { strategy: fb.strategy === 'composite' || fb.strategy === 'externalId' ? fb.strategy : 'field', fields: fb.fields.filter(Boolean).slice(0, 4), normalize: { ...(fb.normalize || {}) } };
}
// What a rule does to the records, in words. PURE.
//   r: { cross: { sourceTotal, matchedUnique, ambiguous, unmatched } | null, srcErr, tgtErr, sampled,
//        srcStats: { blank, dupRecords } | null, ex: bldMatchExamples' }
//   w: { src, tgt, key } — the two orgs' names and the rule's fields in words
// → { tone: 'ok' | 'warn' | 'bad' | 'idle', head, rows: [{ n, what, ex }], notes: [text] }
function bldMatchLive(r, w) {
  const x = r || {}, k = x.cross, tl = (w && w.tgt) || 'the target', key = (w && w.key) || 'value';
  const N = v => Number(v || 0).toLocaleString('en-US');
  if (x.srcErr || x.tgtErr || !k) {
    return { tone: 'idle', head: `This rule could not be checked: ${x.srcErr || x.tgtErr || 'both orgs must be open in Chrome tabs'}.`, rows: [], notes: [] };
  }
  const ex = x.ex || {};
  const rows = [
    { cls: 'in', n: k.matchedUnique, what: 'are already in the target — a run updates them', ex: ex.both ? `for example “${ex.both}”` : '' },
    { cls: 'new', n: k.unmatched, what: 'are not in the target yet — a run creates them', ex: ex.onlySrc ? `for example “${ex.onlySrc}”` : '' },
  ];
  if (k.ambiguous) rows.push({ cls: 'clash', n: k.ambiguous, what: 'cannot be told apart — you will be asked about each',
    ex: ex.clash ? `for example “${ex.clash.label}”: ${N(ex.clash.src)} in the source, ${N(ex.clash.tgt)} in the target` : '' });
  const notes = [];
  const blank = x.srcStats ? Number(x.srcStats.blank || 0) : 0;
  if (blank) notes.push(`${N(blank)} source record${blank === 1 ? ' has' : 's have'} no ${key} and can never be matched: each run creates ${blank === 1 ? 'it' : 'them'} again.`);
  if (x.sampled) notes.push('More than 2,000 records: the first 2,000 were read.');
  const tone = k.ambiguous ? 'bad' : blank ? 'warn' : 'ok';
  const head = !k.sourceTotal ? 'The source has no records of this object yet.'
    : tone === 'ok' ? `This rule tells all ${N(k.sourceTotal)} source record${k.sourceTotal === 1 ? '' : 's'} apart.`
    : tone === 'bad' ? `This rule cannot tell ${N(k.ambiguous)} of ${N(k.sourceTotal)} source records apart.`
    : `This rule works for ${N(k.sourceTotal - blank)} of ${N(k.sourceTotal)} source records.`;
  const sub = k.sourceTotal ? `Checked on the records of ${(w && w.src) || 'the source'} against ${tl}, just now.` : '';
  return { tone, head, sub, rows: k.sourceTotal ? rows : [], notes };
}
// bldMatchLive as HTML; esc is the page's escaper. PURE.
function bldMatchLiveHtml(live, esc) {
  const e = typeof esc === 'function' ? esc : (v => String(v));
  const N = v => Number(v || 0).toLocaleString('en-US');
  const ico = { ok: '✓', warn: '⚠', bad: '⚠', idle: 'ⓘ' }[live.tone] || '';
  return `<div class="ds-mq-res ds-mq-${e(live.tone)}">
      <div class="ds-mq-res-head"><span class="ds-mq-res-ico" aria-hidden="true">${ico}</span> ${e(live.head)}</div>
      ${live.sub ? `<div class="ds-mq-res-sub">${e(live.sub)}</div>` : ''}
      ${live.rows.length ? `<ul class="ds-mq-res-rows">${live.rows.map(r => `<li class="ds-mq-row-${e(r.cls)}"><strong>${N(r.n)}</strong><span>${e(r.what)}${r.ex && r.n ? `<em>${e(r.ex)}</em>` : ''}</span></li>`).join('')}</ul>` : ''}
      ${live.notes.map(n => `<div class="ds-mq-res-note">${e(n)}</div>`).join('')}
    </div>`;
}
// The better rule to offer, if any: checked on live data, clearly ahead of the rule on screen, and good in its own
// right — "least bad" is no recommendation. PURE.
function bldMatchBetter(curScore, cands) {
  const scored = (Array.isArray(cands) ? cands : []).filter(c => c && typeof c.score === 'number');
  if (!scored.length) return null;
  const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
  const cur = typeof curScore === 'number' ? curScore : -1;
  return best.score >= 60 && best.score >= cur + 10 ? best : null;
}

// What the Suggestions list on screen is, in sentences shown above it (2026-12-11). PURE.
//   info: null | { state: 'ranked', none, best: { label, score, n }, depth, capped, tgtErr, apart: [labels] }
//              best: the best one-field key; when none (no key of this depth), the best key of fewer fields, of n fields
//              | { state: 'schema', why, fix }   - the list built from the fields, and why the records were not used
//   w: { obj, src } - the object and the source org in words
function bldRankNotes(info, w) {
  const x = info || {}, out = [];
  if (x.state === 'schema') return [`This list is built from the fields of ${(w && w.obj) || 'the object'}, not ranked on its records: ${x.why || 'the records could not be read'}. ${x.fix || ''}`.trim()];
  if (x.state !== 'ranked') return out;
  const first = x.capped ? ' (the first 2,000 of each org)' : '';
  out.push(x.tgtErr
    ? `Ranked on the records of ${(w && w.src) || 'the source'} only${x.capped ? ' (the first 2,000)' : ''}: ${x.tgtErr}.`
    : `Ranked on the records of both orgs${first}: the score is the share of records a key names alone, in the weaker org.`);
  if (x.none) out.push(`No combination of ${x.depth} fields names more records alone than ${x.best ? `${x.best.label} does${x.best.n > 1 ? '' : ' on its own'} (${x.best.score}/100)` : 'a key of fewer fields'}: a key of fewer fields does as well. The best of them are listed — choose a smaller number above to see every key of that size.`);
  const ap = Array.isArray(x.apart) ? x.apart.filter(Boolean) : [];
  if (ap.length) out.push(`Left out: ${ap.slice(0, 3).join(', ')}${ap.length > 3 ? ` and ${ap.length - 3} more` : ''} — unique in each org, but no value of ${ap.length === 1 ? 'it' : 'them'} is in both orgs, so no record would be matched by ${ap.length === 1 ? 'it' : 'them'}. To use one anyway, pick it in the rule above.`);
  return out;
}
// The score of a row ranked on the records after a grade: the ranking's, lowered by another target that is weaker.
// other: the score of the targets the ranking did not read, or null. PURE.
function bldRankedRowScore(rankScore, other) {
  return (typeof other === 'number' && typeof rankScore === 'number') ? Math.min(rankScore, other) : rankScore;
}

function _matchSuggestionsFromDescribe(desc) {
  const fields = (desc && desc.fields) || [];
  const out = [];
  const seen = new Set();
  const push = (label, strategy, flds, normalize, why) => {
    const sig = strategy + ':' + flds.join(',');
    if (!flds.length || seen.has(sig)) return;
    seen.add(sig);
    out.push({ label, strategy, fields: flds, normalize: normalize || {}, why, sig });
  };
  fields.filter(f => f.externalId === true && f.name !== 'Id').forEach(f =>
    push(`${f.label || f.name} (${f.name})`, 'externalId', [f.name], {}, 'external ID — built for cross-org identity'));
  fields.filter(f => f.unique === true && f.externalId !== true && f.name !== 'Id' && f.type !== 'id').forEach(f =>
    push(`${f.label || f.name} (${f.name})`, 'field', [f.name], {}, 'unique field'));
  const nameFld = fields.find(f => f.nameField === true)?.name || null;
  if (nameFld) {
    push(nameFld, 'field', [nameFld], {}, 'name field');
    const strOk    = f => f && !f.deprecatedAndHidden;
    const emailFld = fields.find(f => f.type === 'email' && strOk(f))?.name || null;
    const phoneFld = fields.find(f => f.type === 'phone' && strOk(f))?.name || null;
    const cityFld  = fields.find(f => f.type === 'string' && /city/i.test(f.name) && strOk(f))?.name || null;
    const baseNorm = { caseFold: true, trim: true, collapseWs: true };
    if (emailFld) push(`${nameFld} + ${emailFld}`, 'composite', [nameFld, emailFld], { ...baseNorm, emailLower: true }, 'composite: name + email');
    if (phoneFld) push(`${nameFld} + ${phoneFld}`, 'composite', [nameFld, phoneFld], { ...baseNorm, phoneDigits: true }, 'composite: name + phone');
    if (cityFld)  push(`${nameFld} + ${cityFld}`,  'composite', [nameFld, cityFld],  { ...baseNorm }, 'composite: name + city');
  }
  // No Name at all → the records it points at, by name (a junction's parents)
  if (!nameFld && typeof sftkMatchingFallback === 'function') {
    const fb = sftkMatchingFallback(fields, {});
    if (fb && fb.fields.length) push(fb.fields.join(' + '), fb.strategy, fb.fields, fb.normalize, fb.why);
  }
  return out.slice(0, 8);
}

// Per-org key counts for a field list. Returns { keyCounts, total, blank,
// sampled } or { error }. Never throws for API errors — degrades to error.
async function _matchOrgKeyCounts(objType, sess, fields, normalize, strategy, tiered) {
  const flds = (fields || []).filter(Boolean).slice(0, 4);
  if (!flds.length) return { error: 'no key fields configured' };
  try {
    if (flds.length === 1) {
      // GROUP BY aggregate — one call, exact counts (cap ~2,000 groups).
      const f = flds[0];
      const agg = await sendBg({ type: 'SF_QUERY_ALL', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false,
        _suppressError: true,
        query: `SELECT ${f} pv, COUNT(Id) cnt FROM ${objType} GROUP BY ${f}` });
      if (agg && !agg.error) {
        const rows = (agg.records || []).map(r => ({ value: r.pv ?? r[f], count: r.cnt ?? r.expr0 ?? 0 }));
        const counts = sftkKeyCountsFromGroups(rows, normalize || {});
        counts.sampled = (agg.records || []).length >= 2000;
        return counts;
      }
      // GROUP BY unsupported for this field type (long text etc.) → sample.
    }
    const q = await sendBg({ type: 'SF_QUERY', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false,
      _suppressError: true,
      query: `SELECT ${['Id', ...flds].join(',')} FROM ${objType} LIMIT 2000` });
    if (q?.error) return { error: q.error };
    const counts = sftkKeyCountsFromRecords(q.records || [], { strategy, fields: flds, normalize: normalize || {}, requireAll: strategy === 'composite' && !tiered });
    counts.sampled = (q.records || []).length >= 2000;
    // a key of several fields: how many records hold it up to each field; a tiered key keeps the
    // parts so the cross-org preview can run the scan's own pairing (2026-10-23)
    if (flds.length > 1 && typeof sftkTierCoverage === 'function') counts.tiers = sftkTierCoverage(q.records || [], { fields: flds, normalize: normalize || {} });
    if (tiered && typeof sftkMatchParts === 'function') counts.parts = (q.records || []).map(r => sftkMatchParts(r, { fields: flds, normalize: normalize || {} }));
    return counts;
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

// The records a list of keys is measured on (sftkRankMatchKeys): the first 2,000 of the object, the given fields, one
// call. Throws when the org refuses the read.
async function sftkMatchSampleRead(objType, sess, fields) {
  const q = await sendBg({ type: 'SF_QUERY', orgUrl: sess.orgUrl, sid: sess.sid, tooling: false, _suppressError: true,
    query: `SELECT ${['Id', ...(fields || []).filter(Boolean)].join(',')} FROM ${objType} LIMIT 2000` });
  if (!q || q.error) throw new Error((q && q.error) || 'no answer');
  return q.records || [];
}

// Full analysis: both orgs (graceful "org not open" per side) + cross-org
// preview when both sides produced counts.
async function sftkAnalyzeMatchKey(objType, profile, srcFields, tgtFields, normalize, strategy, tiered) {
  const out = { src: null, tgt: null, srcErr: null, tgtErr: null, cross: null };
  const friendly = m => (typeof sftkFriendlyError === 'function') ? sftkFriendlyError(m).message : String(m);
  try {
    const srcSess = profile?.sourceOrg ? await getOrgSession(profile.sourceOrg) : null;
    const tgtSess = profile?.targetOrg ? await getOrgSession(profile.targetOrg) : null;
    if (!srcSess?.sid) out.srcErr = profile?.sourceOrg
      ? `org not open — open ${orgLabel(profile.sourceOrg)} in a Chrome tab` : 'no source org set on this profile';
    if (!tgtSess?.sid) out.tgtErr = profile?.targetOrg
      ? `org not open — open ${orgLabel(profile.targetOrg)} in a Chrome tab` : 'no target org set on this profile';
    if (srcSess?.sid) {
      const c = await _matchOrgKeyCounts(objType, srcSess, srcFields, normalize, strategy, tiered);
      if (c?.error) out.srcErr = friendly(c.error); else out.src = c;
    }
    if (tgtSess?.sid) {
      const c = await _matchOrgKeyCounts(objType, tgtSess, tgtFields, normalize, strategy, tiered);
      if (c?.error) out.tgtErr = friendly(c.error); else out.tgt = c;
    }
    if (out.src && out.tgt) out.cross = (tiered && out.src.parts && out.tgt.parts && typeof sftkTieredPreview === 'function')
      ? { ...sftkTieredPreview(out.src.parts, out.tgt.parts), tiered: true }
      : sftkCrossOrgPreview(out.src, out.tgt);
  } catch (e) {
    const msg = friendly(e?.message || String(e));
    if (!out.src && !out.srcErr) out.srcErr = msg;
    else if (!out.tgt && !out.tgtErr) out.tgtErr = msg;
  }
  return out;
}

// The grade of a key, as ONE table (user 2026-10-24: "very hard to understand everything" / "why is
// the expect mismatches? if we do email + id + phone number it should be even more unique"). The
// verdict judges the KEY — how many records hold it and how unique it is, on every side — never how
// many source records the target holds: a record the target does not hold yet is an insert, not a
// mismatch. sides: [{ label, counts, err }].
function _matchKeyVerdict(sides) {
  const read = (sides || []).filter(s => s && s.counts);
  if (!read.length) return null;
  // an org with no records of the object is not graded — it cannot make a key weak (owner 2026-11-13)
  const graded = read.filter(s => Number(s.counts.total) > 0);
  const empty = read.filter(s => !(Number(s.counts.total) > 0));
  if (!graded.length) return { score: null, label: 'Not graded', cls: 'ds-diff-drift', why: 'neither org holds a record of this object yet' };
  let min = 101, why = '';
  for (const s of graded) {
    const st = sftkKeyStats(s.counts);
    const sc = Math.round(st.populatedPct * st.uniquePct / 100);
    if (sc < min) {
      min = sc;
      why = st.blank ? `${st.blank.toLocaleString('en-US')} blank in ${s.label}` : st.dupRecords ? `${st.dupRecords.toLocaleString('en-US')} share a key in ${s.label}` : '';
    }
  }
  if (empty.length) why = `${why ? why + ' · ' : ''}graded on ${graded.map(s => s.label).join(' and ')} only — ${empty.map(s => s.label).join(' and ')} holds no record of this object yet`;
  return { score: min, label: min >= 90 ? 'Strong key' : min >= 70 ? 'Usable key' : 'Weak key', cls: min >= 90 ? 'ds-diff-sync' : min >= 70 ? 'ds-diff-drift' : 'ds-diff-missing', why };
}
function _matchGradeTable(sides) {
  const n = v => Number(v || 0).toLocaleString('en-US');
  const cell = (s, fn) => (s.err || !s.counts) ? '' : fn(sftkKeyStats(s.counts), s.counts);
  const rows = [
    ['hold a value', (st, k) => `<strong>${n(st.populated)}</strong> of ${n(st.total)}${k.sampled ? ' <span class="ds-subtext" title="More than 2,000 records — the first 2,000 were read">(first 2,000)</span>' : ''}${st.blank ? ` · ${n(st.blank)} blank` : ''}`],
    ['unique', (st) => st.total > 0 ? `<strong>${st.uniquePct}%</strong>${st.dupRecords ? ` · ${n(st.dupRecords)} share a key` : ''}` : '<span class="ds-subtext">— no records yet</span>'],
  ];
  if (sides.some(s => s.counts && s.counts.tiers)) rows.push(['up to each field', (st, k) => k.tiers ? k.tiers.levels.map(l => `${esc(l.field)} <strong>${n(l.populated)}</strong>`).join(' · ') : '']);
  return `<table class="ds-match-grade-tbl"><thead><tr><th></th>${sides.map(s => `<th>${esc(s.label)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(([lbl, fn]) => `<tr><th scope="row">${lbl}</th>${sides.map(s => `<td>${cell(s, fn)}</td>`).join('')}</tr>`).join('')}
    ${sides.some(s => s.err) ? `<tr><th scope="row"></th>${sides.map(s => `<td class="ds-match-grade-err">${s.err ? `⚠ ${esc(s.err)}` : ''}</td>`).join('')}</tr>` : ''}
  </tbody></table>`;
}
// What the scan would do with this key — counts, not a verdict.
function _matchWouldHtml(res) {
  const k = res && res.cross;
  if (!k) return (res && (res.src || res.tgt)) ? '<span class="ds-subtext">the preview of pairs needs both orgs open</span>' : '';
  return `would pair <strong>${k.matchedUnique.toLocaleString('en-US')}</strong> of ${k.sourceTotal.toLocaleString('en-US')} source records · <strong>${k.unmatched.toLocaleString('en-US')}</strong> new in the target · <strong>${k.ambiguous.toLocaleString('en-US')}</strong> need a decision${k.tiered ? ' <span class="ds-subtext">(most specific first, as the scan pairs)</span>' : ''}`;
}
function _matchSidesOf(res, profile, extras) {
  return [
    { label: `Source · ${orgLabel(profile?.sourceOrg || '') || 'source'}`, counts: res.src, err: res.srcErr },
    { label: `Target · ${orgLabel(profile?.targetOrg || '') || 'target'}`, counts: res.tgt, err: res.tgtErr },
    ...((extras || []).map(x => ({ label: `Target · ${orgLabel(x.org)}`, counts: x.counts, err: x.err }))),
  ];
}
// Full (🧪 Test this key): the verdict, what the scan would do, the table. Mini (a suggestion row):
// the same one line, the table under a fold.
function _matchAnalysisHtml(res, profile, mini, extras) {
  const sides = _matchSidesOf(res, profile, extras);
  const v = _matchKeyVerdict(sides);
  const head = `${v ? `<span class="ds-diff-chip ${v.cls}" title="How many records hold the key × how unique it is, on the weakest side">${esc(v.label)}${v.score == null ? '' : ` ${v.score}/100`}</span>${v.why ? ` <span class="ds-subtext">${esc(v.why)}</span>` : ''}` : '<span class="ds-subtext">not graded — no org answered</span>'} <span class="ds-match-would">${_matchWouldHtml(res)}</span>`;
  const table = _matchGradeTable(sides);
  if (mini) return `<details class="ds-match-grade ds-match-grade-fold"><summary>${head}</summary>${table}</details>`;
  return `<div class="ds-match-grade">${head}<div style="margin-top:6px">${table}</div></div>`;
}
// One side on its own, the same table with one column.
function _matchStatsHtml(label, counts, err) { return _matchGradeTable([{ label, counts, err }]); }
