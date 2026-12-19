'use strict';
// ═════════════════════════════════════════════════════════════════════════
// sftk-matching.js — shared match-key engine (Phase M3a)
// ═════════════════════════════════════════════════════════════════════════
// THE INVARIANT (R1's hard lesson): the diff scan and EVERY writer that
// re-resolves records server-side must build match keys IDENTICALLY —
// normalization is part of the key. This file is the ONE key builder;
// runDiffScan, the reconcile relink pass, and the group-B insert bridge all
// go through it. Never re-implement key building anywhere else.
//
// Classic script (loaded before studio-core.js). Top-level column-0 pure
// functions so test/extract.mjs can unit-test them without a DOM.
//
// node.matching shape (persisted on profile tree nodes):
//   { strategy: 'field' | 'composite' | 'externalId',
//     fields:   ['Name', 'Email__c', ...],      // ordered, max 4
//     normalize:{ caseFold, trim, collapseWs, emailLower, phoneDigits } }
// Back-compat: nodes without .matching fall back to the legacy single
// node.matchField (default 'Name') via sftkMatchingFromNode — EVERY consumer
// resolves through that function so old profiles keep working unchanged.

// The component separator — U+0001, a control character Salesforce strips
// from text data, so composite keys can never collide with a single-field
// value that happens to contain the separator text. Built via fromCharCode
// so the source file carries no raw control bytes.
// Key separator: U+0001 — can't appear in org data. Inlined as
// String.fromCharCode(1) INSIDE each consumer so test/extract.mjs can
// materialize the functions self-contained (project extraction constraint).

// Apply the normalization toggles to one field value. null/undefined → ''.
// Order is fixed (trim → collapseWs → emailLower → phoneDigits → caseFold)
// so the same toggles always produce the same key on both sides.
function sftkNormalizeValue(v, normalize) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  const n = normalize || {};
  if (n.trim)       s = s.trim();
  if (n.collapseWs) s = s.replace(/\s+/g, ' ');
  // emailLower: lowercase only email-shaped values (contains @, no spaces) —
  // leaves non-email text alone so the toggle is safe on mixed fields.
  if (n.emailLower && s.indexOf('@') !== -1 && !/\s/.test(s.trim())) {
    s = s.toLowerCase();
  }
  // phoneDigits: reduce phone-shaped values ("(415) 555-1234 x89") to their
  // digits. Only applies when the text looks like a phone number (digits +
  // separators, 7+ digits) — never mangles ordinary text.
  if (n.phoneDigits) {
    const digits = s.replace(/\D/g, '');
    if (digits.length >= 7 && /^[\d\s()+\-./x#*]*$/i.test(s)) s = digits;
  }
  if (n.caseFold)   s = s.toLowerCase();
  return s;
}

// Build the match key for one record. Components are joined with U+0001
// (a control char that can't appear in Salesforce text data, so composite
// keys can never collide with a single-field value that contains the
// separator text). A record whose components are ALL blank returns '' —
// callers must treat '' as UNMATCHABLE (excluded from key indexes), never
// as a valid key.
// The engine's default for an UNCONFIGURED lookup at an object outside the
// deployment: match by Name, unless that object has nothing to match by. The
// worker keeps its own copy of this list (background.js) — keep them equal.
function sftkLookupDefaultStrategy(refObj) {
  const NO_NAME = new Set(['Case', 'Order', 'Contract', 'Task', 'Event', 'CaseComment', 'OrderItem', 'OpportunityContactRole',
    'CampaignMember', 'ContentDocumentLink', 'Attachment', 'EmailMessage', 'FeedItem', 'Note', 'ContentDocument', 'ContentVersion', 'Quote', 'ReturnOrder', 'WorkOrder',
    'OpportunityHistory', 'ActivityHistory', 'OpportunityFieldHistory', 'AccountHistory', 'ContactHistory', 'CaseHistory']);
  return NO_NAME.has(String(refObj || '')) ? 'skip' : 'match';
}

// A key component may be a relationship path ('Opportunity.Name'): SOQL
// returns it nested ({ Opportunity: { Name } }). Lookups hold org-local Ids
// and can never match across orgs — the related record's NAME can (live run
// 2026-09-22: OpportunityContactRole has no Name at all).
function sftkPathValue(record, path) {
  if (!record || !path) return undefined;
  const p = String(path);
  if (p in record) return record[p];
  if (!p.includes('.')) return undefined;
  let cur = record;
  for (const seg of p.split('.')) { if (cur === null || cur === undefined || typeof cur !== 'object') return undefined; cur = cur[seg]; }
  return cur;
}

// PURE. The best key a describe offers when the node has none configured and
// the object has no usable Name: external ID → unique field → non-autonumber
// name field → the records it points at, BY NAME (a junction's two parents),
// with a text field added when that is still a single component. `opts`:
// lookupResolutions (per-lookup match field), parentField (a child scan's
// link — its parent's KEY comes first as parentKeyPath). null = no key.
function sftkMatchingFallback(fields, opts) {
  const o = opts || {};
  const fs = Array.isArray(fields) ? fields.filter(Boolean) : [];
  const SYS = new Set(['OwnerId', 'CreatedById', 'LastModifiedById', 'RecordTypeId', 'MasterRecordId']);
  const ext = fs.find(f => f.externalId === true && f.name !== 'Id');
  if (ext) return { strategy: 'externalId', fields: [ext.name], normalize: {}, why: 'external ID' };
  const uniq = fs.find(f => f.unique === true && f.type !== 'id' && f.name !== 'Id');
  if (uniq) return { strategy: 'field', fields: [uniq.name], normalize: {}, why: 'unique field' };
  const nameF = fs.find(f => f.nameField === true && !f.autoNumber);
  if (nameF) return { strategy: 'field', fields: [nameF.name], normalize: {}, why: 'name field' };
  const lr = o.lookupResolutions || {};
  const canName = obj => (typeof sftkLookupDefaultStrategy === 'function') ? sftkLookupDefaultStrategy(obj) === 'match' : true;
  const refs = fs.filter(f => f.type === 'reference' && f.relationshipName && !SYS.has(f.name) && f.name !== o.parentField
    && !(f.polymorphicForeignKey || (f.referenceTo || []).length > 1) && f.createable !== false
    && ((lr[f.name] && lr[f.name].matchField) || canName((f.referenceTo || [])[0])));   // a parent with no Name cannot be a key part
  const ordered = [...refs.filter(f => f.nillable === false), ...refs.filter(f => f.nillable !== false)];
  const comps = [];
  if (o.parentField && o.parentKeyPath) comps.push(o.parentKeyPath);
  // A subject-like text field first (Subject, Title, Description…): it is what
  // a human calls the record — Case, Contract and Order have an autonumber
  // name and are told apart by it.
  const textish = f => ['string', 'textarea', 'email', 'phone'].includes(f.type) && f.createable !== false && !f.autoNumber && !SYS.has(f.name) && !f.calculated;
  const subject = fs.find(f => textish(f) && /^(Subject|Title|Description|Name)$/.test(f.name)) || null;
  if (subject) comps.push(subject.name);
  for (const f of ordered) { if (comps.length >= 3) break; comps.push(`${f.relationshipName}.${(lr[f.name] && lr[f.name].matchField) || 'Name'}`); }
  if (comps.length < 2) {
    const txt = fs.find(f => textish(f) && !comps.includes(f.name));
    if (txt) comps.push(txt.name);
  }
  if (!comps.length) return null;
  const auto = fs.find(f => f.nameField === true && f.autoNumber);
  return { strategy: comps.length > 1 ? 'composite' : 'field', fields: comps.slice(0, 4), normalize: { trim: true, collapseWs: true },
    why: auto ? `${auto.name} is an org-generated number, so the record is told apart by what a person would use` : 'the records it points at, by name — this object has no Name field' };
}

function sftkMatchKey(record, matching) {
  const m = matching || {};
  const fields = Array.isArray(m.fields) ? m.fields.filter(Boolean) : [];
  if (!record || !fields.length) return '';
  const norm = m.normalize || {};
  const parts = fields.map(f => sftkNormalizeValue(sftkPathValue(record, f), norm));
  if (!parts.some(p => p !== '')) return '';
  if (m.requireAll && parts.some(p => p === '')) return '';
  return parts.join(String.fromCharCode(1));
}

// Back-compat resolver — THE single entry point for reading a node's
// matching config. Returns node.matching when present (sanitized), else the
// legacy single-field fallback built from node.matchField (default 'Name').
function sftkMatchingFromNode(node) {
  const m = node ? node.matching : null;
  if (m && Array.isArray(m.fields) && m.fields.filter(Boolean).length) {
    const strategy = (m.strategy === 'composite' || m.strategy === 'externalId')
      ? m.strategy : 'field';
    return {
      strategy,
      fields: m.fields.filter(Boolean).slice(0, 4),
      normalize: { ...(m.normalize || {}) },
      // most specific first (user 2026-10-23): a composite key where a record that leaves a later
      // component empty is matched by the components it has — see sftkTieredPairs
      tiered: strategy === 'composite' && m.tiered === true,
      // …and the other answer, "every field must be filled": a record with an empty part has no key, so two records
      // with no phone are not one record (release review 2026-12-19). A rule the scan picked by itself (auto) keeps
      // pairing on what there is.
      requireAll: strategy === 'composite' && m.tiered !== true && m.auto !== true
    };
  }
  return {
    strategy: 'field',
    fields: [(node && node.matchField) || 'Name'],
    normalize: {}
  };
}

// The source-side field list a scan/writer must SELECT to build keys.
function sftkMatchingFields(matching) {
  const f = matching && Array.isArray(matching.fields)
    ? matching.fields.filter(Boolean) : [];
  return f.length ? f.slice(0, 4) : ['Name'];
}

// TARGET-side field names for the same key components. Each source field
// maps through node.fieldMappings (a non-null mapping wins, else the same
// name is assumed on target). The FIRST component additionally honors the
// legacy explicit node.matchFieldTgt pick from Pick Records.
function sftkMatchingTgtFields(node, matching) {
  const m = matching || sftkMatchingFromNode(node);
  const fm = (node && node.fieldMappings) || {};
  return sftkMatchingFields(m).map((f, i) => {
    if (i === 0 && node && node.matchFieldTgt) return node.matchFieldTgt;
    const t = fm[f];
    return (t !== null && t !== undefined && t !== '') ? t : f;
  });
}

// Human-readable form of a (possibly composite) match key — the U+0001
// separator renders as ' · ' so composite keys read naturally in the UI.
// NEVER use the label form for matching — only for display.
function sftkMatchKeyLabel(key) {
  return String(key === null || key === undefined ? '' : key).split(String.fromCharCode(1)).join(' · ');
}

// NEAR-MISS detection (user bug 2026-08-04: one child record "not found" —
// its external-Id value differed from the target's only by whitespace, and
// the two values LOOK identical on screen). Given a source key and a target
// key that failed to match, name the invisible difference — or null when
// they are genuinely different values. Component-wise (keys are
// U+0001-joined) so one whitespace component and one case component still
// report both. PURE.
function sftkNearMissReason(srcKey, tgtKey) {
  const SEP = String.fromCharCode(1);
  const a = String(srcKey ?? '').split(SEP);
  const b = String(tgtKey ?? '').split(SEP);
  if (a.length !== b.length) return null;
  let ws = false, cs = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const wsFold = s => s.trim().replace(/\s+/g, ' ');
    if (wsFold(a[i]) === wsFold(b[i])) { ws = true; continue; }
    if (a[i].toLowerCase() === b[i].toLowerCase()) { cs = true; continue; }
    if (wsFold(a[i]).toLowerCase() === wsFold(b[i]).toLowerCase()) { ws = true; cs = true; continue; }
    return null;   // a real difference — not a near miss
  }
  if (!ws && !cs) return null;   // identical keys never reach here, but be safe
  return ws && cs ? 'case + whitespace' : ws ? 'whitespace' : 'case';
}

// The fold used to INDEX target keys for near-miss lookup — must accept
// exactly the differences sftkNearMissReason can name. PURE.
function sftkNearMissFold(key) {
  const SEP = String.fromCharCode(1);
  return String(key ?? '').split(SEP)
    .map(s => s.trim().replace(/\s+/g, ' ').toLowerCase())
    .join(SEP);
}

// ── Key-quality math (M3b) — pure so the analyzer is unit-testable ────────

// Fold SOQL GROUP BY aggregate rows [{ value, count }] into a normalized
// key-count map. Values are normalized CLIENT-side (SOQL grouping is
// case-insensitive for text but knows nothing about our other toggles), so
// two raw groups can merge into one normalized key.
function sftkKeyCountsFromGroups(rows, normalize) {
  const keyCounts = new Map();
  let total = 0, blank = 0;
  for (const r of (rows || [])) {
    const c = Number(r && r.count) || 0;
    total += c;
    const k = sftkNormalizeValue(r ? r.value : null, normalize || {});
    if (k === '') { blank += c; continue; }
    keyCounts.set(k, (keyCounts.get(k) || 0) + c);
  }
  return { keyCounts, total, blank };
}

// Fold sampled records into a key-count map using the full key builder —
// the composite path of the analyzer.
function sftkKeyCountsFromRecords(records, matching) {
  const keyCounts = new Map();
  let total = 0, blank = 0;
  for (const rec of (records || [])) {
    total++;
    const k = sftkMatchKey(rec, matching);
    if (k === '') { blank++; continue; }
    keyCounts.set(k, (keyCounts.get(k) || 0) + 1);
  }
  return { keyCounts, total, blank };
}

// Per-org quality stats from a key-count map:
//   populatedPct — % of records with a non-blank key
//   uniquePct    — % of POPULATED records whose key appears exactly once
function sftkKeyStats(counts) {
  const total = counts ? counts.total : 0;
  const blank = counts ? counts.blank : 0;
  const populated = total - blank;
  let uniqueRecords = 0;
  if (counts && counts.keyCounts) {
    for (const c of counts.keyCounts.values()) if (c === 1) uniqueRecords++;
  }
  const pct = (a, b) => b > 0 ? Math.round((a / b) * 100) : 0;
  return {
    total,
    populated,
    blank,
    uniqueRecords,
    dupRecords: populated - uniqueRecords,
    populatedPct: pct(populated, total),
    uniquePct: pct(uniqueRecords, populated)
  };
}

// Cross-org preview from two key-count maps (source vs target):
//   matchedUnique — source records whose key exists exactly once on BOTH sides
//   ambiguous     — source records whose key exists on both sides but is
//                   duplicated on either (matching would be a coin toss)
//   unmatched     — source records whose key is absent from target, plus
//                   blank-key source records (unmatchable by definition)
function sftkCrossOrgPreview(srcCounts, tgtCounts) {
  const src = srcCounts || { keyCounts: new Map(), total: 0, blank: 0 };
  const tgt = tgtCounts || { keyCounts: new Map(), total: 0, blank: 0 };
  let matchedUnique = 0, ambiguous = 0, unmatched = src.blank || 0;
  for (const [k, sc] of (src.keyCounts || new Map())) {
    const tc = tgt.keyCounts ? (tgt.keyCounts.get(k) || 0) : 0;
    if (!tc)                      unmatched     += sc;
    else if (sc === 1 && tc === 1) matchedUnique += 1;
    else                           ambiguous     += sc;
  }
  return { sourceTotal: src.total, matchedUnique, ambiguous, unmatched };
}

// Composite 0-100 quality score for a graded key — the ranking behind the
// ★ best key badge in 💡 Suggestions. A key must be good in EVERY reachable
// org, so the score is the MINIMUM per-org score, where each org scores
// populatedPct × uniquePct / 100 — both must be high (100% populated but
// 50% unique is a coin flip, not a key). `extraCounts` carries additional
// target orgs' key-count maps (multi-target profiles — user 2026-08-11:
// "the highest matching keys per source and targets and their data"), so a
// key clean in one target and half-blank in another can't wear the ★.
// Returns null when no org produced counts (nothing graded ≠ scored zero).
function sftkMatchKeyScore(res, extraCounts) {
  const sides = [res && res.src, res && res.tgt]
    .concat(Array.isArray(extraCounts) ? extraCounts : [])
    .filter(Boolean);
  if (!sides.length) return null;
  // An org with NO records of the object says nothing about the key (owner 2026-11-13: a key 100% filled and unique
  // in the source read "Weak key 0/100" because the target was empty). Empty sides are left out; all empty → null.
  const held = sides.filter(c => c && Number(c.total) > 0);
  if (!held.length) return null;
  let min = 100;
  for (const counts of held) {
    const st = sftkKeyStats(counts);
    min = Math.min(min, Math.round(st.populatedPct * st.uniquePct / 100));
  }
  return min;
}

// ── Match memory (M3c) — pure so extract tests can cover them ─────────────

// Merge learned [srcId, tgtId] pairs into an existing memory map (plain
// object { srcId: tgtId }), returning a NEW object. Re-learning a srcId
// refreshes it (delete + re-insert moves it to the end of the insertion
// order). When the merged map exceeds `cap` (default 5000), the OLDEST
// entries are evicted — "oldest" = earliest in the object's insertion order,
// which is approximate LRU (arbitrary-oldest eviction is acceptable: memory
// is an optimization layer; evicted pairs simply fall back to key matching).
function sftkMemoryMerge(mem, pairs, cap) {
  const limit = (typeof cap === 'number' && cap > 0) ? Math.floor(cap) : 5000;
  const out = {};
  const src = (mem && typeof mem === 'object') ? mem : {};
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (k && typeof v === 'string' && v) out[k] = v;
  }
  for (const p of (Array.isArray(pairs) ? pairs : [])) {
    if (!Array.isArray(p)) continue;
    const s = p[0], t = p[1];
    if (typeof s !== 'string' || !s || typeof t !== 'string' || !t) continue;
    if (Object.prototype.hasOwnProperty.call(out, s)) delete out[s]; // refresh recency
    out[s] = t;
  }
  const keys = Object.keys(out);
  for (let i = 0; i < keys.length - limit; i++) delete out[keys[i]];
  return out;
}

// PURE. The identity pre-pass of a scan (2026-11-26, owner: "Remember which source record became pair … +
// offering to stamp using the external id field"): who is paired BEFORE any key is looked at.
//   1. 🪪 the stamp — a target record whose identity field holds a source record's Id IS that record's pair.
//      A stamp value held by more than one target record is nobody's pair (never guessed).
//   2. 🧠 the memory — { srcId: tgtId } this deployment remembered from its own runs and scans; a target
//      record that is gone, or already claimed, leaves the source record to key matching.
// NEW is the memory value of "insert as new". Records paired here take no part in key matching.
// → { pairs: [{ sr, tr, via: 'stamp' | 'memory' }], forcedNew: [sr], srcIds: Set, tgtIds: Set, stamp, memory }
function sftkIdentityPrepass(srcRecs, tgtRecs, mem, stampField, NEW) {
  const out = { pairs: [], forcedNew: [], srcIds: new Set(), tgtIds: new Set(), stamp: 0, memory: 0 };
  const src = Array.isArray(srcRecs) ? srcRecs : [], tgt = Array.isArray(tgtRecs) ? tgtRecs : [];
  const take = (sr, tr, via) => { out.srcIds.add(sr.Id); out.tgtIds.add(tr.Id); out.pairs.push({ sr, tr, via }); out[via]++; };
  if (stampField) {
    const by = new Map(), twice = new Set();
    for (const tr of tgt) {
      const v = tr && tr[stampField];
      if (typeof v !== 'string' || v.length < 15) continue;
      const k = v.slice(0, 15);
      if (by.has(k)) twice.add(k); else by.set(k, tr);
    }
    for (const sr of src) {
      if (!sr || typeof sr.Id !== 'string' || out.srcIds.has(sr.Id)) continue;
      const k = sr.Id.slice(0, 15);
      const tr = twice.has(k) ? null : by.get(k);
      if (tr && !out.tgtIds.has(tr.Id)) take(sr, tr, 'stamp');
    }
  }
  const m = (mem && typeof mem === 'object') ? mem : {};
  if (Object.keys(m).length) {
    const tgtById = new Map(tgt.map(r => [r.Id, r]));
    for (const sr of src) {
      if (!sr || out.srcIds.has(sr.Id)) continue;
      const tgtId = m[sr.Id];
      if (!tgtId) continue;
      if (NEW && tgtId === NEW) { out.srcIds.add(sr.Id); out.forcedNew.push(sr); continue; }
      const tr = tgtById.get(tgtId);
      if (!tr || out.tgtIds.has(tr.Id)) continue;
      take(sr, tr, 'memory');
    }
  }
  return out;
}

// PURE. The target records a deployment REMEMBERS as the pair of a source record of this scan, which the scan did
// not read (2026-12-07, owner, on a Contact written without its Account and listed under Insert again). A child scan
// reads the children of the parents it tracks; a remembered child under no parent, or under another one, is outside
// that read and has to be asked for by Id. have = Set of the target Ids already read. → { ids, more }
function sftkIdentityStrays(srcRecs, have, mem, NEW, cap) {
  const out = { ids: [], more: 0 };
  const m = (mem && typeof mem === 'object') ? mem : {}, seen = new Set(), max = cap > 0 ? cap : 2000;
  for (const sr of (Array.isArray(srcRecs) ? srcRecs : [])) {
    const t = sr && typeof sr.Id === 'string' ? m[sr.Id] : null;
    if (typeof t !== 'string' || t === NEW || !/^[a-zA-Z0-9]{15,18}$/.test(t) || seen.has(t) || (have && have.has(t))) continue;
    seen.add(t);
    if (out.ids.length < max) out.ids.push(t); else out.more++;
  }
  return out;
}

// PURE. A ROOT scan with a record filter (2026-12-11): the source records no identity pairs with what the filtered
// target read returned, as the Ids to ask the target's identity field for. A record written with data blending can
// sit outside the filter in the target (the filter names the blended field), stamp and all. open = the source
// records still unpaired; got = Set of source Ids (15 chars) a stamp already read answers. → { ids, more }
function sftkIdentityStampAsk(open, got, cap) {
  const out = { ids: [], more: 0 }, max = cap > 0 ? cap : 2000;
  for (const sr of (Array.isArray(open) ? open : [])) {
    const id = sr && sr.Id;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9]{18}$/.test(id) || (got && got.has(id.slice(0, 15)))) continue;
    if (out.ids.length < max) out.ids.push(id); else out.more++;
  }
  return out;
}

// PURE. Every [srcId, tgtId] pair an engine answer carries, of every object — and they are taken OUT of the
// summary (they live in the deployment's match memory, never in History). Mutates summary; returns the pairs.
function sftkTakeIdPairs(summary) {
  const out = [];
  for (const s of Object.values(summary && typeof summary === 'object' ? summary : {})) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.idPairs)) continue;
    for (const p of s.idPairs) if (Array.isArray(p) && typeof p[0] === 'string' && p[0] && typeof p[1] === 'string' && p[1]) out.push([p[0], p[1]]);
    delete s.idPairs;
  }
  return out;
}

// Match memory without the given source ids — a decision taken back on the
// ⚠ Needs a decision tab. PURE; returns a NEW object.
function sftkMemoryForget(mem, srcIds) {
  const drop = new Set((Array.isArray(srcIds) ? srcIds : []).map(String));
  const out = {};
  const src = (mem && typeof mem === 'object') ? mem : {};
  for (const k of Object.keys(src)) if (!drop.has(k) && typeof src[k] === 'string' && src[k]) out[k] = src[k];
  return out;
}

// One target record can be the same as only ONE source record. PURE.
// answers: [[srcId, answer]] — a target id, '__new__' or '' (not decided).
// Returns the srcId of the first record that claims a target already claimed
// by an earlier one, or ''.
function sftkAmbTwice(answers) {
  const used = new Set();
  for (const a of (Array.isArray(answers) ? answers : [])) {
    if (!Array.isArray(a)) continue;
    const t = a[1];
    if (!t || t === '__new__') continue;
    if (used.has(t)) return String(a[0] || '');
    used.add(t);
  }
  return '';
}

// 0..1 similarity of two ALREADY-NORMALIZED match-key strings, for RANKING the
// Match review candidates only — never for automatic matching (pairing is a
// human decision, M3c invariant). Component-aware: keys split on the U+0001
// separator (String.fromCharCode(1), inlined for self-contained extraction) and
// the score is the MEAN of per-component scores. A component scores 1 when
// equal; otherwise the BEST of three ways of being alike (2026-10-31, user:
// "how do we calculate the matching here? show it to the user"):
//   prefix   how much of the start they share (shared-prefix length / longer length)
//   bigrams  letter pairs in common (Dice) — catches a typo or a changed ending
//   words    words in common (Jaccard) — catches reordered or added words
// sftkPairSimilarityParts returns the three means too, so the dialog can say
// why a candidate ranks where it does.
function sftkPairSimilarityParts(keyA, keyB) {
  const a = String(keyA === null || keyA === undefined ? '' : keyA).split(String.fromCharCode(1));
  const b = String(keyB === null || keyB === undefined ? '' : keyB).split(String.fromCharCode(1));
  const n = Math.max(a.length, b.length);
  if (!n) return { score: 0, prefix: 0, bigrams: 0, words: 0 };
  const grams = s => { const t = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase(); const out = []; for (let i = 0; i + 1 < t.length; i++) out.push(t.slice(i, i + 2)); return out; };
  const wordsOf = s => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  let sp = 0, sb = 0, sw = 0, best = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] || '', y = b[i] || '';
    if (x === y) { sp += 1; sb += 1; sw += 1; best += 1; continue; }        // equal (both-blank counts as equal)
    const longer = Math.max(x.length, y.length);
    if (!longer) { sp += 1; sb += 1; sw += 1; best += 1; continue; }
    const shorter = Math.min(x.length, y.length);
    let p = 0;
    while (p < shorter && x[p] === y[p]) p++;
    const prefix = p / longer;
    const gx = grams(x), gy = grams(y);
    let common = 0; const pool = new Map(); for (const g of gy) pool.set(g, (pool.get(g) || 0) + 1);
    for (const g of gx) { const k = pool.get(g) || 0; if (k > 0) { common++; pool.set(g, k - 1); } }
    const bigrams = gx.length + gy.length ? (2 * common) / (gx.length + gy.length) : 0;
    const wx = wordsOf(x), wy = wordsOf(y);
    let both = 0; for (const w of wx) if (wy.has(w)) both++;
    const union = new Set([...wx, ...wy]).size;
    const words = union ? both / union : 0;
    sp += prefix; sb += bigrams; sw += words; best += Math.max(prefix, bigrams, words);
  }
  return { score: best / n, prefix: sp / n, bigrams: sb / n, words: sw / n };
}
function sftkPairSimilarity(keyA, keyB) {
  return sftkPairSimilarityParts(keyA, keyB).score;
}

// ── Scan accuracy (2026-07-17, user: "say how accurate it is") ────────────
// Grade how trustworthy a FINISHED scan's matching was, from what the scan
// itself recorded. Unlike the M3b pre-flight analyzer (which samples live
// orgs before scanning), this reflects the exact rows behind the buckets.
// Row universe: a matched pair counts 2 rows (one per side); missing /
// target-only / blank-key / collision-excluded rows count 1 each.
// Uncertain rows — the ones that cap confidence:
//   • blank keys (every component empty) — unmatchable
//   • duplicated keys — ambiguous: child scans EXCLUDED them (keyCollisions),
//     root scans paired them arbitrarily (dupKeys) — untrustworthy either way
// Memory-matched pairs (M3c) are Id-exact; they always count as confident.
// Returns null when there is nothing to grade (error scan / both sides empty).
// Campaign 3 phase 5 — the match-memory value that means "this source record
// has NO counterpart in the target: list it under Insert" (⚠ Ambiguous →
// ➕ insert as new). Stored in profile.matchMemory like a pair, so it is kept,
// exported and cleared with the pairs; a later deploy of the record learns
// its real target id over it. Never a valid Salesforce Id.
const SFTK_MEM_NEW = '__insert_as_new__';

// PURE. Campaign 3 phase 5 — what one match key means once the memory pairs
// are out, given how many rows hold it on each side (Maps key → count):
//   'pair'      one source and at most one target, or no source and one target
//               — matched / missing / only-in-target exactly as before
//   'insertAll' two or more source copies and NO target row: distinct records
//               the target simply lacks → every copy is an insert
//   'extraAll'  two or more target copies and NO source row → every copy is
//               "in target only"
//   'ambiguous' the key is on both sides and duplicated on at least one: the
//               scan cannot tell which copy is which → the ⚠ Ambiguous bucket,
//               never guessed (before: last copy won, the other vanished)
function sftkScanKeyClasses(srcCounts, tgtCounts) {
  const out = new Map();
  const keys = [...(srcCounts ? srcCounts.keys() : []), ...(tgtCounts ? tgtCounts.keys() : [])];
  for (const k of keys) {
    if (out.has(k)) continue;
    const sN = (srcCounts && srcCounts.get(k)) || 0, tN = (tgtCounts && tgtCounts.get(k)) || 0;
    out.set(k, sN <= 1 && tN <= 1 ? 'pair'
      : tN === 0 ? 'insertAll'
      : sN === 0 ? 'extraAll'
      : 'ambiguous');
  }
  return out;
}

// PURE. Campaign 4 (user 2026-10-03: "we need to make the ambigious page more
// understandble") — what the page needs to make a ⚠ group DECIDABLE instead of
// "Same as #1 · Same as #2 · Same as #3" over records that look identical:
// which compared field tells the copies apart, and which pairs that field
// PROVES (the same value on exactly one copy on each side).
//   groups: [{ key, src: [{ id, vals }], tgt: [{ id, vals }] }] — vals[i] is the
//           record's value of fields[i], as a string ('' when empty)
//   fields: [name]
// → { rows:  Map(srcId → { tell: [[field, value]], suggest: tgtId|undefined, by: field|undefined }),
//     cands: Map(tgtId → [[field, value]]),
//     advice: [{ field, groups, records }]  (best first — groups a field settles
//             completely, records it pairs), settled: number of suggested pairs }
// A suggestion is only ever a PAIR. "No copy on the other side has this value"
// proves nothing (the field itself may have changed), so it suggests nothing.
function sftkAmbiguousInsight(groups, fields) {
  const rows = new Map(), cands = new Map();
  const perField = (fields || []).map(() => ({ groups: 0, records: 0 }));
  let settled = 0;
  const uniqNonEmpty = vals => vals.every(v => v !== '') && new Set(vals).size === vals.length;
  for (const g of (groups || [])) {
    const src = g.src || [], tgt = g.tgt || [];
    let best = null;   // { i, pairs: Map(srcId → tgtId) }
    const distinct = [];
    for (let i = 0; i < (fields || []).length; i++) {
      const sv = src.map(r => String((r.vals || [])[i] ?? '')), tv = tgt.map(r => String((r.vals || [])[i] ?? ''));
      distinct.push(new Set([...sv, ...tv].filter(v => v !== '')).size);
      if (!uniqNonEmpty(sv) || !uniqNonEmpty(tv)) continue;
      const tIdx = new Map(tv.map((v, k) => [v, k]));
      const pairs = new Map();
      sv.forEach((v, k) => { if (tIdx.has(v)) pairs.set(src[k].id, tgt[tIdx.get(v)].id); });
      if (!pairs.size) continue;
      if (pairs.size === src.length) { perField[i].groups++; }
      perField[i].records += pairs.size;
      if (!best || pairs.size > best.pairs.size) best = { i, pairs };
    }
    // what to SHOW next to each copy: the proving field first, then the fields
    // with the most different values in this group (at most three)
    const order = distinct.map((d, i) => ({ d, i })).filter(x => x.d > 1).sort((a, b) => b.d - a.d || a.i - b.i).map(x => x.i);
    const show = [...new Set([...(best ? [best.i] : []), ...order])].slice(0, 3);
    const tellOf = r => show.map(i => [fields[i], String((r.vals || [])[i] ?? '')]);
    for (const r of src) {
      const t = best ? best.pairs.get(r.id) : undefined;
      rows.set(r.id, { tell: tellOf(r), suggest: t, by: t ? fields[best.i] : undefined });
      if (t) settled++;
    }
    for (const r of tgt) cands.set(r.id, tellOf(r));
  }
  const advice = perField.map((x, i) => ({ field: fields[i], groups: x.groups, records: x.records }))
    .filter(a => a.records > 0).sort((a, b) => b.records - a.records || b.groups - a.groups).slice(0, 3);
  return { rows, cands, advice, settled };
}

function sftkScanAccuracy(scan) {
  if (!scan || scan.error) return null;
  const matched  = (scan.identical || []).length + (scan.changed || []).length;
  const missing  = (scan.missingInTarget || []).length;
  const extra    = (scan.onlyInTarget || []).length;
  const blank    = (scan.blankKeys && scan.blankKeys.rows) || 0;
  // Phase 5 scans carry the ⚠ Ambiguous bucket: its source copies AND their
  // candidate targets are in no other bucket — they extend the total and are
  // the uncertain part. Older stored scans keep the old reading below.
  const amb      = Array.isArray(scan.ambiguous) ? scan.ambiguous : null;
  const ambRows  = amb ? amb.length + new Set(amb.flatMap(r => (r && r.candidates) || [])).size : 0;
  const excluded = amb ? ambRows : ((scan.keyCollisions && scan.keyCollisions.rows) || 0); // child: rows NOT in buckets
  const dupRoot  = amb ? 0 : ((scan.dupKeys && scan.dupKeys.rows) || 0);                  // root (old scans): rows still in buckets
  const total    = matched * 2 + missing + extra + blank + excluded;
  if (!total) return null;
  const uncertain = Math.min(total, blank + excluded + dupRoot);
  const pct   = Math.round(((total - uncertain) / total) * 100);
  const grade = pct >= 95 ? 'high' : pct >= 80 ? 'ok' : 'low';
  const m = scan.matching || {};
  const fields = (Array.isArray(m.fields) && m.fields.filter(Boolean).length)
    ? m.fields.filter(Boolean).slice(0, 4)
    : [scan.matchField || 'Name'];
  return { pct, grade, fields, strategy: m.strategy || 'field',
           total, blank, dup: excluded + dupRoot, memory: scan.memoryMatched || 0 };
}

// ── Most specific first (user 2026-10-23: "if we have 100 pct population of the field name but
// only 90 on the second field … pick the most specific by both fields and then fall back to only
// matching by name for those who don't hold the value of the second field") ─────────────────
//
// A tiered composite key reads its components as EVIDENCE, not as one string: the first component
// is the anchor and must be present and equal on both sides; every later component counts when
// BOTH records hold a value — equal values add to the match, different values rule the pair out,
// an empty value on either side says nothing. The candidate that agrees on the most components
// wins; two candidates that agree equally well, or two source records that want the same target
// equally, are not guessed — they go to ⚠ Needs a decision. All PURE.

// The normalized components of a record's key ('' for an empty one).
function sftkMatchParts(record, matching) {
  const m = matching || {};
  const fields = Array.isArray(m.fields) ? m.fields.filter(Boolean) : [];
  if (!record || !fields.length) return [];
  const norm = m.normalize || {};
  return fields.map(f => sftkNormalizeValue(sftkPathValue(record, f), norm));
}

// How well two part lists agree: -1 when they cannot be the same record (an empty anchor on
// either side, different anchors, or a component both hold with different values); otherwise
// the number of components both hold with equal values (the anchor counts).
function sftkTieredScore(a, b) {
  if (!a || !b || !a.length || !b.length) return -1;
  if (a[0] === '' || b[0] === '' || a[0] !== b[0]) return -1;
  let n = 1;
  const len = Math.min(a.length, b.length);
  for (let i = 1; i < len; i++) {
    if (a[i] === '' || b[i] === '') continue;
    if (a[i] !== b[i]) return -1;
    n++;
  }
  return n;
}

// Among candidate part lists, the one that agrees best with `want`: its index, or -1 when none
// agrees or two agree equally well (a relink never guesses a parent).
function sftkTieredPick(want, candidates) {
  let best = -1, bestScore = 0, tie = false;
  (candidates || []).forEach((c, i) => {
    const s = sftkTieredScore(want, c);
    if (s < 0) return;
    if (s > bestScore) { best = i; bestScore = s; tie = false; }
    else if (s === bestScore) tie = true;
  });
  return tie ? -1 : best;
}

// The scan's pairing for a tiered key. srcRecs / tgtRecs: records (with Id); srcMatching /
// tgtMatching: { fields, normalize } per side. Returns
//   { pairs: [[key, sr, tr]], inserts: [[key, sr, dupKey]], extras: [[key, tr, dupKey]],
//     groups: Map(anchor → { srcs: [sr], tgts: [tr] })   // ⚠ Needs a decision, one group per anchor
//     blankSrc, blankTgt }
// Within one anchor the best unique claims are settled first (highest agreement, one claimant),
// each settled pair freeing the rest; what is left with a candidate is one group for the user.
function sftkTieredPairs(srcRecs, tgtRecs, srcMatching, tgtMatching) {
  const SEP = String.fromCharCode(1);
  const keyOf = parts => parts.join(SEP);
  const byAnchor = new Map();
  let blankSrc = 0, blankTgt = 0;
  const add = (side, r, parts) => {
    if (!parts.length || parts[0] === '') { if (side === 's') blankSrc++; else blankTgt++; return; }
    if (!byAnchor.has(parts[0])) byAnchor.set(parts[0], { srcs: [], tgts: [] });
    byAnchor.get(parts[0])[side === 's' ? 'srcs' : 'tgts'].push({ r, parts, key: keyOf(parts) });
  };
  for (const r of (srcRecs || [])) add('s', r, sftkMatchParts(r, srcMatching));
  for (const r of (tgtRecs || [])) add('t', r, sftkMatchParts(r, tgtMatching));
  const pairs = [], inserts = [], extras = [], groups = new Map();
  for (const [anchor, g] of byAnchor) {
    let srcs = g.srcs.slice(), tgts = g.tgts.slice();
    // scores[i][j] for the records still open
    for (;;) {
      if (!srcs.length || !tgts.length) break;
      const best = srcs.map(s => {
        let top = 0, at = [];
        tgts.forEach((t, j) => { const sc = sftkTieredScore(s.parts, t.parts); if (sc < 0) return; if (sc > top) { top = sc; at = [j]; } else if (sc === top) at.push(j); });
        return { top, at };
      });
      // a settled claim: one best target for this source, and this source the only one that
      // wants that target this well or better
      let settled = null;
      for (let i = 0; i < srcs.length && !settled; i++) {
        const b = best[i];
        if (!b.top || b.at.length !== 1) continue;
        const j = b.at[0];
        const rival = srcs.some((s2, i2) => i2 !== i && best[i2].top >= b.top && best[i2].at.includes(j));
        if (!rival) settled = [i, j];
      }
      if (!settled) break;
      const [i, j] = settled;
      pairs.push([srcs[i].key, srcs[i].r, tgts[j].r]);
      srcs.splice(i, 1); tgts.splice(j, 1);
    }
    // what is left: records with no candidate are ordinary inserts / extras; the rest is one group
    const openS = srcs.filter(s => tgts.some(t => sftkTieredScore(s.parts, t.parts) >= 0));
    const openT = tgts.filter(t => srcs.some(s => sftkTieredScore(s.parts, t.parts) >= 0));
    for (const s of srcs) if (!openS.includes(s)) inserts.push([s.key, s.r, srcs.filter(x => x !== s && x.key === s.key).length > 0]);
    for (const t of tgts) if (!openT.includes(t)) extras.push([t.key, t.r, tgts.filter(x => x !== t && x.key === t.key).length > 0]);
    if (openS.length) groups.set(anchor, { srcs: openS.map(s => s.r), tgts: openT.map(t => t.r) });
  }
  return { pairs, inserts, extras, groups, blankSrc, blankTgt };
}

// What a key reads like, for the person configuring it (labels, not API names):
//   "Account Name + ID Number + Email" and, when tiered, how a record with fewer values is matched.
function sftkMatchingReadsAs(labels, tiered) {
  const L = (labels || []).filter(Boolean);
  if (!L.length) return { key: '', how: '' };
  const key = L.join(' + ');
  if (!tiered || L.length < 2) return { key, how: L.length < 2 ? `Two records are the same when their ${L[0]} is equal.` : `Two records are the same only when all ${L.length} values are present and equal.` };
  const steps = [];
  for (let n = L.length; n >= 1; n--) steps.push(n === L.length ? `a record with all ${n} values is matched on all ${n}` : n === 1 ? `one with only ${L[0]} is matched on ${L[0]} alone` : `one without ${L.slice(n).join(' or ')} on ${L.slice(0, n).join(' + ')}`);
  return { key, how: `Most specific first: ${steps.join('; ')}. A value that differs on both sides rules the pair out; a pair that is not the single best match is listed under ⚠ Needs a decision.` };
}

// How many records hold the key up to each field (user 2026-10-23: "when its only 1 field we just
// show how many records have value for the one matching field in both orgs"): levels[k-1] counts
// the records whose first k components are all present; own counts the records that hold THAT field, whatever the
// fields before it hold (2026-11-21: a field after an empty one read "held by 0" though most records hold it —
// populated is the count up to the field, and it was shown as the field's own). PURE.
function sftkTierCoverage(records, matching) {
  const fields = (matching && Array.isArray(matching.fields) ? matching.fields : []).filter(Boolean);
  const levels = fields.map((f, i) => ({ n: i + 1, field: f, populated: 0, own: 0 }));
  let total = 0;
  for (const r of (records || [])) {
    total++;
    const parts = sftkMatchParts(r, matching);
    for (let k = 0; k < parts.length && k < levels.length; k++) if (parts[k] !== '') levels[k].own++;
    for (let k = 0; k < parts.length; k++) { if (parts[k] === '') break; levels[k].populated++; }
  }
  return { total, levels };
}

// The cross-org preview of a tiered key from the two sides' part lists (already normalized):
// the same pairing the scan runs, counted. PURE.
function sftkTieredPreview(srcParts, tgtParts) {
  const n = Math.max(...(srcParts || []).map(p => p.length), ...(tgtParts || []).map(p => p.length), 0);
  const fields = Array.from({ length: n }, (_, i) => 'p' + i);
  const rec = (parts, i) => { const o = { Id: String(i) }; fields.forEach((f, k) => { o[f] = parts[k] || ''; }); return o; };
  const r = sftkTieredPairs((srcParts || []).map(rec), (tgtParts || []).map(rec), { fields, normalize: {} }, { fields, normalize: {} });
  let ambiguous = 0;
  for (const g of r.groups.values()) ambiguous += g.srcs.length;
  return { sourceTotal: (srcParts || []).length, matchedUnique: r.pairs.length, ambiguous, unmatched: r.inserts.length + r.blankSrc };
}

// Key suggestions of a chosen depth (user 2026-10-23: "ask how many levels from 1 to 4 the user
// would like the suggestion to be"). fields: a describe's fields. depth 1: one field each —
// external IDs, unique fields, the name, e-mail, phone, then other text. depth 2–4: the name (or
// the first text field) as the anchor plus the best other components, most specific first; a few
// variants swap the last component. PURE; returns [{ label, strategy, fields, normalize, why, sig, tiered }].
function sftkMatchSuggestionsOfDepth(fields, depth, opts) {
  const fs = (Array.isArray(fields) ? fields : []).filter(Boolean);
  const n = Math.min(4, Math.max(1, Number(depth) || 1));
  const SYS = new Set(['Id', 'OwnerId', 'CreatedById', 'LastModifiedById', 'RecordTypeId', 'MasterRecordId', 'SystemModstamp', 'CreatedDate', 'LastModifiedDate']);
  const textish = f => ['string', 'email', 'phone', 'url'].includes(f.type) && !SYS.has(f.name) && !f.calculated && !f.autoNumber && f.createable !== false && !f.deprecatedAndHidden;
  const ext  = fs.filter(f => f.externalId === true && !SYS.has(f.name));
  const uniq = fs.filter(f => f.unique === true && f.externalId !== true && f.type !== 'id' && !SYS.has(f.name));
  const name = fs.find(f => f.nameField === true && !f.autoNumber) || null;
  const email = fs.filter(f => f.type === 'email' && textish(f));
  const phone = fs.filter(f => f.type === 'phone' && textish(f));
  const idlike = fs.filter(f => f.type === 'string' && textish(f) && !f.nameField && /number|code|id$|_id|postal|zip|city/i.test(f.name) && !ext.includes(f) && !uniq.includes(f));
  const other = fs.filter(f => f.type === 'string' && textish(f) && !f.nameField && !ext.includes(f) && !uniq.includes(f) && !idlike.includes(f) && (f.length || 0) <= 255);
  const refs = fs.filter(f => f.type === 'reference' && f.relationshipName && !SYS.has(f.name) && (f.referenceTo || []).length === 1 && !f.polymorphicForeignKey && f.createable !== false)
    .map(f => ({ name: `${f.relationshipName}.Name`, label: `${f.label || f.name} (by name)`, type: 'reference' }));
  const out = [], seen = new Set();
  const person = f => /^Person/.test(f.name);
  const late = arr => [...arr.filter(f => !person(f)), ...arr.filter(person)];
  const norm = flds => { const o = { caseFold: true, trim: true, collapseWs: true }; if (flds.some(x => x.type === 'email')) o.emailLower = true; if (flds.some(x => x.type === 'phone')) o.phoneDigits = true; return o; };
  const push = (flds, strategy, why, tiered) => {
    const names = flds.map(x => x.name);
    const sig = strategy + ':' + names.join(',') + (tiered ? ':t' : '');
    if (!names.length || seen.has(sig)) return;
    seen.add(sig);
    out.push({ label: names.join(' + '), strategy, fields: names, normalize: strategy === 'externalId' ? {} : norm(flds), why, sig, ...(tiered ? { tiered: true } : {}) });
  };
  if (n === 1) {
    ext.forEach(f => push([f], 'externalId', 'external ID — built for cross-org identity'));
    uniq.forEach(f => push([f], 'field', 'unique field'));
    if (name) push([name], 'field', 'name field');
    late(email).forEach(f => push([f], 'field', 'e-mail'));
    late(phone).forEach(f => push([f], 'field', 'phone'));
    late(idlike).forEach(f => push([f], 'field', 'a number or code'));
    late(other).slice(0, 2).forEach(f => push([f], 'field', 'text field'));
    return [...out.filter(x => !/^Person/.test(x.fields[0])), ...out.filter(x => /^Person/.test(x.fields[0]))].slice(0, 8);
  }
  const anchor = name || other[0] || idlike[0] || null;
  if (!anchor) return out;
  const comps = late([...ext, ...uniq, ...email, ...phone, ...idlike, ...other, ...refs].filter(f => f !== anchor));
  if (!comps.length) return out;
  const why = `${anchor.name} first, then the ${n - 1 === 1 ? 'field' : 'fields'} that tell records apart — most specific first`;
  const take = comps.slice(0, n - 1);
  push([anchor, ...take], 'composite', why, true);
  for (let j = n - 1; j < comps.length && out.length < 6; j++) push([anchor, ...comps.slice(0, n - 2), comps[j]], 'composite', why, true);
  if (n >= 3) for (let j = 1; j + n - 1 <= comps.length && out.length < 6; j++) push([anchor, ...comps.slice(j, j + n - 1)], 'composite', why, true);
  return out.slice(0, 6);
}

// Keys ranked by what the RECORDS say (owner 2026-11-28: "we should improve the suggestion algorithm a lot" / "the most
// unique combination of 3 fields or just a generic one field match"). The list above is built from field names and
// types; this one reads the values. srcRecs / tgtRecs: the records of each org (a sample is fine); cands:
// [{ name, kind }] where kind is 'external ID' | 'unique' | 'name' | ''. A key is whole or it is not a key: a record
// with one of the fields empty does not hold it. Each key scores, per org that holds records, the share of ALL records
// it names alone; the weaker org is the score (sftkMatchKeyScore's rule, unrounded). A combination is listed only when
// every field in it earns its place: it must name more records alone than each key made of fewer of its fields, and
// more than the best single field. A field whose values never meet across the orgs while another field pairs records
// (a photo URL, an org's own id kept in a text field) is unique and useless: it is set apart, not ranked.
// A candidate marked later (2026-12-11: a date or a number in the key of a parent, which the target cannot be asked
// by) is never a key alone and never leads one: it is left out of singles and of what a combination must beat, a
// combination holds at least one field that is not later, and that field comes first. opts.depth: 1 to 4.
// PURE. Returns { singles, combos, apart } — keys as [{ fields, score, exact, src, tgt, cross, gain }], best first;
// apart: the names of the fields set aside.
function sftkRankMatchKeys(srcRecs, tgtRecs, cands, opts) {
  const o = opts || {};
  const depth = Math.min(4, Math.max(1, Number(o.depth) || 1));
  const poolSize = Math.max(2, Number(o.pool) || 8);
  const norm = o.normalize || {};
  const SEP = String.fromCharCode(1);
  const C = (Array.isArray(cands) ? cands : []).filter(c => c && c.name);
  const S = Array.isArray(srcRecs) ? srcRecs : [], T = Array.isArray(tgtRecs) ? tgtRecs : [];
  const col = recs => { const m = {}; for (const c of C) m[c.name] = recs.map(r => sftkNormalizeValue(sftkPathValue(r, c.name), norm)); return m; };
  const sCol = col(S), tCol = col(T);
  const count = (cols, n, fields) => {
    const keyCounts = new Map(); let blank = 0;
    for (let i = 0; i < n; i++) {
      const parts = []; let whole = true;
      for (const f of fields) { const v = cols[f][i]; if (v === '') { whole = false; break; } parts.push(v); }
      if (!whole) { blank++; continue; }
      const k = parts.join(SEP); keyCounts.set(k, (keyCounts.get(k) || 0) + 1);
    }
    return { keyCounts, total: n, blank };
  };
  const alone = k => { let u = 0; for (const c of k.keyCounts.values()) if (c === 1) u++; return u; };
  const KIND = { 'external ID': 0, unique: 1, name: 2 };
  const kindOf = name => { const c = C.find(x => x.name === name); return c && c.kind in KIND ? KIND[c.kind] : 3; };
  const LATER = new Set(C.filter(c => c.later).map(c => c.name));
  const usable = fields => fields.some(f => !LATER.has(f));
  const memo = new Map();
  const evalKey = fields => {
    const sig = [...fields].sort().join(SEP);
    if (memo.has(sig)) return memo.get(sig);
    const src = count(sCol, S.length, fields), tgt = count(tCol, T.length, fields);
    const held = [src, tgt].filter(k => k.total > 0);
    const exact = held.length ? Math.min(...held.map(k => alone(k) / k.total)) : null;
    const r = { fields: [...fields], src, tgt, cross: sftkCrossOrgPreview(src, tgt), exact, score: exact === null ? null : Math.round(exact * 100) };
    memo.set(sig, r); return r;
  };
  const better = (a, b) => (b.exact - a.exact) || (a.fields.length - b.fields.length) || (kindOf(a.fields[0]) - kindOf(b.fields[0])) || (b.cross.matchedUnique - a.cross.matchedUnique) || a.fields.join().localeCompare(b.fields.join());
  const held = C.map(c => evalKey([c.name])).filter(r => r.exact !== null && (S.length === 0 || r.src.blank < r.src.total) && (T.length === 0 || r.tgt.blank < r.tgt.total));
  const meets = r => r.cross.matchedUnique + r.cross.ambiguous;
  const somePair = S.length > 0 && T.length > 0 && held.some(r => r.cross.matchedUnique > 0);
  const apart = somePair ? held.filter(r => meets(r) === 0).map(r => r.fields[0]) : [];
  const ranked = held.filter(r => !apart.includes(r.fields[0])).sort(better);
  const singles = ranked.filter(r => usable(r.fields));
  if (depth < 2 || ranked.length < 2 || !singles.length) return { singles, combos: [], apart };
  // the fields worth combining: the ones with the most different values, whatever they name alone (a city names no
  // record alone and still splits two people of one name)
  const spread = r => Math.min(...[r.src, r.tgt].filter(k => k.total > 0).map(k => k.keyCounts.size / k.total));
  const pool = [...ranked].sort((a, b) => spread(b) - spread(a) || better(a, b)).slice(0, poolSize).map(r => r.fields[0]);
  if (!usable(pool)) pool[pool.length - 1] = singles[0].fields[0];
  const order = fields => [...fields].sort((a, b) => (LATER.has(a) - LATER.has(b)) || kindOf(a) - kindOf(b) || evalKey([b]).exact - evalKey([a]).exact || a.localeCompare(b));
  const combos = [];
  const subsets = fields => { const out = []; for (let m = 1; m < (1 << fields.length) - 1; m++) out.push(fields.filter((_, i) => m & (1 << i))); return out; };
  const tryKey = fields => {
    if (!usable(fields)) return;
    const r = evalKey(fields);
    const under = Math.max(...subsets(fields).filter(usable).map(s => evalKey(s).exact));
    if (somePair && meets(r) === 0) return;
    if (r.exact > under + 1e-9 && r.exact > singles[0].exact + 1e-9) combos.push({ ...r, fields: order(fields), gain: r.exact - under });
  };
  for (let a = 0; a < pool.length; a++) for (let b = a + 1; b < pool.length; b++) {
    tryKey([pool[a], pool[b]]);
    if (depth >= 3) for (let c = b + 1; c < pool.length; c++) {
      tryKey([pool[a], pool[b], pool[c]]);
      if (depth >= 4) for (let d = c + 1; d < pool.length; d++) tryKey([pool[a], pool[b], pool[c], pool[d]]);
    }
  }
  combos.sort(better);
  return { singles, combos, apart };
}

// The fields of an object a key of its own records can be made of, from its describe: what sftkRankMatchKeys is given
// to measure for the builder's Suggestions (2026-12-11). The same fields sftkMatchSuggestionsOfDepth builds its list
// of - external IDs, unique fields, the name, e-mail, phone, short text, and a single-object lookup by the name of
// the record it points at - with nothing picked by the name of a field: the records decide. A lookup by name is marked
// later, as in that list: it is never a key alone and never the first field of one.
// PURE. Returns [{ name, label, kind, type, later }]; kind is 'external ID' | 'unique' | 'name' | ''.
function sftkMatchKeyCandidates(fields) {
  const fs = (Array.isArray(fields) ? fields : []).filter(Boolean);
  const SYS = new Set(['Id', 'OwnerId', 'CreatedById', 'LastModifiedById', 'RecordTypeId', 'MasterRecordId', 'SystemModstamp', 'CreatedDate', 'LastModifiedDate']);
  const textish = f => ['string', 'email', 'phone', 'url'].includes(f.type) && !f.calculated && !f.autoNumber && f.createable !== false && !f.deprecatedAndHidden && (f.type !== 'string' || (f.length || 0) <= 255);
  const out = [], seen = new Set();
  const push = (f, kind) => { if (seen.has(f.name)) return; seen.add(f.name); out.push({ name: f.name, label: f.label || f.name, kind, type: f.type || '', later: f.type === 'reference' }); };
  const own = fs.filter(f => f.name && !SYS.has(f.name) && f.type !== 'id');
  own.filter(f => f.externalId === true).forEach(f => push(f, 'external ID'));
  own.filter(f => f.unique === true).forEach(f => push(f, 'unique'));
  own.filter(f => f.nameField === true && !f.autoNumber).forEach(f => push(f, 'name'));
  const text = own.filter(textish);
  [...text.filter(f => !/^Person/.test(f.name)), ...text.filter(f => /^Person/.test(f.name))].forEach(f => push(f, ''));
  own.filter(f => f.type === 'reference' && f.relationshipName && (f.referenceTo || []).length === 1 && !f.polymorphicForeignKey && f.createable !== false)
    .forEach(f => push({ name: `${f.relationshipName}.Name`, label: `${f.label || f.name} (by name)`, type: 'reference' }, ''));
  return out;
}

// The builder's Suggestions of a chosen depth, from a ranking (sftkRankMatchKeys) - one list, in the ranking's order,
// each row with the ranking's score (2026-12-11; before, the list came from field names and types and was graded
// afterwards). depth 1: the one-field keys. depth 2 to 4: the combinations of exactly that many fields; when there is
// none, fewer holds the best keys of fewer fields, so the window can say that a key of fewer fields does as well.
// cands: sftkMatchKeyCandidates' list (kind and type decide the strategy and what the comparison forgives).
// PURE. Returns { list, fewer, best } - rows shaped like sftkMatchSuggestionsOfDepth's plus { ranked, rankScore, score }.
function sftkSuggestionsFromRank(ranked, depth, cands) {
  const n = Math.min(4, Math.max(1, Number(depth) || 1));
  const R = ranked || {};
  const singles = Array.isArray(R.singles) ? R.singles : [], combos = Array.isArray(R.combos) ? R.combos : [];
  const by = new Map((Array.isArray(cands) ? cands : []).filter(Boolean).map(c => [c.name, c]));
  const WHY = { 'external ID': 'external ID — built for cross-org identity', unique: 'unique field', name: 'name field' };
  const row = k => {
    const flds = k.fields.map(f => by.get(f) || { name: f, kind: '', type: '' });
    const one = flds.length === 1;
    const strategy = !one ? 'composite' : flds[0].kind === 'external ID' ? 'externalId' : 'field';
    const normalize = {};
    if (strategy !== 'externalId') {
      Object.assign(normalize, { caseFold: true, trim: true, collapseWs: true });
      if (flds.some(x => x.type === 'email')) normalize.emailLower = true;
      if (flds.some(x => x.type === 'phone')) normalize.phoneDigits = true;
    }
    const pts = Math.round((Number(k.gain) || 0) * 100);
    const why = one ? (WHY[flds[0].kind] || (flds[0].type === 'email' ? 'e-mail' : flds[0].type === 'phone' ? 'phone' : 'text field'))
      : `${pts > 0 ? '+' + pts : 'more'} over fewer of these fields`;
    return { label: k.fields.join(' + '), strategy, fields: [...k.fields], normalize, why, sig: strategy + ':' + k.fields.join(',') + (one ? '' : ':t'),
      ...(one ? {} : { tiered: true }), ranked: true, rankScore: k.score, score: k.score };
  };
  const best = singles.length ? { fields: [...singles[0].fields], score: singles[0].score } : null;
  if (n === 1) return { list: singles.slice(0, 8).map(row), fewer: [], best };
  const list = combos.filter(k => k.fields.length === n).slice(0, 6).map(row);
  const fewer = list.length ? [] : [...combos.filter(k => k.fields.length < n), ...singles].slice(0, 3).map(row);
  return { list, fewer, best };
}

// The candidates a ranking reads from the orgs, capped at max - with room kept for the ones marked later (a lookup by
// name in the builder, a date or a number in the parents' window). They sort after every text field, so a plain
// "first 30" dropped all of them on an object with 30 text fields (Contact or Account with a few custom fields) and
// Name + Account.Name or Name + Birthdate was never measured. room: how many later ones are kept at the least.
// PURE. Returns the kept candidates in their own order.
function sftkCandidatesToMeasure(cands, max, room) {
  const C = (Array.isArray(cands) ? cands : []).filter(Boolean);
  const cap = Math.max(1, Number(max) || 30);
  const later = C.filter(c => c.later).slice(0, Math.max(0, Math.min(cap - 1, Number(room) || 0)));
  const keep = new Set([...C.filter(c => !c.later).slice(0, cap - later.length), ...later]);
  for (const c of C) { if (keep.size >= cap) break; keep.add(c); }
  return C.filter(c => keep.has(c));
}

// Records read under other field names (the target's, through the field mapping), given back under the names the
// ranking knows them by. pairs: [[name, readAs]]. PURE.
function sftkRecordsAs(records, pairs) {
  const P = (Array.isArray(pairs) ? pairs : []).filter(p => p && p[0]);
  return (Array.isArray(records) ? records : []).map(r => {
    const o = { Id: r && r.Id };
    for (const [name, readAs] of P) o[name] = sftkPathValue(r, readAs || name);
    return o;
  });
}

// ── Global attach (classic-script export) ─────────────────────────────────
if (typeof globalThis !== 'undefined') {
  globalThis.sftkNormalizeValue      = sftkNormalizeValue;
  globalThis.sftkMatchKey            = sftkMatchKey;
  globalThis.sftkMatchingFromNode    = sftkMatchingFromNode;
  globalThis.sftkMatchingFields      = sftkMatchingFields;
  globalThis.sftkMatchingTgtFields   = sftkMatchingTgtFields;
  globalThis.sftkMatchKeyLabel       = sftkMatchKeyLabel;
  globalThis.sftkKeyCountsFromGroups = sftkKeyCountsFromGroups;
  globalThis.sftkKeyCountsFromRecords = sftkKeyCountsFromRecords;
  globalThis.sftkKeyStats            = sftkKeyStats;
  globalThis.sftkCrossOrgPreview     = sftkCrossOrgPreview;
  globalThis.sftkMatchKeyScore       = sftkMatchKeyScore;
  globalThis.sftkRankMatchKeys       = sftkRankMatchKeys;
  globalThis.sftkMatchKeyCandidates  = sftkMatchKeyCandidates;
  globalThis.sftkSuggestionsFromRank = sftkSuggestionsFromRank;
  globalThis.sftkRecordsAs           = sftkRecordsAs;
  globalThis.sftkCandidatesToMeasure = sftkCandidatesToMeasure;
  globalThis.sftkMemoryMerge         = sftkMemoryMerge;
  globalThis.sftkIdentityPrepass     = sftkIdentityPrepass;
  globalThis.sftkTakeIdPairs         = sftkTakeIdPairs;
  globalThis.sftkIdentityStrays      = sftkIdentityStrays;
  globalThis.sftkIdentityStampAsk    = sftkIdentityStampAsk;
  globalThis.sftkPairSimilarityParts = sftkPairSimilarityParts;
  globalThis.sftkPairSimilarity      = sftkPairSimilarity;
  globalThis.sftkScanAccuracy        = sftkScanAccuracy;
  globalThis.sftkScanKeyClasses      = sftkScanKeyClasses;
  globalThis.SFTK_MEM_NEW            = SFTK_MEM_NEW;
  globalThis.sftkMemoryForget        = sftkMemoryForget;
  globalThis.sftkAmbTwice            = sftkAmbTwice;
  globalThis.sftkMatchParts          = sftkMatchParts;
  globalThis.sftkTieredScore         = sftkTieredScore;
  globalThis.sftkTieredPick          = sftkTieredPick;
  globalThis.sftkTieredPairs         = sftkTieredPairs;
  globalThis.sftkMatchingReadsAs     = sftkMatchingReadsAs;
  globalThis.sftkTierCoverage        = sftkTierCoverage;
  globalThis.sftkTieredPreview       = sftkTieredPreview;
  globalThis.sftkMatchSuggestionsOfDepth = sftkMatchSuggestionsOfDepth;
}
