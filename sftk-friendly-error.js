// ── Friendly error translation (shared: popup + Data Studio) ─────────────────
// Turns raw run-error strings ("update: contact: Email: invalid email address:
// b.levy@expressl&amp;t.net") into { kind, type, phase, object, message, hint,
// fields, raw } so the UI can render plain language with the raw text kept
// for copy/paste. Top-level functions so test/extract.mjs can unit-test them.

// Decode the handful of HTML entities that show up in org data that was
// HTML-escaped by an earlier bad copy (the "expressl&amp;t.net" emails).
function sftkDecodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

// PURE. The words Salesforce answers with, without the two signs the run's own lines use as marks (ℹ note, ⚠ warning):
// a validation rule whose message opens with one was read as a note, not as a failure (hunt 2026-12-19).
function sftkOrgWords(m) {
  return String(m == null ? '' : m).replace(/[ℹ⚠]\uFE0F?\s*/g, '').trim();
}

// opts.where — the screen asking (2026-11-14). 'field-cleaner': a field the
// user picked from the org's own metadata can only be "missing" from a data
// query because the running user has no field-level access to it, so the
// Data Studio "stale field mapping" hint would point at a screen that does
// not exist there.
function sftkFriendlyError(raw, opts) {
  // Phase prefixes our run composers prepend ("update: …", "push: …").
  // Inside the function so test extraction gets a self-contained unit.
  const SFTK_ERR_PHASES = {
    push:    'inserting into the target',
    insert:  'inserting into the target',
    update:  'updating target records',
    updsrc:  'updating source records',
    delete:  'deleting from the target',
    pull:    'copying into the source',
    relink:  'relinking lookups',
    connect: 'reconnecting children',
    scan:    'scanning',
    'dry-run': 'validating',
  };
  let s = String(raw ?? '').trim();
  // Notes are ⚠-marked by the composers — but DISCLOSURE lines (🔗 hand-pick
  // counts, 📎 file stats, ℹ anything) are good news, and rendering them
  // with a red ✗ made a fully successful run read as broken (user
  // 2026-08-10: "I have these two errors, but when i go back to reconcile
  // i see nothing" — because nothing was wrong).
  // A files line that says a copy FAILED is not a disclosure (hunt 2026-12-19: a run that copied no file read as a success).
  const filesFailed = /📎[^]*?(files pass failed|NOT copied|link failed|" failed:)/.test(s) && !/[⚠ℹ]/.test(s);
  const kind = !filesFailed && (s.includes('⚠') || s.includes('🔗') || s.includes('📎') || s.includes('ℹ')
    || /hand-pick/i.test(s)) ? 'note' : 'error';
  s = s.replace(/^[⚠❌✖✕x]\s*/i, '').trim();

  // "(×17)" duplicate-count suffix — preserve, strip for parsing.
  let count = 1;
  const xm = s.match(/\s*\(×(\d+)\)\s*$/);
  if (xm) { count = parseInt(xm[1], 10); s = s.slice(0, xm.index).trim(); }

  // Leading phase prefix.
  let phase = null;
  const pm = s.match(/^(push|insert|update|updSrc|delete|pull|relink|connect|scan|dry-run)\s*:\s*/i);
  if (pm) { phase = SFTK_ERR_PHASES[pm[1].toLowerCase()] || pm[1]; s = s.slice(pm[0].length); }
  s = s.replace(/^[⚠❌]\s*/, '').trim();   // composers sometimes double-mark

  // Leading object token ("contact: …") — a single lowercase-ish word followed
  // by a colon that is NOT itself a field-error prefix like "Email:".
  let object = null;
  const om = s.match(/^([A-Za-z0-9_]+__c|[a-z][a-z0-9_]*)\s*:\s+/);
  if (om) { object = om[1]; s = s.slice(om[0].length); }

  const out = { kind, type: 'generic', phase, object, message: s, hint: null, fields: null, count, raw: String(raw) };

  // ── Structured note: skipped mapped fields ────────────────────────────────
  let m = s.match(/skipped \d+ mapped field\(?s?\)? that no longer exist[^:]*:\s*(.+?)(?:\s+—\s+open.*)?$/i);
  if (m) {
    out.type = 'skipped-fields';
    out.fields = m[1].split(/,\s*/).map(f => ({ field: f.trim(), reason: 'no longer exists in the source org' }));
    out.message = `${out.fields.length} mapped field${out.fields.length !== 1 ? 's' : ''} skipped — deleted from the source org`;
    out.hint = 'Open ✏ Edit → Fields & mapping and remove the stale entries (🧹 button).';
    return out;
  }
  m = s.match(/skipped \d+ mapped field\(?s?\)? the target org can'?t accept:\s*(.+?)(?:\s+—\s+open.*)?$/i);
  if (m) {
    out.type = 'skipped-fields';
    out.fields = m[1].split(/,\s*(?=[A-Za-z0-9_]+\s*→)/).map(pair => {
      const pm2 = pair.match(/^(.+?)\s*→\s*(.+?)\s*\((.+)\)\s*$/);
      return pm2
        ? { field: pm2[1].trim() === pm2[2].trim() ? pm2[1].trim() : `${pm2[1].trim()} → ${pm2[2].trim()}`, reason: pm2[3].trim() }
        : { field: pair.trim(), reason: '' };
    });
    out.message = `${out.fields.length} mapped field${out.fields.length !== 1 ? 's' : ''} skipped — the target org can't accept them`;
    out.hint = 'These columns were left out for every record (State/Country picklist fields only exist where that feature is enabled; read-only fields can never be written). Open ✏ Edit → Fields & mapping to tidy the list.';
    return out;
  }

  // ── Field-level failures ──────────────────────────────────────────────────
  m = s.match(/^([A-Za-z0-9_]+)\s*:\s*invalid email address:\s*(.+)$/i) || s.match(/invalid email address:\s*(.+)$/i);
  if (m) {
    const val = m[2] || m[1];
    out.type = 'bad-value';
    out.message = `Email "${val}" isn't a valid address, so Salesforce rejected the whole record`;
    if (/&(amp|lt|gt|quot|#39);/.test(val)) {
      out.hint = `The address contains HTML-escaped text ("&amp;" instead of "&") — leftover from an earlier copy. Fix the record's Email in the source org to "${sftkDecodeEntities(val)}", or exclude Email from the field mapping.`;
    } else {
      out.hint = 'Fix the address on the source record, or exclude Email from the field mapping.';
    }
    return out;
  }
  m = s.match(/No such column '([^']+)'/i);
  if (m) {
    out.type = 'missing-field';
    out.message = `Field ${m[1]} doesn't exist ${/target/i.test(s) ? 'in the target org' : 'on this object'}`;
    if (opts && opts.where === 'field-cleaner') {
      // Field Cleaner (QA 2026-11-14): the field exists (it was picked from
      // the org's metadata), so the query was refused for the running user.
      // Say what is unknown instead of guessing a count.
      out.type = 'no-field-access';
      out.message = `Your user can't read ${m[1]} — usually no field-level access to it, so nothing was counted (usage unknown, not zero)`;
      out.hint = 'Give your user Read access (Setup → Object Manager → the field → Set Field-Level Security), then pick the field again.';
      return out;
    }
    out.hint = 'Usually a stale field mapping — open ✏ Edit → Fields & mapping and remove or remap it.';
    return out;
  }
  m = s.match(/REQUIRED_FIELD_MISSING[^[]*\[([^\]]*)\]/i) || s.match(/Required fields? (?:are|is) missing:?\s*\[?([^\]]*)\]?/i);
  if (m) {
    out.type = 'required-missing';
    out.message = `Required field${m[1].includes(',') ? 's' : ''} ${m[1]} ${m[1].includes(',') ? 'are' : 'is'} empty in the target org`;
    // The MOST COMMON cause when the missing field is a lookup: the records
    // it should point at don't exist in the target yet, so name-matching
    // resolved nothing and the field landed empty (user 2026-08-09: 401
    // Step Orders failed because Procedure Definitions weren't deployed
    // first). Lead with the deploy-order fix; the mapping advice stays for
    // genuinely unmapped data fields.
    out.hint = m[1].endsWith('__c') || /Id$/.test(m[1].trim())
      ? 'If this is a lookup, the records it points at usually don\'t exist in the target yet — deploy the referenced object FIRST (parents before children), or hand-pick targets via the 🔗 panel in Transfer. For a plain data field: map it from a source field, or relax the requirement in the target.'
      : 'The target org requires these fields. Map them from a source field, or relax the requirement in the target.';
    return out;
  }
  if (/FIELD_CUSTOM_VALIDATION_EXCEPTION/i.test(s)) {
    out.type = 'validation-rule';
    const msg = s.replace(/^.*FIELD_CUSTOM_VALIDATION_EXCEPTION[,:]?\s*/i, '').replace(/:\s*\[.*\]$/, '');
    out.message = `A validation rule in the target org rejected the record${msg ? `: “${msg}”` : ''}`;
    out.hint = 'Fix the data to satisfy the rule, or temporarily deactivate the validation rule while migrating.';
    return out;
  }
  // Flow delete refused because another flow still calls it as a subflow
  // (Tooling DELETE on Flow, live 2026-09-23).
  if (/DEPENDENCY_EXISTS/i.test(s) && /subflow element/i.test(s)) {
    const m2 = s.match(/following flows?:\s*([^."]+)/i);
    const callers = m2 ? m2[1].split(/\s*,\s*/).map(x => x.trim()).filter(Boolean) : [];
    out.type = 'flow-subflow-ref';
    out.message = `Salesforce refuses to delete this flow: ${callers.length ? `${callers.length === 1 ? 'another flow still calls it as a subflow' : `${callers.length} flows still call it as a subflow`} (${callers.join(', ')})` : 'another flow still calls it as a subflow'}`;
    out.hint = 'Delete or change those calling flows first — in the delete dialog, tick them under "Also delete" and they go before this one.';
    return out;
  }
  // Flow version delete refused by a paused / failed interview (Tooling
  // DELETE on Flow, live 2026-09-22). The raw text repeats itself per interview.
  if (/DEPENDENCY_EXISTS/i.test(s) && /flow interview/i.test(s)) {
    const ids = [...new Set((s.match(/Flow Interview - [0-9A-Za-z]{15,18}/g) || []).map(x => x.replace(/^Flow Interview - /, '')))];
    out.type = 'flow-interview';
    out.message = `Salesforce refuses to delete this flow version: ${ids.length || 'a'} paused or failed flow interview${ids.length === 1 ? '' : 's'} still reference${ids.length === 1 ? 's' : ''} it${ids.length ? ` (${ids.join(', ')})` : ''}`;
    out.hint = 'Delete those interviews first (Setup → Paused And Failed Flow Interviews), then try again.';
    return out;
  }
  // "sObject type 'X' is not supported" — the org has no such object (a
  // deployment built for another org, re-pointed by the ring crown — user
  // 2026-09-30, the toast quoted Salesforce's WSDL advice).
  m = s.match(/sObject type '([^']+)' is not supported/i);
  if (m) {
    out.type = 'missing-object';
    out.object = m[1];
    out.message = `This org has no object named ${m[1]}`;
    out.hint = 'This deployment was built for an org that has it. Check the API name on the deployment, or point it at an org that has the object.';
    return out;
  }
  if (/DUPLICATES_DETECTED|Use one of these records\?/i.test(s)) {
    out.type = 'duplicate';
    out.message = 'A duplicate rule in the target org flagged this record and blocked the write';
    out.hint = 'These are copies of existing records — tick "bypass duplicate rules" under Options next to ▶ Deploy (or the rule itself in the Automation list) and run again, or relax the rule in the target for the migration. Bypass passes a rule set to Alert; a rule set to Block cannot be passed by any API — if Bypass was already on, that is the rule you are facing.';
    return out;
  }
  if (/INSUFFICIENT_ACCESS/i.test(s)) {
    out.type = 'permission';
    out.message = 'Your user doesn\'t have permission for this write in the target org';
    out.hint = 'Check object/field permissions (and sharing rules for cross-reference records) for your user.';
    return out;
  }
  if (/INVALID_CROSS_REFERENCE_KEY/i.test(s)) {
    out.type = 'bad-lookup';
    out.message = 'A lookup on the record points at something that doesn\'t exist in the target org';
    out.hint = 'Transfer the parent records first (child-first order handles this), or clear the lookup from the mapping.';
    return out;
  }
  m = s.match(/STRING_TOO_LONG[,:]?\s*(.*?)(?::\s*\[([^\]]*)\])?$/i);
  if (m) {
    out.type = 'bad-value';
    out.message = `A value is too long for its target field${m[2] ? ` (${m[2]})` : ''}`;
    out.hint = 'The target field is shorter than the source field — shorten the data or widen the target field.';
    return out;
  }
  if (/UNABLE_TO_LOCK_ROW/i.test(s)) {
    out.type = 'transient';
    out.message = 'The record was locked by another operation in the target org';
    out.hint = 'Transient — ↻ Retry failed usually succeeds.';
    return out;
  }
  if (/CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY/i.test(s)) {
    out.type = 'automation';
    const tail = s.replace(/^.*CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY[,:]?\s*/i, '');
    out.message = `An automation (trigger or flow) in the target org failed while saving${tail ? `: ${tail}` : ''}`;
    out.hint = 'The failure is inside the target org\'s own automation — check its flows/triggers for this object.';
    return out;
  }
  // A dropped network and the org's daily API allowance (QA 2026-11-14): with
  // no mapping, the raw "Failed to fetch" / "TotalRequests Limit exceeded"
  // landed in the popup's session banner next to the Connect form, sending
  // the user to reconnect when the session was fine. Name the real cause.
  // REQUEST_LIMIT_EXCEEDED is ONE code for several limits (2026-11-15): the concurrent ones (ConcurrentRequests,
  // ConcurrentPerOrgLongTxn) clear in seconds, and the bare code was read as the daily allowance with a 24-hour
  // wait. Only "TotalRequests" is the daily one; the bare code names no limit, so its text claims none.
  if (/Concurrent\w*\b.*Limit exceeded/i.test(s)) {
    out.type = 'api-busy';
    out.message = 'Too many requests are running in this org at once';
    out.hint = 'This clears in moments — try again shortly. Your session is fine; reconnecting will not help.';
    return out;
  }
  if (/TotalRequests Limit exceeded/i.test(s)) {
    out.type = 'api-limit';
    out.message = 'This org has used its daily API calls';
    out.hint = 'Salesforce frees calls up again over the next 24 hours — try again later. Your session is fine; reconnecting will not help.';
    return out;
  }
  if (/REQUEST_LIMIT_EXCEEDED/i.test(s)) {
    out.type = 'api-limit';
    out.message = 'An API limit of this org was hit';
    out.hint = 'Try again shortly. Your session is fine; reconnecting will not help.';
    return out;
  }
  // 2026-12-02: a request Salesforce did not answer came out raw, with the request's address in it ("Request
  // timed out after 30 s — URL: https://…/tooling/sobjects/Flow/301…"). The address helps nobody on the screen.
  {
    const tm = /Request timed out after (\d+) ?s/i.exec(s);
    if (tm) {
      out.type = 'timeout';
      out.message = `Salesforce did not answer within ${tm[1]} seconds`;
      out.hint = 'The org is slow or busy right now. A read can simply be run again; after a write, check what was written before running it again. Your session is fine; reconnecting will not help.';
      return out;
    }
  }
  // A dead org address (a deleted sandbox, a renamed My Domain) fails exactly like a dropped network, so the hint
  // names both (2026-11-15).
  if (/Failed to fetch|NetworkError when attempting to fetch|net::ERR_(INTERNET_DISCONNECTED|NETWORK_CHANGED|NAME_NOT_RESOLVED|CONNECTION_)/i.test(s)) {
    out.type = 'network';
    out.message = 'No connection to Salesforce';
    out.hint = 'Check your network — or the org address, if the org was renamed or deleted — then Retry.';
    return out;
  }
  if (/SESSION_EXPIRED|INVALID_SESSION_ID/i.test(s)) {
    out.type = 'session';
    out.message = 'The org session expired mid-run';
    out.hint = 'Open the org in a Chrome tab to refresh the session, then ↻ Retry failed.';
    return out;
  }
  return out;
}

// 2026-11-15 (live check: a dry run with the network dropped said "dry run stopped: Failed to fetch"). A run-log
// line keeps its own context ("Account: …", "dry run stopped: …"), so it cannot be replaced wholesale by the
// friendly message the way History's error rows are. This swaps only the browser's raw network token for words,
// and only when sftkFriendlyError reads the line as a network failure. Any other line comes back unchanged.
function sftkNetworkWords(raw) {
  const s = String(raw ?? '');
  if (!sftkIsNetworkError(s)) return s;
  // 2026-11-15 (second review): the browser's usual error carries TWO tokens — "Failed to fetch
  // (net::ERR_NAME_NOT_RESOLVED)" — and each was replaced, so the run log read the sentence twice. The
  // parenthesised net:: tail of a token is dropped first, and a repeat left side by side is collapsed.
  const W = 'the connection to Salesforce dropped';
  return s.replace(/TypeError:\s*(?=Failed to fetch|NetworkError)/gi, '')
    .replace(/(Failed to fetch|NetworkError when attempting to fetch(?: resource)?\.?)\s*\(\s*net::ERR_[A-Z_]+\s*\)/gi, '$1')
    .replace(/Failed to fetch|NetworkError when attempting to fetch(?: resource)?\.?|net::ERR_(?:INTERNET_DISCONNECTED|NETWORK_CHANGED|NAME_NOT_RESOLVED|CONNECTION_\w+)/gi, W)
    .replace(/(the connection to Salesforce dropped)(?:\s*[:(,—-]?\s*the connection to Salesforce dropped\)?)+/g, '$1');
}
// Is this line a network failure? One reading: the friendly classifier's.
function sftkIsNetworkError(raw) {
  try { return sftkFriendlyError(String(raw ?? '')).type === 'network'; } catch (_) { return false; }
}

if (typeof globalThis !== 'undefined') {
  globalThis.sftkFriendlyError = sftkFriendlyError;
  globalThis.sftkNetworkWords = sftkNetworkWords;
  globalThis.sftkIsNetworkError = sftkIsNetworkError;
  globalThis.sftkDecodeEntities = sftkDecodeEntities;
}
