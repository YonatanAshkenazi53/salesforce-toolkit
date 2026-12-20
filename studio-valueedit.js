'use strict';
// ✏ Values — the dialog on the Deploy page where a record (or every selected
// record) is given the values it is written with (user 2026-10-27: "change the
// whole record fields and deploy them as the user selected … along with
// lookups … one or many"). Every writable field of the object, the source's
// value beside it (and the target's, on a Changed row), a box to type the value
// that is written instead; lookups are picked from the target org, right here.
// The storage and the write-time rules are in sftk-valueedit.js; lookup picks
// go to the same place as the 🔗 lookups panel (node.lookupOverrides).

// p: the deployment (for a child object a VIEW rooted at that node; node is the
// real tree node, so a pick lands on the saved tree). srcIds: one id or many.
// tgtId: the paired target record on a Changed row, else null. mode: 'ins'|'chg'.
// WHO THE RECORD WILL BELONG TO, in words (owner 2026-11-19: "here you dont see who will be the user in the target").
// The engine: owners are copied only when the deployment matches owners; then a USER is matched in the target, a
// queue is not; with no match the deployment's fallback user gets it, and with none set the user who runs the
// deployment does. PURE.
//   o: { many, mapOn, src: { name, queue } | null, me (the running user's name in the target, '' = not read),
//        fallbackName, tgtL }
function sftkVeOwnerWill(o) {
  const x = o || {}, tl = x.tgtL || 'the target';
  const me = x.me ? `${x.me} (you — the user who runs the deployment)` : 'you — the user who runs the deployment';
  const last = x.fallbackName ? `the fallback owner ${x.fallbackName}` : me;
  if (!x.mapOn) return x.many ? `${me}. This deployment does not copy owners.` : `${me}. This deployment does not copy owners — pick a user or a queue here to give the record to someone else.`;
  if (x.many) return `each record’s owner, matched in ${tl} — and where there is no such user, ${last}.`;
  if (x.src && !x.src.queue) return `the user in ${tl} that matches ${x.src.name} — and when there is no such user, ${last}.`;
  if (x.src) return `the queue in ${tl} with the same API name as ${x.src.name}, when it takes this object — and when there is none, ${last}.`;
  return `${last}.`;
}
// The whole sentence of the Owner row. A NEW record (mode 'ins') "will belong to" someone — sftkVeOwnerWill. A
// CHANGED record (mode 'chg', o.upd) already has an owner in the target, and the update (studio-reconcile.js,
// sftkRecOwnerThenTyped) never hands it to the running user: owners not copied → OwnerId is not sent and the owner
// stays; owners matched → the active user of the same NAME, else the fallback user, else the owner stays (QA 1.1,
// finding 47: the row said "Will belong to <you>" on a Changed record). PURE.
//   o: sftkVeOwnerWill's, and { upd, tgtName (the record's owner in the target now, '' = not read) }
function sftkVeOwnerLine(o) {
  const x = o || {};
  if (!x.upd) return 'Will belong to ' + sftkVeOwnerWill(x);
  const tl = x.tgtL || 'the target';
  const cur = x.tgtName || 'its current owner';
  if (!x.mapOn) return x.many
    ? `Each record keeps its current owner in ${tl} — the update does not change owners. This deployment does not copy owners.`
    : `Stays with ${cur} in ${tl} — the update does not change the owner. This deployment does not copy owners — pick a user or a queue here to give the record to someone else.`;
  const fb = x.fallbackName ? `the fallback owner ${x.fallbackName}` : '';
  if (x.many) return `Each record is given the active user in ${tl} that matches its owner (by Federation ID, e-mail or name) — and where no single user matches, ${fb || 'the record keeps its current owner'}.`;
  if (!x.src) return `Stays with ${cur} in ${tl} — the source record’s owner could not be read, so the update does not change the owner.`;
  if (x.src.queue) return `Will be given to the queue in ${tl} with the same API name as ${x.src.name}, when it takes this object — and when there is none, ${fb || `it stays with ${cur}`}.`;
  return `Will be given to the active user in ${tl} that matches ${x.src.name} (by Federation ID, e-mail or name) — and when no single user matches, ${fb || `it stays with ${cur}`}.`;
}
// WHO THE RECORD BELONGS TO AFTER THE WRITE, as one name — shown first on the Owner row, before the sentence that
// explains it (owner 2026-11-27: "i want to see who the final owner will be on the actual write. in the right side").
// '' when it cannot be named from here (a queue matched by API name, several records). PURE.
//   o: sftkVeOwnerLine's, and { matched: the active user in the target with the source owner's name, '' = none }
function sftkVeOwnerFinal(o) {
  const x = o || {};
  if (x.many) return '';
  const stays = x.upd ? (x.tgtName || '') : (x.me || '');
  if (!x.mapOn) return stays;
  if (x.src && x.src.queue) return '';
  if (x.src && x.matched) return x.matched;
  return x.fallbackName || stays;
}
// PURE. Several records of the target carry the name a lookup is matched by: the choice, one button a record, each told
// apart by the day it was created and the end of its Id. Nothing is chosen for the user; until one is, the run leaves the lookup empty (it does not guess).
function sftkVeCopiesHtml(recs, name, refObj, tgtLabel, escFn) {
  const e = typeof escFn === 'function' ? escFn : (x => String(x));
  const list = (recs || []).filter(x => x && x.Id);
  const n = list.length, more = n >= 5 ? '+' : '';
  return `⚠ ${n}${more} ${e(refObj)} records are named “${e(name)}” in ${e(tgtLabel)}. Choose one; until you do, the run leaves this lookup empty:`
    + `<div class="ds-ve-copies">` + list.map((x, i) => `<button class="ds-lkpo-hit" data-ve-hit="${e(x.Id)}" data-ve-name="${e(x.Name != null ? x.Name : x.Id)}" title="${e(x.Id)}">${e(x.Name != null ? x.Name : x.Id)} <span class="ds-ve-copy-how">created ${e(String(x.CreatedDate || '').slice(0, 10) || '?')} · …${e(String(x.Id).slice(-6))}</span></button>`).join('') + `</div>`;
}
// PURE. Would a run bring a missing parent of this object along? The same list as sftkBringableParent in
// background.js (a test holds the two equal): users, groups, record types and the like are set up in an org, never copied.
function sftkVeBringable(refObj) {
  const NO = new Set(['User', 'Group', 'Profile', 'UserRole', 'RecordType', 'Organization', 'BusinessHours', 'PermissionSet',
    'PermissionSetGroup', 'UserLicense', 'Network', 'Site', 'Folder', 'EmailTemplate', 'BrandTemplate', 'Document', 'CollaborationGroup',
    'CurrencyType', 'Holiday', 'Period', 'FiscalYearSettings', 'Territory2', 'Territory2Model', 'Territory2Type', 'ApexClass', 'Report',
    'Dashboard', 'ContentWorkspace', 'Calendar', 'Community', 'CallCenter', 'ExternalDataSource', 'NamedCredential', 'ConnectedApplication',
    'Pricebook2', 'DandBCompany']);
  return !!refObj && !NO.has(String(refObj));
}
// IS THE PARENT A LOOKUP POINTS AT WRITTEN BY THIS SAME RUN? The tree's objects are walked with the page's scan:
// a parent the target lacks is inserted with the record ("parent missing — comes along" on the row), and the lookup
// is connected to it, so the window must not call that lookup empty (owner 2026-11-27). PURE.
//   → { inTree: refObj is an object of the deployment, comes: parentId is one of its records the target lacks,
//       pairedId: the target record the scan matched parentId with ('' = none) — its name may differ from the source's }
function sftkVeParentInRun(tree, scan, refObj, parentId) {
  const out = { inTree: false, comes: false, pairedId: '' };
  const walk = (node, key) => {
    if (!node) return;
    if ((node.objectType || node.childSObject) === refObj) {
      out.inTree = true;
      const s = key === '' ? scan : (scan && scan.children && scan.children[key]);
      if (parentId && s && (s.missingInTarget || []).some(r => (r && r.sourceId ? r.sourceId : r) === parentId)) out.comes = true;
      if (parentId && s && !out.pairedId) { const hit = [...(s.changed || []), ...(s.identical || [])].find(r => r && r.sourceId === parentId && r.targetId); if (hit) out.pairedId = hit.targetId; }
    }
    (node.children || []).forEach((c, i) => walk(c, key === '' ? String(i) : key + '.' + i));
  };
  walk(tree, '');
  return out;
}
// WHAT THE OWNER ROW MAY SAY ABOUT THE FALLBACK on THIS object (QA 1.1 regression, finding 13: the row promised
// "the fallback owner Support (queue)" on an Account, which that queue does not take). The engine
// (background.js, sftkOwnerFallbackFor) uses a fallback USER on every object, and a fallback QUEUE only on an
// object that queue takes — elsewhere a new record goes to the running user and a changed one keeps its owner. PURE.
//   o: { id (the fallback's id), name, canQueue (this object's owner can be a queue),
//        takes (true | false | null = the target could not be asked), obj, tgtL }
//   → { name ('' = the fallback is not used on this object), note (a sentence that says why, or '') }
function sftkVeFallbackSaid(o) {
  const x = o || {}, name = String(x.name || ''), obj = x.obj || 'this object', tl = x.tgtL || 'the target';
  if (!name) return { name: '', note: '' };
  if (!/^00G/.test(String(x.id || ''))) return { name, note: '' };
  if (!x.canQueue) return { name: '', note: `The fallback owner ${name} is not used here — ${obj} records cannot be owned by a queue.` };
  if (x.takes === true) return { name, note: '' };
  if (x.takes === false) return { name: '', note: `The fallback owner ${name} is not used here — that queue does not take ${obj} in ${tl}.` };
  return { name: `${name}, when that queue takes ${obj}`, note: '' };
}
// The name of the user who runs the deployment, in that org ('' when it cannot be read). One read per org AND
// session: Login As, or signing in as someone else, puts another user's sid on the same org URL, and the name is
// then read again (QA 1.1, finding 64: keyed by the org alone, the row kept naming the user before the switch).
const _sftkVeMe = new Map();   // org URL → { sid, name }
async function sftkVeRunningUser(sess) {
  if (!sess || !sess.sid) return '';
  const k = String(sess.orgUrl || '');
  const hit = _sftkVeMe.get(k);
  if (hit && hit.sid === sess.sid) return hit.name;
  let name = '';
  try {
    const u = await sendBg({ type: 'SF_REST_GET', orgUrl: sess.orgUrl, sid: sess.sid, path: 'services/oauth2/userinfo', _suppressError: true });
    name = (u && !u.error && (u.name || u.preferred_username)) || '';
    if (!name) { const c = await sendBg({ type: 'SF_REST_GET', orgUrl: sess.orgUrl, sid: sess.sid, path: 'services/data/v62.0/chatter/users/me', _suppressError: true }); name = (c && !c.error && (c.displayName || c.name)) || ''; }
  } catch (_) { name = ''; }
  if (name) _sftkVeMe.set(k, { sid: sess.sid, name }); else _sftkVeMe.delete(k);
  return name;
}
// The saved deployment a record editor's profile stands for. The Deploy page opens the editor of a non-root object
// with a child-rooted copy that keeps the deployment's id; anything that SAVES must go to the stored object.
function sftkVeSavedProfile(p, profiles) {
  if (!p || !Array.isArray(profiles)) return p;
  return profiles.find(x => x && x.id === p.id) || p;
}
// PURE. Do the source's and the target's value of one field differ? Empty is empty, whatever it is stored as.
function sftkVeDiffers(srcVal, tgtVal) {
  const t = v => (v === null || v === undefined) ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return t(srcVal) !== t(tgtVal);
}
// PURE. The sentence under the table about typed values in fields data blending covers. plain: the Set of source ids
// marked as not blended. Every record marked: the typed value is written. Some: both are said, with the count.
function sftkVePiiNote(piiPolicy, ids, plain) {
  if (!(piiPolicy && Object.values(piiPolicy).some(Boolean))) return '';
  const list = ids || [], n = plain ? list.filter(id => plain.has(String(id))).length : 0;
  if (n && n === list.length) return n === 1
    ? ' This record is marked as not blended: a value typed in a field data blending covers is written as typed.'
    : ' These records are marked as not blended: a value typed in a field data blending covers is written as typed.';
  return ' A field the PII policy covers keeps its blended value — the policy wins.'
    + (n ? ` Except for the ${n.toLocaleString('en-US')} of these ${list.length.toLocaleString('en-US')} records marked as not blended: there the typed value is written.` : '');
}
async function sftkOpenValueEditor(p, obj, node, srcIds, tgtId, label, mode, onSaved, opts) {
  const ids = [...new Set((Array.isArray(srcIds) ? srcIds : [srcIds]).filter(Boolean))];
  if (!ids.length || !node) return;
  const many = ids.length > 1;
  const srcL = orgLabel(p.sourceOrg), tgtL = orgLabel(p.targetOrg);
  showModal(`<div class="ds-modal-header">${many ? `✏ One value for all ${ids.length.toLocaleString('en-US')} selected ${esc(obj)} records` : `▸ Record · ${esc(obj)} · ${esc(label || ids[0])}`}
      <span class="ds-dc-modal-sub">${many
        ? `a value typed here is written to EVERY one of the ${ids.length.toLocaleString('en-US')} records, the same value on each — a field left empty keeps each record's own value; a lookup picked here points every record at that one ${esc(tgtL)} record`
        : `every writable field and lookup, with the value this record is written with in ${esc(tgtL)} — change any box and it is saved as you type; a record picked for a lookup is where it points`}</span>
      <button class="ds-btn ds-btn-xs ds-dc-modal-close" data-dsaction="closeModal" title="Close">✕</button></div>
    <div class="ds-modal-body ds-dc-modal-body"><div id="dsValEdHost" class="ds-ve"><div class="ds-drift-compare-loading ds-rec-opening">${window.sftkCat ? window.sftkCat('Reading the record…') : ''}</div><div class="ds-drift-compare-loading" hidden>Reading the fields…</div></div></div>`);
  const host = eid('dsValEdHost');
  if (!host) return;
  const all = _buildAllSessions();
  const srcSess = _resolveSession(p.sourceOrg, all), tgtSess = _resolveSession(p.targetOrg, all);
  if (!srcSess || !srcSess.sid) { host.innerHTML = `<div class="ds-drift-compare-err">⚠ Open ${esc(srcL)} in a Chrome tab to read the record's fields.</div>`; return; }
  const desc = await describe(obj, srcSess.orgUrl, srcSess.sid);
  if (!host.isConnected) return;
  if (!desc || !Array.isArray(desc.fields)) { host.innerHTML = `<div class="ds-drift-compare-err">⚠ ${esc(obj)} could not be described in ${esc(srcL)}.</div>`; return; }
  const fm = node.fieldMappings || {};
  const fields = sftkValEditFields(desc.fields, fm, mode);
  const tf = f => (fm[f] !== undefined && fm[f] !== null && fm[f] !== '') ? fm[f] : f;
  const lkpCfg = node.lookupResolutions || {};

  // the source record's own values (one record), and the target's on a Changed row
  let tgtReadErr = '';   // why the TARGET record could not be read
  let readErr = '';   // why the source record could not be read — said on the page, never shown as "empty" (2026-11-05)
  // columns the org refused for the running user ("No such column 'X'": describe lists a field the user cannot
  // query — screenshot 2026-11-07, SFTK_Dbg_Count__c). They are dropped and the read is tried again, and named.
  const unreadable = [];
  const q = async (sess, id, cols) => {
    let use = [...cols];
    for (let attempt = 0; attempt < 8; attempt++) {
      const r = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true, query: `SELECT ${['Id', ...use].join(',')} FROM ${obj} WHERE Id = '${id}'` });
      const bad = r && r.error ? /No such column '([^']+)'/i.exec(String(r.error)) : null;
      if (bad && use.some(c => c.toLowerCase() === bad[1].toLowerCase())) {
        use = use.filter(c => c.toLowerCase() !== bad[1].toLowerCase());
        if (!unreadable.some(u => u.toLowerCase() === bad[1].toLowerCase())) unreadable.push(bad[1]);
        continue;
      }
      if (!r || r.error) { readErr = (r && r.error) ? String(r.error) : 'no answer'; return null; }
      readErr = (r.records && r.records[0]) ? '' : 'the record is not there (deleted, or not visible to you)';
      return (r.records && r.records[0]) || null;
    }
    readErr = 'too many of its fields could not be read';
    return null;
  };
  const isUnread = name => unreadable.some(u => u.toLowerCase() === String(name).toLowerCase());
  // Record Type (user 2026-11-07: "we dont show record type for records, i want to be able to edit them too"):
  // the source's by name, and a pick among the target's — stored as RecordTypeId, which the engine writes as-is
  // (a record without a pick lands on the target's type of the same API name, as before).
  const rtInfos = (desc.recordTypeInfos || []).filter(r => r && r.recordTypeId);
  const hasRt = rtInfos.some(r => !r.master);
  let tgtRts = [];
  if (hasRt && tgtSess && tgtSess.sid) {
    const td = await describe(obj, tgtSess.orgUrl, tgtSess.sid);
    if (!host.isConnected) return;
    tgtRts = ((td && td.recordTypeInfos) || []).filter(r => r && r.recordTypeId && r.available !== false);
  }
  const rtCols = hasRt ? ['RecordTypeId', 'RecordType.Name', 'RecordType.DeveloperName'] : [];
  // Owner (user 2026-11-08: "we need to show ownerid and to make sure user can select queues or users"): the source
  // owner by name, and a pick of a USER or a QUEUE in the target — stored as the value OwnerId, which the engine
  // writes after its own owner mapping and before the identity stamp (background.js, ✏ TYPED VALUES).
  const ownerFld = (desc.fields || []).find(f => f.name === 'OwnerId');
  const hasOwner = !!ownerFld;
  // Owner.Type exists only where the owner can be a queue (Owner is then the polymorphic Name object); on an
  // Account it is "No such column" and the whole read would fail (live 2026-11-08: the source owner read "empty")
  const ownerCanQueue = !!(ownerFld && (ownerFld.referenceTo || []).includes('Group'));
  const ownCols = hasOwner ? ['OwnerId', 'Owner.Name', ...(ownerCanQueue ? ['Owner.Type'] : [])] : [];
  let srcRec = null, tgtRec = null;
  if (!many) {
    const plain = fields.filter(f => !f.reference).map(f => f.name);
    const refs = fields.filter(f => f.reference && f.relationshipName && !(f.refTo.length > 1)).map(f => `${f.relationshipName}.Name`);
    const refIds = fields.filter(f => f.reference).map(f => f.name);   // the lookup's own id too — the landing line needs it
    // the object's name field is read too (a Lead's or a Contact's Name is not writable): the run reads it, and a
    // record's fabricated persona is hashed over it — ▸ record's "written as" must land where the run lands
    // (live 2026-11-08: without it ▸ record said "Emma Levi" and the run wrote "Peter Nguyen")
    const nameCol = ((desc.fields || []).find(f => f.nameField) || {}).name;
    const extra = nameCol && !plain.includes(nameCol) ? [nameCol] : [];
    srcRec = await q(srcSess, ids[0], [...plain, ...extra, ...refIds, ...refs, ...rtCols, ...ownCols]);
    if (!srcRec) srcRec = await q(srcSess, ids[0], [...plain, ...extra, ...refIds, ...rtCols, ...ownCols]);   // a related object without a Name field — read without the lookups' names
    if (!srcRec && ownCols.length) srcRec = await q(srcSess, ids[0], [...plain, ...extra, ...refIds, ...rtCols]);   // an org that refuses Owner.Type — without the owner columns
    // each side keeps ITS OWN error (QA 2026-11-11): the target read used to overwrite the source's, so a failed source
    // read was shown as an empty record once the target answered, and a failed target read was blamed on the source
    const srcReadErr = srcRec ? '' : readErr; readErr = '';
    if (tgtId && tgtSess && tgtSess.sid) { const tp = [...new Set(plain.map(tf))]; tgtRec = await q(tgtSess, tgtId, [...tp, ...refs, ...rtCols, ...ownCols]); if (!tgtRec) tgtRec = await q(tgtSess, tgtId, [...tp, ...rtCols]); }
    tgtReadErr = (tgtId && !tgtRec) ? readErr : ''; readErr = srcReadErr;
    if (!host.isConnected) return;
  }
  const val = v => (v === null || v === undefined || v === '') ? '<span class="ds-dc-empty">empty</span>' : `<span class="ds-dc-v" title="${esc(String(v))}">${esc(typeof v === 'object' ? JSON.stringify(v) : String(v))}</span>`;
  const relName = f => { const rel = srcRec && f.relationshipName && srcRec[f.relationshipName]; return rel && rel.Name != null ? rel.Name : null; };
  const tgtRel = f => { const rel = tgtRec && f.relationshipName && tgtRec[f.relationshipName]; return rel && rel.Name != null ? rel.Name : null; };
  const hint = t => t === 'date' ? 'YYYY-MM-DD' : t === 'datetime' ? '2026-10-27T09:30:00Z' : t === 'boolean' ? 'true / false' : (t === 'int' || t === 'long') ? 'a whole number' : (t === 'double' || t === 'currency' || t === 'percent') ? 'a number' : 'type a value…';
  const ovOf = id => sftkValOvGet(node, p.targetOrg, id);
  // for many records the box shows a value only when every record carries the same one
  const sameOv = f => { const vs = ids.map(id => ovOf(id)); if (!vs.every(o => f.name in o)) return undefined; const first = vs[0][f.name]; return vs.every(o => JSON.stringify(o[f.name]) === JSON.stringify(first)) ? first : undefined; };
  // a field typed on SOME of the records, or with different values: its box is empty, but it is NOT "nothing typed"
  // — said on the row and left alone by Save unless the user acts on it (2026-11-14: Save erased those values)
  const mixedOv = f => many && !f.reference && sameOv(f) === undefined && ids.some(id => f.name in ovOf(id));
  const lkpOf = id => (typeof sftkLkpOvGet === 'function') ? sftkLkpOvGet(node, p.targetOrg, id) : {};
  // what is changed on the one record of the dialog: typed values, the owner, the record type and picked lookups
  const nChanged = () => Object.keys(sftkValOvGet(node, p.targetOrg, ids[0])).length + Object.keys(lkpOf(ids[0])).length;
  const sameLkp = f => { const vs = ids.map(id => lkpOf(id)[f.name] || ''); return vs.every(v => v === vs[0]) ? vs[0] : (vs.some(Boolean) ? '__mixed__' : ''); };
  const nameOf = id => (typeof _lkpNameCache !== 'undefined' && _lkpNameCache.get(id)) || id;
  // the picked record, said under the field (user 2026-10-31: "see it selected under the field and not using the red needle")
  const pickLine = (field, id, name) => `<span class="ds-ve-lkp-pick">✓ points at <b>${esc(name)}</b> <span class="ds-dep-muted">${esc(id)}</span></span> <button class="ds-btn ds-btn-xs" data-ve-lkp-clear="${esc(field)}" title="Forget this pick — the lookup is matched by name again">✕ back to matching by name</button>`;
  const matchLine = field => `<span class="ds-dep-muted">matched by ${esc((lkpCfg[field] && lkpCfg[field].matchField) || 'Name')} in ${esc(tgtL)}</span>`;

  // one record: the box holds the value that IS written — the typed one, else the source's, as text
  // (user via a colleague 2026-11-05: "when I click a record I see an empty record; I want to see every value
  // of the record that will be created and change any field"). Many records: the box is the one value for all.
  const asText = v => (v === null || v === undefined) ? '' : typeof v === 'boolean' ? String(v) : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const srcText = f => (!many && srcRec) ? asText(srcRec[f.name]) : '';
  // one record that the target holds too: which fields differ between the two orgs. They are listed first and marked,
  // so this window says what the compare window said (owner 2026-12-06, on the compare window of a changed record:
  // "why i can't see all the values and change them here? like when i click record on insert. it looks different").
  // A lookup is compared by the NAME of the record it points at: the ids of two orgs are never the same.
  const differs = f => {
    if (many || !tgtId || !srcRec || !tgtRec) return false;
    if (f.reference) return sftkVeDiffers(relName(f) != null ? relName(f) : (srcRec[f.name] ? 'set' : ''), tgtRel(f) != null ? tgtRel(f) : (tgtRec[tf(f.name)] ? 'set' : ''));
    return sftkVeDiffers(srcRec[f.name] === '' ? null : srcRec[f.name], tgtRec[tf(f.name)] === '' ? null : tgtRec[tf(f.name)]);
  };
  // a one-line box drops every line break of the text it is given, and the flattened text was then saved and written
  // (release review 2026-12-19): text that can hold more than one line gets a box that holds it
  const multi = (f, text) => f.type === 'textarea' || /[\r\n]/.test(String(text || '')) || /[\r\n]/.test(srcText(f));
  const row = f => {
    const cur = f.reference ? sameLkp(f) : sameOv(f);
    const mixed = mixedOv(f);
    const edited = f.reference ? !!cur : (cur !== undefined || mixed);
    const isNull = !f.reference && cur === null;
    const boxText = isNull ? '' : cur !== undefined ? asText(cur) : srcText(f);
    // a field empty in the source is marked ∅ from the start — it IS written empty — and a typed value lifts the mark
    // (user 2026-11-07: "by default זה יסומן בתור ריק אלא אם כן המשתמש אמר אחרת. כמובן שאפשר לתת לו לבטל ולהכניס ערך")
    const unread = !many && isUnread(f.name);   // the org refused this column for the running user: not "empty", unknown
    const dflEmpty = !many && !f.reference && !isNull && cur === undefined && !!srcRec && srcText(f) === '' && !unread;
    const boxHint = isNull ? 'written empty' : dflEmpty ? 'empty' : unread ? 'could not be read for your user — type a value, or leave it' : mixed ? 'different values per record — each keeps its own unless you type one for all' : many ? esc(f.picklist ? 'pick a value (API name is written)…' : hint(f.type)) : (srcText(f) ? '' : 'type a value, or leave it empty');
    const cls = `ds-ve-row${edited ? ' ds-ve-row-on' : ''}${isNull ? ' ds-ve-null-on' : ''}${dflEmpty ? ' ds-ve-empty-dfl' : ''}${differs(f) ? ' ds-ve-row-diff' : ''}`;
    const srcCell = many ? '' : `<td class="ds-ve-src">${unread ? '<span class="ds-dc-empty" title="The org refused this column for your user — the value is unknown, not empty">not readable</span>' : f.reference ? (relName(f) != null ? `${val(relName(f))}<div class="ds-dep-muted">${esc(String(srcRec[f.name] || ''))}</div>` : val(srcRec ? srcRec[f.name] : null)) : val(srcRec ? srcRec[f.name] : null)}</td>`;
    const tgtCell = many || !tgtId ? '' : `<td class="ds-ve-tgt">${f.reference ? (tgtRel(f) != null ? val(tgtRel(f)) : val(tgtRec ? tgtRec[tf(f.name)] : null)) : val(tgtRec ? tgtRec[tf(f.name)] : null)}</td>`;
    const refObj = f.reference ? ((lkpCfg[f.name] && lkpCfg[f.name].matchObject) || f.refTo[0] || '') : '';
    const editor = f.reference
      ? `<div class="ds-ve-lkp" data-ve-lkp="${esc(f.name)}" data-ve-refobj="${esc(refObj)}" data-ve-srcname="${esc(relName(f) == null ? '' : String(relName(f)))}">
          ${refObj ? `<input type="search" class="ds-input ds-input-sm ds-ve-lkp-in${cur && cur !== '__mixed__' ? ' ds-ve-lkp-in-on' : ''}" value="${cur && cur !== '__mixed__' ? esc(nameOf(cur)) : ''}" placeholder="🔍 pick a ${esc(refObj)} in ${esc(tgtL)}…" aria-label="Pick the ${esc(refObj)} this lookup points at"><div class="ds-lkpo-results ds-ve-lkp-res" style="display:none"></div>` : ''}
          <div class="ds-ve-lkp-cur">${cur === '__mixed__' ? '<span class="ds-dep-muted">different picks per record</span>' : cur ? pickLine(f.name, cur, nameOf(cur)) : matchLine(f.name)}</div>
          ${!many && refObj && relName(f) != null ? `<div class="ds-ve-land" data-ve-land="${esc(f.name)}"${cur ? ' style="display:none"' : ''}>⏳ where it lands in ${esc(tgtL)}…</div>` : ''}
        </div>`
      : `<div class="ds-ve-edit"><${multi(f, boxText) ? 'textarea rows="3"' : 'input type="text"'} class="ds-input ds-input-sm ds-ve-in" data-ve-field="${esc(f.name)}" data-ve-type="${esc(f.type)}" data-ve-src="${esc(srcText(f))}"${unread ? ' data-ve-unread="1"' : ''}${mixed ? ' data-ve-mixed="1"' : ''}${multi(f, boxText) ? '' : ` value="${esc(boxText)}"`} placeholder="${boxHint}" ${f.picklist ? `list="dsVeList_${esc(f.name)}"` : ''} aria-label="The value ${esc(f.label)} is written with" ${isNull ? 'disabled' : ''}>${multi(f, boxText) ? `\n${esc(boxText)}</textarea>` : ''}
          ${f.picklist ? `<datalist id="dsVeList_${esc(f.name)}">${f.picklist.map(v => `<option value="${esc(v.value)}" label="${esc(v.label === v.value ? v.label : `${v.label} · API ${v.value}`)}">`).join('')}</datalist>` : ''}
          <button class="ds-btn ds-btn-xs ds-ve-null${isNull || dflEmpty ? ' ds-btn-primary' : ''}" data-ve-null="${esc(f.name)}" title="${isNull ? 'Written empty — click to type a value instead' : dflEmpty ? 'Empty in the source, written empty — type a value instead' : 'Write this field empty'}">∅</button>
          <button class="ds-btn ds-btn-xs ds-ve-clear" data-ve-clear="${esc(f.name)}" title="${mixed ? 'Forget every record\'s own typed value for this field — the source\'s values are written' : many ? 'Keep each record\'s own value' : 'Back to the source\'s value'}" ${edited ? '' : 'style="visibility:hidden"'}>✕</button>
          <div class="ds-ve-err" data-ve-err="${esc(f.name)}"></div></div>`;
    return `<tr class="${cls}" data-ve-row="${esc(f.name)}" data-ve-search="${esc((f.label + ' ' + f.name).toLowerCase())}"><th scope="row">${esc(f.label)}${differs(f) ? ' <span class="ds-ve-diff-chip" title="The source and the target hold different values in this field">differs</span>' : ''}<div class="ds-dep-muted">${esc(f.name)}${f.name !== tf(f.name) ? ` → ${esc(tf(f.name))}` : ''} · ${esc(f.reference ? `lookup (${f.refTo.join(' / ')})` : f.type)}</div></th>${srcCell}${tgtCell}<td class="ds-ve-cell">${editor}</td></tr>`;
  };
  // what a person looks for first: the typed fields, then the fields the source holds a value in, then the rest
  const has = f => { if (f.reference ? !!sameLkp(f) : sameOv(f) !== undefined) return 2; if (!srcRec) return 0; const v = f.reference && f.relationshipName ? (relName(f) != null || srcRec[f.name]) : srcRec[f.name]; return v !== null && v !== undefined && v !== '' ? 1 : 0; };
  fields.sort((a, b) => (Number(differs(b)) - Number(differs(a))) || (b.nameField - a.nameField) || (has(b) - has(a)) || a.label.localeCompare(b.label));
  const nDiff = fields.filter(differs).length, showDiff = !many && !!tgtId && !!srcRec && !!tgtRec;
  const nEdited = fields.filter(f => f.reference ? !!sameLkp(f) : (sameOv(f) !== undefined || mixedOv(f))).length;
  // the Record Type row: the source's type by name; a pick among the target's types, else the type of the same API name
  const rtRow = () => {
    if (!hasRt) return '';
    const picks = ids.map(id => ovOf(id).RecordTypeId);
    const cur = picks.every(v => v === picks[0]) ? picks[0] : '__mixed__';
    const srcRt = srcRec && srcRec.RecordType ? srcRec.RecordType : null;
    const srcDev = srcRt ? srcRt.DeveloperName : '';
    const same = srcDev ? tgtRts.find(r => r.developerName === srcDev) : null;
    const dflText = many ? 'each record’s own type, by API name'
      : srcDev ? (same ? `${same.name} (${same.developerName})` : `⚠ ${tgtL} has no record type named ${srcDev} — written with its default type`)
      : `${tgtL}’s default type`;
    // 2026-12-01 (owner, on the box reading "the same type in <org>: SFTK Live A": "should show this on default" —
    // the type by its own name, as a pick reads). The matched type is the default line itself, so it is not listed
    // a second time unless it is the user's own pick.
    const opts = tgtRts.filter(r => !(same && !many && r.recordTypeId === same.recordTypeId && cur !== r.recordTypeId)).map(r => `<option value="${esc(r.recordTypeId)}" ${cur === r.recordTypeId ? 'selected' : ''}>${esc(r.name)} (${esc(r.developerName)})${r.master ? ' — Master' : ''}</option>`).join('');
    return `<tr class="ds-ve-row ds-ve-rt${cur && cur !== '__mixed__' ? ' ds-ve-row-on' : ''}" data-ve-row="RecordTypeId" data-ve-search="record type recordtypeid"><th scope="row">Record Type<div class="ds-dep-muted">RecordTypeId · the type of the same API name, unless you pick one</div></th>${many ? '' : `<td class="ds-ve-src">${val(srcRt ? `${srcRt.Name} (${srcRt.DeveloperName})` : (srcRec && !srcRec.RecordTypeId ? 'Master' : null))}</td>`}${many || !tgtId ? '' : `<td class="ds-ve-tgt">${val(tgtRec && tgtRec.RecordType ? `${tgtRec.RecordType.Name} (${tgtRec.RecordType.DeveloperName})` : null)}</td>`}<td class="ds-ve-cell"><div class="ds-ve-edit">
        <select class="ds-select ds-select-sm ds-ve-rt-sel" data-ve-rt="1" aria-label="The record type this record is written with in ${esc(tgtL)}">${cur === '__mixed__' ? '<option value="__mixed__" selected>different picks per record</option>' : ''}<option value=""${cur ? '' : ' selected'}${same && !many ? ` title="The type of ${esc(tgtL)} with the same API name as the source record's — nothing is saved for it"` : ''}>${esc(dflText)}</option>${opts}</select>
        <button class="ds-btn ds-btn-xs ds-ve-clear" data-ve-rt-clear="1" title="Back to the type of the same API name"${cur ? '' : ' style="visibility:hidden"'}>✕</button>
      </div></td></tr>`;
  };
  // the Owner row: the source's owner by name (a user or a queue), a search over the target's users and queues
  // the user who runs the deployment, by name in the target — said on the Owner row
  let runMe = '';
  try { const all = (typeof _buildAllSessions === 'function') ? _buildAllSessions() : null; const ts = all && typeof _resolveSession === 'function' ? _resolveSession(p.targetOrg, all) : null; runMe = await sftkVeRunningUser(ts); } catch (_) { runMe = ''; }
  // the deployment's fallback owner, as far as it applies to THIS object: a fallback queue is asked for in the
  // target's QueueSobject — the same table the engine reads — and only when owners are matched at all
  const om = p.ownerMapping || {};
  const fbId = String(om.fallbackUserId || ''), fbName = om.fallbackUserName || '';
  let fbTakes = null;
  if (hasOwner && om.mode === 'match' && fbName && /^00G/.test(fbId) && ownerCanQueue && tgtSess && tgtSess.sid) {
    try {
      const r = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, _suppressError: true, query: `SELECT QueueId FROM QueueSobject WHERE SobjectType = '${String(obj).replace(/[^A-Za-z0-9_]/g, '')}' AND QueueId = '${fbId.replace(/[^A-Za-z0-9]/g, '')}' LIMIT 1` });
      if (r && !r.error && Array.isArray(r.records)) fbTakes = r.records.length > 0;
    } catch (_) { fbTakes = null; }
    if (!host.isConnected) return;
  }
  const fbSaid = (typeof sftkVeFallbackSaid === 'function')
    ? sftkVeFallbackSaid({ id: fbId, name: fbName, canQueue: ownerCanQueue, takes: fbTakes, obj, tgtL })
    : { name: fbName, note: '' };
  const ownerOf = rec => { const o = rec && rec.Owner; return o && o.Name != null ? { name: o.Name, queue: String(o.Type || '').toLowerCase() === 'queue' || /^00G/.test(String(rec.OwnerId || '')) } : null; };
  const ownerText = o => o ? `${o.queue ? '👥' : '👤'} ${o.name}${o.queue ? ' (queue)' : ''}` : null;
  // the final owner, as a name: with owners matched, the active user of the same name is asked for in the target
  let ownMatched = '';
  if (hasOwner && !many && om.mode === 'match' && tgtSess && tgtSess.sid) {
    const so = ownerOf(srcRec);
    if (so && !so.queue) {
      try {
        // the engine's own rule (sftkOwnerAuto*): Federation ID, then e-mail with name, e-mail, name; two users on one key
        // are no match (hunt 2026-12-19: the first user of the same name was shown, and the run gave the fallback)
        const ask = async (sess, where) => {
          for (const cols of ['Id, Name, Email, FederationIdentifier', 'Id, Name, Email']) {
            const a = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: sess.orgUrl, sid: sess.sid, _suppressError: true, query: `SELECT ${cols} FROM User WHERE ${where}` });
            if (a && !a.error) return a.records || [];
          }
          return [];
        };
        const lit = s => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
        const su = (await ask(srcSess, `Id = ${lit(srcRec.OwnerId || '')}`))[0] || { Name: so.name };
        const pool = new Map();
        for (const [f2, v] of [['Name', su.Name], ['Email', su.Email], ['FederationIdentifier', su.FederationIdentifier]])
          if (v) for (const u of await ask(tgtSess, `IsActive = true AND ${f2} = ${lit(v)}`)) pool.set(u.Id, u);
        const hit = sftkOwnerAutoFind(sftkOwnerAutoIndex([...pool.values()]), su).id;
        if (hit) ownMatched = (pool.get(hit) || {}).Name || '';
      } catch (_) { ownMatched = ''; }
      if (!host.isConnected) return;
    }
  }
  // 2026-12-01 (owner: "i want the user to be auto selected in the target field and not show it under"): the final
  // owner's name is the value of the box itself (ds-ve-own-dfl — a default, not a pick); under it only the sentence.
  const ownWillHtml = (fin, dfl) => `<span class="ds-ve-own-will">${esc(dfl)}</span>`;
  const ownerRow = () => {
    if (!hasOwner) return '';
    const picks = ids.map(id => ovOf(id).OwnerId);
    const cur = picks.every(v => v === picks[0]) ? picks[0] : '__mixed__';
    const src = ownerOf(srcRec), tgtOwn = ownerOf(tgtRec);
    // the engine (background.js): owners are never copied unless the deployment's owner mapping is on ('match'),
    // and then a USER is matched by name — a queue is not
    const mapOn = !!(p.ownerMapping && p.ownerMapping.mode === 'match');
    // a Changed row is an update: it says what the update does to the owner the record already has in the target
    // the fallback is named only where the engine uses it: a fallback queue that does not take this object is
    // left out of the sentence, and a second sentence says so (sftkVeFallbackSaid)
    const dfl = sftkVeOwnerLine({ many, mapOn, src, me: runMe, fallbackName: fbSaid.name, tgtL, upd: mode === 'chg', tgtName: tgtOwn ? tgtOwn.name : '' })
      + (mapOn && fbSaid.note ? ' ' + fbSaid.note : '');
    const fin = sftkVeOwnerFinal({ many, mapOn, src, me: runMe, fallbackName: fbSaid.name, upd: mode === 'chg', tgtName: tgtOwn ? tgtOwn.name : '', matched: ownMatched });
    const curName = cur && cur !== '__mixed__' ? nameOf(cur) : '';
    return `<tr class="ds-ve-row ds-ve-owner${cur && cur !== '__mixed__' ? ' ds-ve-row-on' : ''}" data-ve-row="OwnerId" data-ve-search="owner ownerid user queue"><th scope="row">Owner<div class="ds-dep-muted">OwnerId · a user${ownerCanQueue ? ' or a queue' : ''} in ${esc(tgtL)}</div></th>${many ? '' : `<td class="ds-ve-src">${src ? val(ownerText(src)) : val(null)}</td>`}${many || !tgtId ? '' : `<td class="ds-ve-tgt">${tgtOwn ? val(ownerText(tgtOwn)) : val(null)}</td>`}<td class="ds-ve-cell">
      <div class="ds-ve-lkp ds-ve-own" data-ve-own="1" data-ve-own-dfl="${esc(dfl)}" data-ve-own-final="${esc(fin)}">
        <input type="search" class="ds-input ds-input-sm ds-ve-own-in${curName ? ' ds-ve-lkp-in-on' : (cur !== '__mixed__' && fin ? ' ds-ve-own-dfl' : '')}" value="${esc(curName || (cur !== '__mixed__' ? fin : ''))}" placeholder="🔍 pick a user${ownerCanQueue ? ' or a queue' : ''} in ${esc(tgtL)}…" aria-label="Pick the owner this record is written with in ${esc(tgtL)}"><div class="ds-lkpo-results ds-ve-own-res" style="display:none"></div>
        <div class="ds-ve-lkp-cur">${cur === '__mixed__' ? '<span class="ds-dep-muted">different picks per record</span>' : cur ? `<span class="ds-ve-lkp-pick">✓ owner: <b>${esc(curName)}</b> <span class="ds-dep-muted">${esc(cur)}</span></span> <button class="ds-btn ds-btn-xs" data-ve-own-clear="1" title="Forget this pick — the owner is matched by name again">✕ back to matching</button>` : ownWillHtml(fin, dfl)}</div>
      </div></td></tr>`;
  };
  // a record marked as not blended takes the typed value in a covered field too (the engine and the update write it)
  const veNote = (typeof sftkVePiiNote === 'function') ? sftkVePiiNote : (() => '');
  const piiNote = veNote(p.piiPolicy, ids, (typeof sftkRecPiiPlain === 'function' && typeof _orgKey === 'function') ? sftkRecPiiPlain(p.piiPlain, _orgKey(p.targetOrg || '')) : null);
  host.innerHTML = `
    <div class="ds-ve-tools"><input type="search" id="dsVeFilter" class="ds-input ds-input-sm" placeholder="🔍 find a field…" aria-label="Find a field"><span class="ds-dep-muted">${fields.length.toLocaleString('en-US')} writable field${fields.length === 1 ? '' : 's'}${many ? ` · a value typed here is written for all ${ids.length.toLocaleString('en-US')} records` : ''}</span>${showDiff ? `<span class="ds-ve-diff-sum${nDiff ? '' : ' ds-ve-diff-none'}">${nDiff ? `${nDiff} differ${nDiff === 1 ? 's' : ''} between the orgs` : 'no field differs between the orgs'}</span>${nDiff ? '<label class="ds-ve-diff-only"><input type="checkbox" id="dsVeDiffOnly"> only these</label>' : ''}` : ''}${opts && typeof opts.compare === 'function' ? '<button class="ds-btn ds-btn-xs" id="dsVeCompare" title="The two records side by side, with a tick on each differing field to write only that field">Side-by-side compare</button>' : ''}<span class="ds-dep-sp"></span>${!many && !p.ephemeral && typeof window._depPiiSuggest === 'function' ? '<button class="ds-btn ds-btn-xs" id="dsVePiiSug" title="Suggest a PII treatment per field from the values of this record — you tick what applies; the rules apply to every record of the deployment">🎭 Suggest PII for this record</button>' : ''}<label class="ds-ve-onlyedited"><input type="checkbox" id="dsVeOnly" ${nEdited ? '' : 'disabled'}> only my changed values (${nEdited})</label></div>
    <div class="ds-merge-wrap ds-ve-wrap"><table class="ds-merge-table ds-ve-table"><thead><tr><th>Field</th>${many ? '' : `<th>${esc(srcL)} <span class="ds-dep-muted">source</span></th>`}${many || !tgtId ? '' : `<th>${esc(tgtL)} <span class="ds-dep-muted">target now</span></th>`}<th>written as <span class="ds-dep-muted">${many ? '(empty box = each record keeps its own value)' : '(the source\'s value unless you change it)'}</span></th></tr></thead>
      <tbody>${rtRow()}${ownerRow()}${fields.map(row).join('') || `<tr><td colspan="4" class="ds-dep-muted">No writable field.</td></tr>`}</tbody></table></div>
    ${!many && unreadable.length ? `<div class="ds-dep-muted ds-ve-note">⚠ ${unreadable.length} field${unreadable.length === 1 ? '' : 's'} could not be read for your user — ${esc(unreadable.join(', '))} — so ${unreadable.length === 1 ? 'its box shows' : 'their boxes show'} "not readable", not empty; a value typed there is still written.</div>` : ''}
    ${!many && tgtReadErr ? `<div class="ds-drift-compare-err" id="dsVeTgtReadErr">⚠ The record could not be read from ${esc(tgtL)}: ${esc(tgtReadErr)}. Its column is EMPTY because of that, not because the record is.</div>` : ''}
    ${!many && readErr ? `<div class="ds-drift-compare-err" id="dsVeReadErr">⚠ This record could not be read from ${esc(srcL)}: ${esc(readErr)}. The source column and the boxes are EMPTY because of that, not because the record is — a value typed here is still written, but check the record in ${esc(srcL)} first.</div>` : ''}
    <div class="ds-ve-foot">${many ? `<button class="ds-btn ds-btn-sm ds-btn-primary" id="dsVeSave">💾 Save values</button><button class="ds-btn ds-btn-sm" data-dsaction="closeModal">Cancel</button>` : `<button class="ds-btn ds-btn-sm ds-btn-primary" data-dsaction="closeModal">Close</button><span class="ds-dep-muted" id="dsVeStatus">${nEdited ? `✏ ${nEdited} changed value${nEdited === 1 ? '' : 's'} — saved` : 'saved as you type'}</span>`}<span class="ds-dep-sp"></span><button class="ds-btn ds-btn-xs" id="dsVeClearAll" ${nEdited ? '' : 'disabled'}>${many ? '✕ Clear every typed value' : '✕ Back to the source on every field'}</button></div>
    <div class="ds-dep-muted ds-ve-note">${many ? 'Typed values are' : 'A changed value is'} written to ${esc(tgtL)} by ▶ Deploy (${mode === 'chg' ? 'the update' : 'the insert'}).${many ? '' : ' A field empty in the source is marked ∅ and written empty; type a value to write one instead.'} ${esc(srcL)} is not changed, so after the run a record with a changed value differs from its source and is listed under 🟡 Changed until the orgs agree.${piiNote} ${many ? 'Lookup picks are saved at once; typed values when you press Save.' : 'Everything here is saved as you type — close the dialog whenever you like, nothing is lost.'}</div>`;

  // 🎭 a field the PII policy covers is written masked — the row says what lands (user 2026-11-07: "display the
  // treated values inside ▸ record"); a typed value never replaces it: the policy wins
  // the editor of a child object is handed a VIEW of the deployment ({ ...p, tree: <the child node> }); the policy
  // belongs to the saved deployment, so the suggestions get that one — never the view, which would be stored in its place
  eid('dsVePiiSug')?.addEventListener('click', () => { closeModal(); window._depPiiSuggest(sftkVeSavedProfile(p, typeof _profiles !== 'undefined' ? _profiles : null), { [obj]: [ids[0]] }, `this record — ${label || ids[0]}`); });
  if (!many && srcRec && p.piiPolicy && typeof bldPiiRuleFor === 'function' && typeof bldPiiPreviewPairs === 'function') {
    // a record marked as not blended on its row is written with its real values: the row says so in place of a blended value
    const plainRec = typeof sftkRecPiiPlain === 'function' && typeof _orgKey === 'function' && sftkRecPiiPlain(p.piiPlain, _orgKey(p.targetOrg || '')).has(String(ids[0]));
    (async () => {
      for (const f of fields) {
        const rule = bldPiiRuleFor(p.piiPolicy, obj, f.name);
        if (!rule) continue;
        const cell = host.querySelector(`tr[data-ve-row="${CSS.escape(f.name)}"] .ds-ve-cell`);
        if (!cell) continue;
        if (plainRec) { cell.insertAdjacentHTML('beforeend', `<div class="ds-ve-pii" title="Data blending covers this field, but this record is marked as not blended: ${esc(tgtL)} receives the real value. To blend it, close this window and press 🎭 on the record's row.">🎭 not blended: written with the real value</div>`); continue; }
        const v = srcRec[f.name];
        let to = '∅ (empty)';
        if (v != null && v !== '') {
          const dsc = (desc.fields || []).find(x => x.name === f.name) || { name: f.name, type: f.type };
          const pairs = await bldPiiPreviewPairs(p, obj, f.name, dsc, rule, [srcRec], 1).catch(() => []);
          to = pairs[0] ? pairs[0].to : (p.piiSalt ? '∅ (empty)' : 'blended at write time');
        }
        cell.insertAdjacentHTML('beforeend', `<div class="ds-ve-pii" title="The PII policy covers this field: this is what ${esc(tgtL)} receives, whatever the box holds">🎭 written as <b>${esc(to)}</b> <span class="ds-dep-muted">(treated — ${esc(typeof bldPiiRuleWords === 'function' ? bldPiiRuleWords(rule) : 'PII policy')})</span></div>`);
        cell.closest('tr')?.classList.add('ds-ve-row-pii');
      }
    })();
  }
  // ── find a field; only the typed ones ──
  const filt = () => {
    const t = (eid('dsVeFilter')?.value || '').trim().toLowerCase(), only = !!eid('dsVeOnly')?.checked, diffOnly = !!eid('dsVeDiffOnly')?.checked;
    host.querySelectorAll('tr[data-ve-row]').forEach(tr => { tr.style.display = (t && !tr.dataset.veSearch.includes(t)) || (only && !tr.classList.contains('ds-ve-row-on')) || (diffOnly && !tr.classList.contains('ds-ve-row-diff')) ? 'none' : ''; });
  };
  eid('dsVeFilter')?.addEventListener('input', filt);
  eid('dsVeOnly')?.addEventListener('change', filt);
  eid('dsVeDiffOnly')?.addEventListener('change', filt);
  eid('dsVeCompare')?.addEventListener('click', () => opts.compare());
  // opened on one field (a row's ✏ in the record compare): find it, and put the cursor in its box
  const focus = opts && opts.focus;
  if (focus) { const fi = eid('dsVeFilter'); if (fi) { fi.value = focus; filt(); } host.querySelector(`.ds-ve-in[data-ve-field="${CSS.escape(focus)}"], [data-ve-lkp="${CSS.escape(focus)}"] input`)?.focus(); }
  // a box gives its line breaks back as \n, whatever the source held
  const norm = s => String(s == null ? '' : s).replace(/\r\n?/g, '\n').trim();
  const changedBox = inp => many ? inp.value.trim() !== '' : norm(inp.value) !== norm(inp.dataset.veSrc);
  // the ∅ mark a source-empty field carries by default: on while the box is empty and no explicit "written empty" is set
  const emptyDfl = tr => {
    if (many || !srcRec) return;
    const inp = tr.querySelector('.ds-ve-in'), b = tr.querySelector('.ds-ve-null'); if (!inp || !b) return;
    const explicit = tr.classList.contains('ds-ve-null-on');
    const on = !explicit && !inp.dataset.veUnread && String(inp.dataset.veSrc || '') === '' && inp.value.trim() === '';
    tr.classList.toggle('ds-ve-empty-dfl', on);
    if (explicit) return;
    b.classList.toggle('ds-btn-primary', on); b.title = on ? 'Empty in the source, written empty — type a value instead' : 'Write this field empty';
    inp.placeholder = on ? 'empty' : inp.dataset.veUnread ? 'could not be read for your user — type a value, or leave it' : (String(inp.dataset.veSrc || '') === '' ? 'type a value, or leave it empty' : hint(inp.dataset.veType));
  };
  // a mixed row stays "changed" (its records keep their own typed values) until its ✕ is pressed
  const mark = tr => { const inp = tr.querySelector('.ds-ve-in'); const on = tr.classList.contains('ds-ve-null-on') || (inp && changedBox(inp)) || !!(inp && inp.dataset.veMixed && !inp.dataset.veCleared); tr.classList.toggle('ds-ve-row-on', on); const x = tr.querySelector('.ds-ve-clear'); if (x) x.style.visibility = on ? '' : 'hidden'; emptyDfl(tr); };
  // ── one record: saved as you type (debounced), on blur, and flushed when the dialog closes ──
  // ONE count of what the rows show as changed (typed values, lookup picks, record type, owner): the toolbar's
  // "only my changed values (N)" and the foot's "N changed values" both come from it (hunt 2026-12-20)
  const paintCounts = () => {
    const n = host.querySelectorAll('tr.ds-ve-row-on').length;
    const stEl = eid('dsVeStatus'); if (stEl) stEl.textContent = n ? `✏ ${n} changed value${n === 1 ? '' : 's'} — saved` : 'saved as you type';
    const only = eid('dsVeOnly'); if (only) { only.disabled = !n; if (only.parentElement && only.parentElement.lastChild) only.parentElement.lastChild.textContent = ` only my changed values (${n})`; }
    return n;
  };
  const timers = new Map();
  const saveRow = async tr => {
    if (many) return;
    const inp = tr.querySelector('.ds-ve-in'); if (!inp) return;
    const field = inp.dataset.veField, err = tr.querySelector('.ds-ve-err');
    const text = norm(inp.value), st = norm(inp.dataset.veSrc);
    // A refused value leaves NO typed value for the field (review 2026-11-15): the save used to stop before the
    // store, so the prefix an earlier keystroke had saved stayed — typing 7.9 into a whole-number field with a
    // pause after the 7 stored 7 and Deploy wrote it, under a box showing 7.9 and the words "not saved".
    let v, bad = '';
    if (tr.classList.contains('ds-ve-null-on')) v = null;
    else if (text === st) v = undefined;           // the source's value: no change kept
    else if (text === '') v = null;                // a value the source has, cleared: written empty
    else { const r = sftkMergeCoerce(inp.dataset.veType, text); if (!r.ok) { bad = `needs ${r.error} — not saved, the source's value is written until this fits`; v = undefined; } else v = r.value; }
    err.textContent = bad;
    if (v === undefined) sftkValOvClear(node, p.targetOrg, ids[0], field); else sftkValOvSet(node, p.targetOrg, ids[0], field, v);
    await saveNode();
    const n = nChanged();
    paintCounts();
    const ca = eid('dsVeClearAll'); if (ca) ca.disabled = !n;
    if (typeof onSaved === 'function') onSaved();
  };
  const queueSave = (tr, now) => { clearTimeout(timers.get(tr)); if (now) { timers.delete(tr); saveRow(tr); } else timers.set(tr, setTimeout(() => { timers.delete(tr); saveRow(tr); }, 400)); };
  const flush = () => { for (const tr of [...timers.keys()]) queueSave(tr, true); };
  if (!many) {
    (eid('dsModalBox') || host).querySelectorAll('[data-dsaction="closeModal"]').forEach(b => b.addEventListener('click', flush, true));
    document.addEventListener('keydown', function onEsc(e) { if (e.key === 'Escape') flush(); if (!host.isConnected) document.removeEventListener('keydown', onEsc); }, true);
  }
  host.querySelectorAll('.ds-ve-in').forEach(inp => {
    inp.addEventListener('input', () => { inp.dataset.veDirty = '1'; });   // many records: Save acts only on rows the user touched (2026-11-14)
    inp.addEventListener('input', () => { const tr = inp.closest('tr'); tr.querySelector('.ds-ve-err').textContent = ''; mark(tr); queueSave(tr); });
    inp.addEventListener('change', () => queueSave(inp.closest('tr'), true));
  });
  host.querySelectorAll('[data-ve-null]').forEach(b => b.addEventListener('click', () => {
    const tr = b.closest('tr'), inp = tr.querySelector('.ds-ve-in'), on = !tr.classList.contains('ds-ve-null-on');
    if (on && tr.classList.contains('ds-ve-empty-dfl')) { inp.focus(); return; }   // already empty by default: the ∅ is where a value is typed instead
    inp.dataset.veDirty = '1';
    tr.classList.toggle('ds-ve-null-on', on); inp.disabled = on; if (on) inp.value = ''; inp.placeholder = on ? 'written empty' : hint(inp.dataset.veType);
    b.classList.toggle('ds-btn-primary', on); b.title = on ? 'Written empty — click to type a value instead' : 'Write this field empty';
    if (!on && !many) inp.value = String(inp.dataset.veSrc || '');   // back from "empty": the source's value again
    mark(tr); queueSave(tr, true);
  }));
  host.querySelectorAll('[data-ve-clear]').forEach(b => b.addEventListener('click', () => {
    const tr = b.closest('tr'), inp = tr.querySelector('.ds-ve-in');
    inp.dataset.veDirty = '1'; inp.dataset.veCleared = '1';   // an explicit ✕: on a mixed row, Save then clears every record's value
    tr.classList.remove('ds-ve-null-on'); inp.disabled = false; inp.value = many ? '' : String(inp.dataset.veSrc || ''); inp.placeholder = many ? hint(inp.dataset.veType) : (inp.value ? '' : 'empty in the source — type a value, or leave it empty');
    tr.querySelector('.ds-ve-null').classList.remove('ds-btn-primary'); tr.querySelector('.ds-ve-err').textContent = '';
    mark(tr); queueSave(tr, true);
  }));

  // ── lookups: picked from the target org, saved at once, for every record of the dialog ──
  const saveNode = async () => { if (!p.ephemeral && typeof storageSaveProfiles === 'function') await storageSaveProfiles(); };
  // ── the record type: a pick is saved at once for every record of the dialog, like a lookup ──
  const rtStatus = () => { paintCounts(); if (many) { const ca0 = eid('dsVeClearAll'); if (ca0) ca0.disabled = false; return; } const n = nChanged(); const ca = eid('dsVeClearAll'); if (ca) ca.disabled = !n; };
  paintCounts();   // the first paint counts the rows the same way (a record type or an owner already picked is a changed row)
  host.querySelectorAll('[data-ve-rt]').forEach(sel => sel.addEventListener('change', async () => {
    const v = sel.value === '__mixed__' ? null : sel.value, tr = sel.closest('tr');
    if (v === null) return;
    for (const id of ids) { if (v) sftkValOvSet(node, p.targetOrg, id, 'RecordTypeId', v); else sftkValOvClear(node, p.targetOrg, id, 'RecordTypeId'); }
    await saveNode();
    sel.querySelector('option[value="__mixed__"]')?.remove();
    tr.classList.toggle('ds-ve-row-on', !!v); const x = tr.querySelector('[data-ve-rt-clear]'); if (x) x.style.visibility = v ? '' : 'hidden';
    rtStatus();
    showToast(v ? `🪪 Record type → ${sel.selectedOptions[0].textContent} for ${many ? `${ids.length.toLocaleString('en-US')} records` : 'this record'} — saved.` : '🪪 Record type: the type of the same API name again — saved.', 'success', 4000);
    if (typeof onSaved === 'function') onSaved();
  }));
  // ── the owner: users and queues of the target, picked and saved at once for every record of the dialog ──
  host.querySelectorAll('[data-ve-own]').forEach(box => {
    const inp = box.querySelector('.ds-ve-own-in'), res = box.querySelector('.ds-ve-own-res');
    if (!inp || !res) return;
    let timer = null;
    const soql = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    box._veReset = () => setCur(null);
    const setCur = (id, name) => {
      const tr = box.closest('tr');
      box.querySelector('.ds-ve-lkp-cur').innerHTML = id
        ? `<span class="ds-ve-lkp-pick">✓ owner: <b>${esc(name)}</b> <span class="ds-dep-muted">${esc(id)}</span></span> <button class="ds-btn ds-btn-xs" data-ve-own-clear="1" title="Forget this pick — the owner is matched by name again">✕ back to matching</button>`
        : ownWillHtml(box.dataset.veOwnFinal || '', box.dataset.veOwnDfl || '');
      inp.value = id ? name : (box.dataset.veOwnFinal || ''); inp.classList.toggle('ds-ve-lkp-in-on', !!id);
      inp.classList.toggle('ds-ve-own-dfl', !id && !!box.dataset.veOwnFinal);
      if (tr) tr.classList.toggle('ds-ve-row-on', !!id);
      box.querySelector('[data-ve-own-clear]')?.addEventListener('click', async () => {
        for (const id2 of ids) sftkValOvClear(node, p.targetOrg, id2, 'OwnerId');
        await saveNode(); setCur(null); rtStatus();
        showToast('👤 Owner: the pick is forgotten — saved.', 'success', 3500);
        if (typeof onSaved === 'function') onSaved();
      });
    };
    const wire = () => res.querySelectorAll('[data-ve-own-hit]').forEach(h => h.addEventListener('click', async () => {
      const id = h.dataset.veOwnHit, name = h.dataset.veOwnName;
      for (const id2 of ids) sftkValOvSet(node, p.targetOrg, id2, 'OwnerId', id);
      if (typeof _lkpNameCache !== 'undefined') _lkpNameCache.set(id, name);
      await saveNode();
      res.style.display = 'none'; setCur(id, name); rtStatus();
      showToast(`👤 Owner → ${name} for ${many ? `${ids.length.toLocaleString('en-US')} records` : 'this record'} — saved.`, 'success', 4000);
      if (typeof onSaved === 'function') onSaved();
    }));
    const run = async () => {
      if (!tgtSess || !tgtSess.sid) { res.style.display = ''; res.innerHTML = `<div class="ds-drift-compare-err">⚠ Open ${esc(tgtL)} in a Chrome tab to pick from it.</div>`; return; }
      const term = inp.classList.contains('ds-ve-own-dfl') || inp.classList.contains('ds-ve-lkp-in-on') ? '' : inp.value.trim();   // the name standing in the box is not a search term
      const like = term ? ` AND Name LIKE '%${(typeof sftkLkpSoqlLike === 'function') ? sftkLkpSoqlLike(term) : soql(term).replace(/[%_]/g, c => '\\' + c)}%'` : '';
      res.style.display = ''; res.innerHTML = '<div class="ds-drift-compare-loading">Searching users and queues…</div>';
      const [u, g] = await Promise.all([
        sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, _suppressError: true, query: `SELECT Id, Name, Username FROM User WHERE IsActive = true AND UserType = 'Standard'${like} ORDER BY Name LIMIT 6` }),
        ownerCanQueue ? sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, _suppressError: true, query: `SELECT Id, Name, DeveloperName FROM Group WHERE Type = 'Queue' AND Id IN (SELECT QueueId FROM QueueSobject WHERE SobjectType = '${soql(obj)}')${like} ORDER BY Name LIMIT 6` }) : Promise.resolve({ records: [] }),
      ]);
      if (!box.isConnected) return;
      const users = (u && !u.error && u.records) || [], queues = (g && !g.error && g.records) || [];
      const hit = (id, name, sub, ico) => `<button class="ds-lkpo-hit" data-ve-own-hit="${esc(id)}" data-ve-own-name="${esc(name)}" title="${esc(id)}">${ico} ${esc(name)}${sub ? ` <span class="ds-dep-muted">${esc(sub)}</span>` : ''}</button>`;
      res.innerHTML = (queues.length ? `<div class="ds-ve-own-hd">Queues that take ${esc(obj)}</div>${queues.map(x => hit(x.Id, x.Name, x.DeveloperName, '👥')).join('')}` : `<div class="ds-ve-own-hd ds-dep-muted">${ownerCanQueue ? `No queue takes ${esc(obj)} in ${esc(tgtL)}${term ? ` named like “${esc(term)}”` : ''}` : `${esc(obj)} records cannot be owned by a queue — users only`}</div>`)
        + (users.length ? `<div class="ds-ve-own-hd">Active users</div>${users.map(x => hit(x.Id, x.Name, x.Username, '👤')).join('')}` : `<div class="ds-ve-own-hd ds-dep-muted">No active user${term ? ` named like “${esc(term)}”` : ''}</div>`)
        + ((u && u.error) || (g && g.error) ? `<div class="ds-drift-compare-err">⚠ ${esc((u && u.error) || (g && g.error))}</div>` : '');
      wire();
    };
    let shown = inp.value;   // the name the box holds when nothing is being typed: the pick, or the default owner
    inp.addEventListener('input', () => { inp.classList.remove('ds-ve-own-dfl', 'ds-ve-lkp-in-on'); clearTimeout(timer); timer = setTimeout(run, 300); });
    inp.addEventListener('focus', () => { shown = inp.classList.contains('ds-ve-own-dfl') || inp.classList.contains('ds-ve-lkp-in-on') ? inp.value : shown; inp.select(); if (res.style.display === 'none') run(); });
    // a search left without a pick: the box goes back to the name it stood on
    document.addEventListener('click', e => {
      if (box.contains(e.target)) return;
      res.style.display = 'none';
      if (!inp.classList.contains('ds-ve-own-dfl') && !inp.classList.contains('ds-ve-lkp-in-on')) {
        const picked = !!box.querySelector('.ds-ve-lkp-pick');
        inp.value = picked ? shown : (box.dataset.veOwnFinal || '');
        inp.classList.toggle('ds-ve-lkp-in-on', picked); inp.classList.toggle('ds-ve-own-dfl', !picked && !!box.dataset.veOwnFinal);
      }
    }, true);
    box.querySelector('[data-ve-own-clear]')?.addEventListener('click', async () => {
      for (const id2 of ids) sftkValOvClear(node, p.targetOrg, id2, 'OwnerId');
      await saveNode(); setCur(null); rtStatus();
      showToast('👤 Owner: the pick is forgotten — saved.', 'success', 3500);
      if (typeof onSaved === 'function') onSaved();
    });
  });
  host.querySelectorAll('[data-ve-rt-clear]').forEach(b => b.addEventListener('click', () => { const sel = b.closest('tr').querySelector('[data-ve-rt]'); if (sel) { sel.value = ''; sel.dispatchEvent(new Event('change')); } }));
  host.querySelectorAll('[data-ve-lkp]').forEach(box => {
    const field = box.dataset.veLkp, refObj = box.dataset.veRefobj;
    const inp = box.querySelector('.ds-ve-lkp-in'), res = box.querySelector('.ds-ve-lkp-res');
    if (!inp || !res) return;
    let timer = null;
    // a pick, from the search results or from the landing line: saved at once for every record of the dialog
    const wireHits = el => el.querySelectorAll('[data-ve-hit]').forEach(h => h.addEventListener('click', async () => {
      for (const id of ids) sftkLkpOvSet(node, p.targetOrg, id, field, h.dataset.veHit);
      const hName = h.dataset.veName || h.textContent;
      if (typeof _lkpNameCache !== 'undefined') _lkpNameCache.set(h.dataset.veHit, hName);
      await saveNode();
      box.querySelector('.ds-ve-lkp-cur').innerHTML = pickLine(field, h.dataset.veHit, hName);
      box.closest('tr').classList.add('ds-ve-row-on');
      wireClear(box);
      const landEl = box.querySelector('[data-ve-land]'); if (landEl) landEl.style.display = 'none';   // a pick beats the name bridge
      res.style.display = 'none'; inp.value = hName; inp.classList.add('ds-ve-lkp-in-on');
      rtStatus();
      showToast(`📌 ${field} → ${hName} for ${many ? `${ids.length.toLocaleString('en-US')} records` : 'this record'} — saved.`, 'success', 4000);
      if (typeof onSaved === 'function') onSaved();
    }));
    const run = async () => {
      if (!tgtSess || !tgtSess.sid) { res.style.display = ''; res.innerHTML = `<div class="ds-drift-compare-err">⚠ Open ${esc(tgtL)} in a Chrome tab to pick from it.</div>`; return; }
      const term = inp.value.trim();
      const like = term ? ` WHERE Name LIKE '%${(typeof sftkLkpSoqlLike === 'function') ? sftkLkpSoqlLike(term) : term.replace(/['\\%_]/g, c => '\\' + c)}%'` : '';
      res.style.display = ''; res.innerHTML = '<div class="ds-drift-compare-loading">Searching…</div>';
      const r = await sendBg({ type: 'SF_QUERY_ALL', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, query: `SELECT Id, Name FROM ${refObj}${like} ORDER BY Name LIMIT 8` });
      if (!box.isConnected) return;
      if (!r || r.error) { res.innerHTML = `<div class="ds-drift-compare-err">⚠ ${esc((r && r.error) || 'search failed')}</div>`; return; }
      const recs = r.records || [];
      res.innerHTML = recs.length ? `<div class="ds-ve-lkp-reshdr">${esc(refObj)} records in ${esc(tgtL)} (click one to use it instead):</div>` + recs.map(x => `<button class="ds-lkpo-hit" data-ve-hit="${esc(x.Id)}" title="${esc(x.Id)}">${esc(x.Name != null ? x.Name : x.Id)}</button>`).join('')
        : `<div class="ds-drift-compare-empty">No ${esc(refObj)} record matches ${term ? `“${esc(term)}”` : 'that'} in ${esc(tgtL)}.</div>`;
      wireHits(res);
    };
    inp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 300); });
    inp.addEventListener('focus', () => { if (box.dataset.veAuto && inp.value === box.dataset.veAuto && !inp.classList.contains('ds-ve-lkp-in-on')) inp.select(); else if (res.style.display === 'none') run(); });
    inp.addEventListener('blur', () => setTimeout(() => { if (box.isConnected && box.dataset.veAuto && !inp.classList.contains('ds-ve-lkp-in-on') && !inp.value.trim()) { inp.value = box.dataset.veAuto; res.style.display = 'none'; } }, 250));
    wireClear(box);
    // where the lookup lands when nothing is picked — the engine's name bridge, previewed (folded in from the
    // 🔗 lookups panel, user 2026-10-31: "values and lookups can become one view"): the target record(s) that
    // carry the source parent's name — one (it lands there), several (the run leaves it empty until one is picked), none (empty)
    const land = box.querySelector('[data-ve-land]');
    if (land && tgtSess && tgtSess.sid && box.dataset.veSrcname) (async () => {
      const nm = box.dataset.veSrcname;
      const r = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, _suppressError: true, query: `SELECT Id, Name, CreatedDate FROM ${refObj} WHERE Name = '${nm.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' ORDER BY CreatedDate LIMIT 5` });
      if (!land.isConnected) return;
      if (!r || r.error) { land.remove(); return; }
      // Owner 2026-12-12: "i want the lookups on the screen populated, if something is brought along, state it but make it
      // simple. if more than one exists, we need to let the user select." The box holds the name the lookup is written as;
      // one short line under it says where that name comes from; the long explanation is the line's hover text.
      const fill = v => { box.dataset.veAuto = v; const i0 = box.querySelector('.ds-ve-lkp-in'); if (i0 && !i0.classList.contains('ds-ve-lkp-in-on')) i0.value = v; };
      const recs = r.records || [];
      if (recs.length === 1) {
        if (typeof _lkpNameCache !== 'undefined') _lkpNameCache.set(recs[0].Id, recs[0].Name);
        fill(recs[0].Name); land.className = 'ds-ve-land ds-ve-land-ok'; land.title = `The one ${refObj} named “${recs[0].Name}” in ${tgtL}. Type in the box to pick another.`;
        land.innerHTML = `✓ Already in ${esc(tgtL)}`;
      } else if (recs.length) {
        land.className = 'ds-ve-land ds-ve-land-bad';
        const inS = box.querySelector('.ds-ve-lkp-in'); if (inS && !inS.classList.contains('ds-ve-lkp-in-on')) inS.placeholder = `Choose which “${nm}”…`;
        land.innerHTML = sftkVeCopiesHtml(recs, nm, refObj, tgtL, esc);
        wireHits(land);
      } else {
        // a parent this same run inserts is connected after insert (the engine's late link) — not empty
        const parentId = srcRec ? srcRec[field] : null;
        const full = p._full || p;   // a child object is opened with its own node as the tree: the parent object is in the whole deployment
        const pr = sftkVeParentInRun(full.tree, full.lastScan, refObj, parentId);
        const inTree = pr.inTree, insertedToo = pr.comes;
        // the record's own parent in the tree, matched by the scan under another name in the target: the run links
        // the child to that record (the scan's pair), so it is said by its name there
        if (!insertedToo && pr.pairedId && node && field === node.field) {
          let tn = '';
          try { const q = await sendBg({ type: 'SF_QUERY', tooling: false, orgUrl: tgtSess.orgUrl, sid: tgtSess.sid, _suppressError: true, query: `SELECT Id, Name FROM ${refObj} WHERE Id = '${String(pr.pairedId).replace(/[^A-Za-z0-9]/g, '')}' LIMIT 1` }); tn = (q && !q.error && q.records && q.records[0] && q.records[0].Name) || ''; } catch (_) { tn = ''; }
          if (!land.isConnected) return;
          land.className = 'ds-ve-land ds-ve-land-ok';
          fill(tn || nm); land.title = `The ${refObj} in ${tgtL} that the scan matched “${nm}” with.`;
          land.innerHTML = `✓ Already in ${esc(tgtL)}${tn && tn !== nm ? `, named <b>${esc(tn)}</b> there` : ''}`;
          return;
        }
        if (insertedToo) land.className = 'ds-ve-land ds-ve-land-ok';
        // the record's own parent in the tree comes along by itself; another record of the deployment only when it is selected too
        if (insertedToo) { fill(nm); land.title = (node && field === node.field) ? `Not in ${tgtL} yet: this run inserts it with the record, and the lookup is connected to it.` : `Not in ${tgtL} yet. It lands on “${nm}” when this run inserts it too; left out of the run, the lookup is written empty.`;
          land.innerHTML = (node && field === node.field) ? '✓ Inserted by this run' : '✓ Inserted by this run, when it is ticked too'; }
        else if (inTree) { fill(nm); land.className = 'ds-ve-land'; land.title = `No ${refObj} named “${nm}” in ${tgtL} yet. ${refObj} is part of this deployment: inserted in the same run, it is connected after the insert. Left out of the run, the lookup is written empty: tick it, or pick another ${refObj} here.`; land.innerHTML = `ℹ Connected when this ${esc(refObj)} is inserted in the same run`; }
        // outside the deployment and not in the target: a run brings it along (2026-12-07; since 2026-12-08 also for a record it updates).
        // The confirmation is where it is listed - an object a run never creates (a user, a record type) is not, and then a pick is the way.
        // Owner 2026-12-11, on this very line shown as an orange warning under an empty box ("still empty."): the case
        // works - the run inserts the parent first - so it is said as what the lookup is written as, not as a problem.
        // Only an object a run never creates on its own (a user, a record type) keeps the warning, with what to do.
        else if (sftkVeBringable(refObj)) {
          land.className = 'ds-ve-land ds-ve-land-ok';
          fill(nm); land.title = `${tgtL} does not have this ${refObj} yet. A run that writes this record inserts it first and connects the lookup; the run’s confirmation lists it under “Brought along first”. Type in the box to pick another ${refObj}.`;
          land.innerHTML = '✓ Brought along by this run';
        }
        else { land.className = 'ds-ve-land ds-ve-land-bad'; land.innerHTML = `⚠ no ${esc(refObj)} named “${esc(nm)}” in ${esc(tgtL)} yet, and a run never creates a ${esc(refObj)} on its own. Pick one here, or the lookup is written empty`; const inN = box.querySelector('.ds-ve-lkp-in'); if (inN && !inN.classList.contains('ds-ve-lkp-in-on')) inN.placeholder = `“${nm}” is not in ${tgtL}: pick a ${refObj}…`; }
      }
    })();
  });
  // the row of a lookup with no pick: where matching lands it
  function lkpReset(box) {
    box.querySelector('.ds-ve-lkp-cur').innerHTML = matchLine(box.dataset.veLkp);
    const inp0 = box.querySelector('.ds-ve-lkp-in'); if (inp0) { inp0.value = box.dataset.veAuto || ''; inp0.classList.remove('ds-ve-lkp-in-on'); }
    const landEl = box.querySelector('[data-ve-land]'); if (landEl) landEl.style.display = '';
    const tr = box.closest('tr'); if (tr) tr.classList.remove('ds-ve-row-on');
  }
  function wireClear(box) {
    box.querySelectorAll('[data-ve-lkp-clear]').forEach(b => b.addEventListener('click', async () => {
      const field = b.dataset.veLkpClear;
      for (const id of ids) if (typeof sftkLkpOvClear === 'function') sftkLkpOvClear(node, p.targetOrg, id, field);
      await saveNode();
      lkpReset(box); rtStatus();
      if (typeof onSaved === 'function') onSaved();
    }));
  }

  // ── Save: every box is checked against its field's type before anything is stored ──
  eid('dsVeSave')?.addEventListener('click', async () => {
    const picks = [], bad = [];
    host.querySelectorAll('tr[data-ve-row]').forEach(tr => {
      const inp = tr.querySelector('.ds-ve-in'); if (!inp) return;
      const field = inp.dataset.veField;
      const text = inp.value.trim();
      // a row the user did not touch (hidden ones too), or a mixed row only typed into and erased, is left as it
      // is — each record keeps its own typed value, as the column header promises (2026-11-14)
      const act = sftkValOvManyAction({ dirty: !!inp.dataset.veDirty, cleared: !!inp.dataset.veCleared, mixed: !!inp.dataset.veMixed, nullOn: tr.classList.contains('ds-ve-null-on'), text });
      if (act === 'keep') return;
      if (tr.classList.contains('ds-ve-null-on')) { picks.push([field, null]); return; }
      if (text === '') { picks.push([field, undefined]); return; }
      const r = sftkMergeCoerce(inp.dataset.veType, text);
      if (!r.ok) { bad.push(field); tr.querySelector('.ds-ve-err').textContent = `needs ${r.error}`; tr.style.display = ''; return; }
      picks.push([field, r.value]);
    });
    if (bad.length) { showToast(`${bad.length} value${bad.length === 1 ? ' does' : 's do'} not fit ${bad.length === 1 ? 'its' : 'their'} field: ${bad.join(', ')} — see the row.`, 'error', 7000); return; }
    let n = 0;
    for (const id of ids) for (const [field, v] of picks) { if (v === undefined) sftkValOvClear(node, p.targetOrg, id, field); else { sftkValOvSet(node, p.targetOrg, id, field, v); n++; } }
    await saveNode();
    closeModal();
    const per = picks.filter(x => x[1] !== undefined).length;
    // rows left alone keep their typed values — the toast says so instead of "no typed value left" (2026-11-14)
    const kept = ids.some(id => Object.keys(ovOf(id)).length);
    if (!per && kept) showToast(picks.length ? `✏ ${picks.length} typed value${picks.length === 1 ? '' : 's'} cleared — every other typed value of these records is kept.` : 'Nothing changed — each record keeps its own typed values.', 'success', 5000);
    else showToast(per ?`✏ ${per} value${per === 1 ? '' : 's'} saved for ${many ? `${ids.length.toLocaleString('en-US')} records` : (label || 'this record')} — written by ▶ Deploy.` : `No typed value left for ${many ? 'these records' : (label || 'this record')} — the source's values are written.`, 'success', 5000);
    if (typeof onSaved === 'function') onSaved();
  });
  eid('dsVeClearAll')?.addEventListener('click', async () => {
    // every change the dialog holds: a picked lookup too — it stayed, under a message that everything was removed
    for (const id of ids) {
      sftkValOvClear(node, p.targetOrg, id);
      if (typeof sftkLkpOvClear === 'function') for (const f of Object.keys(lkpOf(id))) sftkLkpOvClear(node, p.targetOrg, id, f);
    }
    await saveNode();
    if (many) closeModal();
    else {
      host.querySelectorAll('tr[data-ve-row]').forEach(tr => {
        const inp = tr.querySelector('.ds-ve-in'); if (!inp) return;
        tr.classList.remove('ds-ve-null-on'); inp.disabled = false; inp.value = String(inp.dataset.veSrc || ''); tr.querySelector('.ds-ve-null').classList.remove('ds-btn-primary'); tr.querySelector('.ds-ve-err').textContent = ''; mark(tr);
      });
      // the owner and the record type stood in the same list of picks: they are gone too, and their rows say so
      host.querySelectorAll('[data-ve-own]').forEach(b => { if (b._veReset) b._veReset(); });
      host.querySelectorAll('[data-ve-lkp]').forEach(lkpReset);
      host.querySelectorAll('[data-ve-rt]').forEach(sel => { sel.value = ''; const tr = sel.closest('tr'); if (tr) tr.classList.remove('ds-ve-row-on'); const x = tr && tr.querySelector('[data-ve-rt-clear]'); if (x) x.style.visibility = 'hidden'; });
      paintCounts();
      const ca = eid('dsVeClearAll'); if (ca) ca.disabled = true;
    }
    showToast(`Every changed value removed for ${many ? `${ids.length.toLocaleString('en-US')} records` : (label || 'this record')} — the source's values are written.`, 'success', 5000);
    if (typeof onSaved === 'function') onSaved();
  });
}
