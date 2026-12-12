// ── One write discipline ─────────────────────────────────────────────────
// Every change this extension makes to Salesforce goes through here:
//   1. write   — the request (a Tooling PATCH, a REST DELETE, a Metadata
//                deploy, a collections update…), as a function that returns
//                the background's answer ({ error } or a thrown Error on refusal);
//   2. verify  — a function that READS THE ORG AGAIN and answers
//                { ok: true|false, text?, detail? } from what it saw;
//   3. report  — the one sentence for the user, built from (2), never from (1).
//
// Why (live campaigns, September 2026): five tools reported "done" from the
// request's answer alone — a flow "switched off" (not re-read), a picklist
// value "deleted" (Salesforce had kept it inactive), a field "deprecated"
// after a partial failure, an API version "unchanged" after an in-place
// rewrite, a permission "copied" from a POST result. Each was fixed by hand
// here; this helper makes the fix the only path. test/write-discipline
// fails the build on a write that bypasses it.
//
// Loaded by popup.html and studio.html. Page-agnostic on purpose: it never
// calls the background itself, the caller hands it the two functions.
//
// Result shape:
//   { ok, accepted, verified, text, detail, raw, resent? }
//     accepted  Salesforce took the request (no error / no throw)
//     verified  the org was re-read and answered
//     ok        accepted AND verified AND the org shows the intended state
//   ok is never true without verified — a caller that shows ✅ on ok alone
//   can only be right.
// PURE. Reads the background's answer to a write Salesforce did not accept → { resent, text }. An answer marked
// `resent` is the answer to the SECOND send of the request: the first got a server error (5xx) and may still have
// been saved, so the refusal of the second does not prove that nothing changed. Example: a PATCH that switches a
// validation rule off gets HTTP 503, is sent again and gets HTTP 400 — the rule may be off already.
function sftkWriteRefusalRead(describe, r) {
  const d = String(describe || 'the change');
  const err = String((r && (r.error || r.errorMessage || r.message)) || 'the request was not accepted');
  if (r && r.resent === true) {
    return { resent: true, text: `${d}: may have gone through — check. It was sent twice: the first send got a server error with no clear answer, and Salesforce refused the second (${err}). Read it in the org: when the change is there, nothing more is needed; when it is not, run this again.` };
  }
  return { resent: false, text: `${d}: refused — ${err}` };
}

async function _sftkWriteVerifiedCore(spec) {
  const describe = String((spec && spec.describe) || 'the change');
  const out = { ok: false, accepted: false, verified: false, text: '', detail: null, raw: null };
  if (!spec || typeof spec.write !== 'function') {
    out.text = `${describe}: nothing was written — no write function was given`;
    return out;
  }
  let r;
  try {
    r = await spec.write();
  } catch (e) {
    out.raw = e;
    out.text = `${describe}: refused — ${(e && e.message) || String(e)}`;
    return out;
  }
  if (r && typeof r === 'object' && r.error) {
    out.raw = r;
    // 2026-12-02 (owner's screenshot, a slow org: an edited validation rule "was sent and Salesforce is still running
    // the deploy" — the deploy had ended in two seconds; the status reads had not answered). A write that was
    // SUBMITTED and whose end was not seen is not a refusal, and it is not "still running" either: the org is
    // asked. When it holds the change, the write is done.
    if (r.submitted === true && typeof spec.verify === 'function') {
      let v = null;
      try { v = await spec.verify(r); } catch (_) { v = null; }
      if (v && v.ok === true) {
        out.accepted = true; out.verified = true; out.ok = true;
        out.detail = v.detail === undefined ? null : v.detail;
        out.text = v.text ? String(v.text) : `${describe} — the end of the deploy could not be followed, and the org holds the change: verified by re-reading the org`;
        return out;
      }
      out.text = `${describe}: sent, and its result could not be read (${String(r.error)}) — the org does not show the change yet`;
      return out;
    }
    // sent twice (a re-send after a 5xx) and refused the second time: not a plain refusal
    if (r.resent === true && typeof sftkWriteRefusalRead === 'function') {
      // the org is asked, like for a submitted deploy: when it holds the change the first send was saved, and the
      // write is done (and keeps its restore point in History); when it clearly does not, this is a refusal
      let v = null;
      if (typeof spec.verify === 'function') { try { v = await spec.verify(r); } catch (_) { v = null; } }
      if (v && v.ok === true) {
        out.accepted = true; out.verified = true; out.ok = true;
        out.detail = v.detail === undefined ? null : v.detail;
        out.text = `${describe} — sent twice (the first send got a server error, and Salesforce refused the second), and the org holds the change: verified by re-reading the org`;
        return out;
      }
      if (v && v.ok === false) {
        out.text = `${describe}: refused — ${String(r.error)}. It was sent twice (the first send got a server error), and the org, read again, does not show the change: fix what the refusal names, then run this again.`;
        return out;
      }
      out.resent = true;
      out.text = sftkWriteRefusalRead(describe, r).text;
      return out;
    }
    out.text = `${describe}: refused — ${String(r.error)}`;
    return out;
  }
  if (r && typeof r === 'object' && r.success === false) {
    out.raw = r;
    out.text = `${describe}: refused — ${String(r.errorMessage || r.message || 'the request was not accepted')}`;
    return out;
  }
  out.accepted = true;
  out.raw = r;
  if (typeof spec.verify !== 'function') {
    // Allowed only with a stated reason (e.g. Salesforce offers no read for
    // this object). The sentence says what the user must know.
    const why = spec.noVerify ? ` (${String(spec.noVerify)})` : '';
    out.text = `${describe}: accepted by Salesforce — not re-read${why}`;
    return out;
  }
  let v;
  try {
    v = await spec.verify(r);
  } catch (e) {
    out.text = `${describe}: accepted by Salesforce, but the org could not be re-read to confirm it (${(e && e.message) || String(e)}) — treat this as unverified`;
    return out;
  }
  if (!v || typeof v.ok !== 'boolean') {
    out.text = `${describe}: accepted by Salesforce, but the check gave no answer — treat this as unverified`;
    return out;
  }
  out.verified = true;
  out.ok = v.ok;
  out.detail = v.detail === undefined ? null : v.detail;
  out.text = v.text
    ? String(v.text)
    : (v.ok
        ? `${describe} — verified by re-reading the org`
        : `${describe}: accepted by Salesforce, but the org still shows the old state`);
  return out;
}

// Phase 3 — every write reaches History: `journal` (from sftkHistoryBegin)
// receives this write's verdict, so the entry says what was written and
// what the org showed afterwards. test/history-discipline fails the build
// on a write that names no journal (or marks `// history-by:`).
async function sftkWriteVerified(spec) {
  const out = await _sftkWriteVerifiedCore(spec);
  if (spec && spec.journal && typeof sftkHistoryNote === 'function') sftkHistoryNote(spec.journal, out, spec.describe);
  return out;
}

// PURE. Run `worker(item, index)` over `items`, at most `limit` at a time (default 4). → an array aligned with
// items: { value } when the worker answered, { error } when it threw — one failure never stops the others.
// opts.lockOf(item, index) → a key, an array of keys, or nothing: two items that share a key are never in flight
// together (two validation rules of one object go one after the other; rules of two objects go side by side).
// The key '*' means alone: that item starts only when nothing is in flight, and nothing starts while it runs.
// Items start in input order, except that an item whose key is held waits while later free ones go ahead.
function sftkRunBounded(items, worker, opts) {
  const list = Array.isArray(items) ? items : [];
  const limit = Math.max(1, Math.floor(Number(opts && opts.limit) || 4));
  const keys = list.map((it, i) => {
    let k = null;
    try { k = opts && typeof opts.lockOf === 'function' ? opts.lockOf(it, i) : null; } catch (_) { k = '*'; }   // no key could be read: alone is the safe side
    return (Array.isArray(k) ? k : [k]).filter(x => x !== null && x !== undefined && x !== '').map(String);
  });
  const out = new Array(list.length), started = new Array(list.length).fill(false), held = new Set();
  let active = 0, left = list.length, alone = false;
  return new Promise(resolve => {
    if (!left) { resolve(out); return; }
    const end = (i, res) => {
      out[i] = res; active--; left--;
      for (const k of keys[i]) held.delete(k);
      if (keys[i].includes('*')) alone = false;
      if (!left) resolve(out); else pump();
    };
    const pump = () => {
      for (let i = 0; i < list.length && active < limit && !alone; i++) {
        if (started[i]) continue;
        const solo = keys[i].includes('*');
        // an item that must go alone and is next in line holds the later ones back, so it is not overtaken for ever
        if (solo) { if (active > 0) break; } else if (keys[i].some(k => held.has(k))) continue;
        started[i] = true; active++;
        for (const k of keys[i]) held.add(k);
        if (solo) alone = true;
        let p;
        try { p = Promise.resolve(worker(list[i], i)); } catch (e) { p = Promise.reject(e); }
        p.then(value => end(i, { value }), error => end(i, { error }));
      }
    };
    pump();
  });
}

// PURE. Does this refusal say Salesforce was busy with another setup change (a lock), not that the change is wrong?
// Such a refusal switched nothing; the same request sent alone is expected to pass.
function sftkWriteLockRefusal(text) {
  return /UNABLE_TO_LOCK_ROW|ORG_ADMIN_LOCKED|admin operation already in progress|lock your organization|unable to obtain exclusive access/i.test(String(text || ''));
}

// Many writes in one go (one org, several records): the same discipline per
// item, one summary. items: [{ describe, write, verify, noVerify }].
// Returns { results, ok, accepted, verified, failed, text }.
// opts.verifyAll(results) — ONE re-read for the whole batch (one query for
// fifty flows instead of fifty): it returns an array aligned with items of
// { ok, text?, detail? } (or null for "could not check"); items then carry
// no verify of their own.
// opts.concurrency (a number above 1) — the writes go out that many at a time instead of one after the other
// (sftkRunBounded; results stay in input order, one refusal does not stop the others), and opts.lockOf(item, index)
// names what must not be written together. A write refused because Salesforce was locked by another one is sent
// once more, alone, after the pass. Without it — and with stopOnRefusal — the writes go one after the other.
async function sftkWriteVerifiedAll(items, opts) {
  const list = Array.isArray(items) ? items : [];
  const results = [];
  const batched = opts && typeof opts.verifyAll === 'function';
  const specOf = it => (batched ? { describe: it.describe, write: it.write, noVerify: 'checked below for the whole batch' } : (it.journal || !(opts && opts.journal) ? it : { ...it, journal: opts.journal }));
  if (opts && Number(opts.concurrency) > 1 && !opts.stopOnRefusal && typeof sftkRunBounded === 'function') {
    // the journal hears each item once — after a lock refusal was sent again, not once per attempt
    const quiet = it => { const s = specOf(it); return batched || !s.journal ? s : { ...s, journal: null }; };
    const ran = await sftkRunBounded(list, it => sftkWriteVerified(quiet(it)), { limit: opts.concurrency, lockOf: opts.lockOf });
    ran.forEach((x, i) => results.push(x.value || { ok: false, accepted: false, verified: false, text: `${String(list[i].describe || 'the change')}: refused — ${(x.error && x.error.message) || String(x.error)}`, detail: null, raw: x.error || null }));
    for (let i = 0; i < list.length; i++) {
      if (!results[i].accepted && typeof sftkWriteLockRefusal === 'function' && sftkWriteLockRefusal(results[i].text)) results[i] = await sftkWriteVerified(quiet(list[i]));
    }
    if (!batched && typeof sftkHistoryNote === 'function') list.forEach((it, i) => { const j = specOf(it).journal; if (j) sftkHistoryNote(j, results[i], it.describe); });
  } else for (const it of list) {
    results.push(await sftkWriteVerified(specOf(it)));
    if (opts && opts.stopOnRefusal && !results[results.length - 1].accepted) break;
  }
  if (batched) {
    let verdicts = null;
    try { verdicts = await opts.verifyAll(results); } catch (e) { verdicts = { error: (e && e.message) || String(e) }; }
    results.forEach((r, i) => {
      if (!r.accepted) return;
      const d = String(list[i].describe || 'the change');
      const v = Array.isArray(verdicts) ? verdicts[i] : null;
      if (!v || typeof v.ok !== 'boolean') {
        r.text = `${d}: accepted by Salesforce, but the org could not be re-read to confirm it${verdicts && verdicts.error ? ` (${verdicts.error})` : ''} — treat this as unverified`;
        return;
      }
      r.verified = true; r.ok = v.ok; r.detail = v.detail === undefined ? null : v.detail;
      r.text = v.text ? String(v.text) : (v.ok ? `${d} — verified by re-reading the org` : `${d}: accepted by Salesforce, but the org still shows the old state`);
    });
  }
  // The journal hears each item once, after the batch verdict.
  if (batched && typeof sftkHistoryNote === 'function') results.forEach((r, i) => {
    const j = list[i].journal || (opts && opts.journal);
    if (j) sftkHistoryNote(j, r, list[i].describe);
  });
  const ok = results.filter(r => r.ok).length;
  const accepted = results.filter(r => r.accepted).length;
  const verified = results.filter(r => r.verified).length;
  const failed = results.filter(r => !r.accepted).length;
  const unverified = accepted - verified;
  const parts = [`${ok} verified`];
  if (unverified) parts.push(`${unverified} accepted but not confirmed`);
  if (accepted - ok - unverified > 0) parts.push(`${accepted - ok - unverified} accepted but the org shows otherwise`);
  if (failed) parts.push(`${failed} refused`);
  return { results, ok, accepted, verified, failed, text: `${parts.join(' · ')} of ${list.length}` };
}

if (typeof window !== 'undefined') {
  window.sftkWriteVerified = sftkWriteVerified;
  window.sftkWriteVerifiedAll = sftkWriteVerifiedAll;
  window.sftkWriteRefusalRead = sftkWriteRefusalRead;
  window.sftkRunBounded = sftkRunBounded;
  window.sftkWriteLockRefusal = sftkWriteLockRefusal;
}
