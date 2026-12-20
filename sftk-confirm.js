// ── Shared destructive-operation confirm (C4) ────────────────────────────────
// One consistent last-stop dialog for every destructive popup operation:
// names every item, states TRUE reversibility, requires an explicit checkbox
// for permanent ops, and lets callers surface an undo path. Renders through
// the host page's showModal/closeModal (popup.js provides them; falls back to
// window.confirm when absent, e.g. in a bare harness).
//
// Usage:
//   const ok = await sftkConfirmDestructive({
//     title: 'Delete 3 flows',
//     items: [{ label: 'My Flow v4', sub: 'Active' }, …],
//     reversibility: 'permanent' | 'recycle' | 'new-version',
//     confirmLabel: '🗑 Delete',
//     undoHint: 'Backups downloaded above can be restored via Restore mode.',
//     extraHtml: '<div id="myExtra">…</div>',   // optional, caller wires via onRender
//     onRender: () => { … },                    // after the modal is in the DOM
//   });

// A PLAN THAT WAS CONFIRMED AS A WHOLE (owner 2026-11-17: "give an option to do it all in one shot"). While a tool
// runs a plan the user confirmed on one screen, it hands in a function that is asked about every confirmation: true
// or false answers it without drawing it, anything else lets the dialog open as always. The tool decides which
// dialogs are its plan's — everything else (another tool, another button) still asks.
let _sftkConfirmPlanned = null;
function sftkConfirmPlanned(fn) { _sftkConfirmPlanned = typeof fn === 'function' ? fn : null; }
function sftkConfirmDestructive(opts) {
  if (_sftkConfirmPlanned) {
    let v; try { v = _sftkConfirmPlanned(opts || {}); } catch (_) { v = undefined; }
    if (v === true || v === false) return Promise.resolve(v);
  }
  const {
    title = 'Are you sure?',
    icon = '🗑',
    items = [],
    reversibility = 'permanent',
    confirmLabel = 'Delete',
    undoHint = '',
    extraHtml = '',
    onRender = null,
    // Campaign 3, phase 2 — one confirmation for both pages:
    //   production: { label }   → after the acknowledgement, a second step in
    //                             the SAME dialog asks for the org's name
    //                             (typed exactly); false/undefined = no step.
    //   typedWord: 'WORD'       → RESERVED for the production step: callers
    //                             must NOT pass it any more (owner decision
    //                             2026-10-13). Outside production the user
    //                             ticks "I understand…" and presses the
    //                             button; typing is only the org's name.
    //                             The mechanism stays, unused.
    production = null,
    typedWord = '',
  } = opts || {};

  const esc = s => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  if (typeof window.showModal !== 'function') {
    // Bare-environment fallback — still names the items and the stakes.
    const rev = reversibility === 'recycle' ? 'Recoverable from the Recycle Bin for 15 days.'
              : reversibility === 'new-version' ? 'Deploys a new version; the previous one remains.'
              : 'PERMANENT — cannot be undone.';
    return Promise.resolve(window.confirm(
      `${title}\n\n${items.map(i => '• ' + (i.label || i)).join('\n')}\n\n${rev}`));
  }

  const REV = {
    recycle: {
      cls: 'sftk-rev-recycle',
      html: '♻ <strong>Recoverable</strong> — deleted records go to the Recycle Bin and can be restored for 15 days.',
      needsCheckbox: false,
    },
    permanent: {
      cls: 'sftk-rev-permanent',
      html: '⛔ <strong>Permanent</strong> — Salesforce cannot undo this. There is no Recycle Bin for this type.',
      needsCheckbox: true,
    },
    'new-version': {
      cls: 'sftk-rev-newver',
      html: '🔁 <strong>Reversible</strong> — this deploys a new version; the previous version remains and can be re-activated.',
      needsCheckbox: false,
    },
  };
  // Callers with a nuance the three presets can't express (e.g. custom fields:
  // restorable from Setup's "Deleted Fields" for 15 days, THEN permanent) pass
  // revOverride: { html, needsCheckbox, cls?, ack? } — ack: the acknowledgement's
  // own words when "permanent" is not the truth (an ↩ Undo writes a state back).
  const rev = opts.revOverride
    ? { cls: opts.revOverride.cls || 'sftk-rev-permanent', html: opts.revOverride.html,
        needsCheckbox: opts.revOverride.needsCheckbox !== false, ack: opts.revOverride.ack || '' }
    : (REV[reversibility] || REV.permanent);

  // ── The dialog (redesigned 2026-10-07, user: "these type of screens all over
  // should be better") — one shape for every write, on both pages:
  //   head   the sentence (title) + facts chips (how many, how reversible, where)
  //   band   production, when the target is treated as one
  //   body   the stakes (coloured by severity), the items as a real list with a
  //          filter when there are many, the caller's extras, the undo hint
  //   foot   pinned: the acknowledgement / typed word on the left, Cancel · Go
  //          on the right — never scrolled away
  // The ids (sftkConfirmGo / Ack / Word / Cancel / Prod / ProdGo / ProdCancel)
  // and the two-step production flow are unchanged: callers, tests and the
  // live scripts rely on them.
  // The class map comes FIRST: the items list below uses it for its filter box
  // (more than 8 items), and a `const` read before its line throws — every
  // confirmation with a long list (a rollback of 29 records, video 2026-10-10)
  // died with "Cannot access 'C' before initialization" and never opened.
  // Data Studio has its own modal classes (ds-*); the popup uses modal-*/btn.
  const ds = !!document.getElementById('dsModalBox');
  const C = ds
    ? { head: 'ds-modal-header', body: 'ds-modal-body', foot: 'ds-modal-footer', btn: 'ds-btn', primary: 'ds-btn ds-btn-danger', input: 'ds-input' }
    : { head: 'modal-header modal-danger', body: 'modal-body', foot: 'modal-footer', btn: 'btn btn-secondary', primary: 'btn btn-danger', input: 'search-input' };
  const MAX_SHOWN = 500;
  const shown = items.slice(0, MAX_SHOWN);
  const moreCount = items.length - shown.length;
  const itemLabel = i => esc(typeof i === 'string' ? i : (i.label || ''));
  const itemSub = i => (i && typeof i === 'object' && i.sub) ? esc(i.sub) : '';
  const itemsHtml = items.length ? `
    <div class="sftk-cf-items">
      <div class="sftk-cf-items-head">
        <span class="sftk-cf-items-count">${items.length} ${items.length === 1 ? 'item' : 'items'}</span>
        ${items.length > 8 ? `<input class="${C.input} sftk-cf-filter" id="sftkConfirmFilter" placeholder="filter…" autocomplete="off" aria-label="Filter the list">` : ''}
      </div>
      <div class="sftk-cf-list sftk-confirm-items" role="list">
        ${shown.map(i => `<div class="sftk-cf-row" role="listitem"><span class="sftk-cf-row-l">${itemLabel(i)}</span>${itemSub(i) ? `<span class="sftk-cf-row-s">${itemSub(i)}</span>` : ''}</div>`).join('')}
        ${moreCount > 0 ? `<div class="sftk-cf-row sftk-confirm-more">…and ${moreCount} more — the list is capped; every one of them is included</div>` : ''}
      </div>
    </div>` : '';

  // Severity drives the colour: red = permanent (needs the acknowledgement),
  // blue = reversible by design (Recycle Bin, a new version), amber = a write
  // that is recorded and may be undone from History.
  const sev = rev.needsCheckbox ? 'red' : (!opts.revOverride && (reversibility === 'recycle' || reversibility === 'new-version')) ? 'blue' : 'amber';
  const revWord = opts.revWord ? String(opts.revWord)
    : rev.needsCheckbox && !(opts.revOverride && !/permanent|cannot be (undone|restored|recovered|got back)|irreversibl/i.test(String(opts.revOverride.html || ''))) ? 'Permanent' : opts.revOverride && rev.needsCheckbox ? (undoHint && /undo/i.test(undoHint) ? 'Undo in History' : 'Needs your tick') : reversibility === 'recycle' && !opts.revOverride ? 'Recycle Bin · 15 days'
    : reversibility === 'new-version' && !opts.revOverride ? 'Reversible' : (undoHint && /undo/i.test(undoHint) ? 'Undo in History' : 'Writes');
  const facts = [
    items.length ? `${items.length} ${items.length === 1 ? 'item' : 'items'}` : null,
    revWord,
    ...(Array.isArray(opts.facts) ? opts.facts.map(String) : []),
  ].filter(Boolean);

  const word = String(typedWord || '').trim();
  const prod = production && (production.label || production === true) ? { label: String(production.label || '') } : null;
  const gateOff = rev.needsCheckbox || !!word;
  const hostBox = () => document.getElementById(ds ? 'dsModalBox' : 'modalBox');

  return new Promise(resolve => {
    window.showModal(`
      <div class="sftk-cf sftk-cf-sev-${sev}">
        <div class="sftk-cf-head">
          <span class="sftk-cf-icon" aria-hidden="true">${icon}</span>
          <div class="sftk-cf-headtext">
            <h2 class="sftk-cf-title">${esc(title)}</h2>
            <div class="sftk-cf-facts">${facts.map(f => `<span class="sftk-cf-fact">${esc(f)}</span>`).join('')}</div>
          </div>
          <button type="button" class="sftk-cf-x" id="sftkConfirmX" aria-label="Close" title="Close — nothing is changed">✕</button>
        </div>
        ${prod ? `<div class="sftk-cf-band sftk-confirm-prodnote">🛑 <strong>${esc(prod.label)}</strong> is treated as a PRODUCTION org — one more step asks for its name.</div>` : ''}
        <div class="sftk-cf-body">
          <div class="sftk-cf-stakes sftk-confirm-rev ${rev.cls}">${rev.html}</div>
          ${itemsHtml}
          ${extraHtml ? `<div class="sftk-cf-extra">${extraHtml}</div>` : ''}
          ${undoHint ? `<div class="sftk-cf-undo sftk-confirm-undo">↩ ${esc(undoHint)}</div>` : ''}
        </div>
        <div class="sftk-cf-foot">
          <div class="sftk-cf-gates">
            ${rev.needsCheckbox ? `
              <label class="sftk-confirm-ack sftk-cf-ack">
                <input type="checkbox" id="sftkConfirmAck">
                <span>${esc(rev.ack || 'I understand this is permanent')}</span>
              </label>` : ''}
            ${word ? `
              <label class="sftk-confirm-ack sftk-confirm-word sftk-cf-word">Type <code>${esc(word)}</code> to confirm
                <input class="${C.input}" id="sftkConfirmWord" autocomplete="off" spellcheck="false" aria-label="Type ${esc(word)} to confirm">
              </label>` : ''}
          </div>
          <div class="sftk-cf-actions">
            <button class="${C.btn}" id="sftkConfirmCancel">Cancel</button>
            <button class="${C.primary} sftk-cf-go" id="sftkConfirmGo" ${gateOff ? 'disabled' : ''}>${esc(confirmLabel)}</button>
          </div>
        </div>
      </div>`);
    hostBox()?.classList.add('sftk-cf-host');
    // Escape, a click outside, or another dialog in its place: the question is gone and nobody said yes. That is
    // Cancel (release review 2026-12-19: the caller waited for ever, with its planned answers still set).
    let mo = null;
    const host = hostBox();
    if (host && typeof MutationObserver === 'function') {
      mo = new MutationObserver(() => {
        if (host.querySelector('#sftkConfirmGo, #sftkConfirmProdGo')) return;
        mo.disconnect();
        host.classList.remove('sftk-cf-host');
        resolve(false);
      });
      mo.observe(host, { childList: true });
    }

    const done = val => {
      if (mo) mo.disconnect();
      hostBox()?.classList.remove('sftk-cf-host');
      if (typeof window.closeModal === 'function') window.closeModal();
      resolve(val);
    };
    const syncGo = () => {
      const go = document.getElementById('sftkConfirmGo');
      if (!go) return;
      const ackOk = !rev.needsCheckbox || !!document.getElementById('sftkConfirmAck')?.checked;
      const wordOk = !word || (document.getElementById('sftkConfirmWord')?.value || '').trim().toUpperCase() === word.toUpperCase();
      go.disabled = !(ackOk && wordOk);
    };
    // The list filter: client-side, on the rendered rows.
    document.getElementById('sftkConfirmFilter')?.addEventListener('input', e => {
      const q = String(e.target.value || '').trim().toLowerCase();
      document.querySelectorAll('.sftk-cf-list .sftk-cf-row:not(.sftk-confirm-more)').forEach(r => { r.style.display = !q || r.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    });
    // The production step: the same dialog, the org's name typed exactly.
    const askProduction = () => {
      const box = document.getElementById('sftkConfirmGo')?.closest(ds ? '#dsModalBox' : '.modal, #modalBox') || document.getElementById('sftkConfirmGo')?.parentElement?.parentElement;
      if (!box) return done(true);
      box.innerHTML = `
        <div class="sftk-cf sftk-cf-sev-red">
          <div class="sftk-cf-head">
            <span class="sftk-cf-icon" aria-hidden="true">🛑</span>
            <div class="sftk-cf-headtext">
              <h2 class="sftk-cf-title">Production org</h2>
              <div class="sftk-cf-facts"><span class="sftk-cf-fact">${esc(prod.label)}</span><span class="sftk-cf-fact">${esc(confirmLabel.replace(/^[^\w]+/, ''))}</span></div>
            </div>
            <button type="button" class="sftk-cf-x" id="sftkConfirmProdX" aria-label="Close" title="Close — nothing is changed">✕</button>
          </div>
          <div class="sftk-cf-body">
            <div class="sftk-cf-stakes sftk-confirm-rev sftk-rev-permanent">You're about to <strong>${esc(confirmLabel.replace(/^[^\w]+/, ''))}</strong> in <strong>${esc(prod.label)}</strong>, which is treated as a <strong>PRODUCTION</strong> org — what you change here affects real users now.</div>
          </div>
          <div class="sftk-cf-foot">
            <div class="sftk-cf-gates">
              <label class="sftk-confirm-ack sftk-cf-word">Type the org name <code>${esc(prod.label)}</code> to confirm
                <input class="${C.input}" id="sftkConfirmProd" autocomplete="off" spellcheck="false" placeholder="${esc(prod.label)}">
              </label>
            </div>
            <div class="sftk-cf-actions">
              <button class="${C.btn}" id="sftkConfirmProdCancel">Cancel</button>
              <button class="${C.primary} sftk-cf-go" id="sftkConfirmProdGo" disabled>Proceed</button>
            </div>
          </div>
        </div>`;
      const inp = document.getElementById('sftkConfirmProd'), go = document.getElementById('sftkConfirmProdGo');
      inp?.addEventListener('input', () => { if (go) go.disabled = inp.value.trim() !== prod.label; });
      inp?.addEventListener('keydown', e => { if (e.key === 'Enter' && go && !go.disabled) go.click(); });
      inp?.focus();
      document.getElementById('sftkConfirmProdCancel')?.addEventListener('click', () => done(false));
      document.getElementById('sftkConfirmProdX')?.addEventListener('click', () => done(false));
      go?.addEventListener('click', () => done(true));
    };
    document.getElementById('sftkConfirmCancel')?.addEventListener('click', () => done(false));
    // ✕ is the Cancel button, pressed — so whatever a caller hung on Cancel (a paused walk) holds for it too
    document.getElementById('sftkConfirmX')?.addEventListener('click', () => { const c = document.getElementById('sftkConfirmCancel'); if (c) c.click(); else done(false); });
    document.getElementById('sftkConfirmGo')?.addEventListener('click', () => { if (prod) askProduction(); else done(true); });
    document.getElementById('sftkConfirmAck')?.addEventListener('change', syncGo);
    document.getElementById('sftkConfirmWord')?.addEventListener('input', syncGo);
    document.getElementById('sftkConfirmWord')?.addEventListener('keydown', e => { const go = document.getElementById('sftkConfirmGo'); if (e.key === 'Enter' && go && !go.disabled) go.click(); });
    (document.getElementById('sftkConfirmWord') || document.getElementById('sftkConfirmAck') || document.getElementById('sftkConfirmCancel'))?.focus?.();
    if (typeof onRender === 'function') onRender();
  });
}

// ── The shared dialog shape for everything that is NOT a destructive write ──
// (2026-10-07, user: "we got more places like this both on toolkit and data
// studio"). Same head / band / body / pinned-foot as sftkConfirmDestructive, so
// a gate, a result, a question or a small form looks like the confirmation it
// sits next to. Callers wire their own buttons by id afterwards, as before.
//   sftkDialog({
//     icon: '⚠️', title: 'Paused flow interviews found',
//     sev: 'red' | 'amber' | 'blue' | 'neutral' | 'good',   // the colour of the stakes + primary
//     facts: ['3 interviews', '2 flows'],                    // chips under the title
//     stakes: '<b>…</b> will also be deleted.',              // html, the coloured card (optional)
//     items: [{ label, sub }] | ['…'],                        // the list (optional, filter above 8)
//     bodyHtml: '…',                                          // anything else (optional)
//     note: '↩ …',                                            // the quiet line under the body (optional)
//     actions: [{ id: 'modalCancel', label: 'Cancel' }, { id: 'modalConfirm', label: 'Delete', kind: 'danger' | 'primary' | 'secondary', disabled, attrs: 'data-dsaction="closeModal"' }],
//     gatesHtml: '…',                                         // left side of the foot (optional)
//     onRender() {},
//   });
function sftkDialog(opts) {
  const o = opts || {};
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  if (typeof window.showModal !== 'function') { window.alert(String(o.title || '')); return; }
  const ds = !!document.getElementById('dsModalBox');
  const C = ds
    ? { btn: 'ds-btn', primary: 'ds-btn ds-btn-primary', danger: 'ds-btn ds-btn-danger', input: 'ds-input' }
    : { btn: 'btn btn-secondary', primary: 'btn btn-primary', danger: 'btn btn-danger', input: 'search-input' };
  const sev = ['red', 'amber', 'blue', 'neutral', 'good'].includes(o.sev) ? o.sev : 'neutral';
  const items = Array.isArray(o.items) ? o.items : [];
  const label = i => esc(typeof i === 'string' ? i : (i && i.label) || '');
  const sub = i => (i && typeof i === 'object' && i.sub) ? esc(i.sub) : '';
  const itemsHtml = items.length ? `
    <div class="sftk-cf-items">
      <div class="sftk-cf-items-head"><span class="sftk-cf-items-count">${items.length} ${items.length === 1 ? 'item' : 'items'}</span>
        ${items.length > 8 ? `<input class="${C.input} sftk-cf-filter" id="sftkDialogFilter" placeholder="filter…" autocomplete="off" aria-label="Filter the list">` : ''}</div>
      <div class="sftk-cf-list" role="list">${items.slice(0, 500).map(i => `<div class="sftk-cf-row" role="listitem"><span class="sftk-cf-row-l">${label(i)}</span>${sub(i) ? `<span class="sftk-cf-row-s">${sub(i)}</span>` : ''}</div>`).join('')}${items.length > 500 ? `<div class="sftk-cf-row sftk-confirm-more">…and ${items.length - 500} more</div>` : ''}</div>
    </div>` : '';
  const actions = (Array.isArray(o.actions) && o.actions.length ? o.actions : [{ id: 'modalCancel', label: 'Close' }])
    .map(a => `<button class="${a.kind === 'danger' ? C.danger : a.kind === 'primary' ? C.primary : C.btn}${a.kind === 'danger' || a.kind === 'primary' ? ' sftk-cf-go' : ''}" id="${esc(a.id)}" ${a.disabled ? 'disabled' : ''}${a.title ? ` title="${esc(a.title)}"` : ''}${a.attrs ? ' ' + a.attrs : ''}>${esc(a.label)}</button>`).join('');
  window.showModal(`
    <div class="sftk-cf sftk-cf-sev-${sev}">
      <div class="sftk-cf-head">
        ${o.icon ? `<span class="sftk-cf-icon" aria-hidden="true">${o.icon}</span>` : ''}
        <div class="sftk-cf-headtext">
          <h2 class="sftk-cf-title">${esc(o.title || '')}</h2>
          ${Array.isArray(o.facts) && o.facts.length ? `<div class="sftk-cf-facts">${o.facts.map(f => `<span class="sftk-cf-fact">${esc(f)}</span>`).join('')}</div>` : ''}
        </div>
      </div>
      <div class="sftk-cf-body">
        ${o.stakes ? `<div class="sftk-cf-stakes sftk-confirm-rev">${o.stakes}</div>` : ''}
        ${itemsHtml}
        ${o.bodyHtml ? `<div class="sftk-cf-extra">${o.bodyHtml}</div>` : ''}
        ${o.note ? `<div class="sftk-cf-undo sftk-confirm-undo">${esc(o.note)}</div>` : ''}
      </div>
      <div class="sftk-cf-foot">
        <div class="sftk-cf-gates">${o.gatesHtml || ''}</div>
        <div class="sftk-cf-actions">${actions}</div>
      </div>
    </div>`);
  const box = document.getElementById(ds ? 'dsModalBox' : 'modalBox');
  box?.classList.add('sftk-cf-host');
  // the host class leaves with the dialog, whichever way it closes
  const mo = new MutationObserver(() => { if (!box.querySelector('.sftk-cf')) { box.classList.remove('sftk-cf-host'); mo.disconnect(); } });
  if (box) mo.observe(box, { childList: true });
  document.getElementById('sftkDialogFilter')?.addEventListener('input', e => {
    const q = String(e.target.value || '').trim().toLowerCase();
    box?.querySelectorAll('.sftk-cf-list .sftk-cf-row:not(.sftk-confirm-more)').forEach(r => { r.style.display = !q || r.textContent.toLowerCase().includes(q) ? '' : 'none'; });
  });
  if (typeof o.onRender === 'function') o.onRender();
}
if (typeof globalThis !== 'undefined') globalThis.sftkDialog = sftkDialog;

// Is this org one where a write must also be confirmed by typing its name?
// The Connected Orgs page stores every org seen (sftk_orgs: orgType from the
// org's own IsSandbox / trial answer, and the user's 🛑 Guard as production
// flag). Both pages share that storage, so both answer the same way.
// Returns { production: boolean, label: string, why: string }.
async function sftkOrgWriteGate(orgUrl, orgs) {
  const url = String(orgUrl || '');
  if (!url) return { production: false, label: '', why: 'no org' };
  let all = orgs;
  if (!all) {
    try { all = (await chrome.storage.local.get('sftk_orgs')).sftk_orgs || {}; } catch (_) { all = {}; }
  }
  const key = u => String(u || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.lightning\.force\.com$/, '.my.salesforce.com');
  const want = key(url);
  const hit = Object.entries(all || {}).find(([u]) => key(u) === want);
  let o = hit ? hit[1] : null;
  const label = (o && o.label) || want.replace(/\.my\.salesforce\.com$/, '');
  if (o && o.guardAsProd === true) return { production: true, label, why: 'guarded as production' };
  const fresh = !!(o && o.orgType && (Date.now() - (o.orgTypeAt || 0)) < 7 * 864e5);
  // Not remembered, or remembered too long ago: ask the org itself, the way
  // Data Studio's Connected Orgs page does (IsSandbox / trial / Developer
  // Edition → not production; anything else → production), through the live
  // session the background already holds for that tab. Stored for both pages.
  if (!fresh && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
    try {
      const ask = msg => new Promise(res => chrome.runtime.sendMessage(msg, r => res(r)));
      const sessions = (await ask({ type: 'GET_ALL_SF_SESSIONS' }))?.sessions || [];
      const sess = sessions.find(x => key(x.orgUrl) === want);
      if (sess && sess.sid) {
        const q = await ask({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true,
          query: 'SELECT IsSandbox, OrganizationType, TrialExpirationDate FROM Organization' });
        const rec = q && q.records && q.records[0];
        if (rec) {
          const type = rec.IsSandbox ? 'sandbox' : (rec.OrganizationType === 'Developer Edition' || rec.TrialExpirationDate) ? 'dev' : 'production';
          const storeUrl = hit ? hit[0] : sess.orgUrl;
          all = all || {};
          // Read again right before the write and change this ONE org: the copy read above is two network calls
          // old, and writing it back whole erased a read-only or guard mark another page had set since (2026-12-20).
          let cur = all;
          try { cur = (await chrome.storage.local.get('sftk_orgs')).sftk_orgs || {}; } catch (_) { cur = all; }
          cur[storeUrl] = { ...(cur[storeUrl] || all[storeUrl] || {}), label: (cur[storeUrl] && cur[storeUrl].label) || (all[storeUrl] && all[storeUrl].label) || sess.label || label, orgType: type, orgTypeAt: Date.now() };
          try { await chrome.storage.local.set({ sftk_orgs: cur }); } catch (_) {}
          all[storeUrl] = cur[storeUrl];
          o = cur[storeUrl];
        }
      }
    } catch (_) { /* fall through to the fail-closed answer below */ }
  }
  if (o && o.orgType === 'production') return { production: true, label: (o.label || label), why: 'production org' };
  if (o && (o.orgType === 'sandbox' || o.orgType === 'dev')) return { production: false, label: (o.label || label), why: o.orgType };
  // Fail closed (the project's rule): an org whose type could not be read is
  // treated as production — the typed name costs a few seconds, a blind
  // write into production costs a lot more.
  return { production: true, label, why: 'org type unknown — treated as production' };
}

if (typeof globalThis !== 'undefined') {
  globalThis.sftkOrgWriteGate = sftkOrgWriteGate;
}

if (typeof globalThis !== 'undefined') {
  globalThis.sftkConfirmDestructive = sftkConfirmDestructive;
}
