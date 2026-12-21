// sftkOrgKey — org-identity key. This is a BYTE-FOR-BYTE copy of the
// canonical implementation in sftk-org-identity.js (which popup + studio
// load as a classic script). It is inlined here rather than imported because
// the manifest CSP enforces require-trusted-types-for 'script' in this
// service worker too, importScripts is a Trusted-Types sink, and the
// trustedTypes FACTORY is not exposed in worker scope on all Chrome builds —
// so importScripts is effectively unusable under this CSP.
// A parity unit test (test/pure-functions.test.mjs) fails the build if this
// copy and the canonical one ever diverge.
function sftkOrgKey(orgUrl) {
  if (!orgUrl) return '';
  let host;
  try { host = new URL(orgUrl).hostname; }
  catch { host = String(orgUrl).replace(/^https?:\/\//, '').replace(/\/.*$/, ''); }
  return host
    .replace(/\.my\.salesforce-setup\.com$/, '')
    .replace(/\.salesforce-setup\.com$/, '')
    .replace(/\.my\.salesforce\.com$/, '')
    .replace(/\.lightning\.force\.com$/, '')
    .replace(/\.my\.site\.com$/, '')
    .replace(/\.salesforce\.com$/, '')
    .replace(/\.force\.com$/, '')
    .toLowerCase();
}

// sftkNormalizeValue + sftkMatchKey — the shared match-key engine. These are
// BYTE-FOR-BYTE copies of the canonical implementations in sftk-matching.js,
// inlined for the same reason as sftkOrgKey above (importScripts is a
// Trusted-Types sink under this worker's CSP). Smart owner matching (O1)
// builds owner keys through them, and keys MUST be built identically to every
// other consumer — normalization is part of the key. A parity unit test
// (test/owner-o1.test.mjs) fails the build if these copies and the canonical
// ones ever diverge.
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

// A key component may be a relationship path ('Opportunity.Name') — the same
// reader as sftk-matching.js (the worker keeps its own copy of the builder).
function sftkPathValue(record, path) {
  if (!record || !path) return undefined;
  const p = String(path);
  if (p in record) return record[p];
  if (!p.includes('.')) return undefined;
  let cur = record;
  for (const seg of p.split('.')) { if (cur === null || cur === undefined || typeof cur !== 'object') return undefined; cur = cur[seg]; }
  return cur;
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

// O1 — target-side owner index for smart owner matching. Every active User
// keyed by its sftkMatchKey over matching.fields. A key hit by MORE THAN ONE
// user is ambiguous: it goes to `dups` and is EXCLUDED from byKey — a dup
// match must fall back, never guess an owner. Blank keys (every component
// empty) are unmatchable and never indexed. byKey is null-prototype so a
// user named "constructor" can't collide with Object.prototype.
// QUEUE OWNERS BETWEEN ORGS (owner 2026-11-20: "use the owner from the source if possible, if not ... a fallback user
// or queue"). A queue keeps its API name (DeveloperName) between orgs, and it can own a record only of an object it
// was set up to take (QueueSobject). PURE.
//   srcGroups: the source's queues that own records of this object — [{ Id, DeveloperName }]
//   tgtRows:   the target's QueueSobject rows OF THIS OBJECT — [{ QueueId, Queue: { DeveloperName } }]
// → { bySrc: { source queue id (15) → target queue id }, takes: { target queue id (15) → true } }
function sftkQueueOwnerMap(srcGroups, tgtRows) {
  const id15 = v => String(v || '').slice(0, 15);
  const byDev = {}, takes = {}, bySrc = {};
  for (const r of (Array.isArray(tgtRows) ? tgtRows : [])) {
    if (!r || !r.QueueId) continue;
    takes[id15(r.QueueId)] = true;
    const dn = String((r.Queue && r.Queue.DeveloperName) || '').toLowerCase();
    if (dn && !byDev[dn]) byDev[dn] = r.QueueId;
  }
  for (const g of (Array.isArray(srcGroups) ? srcGroups : [])) {
    const dn = String((g && g.DeveloperName) || '').toLowerCase();
    if (g && g.Id && dn && byDev[dn]) bySrc[id15(g.Id)] = byDev[dn];
  }
  return { bySrc, takes };
}
// The fallback this OBJECT can really take: a user always; a queue only when it takes the object. PURE.
function sftkOwnerFallbackFor(fallbackId, qMap) {
  const id = String(fallbackId || '');
  if (!id) return null;
  if (!/^00G/.test(id)) return id;
  return qMap && qMap.takes && qMap.takes[id.slice(0, 15)] ? id : null;
}
function sftkBuildOwnerIndex(users, matching) {
  const byKey = Object.create(null);
  const dup = new Set();
  for (const u of (users || [])) {
    const key = sftkMatchKey(u, matching);
    if (key === '') continue;
    if (dup.has(key)) continue;
    if (key in byKey) { delete byKey[key]; dup.add(key); continue; }
    byKey[key] = u.Id;   // a falsy record already returned key '' above
  }
  return { byKey, dups: [...dup] };
}

// ── OWNER MATCHING ON ITS OWN (owner 2026-11-22: "i dont think its a correct logic to match owners. just check and
// find the owner from the source, this matching is confusing we need to check for it alone"). No setting: a source
// user is looked for in the target by the strongest identity first — Federation ID, then email and name together,
// then email, then name. A rule that finds MORE than one target user never guesses: the next rule is tried, and an
// owner no rule settles gets the fallback. The same four functions are in background.js (inserts) and
// studio-reconcile.js (updates); test/owner-auto-1122.test.mjs fails when the two copies differ.
const SFTK_OWNER_AUTO_RULES = [
  { id: 'fed', label: 'Federation ID' },
  { id: 'emailName', label: 'email and name' },
  { id: 'email', label: 'email' },
  { id: 'name', label: 'name' },
];
// PURE. The four keys of one user ('' = this rule cannot be used for it). Capitals and outer spaces never matter;
// ".invalid", which a sandbox refresh adds to every email, is dropped.
function sftkOwnerAutoKeys(u) {
  const t = v => String(v == null ? '' : v).trim();
  const email = t(u && u.Email).toLowerCase().replace(/\.invalid$/, '');
  const name = t(u && u.Name).toLowerCase().replace(/\s+/g, ' ');
  const fed = t(u && u.FederationIdentifier).toLowerCase();
  return { fed, emailName: email && name ? email + '\n' + name : '', email, name };
}
// PURE. users: the target's active users [{ Id, Name, Email, FederationIdentifier }] → { ruleId: { key: userId | null } }
// (null = more than one user carries the key).
function sftkOwnerAutoIndex(users) {
  const idx = {};
  for (const r of SFTK_OWNER_AUTO_RULES) idx[r.id] = Object.create(null);
  for (const u of (users || [])) {
    if (!u || !u.Id) continue;
    const k = sftkOwnerAutoKeys(u);
    for (const r of SFTK_OWNER_AUTO_RULES) {
      const key = k[r.id];
      if (!key) continue;
      idx[r.id][key] = (key in idx[r.id]) ? (idx[r.id][key] === u.Id ? u.Id : null) : u.Id;
    }
  }
  return idx;
}
// PURE. One source user → { id, by } (the rule that found it) or { id: '', by: '', several } — several: at least one
// rule found more than one target user and no later rule settled it.
function sftkOwnerAutoFind(idx, srcUser) {
  const k = sftkOwnerAutoKeys(srcUser);
  let several = false;
  for (const r of SFTK_OWNER_AUTO_RULES) {
    const key = k[r.id];
    if (!key || !idx || !idx[r.id] || !(key in idx[r.id])) continue;
    const id = idx[r.id][key];
    if (id) return { id, by: r.id };
    several = true;
  }
  return { id: '', by: '', several };
}
// PURE. "8 by email and name, 3 by email" from { ruleId: count }, in the order of the rules.
function sftkOwnerAutoByText(by) {
  return SFTK_OWNER_AUTO_RULES.filter(r => by && by[r.id]).map(r => `${by[r.id]} by ${r.label}`).join(', ');
}
// ── end of OWNER MATCHING ON ITS OWN

// sftkPii* — PII masking library (PII MASKING v1). These are BYTE-FOR-BYTE
// copies of the canonical implementations in sftk-pii.js (which studio loads
// as a classic script), inlined for the same reason as sftkOrgKey above
// (importScripts is a Trusted-Types sink under this worker's CSP). Masking
// MUST behave identically on every surface — determinism is what preserves
// cross-object joins and re-seed idempotence — so a parity unit test
// (test/pii-mask.test.mjs) fails the build if these copies and the canonical
// ones ever diverge.

// Lowercase-hex SHA-256 of salt + "|" + value. The deterministic core: same
// value + same salt → same digest, always, on every surface. WebCrypto only
// (globalThis.crypto.subtle) — available in the studio page, the service
// worker, and Node 18+ test scope without polyfill.
async function sftkPiiHashHex(value, salt) {
  const bytes = new TextEncoder().encode(String(salt) + '|' + String(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

// Whether a hashed value can be re-rendered as a plausible value for this
// field. Number types derive DIGITS (like phone) — a nulled Number trips
// required-field / positive-amount automations in the target (user
// 2026-08-17: "it can fail automations if its empty"). Any OTHER type
// under a hash rule must be nulled and COUNTED as nulled — a hex-derived
// string is never a valid date/picklist/reference, and silently skipping
// the field would write the raw value.
function sftkPiiMaskable(fieldDesc) {
  const t = fieldDesc ? fieldDesc.type : null;
  return t === 'string' || t === 'textarea' || t === 'email' || t === 'phone' || t === 'url'
    || t === 'int' || t === 'double' || t === 'currency' || t === 'percent';
}

// Deterministic type-aware masked string from a hash hex. Output ALWAYS fits
// fieldDesc.length when present — an oversized write is a rejected row, and
// a rejected row invites a raw retry. Emails and URLs land on masked.invalid
// (.invalid is RFC 2606-reserved, undeliverable) so sandbox automations can
// never reach a real mailbox or host; an email's local part shrinks to fit
// before its domain is ever cut.
function sftkPiiFormat(hex, fieldDesc) {
  const d = fieldDesc || {};
  const max = (typeof d.length === 'number' && d.length > 0) ? d.length : null;
  const n = BigInt('0x' + hex);
  const b36 = n.toString(36);
  let out;
  if (d.type === 'email') {
    const domain = '@masked.invalid';
    let local = b36.padStart(10, '0').slice(0, 10);
    if (max !== null && local.length + domain.length > max) {
      local = local.slice(0, Math.max(1, max - domain.length));
    }
    out = local + domain;
  } else if (d.type === 'phone') {
    out = (n % 10000000000n).toString().padStart(10, '0');
  } else if (d.type === 'int' || d.type === 'double' || d.type === 'currency' || d.type === 'percent') {
    // Digits that always fit the field's INTEGER portion and are never 0 —
    // integer output is valid at any scale, and a zero would trip
    // positive-amount validations as surely as a null trips required-field
    // ones. int describes carry `digits`; double/currency/percent carry
    // precision/scale.
    const intDigits = d.type === 'int'
      ? (Number(d.digits) || 9)
      : ((Number(d.precision) || 9) - (Number(d.scale) || 0));
    const span = Math.max(1, Math.min(15, intDigits));
    out = ((n % (10n ** BigInt(span) - 1n)) + 1n).toString();
  } else if (d.type === 'url') {
    out = 'https://masked.invalid/' + b36.padStart(8, '0').slice(0, 8);
  } else {
    out = b36.slice(0, max === null ? 255 : max);
  }
  if (max !== null && out.length > max) out = out.slice(0, max);
  return out;
}

// Apply one piiPolicy rule to one source value.
// → { value, action } with action ∈ "hashed" | "nulled" | "fixed" | "kept".
// kept: null/empty source passthrough — nothing to mask, nothing to count.
// Hash on a NON-maskable type nulls the value and reports "nulled" so the
// caller's disclosure counts stay honest. Unrecognized strategies also null:
// this function must never return the raw value of a covered field.
async function sftkPiiMaskValue(value, fieldDesc, salt, rule, ctx) {
  if (value === null || value === undefined || value === '') {
    return { value, action: 'kept' };
  }
  const strategy = rule ? rule.strategy : null;
  if (strategy === 'fixed') {
    return { value: rule.value === undefined ? null : rule.value, action: 'fixed' };
  }
  // Free text (v2): every span that looks like PII is replaced by a
  // fabricated value of its own kind; the rest of the text stays.
  if (strategy === 'pattern' && rule.pattern === 'scrub') {
    const sc = await sftkPiiScrubText(value, salt, fieldDesc);
    return { value: sc.text, action: sc.replaced ? 'hashed' : 'kept', replaced: sc.replaced };
  }
  // Format-preserving (v1) and fabricated (v2): the same salted hash, shaped
  // to the pattern so the target's validation rules and formulas accept it;
  // a record's persona (ctx) keeps its name parts and e-mail in agreement.
  // A shape the field can't hold comes back null and COUNTED, never truncated.
  if (strategy === 'pattern' && rule.pattern) {
    const c = ctx || {};
    const hex0 = await sftkPiiHashHex(value, salt);
    const make = (h, k) => sftkPiiPatternFormatV2(h, rule.pattern, fieldDesc, value, c.persona || null, c.domain || null, c.reg || null, k);
    // 2026-12-02 (owner: "thats the biggest issue with the pii thing. we repeat anything"): in a run, two
    // different source values no longer end on one blended value — see sftkPiiClaimValue
    const shaped = (c.reg && sftkPiiOwnValuePattern(rule.pattern)) ? sftkPiiClaimValue(c.reg, 'v:' + rule.pattern, hex0, make, value) : make(hex0, 0);
    return shaped == null ? { value: null, action: 'nulled' } : { value: shaped, action: 'hashed' };
  }
  if (strategy === 'hash' && sftkPiiMaskable(fieldDesc)) {
    // A field too short for its masked FORMAT would truncate the reserved
    // masked.invalid domain ('x@masked.inv' looks routable) — the
    // undeliverability guarantee outranks keeping a value: null instead.
    const lim = (fieldDesc && typeof fieldDesc.length === 'number' && fieldDesc.length > 0) ? fieldDesc.length : null;
    if (lim !== null && ((fieldDesc.type === 'email' && lim < 16) || (fieldDesc.type === 'url' && lim < 24))) {
      return { value: null, action: 'nulled' };
    }
    // A number whose integer portion holds no digits (e.g. percent(2,2),
    // max 0.99) can't take a non-zero integer derivation — null (counted)
    // beats a rejected row, and a rejected row invites a raw retry.
    if (fieldDesc && (fieldDesc.type === 'double' || fieldDesc.type === 'currency' || fieldDesc.type === 'percent')
        && ((Number(fieldDesc.precision) || 9) - (Number(fieldDesc.scale) || 0)) < 1) {
      return { value: null, action: 'nulled' };
    }
    const hex = await sftkPiiHashHex(value, salt);
    const reg = ctx && ctx.reg;   // a short field or a small number can give two values one code: the register sees it
    return { value: reg ? sftkPiiClaimValue(reg, 'h:' + String((fieldDesc && fieldDesc.type) || ''), hex, h => sftkPiiFormat(h, fieldDesc), value) : sftkPiiFormat(hex, fieldDesc), action: 'hashed' };
  }
  return { value: null, action: 'nulled' };
}

// Rank an object's fields as masking candidates — heuristics, not policy;
// the user confirms every row. Entries carry BARE field API names: policy
// keys are objectApi + "." + field, built by the caller (objectApi sits in
// the signature so call sites read symmetrically). complianceByField maps
// FieldApi → FieldDefinition.ComplianceGroup, a semicolon-joined picklist
// (e.g. "PII;GDPR"). sure:false marks fields flagged only because they
// COULD hold PII (uninspectable free text), not because they look like it.
function sftkPiiSuggest(objectApi, fields, complianceByField, samplesByField) {
  const nameRx = /ssn|social.?sec|birth|dob|passport|driver|licen[cs]e|national.?id|tax.?id|salary|gender|ethnic|religion|medical|health|maiden|teudat|tz|id.?number/i;
  const compRx = /(^|;)\s*(PII|GDPR|HIPAA|CCPA|COPPA)\s*(;|$)/i;
  // Address components are personal data on person-shaped objects; on
  // Account a Billing address is usually business data, so it is offered
  // without the "sure" flag rather than not offered at all.
  const addrRx = /(street|city|postal|zipcode|zip$|address)/i;
  // PERSON-SHAPED means the object is about people. Everything else — a
  // custom object, an Account, a junction — is not, and its record Name is
  // a label like "LC-0400", not someone's name (user 2026-08-21: "why do
  // you suggest the name field, its not a pii").
  const personObj = /^(contact|lead|user)$/i.test(String(objectApi || ''))
    || /(person|people|employee|patient|customer|candidate|member|student|donor|applicant|passenger|client|guest|staff)/i.test(String(objectApi || ''));
  const out = [];
  for (const f of (fields || [])) {
    if (!f || !f.name) continue;
    const reasons = [];
    let sure = false;
    // VALUES over names — the strongest signal there is. A field called
    // Custom_Field_12__c holding ת״ז numbers is PII that no heuristic on
    // its name could ever catch, and the detected pattern doubles as the
    // masking strategy the UI should propose.
    const det = samplesByField ? sftkPiiDetectPattern(samplesByField[f.name]) : null;
    if (det) {
      reasons.push(`values look like ${det.pattern} (${Math.round(det.rate * 100)}% of ${det.sampled} sampled)`);
      sure = true;
    }
    if (addrRx.test(f.name) && f.type !== 'reference') {
      reasons.push('address component');
      // a street names a person's door; a city, a state or a postal code names an area — offered, not pre-ticked
      if (/street/i.test(f.name) && (personObj || /mailing|home|personal|other/i.test(f.name))) sure = true;
    }
    if (f.type === 'email' || f.type === 'phone') { reasons.push(f.type + ' field'); sure = true; }
    // A record's Name is only a person's name on a person-shaped object.
    // Elsewhere it is an identifier or a label, and flagging it buries the
    // real findings in noise. Values can still catch it below.
    let namePattern = null;
    if (f.nameField && personObj) {
      reasons.push('record name on a person-shaped object'); sure = true;
      namePattern = 'person-name';
    }
    // Person-name PARTS: the compound Name carries nameField but is not
    // createable — FirstName/LastName are what the payload actually sends,
    // so they must be suggestable in their own right (adversarial review).
    if (/^((first|last|middle|maiden|nick)_?name|salutation|suffix)(__c)?$/i.test(f.name)) {
      reasons.push('person name part');
      if (!/^(salutation|suffix)(__c)?$/i.test(f.name)) sure = true;   // "Mr." names nobody
      // Masking a first name to a LAST name reads as broken — match the part.
      if (/^last_?name|surname/i.test(f.name)) namePattern = 'last-name';
      else if (/^(first|middle|maiden|nick)_?name/i.test(f.name)) namePattern = 'first-name';
    }
    if (nameRx.test(f.name) || nameRx.test(f.label || '')) {
      reasons.push('name/label suggests personal data'); sure = true;
    }
    const comp = complianceByField ? complianceByField[f.name] : null;
    if (comp && compRx.test(String(comp))) {
      reasons.push('ComplianceGroup: ' + String(comp)); sure = true;
    }
    // 2026-12-01: every long text field (over 255 characters), not only those of 1,000 and more — a name or an
    // address written in prose is found by no detector, so each one is offered and marked for the strict choice
    const freeText = f.type === 'textarea' && typeof f.length === 'number' && f.length > 255;
    if (freeText) {
      reasons.push('free text — cannot be inspected, consider blending or null');
    }
    if (!reasons.length) continue;
    // v2 — the treatment proposed for the row: a fabrication pattern read from
    // the VALUES first (it always beats a guess from the field's role), then
    // from the role; a hash when nothing fits. The user changes it per row.
    const fromValues = det ? sftkPiiTreatmentForDetected(det.pattern) : null;
    const fromRole = namePattern ? namePattern
      : f.type === 'email' ? 'email-person'
      : f.type === 'phone' ? 'phone-keep'
      : /street/i.test(f.name) ? 'street'
      // 2026-11-27: a city and a postal code had no pattern of their own, so a ticked one was written as a
      // 30-character code (owner: "why billing address pii suggestions looks wierd to me?")
      : (f.type === 'string' && (/(^|_)city(__c)?$/i.test(f.name) || /[a-z]City(__c)?$/.test(f.name))) ? 'city'   // a word of its own: BillingCity, City__c, Home_City__c — not Velocity__c
      : (f.type === 'string' && /(postal_?code|zip_?code|zip)(__c)?$/i.test(f.name)) ? 'postal'
      : ((f.type === 'date' || f.type === 'datetime') && /birth|dob/i.test(f.name + ' ' + (f.label || ''))) ? 'date-shift'
      : freeText ? 'scrub'
      : null;
    let pattern = fromValues || fromRole;
    // 2026-12-11 (owner 2026-12-02: "do we recommend this by default?") — a field that must be unique, or an
    // external ID, is not offered a treatment that repeats by design (two cities become one city, and the target
    // refuses the second record): digits of the same length where every value read is digits, else a pseudonym —
    // both give every different value a value of its own. The reason says so. Duplicate rules are not read here.
    let swapped = null;
    const repeats = ((f.unique || f.externalId) && pattern && typeof sftkPiiRepeatWords === 'function') ? sftkPiiRepeatWords(pattern) : '';
    if (repeats) {
      const read = ((samplesByField && samplesByField[f.name]) || []).map(v => String(v == null ? '' : v).trim()).filter(Boolean);
      const to = (f.type === 'string' && read.length && read.every(v => /^\d+$/.test(v))) ? 'digits' : (sftkPiiMaskable(f) ? 'hash' : null);
      if (to) {
        reasons.push(`${f.unique ? 'must be unique' : 'external ID'} — ${repeats}, so ${to === 'digits' ? 'digits of the same length are' : 'a pseudonym is'} suggested instead`);
        swapped = pattern;
        pattern = to === 'digits' ? 'digits' : null;
      }
    }
    out.push({ field: f.name, reason: reasons.join('; '), sure,
      ...(freeText ? { freeText: true } : {}),
      ...(swapped ? { swapped } : {}),
      ...(pattern ? { pattern } : {}),
      treatment: pattern ? { strategy: 'pattern', pattern } : { strategy: 'hash' } });
  }
  return out;
}

// The fabrication a detected value shape calls for.
function sftkPiiTreatmentForDetected(detected) {
  if (!detected) return null;
  if (detected === 'il-mobile' || detected === 'il-phone' || detected === 'us-phone' || detected === 'uk-mobile' || detected === 'intl-phone') return 'phone-keep';
  if (detected === 'email') return 'email-person';
  if (detected === 'text-pii') return 'scrub';
  return detected;   // il-id, credit-card, iban, us-ssn: the shape itself
}

// 2026-12-11 — PURE. The treatments whose values REPEAT by design (the other side of sftkPiiOwnValuePattern, but
// for the phone that keeps its shape: a run gives its numbers a value of their own where the range allows, and the
// US and UK ranges it writes to hold 100 and 1,000 numbers — 300 numbers of one US area code end on 100):
// what repeats, in words that fit after "because" / a dash, or '' for a treatment that does not. The e-mail made
// from the blended name is one of them: it follows the record's name parts, so two records of one name share it. A unique field
// written with one of these gets the same value on two records, and the target refuses the second.
function sftkPiiRepeatWords(treatment) {
  const words = {
    'city': 'different cities can become the same city (the list holds 30 names, 10 in Hebrew)',
    'postal': 'different postal codes can become the same code',
    'postal-area': 'the area part is kept, so different postal codes can become the same code',
    'date-shift': 'different dates can land on the same day',
    'picklist-pick': 'the list holds only a few values, so different values become the same one',
    'first-name': 'different people can get the same first name',
    'last-name': 'different people can get the same last name',
    // the address is made from the record's blended name and its Account's domain, not from the address it replaces
    'email-person': 'two people with the same name on the same Account get the same address',
    'phone-keep': 'a US number is written on 555-01xx (100 numbers for each area code) and a UK mobile on 07700 900xxx (1,000 numbers), so different numbers can become the same number',
  };
  return Object.prototype.hasOwnProperty.call(words, treatment) ? words[treatment] : '';
}

function sftkPiiPatternList() {
  return [
    { id: 'il-id', label: 'Israeli ID (ת״ז)', sample: '039128053',
      caveat: 'Check digit recomputed, so target validation rules accept it. Israel reserves no test range — a generated number can coincide with a real ID.' },
    { id: 'il-mobile', label: 'Israeli mobile', sample: '052-8461930',
      caveat: 'Valid 05X shape. Israel reserves no test range, so a generated number can belong to a real line — use Null where the target sends SMS.' },
    { id: 'il-phone', label: 'Israeli landline', sample: '03-7241905',
      caveat: 'Valid area-code shape. Israel reserves no test range.' },
    { id: 'email', label: 'Email', sample: 'k3f9x2q1a7@masked.invalid',
      caveat: '.invalid is RFC-2606 reserved — undeliverable by design, so a target automation can never reach a real mailbox.' },
    { id: 'us-ssn', label: 'US SSN', sample: '912-45-8830',
      caveat: 'Uses the 900-999 area the SSA never issues — shape-valid, and never a real SSN.' },
    { id: 'credit-card', label: 'Credit card', sample: '4539578763621486',
      caveat: 'Luhn-valid so payment validation passes; derived from the hash, never a live card.' },
    { id: 'person-name', label: 'Person name', sample: 'Yael Cohen',
      caveat: 'A different REAL-looking name, so a seeded sandbox stays readable. In a run every different person gets a name of their own, and the same person always gets the same one.' },
    { id: 'first-name', label: 'First name only', sample: 'Yael',
      caveat: 'For FirstName fields. Same list as Person name.' },
    { id: 'last-name', label: 'Last name only', sample: 'Cohen',
      caveat: 'For LastName fields. Same list as Person name.' },
    { id: 'company', label: 'Company name', sample: 'Northwind Ltd',
      caveat: 'For Account-style names. Invented companies — any resemblance to a real one is coincidence.' },
    { id: 'digits', label: 'Digits (keep length)', sample: '4820193',
      caveat: 'Same digit count as the source value — for identifiers with no published scheme.' },
  ];
}

function sftkPiiNameLists() {
  // built once: the lists are long (2026-12-02, owner: "every name should give a new unique name") — 460 first
  // names by 916 last names, so a run of 100,000 different people finds a full name for each
  if (sftkPiiNameLists.memo) return sftkPiiNameLists.memo;
  const f = (
    'Dana Yael Noa Tamar Maya Shira Sarah Rivka Esther Anna Maria Emma Olivia Ava Sophia Mia Laura Julia Nina Elena Layla Fatima Priya Sofia Ines Clara ' +
    'Hannah Leah Rachel Miriam Naomi Ruth Abigail Michal Hadas Liat Keren Orly Sigal Anat Efrat Galit Hila Inbal Merav Osnat Revital Shani Talia Vered ' +
    'Yifat Alice Amelia Charlotte Isabella Evelyn Harper Ella Grace Chloe Lily Zoe Nora Hazel Violet Aurora Stella Lucy Ruby Ivy Eva Iris Jane Kate Emily ' +
    'Megan Nicole Rebecca Sandra Teresa Ursula Vanessa Wendy Yvonne Carmen Lucia Paula Marta Irene Silvia Beatriz Camila Valentina Gabriela Daniela Natalia ' +
    'Adriana Bianca Chiara Giulia Francesca Elisa Greta Ingrid Astrid Freya Sigrid Helga Katja Anja Petra Monika Agnes Dorota Ewa Irina Olga Tatiana ' +
    'Svetlana Aisha Amira Leila Nadia Salma Yasmin Zainab Mariam Anjali Deepa Kavita Meera Neha Pooja Mei Yuki Sakura Hana Aiko Keiko Linh Thuy Amara ' +
    'Chioma Zuri Nia Helen Diana Fiona Gemma Heidi Joanna Karen Linda Martha Nancy Pamela Rosa Susan Tina Vera Willa Ximena Zelda Adele Bella Cora Delia ' +
    'Edith Flora Gloria Hilda Isla June Kira Lena Mona Nelly Opal Pia Rita Selma Thea Uma Viola Wanda Yara Zara Ayelet Batya Carmit Dalia Einat Gila Ilana ' +
    'Limor Moran Nurit Ofra Pnina Ronit Sarit Tzipi').split(' ');
  const u = (
    'Adi Lior Omer Roni Amit Gal Yuval Eden Tal Chen Alex Sam Jordan Morgan Casey Riley Avery Quinn Rowan Jamie Robin Noam Shai Ariel Shachar Stav Ofir ' +
    'Yarden Neta Aviv Agam Sky Reese Blake Drew Emery Finley Harley Jesse Kai Lee Micah Parker Remy Sage Toby Val Shay Maayan Peleg Sahar Tom Daniel').split(' ');
  const m = (
    'Nadav Itai Eitan Guy Ido Alon Ron Erez Oren Avi Yossi Moshe David John Liam Noah James Michael Thomas Peter Marco Ahmed Omar Raj Diego Lucas Hugo Adam ' +
    'Aaron Benjamin Caleb Dylan Ethan Felix Gabriel Henry Isaac Jacob Kevin Leo Mason Nathan Oliver Patrick Quentin Ryan Samuel Tobias Victor William ' +
    'Xavier Yonatan Zachary Asaf Dror Elad Gilad Haim Ilan Kobi Matan Nir Ofer Raz Shlomo Tomer Uri Yair Ziv Andrew Brian Charles Edward Frank George ' +
    'Harold Ian Jack Keith Louis Neil Oscar Paul Richard Simon Trevor Vincent Walter Carlos Javier Miguel Pablo Rafael Sergio Mateo Andres Luis Antonio ' +
    'Giovanni Luca Matteo Paolo Stefano Hans Klaus Stefan Jonas Lars Erik Magnus Sven Anders Nils Piotr Tomasz Marek Pavel Dmitri Sergei Viktor Karim Tariq ' +
    'Yusuf Khalid Samir Arjun Vikram Rohan Sanjay Anil Wei Hiroshi Kenji Takumi Minh Kwame Tunde Emeka Jabari Albert Bruno Cedric Dennis Elliot Fabian ' +
    'Gordon Howard Ivan Joel Kurt Leon Max Niko Otto Philip Ralph Scott Tim Ulrich Vlad Wade Yann Zane Amos Boaz Doron Ehud Gideon Hillel Idan Lavi Meir ' +
    'Nimrod Oded Rami Shimon Tzvi Uzi Yoav Zeev Abel Basil Colin Derek Enzo Floyd Glenn Hank Igor Jorge Kyle Lionel Marvin Nolan Owen Pierre Reid Seth Theo ' +
    'Umar Vance Wyatt Yuri Arthur Bernard').split(' ');
  const last = (
    'Levi Cohen Mizrahi Peretz Biton Avraham Friedman Katz Shapira Barak Golan Sharon Adler Gross Weiss Klein Smith Johnson Brown Garcia Martinez Lopez ' +
    'Wilson Taylor Anderson Moore Jackson Martin Nguyen Kim Wang Singh Patel Rossi Ferrari Mueller Schmidt Dubois Silva Santos Novak Horvath Kowalski ' +
    'Ivanov Haddad Khoury Ali Hassan Yamamoto Tanaka Olsen Berg Fischer Meyer Roux Costa Reyes Torres Murphy Kelly Walsh Doyle Dahan Ohayon Azulay Gabay ' +
    'Malka Sabag Amar Elbaz Yosef Nahum Shalom Rosen Ben Stein Stern Roth Blum Kaplan Segal Landau Horowitz Goldberg Silber Rubin Epstein Halevi Ashkenazi ' +
    'Sasson Tzur Navon Regev Shaked Carmi Dagan Eshel Gilboa Hadar Inbar Kedem Lavie Manor Nevo Oz Paz Raviv Sela Tamir Vardi Yaron Zamir Almog Bashan ' +
    'Dotan Erel Gefen Harel Jones Williams Davis Miller Thomas White Harris Clark Lewis Robinson Walker Young Allen King Wright Scott Hill Green Adams ' +
    'Nelson Baker Hall Rivera Campbell Mitchell Carter Roberts Gomez Phillips Evans Turner Diaz Parker Cruz Edwards Collins Stewart Morris Morales Rogers ' +
    'Reed Cook Morgan Bell Bailey Cooper Richardson Cox Howard Ward Peterson Gray Ramirez James Watson Brooks Sanders Price Bennett Wood Barnes Ross ' +
    'Henderson Coleman Jenkins Perry Powell Long Patterson Hughes Flores Washington Butler Simmons Foster Gonzales Bryant Alexander Russell Griffin Hayes ' +
    'Myers Ford Hamilton Graham Sullivan Wallace Woods Cole West Owens Reynolds Fisher Ellis Harrison Gibson Mcdonald Marshall Ortiz Gomes Murray Freeman ' +
    'Wells Webb Simpson Stevens Tucker Porter Hunter Hicks Crawford Henry Boyd Mason Moreno Kennedy Warren Dixon Ramos Burns Gordon Shaw Holmes Rice ' +
    'Robertson Hunt Black Daniels Palmer Mills Nichols Grant Knight Ferguson Rose Stone Hawkins Dunn Perkins Hudson Spencer Gardner Stephens Payne Pierce ' +
    'Berry Matthews Arnold Wagner Willis Ray Watkins Olson Carroll Duncan Snyder Hart Cunningham Bradley Lane Andrews Ruiz Harper Fox Riley Armstrong ' +
    'Carpenter Weaver Greene Lawrence Elliott Chavez Sims Austin Peters Kelley Franklin Lawson Fields Gutierrez Ryan Schneider Castillo Wheeler Chapman ' +
    'Oliver Montgomery Richards Williamson Johnston Banks Meier Bishop Mccoy Howell Alvarez Morrison Hansen Fernandez Garza Harvey Little Burton Stanley ' +
    'George Jacobs Reid Fuller Lynch Dean Gilbert Garrett Romero Welch Larson Frazier Burke Hanson Day Mendoza Moreau Laurent Simon Michel Lefebvre Leroy ' +
    'Girard Bonnet Dupont Lambert Fontaine Rousseau Vincent Fournier Morel Andre Mercier Blanc Guerin Boyer Garnier Chevalier Francois Legrand Gauthier ' +
    'Perrin Robin Clement Morin Nicolas Henri Roussel Mathieu Gautier Masson Marchand Duval Denis Bauer Koch Richter Wolf Schroeder Neumann Schwarz ' +
    'Zimmermann Braun Krueger Hofmann Hartmann Lange Schmitt Werner Krause Lehmann Kaiser Fuchs Lang Vogel Keller Frank Berger Winkler Lorenz Baumann ' +
    'Albrecht Ludwig Winter Kraus Vogt Sommer Haas Graf Heinrich Seidel Brandt Schulte Dietrich Kuhn Engel Pohl Russo Esposito Bianchi Romano Colombo Ricci ' +
    'Marino Greco Bruno Gallo Conti Mancini Giordano Rizzo Lombardi Moretti Barbieri Fontana Caruso Mariani Rinaldi Ferrara Galli Martini Leone Longo ' +
    'Gentile Martinelli Vitale Serra Coppola Villa Marchetti Parisi Bellini Fabbri Grasso Pellegrini Sala Monti Testa Neri Rodriguez Hernandez Perez ' +
    'Sanchez Jimenez Navarro Dominguez Vazquez Blanco Molina Castro Ortega Delgado Rubio Marin Iglesias Medina Garrido Cortes Lozano Guerrero Cano Prieto ' +
    'Mendez Calvo Gallego Vidal Leon Herrera Marquez Cabrera Campos Vega Fuentes Carrasco Nieto Aguilar Pascual Santana Herrero Montero Oliveira Souza Lima ' +
    'Pereira Carvalho Ribeiro Almeida Lopes Soares Vieira Barbosa Rocha Dias Nunes Marques Machado Mendes Freitas Cardoso Teixeira Cavalcanti Johansson ' +
    'Karlsson Nilsson Eriksson Larsson Persson Svensson Gustafsson Pettersson Jonsson Hansson Bengtsson Lindberg Lindqvist Axelsson Bergstrom Lundgren ' +
    'Jensen Nielsen Pedersen Christensen Rasmussen Sorensen Madsen Kristensen Poulsen Thomsen Knudsen Mortensen Holm Dahl Lund Moen Haugen Hagen Solberg ' +
    'Strand Nowak Wisniewski Wojcik Kowalczyk Kaminski Lewandowski Zielinski Szymanski Wozniak Dabrowski Kozlowski Jankowski Mazur Kwiatkowski Krawczyk ' +
    'Piotrowski Petrov Sidorov Smirnov Kuznetsov Popov Sokolov Lebedev Kozlov Novikov Morozov Volkov Solovyov Vasiliev Zaitsev Pavlov Semenov Golubev ' +
    'Vinogradov Bogdanov Novotny Svoboda Dvorak Cerny Prochazka Kucera Vesely Horak Nemec Pokorny Marek Kral Ruzicka Benes Fiala Sedlacek Dolezal Zeman ' +
    'Kolar Kovacs Toth Szabo Nagy Varga Molnar Farkas Balogh Papp Takacs Juhasz Lakatos Popescu Ionescu Stan Dumitru Stoica Gheorghe Rusu Munteanu Matei ' +
    'Constantin Dimitrov Yilmaz Kaya Demir Celik Sahin Yildiz Ozturk Aydin Arslan Dogan Kilic Aslan Cetin Kara Koc Kurt Ozkan Polat Mansour Nasser Saleh ' +
    'Farouk Aziz Rahman Hussein Ibrahim Khalil Qasim Darwish Sabbagh Najjar Bakr Zaheer Malik Sheikh Chaudhry Iqbal Hussain Raza Javed Mirza Siddiqui ' +
    'Ansari Qureshi Sharma Verma Gupta Mehta Joshi Desai Kapoor Malhotra Chopra Reddy Nair Menon Iyer Pillai Rao Kulkarni Bose Banerjee Mukherjee ' +
    'Chatterjee Ghosh Das Sen Dutta Saxena Agarwal Bhatt Trivedi Pandey Mishra Tiwari Yadav Thakur Chauhan Rathore Li Zhang Liu Yang Huang Zhao Wu Zhou Xu ' +
    'Sun Ma Zhu Hu Guo He Lin Gao Luo Zheng Liang Xie Tang Han Cao Deng Feng Zeng Peng Xiao Cai Pan Tian Dong Yuan Jiang Yu Ye Du Su Wei Cheng Lu Ding Ren ' +
    'Sato Suzuki Takahashi Watanabe Ito Nakamura Kobayashi Kato Yoshida Yamada Sasaki Yamaguchi Matsumoto Inoue Kimura Hayashi Shimizu Saito Mori Ikeda ' +
    'Hashimoto Ishikawa Ogawa Goto Okada Park Choi Jung Kang Cho Yoon Jang Lim Shin Seo Kwon Hwang Ahn Song Hong Tran Le Pham Hoang Phan Vu Dang Bui Do Ngo ' +
    'Duong Ly Mensah Owusu Boateng Asante Okafor Adeyemi Balogun Okonkwo Eze Obi Nwosu Abubakar Bello Mwangi Kamau Otieno Njoroge Mutua Dlamini Nkosi ' +
    'Ndlovu Khumalo Mokoena Botha Pretorius Visser Jansen Bakker Smit Mulder Bos Vos Peeters Hendriks Dekker Brouwer Maes Willems Claes Goossens Wouters ' +
    'Papadopoulos Georgiou Nikolaidis Dimitriou Vasiliou Ioannou Karagiannis Makris Antoniou Pappas Economou Kovacevic Horvat Babic Maric Juric Novakovic ' +
    'Petrovic Jovanovic Nikolic Markovic Fraser Mackenzie Cameron Mclean Sinclair Douglas Byrne Gallagher Doherty Quinn Brennan Nolan Flynn Connolly Daly ' +
    'Wilkins Ashby Thorne Whitaker Hale Marsh Frost Sharp Drake Finch Holt Kemp Lowe Nash Pratt Rowe Tate Vance Webster York Abbott Barton Chandler Dalton ' +
    'Easton Fleming Granger').split(' ');
  const company = (
    'Northwind,Meridian,Zenith,Harbor,Summit,Vector,Lighthouse,Ironwood,Redwood,Silverline,Blue Harbor,Copperfield,Granite,Bright Field,Clearwater,' +
    'Stonebridge,Fairview,Highpoint,Riverbend,Northgate,Westmount,Cedar Park,Golden Vale,Silver Creek,Emerald Bay,Crown Point,Falcon,Aurora,Horizon,' +
    'Pinnacle,Keystone,Anchor,Alder,Amber,Apex,Arbor,Arcadia,Ashgrove,Aspen,Atlas,Avalon,Azure,Banner,Bayside,Beacon,Birchwood,Blackstone,Bluebird,Borealis,' +
    'Boulder,Bramble,Brightwater,Brookfield,Cairn,Canyon,Cardinal,Cascade,Castlegate,Cobalt,Compass,Coral,Corner Oak,Crescent,Crestview,Cypress,Dawnlight,' +
    'Deepwell,Delta,Driftwood,Dunmore,Eastgate,Echo,Elmhurst,Ember,Evergreen,Fernhill,Firelight,Flint,Foxglove,Frontier,Garnet,Glacier,Glenmore,Goldcrest,' +
    'Greenfield,Halcyon,Harvest,Hawthorn,Heartland,Heron,Hilltop,Hollybrook,Indigo,Islander,Ivory,Jasper,Juniper,Kestrel,Kingfisher,Lakeshore,Larkspur,' +
    'Laurel,Linden,Longview,Lowland,Magnolia,Mainstay,Maplewood,Mariner,Marlow,Meadowlark,Midland,Millbrook,Mistral,Moonstone,Mossgate,Nightingale,Nimbus,' +
    'Northstar,Oakhaven,Oasis,Obsidian,Old Mill,Onyx,Orchard,Osprey,Outpost,Palisade,Paragon,Parkside,Pathway,Pebble,Pinecrest,Polaris,Prairie,Quarry,' +
    'Quartz,Quill,Rainier,Raven,Reedwater,Ridgeline,Rosewood,Saffron,Sandstone,Sapphire,Seabrook,Sequoia,Shoreline,Skylark,Southgate,Sparrow,Springwell,' +
    'Starling,Sterling,Sunfield,Sycamore,Tamarack,Thistle,Thornbury,Tidewater,Timber,Topaz,Trailhead,Tundra,Upland,Valley Forge,Vantage,Verdant,Vista,' +
    'Wayfarer,Westbrook,Whitewater,Wildwood,Willowbend,Windmill,Woodland,Yarrow,Zephyr').split(',');
  return (sftkPiiNameLists.memo = {
    first: [...f, ...u, ...m],
    // m / f / u (either) for each first name, in the list's own order: a title blended beside the name agrees with it
    firstG: 'f'.repeat(f.length) + 'u'.repeat(u.length) + 'm'.repeat(m.length),
    last, company,
    suffix: ['Ltd', 'Inc', 'LLC', 'Group', 'Holdings', 'Systems', 'Solutions', 'Industries'],
  });
}

function sftkPiiIlIdValid(value) {
  const s = String(value == null ? '' : value).trim();
  if (!/^\d{9}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(s[i]) * ((i % 2) + 1);
    if (d > 9) d -= 9;
    sum += d;
  }
  return sum % 10 === 0;
}

function sftkPiiLuhn(value) {
  const s = String(value == null ? '' : value).replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(s)) return false;
  let sum = 0, dbl = false;
  for (let i = s.length - 1; i >= 0; i--) {
    let d = Number(s[i]);
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
}

function sftkPiiDetectPattern(values) {
  const vals = (values || []).map(v => String(v == null ? '' : v).trim()).filter(Boolean);
  if (vals.length < 3) return null;   // too few to call a shape a pattern
  const tests = [
    ['il-id', v => sftkPiiIlIdValid(v)],
    ['credit-card', v => sftkPiiLuhn(v)],
    ['iban', v => sftkPiiIbanValid(v)],
    ['us-ssn', v => /^\d{3}-\d{2}-\d{4}$/.test(v)],
    ['il-mobile', v => /^(\+972[- ]?|0)5\d[- ]?\d{3}[- ]?\d{4}$/.test(v)],
    ['il-phone', v => /^(\+972[- ]?|0)[2-4689][- ]?\d{3}[- ]?\d{4}$/.test(v)],
    ['us-phone', v => /^\(?[2-9]\d{2}\)?[-. ]?\d{3}[-. ]?\d{4}$/.test(v)],
    ['uk-mobile', v => /^(\+44[- ]?|0)7\d{3}[- ]?\d{6}$/.test(v)],
    ['intl-phone', v => /^\+\d[\d\s().-]{6,18}\d$/.test(v)],
    ['email', v => /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(v)],
  ];
  let best = null;
  for (const pair of tests) {
    let hits = 0;
    for (const v of vals) { try { if (pair[1](v)) hits++; } catch (_) { /* a bad value is a miss */ } }
    const rate = hits / vals.length;
    if (rate >= 0.8 && (!best || rate > best.rate)) {
      best = { pattern: pair[0], rate, hits, sampled: vals.length };
    }
  }
  if (best) return best;
  // v2 — free text that CONTAINS PII (an e-mail in a note, a phone in a
  // description): a fifth of the values holding a span is a pattern of its own
  // prose AROUND the span is what makes it free text — a bare identifier is
  // not (a mixed bag of bare values is no pattern at all)
  let withSpan = 0;
  for (const v of vals) { try { if (sftkPiiFindSpans(v).some(sp => sp.text.length < v.length)) withSpan++; } catch (_) { /* a bad value is a miss */ } }
  const rate = withSpan / vals.length;
  return rate >= 0.2 ? { pattern: 'text-pii', rate, hits: withSpan, sampled: vals.length } : null;
}

function sftkPiiPatternFormat(hex, patternId, fieldDesc, srcValue) {
  const n = BigInt('0x' + String(hex || '0'));
  const digits = (count, shift) =>
    String((n / (10n ** BigInt(shift))) % (10n ** BigInt(count))).padStart(count, '0');
  const choose = (arr, shift) => arr[Number((n / (10n ** BigInt(shift))) % BigInt(arr.length))];
  let out = null;
  if (patternId === 'il-id') {
    const base = digits(8, 0);
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      let d = Number(base[i]) * ((i % 2) + 1);
      if (d > 9) d -= 9;
      sum += d;
    }
    out = base + String((10 - (sum % 10)) % 10);
  } else if (patternId === 'il-mobile') {
    out = choose(['050', '052', '053', '054', '055', '058'], 12) + '-' + digits(7, 0);
  } else if (patternId === 'il-phone') {
    out = choose(['02', '03', '04', '08', '09'], 12) + '-' + digits(7, 0);
  } else if (patternId === 'us-ssn') {
    out = String(900 + Number((n / 100000000000000n) % 100n)) + '-' + digits(2, 8) + '-' + digits(4, 0);
  } else if (patternId === 'credit-card') {
    const body = '4' + digits(14, 0);
    let sum = 0, dbl = true;   // the check digit sits to the right of body
    for (let i = body.length - 1; i >= 0; i--) {
      let d = Number(body[i]);
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d; dbl = !dbl;
    }
    out = body + String((10 - (sum % 10)) % 10);
  } else if (patternId === 'email') {
    out = n.toString(36).padStart(10, '0').slice(0, 10) + '@masked.invalid';
  } else if (patternId === 'person-name' || patternId === 'first-name'
             || patternId === 'last-name' || patternId === 'company') {
    const L = sftkPiiNameLists();
    const first = choose(L.first, 0), last = choose(L.last, 8);
    out = patternId === 'first-name' ? first
      : patternId === 'last-name' ? last
      : patternId === 'company' ? `${choose(L.company, 0)} ${choose(L.suffix, 8)}`
      : `${first} ${last}`;
  } else if (patternId === 'digits') {
    const srcDigits = String(srcValue == null ? '' : srcValue).replace(/\D/g, '').length;
    out = digits(Math.max(1, Math.min(18, srcDigits || 6)), 0);
  }
  if (out == null) return null;
  const max = (fieldDesc && typeof fieldDesc.length === 'number' && fieldDesc.length > 0) ? fieldDesc.length : null;
  if (max !== null && out.length > max) return null;   // never truncate a shape
  return out;
}

// ═════════════════════════════════════════════════════════════════════════
// PII v2 — FABRICATION (1.1, 2026-11-04)
// ═════════════════════════════════════════════════════════════════════════
// v1 pseudonymized: a hash shaped to the field's type. A seeded sandbox full
// of "k3f9x2q1a7@masked.invalid" is safe and useless (user 2026-10-31: "not
// good enough"). v2 fabricates: values that look real, pass the target's
// validation and formulas, and stay coherent inside a record — a Contact's
// e-mail is made from its fabricated name, the Contacts of one Account share
// a fabricated domain. The contract of v1 holds: every value derives from
// SHA-256(salt | value), so the same source value always lands the same way
// (joins, match keys and re-seeds survive) and nothing is ever the original.
// HONESTY stays: "fabricated" / "pseudonymized", never a stronger claim; a fake
// that is shape-valid can coincide with someone's real identifier where the
// scheme reserves no test range — each pattern's caveat says so.

// Hebrew source → Hebrew names; everything else → the Latin lists.
function sftkPiiHasHebrew(v) { return /[א-ת]/.test(String(v == null ? '' : v)); }
function sftkPiiNameListsHe() {
  if (sftkPiiNameListsHe.memo) return sftkPiiNameListsHe.memo;
  const f = (
    'דנה,יעל,נועה,תמר,מאיה,שירה,שרה,רבקה,אסתר,מיכל,הדר,שני,חנה,לאה,רחל,מרים,נעמי,רות,אביגיל,הדס,ליאת,קרן,אורלי,סיגל,ענת,אפרת,גלית,הילה,ענבל,מירב,אסנת,רויטל,' +
    'טליה,ורד,יפעת,איילת,בתיה,כרמית,דליה,עינת,גילה,אילנה,לימור,מורן,נורית,עפרה,פנינה,רונית,שרית,ציפי,אורית,דורית,זהבה,חגית,יונית,לילך,מיטל,נגה,סיוון,עדנה,' +
    'צילה,רינת,שולמית,תהילה,אלה,רומי,אביה,ליה,עלמה,גאיה').split(',');
  const u = (
    'עדי,ליאור,עומר,רוני,עמית,גל,יובל,עדן,טל,חן,נועם,שי,אריאל,שחר,סתיו,אופיר,ירדן,נטע,אביב,אגם,מעיין,פלג,סהר,תום,דניאל,שקד,ים,לי,עומרי,רז,שיר,אור,בר,דור,' +
    'זוהר,יהלי,לירז,מור,ניצן,עוז,קורל,רותם,שגיא,טוהר').split(',');
  const m = (
    'נדב,איתי,איתן,גיא,עידו,אלון,רון,ארז,אורן,אבי,יוסי,משה,דוד,ניר,אורי,אדם,אהרון,בנימין,כלב,גבריאל,יצחק,יעקב,נתן,שמואל,יונתן,זכריה,אסף,דרור,אלעד,גלעד,חיים,' +
    'אילן,קובי,מתן,עופר,שלמה,תומר,יאיר,זיו,עמוס,בועז,דורון,אהוד,גדעון,הלל,עידן,לביא,מאיר,נמרוד,עודד,רמי,שמעון,צבי,עוזי,יואב,זאב,אברהם,ברק,גיל,דן,הראל,' +
    'ולדימיר,חנן,טוביה,יגאל,כפיר,ליאם,מיכאל,נחום,סער,עמרי,פנחס,צחי,רועי,שאול,תמיר,אליהו,יהודה,ראובן,יוסף,מנחם,אפרים,אריה,דב,אלי').split(',');
  const last = (
    'לוי,כהן,מזרחי,פרץ,ביטון,אברהם,פרידמן,כץ,שפירא,ברק,גולן,שרון,אדלר,גרוס,וייס,קליין,חדד,אוחיון,דהן,אזולאי,גבאי,מלכה,סבג,עמר,אלבז,יוסף,נחום,שלום,רוזן,' +
    'שטיין,שטרן,רוט,בלום,קפלן,סגל,לנדאו,הורוביץ,גולדברג,זילבר,רובין,אפשטיין,הלוי,אשכנזי,ששון,צור,נבון,רגב,שקד,כרמי,דגן,אשל,גלבוע,הדר,ענבר,קדם,לביא,מנור,נבו,' +
    'עוז,פז,רביב,סלע,תמיר,ורדי,ירון,זמיר,אלמוג,בשן,דותן,אראל,גפן,הראל,אדרי,בוזגלו,וקנין,זכאי,חזן,טייב,יעקב,כנפו,לחיאני,מימון,נגר,סויסה,עטיה,פחימה,צרפתי,' +
    'קדוש,רביבו,שושן,תורג׳מן,אבוטבול,בן שושן,דיין,אלון,בכר,גרינברג,דוידוב,הרשקוביץ,וולך,זוהר,חיון,טל,יצחקי,כספי,לנג,מרקוביץ,נחמיאס,סויסא,עזרא,פולק,צדוק,' +
    'קורן,רחמים,שמש,תירוש,אבני,בן חיים,גורן,דרור,הופמן,וינר,זק,חסון,טננבאום,ידיד,כרמל,לרנר,מור,נוי,סופר,עמית,פישר,צוקרמן,קרמר,רייך,שגיא,תבור,אורן,בירן,גנור,' +
    'דקל,הרפז,ויזל,זיו,חביב,טוב,יונה,לוין,מגן,נאור,סיני,עופר,פלד,צמח,קינן,רימון,שדה,שביט,שלו,שמיר,שני,שפר,אילון,ארד,בן ארי,גבע,גל,גלעדי,גרוסמן,דביר,זהבי,' +
    'חרמון,יובל,יערי,כפיר,לפיד,מילר,נצר,סהר,עמיר,פרי,רון,רם,שחר,שילה,תדהר,אלקיים,בן עמי,חיימוביץ,יוספי,מושקוביץ,סלומון,עובדיה,פרלמן,קליינמן,רבינוביץ,שוורץ,' +
    'אליאס,בן נון,גדסי,זנדברג').split(',');
  return (sftkPiiNameListsHe.memo = { first: [...f, ...u, ...m], firstG: 'f'.repeat(f.length) + 'u'.repeat(u.length) + 'm'.repeat(m.length), last });
}
function sftkPiiStreetLists() {
  return {
    name: ['Oak', 'Maple', 'Cedar', 'Pine', 'Elm', 'Willow', 'Birch', 'Harbor', 'Lake', 'Hill', 'Park',
      'River', 'Meadow', 'Sunset', 'Garden', 'Orchard', 'Valley', 'Ridge', 'Forest', 'Spring', 'Mill',
      'Bridge', 'Chapel', 'Station', 'Market', 'King', 'Queen', 'Castle', 'Tower', 'Summit'],
    kind: ['St', 'Ave', 'Rd', 'Blvd', 'Ln', 'Dr', 'Way', 'Ct'],
    city: ['Fairview', 'Riverton', 'Lakewood', 'Oakdale', 'Ashford', 'Milton', 'Clayton', 'Georgetown', 'Springfield',
      'Greenville', 'Franklin', 'Salem', 'Madison', 'Clinton', 'Arlington', 'Kingston', 'Bristol', 'Dover', 'Newport',
      'Hudson', 'Marion', 'Auburn', 'Dayton', 'Lexington', 'Milford', 'Oxford', 'Burlington', 'Manchester', 'Ashland', 'Winchester'],
    cityHe: ['גבעת האלון', 'נווה הדקל', 'כפר הגפן', 'רמת הברוש', 'קריית התמר', 'נווה הזית', 'גבעת הכרמל', 'רמת הגליל', 'כפר הירדן', 'קריית השלום'],
    he: ['הרצל', 'ויצמן', 'בן גוריון', 'רוטשילד', 'אלנבי', 'דיזנגוף', 'ז׳בוטינסקי', 'הנשיא', 'השלום',
      'הגפן', 'הזית', 'התמר', 'הדקל', 'האלון', 'הברוש', 'יפו', 'הירדן', 'הכרמל', 'הגליל', 'הנגב'],
  };
}

// The persona of one record: the names its fabricated fields agree on.
// `hex` is the hash of the record's identity (its name parts when it has
// them, else the value being masked) — see sftkPiiPersonaSeed.
// 2026-12-02 (owner: "every name should give a new unique name. if its duplicated ofc it will be also dupe in
// the target") — A NAME OF ITS OWN FOR EVERY PERSON. Measured before: 64 x 64 names, so 100,000 different people
// shared 4,096 full names, up to 44 on one. Two parts answer it: the lists are long, and a run keeps a REGISTER
// of which name went to whom — a person whose name is already held by somebody else takes the next free one.
// The same person (the same salted hash) always finds the name they were given.
//
// The name a slot of the name space stands for. Slots 0 .. M-1 (M = first x last) are the plain names; above
// them the last name is doubled ("Levi-Cohen"), which opens M x (last - 1) more — a space no run exhausts.
function sftkPiiNameAt(t, hebrew) {
  const L = hebrew ? sftkPiiNameListsHe() : sftkPiiNameLists();
  const S = L.last.length, M = L.first.length * S;
  const base = t % M, j = Math.floor(t / M) % S;
  const fi = Math.floor(base / S), li = base % S;
  return { first: L.first[fi], last: j ? L.last[li] + '-' + L.last[(li + j) % S] : L.last[li], gender: String(L.firstG || '')[fi] || 'u' };
}

// PURE but for the register it fills. The slot of `hex` in one space of the register: its own pick (idx0) when
// nobody else holds it, else the next free one along a fixed stride. A slot is never given back, so whoever
// asks again walks the same way and finds their own. M = the plain slots, X = how many times the space can be
// widened (see sftkPiiNameAt), stepHint = a stride that changes every part of the name, bad(t) = a slot this
// person may not take (it reads as the name being replaced). When three quarters of the plain slots are held,
// newcomers go to the widened space: the walk through a nearly full table would be long.
function sftkPiiClaim(reg, space, hex, idx0, M, X, stepHint, bad) {
  const isBad = bad || (() => false);
  let sp = reg[space];
  if (!sp || sp.M !== M) {
    const gcd = (a, b) => { while (b) { const r = a % b; a = b; b = r; } return a; };
    let step = Math.max(1, stepHint || 1) % M || 1;
    while (gcd(step, M) !== 1) step++;
    sp = reg[space] = { M, step, n0: 0, own: new Map(), full: 0, moved: 0 };
  }
  const key = parseInt(String(hex || '0').slice(0, 13), 16);   // 52 bits: exact in a number, and two people do not share them
  const start = idx0 % M;
  let t = start;
  for (let k = 0; k < 200; k++, t = (t + sp.step) % M) {
    if (isBad(t)) continue;
    const o = sp.own.get(t);
    if (o === key) return t;
    if (o === undefined) {
      if (sp.n0 >= M * 0.75) break;
      sp.own.set(t, key); sp.n0++;
      if (t !== start) sp.moved++;
      return t;
    }
  }
  const O = M * (X - 1);
  if (O > 0) {
    let u = (start + M * (parseInt(String(hex || '0').slice(13, 21) || '0', 16) % (X - 1))) % O;
    for (let k = 0; k < 5000; k++, u = (u + sp.step) % O) {
      if (isBad(M + u)) continue;
      const o = sp.own.get(M + u);
      if (o === key) return M + u;
      if (o === undefined) { sp.own.set(M + u, key); sp.moved++; return M + u; }
    }
  }
  sp.full++;   // no free slot was found: this person shares a name — the caller says so
  return start;
}

// 2026-12-02 (owner, on the measured repeats — of 100,000 different values 112 Israeli IDs, 186 mobiles, 988
// seven-digit numbers shared a blended value with another: "thats the biggest issue with the pii thing. we repeat
// anything"). A VALUE OF ITS OWN FOR EVERY DIFFERENT SOURCE VALUE, for the treatments whose values name one person
// or one thing. Not for a city, a postal code, a date, a picklist value or a first name alone: those repeat in
// real data too, and their lists cannot give 100,000 different ones.
function sftkPiiOwnValuePattern(patternId) {
  return ['il-id', 'il-mobile', 'il-phone', 'email', 'us-ssn', 'credit-card', 'digits', 'phone-keep', 'card-last4', 'iban', 'street'].indexOf(patternId) >= 0;
}
// PURE. Another 64 hex characters for try number k of the same value (k = 0 is the hash itself). Not a secret
// of its own: it is the salted hash, stirred.
function sftkPiiRehash(hex, k) {
  if (!k) return String(hex || '0');
  const h = String(hex || '0').padStart(64, '0');
  let prev = Math.imul(k, 0x9E3779B1) | 0, out = '';
  for (let i = 0; i < 8; i++) {
    let w = (parseInt(h.slice(i * 8, i * 8 + 8), 16) ^ prev ^ Math.imul(i + 1, 0x85EBCA6B)) | 0;
    w ^= w >>> 16; w = Math.imul(w, 0x85EBCA6B); w ^= w >>> 13; w = Math.imul(w, 0xC2B2AE35); w ^= w >>> 16;
    prev = (w + Math.imul(k, 0x27D4EB2F)) | 0;
    out += (w >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}
// PURE but for the register it fills. The blended value of one source value in one space of the register:
// make(hash, 0) when no other source value holds it, else make(next hash, 1), and so on. A value is never given
// back, so the same source value walks the same way and finds its own. A try that reads as the source value is
// passed over. make → null on the first try means the shape does not fit the field: null, nothing is held.
function sftkPiiClaimValue(reg, space, hex, make, srcValue) {
  let sp = reg[space];
  if (!sp || !sp.vals) sp = reg[space] = { vals: true, own: new Map(), moved: 0, full: 0 };
  const key = parseInt(String(hex || '0').slice(0, 13), 16);
  const src = String(srcValue == null ? '' : srcValue);
  let last = null;
  for (let k = 0; k < 64; k++) {
    const out = make(sftkPiiRehash(hex, k), k);
    if (out == null) { if (k === 0) return null; continue; }
    const id = String(out);
    if (id === src) continue;
    last = out;
    const o = sp.own.get(id);
    if (o === key) return out;
    if (o === undefined) { sp.own.set(id, key); if (k) sp.moved++; return out; }
  }
  sp.full++;   // 64 tries and every one is held: the field cannot hold this many different values — the caller says so
  return last;
}

// The register as plain data (to keep between runs) and back. A space whose lists changed size since it was
// kept is dropped by sftkPiiClaim itself (sp.M !== M): its slots would read as other names.
function sftkPiiRegPack(reg) {
  const spaces = {}, vals = {};
  let people = null;
  for (const k of Object.keys(reg || {})) {
    const sp = reg[k]; if (!sp || !sp.own || !sp.own.size) continue;
    // the people held by their e-mail address (see "THE SAME PERSON ON TWO OBJECTS" in sftkPiiMaskRows)
    if (sp.ppl) { const flat = []; for (const [key, e] of sp.own) flat.push(key, e[0], e[1], e[2], e[3]); people = { objs: sp.objs || [], doms: sp.doms || [], own: flat }; continue; }
    const own = []; for (const [t, key] of sp.own) own.push(t, key);
    if (sp.vals) vals[k] = own; else spaces[k] = { M: sp.M, step: sp.step, n0: sp.n0, own };
  }
  return { v: 1, spaces, vals, ...(people ? { people } : {}) };
}
function sftkPiiRegUnpack(data, into) {
  const reg = into || {};
  const spaces = data && data.v === 1 && data.spaces && typeof data.spaces === 'object' ? data.spaces : {};
  for (const k of Object.keys(spaces)) {
    const s = spaces[k];
    if (!s || !(s.M > 0) || !(s.step > 0) || !Array.isArray(s.own) || s.own.length % 2) continue;
    const own = new Map();
    for (let i = 0; i < s.own.length; i += 2) own.set(Number(s.own[i]), Number(s.own[i + 1]));
    reg[k] = { M: s.M, step: s.step, n0: Number(s.n0) || 0, own, full: 0, moved: 0 };
  }
  const vals = data && data.v === 1 && data.vals && typeof data.vals === 'object' ? data.vals : {};
  for (const k of Object.keys(vals)) {
    const l = vals[k];
    if (!Array.isArray(l) || l.length % 2) continue;
    const own = new Map();
    for (let i = 0; i < l.length; i += 2) own.set(String(l[i]), Number(l[i + 1]));
    reg[k] = { vals: true, own, full: 0, moved: 0 };
  }
  const pp = data && data.v === 1 && data.people && typeof data.people === 'object' ? data.people : null;
  if (pp && Array.isArray(pp.own) && pp.own.length % 5 === 0 && Array.isArray(pp.objs) && Array.isArray(pp.doms)) {
    const own = new Map();
    for (let i = 0; i < pp.own.length; i += 5) own.set(Number(pp.own[i]), [Number(pp.own[i + 1]), Number(pp.own[i + 2]), Number(pp.own[i + 3]), Number(pp.own[i + 4])]);
    reg.people = { ppl: true, own, objs: pp.objs.map(String), doms: pp.doms.map(String), joined: 0 };
  }
  return reg;
}

// reg (optional) = the run's register: with it the persona holds a name nobody else in the register holds;
// without it (a preview) the persona is the plain pick. avoid = { first, last, full } of the source record:
// a slot that reads as one of them is passed over, so the new name is never the old one.
function sftkPiiPersona(hex, hebrew, reg, avoid) {
  const n = BigInt('0x' + String(hex || '0'));
  const pick = (arr, shift) => arr[Number((n / (10n ** BigInt(shift))) % BigInt(arr.length))];
  const L = sftkPiiNameLists();
  const U = hebrew ? sftkPiiNameListsHe() : L;
  const F = U.first.length, S = U.last.length;
  const idx0 = Number(n % BigInt(F)) * S + Number((n / (10n ** 8n)) % BigInt(S));
  const low = x => String(x == null ? '' : x).trim().toLowerCase();
  const a = avoid || null;
  const bad = a ? (t => { const c = sftkPiiNameAt(t, !!hebrew); return low(c.first) === low(a.first) || low(c.last) === low(a.last) || low(c.first + ' ' + c.last) === low(a.full); }) : null;
  const t = reg ? sftkPiiClaim(reg, hebrew ? 'he' : 'lat', hex, idx0, F * S, S, S + 1, bad) : idx0;
  const me = sftkPiiNameAt(t, !!hebrew);
  // the Latin pair always exists: e-mails are ASCII even for a Hebrew name — the same slot read in the Latin
  // lists, so two people with two Hebrew names never share an address
  const lat = hebrew ? sftkPiiNameAt(t, false) : me;
  const company = pick(L.company, 16);
  // slot = the place this persona holds in the name space (sftkPiiNameAt reads the same names from it)
  return { first: me.first, last: me.last, firstLatin: lat.first, lastLatin: lat.last, company, gender: me.gender,
    domain: company.toLowerCase().replace(/[^a-z0-9]+/g, '') + '.invalid', slot: t };
}

// What a record's persona hashes over: the name parts when the record has
// them (so FirstName, LastName and Email agree), else the field's own value
// (so a lone e-mail is still deterministic per value). The caller hashes it.
function sftkPiiPersonaSeed(record, value) {
  const r = record || {};
  const parts = [r.FirstName, r.LastName, r.Name].map(x => (x == null ? '' : String(x).trim())).filter(Boolean);
  return parts.length ? 'persona|' + parts.join('|') : 'value|' + String(value == null ? '' : value);
}
// The domain of a Contact's e-mail follows its Account (every Contact of
// one Account shares it); a record without one takes its own persona's.
function sftkPiiDomainSeed(record) {
  const r = record || {};
  const acc = r.AccountId || (r.Account && r.Account.Name) || r.Company || null;
  return acc ? 'domain|' + String(acc) : null;
}

// Luhn body + check digit; `fixedTail` keeps the source's last digits
// (a "keep last 4") — one free digit before the tail makes the sum valid.
function sftkPiiLuhnComplete(body, fixedTail) {
  const luhnSum = s => { let sum = 0, dbl = (s.length % 2 === 0); for (let i = 0; i < s.length; i++) { let d = Number(s[i]); if (dbl) { d *= 2; if (d > 9) d -= 9; } sum += d; dbl = !dbl; } return sum; };
  if (!fixedTail) {
    // the check digit sits right of the body: double from the right starting with the body's last digit
    let sum = 0, dbl = true;
    for (let i = body.length - 1; i >= 0; i--) { let d = Number(body[i]); if (dbl) { d *= 2; if (d > 9) d -= 9; } sum += d; dbl = !dbl; }
    return body + String((10 - (sum % 10)) % 10);
  }
  for (let free = 0; free <= 9; free++) {
    const cand = body + String(free) + fixedTail;
    if (luhnSum(cand) % 10 === 0) return cand;
  }
  return body + '0' + fixedTail;   // unreachable: one of ten digits always fits
}

// IBAN: the country and length of the source, digits from the hash, the two
// check digits recomputed (ISO 7064 mod 97-10) — shape-valid, never a real account.
function sftkPiiIbanValid(value) {
  const s = String(value == null ? '' : value).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}
function sftkPiiIbanMake(country, bban) {
  const moved = (bban + country + '00');
  let rem = 0;
  for (const ch of moved) {
    const v = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  const check = String(98 - rem).padStart(2, '0');
  return country + check + bban;
}

// Phone, keeping the source's shape: every separator, a leading + and
// country code, and the opening digit group stay; the rest comes from the
// hash. US numbers land on the 555-01xx fiction range, UK mobiles on
// 07700 900xxx — where a country reserves nothing, the digits are simply
// different and the caveat says a real line can coincide.
function sftkPiiPhoneKeepShape(srcValue, hex) {
  const src = String(srcValue == null ? '' : srcValue);
  const digits = src.replace(/\D/g, '');
  if (digits.length < 6) return null;
  const n = BigInt('0x' + String(hex || '0'));
  const pool = (n % (10n ** 24n)).toString().padStart(24, '0');
  // written with a country code (+1, 001, 1-415-…; +44 7…; +972 5…): the same reserved ranges as without one
  // (release review 2026-12-19: +1 and +44 numbers got ordinary digits, which can be a real line)
  const intl = /^\+/.test(src.trim()) ? digits : /^00/.test(digits) ? digits.slice(2) : /^1[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? digits : '';
  const lead = digits.slice(0, digits.length - intl.length);
  if (/^1[2-9]\d{9}$/.test(intl)) return sftkPiiRefillDigits(src, lead + intl.slice(0, 4) + '55501' + pool.slice(0, 2));
  if (/^440?7\d{9}$/.test(intl)) return sftkPiiRefillDigits(src, lead + intl.slice(0, intl.length - 10) + '7700900' + pool.slice(0, 3));
  if (/^9725\d{8}$/.test(intl)) return sftkPiiRefillDigits(src, lead + intl.slice(0, 5) + pool.slice(0, 7));
  let keep = 0;   // leading digits that stay (country code / area)
  if (/^\+/.test(src.trim()) || /^00/.test(digits)) keep = Math.min(3, Math.max(1, digits.length - 7));
  else if (digits.length === 10 && /^[2-9]\d{2}[2-9]/.test(digits)) {
    // North American shape: area kept, 555-01xx fiction exchange
    const area = digits.slice(0, 3), tail = '55501' + pool.slice(0, 2);
    return sftkPiiRefillDigits(src, area + tail);
  }
  else if (/^07\d{9}$/.test(digits)) return sftkPiiRefillDigits(src, '07700900' + pool.slice(0, 3));   // UK mobile fiction range
  else if (/^05\d{8}$/.test(digits)) keep = 3;   // Israeli mobile: the 05X prefix stays
  else if (/^0[2-9]\d{7}$/.test(digits)) keep = 2; // Israeli landline: the area stays
  else keep = Math.min(2, digits.length - 6);
  const out = digits.slice(0, keep) + pool.slice(0, digits.length - keep);
  return sftkPiiRefillDigits(src, out);
}
// Put new digits back into the source's own separators.
function sftkPiiRefillDigits(src, digits) {
  let i = 0;
  return String(src).replace(/\d/g, () => (i < digits.length ? digits[i++] : '0'));
}

// A date (or date-time) moved by 1–180 days either way, deterministic — the
// age bracket survives, the birthday does not. Returns the same shape it got.
function sftkPiiDateShift(srcValue, hex) {
  const s = String(srcValue == null ? '' : srcValue).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(T.*)?$/.exec(s);
  if (!m) return null;
  const n = BigInt('0x' + String(hex || '0'));
  const days = Number(n % 360n) - 180;
  const shift = days === 0 ? 7 : days;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + shift);
  const iso = d.toISOString().slice(0, 10);
  return m[4] ? iso + m[4] : iso;
}

// Spans inside free text that look like PII, with the pattern each one is.
// Order matters: a card is 13–19 digits, an Israeli ID is 9 — the longer
// match is taken first so an ID never eats a card's tail.
function sftkPiiFindSpans(text) {
  const s = String(text == null ? '' : text);
  const out = [];
  const take = (re, pattern, test) => {
    for (const m of s.matchAll(re)) {
      if (test && !test(m[0])) continue;
      if (out.some(o => m.index < o.end && m.index + m[0].length > o.start)) continue;
      out.push({ start: m.index, end: m.index + m[0].length, text: m[0], pattern });
    }
  };
  take(/[^\s@<>()[\],;:"']+@[^\s@<>()[\],;:"']+\.[A-Za-z]{2,}/g, 'email');
  take(/\b(?:\d[ -]?){12,18}\d\b/g, 'credit-card', v => sftkPiiLuhn(v));
  take(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g, 'iban', v => sftkPiiIbanValid(v));
  take(/\b\d{3}-\d{2}-\d{4}\b/g, 'us-ssn');
  take(/(?:\+972[- ]?|\b0)5\d[- ]?\d{3}[- ]?\d{4}\b/g, 'il-mobile');
  // nine bare digits with a valid check digit are an ID before they are a landline (a landline is written with its area dash)
  take(/\b\d{9}\b/g, 'il-id', v => sftkPiiIlIdValid(v));
  take(/(?:\+972[- ]?|\b0)[2-4689][- ]?\d{3}[- ]?\d{4}\b/g, 'il-phone');
  take(/\b\(?[2-9]\d{2}\)?[-. ]\d{3}[-. ]\d{4}\b/g, 'us-phone');
  return out.sort((a, b) => a.start - b.start);
}

// The list the UI offers (v2 adds to v1's): id, label, sample, caveat, and
// the field types it fits ('*' = any text).
function sftkPiiPatternListV2() {
  return [
    ...sftkPiiPatternList(),
    { id: 'email-person', label: 'E-mail from the blended name', sample: 'dana.levi@northwind.invalid',
      caveat: 'Made from the record\'s blended first and last name on a .invalid domain shared by the Contacts of one Account — readable, coherent, undeliverable by design.' },
    { id: 'phone-keep', label: 'Phone, same shape', sample: '+1 (415) 555-0137',
      caveat: 'Keeps the country code, the area and every separator; the rest changes. US numbers land on the 555-01xx range and UK mobiles on 07700 900xxx, which are never issued; elsewhere a number can coincide with a real line.' },
    { id: 'card-last4', label: 'Credit card, last 4 kept', sample: '4539 5787 6362 1486',
      caveat: 'Luhn-valid, same brand digit, the last four digits of the source kept so support screens still read right. The body is derived from the hash, never the real card.' },
    { id: 'iban', label: 'IBAN', sample: 'DE44500105175407324931',
      caveat: 'Same country and length, check digits recomputed — shape-valid, never a real account.' },
    { id: 'street', label: 'Street address', sample: '42 Maple Ave',
      caveat: 'A blended street and number; keep city, state and postal code as they are — they identify an area, not a person.' },
    { id: 'city', label: 'City', sample: 'Austin → Lakewood',
      caveat: 'Another city name from a fixed list. The same city always becomes the same one, so records that shared a city still share one. It is not matched to the state or the postal code — to keep an address in agreement, leave the city and the state as they are and use "Postal code, same area".' },
    { id: 'postal', label: 'Postal code, same shape', sample: '78767 → 40213 · SW1A 1AA → KD4R 7TC',
      caveat: 'Every digit becomes another digit and every letter another letter; spaces and dashes stay where they are, so the length and the format survive. The result is not checked against a real postal area.' },
    { id: 'postal-area', label: 'Postal code, same area', sample: '78767 → 78742 · SW1A 1AA → SW1A 4KD',
      caveat: 'The opening part, which names the area, stays: everything before the space or dash, or the first three characters. The rest changes. Use it when the city and the state are kept, so the three still agree. The result is not checked against a real postal code.' },
    { id: 'picklist-pick', label: 'Another value of the list', sample: 'Mr. → Dr.',
      caveat: 'For a picklist such as Salutation: one of the field\'s own active values. The same value always becomes the same one, and it is never the original — except a title beside a blended first name, which follows the new name (Mr. for a man\'s name, Ms. or Mrs. for a woman\'s) and can coincide. A list with a single value has nothing to choose from — the field is then written empty. Where the target\'s list is restricted, a run chooses only among the values the target accepts.' },
    { id: 'date-shift', label: 'Date moved 1–180 days', sample: '1984-03-21 → 1984-07-02',
      caveat: 'For birthdays and other personal dates: the age bracket survives, the exact day does not. Deterministic per value.' },
    { id: 'scrub', label: 'Free text: replace what looks like PII', sample: 'call 052-8461930 → call 053-2917403',
      caveat: 'E-mails, phones, cards, IBANs, SSNs and Israeli IDs found inside the text are each replaced by a blended value of the same kind; the rest of the text stays. What the same record holds in its other blended fields is replaced too, with the value that field was given: a note that says "Call Dana" beside a first name blended to Frank reads "Call Frank". Another person\'s name, or an address written in prose, is NOT found — use Null for text that may hold those.' },
  ];
}

// v2 shapes on top of v1's (sftkPiiPatternFormat handles the v1 ids and is
// called for anything this one does not know). hex = SHA-256(salt | value);
// persona = sftkPiiPersona(...) of the record, when the caller has one.
function sftkPiiPatternFormatV2(hex, patternId, fieldDesc, srcValue, persona, domain, reg, tryNo) {
  const n = BigInt('0x' + String(hex || '0'));
  const digits = (count, shift) => String((n / (10n ** BigInt(shift))) % (10n ** BigInt(count))).padStart(count, '0');
  const pick = (arr, shift) => arr[Number((n / (10n ** BigInt(shift))) % BigInt(arr.length))];
  const hebrew = sftkPiiHasHebrew(srcValue);
  let out = null;
  if (patternId === 'email-person') {
    const p = persona || sftkPiiPersona(hex, false, reg || null);
    const local = `${p.firstLatin}.${p.lastLatin}`.toLowerCase().replace(/[^a-z0-9.]+/g, '');
    out = `${local}@${domain || p.domain}`;
  } else if (patternId === 'phone-keep') {
    out = sftkPiiPhoneKeepShape(srcValue, hex);
  } else if (patternId === 'card-last4') {
    const src = String(srcValue == null ? '' : srcValue).replace(/\D/g, '');
    const brand = /^[3-6]/.test(src) ? src[0] : '4';
    const tail = src.length >= 4 ? src.slice(-4) : digits(4, 20);
    const len = src.length >= 13 && src.length <= 19 ? src.length : 16;
    const body = brand + digits(len - 6, 0);   // brand + body + 1 free digit + 4 kept = len
    out = sftkPiiLuhnComplete(body, tail);
    if (/\d{4}[ -]\d{4}/.test(String(srcValue))) out = out.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
  } else if (patternId === 'iban') {
    const src = String(srcValue == null ? '' : srcValue).replace(/\s+/g, '').toUpperCase();
    const country = /^[A-Z]{2}/.test(src) ? src.slice(0, 2) : 'DE';
    const bbanLen = src.length >= 15 ? src.length - 4 : 18;
    out = sftkPiiIbanMake(country, digits(Math.min(30, bbanLen), 0));
  } else if (patternId === 'street') {
    const S = sftkPiiStreetLists();
    const num = 1 + Number(n % (tryNo ? 9999n : 199n));   // a street whose first address is held gets a house number from a longer range
    out = hebrew ? `${pick(S.he, 8)} ${num}` : `${num} ${pick(S.name, 8)} ${pick(S.kind, 16)}`;
  } else if (patternId === 'city') {
    const C = sftkPiiStreetLists(), list = hebrew ? C.cityHe : C.city;
    out = pick(list, 8);
    // never the city it replaces — take the next one
    if (out.toLowerCase() === String(srcValue == null ? '' : srcValue).trim().toLowerCase()) out = list[(list.indexOf(out) + 1) % list.length];
  } else if (patternId === 'postal') {
    const src = String(srcValue == null ? '' : srcValue), d = digits(30, 0);
    let k = 0;
    out = src.replace(/[0-9A-Za-z]/g, ch => {
      const v = Number(d[k++ % 30]);
      if (ch >= '0' && ch <= '9') return String(v);
      const base = ch <= 'Z' ? 65 : 97;
      return String.fromCharCode(base + ((ch.charCodeAt(0) - base + 1 + v) % 26));
    });
    // 2026-12-02 (measured: 2 of 100,000 codes came out as the code they replace): every digit can land on itself —
    // the code must never be the one it replaces
    if (out === src) out = src.replace(/([0-9])([^0-9]*)$/, (m, dg, rest) => String((Number(dg) + 1) % 10) + rest);
    if (!/[0-9A-Za-z]/.test(src)) out = digits(5, 0);
  } else if (patternId === 'postal-area') {
    // the opening part names the area and stays (everything before the first space or dash, else the first three
    // characters); the rest changes — the code still agrees with a city and a state that are kept as they are
    const src = String(srcValue == null ? '' : srcValue), d = digits(30, 0);
    const sep = src.search(/[ -]/);
    let keep = sep > 0 ? sep : 3, k = 0, seen = 0;
    if (sep <= 0 && src.replace(/[^0-9A-Za-z]/g, '').length <= keep) keep = 0;   // nothing would be left to change
    const turn = (ch, v) => {
      if (ch >= '0' && ch <= '9') return String(v);
      const base = ch <= 'Z' ? 65 : 97;
      return String.fromCharCode(base + ((ch.charCodeAt(0) - base + 1 + v) % 26));
    };
    out = src.replace(/[0-9A-Za-z]/g, (ch, at) => ((sep > 0 ? at < keep : seen++ < keep) ? ch : turn(ch, Number(d[k++ % 30]))));
    // every changed digit can land on itself — the code must never be the one it replaces
    if (out === src) out = src.replace(/([0-9])([^0-9]*)$/, (m, dg, rest) => String((Number(dg) + 1) % 10) + rest);
    if (!/[0-9A-Za-z]/.test(src)) out = digits(5, 0);
  } else if (patternId === 'picklist-pick') {
    // 2026-12-01 (owner, on Salutation offering only "write empty"): another ACTIVE value of the field's own list
    const src = String(srcValue == null ? '' : srcValue);
    const vals = ((fieldDesc && fieldDesc.picklistValues) || [])
      .filter(v => v && v.active !== false && v.value != null && v.value !== '').map(v => String(v.value));
    const others = vals.filter(v => v !== src);
    out = others.length ? pick(others, 0) : null;
    // a list of titles beside a blended first name: the title follows the NEW name (the persona), so a man's name
    // is not written with "Mrs." — it can then coincide with the original, which names nobody
    const title = v => (/^(mr|mister|sir|מר)\.?$/i.test(v.trim()) ? 'm' : /^(ms|mrs|miss|madam|mme|גב׳|גב'|גברת)\.?$/i.test(v.trim()) ? 'f' : '');
    const g = persona && persona.gender;
    if (g && vals.some(v => title(v))) {
      const fit = g === 'u' ? others.filter(v => !title(v)) : vals.filter(v => title(v) === g);
      if (fit.length) out = pick(fit, 0);
    }
  } else if (patternId === 'company' && reg) {
    // a company name of its own for every company of the run: the plain names are company x suffix, the widened
    // ones carry a second word ("Harbor Summit Ltd")
    const L = sftkPiiNameLists(), C = L.company.length, S = L.suffix.length, M = C * S;
    const idx0 = Number(n % BigInt(C)) * S + Number((n / (10n ** 8n)) % BigInt(S));
    const at = t => { const b = t % M, j = Math.floor(t / M) % C, ci = Math.floor(b / S); return L.company[ci] + (j ? ' ' + L.company[(ci + j) % C] : '') + ' ' + L.suffix[b % S]; };
    const src = String(srcValue == null ? '' : srcValue).trim().toLowerCase();
    out = at(sftkPiiClaim(reg, 'co', hex, idx0, M, C, S + 1, t => at(t).toLowerCase() === src));
  } else if (patternId === 'date-shift') {
    out = sftkPiiDateShift(srcValue, hex);
  } else if (patternId === 'person-name' || patternId === 'first-name' || patternId === 'last-name') {
    // v2: the persona (when the caller has one) keeps a record's parts in agreement; Hebrew stays Hebrew
    const p = persona || sftkPiiPersona(hex, hebrew, reg || null, { first: srcValue, last: srcValue, full: srcValue });
    out = patternId === 'first-name' ? p.first : patternId === 'last-name' ? p.last : `${p.first} ${p.last}`;
    // a fabricated name must never be the real one (live 2026-11-04: "Tal" came out "Tal") — take the next name
    if (String(out).trim().toLowerCase() === String(srcValue == null ? '' : srcValue).trim().toLowerCase()) {
      const L = hebrew ? sftkPiiNameListsHe() : sftkPiiNameLists();
      const next = (arr, cur) => arr[(Math.max(0, arr.indexOf(cur)) + 1) % arr.length];
      // the next FIRST name of the same kind (m / f / either), so a title blended beside it still agrees
      const nextFirst = cur => {
        const i = Math.max(0, L.first.indexOf(cur)), g = String(L.firstG || '');
        for (let k = 1; k < L.first.length; k++) { const j = (i + k) % L.first.length; if (!g || g[j] === g[i]) return L.first[j]; }
        return next(L.first, cur);
      };
      out = patternId === 'first-name' ? nextFirst(p.first) : patternId === 'last-name' ? next(L.last, p.last) : `${nextFirst(p.first)} ${p.last}`;
    }
  } else {
    return sftkPiiPatternFormat(hex, patternId, fieldDesc, srcValue);
  }
  if (out == null) return null;
  const max = (fieldDesc && typeof fieldDesc.length === 'number' && fieldDesc.length > 0) ? fieldDesc.length : null;
  if (max !== null && out.length > max) return null;   // never truncate a shape
  return out;
}

// Free text: every span that looks like PII is replaced by a fabricated value
// of its own kind (deterministic per span), the rest of the text stays.
// async: each span hashes once. Returns { text, replaced: n }.
async function sftkPiiScrubText(text, salt, fieldDesc) {
  const s = String(text == null ? '' : text);
  const spans = sftkPiiFindSpans(s);
  if (!spans.length) return { text: s, replaced: 0 };
  let out = '', at = 0, replaced = 0;
  for (const sp of spans) {
    const hex = await sftkPiiHashHex(sp.text, salt);
    const pat = sp.pattern === 'us-phone' ? 'phone-keep' : sp.pattern;
    const fake = sftkPiiPatternFormatV2(hex, pat, null, sp.text, null, null);
    out += s.slice(at, sp.start) + (fake == null ? '' : fake);
    at = sp.end; replaced++;
  }
  out += s.slice(at);
  const max = (fieldDesc && typeof fieldDesc.length === 'number' && fieldDesc.length > 0) ? fieldDesc.length : null;
  if (max !== null && out.length > max) out = out.slice(0, max);
  return { text: out, replaced };
}

// THE RECORD'S OWN VALUES INSIDE ITS FREE TEXT (owner 2026-12-21: "We must ensure both pii and dry run are accurate";
// read back live the same day: a note said "Call Dana at ..." beside a first name blended to another one, and
// "Tax ID 98-7654321" beside a Tax ID field that was blended - the scrub knows e-mails, phones, cards, IBANs, SSNs and
// Israeli IDs by their shape, and a name or a number of another shape has none). A free-text field with the scrub
// treatment now also loses what the SAME record holds in its other blended fields: each place the text repeats such
// a source value takes the value that field was given, so the note and the field agree.
//   pairs = [{ src, to }] - a blended field's source value and what was written for it ('' when it was emptied)
// A value of letters only is replaced as a whole word, capital letters ignored, from 3 letters up ("Dana", never the
// "dana" inside "Danann"). A value with digits is found with or without its spaces, dashes and dots ("4242 4242 4242
// 4242" for 4242424242424242), from 5 letters-and-digits up. An e-mail is found as written, capitals ignored.
// sftkPiiOwnMark puts a mark where each one stood (so the scrub that follows cannot blend the new value again) and
// sftkPiiOwnFill writes the values in. PURE.
function sftkPiiOwnMark(text, pairs) {
  let s = String(text == null ? '' : text);
  const fills = [];
  const esc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const list = (pairs || [])
    .map(p => ({ src: String(p && p.src != null ? p.src : '').trim(), to: String(p && p.to != null ? p.to : '') }))
    .filter(p => p.src && p.src !== p.to)
    .sort((a, b) => b.src.length - a.src.length);   // the longer value first: a full name before the first name inside it
  for (const p of list) {
    const alnum = p.src.replace(/[^\p{L}\p{N}]/gu, '');
    let re = null;
    if (p.src.indexOf('@') > 0) re = new RegExp(esc(p.src), 'giu');
    else if (!/\p{N}/u.test(p.src)) { if (alnum.length >= 3) re = new RegExp('(?<![\\p{L}\\p{N}])' + esc(p.src).replace(/\s+/g, '\\s+') + '(?![\\p{L}\\p{N}])', 'giu'); }
    else if (alnum.length >= 5) re = new RegExp('(?<![\\p{L}\\p{N}])' + [...alnum].map(esc).join('[\\s.\\-()/]{0,2}') + '(?![\\p{L}\\p{N}])', 'giu');
    if (!re) continue;
    s = s.replace(re, () => { fills.push(p.to); return '\uE000' + (fills.length - 1) + '\uE001'; });
  }
  return { text: s, fills };
}
function sftkPiiOwnFill(text, fills, max) {
  let out = String(text == null ? '' : text).replace(/\uE000(\d+)\uE001/g, (m, i) => ((fills || [])[Number(i)] == null ? '' : String(fills[Number(i)])));
  if (typeof max === 'number' && max > 0 && out.length > max) out = out.slice(0, max);
  return out;
}

// The describe a covered field is blended against, fitted to the TARGET field
// it lands in: the shorter of the two lengths, and — where the target's
// picklist is restricted — only the values the target accepts. Blending
// against the source's describe alone wrote values the target refused (a
// title its list does not hold, a value one character too long). Returns the
// source describe itself when nothing has to change.
function sftkPiiDescForTarget(srcDesc, tgtDesc) {
  if (!srcDesc || !tgtDesc) return srcDesc;
  let out = srcDesc;
  const sl = Number(srcDesc.length) || 0, tl = Number(tgtDesc.length) || 0;
  if (sl > 0 && tl > 0 && tl < sl) out = Object.assign({}, out, { length: tl });
  if (tgtDesc.restrictedPicklist && Array.isArray(srcDesc.picklistValues) && Array.isArray(tgtDesc.picklistValues)) {
    const ok = new Set(tgtDesc.picklistValues.filter(v => v && v.active !== false).map(v => String(v.value)));
    out = Object.assign({}, out, { picklistValues: srcDesc.picklistValues.filter(v => v && ok.has(String(v.value))) });
  }
  return out;
}

// After a write: do the values in the target still look like PII? Counts
// per pattern over the sampled values, whole-value detectors and span
// detectors alike. One honest line comes out of it; a hit is a finding.
function sftkPiiAudit(valuesByField, coveredFields) {
  const covered = new Set((coveredFields || []).map(f => String(f).toLowerCase()));
  const hits = {}, expected = {};
  let sampled = 0, fields = 0;
  for (const [field, values] of Object.entries(valuesByField || {})) {
    fields++;
    const isCovered = covered.has(String(field).toLowerCase());
    for (const v of (values || [])) {
      if (v == null || v === '') continue;
      sampled++;
      for (const sp of sftkPiiFindSpans(String(v))) {
        // our own fabrications: an e-mail on a .invalid domain is never a finding
        if (sp.pattern === 'email' && /\.invalid$/i.test(sp.text)) continue;
        const bucket = isCovered ? expected : hits;   // a fabricated phone still looks like a phone — by design
        const k = sp.pattern;
        bucket[k] = bucket[k] || { n: 0, fields: new Set() };
        bucket[k].n++; bucket[k].fields.add(field);
      }
    }
  }
  const out = { sampled, fields, hits: {}, expected: {} };
  for (const [k, h] of Object.entries(hits)) out.hits[k] = { n: h.n, fields: [...h.fields].sort() };
  for (const [k, h] of Object.entries(expected)) out.expected[k] = { n: h.n, fields: [...h.fields].sort() };
  return out;
}

const API_VERSION = 'v62.0';

// ── Per-org read-only gate ───────────────────────────────────────────────────
// Orgs marked read-only in Connected Orgs (sftk_orgs[url].readOnly) reject every
// write at the single fetch chokepoint (any non-GET method). Matching uses
// sftkOrgKey so all domain forms of the org are covered.
async function assertOrgWritable(orgUrl) {
  const { sftk_orgs } = await chrome.storage.local.get('sftk_orgs');
  if (!sftk_orgs) return;
  const key = sftkOrgKey(orgUrl);
  for (const [url, o] of Object.entries(sftk_orgs)) {
    if (o?.readOnly && sftkOrgKey(url) === key) {
      throw new Error(`Org is marked read-only (${o.label || url}) — writes are blocked. Unlock it in Data Studio → Connected Orgs.`);
    }
  }
}

// ── Run progress channel ─────────────────────────────────────────────────────
// Data Studio connects a long-lived Port before launching a transfer /
// sequence / reconcile. The engine posts progress events through it (which
// also keeps this MV3 service worker alive during long runs — every message
// resets the idle timer) and listens for {cmd:'cancel'}: the engine checks
// the flag between nodes and between 200-record batches, finishing with a
// partial summary marked cancelled instead of dying mid-write.
let _runPort      = null;
let _runCancelled = false;
// Why the run stopped early (user 2026-10-09: "make sure users can pause a long
// deployment and continue from where they left … if you close the window in the
// middle of deployment we must state it"). The engine stops between batches,
// never mid-write; the History entry carries the reason and the page offers
// ▶ Continue from it.
//   'cancel' — the user cancelled · 'pause' — the user paused · 'closed' — the
//   page went away while a run was on (the progress port disconnected)
let _runStopWhy = '';
let _runStopLineLast = '';   // the last stop line of this run (for a page that closed)
// The reason as the engine sees it — guarded, because the test harness runs the
// engine's functions outside this file, where the flag above does not exist.
function _runStopReason() { try { return _runStopWhy || 'cancel'; } catch (_) { return 'cancel'; } }
// Keeps the stop line of a run whose page closed, for _endRun (guarded as above).
function _runNoteStop(line) { try { if (_runStopWhy === 'closed') _runStopLineLast = line; } catch (_) { /* harness */ } return line; }
function sftkRunStopLine(why, objType, done, total, failed) {
  const rest = 'the rest is still to deploy — ▶ Continue from History';
  const part = objType ? `${objType}: ` : '';
  // done = written, failed = refused by Salesforce — both were SENT; the live
  // run 2026-10-09 said "paused after 1 of 7" when 2 had gone (1 written, 1 failed)
  const sent = (Number.isFinite(done) ? done : 0) + (Number.isFinite(failed) ? failed : 0);
  const after = Number.isFinite(done) ? `after ${sent} of ${total} record(s)${failed ? ` (${done} written, ${failed} failed)` : ''}` : 'before the next object';
  if (why === 'pause') return `${part}⏸ paused ${after} — nothing is half-written; ${rest}.`;
  if (why === 'closed') return `${part}⏹ the page was closed — the run stopped ${after}; ${rest}.`;
  return `${part}cancelled ${after}${objType ? '' : ' — remaining objects skipped'}.`;
}
let _runHeartbeat = null;

// Whose run it is (2026-11-15). The 2026-11-14 guard below only kept a page
// that connects DURING a run from taking the port over; a port that connected
// earlier kept listeners that stopped whatever run was on. The Deploy page and
// the Seeder hold one port across several engine legs with page-side writes in
// between, so another tab could start a run in such a gap and the first tab's
// Pause, Cancel or closing then stopped it ("the page was closed"). Every live
// port is kept here; a run is OWNED by the port of the page that asked for it
// (_runClaimPort), and only the owner's Cancel / Pause / closing reaches it.
const _runPorts = new Set();   // live progress ports, in connect order
let _runOwnerPort = null;      // the port of the page that started the active run
function _runSenderKey(sender) {
  if (!sender) return '';
  if (sender.documentId) return 'd:' + sender.documentId;
  if (sender.tab && sender.tab.id != null) return 't:' + sender.tab.id + ':' + (sender.frameId || 0);
  return '';
}
// Called by the message listener for every message that starts a run
// (SFTK_RUN_MESSAGES), with its sender, just before the dispatcher reaches
// _beginRun. A run already on keeps its port. When the
// sender can be told apart, the run's port is that page's latest live port (or
// none: a page that opened no port gets no progress and nobody else can stop
// its run); when it cannot, the last port to connect, as before.
const SFTK_RUN_MESSAGES = new Set(['SF_EXECUTE_PROFILE_TRANSFER', 'SF_EXECUTE_SEQUENCE', 'SFTK_WIPE_OBJECT', 'SFTK_TRANSFER_FILES']);
function _runClaimPort(sender) {
  if (_runActive) return;
  const key = _runSenderKey(sender);
  if (key) {
    let mine = null;
    for (const p of _runPorts) if (_runSenderKey(p.sender) === key) mine = p;
    _runPort = mine;
  }
  _runOwnerPort = _runPort;
}
function _runWatchPort(port) {
  _runPorts.add(port);
  port.onMessage.addListener(msg => {
    if (!_runActive || _runOwnerPort !== port) return;   // not this page's run
    if (msg?.cmd === 'cancel') { _runCancelled = true; _runStopWhy = 'cancel'; }
    if (msg?.cmd === 'pause') { _runCancelled = true; _runStopWhy = 'pause'; }
  });
  port.onDisconnect.addListener(() => {
    _runPorts.delete(port);
    if (_runPort === port) _runPort = null;
    if (_runOwnerPort !== port) return;
    _runOwnerPort = null;
    if (!_runActive) return;
    // The page that started this run is gone (tab closed, reloaded, navigated):
    // stop after the batch in flight rather than writing on with no screen.
    if (_runHeartbeat && !_runCancelled) { _runCancelled = true; _runStopWhy = 'closed'; }
  });
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'sftk-run-progress') return;
  _runWatchPort(port);   // listens, but acts only for a run this port owns
  // A second page connecting while a run already streams to a live page is a
  // bystander (its own run will be refused, see _beginRun): it must not take
  // the run's log over (2026-11-14).
  if (_runActive && _runPort) return;
  _runPort = port;
});

function postRunProgress(evt) {
  try { _runPort?.postMessage(evt); } catch (_) { /* page closed mid-run */ }
}

// Called at the start of every engine entry point: clears the cancel flag and
// starts a heartbeat so silent stretches (large queryAll pages) can't idle the
// worker out. _endRun stops it.
// One run at a time (2026-11-14): the cancel flag, the progress port, the
// heartbeat and the duplicate-rule choice are worker globals, so a second run
// started from another Studio tab used to take them over — A's cancel stopped
// B, B's Bypass reached A's writes. A second run is now REFUSED, with a line
// that says why. _beginRun returns false then and changes nothing.
let _runActive = false;
const SFTK_RUN_BUSY = 'Another Data Studio run is already in progress in this browser (another tab or window). Wait for it to finish, or stop it there, then start this one again. Nothing was written by this request.';
function _beginRun(kind) {
  if (_runActive) return false;
  _runActive = true;
  // A fresh run never inherits a duplicate-rule bypass (2026-11-14) —
  // executeProfileTransfer sets it from its own profile.
  globalThis.__sftkRunDupBypass = false;
  globalThis.__sftkRunDupBypassObjs = null;
  _runCancelled = false;
  _runStopWhy = '';
  clearInterval(_runHeartbeat);
  _runHeartbeat = setInterval(() => postRunProgress({ phase: 'hb' }), 20000);
  chrome.storage.local.set({ sftk_active_run: { kind, startedAt: new Date().toISOString() } }).catch(() => {});
  postRunProgress({ phase: 'start', kind });
  return true;
}
function _endRun() {
  _runActive = false;
  // The duplicate-rule bypass is "for this deployment" (studio-deploy.js) —
  // it used to stay on after the run, so every later SF_COLLECTIONS_* write
  // (Field Cleaner, merge, reconcile, seed, undo), in ANY org, silently sent
  // allowSave=true (release QA 2026-11-14). It ends with the run.
  globalThis.__sftkRunDupBypass = false;
  globalThis.__sftkRunDupBypassObjs = null;
  clearInterval(_runHeartbeat);
  _runHeartbeat = null;
  chrome.storage.local.remove('sftk_active_run').catch(() => {});
  // The page that started this run is gone (its progress port dropped): no
  // History entry can be written for it. Leave the stop line where the next
  // Data Studio page finds it (studio-core.js shows it once).
  if (_runStopWhy === 'closed' && _runStopLineLast) {
    chrome.storage.local.set({ sftk_run_interrupted: { at: new Date().toISOString(), line: _runStopLineLast } }).catch(() => {});
  }
  _runStopLineLast = '';
  postRunProgress({ phase: 'end' });
}

// ── Extension icon click → open / focus the full-page app ─────
// Because manifest.json has no default_popup, clicking the toolbar
// icon fires this listener instead of opening a small popup.
chrome.action.onClicked.addListener(async () => {
  const appUrl = chrome.runtime.getURL('popup.html');

  // If a toolkit page is already open, focus it instead of opening a second.
  // Uses TOOLKIT_PING (the page answers with its own tab id) rather than
  // tabs.query({url}) — URL filtering needs the dropped "tabs" permission;
  // focusing by id doesn't.
  const existing = await new Promise(resolve => {
    let settled = false;
    const done = v => { if (!settled) { settled = true; resolve(v); } };
    try {
      chrome.runtime.sendMessage({ type: 'TOOLKIT_PING' }, resp => {
        void chrome.runtime.lastError;
        done(resp && resp.tabId != null ? resp : null);
      });
    } catch (_) { done(null); }
    setTimeout(() => done(null), 400);
  });
  if (existing) {
    await chrome.tabs.update(existing.tabId, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }

  // Open a new tab with the full-page toolkit
  chrome.tabs.create({ url: appUrl });
});


// ── PII MASKING v1 — engine-side policy plumbing ────────────────────────────
// The sftkPii* library above is the byte-for-byte shared copy; the three
// helpers below are ENGINE-ONLY (no parity copy, they live outside the
// banner region) and column-0 pure so test/pii-engine.test.mjs can extract
// them. profile.piiPolicy keys are SOURCE "<ObjectApi>.<FieldApi>" names —
// masking resolves against the SOURCE describe and runs BEFORE field
// renames, so a mapped field lands its masked value under the target name
// and no write path ever sees the raw value.

// Policy → { <FieldApi>: { rule, desc } } for ONE object, or null when no
// rule touches it. Object/field parts compare case-insensitively (API names
// are case-insensitive in Salesforce, and policy keys may come from a
// describe cased differently than this run's). Fields the engine resolves
// itself (Id / RecordTypeId / OwnerId / audit fields) are excluded: their
// branches write TARGET-org ids, never the source value, so a rule on them
// cannot change what lands and must not inflate the disclosure counts.
// Fields absent from the describe are excluded too — never fetched, nothing
// to mask.
function sftkPiiRulesForObject(policy, objectApi, describeFields) {
  if (!policy || !objectApi) return null;
  const RESOLVED = new Set(['id', 'recordtypeid', 'ownerid', 'createdbyid',
    'lastmodifiedbyid', 'createddate', 'lastmodifieddate', 'systemmodstamp', 'isdeleted']);
  const descByLower = Object.create(null);
  for (const f of (describeFields || [])) if (f && f.name) descByLower[f.name.toLowerCase()] = f;
  const objLower = String(objectApi).toLowerCase();
  let out = null;
  for (const [key, rule] of Object.entries(policy)) {
    if (!rule) continue;
    const dot = key.indexOf('.');
    if (dot <= 0) continue;
    if (key.slice(0, dot).toLowerCase() !== objLower) continue;
    const fLower = key.slice(dot + 1).toLowerCase();
    if (RESOLVED.has(fLower)) continue;
    const desc = descByLower[fLower];
    if (!desc) continue;
    if (!out) out = Object.create(null);
    out[desc.name] = { rule, desc };
  }
  return out;
}

// PURE. THE RECORDS WRITTEN WITH THEIR REAL VALUES (owner 2026-12-01: data blending for the marked records only,
// next to blending all). profile.piiPlain = { [org key of the target]: [source record ids] } - the records the user
// marked on the Deploy page as not blended. Every other record is blended, as before: a record nobody marked, a
// parent the run adds on its own and a record that is new in the source all get the blended values.
// → a Set of source ids, or null when none is marked for this target.
function sftkPiiPlainOf(piiPlain, orgKey) {
  const list = (piiPlain && typeof piiPlain === 'object' && orgKey) ? piiPlain[orgKey] : null;
  return (Array.isArray(list) && list.length) ? new Set(list.filter(Boolean).map(String)) : null;
}

// Mask every covered field of every fetched record BEFORE payloads, History
// labels or the upsert-injection read them. rows[i] maps FieldApi →
// { value, action } for record i; counts tally every non-kept application
// (kept = empty source — nothing masked, nothing counted). cache is ONE Map
// per RUN keyed "<salt>|<Object>.<Field>|<value>" so a 50k-record org hashes
// each distinct (field, value) once, not 50k times — the key includes the
// object+field because the FORMATTED value depends on that field's describe
// (type/length), not just the digest. kept results are never cached: their
// value IS the original and caching would gain nothing.
// 2026-12-01 — WHAT THE CACHE HOLDS. Measured on 100,000 Contacts with nine
// covered fields: 320,234 entries and ~194 MB, most of them a name or an
// e-mail bound to its own record (the key carries the record's name parts),
// which no other record ever asks for again. A value bound to its record and
// a free text are no longer cached, and the cache keeps at most
// SFTK_PII_CACHE_MAX entries, the oldest leaving first.
// byField: per covered field, how the records read fared — blended, emptied
// (the rule or the field's size wrote nothing), fixed, blank (nothing in the
// source) and unchanged (a free text in which nothing was found).
// reg = the run's name register (sftkPiiClaim): with it every person and every company of the run holds a
// name of their own; without it (a caller that has none) the plain pick is written, as before 2026-12-02.
// plain = the source ids written with their real values (sftkPiiPlainOf): such a record keeps every value, takes no
// name from the register, and is counted apart (byField[fn].plain, and `plain` = how many records) - never as blended.
async function sftkPiiMaskRows(recs, objectApi, rules, salt, cache, reg, plain) {
  const SFTK_PII_CACHE_MAX = 50000;
  const counts = { hashed: 0, nulled: 0, fixed: 0 };
  const byField = Object.create(null);
  const rows = [];
  let plainN = 0;
  const fields = rules ? Object.keys(rules) : [];
  // PII v2 — the persona of a record (its fabricated names) is hashed over
  // its own name parts, so FirstName, LastName and an e-mail made from them
  // agree; the e-mail domain follows the record's Account, so the Contacts
  // of one Account share it. Patterns that read the persona carry it in
  // their cache key — the same value in two records may land differently.
  const PERSONA = new Set(['email-person', 'person-name', 'first-name', 'last-name']);
  const needsPersona = fields.some(fn => rules[fn].rule && rules[fn].rule.strategy === 'pattern' && PERSONA.has(rules[fn].rule.pattern));
  // a list of titles (Salutation) follows the blended first name — only when the first name IS blended
  const nameBlended = fields.some(fn => rules[fn].rule && rules[fn].rule.strategy === 'pattern' && (rules[fn].rule.pattern === 'first-name' || rules[fn].rule.pattern === 'person-name'));
  for (const r of (recs || [])) {
    const row = Object.create(null);
    if (plain && r && r.Id && plain.has(String(r.Id))) {
      for (const fn of fields) {
        const v = r[fn];
        const bf = byField[fn] || (byField[fn] = { blended: 0, emptied: 0, fixed: 0, blank: 0, unchanged: 0 });
        if (v === null || v === undefined || v === '') bf.blank++; else bf.plain = (bf.plain || 0) + 1;
        row[fn] = { value: v, action: 'kept' };
      }
      rows.push(row);
      plainN++;
      continue;
    }
    let ctx = null, ctxKey = '';
    if (needsPersona && r) {
      const seed = sftkPiiPersonaSeed(r, '');
      const hebrew = sftkPiiHasHebrew([r.FirstName, r.LastName, r.Name].filter(Boolean).join(' '));
      const dseed = sftkPiiDomainSeed(r);
      const phex = await sftkPiiHashHex(seed, salt);
      // only a record with name parts holds a place in the register — the constant seed of a nameless record is nobody
      const named = /^persona\|/.test(seed);
      // THE SAME PERSON ON TWO OBJECTS (owner 2026-12-02, Org Seeder: a person who is a Contact and a Lead). Measured
      // before (test/person-seed-1211): the same first and last name already gave one blended name on both objects,
      // but the e-mail differed after the @ (the Contact's Account, the Lead's Company), and a name written another
      // way ("Dan" / "Daniel") gave two names. THE RULE: two records of two DIFFERENT objects that hold the same
      // Email AND the same LastName (both trimmed, capital letters ignored) are one person. The first of them a run
      // meets holds the pair in the kept table (reg.people: 52 bits of the salted hash of address + last name ->
      // object, name slot, script, e-mail domain - never a source value); the record of the other object takes that
      // name and that domain instead of its own. Records of the SAME object never follow each other, and a record
      // whose address and last name nobody else holds reads its own seed exactly as before, so a Contact only or a
      // Lead only keeps every value it was given (pinned in test/person-link-1214). Not followed, each with its own
      // seed as before: a holder whose name is in the other script (Hebrew / Latin), and a holder's blended name
      // that reads as this record's real one.
      // WHY THE LAST NAME TOO (review 2026-12-14, measured): by the address alone, one Contact and 300 Leads of 300
      // different people that all carry a placeholder address (noemail@none.com) came out as 300 Leads with ONE
      // blended name and ONE blended e-mail - Leads that are nobody's Contact changed the values already written,
      // and a duplicate rule of the target sees 300 copies of one person.
      let persona = null, domain = null;
      const mail = (named && reg) ? String(r.Email == null ? '' : r.Email).trim().toLowerCase() : '';
      const lastN = String(r.LastName == null ? '' : r.LastName).trim().toLowerCase().replace(/\s+/g, ' ');
      let ppl = null, pkey = 0, pheld = null;
      if (mail && mail.indexOf('@') > 0 && lastN) {
        ppl = (reg.people && reg.people.ppl) ? reg.people : (reg.people = { ppl: true, own: new Map(), objs: [], doms: [], joined: 0 });
        pkey = parseInt((await sftkPiiHashHex('person|' + mail + '|' + lastN, salt)).slice(0, 13), 16);
        pheld = ppl.own.get(pkey) || null;
        if (pheld && ppl.objs[pheld[0]] !== String(objectApi) && !!pheld[2] === !!hebrew && ppl.doms[pheld[3]]) {
          const c = sftkPiiNameAt(pheld[1], !!hebrew), lat = hebrew ? sftkPiiNameAt(pheld[1], false) : c;
          const low = x => String(x == null ? '' : x).trim().toLowerCase();
          const full = low(r.Name || [r.FirstName, r.LastName].filter(Boolean).join(' '));
          if (low(c.first) !== low(r.FirstName) && low(c.last) !== low(r.LastName) && low(c.first + ' ' + c.last) !== full) {
            persona = { first: c.first, last: c.last, firstLatin: lat.first, lastLatin: lat.last, gender: c.gender, slot: pheld[1] };
            domain = ppl.doms[pheld[3]];
            ppl.joined = (ppl.joined || 0) + 1;
          }
        }
      }
      if (!persona) {
        persona = sftkPiiPersona(phex, hebrew, named ? (reg || null) : null,
          { first: r.FirstName, last: r.LastName, full: r.Name || [r.FirstName, r.LastName].filter(Boolean).join(' ') });
        domain = dseed ? sftkPiiPersona(await sftkPiiHashHex(dseed, salt), false).domain : persona.domain;
        // the first record that holds an address and last name keeps them: a later one of the same object never takes them over
        if (ppl && !pheld && typeof persona.slot === 'number') {
          let oi = ppl.objs.indexOf(String(objectApi)); if (oi < 0) oi = ppl.objs.push(String(objectApi)) - 1;
          let di = ppl.doms.indexOf(domain); if (di < 0) di = ppl.doms.push(domain) - 1;
          ppl.own.set(pkey, [oi, persona.slot, hebrew ? 1 : 0, di]);
        }
      }
      ctx = { persona, domain, reg: reg || null };
      ctxKey = '|' + seed + '|' + (dseed || '');
    }
    for (const fn of fields) {
      const v = r ? r[fn] : undefined;
      let res;
      if (v === null || v === undefined || v === '') {
        res = { value: v, action: 'kept' };
      } else {
        const rl = rules[fn].rule;
        const personaBound = !!(ctx && rl && rl.strategy === 'pattern' && (PERSONA.has(rl.pattern) || (nameBlended && rl.pattern === 'picklist-pick')));
        // a persona pattern with no name parts in the record hashes the value itself (v1 behaviour)
        const fctx = personaBound && /^persona\|/.test(sftkPiiPersonaSeed(r, '')) ? ctx : (personaBound ? { domain: ctx.domain, reg: reg || null } : (reg ? { reg } : null));
        const ck = String(salt) + '|' + objectApi + '.' + fn + '|' + String(v) + (personaBound ? ctxKey : '');
        const useCache = !!cache && !(fctx && fctx === ctx) && !(rl && rl.strategy === 'pattern' && rl.pattern === 'scrub');
        res = useCache ? cache.get(ck) : undefined;
        if (!res) {
          res = await sftkPiiMaskValue(v, rules[fn].desc, salt, rl, fctx);
          if (useCache) {
            if (cache.size >= SFTK_PII_CACHE_MAX) cache.delete(cache.keys().next().value);
            cache.set(ck, res);
          }
        }
      }
      if (res.action === 'hashed') counts.hashed++;
      else if (res.action === 'nulled') counts.nulled++;
      else if (res.action === 'fixed') counts.fixed++;
      const bf = byField[fn] || (byField[fn] = { blended: 0, emptied: 0, fixed: 0, blank: 0, unchanged: 0 });
      if (res.action === 'hashed') bf.blended++;
      else if (res.action === 'nulled') bf.emptied++;
      else if (res.action === 'fixed') bf.fixed++;
      else if (v === null || v === undefined || v === '') bf.blank++;
      else bf.unchanged++;
      row[fn] = res;
    }
    // the record's own blended values inside its scrubbed free text (see sftkPiiOwnMark)
    if (r && typeof sftkPiiOwnMark === 'function') {
      for (const fn of fields) {
        const rl = rules[fn].rule, v = r[fn];
        if (!rl || rl.strategy !== 'pattern' || rl.pattern !== 'scrub' || typeof v !== 'string' || !v) continue;
        const pairs = [];
        for (const o of fields) {
          if (o === fn) continue;
          const orl = rules[o].rule, sv = r[o], was = row[o];
          if (!was || was.action === 'kept' || sv === null || sv === undefined || sv === '') continue;
          if (orl && orl.strategy === 'pattern' && orl.pattern === 'scrub') continue;
          if (typeof sv !== 'string' && typeof sv !== 'number') continue;
          if (typeof sv === 'string' && /^\d{4}-\d{2}-\d{2}/.test(sv)) continue;   // a date is written many ways: not searched
          pairs.push({ src: sv, to: was.value === null || was.value === undefined ? '' : was.value });
        }
        if (!pairs.length) continue;
        const marked = sftkPiiOwnMark(v, pairs);
        if (!marked.fills.length) continue;
        const again = await sftkPiiMaskValue(marked.text, rules[fn].desc, salt, rl, null);
        const d = rules[fn].desc, max = (d && typeof d.length === 'number' && d.length > 0) ? d.length : null;
        const before = row[fn];
        row[fn] = { value: sftkPiiOwnFill(again.value, marked.fills, max), action: 'hashed', replaced: (again.replaced || 0) + marked.fills.length };
        if (before && before.action !== 'hashed') {   // it read "unchanged": now it is blended
          counts.hashed++;
          const bf = byField[fn];
          if (bf) { bf.blended++; if (bf.unchanged > 0) bf.unchanged--; }
        }
      }
    }
    rows.push(row);
  }
  return { rows, counts, byField, ...(plainN ? { plain: plainN } : {}) };
}

// WHAT A RUN WOULD WRITE for these source rows, said by the run's own engine (found live 2026-11-21: after a run with
// data blending every record it wrote read Changed on the next scan, for ever - the scan compared the source's real
// value with the target's blended one; and a "source wins" update blended with no persona, so it could write another
// name than the insert did). The page sends the rows it holds; this fills them the way a run reads them - the run's
// own field list plus the object's name field, exactly what the run's engine sees; a row that lacks a persona
// field is read again by Id - and blends them with the same rules, salt and table of names. Nothing is written: the
// table is read, never saved, as in a dry run. rows[i] = { Field: { value, action } } for the covered fields that
// are blended, emptied or fixed; a field the source holds empty is absent.
// Email: the same person on two objects is known by it (see "THE SAME PERSON ON TWO OBJECTS" in sftkPiiMaskRows)
const SFTK_PII_PERSONA_FIELDS = ['FirstName', 'LastName', 'Name', 'AccountId', 'Company', 'Email'];
// PURE. The row the run's engine would see: persona fields the run never reads are dropped, and so is the Account
// relationship a scan carries (the run holds the id only).
function sftkPiiRunShapedRow(row, copyFields) {
  const o = Object.assign({}, row || {});
  for (const f of SFTK_PII_PERSONA_FIELDS) if (!copyFields.has(f)) delete o[f];
  delete o.Account;
  return o;
}
async function sftkPiiBlendRows(srcOrgUrl, srcSid, tgtOrgUrl, objType, policy, salt, recs) {
  const list = Array.isArray(recs) ? recs : [];
  if (!policy || !salt) return { error: 'no data blending policy or key on this deployment' };
  const descRes = await sfRestGet(srcOrgUrl, srcSid, `services/data/${API_VERSION}/sobjects/${objType}/describe`);
  if (!descRes || descRes.error || !Array.isArray(descRes.fields) || !descRes.fields.length) return { error: `the source's ${objType} could not be described (${(descRes && descRes.error) || 'no fields'})` };
  const rules = sftkPiiRulesForObject(policy, objType, descRes.fields);
  if (!rules) return { rows: list.map(() => ({})), covered: [] };
  const copy = new Set(buildCopyFields(descRes));
  // a run also reads the object's name field for its labels (see "nameFld" in the run), so a Contact's Name IS in the
  // row its engine sees, and in the seed of the blended name (measured live 2026-12-09: without it, other names)
  const nameFld = (descRes.fields.find(f => f && f.nameField) || {}).name || null;
  if (nameFld) copy.add(nameFld);
  const need = SFTK_PII_PERSONA_FIELDS.filter(f => copy.has(f));
  // a row the page holds without a persona field is read again: without it the blended name would not be the run's
  const lacking = list.filter(r => r && r.Id && need.some(f => !(f in r)));
  const again = new Map();
  if (lacking.length && need.length) {
    const sel = [...new Set(['Id', ...need])].join(',');
    for (let i = 0; i < lacking.length; i += 200) {
      const lit = lacking.slice(i, i + 200).map(r => `'${String(r.Id).replace(/[^a-zA-Z0-9]/g, '')}'`).join(',');
      const q = await sfQueryAll(srcOrgUrl, srcSid, `SELECT ${sel} FROM ${objType} WHERE Id IN (${lit})`, false);
      if (!q || q.error) return { error: `the source's ${objType} records could not be read again (${(q && q.error) || 'no answer'})` };
      for (const r of (q.records || [])) again.set(r.Id, r);
    }
  }
  const reg = {};
  let note = '';
  try {
    const key = 'sftk_pii_names_' + (await sftkPiiHashHex('names-table', salt)).slice(0, 12) + '_' + sftkOrgKey(tgtOrgUrl);
    const got = await chrome.storage.local.get(key);
    sftkPiiRegUnpack(got && got[key], reg);
  } catch (e) { note = `the table of names given in earlier runs could not be read (${(e && e.message) || e})`; }
  const shaped = list.map(r => sftkPiiRunShapedRow(r && again.has(r.Id) ? Object.assign({}, again.get(r.Id), r) : r, copy));
  // (a record marked as not blended never comes here: the scan and the update leave it out and read its real values)
  const out = await sftkPiiMaskRows(shaped, objType, rules, String(salt), new Map(), reg);
  const rows = out.rows.map(row => { const o = {}; for (const fn of Object.keys(row)) if (row[fn] && row[fn].action !== 'kept') o[fn] = { value: row[fn].value == null ? null : row[fn].value, action: row[fn].action }; return o; });
  return { rows, covered: Object.keys(rules), ...(note ? { note } : {}) };
}

// PURE — the lines of the blending report of one object: one per covered
// field, in plain words. `total` is the number of records read.
function sftkPiiReportLines(byField, total) {
  const n = x => Number(x || 0).toLocaleString('en-US');
  return Object.keys(byField || {}).sort().map(fn => {
    const b = byField[fn] || {};
    const parts = [b.blended ? `${n(b.blended)} blended` : '', b.emptied ? `${n(b.emptied)} written empty` : '', b.fixed ? `${n(b.fixed)} set to the fixed value` : '',
      b.blank ? `${n(b.blank)} empty in the source` : '', b.unchanged ? `${n(b.unchanged)} left as written (nothing found in the text)` : '',
      b.plain ? `${n(b.plain)} written with the real value (the record is marked as not blended)` : ''].filter(Boolean);
    return `${fn}: ${parts.join(', ') || 'no record'}${total ? ` of ${n(total)}` : ''}`;
  });
}

// Lookup-match bridges compare anchor values against target records that a
// masked seed created — a policy-covered anchor field must be compared
// masked-to-masked. Raw-to-masked can never match, and raw values must not
// ride into a target query once a rule covers the field. Only a hash rule on
// a maskable type preserves the join (null/fixed collapse every anchor, a
// non-maskable type is nulled in the target); anything else returns
// { map: null, degraded: <reason> } and the caller must SKIP the bridge.
// kept entries (empty anchors) pass through unchanged.
async function sftkPiiMaskAnchorMap(anchorMap, rule, fieldDesc, salt) {
  const strategy = rule ? rule.strategy : null;
  if (strategy !== 'hash') {
    return { map: null, degraded: `its "${strategy}" rule collapses every anchor to one value` };
  }
  if (!sftkPiiMaskable(fieldDesc)) {
    return { map: null, degraded: `type "${fieldDesc ? fieldDesc.type : 'unknown'}" cannot hold a blended value — blended records have it empty there` };
  }
  const out = new Map();
  for (const [srcId, val] of (anchorMap || new Map())) {
    const res = await sftkPiiMaskValue(val, fieldDesc, salt, rule);
    out.set(srcId, res.action === 'kept' ? val : res.value);
  }
  return { map: out, degraded: null };
}

// Execute a profile transfer between two orgs.
// Returns a summary object for the history log.
// sharedIdMap (optional): when running a SEQUENCE of profiles, the caller
// passes ONE idMap object reused across every profile so a later profile's
// lookup field that points at a record created by an earlier profile is
// remapped to the new target Id (priority-1 path in the payload builder).
// Omitted for a standalone run → a fresh per-run map, identical to before.
// PURE. What every reference field of a node resolves by. Configured entries
// win. An UNCONFIGURED lookup at an object outside the deployment matches by
// Name — the rule ← update always had (live run 2026-09-22: every inserted
// Opportunity lost its Pricebook because insert dropped unconfigured lookups
// while the parents card promised "lookups land on them by name"). No default
// for: system fields, in-tree objects (idMap + late links), polymorphic
// lookups, and related objects with no Name to match by. 🚫 Set null stays
// what the user chose.
function sftkEffectiveLookupResolutions(configured, fields, treeObjSet) {
  const SFTK_LOOKUP_SYS = new Set(['OwnerId', 'CreatedById', 'LastModifiedById', 'RecordTypeId', 'MasterRecordId']);
  const out = {};
  for (const [k, v] of Object.entries(configured || {})) if (v && typeof v === 'object') out[k] = v;
  for (const f of (fields || [])) {
    if (!f || f.type !== 'reference' || out[f.name] || !f.relationshipName) continue;
    if (f.createable === false) continue;      // never written on insert (history lookups, system refs)
    if (SFTK_LOOKUP_SYS.has(f.name)) continue;
    const refs = f.referenceTo || [];
    if (refs.length !== 1 || f.polymorphicForeignKey) continue;
    const obj = refs[0];
    if (treeObjSet && treeObjSet.has(obj)) continue;
    if (sftkLookupDefaultStrategy(obj) !== 'match') continue;
    out[f.name] = { strategy: 'match', matchField: 'Name', matchObject: obj, defaulted: true };
  }
  return out;
}
// Objects whose records cannot be matched by Name (no Name, or an autonumber
// one): an unconfigured lookup at them stays empty, as before, and says so.
function sftkLookupDefaultStrategy(refObj) {
  const SFTK_NO_NAME_OBJECTS = new Set(['Case', 'Order', 'Contract', 'Task', 'Event', 'CaseComment', 'OrderItem', 'OpportunityContactRole',
  'CampaignMember', 'ContentDocumentLink', 'Attachment', 'EmailMessage', 'FeedItem', 'Note', 'ContentDocument', 'ContentVersion', 'Quote', 'ReturnOrder', 'WorkOrder',
    'OpportunityHistory', 'ActivityHistory', 'OpportunityFieldHistory', 'AccountHistory', 'ContactHistory', 'CaseHistory']);
  return SFTK_NO_NAME_OBJECTS.has(String(refObj || '')) ? 'skip' : 'match';
}

// ── THE PARENTS A RUN BRINGS ALONG ──────────────────────────────────────────
// Owner 2026-12-07, on a Contact that landed without its Account: "because the contact record is part of the tree,
// if its account is missing, we should offer him before in the parents sync" — and, between a gate on the parents
// card and the run inserting them itself: "Bring them along". A tree parent already comes along
// (sftkRecOnePassPlan); this is the same for a parent OUTSIDE the deployment: before the confirmation the page asks
// which records the ticked ones point at that the target does not have, by the SAME key the engine resolves the
// lookup by, and the run inserts those first.
// PURE. Records of these objects are never created by a run on its own: users, groups, record types and the like
// are set up in an org, not copied into it.
function sftkBringableParent(refObj) {
  const NO = new Set(['User', 'Group', 'Profile', 'UserRole', 'RecordType', 'Organization', 'BusinessHours', 'PermissionSet',
    'PermissionSetGroup', 'UserLicense', 'Network', 'Site', 'Folder', 'EmailTemplate', 'BrandTemplate', 'Document', 'CollaborationGroup',
    'CurrencyType', 'Holiday', 'Period', 'FiscalYearSettings', 'Territory2', 'Territory2Model', 'Territory2Type', 'ApexClass', 'Report',
    'Dashboard', 'ContentWorkspace', 'Calendar', 'Community', 'CallCenter', 'ExternalDataSource', 'NamedCredential', 'ConnectedApplication',
    'Pricebook2', 'DandBCompany']);
  return !!refObj && !NO.has(String(refObj));
}
// PURE. The steps in the order they are written: an object found deeper (a parent of a parent) goes in first.
//   found: Map(refObj → { ids: Set, level, neededBy: Map('Obj.Field' → n), by })
function sftkBringSteps(found) {
  return [...(found || new Map()).entries()]
    .filter(([, f]) => f && f.ids && f.ids.size)
    .sort((a, b) => (b[1].level - a[1].level) || a[0].localeCompare(b[0]))
    .map(([refObj, f]) => ({ refObj, ids: [...f.ids], level: f.level, by: f.by || 'Name',
      neededBy: [...f.neededBy.entries()].map(([k, n]) => ({ obj: k.split('.')[0], field: k.split('.').slice(1).join('.'), n })) }));
}
// legs: [{ objType, lookupResolutions, recordIds }] — what this run inserts, per object of the deployment.
// → { steps: [{ refObj, ids, level, by, neededBy: [{ obj, field, n }] }], notes: [string] }. Reads only.
async function sftkOutsideParentsPlan(profile, legs, treeObjs, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid) {
  const SFTK_BRING_MAX = 2000;         // records one run brings along in all
  const SFTK_BRING_CHECK_MAX = 10000;  // records of one object whose outside parents are looked up before the run
  const SFTK_BRING_DEPTH = 3;          // a parent, its parent, and the parent of that one
  const inTree = new Set(treeObjs || []);
  const piiPolicy = (profile && profile.piiPolicy && typeof profile.piiPolicy === 'object') ? profile.piiPolicy : null;
  const piiPolicyKeys = piiPolicy ? Object.keys(piiPolicy) : [];
  const piiSalt = piiPolicyKeys.length ? String(profile.piiSalt) : null;
  const found = new Map(), notes = [], refused = new Set(), descs = new Map();
  const say = t => { if (!notes.includes(t)) notes.push(t); };
  const descOf = async (orgUrl, sid, obj) => {
    const k = `${orgUrl}|${obj}`;
    if (!descs.has(k)) {
      let d = null;
      try { d = await sfRestGet(orgUrl, sid, `services/data/${API_VERSION}/sobjects/${obj}/describe`); } catch (_) { d = null; }
      descs.set(k, (d && !d.error && Array.isArray(d.fields)) ? d : null);
    }
    return descs.get(k);
  };
  const q = async (orgUrl, sid, soql) => {
    try { const r = await sfQueryAll(orgUrl, sid, soql, false); return (r && r.error) ? { error: String(r.error) } : { records: (r && r.records) || [] }; }
    catch (e) { return { error: (e && e.message) || String(e) }; }
  };
  const total = () => { let n = 0; for (const f of found.values()) n += f.ids.size; return n; };
  let queue = (Array.isArray(legs) ? legs : []).map(l => ({ objType: l && l.objType, lookupResolutions: l && l.lookupResolutions,
    ids: [...new Set(((l && l.recordIds) || []).filter(v => typeof v === 'string' && /^[a-zA-Z0-9]{15,18}$/.test(v)))] }))
    .filter(l => l.objType && l.ids.length);
  for (let level = 0; queue.length && level < SFTK_BRING_DEPTH; level++) {
    const next = new Map();   // refObj → Set of ids found at this level
    for (const leg of queue) {
      const d = await descOf(srcOrgUrl, srcSid, leg.objType);
      if (!d) continue;
      // the lookups exactly as the engine will resolve them in the call that writes these records
      const eff = sftkEffectiveLookupResolutions(leg.lookupResolutions, d.fields, level === 0 ? inTree : new Set([leg.objType]));
      const lks = Object.entries(eff).filter(([f, r]) => r && r.strategy === 'match' && r.matchField && r.matchObject
        && !inTree.has(r.matchObject) && r.matchObject !== leg.objType && sftkBringableParent(r.matchObject) && !refused.has(r.matchObject)
        && d.fields.some(x => x && x.name === f && x.createable !== false));
      if (!lks.length) continue;
      // (2026-12-15: asked only of an object that HAS a lookup to an object outside the deployment — 120,000
      // records with no such lookup got this warning for nothing)
      if (leg.ids.length > SFTK_BRING_CHECK_MAX) {
        say(`${leg.objType}: ${leg.ids.length.toLocaleString('en-US')} records are in this run — more than the ${SFTK_BRING_CHECK_MAX.toLocaleString('en-US')} whose parents outside the deployment are looked up before a run, so none is brought along for them. Deploy those parents first from "Start with parents first", or run the records in smaller selections.`);
        continue;
      }
      // which parents the records point at, per lookup
      const pointed = new Map(lks.map(([f]) => [f, new Map()]));   // field → Map(parent source id → records pointing at it)
      let readErr = '';
      for (let i = 0; i < leg.ids.length && !readErr; i += 200) {
        const r = await q(srcOrgUrl, srcSid, `SELECT Id, ${lks.map(([f]) => f).join(', ')} FROM ${leg.objType} WHERE Id IN (${leg.ids.slice(i, i + 200).map(x => `'${x}'`).join(',')})`);
        if (r.error) { readErr = r.error; break; }
        for (const rec of r.records) for (const [f] of lks) { const v = rec[f]; if (v && typeof v === 'string') pointed.get(f).set(v, (pointed.get(f).get(v) || 0) + 1); }
      }
      if (readErr) { say(`${leg.objType}: the parents outside the deployment could not be looked up (${readErr}), so none is brought along for it. Press the run again; if it stays, deploy those parents first from "Start with parents first".`); continue; }
      for (const [f, res] of lks) {
        const refObj = res.matchObject, parents = [...pointed.get(f).keys()];
        if (!parents.length || refused.has(refObj)) continue;
        const mFields = (Array.isArray(res.matchFields) && res.matchFields.filter(Boolean).length > 1) ? res.matchFields.filter(Boolean) : [res.matchField];
        const mLabel = mFields.join(' + ');
        const keyOf = r => {
          if (mFields.length === 1) return r[mFields[0]];
          const parts = [];
          for (const mf of mFields) { const v = r[mf]; if (v == null || v === '') return null; parts.push(String(v)); }
          return parts.join('\u001f');
        };
        // the key of each parent in the source
        let anchors = new Map(), firstVals = new Set(), err = '', noKey = 0;
        for (let i = 0; i < parents.length && !err; i += 200) {
          const r = await q(srcOrgUrl, srcSid, `SELECT Id, ${mFields.join(', ')} FROM ${refObj} WHERE Id IN (${parents.slice(i, i + 200).map(x => `'${x}'`).join(',')})`);
          if (r.error) { err = r.error; break; }
          for (const rec of r.records) { const k = keyOf(rec); if (k == null || k === '') noKey++; else { anchors.set(rec.Id, k); if (mFields.length > 1) firstVals.add(rec[mFields[0]]); } }
        }
        if (err) continue;   // the engine says the same of this lookup in its own note; nothing is brought for it
        if (noKey) say(`${refObj}: ${noKey} record(s) that ${leg.objType}.${f} points at have no ${mLabel}, so they cannot be told apart in the target and are not brought along — the lookup stays empty for them. Fill ${mLabel} on them in the source, or choose another field for ${refObj} under "matched by" in "Start with parents first".`);
        if (!anchors.size) continue;
        // a key the blending policy covers was written disguised: compare it disguised, as the engine does
        const anchorKey = piiPolicyKeys.find(k => mFields.some(mf => k.toLowerCase() === (refObj + '.' + mf).toLowerCase()));
        if (anchorKey) {
          const ad = mFields.length > 1 ? null : await descOf(srcOrgUrl, srcSid, refObj);
          const fd = ad ? (ad.fields.find(x => x && x.name && x.name.toLowerCase() === String(res.matchField).toLowerCase()) || null) : null;
          const masked = fd ? await sftkPiiMaskAnchorMap(anchors, piiPolicy[anchorKey], fd, piiSalt) : { map: null };
          if (!masked.map) { say(`${refObj}: data blending covers ${mLabel}, the field ${leg.objType}.${f} finds its parent by, and the blended value could not be compared here — no ${refObj} is brought along. Deploy ${refObj} first from "Start with parents first".`); continue; }
          // a parent marked as not blended was written with its real key: it is looked for by that one
          const plainP = typeof sftkPiiPlainOf === 'function' ? sftkPiiPlainOf(profile.piiPlain, sftkOrgKey(tgtOrgUrl)) : null;
          if (plainP) for (const [id, v] of anchors) if (plainP.has(String(id))) masked.map.set(id, v);
          anchors = masked.map;
        }
        // which of those keys the target holds
        const vals = mFields.length > 1 ? [...firstVals].filter(v => v != null && v !== '') : [...new Set(anchors.values())];
        const tgtKeys = new Set(), dup = new Set();
        for (let i = 0; i < vals.length && !err; i += 100) {
          const list = vals.slice(i, i + 100).map(v => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(',');
          const r = await q(tgtOrgUrl, tgtSid, `SELECT Id, ${mFields.join(', ')} FROM ${refObj} WHERE ${mFields[0]} IN (${list})`);
          if (r.error) { err = r.error; break; }
          for (const rec of r.records) { const k = keyOf(rec); if (k == null) continue; if (tgtKeys.has(k)) dup.add(k); tgtKeys.add(k); }
        }
        if (err) continue;
        void dup;   // a key the target holds twice is not missing: the engine leaves that lookup empty and says why
        const missing = [...anchors.entries()].filter(([, k]) => !tgtKeys.has(k)).map(([id]) => id);
        if (!missing.length) continue;
        const have = found.get(refObj);
        const fresh = missing.filter(id => !(have && have.ids.has(id)));
        if (fresh.length) {
          const td = await descOf(tgtOrgUrl, tgtSid, refObj);
          if (!td || td.createable === false) {
            refused.add(refObj); found.delete(refObj);
            say(`${refObj}: ${missing.length} record(s) that ${leg.objType}.${f} points at are not in the target, and ${td ? `this user cannot create ${refObj} there` : `${refObj} could not be read there`} — they are not brought along and the lookup stays empty. ${td ? `Ask for the permission to create ${refObj} in the target, or create them there by hand.` : `Check that ${refObj} exists in the target and that this user may read it.`}`);
            continue;
          }
          if (total() + fresh.length > SFTK_BRING_MAX) {
            refused.add(refObj); found.delete(refObj);
            say(`${refObj}: ${missing.length.toLocaleString('en-US')} record(s) that ${leg.objType}.${f} points at are not in the target — with them this run would bring along more than ${SFTK_BRING_MAX.toLocaleString('en-US')} records, so no ${refObj} is brought along and the lookup stays empty. Deploy ${refObj} first from "Start with parents first", then run this again.`);
            continue;
          }
        }
        const slot = have || { ids: new Set(), level: level + 1, neededBy: new Map(), by: mLabel };
        slot.level = Math.max(slot.level, level + 1);
        const nk = `${leg.objType}.${f}`;
        slot.neededBy.set(nk, (slot.neededBy.get(nk) || 0) + missing.reduce((t, id) => t + (pointed.get(f).get(id) || 0), 0));
        for (const id of fresh) { slot.ids.add(id); if (!next.has(refObj)) next.set(refObj, new Set()); next.get(refObj).add(id); }
        found.set(refObj, slot);
      }
    }
    queue = [...next.entries()].filter(([o]) => found.has(o)).map(([objType, ids]) => ({ objType, lookupResolutions: null, ids: [...ids] }));
  }
  return { steps: sftkBringSteps(found), notes };
}

// One ledger per multi-step run (a Deploy run = several engine calls): the
// shared srcId→tgtId map and the lookups still waiting for a record a LATER
// step may create. Closed by the page when the run ends (SF_RUN_LEDGER_CLOSE)
// — live run 2026-09-22: a child Case and its parent Case were inserted by
// two steps of one run and never linked.
// (kept on the global so the test extractor, which pulls functions only, sees the same store)
function _runLedgerStore() { const g = (typeof globalThis === 'object') ? globalThis : self; if (!g.__sftkRunLedgers) g.__sftkRunLedgers = new Map(); return g.__sftkRunLedgers; }
function _runLedger(runId) { const m = _runLedgerStore(); if (!m.has(runId)) m.set(runId, { idMap: {}, lateRefs: [], at: Date.now() }); return m.get(runId); }
function _runLedgerClose(runId) {
  const m = _runLedgerStore(); const l = m.get(runId); m.delete(runId);
  if (!l) return { unresolved: [], idMapSize: 0 };
  const by = new Map();
  for (const it of l.lateRefs) { if (it.tgtId) continue; const k = `${it.objType}|${it.tgtField}|${it.refObj}`; by.set(k, (by.get(k) || 0) + 1); }
  return { unresolved: [...by].map(([k, n]) => { const [objType, field, refObj] = k.split('|'); return { objType, field, refObj, n }; }), idMapSize: Object.keys(l.idMap).length, ...(l.stopped ? { stopped: true } : {}) };
}
// Lookups a STOPPED run left waiting (release review 2026-12-19: Pause dropped them without a word, and Continue, a
// run of its own, never connected them). They are kept in storage per deployment and target, each with the target id
// of the record to fill, and join the waiting lookups of the next real run of that deployment. Written when a run
// stops — the page may be gone by then — and again when the page closes the ledger.
function sftkLateWaitKey(profileId, tgtOrgUrl) { return profileId ? `${profileId}|${sftkOrgKey(tgtOrgUrl)}` : ''; }
// PURE. What a ledger leaves for the next run: the lookups whose own record IS in the target. A run that reached its
// end said its own ones (they are not kept); the ones it was handed and could not connect wait on.
function sftkLateWaitRows(l) {
  const out = [];
  for (const d of ((l && l.lateRefs) || [])) {
    const tgtId = d.tgtId || (l.stopped ? l.idMap[d.srcId] : '');
    if (tgtId && out.length < 50000) out.push({ objType: d.objType, srcId: d.srcId, tgtId, tgtField: d.tgtField, srcVal: d.srcVal, refObj: d.refObj });
  }
  return out;
}
async function _lateWaitSave(l) {
  if (!l || !l.waitKey) return;
  try {
    const all = (await chrome.storage.local.get('sftk_late_wait')).sftk_late_wait || {};
    const rows = sftkLateWaitRows(l), old = Date.now() - 60 * 86400000;
    for (const k of Object.keys(all)) if (!all[k] || !(all[k].at > old)) delete all[k];
    if (!rows.length && !all[l.waitKey]) return;
    if (rows.length) all[l.waitKey] = { at: Date.now(), refs: rows }; else delete all[l.waitKey];
    await chrome.storage.local.set({ sftk_late_wait: all });
  } catch (_) { /* storage not readable: the run's own lines still say what is empty */ }
}
// The page opens the ledger of a Deploy run with what its scan knows: known = the source id → target id of the records
// that are in both orgs (a lookup at one of them is filled with exactly that record), treeObjs = every object of the
// deployment (one engine call sees only its own part of the tree).
async function _runLedgerSeed(m) {
  const l = _runLedger(String(m.runId));
  l.known = Object.assign(Object.create(null), m.known || {});
  l.treeObjs = Array.isArray(m.treeObjs) ? m.treeObjs : [];
  if (m.probe) return { known: Object.keys(l.known).length, waiting: 0 };
  l.waitKey = sftkLateWaitKey(m.profileId, m.tgtOrgUrl);
  let refs = [];
  try { const x = ((await chrome.storage.local.get('sftk_late_wait')).sftk_late_wait || {})[l.waitKey]; refs = (x && x.refs) || []; } catch (_) { /* none */ }
  l.lateRefs.push(...refs);
  return { known: Object.keys(l.known).length, waiting: refs.length };
}

// PURE. Vanilla Salesforce rules the payload must honour or the insert dies
// for every row. Returns the fields dropped (for the note). Line items
// (OpportunityLineItem, OrderItem, QuoteLineItem, WorkOrderLineItem): Salesforce
// takes UnitPrice OR TotalPrice, never both — a copied row has both (TotalPrice
// is computed from UnitPrice × Quantity), so TotalPrice goes.
function sftkVanillaPayloadRules(objType, payload) {
  const dropped = [];
  if (/LineItem$|^OrderItem$/.test(String(objType)) && payload && payload.UnitPrice != null && payload.TotalPrice != null) { delete payload.TotalPrice; dropped.push('TotalPrice'); }
  return dropped;
}

// Duplicate rules (live run 2026-09-22: a fuzzy name rule blocked 100 of 300
// Accounts — "Use one of these records?"). One run at a time in this worker,
// so a run-scoped flag is enough; the writers add Salesforce's header.
// The duplicate-rule header for one write. __sftkRunDupBypassObjs (the ⏸ panel,
// 2026-11-08) narrows the bypass to the objects the user ticked; null = every
// object (the choice before the panel, and when the rules could not be listed).
function _runDupHeaders(objType, dup) {
  if (dup) return sftkDupHeadersExplicit(objType, dup);   // a page-side write states its own choice (below)
  if (!globalThis.__sftkRunDupBypass) return {};
  const objs = globalThis.__sftkRunDupBypassObjs;
  if (objs && objType && !objs.has(objType)) return {};
  return { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' };
}
// The same header from an EXPLICIT choice (2026-11-15). A Deploy-page run is
// several engine legs plus page-side SF_COLLECTIONS_UPDATE writes made
// between and after them (overwrite of drifted records, the child relink).
// Since the run-scoped flag ends with each leg (2026-11-14), those updates
// carry the user's choice in the message itself: dup = { bypass, objects } —
// objects null = every object. Never read from the worker flag, so another
// tab's run cannot lend its bypass to this write.
function sftkDupHeadersExplicit(objType, dup) {
  if (!dup || dup.bypass !== true) return {};
  if (Array.isArray(dup.objects) && !(objType && dup.objects.includes(objType))) return {};
  return { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' };
}
function _runDupBypassFor(objType) {
  if (!globalThis.__sftkRunDupBypass) return false;
  const objs = globalThis.__sftkRunDupBypassObjs;
  return !objs || !objType || objs.has(objType);
}

// ═══════════════════════════════════════════════════════════════════════════
// 🧪 DRY RUN — a real write that Salesforce rolls back (1.1)
// ═══════════════════════════════════════════════════════════════════════════
// The old dry run was a second, hand-written copy of the engine's rules and
// could never see validation rules, triggers or duplicate rules (they fire
// on real writes only) — "dry run passes, real run fails". This one sends
// the REAL payloads, built by executeProfileTransfer's own builder, in ONE
// composite request with allOrNone:true and a poison subrequest at the end
// that always fails, so Salesforce evaluates every record — rules, triggers,
// duplicate rules — and then rolls the whole transaction back. Verified by
// CLI on a real org (docs/deploy-merge-parity.md §A): 0 records persisted.
//
// Facts the parser relies on (observed, not assumed):
//   · the FIRST subrequest that contains a failed record keeps its full
//     per-record body; every other subrequest reports PROCESSING_HALTED —
//     so errors surface one level at a time, and the engine re-sends without
//     the refused records (and their children) until every level has spoken;
//   · a child is evaluated against a parent created in the same request:
//     `"AccountId": "@{n0[3].id}"` references row 3 of subrequest n0;
//   · when nothing fails, only the poison fails → everything else passed.
// Pure helpers, column-0, so test/extract.mjs can drive them without a DOM.
// A function, not consts: test/extract.mjs materializes functions only.
// Source record types → the target's, by API name WITH the namespace (hunt 2026-12-19). RecordType.DeveloperName has no
// prefix, so the org's own "Partner" and a package's "ns__Partner" on one object answer the same name; matched by it
// alone, whichever row was read last won and records got the other record type without a word. A source record type
// with no exact match takes the one record type of that bare name when there is exactly one; two or more are never
// guessed between. srcRows / tgtRows: [{ Id, DeveloperName, NamespacePrefix }]. → { map: { srcId: tgtId|null },
// unmatched: [name] }. The same function is in background.js and studio-reconcile.js (a test holds them together). PURE.
function sftkRecordTypeMap(srcRows, tgtRows) {
  const full = r => ((r.NamespacePrefix ? r.NamespacePrefix + '__' : '') + r.DeveloperName).toLowerCase();
  const exact = new Map(), bare = new Map();
  for (const r of (tgtRows || [])) {
    exact.set(full(r), r.Id);
    const b = String(r.DeveloperName).toLowerCase();
    bare.set(b, (bare.get(b) || []).concat(r.Id));
  }
  const map = {}, unmatched = [];
  for (const r of (srcRows || [])) {
    const same = bare.get(String(r.DeveloperName).toLowerCase()) || [];
    map[r.Id] = exact.get(full(r)) || (same.length === 1 ? same[0] : null);
    if (!map[r.Id]) unmatched.push((r.NamespacePrefix ? r.NamespacePrefix + '__' : '') + r.DeveloperName);
  }
  return { map, unmatched };
}
function sftkProbeLimits(all) {
  return { sample: 200,      // records per object (one Collections subrequest)
           maxSubs: 5,       // a composite takes 25 subrequests, but only 5 of them may be sObject Collections (or query) operations — every object level is one. The poison is a plain sObject POST and does not count. (Salesforce's documented limit; a 6-level request is refused whole with HTTP 400.)
           maxRounds: 8,     // one level of errors per round; a tree is rarely deeper
           // rolled-back transactions per dry run: 25 × 200 = up to 5,000 records of an object (owner 2026-11-27: "why
           // only 200 records?"). 250 × 200 = 50,000, what a run writes, when the owner of the run asks for every
           // selected record (profile.probeAll — owner 2026-11-30: "Can dry run support 100k records as well?").
           maxWindows: all === true ? 500 : 25 };   // 500 x 200 = 100,000 (owner 2026-11-30: "Can we try 100k records?")
}

// A stable token for "the id this record WOULD get": keyed by the SOURCE id,
// never by position, so removing a refused row from a subrequest shifts no
// one else's reference. "@{n3[#001…].id}" is resolved to Salesforce's own
// "@{n3[17].id}" right before sending; the # keeps the two apart.
function sftkProbeToken(ref, srcId) { return `@{${ref}[#${srcId}].id}`; }
function sftkProbeParseToken(v) {
  const m = typeof v === 'string' ? /^@\{(n\d+)\[#([A-Za-z0-9]+)\]\.id\}$/.exec(v) : null;
  return m ? { ref: m[1], srcId: m[2] } : null;
}

// The record that always fails: an Account with no Name (REQUIRED_FIELD_MISSING).
// A poison must be a VALID body that fails a rule — an empty {} makes the whole
// composite fail to parse (JSON_PARSER_ERROR) and nothing is evaluated.
function sftkProbePoison() {
  return { Description: 'Admin Toolkit dry run — this record is never written; it makes Salesforce roll the transaction back' };
}

// One round's composite body. subs: [{ ref, objType, upsertField|null,
// rows: [{ srcId, payload }] }] — rows already filtered to what this round
// sends. Tokens in payloads resolve to positions here; a token that points at
// a row no longer in the round means "parent refused" — the caller removed
// those rows already (sftkProbeCascade), so an unresolved token is a bug and
// is left as-is for Salesforce to refuse loudly.
// bypassFor(objType) → true when the user chose to bypass duplicate rules for
// that object. The header then rides on THAT subrequest only (httpHeaders),
// exactly as the real run sends it per object — never on the outer request,
// where an unticked object would inherit it. The poison never carries it.
function sftkProbeCompositeBody(subs, apiVersion, bypassFor) {
  const posOf = new Map();   // ref → Map(srcId → index)
  for (const s of subs) posOf.set(s.ref, new Map(s.rows.map((r, i) => [r.srcId, i])));
  const resolve = (p) => {
    const out = {};
    for (const [k, v] of Object.entries(p)) {
      const t = sftkProbeParseToken(v);
      if (t) {
        const i = posOf.get(t.ref) ? posOf.get(t.ref).get(t.srcId) : undefined;
        out[k] = (i === undefined) ? v : `@{${t.ref}[${i}].id}`;
      } else out[k] = v;
    }
    return out;
  };
  const compositeRequest = subs.map(s => ({
    method: s.upsertField ? 'PATCH' : 'POST',
    url: s.upsertField
      ? `/services/data/${apiVersion}/composite/sobjects/${s.objType}/${s.upsertField}`
      : `/services/data/${apiVersion}/composite/sobjects`,
    referenceId: s.ref,
    ...((typeof bypassFor === 'function' && bypassFor(s.objType) === true) ? { httpHeaders: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' } } : {}),
    body: { allOrNone: false, records: s.rows.map(r => ({ attributes: { type: s.objType }, ...resolve(r.payload) })) },
  }));
  compositeRequest.push({ method: 'POST', url: `/services/data/${apiVersion}/sobjects/Account`, referenceId: 'poison', body: sftkProbePoison() });
  return { allOrNone: true, compositeRequest };
}

// Read one round's answer. Returns per sub: state 'passed' (every row would be
// written) · 'failing' (this is the sub Salesforce stopped at; rows carry
// per-record verdicts) · 'halted' (not evaluated this round) · 'error' (the
// whole subrequest was refused — a bad field, an unsupported resource); plus
// the poison's verdict and any id that looks PERSISTED (success:true with a
// real id and no rollback — must never happen; the caller checks the org).
function sftkProbeParseRound(subs, resp) {
  const items = (resp && Array.isArray(resp.compositeResponse)) ? resp.compositeResponse : [];
  const byRef = new Map(items.map(it => [it && it.referenceId, it]));
  const isHalted = b => Array.isArray(b) && b.length > 0 && b.every(x => x && x.errorCode === 'PROCESSING_HALTED');
  const isSaveResults = b => Array.isArray(b) && b.length > 0 && b.every(x => x && typeof x.success === 'boolean');
  // `persisted` is what the caller re-reads and DELETES, so it holds only ids
  // the dry run itself may have created. An upsert row that matched a record
  // already in the target answers success:true with THAT record's id
  // (created:false): it goes to `updated`, which is reported and never deleted.
  // An upsert answer that does not say created:true is treated the same way —
  // an id whose origin is unknown is not ours to delete.
  const out = { subs: [], poisonFailed: null, persisted: [], updated: [] };
  for (const s of subs) {
    const it = byRef.get(s.ref);
    const body = it ? it.body : undefined;
    const r = { ref: s.ref, objType: s.objType, state: 'halted', rows: [], error: null };
    if (!it) { r.state = 'error'; r.error = 'no answer for this subrequest'; }
    else if (isHalted(body)) r.state = 'halted';
    else if (isSaveResults(body)) {
      r.rows = body.map((x, i) => {
        const srcId = s.rows[i] && s.rows[i].srcId;
        if (x.success) {
          if (x.id && !/^@/.test(String(x.id))) (s.upsertField && x.created !== true ? out.updated : out.persisted).push({ objType: s.objType, id: x.id, srcId });
          return { i, srcId, state: 'ok' };
        }
        const errs = Array.isArray(x.errors) ? x.errors : [];
        if (errs.some(e => e && e.statusCode === 'ALL_OR_NONE_OPERATION_ROLLED_BACK')) return { i, srcId, state: 'ok' };
        return { i, srcId, state: 'refused', errors: errs };
      });
      r.state = r.rows.some(x => x.state === 'refused') ? 'failing' : 'passed';
    }
    else if (Array.isArray(body) && body.length && body[0] && body[0].errorCode) { r.state = 'error'; r.error = body.map(b => b.message || b.errorCode).join('; '); }
    else if (it.httpStatusCode >= 200 && it.httpStatusCode < 300) r.state = 'passed';
    else { r.state = 'error'; r.error = `HTTP ${it.httpStatusCode}`; }
    out.subs.push(r);
  }
  const p = byRef.get('poison');
  if (p) {
    const b = p.body;
    out.poisonFailed = !(p.httpStatusCode >= 200 && p.httpStatusCode < 300);
    if (!out.poisonFailed && b && b.id) out.persisted.push({ objType: 'Account', id: b.id, srcId: null, poison: true });
  }
  return out;
}

// PURE. The records a duplicate rule names in its refusal (2026-12-14: the fix offers of a refusal card). A Collections
// call answers DUPLICATES_DETECTED with the rule's message alone; the answer for ONE record (POST /sobjects/<object>)
// carries the rule's own result, under "duplicateResut" as Salesforce spells it there, or "duplicateResult".
// errors: the error list of one record. obj: the object written; a named record of another object (a Lead taken for a
// Contact) is counted in `other`, never listed: the record cannot be paired with it.
// → { ids: [target ids, at most 10], allowSave: true (the rule alerts) | false (it blocks) | null (not said), rule, other }
function sftkDupNamed(errors, obj) {
  const out = { ids: [], allowSave: null, rule: '', other: 0 };
  const idOk = id => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(String(id || ''));
  for (const e of (Array.isArray(errors) ? errors : [])) {
    const d = e && (e.duplicateResult || e.duplicateResut);
    if (!d || typeof d !== 'object' || (e.statusCode || e.errorCode) !== 'DUPLICATES_DETECTED') continue;
    // two rules on one record: one that blocks decides
    if (typeof d.allowSave === 'boolean') out.allowSave = (out.allowSave === false || d.allowSave === false) ? false : true;
    if (!out.rule && d.duplicateRule) out.rule = String(d.duplicateRule);
    for (const m of (Array.isArray(d.matchResults) ? d.matchResults : [])) {
      for (const r of ((m && Array.isArray(m.matchRecords)) ? m.matchRecords : [])) {
        const rec = r && r.record, id = rec && rec.Id;
        if (!idOk(id)) continue;
        const type = String((rec.attributes && rec.attributes.type) || m.entityType || '');
        if (obj && type && type !== obj) { out.other++; continue; }
        if (!out.ids.includes(String(id)) && out.ids.length < 10) out.ids.push(String(id));
      }
    }
  }
  return out;
}
// PURE. The question "which record does the duplicate rule take this one for?": the record alone, as a plain insert,
// with the record that always fails after it, so nothing is kept. bypass: the run sends the duplicate-rule header for
// this object, so the question carries it too and the answer is the one the run gets. No rule is touched.
function sftkProbeDupAskBody(objType, payload, apiVersion, bypass) {
  return { allOrNone: true, compositeRequest: [
    { method: 'POST', url: `/services/data/${apiVersion}/sobjects/${objType}`, referenceId: 'ask',
      ...(bypass === true ? { httpHeaders: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' } } : {}), body: { ...(payload || {}) } },
    { method: 'POST', url: `/services/data/${apiVersion}/sobjects/Account`, referenceId: 'poison', body: sftkProbePoison() },
  ] };
}
// PURE. Its answer → { named: sftkDupNamed(...) | null (Salesforce named nothing), persisted: [{ objType, id }] }.
// persisted: the record that always fails was accepted, so the call was not rolled back; the caller's check of the
// org deletes what it lists.
function sftkProbeDupAskParse(resp, objType) {
  const items = (resp && Array.isArray(resp.compositeResponse)) ? resp.compositeResponse : [];
  const of = ref => items.find(it => it && it.referenceId === ref);
  const ok = it => !!it && it.httpStatusCode >= 200 && it.httpStatusCode < 300;
  const ask = of('ask'), poison = of('poison');
  const out = { named: null, persisted: [] };
  if (ask && Array.isArray(ask.body)) { const n = sftkDupNamed(ask.body, objType); if (n.ids.length || n.other || n.allowSave !== null) out.named = n; }
  if (ok(poison) && poison.body && poison.body.id) out.persisted.push({ objType: 'Account', id: poison.body.id, srcId: null, poison: true });
  // an id answered for the record itself is handed over whatever the poison says, as a round does (sftkProbeParseRound):
  // the check of the org re-reads it, and deletes it only when it is there
  if (ok(ask) && ask.body && ask.body.id && !/^@/.test(String(ask.body.id))) out.persisted.push({ objType, id: ask.body.id, srcId: null });
  return out;
}

// Rows that reference a removed row (by token) are removed too, transitively —
// a child whose parent would be refused is never written in a real run either
// ("nothing is inserted without its parent"). Mutates subs[].rows; returns the
// rows dropped by the cascade per ref (the directly removed ones are the
// caller's own list).
function sftkProbeCascade(subs, removedByRef) {
  const removed = new Map();   // ref → Set(srcId)
  for (const [ref, set] of Object.entries(removedByRef || {})) removed.set(ref, new Set(set));
  const dropped = {};
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of subs) {
      const keep = [];
      for (const row of s.rows) {
        let gone = !!(removed.get(s.ref) && removed.get(s.ref).has(row.srcId));
        if (!gone) {
          for (const v of Object.values(row.payload)) {
            const t = sftkProbeParseToken(v);
            if (t && removed.get(t.ref) && removed.get(t.ref).has(t.srcId)) { gone = true; break; }
          }
          if (gone) {
            if (!removed.has(s.ref)) removed.set(s.ref, new Set());
            removed.get(s.ref).add(row.srcId);
            (dropped[s.ref] = dropped[s.ref] || []).push(row.srcId);
            changed = true;
          }
        }
        if (!gone) keep.push(row);
      }
      s.rows = keep;
    }
  }
  return dropped;
}

// Duplicates INSIDE the run (owner 2026-11-29: "dry run said only 4 records would fail but a lot more failed" — a real
// run at batch size 1 refused 9, five more of them duplicates of records the same run had just written). Measured on
// npc2 the same day, in rolled-back transactions: two matching records sent in ONE Collections call are not compared
// with each other; sent in TWO calls of the same transaction, the second is refused with DUPLICATES_DETECTED. A real
// run writes in batches, so a record meets the duplicate rules against every EARLIER batch — and the dry run, which
// sends an object as one call, never did. This deals the records that passed into calls that stand for the real
// run's batches. PURE.
//   idxs   the place of each record in the run's own order (ascending) — its real batch is floor(idx / batchSize)
//   groups how many Collections calls one transaction has left for this object (5 minus its parent levels)
//   → { take, parts }: the first `take` records are checked; parts[p][i] = the call record i goes in, in pass p.
//     Batches ≤ groups: one pass, a call per batch — the real run exactly. More batches: one pass per base-`groups`
//     digit of the batch number, so any two batches sit in different calls in at least one pass.
function sftkProbeDupeParts(idxs, batchSize, groups, perCall) {
  const b = Math.max(1, Number(batchSize) || 1), G = Math.max(0, Number(groups) || 0), cap = Math.max(1, Number(perCall) || 200);
  const list = (idxs || []).slice();
  if (G < 2 || list.length < 2) return { take: 0, parts: [] };
  const build = take => {
    const units = new Map();
    for (const x of list.slice(0, take)) { const u = Math.floor(x / b); if (!units.has(u)) units.set(u, units.size); }
    if (units.size < 2) return { take, parts: [] };   // one real batch: Salesforce compares none of them with each other
    const r = list.slice(0, take).map(x => units.get(Math.floor(x / b)));
    const parts = [];
    if (units.size <= G) parts.push(r);
    else for (let pow = 1; pow < units.size; pow *= G) parts.push(r.map(x => Math.floor(x / pow) % G));
    return { take, parts };
  };
  // one call holds `perCall` records: take everything when every call of every pass fits, else the most that does
  const fits = p => p.parts.every(part => { const n = {}; for (const g of part) n[g] = (n[g] || 0) + 1; return Object.values(n).every(v => v <= cap); });
  for (const take of [list.length, Math.min(list.length, cap * G), Math.min(list.length, cap)]) { const p = build(take); if (fits(p)) return p; }
  return { take: 0, parts: [] };
}

// EVERY selected record, not the first 200 (owner 2026-11-27: "why only 200 records?"). One rolled-back transaction
// holds `size` records per object level, so the rows are dealt into several transactions ("windows"). A row is
// never sent without the rows of this run it points at: its parents travel with it, also when they were judged in
// an earlier window already (they are rolled back each time, so sending them again writes nothing). PURE.
//   subs: [{ ref, objType, upsertField, rows: [{ srcId, payload }] }], parents before children
//   → { windows: [ subs-shaped, same refs, a subset of the rows ], left: { ref: [srcId] } } — left = rows that no
//     window took (the window count ran out, or a row whose own parents exceed one window).
// maxSubs (2026-12-11, owner: "we need to dry run all the child objects as well"): one transaction takes that many
// object levels (sObject Collections subrequests). A deployment of more objects was refused whole ("nothing was
// checked"); a window now holds rows of at most maxSubs objects and the other objects go in later windows, each
// with the parents its rows point at. Only a row whose OWN chain of parents spans more than maxSubs objects fits
// no transaction: those come back in `deep` (a part of `left`), named, and everything above them is still checked.
function sftkProbeWindows(subs, size, maxWindows, maxSubs) {
  const cap = Number(maxSubs) > 0 ? Number(maxSubs) : 0;
  const order = [], byKey = new Map();
  for (const s of (subs || [])) for (const row of s.rows) {
    const e = { ref: s.ref, row, key: s.ref + '#' + row.srcId, parents: [] };
    for (const v of Object.values(row.payload || {})) { const t = sftkProbeParseToken(v); if (t) e.parents.push(t.ref + '#' + t.srcId); }
    order.push(e); byKey.set(e.key, e);
  }
  const closure = e => {
    const out = [], seen = new Set(), st = [e];
    while (st.length) { const x = st.pop(); if (!x || seen.has(x.key)) continue; seen.add(x.key); out.push(x); for (const p of x.parents) st.push(byKey.get(p)); }
    return out;
  };
  const covered = new Set(), windows = [];
  let pending = order;
  while (pending.length && windows.length < maxWindows) {
    const inWin = new Set(), count = {};
    let took = 0;
    for (const e of pending) {
      if (covered.has(e.key)) continue;
      const add = closure(e).filter(x => !inWin.has(x.key));
      const need = {};
      for (const x of add) need[x.ref] = (need[x.ref] || 0) + 1;
      if (Object.keys(need).some(r => (count[r] || 0) + need[r] > size)) continue;
      if (cap && Object.keys(count).length + Object.keys(need).filter(r => !count[r]).length > cap) continue;
      for (const x of add) { inWin.add(x.key); count[x.ref] = (count[x.ref] || 0) + 1; covered.add(x.key); }
      took++;
    }
    if (!took) break;
    windows.push(subs.map(s => ({ ref: s.ref, objType: s.objType, upsertField: s.upsertField, rows: s.rows.filter(r => inWin.has(s.ref + '#' + r.srcId)) })));
    pending = pending.filter(e => !covered.has(e.key));
  }
  const left = {};
  for (const e of pending) if (!covered.has(e.key)) (left[e.ref] = left[e.ref] || []).push(e.row.srcId);
  if (!cap) return { windows, left };
  const deep = {};
  for (const e of pending) if (!covered.has(e.key) && new Set(closure(e).map(x => x.ref)).size > cap) (deep[e.ref] = deep[e.ref] || []).push(e.row.srcId);
  return { windows, left, deep };
}

// A verdict of its own for every record a dry run did not send (owner 2026-11-29: "we need to dry run all the child
// objects as well"). The children of a refused parent were a count ("3 not checked"); each now says which parent,
// why it was refused and what to do. PURE.
//   subs: [{ ref, objType, rows: [{ srcId, payload, label }], earlier: [srcId] }] · verdict: Map(ref → Map(srcId →
//   { state, errors })) · maxSubs: the object levels one transaction takes (for the wording of 'deep')
//   → { ref: { srcId: text } } for the rows whose state is 'cascade' or 'deep'
function sftkProbeChildVerdicts(subs, verdict, maxSubs) {
  const list = subs || [], out = {};
  const subOf = new Map(list.map(s => [s.ref, s]));
  const rowOf = new Map(list.map(s => [s.ref, new Map((s.rows || []).map(r => [r.srcId, r]))]));
  const stateOf = (ref, id) => ((verdict && verdict.get(ref) && verdict.get(ref).get(id)) || {});
  const name = (ref, id) => { const r = rowOf.get(ref) && rowOf.get(ref).get(id); return `${subOf.get(ref).objType} ${(r && r.label) || ((subOf.get(ref).earlierLabel || {})[id]) || id}`; };
  const reason = v => { const t = ((v && v.errors) || []).map(e => e && (e.message || e.statusCode)).filter(Boolean).join('; ').replace(/\s+/g, ' '); return t ? (t.length > 240 ? t.slice(0, 240) + '…' : t) : 'Salesforce gave no reason'; };
  // the record above this one that keeps it out: refused itself, or written by an earlier step and rolled back
  const cause = (row, seen) => {
    for (const val of Object.values((row && row.payload) || {})) {
      const t = sftkProbeParseToken(val);
      if (!t || !subOf.has(t.ref)) continue;
      const key = t.ref + '#' + t.srcId;
      if (seen.has(key)) continue;
      seen.add(key);
      if ((subOf.get(t.ref).earlier || []).includes(t.srcId)) return { kind: 'earlier', ref: t.ref, id: t.srcId };
      const v = stateOf(t.ref, t.srcId);
      if (v.state === 'refused') return { kind: 'refused', ref: t.ref, id: t.srcId, v };
      if (v.state === 'cascade') {
        const up = cause(rowOf.get(t.ref) && rowOf.get(t.ref).get(t.srcId), seen);
        if (up) return { ...up, via: { ref: t.ref, id: t.srcId } };
      }
    }
    return null;
  };
  for (const s of list) for (const row of (s.rows || [])) {
    const st = stateOf(s.ref, row.srcId).state;
    let text = '';
    if (st === 'deep') text = `not checked: with its parents it spans more than ${Number(maxSubs) || 5} object levels, the most Salesforce takes in one rolled-back transaction — deploy the upper levels first (a parent already in the target is not a level), then check again`;
    else if (st === 'cascade') {
      const c = cause(row, new Set());
      if (!c) text = 'not sent: a record it points at would not be written in this run — see the refused records of the objects above it, fix them and check again';
      else if (c.kind === 'earlier') text = `not checked: its parent ${name(c.ref, c.id)} points at a record an earlier step of this run writes, and a dry run rolls that record back — deploy that record first, then check again`;
      else if (c.via) text = `not sent: its parent ${name(c.via.ref, c.via.id)} was not sent either, because ${name(c.ref, c.id)} above it was refused (${reason(c.v)}) — fix ${name(c.ref, c.id)} and check again`;
      else text = `not sent: its parent ${name(c.ref, c.id)} was refused (${reason(c.v)}) — fix the parent and check again`;
    }
    // no transaction took it (review 2026-12-11): the count of transactions ran out, or its parents alone fill one
    else if (st === 'unreached' && stateOf(s.ref, row.srcId).left) text = 'not checked: it did not fit the rolled-back transactions one dry run sends — dry-run fewer records or fewer objects at a time, then check again';
    if (text) (out[s.ref] = out[s.ref] || {})[row.srcId] = text;
  }
  // the rows set aside themselves (they are not in rows): review 2026-12-11, they were a count and no record was named
  for (const s of list) for (const id of (s.earlier || [])) (out[s.ref] = out[s.ref] || {})[id] = 'not checked: it points at a record an earlier step of this run writes, and a dry run rolls that record back, so there is no id to point at — deploy that record first, then check again';
  return out;
}

// A child-first record is inserted BEFORE its parent and linked to it afterwards, so a dry run sends it without
// that link: its verdict says so (owner 2026-11-29). PURE. '' when the node is not child-first.
function sftkProbeNoLinkNote(node) {
  if (!node || node.insertOrder !== 'childFirst' || !node.field) return '';
  return `checked without its parent link (${node.field}): a child-first record is inserted before its parent and linked afterwards, and a dry run rolls the insert back before that link is written. To have the link checked, set this object to parent first in the deployment and run the dry run again`;
}

// The verdict of a whole dry run: 'success' = every probed record would be
// written and nothing else went wrong; 'partial' = some refused or unreached;
// 'failed' = nothing would be written, or the probe itself could not run.
// PURE. The run's lines mark a note with ℹ and a warning with ⚠; the words Salesforce answers with are the org's own
// (a validation rule's message may open with either sign), and a refusal read as a note left a run with refused
// records as a success (hunt 2026-12-19). The org's words go into a line without those two signs.
function sftkOrgWords(m) {
  return String(m == null ? '' : m).replace(/[ℹ⚠]\uFE0F?\s*/g, '').trim();
}
// PURE. Is this line one of the engine's notes: the ℹ mark opens it, or follows the object's name ("Account: ℹ ...").
function sftkIsNoteLine(e) {
  const s = String(e == null ? '' : e);
  return /^\s*ℹ/.test(s) || /^[^:\n]{1,80}: ℹ /.test(s);
}
function sftkProbeStatus(probe, errors) {
  const by = (probe && probe.byObj) || {};
  const objs = Object.values(by);
  const would = objs.reduce((t, a) => t + (a.wouldWrite || 0), 0);
  const bad = objs.reduce((t, a) => t + (a.refused || 0) + (a.cascade || 0) + (a.unreached || 0) + (a.earlier || 0) + (a.deep || 0), 0);
  // per-record refusals are already in `bad` (one error line each, counted
  // in refusedLines); anything else without the ℹ mark is a hard error
  const hard = Math.max(0, (errors || []).filter(e => !(typeof sftkIsNoteLine === 'function' ? sftkIsNoteLine(e) : String(e).includes('ℹ'))).length - ((probe && probe.refusedLines) || 0));
  const refused = objs.reduce((t, a) => t + (a.refused || 0), 0);
  if (probe && (probe.persistedFound || (Array.isArray(probe.updatedExisting) && probe.updatedExisting.length))) return 'failed';
  if (!objs.length) return hard ? 'failed' : 'success';
  if (bad === 0 && hard === 0) return 'success';
  // nothing would be written AND something was refused (or broke): failed;
  // rows merely set aside (a parent refused, an earlier step) make it partial
  if (would === 0 && (refused > 0 || hard > 0)) return 'failed';
  return 'partial';
}

// POST /composite — the one call a dry run round makes. The duplicate-rule
// bypass is NOT sent here: one outer header would cover every object in the
// transaction, whatever the user ticked per object. It rides on each
// subrequest instead (sftkProbeCompositeBody's bypassFor), as on a real write.
async function sfProbeComposite(orgUrl, sid, body) {
  const url = `${orgUrl}/services/data/${API_VERSION}/composite`;
  const { ok, status, body: text } = await sfFetchWithProxy(orgUrl, sid, url, {
    method: 'POST', headers: {}, body: JSON.stringify(body)
  });
  if (!ok) throw new Error(sfErrorMsg(status, text, url));
  return JSON.parse(text);
}

async function executeProfileTransfer(profile, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid, sharedIdMap = null, ledger = null) {
  globalThis.__sftkRunDupBypass = !!(profile && profile.duplicateRules === 'bypass');
  globalThis.__sftkRunDupBypassObjs = (profile && Array.isArray(profile.dupBypassObjects)) ? new Set(profile.dupBypassObjects) : null;
  const startedAt    = new Date().toISOString();
  // 🧪 a dry run keeps its tokens to itself: the ledger's idMap carries REAL
  // ids between the steps of one run, and a token from an earlier step would
  // be sent to Salesforce as an id ("id value of incorrect type", live
  // 2026-11-04). The ledger instead notes which records an earlier step WOULD
  // create (probeIds); a row that points at one is not checked, and says so.
  const PROBE = !!(profile && profile.probe === true);
  // 2026-11-15 (live re-check, a dry run stopped midway): the engine's notes spoke of a real run inside a dry run —
  // "2 selected record(s) not inserted — none of their Opportunity parent(s) made it into the target in this run",
  // "⏸ paused … the rest is still to deploy — ▶ Continue from History". A dry run inserts nothing and has nothing
  // to continue: its lines say what WOULD happen and what was not checked. Inline (not a helper beside the
  // engine) so every harness that slices executeProfileTransfer alone keeps running. Said once per call.
  const probeStopNote = () => {
    const why = _runStopReason();
    const line = `🧪 dry run ${why === 'pause' ? 'paused' : why === 'closed' ? 'stopped (the page was closed)' : 'cancelled'} before every record was checked — nothing was written, and the records it did not reach were not checked.`;
    if (!errors.includes(line)) errors.push(_runNoteStop(line));
  };
  const idMap        = PROBE ? {} : (sharedIdMap || {});  // srcId → tgtId (all objects — used for reference field remapping)
  const probeEarlier = PROBE && ledger ? (ledger.probeIds = ledger.probeIds || Object.create(null)) : null;
  const summary      = {};
  const errors       = [];
  // Separate channel so diagnostic lines aren't truncated by the
  // `errors.slice(0, N)` cap at the bottom — 20 identical "Required fields
  // are missing" rows would otherwise eat the entire window and the diag
  // lines (the things you actually need to read) would never reach the UI.
  // Prepended to `errors` right before returning.
  const diagnostics  = [];
  // 2026-12-11: the target records behind a lookup key that more than one of them carries — the note says the
  // lookups were left empty; with it the run's card offers the merge of those records (_recLogLookupDups).
  const lookupDups = [];
  // Phase B — the ONE volume threshold that switches this run onto Bulk API
  // 2.0, for READS (sfBulkQuery, B2) and WRITES (sfBulkIngest) alike.
  // profile.bulkThreshold overrides it per deployment; 2000 is the default.
  // Declared once here on purpose: a second hard-coded constant further down
  // is exactly how reads and writes drift apart.
  const BULK_MIN = Number(profile?.bulkThreshold) > 0 ? Number(profile.bulkThreshold) : 2000;
  // Inspector-style engine controls (user 2026-08-11):
  //  · apiMode — 'sync' pins the run to synchronous Collections (immediate
  //    per-record errors) no matter the volume; 'bulk' forces a Bulk API 2.0
  //    async job even for small sets; 'auto'/absent lets BULK_MIN decide.
  //  · batchSize — records per Collections call (1-200; 200 is the API max
  //    and the historical hard-coded value). Smaller batches are slower but
  //    isolate failures and duck per-transaction trigger CPU / row-lock
  //    limits in the target. Bulk jobs ignore it — Salesforce chunks those
  //    internally.
  // 🧪 a dry run is one Collections subrequest per object: never Bulk
  const API_MODE   = (profile && profile.probe === true) ? 'sync' : ((profile?.apiMode === 'sync' || profile?.apiMode === 'bulk') ? profile.apiMode : 'auto');
  const BATCH_SIZE = Math.max(1, Math.min(200, Number(profile?.batchSize) || 200));
  // 🧪 DRY RUN (1.1): the real payloads go out in ONE composite transaction
  // Salesforce rolls back (helpers above executeProfileTransfer). No write
  // site below sends anything: each hands its chunk to probeSubs and gets a
  // token per record in place of the id it would have, so children reference
  // their parents exactly as in a real run. Sync Collections only, one chunk
  // per node, up to sftkProbeLimits().sample records per object.
  const PL = PROBE ? sftkProbeLimits(profile.probeAll === true) : null;   // only a dry run touches the probe helpers
  const probeSubs = [];            // [{ ref, objType, upsertField, node, rows: [{ srcId, payload, label }] }]
  const probeNodeInfo = new Map(); // node → { ref, total, sampledOf }

  // PII MASKING v1 — resolved ONCE per run, before anything is read or
  // written. A non-empty policy without its machine-local salt is a HARD
  // ERROR: falling back would write raw PII, and raw-once in a sandbox
  // others can read is unrecoverable. piiCache spans the whole run (every
  // node) so a value repeated across records/objects is hashed once.
  const piiPolicy     = (profile && profile.piiPolicy && typeof profile.piiPolicy === 'object') ? profile.piiPolicy : null;
  const piiPolicyKeys = piiPolicy ? Object.keys(piiPolicy) : [];
  if (piiPolicyKeys.length && !profile.piiSalt) {
    throw new Error('PII policy has no salt — open the deployment in the builder once');
  }
  const piiSalt  = piiPolicyKeys.length ? String(profile.piiSalt) : null;
  const piiCache = new Map();   // "<salt>|<Object>.<Field>|<value>" → mask result
  // the records marked on the Deploy page as not blended (owner 2026-12-01): written with their real values by this
  // run, a dry run and every later one, until the mark is taken back
  const piiPlain = (piiSalt && typeof sftkPiiPlainOf === 'function') ? sftkPiiPlainOf(profile.piiPlain, sftkOrgKey(tgtOrgUrl)) : null;
  // THE NAME TABLE (owner 2026-12-02, on "the moved names depend on what else is in the run": "do it also") —
  // which blended name went to whom, kept on this computer per salt and target org, so a person keeps the name
  // an earlier run gave them whatever else this run carries. It holds slots and 52 bits of a salted hash, never
  // a source value. A dry run reads it and does not write it.
  const piiReg = {};
  let piiNamesKey = null, piiNamesNote = '';
  if (piiSalt) {
    try {
      piiNamesKey = 'sftk_pii_names_' + (await sftkPiiHashHex('names-table', piiSalt)).slice(0, 12) + '_' + sftkOrgKey(tgtOrgUrl);
      const got = await chrome.storage.local.get(piiNamesKey);
      sftkPiiRegUnpack(got && got[piiNamesKey], piiReg);
    } catch (e) {
      piiNamesNote = `🎭 the table of names given in earlier runs could not be read (${(e && e.message) || e}) — a person may get another blended name than last time. Run again once the browser storage answers; the values written are blended either way`;
    }
  }

  // Track source IDs fetched per tree node so each child node's WHERE clause
  // only references its direct parent's records.
  // Bug otherwise: in a 3-level tree (e.g. Account → Contact → Task), when Task
  // is processed, Object.values(idMap) would contain both Account AND Contact
  // target IDs, making the WHERE clause wildly over-broad.
  const nodeSourceIds = new Map();
  // Full source records + insert-time-linked ids retained for child-first
  // nodes — needed AFTER their parent inserts to wire child.parentField to the
  // parent's new target id (the connect step).
  const nodeRecs         = new Map();  // node → source records
  const nodePreLinked    = new Map();  // node → Map(srcId → parent target id set at insert)
  const nodeDeferredRefs = new Map();  // node → [{srcId, tgtField, srcVal, isParentLink}]

  // Owner mapping ('match' mode on the profile): resolve each source owner's
  // NAME to a target User at write time; unmatched owners get the profile's
  // fallback user (or the org default when none is set). Resolution results
  // are cached across nodes. Default mode: owners are never copied.
  const ownerMode     = profile?.ownerMapping?.mode === 'match';
  const ownerFallback = ownerMode ? (profile.ownerMapping.fallbackUserId || null) : null;
  // Owners are found in the target ON THEIR OWN (sftkOwnerAuto*, 2026-11-22): the target's active users are indexed
  // once per run, each source owner is read once. The "match by" fields a deployment may still carry are not read.
  let ownerAutoIdx = null;             // sftkOwnerAutoIndex of the target's active users
  const srcOwnerInfo = new Map();      // source user id (15) → { Name, Email, FederationIdentifier }
  // Federation ID is asked for first; an org or a user that cannot read it is asked again without it.
  const ownerUsers = async (org, osid, where) => {
    try { return (await sfQueryAll(org, osid, `SELECT Id, Name, Email, FederationIdentifier FROM User WHERE ${where}`, false)).records || []; }
    catch (_) { return (await sfQueryAll(org, osid, `SELECT Id, Name, Email FROM User WHERE ${where}`, false)).records || []; }
  };

  // Depth-first flattening. Default: every parent is processed before its
  // children. A child node marked insertOrder:'childFirst' (and its own
  // subtree) is hoisted BEFORE its parent instead: its records are created
  // first (without the parent-link field), the parent inserts next — the
  // parent's lookups to those records remap via idMap automatically — then the
  // children are UPDATEd to point at their parent (connect step below).
  // NOTE: this is a flatten-ORDER change only; node.children arrays are never
  // physically reordered (studio.js pathKey navigation is index-based).
  function flattenTree(node, parentNode = null, parentField = null) {
    const self = { node, parentNode, parentField };
    const before = [], after = [];
    for (const c of (node.children || [])) {
      (c.insertOrder === 'childFirst' ? before : after).push(...flattenTree(c, node, c.field));
    }
    return [...before, self, ...after];
  }

  // Guard against a malformed / legacy profile with no tree — flattenTree
  // would otherwise throw on `node.children` of undefined.
  const ordered = profile && profile.tree ? flattenTree(profile.tree) : [];
  const entryByNode = new Map(ordered.map(e => [e.node, e]));
  // 🔗 Objects in this deployment. A lookup that points at one of them — the
  // object ITSELF included (Account.ParentId, Contact.ReportsToId,
  // Case/Campaign/Asset.ParentId) — may aim at a record this run creates
  // LATER. Such a lookup is deferred at insert and connected at the end of
  // the run (live run 2026-09-22: a 3-level Account hierarchy arrived flat
  // at level 2, and nothing said so).
  const treeObjSet   = new Set(ordered.map(e => e.node.objectType || e.node.childSObject).filter(Boolean));
  // QA 2026-10-06 (live, a Block rule in trailheads4): the bypass header lets a
  // record past a rule whose action is ALERT; a rule set to BLOCK still blocks
  // it, whatever the header says — Salesforce offers no API way past a blocking
  // rule. The old line ("records a rule would have flagged were written") was
  // wrong for that case.
  if (globalThis.__sftkRunDupBypass) {
    const objs = globalThis.__sftkRunDupBypassObjs;   // the ⏸ panel's per-object choice (2026-11-08); null = every object
    const where = objs ? (objs.size ? ` on ${[...objs].sort().join(', ')} (your choice in the ⏸ panel; respected everywhere else)` : ' on no object (every rule respected by your choice in the ⏸ panel)') : ' (engine setting)';
    diagnostics.push(`Duplicate rules set to Alert were bypassed for this run${where}: records such a rule would have flagged were written. A rule set to Block still blocks — no API can pass it; relax that rule in the target for the migration.`);
  }
  const nodeLateRefs = new Map();   // node → deferredRefs that point INTO the tree

  // SOURCE-org record ids defining a node's scope, used to filter its
  // children's fetches. For an already-processed node that's its fetched ids;
  // for a not-yet-processed node (a child-first child needs its parent's scope
  // BEFORE the parent's own turn) run a lightweight Id-only prefetch, walking
  // up the chain recursively. Cached so each node prefetches at most once.
  const prefetchIds = new Map();
  async function getScopeIds(entry) {
    if (!entry) return [];
    const { node, parentNode, parentField } = entry;
    if (nodeSourceIds.has(node)) return nodeSourceIds.get(node);
    if (prefetchIds.has(node))   return prefetchIds.get(node);
    const objType = node.objectType || node.childSObject;
    const ridList = Array.isArray(node.recordIds) && node.recordIds.length
      ? node.recordIds.filter(Boolean) : null;
    const baseWhere = node.where || '';
    let ids = [];
    try {
      if (ridList) {
        // hand-picked Ids are the scope themselves: one `Id IN (…)` of thousands is refused by Salesforce (HTTP 431,
        // hunt 2026-12-19), so nothing is asked, or with a parent the Ids are asked 200 at a time
        if (parentField && parentNode) {
          const up = await getScopeIds(entryByNode.get(parentNode));
          const inScope = new Set(nodeSourceIds.has(parentNode) ? up.filter(id => idMap[id]) : up);
          for (let ci = 0; ci < ridList.length; ci += 200) {
            const lit = ridList.slice(ci, ci + 200).map(id => `'${id}'`).join(',');
            const r = await sfQueryAll(srcOrgUrl, srcSid, `SELECT Id, ${parentField} FROM ${objType} WHERE Id IN (${lit})`, false);
            if (r.incomplete) throw sftkIncompleteErr(objType, 'parent scope', r.incomplete, 'The child object that depends on this scope was SKIPPED — nothing partial was deployed; the parent itself is written by its own step.');
            for (const x of (r.records || [])) if (inScope.has(x[parentField])) ids.push(x.Id);
          }
        } else ids = ridList.slice();
        ids = [...new Set(ids)];
      } else if (parentField && parentNode) {
        const parentScope = await getScopeIds(entryByNode.get(parentNode));
        // If the parent was already inserted, narrow to parents that made it
        // into the target; otherwise (parent also pending) use its full scope.
        const scope = nodeSourceIds.has(parentNode)
          ? parentScope.filter(id => idMap[id])
          : parentScope;
        for (let ci = 0; ci < scope.length; ci += 200) {
          const lit = scope.slice(ci, ci + 200).map(id => `'${id}'`).join(',');
          const w = baseWhere ? `(${baseWhere}) AND ${parentField} IN (${lit})` : `${parentField} IN (${lit})`;
          const r = await sfQueryAll(srcOrgUrl, srcSid, `SELECT Id FROM ${objType} WHERE ${w}`, false);
          if (r.incomplete) throw sftkIncompleteErr(objType, 'parent scope', r.incomplete, 'The child object that depends on this scope was SKIPPED — nothing partial was deployed; the parent itself is written by its own step.');
          ids = ids.concat((r.records || []).map(x => x.Id));
        }
        ids = [...new Set(ids)];
      } else {
        const r = await sfQueryAll(srcOrgUrl, srcSid,
          `SELECT Id FROM ${objType}${baseWhere ? ' WHERE ' + baseWhere : ''}`, false);
        if (r.incomplete) throw sftkIncompleteErr(objType, 'parent scope', r.incomplete, 'The child object that depends on this scope was SKIPPED — nothing partial was deployed; the parent itself is written by its own step.');
        ids = (r.records || []).map(x => x.Id);
      }
    } catch (e) {
      errors.push(`${objType}: parent scope prefetch failed — ${e.message}`);
      ids = [];
    }
    prefetchIds.set(node, ids);
    return ids;
  }

  // a lookup at a record the page's scan paired is filled with exactly that record (the run ledger, SF_RUN_LEDGER_SEED)
  const known = (ledger && ledger.known) || {};
  for (const { node, parentNode, parentField } of ordered) {
    const objType = node.objectType || node.childSObject;
    // Cancel between nodes — never mid-write.
    if (_runCancelled) {
      if (PROBE) probeStopNote(); else errors.push(_runNoteStop(sftkRunStopLine(_runStopReason())));
      break;
    }
    postRunProgress({ phase: 'node', obj: objType });
    // the same object at two places of the tree: the second place's counts and lists are added to the first's
    // (release review 2026-12-19: they replaced them)
    const sumBefore = summary[objType];
    delete summary[objType];
    try {
      // Build field list from describe
      const descRes = await sfRestGet(srcOrgUrl, srcSid,
        `services/data/${API_VERSION}/sobjects/${objType}/describe`);

      // Hard-fail if the source describe is malformed/empty. Pre-fix this
      // silently returned ['Id'] from buildCopyFields, the SOQL fetched only
      // Id, payload had 0 fields, and every record failed target validation
      // with "Required fields are missing: [LastName]" — looking exactly like
      // a mapping bug when it's actually an upstream describe problem.
      // Diagnose immediately so the operator knows where to look.
      if (!descRes || descRes.error || !Array.isArray(descRes.fields) || descRes.fields.length === 0) {
        const reason = descRes?.error
          || (descRes && !descRes.fields ? 'describe response had no `fields` array' : '')
          || (Array.isArray(descRes?.fields) && descRes.fields.length === 0 ? 'describe returned an empty fields array — usually means the object name is wrong (case-sensitive) or the running user has no FLS' : '')
          || 'unknown describe failure';
        throw new Error(`Source describe for "${objType}" failed: ${reason}. Check that the object exists in the source org and the user has FLS on its fields.`);
      }

      const fields = buildCopyFields(descRes);

      // PII MASKING v1 — this node's SOURCE-name rules. A rule on a field
      // the payload can never send (not createable — e.g. a compound Name)
      // is called out: that data usually flows through OTHER writable fields
      // (FirstName/LastName) that need their own rules to be covered.
      const piiRules = piiPolicyKeys.length ? sftkPiiRulesForObject(piiPolicy, objType, descRes.fields) : null;
      if (piiRules) {
        const unwritable = Object.values(piiRules).filter(x => !x.desc.createable).map(x => x.desc.name);
        if (unwritable.length) {
          diagnostics.push(`${objType}: the PII policy covers [${unwritable.join(', ')}] which the payload never sends (not createable in the source) — make sure the writable field(s) carrying that data have their own rules (a compound Name writes through FirstName/LastName).`);
        }
      }

      // Owner matching needs the source owner's display name — only when the
      // object actually has owners (children like OpportunityLineItem don't).
      // O1: field-based matching additionally reads every key component off
      // the Owner relationship. Owner.Name stays regardless — log lines and
      // History labels read it. (Both read paths deliver the same shape:
      // sftkBulkRowsToRecords nests dotted CSV columns back into r.Owner.)
      const wantOwners = ownerMode && (descRes.fields || []).some(f => f.name === 'OwnerId');
      if (wantOwners) {
        fields.push('Owner.Name');
        if (!fields.includes('OwnerId')) fields.push('OwnerId');   // read only: tells a queue from a user (never copied as is)
      }

      // The object's name field — fetched purely for human-readable History
      // links. Compound names (Contact.Name) aren't createable so
      // buildCopyFields drops them, which left links showing raw ids. The
      // payload builder skips non-createable fields, so this never sends.
      const nameFld = (descRes.fields || []).find(f => f.nameField)?.name || null;
      if (nameFld && !fields.includes(nameFld)) fields.push(nameFld);

      // Target describe — a field that's createable in the SOURCE may not exist
      // (or may be read-only) in the TARGET. Sending such a field fails every
      // INSERT. Build the set of fields the target will actually accept so the
      // payload builder can skip the rest. (This is exactly the gap that lets a
      // dry run pass while the real transfer fails.)
      const tgtDescRes  = await sfRestGet(tgtOrgUrl, tgtSid,
        `services/data/${API_VERSION}/sobjects/${objType}/describe`);
      const tgtCreatable = new Set(
        (tgtDescRes && !tgtDescRes.error ? (tgtDescRes.fields || []) : [])
          .filter(f => f.createable)
          .map(f => f.name)
      );
      // T11b — Salesforce names the offending field by its LABEL in most save
      // errors ("…: Billing State/Province"). This map resolves BOTH the label
      // and the API name back to the API name (= the payload key), so a failed
      // record can be shown with the value we actually pushed. API names are
      // written first and labels never overwrite one — a label that collides
      // with another field's API name must not hijack it.
      const tgtFieldByAnyName = {};
      const tgtDescFields = (tgtDescRes && !tgtDescRes.error ? (tgtDescRes.fields || []) : []);
      for (const f of tgtDescFields) if (f && f.name) tgtFieldByAnyName[f.name] = f.name;
      for (const f of tgtDescFields) {
        if (f && f.label && !Object.prototype.hasOwnProperty.call(tgtFieldByAnyName, f.label)) {
          tgtFieldByAnyName[f.label] = f.name;
        }
      }
      // If the target describe failed we can still parse API-name-shaped tokens
      // out of the error, but labels won't resolve — say so once, per node,
      // rather than quietly showing fewer values than we could.
      const tgtDescribeUsable = tgtDescFields.length > 0;
      // 2026-12-01 — blend against what the TARGET field accepts (its length, its restricted list), not the source's
      if (piiRules && tgtDescribeUsable) {
        for (const fn of Object.keys(piiRules)) {
          const tn = (node.fieldMappings && node.fieldMappings[fn]) || fn;
          const td = tgtDescFields.find(f => f && f.name === tn);
          if (td) piiRules[fn] = { ...piiRules[fn], desc: sftkPiiDescForTarget(piiRules[fn].desc, td) };
        }
      }

      // Build SOQL — for child nodes, filter by the PARENT NODE'S target IDs only.
      // Using Object.values(idMap) would mix IDs from sibling object types in
      // deeper trees; instead look up only the records fetched for parentNode.
      //
      // node.recordIds takes priority over node.where: when the user picks a
      // specific record set in the profile builder (the 🎯 "20 selected"
      // chip), we honour their exact selection rather than running the
      // generic WHERE. Pre-2026-05-16 this was ignored — the executor only
      // looked at node.where, so picking specific records did nothing at
      // run time. That bug accounted for "wrong record set transferred"
      // reports including the LastName-missing one.
      const ridList = Array.isArray(node.recordIds) && node.recordIds.length
        ? node.recordIds.filter(Boolean)
        : null;
      const baseWhere = ridList
        ? `Id IN (${ridList.map(id => `'${id}'`).join(',')})`
        : (node.where || '');
      let recs = [];

      // 431 GUARD (load test 2026-08-17): a Transfer "✓ All" run rides
      // EVERY selected id in node.recordIds — 1,850 picked children built an
      // `Id IN (…)` of ~39KB into a GET query string and Salesforce's edge
      // answered HTTP 431 (Request Header Fields Too Large), zero rows
      // written. Any picked-id read past one chunk must fetch by Id chunks
      // (bounded URLs); scoping filters apply in memory — same semantics.
      const RID_CHUNK = 200;
      const fetchByIdChunks = async ids => {
        const out = [];
        for (let ci = 0; ci < ids.length; ci += RID_CHUNK) {
          const lit = ids.slice(ci, ci + RID_CHUNK).map(id => `'${id}'`).join(',');
          const r = await sfQueryAll(srcOrgUrl, srcSid,
            `SELECT ${fields.join(',')} FROM ${objType} WHERE Id IN (${lit}) ORDER BY Id`, false);
          if (r.incomplete) throw sftkIncompleteErr(objType, 'picked records', r.incomplete);
          for (const x of (r.records || [])) out.push(x);   // never a spread: 100,000 arguments overflow the stack (live, 2026-11-30)
        }
        return out;
      };

      if (parentField && parentNode) {
        // Which parent SOURCE ids scope this child's fetch?
        //  - Parent already processed (default order): only the parents that
        //    actually made it into the target. IMPORTANT: keep SOURCE ids and
        //    use idMap only as a success FILTER — the query below runs against
        //    the SOURCE org. (The old `.map(id => idMap[id])` put TARGET-org
        //    ids into a source-org WHERE clause, which can never match, so
        //    every child node silently fetched 0 records.)
        //  - Parent not yet processed (this node is child-first): the parent's
        //    full source scope via the Id-only prefetch above. Without this,
        //    the node would fall into the unfiltered root branch and copy the
        //    ENTIRE child table.
        const parentScopeIds = nodeSourceIds.has(parentNode)
          ? nodeSourceIds.get(parentNode).filter(id => idMap[id])
          : await getScopeIds(entryByNode.get(parentNode));

        // Zero parents in scope (all inserts failed, 0 source records, or the
        // prefetch errored) — skip this child, don't fetch without a filter.
        if (parentScopeIds.length === 0) {
          nodeSourceIds.set(node, []);
          summary[objType] = { created: 0, failed: 0, skipped: true };
          // Campaign 3 phase 4 (whole tree in one pass): picked records whose
          // parents ALL failed used to vanish without a word. Nothing is ever
          // inserted without its parent — and now the run says which.
          if (ridList && ridList.length) {
            const parentObj = parentNode.objectType || parentNode.childSObject || 'parent';
            // a dry run (2026-11-15): would-be wording, and the true reason when the run was stopped meanwhile
            if (PROBE) errors.push(_runCancelled
              ? `⚠ ${objType}: ${ridList.length} selected record(s) not checked — the dry run stopped before their ${parentObj} parent(s) were checked. Not checked: ${ridList.slice(0, 10).join(', ')}${ridList.length > 10 ? '…' : ''}`
              : `⚠ ${objType}: ${ridList.length} selected record(s) would not be inserted — none of their ${parentObj} parent(s) would be written in this run (see ${parentObj} above); a record is never inserted without its parent. Not checked by the dry run: ${ridList.slice(0, 10).join(', ')}${ridList.length > 10 ? '…' : ''}`);
            else errors.push(`⚠ ${objType}: ${ridList.length} selected record(s) not inserted — none of their ${parentObj} parent(s) made it into the target in this run (see ${parentObj} above); nothing was inserted without its parent. Not inserted: ${ridList.slice(0, 10).join(', ')}${ridList.length > 10 ? '…' : ''}`);
          }
          continue;
        }

        if (ridList && ridList.length > RID_CHUNK) {
          // Big picked set: fetch by Id chunks, apply the parent scope in
          // memory — embedding both IN lists in one URL is the 431 trap.
          const scopeSet = new Set(parentScopeIds);
          recs = (await fetchByIdChunks(ridList)).filter(r => scopeSet.has(r[parentField]));
        } else {
          // Chunk parent IDs to keep each SOQL IN clause within safe limits.
          // Salesforce can reject very long IN lists; 200 IDs per chunk is safe.
          const CHUNK = 200;
          for (let ci = 0; ci < parentScopeIds.length; ci += CHUNK) {
            const sliceLiteral = parentScopeIds.slice(ci, ci + CHUNK)
              .map(id => `'${id}'`).join(',');
            const chunkWhere = baseWhere
              ? `(${baseWhere}) AND ${parentField} IN (${sliceLiteral})`
              : `${parentField} IN (${sliceLiteral})`;
            // ORDER BY Id ensures deterministic pagination across large result sets
            const chunkSoql = `SELECT ${fields.join(',')} FROM ${objType} WHERE ${chunkWhere} ORDER BY Id`;
            const chunkRes  = await sfQueryAll(srcOrgUrl, srcSid, chunkSoql, false);
            if (chunkRes.incomplete) throw sftkIncompleteErr(objType, 'child records', chunkRes.incomplete);
            recs = recs.concat(chunkRes.records || []);
          }
        }

        // Deduplicate in case the same record matches multiple parent chunks
        const seen = new Set();
        recs = recs.filter(r => { if (seen.has(r.Id)) return false; seen.add(r.Id); return true; });

        // HONESTY — hand-picked child records silently vanish when their
        // parent isn't in the run: the 🎯 picker lists the whole table, but
        // this fetch is scoped `AND <link> IN (parent scope)`. "Picked 200,
        // created 63" with no explanation reads as "the feature doesn't
        // work" (user report 2026-08-04) — name the records and the reason.
        if (ridList && recs.length < ridList.length) {
          const got = new Set(recs.map(r => r.Id));
          const dropped = ridList.filter(id => !got.has(id));
          const parentObj = parentNode.objectType || parentNode.childSObject || 'parent';
          // Phase 4 (live 2026-09-29): with the whole tree in one run, the usual
          // reason is a parent that FAILED earlier in this run — say that, as a
          // warning, instead of blaming the selection.
          if (PROBE && (summary[parentObj] && summary[parentObj].failed) > 0) {
            // a dry run (2026-11-15): would-be wording
            errors.push(`⚠ ${objType}: ${dropped.length} of ${ridList.length} selected record(s) would not be inserted — their ${parentObj} parent would not be written in this run (see ${parentObj} above), or is outside the run's scope; a record is never inserted without its parent. Not checked by the dry run: ${dropped.slice(0, 10).join(', ')}${dropped.length > 10 ? '…' : ''}`);
          } else if ((summary[parentObj] && summary[parentObj].failed) > 0) {
            errors.push(`⚠ ${objType}: ${dropped.length} of ${ridList.length} selected record(s) not inserted — their ${parentObj} parent failed to insert in this run (see ${parentObj} above), or is outside the run's scope; nothing was inserted without its parent. Not inserted: ${dropped.slice(0, 10).join(', ')}${dropped.length > 10 ? '…' : ''}`);
          } else diagnostics.push(`${objType}: ${dropped.length} of ${ridList.length} hand-picked record(s) are NOT in this run — their parent (${parentField}) is outside the run's ${parentObj} scope, or they no longer match the filter. Include their parents in the ${parentObj} selection, or clear the child's 🎯 picks to copy every child of the selected parents. Dropped: ${dropped.slice(0, 10).join(', ')}${dropped.length > 10 ? '…' : ''}`);
        }
      } else if (ridList && ridList.length > RID_CHUNK) {
        // Root node with a BIG picked set — same 431 trap as the child
        // branch: baseWhere carries every picked id, and both the COUNT
        // routing probe and the REST pager would embed it in a GET query
        // string. A picked set is exact — fetch it by Id chunks directly.
        recs = await fetchByIdChunks(ridList);
      } else {
        // Root node — no parent filter.
        // ORDER BY Id ensures deterministic pagination across large result sets.
        const soql = `SELECT ${fields.join(',')} FROM ${objType}${baseWhere ? ' WHERE ' + baseWhere : ''} ORDER BY Id`;

        // ── B2: big reads go through ONE Bulk API 2.0 query job ─────────────
        // Above BULK_MIN the REST reader pages 2 000 records at a time — 20+
        // round trips for a 40 k object, each one a full JSON payload. One
        // bulk query job replaces the whole loop. Below the threshold REST is
        // faster (no job create/poll latency), so it stays the default.
        // Child nodes are deliberately NOT bulk-read: their fetch is already
        // chunked by 200 parent ids, so each query is small.
        // COUNT() decides — one tiny aggregate call, not a guess. If it fails
        // (aggregate not allowed on the object, odd WHERE) we simply stay on
        // the REST path.
        let srcCount = null;
        try {
          const cRes = await sfQuery(srcOrgUrl, srcSid,
            `SELECT COUNT() FROM ${objType}${baseWhere ? ' WHERE ' + baseWhere : ''}`, false);
          if (Number.isFinite(cRes?.totalSize)) srcCount = cRes.totalSize;
        } catch (_) { /* count is a routing hint only — never fatal */ }

        let bulkRead = null;
        if (srcCount != null && (API_MODE === 'bulk' || (API_MODE !== 'sync' && srcCount >= BULK_MIN))) {
          try {
            // Bulk query hands back CSV (all strings, '' for blanks, dotted
            // parent columns) — the source describe types drive the reshape
            // back into REST-shaped records.
            const srcTypes = {};
            for (const f of (descRes.fields || [])) if (f && f.name) srcTypes[f.name] = f.type;
            bulkRead = await sfBulkQuery(srcOrgUrl, srcSid, soql, {
              fieldTypes: srcTypes,
              onProgress: p => postRunProgress({ phase: 'bulkQuery', obj: objType, objType,
                state: p.state, processed: p.processed, total: p.total }),
            });
            if (bulkRead.truncated && bulkRead.truncated.reason === 'cancelled') {
              // Cancelled mid-read: do NOT silently re-read via REST (that
              // would ignore the cancel) and do NOT write an arbitrary slice.
              errors.push(`${objType}: cancelled while reading — ${bulkRead.truncated.got} record(s) had been read, nothing was written for this object.`);
              bulkRead = { records: [] };
            } else if (bulkRead.truncated) {
              diagnostics.push(
                `${objType}: the Bulk API read returned ${bulkRead.truncated.got} of ` +
                `${bulkRead.truncated.expected == null ? 'an unknown number of' : bulkRead.truncated.expected} ` +
                `record(s) (${bulkRead.truncated.reason}) — discarded it and re-read through the REST pager so no record is missed.`);
              bulkRead = null;
            } else {
              diagnostics.push(srcCount >= BULK_MIN
                ? `${objType}: ${srcCount} record(s) ≥ ${BULK_MIN} — read with one Bulk API 2.0 query job instead of ${Math.ceil(srcCount / 2000)} REST page(s).`
                : `${objType}: Bulk API read forced by engine settings (${srcCount} record(s), one query job).`);
            }
          } catch (e) {
            diagnostics.push(`${objType}: Bulk API read failed (${e.message}) — falling back to the REST pager; no record set was taken from the failed job.`);
            bulkRead = null;
          }
        }

        if (bulkRead) {
          recs = bulkRead.records;
        } else {
          const qRes = await sfQueryAll(srcOrgUrl, srcSid, soql, false);
          recs = qRes.records || [];
          // Deploying from a partial read writes PART of what the user
          // chose and reports the run as if it were whole — fail the node
          // instead, naming the exact shortfall.
          if (qRes.incomplete) {
            throw new Error(`${objType}: the source read came back INCOMPLETE — Salesforce says ${qRes.incomplete.expected} record(s) match, but only ${qRes.incomplete.got} arrived. Nothing was written for this object: deploying a partial read would silently skip the rest. Re-run; if it repeats, export a 🐞 debug report.`);
          }
        }
      }

      // Store this node's source IDs so its children can build correct WHERE clauses
      // Person Account CONTACTS (user 2026-09-16: Contact 10 × "Cannot
      // select a person account"): every Person Account owns a hidden
      // Contact that Salesforce creates WITH the Account and refuses as an
      // insert. It is not a record of its own — leave it out, count it, and
      // say so. Its details travel on the Account's Person* fields.
      let personContactsSkipped = 0;
      if (objType === 'Contact') {
        personContactsSkipped = recs.filter(r => r.IsPersonAccount === true).length;
        if (personContactsSkipped) {
          recs = recs.filter(r => r.IsPersonAccount !== true);
          diagnostics.push(`Contact: ${personContactsSkipped} Person Account contact(s) left out — Salesforce creates that Contact together with the Person Account and refuses a second one ("Cannot select a person account"); their details travel on the Account's Person fields.`);
        }
      }
      // 🧪 a dry run checks every record up to sample × maxWindows of each object (2026-11-27; it was the first
      // `sample`), dealt into rolled-back transactions by sftkProbeWindows; beyond that it is a sample, and
      // children are scoped to the sampled parents by the idMap filter below, as in a real run.
      let probeSampledOf = 0;
      if (PROBE && recs.length > PL.sample * PL.maxWindows) { probeSampledOf = recs.length; recs = recs.slice(0, PL.sample * PL.maxWindows); }
      nodeSourceIds.set(node, recs.map(r => r.Id));
      // A record that two branches of the tree reach (a Case under its Account and under its Contact) is written once:
      // the second level would insert it again (release review 2026-12-19). Its lookup at the other parent waits with
      // the late links. An upsert finds the record by its key, so it may write it again.
      const _ups = !!((node === profile.tree && profile.upsert?.field) || (node.upsert && node.upsert.field));
      if (!_ups) {
        const again = recs.filter(r => idMap[r.Id] || (probeEarlier && probeEarlier[r.Id])).length;
        if (again) {
          recs = recs.filter(r => !(idMap[r.Id] || (probeEarlier && probeEarlier[r.Id])));
          diagnostics.push(`${objType}: ${again} record(s) are reached through more than one place of this deployment — each is ${PROBE ? 'checked' : 'written'} once, and counted where it came first.`);
        }
      }
      postRunProgress({ phase: 'fetched', obj: objType, count: recs.length, ...(PROBE ? { probe: true, sampledOf: probeSampledOf } : {}) });

      // Resolve this node's owner names against the TARGET org's users
      // (User owners only — queue-owned records won't match and fall back).
      // O1 field-based matching instead indexes ALL active target users once
      // per run — key values can't be pushed into a WHERE clause the way
      // names are (normalization happens client-side), so the index is the
      // whole table. LIMIT 4000 keeps a giant org from unbounded paging;
      // exactly 4000 rows means the cap may have bitten, so say so honestly.
      if (wantOwners && recs.length) {
        if (!ownerAutoIdx) {
          // every active user of the target, once per run. LIMIT 4000 keeps a giant org from unbounded paging;
          // exactly 4000 rows means the cap may have bitten, so say so.
          const users = await ownerUsers(tgtOrgUrl, tgtSid, 'IsActive = true LIMIT 4000');
          ownerAutoIdx = sftkOwnerAutoIndex(users);
          if (users.length === 4000) {
            diagnostics.push(`owner matching: the target org returned exactly 4000 active users — the list may be cut and some owners could be reported as not found. Set a fallback user in the deployment's owner settings, so a record whose owner is not found still gets an owner you chose.`);
          }
        }
        // this node's source owners (users), read once each — active or not
        const need = [...new Set(recs.map(r => String(r.OwnerId || '')).filter(id => /^005[A-Za-z0-9]{12,15}$/.test(id) && !srcOwnerInfo.has(id.slice(0, 15))))];
        for (let ci = 0; ci < need.length; ci += 200) {
          const got = await ownerUsers(srcOrgUrl, srcSid, `Id IN (${need.slice(ci, ci + 200).map(id => `'${id}'`).join(',')})`);
          for (const u of got) srcOwnerInfo.set(String(u.Id).slice(0, 15), u);
        }
      }

      // Queues: a queue-owned record keeps its queue when the target has a queue of the same API name that takes
      // this object; a fallback QUEUE is used only on an object it takes (owner 2026-11-20).
      let qMap = null;
      const fbIsQueue = /^00G/.test(String(ownerFallback || ''));
      if (wantOwners && recs.length) {
        const srcQ = [...new Set(recs.map(r => String(r.OwnerId || '')).filter(id => /^00G/.test(id)))];
        if (srcQ.length || fbIsQueue) {
          try {
            const tq = await sfQueryAll(tgtOrgUrl, tgtSid, `SELECT QueueId, Queue.DeveloperName FROM QueueSobject WHERE SobjectType = '${String(objType).replace(/[^A-Za-z0-9_]/g, '')}'`, false);
            const sg = [];
            for (let ci = 0; ci < srcQ.length; ci += 200) {
              const q = await sfQueryAll(srcOrgUrl, srcSid, `SELECT Id, DeveloperName FROM Group WHERE Type = 'Queue' AND Id IN (${srcQ.slice(ci, ci + 200).map(id => `'${id.replace(/[^A-Za-z0-9]/g, '')}'`).join(',')})`, false);
              for (const x of ((q && q.records) || [])) sg.push(x);
            }
            qMap = sftkQueueOwnerMap(sg, (tq && tq.records) || []);
          } catch (e) {
            // The read failed, so nothing is known about which queues take this object. A fallback QUEUE the user
            // chose is kept (entered as taking the object) instead of being dropped without a word: if it does not
            // take the object, the target refuses the record with its own error (QA 1.1 regression #14).
            qMap = sftkQueueOwnerMap([], fbIsQueue ? [{ QueueId: ownerFallback }] : []);
            diagnostics.push(`${objType}: the queues could not be read (${(e && e.message) || e}) — queue-owned records go to the fallback${fbIsQueue ? `, and the fallback queue is used without a check that it takes ${objType} records (the target refuses a record if it does not)` : ''}. Run again; if it stays, check that this user may read queues (Group and QueueSobject) in both orgs.`);
          }
        }
      }
      const nodeFallback = sftkOwnerFallbackFor(ownerFallback, qMap);

      // ── Resolve RecordTypes ──────────────────────────────────────────────
      // Match source → target RecordType by DeveloperName (API name) — the only
      // stable cross-org key (the 18-char Id differs per org). A matched RT is
      // applied to the insert; an UNMATCHED source RT is surfaced as a warning
      // so the user knows those records fell back to the target's default RT
      // (rather than it happening silently).
      const rtIds = [...new Set(recs.map(r => r.RecordTypeId).filter(Boolean))];
      const rtMap = {};
      if (rtIds.length) {
        const srcRt = await sfQuery(srcOrgUrl, srcSid,
          `SELECT Id, DeveloperName, NamespacePrefix FROM RecordType WHERE Id IN (${rtIds.map(id=>`'${id}'`).join(',')})`, false);
        const tgtRt = await sfQuery(tgtOrgUrl, tgtSid,
          `SELECT Id, DeveloperName, NamespacePrefix FROM RecordType WHERE SObjectType = '${objType}'`, false);
        const rtm = sftkRecordTypeMap(srcRt.records, tgtRt.records);
        Object.assign(rtMap, rtm.map);
        const unmatchedRt = rtm.unmatched;
        if (unmatchedRt.length) {
          // a note, not a failure: the records are written, with the target's default record type (ℹ keeps the run's status honest)
          errors.push(`${objType}: ℹ record type(s) ${unmatchedRt.join(', ')} have no match in the target org — those records use the target's default record type.`);
        }
      }

      // W2 — per-record lookup overrides for THIS target org: the user's
      // hand-picked target record per (source record, field), set from
      // Transfer and stored at node.lookupOverrides[orgKey][srcId][field].
      // Org-local target ids — stripped on profile export. Matched by org
      // IDENTITY like every other surface.
      let lkpOverridesUsed = 0;
      let valOverridesUsed = 0, valOverridesMasked = 0;
      const lkpOverrides = (() => {
        const all = node.lookupOverrides;
        if (!all || typeof all !== 'object') return null;
        const want = sftkOrgKey(tgtOrgUrl);
        for (const [k, v] of Object.entries(all)) {
          if (sftkOrgKey(k) === want && v && typeof v === 'object') return v;
        }
        return null;
      })();

      // ✏ TYPED VALUES (user 2026-10-27: "make all the fields editable in every
      // operation … so users can edit them and align data"): per-record values
      // typed on the Deploy page for THIS target org, stored like the lookup
      // picks at node.valueOverrides[orgKey][srcId][srcField] (sftk-valueedit.js).
      const valOverrides = (() => {
        const all = node.valueOverrides;
        if (!all || typeof all !== 'object') return null;
        const want = sftkOrgKey(tgtOrgUrl);
        for (const [k, v] of Object.entries(all)) {
          if (sftkOrgKey(k) === want && v && typeof v === 'object') return v;
        }
        return null;
      })();

      // ── Lookup Resolution bridges ─────────────────────────────────────────
      // For each reference field configured with strategy 'match', build a
      // srcId → tgtId bridge by querying both orgs on a shared anchor field.
      // Priority order in payload builder: idMap > lkpBridges > strategy fallback.
      const lkpBridges = {};  // { fieldName: Map(srcId → tgtId) }
      const effLkp = sftkEffectiveLookupResolutions(node.lookupResolutions, descRes.fields, treeObjSet);
      {
        const defaulted = Object.entries(effLkp).filter(([, v]) => v && v.defaulted).map(([k]) => k);
        if (defaulted.length && recs.length) diagnostics.push(`${objType}: 🔗 these lookups are filled by finding the record with the same Name in the target: ${defaulted.join(', ')}. To leave one empty, choose 🚫 Set null for it in Lookup Resolution.`);
      }

      if (recs.length > 0) {
        for (const [fieldName, res] of Object.entries(effLkp)) {
          if (res.strategy !== 'match') continue;
          if (!res.matchField || !res.matchObject) continue;
          // A parent found by SEVERAL fields (res.matchFields — 2026-11-21, "a composite key for a parent outside
          // the deployment"): every field is read in both orgs and the key is all of them together; a parent with
          // one of them empty has no key and is not linked by it. One field: the value itself, exactly as before.
          const mFields = (Array.isArray(res.matchFields) && res.matchFields.filter(Boolean).length > 1) ? res.matchFields.filter(Boolean) : [res.matchField];
          const mLabel = mFields.join(' + ');
          const mKeyOf = r => {
            if (mFields.length === 1) return r[mFields[0]];
            const parts = [];
            for (const f of mFields) { const v = r[f]; if (v == null || v === '') return null; parts.push(String(v)); }
            return parts.join('\u001f');
          };

          // 1. Collect unique source record IDs for this lookup field
          // 2026-12-07: a parent an earlier step of THIS run wrote (or, in a dry run, would write) is linked by the
          // run's own id map below — it is not looked up by its key, counted as unresolved, or a reason to stop
          // 2026-12-19: nor is a parent the record already has by a hand-pick, the scan's own pairing or a typed value
          const filled = r => { const v = r[fieldName];
            return !!(idMap[v] || (probeEarlier && probeEarlier[v]) || known[v]
              || (lkpOverrides && lkpOverrides[r.Id] && lkpOverrides[r.Id][fieldName])
              || (valOverrides && valOverrides[r.Id] && valOverrides[r.Id][fieldName])); };
          const srcIds = [...new Set(
            recs.filter(r => r[fieldName] && typeof r[fieldName] === 'string' && !filled(r)).map(r => r[fieldName])
          )];
          if (!srcIds.length) continue;

          // 2. Query SOURCE for anchor values: srcId → anchorValue
          const CHUNK = 200;
          const srcAnchorMap = new Map();
          const srcFirstVals = new Set();   // several fields: the target is asked by the FIRST field, the rest is compared here
          // A bridge that cannot be read (no such column, no access) is a NOTE
          // about that one lookup — it used to throw and take the whole object
          // down with it (live run 2026-09-22: OpportunityHistory has no Name).
          let bridgeErr = null;
          for (let ci = 0; ci < srcIds.length && !bridgeErr; ci += CHUNK) {
            const idList = srcIds.slice(ci, ci + CHUNK).map(id => `'${id}'`).join(',');
            let srcQ;
            try { srcQ = await sfQueryAll(srcOrgUrl, srcSid, `SELECT Id, ${mFields.join(', ')} FROM ${res.matchObject} WHERE Id IN (${idList})`, false); }
            catch (e) { srcQ = { error: e && e.message ? e.message : String(e) }; }
            if (srcQ && srcQ.error) { bridgeErr = `in the source: ${srcQ.error}`; break; }
            for (const r of (srcQ.records || [])) {
              const k = mKeyOf(r);
              if (k != null) { srcAnchorMap.set(r.Id, k); if (mFields.length > 1) srcFirstVals.add(r[mFields[0]]); }
            }
          }
          if (bridgeErr) {
            diagnostics.push(`${objType}.${fieldName}: could not read ${res.matchObject}.${mLabel} ${bridgeErr} — those lookups are left empty${res.defaulted ? '. Run again; if it stays, choose a match field for it in Lookup Resolution' : '. Pick another match field in Lookup Resolution'}.`);
            if (res.defaulted) delete effLkp[fieldName];
            continue;
          }
          if (!srcAnchorMap.size) continue;

          // PII MASKING v1 — a covered anchor field means the target was
          // seeded MASKED: compare masked-to-masked, or skip the bridge. Raw
          // anchor values must not ride into a target query once a rule
          // covers them; a failed describe read also skips (fail closed).
          const anchorKey = piiPolicyKeys.find(k =>
            mFields.some(f => k.toLowerCase() === (res.matchObject + '.' + f).toLowerCase()));
          let anchorMap = srcAnchorMap;
          if (anchorKey && mFields.length > 1) {
            diagnostics.push(`${objType}.${fieldName}: lookup matching anchors on ${res.matchObject} by ${mLabel}, and the PII policy covers ${anchorKey.slice(anchorKey.indexOf('.') + 1)} — a key of several fields cannot be compared blended; the bridge was skipped (those lookups stay null) instead of comparing raw values. In Lookup Resolution, match ${res.matchObject} by a field the PII policy leaves alone, then run again.`);
            continue;
          }
          if (anchorKey) {
            let aFieldDesc = null;
            try {
              const aDesc = await sfRestGet(srcOrgUrl, srcSid,
                `services/data/${API_VERSION}/sobjects/${res.matchObject}/describe`);
              aFieldDesc = (aDesc && !aDesc.error && Array.isArray(aDesc.fields))
                ? aDesc.fields.find(f => f && f.name && f.name.toLowerCase() === String(res.matchField).toLowerCase()) || null
                : null;
            } catch (_) { aFieldDesc = null; }
            const bridged = aFieldDesc
              ? await sftkPiiMaskAnchorMap(srcAnchorMap, piiPolicy[anchorKey], aFieldDesc, piiSalt)
              : { map: null, degraded: `the ${res.matchObject} describe could not be read` };
            if (!bridged.map) {
              diagnostics.push(`${objType}.${fieldName}: lookup matching anchors on ${res.matchObject}.${mLabel}, which the PII policy covers — ${bridged.degraded}; the bridge was skipped (those lookups stay null) instead of comparing raw values. In Lookup Resolution, match ${res.matchObject} by a field the PII policy leaves alone, then run again.`);
              continue;
            }
            anchorMap = bridged.map;
            // a parent marked as not blended was written with its real value: it is matched by that one
            if (piiPlain) for (const [id, v] of srcAnchorMap) if (piiPlain.has(String(id))) anchorMap.set(id, v);
          }

          // 3. Query TARGET for matching records: anchorValue → tgtId.
          //    An anchor value that matches MORE THAN ONE target record is
          //    AMBIGUOUS and is excluded — fail closed, like the files
          //    pass's checksum pairing. The old rule ("first match wins")
          //    silently attached the child to whichever duplicate Salesforce
          //    happened to return first, which is a mis-link the user cannot
          //    even see (user 2026-08-27: "what occurs if we match by name
          //    and we have two records with the same name?" — this did).
          //    Excluded anchors leave the lookup null, which the partial-
          //    resolution warning below already counts — plus a diagnostic
          //    that names the ambiguity as the reason.
          const anchorValues = mFields.length > 1 ? [...srcFirstVals].filter(v => v != null && v !== '') : [...new Set(anchorMap.values())];
          const VAL_CHUNK = 100;
          const tgtAnchorMap = new Map();
          const ambiguousAnchors = new Set();
          const ambiguousIds = new Map();   // anchor value → every target id that carries it
          const tgtByLower = new Map();     // the same value whatever its case → the target ids that carry it
          for (let ci = 0; ci < anchorValues.length && !bridgeErr; ci += VAL_CHUNK) {
            const valList = anchorValues.slice(ci, ci + VAL_CHUNK)
              .map(v => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`)
              .join(',');
            let tgtQ;
            try { tgtQ = await sfQueryAll(tgtOrgUrl, tgtSid, `SELECT Id, ${mFields.join(', ')} FROM ${res.matchObject} WHERE ${mFields[0]} IN (${valList})`, false); }
            catch (e) { tgtQ = { error: e && e.message ? e.message : String(e) }; }
            if (tgtQ && tgtQ.error) { bridgeErr = `in the target: ${tgtQ.error}`; break; }
            for (const r of (tgtQ.records || [])) {
              const v = mKeyOf(r);
              if (v == null) continue;
              { const lk = String(v).toLowerCase(); if (!tgtByLower.has(lk)) tgtByLower.set(lk, []); tgtByLower.get(lk).push(r.Id); }
              if (tgtAnchorMap.has(v)) { const held = ambiguousIds.get(v) || [tgtAnchorMap.get(v)]; if (!held.includes(r.Id)) held.push(r.Id); ambiguousIds.set(v, held); }
              if (tgtAnchorMap.has(v)) { ambiguousAnchors.add(v); continue; }
              tgtAnchorMap.set(v, r.Id);
            }
          }
          for (const v of ambiguousAnchors) tgtAnchorMap.delete(v);
          // Salesforce compares text without case, and so does the record window: 'Acme Corp' finds 'ACME CORP' when no
          // record is spelled exactly so and only one carries it (hunt 2026-12-19: the lookup was left empty)
          for (const v of new Set(anchorMap.values())) {
            if (tgtAnchorMap.has(v) || ambiguousAnchors.has(v)) continue;
            const held = tgtByLower.get(String(v).toLowerCase()) || [];
            if (held.length === 1) tgtAnchorMap.set(v, held[0]);
            else if (held.length > 1) { ambiguousAnchors.add(v); ambiguousIds.set(v, held.slice()); }
          }
          if (ambiguousAnchors.size) {
            const ex = [...ambiguousAnchors].slice(0, 3).map(v => `“${String(v).split('\u001f').join(' + ')}”`).join(', ');
            diagnostics.push(`${objType}.${fieldName}: ${ambiguousAnchors.size} ${res.matchObject}.${mLabel} value(s) match MORE THAN ONE target record (${ex}${ambiguousAnchors.size > 3 ? '…' : ''}) — linking to either would be a guess, so those lookups were left null. Deduplicate the target (or match on an External ID) and re-run to wire them.`);
            // only a key a record of THIS run carries: the target is asked by the first field (and Salesforce compares
            // text without case), so the answer also holds records the run does not point at — two of those sharing a
            // key are not why a lookup of this run stayed empty, and are not offered for a merge here (2026-12-12)
            const wantedKeys = new Set(anchorMap.values());
            const mine = [...ambiguousIds].filter(([v]) => wantedKeys.has(v));
            if (mine.length) lookupDups.push({ org: tgtOrgUrl, field: `${objType}.${fieldName}`, obj: res.matchObject, by: mLabel, total: mine.length,
              keys: mine.slice(0, 20).map(([v, ids]) => ({ name: String(v).split('\u001f').join(' + '), ids: ids.slice(0, 50) })) });
          }

          if (bridgeErr) {
            diagnostics.push(`${objType}.${fieldName}: could not read ${res.matchObject}.${mLabel} ${bridgeErr} — those lookups are left empty${res.defaulted ? '. Run again; if it stays, choose a match field for it in Lookup Resolution' : '. Pick another match field in Lookup Resolution'}.`);
            if (res.defaulted) delete effLkp[fieldName];
            continue;
          }
          // 4. Build bridge: srcId → tgtId (via shared anchor value)
          const bridge = new Map();
          for (const [srcId, anchorVal] of anchorMap) {
            const tgtId = tgtAnchorMap.get(anchorVal);
            if (tgtId) bridge.set(srcId, tgtId);
          }
          lkpBridges[fieldName] = bridge;

          // Log partial resolution warnings
          const matched = bridge.size;
          const total   = srcIds.length;
          if (matched < total) {
            // When the referenced object is part of this deployment the rest
            // may be created later in this run — the late-link pass connects
            // them then, so this is a note, not a verdict.
            errors.push(treeObjSet.has(res.matchObject)
              ? `ℹ ${objType}.${fieldName}: ${matched}/${total} lookups resolved via ${res.matchObject}.${mLabel} in the target — the other ${total - matched} are inserted with an empty ${fieldName} and connected after insert if this run creates the ${res.matchObject} they point at`
              : `${objType}.${fieldName}: ${matched}/${total} lookups resolved via ` +
                `${res.matchObject}.${mLabel} — ${total - matched} record(s) will have null ${fieldName}: the target holds no ${res.matchObject} with the same ${mLabel}, and ${res.matchObject} is not part of this run. To connect them, tick the ${res.matchObject} record(s) in the deployment too and run again (or create them in the target first). ↩ Roll back in History takes back what this run wrote.`);
          }
          // ⛔ PRE-FLIGHT ABORT (user 2026-08-10, after 401 × "Required field
          // missing": "the recommendation … is not strong enough"). A bridge
          // that resolved NOTHING onto a field the TARGET requires means
          // every inserted row dies one by one — so refuse to push at all
          // and name the fix, instead of collecting hundreds of identical
          // per-row failures. (Update-only rows would survive — the field is
          // simply omitted — but this engine path exists to create records;
          // a fully dead bridge under a required field is never intended.)
          // 2026-12-19: only when NO record has its parent by another way. One refused parent used to stop the 99
          // records whose parents this run had just written; the records without one are refused one by one.
          if (matched === 0 && total > 0 && !recs.some(filled)) {
            const fmMapPre = node.fieldMappings || {};
            const tfPre = (fmMapPre[fieldName] && fmMapPre[fieldName] !== null) ? fmMapPre[fieldName] : fieldName;
            const tdescPre = tgtDescFields.find(f => f && f.name === tfPre);
            if (tdescPre && tdescPre.nillable === false && tdescPre.createable) {
              throw new Error(
                `PRE-FLIGHT STOP — ${objType}.${fieldName}: 0/${total} lookups resolved via ` +
                `${res.matchObject}.${mLabel}, and ${tfPre} is REQUIRED in the target, so every ` +
                `insert would fail. Nothing was pushed. Fix: deploy ${res.matchObject} records to the ` +
                `target first (the numbered plan in Transfer does it in one click), then run again.`);
            }
          }
        }
      }

      // PII MASKING v1 — mask every covered value of every fetched record
      // NOW, before payloads, History labels or the upsert-injection read
      // them. rows align with recs; counts land in the summary as the
      // masking disclosure for this object.
      const piiRows = piiRules ? await sftkPiiMaskRows(recs, objType, piiRules, piiSalt, piiCache, piiReg, piiPlain) : null;
      if (piiRows && recs.length) {
        const pc = piiRows.counts;
        if (piiRows.plain) diagnostics.push(`${objType}: 🎭 ${piiRows.plain.toLocaleString('en-US')} of ${recs.length.toLocaleString('en-US')} record(s) ${PROBE ? 'checked' : 'written'} with their real values — they are marked as not blended on the Deploy page. To blend them, press 🎭 on their rows there (or 🎭 Blend all) and update them.`);
        // plain words (owner 2026-11-23: "dry run is unreadable"; 2026-11-22: say data blending) — it spoke of
        // masking, hashes, nulled and fixed values and a salt
        // the blending report (owner 2026-12-01: all the next steps) — one line per covered field
        for (const ln of sftkPiiReportLines(piiRows.byField, recs.length)) diagnostics.push(`${objType}: 🎭 ${ln}`);
        diagnostics.push(`${objType}: 🎭 data blending: ${[pc.hashed ? `${pc.hashed} value(s) written blended` : '', pc.nulled ? `${pc.nulled} left empty` : '', pc.fixed ? `${pc.fixed} set to a fixed value` : ''].filter(Boolean).join(', ') || 'no value needed it'}. The same value is blended the same way on every run from this PC.`);
      }
      // W7 disclosure — rich-text org-local images: the field text copies,
      // the image blob it points at doesn't (it lives only in the source
      // org), so the target renders a broken image until it's re-uploaded
      // there. ℹ prefix = the friendly-error classifier files it as a NOTE.
      const rtaCount = sftkRtaImageCount(recs);
      if (rtaCount > 0) {
        diagnostics.push(`ℹ ${objType}: ${rtaCount} record(s) embed org-local rich-text images (rtaImage) — the text copies but the image blobs stay in the source org, so they'll render broken in the target until re-uploaded there (📎 Files covers attached files, NOT rtaImage blobs).`);
      }
      // History labels persist to chrome.storage — a covered name field must
      // land there masked exactly as it lands in the target org. A nulled
      // mask falls through to the next candidate, then the caller's fallback.
      // COMPOUND-NAME TRAP (adversarial review): when the policy covers
      // FirstName/LastName but not the read-only compound Name — the exact
      // config the unwritable-field diagnostic above steers users toward —
      // the compound has no mask row yet concatenates the raw parts. Any
      // name-part rule therefore disqualifies raw name candidates entirely.
      const piiNamePartCovered = !!(piiRules && Object.keys(piiRules).some(k => {
        const kl = k.toLowerCase();
        return kl === 'firstname' || kl === 'lastname' || kl === 'name' ||
          (nameFld && kl === nameFld.toLowerCase());
      }));
      const recLabel = (idx, fallback) => {
        const r0 = recs[idx] || {};
        for (const fld of (nameFld && nameFld !== 'Name' ? [nameFld, 'Name'] : ['Name'])) {
          const raw = r0[fld];
          if (raw == null || raw === '') continue;
          const mv = piiRows ? piiRows.rows[idx][fld] : undefined;
          if (mv && mv.action !== 'kept') {
            if (mv.value != null) return String(mv.value);
            continue;
          }
          if (piiNamePartCovered && !(piiPlain && r0.Id && piiPlain.has(String(r0.Id)))) continue;   // raw name may embed masked parts (a record marked as not blended is written with its real name)
          return raw;
        }
        return fallback;
      };

      // Fields the source has but the target can't accept — collected once for
      // reporting (so a partial/empty copy isn't a mystery).
      const skippedForTarget = new Set();

      // Child-first bookkeeping.
      // preLinked: records whose parent link WAS resolvable at insert (parent
      // created earlier in this run/sequence via the shared idMap) → maps to
      // the target id used, so the connect step can detect a stale link if the
      // parent gets re-created later and only then re-patch.
      // deferredRefs: every reference field that could NOT resolve at insert
      // (the parent link, plus any other lookup pointing at not-yet-created
      // records). The connect step retries them once the parent exists —
      // giving child-first exact field parity with the default order.
      const preLinked    = new Map();
      const deferredRefs = [];
      const probeEarlierRows = new Set();   // 🧪 rows that point at a record an earlier step of this run would create
      // Owner-mapping outcome counters for this node's summary line.
      // O1 adds: ownerKeyMatched (index hit), ownerKeyDup (ambiguous key —
      // excluded from the index, fell back rather than guessed).
      let ownerFellBack = 0, ownerDefaulted = 0, ownerKeyMatched = 0, ownerKeyDup = 0, ownerQueueMatched = 0;
      const ownerBy = {};   // rule id → how many owners it found (sftkOwnerAutoByText)

      // Person Accounts (user 2026-09-15, trailheads2 → trailheads4: every
      // insert failed with "Unable to create/update fields: Name"): on a person
      // account the Name is DERIVED from FirstName/LastName and Salesforce
      // refuses it on insert. Send the parts, never the whole — when the
      // target can take the parts. A target without Person Accounts gets the
      // Name (the parts fall out below as not createable there) and the
      // record lands as a business account, which the run says once per object.
      let personRows = 0, personAsBusiness = 0;
      const vanillaDropped = new Map();   // field → rows it was dropped from (sftkVanillaPayloadRules)
      // 🪪 the field this node's new records are stamped with: the one the caller names (the Seeder, an upsert on
      // it), or — a Deploy run, 2026-11-26 — the identity field when the target HAS it and this user may write it.
      const stampF = node.stampField && (!tgtCreatable.size || tgtCreatable.has(node.stampField)) ? node.stampField
        : (node.stampIfPresent && tgtCreatable.has(node.stampIfPresent) ? node.stampIfPresent : null);
      // ── Build payloads with field mapping ────────────────────────────────
      const payloads = recs.map((r, recIdx) => {
        const p = {};
        for (const f of (descRes.fields || [])) {
          if (!f.createable) continue;
          if (f.name === 'Name' && r.IsPersonAccount === true) {
            if (!tgtCreatable.size || tgtCreatable.has('LastName')) { personRows++; continue; }
            personAsBusiness++;
          }
          if (['Id','CreatedDate','LastModifiedDate','SystemModstamp',
               'CreatedById','LastModifiedById','IsDeleted','OwnerId'].includes(f.name)) continue;
          const v = r[f.name];
          if (v == null) continue;
          if (f.name === 'RecordTypeId') { if (rtMap[v]) p.RecordTypeId = rtMap[v]; continue; }
          // Apply field name mapping: source field → target field name
          // null = field explicitly excluded by user → skip it entirely
          if (node.fieldMappings && f.name in node.fieldMappings && node.fieldMappings[f.name] === null) continue;
          const tgtField = node.fieldMappings?.[f.name] ?? f.name;
          // Skip fields the target org won't accept (missing field, read-only
          // there). Without this, one such field fails every INSERT — the exact
          // "dry run passes, real transfer fails" case. If the target describe
          // failed to load, tgtCreatable is empty → keep all fields (best effort).
          if (tgtCreatable.size && !tgtCreatable.has(tgtField)) { skippedForTarget.add(tgtField); continue; }
          // PII MASKING v1 — a covered field may land ONLY its masked value,
          // under whatever name the mapping resolved (tgtField): rules match
          // SOURCE names, renames land the masked value. Sits BEFORE the
          // reference branch on purpose — a covered reference is nulled,
          // never remapped or deferred. kept (empty source) falls through
          // unchanged. A nulled mask is written EXPLICITLY (JSON null; #N/A
          // in the Bulk CSV) so an upsert clears whatever the target held.
          if (piiRows) {
            const mv = piiRows.rows[recIdx][f.name];
            if (mv && mv.action !== 'kept') { p[tgtField] = mv.value; continue; }
          }
          if (f.type === 'reference') {
            // Child-first: this node's own parent-link field is deliberately
            // deferred — the parent doesn't exist yet; the connect step patches
            // it after the parent inserts. Exception: the parent WAS created
            // earlier (same run or an earlier sequence step → idMap hit) — set
            // it now and record the id used so a stale link can be detected.
            // Never let a lookup-resolution bridge fill the deferred link (it
            // would wire the record to a pre-existing parent, then the connect
            // step would re-point it — a transient wrong link).
            const isCf           = node.insertOrder === 'childFirst';
            const isDeferredLink = isCf && f.name === parentField;
            // W2 — Priority 0: the user's PER-RECORD hand-pick outranks every
            // automatic resolution. The child-first tree link is exempt: its
            // parent is created in THIS run and the connect step owns it.
            const lkpOv = !isDeferredLink && lkpOverrides
              ? (lkpOverrides[r.Id] && lkpOverrides[r.Id][f.name]) : null;
            if (lkpOv) { p[tgtField] = lkpOv; lkpOverridesUsed++; continue; }
            // 🚫 Set null is the user's word for a lookup at an object outside the deployment: the run may have
            // brought that record along for another field (2026-12-19). A choice saved before the object joined the
            // deployment is not one: the Builder says "Nothing to set" there.
            const ownRes = (node.lookupResolutions || {})[f.name];
            if (!isDeferredLink && ownRes && (ownRes.strategy === 'skip' || ownRes.strategy === 'passthrough')
              && !(f.referenceTo || []).some(o => treeObjSet.has(o) || ((ledger && ledger.treeObjs) || []).includes(o))) continue;
            // Priority 1: idMap — record was transferred earlier in this same session
            if (idMap[v]) {
              p[tgtField] = idMap[v];
              if (isDeferredLink) preLinked.set(r.Id, idMap[v]);
              continue;
            }
            // 🧪 an earlier step of this dry run would create the record — its id
            // does not exist in this transaction; the row is set aside, not refused
            if (probeEarlier && probeEarlier[v]) { probeEarlierRows.add(r.Id); continue; }
            if (isDeferredLink) {
              // NOTE: tgtField (the MAPPED name) is what the connect step must
              // patch — the insert path writes mapped names, so must the patch.
              deferredRefs.push({ srcId: r.Id, tgtField, srcVal: v, isParentLink: true });
              continue;
            }
            if (known[v]) { p[tgtField] = known[v]; continue; }
            // Priority 2: lookup resolution bridge (skip / match by field)
            const lkpRes = effLkp[f.name];
            if (lkpRes?.strategy === 'match' && lkpBridges[f.name]?.has(v)) {
              p[tgtField] = lkpBridges[f.name].get(v);
              continue;
            }
            // Unresolvable right now. On a child-first node, remember it — the
            // connect step retries once the parent (and anything else created
            // in between) exists, so lookups OTHER than the tree link that
            // point at the parent aren't silently lost.
            const inTree = (f.referenceTo || []).some(o => treeObjSet.has(o));
            if (isCf || inTree) deferredRefs.push({ srcId: r.Id, tgtField, srcVal: v, isParentLink: false, inTree, refObj: (f.referenceTo || [])[0] || '?' });
            // skip / no config / legacy passthrough → field omitted — safe default
            continue;
          }
          p[tgtField] = v;
        }
        // Vanilla Salesforce rules (live run 2026-09-22: every line item died
        // with "specify either unit price or total price, not both").
        for (const d of sftkVanillaPayloadRules(objType, p)) vanillaDropped.set(d, (vanillaDropped.get(d) || 0) + 1);
        // Owner mapping: matched name → that user; unmatched → fallback user;
        // no fallback → omit (target org default), counted for the summary.
        // O1 field-based path: rebuild this record's key from Owner.<field>
        // values through the SAME sftkMatchKey the index used (normalization
        // is part of the key). Blank key (queue-owned, no owner data) and
        // dup key (ambiguous in the target) both fall back — never guess.
        if (wantOwners) {
          const srcOid = String(r.OwnerId || '');
          if (/^00G/.test(srcOid)) {
            // a queue: the target's queue of the same API name when it takes this object, else the fallback
            const mq = qMap ? qMap.bySrc[srcOid.slice(0, 15)] : null;
            const oid = mq || nodeFallback;
            if (oid && (!tgtCreatable.size || tgtCreatable.has('OwnerId'))) p.OwnerId = oid;
            if (mq) ownerQueueMatched++; else if (nodeFallback) ownerFellBack++; else ownerDefaulted++;
          } else if (srcOid || r.Owner) {
            // a user: found in the target on its own (sftkOwnerAutoFind). Found by no rule, or by a rule that
            // gives more than one user and no later rule settles it → the fallback; never a guess.
            const su = srcOwnerInfo.get(srcOid.slice(0, 15)) || (r.Owner && r.Owner.Name ? { Name: r.Owner.Name } : null);
            const found = su ? sftkOwnerAutoFind(ownerAutoIdx, su) : { id: '', by: '', several: false };
            const oid = found.id || nodeFallback;
            if (oid && (!tgtCreatable.size || tgtCreatable.has('OwnerId'))) p.OwnerId = oid;
            if (found.id) { ownerKeyMatched++; ownerBy[found.by] = (ownerBy[found.by] || 0) + 1; }
            else if (found.several) ownerKeyDup++;
            else if (nodeFallback) ownerFellBack++; else ownerDefaulted++;
          }
        }
        // ✏ TYPED VALUES — written in place of the source's, under the mapped
        // name, after everything the engine resolved and before the identity
        // stamp (always last). A field the PII policy covers keeps its masked
        // value (the policy wins; the run says so); a field the target cannot
        // take is skipped and listed like any other.
        const valOv = valOverrides && valOverrides[r.Id] && typeof valOverrides[r.Id] === 'object' ? valOverrides[r.Id] : null;
        if (valOv) {
          for (const [sf, tv] of Object.entries(valOv)) {
            if (node.fieldMappings && sf in node.fieldMappings && node.fieldMappings[sf] === null) continue;
            const tf = node.fieldMappings?.[sf] ?? sf;
            // the rules are keyed by the field's own name (its case): the look-up used to lower-case the name and so never
            // matched — a typed value replaced the masked one on that record (found by the PII review, 2026-11-13)
            if (tgtCreatable.size && !tgtCreatable.has(tf)) { skippedForTarget.add(tf); continue; }
            if (piiRules && !(piiPlain && piiPlain.has(String(r.Id))) && (piiRules[sf] || Object.keys(piiRules).some(k => k.toLowerCase() === String(sf).toLowerCase()))) { valOverridesMasked++; continue; }
            p[tf] = tv;
            valOverridesUsed++;
          }
        }
        // 🪪 IDENTITY STAMP — the source record's own Id, written into the
        // dedicated external-ID field so this record is EXACTLY matchable
        // forever (user 2026-08-29: "a more reliable way to match between
        // records between environments"). Deliberately LAST: it overrides a
        // copied SFTK_ID__c value from the source row — in this pair the
        // identity is THIS source record, not whatever the source org was
        // itself stamped with when it was someone else's target.
        if (stampF) p[stampF] = r.Id;
        return p;
      });

      // Child-first nodes are needed again AFTER their parent inserts (the
      // connect step patches the deferred fields) — retain records + state.
      if (node.insertOrder === 'childFirst') {
        nodeRecs.set(node, recs);
        nodePreLinked.set(node, preLinked);
        nodeDeferredRefs.set(node, deferredRefs);
      }
      if (deferredRefs.some(d => d.inTree && !d.isParentLink)) nodeLateRefs.set(node, deferredRefs);

      // ── Batch create (200 records/batch, allOrNone:false) ────────────────
      let ok = 0, fail = 0, usedBulk = false;
      // Upsert arms — Salesforce says per row whether it CREATED or UPDATED
      // (`created` on Collections upsert rows, `sf__Created` on Bulk result
      // CSVs). Counted so the summary can say "N created · M updated"
      // instead of lumping updates in as inserts (load test 2026-08-18).
      let upsCreated = 0, upsUpdated = 0;
      // B3 — records a cancelled Bulk job never even attempted. They are NOT
      // failures (nothing was rejected; the job was aborted before reaching
      // them) so they are counted and reported separately. They still land in
      // failedSourceIds so "↻ Retry failed" can finish the job.
      let notProcessed = 0;
      // Release QA 2026-11-14 — records with no per-record answer (a thrown
      // write call, an unreadable Bulk success file). Neither written nor
      // failed; listed apart from failedSourceIds so ↻ Retry failed never
      // re-inserts a record that may already be there.
      let unconfirmed = 0;
      const unconfirmedSourceIds = [];   // [{ id, label, error }]
      let chunkThrew = '';                // the first thrown write call's message
      let refusedN = 0;                   // records of calls Salesforce refused outright (see sendChunk's catch)
      let sentEnd = 0;                    // records [0, sentEnd) were sent
      // Fetched records this run did NOT prove are in the target: refused for
      // a reason other than a duplicate, unconfirmed, or never sent (cancel,
      // stop). The 📎 files pass never pairs them by key (2026-11-14).
      const notInSync = new Set();
      // T11b — how many failed records we captured payload values for. Each
      // captured record adds ~5 short strings to chrome.storage, so the
      // capture stops well before the 2000-entry failedSourceIds cap; when it
      // does, the run says so instead of the values just thinning out.
      let valuesCaptured = 0;
      const VALUE_CAPTURE_MAX = 200;
      // Track which SOURCE record IDs succeeded — surfaced in the per-node
      // summary so the Pick-Records modal can badge already-deployed
      // records and avoid the "did this go through?" guesswork.
      const transferredSourceIds = [];
      // Target-side record refs for History links — id + a human label
      // (record Name when fetched, else the id). Capped to keep storage sane.
      const targetRecords = [];
      // Mirror for failures — drives the "↻ Retry failed (N)" button on
      // History rows. Each entry carries the source ID + first error msg
      // so the UI can show what went wrong per row.
      const failedSourceIds = [];        // [{ id, error }]
      // M3c — MATCH MEMORY feed: [srcId, tgtId] pairs for every successful
      // create/upsert of EVERY node (2026-11-26; the root only until then, so a
      // child written with data blending was listed under Insert again). Studio-side
      // callers merge these into profile.matchMemory (sftkTakeIdPairs) so future
      // scans match these records by identity. Capped at 50,000 per object (the length of a list of the scan, 2026-11-30).
      const idPairs = [];
      let reqMissingDiagPushed = false; // emit the payload-keys diag only once per node
      // Upsert mode (v1): applies to the ROOT object only, keyed by an
      // external-Id field. When on, existing target records (matched on that
      // field) are UPDATED instead of duplicated; new ones are inserted.
      // W1 — CHILD-LEVEL UPSERT. Per-node config (node.upsert = { field },
      // set in the 🎯 picker's Matching section) lets ANY node upsert on its
      // external Id, so re-running a parent+child deployment stops
      // duplicating children. Precedence: the Transfer page's run-time
      // toggle (profile.upsert) wins for the ROOT; a node's own saved
      // config covers everything else — including the root when the toggle
      // is off, which finally makes upsert configurable from the BUILDER.
      const upsertFieldRaw = (node === profile.tree && profile.upsert?.field)
        ? profile.upsert.field
        : (node.upsert && node.upsert.field ? String(node.upsert.field) : null);
      const useUpsert   = !!upsertFieldRaw;
      // Canonicalize to the describe's casing: every other surface matches
      // api names case-insensitively, and the masked-value injection below
      // looks rows up by this exact key — a user-typed 'external_id__c'
      // must find the describe's 'External_Id__c' row, not silently miss.
      const upsertField = useUpsert
        ? ((descRes.fields.find(f => f.name.toLowerCase() === String(upsertFieldRaw).toLowerCase())?.name) || upsertFieldRaw)
        : null;
      // Phase B — Bulk API 2.0 above the threshold. One async job instead of
      // N synchronous 200-record calls: far fewer round trips and no API-call
      // limit pressure at volume. Below it, Collections stays faster and
      // gives instant per-record errors. Results are ALIGNED to the input
      // records either way, so everything downstream is unchanged.
      // BULK_MIN is the run-level threshold declared at the top of this
      // function — the same number gates the Bulk READ (B2) above.
      // Bulk API 2.0 runs duplicate rules and has no header to bypass them
      // (huge-tree run 2026-09-22: 5,000 of 5,000 DUPLICATES_DETECTED) — a
      // bypass run stays on synchronous Collections, whatever the settings.
      const dupBypass = _runDupBypassFor(objType);
      const useBulk  = !dupBypass && (API_MODE === 'bulk' || (API_MODE !== 'sync' && payloads.length >= BULK_MIN));   // a dry run pins API_MODE to 'sync' above
      if (dupBypass && (API_MODE === 'bulk' || payloads.length >= BULK_MIN)) diagnostics.push(`${objType}: duplicate rules are bypassed for this run, and Bulk API 2.0 cannot bypass them — ${payloads.length} record(s) go through synchronous Collections calls instead (${Math.ceil(payloads.length / BATCH_SIZE)} call(s) of ${BATCH_SIZE}).`);
      const STEP     = useBulk ? payloads.length : (PROBE ? Math.max(1, payloads.length) : BATCH_SIZE);   // a dry run hands the whole object over as one list; sftkProbeWindows deals it into transactions
      if (useBulk) {
        diagnostics.push(payloads.length >= BULK_MIN
          ? `${objType}: ${payloads.length} record(s) ≥ ${BULK_MIN} — using Bulk API 2.0 (an async job for each 10 MB of records).`
          : `${objType}: Bulk API 2.0 forced by engine settings — an async job for each 10 MB of the ${payloads.length} record(s).`);
        usedBulk = true;
      } else if (payloads.length >= BULK_MIN && !dupBypass) {
        diagnostics.push(`${objType}: kept on synchronous Collections by engine settings (${payloads.length} record(s) would normally go Bulk at ≥ ${BULK_MIN}) — slower, but per-record errors are immediate.`);
      }
      if (!useBulk && BATCH_SIZE !== 200 && !PROBE) {   // a dry run sends its records in one transaction: the batch size plays no part in it
        diagnostics.push(`${objType}: written ${BATCH_SIZE} at a time (this deployment's batch size): ${Math.ceil(payloads.length / BATCH_SIZE)} request(s) to Salesforce instead of ${Math.ceil(payloads.length / 200)}.`);
      }
      // Threads — how many Collections batches fly in PARALLEL (user
      // 2026-08-18: "we can also add threads like inspector has"). Sync
      // engine only — a Bulk run is one job. Default 1 keeps today's
      // sequential behavior. Parallel writes can hit row locks when records
      // share a parent — the diagnostic and the UI tooltip both say so.
      const THREADS = (!useBulk && Number(profile.threads) >= 2)
        ? Math.min(6, Math.floor(Number(profile.threads))) : 1;
      if (THREADS > 1 && !PROBE) {   // a dry run sends one chunk per object — threads cannot apply
        diagnostics.push(`${objType}: ${THREADS} batches in parallel (engine settings) — parallel writes can hit row locks on shared parents; lower Threads if you see UNABLE_TO_LOCK_ROW.`);
      }
      // One batch build+send, indexed from `i` — a closure so a wave of
      // THREADS batches can fly together while results are still processed
      // strictly in upload order below (idMap/labels/failure capture all
      // assume it).
      const sendChunk = async (i) => {
        // Each chunk settles on its own (see the wave below): a thrown call
        // answers UNCONFIRMED for each of its records instead of rejecting.
        try {
        const chunk = payloads.slice(i, i + STEP).map((p, k) => {
          const rec = { attributes: { type: objType }, ...p };
          // The external-Id value must be present for Salesforce to match on
          // upsert — inject it from the source record if the mapping dropped
          // it. PII MASKING v1: a covered external-Id injects the SAME masked
          // value the payload path writes (a masked seed matches a masked
          // target); the raw value never rides along. A mask of null injects
          // nothing — there is no key to match on.
          // The 🪪 identity stamp IS the upsert key when the Seeder matches on
          // SFTK_ID__c: the payload already carries this source record's own
          // Id there, and "injecting" the source row's copied stamp value
          // would overwrite it with someone else's identity (audit 2026-09-12).
          // A key the payload already holds stays: it is the value typed on the Deploy page, or the one a field
          // mapping wrote (2026-12-19: the source's own value went over a typed key).
          if (useUpsert && upsertField && upsertField !== node.stampField && rec[upsertField] === undefined) {
            const mv = piiRows ? piiRows.rows[i + k][upsertField] : undefined;
            const v = (mv && mv.action !== 'kept') ? mv.value : recs[i + k]?.[upsertField];
            if (v != null) rec[upsertField] = v;
          }
          return rec;
        });
        if (PROBE) {
          // 🧪 nothing is sent now — the chunk joins the transaction sent after
          // every node is built (see "DRY RUN — every payload" below).
          const ref = `n${probeSubs.length}`;
          const allRows = chunk.map((rec, k) => { const { attributes, ...payload } = rec; return { srcId: recs[i + k].Id, payload, label: recLabel(i + k, recs[i + k].Id) }; });
          probeSubs.push({ ref, objType, upsertField: useUpsert ? upsertField : null, node,
            rows: allRows.filter(r => !probeEarlierRows.has(r.srcId)),
            earlier: allRows.filter(r => probeEarlierRows.has(r.srcId)).map(r => r.srcId),
            earlierLabel: Object.fromEntries(allRows.filter(r => probeEarlierRows.has(r.srcId)).map(r => [r.srcId, r.label])) });
          probeNodeInfo.set(node, { ref, total: chunk.length, sampledOf: probeSampledOf });
          if (probeEarlier) for (const r of allRows) probeEarlier[r.srcId] = true;
          return chunk.map((rec, k) => ({ success: true, id: sftkProbeToken(ref, recs[i + k].Id), probe: true }));
        }
        let res;
        if (useBulk) {
          // Bulk speaks CSV — strip the Collections-only `attributes` wrapper.
          const flat = chunk.map(({ attributes, ...rest }) => rest);
          res = await sfBulkIngest(tgtOrgUrl, tgtSid, {
            objectType: objType,
            operation: useUpsert ? 'upsert' : 'insert',
            externalIdFieldName: upsertField || undefined,
            records: flat,
            // `obj` mirrors `objType` so the SHARED progress handler
            // (_runProgressHandler) keys this event to the object's existing
            // live row instead of opening a blank one; studio-transfer.js
            // intercepts phase:'bulk' and renders the job state in full.
            onProgress: p => postRunProgress({ phase: 'bulk', objType, obj: objType,
              state: p.state, processed: p.processed, failed: p.failed, total: p.total, part: p.part, parts: p.parts }),
          });
        } else {
          res = useUpsert
            ? await sfCollectionsUpsert(tgtOrgUrl, tgtSid, objType, upsertField, chunk)
            : await sfCollectionsCreate(tgtOrgUrl, tgtSid, chunk);
        }
        return Array.isArray(res) ? res : [];
        } catch (e) {
          chunkThrew = chunkThrew || ((e && e.message) || String(e));
          // A DEFINITE non-write (2026-11-15): a Collections call answered with a
          // refusal before Salesforce saved anything. Never a Bulk job (several
          // calls — a 401 on a later poll says nothing about rows the job already
          // wrote, and a "Bulk job Failed" keeps what it processed), never a
          // timeout or a 5xx (Salesforce may still have committed).
          // Second review: nor a call that was SENT TWICE (e.sftkResent — the re-send after a 5xx, a proxy tab
          // that errored): the refusal answers the last attempt only, an earlier one may have committed.
          if (!useBulk && !(e && e.sftkResent) && /^(SESSION_EXPIRED|INVALID_SESSION_ID)\b|^HTTP (400|401|403)\b/.test((e && e.message) || String(e))) refusedN += Math.min(STEP, payloads.length - i);
          return sftkUnconfirmedRows(Math.min(STEP, payloads.length - i), `the write call failed (${(e && e.message) || e})`);
        }
      };
      for (let w = 0; w < payloads.length; w += STEP * THREADS) {
        // Cancel between waves — records already written stay written
        // (allOrNone:false per batch); the summary reports the partial count.
        if (_runCancelled) {
          if (PROBE) probeStopNote(); else errors.push(_runNoteStop(sftkRunStopLine(_runStopReason(), objType, ok, payloads.length, fail)));
          break;
        }
        const starts = [];
        for (let t = 0; t < THREADS && w + t * STEP < payloads.length; t++) starts.push(w + t * STEP);
        const errBefore = errors.length;   // stream NEW error lines after this wave
        // Release QA 2026-11-14: a chunk that THROWS (HTTP error after the
        // retry, the 30 s timeout — Salesforce may still commit it — an expired
        // session, a Bulk poll that ran out) used to reject the whole wave and
        // reach the node's catch, which replaced the summary with "created 0":
        // every earlier batch's count, ids and History links were lost, and the
        // siblings that DID land in the same wave never reached idMap. Each
        // chunk now settles on its own; a thrown one is UNCONFIRMED per record,
        // and the object stops writing after this wave (the next call would
        // meet the same failure — the rest is said, not sent).
        const waveRes = await Promise.all(starts.map(s => sendChunk(s)));
        for (let wi = 0; wi < starts.length; wi++) {
        const i = starts[wi];
        const chunkLen = Math.min(STEP, payloads.length - i);
        // A response shorter than the chunk (or not a list) answered nothing
        // for the rest: those records are unconfirmed too, never silently lost.
        const results = waveRes[wi].length >= chunkLen ? waveRes[wi]
          : waveRes[wi].concat(sftkUnconfirmedRows(chunkLen - waveRes[wi].length, 'Salesforce returned no result for this record'));
        sentEnd = Math.max(sentEnd, i + chunkLen);
        results.forEach((result, j) => {
          if (j >= chunkLen) return;
          if (!result.success && sftkIsUnconfirmed(result)) {
            unconfirmed++;
            notInSync.add(recs[i + j].Id);
            if (unconfirmedSourceIds.length < 2000) {
              unconfirmedSourceIds.push({ id: recs[i + j].Id, label: recLabel(i + j, recs[i + j].Id),
                error: ((result.errors || [])[0] || {}).message || 'Unconfirmed' });
            }
            return;
          }
          if (result.success) {
            idMap[recs[i + j].Id] = result.id; ok++;
            // 2026-12-14: the run's own list of the records it CREATED, for the objects a page asked for (sftkRunCreatedWant)
            { const cr = !PROBE && result.created !== false && globalThis.__sftkRunCreated && globalThis.__sftkRunCreated[objType]; if (cr) { cr.total++; if (cr.ids.length < cr.cap) cr.ids.push(result.id); } }
            if (result.created === true) upsCreated++;
            else if (result.created === false) upsUpdated++;
            transferredSourceIds.push(recs[i + j].Id);
            if (!PROBE && idPairs.length < 100000) idPairs.push([recs[i + j].Id, result.id]);
            if (!PROBE && targetRecords.length < 200) {
              targetRecords.push({ id: result.id, label: recLabel(i + j, result.id) });
            }
          }
          else {
            // QA 2026-10-06: a duplicate rule with its own alert text ("a record
            // like this already exists") lost the fact that it WAS a duplicate
            // rule — the status code is kept in the text so History and the
            // friendly reading recognise it whatever the rule's words are.
            const msg = (result.errors || []).map(e => (e.statusCode === 'DUPLICATES_DETECTED' && !/DUPLICATES_DETECTED/.test(e.message || '')) ? `${e.message} [DUPLICATES_DETECTED]` : e.message).map(m => (typeof sftkOrgWords === 'function' ? sftkOrgWords(m) : m)).join('; ');
            // B3 — a cancelled Bulk job marks every record it never reached.
            // Those are "not attempted", not "rejected": counting them as
            // failures would report 38 000 failures for a run the user simply
            // stopped. One summary line covers them all (below), so they don't
            // flood the per-record error list either.
            const notRun = (result.errors || []).some(e => e.statusCode === 'BULK_CANCELLED');
            if (notRun) notProcessed++; else fail++;
            // 📎 the files pass may pair a failed record by key only when the
            // failure itself says the record is already in the target (a
            // duplicate); any other refusal proves nothing (2026-11-14).
            if (notRun || !sftkFailureMeansInTarget(result)) notInSync.add(recs[i + j].Id);
            if (!notRun) errors.push(`${objType}: ${msg}`);
            // T11b — the message alone ("…please select a state from the list
            // of valid states.: Billing State/Province") never says WHAT was
            // pushed. Attach the offending field(s) with the exact value this
            // record sent, so History can show
            // "tried to write BillingState = "TX"".
            // Two sources, best first:
            //  1. errors[].fields — the API gives the API names outright
            //     (Collections returns it; Bulk result CSVs don't).
            //  2. sftkFieldsFromError — parses the message text and resolves
            //     labels through the target describe.
            let fieldNotes = null;
            if (!notRun && valuesCaptured < VALUE_CAPTURE_MAX) {
              const named = [];
              for (const e of (result.errors || [])) {
                for (const fn of (Array.isArray(e.fields) ? e.fields : [])) {
                  if (fn && !named.includes(fn)) named.push(fn);
                }
              }
              for (const fn of sftkFieldsFromError(msg, tgtFieldByAnyName, 5)) {
                if (fn && !named.includes(fn)) named.push(fn);
              }
              const sentPayload = payloads[i + j] || {};
              const notes = named.slice(0, 5).map(fn =>
                Object.prototype.hasOwnProperty.call(sentPayload, fn)
                  ? { field: fn, sent: sftkTruncValue(sentPayload[fn], 120) }
                  : { field: fn, absent: true });
              if (notes.length) { fieldNotes = notes; valuesCaptured++; }
            }
            // label → History links the failed record back to its SOURCE org
            // (nothing exists in the target for a failed insert).
            failedSourceIds.push({
              id: recs[i + j].Id,
              ...(((result.errors || [])[0] || {}).statusCode ? { code: String(result.errors[0].statusCode) } : {}),   // Salesforce's own code — the page says WHAT refused (2026-11-13)
              // The bulk layer already writes an accurate per-record message
              // for the cancelled case (including the "we can't tell" one) —
              // never paper over it with a generic string.
              error: msg,
              label: recLabel(i + j, recs[i + j].Id),
              ...(fieldNotes ? { fields: fieldNotes } : {}),
              ...(notRun ? { notProcessed: true } : {}),
            });
            if (notRun) return;   // no diagnostics for a record nothing was tried on
            // When a record fails with "Required fields are missing" the user
            // almost always thinks "but my mapping IS correct" — log once which
            // fields actually went out, so the mismatch is obvious.
            const isReqMissing = (result.errors || []).some(e =>
              e.statusCode === 'REQUIRED_FIELD_MISSING' || /required fields are missing/i.test(e.message || '')
            );
            if (isReqMissing && !reqMissingDiagPushed) {
              const samplePayload = payloads[i + j] || {};
              const sentKeys      = Object.keys(samplePayload).sort();
              const sampleRec     = recs[i + j] || {};
              const missingNames  = [];
              for (const e of (result.errors || [])) {
                const m = /missing:\s*\[([^\]]+)\]/i.exec(e.message || '');
                if (m) missingNames.push(...m[1].split(',').map(s => s.trim()));
              }

              diagnostics.push(
                `${objType} diag: payload sent ${sentKeys.length} field(s) → ` +
                `[${sentKeys.slice(0, 25).join(', ')}${sentKeys.length > 25 ? '…' : ''}]` +
                (skippedForTarget.size
                  ? ` — skipped (not writable in target): [${[...skippedForTarget].slice(0, 10).join(', ')}]`
                  : '')
              );

              for (const missing of missingNames) {
                let srcFieldForMissing = null;
                if (node.fieldMappings) {
                  for (const [s, t] of Object.entries(node.fieldMappings)) {
                    if (t === missing) { srcFieldForMissing = s; break; }
                  }
                }
                if (!srcFieldForMissing) srcFieldForMissing = missing;

                // PII MASKING v1 — diagnostics may quote only what was (or
                // would be) PUSHED for a covered field, never the raw fetch.
                const diagMv     = piiRows ? piiRows.rows[i + j][srcFieldForMissing] : undefined;
                const diagMasked = !!(diagMv && diagMv.action !== 'kept');
                const srcVal     = diagMasked ? diagMv.value : sampleRec[srcFieldForMissing];
                const inTgtCreate  = tgtCreatable.has(missing);
                const explicitNull = node.fieldMappings && node.fieldMappings[srcFieldForMissing] === null;
                const inSentKeys   = sentKeys.includes(missing);

                let reason;
                if (inSentKeys) {
                  reason = `payload INCLUDED ${missing}=${JSON.stringify(samplePayload[missing])} — target rejected anyway (validation rule? person-account override? required-criteria-based field?)`;
                } else if (explicitNull) {
                  reason = `field mapping for source.${srcFieldForMissing} is "Set null" — change it to identity passthrough`;
                } else if (!inTgtCreate) {
                  reason = `target says ${missing} is not createable for this user. Check FLS + Profile/PermSet on target org.`;
                } else if (diagMasked && srcVal == null) {
                  reason = `the PII policy writes null for source.${srcFieldForMissing} (a "${piiRules[srcFieldForMissing].rule.strategy}" rule on this field type) — a required field cannot be nulled; use a hash rule on a text field or a fixed value instead`;
                } else if (srcVal == null || srcVal === '') {
                  reason = `source.${srcFieldForMissing} is ${JSON.stringify(srcVal)} for at least one record — the executor drops null values before send. Source records lack this field's value.`;
                } else {
                  reason = `source.${srcFieldForMissing}=${JSON.stringify(srcVal)} — but field wasn't sent. Likely a SKIP-set or non-createable filter in buildCopyFields.`;
                }
                diagnostics.push(`${objType} diag · ${missing}: ${reason}`);
              }
              reqMissingDiagPushed = true;
            }
          }
        });
        postRunProgress({ phase: 'batch', obj: objType,
          done: Math.min(i + STEP, payloads.length), total: payloads.length,
          created: ok, failed: fail, ...(PROBE ? { probe: true } : {}),
          // 2026-11-15 (close-out review): records whose write call threw are neither created nor failed, so an
          // object whose only call was refused reached done == total with 0 / 0 and its live card said
          // "written" with a green check. The card is told what the result rows are told (sftkRunUnconfirmedInfo).
          ...(unconfirmed ? { unconfirmed, refused: !!refusedN && refusedN === unconfirmed } : {}) });
        }
        // Real-time error feed (user 2026-08-18: "like inspector shows,
        // with errors in real time") — every error line this wave produced
        // streams to whatever progress surface is listening, capped per
        // wave; History still carries the full list.
        if (errors.length > errBefore) {
          postRunProgress({ phase: 'errs', obj: objType,
            lines: errors.slice(errBefore, errBefore + 20),
            more: Math.max(0, errors.length - errBefore - 20) });
        }
        if (chunkThrew) break;   // said below — no further call for this object
      }
      // Never sent (cancel, pause, a stop after a thrown call): not in sync.
      for (let k = sentEnd; k < recs.length; k++) if (recs[k] && recs[k].Id) notInSync.add(recs[k].Id);
      if (unconfirmed || chunkThrew) {
        const unsent = Math.max(0, payloads.length - sentEnd);
        // 2026-11-15: when EVERY unanswered record sat in a call Salesforce
        // refused before saving anything (expired session, HTTP 400/401/403 on a
        // Collections call), "may or may not be in the target" sent the user to
        // look for records that cannot be there. Say what is true.
        const stopped = chunkThrew && unsent ? ` The object stopped there: ${unsent} later record(s) were not sent.` : '';
        if (chunkThrew && refusedN && refusedN === unconfirmed) {
          errors.push(`${objType}: ${unconfirmed} record(s) NOT written — Salesforce refused the write call (${chunkThrew}) before saving anything. They are not listed under "↻ Retry failed"; fix the cause, then run again to write them.${stopped}`);
        } else {
          errors.push(`${objType}: ${unconfirmed} record(s) NOT CONFIRMED written — ${chunkThrew ? `a write call failed (${chunkThrew})` : 'Salesforce gave no per-record answer for them'}. They may or may not be in the target, so they are not offered under "↻ Retry failed": check the target org before writing them again.${stopped}`);
        }
      }
      // PII MASKING v1 — the write disclosure: how many values this object's
      // payloads carried hashed / nulled / fixed. Present whenever the policy
      // covers this object, even at zero (masking was ACTIVE, values may all
      // have been empty) — History and the run log read it from here.
      if (lkpOverridesUsed) {
        diagnostics.push(`${objType}: ${lkpOverridesUsed} lookup value(s) set from per-record hand-picks (Transfer → lookup overrides).`);
      }
      if (valOverridesUsed) diagnostics.push(`${objType}: ✏ ${valOverridesUsed} value(s) typed on the Deploy page were written in place of the source's.`);
      if (valOverridesMasked) diagnostics.push(`${objType}: ✏ ${valOverridesMasked} typed value(s) were NOT written — the PII policy covers those fields and wins. To write a typed value there, take the field out of the PII policy first.`);
      if (personRows) {
        diagnostics.push(`${objType}: ${personRows} Person Account(s) — Name is derived from FirstName/LastName on those, so only the name parts were sent.`);
      }
      for (const [fld, n] of vanillaDropped) diagnostics.push(`${objType}: ${fld} left out of ${n} record(s) — Salesforce takes UnitPrice or TotalPrice on a line item, never both; the target computes TotalPrice from UnitPrice × Quantity.`);
      if (personAsBusiness) {
        errors.push(`${objType}: ${personAsBusiness} Person Account(s) written as BUSINESS accounts — the target org has no Person Accounts, so the whole Name was sent and the person fields (FirstName, LastName, Person*) were dropped.`);
      }
      // PII v2 — THE AUDIT. A policy promises that nothing readable landed;
      // the promise is checked, not assumed: the first 200 written records
      // are read back from the target and every text-like field is run
      // through the span detectors. A hit is a finding (an error line, the
      // run reads partial), a clean sample is one honest line.
      if (piiRules && ok > 0 && !PROBE) {
        try {
          // a record written with its real values by the user's own mark is not audited: its covered fields hold what they should
          const plainWritten = piiPlain ? transferredSourceIds.filter(id => piiPlain.has(String(id)) && idMap[id]).length : 0;
          if (plainWritten) diagnostics.push(`🔎 ${objType}: ${plainWritten.toLocaleString('en-US')} record(s) written with their real values (marked as not blended) are not part of the PII audit below. To have them blended and audited, press 🎭 on their rows on the Deploy page and update them.`);
          const written = transferredSourceIds.filter(id => !(piiPlain && piiPlain.has(String(id)))).map(id => idMap[id]).filter(Boolean);
          const ids = written.slice(0, 2000);   // 200 an object until 2026-11-21 — a run of thousands was audited on its first page only
          const ofAll = written.length > ids.length ? ` of the ${written.length.toLocaleString('en-US')} written` : '';
          const textTypes = new Set(['string', 'textarea', 'email', 'phone', 'url']);
          const cols = [...new Set([...Object.keys(piiRules).map(fn => (node.fieldMappings && node.fieldMappings[fn]) || fn),
            ...tgtDescFields.filter(f => f && textTypes.has(f.type) && !f.calculated).map(f => f.name)])]
            .filter(c => tgtDescFields.some(f => f.name === c));   // every text field, 100 a query (the first 40 only until the hunt of 2026-12-19)
          if (ids.length && cols.length) {
            const byField = {}, gotIds = new Set();   // the records that CAME BACK: the count said is theirs, not the number asked for (hunt 2026-12-19)
            for (let ai = 0; ai < ids.length; ai += 200) {
              const lit = ids.slice(ai, ai + 200).map(id => `'${String(id).replace(/'/g, '')}'`).join(',');
              for (let ci = 0; ci < cols.length; ci += 100) {
                const part = cols.slice(ci, ci + 100);
                const q = await sfQueryAll(tgtOrgUrl, tgtSid, `SELECT Id, ${part.join(', ')} FROM ${objType} WHERE Id IN (${lit})`, false);
                for (const rec of ((q && q.records) || [])) { if (rec.Id) gotIds.add(rec.Id); for (const c of part) (byField[c] = byField[c] || []).push(rec[c]); }
              }
            }
            // fields the policy fabricates or scrubs look like what they are (a phone in the same shape) — expected, reported apart
            const fabricated = Object.keys(piiRules).filter(fn => piiRules[fn].rule && (piiRules[fn].rule.strategy === 'pattern' || piiRules[fn].rule.strategy === 'hash')).map(fn => (node.fieldMappings && node.fieldMappings[fn]) || fn);
            const audit = sftkPiiAudit(byField, fabricated);
            summary[objType] = summary[objType] || {};
            const line = o => Object.entries(o).map(([k, h]) => `${h.n} × ${k} in ${h.fields.join(', ')}`);
            const hitLines = line(audit.hits), expLines = line(audit.expected);
            const got = gotIds.size, short = ids.length - got;
            const shortNote = short > 0 ? ` Only ${got.toLocaleString('en-US')} of the ${ids.length.toLocaleString('en-US')} written record(s) asked for came back: the other ${short.toLocaleString('en-US')} ${short === 1 ? 'was' : 'were'} not checked (deleted or merged by the target's automation right after the write, or not visible to this user). Open them from the run's result in History to check by eye.` : '';
            const expNote = expLines.length ? ` Blended by the policy, as expected: ${expLines.join('; ')}.` : '';
            if (hitLines.length) errors.push(`🔎 ${objType}: PII audit after the write — ${got} record(s)${ofAll} read back, ${audit.sampled} value(s) in ${cols.length} field(s): ${hitLines.join('; ')} in field(s) the policy does not cover. Something readable landed — roll the run back from History and widen the policy.${expNote}${shortNote}`);
            else if (!got) diagnostics.push(`🔎 ${objType}: the PII audit read none of the ${ids.length.toLocaleString('en-US')} written record(s) back, so nothing was checked (deleted or merged by the target's automation right after the write, or not visible to this user). To check by eye, open a few of the written records in the target.`);
            else diagnostics.push(`🔎 ${objType}: PII audit after the write — ${got} record(s)${ofAll} read back, ${audit.sampled} value(s) in ${cols.length} text field(s): nothing that looks like an e-mail, a phone, a card, an IBAN, an SSN or an Israeli ID outside the fields the policy blends.${expNote}${shortNote}`);
            if (got || hitLines.length) summary[objType].piiAudit = { records: got, ...(short > 0 ? { asked: ids.length } : {}), sampled: audit.sampled, fields: cols.length, hits: audit.hits, expected: audit.expected };
          }
        } catch (e) { diagnostics.push(`🔎 ${objType}: the PII audit could not read the written records back (${(e && e.message) || e}) — the data blending counts above are the engine's own. To check by eye, open a few of the written records in the target.`); }
      }
      summary[objType] = { ...(summary[objType] || {}), created: ok, failed: fail,
        ...(personContactsSkipped ? { personContactsSkipped } : {}),
        ...(usedBulk ? { viaBulk: true } : {}),
        ...(useUpsert ? { viaUpsert: upsertField } : {}),
        // The upsert split, when Salesforce reported it — `created` stays
        // the TOTAL written (every consumer reads it that way); these two
        // let displays break it into arms.
        ...(useUpsert && (upsCreated || upsUpdated)
          ? { upsertCreated: upsCreated, upsertUpdated: upsUpdated } : {}),
        ...(notProcessed ? { notProcessed } : {}),
        ...(unconfirmed ? { unconfirmed, unconfirmedSourceIds } : {}),   // 2026-11-14 — see the write loop
        // 2026-11-15: the thrown call's own message, so the pages can still
        // show the per-object failure and the "session expired" hint that
        // summary.error gave before a throw stopped replacing the summary.
        // writeRefused: every unanswered record sat in a call that was refused
        // before anything was saved (see the line pushed above).
        ...(chunkThrew ? { writeError: chunkThrew, ...(refusedN && refusedN === unconfirmed ? { writeRefused: true } : {}) } : {}),
        ...(piiRows ? { masked: piiRows.counts, maskedByField: piiRows.byField, maskedOf: recs.length, ...(piiRows.plain ? { maskedPlain: piiRows.plain } : {}) } : {}) };
      // B3 — one line for everything the aborted Bulk job did not confirm.
      // "not confirmed written" rather than "never attempted": when the job's
      // result files are unreadable after an abort we genuinely cannot tell,
      // and each record's own line in ↻ Retry failed says which case it is.
      if (notProcessed) {
        errors.push(`${objType}: ${notProcessed} record(s) were not confirmed written — the Bulk job was aborted when you cancelled, or an earlier Bulk upload of this object failed and the rest was not sent. Each one is listed under "↻ Retry failed" with its exact status.`);
      }
      // T11b honesty: say when the payload-value capture stopped, and when
      // labels could not be resolved because the target describe was missing.
      if (valuesCaptured >= VALUE_CAPTURE_MAX && fail > valuesCaptured) {
        diagnostics.push(`${objType}: captured the pushed field values for the first ${valuesCaptured} of ${fail} failed record(s) — capture stops at ${VALUE_CAPTURE_MAX} records to keep History inside the browser storage quota, so the rest carry the error message only.`);
      }
      if (fail > 0 && !tgtDescribeUsable) {
        diagnostics.push(`${objType}: the target describe could not be read, so field LABELS in the error text (e.g. "Billing State/Province") could not be resolved to API names — pushed values are shown only for fields the error names by API name.`);
      }
      // Owner-mapping outcome — surfaced as ⚠ notes, never failures.
      // O1 field-based matching gets ONE line with the full accounting; the
      // legacy Name-only notes below are untouched (shipped deployments read
      // them).
      if (fbIsQueue && !nodeFallback && ownerDefaulted) errors.push(`⚠ ${objType}: the fallback queue does not take ${objType} records in the target, so ${ownerDefaulted} record(s) with no matching owner belong to the user who ran the deployment.`);
      // said only when an owner was NOT found: a run whose owners were all found has nothing to warn about
      if (ownerKeyDup || ownerFellBack || ownerDefaulted) {
        const byTxt = sftkOwnerAutoByText(ownerBy);
        errors.push(`⚠ ${objType}: owners: ${ownerKeyMatched} found in the target${byTxt ? ` (${byTxt})` : ''}, ${ownerKeyDup} found more than once → fallback, ${ownerFellBack + ownerDefaulted} not found → fallback${nodeFallback ? '' : ' (no fallback user set — the target org assigned its default owner)'}${ownerQueueMatched ? `, ${ownerQueueMatched} kept their queue` : ''}.`);
      }
      // Source IDs that successfully inserted in target — cap at 2000 to keep
      // chrome.storage payloads sane on huge transfers. The picker reads this
      // to badge already-deployed records.
      if (transferredSourceIds.length) {
        summary[objType].transferredSourceIds = transferredSourceIds.slice(0, 2000);
      }
      // M3c — srcId→tgtId pairs for the studio's match memory (every node).
      // Callers merge these then strip them before persisting to History.
      if (idPairs.length) {
        summary[objType].idPairs = (summary[objType].idPairs || []).concat(idPairs).slice(0, 100000);
      }
      if (stampF && ok && !PROBE) summary[objType].stampedWith = stampF;
      // Target record refs → History renders them as clickable links.
      if (targetRecords.length) {
        summary[objType].targetRecords = targetRecords;
      }
      // Failed source IDs — drives the "↻ Retry failed" button on History
      // rows. Cap at 2000 entries; each is { id, error } so the UI can show
      // both the record reference and what went wrong.
      if (failedSourceIds.length) {
        summary[objType].failedSourceIds = failedSourceIds.slice(0, 2000);
      }
      // W9 — 📎 FILES PASS (node.includeFiles: the Builder's 📎 Files button and the Seeder set it).
      // Runs after this node's records landed so FirstPublishLocationId can
      // point at the mapped target records. Failures are per-file, never
      // fatal to the run.
      const filesTodo = '🔄 Rescan this deployment: the files still missing are listed at the top of its page, to move on their own.';
      if (!PROBE && node.includeFiles === true && recs.length && _runCancelled) {
        if (transferredSourceIds.length) errors.push(`${objType}: 📎 the run stopped before the files of the ${transferredSourceIds.length} record(s) it wrote were copied. ${filesTodo}`);
      } else if (!PROBE && node.includeFiles === true && recs.length) {
        try {
          const nodeIdMap = {};
          for (const sId of transferredSourceIds) { if (idMap[sId]) nodeIdMap[sId] = idMap[sId]; }
          // 📎 Records that already exist in the target never enter
          // transferredSourceIds, so v1 silently skipped their files (user
          // 2026-08-11 live run: 402 in sync → "It didn't catch the file").
          // Match the leftovers to their target rows by the node's key field
          // — single-field keys only, ambiguity fails closed, and a masked
          // key is never matched raw (PII fail-closed).
          // Only records the run did not disprove: a record refused for a
          // non-duplicate reason, unconfirmed, or never sent (cancel / stop)
          // is NOT "already in the target" (release QA 2026-11-14).
          const leftover = recs.filter(r => r?.Id && !nodeIdMap[r.Id]).filter(r => !notInSync.has(r.Id));
          const notPaired = recs.filter(r => r?.Id && !nodeIdMap[r.Id] && notInSync.has(r.Id)).length;
          if (notPaired) diagnostics.push(`ℹ ${objType}: 📎 ${notPaired} record(s) not written by this run were left out of the files pass — their write was refused for a reason other than a duplicate, was not confirmed, or was never sent, so nothing proves they are already in the target. Press 🔄 Rescan to see which of them the target holds now, fix what refused the rest (the errors of this run), and run again to bring their files.`);
          if (leftover.length) {
            const strat = node.matching && node.matching.strategy;
            if ((piiPolicyKeys || []).length > 0) {
              diagnostics.push(`ℹ ${objType}: 📎 ${leftover.length} already-in-target record(s) skipped for files — data blending is on, so matching them by their real key values is unsafe. Upload their files in the target by hand if they are needed there.`);
            } else if (strat === 'composite') {
              diagnostics.push(`ℹ ${objType}: 📎 ${leftover.length} already-in-target record(s) skipped for files — composite match keys aren't supported for the files pass yet (single-field keys only). To bring their files, match this object by one field (✏ Edit → Records → Matching) and run again.`);
            } else {
              const keyField = (node.matching && Array.isArray(node.matching.fields) && node.matching.fields[0])
                || node.matchField || 'Name';
              const esc = v => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
              const vals = [...new Set(leftover.map(r => r[keyField]).filter(v => v != null && v !== ''))];
              const tgtRows = [];
              for (let vi = 0; vi < vals.length; vi += 200) {
                const lits = vals.slice(vi, vi + 200).map(v => `'${esc(v)}'`).join(',');
                const q = await sfQueryAll(tgtOrgUrl, tgtSid,
                  `SELECT Id, ${keyField} FROM ${objType} WHERE ${keyField} IN (${lits})`, false);
                for (const x of (q.records || [])) tgtRows.push(x);
              }
              // notInSync is handed in (2026-11-15): the records left out above
              // were still walked here and counted again as "no target match" /
              // "ambiguous" — one record, two different explanations.
              const kp = sftkFileKeyPairs(recs, nodeIdMap, keyField, tgtRows, notInSync);
              Object.assign(nodeIdMap, kp.pairs);
              const matched = Object.keys(kp.pairs).length;
              if (matched || kp.ambiguous || kp.unmatched) {
                diagnostics.push(`ℹ ${objType}: 📎 ${matched} already-in-target record(s) matched by ${keyField} for the files pass${kp.ambiguous ? ` · ${kp.ambiguous} ambiguous (same ${keyField} on several target records — skipped)` : ''}${kp.unmatched ? ` · ${kp.unmatched} with no target match` : ''}.`);
              }
            }
          }
          if (Object.keys(nodeIdMap).length) {
            const fileStats = await sftkTransferFilesForNode(objType, srcOrgUrl, srcSid,
              tgtOrgUrl, tgtSid, nodeIdMap, (piiPolicyKeys || []).length > 0, errors, diagnostics, null, { is: () => _runCancelled, todo: filesTodo });
            summary[objType].files = fileStats;
          }
        } catch (e) {
          errors.push(`${objType}: 📎 files pass failed: ${e?.message || e}`);
        }
      }
      if (skippedForTarget.size) {
        // Non-fatal: surfaced in the result so the UI can show what was skipped,
        // without marking the whole transfer as failed/partial.
        summary[objType].skippedFields = [...skippedForTarget];
      }

      // ── Connect child-first children ─────────────────────────────────────
      // Children marked insertOrder:'childFirst' were inserted BEFORE this
      // node with every then-unresolvable reference field deferred (the parent
      // link plus any other lookup pointing at not-yet-created records). Now
      // that this node's records exist in the target, patch every deferred
      // field that resolves — exact field parity with default parent-first.
      if (PROBE) {
        const cfKidsP = (node.children || []).filter(c => c.insertOrder === 'childFirst' && (nodeRecs.get(c) || []).length).map(c => c.objectType || c.childSObject);
        if (cfKidsP.length) diagnostics.push(`🧪 ${cfKidsP.join(', ')}: child-first records are linked to ${objType} after insert — the dry run checked them without that link. The real run makes the link; check those records in the target after it.`);
      }
      for (const child of (node.children || []).filter(c => !PROBE && c.insertOrder === 'childFirst')) {
        const childObj  = child.objectType || child.childSObject;
        const childRecs = nodeRecs.get(child) || [];
        const linkedMap = nodePreLinked.get(child) || new Map();
        const deferred  = nodeDeferredRefs.get(child) || [];
        if (!childRecs.length || !child.field) continue;

        // Honor the child's field mapping for the parent-link field — the
        // insert path writes the MAPPED name, so the patch must too. A null
        // mapping means the user excluded the link entirely: nothing to wire.
        const linkMapping  = child.fieldMappings ? child.fieldMappings[child.field] : undefined;
        if (linkMapping === null) continue;
        const linkTgtField = linkMapping || child.field;

        const deferredByRec = new Map();
        for (const d of deferred) {
          if (!deferredByRec.has(d.srcId)) deferredByRec.set(d.srcId, []);
          deferredByRec.get(d.srcId).push(d);
        }

        const updates = [], updateHasLink = [];
        let connected = 0, connectFailed = 0, orphaned = 0;
        for (const cr of childRecs) {
          const childTgt = idMap[cr.Id];
          if (!childTgt) continue;   // child insert failed — already counted as failed
          const patch = {};
          let patchHasLink = false;
          for (const d of (deferredByRec.get(cr.Id) || [])) {
            const resolved = idMap[d.srcVal];
            if (!resolved) { if (d.isParentLink) orphaned++; continue; }
            patch[d.tgtField] = resolved;   // tgtField is already the mapped name
            d.done = true;                  // the late-link pass must not patch it again
            if (d.isParentLink) patchHasLink = true;
          }
          // Linked at insert (idMap hit) — re-point only if the parent was
          // re-created later in this run and its target id moved (stale link).
          if (linkedMap.has(cr.Id)) {
            const nowVal = cr[child.field] ? idMap[cr[child.field]] : null;
            if (nowVal && nowVal !== linkedMap.get(cr.Id)) {
              patch[linkTgtField] = nowVal;
              patchHasLink = true;
            } else {
              connected++;   // still correctly linked from insert time
            }
          }
          if (Object.keys(patch).length) {
            updates.push({ attributes: { type: childObj }, Id: childTgt, ...patch });
            updateHasLink.push(patchHasLink);
          }
        }

        // Patch in BATCH_SIZE chunks (engine settings; historically 200) with
        // PER-CHUNK error containment: one bad chunk (HTTP 500, session drop)
        // must not mark records patched by earlier chunks as failed — and
        // must never erase this parent's own summary.
        for (let ci = 0; ci < updates.length; ci += BATCH_SIZE) {
          const slice = updates.slice(ci, ci + BATCH_SIZE);
          try {
            const res = await sfCollectionsUpdate(tgtOrgUrl, tgtSid, slice);
            (Array.isArray(res) ? res : []).forEach((rr, j) => {
              const hasLink = updateHasLink[ci + j];
              if (rr.success) { if (hasLink) connected++; }
              else {
                if (hasLink) connectFailed++;
                errors.push(`${childObj}: linking to ${objType} failed — ${(rr.errors || []).map(x => x.message).join('; ')}`);
              }
            });
          } catch (linkErr) {
            for (let j = 0; j < slice.length; j++) if (updateHasLink[ci + j]) connectFailed++;
            errors.push(`${childObj}: linking to ${objType} failed — ${linkErr.message}`);
          }
        }

        if (summary[childObj]) {
          const sc = summary[childObj], add = (k, n) => { if (n || sc[k] === undefined) sc[k] = (Number(sc[k]) || 0) + n; };
          add('connected', connected);
          if (connectFailed) add('connectFailed', connectFailed);
          if (orphaned)      add('connectOrphaned', orphaned);
        }
        if (orphaned) {
          errors.push(`${childObj}: ${orphaned} record(s) were created but their ${objType} parent wasn't — left unlinked in the target.`);
        }
      }
    } catch (e) {
      nodeSourceIds.set(node, []);  // prevent children from using a broken parent
      errors.push(`${objType}: ${e.message}`);
      // 2026-11-15 (live check, network dropped): the object's live card stayed on "reading records…" after its
      // read threw. The page's card closes on this, with the reason (sftk-run-progress.js 'nodeError').
      postRunProgress({ phase: 'nodeError', obj: objType, message: String((e && e.message) || e) });
      summary[objType] = { created: 0, failed: 0, error: e.message };
      // Child-first children of THIS node may already be sitting in the target
      // unlinked — the connect step can't run without the parent. Say so.
      const cfKids = (node.children || [])
        .filter(c => c.insertOrder === 'childFirst' && (nodeRecs.get(c) || []).length)
        .map(c => c.objectType || c.childSObject);
      if (cfKids.length) {
        errors.push(`${objType}: failed before its child-first children could be linked — ${cfKids.join(', ')} records were created but remain unconnected.`);
      }
    } finally {
      if (sumBefore) summary[objType] = (summary[objType] && typeof sftkRunPartsMergeObj === 'function') ? sftkRunPartsMergeObj(sumBefore, summary[objType]) : (summary[objType] || sumBefore);
    }
  }

  // ── 🔗 Late links ─────────────────────────────────────────────────────────
  // Lookups deferred at insert because the record they point at was not in
  // the target yet and was created LATER — in this run, or in an earlier step
  // of the same multi-step run (the ledger). One PATCH per record, per object,
  // allOrNone:false, never fatal. Records whose own insert failed are skipped
  // (already counted). What still waits goes back to the ledger; with no
  // ledger it is said now, with what to do.
  const lateItems = [];
  for (const [node, refs] of nodeLateRefs) {
    const o = node.objectType || node.childSObject;
    for (const d of refs) if (!d.done && !d.isParentLink && d.inTree) lateItems.push({ objType: o, srcId: d.srcId, tgtField: d.tgtField, srcVal: d.srcVal, refObj: d.refObj });
  }
  if (!PROBE && ledger && Array.isArray(ledger.lateRefs)) { lateItems.push(...ledger.lateRefs); ledger.lateRefs = []; }
  if (PROBE && lateItems.length) diagnostics.push(`🧪 ${lateItems.length} lookup(s) are connected after insert in a real run (🔗 late links) — not checked by the dry run. The real run's log says how many were connected and how many could not be.`);
  // A stopped run connects them too (2026-12-19): both records of such a lookup ARE in the target, and the run that
  // continues does not write them again. What waits for a record not reached is kept for that run.
  if (_runCancelled && ledger && !PROBE) ledger.stopped = true;
  if (lateItems.length && !PROBE) {
    const LATE_BATCH = 200;
    const byObj = new Map();
    for (const it of lateItems) { if (!byObj.has(it.objType)) byObj.set(it.objType, []); byObj.get(it.objType).push(it); }
    for (const [objType, items] of byObj) {
      const byId = new Map(), fieldsHit = new Map(), unresolved = new Map(), unresolvedObj = new Map(), waiting = [], carried = new Set();
      for (const d of items) {
        const me = idMap[d.srcId] || d.tgtId;   // tgtId: written by an earlier run that stopped
        if (!me) continue;
        const to = idMap[d.srcVal] || known[d.srcVal];
        if (!to) { waiting.push(d); unresolved.set(d.tgtField, (unresolved.get(d.tgtField) || 0) + 1); unresolvedObj.set(d.tgtField, d.refObj); continue; }
        const p = byId.get(me) || { attributes: { type: objType }, Id: me };
        p[d.tgtField] = to; byId.set(me, p); if (d.tgtId) carried.add(me);
        fieldsHit.set(d.tgtField, (fieldsHit.get(d.tgtField) || 0) + 1);
      }
      const updates = [...byId.values()];
      let ok = 0, failed = 0;
      for (let ci = 0; ci < updates.length; ci += LATE_BATCH) {
        const slice = updates.slice(ci, ci + LATE_BATCH);
        try {
          const res = await sfCollectionsUpdate(tgtOrgUrl, tgtSid, slice);
          (Array.isArray(res) ? res : []).forEach((rr, j) => {
            if (rr.success) ok++;
            // the stopped run was rolled back since: its record is gone, and so is the lookup
            else if (carried.has((slice[j] || {}).Id) && (rr.errors || []).some(x => /^(ENTITY_IS_DELETED|INVALID_CROSS_REFERENCE_KEY)$/.test(x.statusCode || ''))) return;
            else { failed++; errors.push(`${objType}: connecting a lookup after insert failed — ${(rr.errors || []).map(x => x.message).join('; ')}`); }
          });
        } catch (e) { failed += slice.length; errors.push(`${objType}: connecting lookups after insert failed — ${e?.message || e}`); }
      }
      const fl = m => [...m].map(([f, n]) => `${f} ×${n}`).join(', ');
      if (ok || failed) {
        if (summary[objType]) summary[objType].lateLinked = (summary[objType].lateLinked || 0) + ok;
        diagnostics.push(`${objType}: 🔗 ${ok} record(s) connected after insert (${fl(fieldsHit)}) — the records they point at were created later in this run${failed ? `; ${failed} could not be connected` : ''}.`);
      }
      if (waiting.length) {
        if (ledger) ledger.lateRefs.push(...waiting);
        else {
          const n = waiting.length;
          const objs = [...new Set(unresolvedObj.values())].join(', ');
          if (_runCancelled) errors.push(`⚠ ${objType}: ${n} lookup value(s) are empty (${fl(unresolved)}) — the ${objs} record they point at was not reached before the run stopped. Deploy the rest, then fill them on the records this run wrote.`);
          else errors.push(`⚠ ${objType}: ${n} lookup value(s) left empty (${fl(unresolved)}) — the ${objs} record they point at is neither in the target nor created by this run. Deploy it first, or widen this deployment to include it.`);
        }
      }
    }
  }

  // ── 🧪 DRY RUN — every payload in one transaction Salesforce rolls back ──
  // Each node above handed its chunk to probeSubs instead of writing it. One
  // composite request now carries them all, parents before children (the
  // nodes were walked in insert order), with the poison last. Errors surface
  // one level at a time (the first failing subrequest halts the rest), so a
  // refused row — and every row that points at it — leaves the next round,
  // until a round fails on the poison alone. Verdict per record: would be
  // written · refused (with Salesforce's own error) · not checked (its parent
  // would be refused) · not reached (rounds ran out).
  let probeResult = null;
  if (PROBE) {
    probeResult = { sample: PL.sample * PL.maxWindows, perTransaction: PL.sample, rounds: 0, persisted: [], updatedExisting: [], byObj: {}, objects: probeSubs.length };
    const verdict = new Map();   // ref → Map(srcId → { state, errors })
    for (const s of probeSubs) verdict.set(s.ref, new Map(s.rows.map(r => [r.srcId, { state: 'unreached' }])));
    const live = probeSubs.map(s => ({ ref: s.ref, objType: s.objType, upsertField: s.upsertField, rows: s.rows.slice() }));
    // rows set aside (an earlier step creates what they point at) take their children with them
    const earlierByRef = {};
    for (const s of probeSubs) if (s.earlier && s.earlier.length) earlierByRef[s.ref] = s.earlier;
    if (Object.keys(earlierByRef).length) {
      const dropped = sftkProbeCascade(live, earlierByRef);
      for (const [ref, ids] of Object.entries(dropped)) for (const id of ids) verdict.get(ref).set(id, { state: 'cascade' });
    }
    // 2026-12-11: more than PL.maxSubs object levels are dealt into several rolled-back transactions
    // (sftkProbeWindows) — it used to be "nothing was checked" for the whole deployment.
    if (probeSubs.length) {
      let round = 0;
      // The first verdict a record gets stands: a parent sent again in a later transaction (for the children that
      // did not fit beside it) is not judged twice.
      const setV = (ref, id, v) => { const vm = verdict.get(ref), cur = vm.get(id); if (!cur || cur.state === 'unreached') vm.set(id, v); };
      // review 2026-12-11: with more than PL.maxSubs objects the parents travel again with every further group of
      // objects, so the same records need that many times the transactions. With the budget of one group, 5,000
      // parents and 7 child objects left 3 whole objects "not reached".
      const liveSubs = live.filter(s => s.rows.length).length;
      const winMax = PL.maxWindows * (liveSubs > PL.maxSubs ? Math.ceil((liveSubs - 1) / (PL.maxSubs - 1)) : 1);
      const plan = sftkProbeWindows(live, PL.sample, winMax, PL.maxSubs);
      probeResult.windows = plan.windows.length;
      // a row whose own chain of parents is deeper than one transaction: named as such, never "not reached"
      for (const [ref, ids] of Object.entries(plan.left || {})) for (const id of ids) verdict.get(ref).set(id, { state: 'unreached', left: true });
      for (const [ref, ids] of Object.entries(plan.deep || {})) for (const id of ids) verdict.get(ref).set(id, { state: 'deep' });
      probeResult.maxWindows = winMax;
      probeResult.left = Object.values(plan.left).reduce((t, a) => t + a.length, 0) - Object.values(plan.deep || {}).reduce((t, a) => t + a.length, 0);
      try {
        for (let w = 0; w < plan.windows.length; w++) {
          if (_runCancelled) { probeStopNote(); break; }
          const win = plan.windows[w];
          // a parent an earlier transaction refused takes the children of this one with it, unsent
          const gone = {};
          for (const s of win) {
            const vm = verdict.get(s.ref);
            const ids = s.rows.filter(r => { const st = (vm.get(r.srcId) || {}).state; return st === 'refused' || st === 'cascade'; }).map(r => r.srcId);
            if (ids.length) gone[s.ref] = ids;
          }
          if (Object.keys(gone).length) {
            const dropped = sftkProbeCascade(win, gone);
            for (const [ref, ids] of Object.entries(dropped)) for (const id of ids) setV(ref, id, { state: 'cascade' });
          }
          let wr = 0;
          while (wr < PL.maxRounds) {
            wr++; round++;
            if (_runCancelled) { probeStopNote(); break; }
            const sending = win.filter(s => s.rows.length);
            if (!sending.length) break;
            postRunProgress({ phase: 'probe', round, win: w + 1, wins: plan.windows.length, subs: sending.map(s => ({ obj: s.objType, n: s.rows.length })) });
            const resp = await sfProbeComposite(tgtOrgUrl, tgtSid, sftkProbeCompositeBody(sending, API_VERSION, o => _runDupBypassFor(o)));
            const parsed = sftkProbeParseRound(sending, resp);
            probeResult.rounds = round;
            if (parsed.persisted.length) probeResult.persisted.push(...parsed.persisted);
            // an upsert that only UPDATED an existing target record: real only when the round was not
            // rolled back (the poison did not fail). Never handed to the delete below.
            if (parsed.updated.length && parsed.poisonFailed !== true) probeResult.updatedExisting.push(...parsed.updated);
            if (parsed.poisonFailed === false) { errors.push('🧪 dry run: the poison record was ACCEPTED, so this round was not rolled back — see the persisted-record check below.'); }
            const failIdx = parsed.subs.findIndex(x => x.state === 'failing' || x.state === 'error');
            for (let k = 0; k < parsed.subs.length; k++) {
              const sub = sending[k], res = parsed.subs[k];
              if (failIdx === -1 || k < failIdx) { for (const row of sub.rows) setV(sub.ref, row.srcId, { state: 'ok' }); }
              else if (k === failIdx) {
                if (res.state === 'error') for (const row of sub.rows) setV(sub.ref, row.srcId, { state: 'refused', errors: [{ statusCode: 'SUBREQUEST_REFUSED', message: res.error }] });
                else for (const row of res.rows) setV(sub.ref, row.srcId, row.state === 'refused' ? { state: 'refused', errors: row.errors } : { state: 'ok' });
              }   // the subrequests after it were not evaluated in this round: they stay as they are
            }
            if (failIdx === -1) break;
            const fs = sending[failIdx], fr = parsed.subs[failIdx];
            // what THIS round refused (not the verdict: a parent judged earlier keeps its first verdict)
            const refusedIds = fr.state === 'error' ? fs.rows.map(r => r.srcId) : fr.rows.filter(x => x.state === 'refused').map(x => x.srcId);
            if (!refusedIds.length) break;
            const dropped = sftkProbeCascade(win, { [fs.ref]: refusedIds });
            for (const [ref, ids] of Object.entries(dropped)) for (const id of ids) setV(ref, id, { state: 'cascade' });
            if (failIdx === sending.length - 1) break;   // nothing after it was waiting
          }
        }
        // ── duplicates inside the run (sftkProbeDupeParts) ──
        if (!_runCancelled) {
          let dupeObjs = null;
          try {
            const dq = await sfQueryAll(tgtOrgUrl, tgtSid, 'SELECT SobjectType FROM DuplicateRule WHERE IsActive = true', false);
            dupeObjs = new Set(((dq && dq.records) || []).map(r => r.SobjectType));
          } catch (_) { diagnostics.push('🧪 The duplicate rules of the target could not be listed, so records that duplicate each other inside this run were not looked for. Press 🧪 Dry run again; if it stays, check that this user may read the duplicate rules of the target.'); }
          const rowOf = new Map(probeSubs.map(x => [x.ref, new Map(x.rows.map(r => [r.srcId, r]))]));
          const inRun = probeResult.inRun = { checked: 0, refused: 0, unchecked: 0, objects: [] };
          for (const s of (dupeObjs ? probeSubs : [])) {
            if (_runCancelled) break;
            if (!dupeObjs.has(s.objType) || _runDupBypassFor(s.objType) === true) continue;
            const vm = verdict.get(s.ref);
            const cands = s.rows.map((row, idx) => ({ row, idx })).filter(x => (vm.get(x.row.srcId) || {}).state === 'ok');
            if (cands.length < 2) continue;
            // the parents these records point at travel with them, each level in ONE call (so they are not compared again)
            const anc = new Map(); let selfRef = false;
            const walk = row => { for (const v of Object.values(row.payload || {})) {
              const t = sftkProbeParseToken(v); if (!t) continue;
              if (t.ref === s.ref) { selfRef = true; continue; }
              const pr = rowOf.get(t.ref) && rowOf.get(t.ref).get(t.srcId); if (!pr) continue;
              if (!anc.has(t.ref)) anc.set(t.ref, new Map());
              if (!anc.get(t.ref).has(t.srcId)) { anc.get(t.ref).set(t.srcId, pr); walk(pr); }
            } };
            for (const c of cands) walk(c.row);
            const ancSubs = () => probeSubs.filter(x => anc.has(x.ref)).map(x => ({ ref: x.ref, objType: x.objType, upsertField: x.upsertField, rows: x.rows.filter(r => anc.get(x.ref).has(r.srcId)) }));
            const realBulk = profile.apiMode === 'bulk' || (profile.apiMode !== 'sync' && s.rows.length >= BULK_MIN);
            const realBatch = realBulk ? 200 : BATCH_SIZE;
            const plan = (selfRef || ancSubs().some(x => x.rows.length > PL.sample)) ? { take: 0, parts: [] }
              : sftkProbeDupeParts(cands.map(c => c.idx), realBatch, PL.maxSubs - anc.size, PL.sample);
            const left = cands.length - plan.take;
            if (!plan.parts.length) {
              if (plan.take === 0 && cands.length >= 2 && (selfRef || PL.maxSubs - anc.size < 2 || ancSubs().some(x => x.rows.length > PL.sample))) { inRun.unchecked += cands.length; diagnostics.push(`🧪 ${s.objType}: records that duplicate each other inside this run were not looked for — this level sits too deep in the tree for one rolled-back transaction. The real run reports each record Salesforce refuses as a duplicate.`); }
              continue;
            }
            const used = cands.slice(0, plan.take);
            inRun.checked += used.length; inRun.unchecked += left;
            const newly = [];
            for (let p = 0; p < plan.parts.length && !_runCancelled; p++) {
              const G = PL.maxSubs - anc.size, groups = [];
              for (let g = 0; g < G; g++) {
                const rows = used.filter((c, i) => plan.parts[p][i] === g && (vm.get(c.row.srcId) || {}).state === 'ok').map(c => c.row);
                if (rows.length) groups.push({ ref: `${s.ref}g${g}`, objType: s.objType, upsertField: s.upsertField, rows });
              }
              if (groups.length < 2) continue;
              const base = ancSubs(), win = [...base, ...groups];
              let wr = 0;
              while (wr < PL.maxRounds) {
                wr++; round++;
                if (_runCancelled) { probeStopNote(); break; }
                const sending = win.filter(x => x.rows.length);
                if (sending.filter(x => groups.includes(x)).length < 2) break;
                postRunProgress({ phase: 'probe', round, win: p + 1, wins: plan.parts.length, subs: sending.map(x => ({ obj: x.objType, n: x.rows.length })) });
                const resp = await sfProbeComposite(tgtOrgUrl, tgtSid, sftkProbeCompositeBody(sending, API_VERSION, o => _runDupBypassFor(o)));
                const parsed = sftkProbeParseRound(sending, resp);
                probeResult.rounds = round;
                if (parsed.persisted.length) probeResult.persisted.push(...parsed.persisted);
                if (parsed.updated.length && parsed.poisonFailed !== true) probeResult.updatedExisting.push(...parsed.updated);
                if (parsed.poisonFailed === false) { errors.push('🧪 dry run: the poison record was ACCEPTED, so this round was not rolled back — see the persisted-record check below.'); }
                const failIdx = parsed.subs.findIndex(x => x.state === 'failing' || x.state === 'error');
                if (failIdx === -1) break;
                const fsub = sending[failIdx], fr = parsed.subs[failIdx];
                if (!groups.includes(fsub) || fr.state === 'error') { diagnostics.push(`🧪 ${s.objType}: the look for duplicates inside this run stopped early (${fr.error || 'a parent level was refused in this pass'}) — what it found until then stands. Fix that refusal and press 🧪 Dry run again to finish the look.`); p = plan.parts.length; break; }
                const bad = fr.rows.filter(x => x.state === 'refused');
                if (!bad.length) break;
                for (const x of bad) {
                  // only a duplicate verdict is new knowledge here: any other refusal in this pass is an effect of the split
                  if (!(x.errors || []).some(e => e && e.statusCode === 'DUPLICATES_DETECTED')) continue;
                  vm.set(x.srcId, { state: 'refused', inRun: true, errors: x.errors.map(e => ({ ...e, message: `${e.message || 'Duplicate'} — it duplicates another record of this same run` })) });
                  newly.push(x.srcId);
                }
                sftkProbeCascade(win, { [fsub.ref]: bad.map(x => x.srcId) });
                if (failIdx === sending.length - 1) break;
              }
            }
            if (newly.length) {
              inRun.refused += newly.length; inRun.objects.push(s.objType);
              // what hangs under a record refused here is never written in a real run either
              const copy = probeSubs.map(x => ({ ref: x.ref, objType: x.objType, upsertField: x.upsertField, rows: x.rows.slice() }));
              const dropped = sftkProbeCascade(copy, { [s.ref]: newly });
              for (const [ref, ids] of Object.entries(dropped)) for (const id of ids) { const cur = verdict.get(ref).get(id); if (cur && cur.state === 'ok') verdict.get(ref).set(id, { state: 'cascade' }); }
            }
            diagnostics.push(`🧪 ${s.objType}: ${used.length} record(s) that passed were sent again in calls that stand for the real run's batches (${realBulk ? 'Bulk API — Salesforce works in chunks of 200' : `batch size ${realBatch}`}) — ${newly.length ? `${newly.length} would be refused as a duplicate of another record of this same run` : 'none duplicates another record of this run'}${left > 0 ? `; ${left} more were not compared this way` : ''}.`);
          }
        }
        // ── which record a duplicate rule names (sftkProbeDupAskBody, 2026-12-14) ── a Collections answer does not
        // say it, so each record a duplicate rule refused is asked about alone, in a call that is rolled back: the
        // first 10 of an object. Its card then offers the pairing with the record Salesforce names.
        if (!_runCancelled && typeof sftkProbeDupAskBody === 'function' && typeof sftkDupNamed === 'function') {
          for (const s of probeSubs) {
            if (s.upsertField) continue;   // an upsert finds its record by the external id: nothing to pair
            const vm = verdict.get(s.ref);
            let asked = 0, named = 0, notAsked = 0;
            for (const row of s.rows) {
              if (_runCancelled) break;
              const v = vm.get(row.srcId);
              if (!v || v.state !== 'refused' || v.inRun || !(v.errors || []).some(e => e && e.statusCode === 'DUPLICATES_DETECTED')) continue;
              const own = sftkDupNamed(v.errors, s.objType);   // an answer that names the record itself needs no question
              if (own.ids.length || own.allowSave !== null) { v.dup = own; continue; }
              // a record under a parent this run would create cannot be sent alone
              if (asked >= 10 || Object.values(row.payload || {}).some(x => sftkProbeParseToken(x))) { notAsked++; continue; }
              asked++;
              try {
                const a = sftkProbeDupAskParse(await sfProbeComposite(tgtOrgUrl, tgtSid, sftkProbeDupAskBody(s.objType, row.payload, API_VERSION, _runDupBypassFor(s.objType) === true)), s.objType);
                if (a.persisted.length) probeResult.persisted.push(...a.persisted);
                if (a.named) { v.dup = a.named; if (a.named.ids.length) named++; }
              } catch (_) { /* no answer for this record: its card keeps the general advice */ }
            }
            if (asked || notAsked) diagnostics.push(`🧪 ${s.objType}: Salesforce was asked which record each of ${asked} record(s) refused by a duplicate rule is taken for, one rolled-back call a record — it named a record for ${named}${notAsked ? `; ${notAsked} more were not asked (the first 10 of an object are, and a record under a parent this run would create cannot be sent alone). Fix the ones named, then press 🧪 Dry run again: the next ones are asked then` : ''}.`);
          }
        }
      } catch (e) {
        errors.push(`🧪 dry run stopped: ${(e && e.message) || e}`);
      }
      // A persisted record would break the one promise a dry run makes. The
      // poison guarantees the rollback; this is the check that it did.
      if (probeResult.persisted.length) {
        const byObj = new Map();
        for (const p of probeResult.persisted) { if (!byObj.has(p.objType)) byObj.set(p.objType, []); byObj.get(p.objType).push(p.id); }
        for (const [o, ids] of byObj) {
          try {
            const found = [], del = [];
            for (let pi = 0; pi < ids.length; pi += 200) {   // all of them, not the first 200 (hunt 2026-12-19)
              const lit = ids.slice(pi, pi + 200).map(id => `'${String(id).replace(/'/g, '')}'`).join(',');
              const q = await sfQueryAll(tgtOrgUrl, tgtSid, `SELECT Id FROM ${o} WHERE Id IN (${lit})`, false);
              const here = (q && Array.isArray(q.records)) ? q.records.map(r => r.Id) : [];
              if (!here.length) continue;
              found.push(...here);
              const d = await sfCollectionsDelete(tgtOrgUrl, tgtSid, here);
              if (Array.isArray(d)) del.push(...d);
            }
            if (!found.length) { diagnostics.push(`🧪 ${o}: Salesforce answered ${ids.length} id(s) as written in a dry-run round, and a re-read shows none of them in the org — rolled back as intended.`); continue; }
            const delOk = del.filter(r => r.success).length;
            errors.push(`🧪 ${o}: ${found.length} record(s) from the dry run WERE written (the transaction did not roll back) — ${delOk} deleted again to the Recycle Bin${delOk < found.length ? `, ${found.length - delOk} could NOT be deleted: ${found.slice(0, 10).join(', ')}` : ''}.`);
            probeResult.persistedFound = (probeResult.persistedFound || 0) + found.length;
          } catch (e) { errors.push(`🧪 ${o}: could not check whether dry-run records persisted (${(e && e.message) || e}) — look for records created in the last minute.`); }
        }
      }
      // Records that were in the target BEFORE the dry run and that an upsert of a round that did not roll back
      // wrote over: they are not the dry run's to delete, and their old values cannot be read back from here.
      // Said out loud, with the ids, and the run counts as failed.
      if (probeResult.updatedExisting.length) {
        const byObj = new Map();
        for (const p of probeResult.updatedExisting) { if (!byObj.has(p.objType)) byObj.set(p.objType, []); byObj.get(p.objType).push(p.id); }
        for (const [o, ids] of byObj) {
          errors.push(`🧪 ${o}: ${ids.length} record(s) that were already in the target were UPDATED by a dry-run round that did not roll back. They were not deleted, and the field values the update overwrote were not restored — review them: ${ids.slice(0, 10).join(', ')}${ids.length > 10 ? ` and ${ids.length - 10} more` : ''}.`);
        }
      }
      // Verdicts → summary. A node is a subrequest; the same object at two
      // levels (Account under Account) merges into one line.
      // every record that was not sent says why itself, and a child-first record that it was checked without its link
      const unsentWhy = typeof sftkProbeChildVerdicts === 'function' ? sftkProbeChildVerdicts(probeSubs, verdict, PL.maxSubs) : {};
      for (const s of probeSubs) {
        const o = s.objType, vm = verdict.get(s.ref);
        const noLinkNote = (typeof sftkProbeNoLinkNote === 'function' && s.node && s.node !== profile.tree) ? sftkProbeNoLinkNote(s.node) : '';
        const linkTgt = noLinkNote ? ((s.node.fieldMappings && s.node.fieldMappings[s.node.field]) || s.node.field) : '';
        const agg = probeResult.byObj[o] = probeResult.byObj[o] || { probed: 0, wouldWrite: 0, refused: 0, cascade: 0, unreached: 0, earlier: 0, sampledOf: 0 };
        const info = probeNodeInfo.get(s.node) || {};
        if (info.sampledOf) agg.sampledOf += info.sampledOf;
        if (!summary[o]) summary[o] = { created: 0, failed: 0 };
        // every record that was not sent is counted; the first 200 an object are named
        const noteUnsent = (id, label, text) => { summary[o].probeUnsentN = (summary[o].probeUnsentN || 0) + 1; const u = summary[o].probeUnsent = summary[o].probeUnsent || []; if (u.length < 200) u.push({ id, label: label || id, error: text }); };
        for (const _id of (s.earlier || [])) { agg.probed++; agg.earlier++; const t = (unsentWhy[s.ref] || {})[_id]; if (t) noteUnsent(_id, (s.earlierLabel || {})[_id], t); }
        const fails = summary[o].probeFailed = summary[o].probeFailed || [];
        for (const row of s.rows) {
          const v = vm.get(row.srcId) || { state: 'unreached' };
          agg.probed++;
          const noLink = (noLinkNote && (row.payload[linkTgt] == null || row.payload[linkTgt] === '')) ? noLinkNote : '';
          if (noLink && (v.state === 'ok' || v.state === 'refused')) agg.noLink = (agg.noLink || 0) + 1;
          const unsent = (unsentWhy[s.ref] || {})[row.srcId];
          if (unsent) noteUnsent(row.srcId, row.label, unsent);
          // the records that would be written are named too, the first 200 an object (owner 2026-12-06: "in the show records, we show only failed")
          if (v.state === 'ok') { agg.wouldWrite++; const w = summary[o].probeWould = summary[o].probeWould || []; if (w.length < 200) w.push({ id: row.srcId, label: row.label || row.srcId, ...(noLink ? { note: noLink } : {}) }); }
          else if (v.state === 'refused') {
            agg.refused++;
            const msg = (v.errors || []).map(e => (e.statusCode === 'DUPLICATES_DETECTED' && !/DUPLICATES_DETECTED/.test(e.message || '')) ? `${e.message} [DUPLICATES_DETECTED]` : (e.message || e.statusCode || 'refused')).map(m => (typeof sftkOrgWords === 'function' ? sftkOrgWords(m) : m)).join('; ');
            errors.push(`${o}: ${msg}`); probeResult.refusedLines = (probeResult.refusedLines || 0) + 1;
            const named = [];
            for (const e of (v.errors || [])) for (const fn of (Array.isArray(e.fields) ? e.fields : [])) if (fn && !named.includes(fn)) named.push(fn);
            const notes = named.slice(0, 5).map(fn => Object.prototype.hasOwnProperty.call(row.payload, fn) ? { field: fn, sent: sftkTruncValue(row.payload[fn], 120) } : { field: fn, absent: true });
            if (fails.length < 2000) fails.push({ id: row.srcId, error: msg, label: row.label || row.srcId, ...(((v.errors || [])[0] || {}).statusCode ? { code: String(v.errors[0].statusCode) } : {}), ...(notes.length ? { fields: notes } : {}), ...(noLink ? { note: noLink } : {}), ...(v.dup ? { dup: v.dup } : {}) });
          }
          else if (v.state === 'cascade') agg.cascade++;
          else if (v.state === 'deep') agg.deep = (agg.deep || 0) + 1;
          else agg.unreached++;
        }
      }
      for (const [o, agg] of Object.entries(probeResult.byObj)) {
        const s = summary[o];
        s.created = 0; s.failed = agg.refused; s.probe = agg;
        delete s.transferredSourceIds; delete s.idPairs; delete s.targetRecords;
        if (s.probeFailed && s.probeFailed.length) s.failedSourceIds = s.probeFailed;
        delete s.probeFailed;
        if (s.probeWould && s.probeWould.length) s.wouldSourceIds = s.probeWould;
        delete s.probeWould;
        if (s.probeUnsent && s.probeUnsent.length) { s.unsentSourceIds = s.probeUnsent; s.unsentTotal = s.probeUnsentN || s.probeUnsent.length; }
        delete s.probeUnsent; delete s.probeUnsentN;
        postRunProgress({ phase: 'probeDone', obj: o, ...agg });
        diagnostics.push(`🧪 ${o}: ${agg.probed} record(s) in a transaction Salesforce rolled back — ${agg.wouldWrite} would be written, ${agg.refused} refused${agg.cascade ? `, ${agg.cascade} not checked (their parent would be refused)` : ''}${agg.earlier ? `, ${agg.earlier} not checked (they point at a record an earlier step of this run creates)` : ''}${agg.unreached ? `, ${agg.unreached} not reached` : ''}${agg.deep ? `, ${agg.deep} not checked (deeper than ${PL.maxSubs} object levels)` : ''}${agg.sampledOf ? ` · a sample: the first ${agg.probed} of ${agg.sampledOf}` : ''}.`);
        if (agg.deep) diagnostics.push(`🧪 ${o}: ${agg.deep} record(s) were not checked — with their parents they span more than ${PL.maxSubs} object levels, the most Salesforce takes in one rolled-back transaction. Every level above them was checked. To check these too: deploy the upper levels first (a parent already in the target is not a level), then run the dry run again.`);
        if (agg.noLink) diagnostics.push(`🧪 ${o}: ${agg.noLink} child-first record(s) were checked without their parent link — the link is written after the insert, which a dry run rolls back. To have the link checked, set ${o} to parent first in the deployment and run the dry run again.`);
      }
      if (probeResult.left) diagnostics.push(`🧪 ${probeResult.left} record(s) were not checked: they did not fit the ${probeResult.maxWindows || PL.maxWindows} rolled-back transactions a dry run sends. To check them, dry-run fewer records or fewer objects at a time.`);
      diagnostics.push(`🧪 Dry run limits: every selected record up to ${PL.sample * PL.maxWindows} per object, ${PL.sample} per object in each rolled-back transaction (${probeResult.windows} here); a record of one transaction is not seen by the rules of another; triggers and flows really ran and were rolled back with the transaction (their e-mails and queued jobs were cancelled too; the one exception is a platform event set to “Publish Immediately”, which was sent for real); 🔗 lookups connected after insert and 📎 files were not checked; row locks and limits at full volume can still differ; records that duplicate ANOTHER RECORD OF THIS RUN are looked for by sending the records that passed again in calls that stand for the real run’s batches — a different batch size in the real run can change which of them are refused.`);
    } else {
      diagnostics.push('🧪 dry run: nothing to send — no record reached a write. Tick records under Insert or Changed, then press 🧪 Dry run again.');
    }
  }

  // Dedupe identical per-record errors — 20 contacts that all fail with
  // "Required fields are missing: [LastName]" should show ONE row + a count,
  // not 20 identical lines that eat the visible error window.
  const dedupedErrors = [];
  const seen = new Map();   // msg → count
  for (const e of errors) {
    const prev = seen.get(e) || 0;
    seen.set(e, prev + 1);
    if (prev === 0) dedupedErrors.push(e);
  }
  // Annotate the high-count messages so the user knows it wasn't a one-off.
  for (let i = 0; i < dedupedErrors.length; i++) {
    const c = seen.get(dedupedErrors[i]) || 1;
    if (c > 1) dedupedErrors[i] = `${dedupedErrors[i]}  (×${c})`;
  }

  // POST-RUN VERIFICATION (campaign 3, phase 1 — the one write discipline).
  // Every count above comes from the Collections / Bulk SaveResults. Nothing
  // had re-read the org (the studio sweep found this on 2026-09-27), so a
  // record that a trigger deleted, or a write that did not persist, was still
  // "created". One query per 200 written records per object, the first 2,000
  // per object (History keeps at most that many ids anyway). The result
  // carries summary[obj].verified = { checked, found, sampled }; a shortfall
  // is an ℹ note — the counts stay Salesforce's answer, the note says what
  // the org shows now. Callers show "verified" only from this field.
  // 🧪 a dry run wrote nothing — there is nothing to re-read.
  if (!PROBE) try {
    for (const [obj, s] of Object.entries(summary)) {
      if (!s || s.error || s.skipped) continue;
      const tgtIds = (s.transferredSourceIds || []).map(id => idMap[id]).filter(Boolean);
      if (!tgtIds.length) continue;
      const CAP = 2000;
      const check = tgtIds.slice(0, CAP);
      let found = 0;
      for (let i = 0; i < check.length; i += 200) {
        const lit = check.slice(i, i + 200).map(id => `'${String(id).replace(/'/g, '')}'`).join(',');
        const q = await sfQueryAll(tgtOrgUrl, tgtSid, `SELECT Id FROM ${obj} WHERE Id IN (${lit})`, false);
        if (q && q.error) throw new Error(`${obj}: ${q.error}`);
        found += (q && Array.isArray(q.records)) ? q.records.length : 0;
      }
      s.verified = { checked: check.length, found, sampled: tgtIds.length > CAP };
      if (found < check.length) {
        diagnostics.push(`${obj}: re-read after the run found ${found} of ${check.length} written record(s) in the target — ${check.length - found} not there now (deleted by automation, or the write did not persist). Press 🔄 Rescan: a record that is gone is listed under Insert again — check the target's flows and triggers on ${obj} before deploying it again`);
      }
    }
  } catch (e) {
    diagnostics.push(`post-run re-read could not finish (${(e && e.message) || e}) — the counts above are Salesforce's answers to the writes, not a re-read. Press 🔄 Rescan to see what the target holds now`);
  }

  // the name table: what this run added is kept for the next one (never by a dry run)
  if (piiNamesNote) diagnostics.push(piiNamesNote);
  {
    // the register holds names (people, companies) and, since 2026-12-02, values (IDs, numbers, addresses)
    const sum = (vals, f) => Object.keys(piiReg).reduce((a, k) => a + ((piiReg[k] && !piiReg[k].ppl && !!piiReg[k].vals === vals && f(piiReg[k])) || 0), 0);
    const held = sum(false, s => s.own && s.own.size), moved = sum(false, s => s.moved), full = sum(false, s => s.full);
    const vHeld = sum(true, s => s.own && s.own.size), vMoved = sum(true, s => s.moved), vFull = sum(true, s => s.full);
    if (held) diagnostics.push(`🎭 names: ${held.toLocaleString('en-US')} different people and companies hold a blended name of their own in this target${moved ? ` (${moved.toLocaleString('en-US')} took the next free name in this run)` : ''}`);
    if (full) diagnostics.push(`🎭 names: ${full.toLocaleString('en-US')} value(s) share a blended name with another — the name lists ran out. Split the run by object, or use the treatment "pseudonym" for that field`);
    if (vHeld) diagnostics.push('🎭 values: ' + vHeld.toLocaleString('en-US') + ' different source values (ID and phone numbers, card and account numbers, e-mail addresses, streets, codes) hold a blended value of their own in this target' + (vMoved ? ' (' + vMoved.toLocaleString('en-US') + ' took another value in this run: their first was held by a different source value)' : ''));
    if (vFull) diagnostics.push('🎭 values: ' + vFull.toLocaleString('en-US') + ' value(s) share a blended value with another — the field is too short to hold this many different values (a field of 3 digits holds 1,000). Where the target field must be unique, lengthen the field or leave it out of blending');
    const joined = (piiReg.people && piiReg.people.joined) || 0;
    if (joined) diagnostics.push('🎭 same person: ' + joined.toLocaleString('en-US') + ' record(s) took the blended name of a record of another object that holds the same e-mail address and last name (a Contact and a Lead of one person). Two people who share one address and one last name read as one person: give each an address of their own in the source if they must get two names');
    if (!PROBE && piiNamesKey && (held || vHeld)) {
      try { await chrome.storage.local.set({ [piiNamesKey]: sftkPiiRegPack(piiReg) }); }
      catch (e) { diagnostics.push(`🎭 the table of names could not be saved (${(e && e.message) || e}) — the next run may give some people another blended name. Free browser storage and run again`); }
    }
  }

  // Diagnostics first — they're the actionable bit. With slice(0, 50) below,
  // any dedupedErrors that exceed the cap get trimmed, but diagnostics
  // remain visible regardless. The 'ℹ ' marker is a CONTRACT (2026-08-17,
  // user: "the errors are weird" — engine-settings notes wore red ✗ marks):
  // merged into one list for transport, but every downstream renderer and
  // status computation can tell a note from a failure by the marker.
  const finalErrors = [...diagnostics.map(d => `ℹ ${d}`), ...dedupedErrors];

  return {
    profileId: profile.id, profileName: profile.name,
    startedAt, completedAt: new Date().toISOString(),
    sourceOrg: srcOrgUrl, targetOrg: tgtOrgUrl,
    // a note (ℹ — a bypassed duplicate rule, a diagnostic) is not a failure: 2,000 records written and none
    // refused came out 'partial' because of one (2026-10-16)
    status: PROBE
      ? sftkProbeStatus(probeResult, errors)
      : (errors.filter(e => !(typeof sftkIsNoteLine === 'function' ? sftkIsNoteLine(e) : String(e).includes('ℹ'))).length === 0 && !Object.values(summary).some(s => s && s.failed > 0) ? 'success' : (Object.values(summary).some(s=>s.created>0) ? 'partial' : 'failed')),
    ...(_runCancelled ? { cancelled: true, stopped: _runStopReason() } : {}),
    ...(PROBE ? { probe: probeResult || { byObj: {}, rounds: 0, sample: PL.sample * PL.maxWindows, persisted: [] } } : {}),
    summary, errors: finalErrors.slice(0, 50),
    ...(lookupDups.length ? { lookupDups: lookupDups.slice(0, 20) } : {})
  };
}

// ═══ ONE RUN IN PARTS (2026-12-14, the row "Volume above 100,000 records of an object in one run") ═══════════
// executeProfileTransfer reads every record of an object, builds every payload and holds both until the object is
// written: its memory grows with the object. 100,000 records in one call is what was run live (2026-11-30). A root
// object with more is worked through in PARTS of that size, one call of the same engine each, in Id order (keyset):
// hand-picked records are cut into parts by Id; a filtered object is read Ids-only, a part at a time, and each part
// is the filter plus an Id range. The parts share the run's id map and its waiting lookups, so a child or a lookup
// that points at a record of an earlier part is linked as in one call. Each part's result is kept (result.parts) and
// the counts of the run are their sums. Not in parts: a dry run (its own limits), a run whose child objects carry
// hand-picked records (they could not be dealt to the parts without reading them all), the root object again below
// itself, and a filter with its own ORDER BY / LIMIT — those go in one call, as before.
function sftkRunPartSize() { return 100000; }

// PURE. Why a run is NOT worked through in parts ('' = it may be).
function sftkRunPartsWhy(profile) {
  const t = profile && profile.tree;
  const rootObj = t && (t.objectType || t.childSObject);
  if (!rootObj) return 'no tree';
  if (profile.probe === true) return 'dry run';
  const picked = n => Array.isArray(n.recordIds) && n.recordIds.filter(Boolean).length > 0;
  let kidPicks = false, again = false;
  const walk = n => { for (const c of (n.children || [])) { if (picked(c)) kidPicks = true; if ((c.objectType || c.childSObject) === rootObj) again = true; walk(c); } };
  walk(t);
  if (kidPicks) return 'child picks';
  if (again) return 'same object below';
  if (!picked(t) && /\b(order\s+by|limit|offset)\b/i.test(String(t.where || ''))) return 'filter order';
  return '';
}

// PURE. Hand-picked ids → parts of at most `size`, each id once, in Id order (every part is an Id range).
function sftkRunPartsOf(ids, size) {
  const n = Math.max(1, Math.floor(Number(size)) || 1);
  const list = [...new Set((ids || []).filter(Boolean).map(String))].sort();
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

// PURE. The record filter of one part of a filtered object: the user's filter, and the Ids after `after` up to `last`.
function sftkRunPartWhere(where, after, last) {
  const idOk = v => /^[a-zA-Z0-9]{15,18}$/.test(String(v || ''));
  const range = [idOk(after) ? `Id > '${after}'` : '', idOk(last) ? `Id <= '${last}'` : ''].filter(Boolean).join(' AND ');
  const w = String(where || '').trim();
  return w && range ? `(${w}) AND ${range}` : (w || range);
}

// PURE. Folds one part's summary of an object into the run's (acc = null for the first part). Counts are summed;
// the lists keep what one call keeps (2,000 ids, 200 links) and 250,000 pairs; an object is "skipped" only when every
// part skipped it, and "the write call was refused" only when that is so in every part that has unconfirmed records.
function sftkRunPartsMergeObj(acc, s) {
  if (!s || typeof s !== 'object') return acc || null;
  const first = !acc, a = acc || {};
  const SUM = ['created', 'failed', 'personContactsSkipped', 'upsertCreated', 'upsertUpdated', 'notProcessed', 'unconfirmed',
    'lateLinked', 'connected', 'connectFailed', 'connectOrphaned', 'maskedOf', 'maskedPlain'];
  // wouldSourceIds / unsentSourceIds / unsentTotal / probe: what a dry run answers (2026-12-17, a dry run in parts)
  // idPairs: 250,000 an object since 2026-12-17 (it was 100,000, one part: a run of 120,000 remembered 100,000 of
  // them). One call still keeps 100,000 — a part — so this only counts for a run in parts.
  const LISTS = { transferredSourceIds: 2000, idPairs: 250000, targetRecords: 200, failedSourceIds: 2000, unconfirmedSourceIds: 2000, wouldSourceIds: 200, unsentSourceIds: 200 };
  const addNums = (x, y) => { const o = Object.assign({}, x || {}); for (const k of Object.keys(y || {})) o[k] = typeof y[k] === 'number' ? (Number(o[k]) || 0) + y[k] : (o[k] === undefined ? y[k] : o[k]); return o; };
  const addHits = (x, y) => { const o = Object.assign({}, x || {}); for (const k of Object.keys(y || {})) { const p = o[k] || { n: 0, fields: [] }; o[k] = { n: (Number(p.n) || 0) + (Number(y[k] && y[k].n) || 0), fields: [...new Set([...(p.fields || []), ...((y[k] && y[k].fields) || [])])] }; } return o; };
  const uncBefore = Number(a.unconfirmed) || 0;
  for (const k of Object.keys(s)) {
    const v = s[k];
    if (SUM.includes(k)) a[k] = (Number(a[k]) || 0) + (Number(v) || 0);
    else if (LISTS[k]) { const L = a[k] = a[k] || []; for (const x of (Array.isArray(v) ? v : [])) { if (L.length >= LISTS[k]) break; L.push(x); } }
    else if (k === 'skippedFields') a[k] = [...new Set([...(a[k] || []), ...(Array.isArray(v) ? v : [])])];
    else if (k === 'viaBulk') a[k] = !!(a[k] || v);
    else if (k === 'unsentTotal') a[k] = (Number(a[k]) || 0) + (Number(v) || 0);
    else if (k === 'probe') a[k] = (v && typeof v === 'object') ? addNums(a[k], v) : (a[k] === undefined ? v : a[k]);
    else if (k === 'masked' || k === 'files') a[k] = addNums(a[k], v);
    else if (k === 'maskedByField') { const o = a[k] = a[k] || {}; for (const f of Object.keys(v || {})) o[f] = addNums(o[f], v[f]); }
    else if (k === 'verified') a[k] = { checked: (Number(a[k] && a[k].checked) || 0) + (Number(v && v.checked) || 0), found: (Number(a[k] && a[k].found) || 0) + (Number(v && v.found) || 0), sampled: !!((a[k] && a[k].sampled) || (v && v.sampled)) };
    else if (k === 'piiAudit') { const p = a[k] || {}; a[k] = { records: (Number(p.records) || 0) + (Number(v && v.records) || 0), sampled: (Number(p.sampled) || 0) + (Number(v && v.sampled) || 0), fields: Math.max(Number(p.fields) || 0, Number(v && v.fields) || 0), hits: addHits(p.hits, v && v.hits), expected: addHits(p.expected, v && v.expected) }; }
    else if (k === 'skipped' || k === 'writeRefused') continue;   // decided below
    else if (a[k] === undefined) a[k] = v;   // viaUpsert, stampedWith, writeError, error: the first one said
  }
  a.created = Number(a.created) || 0; a.failed = Number(a.failed) || 0;
  if ((first || a.skipped === true) && s.skipped === true) a.skipped = true; else delete a.skipped;
  if (Number(s.unconfirmed) > 0) { if ((uncBefore === 0 || a.writeRefused === true) && s.writeRefused === true) a.writeRefused = true; else delete a.writeRefused; }
  return a;
}

// PURE. The lines of every part as one list: a line that several parts said is said once; notes (ℹ) first, as one
// call gives them, and at most 30 of them so the failures keep their place among the 50 lines a result carries.
function sftkRunPartsLines(lists) {
  const seen = new Set(), notes = [], errs = [];
  for (const l of (lists || [])) for (const e of (l || [])) { const t = String(e); if (seen.has(t)) continue; seen.add(t); (t.startsWith('ℹ') ? notes : errs).push(t); }
  return { lines: [...notes.slice(0, 30), ...errs].slice(0, 50), failures: errs.filter(e => !(typeof sftkIsNoteLine === 'function' ? sftkIsNoteLine(e) : String(e).includes('ℹ'))).length };
}

// PURE. Lookups that waited for a record of a later part and never found it — the engine's own line for them
// (a run with no multi-step ledger says it at its end).
function sftkRunPartsLateLines(lateRefs) {
  const by = new Map();
  for (const d of (lateRefs || [])) {
    if (!d || !d.objType) continue;
    const g = by.get(d.objType) || { n: 0, fields: new Map(), objs: new Set() };
    g.n++; g.fields.set(d.tgtField, (g.fields.get(d.tgtField) || 0) + 1); if (d.refObj) g.objs.add(d.refObj);
    by.set(d.objType, g);
  }
  return [...by].map(([o, g]) => `⚠ ${o}: ${g.n} lookup value(s) left empty (${[...g.fields].map(([f, n]) => `${f} ×${n}`).join(', ')}) — the ${[...g.objs].join(', ')} record they point at is neither in the target nor created by this run. Deploy it first, or widen this deployment to include it.`);
}

// ── A DRY RUN IN PARTS (2026-12-17, owner: "let's bring them all to 1.1") ──────────────────────────────────────
// A dry run of hand-picked records above one part is sent as one dry run per part: every part is a call of the same
// engine with the same arguments one call gets (a dry run keeps no id map between calls, so the parts do not see each
// other, as two transactions of one dry run do not). "Every selected record" works through all the parts; the fast
// choice checks its sample in the first part only and says of how many it is a sample. A dry run of a filtered
// object (no picks) and the cases sftkRunPartsWhy names stay one call, as before.
// PURE. Why a dry run is NOT worked through in parts ('' = it may be).
function sftkProbePartsWhy(profile) {
  const t = profile && profile.tree;
  if (!t || !(t.objectType || t.childSObject)) return 'no tree';
  if (!(Array.isArray(t.recordIds) && t.recordIds.filter(Boolean).length)) return 'dry run';
  return sftkRunPartsWhy({ ...profile, probe: false });
}
// PURE. Folds one part's dry-run result (result.probe) into the dry run's (acc = null for the first part).
function sftkProbePartsMerge(acc, p) {
  if (!p || typeof p !== 'object') return acc || null;
  const a = acc || { sample: 0, perTransaction: p.perTransaction, rounds: 0, persisted: [], updatedExisting: [], byObj: {}, objects: 0, windows: 0, maxWindows: 0, left: 0 };
  const num = v => Number(v) || 0;
  a.sample += num(p.sample); a.windows += num(p.windows); a.maxWindows += num(p.maxWindows); a.left += num(p.left);
  a.rounds = Math.max(num(a.rounds), num(p.rounds)); a.objects = Math.max(num(a.objects), num(p.objects));
  for (const x of (Array.isArray(p.persisted) ? p.persisted : [])) if (a.persisted.length < 2000) a.persisted.push(x);
  for (const x of (Array.isArray(p.updatedExisting) ? p.updatedExisting : [])) if (a.updatedExisting.length < 2000) a.updatedExisting.push(x);
  if (p.persistedFound) a.persistedFound = num(a.persistedFound) + num(p.persistedFound);
  if (p.refusedLines) a.refusedLines = num(a.refusedLines) + num(p.refusedLines);
  if (p.inRun) { const r = a.inRun = a.inRun || { checked: 0, refused: 0, unchecked: 0, objects: [] }; r.checked += num(p.inRun.checked); r.refused += num(p.inRun.refused); r.unchecked += num(p.inRun.unchecked); r.objects = [...new Set([...r.objects, ...((p.inRun.objects) || [])])]; }
  for (const [o, g] of Object.entries(p.byObj || {})) { const t = a.byObj[o] = a.byObj[o] || {}; for (const k of Object.keys(g || {})) if (typeof g[k] === 'number') t[k] = num(t[k]) + g[k]; else if (t[k] === undefined) t[k] = g[k]; }
  return a;
}

// PURE. The collector of the records a run creates, for the objects a page asks for (message.createdFor): the Ids
// of up to `cap` created records an object, and how many there were in all. null = nothing asked for.
function sftkRunCreatedWant(objs, cap) {
  const names = [...new Set((Array.isArray(objs) ? objs : []).filter(o => typeof o === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(o)))];
  if (!names.length) return null;
  const c = Number(cap) > 0 ? Math.min(Math.floor(Number(cap)), 1000000) : 250000;
  const out = {};
  for (const o of names) out[o] = { ids: [], total: 0, cap: c };
  return out;
}

// The engine entry of a run: one call of executeProfileTransfer, or — a root object above sftkRunPartSize() — one
// call per part (see the block comment above). Same arguments, same result shape, plus result.parts.
async function executeProfileTransferParts(profile, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid, sharedIdMap = null, ledger = null, partSize = 0) {
  const SIZE = Number(partSize) > 0 ? Math.floor(Number(partSize)) : sftkRunPartSize();
  const N = v => Number(v || 0).toLocaleString('en-US');
  const root = profile && profile.tree;
  const objType = root && (root.objectType || root.childSObject);
  const picks = root && Array.isArray(root.recordIds) ? root.recordIds.filter(Boolean) : [];
  const PROBE = !!(profile && profile.probe === true);
  const why = PROBE ? sftkProbePartsWhy(profile) : sftkRunPartsWhy(profile);
  let total = picks.length;
  if (!why && !picks.length) {
    // a filtered object: one COUNT says whether it is above a part (a COUNT that does not answer: one call, as before)
    total = 0;
    try {
      const c = await sfQuery(srcOrgUrl, srcSid, `SELECT COUNT() FROM ${objType}${root.where ? ' WHERE ' + root.where : ''}`, false);
      if (c && Number.isFinite(c.totalSize)) total = c.totalSize;
    } catch (_) { total = 0; }
  }
  if (why || total <= SIZE) {
    const res = await executeProfileTransfer(profile, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid, sharedIdMap, ledger);
    if (!PROBE && why && why !== 'dry run' && why !== 'no tree' && picks.length > SIZE && res && Array.isArray(res.errors)) {
      const because = why === 'child picks' ? 'a child object of this run carries hand-picked records' : `${objType} is also an object below itself in this deployment`;
      res.errors.unshift(`ℹ ${objType}: ${N(picks.length)} records were read and written in one piece, not in parts of ${N(SIZE)}, because ${because} — the browser held all of them at once. To have a large object worked through in parts, deploy ${objType} in a run of its own and its child objects after it.`);
    }
    return res;
  }

  const own = !ledger;   // no multi-step run behind this call: the parts share a ledger of their own
  const idMap = sharedIdMap || (ledger && ledger.idMap) || {};
  const led = ledger || { idMap, lateRefs: [] };
  const pickParts = picks.length ? sftkRunPartsOf(picks, SIZE) : null;
  const all = pickParts ? pickParts.reduce((n, p) => n + p.length, 0) : total;
  const est = pickParts ? pickParts.length : Math.ceil(total / SIZE);
  const startedAt = new Date().toISOString();
  const summary = {}, lineLists = [], parts = [], lookupDups = [];
  let after = '', sent = 0, last = null, stop = '', k = 0;
  // review 2026-12-14 — the part the run stopped at: whole = nothing of it was sent (it is counted with the parts
  // after it, and the Id to go on from is the one BEFORE it); stopRest = sent in part, how many of it are not written
  let whole = false, stopRest = 0, stopN = 0, stopFrom = '';
  let probeAcc = null;   // 🧪 the dry run's own result, folded part by part
  const cancelledNow = () => typeof _runCancelled !== 'undefined' && !!_runCancelled;
  for (;;) {
    if (k > 0 && cancelledNow()) { stop = 'stopped'; whole = true; k++; break; }
    let partProfile, n, to;
    if (pickParts) {
      if (k >= pickParts.length) break;
      const ids = pickParts[k];
      n = ids.length; to = ids[n - 1];
      partProfile = { ...profile, tree: { ...root, recordIds: ids } };
    } else {
      // keyset by Id: the Ids of the next part only — the records themselves are read by the part's own call
      const w = sftkRunPartWhere(root.where, after, '');
      let ids = null;
      try {
        const r = await sfQueryAll(srcOrgUrl, srcSid, `SELECT Id FROM ${objType}${w ? ' WHERE ' + w : ''} ORDER BY Id LIMIT ${SIZE}`, false);
        if (r && r.incomplete) stop = `the read of part ${k + 1} came back incomplete (${r.incomplete.got} of ${r.incomplete.expected} Ids arrived)`;
        else ids = ((r && r.records) || []).map(x => x && x.Id).filter(Boolean);
      } catch (e) { stop = `the read of part ${k + 1} failed (${(e && e.message) || e})`; }
      if (stop) { if (k === 0) throw new Error(`${objType}: ${stop}. Nothing was written. Run again; if it repeats, export a 🐞 debug report.`); break; }
      if (!ids.length) break;
      // a cancel that arrived while the Ids were read: the part is not started
      if (k > 0 && cancelledNow()) { stop = 'stopped'; whole = true; k++; break; }
      n = ids.length; to = ids[n - 1];
      partProfile = { ...profile, tree: { ...root, where: sftkRunPartWhere(root.where, after, to), recordIds: null } };
    }
    k++;
    postRunProgress({ phase: 'part', obj: objType, part: k, parts: Math.max(est, k), before: sent, all: Math.max(all, sent + n) });
    let res;
    // 🧪 a part of a dry run gets what the one call gets (the page's own ledger or none): a ledger made here would
    // mark the records of an earlier part as "an earlier step creates them" and leave what points at them unchecked
    try { res = PROBE ? await executeProfileTransfer(partProfile, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid, sharedIdMap, ledger)
                      : await executeProfileTransfer(partProfile, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid, idMap, led); }
    catch (e) {
      if (k === 1) throw e;   // nothing was written: the same refusal one call gives
      stop = `part ${k} could not start (${(e && e.message) || e})`; k--;
      break;
    }
    const s = (res && res.summary && res.summary[objType]) || {};
    // review 2026-12-14: a part the engine stopped at before it sent ANY record of the object (a cancel or a pause
    // before its read, a read or a describe that failed) is not a part that was worked through. It used to be
    // counted as sent, and the line told the user to go on from the Id AFTER it: a whole part of records left out.
    const answered = PROBE ? (Number(s.probe && s.probe.probed) || 0) : (Number(s.created) || 0) + (Number(s.failed) || 0) + (Number(s.personContactsSkipped) || 0);
    const touched = answered + (Number(s.unconfirmed) || 0) + (Number(s.notProcessed) || 0) > 0;
    // 🧪 a dry run that found something it wrote, or whose transaction was not answered, stops: no further part is sent
    const probeBroke = PROBE && ((res && res.errors) || []).some(e => /🧪 dry run stopped:/.test(String(e)));
    const halted = !!(res && res.cancelled) || !!(s.error || s.writeError) || probeBroke;
    if (halted && !touched) {
      if (!parts.length) return res;   // nothing of the object was written at all: the engine's own answer, as one call gives it
      for (const [o, so] of Object.entries((res && res.summary) || {})) if (o !== objType) summary[o] = sftkRunPartsMergeObj(summary[o] || null, so);
      lineLists.push((res && res.errors) || []);
      last = res; whole = true; stop = res && res.cancelled ? 'stopped' : 'failed';
      break;
    }
    for (const [o, so] of Object.entries((res && res.summary) || {})) summary[o] = sftkRunPartsMergeObj(summary[o] || null, so);
    if (PROBE) probeAcc = sftkProbePartsMerge(probeAcc, res && res.probe);
    lineLists.push((res && res.errors) || []);
    for (const d of ((res && res.lookupDups) || [])) if (lookupDups.length < 20) lookupDups.push(d);
    if (halted) { stopRest = Math.max(0, n - answered); stopN = n; stopFrom = after; }
    parts.push({ part: k, records: n, lastId: to, created: Number(s.created) || 0, failed: Number(s.failed) || 0,
      ...(s.unconfirmed ? { unconfirmed: s.unconfirmed } : {}), ...(s.notProcessed ? { notProcessed: s.notProcessed } : {}),
      ...(PROBE ? { checked: answered, would: Number(s.probe && s.probe.wouldWrite) || 0, refused: Number(s.probe && s.probe.refused) || 0 } : {}),
      ...(s.error ? { error: String(s.error).slice(0, 300) } : {}), status: (res && res.status) || 'failed' });
    sent += n; after = to; last = res;
    if (res && res.cancelled) { stop = 'stopped'; break; }       // the engine's own line says how far that part got
    if (s.error || s.writeError || probeBroke) { stop = 'failed'; break; }      // the next part would meet the same failure
    if (PROBE && profile.probeAll !== true) break;               // 🧪 the fast choice: its sample is in the first part
    if (!pickParts && n < SIZE) break;
  }
  if (!parts.length) return executeProfileTransfer(profile, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid, sharedIdMap, ledger);

  if (PROBE) {
    // 🧪 the dry run of the parts, said as one: counts are sums; a sample says of how many it is one
    const so = summary[objType] || (summary[objType] = { created: 0, failed: 0 });
    const sample = profile.probeAll !== true;
    const agg = (probeAcc && probeAcc.byObj && probeAcc.byObj[objType]) || null;
    if (sample && all > (Number(agg && agg.probed) || 0)) { if (agg) agg.sampledOf = all; if (so.probe) so.probe.sampledOf = all; }
    const leftP = sample ? 0 : Math.max(0, all - sent);
    const headP = sample ? [] : [`ℹ 🧪 ${objType}: ${N(sent)} record(s) checked in ${parts.length} part(s) of up to ${N(SIZE)}, one after the other in Id order, so the browser holds one part at a time — ${parts.slice(0, 12).map(p => `part ${p.part}: ${N(p.would)} would be written${p.refused ? `, ${N(p.refused)} refused` : ''}`).join('; ')}${parts.length > 12 ? '; …' : ''}. A record of one part is not seen by the rules of another, as with two transactions of one dry run.`];
    const tailP = (stop && leftP > 0) ? [`🧪 ${objType}: the dry run stopped ${whole ? 'before' : 'in'} part ${k} of ${Math.max(est, k)} — ${N(leftP)} record(s) of the part(s) after it were not checked. Sort out what stopped it (the ${objType} lines above), then press 🧪 Dry run again.`] : [];
    // a sample's lines name the part they were taken from, not the selection: the number is put right
    const fix = l => sample ? String(l).replace(/( · a sample: the first [\d,]+ of )[\d,]+/, (m, a1) => a1 + all) : l;
    const mergedP = sftkRunPartsLines([headP, tailP, ...lineLists.map(ls => ls.map(fix))]);
    const probe = probeAcc || { byObj: {}, rounds: 0, sample: 0, persisted: [] };
    probe.parts = parts.length;
    return {
      profileId: profile.id, profileName: profile.name,
      startedAt, completedAt: new Date().toISOString(),
      sourceOrg: srcOrgUrl, targetOrg: tgtOrgUrl,
      status: sftkProbeStatus(probe, mergedP.lines),
      ...(last && last.cancelled ? { cancelled: true, stopped: last.stopped } : {}),
      probe, summary, errors: mergedP.lines,
      ...(lookupDups.length ? { lookupDups } : {}),
      parts
    };
  }

  const head = [`ℹ ${objType}: ${N(sent)} record(s) worked through in ${parts.length} part(s) of up to ${N(SIZE)}, one after the other in Id order, so the browser holds one part at a time — ${parts.slice(0, 12).map(p => `part ${p.part}: ${N(p.created)} written${p.failed ? `, ${N(p.failed)} failed` : ''}${p.unconfirmed ? `, ${N(p.unconfirmed)} not confirmed` : ''}${p.notProcessed ? `, ${N(p.notProcessed)} not processed` : ''}`).join('; ')}${parts.length > 12 ? '; …' : ''}.`];
  const tail = [];
  const left = Math.max(0, all - sent);
  if (stop && (left > 0 || stopRest > 0)) {
    const of = Math.max(est, k);
    const upsert = 'the write mode Upsert, so a record already written is not written twice';
    const how = pickParts
      ? 'press 🔄 Rescan and deploy again — the records already written are matched there, the rest are still listed under Insert'
      : `run again for the rest with "Id > '${after}'" added to the record filter${stopRest > 0 ? `; for part ${k} itself, run again with "${sftkRunPartWhere('', stopFrom, after)}" added to the record filter and ${upsert}` : ` (or with ${upsert})`}`;
    const where = whole ? `before part ${k} of ${of} was sent` : (stop === 'stopped' || stop === 'failed' ? `in part ${k} of ${of}` : `after part ${k} of ${of} (${stop})`);
    const rest = left > 0
      ? `${pickParts ? '' : 'about '}${N(left)} record(s) ${whole ? 'of that part and the part(s) after it' : 'of the part(s) after it'} were not sent${after ? ` (the records with an Id after ${after})` : ''}`
      : 'no part was left after it';
    const inPart = stopRest > 0 ? ` Part ${k} itself is not complete: ${pickParts ? '' : 'about '}${N(stopRest)} of its ${N(stopN)} record(s) were not written or not confirmed.` : '';
    tail.push(`${objType}: the run stopped ${where} — ${rest}.${inPart} To write them: sort out what stopped the run (the ${objType} lines above), then ${how}.`);
  }
  if (own && led.lateRefs.length) for (const l of sftkRunPartsLateLines(led.lateRefs)) tail.push(l);
  // review 2026-12-14: the run's own lines (what was not sent and what to do, lookups left empty) go BEFORE the
  // parts' failures — a result carries 50 lines, and after 20 or more different failures the stop line was cut off
  const merged = sftkRunPartsLines([head, tail, ...lineLists]);
  return {
    profileId: profile.id, profileName: profile.name,
    startedAt, completedAt: new Date().toISOString(),
    sourceOrg: srcOrgUrl, targetOrg: tgtOrgUrl,
    status: merged.failures === 0 ? 'success' : (Object.values(summary).some(s => s && s.created > 0) ? 'partial' : 'failed'),
    ...(last && last.cancelled ? { cancelled: true, stopped: last.stopped }
      : (stop === 'stopped' ? { cancelled: true, stopped: typeof _runStopReason === 'function' ? _runStopReason() : 'cancel' } : {})),
    summary, errors: merged.lines,
    ...(lookupDups.length ? { lookupDups } : {}),
    parts
  };
}

// Run an ordered list of saved profiles as one pipeline against a single
// org pair, threading ONE idMap through every step so cross-profile lookups
// remap (e.g. CPQ: a "Price Rules" profile, then a "Lookup Queries" profile
// whose SBQQ__PriceRule2__c points at the rules just created). Steps run
// strictly in order. A step that FAILED ENTIRELY (threw, or wrote nothing and says failed) ends the sequence: the
// steps after it are listed as not run, with what to do. It used to carry on, and a later step whose lookups
// point at that step's records was written without them (search of untested situations 2026-12-20). A step that
// wrote part of its records does not stop the sequence: its own report says which records are missing.
async function executeProfileSequence(profiles, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid) {
  const startedAt    = new Date().toISOString();
  const sharedIdMap  = {};   // threaded across every profile in the sequence
  const steps        = [];
  let failedAt = -1;         // the step that failed entirely; nothing after it runs
  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    if (failedAt >= 0 && !_runCancelled) {
      steps.push({ index: i, profileId: prof?.id, profileName: prof?.name || `Step ${i + 1}`, status: 'failed', notRun: true, summary: {},
        errors: [`Not run: step ${failedAt + 1} (“${profiles[failedAt]?.name || `Step ${failedAt + 1}`}”) failed, and this step may point at records it did not write. Fix what step ${failedAt + 1} reports, then either ↩ Roll back this run in History and run the sequence again, or deploy the remaining steps one by one from Data Deployment.`] });
      continue;
    }
    if (_runCancelled) {
      steps.push({ index: i, profileId: prof?.id, profileName: prof?.name || `Step ${i + 1}`,
        status: 'failed', summary: {}, errors: ['Skipped — run cancelled.'] });
      continue;
    }
    postRunProgress({ phase: 'step', index: i, total: profiles.length, name: prof?.name || `Step ${i + 1}` });
    if (!prof || !prof.tree) {
      steps.push({ index: i, profileId: prof?.id, profileName: prof?.name || `Step ${i + 1}`,
        status: 'failed', summary: {}, errors: ['Profile not found or has no object tree — skipped.'] });
      failedAt = i;
      continue;
    }
    try {
      const res = await executeProfileTransfer(prof, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid, sharedIdMap);
      steps.push({ index: i, ...res });
      if (res && res.status === 'failed' && !_runCancelled) failedAt = i;
    } catch (e) {
      steps.push({ index: i, profileId: prof.id, profileName: prof.name,
        status: 'failed', summary: {}, errors: [e.message || String(e)] });
      failedAt = i;
    }
  }
  // Sequence status: success only if every step succeeded; partial if anything
  // got created anywhere; otherwise failed.
  const anyCreated = steps.some(s => Object.values(s.summary || {}).some(x => x.created > 0));
  const status = steps.every(s => s.status === 'success') ? 'success'
    : anyCreated ? 'partial' : 'failed';
  return {
    sequence: true, startedAt, completedAt: new Date().toISOString(),
    sourceOrg: srcOrgUrl, targetOrg: tgtOrgUrl,
    ...(_runCancelled ? { cancelled: true, stopped: _runStopReason() } : {}),
    status, steps, idMapSize: Object.keys(sharedIdMap).length
  };
}

// ═══ W9 — FILES (ContentVersion) ════════════════════════════════════════
// Files break the sObject model three ways: ContentDocument is auto-created
// by its first ContentVersion (never inserted directly), the binary body is
// a per-file REST download (SOQL returns a URL, not the blob), and
// ContentDocumentLink is polymorphic. So files travel in their own PASS,
// after a node's records land, gated on node.includeFiles (no UI sets it
// yet — flag-gated, zero behavior change until then).

// sftkFilePlan — the PURE planner. Decides with no IO what the pass does:
//   srcFiles:    [{ verId, docId, title, pathOnClient, checksum, size,
//                   linkedTo: [srcRecordId, …] }] (latest version per doc)
//   tgtByRecord: { tgtRecordId: [checksum, …] } — files already on each
//                   mapped target record (idempotence by MD5 Checksum)
//   idMap:       { srcRecordId: tgtRecordId } for THIS run
//   opts:        { maxBytes } — REST base64 ceiling (default ~35MB)
// Returns { creates: [{ verId, title, pathOnClient, firstPublishTo,
//                       extraLinkTo: […] }], skippedExisting,
//           skippedSize: [{title,size}], unmappedLinks }
// Rich-text org-local image detector (W7 disclosure). A rich-text value that
// embeds <img src="…/servlet/rtaImage?…refid=…"> references a blob that lives
// ONLY in the org it was uploaded to — the text transfers, the image cannot,
// so it renders broken in the target until re-uploaded there. Counts RECORDS
// (not occurrences) by scanning every string value — no describe round-trip.
// 📎 pairing for records the run did NOT write because they already exist in
// the target (user 2026-08-11 live run: 402 in sync → "It didn't catch the
// file" — v1 only carried files on records written this run). Match by ONE
// key field against fetched target rows. Ambiguity fails closed: attaching a
// file to a guessed record is worse than skipping, and the skip is counted.
// Returns { pairs: {srcId → tgtId}, ambiguous, unmatched }.
// Does this refused write itself say the record is already in the target?
// Only a duplicate does (a unique-field DUPLICATE_VALUE, a duplicate rule's
// DUPLICATES_DETECTED; Bulk rows carry the code in their text). A validation
// rule, a required field, a lock say nothing about the target, and the 📎
// files pass must not pair such a record with a same-Name stranger (release QA
// 2026-11-14: a failed 'John Smith' got its files put on another one). PURE.
function sftkFailureMeansInTarget(result) {
  return (result && Array.isArray(result.errors) ? result.errors : []).some(e => e
    && (/^(DUPLICATE_VALUE|DUPLICATES_DETECTED)$/.test(String(e.statusCode || ''))
      || /\b(DUPLICATE_VALUE|DUPLICATES_DETECTED)\b/.test(String(e.message || ''))));
}

// skip (a Set of source ids, optional): records that are neither paired nor counted.
function sftkFileKeyPairs(recs, writtenMap, keyField, tgtRows, skip) {
  const byVal = new Map();
  for (const t of (tgtRows || [])) {
    const v = t && t[keyField];
    if (v == null || v === '') continue;
    const k = String(v);
    byVal.set(k, byVal.has(k) ? 'DUP' : t.Id);
  }
  const pairs = {}; let ambiguous = 0, unmatched = 0;
  for (const r of (recs || [])) {
    if (!r || !r.Id || (writtenMap && writtenMap[r.Id])) continue;
    if (skip && skip.has(r.Id)) continue;
    const v = r[keyField];
    const k = (v == null) ? '' : String(v);
    if (!k) { unmatched++; continue; }
    const hit = byVal.get(k);
    if (hit === 'DUP') ambiguous++;
    else if (hit) pairs[r.Id] = hit;
    else unmatched++;
  }
  return { pairs, ambiguous, unmatched };
}

function sftkRtaImageCount(records) {
  let n = 0;
  for (const r of (records || [])) {
    if (!r || typeof r !== 'object') continue;
    for (const v of Object.values(r)) {
      if (typeof v === 'string' && v.includes('/servlet/rtaImage')) { n++; break; }
    }
  }
  return n;
}

function sftkFilePlan(srcFiles, tgtByRecord, idMap, opts) {
  const maxBytes = Number(opts?.maxBytes) > 0 ? Number(opts.maxBytes) : 35 * 1024 * 1024;
  const out = { creates: [], skippedExisting: 0, skippedSize: [], unmappedLinks: 0 };
  for (const fdoc of (srcFiles || [])) {
    if (!fdoc || !fdoc.verId) continue;
    // Map links into the target; links to records outside this run are
    // counted, never silently dropped (same rule as picked-children).
    const tgtIds = [];
    for (const sid of (fdoc.linkedTo || [])) {
      const t = idMap ? idMap[sid] : null;
      if (t) tgtIds.push(t); else out.unmappedLinks++;
    }
    if (!tgtIds.length) continue;
    // Idempotence PER RECORD: only create for records that lack this exact
    // file (checksum match = same bytes) — re-runs never duplicate.
    const need = tgtIds.filter(t => !((tgtByRecord || {})[t] || []).includes(fdoc.checksum));
    if (!need.length) { out.skippedExisting++; continue; }
    if (Number(fdoc.size) > maxBytes) {
      out.skippedSize.push({ title: fdoc.title, size: Number(fdoc.size) || 0 });
      continue;
    }
    out.creates.push({ verId: fdoc.verId, title: fdoc.title,
      pathOnClient: fdoc.pathOnClient || fdoc.title,
      firstPublishTo: need[0], extraLinkTo: need.slice(1) });
  }
  return out;
}

// Chunked base64 — String.fromCharCode over a whole buffer blows the arg
// stack on big files; 32KB slices keep it flat. PURE.
function sftkB64FromBuffer(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// Binary download with Bearer auth — sfFetchWithProxy reads text and would
// corrupt binary bodies, so files use a minimal direct fetch.
// size (bytes, optional): the wait is as long as 1 Mbit/s needs for it, never under a minute. There was no limit
// at all: a download that stalled froze the whole files pass, and Stop is only looked at between files (2026-12-20).
async function sftkFetchBinary(orgUrl, sid, url, size) {
  const waitMs = Math.max(60000, Math.ceil((Number(size) || 0) / 125));
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${sid}` }, signal: AbortSignal.timeout(waitMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status} downloading file body`);
    return await res.arrayBuffer();
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error(`the download from the source did not finish in ${Math.round(waitMs / 1000)} s (a slow or broken connection). Move the file again on a faster connection, or upload it in the target by hand`);
    throw e;
  }
}

// The files pass for one node. PII fail-closed: bodies can't be masked, so
// an active policy skips the whole pass and says why. Every failure is
// per-file (counted + first few named), never fatal to the run.
// Org Seeder wipe — every row of one object, 200 per chunk, cancellable
// between chunks, progress + error lines streamed like any run. 'hard'
// routes through the SOAP hard-delete (delete + emptyRecycleBin); default
// leaves rows recoverable in the Recycle Bin for 15 days.
// The line of a wipe that did not reach the end: how far it got, whether that is recoverable, what to do next.
function sftkWipeStopLine(objType, deleted, total, mode, why, err) {
  const how = why === 'closed' ? 'because its page was closed' : why === 'error' ? `by an error (${err})` : 'when it was cancelled';
  const kept = !deleted ? 'Nothing was deleted.'
    : mode === 'hard' ? `The ${deleted} deleted record(s) are gone for good.` : `The ${deleted} deleted record(s) are in the Recycle Bin for 15 days.`;
  return `${objType}: the wipe stopped ${how} after ${deleted} of ${total} record(s). ${kept} The other ${Math.max(0, total - deleted)} are still in the org: run the wipe again to finish it.`;
}
async function sftkWipeObject(orgUrl, sid, objType, mode) {
  const out = { deleted: 0, failed: 0, total: 0, errors: [] };
  const q = await sfQueryAll(orgUrl, sid, `SELECT Id FROM ${objType}`, false);
  // A wipe over a partial Id list would report "every row deleted" while
  // rows remain — the completeness invariant applies to deletes too
  // (audit 2026-09-12).
  if (q.incomplete) {
    throw new Error(`${objType}: the Id read came back INCOMPLETE — Salesforce says ${q.incomplete.expected} record(s) exist, but only ${q.incomplete.got} arrived. Nothing was deleted: a wipe over a partial list would report a full wipe while rows remain. Re-run; if it repeats, export a 🐞 debug report.`);
  }
  const ids = (q.records || []).map(r => r.Id);
  out.total = ids.length;
  postRunProgress({ phase: 'fetched', obj: `🧹 ${objType}`, count: ids.length });
  for (let i = 0; i < ids.length; i += 200) {
    if (_runCancelled) {
      // _runNoteStop: when the PAGE is gone nobody reads this result, so the line is left for the next Data Studio
      // page (a half-wiped object that nothing mentioned, search of untested situations 2026-12-20).
      out.stopped = true;
      out.errors.push(_runNoteStop(sftkWipeStopLine(objType, out.deleted, ids.length, mode, _runStopReason())));
      break;
    }
    const chunk = ids.slice(i, i + 200);
    const errBefore = out.errors.length;
    // One chunk that THROWS (API limit reached, session expired, a timeout) used to leave the function: the count
    // of what was already deleted went with it and the Seeder seeded into the half-wiped object (2026-12-20).
    try {
    if (mode === 'hard') {
      // sfHardDelete returns { deleteResults, purgedOk, purgeErrors } — the
      // first cut read a phantom r.ok and reported TOTAL FAILURE over a
      // fully successful permanent deletion (Seeder review wt02z57at:
      // exactly the wrong direction to lie in).
      const r = await sfHardDelete(orgUrl, sid, chunk);
      let delOk = 0;
      for (const row of (r.deleteResults || [])) {
        if (row.success) { out.deleted++; delOk++; }
        else {
          out.failed++;
          if (out.errors.length < 20) out.errors.push(`${objType}: ${(row.errors || []).map(e => (typeof sftkOrgWords === 'function' ? sftkOrgWords(e.message) : e.message)).join('; ')}`);
        }
      }
      // A purge shortfall means rows sit in the Recycle Bin — SAFER than
      // promised (recoverable), but "hard" must not overclaim: say it.
      if ((r.purgedOk || 0) < delOk && out.errors.length < 20) {
        out.errors.push(`${objType}: ${delOk - (r.purgedOk || 0)} deleted record(s) could not be purged — they remain in the Recycle Bin${(r.purgeErrors || []).length ? ` (${r.purgeErrors[0]})` : ''}.`);
      }
    } else {
      const res = await sfCollectionsDelete(orgUrl, sid, chunk);
      for (const row of (Array.isArray(res) ? res : [])) {
        if (row.success) out.deleted++;
        else {
          out.failed++;
          if (out.errors.length < 20) out.errors.push(`${objType}: ${(row.errors || []).map(e => (typeof sftkOrgWords === 'function' ? sftkOrgWords(e.message) : e.message)).join('; ')}`);
        }
      }
    }
    } catch (e) {
      out.stopped = true;
      out.errors.push(sftkWipeStopLine(objType, out.deleted, ids.length, mode, 'error', e?.message || String(e)));
      postRunProgress({ phase: 'errs', obj: objType, lines: out.errors.slice(-1), more: 0 });
      break;
    }
    postRunProgress({ phase: 'batch', obj: `🧹 ${objType}`,
      done: Math.min(i + 200, ids.length), total: ids.length,
      created: out.deleted, failed: out.failed });
    if (out.errors.length > errBefore) {
      postRunProgress({ phase: 'errs', obj: objType,
        lines: out.errors.slice(errBefore, errBefore + 10), more: 0 });
    }
  }
  return out;
}

async function sftkTransferFilesForNode(objType, srcOrgUrl, srcSid, tgtOrgUrl, tgtSid, idMap, piiActive, errors, diagnostics, only, stop = null) {
  const stats = { copied: 0, linksCreated: 0, skippedExisting: 0, skippedSize: 0, failed: 0 };
  if (piiActive) {
    diagnostics.push(`${objType}: 📎 files NOT copied — data blending is on for this deployment and the content of a file cannot be blended. Upload them in the target by hand if they are needed there.`);
    return stats;
  }
  const srcIds = Object.keys(idMap || {});
  if (!srcIds.length) return stats;
  // `only` — Transfer's per-file selection: { srcRecordId: [checksum, …] }.
  // When present, ONLY those (record, checksum) combinations move. The
  // scoping must stay PER RECORD: a flattened global checksum set would
  // also move an unselected same-checksum copy linked to a different
  // record (QA sweep 2026-08-16 — multi-linked docs are a supported case,
  // that's what extraLinkTo exists for).
  const onlyByRec = (only && typeof only === 'object')
    ? Object.fromEntries(Object.entries(only).map(([sid, arr]) =>
        [sid, new Set((arr || []).filter(Boolean))]))
    : null;

  // 1. Source links for the transferred records.
  const links = [];
  for (let i = 0; i < srcIds.length; i += 200) {
    const lit = srcIds.slice(i, i + 200).map(id => `'${id}'`).join(',');
    const q = await sfQueryAll(srcOrgUrl, srcSid,
      `SELECT ContentDocumentId, LinkedEntityId FROM ContentDocumentLink WHERE LinkedEntityId IN (${lit})`, false);
    for (const r of (q.records || [])) links.push({ docId: r.ContentDocumentId, srcRecordId: r.LinkedEntityId });
  }
  if (!links.length) return stats;

  // 2. Latest version per source document.
  const docIds = [...new Set(links.map(l => l.docId))];
  const byDoc = {};
  for (let i = 0; i < docIds.length; i += 100) {
    const lit = docIds.slice(i, i + 100).map(id => `'${id}'`).join(',');
    const q = await sfQueryAll(srcOrgUrl, srcSid,
      `SELECT Id, ContentDocumentId, Title, PathOnClient, Checksum, ContentSize, VersionData, VersionNumber FROM ContentVersion WHERE ContentDocumentId IN (${lit}) AND IsLatest = true`, false);
    for (const r of (q.records || [])) byDoc[r.ContentDocumentId] = r;
  }
  // the links of each document, read once: a filter over every link for every document was 150,000 x 150,000
  // comparisons on a big run, minutes of a silent worker with no progress and no Stop (2026-12-20)
  const linksOfDoc = new Map();
  for (const l of links) { let a = linksOfDoc.get(l.docId); if (!a) linksOfDoc.set(l.docId, a = []); a.push(l.srcRecordId); }
  const srcFiles = docIds.map(d => byDoc[d]).filter(Boolean).map(v => ({
    verId: v.Id, docId: v.ContentDocumentId, title: v.Title,
    pathOnClient: v.PathOnClient, checksum: v.Checksum, size: v.ContentSize,
    dataUrl: v.VersionData, versions: Number(v.VersionNumber) || 1,
    linkedTo: linksOfDoc.get(v.ContentDocumentId) || [],
  })).map(f => onlyByRec
      // Narrow linkedTo to the records whose checkbox actually carried this
      // checksum — sftkFilePlan's need/firstPublishTo/extraLinkTo fan-out
      // can then only reach selected records' targets.
      ? { ...f, linkedTo: (f.linkedTo || []).filter(sid => onlyByRec[sid] && onlyByRec[sid].has(f.checksum)) }
      : f)
    .filter(f => !onlyByRec || (f.linkedTo || []).length);

  // 3. Checksums already on the mapped target records (idempotence).
  // Release QA 2026-11-14: a failed or short read of the target's files used
  // to count as "no files there" and copied every file again — duplicates on
  // records that already had them, reported as "copied". A target record
  // whose existing files could not be read in full now gets NO files, and
  // the run says so (a copy can be made later; a duplicate cannot be unsaid).
  const tgtIds = [...new Set(Object.values(idMap))];
  const tgtByRecord = {};
  const tgtUnknown = new Set();   // target ids whose existing files are not known
  let tgtReadErr = '';
  for (let i = 0; i < tgtIds.length; i += 200) {
    const slice = tgtIds.slice(i, i + 200);
    const lit = slice.map(id => `'${id}'`).join(',');
    let q = null;
    try {
      q = await sfQueryAll(tgtOrgUrl, tgtSid,
        `SELECT ContentDocumentId, LinkedEntityId FROM ContentDocumentLink WHERE LinkedEntityId IN (${lit})`, false);
      if (q && q.incomplete) throw new Error(`the read came back incomplete (${q.incomplete.got} of ${q.incomplete.expected})`);
    } catch (e) {
      tgtReadErr = tgtReadErr || ((e && e.message) || String(e));
      for (const t of slice) tgtUnknown.add(t);
      continue;
    }
    const tDocIds = [...new Set((q?.records || []).map(r => r.ContentDocumentId))];
    const sums = {};
    const docUnknown = new Set();
    for (let j = 0; j < tDocIds.length; j += 100) {
      const part = tDocIds.slice(j, j + 100);
      const dl = part.map(id => `'${id}'`).join(',');
      try {
        const vq = await sfQueryAll(tgtOrgUrl, tgtSid,
          `SELECT ContentDocumentId, Checksum FROM ContentVersion WHERE ContentDocumentId IN (${dl}) AND IsLatest = true`, false);
        if (vq && vq.incomplete) throw new Error(`the read came back incomplete (${vq.incomplete.got} of ${vq.incomplete.expected})`);
        for (const r of (vq.records || [])) sums[r.ContentDocumentId] = r.Checksum;
      } catch (e) {
        tgtReadErr = tgtReadErr || ((e && e.message) || String(e));
        for (const d of part) docUnknown.add(d);
      }
    }
    for (const r of (q?.records || [])) {
      if (docUnknown.has(r.ContentDocumentId)) { tgtUnknown.add(r.LinkedEntityId); continue; }
      (tgtByRecord[r.LinkedEntityId] = tgtByRecord[r.LinkedEntityId] || []).push(sums[r.ContentDocumentId]);
    }
  }
  let planFiles = srcFiles;
  if (tgtUnknown.size) {
    const unknownSrc = new Set(Object.keys(idMap).filter(s => tgtUnknown.has(idMap[s])));
    planFiles = srcFiles.map(f => ({ ...f, linkedTo: (f.linkedTo || []).filter(s => !unknownSrc.has(s)) }));
    stats.skippedUnread = unknownSrc.size;
    errors.push(`${objType}: 📎 files NOT copied for ${unknownSrc.size} record(s) — the target's existing files on them could not be read (${tgtReadErr}), and copying blind could duplicate files already there. Run the files step again.`);
  }

  // 4. Plan, disclose, execute.
  const plan = sftkFilePlan(planFiles, tgtByRecord, idMap, {});
  stats.skippedExisting = plan.skippedExisting;
  stats.skippedSize = plan.skippedSize.length;
  if (plan.unmappedLinks) {
    diagnostics.push(`${objType}: 📎 ${plan.unmappedLinks} file link(s) point at records outside this run — those links were not carried (deploy those records to bring their files).`);
  }
  if (plan.skippedSize.length) {
    diagnostics.push(`${objType}: 📎 ${plan.skippedSize.length} file(s) skipped — larger than the ~35MB REST ceiling: ${plan.skippedSize.slice(0, 5).map(s => s.title).join(', ')}${plan.skippedSize.length > 5 ? '…' : ''}. Upload those in the target by hand.`);
  }
  const srcByVer = new Map(srcFiles.map(s => [s.verId, s]));
  // Only the latest version of a file travels, as a file of its own. Said when it matters (2026-12-20): the earlier
  // versions stay in the source, and a file edited there after an earlier copy arrives as a second file.
  const manyVer = plan.creates.filter(c => (srcByVer.get(c.verId) || {}).versions > 1).length;
  if (manyVer) {
    diagnostics.push(`${objType}: 📎 ${manyVer} file(s) have earlier versions in the source. Only the latest version of a file is copied; the earlier versions stay in the source. If an older copy of such a file is already on the target record, the new one arrives beside it as a second file: delete the older one in the target if it is not wanted.`);
  }
  for (const [fi, c] of plan.creates.entries()) {
    // Pause, Cancel or a closed page (2026-12-19: every remaining file was still copied)
    if (stop && stop.is()) {
      stats.notCopied = plan.creates.length - fi;
      errors.push(`${objType}: 📎 the run stopped — ${stats.notCopied} of ${plan.creates.length} file(s) were not copied. ${stop.todo}`);
      break;
    }
    try {
      const vRow = srcByVer.get(c.verId);
      const buf = await sftkFetchBinary(srcOrgUrl, srcSid, `${srcOrgUrl}${vRow.dataUrl}`, vRow.size);
      const upBody = JSON.stringify({ Title: c.title, PathOnClient: c.pathOnClient,
        VersionData: sftkB64FromBuffer(buf), FirstPublishLocationId: c.firstPublishTo });
      const post = await sfFetchWithProxy(tgtOrgUrl, tgtSid,
        `${tgtOrgUrl}/services/data/${API_VERSION}/sobjects/ContentVersion`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: upBody,
          // as long as 1 Mbit/s of upload needs (2026-12-20): the 30 s of every other request failed each large
          // file on a slow connection, the same way on every retry
          sftkTimeoutMs: Math.max(30000, Math.ceil(upBody.length / 125)),
        });
      if (!post.ok) throw new Error(sfErrorMsg(post.status, post.body, 'ContentVersion'));
      stats.copied++; stats.linksCreated++;
      // sent twice (the first send got a server error with no clear answer): the first may have been saved too
      if (post.resent) errors.push(`${objType}: 📎 "${c.title}" may be on its target record twice: the upload was sent a second time after a server error, and the first may have been saved as well. Open the record in the target and delete one of the two if both are there.`);
      // Extra in-scope links need the NEW document id, then explicit CDLs.
      if (c.extraLinkTo.length) {
        const newVerId = JSON.parse(post.body).id;
        const dq = await sfQueryAll(tgtOrgUrl, tgtSid,
          `SELECT ContentDocumentId FROM ContentVersion WHERE Id = '${newVerId}'`, false);
        const newDocId = dq.records?.[0]?.ContentDocumentId;
        for (const extra of c.extraLinkTo) {
          const lr = await sfFetchWithProxy(tgtOrgUrl, tgtSid,
            `${tgtOrgUrl}/services/data/${API_VERSION}/sobjects/ContentDocumentLink`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ContentDocumentId: newDocId, LinkedEntityId: extra, ShareType: 'V' }),
            });
          if (lr.ok) stats.linksCreated++;
          else { stats.failed++; if (stats.failed <= 5) errors.push(`${objType}: 📎 link failed for "${c.title}": ${sfErrorMsg(lr.status, lr.body, 'ContentDocumentLink')}`); }
        }
      }
    } catch (e) {
      stats.failed++;
      if (stats.failed <= 5) errors.push(`${objType}: 📎 file "${c.title}" failed: ${e?.message || e}`);
    }
  }
  if (stats.copied || stats.skippedExisting || stats.failed) {
    diagnostics.push(`${objType}: 📎 files — ${stats.copied} copied, ${stats.linksCreated} link(s) created, ${stats.skippedExisting} already present (checksum match), ${stats.failed} failed.`);
  }
  return stats;
}

function buildCopyFields(describe) {
  if (!describe?.fields) return ['Id'];
  // These fields are either read-only, system-managed, or we deliberately don't
  // copy them (OwnerId: owner in source org won't exist in target — Salesforce
  // defaults to the running user, which is the correct behaviour).
  const SKIP = new Set([
    'Id','CreatedDate','LastModifiedDate','SystemModstamp',
    'CreatedById','LastModifiedById','IsDeleted','OwnerId',
    'LastActivityDate','LastViewedDate','LastReferencedDate',
    'MasterRecordId','IsArchived'
  ]);
  // NOTE: no `f.accessible` check — REST describe field objects have NO such
  // property (it's a UI-API concept), so it's undefined for every field and
  // filtering on it rejects ALL fields. That collapsed the field list to
  // ['Id'], fetched value-less records, sent 0-field payloads, and failed
  // every insert with "Required fields are missing: [LastName]". Describe
  // already only returns FLS-visible fields, so no access check is needed.
  return ['Id', ...describe.fields
    .filter(f => !SKIP.has(f.name) &&
      // W7 pattern audit — classic-encryption fields read back MASKED
      // ('XXXX-1234') unless the running user holds "View Encrypted Data";
      // copying them writes the literal mask into the target as data.
      // Silent corruption loses to a visibly empty field: never copy them.
      f.type !== 'encryptedstring' &&
      // IsPersonAccount is read-only, but the payload builder needs it: a
      // person account's Name must NOT be sent (Salesforce derives it from
      // FirstName/LastName and rejects the whole — user 2026-09-15).
      (f.createable || f.type === 'reference' || f.name === 'IsPersonAccount'))
    .map(f => f.name)];
}

// ── The licence terms, held by the background too (owner 2026-11-28: "Did we make sure you can't use the app if you
// didn't accept the terms in the first usage?"). The three pages ask before they boot; until this, nothing behind them
// did: the dispatcher served any extension page, and the trace hotkey wrote to the org with no page open at all. The
// version is repeated here because this worker cannot importScripts sftk-terms.js — a test holds the two together.
const SFTK_BG_TERMS_VERSION = 3;
const SFTK_BG_TERMS_REFUSAL = 'The licence terms have not been accepted in this browser — open the Toolkit and accept them first. Nothing was read or changed.';
let _sftkBgTermsOk = false;   // what storage holds, kept current by the listener below
// PURE. Same rule as the pages: a readable record, with a date, of this version or a later one.
function sftkBgTermsAccepted(stored, want) {
  if (!stored || typeof stored !== 'object' || !stored.acceptedAt) return false;
  const have = Number(stored.version);
  return Number.isFinite(have) && Number.isFinite(Number(want)) && have >= Number(want);
}
async function sftkBgTermsOk() {
  if (_sftkBgTermsOk) return true;
  try { const g = await chrome.storage.local.get('sftk_terms_accepted'); _sftkBgTermsOk = sftkBgTermsAccepted(g && g.sftk_terms_accepted, SFTK_BG_TERMS_VERSION); } catch (_) { /* unreadable = not accepted */ }
  return _sftkBgTermsOk;
}
try { sftkBgTermsOk(); } catch (_) { /* no storage in a test harness */ }   // warm, so the first message of a worker life is not held up
// the record changed (accepted just now, or cleared with the extension's data): the worker follows at once
try { chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch && ch.sftk_terms_accepted) _sftkBgTermsOk = sftkBgTermsAccepted(ch.sftk_terms_accepted.newValue, SFTK_BG_TERMS_VERSION); }); } catch (_) { /* no storage in a test harness */ }

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Belt-and-braces sender check (audit S9): only this extension's own pages
  // may drive the dispatcher. Safe by construction today (no
  // externally_connectable, no content-script relays) — this makes the trust
  // assumption explicit so a future manifest change can't silently expose
  // sfQuery/sfDelete/sfMetadataDeploy to less-trusted senders.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  // Page-to-page messages (Studio ↔ Toolkit): stay SILENT so the page's
  // sendResponse wins the response race — answering here (even with an
  // "unknown type" error) would beat the real recipient to the channel.
  if (message?.type === 'TOOLKIT_PING' || message?.type === 'TOOLKIT_NAVIGATE') return;
  // A run belongs to the page that asks for it (2026-11-15, see _runClaimPort).
  // Claimed here, where the sender is known; the dispatcher reaches _beginRun
  // in this same synchronous stretch, so nothing can connect in between.
  // The claim and the dispatch stay in ONE synchronous stretch — also when the terms had to be read first.
  const go = () => { if (SFTK_RUN_MESSAGES.has(message?.type)) _runClaimPort(sender); return handleMessage(message); };
  (_sftkBgTermsOk ? go() : sftkBgTermsOk().then(ok => ok ? go() : { error: SFTK_BG_TERMS_REFUSAL, termsNotAccepted: true })).then(sendResponse).catch(err => {
    const resp = { error: err.message || String(err) };
    if (err.sfBody) resp.sfBody = err.sfBody;  // include raw SF 401 body for diagnostics
    // a deploy Salesforce accepted whose end was not seen: the caller must not read this as a refusal
    if (err.sftkSubmitted === true) { resp.submitted = true; if (err.jobId) resp.jobId = err.jobId; }
    // a call that went out more than once (sftkResentError): this refusal is the answer to the LAST send only
    if (err.sftkResent === true) resp.resent = true;
    sendResponse(resp);
  });
  return true;
});

async function handleMessage(message) {
  try {
    return await dispatchMessage(message);
  } catch (e) {
    // ── Last-chance cookie re-check ──────────────────────────────────────────
    // sfFetchWithProxy already reads the freshest cookie before its first
    // request.  This second read catches the rare race where Lightning rotated
    // the cookie DURING the network round-trip (typically 1-2 s).
    // If that gives a genuinely different sid, retry the whole message once.
    // No tab reload — ever.  The chrome.cookies.onChanged listener handles
    // passive reconnect when the user's SF tab refreshes on its own.
    // ORG-PINNED (audit 2026-09-12): getSfSession(hint) falls back to ANY
    // open Salesforce tab when the hinted org has none, so a WRITE
    // (collections create, PATCH, metadata deploy…) re-dispatched with that
    // session would land in a DIFFERENT org. The retry sid is read from the
    // message's own org host only, and the retry is refused unless the org
    // identity matches exactly. Messages without an orgUrl (the transfer
    // and sequence runners carry src/tgt pairs) are never re-run whole —
    // re-running a half-finished transfer is a double write, not a retry.
    if (e.message === 'SESSION_EXPIRED' && message.type !== 'GET_SF_SESSION' && message.orgUrl) {
      let fresh = null;
      try { fresh = await sftkCookieSessFor(message.orgUrl); } catch (_) {}
      const sameOrg = !!(fresh?.orgUrl && sftkOrgKey(fresh.orgUrl) === sftkOrgKey(message.orgUrl));
      if (sameOrg && fresh?.sid && fresh.sid !== (message.sid || '')) {
        return dispatchMessage({ ...message, sid: fresh.sid });
      }
    }
    throw e;
  }
}

// ── Typed message contracts (plan A2) ───────────────────────────────────────
// Every message type dispatchMessage handles, with the fields its handler
// actually dereferences. Validated at the top of dispatchMessage so a missing
// orgUrl/sid/query/etc. fails fast with a clear error instead of surfacing as
// a confusing failure deep inside a fetch. Optional fields (tooling,
// activeTabUrl, rootWhere, childRels, limit) are deliberately NOT listed.
// NOTE: handleMessage's SESSION_EXPIRED retry re-dispatches
// { ...message, sid } — it only refreshes the sid of an already-validated
// message (same orgUrl, same org), so it always re-passes validation.
//
/** @typedef {{ type: 'GET_SF_SESSION', activeTabUrl?: string } |
 *            { type: 'GET_ALL_SF_SESSIONS' }} SessionMessage */
/** @typedef {{ type: 'SF_QUERY'|'SF_QUERY_ALL', orgUrl: string, sid: string, query: string, tooling?: boolean } |
 *            { type: 'SF_REST_QUERY', orgUrl: string, sid: string, query: string }} QueryMessage */
/** @typedef {{ type: 'SF_TOOLING_DELETE'|'SF_REST_DELETE'|'SF_TOOLING_GET', orgUrl: string, sid: string, sobject: string, id: string } |
 *            { type: 'SF_GET_METADATA', orgUrl: string, sid: string, id: string }} RecordMessage */
/** @typedef {{ type: 'SF_REST_GET'|'SF_REST_GET_TEXT', orgUrl: string, sid: string, path: string } |
 *            { type: 'SF_PATCH'|'SF_REST_POST', orgUrl: string, sid: string, path: string, body: Object }} RestPathMessage */
/** @typedef {{ type: 'SF_CREATE_FLOW', orgUrl: string, sid: string, fullName: string, metadata: Object } |
 *            { type: 'SF_METADATA_DEPLOY', orgUrl: string, sid: string, zipBase64: string }} MetadataMessage */
/** @typedef {{ type: 'SF_COLLECTIONS_CREATE'|'SF_COLLECTIONS_UPDATE', orgUrl: string, sid: string, records: Object[] } |
 *            { type: 'SF_COLLECTIONS_DELETE'|'SF_HARD_DELETE', orgUrl: string, sid: string, ids: string[] }} CollectionsMessage */
/** @typedef {{ type: 'SF_EXECUTE_PROFILE_TRANSFER', profile: Object, srcOrgUrl: string, srcSid: string, tgtOrgUrl: string, tgtSid: string } |
 *            { type: 'SF_EXECUTE_SEQUENCE', profiles: Object[], srcOrgUrl: string, srcSid: string, tgtOrgUrl: string, tgtSid: string }} TransferMessage */
/** @typedef {{ type: 'SF_RELATIONSHIP_QUERY', orgUrl: string, sid: string, rootObject: string, rootWhere?: string, childRels?: Object[], limit?: number }} RelationshipQueryMessage */
/** @typedef {{ type: 'SF_COMPOSITE_BATCH', orgUrl: string, sid: string, subrequests: {method?: string, url: string}[], chunkSize?: number, concurrency?: number }} CompositeBatchMessage */
/** @typedef {SessionMessage|QueryMessage|RecordMessage|RestPathMessage|MetadataMessage|CollectionsMessage|TransferMessage|RelationshipQueryMessage|CompositeBatchMessage} ToolkitMessage */

const MESSAGE_CONTRACTS = {
  GET_SF_SESSION:              { required: [] },
  GET_ALL_SF_SESSIONS:         { required: [] },
  SFTK_RUN_ACTIVE:             { required: [] },
  SF_QUERY:                    { required: ['orgUrl', 'sid', 'query'] },
  SF_QUERY_ALL:                { required: ['orgUrl', 'sid', 'query'] },
  SFTK_PII_BLEND_ROWS:         { required: ['orgUrl', 'sid', 'objType', 'recs'] },
  SF_QUERY_ALL_PART:           { required: ['orgUrl', 'sid', 'query'] },
  SF_REST_QUERY:               { required: ['orgUrl', 'sid', 'query'] },
  SF_TOOLING_DELETE:           { required: ['orgUrl', 'sid', 'sobject', 'id'] },
  SF_REST_DELETE:              { required: ['orgUrl', 'sid', 'sobject', 'id'] },
  SF_TOOLING_GET:              { required: ['orgUrl', 'sid', 'sobject', 'id'] },
  SF_GET_METADATA:             { required: ['orgUrl', 'sid', 'id'] },
  SF_CREATE_FLOW:              { required: ['orgUrl', 'sid', 'fullName', 'metadata'] },
  SF_PATCH:                    { required: ['orgUrl', 'sid', 'path', 'body'] },
  SF_REST_POST:                { required: ['orgUrl', 'sid', 'path', 'body'] },
  SF_REST_GET:                 { required: ['orgUrl', 'sid', 'path'] },
  SF_REST_GET_TEXT:            { required: ['orgUrl', 'sid', 'path'] },
  SF_METADATA_DEPLOY:          { required: ['orgUrl', 'sid', 'zipBase64'] },
  SF_MD_LIST:                  { required: ['orgUrl', 'sid', 'mdType'] },
  SF_MD_READ:                  { required: ['orgUrl', 'sid', 'mdType', 'fullNames'] },
  SF_COLLECTIONS_CREATE:       { required: ['orgUrl', 'sid', 'records'] },
  SF_COLLECTIONS_UPDATE:       { required: ['orgUrl', 'sid', 'records'] },
  SF_COLLECTIONS_DELETE:       { required: ['orgUrl', 'sid', 'ids'] },
  SF_HARD_DELETE:              { required: ['orgUrl', 'sid', 'ids'] },
  SF_EXECUTE_PROFILE_TRANSFER: { required: ['profile', 'srcOrgUrl', 'srcSid', 'tgtOrgUrl', 'tgtSid'] },
  SF_EXECUTE_SEQUENCE:         { required: ['profiles', 'srcOrgUrl', 'srcSid', 'tgtOrgUrl', 'tgtSid'] },
  SF_RELATIONSHIP_QUERY:       { required: ['orgUrl', 'sid', 'rootObject'] },
  // subrequests may legitimately be [] (nothing to read) — the validator above
  // treats an empty array as PRESENT, and the handler answers [] without
  // issuing a single HTTP call. chunkSize/concurrency are optional and, per the
  // convention at the top of this block, deliberately not listed.
  SF_COMPOSITE_BATCH:          { required: ['orgUrl', 'sid', 'subrequests'] }
};

/** @param {ToolkitMessage} message */
async function dispatchMessage(message) {
  const { type, orgUrl, sid } = message;

  // Contract validation: fail fast on missing/empty required fields BEFORE any
  // network call. Unknown types fall through to the switch's default (keeps
  // the existing "Unknown message type" error). Empty arrays/objects are NOT
  // treated as missing — handlers like sfCollectionsDelete accept [] today.
  const contract = MESSAGE_CONTRACTS[type];
  if (contract) {
    const missing = contract.required.filter(f =>
      message[f] === undefined || message[f] === null || message[f] === '');
    if (missing.length) {
      // Missing session fields almost always mean "no Salesforce tab is open",
      // not a code defect — a feature fired before any session existed. Say
      // that, instead of scaring the user with "extension bug" (2026-07-27
      // screenshot: raw contract error rendered in the popup's error banner).
      if (missing.every(f => f === 'orgUrl' || f === 'sid')) {
        throw new Error('Not connected to a Salesforce org — open a Salesforce org tab, then try again.');
      }
      throw new Error(`${type}: missing required field(s) ${missing.join(', ')} — this is an extension bug, please report it`);
    }
  }

  switch (type) {
    case 'GET_SF_SESSION':
      return getSfSession(message.activeTabUrl || null);
    case 'SF_QUERY':
      return sfQuery(orgUrl, sid, message.query, message.tooling !== false);
    case 'SF_QUERY_ALL':
      return sfQueryAll(orgUrl, sid, message.query, message.tooling !== false);
    case 'SFTK_PII_BLEND_ROWS':
      return sftkPiiBlendRows(orgUrl, sid, message.tgtOrgUrl, message.objType, message.policy, message.salt, message.recs);
    case 'SF_QUERY_ALL_PART':
      return sfQueryAllPart(orgUrl, sid, message.query, message.tooling !== false, message.next || null);
    case 'SF_TOOLING_DELETE':
      return sfDelete(orgUrl, sid, `services/data/${API_VERSION}/tooling/sobjects/${message.sobject}/${message.id}`);
    case 'SF_REST_DELETE':
      return sfDelete(orgUrl, sid, `services/data/${API_VERSION}/sobjects/${message.sobject}/${message.id}`);
    case 'SF_GET_METADATA':
      return sfGetMetadata(orgUrl, sid, message.id);
    case 'SF_TOOLING_GET':
      return sfToolingGet(orgUrl, sid, message.sobject, message.id);
    case 'SF_APEX_RUN':
      return sfApexRun(orgUrl, sid, message.apex);
    case 'SF_CREATE_FLOW':
      return sfCreateFlow(orgUrl, sid, message.fullName, message.metadata);
    case 'SF_PATCH':
      return sfPatch(orgUrl, sid, message.path, message.body);
    case 'SF_REST_POST':
      return sfPost(orgUrl, sid, message.path, message.body);
    case 'SF_REST_QUERY':
      return sfQuery(orgUrl, sid, message.query, false);
    case 'SF_METADATA_DEPLOY':
      return sfMetadataDeploy(orgUrl, sid, message.zipBase64, message.testLevel);
    case 'SF_METADATA_VALIDATE':   // check-only: Salesforce validates the zip and writes nothing
      return sfMetadataDeploy(orgUrl, sid, message.zipBase64, message.testLevel, true);
    case 'SF_MD_LIST':
      return sfMetadataList(orgUrl, sid, message.mdType, message.folder);
    case 'SF_MD_DESCRIBE':
      return sfMetadataDescribe(orgUrl, sid);
    case 'SF_MD_RETRIEVE_START':
      return sfMetadataRetrieveStart(orgUrl, sid, message.types);
    case 'SF_MD_RETRIEVE_STATUS':
      return sfMetadataRetrieveStatus(orgUrl, sid, message.id);
    case 'SF_MD_READ':
      return sfMetadataRead(orgUrl, sid, message.mdType, message.fullNames);
    case 'SF_REST_GET':
      return sfRestGet(orgUrl, sid, message.path);
    case 'SF_REST_GET_TEXT':
      return sfRestGetText(orgUrl, sid, message.path);
    case 'GET_ALL_SF_SESSIONS':
      return getAllSfSessions();
    case 'SFTK_RUN_ACTIVE':
      // is a Data Studio run writing right now? A page asks before it calls a History entry that is still marked
      // "running" interrupted (the run ledger, studio-core.js): the run may be another tab's, or still ending.
      return { active: _runActive === true };
    case 'SF_COLLECTIONS_CREATE':
      // 2026-11-15 (second review): a page-side create states its own duplicate-rule choice too, exactly like
      // SF_COLLECTIONS_UPDATE below (absent = respect). It read the worker's run flag, so while ANOTHER tab's
      // Bypass run was on, a Seeder or Flow Access insert went out with allowSave=true — a duplicate rule
      // switched off behind a write the user never chose it for.
      return sfCollectionsCreate(orgUrl, sid, message.records, {
        bypass: message.dupBypass === true,
        objects: Array.isArray(message.dupBypassObjects) ? message.dupBypassObjects : null });
    case 'SF_COLLECTIONS_DELETE':
      return sfCollectionsDelete(orgUrl, sid, message.ids);
    case 'SF_HARD_DELETE':
      return sfHardDelete(orgUrl, sid, message.ids);
    case 'SF_COLLECTIONS_UPDATE':
      // A page-side update always states its own duplicate-rule choice
      // (dupBypass / dupBypassObjects, absent = respect) — see sftkDupHeadersExplicit.
      return sfCollectionsUpdate(orgUrl, sid, message.records, {
        bypass: message.dupBypass === true,
        objects: Array.isArray(message.dupBypassObjects) ? message.dupBypassObjects : null });
    case 'SFTK_WIPE_OBJECT': {
      // Org Seeder — delete EVERY row of one object in the target org.
      // Read-only orgs are rejected by the write chokepoint; the view gates
      // this behind a typed confirmation with live counts; cancel between
      // chunks via the run port. mode: 'recycle' (default) | 'hard'.
      // busy: true (2026-11-15) — a refusal is not a run that failed midway:
      // the pages show the line and record nothing (no History entry, no
      // restore point, no roll-back offer for a request that wrote nothing).
      if (!_beginRun('wipe')) return { error: SFTK_RUN_BUSY, busy: true };
      try {
        // PRODUCTION BELT (Seeder review wt02z57at, HIGH): hard delete is
        // disabled against production orgs at the ENGINE — no present or
        // future view can reach sfHardDelete against prod without this
        // gate. One Organization query; trial orgs count as non-prod.
        if (message.mode === 'hard') {
          const org = await sfQuery(orgUrl, sid,
            'SELECT IsSandbox, TrialExpirationDate FROM Organization', false);
          const rec = org?.records?.[0];
          if (rec && rec.IsSandbox === false && !rec.TrialExpirationDate) {
            return { error: 'Hard delete is disabled against PRODUCTION orgs — switch Delete mode to Recycle Bin.' };
          }
        }
        return await sftkWipeObject(orgUrl, sid, message.objType, message.mode);
      } catch (e) {
        return { error: e?.message || String(e) };
      } finally {
        // Without this the run heartbeat outlives the wipe and
        // sftk_active_run sticks (review finding — verify wave confirmed
        // the shape by inspection here).
        _endRun();
      }
    }
    case 'SFTK_TRANSFER_FILES': {
      // Transfer's 📎 "Move selected files" — the direct path for records
      // that are already in sync (nothing to run, only attachments to move).
      // idMap: { srcRecordId → tgtRecordId } for the SELECTED records;
      // only:  { srcRecordId → [checksum, …] } for the SELECTED files.
      const errs = [], diags = [];
      // A run like the others (2026-12-20): it took no run lock, so it could write beside a deployment of another
      // tab, and it had no Stop and went on after its page closed. busy: nothing was written by this request.
      if (!_beginRun('files')) return { error: SFTK_RUN_BUSY, busy: true, errors: errs, diagnostics: diags };
      try {
        // piiActive rides from the caller — hard-coding false here bypassed
        // the fail-closed gate the engine path enforces (QA sweep
        // 2026-08-16: "PII policy applies to EVERY write path").
        const stats = await sftkTransferFilesForNode(
          message.objType, message.srcOrgUrl, message.srcSid,
          message.tgtOrgUrl, message.tgtSid,
          message.idMap || {}, !!message.piiActive, errs, diags, message.only || null,
          { is: () => _runCancelled, todo: 'The files not copied are still listed: tick them and press Move again.' });
        return { stats, errors: errs, diagnostics: diags };
      } catch (e) {
        return { error: e?.message || String(e), errors: errs, diagnostics: diags };
      } finally {
        _endRun();
      }
    }
    case 'SF_EXECUTE_PROFILE_TRANSFER': {
      if (!_beginRun('transfer')) return { error: SFTK_RUN_BUSY, busy: true, status: 'failed', summary: {}, errors: [SFTK_RUN_BUSY] };
      try {
        const ledger = message.runId ? _runLedger(String(message.runId)) : null;
        // 2026-12-14: a root object above sftkRunPartSize() goes in parts; createdFor = the objects whose restore
        // point is the list of what this run creates (studio-undo.js), answered as result.createdIds
        // (typeof: a harness that slices this entry alone runs the one call, as before)
        const want = typeof sftkRunCreatedWant === 'function' ? sftkRunCreatedWant(message.createdFor, message.createdCap) : null;
        globalThis.__sftkRunCreated = want;
        const res = await (typeof executeProfileTransferParts === 'function' ? executeProfileTransferParts : executeProfileTransfer)(
          message.profile,
          message.srcOrgUrl, message.srcSid,
          message.tgtOrgUrl, message.tgtSid,
          ledger ? ledger.idMap : null, ledger
        );
        if (want && res && typeof res === 'object') res.createdIds = want;
        if (ledger && ledger.stopped) await _lateWaitSave(ledger);   // now: a page that closed sends no ledger close
        return res;
      } finally { globalThis.__sftkRunCreated = null; _endRun(); }
    }
    case 'SF_RUN_LEDGER_SEED':
      return await _runLedgerSeed(message);
    case 'SF_RUN_LEDGER_CLOSE': {
      const led = _runLedgerStore().get(String(message.runId || ''));
      if (led) await _lateWaitSave(led);
      return _runLedgerClose(String(message.runId || ''));
    }
    case 'SF_OUTSIDE_PARENTS_PLAN': {   // reads only: which outside parents a run would bring along (2026-12-07)
      try {
        return await sftkOutsideParentsPlan(message.profile, message.legs, message.treeObjs,
          message.srcOrgUrl, message.srcSid, message.tgtOrgUrl, message.tgtSid);
      } catch (e) { return { steps: [], notes: [], error: (e && e.message) || String(e) }; }
    }
    case 'SF_EXECUTE_SEQUENCE': {
      if (!_beginRun('sequence')) return { error: SFTK_RUN_BUSY, busy: true, status: 'failed', steps: [], errors: [SFTK_RUN_BUSY] };
      try {
        return await executeProfileSequence(
          message.profiles,
          message.srcOrgUrl, message.srcSid,
          message.tgtOrgUrl, message.tgtSid
        );
      } finally { _endRun(); }
    }
    case 'SF_RELATIONSHIP_QUERY':
      return sfRelationshipQuery(orgUrl, sid, message.rootObject, message.rootWhere,
        message.childRels, message.limit);
    // Reads only, one round-trip per 25. Returns a per-item array aligned 1:1
    // with message.subrequests — a page keeps its own progress UI accurate by
    // sending one message per batch and driving them with its existing pool,
    // or hands over the whole list and passes concurrency to get several
    // batches in flight in a single message.
    case 'SF_COMPOSITE_BATCH':
      return sfCompositeBatch(orgUrl, sid, message.subrequests, {
        chunkSize: message.chunkSize,
        concurrency: message.concurrency
      });
    default:
      throw new Error(`Unknown message type: ${type}`);
  }
}


async function sfFetch(url, options, retries = 1) {
  // 30-second timeout per individual HTTP request — prevents any single fetch
  // from hanging indefinitely (e.g. slow Metadata Deploy status polls).
  // 2026-12-02: a caller may ask for a shorter wait (options.sftkTimeoutMs) — the status read of a deploy is small,
  // and four of them hanging for 30 s each held one Field Cleaner row for two minutes (owner: "why is it so slow?")
  const waitMs = (options && Number(options.sftkTimeoutMs) > 0) ? Number(options.sftkTimeoutMs) : 30000;
  const withTimeout = (opts) => { const o = { ...opts, signal: AbortSignal.timeout(waitMs) }; delete o.sftkTimeoutMs; return o; };
  let res;
  try {
    res = await fetch(url, withTimeout(options));
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      throw new Error(`Request timed out after ${Math.round(waitMs / 1000)} s — URL: ${url}`);
    }
    throw e;
  }
  if (res.status >= 500 && retries > 0) {
    await new Promise(r => setTimeout(r, 1000));
    try {
      res = await fetch(url, withTimeout(options));
    } catch (e) {
      if (e.name === 'TimeoutError' || e.name === 'AbortError') {
        throw new Error(`Retry timed out after 30 s — URL: ${url}`);
      }
      throw e;
    }
    // 2026-11-15 (second review): this answer belongs to the SECOND send — the first got a 5xx and may still
    // have committed. Callers that tell "refused, nothing saved" from the status must know (sftkResentError).
    try { res.sftkResent = true; } catch (_) { /* a response that cannot carry the mark */ }
  }
  return res;
}

function authHeaders(sid) {
  return {
    'Authorization': `Bearer ${sid}`,
    'Content-Type': 'application/json'
  };
}

// ── Browser-session proxy ───────────────────────────────────────────────────
// When the Bearer-token API call returns 401 (stale or Lightning-only token),
// sfFetchWithProxy falls back to sfProxyFetch which routes the request through
// the user's active Salesforce tab via chrome.scripting.executeScript.
// The injected function runs in the SF page context so the browser attaches
// the real session cookies automatically — no sid needed.
//
// sfProxyFetch — routes any HTTP call through the user's live SF browser tab.
// Supports GET, POST, PATCH, DELETE and an optional pre-serialised body string.
// Returns { status, ok, body } (body is raw text) or null if no tab is usable.
// out (optional, 2026-11-15 second review): out.unsure is set when a tab attempt was SENT and came back as an
// error (a fetch that failed mid-way, a blocked response) — that attempt may have reached Salesforce.
async function sfProxyFetch(orgUrl, targetUrl, method = 'GET', bodyStr = null, out = null) {
  const SF_GLOBS = [
    'https://*.salesforce.com/*',
    'https://*.lightning.force.com/*',
    'https://*.salesforce-setup.com/*',
    'https://*.force.com/*'
  ];
  const allTabs = (await chrome.tabs.query({ url: SF_GLOBS }))
    .filter(t => t.url && isSalesforceUrl(t.url));  // exclude trailhead, login, developer.sf.com, etc.
  if (!allTabs.length) return null;

  // Prefer tabs from the same org (matching subdomain slug).
  // Tab ranking (higher = tried first):
  //   1. Same org slug AND same origin as the target URL  (same-origin → no CORS)
  //   2. Same org slug AND my.salesforce.com              (API domain → no CORS for Tooling)
  //   3. Same org slug AND other SF domain                (cross-origin, may hit CORS)
  //   4. Different org, non-setup                         (last resort)
  //   5. Setup-domain tabs                                (highest CORS risk)
  //
  // Why this matters: Tooling API lives at my.salesforce.com.  When injected into a
  // lightning.force.com tab, the fetch is cross-origin.  Salesforce may not return
  // Access-Control-Allow-Origin for extension-injected scripts, causing the browser
  // to block the response even though the session cookies ARE valid.  Injecting into
  // a my.salesforce.com tab makes the fetch same-origin, bypassing CORS entirely.
  const orgSlug    = new URL(orgUrl).hostname.split('.')[0];
  const targetHost = (() => { try { return new URL(targetUrl).hostname; } catch(_) { return ''; } })();

  allTabs.sort((a, b) => {
    const aMatch  = a.url?.includes(orgSlug) ? 1 : 0;
    const bMatch  = b.url?.includes(orgSlug) ? 1 : 0;
    if (bMatch !== aMatch) return bMatch - aMatch;
    // Same-origin tabs rank highest — no CORS overhead at all
    const aHost = (() => { try { return a.url ? new URL(a.url).hostname : ''; } catch(_) { return ''; } })();
    const bHost = (() => { try { return b.url ? new URL(b.url).hostname : ''; } catch(_) { return ''; } })();
    const aSameOrigin = (targetHost && aHost === targetHost) ? 1 : 0;
    const bSameOrigin = (targetHost && bHost === targetHost) ? 1 : 0;
    if (aSameOrigin !== bSameOrigin) return bSameOrigin - aSameOrigin;
    // my.salesforce.com tabs next — API domain, handles Tooling API without CORS
    const aApi = aHost.includes('.my.salesforce.com') ? 1 : 0;
    const bApi = bHost.includes('.my.salesforce.com') ? 1 : 0;
    if (aApi !== bApi) return bApi - aApi;
    // Setup-domain tabs last (highest CORS risk, different cookie domain)
    const aSetup = aHost.includes('.salesforce-setup.com') ? 1 : 0;
    const bSetup = bHost.includes('.salesforce-setup.com') ? 1 : 0;
    if (aSetup !== bSetup) return aSetup - bSetup;
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
  });

  for (const tab of allTabs.slice(0, 3)) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async (url, method, bodyStr) => {
          try {
            const opts = {
              method,
              credentials: 'include',
              headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' }
            };
            if (bodyStr !== null) opts.body = bodyStr;
            const r = await fetch(url, opts);
            // Response headers, lower-cased. Bulk API 2.0 query paging lives in
            // Sforce-Locator, which is a HEADER, not part of the body. Note the
            // honest limitation: on a CROSS-origin proxy fetch the browser only
            // exposes CORS-safelisted headers, so Sforce-Locator can legitimately
            // be missing here — sfBulkQuery detects the short read and says so
            // rather than silently returning page 1 as if it were everything.
            const hdrs = {};
            try { r.headers.forEach((v, k) => { hdrs[String(k).toLowerCase()] = v; }); } catch (_) {}
            return { status: r.status, ok: r.ok, body: await r.text(), headers: hdrs };
          } catch (e) {
            return { error: e.message };
          }
        },
        args: [targetUrl, method, bodyStr]
      });
      const result = results?.[0]?.result;
      if (result && !result.error) return result;
      if (out && result && result.error) out.unsure = true;
    } catch (_) {
      // Tab not injectable (e.g. chrome:// page) — try next
    }
  }
  return null;
}

// ── Write detection for the read-only-org guard ─────────────────────────────
// PURE. Answers one question for the fetch chokepoint: does this request MUTATE
// anything in the org?
//
// It used to be spelled `method !== 'GET'` inline, which is correct for every
// REST call the toolkit made — until /composite/batch. That endpoint is a POST
// whose effect is entirely decided by its subrequests: a batch of 25 GETs reads
// 25 records and writes nothing, and blocking it on a read-only org would break
// READS there, not writes.
//
// The exemption is proved, not trusted: this function parses the body that is
// about to be sent and only clears a composite/batch whose every subrequest is
// a GET. No caller-supplied "this is safe" flag exists, so no caller can lie.
// Anything unparseable, empty, or unrecognised is treated as a WRITE — the
// guard fails closed. Every non-GET caller that predates composite/batch
// (sfPost, sfPatch, sfDelete, collections, bulk PUT, metadata deploy) still
// returns true here, so their behaviour is byte-for-byte unchanged.
function sftkIsWriteRequest(method, url, bodyStr) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' && /\/tooling\/executeAnonymous\b/i.test(String(url || ''))) return true;   // an Apex run is a write, whatever the verb
  if (m === 'GET' || m === 'HEAD') return false;
  if (m !== 'POST') return true;
  if (!/\/composite\/batch(?:[?#]|$)/i.test(String(url || ''))) return true;
  let parsed;
  try { parsed = JSON.parse(String(bodyStr == null ? '' : bodyStr)); }
  catch (_) { return true; }          // can't read it → can't clear it
  const reqs = (parsed && Array.isArray(parsed.batchRequests)) ? parsed.batchRequests : null;
  if (!reqs || !reqs.length) return true;
  return !reqs.every(r => {
    const rm = String(r && r.method ? r.method : '').toUpperCase();
    return rm === 'GET' || rm === 'HEAD';
  });
}

// ── Unified fetch-with-proxy ────────────────────────────────────────────────
// Inspector-style auth: always read the freshest sid cookie before every call.
// chrome.cookies.getAll() is a local browser call (~1 ms) so reading it before
// each request adds negligible latency but guarantees we never send a stale
// Bearer token — the same reason SF Inspector / SF Lightning Inspector never
// lose connection.
//
// Tier summary:
//   1. Bearer with freshest cookie sid (handles Lightning token rotation)
//   2. Proxy via live SF tab with credentials:include (handles edge cases where
//      the cookie read returned a different-but-also-stale value)
//   → SESSION_EXPIRED only if the browser session is truly gone
//
// Returns { ok, status, body } where body is raw response text.
// Throws Error('SESSION_EXPIRED') if all tiers fail.
async function sfFetchWithProxy(orgUrl, sid, url, fetchOptions = {}) {
  const method  = fetchOptions.method || 'GET';
  const bodyStr = fetchOptions.body   ?? null;

  // Read-only orgs reject every write here — the one chokepoint all REST
  // create/update/delete calls flow through (GETs pass untouched). See
  // sftkIsWriteRequest: it is `method !== 'GET'` for every caller that existed
  // before /composite/batch, and additionally lets an all-GET composite batch
  // (a read that happens to be shaped as a POST) through after INSPECTING it.
  if (sftkIsWriteRequest(method, url, bodyStr)) await assertOrgWritable(orgUrl);

  // ── Tier 1: always-fresh Bearer ──────────────────────────────────────────
  // Read the current sid cookie right now (not the value cached at startup).
  // If Lightning rotated it since the last call, we pick up the new value here
  // without ever needing a retry round-trip.
  //
  // IMPORTANT: only use the refreshed SID if getSfSession returned a session
  // for the SAME org we're querying.  When the user has switched to an org
  // that doesn't have an open browser tab, getSfSession falls back to whatever
  // SF tab happens to be open (could be a completely different org).  Using
  // that wrong SID would cause a 401 and then a proxy failure.  Instead we
  // keep the caller-supplied SID — which was captured directly from the org's
  // cookie when the session dropdown was built and is still valid.
  // Normalise an org URL to a canonical API origin for comparison.
  // Treats lightning.force.com ↔ my.salesforce.com and
  // salesforce-setup.com ↔ salesforce.com as the same org.
  const normApiOrigin = u => {
    try {
      const h = new URL(u).hostname
        .replace('.lightning.force.com', '.my.salesforce.com')
        .replace('.salesforce-setup.com', '.salesforce.com');
      return `https://${h}`;
    } catch(_) { return (u||'').toLowerCase(); }
  };
  let activeSid = sid;
  try {
    const fresh = await getSfSession(orgUrl);
    if (fresh?.sid && normApiOrigin(fresh.orgUrl) === normApiOrigin(orgUrl)) {
      activeSid = fresh.sid;
    }
  } catch (_) { /* keep caller-supplied sid */ }

  // Caller headers win over the JSON defaults — Bulk API 2.0 uploads a CSV
  // batch body (Content-Type: text/csv) through this same chokepoint, so the
  // read-only-org guard above still covers it.
  const res = await sfFetch(url, {
    ...fetchOptions,
    headers: { ...authHeaders(activeSid), ...(fetchOptions.headers || {}) },
  });
  if (res.status !== 401) {
    // headers (lower-cased) travel with every response — Bulk API 2.0 query
    // paging is driven by the Sforce-Locator RESPONSE HEADER. Additive: every
    // existing caller destructures { ok, status, body } and ignores this.
    const headers = {};
    try { res.headers.forEach((v, k) => { headers[String(k).toLowerCase()] = v; }); } catch (_) {}
    return { ok: res.ok, status: res.status, body: await res.text(), headers, ...(res.sftkResent ? { resent: true } : {}) };
  }

  // ── Tier 2: proxy via live SF tab ────────────────────────────────────────
  // The Bearer was rejected (session expired server-side or mid-rotation race).
  // Route the exact same call through the user's open Salesforce browser tab
  // using credentials:include so the browser attaches the tab's current session
  // cookies directly — no sid needed.
  // 2026-11-15 (second review): `resent` — the call went out more than once with an attempt that may have reached
  // Salesforce (the Bearer leg's re-send after a 5xx, a tab fetch that errored). The Bearer 401 itself saved nothing.
  const pOut = {};
  const proxy = await sfProxyFetch(orgUrl, url, method, bodyStr, pOut);
  const resent = !!res.sftkResent || !!pOut.unsure;
  if (proxy && !proxy.error && proxy.status !== 401) return resent ? { ...proxy, resent: true } : proxy;

  // ── Tier 3: all paths failed ─────────────────────────────────────────────
  // Browser session is fully expired (both Bearer AND tab cookies are invalid).
  // Surface SESSION_EXPIRED; the cookies.onChanged listener will auto-reconnect
  // the popup as soon as the user navigates in their Salesforce tab.
  const err = new Error('SESSION_EXPIRED');
  if (proxy?.body) err.sfBody = proxy.body.substring(0, 500);
  if (resent) err.sftkResent = true;
  throw err;
}

// Synchronous error-message builder for already-read response bodies.
// Mirrors the async sfErrorText() but works on the text string directly.
function sfErrorMsg(status, body, url) {
  if (!body) return `HTTP ${status} (empty response) — URL: ${url}`;
  try {
    const parsed = JSON.parse(body);
    const msg = Array.isArray(parsed) ? parsed[0]?.message : parsed?.message;
    // Salesforce words `message` in the USER's language; `errorCode` is the same for everyone. The callers that
    // recognise a refusal (already assigned, no such object) read this text, so the code goes with it (2026-12-20).
    const code = Array.isArray(parsed) ? parsed[0]?.errorCode : parsed?.errorCode;
    if (msg) return `HTTP ${status}: ${msg}${code && typeof code === 'string' && !String(msg).includes(code) ? ` [${code}]` : ''}`;
  } catch (_) {}
  return `HTTP ${status}: ${body.slice(0, 300)}`;
}

// Normalise any hard-coded API version in a path string so all requests
// consistently use the single API_VERSION constant defined at the top.
function normalizePath(path) {
  return path.replace(/services\/data\/v[\d.]+\//gi, `services/data/${API_VERSION}/`);
}

// ── Oversized-SOQL backstop (load test 2026-08-17/18: HTTP 431 then 414 —
// a query string past the edge's URI limit kills the request before
// Salesforce even parses it, and the caller's whole node dies). Callers are
// expected to chunk their IN-lists; this is the TRANSPORT guard that turns
// a missed chunk into a working call: long queries route through
// POST /composite, where the subrequest URL travels in the JSON body
// instead of the request line. Standard REST only — composite doesn't
// carry tooling subrequests (tooling queries in this app are all short).
const SFTK_URL_MAX = 11000;
async function sfQueryViaComposite(orgUrl, sid, subUrl) {
  const compUrl = `${orgUrl}/services/data/${API_VERSION}/composite`;
  const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, compUrl, {
    method: 'POST',
    body: JSON.stringify({ compositeRequest: [{ method: 'GET', url: subUrl, referenceId: 'q' }] }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!ok) throw new Error(sfErrorMsg(status, body, compUrl));
  const sub = (JSON.parse(body).compositeResponse || [])[0];
  if (!sub || sub.httpStatusCode < 200 || sub.httpStatusCode >= 300) {
    const b = sub ? JSON.stringify(sub.body).slice(0, 300) : 'no subresponse';
    throw new Error(`HTTP ${sub ? sub.httpStatusCode : '?'} (composite query): ${b}`);
  }
  return sub.body;   // same shape as a direct /query response
}

async function sfQuery(orgUrl, sid, query, tooling = true) {
  const base = tooling ? `services/data/${API_VERSION}/tooling` : `services/data/${API_VERSION}`;
  const url = `${orgUrl}/${base}/query?q=${encodeURIComponent(query)}`;
  if (!tooling && url.length > SFTK_URL_MAX) {
    return await sfQueryViaComposite(orgUrl, sid, url.slice(orgUrl.length));
  }
  const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url);
  if (!ok) throw new Error(sfErrorMsg(status, body, url));
  return JSON.parse(body);
}

// ONE PART of a query's records, for a page. Chrome refuses a message past 64 MiB, and SF_QUERY_ALL answers a whole
// object in one message: the scan of 100,000 records of 1 KB each stopped with "Message exceeded maximum allowed size
// of 64MiB" (live, two scratch orgs, 2026-11-30). Pages of Salesforce are read until about SFTK_QUERY_PART_CHARS of
// JSON are in hand; the part goes back with where to carry on (`next`, the path of Salesforce's own nextRecordsUrl).
// The page puts the parts together (sendBg in studio-core.js) and applies the completeness check itself.
const SFTK_QUERY_PART_CHARS = 8 * 1024 * 1024;
async function sfQueryAllPart(orgUrl, sid, query, tooling = true, next = null) {
  const base = tooling ? `services/data/${API_VERSION}/tooling` : `services/data/${API_VERSION}`;
  // a continuation is Salesforce's own cursor path and nothing else — never a URL a page made up
  if (next && !/^\/services\/data\/v\d+\.\d+\/(tooling\/)?query\/[A-Za-z0-9_-]+$/.test(String(next))) throw new Error('This continuation is not a Salesforce query cursor.');
  let url = next ? `${orgUrl}${next}` : `${orgUrl}/${base}/query?q=${encodeURIComponent(query)}`;
  const records = []; let serverTotal = null, chars = 0;
  while (url) {
    let data;
    if (!next && !tooling && url.length > SFTK_URL_MAX && !records.length) {
      data = await sfQueryViaComposite(orgUrl, sid, url.slice(orgUrl.length));
      chars += JSON.stringify(data.records || []).length;
    } else {
      const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url);
      if (!ok) throw new Error(sfErrorMsg(status, body, url));
      data = JSON.parse(body); chars += body.length;
    }
    if (serverTotal === null && typeof data.totalSize === 'number') serverTotal = data.totalSize;
    for (const r of (data.records || [])) records.push(r);
    url = data.nextRecordsUrl ? `${orgUrl}${data.nextRecordsUrl}` : null;
    if (chars >= SFTK_QUERY_PART_CHARS) break;
  }
  return { records, serverTotal, next: url ? url.slice(orgUrl.length) : null, part: true };
}

async function sfQueryAll(orgUrl, sid, query, tooling = true) {
  const base = tooling ? `services/data/${API_VERSION}/tooling` : `services/data/${API_VERSION}`;
  let url = `${orgUrl}/${base}/query?q=${encodeURIComponent(query)}`;
  let records = [];
  let serverTotal = null;

  while (url) {
    let data;
    if (!tooling && url.length > SFTK_URL_MAX) {
      // First page of an oversized query — the URI-limit backstop. Later
      // pages ride nextRecordsUrl, which is always short.
      data = await sfQueryViaComposite(orgUrl, sid, url.slice(orgUrl.length));
    } else {
      // sfFetchWithProxy handles Bearer → proxy fallback transparently
      const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url);
      if (!ok) throw new Error(sfErrorMsg(status, body, url));
      data = JSON.parse(body);
    }
    // The FIRST page carries the server's own count of every matching record.
    // Keep it: callers that need a true total (cap reconciliation) would
    // otherwise have to spend a second round-trip on SELECT COUNT() to
    // re-learn a number this response already delivered for free.
    if (serverTotal === null && typeof data.totalSize === 'number') serverTotal = data.totalSize;
    records = records.concat(data.records || []);
    url = data.nextRecordsUrl ? `${orgUrl}${data.nextRecordsUrl}` : null;
  }

  // THE COMPLETENESS INVARIANT (user 2026-08-28: "we have to make sure we
  // are first getting all the chosen records from org a" — after records
  // went missing at work under an ADMIN login). The first page's totalSize
  // is the server's own count of every matching row at query start; a
  // pager that ends with a different number LOST DATA — a dropped page, a
  // broken nextRecordsUrl, or concurrent deletes mid-read. Every one of
  // those makes the result unfit to compare or deploy from, so the
  // shortfall is ATTACHED, never swallowed: critical callers (scan,
  // engine) refuse the result outright rather than build on it.
  const incomplete = (serverTotal !== null && records.length !== serverTotal)
    ? { expected: serverTotal, got: records.length }
    : null;
  // totalSize stays records.length — every existing caller reads it as
  // "rows I got". serverTotal is the separate, authoritative figure.
  return { records, totalSize: records.length, serverTotal, done: true,
    ...(incomplete ? { incomplete } : {}) };
}

// The completeness invariant's refusal, in one voice for every engine read
// that is not the root read (child chunks, picked-id chunks, parent-scope
// prefetch). Audit 2026-09-12: only the root read used to check
// `.incomplete`; the others deployed from partial pages silently.
function sftkIncompleteErr(objType, what, inc, consequence) {
  const exp = inc && inc.expected, got = inc && inc.got;
  const did = consequence || 'Nothing was written for this object: deploying a partial read would silently skip the rest.';
  return new Error(`${objType}: the source read (${what}) came back INCOMPLETE — Salesforce says ${exp} record(s) match, but only ${got} arrived. ${did} Re-run; if it repeats, export a 🐞 debug report.`);
}

async function sfErrorText(res, url) {
  let body = '';
  try { body = await res.text(); } catch (_) {}
  if (!body) return `HTTP ${res.status} (empty response) — URL: ${url}`;
  try {
    const parsed = JSON.parse(body);
    const msg = Array.isArray(parsed) ? parsed[0]?.message : parsed?.message;
    if (msg) return `HTTP ${res.status}: ${msg}`;
  } catch (_) {}
  return `HTTP ${res.status}: ${body.slice(0, 300)}`;
}

async function sfDelete(orgUrl, sid, path) {
  const url = `${orgUrl}/${path}`;
  const { ok, body, resent } = await sfFetchWithProxy(orgUrl, sid, url, { method: 'DELETE' });
  if (ok) return { success: true };  // 200 or 204
  let parsed;
  try { parsed = JSON.parse(body); } catch (_) { parsed = body; }
  if (Array.isArray(parsed) && parsed[0]?.errorCode === 'CANNOT_DELETE_MANAGED_COMPONENT') {
    throw new Error('CANNOT_DELETE_MANAGED_COMPONENT');
  }
  // sent twice: "not found" may be the answer to the second send of a delete that went through
  throw sftkResentError(new Error(typeof parsed === 'string' ? parsed : JSON.stringify(parsed)), resent);
}

async function sfGetMetadata(orgUrl, sid, id) {
  const url = `${orgUrl}/services/data/${API_VERSION}/tooling/sobjects/Flow/${id}`;
  const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url);
  if (!ok) throw new Error(sfErrorMsg(status, body, url));
  return JSON.parse(body);
}

async function sfRestGet(orgUrl, sid, path) {
  const url = `${orgUrl}/${normalizePath(path)}`;
  const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url);
  if (!ok) throw new Error(sfErrorMsg(status, body, url));
  return JSON.parse(body);
}

// Like sfRestGet but returns raw text — used for ApexLog body (plain text, not JSON).
async function sfRestGetText(orgUrl, sid, path) {
  const url = `${orgUrl}/${normalizePath(path)}`;
  const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url);
  if (!ok) throw new Error(sfErrorMsg(status, body, url));
  return { text: body };
}

// Anonymous Apex through the Tooling API (GET …/tooling/executeAnonymous/?anonymousBody=…).
// The only caller is the merge of duplicate records (sftk-merge.js: Database.merge
// has no REST form). It is a WRITE although the verb is GET: sftkIsWriteRequest
// knows the path, so a read-only org refuses it like any other write.
// Answers { compiled, success, compileProblem, exceptionMessage, line, column, … }.
async function sfApexRun(orgUrl, sid, apex) {
  const code = String(apex || '');
  if (!code.trim()) throw new Error('no Apex to run');
  const url = `${orgUrl}/services/data/${API_VERSION}/tooling/executeAnonymous/?anonymousBody=${encodeURIComponent(code)}`;
  let res;
  try { res = await sfFetchWithProxy(orgUrl, sid, url); }
  catch (e) {
    // it went out and no answer came in time: the code may still have run (release review 2026-12-19)
    if (/timed out after/i.test(String((e && e.message) || e))) { try { e.sftkSubmitted = true; } catch (_) { /* a frozen error */ } }
    throw e;
  }
  const { ok, status, body, resent } = res;
  if (!ok) throw sftkResentError(new Error(sfErrorMsg(status, body, url)), resent);
  // sent twice: a refusal in this answer may be about the second send only (the first one merged the copies)
  return resent ? { ...JSON.parse(body), resent: true } : JSON.parse(body);
}

async function sfToolingGet(orgUrl, sid, sobject, id) {
  const url = `${orgUrl}/services/data/${API_VERSION}/tooling/sobjects/${sobject}/${id}`;
  const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url);
  if (!ok) throw new Error(sfErrorMsg(status, body, url));
  return JSON.parse(body);
}

async function sfCreateFlow(orgUrl, sid, fullName, metadata) {
  const url = `${orgUrl}/services/data/${API_VERSION}/tooling/sobjects/Flow`;
  const bodyStr = JSON.stringify({ FullName: fullName, Metadata: metadata });
  const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url, {
    method: 'POST',
    body: bodyStr
  });
  if (ok) {
    const data = JSON.parse(body);
    return { success: true, id: data.id };
  }
  throw new Error(sfErrorMsg(status, body, url));
}

async function sfPost(orgUrl, sid, path, payload) {
  const url = `${orgUrl}/${normalizePath(path)}`;
  const bodyStr = JSON.stringify(payload);
  const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url, {
    method: 'POST',
    body: bodyStr
  });
  if (ok) {
    let data = {};
    try { data = body ? JSON.parse(body) : {}; } catch (_) {}
    return { success: true, ...data };
  }
  throw new Error(sfErrorMsg(status, body, url));
}

async function sfPatch(orgUrl, sid, path, payload) {
  const url = `${orgUrl}/${normalizePath(path)}`;
  const bodyStr = JSON.stringify(payload);
  const { ok, status, body, resent } = await sfFetchWithProxy(orgUrl, sid, url, {
    method: 'PATCH',
    body: bodyStr
  });
  if (ok) return { success: true };
  // a PATCH re-sent after a 5xx whose second answer is a 4xx: the first send may have saved (the switch-off of a
  // validation rule) — the mark travels to the page, which says "may have gone through" (sftkWriteRefusalRead)
  throw sftkResentError(new Error(sfErrorMsg(status, body, url)), resent);
}

// ═══════════════════════════════════════════════════════════════════════
// COMPOSITE BATCH — up to 25 reads in ONE HTTP round-trip
// ═══════════════════════════════════════════════════════════════════════
// The remaining cost in a large org is not truncation or fan-out, it is
// arithmetic: every per-item read (one Tooling GET per flow VERSION, one per
// Lightning page, one describe per object) is its own round-trip, so 1600
// versions is 1600 round-trips no matter how well the pool is tuned.
// /composite/batch takes up to 25 subrequests in one POST with identical
// per-subrequest semantics — the same 1600 reads become 64 round-trips.
//
// Everything below is additive. No existing caller changes, so an org that was
// never near a limit issues exactly the same requests it did before.
//
// The pure parts (chunking, url normalisation, body build, per-item
// normalisation) are top-level at column 0 so test/extract.mjs can materialise
// them — the reassembly is the part that, if it were ever wrong, would attach
// one flow's metadata to a different flow, so it is unit-tested directly rather
// than only through the network path.

// PURE. Normalise one subrequest url to the form /composite/batch actually
// speaks: a RELATIVE path that STARTS AT THE VERSION SEGMENT, e.g.
// "v62.0/tooling/sobjects/Flow/301xx000000ABCdAAO". Salesforce does NOT accept
// "/services/data/v62.0/..." inside batchRequests — that prefix is implied by
// the endpoint — and a subrequest that carries it comes back 400/404 rather
// than the record.
//
// Callers may hand in whatever they already have and it lands in the right
// shape: a fully-qualified org URL, "/services/data/v58.0/...",
// "services/data/v58.0/...", "v58.0/...", or a bare "tooling/sobjects/Flow/301"
// with no version at all. The version is rewritten to `apiVersion` — the same
// normalisation normalizePath() applies to every other path in this file — so a
// caller pinning an old version can't silently split one scan across two API
// versions. Query strings are preserved untouched.
//
// No hard-coded version lives here on purpose: every call site passes
// API_VERSION, and a second copy of "v62.0" in this file is exactly the kind of
// thing that goes stale six months after the constant at the top changes. With
// no apiVersion the url's own version is left alone (and an unversioned url is
// returned unversioned, which the server rejects loudly rather than quietly
// answering from some default version).
function sftkBatchSubUrl(url, apiVersion) {
  const ver = String(apiVersion == null ? '' : apiVersion).replace(/^\/+|\/+$/g, '').trim();
  let s = String(url == null ? '' : url).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    const slash = s.indexOf('/', s.indexOf('://') + 3);
    s = slash === -1 ? '' : s.slice(slash);
  }
  s = s.replace(/^\/+/, '').replace(/^services\/data\//i, '');
  // Nothing left to address (an origin with no path, or a bare "/services/data/"):
  // return empty rather than the version alone. "v62.0/" is a plausible-looking
  // url that addresses no record, and it would go out as a real subrequest.
  if (!s) return '';
  if (/^v\d+(?:\.\d+)?(?=[/?]|$)/i.test(s)) return ver ? s.replace(/^v\d+(?:\.\d+)?/i, ver) : s;
  return ver ? `${ver}/${s}` : s;
}

// PURE. Split subrequests into chunks of at most `size`. 25 is both the default
// and the hard ceiling — a server limit, not a tuning knob: Salesforce rejects
// a 26th subrequest, so a caller asking for 50 gets 25 rather than a 400. Junk
// sizes fall back to 25 rather than degenerating into one call per item or one
// call for everything. Input ORDER is the contract: chunk k covers input
// positions [k*size, k*size+len).
//   0 items  → []            (caller makes zero HTTP calls)
//   25 items → 1 chunk
//   26 items → 25 + 1
//   100      → 4 × 25
function sftkBatchChunks(subrequests, size) {
  const MAX = 25;
  const list = Array.isArray(subrequests) ? subrequests : [];
  let n = Math.floor(Number(size));
  if (!Number.isFinite(n) || n < 1) n = MAX;
  if (n > MAX) n = MAX;
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

// PURE. One chunk → the exact POST body Salesforce expects. Methods are
// upper-cased and default to GET; urls go through sftkBatchSubUrl. The returned
// batchRequests array is what the normaliser is handed back, so the `url` on
// every result item is the url that was really sent, not the one the caller
// happened to type.
function sftkBatchBody(chunk, apiVersion) {
  const list = Array.isArray(chunk) ? chunk : [];
  return {
    batchRequests: list.map(r => ({
      method: String((r && r.method) || 'GET').toUpperCase(),
      url: sftkBatchSubUrl(r && r.url, apiVersion)
    }))
  };
}

// PURE. Render one failed subrequest's error text from its parsed `result`
// payload. Mirrors sfErrorMsg (which works on raw text) — composite/batch has
// already parsed the sub-body for us, so the SF error shape arrives as an array
// of { message, errorCode } or a lone object.
function sftkBatchItemError(status, result, url) {
  const n = Number(status);
  const st = Number.isFinite(n) ? n : 0;
  let msg = '';
  if (Array.isArray(result)) {
    const first = result[0];
    if (first && typeof first === 'object') msg = first.message || first.errorCode || '';
    else if (typeof first === 'string') msg = first;
  } else if (result && typeof result === 'object') {
    msg = result.message || result.errorCode || '';
  } else if (typeof result === 'string') {
    msg = result;
  }
  if (msg) return `HTTP ${st}: ${String(msg).slice(0, 300)}`;
  if (!st) return `composite/batch returned no status for ${url || 'this subrequest'}`;
  return `HTTP ${st} — ${url || 'subrequest'}`;
}

// PURE. Every subrequest in a chunk marked failed with the SAME reason, used
// when the batch CALL failed rather than an individual item: non-2xx on the
// batch endpoint, an unreadable response, or a results array that cannot be
// matched to the requests. batchError:true is how a caller tells "this one item
// failed" from "the whole call failed" — the distinction matters because the
// second is retryable as a unit and the first is not.
function sftkBatchFailAll(sent, offset, message) {
  const reqs = Array.isArray(sent) ? sent : [];
  const n = Number(offset);
  const base = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  const msg = String(message || 'composite/batch call failed');
  return reqs.map((req, i) => ({
    index: base + i,
    method: String((req && req.method) || 'GET'),
    url: String((req && req.url) || ''),
    ok: false,
    status: 0,
    body: undefined,
    error: msg,
    batchError: true
  }));
}

// PURE. The lowercased authority ("host[:port]") of an absolute http(s) url,
// or '' for anything relative or unparseable. A regex rather than new URL():
// this runs once per subrequest on caller-supplied strings and must classify
// junk as "not absolute", never throw on it.
function sftkBatchUrlHost(url) {
  const m = /^https?:\/\/([^/?#]+)/i.exec(String(url == null ? '' : url).trim());
  return m ? m[1].toLowerCase() : '';
}

// PURE. The Salesforce record id a subrequest url addresses, or '' when the
// url does not address a single record. Only the canonical record-GET shape
// counts — a 15- or 18-char alphanumeric segment directly after
// /sobjects/<Type>/ — so query urls, describes, and layout paths yield ''
// (no identity claim) rather than a lookalike.
function sftkBatchRecordId(url) {
  const m = /(?:^|\/)sobjects\/[^/?#]+\/([a-zA-Z0-9]{18}|[a-zA-Z0-9]{15})(?=[/?#]|$)/i.exec(String(url == null ? '' : url));
  return m ? m[1] : '';
}

// PURE. The reassembly. Turns one { hasErrors, results:[{statusCode, result}] }
// response into per-item results aligned 1:1 with the subrequests that were
// sent, offset into the caller's original array.
//
// ALIGNMENT IS POSITIONAL, AND VERIFIED WHEREVER THE PAYLOAD CARRIES IDENTITY
// EVIDENCE. composite/batch guarantees results[i] answers batchRequests[i] and
// carries NO echo of the url naming which subrequest a result belongs to. So if
// the server ever returns a different NUMBER of results than we sent, there is
// no way to work out which slot went missing: a dropped subrequest 3 shifts
// every later answer one place left and the response still looks perfectly
// well-formed. Attaching flow B's metadata to flow A is the worst failure this
// primitive could have, so a length mismatch fails the WHOLE CHUNK loudly
// instead of aligning the ones that "probably" line up. Other chunks are
// untouched — this is a per-call verdict, not a per-run one.
//
// A SAME-length response can still be reordered or duplicated, and one class of
// subrequest lets us PROVE that: a record GET names its id in the url, and the
// record it returns names its own Id in the body. When both sides carry an id
// they must agree on the first 15 chars (the case-safe prefix shared by the
// 15- and 18-char forms of one id); a disagreement is misalignment proven, and
// the whole chunk fails exactly like a length mismatch. Results with no Id to
// check — query subrequests, 204s, error slots — stay exempt: absence of
// evidence is not mismatch.
//
// `hasErrors` is advisory only and deliberately ignored for per-item verdicts:
// the per-subrequest statusCode is the authority, and trusting a summary flag
// over the actual statuses is how a mixed batch gets reported as all-failed.
function sftkBatchNormalize(sent, parsed, offset) {
  const reqs = Array.isArray(sent) ? sent : [];
  const n = Number(offset);
  const base = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  const p = (parsed && typeof parsed === 'object') ? parsed : null;
  const results = (p && Array.isArray(p.results)) ? p.results : null;

  if (!results) {
    return sftkBatchFailAll(reqs, base, 'composite/batch response had no results array — nothing in this batch can be matched to a request');
  }
  if (results.length !== reqs.length) {
    return sftkBatchFailAll(reqs, base, `composite/batch returned ${results.length} result(s) for ${reqs.length} subrequest(s) — results cannot be matched to requests, so none of this batch is trusted`);
  }

  const items = reqs.map((req, i) => {
    const r = (results[i] && typeof results[i] === 'object') ? results[i] : {};
    const sn = Number(r.statusCode);
    const status = Number.isFinite(sn) ? sn : 0;
    const ok = status >= 200 && status < 300;
    const url = String((req && req.url) || '');
    const item = {
      index: base + i,
      method: String((req && req.method) || 'GET'),
      url,
      ok,
      status,
      body: Object.prototype.hasOwnProperty.call(r, 'result') ? r.result : undefined,
      error: undefined,
      batchError: false
    };
    if (!ok) item.error = sftkBatchItemError(status, item.body, url);
    return item;
  });

  // Identity check: a same-length response can still be reordered or
  // duplicated. Where a subrequest url addresses a record AND its 2xx result
  // body carries an Id, the two must agree on the case-safe 15-char prefix —
  // one proven disagreement means the positional alignment is broken for the
  // whole chunk, and none of it is trusted.
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.ok) continue;                                  // error slots: exempt
    const want = sftkBatchRecordId(it.url);
    if (!want) continue;                                   // no id in the url: exempt
    const b = it.body;
    const got = (b && typeof b === 'object' && !Array.isArray(b) && typeof b.Id === 'string') ? b.Id : '';
    if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(got)) continue;  // no Id evidence (204s, queries): exempt
    if (got.slice(0, 15) !== want.slice(0, 15)) {
      return sftkBatchFailAll(reqs, base, `composite/batch results are misaligned: the result answering ${it.url} carries Id ${got}, a different record — results cannot be matched to requests, so none of this batch is trusted`);
    }
  }
  return items;
}

// ---------------------------------------------------------------
// sfCompositeBatch — N reads, ceil(N/25) round-trips.
//
//   subrequests : [{ method?: 'GET', url: string }]  — url relative, see
//                 sftkBatchSubUrl for the accepted forms
//   opts        : { chunkSize?   <= 25, default 25
//                   concurrency? batches IN FLIGHT, default 1 (sequential)
//                   onProgress?  (settledItems, totalItems) => void
//                   shouldStop?  () => boolean, polled before each batch }
//
// Returns an array with EXACTLY subrequests.length entries, in INPUT ORDER:
//   { index, method, url, ok, status, body, error, batchError }
// ok is true only for a 2xx subrequest; body is the parsed `result` payload;
// error is a string whenever ok is false; batchError distinguishes "the whole
// call failed" from "this item failed".
//
// Every slot is filled UNLESS shouldStop cut the run short, in which case the
// batches that were never dispatched stay `undefined` — an unread item reads as
// absent, never as a failed or empty one. Callers that pass no shouldStop are
// guaranteed a fully-populated array.
//
// One failing subrequest never fails the batch — that is the whole point of the
// per-item shape. What DOES propagate is a throw from sfFetchWithProxy, above
// all SESSION_EXPIRED: handleMessage retries the entire message with a
// refreshed sid, exactly as it does for every other read, and swallowing it
// here would turn a recoverable cookie rotation into 25 permanently-dead items.
// Under concurrency > 1 the first throw also ABORTS the run: sibling runners
// stop pulling new chunks and go quiet (no further onProgress) — the caller has
// abandoned this run, so feeding it progress from a rejected promise would be
// a lie. In-flight requests are left to settle (a fetch cannot be recalled)
// but dispatch no further work. At concurrency 1 there are no siblings and the
// throw behaves exactly as it always has.
//
// CROSS-ORG SUBREQUESTS ARE REFUSED, NOT RE-POINTED. sftkBatchSubUrl strips
// the origin off an absolute subrequest url, which for a same-org url is mere
// normalisation — but in a multi-org toolkit an absolute url whose host is NOT
// the batch org's host would silently become a read against the wrong org.
// Those items get a per-item failure ({ok:false, batchError:false}, error
// naming both hosts) WITHOUT being dispatched; the remaining items still chunk
// and align into their own slots around the refused ones. Same-host absolute
// urls stay allowed.
//
// chunkSize exists because 25 is the limit on COUNT, not on SIZE. Flow
// Metadata bodies are large; a consumer pulling full flow metadata should pass
// a smaller chunkSize (10 is a reasonable start) rather than discover the
// response ceiling as a 500. Reads of small records (describes, page
// assignments) can use the full 25.
//
// concurrency defaults to 1 so the plain primitive behaves like every other
// read helper in this file: one request at a time, in order. Callers that want
// several batches in flight ask for it explicitly.
async function sfCompositeBatch(orgUrl, sid, subrequests, opts) {
  if (!Array.isArray(subrequests)) {
    throw new Error('sfCompositeBatch: subrequests must be an array of { method, url }');
  }
  if (!subrequests.length) return [];          // zero items → zero round-trips
  const o = opts || {};
  const onProgress = typeof o.onProgress === 'function' ? o.onProgress : null;
  const shouldStop = typeof o.shouldStop === 'function' ? o.shouldStop : null;
  // TOOLING SUBREQUESTS GO TO THE TOOLING BATCH ENDPOINT. The general
  // /composite/batch accepts a "v62.0/tooling/sobjects/Flow/<id>" subrequest
  // and answers 200 — but WITHOUT the record's Metadata field. Every flow
  // version therefore read as "no subflows" and the dependency map was blind
  // (reproduced with the CLI on a real org, 2026-09-14). A batch is either
  // all-Tooling or all-REST; a mix is refused rather than sent to the wrong
  // endpoint for half of its items.
  const isToolingSub = r => /^v\d+(?:\.\d+)?\/tooling\//i.test(sftkBatchSubUrl(r && r.url, API_VERSION));
  const toolingCount = subrequests.filter(isToolingSub).length;
  if (toolingCount && toolingCount !== subrequests.length) {
    throw new Error('sfCompositeBatch: Tooling and REST subrequests cannot share one batch — send them separately');
  }
  const useTooling = toolingCount > 0;
  const url = `${orgUrl}/services/data/${API_VERSION}/${useTooling ? 'tooling/' : ''}composite/batch`;

  // Cross-org guard: refuse (do not dispatch) any absolute subrequest url whose
  // host provably differs from the batch org's host. dispatchIdx maps a
  // position in the dispatched list back to the caller's array, fixed here
  // before any request goes out, so refused slots never shift their neighbours.
  const orgHost = sftkBatchUrlHost(orgUrl);
  const out = new Array(subrequests.length);
  const dispatchIdx = [];
  const dispatchSubs = [];
  for (let i = 0; i < subrequests.length; i++) {
    const r = subrequests[i];
    const rawUrl = String((r && r.url) || '');
    const subHost = sftkBatchUrlHost(rawUrl);
    if (subHost && orgHost && subHost !== orgHost) {
      out[i] = {
        index: i,
        method: String((r && r.method) || 'GET'),
        url: rawUrl,
        ok: false,
        status: 0,
        body: undefined,
        error: `cross-org subrequest refused: url addresses host ${subHost} but this batch targets ${orgHost} — not dispatched`,
        batchError: false
      };
    } else {
      dispatchIdx.push(i);
      dispatchSubs.push(r);
    }
  }
  const refused = subrequests.length - dispatchSubs.length;
  const chunks = sftkBatchChunks(dispatchSubs, o.chunkSize);

  // Chunk k always lands at dispatchIdx[starts[k] ..] in the output, computed
  // BEFORE any request goes out. With concurrency > 1 batches settle out of
  // order; their destination does not move, so completion order can never
  // reorder results.
  const starts = [];
  let acc = 0;
  for (const c of chunks) { starts.push(acc); acc += c.length; }

  const limit = Math.max(1, Math.min(Math.floor(Number(o.concurrency)) || 1, chunks.length));
  let next = 0;
  let settled = refused;   // refused slots already hold their verdict
  let aborted = false;     // set on the first runner throw; siblings observe it
  if (refused && onProgress) onProgress(settled, subrequests.length);

  async function runner() {
    for (;;) {
      if (aborted) return;
      if (shouldStop && shouldStop()) return;
      const k = next++;
      if (k >= chunks.length) return;
      const offset = starts[k];
      const payload = sftkBatchBody(chunks[k], API_VERSION);
      const sent = payload.batchRequests;
      let res;
      try {
        res = await sfFetchWithProxy(orgUrl, sid, url, {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      } catch (e) {
        aborted = true;    // stop siblings BEFORE the rethrow rejects the run
        throw e;
      }
      let items;
      if (!res.ok) {
        items = sftkBatchFailAll(sent, offset, sfErrorMsg(res.status, res.body, url));
      } else {
        let parsed;
        let parseOk = false;
        let parseErr = '';
        try { parsed = JSON.parse(res.body); parseOk = true; }
        catch (e) { parseErr = e.message || String(e); }
        items = parseOk
          ? sftkBatchNormalize(sent, parsed, offset)
          : sftkBatchFailAll(sent, offset, `composite/batch returned an unreadable response — ${parseErr}`);
      }
      for (let i = 0; i < items.length; i++) {
        const at = dispatchIdx[offset + i];
        out[at] = { ...items[i], index: at };
      }
      settled += items.length;
      if (onProgress && !aborted) onProgress(settled, subrequests.length);
    }
  }

  const runners = [];
  for (let r = 0; r < limit; r++) runners.push(runner());
  await Promise.all(runners);
  return out;
}

// ── Metadata Deploy (REST-based, v38+) ─────────────────────────
// The REST deployRequest endpoint requires multipart/form-data —
// NOT a JSON body with a "zipFile" field (that is the SOAP API format).
// ---------------------------------------------------------------
// SOAP Metadata API READS — listMetadata / readMetadata. There is no REST
// retrieve, so a component without a Tooling read (a custom report type)
// is read here, with the session id in the SOAP header — the same sid
// that authorizes REST, exactly as sfEmptyRecycleBin does. The envelope is
// inline because the service worker cannot importScripts sftk-mdapi.js
// (CSP); the popup parses the answer with that file's pure functions.
// Reads, not writes: sfFetch directly, no read-only-org gate.
// Answers { text } or { error: Salesforce's own faultstring }.
// ---------------------------------------------------------------
function sfMdEscape(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
// what Salesforce wrote in an answer, read as text ("Can&apos;t retrieve …" was shown as it stands in the XML; live 2026-12-19)
function sfMdText(s) {
  return String(s == null ? '' : s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');
}
async function sfMetadataSoap(orgUrl, sid, bodyXml) {
  const ver = API_VERSION.replace(/^v/, '');
  const url = `${orgUrl}/services/Soap/m/${ver}`;
  const envelope = '<?xml version="1.0" encoding="utf-8"?>'
    + '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:met="http://soap.sforce.com/2006/04/metadata">'
    + `<soapenv:Header><met:SessionHeader><met:sessionId>${sfMdEscape(sid)}</met:sessionId></met:SessionHeader></soapenv:Header>`
    + `<soapenv:Body>${bodyXml}</soapenv:Body></soapenv:Envelope>`;
  let text = '', ok = false;
  try {
    const res = await sfFetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'text/xml; charset=UTF-8', 'SOAPAction': '""' },
      body:    envelope
    });
    ok = res.ok;
    text = await res.text();
  } catch (e) {
    return { error: `Metadata API request failed: ${e?.message || e}` };
  }
  const fault = text.match(/<(?:[A-Za-z0-9_.-]+:)?faultstring>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?faultstring>/);
  if (fault) return { error: fault[1].trim() };
  if (!ok) return { error: 'the Metadata API answered an HTTP error without a fault' };
  return { text };
}
async function sfMetadataList(orgUrl, sid, mdType, folder) {
  const ver = API_VERSION.replace(/^v/, '');
  // folder: Report / Dashboard / EmailTemplate / Document are listed folder by folder (the whole-org sweep, 2026-11-08)
  return sfMetadataSoap(orgUrl, sid,
    `<met:listMetadata><met:queries><met:type>${sfMdEscape(mdType)}</met:type>${folder ? `<met:folder>${sfMdEscape(folder)}</met:folder>` : ''}</met:queries><met:asOfVersion>${ver}</met:asOfVersion></met:listMetadata>`);
}
// ── The whole-org text sweep (Field Cleaner, 2026-11-08) ─────────────────
// describeMetadata lists every type the org has; retrieve() packs the named
// components into one zip, asynchronously; checkRetrieveStatus hands the zip
// back as base64 inside the SOAP answer. Reads only: nothing here writes.
async function sfMetadataDescribe(orgUrl, sid) {
  const ver = API_VERSION.replace(/^v/, '');
  return sfMetadataSoap(orgUrl, sid, `<met:describeMetadata><met:asOfVersion>${ver}</met:asOfVersion></met:describeMetadata>`);
}
// types: [{ name, members: ['*' | fullName, …] }] → { id } or { error }
async function sfMetadataRetrieveStart(orgUrl, sid, types) {
  const ver = API_VERSION.replace(/^v/, '');
  const list = (Array.isArray(types) ? types : []).filter(t => t && t.name && Array.isArray(t.members) && t.members.length);
  if (!list.length) return { error: 'nothing to retrieve' };
  const typesXml = list.map(t => `<met:types>${t.members.map(m => `<met:members>${sfMdEscape(m)}</met:members>`).join('')}<met:name>${sfMdEscape(t.name)}</met:name></met:types>`).join('');
  const r = await sfMetadataSoap(orgUrl, sid,
    `<met:retrieve><met:retrieveRequest><met:apiVersion>${ver}</met:apiVersion><met:singlePackage>true</met:singlePackage><met:unpackaged>${typesXml}<met:version>${ver}</met:version></met:unpackaged></met:retrieveRequest></met:retrieve>`);
  if (r.error) return r;
  const id = r.text.match(/<(?:[A-Za-z0-9_.-]+:)?id>([^<]+)<\/(?:[A-Za-z0-9_.-]+:)?id>/);
  if (!id) return { error: 'the Metadata API started no retrieve (no id in its answer)' };
  return { id: id[1] };
}
// → { done, status, zipBase64|null, fileCount, messages: [{file, problem}] } or { error }
async function sfMetadataRetrieveStatus(orgUrl, sid, id) {
  const r = await sfMetadataSoap(orgUrl, sid,
    `<met:checkRetrieveStatus><met:asyncProcessId>${sfMdEscape(id)}</met:asyncProcessId><met:includeZip>true</met:includeZip></met:checkRetrieveStatus>`);
  if (r.error) return r;
  const t = r.text;
  const tag = n => { const m = t.match(new RegExp(`<(?:[A-Za-z0-9_.-]+:)?${n}>([^<]*)</(?:[A-Za-z0-9_.-]+:)?${n}>`)); return m ? m[1] : null; };
  const done = tag('done') === 'true';
  const status = tag('status') || (done ? 'Succeeded' : 'InProgress');
  const zipBase64 = done ? (tag('zipFile') || null) : null;
  const fileCount = (t.match(/<(?:[A-Za-z0-9_.-]+:)?fileProperties>/g) || []).length;
  const messages = [];
  for (const m of t.matchAll(/<(?:[A-Za-z0-9_.-]+:)?messages>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?messages>/g)) {
    const f = m[1].match(/<(?:[A-Za-z0-9_.-]+:)?fileName>([^<]*)</); const p = m[1].match(/<(?:[A-Za-z0-9_.-]+:)?problem>([^<]*)</);
    messages.push({ file: sfMdText(f ? f[1] : ''), problem: sfMdText(p ? p[1] : '') });
  }
  const errorMessage = sfMdText(tag('errorMessage'));
  return { done, status, zipBase64, fileCount, messages, ...(errorMessage ? { errorMessage } : {}) };
}
async function sfMetadataRead(orgUrl, sid, mdType, fullNames) {
  const names = (Array.isArray(fullNames) ? fullNames : []).filter(Boolean).slice(0, 10);   // Salesforce's ceiling per call
  return sfMetadataSoap(orgUrl, sid,
    `<met:readMetadata><met:type>${sfMdEscape(mdType)}</met:type>${names.map(n => `<met:fullNames>${sfMdEscape(n)}</met:fullNames>`).join('')}</met:readMetadata>`);
}

// checkOnly (2026-11-10): Salesforce validates the zip and writes NOTHING. The answer is then returned, never thrown:
//   { success, checkOnly: true, failures: [{ problem, type, name }] }
// It is how Field Cleaner asks Salesforce itself what still blocks a field's delete. Not a write, so an org marked
// read-only may be asked too.

// Why a finished deploy failed, in Salesforce's own words. A deploy that ran Apex tests fails with EMPTY
// componentFailures: the reasons are in details.runTestResult — failures (a test that failed) and
// codeCoverageWarnings (under 75%) — so those are named too, each with its class and method.
function sftkDeployFailureText(deployResult) {
  const dr = deployResult || {};
  const d = dr.details || {};
  const rt = d.runTestResult || {};
  const comps = [].concat(d.componentFailures || []).map(f => f && f.problem);
  const tests = [].concat(rt.failures || []).filter(Boolean).map(f => `Apex test ${f.name || '(unnamed)'}${f.methodName ? '.' + f.methodName : ''} failed: ${f.message || 'no reason given'}`);
  const cov = [].concat(rt.codeCoverageWarnings || []).filter(Boolean).map(w => `code coverage${w.name ? ' — ' + w.name : ''}: ${w.message || 'below what Salesforce requires'}`);
  const parts = [...comps, ...tests, ...cov].map(x => String(x || '').trim()).filter(Boolean);
  const more = parts.length > 8 ? `; and ${parts.length - 8} more — see Setup → Deployment Status` : '';
  return parts.slice(0, 8).join('; ') + more || String(dr.errorMessage || '') || 'Deployment failed';
}

// How long a submitted deploy is followed: one poll every 2.5 s. A deploy that runs the org's Apex tests takes
// minutes, not seconds, so it gets 4 minutes instead of 100 seconds — as long as one message to this service
// worker can safely stay open (Chrome ends a request that runs past 5 minutes).
function sftkDeployPollPlan(testLevel) {
  const tests = testLevel === 'RunLocalTests' || testLevel === 'RunAllTestsInOrg';
  return tests ? { polls: 96, waited: '4 minutes' } : { polls: 40, waited: '100 seconds' };
}

// A deploy Salesforce ACCEPTED whose end was not seen is not a refusal: the error says so in a field the caller
// can test (the message handler passes submitted + jobId on), so History never records "nothing to undo" for it.
function sftkDeploySubmittedError(text, jobId) {
  const e = new Error(text);
  e.sftkSubmitted = true;
  e.jobId = jobId || null;
  return e;
}

// A status read that got no answer is told to the open pages as it happens (2026-12-11; the owner's run of
// 2026-12-02 sat two minutes on one row with no word on why): the page then says that the org is not answering and
// what to do, instead of a wait that only grows. misses = how many in a row (0 = it answers again). A page that is
// not open, or does not listen, is no error.
function sftkDeployTellMiss(orgUrl, jobId, misses) {
  try {
    const p = chrome.runtime.sendMessage({ type: 'SF_DEPLOY_STATUS_MISS', orgUrl, jobId: jobId || null, misses: Number(misses) || 0, waitSec: 8 });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (_) { /* no page is listening */ }
}

async function sfMetadataDeploy(orgUrl, sid, zipBase64, testLevel, checkOnly) {
  // Decode base64 → raw bytes
  const binaryStr = atob(zipBase64);
  const zipBytes  = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) zipBytes[i] = binaryStr.charCodeAt(i);

  const boundary = '----SFToolkitBoundary' + Math.random().toString(36).slice(2);
  const enc      = new TextEncoder();

  const optionsJson = JSON.stringify({
    deployOptions: {
      allowMissingFiles: false,
      checkOnly:         checkOnly === true,
      ignoreWarnings:    true,
      rollbackOnError:   true,
      singlePackage:     true,
      testLevel:         (testLevel === 'RunLocalTests' || testLevel === 'RunAllTestsInOrg') ? testLevel : 'NoTestRun'   // a destructive Apex delete in production needs the org's tests run (2026-11-07)
    }
  });

  // Build multipart/form-data body manually
  const p1Hdr  = enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="json"\r\nContent-Type: application/json\r\n\r\n`);
  const p1Body = enc.encode(optionsJson);
  const p2Hdr  = enc.encode(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="deploy.zip"\r\nContent-Type: application/zip\r\n\r\n`);
  const close  = enc.encode(`\r\n--${boundary}--\r\n`);

  const multipart = new Uint8Array(p1Hdr.length + p1Body.length + p2Hdr.length + zipBytes.length + close.length);
  let pos = 0;
  for (const chunk of [p1Hdr, p1Body, p2Hdr, zipBytes, close]) { multipart.set(chunk, pos); pos += chunk.length; }

  // 1. Kick off the deployment (direct sfFetch — gate reads here explicitly)
  if (checkOnly !== true) await assertOrgWritable(orgUrl);
  const deployUrl = `${orgUrl}/services/data/${API_VERSION}/metadata/deployRequest`;
  // The SUBMIT can be applied without an answer, like the status polls below (release review 2026-12-19): a timeout,
  // or a second send after a 5xx, was told to the page as a refusal, and History said "nothing to undo".
  const writes = checkOnly !== true;
  let deployRes;
  try {
    deployRes = await sfFetch(deployUrl, {
      method:  'POST',
      headers: { 'Authorization': `Bearer ${sid}`, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body:    multipart
    });
  } catch (e) {
    if (writes && /timed out/i.test(String((e && e.message) || e))) throw sftkDeploySubmittedError('The deploy was sent, but Salesforce did not answer in time. It MAY STILL FINISH: look at Setup → Deployment Status, and re-read the org before trying again.', null);
    throw e;
  }
  const resent = writes && deployRes.sftkResent === true;
  if (resent && !deployRes.ok) throw sftkDeploySubmittedError(`The deploy was sent twice: the first send got a server error with no clear answer, the second was refused (${deployRes.status === 401 ? 'the session has expired' : await sfErrorText(deployRes, deployUrl)}). The first MAY STILL FINISH: look at Setup → Deployment Status, and re-read the org before trying again.`, null);
  if (deployRes.status === 401) throw new Error('SESSION_EXPIRED');
  if (!deployRes.ok) throw new Error(await sfErrorText(deployRes, deployUrl));

  const { id: jobId } = await deployRes.json();

  // 2. Poll until done (about 100 s; 4 minutes when the deploy runs Apex tests — sftkDeployPollPlan)
  // Callers print this error as "the deployment failed — nothing changed". When the job was SUBMITTED and only its
  // status could not be followed, that is false: the org may still apply it. The message says so and names the job.
  let pollMisses = 0;
  const stillRunning = why => checkOnly === true
    ? `The check could not be followed to its end (${why}) — nothing is changed by a check; ask again.`
    : `Deployment ${jobId} was submitted but its result could not be read (${why}). It MAY STILL FINISH in Salesforce: look at Setup → Deployment Status, and re-read the org before trying again.`;
  // a check writes nothing, so its unread end stays a plain error; a real deploy's is marked submitted
  const unread = text => checkOnly === true ? new Error(text) : sftkDeploySubmittedError(text, jobId);
  const plan = sftkDeployPollPlan(testLevel);
  for (let i = 0; i < plan.polls; i++) {
    await new Promise(r => setTimeout(r, 2500));
    const statusUrl = `${orgUrl}/services/data/${API_VERSION}/metadata/deployRequest/${jobId}?includeDetails=true`;
    // The poll goes through the proxy chokepoint (fresh cookie, then the
    // live tab) — NOT a raw-sid fetch. A 401 here used to surface as
    // SESSION_EXPIRED, which handleMessage answers by re-running the whole
    // message: the zip would be deployed a SECOND time while the first job
    // was still running (audit 2026-09-12). A session loss mid-poll is
    // therefore reported as its own, non-retryable error naming the job.
    let statusRes;
    try {
      statusRes = await sfFetchWithProxy(orgUrl, sid, statusUrl, { method: 'GET', sftkTimeoutMs: 8000 });   // a status read that does not answer in 8 s is asked again, not waited on for 30
    } catch (e) {
      if (e && e.message === 'SESSION_EXPIRED') {
        throw unread(`Session expired while waiting for deployment ${jobId} — it was submitted and may still finish in Salesforce. Check Setup → Deployment Status before deploying again.`);
      }
      // a poll that could not be made is not a deployment that failed (QA 2026-11-11): the job is submitted
      if (checkOnly !== true && typeof sftkDeployTellMiss === 'function') sftkDeployTellMiss(orgUrl, jobId, pollMisses + 1);   // a check sends no change: the page's note says "the change was sent"
      if (++pollMisses <= 5) continue;
      throw unread(stillRunning(String((e && e.message) || e)));
    }
    if (!statusRes.ok) {
      if (++pollMisses <= 3) continue;
      throw unread(stillRunning(sfErrorMsg(statusRes.status, statusRes.body, statusUrl)));
    }
    if (pollMisses && checkOnly !== true && typeof sftkDeployTellMiss === 'function') sftkDeployTellMiss(orgUrl, jobId, 0);   // it answers again
    pollMisses = 0;

    let payload;
    try { payload = JSON.parse(statusRes.body); }
    catch (_) { throw unread(`Deployment ${jobId}: the status reply could not be read — check Setup → Deployment Status before deploying again.`); }
    const deployResult = payload.deployResult || payload;

    if (deployResult.done) {
      if (checkOnly === true) {
        const fl = [].concat(deployResult.details?.componentFailures || []);
        return { success: !!deployResult.success, checkOnly: true,
          failures: fl.map(f => ({ problem: String(f.problem || ''), type: String(f.componentType || ''), name: String(f.fullName || '') })).filter(f => f.problem),
          ...(deployResult.errorMessage ? { errorMessage: String(deployResult.errorMessage) } : {}) };
      }
      if (deployResult.success) return { success: true };
      throw new Error(sftkDeployFailureText(deployResult));
    }
  }
  throw unread(stillRunning(`Salesforce had not finished it after ${plan.waited}`));
}

// ---------------------------------------------------------------
// Relationship Query — executes one SOQL SELECT with up to 5 child
// subqueries (1-level deep, Salesforce limit) and returns structured counts.
//
// childRels: [{ relationshipName, where? }]  e.g. [{relationshipName:'Contacts'}]
// limit:     max parent records to fetch (default 200, cap 2000)
//
// Returns:
//   { parentCount, childCounts: { [relationshipName]: number }, error? }
//
// The query counts only — it SELECTs COUNT() per relationship so we never
// pull large payloads. For actual data transfer use SF_EXECUTE_PROFILE_TRANSFER.
async function sfRelationshipQuery(orgUrl, sid, rootObject, rootWhere, childRels, limit) {
  if (!rootObject) return { error: 'rootObject required' };
  const rels = (childRels || []).slice(0, 5); // Salesforce allows max 5 relationship subqueries per query
  const maxRows = Math.min(limit || 200, 2000);

  // Build COUNT() query for root
  const rootWhereFrag = rootWhere ? ` WHERE ${rootWhere}` : '';
  const countQuery = `SELECT COUNT() FROM ${rootObject}${rootWhereFrag}`;
  const countRes = await sfQuery(orgUrl, sid, countQuery, false);
  if (countRes.error) return { error: countRes.error };
  const parentCount = countRes.totalSize ?? 0;

  if (!rels.length) return { parentCount, childCounts: {} };

  // Build a single relationship query to count children per parent
  // Salesforce doesn't support COUNT() in subqueries directly, so we
  // SELECT Id + subquery Id fields, then tally in JS.
  const subSelects = rels.map(r => {
    const w = r.where ? ` WHERE ${r.where}` : '';
    return `(SELECT Id FROM ${r.relationshipName}${w} LIMIT 1000)`;
  }).join(', ');

  const relQuery =
    `SELECT Id, ${subSelects} FROM ${rootObject}${rootWhereFrag} LIMIT ${maxRows}`;

  const relRes = await sfQueryAll(orgUrl, sid, relQuery, false);
  if (relRes.error) {
    // Relationship query failed (some orgs/objects don't support subqueries here)
    // Fall back: return just the root count with null child counts
    const nullCounts = Object.fromEntries(rels.map(r => [r.relationshipName, null]));
    return { parentCount, childCounts: nullCounts, fallback: true };
  }

  const records = relRes.records || [];
  const childCounts = {};
  for (const rel of rels) {
    const rn = rel.relationshipName;
    // Each record's subquery result is at record[rn] — a records array or null
    let total = 0;
    for (const rec of records) {
      const sub = rec[rn];
      total += sub?.records?.length ?? 0;
    }
    // If we hit the LIMIT 1000 on any parent, mark as approximate
    // …and when only the first parents were read, or Salesforce cut a parent's list: the number is a minimum (hunt 2026-12-19)
    const hitLimit = parentCount > records.length || records.some(rec => (rec[rn]?.records?.length ?? 0) >= 1000 || rec[rn]?.done === false);
    childCounts[rn] = hitLimit ? `${total}+` : total;
  }

  return { parentCount, childCounts };
}


// ---------------------------------------------------------------
// SObject Collections API — bulk UPSERT up to 200 records, matched on an
// external-Id field. PATCH /composite/sobjects/{SObject}/{extIdField}.
// Salesforce updates existing matches and inserts the rest. Each record must
// carry the external-Id field value. Returns UpsertResult[] { id, success,
// created, errors[] }.
async function sfCollectionsUpsert(orgUrl, sid, objectType, extIdField, records) {
  const url = `${orgUrl}/services/data/${API_VERSION}/composite/sobjects/${objectType}/${extIdField}`;
  const bodyStr = JSON.stringify({ allOrNone: false, records });
  const { ok, status, body, resent } = await sfFetchWithProxy(orgUrl, sid, url, {
    method: 'PATCH',
    headers: _runDupHeaders(objectType),
    body: bodyStr
  });
  if (!ok) throw sftkResentError(new Error(sfErrorMsg(status, body, url)), resent);   // see sfCollectionsCreate
  return JSON.parse(body);  // array of UpsertResult objects
}

// ---------------------------------------------------------------
// SObject Collections API — bulk create up to 200 records of the same type.
// Each record must have an "attributes: { type }" already set by the caller.
// Returns an array of { id, success, errors[] } in the same order as input.
// ═══════════════════════════════════════════════════════════════════════
// BULK API 2.0 — Phase B (large-volume writes)
// ═══════════════════════════════════════════════════════════════════════
// Lives in the worker only: everything here is I/O plus the CSV codec the
// ingest endpoints speak. The pure helpers are top-level column-0 so
// test/extract.mjs can unit-test them straight out of this file (no
// importScripts — that is a Trusted Types sink in MV3 workers).

// One CSV field. Salesforce reads RFC4180: quote when the value contains a
// comma, quote or newline, and double any embedded quotes. null/undefined →
// #N/A, the Bulk API's "set this field to null" token (a bare empty string
// means "leave unchanged" on update).
function sftkCsvField(v) {
  if (v === null || v === undefined) return '#N/A';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Records → CSV document. `columns` fixes the header order; omit it and the
// union of every record's keys is used (first-seen order, stable).
function sftkRecordsToCsv(records, columns) {
  const rows = Array.isArray(records) ? records : [];
  let cols = columns;
  if (!cols) {
    cols = [];
    const seen = new Set();
    for (const r of rows) {
      for (const k of Object.keys(r || {})) {
        if (!seen.has(k)) { seen.add(k); cols.push(k); }
      }
    }
  }
  const head = cols.map(sftkCsvField).join(',');
  // A key the record simply doesn't have → EMPTY (leave alone), never #N/A.
  // #N/A is the Bulk "set this to null" token: emitting it for an absent key
  // would blank real target values on an upsert.
  const body = rows.map(r => cols.map(c =>
    (r && Object.prototype.hasOwnProperty.call(r, c)) ? sftkCsvField(r[c]) : ''
  ).join(',')).join('\n');
  return rows.length ? `${head}\n${body}\n` : `${head}\n`;
}

// CSV → array of row objects. Handles quoted fields containing commas,
// newlines and doubled quotes — Salesforce's result CSVs contain all three
// (error messages love commas). Returns [] for an empty/header-only doc.
function sftkParseCsv(text) {
  const src = String(text || '');
  if (!src.trim()) return [];
  const rows = [];
  // A field is CUT out of the text in whole pieces, never grown a character at a time. Grown that way (it was, until
  // 2026-11-30) every character costs a string node of its own: the simulated run of test/volume-sim-1130 held
  // 1.6 GB for the result files of 50,000 records of 1 KB — about 32 times the data. Same answers, piece by piece.
  let row = [], parts = null, from = 0, inQuotes = false;   // from = where the piece being read starts
  const take = to => { if (to > from) { const p = src.slice(from, to); parts = parts === null ? p : parts + p; } };
  const end = () => { const v = parts === null ? '' : parts; parts = null; return v; };
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    if (inQuotes) {
      if (c === 34) {                                          // "
        take(i);
        if (src.charCodeAt(i + 1) === 34) { from = i + 1; i++; }   // "" = one quote: the second one opens the next piece
        else { inQuotes = false; from = i + 1; }
      }
      continue;
    }
    if (c === 34) { take(i); inQuotes = true; from = i + 1; continue; }
    if (c === 44) { take(i); row.push(end()); from = i + 1; continue; }   // ,
    if (c === 13) { take(i); from = i + 1; continue; }                    // \r
    if (c === 10) { take(i); row.push(end()); rows.push(row); row = []; from = i + 1; continue; }   // \n
  }
  take(src.length);
  const field = end();
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const header = rows.shift();
  return rows
    .filter(r => r.length && !(r.length === 1 && r[0] === ''))
    .map(r => { const o = {}; header.forEach((h, i) => { o[h] = r[i] ?? ''; }); return o; });
}

// Align Bulk result rows back to the records we uploaded. Salesforce returns
// TWO CSVs (successfulResults / failedResults) — each preserves upload order
// within itself, but neither carries the original row index, so a naive
// concat scrambles which result belongs to which record. Both result CSVs DO
// echo the original columns, so correlate on the full column tuple and hand
// duplicates out in order. Any row we can't place (shouldn't happen) is
// reported as a failure rather than silently dropped. Pure — unit-testable.
// missingMsg/missingCode override the "no result row" text: a CANCELLED job
// leaves most rows unprocessed, and those must not read as rejections.
// Salesforce echoes the uploaded columns in its own formatting: "200000" comes
// back "200000.0", datetimes re-rendered — a byte-for-byte tuple never matched
// and every Bulk row read "no result row" (huge-tree run 2026-09-22: 5,000
// real DUPLICATES_DETECTED errors lost). Compare values, not spellings.
function sftkBulkKeyNorm(v) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  if (s === '') return '';
  // 2026-12-01, live run of 100,000 with a blended Number: Salesforce echoes a number of 10,000,000 and more in
  // exponent form ("5532472888" comes back "5.532472888E9"), so 99,906 written records read "no result row"
  if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) { const n = Number(s); if (Number.isFinite(n)) return String(n); }
  if (/^(true|false)$/i.test(s)) return s.toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) { const t = Date.parse(s); if (Number.isFinite(t)) return 'd' + t; }
  return s;
}
// A write whose per-record answer never came back (release QA 2026-11-14): the
// call threw (HTTP error after the retry, a 30 s timeout — Salesforce may still
// commit the batch — an expired session) or a finished Bulk job's success file
// could not be read. Such a record is neither written nor failed: it is
// UNCONFIRMED. The engine keeps it out of the written counts AND out of
// ↻ Retry failed (a retry of an insert that did land duplicates it). PURE.
function sftkUnconfirmedRows(n, why) {
  const message = `Unconfirmed — ${why || 'Salesforce gave no per-record answer'}, so we cannot say whether this record was written. Check the target org before writing it again.`;
  return Array.from({ length: Math.max(0, n | 0) }, () =>
    ({ id: null, success: false, unconfirmed: true, errors: [{ message, statusCode: 'SFTK_UNCONFIRMED' }] }));
}
function sftkIsUnconfirmed(result) {
  return !!(result && (result.unconfirmed === true
    || (result.errors || []).some(e => e && e.statusCode === 'SFTK_UNCONFIRMED')));
}

// The per-row answer of a Bulk job that reached JobComplete, from whichever
// result files could be read (null = unreadable). PURE (release QA 2026-11-14).
//  · both read → the plain correlation;
//  · success file unread → a row we cannot place may well be written: it is
//    UNCONFIRMED (never "failed", never retried blind);
//  · only the failure file unread → the success list is complete, so a row
//    missing from it was NOT written: a failure, its reason unknown.
function sftkBulkCompletedResults(uploadRows, columns, okRows, badRows) {
  if (okRows === null) {
    return sftkCorrelateBulkResults(uploadRows, columns, [], badRows || [],
      'Unconfirmed — the Bulk job finished, but its success file could not be read, so we cannot say whether this record was written. Check the target org before writing it again.',
      'SFTK_UNCONFIRMED');
  }
  if (badRows === null) {
    return sftkCorrelateBulkResults(uploadRows, columns, okRows, [],
      'Not written — the Bulk job did not list this record as written; its failure file could not be read, so the reason is unknown.',
      'BULK_NO_RESULT');
  }
  return sftkCorrelateBulkResults(uploadRows, columns, okRows, badRows);
}

function sftkCorrelateBulkResults(uploadRows, columns, successRows, failedRows, missingMsg, missingCode) {
  const key = r => (columns || []).map(c => sftkBulkKeyNorm(r ? r[c] : undefined)).join(String.fromCharCode(1));
  const buckets = new Map();
  // 2026-12-14 (measured, Node): an Id and an error text are cut out of the result file, and the engine keeps them
  // for the whole run (the id map, the pairs, the failed list) — a piece of a string holds the WHOLE string, so every
  // result file of 50 MB stayed in memory until the run ended (about 90 MB for each 100,000 records of 1 KB in the
  // simulated run of scripts/dev/volume-parts-measure.mjs). A copy of its own lets the file go.
  const own = v => (v ? (' ' + v).slice(1) : v);
  const push = (r, success) => {
    const k = key(r);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(success
      // sf__Created — Salesforce's own created/updated verdict per upserted
      // row ('true'/'false'). Carried through so an upsert's summary can say
      // "N created · M updated" instead of lumping updates in as inserts
      // (load test 2026-08-18: an 1,850-row pure-update upsert read
      // "1850 inserted"). Absent on plain inserts → undefined, not false.
      ? { id: own(r['sf__Id']) || null, success: true, errors: [],
          ...(r['sf__Created'] !== undefined && r['sf__Created'] !== null && r['sf__Created'] !== ''
            ? { created: String(r['sf__Created']).toLowerCase() === 'true' } : {}) }
      : { id: own(r['sf__Id']) || null, success: false,
          errors: [{ message: own(r['sf__Error']) || 'Bulk API row failed', statusCode: 'BULK_ROW_ERROR' }] });
  };
  for (const r of (successRows || [])) push(r, true);
  for (const r of (failedRows || [])) push(r, false);
  return (uploadRows || []).map(row => {
    const list = buckets.get(key(row));
    const hit = list && list.length ? list.shift() : null;
    return hit || { id: null, success: false,
      errors: [{ message: missingMsg || 'Bulk API returned no result row for this record',
                 statusCode: missingCode || 'BULK_NO_RESULT' }] };
  });
}

// ── T11b: which FIELDS does a Salesforce save error actually name? ──────────
// PURE (unit-tested in test/engine-b2-t11b.test.mjs). Real messages name the
// offending field in several different shapes:
//   "…Please select a state from the list of valid states.: Billing State/Province"
//        → trailing colon segment, comma-separated LABELS
//   "Required fields are missing: [LastName, AccountId]"   → bracketed API names
//   "No such column 'Foo__c' on entity 'Account'"          → quoted API name
//   "bad value for restricted picklist field: Hot: Rating" → trailing label
//   "Email: invalid email address: a@b"                    → leading field prefix
// describeFieldsMap maps BOTH the API name AND the label of every TARGET field
// to that field's API name (= the payload key), so labels resolve.
// Positions that are unambiguously a field name (brackets, "No such column")
// also accept an API-name-SHAPED token that the map doesn't know, so parsing
// still works when the describe is unavailable. The leading/trailing prose
// positions require a describe hit — otherwise ordinary English words in an
// error message would be reported as fields.
function sftkFieldsFromError(errorMsg, describeFieldsMap, maxFields) {
  const cap = Number(maxFields) > 0 ? Number(maxFields) : 5;
  const s = String(errorMsg == null ? '' : errorMsg);
  if (!s.trim()) return [];
  const map = describeFieldsMap || {};
  const isMap = typeof Map !== 'undefined' && map instanceof Map;
  const entries = () => (isMap ? [...map.entries()] : Object.entries(map));
  const direct = k => (isMap ? map.get(k) : (Object.prototype.hasOwnProperty.call(map, k) ? map[k] : undefined));
  let lower = null;
  const resolve = (token, allowShape) => {
    let t = String(token == null ? '' : token).trim();
    t = t.replace(/^[[("'`]+/, '').replace(/[\])"'`.]+$/, '').trim();
    if (!t) return null;
    const hit = direct(t);
    if (hit) return hit;
    if (!lower) {
      lower = {};
      for (const [k, v] of entries()) {
        const lk = String(k).toLowerCase();
        if (!Object.prototype.hasOwnProperty.call(lower, lk)) lower[lk] = v;
      }
    }
    const ci = lower[t.toLowerCase()];
    if (ci) return ci;
    // Unknown token: only trust it where the position guarantees a field name.
    return (allowShape && /^[A-Za-z][A-Za-z0-9_]*(?:__(?:c|r|pc|kav|mdt|e|x|b))?$/.test(t)) ? t : null;
  };
  const out = [];
  const add = (token, allowShape) => {
    const f = resolve(token, allowShape);
    if (f && out.indexOf(f) === -1) out.push(f);
  };

  // 1. Bracketed lists — "Required fields are missing: [A, B]" and the
  //    ": [Field]" suffix Salesforce appends to many statusCode messages.
  let m;
  const bracket = /\[([^\]]+)\]/g;
  while ((m = bracket.exec(s)) !== null) {
    for (const tok of m[1].split(',')) add(tok, true);
  }
  // 2. Quoted column names.
  const noCol = /No such column '([^']+)'/gi;
  while ((m = noCol.exec(s)) !== null) add(m[1], true);
  // 3. Leading "Field: message" prefix (must be a real field).
  m = s.match(/^\s*([A-Za-z0-9_./]+)\s*:\s+/);
  if (m) add(m[1], false);
  // 4. Trailing colon segment — where Salesforce parks the field LABEL(S).
  if (s.indexOf(':') !== -1) {
    const parts = s.split(':');
    const tail = parts[parts.length - 1];
    if (tail && tail.length <= 200) for (const tok of tail.split(',')) add(tok, false);
  }
  return out.slice(0, cap);
}

// One payload value rendered for display. Collapses whitespace so a multi-line
// text area can't blow up a History row, and truncates with an explicit
// "…(+N chars)" so a cut value never looks like the whole value. PURE.
function sftkTruncValue(v, maxLen) {
  const cap = Number(maxLen) > 0 ? Number(maxLen) : 120;
  if (v === undefined) return null;
  if (v === null) return 'null';
  let s;
  if (typeof v === 'string') s = v;
  else { try { s = JSON.stringify(v); } catch (_) { s = String(v); } }
  if (s === undefined) s = String(v);
  s = String(s).replace(/\s+/g, ' ').trim();
  if (s === '') return '(empty string)';
  return s.length > cap ? `${s.slice(0, cap)}…(+${s.length - cap} chars)` : s;
}

// Bulk QUERY results are CSV: every value is a STRING, a blank is '' (not
// null), and parent fields arrive as DOTTED columns ("Owner.Name"). The
// engine's payload builder relies on `v == null` to skip empties and reads
// r.Owner.Name for owner matching, so reshape bulk rows into exactly what the
// REST reader produces before they go anywhere near it. fieldTypes (API name →
// describe type) drives the only two coercions that matter; an unknown field
// stays a string, which Salesforce coerces on write — never silently wrong.
// PURE.
function sftkBulkRowsToRecords(rows, fieldTypes) {
  const types = fieldTypes || {};
  const NUMERIC = { int: 1, double: 1, currency: 1, percent: 1, long: 1 };
  return (Array.isArray(rows) ? rows : []).map(row => {
    const rec = {};
    for (const key of Object.keys(row || {})) {
      const raw = row[key];
      let v = (raw === '' || raw === undefined || raw === null) ? null : raw;
      const t = Object.prototype.hasOwnProperty.call(types, key) ? types[key] : null;
      if (v !== null && t === 'boolean') v = /^true$/i.test(String(v));
      else if (v !== null && Object.prototype.hasOwnProperty.call(NUMERIC, String(t))) {
        const n = Number(v);
        if (Number.isFinite(n)) v = n;
      }
      if (key.indexOf('.') === -1) { rec[key] = v; continue; }
      const parts = key.split('.');
      let node = rec;
      for (let p = 0; p < parts.length - 1; p++) {
        if (!node[parts[p]] || typeof node[parts[p]] !== 'object') node[parts[p]] = {};
        node = node[parts[p]];
      }
      node[parts[parts.length - 1]] = v;
    }
    return rec;
  });
}

// ── B2: Bulk API 2.0 QUERY — one async job instead of N REST pages ──────────
// create POST /jobs/query {operation, query} → poll GET /jobs/query/{id} →
// GET /jobs/query/{id}/results, following the Sforce-Locator response header
// until it stops coming back. Results are CSV, parsed with the SAME
// sftkParseCsv the ingest path uses, then reshaped by sftkBulkRowsToRecords so
// callers get REST-shaped records (typed values, nested parent objects).
//
// Returns { records, totalSize, done, truncated? }. `truncated` is set — and
// `done` is false — whenever fewer records came back than the job says it
// processed: a locator we could not read (cross-origin proxy fetch hides
// non-safelisted headers), a cancel, or a page cap. Callers MUST look at it;
// the engine discards a truncated read and re-reads through REST rather than
// transferring a silently short record set.
//
// opts: { onProgress({state, processed, total}), includeDeleted, fieldTypes,
//         maxPages }
async function sfBulkQuery(orgUrl, sid, soql, opts = {}) {
  const { onProgress, includeDeleted = false, fieldTypes = null } = opts;
  const maxPages = Number(opts.maxPages) > 0 ? Number(opts.maxPages) : 5000;
  const base   = `${orgUrl}/services/data/${API_VERSION}/jobs/query`;
  const report = p => { if (typeof onProgress === 'function') { try { onProgress(p); } catch (_) {} } };

  // A Bulk query is a READ, but starting one is an HTTP POST — which the
  // per-org read-only gate blocks by design. Rather than punch a hole in that
  // gate, say plainly why this org can't use the bulk reader; the caller falls
  // back to the REST pager and reads every record anyway.
  let created;
  try {
    created = await sfFetchWithProxy(orgUrl, sid, base, {
      method: 'POST',
      body: JSON.stringify({
        operation: includeDeleted ? 'queryAll' : 'query',
        query: soql, contentType: 'CSV', lineEnding: 'LF',
      }),
    });
  } catch (e) {
    if (/read-only/i.test(e && e.message ? e.message : '')) {
      throw new Error('this org is marked read-only, and creating a Bulk query job is an HTTP POST that the read-only gate blocks');
    }
    throw e;
  }
  if (!created.ok) throw new Error(sfErrorMsg(created.status, created.body, base));
  const job    = JSON.parse(created.body);
  const jobUrl = `${base}/${job.id}`;

  let cancelled = false;
  try {
    // 1. poll — same 1s → 5s backoff as the ingest path.
    let state = job.state || 'UploadComplete', delay = 1000, info = null;
    for (let i = 0; i < 600 && state !== 'JobComplete'; i++) {
      if (_runCancelled) { cancelled = true; break; }
      await new Promise(r => setTimeout(r, delay));
      delay = Math.min(delay + 500, 5000);
      const poll = await sfFetchWithProxy(orgUrl, sid, jobUrl, { method: 'GET' });
      if (!poll.ok) throw new Error(sfErrorMsg(poll.status, poll.body, jobUrl));
      info  = JSON.parse(poll.body);
      state = info.state;
      report({ state, processed: info.numberRecordsProcessed || 0, total: null });
      if (state === 'Failed' || state === 'Aborted') {
        throw new Error(`Bulk query job ${state}${info.errorMessage ? `: ${info.errorMessage}` : ''}`);
      }
    }
    if (!cancelled && state !== 'JobComplete') {
      throw new Error('Bulk query job did not finish in time — check Setup → Bulk Data Load Jobs');
    }

    const expected = info && Number.isFinite(info.numberRecordsProcessed)
      ? info.numberRecordsProcessed : null;

    // 2. download every page, following Sforce-Locator.
    let rows = [], locator = '', pages = 0, sawHeaders = false;
    if (!cancelled) {
      do {
        if (_runCancelled) { cancelled = true; break; }
        const url = `${jobUrl}/results${locator ? `?locator=${encodeURIComponent(locator)}` : ''}`;
        const res = await sfFetchWithProxy(orgUrl, sid, url, { method: 'GET' });
        if (!res.ok) throw new Error(sfErrorMsg(res.status, res.body, url));
        rows = rows.concat(sftkParseCsv(res.body));
        pages++;
        const hdrs = res.headers || null;
        if (hdrs) sawHeaders = true;
        const loc = hdrs ? (hdrs['sforce-locator'] || '') : '';
        locator = (loc && loc !== 'null') ? loc : '';
        report({ state: 'Downloading', processed: rows.length, total: expected });
      } while (locator && pages < maxPages);
    }

    const records = sftkBulkRowsToRecords(rows, fieldTypes);
    const out = { records, totalSize: records.length, done: true };
    if (cancelled) {
      out.done = false;
      out.truncated = { reason: 'cancelled', got: records.length, expected };
    } else if (expected != null && records.length < expected) {
      out.done = false;
      out.truncated = {
        reason: !sawHeaders ? 'locator header not readable'
              : (locator ? 'page cap reached' : 'short read'),
        got: records.length, expected,
      };
    }
    return out;
  } catch (e) {
    // Never leave a query job running on the org.
    try { await sfFetchWithProxy(orgUrl, sid, jobUrl, { method: 'PATCH', body: JSON.stringify({ state: 'Aborted' }) }); } catch (_) {}
    throw e;
  } finally {
    if (cancelled) {
      try { await sfFetchWithProxy(orgUrl, sid, jobUrl, { method: 'PATCH', body: JSON.stringify({ state: 'Aborted' }) }); } catch (_) {}
    }
  }
}

// One Bulk API 2.0 job takes ONE upload, and Salesforce refuses an upload past 150 MB once it is base64-encoded
// (about 100 MB of CSV). Until 2026-11-30 an object went up as one CSV whatever its size (owner: "If we choose bulk
// api why don't we support a lot more"). The records are now cut into uploads of at most SFTK_BULK_UPLOAD_BYTES of
// CSV, a job each, one after the other.
// 10 MB since 2026-12-19 (it was 50): Chrome may stop an extension's worker when a request takes more than 30 seconds
// to be answered, and 50 MB in 30 seconds asks for 14 Mbit/s of upload. 10 MB is also the size of one batch inside
// Salesforce, so nothing is processed slower.
const SFTK_BULK_UPLOAD_BYTES = 10 * 1024 * 1024;

// The UTF-8 size of a string without building it (a Hebrew letter is 2 bytes, an emoji 4). PURE.
function sftkUtf8Len(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1; else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; } else n += 3;
  }
  return n;
}

// Where to cut the records so no upload passes maxBytes of CSV: [[from, to), …], in order, every record in exactly
// one part. A single record larger than the limit travels alone (Salesforce then answers for it). PURE — depends on
// sftkCsvField, sftkUtf8Len.
function sftkBulkParts(records, maxBytes) {
  const rows = Array.isArray(records) ? records : [];
  const max = Number(maxBytes) > 0 ? Number(maxBytes) : 50 * 1024 * 1024;
  if (!rows.length) return [];
  const cols = new Set();
  for (const r of rows) for (const k of Object.keys(r || {})) cols.add(k);
  let head = 0; for (const c of cols) head += sftkUtf8Len(sftkCsvField(c)) + 1;
  const parts = []; let from = 0, size = head;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {}; let b = cols.size;   // a comma or the line end per column
    for (const k of Object.keys(r)) b += sftkUtf8Len(sftkCsvField(r[k]));
    if (i > from && size + b > max) { parts.push([from, i]); from = i; size = head; }
    size += b;
  }
  parts.push([from, rows.length]);
  return parts;
}

// Every record of an object through Bulk API 2.0, in as many jobs as its size needs. Returns SaveResult-shaped
// objects ALIGNED to the input records. One job: exactly sfBulkIngestOne (it throws as it always did). Several:
// a job that fails leaves ITS records unconfirmed (it may have written some), and the uploads after it are not
// sent — their records come back "not processed", like the records of a cancelled job.
async function sfBulkIngest(orgUrl, sid, opts) {
  const o = opts || {}, rows = Array.isArray(o.records) ? o.records : [];
  if (!rows.length) return [];
  const parts = sftkBulkParts(rows, SFTK_BULK_UPLOAD_BYTES);
  if (parts.length <= 1) return sfBulkIngestOne(orgUrl, sid, o);
  const notSent = (n, why) => Array.from({ length: n }, () => ({ id: null, success: false,
    errors: [{ message: `Not processed — ${why}`, statusCode: 'BULK_CANCELLED' }] }));
  const out = []; let done = 0, failed = 0, stopped = '';
  for (let p = 0; p < parts.length; p++) {
    const slice = rows.slice(parts[p][0], parts[p][1]);
    if (stopped || _runCancelled) { for (const x of notSent(slice.length, stopped || 'the run was cancelled before this record’s Bulk upload was sent.')) out.push(x); continue; }
    let lp = 0, lf = 0;
    try {
      const res = await sfBulkIngestOne(orgUrl, sid, { ...o, records: slice, onProgress: pr => {
        lp = pr.processed || 0; lf = pr.failed || 0;
        if (typeof o.onProgress === 'function') { try { o.onProgress({ state: pr.state, processed: done + lp, failed: failed + lf, total: rows.length, part: p + 1, parts: parts.length }); } catch (_) {} }
      } });
      for (const x of res) out.push(x);   // never a spread: one job of 100,000 records overflowed the stack (live, 2026-11-30)
      done += slice.length; failed += res.filter(r => r && !r.success).length;
    } catch (e) {
      const msg = (e && e.message) || String(e);
      for (const x of sftkUnconfirmedRows(slice.length, `Bulk upload ${p + 1} of ${parts.length} failed (${msg})`)) out.push(x);
      stopped = `Bulk upload ${p + 1} of ${parts.length} of this object failed (${msg}), so the uploads after it were not sent. Fix what it names, then ↻ Retry failed.`;
    }
  }
  return out;
}

// Run ONE Bulk API 2.0 ingest job end to end: create → upload CSV → close →
// poll → collect per-record results. Returns SaveResult-shaped objects
// ALIGNED to the input records, so callers treat bulk and Collections
// results identically.
// onProgress({state, processed, failed}) fires on every poll.
async function sfBulkIngestOne(orgUrl, sid, opts) {
  const { objectType, operation, externalIdFieldName, records, onProgress } = opts || {};
  const rows = Array.isArray(records) ? records : [];
  if (!rows.length) return [];
  const base = `${orgUrl}/services/data/${API_VERSION}/jobs/ingest`;

  // 1. create
  const createBody = { object: objectType, operation: operation || 'insert',
    contentType: 'CSV', lineEnding: 'LF' };
  if (externalIdFieldName) createBody.externalIdFieldName = externalIdFieldName;
  const created = await sfFetchWithProxy(orgUrl, sid, base, { method: 'POST', body: JSON.stringify(createBody) });
  if (!created.ok) throw new Error(sfErrorMsg(created.status, created.body, base));
  const job = JSON.parse(created.body);
  const jobUrl = `${base}/${job.id}`;

  // Fix the column set once — the same order is used to build the upload CSV
  // and to correlate the result rows back to their records.
  const columns = [];
  { const seen = new Set();
    for (const r of rows) for (const k of Object.keys(r || {})) if (!seen.has(k)) { seen.add(k); columns.push(k); } }

  try {
    // 2. upload the CSV batch
    const csv = sftkRecordsToCsv(rows, columns);
    const put = await sfFetchWithProxy(orgUrl, sid, `${jobUrl}/batches`, {
      method: 'PUT', body: csv, headers: { 'Content-Type': 'text/csv' },
      sftkTimeoutMs: Math.max(30000, Math.ceil(sftkUtf8Len(csv) / 125)),   // as long as 1 Mbit/s of upload needs
    });
    if (!put.ok) throw new Error(sfErrorMsg(put.status, put.body, `${jobUrl}/batches`));

    // 3. close → Salesforce starts processing
    const close = await sfFetchWithProxy(orgUrl, sid, jobUrl, {
      method: 'PATCH', body: JSON.stringify({ state: 'UploadComplete' }),
    });
    if (!close.ok) throw new Error(sfErrorMsg(close.status, close.body, jobUrl));

    // 4. poll — backs off 1s → 5s; jobs are async and can take minutes
    let state = 'InProgress', delay = 1000, info = null, cancelled = false;
    for (let i = 0; i < 600 && state !== 'JobComplete'; i++) {
      // B3 — Cancel during a bulk job. The engine's between-batch check can't
      // help here: a bulk job IS one batch and can run for minutes. Abort the
      // job on the org, then salvage whatever it managed to write.
      if (_runCancelled) { cancelled = true; break; }
      await new Promise(r => setTimeout(r, delay));
      delay = Math.min(delay + 500, 5000);
      const poll = await sfFetchWithProxy(orgUrl, sid, jobUrl, { method: 'GET' });
      if (!poll.ok) throw new Error(sfErrorMsg(poll.status, poll.body, jobUrl));
      info = JSON.parse(poll.body);
      state = info.state;
      if (typeof onProgress === 'function') {
        try {
          onProgress({ state, processed: info.numberRecordsProcessed || 0,
            failed: info.numberRecordsFailed || 0, total: rows.length });
        } catch (_) {}
      }
      if (state === 'Failed' || state === 'Aborted') {
        throw new Error(`Bulk job ${state}${info.errorMessage ? `: ${info.errorMessage}` : ''}`);
      }
    }
    if (cancelled) {
      // Abort on the org first so it stops writing, THEN collect the partial
      // results. Records the job never reached come back flagged
      // BULK_CANCELLED, which the engine counts as "not processed" rather
      // than as failures — and lists under ↻ Retry failed so they can be
      // finished later. Records already written stay written.
      try { await sfFetchWithProxy(orgUrl, sid, jobUrl, { method: 'PATCH', body: JSON.stringify({ state: 'Aborted' }) }); } catch (_) {}
      let okC = null, badC = null;
      try { okC  = await sfFetchWithProxy(orgUrl, sid, `${jobUrl}/successfulResults/`, { method: 'GET' }); } catch (_) {}
      try { badC = await sfFetchWithProxy(orgUrl, sid, `${jobUrl}/failedResults/`,     { method: 'GET' }); } catch (_) {}
      if (typeof onProgress === 'function') {
        try { onProgress({ state: 'Aborted', processed: info?.numberRecordsProcessed || 0,
          failed: info?.numberRecordsFailed || 0, total: rows.length }); } catch (_) {}
      }
      // If neither result file could be read we do NOT know whether a given
      // record was written before the abort — say exactly that instead of
      // claiming it was untouched.
      const resultsReadable = !!(okC && okC.ok) || !!(badC && badC.ok);
      return sftkCorrelateBulkResults(rows, columns,
        okC && okC.ok  ? sftkParseCsv(okC.body)  : [],
        badC && badC.ok ? sftkParseCsv(badC.body) : [],
        resultsReadable
          ? 'Not processed — the run was cancelled and the Bulk job was aborted before this record.'
          : 'Unknown — the run was cancelled and the Bulk job was aborted, but its result files could not be read, so we cannot say whether this record was written. Check the target org before retrying it.',
        'BULK_CANCELLED');
    }
    if (state !== 'JobComplete') throw new Error('Bulk job did not finish in time — check Setup → Bulk Data Load Jobs');

    // 5. results — successful rows carry sf__Id, failures carry sf__Error.
    // Row ORDER matches the uploaded CSV, which is how each result maps back
    // to its source record.
    // Release QA 2026-11-14: an unreadable result file used to become an empty
    // list, so a job that WROTE every row reported every row failed, kept them
    // out of idMap and offered them to ↻ Retry failed — which inserted them a
    // second time. Each file is read twice at most; past that, see below.
    const readResults = async (path) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await sfFetchWithProxy(orgUrl, sid, `${jobUrl}/${path}/`, { method: 'GET' });
          if (r && r.ok) return sftkParseCsv(r.body);
        } catch (_) { /* tried again once, then said */ }
      }
      return null;
    };
    const okRows  = await readResults('successfulResults');
    const badRows = await readResults('failedResults');
    return sftkBulkCompletedResults(rows, columns, okRows, badRows);
  } catch (e) {
    // Never leave a job open on the org — an abandoned Open/UploadComplete job
    // holds resources and shows up in Setup as a stuck load.
    try { await sfFetchWithProxy(orgUrl, sid, jobUrl, { method: 'PATCH', body: JSON.stringify({ state: 'Aborted' }) }); } catch (_) {}
    throw e;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// M4 — SCHEDULED RING DRIFT PROBE (chrome.alarms, opt-in)
// ═══════════════════════════════════════════════════════════════════════
// READ-ONLY by design. On each alarm the worker compares record COUNTS for
// every deployment root object between the ring's source of truth and every
// ring target that has a LIVE MATCHING session. A count probe catches
// added/removed records, NOT value changes — the UI says so. Scheduled
// WRITES are deliberately not a feature: unattended writes + expiring
// sessions is how orgs get corrupted.

// Summarize probe rows — pure (unit-tested from this file).
function sftkProbeSummary(rows) {
  const out = { checked: 0, drifted: 0, skipped: 0 };
  for (const r of (rows || [])) {
    if (r.skip) out.skipped++;
    else { out.checked++; if (r.drifted) out.drifted++; }
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════
// TRACE HOTKEY (chrome.commands "toggle-trace", user 2026-07-26: "map keys
// to auto activating a trace from anywhere in the org, for example ctrl+d")
// ═══════════════════════════════════════════════════════════════════════
// Press once on any Salesforce tab → start a 60-minute debug trace for the
// CURRENT USER of that org (badge shows REC). Press again → stop it, from
// anywhere. Reuses the popup's SFTK_FlowsApex DebugLevel (the "best
// all-rounder") so no duplicate levels pile up in the org. Chrome reserves
// Ctrl+D (bookmark), so the DEFAULT is Ctrl+Shift+L — rebindable to
// anything, including Ctrl+D, at chrome://extensions/shortcuts.

const HOTKEY_TRACE_ALARM = 'sftkHotkeyTraceEnd';
const HOTKEY_LEVELS = { Workflow: 'FINER', ApexCode: 'FINEST', Database: 'INFO',
  System: 'DEBUG', Callout: 'INFO', Validation: 'INFO', Visualforce: 'INFO',
  ApexProfiling: 'INFO', Wave: 'NONE', Nba: 'NONE' };

async function sftkHotkeyBadge() {
  // Badge reflects reality: REC while a hotkey trace runs, else empty.
  try {
    const st = (await chrome.storage.local.get('sftk_hotkey_trace')).sftk_hotkey_trace;
    const live = st && st.flagId && Date.parse(st.expiresAt) > Date.now();
    chrome.action.setBadgeBackgroundColor({ color: '#C23934' });
    chrome.action.setBadgeText({ text: live ? 'REC' : '' });
    chrome.action.setTitle({ title: live
      ? `Tracing ${st.userName || 'you'} in ${new URL(st.orgUrl).hostname} until ${new Date(st.expiresAt).toLocaleTimeString()} — press the shortcut again to stop`
      : 'Salesforce Toolkit' });
  } catch (_) {}
}

async function sftkHotkeyToggleTrace() {
  const fail = async (title) => {
    try {
      chrome.action.setBadgeBackgroundColor({ color: '#C23934' });
      chrome.action.setBadgeText({ text: 'ERR' });
      chrome.action.setTitle({ title: `Trace hotkey: ${title}` });
    } catch (_) {}
    setTimeout(sftkHotkeyBadge, 6000);   // restore the truthful badge
  };
  try {
    const T = `services/data/${API_VERSION}/tooling`;
    // Toggle OFF first — works from ANY tab, not just the traced org's.
    const st = (await chrome.storage.local.get('sftk_hotkey_trace')).sftk_hotkey_trace;
    if (st && st.flagId && Date.parse(st.expiresAt) > Date.now()) {
      const sess = await sftkCookieSessFor(st.orgUrl);
      if (!sess) { await fail(`can't stop — not signed in to ${new URL(st.orgUrl).hostname}. Log in there and press again.`); return; }
      const del = await sfFetchWithProxy(st.orgUrl, sess.sid,
        `${st.orgUrl}/${T}/sobjects/TraceFlag/${st.flagId}`, { method: 'DELETE' });
      if (!del.ok && del.status !== 404) { await fail(`couldn't stop the trace (${sfErrorMsg(del.status, del.body, 'TraceFlag delete')}) — the flag is STILL ACTIVE`); return; }
      await chrome.storage.local.remove('sftk_hotkey_trace');
      try { await chrome.alarms.clear(HOTKEY_TRACE_ALARM); } catch (_) {}
      await sftkHotkeyBadge();
      return;
    }
    // Toggle ON — the org is whatever Salesforce tab is active right now.
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabUrl = tabs?.[0]?.url || '';
    if (!tabUrl || !isSalesforceUrl(tabUrl)) { await fail('the active tab is not a Salesforce org'); return; }
    const orgUrl = sfApiOrigin(new URL(tabUrl).hostname);
    const sess = await sftkCookieSessFor(orgUrl);
    if (!sess) { await fail(`no session for ${new URL(orgUrl).hostname}`); return; }

    // Who am I in this org? (userinfo first, Chatter me as fallback)
    let userId = null, userName = '';
    const u1 = await sfFetchWithProxy(orgUrl, sess.sid, `${orgUrl}/services/oauth2/userinfo`, { method: 'GET' });
    if (u1.ok) { try { const j = JSON.parse(u1.body); userId = j.user_id; userName = j.name || ''; } catch (_) {} }
    if (!userId) {
      const u2 = await sfFetchWithProxy(orgUrl, sess.sid, `${orgUrl}/services/data/${API_VERSION}/chatter/users/me`, { method: 'GET' });
      if (u2.ok) { try { const j = JSON.parse(u2.body); userId = j.id; userName = j.name || ''; } catch (_) {} }
    }
    if (!userId) { await fail('could not resolve the current user in this org'); return; }

    // DebugLevel — reuse the popup's SFTK_FlowsApex, create only if absent.
    const lq = await sfFetchWithProxy(orgUrl, sess.sid,
      `${orgUrl}/${T}/query?q=${encodeURIComponent("SELECT Id FROM DebugLevel WHERE DeveloperName='SFTK_FlowsApex' LIMIT 1")}`, { method: 'GET' });
    let lvlId = lq.ok ? (JSON.parse(lq.body).records?.[0]?.Id || null) : null;
    if (!lvlId) {
      const lc = await sfFetchWithProxy(orgUrl, sess.sid, `${orgUrl}/${T}/sobjects/DebugLevel`, {
        method: 'POST',
        body: JSON.stringify({ DeveloperName: 'SFTK_FlowsApex', MasterLabel: 'SFTK Flows + Apex', ...HOTKEY_LEVELS }),
      });
      if (!lc.ok) throw new Error(sfErrorMsg(lc.status, lc.body, 'DebugLevel create'));
      lvlId = JSON.parse(lc.body).id;
    }

    // TraceFlag — extend the user's existing USER_DEBUG flag or create one.
    const now = new Date(), exp = new Date(now.getTime() + 60 * 60 * 1000);
    const tfBody = { DebugLevelId: lvlId, StartDate: now.toISOString(), ExpirationDate: exp.toISOString() };
    const tq = await sfFetchWithProxy(orgUrl, sess.sid,
      `${orgUrl}/${T}/query?q=${encodeURIComponent(`SELECT Id FROM TraceFlag WHERE TracedEntityId='${userId}' AND LogType='USER_DEBUG' LIMIT 1`)}`, { method: 'GET' });
    const existingId = tq.ok ? (JSON.parse(tq.body).records?.[0]?.Id || null) : null;
    let flagId;
    if (existingId) {
      const p = await sfFetchWithProxy(orgUrl, sess.sid, `${orgUrl}/${T}/sobjects/TraceFlag/${existingId}`,
        { method: 'PATCH', body: JSON.stringify(tfBody) });
      if (!p.ok) throw new Error(sfErrorMsg(p.status, p.body, 'TraceFlag extend'));
      flagId = existingId;
    } else {
      const c = await sfFetchWithProxy(orgUrl, sess.sid, `${orgUrl}/${T}/sobjects/TraceFlag`,
        { method: 'POST', body: JSON.stringify({ TracedEntityId: userId, LogType: 'USER_DEBUG', ...tfBody }) });
      if (!c.ok) throw new Error(sfErrorMsg(c.status, c.body, 'TraceFlag create'));
      flagId = JSON.parse(c.body).id;
    }

    await chrome.storage.local.set({ sftk_hotkey_trace:
      { orgUrl, flagId, userId, userName, expiresAt: exp.toISOString() } });
    chrome.alarms.create(HOTKEY_TRACE_ALARM, { when: exp.getTime() });
    await sftkHotkeyBadge();
  } catch (e) {
    await fail(e.message || String(e));
  }
}

chrome.commands?.onCommand?.addListener(cmd => {
  if (cmd !== 'toggle-trace') return;
  // no terms, no write: the hotkey opens the Toolkit, whose first screen is the terms
  sftkBgTermsOk().then(ok => { if (ok) return sftkHotkeyToggleTrace(); try { chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') }); } catch (_) {} });
});
chrome.alarms?.onAlarm?.addListener(a => {
  if (a.name !== HOTKEY_TRACE_ALARM) return;
  chrome.storage.local.remove('sftk_hotkey_trace').catch(() => {});
  sftkHotkeyBadge();
});

// Direct cookie lookup for a SPECIFIC org — works with zero Salesforce tabs
// open (getSfSession needs a tab to build its cookie candidates). Shared by
// getAllSfSessions (per-tab), the scheduled ring probe and the trace hotkey.
//
// HOST-SPECIFIC COOKIES ONLY. chrome.cookies.getAll({url}) also returns
// PARENT-domain cookies (the shared .develop.my.salesforce.com sid the
// orgfarm fix is about) — and after a logout that parent sid can be the only
// one left, so returning it would present THIS org as open using a SIBLING
// org's session. The wrong-org guard downstream can't catch that: it
// compares orgUrl to tabUrl and both are this tab's own host. An org's real
// sid is set on its exact host, so requiring domain === host loses nothing;
// longest-domain-wins remains as the tie-break between the dotted and
// undotted forms of the host itself.
async function sftkCookieSessFor(url) {
  try {
    const h = new URL(url).hostname
      .replace('.lightning.force.com', '.my.salesforce.com')
      .replace('.salesforce-setup.com', '.salesforce.com');
    const cookies = await chrome.cookies.getAll({ name: 'sid', url: `https://${h}` });
    const best = (cookies || [])
      .filter(c => c.value && (c.domain || '').replace(/^\./, '') === h)
      .sort((a, b) => (b.domain || '').length - (a.domain || '').length)[0];
    if (best) return { orgUrl: `https://${h}`, sid: best.value };
  } catch (_) {}
  return null;
}

// dup (2026-11-15, second review): { bypass, objects } — a page-side create's OWN duplicate-rule choice
// (sftkDupHeadersExplicit); absent = the engine's call inside its run, which reads the run flag.
async function sfCollectionsCreate(orgUrl, sid, records, dup) {
  const url = `${orgUrl}/services/data/${API_VERSION}/composite/sobjects`;
  const bodyStr = JSON.stringify({ allOrNone: false, records });
  const req = {
    method: 'POST',
    headers: _runDupHeaders(records && records[0] && records[0].attributes && records[0].attributes.type),
    body: bodyStr
  };
  // a page-side create never reads the run flag: its own choice, or none (respect)
  if (dup) req.headers = sftkDupHeadersExplicit(records && records[0] && records[0].attributes && records[0].attributes.type, dup);
  const { ok, status, body, resent } = await sfFetchWithProxy(orgUrl, sid, url, req);
  if (!ok) throw sftkResentError(new Error(sfErrorMsg(status, body, url)), resent);
  return JSON.parse(body);  // array of SaveResult objects
}
// 2026-11-15 (second review): marks an error whose call was SENT MORE THAN ONCE (sfFetch's re-send after a 5xx,
// a proxy tab attempt that errored mid-way). The last answer may be a clean refusal, but an earlier attempt may
// have committed — so the engine never reports such rows as "NOT written — refused before saving anything".
function sftkResentError(err, resent) {
  if (resent) { try { err.sftkResent = true; } catch (_) { /* a frozen error: stays unmarked */ } }
  return err;
}

// ---------------------------------------------------------------
// SObject Collections API — bulk DELETE up to 200 records by Id.
// Used by the Transfer view to remove "extras" (records present in target
// but not in source). allOrNone:false so partial failures don't roll back
// the whole batch. Returns array of { id, success, errors[] } per record.
// ---------------------------------------------------------------
async function sfCollectionsDelete(orgUrl, sid, ids) {
  const idList = (ids || []).filter(Boolean);
  if (!idList.length) return [];
  const results = [];
  // The DELETE composite endpoint takes ids as a query param, max 200/call.
  for (let i = 0; i < idList.length; i += 200) {
    const chunk = idList.slice(i, i + 200);
    const url = `${orgUrl}/services/data/${API_VERSION}/composite/sobjects?ids=${encodeURIComponent(chunk.join(','))}&allOrNone=false`;
    const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url, { method: 'DELETE' });
    if (!ok) throw new Error(sfErrorMsg(status, body, url));
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed)) for (const x of parsed) results.push(x);   // never a spread: a result file of 100,000 rows overflowed the stack (live, 2026-11-30)
  }
  return results;
}

// ---------------------------------------------------------------
// Hard delete = regular delete (→ Recycle Bin) followed by SOAP
// emptyRecycleBin to purge permanently. The REST composite API has no
// direct hard-delete param, so we chain the two. emptyRecycleBin only
// acts on records already in the bin, hence the ordering.
// Returns { deleteResults[], purgedOk, purgeErrors[] }.
// ---------------------------------------------------------------
async function sfHardDelete(orgUrl, sid, ids) {
  const delResults = await sfCollectionsDelete(orgUrl, sid, ids);
  // Only purge the ones that actually made it to the bin.
  const deletedOk = (delResults || []).filter(r => r.success).map(r => r.id);
  const purge = await sfEmptyRecycleBin(orgUrl, sid, deletedOk);
  return { deleteResults: delResults, purgedOk: purge.ok, purgeErrors: purge.errors };
}

// SOAP emptyRecycleBin — permanently purges up to 200 IDs/call from the
// org's Recycle Bin. Uses the partner SOAP endpoint with the session id in
// the header (same sid that authorizes REST works here). Needs the running
// user to have delete access; "Bulk API Hard Delete" perm is NOT required
// for emptyRecycleBin (that's only for the Bulk API hardDelete operation).
async function sfEmptyRecycleBin(orgUrl, sid, ids) {
  const idList = (ids || []).filter(Boolean);
  if (!idList.length) return { ok: 0, errors: [] };
  await assertOrgWritable(orgUrl);   // direct sfFetch below bypasses the proxy gate
  const ver     = API_VERSION.replace(/^v/, '');
  const soapUrl = `${orgUrl}/services/Soap/u/${ver}`;
  let ok = 0; const errors = [];
  for (let i = 0; i < idList.length; i += 200) {
    const chunk  = idList.slice(i, i + 200);
    const idsXml = chunk.map(id => `<urn:ids>${id}</urn:ids>`).join('');
    const envelope =
      `<?xml version="1.0" encoding="utf-8"?>` +
      `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="urn:partner.soap.sforce.com">` +
      `<soapenv:Header><urn:SessionHeader><urn:sessionId>${sid}</urn:sessionId></urn:SessionHeader></soapenv:Header>` +
      `<soapenv:Body><urn:emptyRecycleBin>${idsXml}</urn:emptyRecycleBin></soapenv:Body></soapenv:Envelope>`;
    let text = '';
    try {
      const res = await sfFetch(soapUrl, {
        method:  'POST',
        headers: { 'Content-Type': 'text/xml; charset=UTF-8', 'SOAPAction': 'emptyRecycleBin' },
        body:    envelope
      });
      text = await res.text();
    } catch (e) {
      errors.push(`emptyRecycleBin request failed: ${e?.message || e}`);
      continue;
    }
    // SOAP fault → whole chunk failed
    const fault = text.match(/<faultstring>([^<]+)<\/faultstring>/)?.[1];
    if (fault) { errors.push(fault); continue; }
    // Each <result> has <success>true|false</success>; count successes,
    // collect any error messages.
    ok += (text.match(/<success>true<\/success>/g) || []).length;
    const errMatches = text.match(/<errors>[\s\S]*?<\/errors>/g) || [];
    for (const em of errMatches) {
      const msg = em.match(/<message>([^<]+)<\/message>/)?.[1];
      if (msg) errors.push(msg);
    }
  }
  return { ok, errors };
}

// ---------------------------------------------------------------
// SObject Collections API — bulk UPDATE up to 200 records.
// Each record must carry its target Id + attributes:{type}. Used by the
// Transfer view to push source values onto drifted target records.
// allOrNone:false. Returns array of SaveResult { id, success, errors[] }.
// ---------------------------------------------------------------
// dup (2026-11-15): absent = an engine-internal write inside a run (the run's
// own flag decides); given = a page-side write, the explicit choice decides.
async function sfCollectionsUpdate(orgUrl, sid, records, dup) {
  const recs = (records || []).filter(r => r && r.Id);
  if (!recs.length) return [];
  const results = [];
  for (let i = 0; i < recs.length; i += 200) {
    const chunk = recs.slice(i, i + 200);
    const url = `${orgUrl}/services/data/${API_VERSION}/composite/sobjects`;
    const bodyStr = JSON.stringify({ allOrNone: false, records: chunk });
    const { ok, status, body } = await sfFetchWithProxy(orgUrl, sid, url, {
      method: 'PATCH',
      headers: _runDupHeaders(chunk && chunk[0] && chunk[0].attributes && chunk[0].attributes.type, dup),
      body: bodyStr
    });
    if (!ok) throw new Error(sfErrorMsg(status, body, url));
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed)) for (const x of parsed) results.push(x);   // never a spread: a result file of 100,000 rows overflowed the stack (live, 2026-11-30)
  }
  return results;
}

// ---------------------------------------------------------------
// Multi-org session enumeration
// Returns sessions for every unique Salesforce org the user has open.
// Used by the Record Copy feature to populate the "target org" selector.
// ---------------------------------------------------------------
async function getAllSfSessions() {
  const SF_URL_GLOBS = [
    'https://*.salesforce.com/*',
    'https://*.lightning.force.com/*',
    'https://*.salesforce-setup.com/*',
    'https://*.force.com/*'
  ];
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: SF_URL_GLOBS }); } catch (_) {}

  const orgTabs = tabs.filter(t => t.url && isOrgInstanceUrl(t.url));

  // Fetch sessions in parallel — one per tab.
  //
  // Each tab is resolved against ITS OWN host first (sftkCookieSessFor does a
  // direct sid lookup, longest cookie domain wins). getSfSession is only the
  // fallback: given a URL hint it re-scans ALL tabs and can hand back a
  // DIFFERENT org's session — sandboxes share the .develop.my.salesforce.com
  // cookie domain, so one org's tab could resolve to another org's session,
  // and the dedup below would then silently drop the tab that was actually
  // open. That is exactly the "my org is open but shows as not open" report
  // (user 2026-07-31: orgfarm open in a tab, listed as "(not open)" while its
  // two siblings resolved fine).
  const results = await Promise.allSettled(
    orgTabs.map(async tab => {
      const direct = await sftkCookieSessFor(tab.url);
      let s = (direct && direct.sid) ? direct : await getSfSession(tab.url);
      // A fallback result must survive the same host-specific cookie test
      // the direct path enforces: getSfSession's broad scans can return a
      // parent-domain / foreign sid already stamped with this tab's own
      // origin — invisible to the wrong-org guard below because both keys
      // are then this tab's host. Re-resolve the CLAIMED org; a session its
      // own host's cookies can't back is dropped (org shows as not open,
      // which is the truth for a logged-out tab with a lingering sibling
      // sid). Legitimate fallback wins — a mapping gap between tab host and
      // true org host — still pass: the claimed org has its own host cookie.
      if (s && s !== direct && s.sid && s.orgUrl) {
        const v = await sftkCookieSessFor(s.orgUrl);
        if (!v || v.sid !== s.sid) s = null;
      }
      return { ...(s || {}), tabUrl: tab.url, tabTitle: tab.title || '' };
    })
  );

  const sessions = [];
  const seenOrgs = new Set();
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    const { orgUrl, sid, tabTitle, tabUrl } = r.value || {};
    if (!orgUrl || !sid) continue;
    // WRONG-ORG GUARD — scope stated precisely: this catches wrong-TAB
    // attribution (a session whose orgUrl belongs to a different org than
    // the tab it was resolved for). It CANNOT catch wrong-COOKIE resolution,
    // where a foreign sid is returned already stamped with this tab's own
    // origin (getSfSession's broad any-SF-sid fallback does this) — the keys
    // then match by construction. That hole is closed upstream instead:
    // sftkCookieSessFor only trusts host-specific cookies, and a fallback
    // result is re-verified against the claimed org's own host cookies
    // before it reaches this loop.
    if (tabUrl && sftkOrgKey(orgUrl) !== sftkOrgKey(tabUrl)) continue;
    // Dedupe on org IDENTITY, not the raw string: the same org reached via
    // my.salesforce.com and lightning.force.com is one org, not two.
    const key = sftkOrgKey(orgUrl);
    if (seenOrgs.has(key)) continue;
    seenOrgs.add(key);

    // Build a human-readable org label from the hostname
    let label;
    try {
      const host = new URL(orgUrl).hostname;
      // e.g. "myorg.develop.my.salesforce.com" → "myorg (develop)"
      const stripped = host.replace('.my.salesforce.com', '');
      const parts    = stripped.split('.');
      label = parts.length > 1
        ? `${parts.slice(0, -1).join('.')} (${parts[parts.length - 1]})`
        : parts[0];
    } catch (_) { label = orgUrl; }

    sessions.push({ orgUrl, sid, label, tabTitle });
  }

  return { sessions };
}

// ---------------------------------------------------------------
// Session detection using chrome.cookies (reads HttpOnly cookies)
// ---------------------------------------------------------------
const SF_URL_PATTERNS = [
  '.salesforce.com',
  '.lightning.force.com',
  '.my.salesforce.com',
  '.salesforce-setup.com',
  '.force.com'
];

// Non-org Salesforce domains — these match *.salesforce.com but are
// NOT org instances and have no Tooling API
const SF_EXCLUDED_HOSTS = [
  'trailhead.salesforce.com',
  'login.salesforce.com',
  'test.salesforce.com',
  'developer.salesforce.com',
  'help.salesforce.com',
  'appexchange.salesforce.com',
  'status.salesforce.com',
  'trust.salesforce.com',
  'partners.salesforce.com',
  'www.salesforce.com',
  'trailblazer.salesforce.com'
];

// Patterns that are strong indicators of an actual org instance URL
const SF_ORG_PATTERNS = [
  '.my.salesforce.com',
  '.lightning.force.com',
  '.salesforce-setup.com',
  '.my.salesforce-setup.com'
];

function isSalesforceUrl(url) {
  try {
    const host = new URL(url).hostname;
    if (SF_EXCLUDED_HOSTS.includes(host)) return false;
    // Hostname-suffix match, NOT substring — a substring test passes
    // https://evil.com/?x=.my.salesforce.com (audit S9).
    return SF_URL_PATTERNS.some(p => host === p.slice(1) || host.endsWith(p));
  } catch (_) { return false; }
}

function isOrgInstanceUrl(url) {
  try {
    const host = new URL(url).hostname;
    if (SF_EXCLUDED_HOSTS.includes(host)) return false;
    // Suffix match — host.includes() passes foo.my.salesforce.com.evil.com.
    return SF_ORG_PATTERNS.some(p => host === p.slice(1) || host.endsWith(p));
  } catch (_) { return false; }
}

// Derive the Salesforce REST API origin from any SF host string.
// lightning.force.com → my.salesforce.com (where the Tooling API lives)
// salesforce-setup.com → salesforce.com
function sfApiOrigin(hostname) {
  return `https://${hostname}`
    .replace('.salesforce-setup.com', '.salesforce.com')
    .replace('.lightning.force.com', '.my.salesforce.com');
}

/**
 * Detect the active Salesforce session.
 *
 * @param {string|null} activeTabUrl  URL of the tab the user is currently
 *   viewing (sent by popup.js via chrome.tabs.query({active,currentWindow})).
 *   When provided we prioritise the org that matches this URL so users with
 *   multiple orgs open get data for the org they are actually looking at,
 *   exactly the same way the Lightning Inspector behaves.
 */
async function getSfSession(activeTabUrl = null) {
  // ── Step 1: find open Salesforce org tabs ───────────────────────────────
  // We avoid the broad "tabs" permission by querying only tabs that match our
  // declared host_permissions. Chrome populates tab.url for those tabs.
  const SF_URL_GLOBS = [
    'https://*.salesforce.com/*',
    'https://*.lightning.force.com/*',
    'https://*.salesforce-setup.com/*',
    'https://*.force.com/*'
  ];

  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: SF_URL_GLOBS }); } catch (_) {}

  // Priority order for choosing which SF tab to use:
  // 1. The tab whose URL matches the activeTabUrl hint (user's current view)
  // 2. Any org-instance URL (my.salesforce.com, sandbox, etc.)
  // 3. Any recognisable Salesforce URL
  let sfTab = null;

  if (activeTabUrl) {
    try {
      const activeHostname = new URL(activeTabUrl).hostname;
      // Exact hostname match first — same org, same subdomain
      sfTab = tabs.find(t => t.url && new URL(t.url).hostname === activeHostname);
      // Slug match — handles my.salesforce.com ↔ lightning.force.com sibling URLs.
      // e.g. "acme-dev.develop.my.salesforce.com" → slug "acme-dev"
      // matches "acme-dev.develop.lightning.force.com" tab perfectly.
      // This must come BEFORE the broad base-domain fallback below, which for
      // ".develop.my.salesforce.com" orgs computes base = "my.salesforce.com"
      // and incorrectly matches every sandbox in the browser.
      if (!sfTab) {
        const orgSlug = activeHostname.split('.')[0];
        if (orgSlug) sfTab = tabs.find(t => t.url?.includes(orgSlug));
      }
      // Last-resort: same base domain (only fires when slug didn't find a tab)
      if (!sfTab) {
        const activeBase = activeHostname.split('.').slice(-3).join('.');
        sfTab = tabs.find(t => {
          if (!t.url) return false;
          try { return new URL(t.url).hostname.endsWith(activeBase); } catch (_) { return false; }
        });
      }
    } catch (_) { /* invalid URL — fall through */ }
  }

  // Fallback when no hint or hint didn't match any tab
  if (!sfTab) sfTab = tabs.find(t => t.url && isOrgInstanceUrl(t.url));
  if (!sfTab) sfTab = tabs.find(t => t.url && isSalesforceUrl(t.url));

  // ── Step 2: build cookie URL candidates ─────────────────────────────────
  let apiOrigin = null;
  let cookieCandidates = [];

  if (sfTab) {
    const tabUrl  = new URL(sfTab.url);
    const hostname = tabUrl.hostname;
    apiOrigin = sfApiOrigin(hostname);

    // API origin FIRST so we always read the salesforce.com sid cookie, not the
    // salesforce-setup.com sid (Salesforce issues different cookie values for each
    // base domain; the setup-domain sid is invalid for the REST/Tooling API).
    // Shorter suffixes cover cases where sid is scoped to a parent domain
    // (e.g. .develop.my.salesforce.com).
    const parts = hostname.split('.');
    cookieCandidates = [...new Set([
      apiOrigin,                                                            // API origin first
      `https://${hostname}`,                                                // tab hostname second
      parts.length > 2 ? `https://${parts.slice(1).join('.')}` : null,
      parts.length > 3 ? `https://${parts.slice(2).join('.')}` : null,
      // For lightning.force.com tabs also try the my.salesforce.com sibling
      hostname.includes('.lightning.force.com')
        ? `https://${hostname.replace('.lightning.force.com', '.my.salesforce.com')}`
        : null
    ].filter(Boolean))];
  }

  // ── Step 3: try direct URL-based cookie lookup ───────────────────────────
  // IMPORTANT: use getAll() not get() here.
  // chrome.cookies.get() returns the earliest-created matching cookie when
  // paths tie — this means a stale shared-domain cookie (e.g. another org's
  // sid scoped to .develop.my.salesforce.com) beats the fresher org-specific
  // cookie even when querying for a completely different org's URL.
  // getAll() lets us sort by domain length so the most-specific (longest)
  // domain cookie wins — that's always the correct org's session.
  let sid = null;
  for (const url of cookieCandidates) {
    try {
      const cookies = await chrome.cookies.getAll({ url, name: 'sid' });
      if (cookies.length > 0) {
        // Longest domain = most specific = correct org (not a shared parent)
        cookies.sort((a, b) => b.domain.length - a.domain.length);
        sid = cookies[0].value;
        break;
      }
    } catch (_) {}
  }

  // ── Step 4: full cookie scan fallback ───────────────────────────────────
  // Works even when the tab URL wasn't visible (tab.url undefined) or the
  // direct URL lookup missed due to cookie domain scoping. Reads all 'sid'
  // cookies accessible via host_permissions (no extra permission needed).
  if (!sid) {
    try {
      const allSidCookies = await chrome.cookies.getAll({ name: 'sid' });
      // Prefer cookies from known org-instance domains, fall back to any SF domain
      const sfCookie =
        allSidCookies.find(c => SF_ORG_PATTERNS.some(p => c.domain.includes(p.replace(/^\./, '')))) ||
        allSidCookies.find(c => SF_URL_PATTERNS.some(p => c.domain.includes(p.replace(/^\./, ''))));

      if (sfCookie?.value) {
        sid = sfCookie.value;
        // If we don't yet have an API origin, derive one from the cookie's domain
        if (!apiOrigin) {
          apiOrigin = sfApiOrigin(sfCookie.domain.replace(/^\./, ''));
        }
      }
    } catch (_) {}
  }

  if (!sid || !apiOrigin) return { sid: null, orgUrl: null };
  return { sid, orgUrl: apiOrigin };
}

// ── Passive session recovery via cookie change ────────────────────────────────
// When the user manually refreshes their Salesforce tab (or Salesforce rotates
// the session cookie on its own), we pick up the new `sid` here and notify the
// popup so it can reconnect silently — no tab reload ever triggered by us.
chrome.cookies.onChanged.addListener((changeInfo) => {
  if (changeInfo.removed) return;                        // only care about new/updated cookies
  if (changeInfo.cookie.name !== 'sid') return;          // only the session cookie
  const domain = changeInfo.cookie.domain.replace(/^\./, '');
  if (!isSalesforceUrl(`https://${domain}/`)) return;   // only SF domains
  // Broadcast to all extension pages (popup, studio, etc.)
  chrome.runtime.sendMessage({ type: 'SF_SESSION_REFRESHED', domain }).catch(() => {});
});

