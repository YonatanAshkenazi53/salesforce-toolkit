// Renders the RESULT of a real run (the top of the Deploy page's run log) with the REAL functions and the REAL
// stylesheet into a static page at the repo root (so studio.css resolves), for a screenshot without an org.
//   node scripts/dev/run-result-preview.mjs [partial|clean|stopped] [dark]   → _preview_run_result.html
// The same replayed run as test/run-result-1211.test.mjs: no browser is started and no org is touched.
import vm from 'node:vm';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const src = f => readFileSync(ROOT + f, 'utf8');
function grab(file, name) { const s = src(file); const m = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(s); if (!m) throw new Error(name); return s.slice(m.index, s.indexOf('\n}', m.index) + 2); }
const [kind, dark] = [process.argv[2] || 'partial', process.argv.includes('dark')];

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SRC = 'https://npc.my.salesforce.com', TGT = 'https://npc2.my.salesforce.com';
const ctx = { console, Set, Map, Object, Number, String, Array, JSON, Math, Promise, esc,
  orgLabel: u => String(u).replace(/^https?:\/\//, '').split('.')[0], window: {}, _recRefusedShown: new Set(),
  _reconcileProfile: { sourceOrg: SRC, targetOrg: TGT } };
vm.createContext(ctx);
for (const n of ['sftkUnescapeSf', 'sftkRefusalSource', 'sftkRefusalFix', 'sftkRefuseAllHtml', 'sftkProbePauseNote', 'sftkRunRefusalTodo', 'sftkRunResult', '_recRunResultHtml',
  'sftkRunRecsAdd', 'sftkRunDrawers', '_recRunDrawersHtml', '_recLogRefused']) vm.runInContext(grab('studio-reconcile.js', n), ctx);
vm.runInContext('async function _recRulesFor() { return [{ name: "Phone_Required", message: "A phone number is required." }]; }', ctx);

const row = (text, cls = '') => ({ text, cls: `ds-prog-row ${cls}` });
const RUNS = {
  partial: {
    status: 'partial', headline: '⚠ Finished with errors: 112 record(s) written, 5 failed. History has this run with its restore point — ↩ Roll back there takes back what it wrote.',
    summary: {
      Account: { inserted: 38, insertedFailed: 2, updated: 11, updatedFailed: 1,
        failedSourceIds: [{ id: '001000000000001AAA', label: 'Negev Solar', error: 'A phone number is required.', code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION' }, { id: '001000000000002AAA', label: 'Carmel Wines', error: 'A phone number is required.', code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION' }],
        failedRecords: [{ id: '001000000000009AAA', label: 'Galil Dairy', error: 'accepted by Salesforce, but the org still shows a different value' }] },
      Contact: { inserted: 60, insertedFailed: 2, relinked: 3,
        failedSourceIds: [{ id: '003000000000001AAA', label: 'Noa Levi', error: 'Use one of these records?', code: 'DUPLICATES_DETECTED' }, { id: '003000000000002AAA', label: 'Omer Katz', error: 'Required fields are missing: [LastName]', code: 'REQUIRED_FIELD_MISSING' }] } },
    log: [row('⏸ Switching off 2 validation rule(s) in npc2…'), row('✅ 2 validation rule(s) switched off — verified by re-reading the org; they go back on as soon as the writes end'),
      row('⬆ Pushing 40 Account + 62 child record(s) to target…'), row('⚠ Inserted 38 Account, 2 failed', 'ds-prog-err'), row('  ⚠ Contact: 60 created, 2 failed', 'ds-prog-err'),
      row('🧠 98 new record(s) remembered with the source record each one came from — the next scan recognises them whatever their values are. Kept with this deployment, on this computer.'),
      row('🪪 Account, Contact: each new record carries its source record\'s Id in SFTK_Source_Id__c, so it is recognised from any computer.'),
      row('⇄ Relinking 5 Contact in target…'), row('✅ Relinked 3 Contact, 2 skipped (no parent in target)'), row('✏ Updating 12 drifted record(s) in target…'), row('⚠ Updated 11, 1 failed', 'ds-prog-err'),
      row('⚠ ⚠ Contact: 4 lookup value(s) left empty (ReportsToId) — the Contact record they point at is neither in the target nor created by this run. Deploy it first, or widen this deployment to include it.', 'ds-prog-warn'),
      row('▶ Switching 2 validation rule(s) back on…'), row('⚠ 1 back on; NOT: Phone_Required (Account) — the Deploy page lists them with a button', 'ds-prog-err'),
      row('✅ Dry run and real run agree: this run did what the dry run of the same selection said it would.')],
    engine: ['insert: ℹ Account: 🔗 these lookups are filled by finding the record with the same Name in the target: ParentId, OwnerId. To leave one empty, choose 🚫 Set null for it in Lookup Resolution.',
      'insert: ℹ Account.ParentId: 9/10 lookups resolved via Account.Name in the target — the other 1 are inserted with an empty ParentId and connected after insert if this run creates the Account they point at',
      'insert: ℹ Account: 🎭 data blending: 80 value(s) written disguised, 3 left empty, 1 set to a fixed value. The same value is disguised the same way on every run from this PC.',
      'insert: ℹ Contact: 🎭 data blending: 1,240 value(s) written disguised. The same value is disguised the same way on every run from this PC.',
      'insert: ℹ Account: written 50 at a time (this deployment\'s batch size): 1 request(s) to Salesforce instead of 1.',
      'insert: ℹ 🔎 Account: PII audit after the write — 38 record(s) read back, 190 value(s) in 5 text field(s): nothing that looks like an e-mail, a phone, a card, an IBAN, an SSN or an Israeli ID outside the blended fields.',
      'insert: ℹ Contact: 3 Person Account contact(s) left out — Salesforce creates that Contact together with the Person Account and refuses a second one.',
      'update: ℹ 🎭 data blending: 20 value(s) written disguised, 0 left empty'] },
  clean: { status: 'success', headline: '✅ Deploy complete: 45 record(s) written.',
    summary: { Account: { inserted: 5, updated: 2 }, Contact: { inserted: 26, overwritten: 12 } },
    log: [row('⬆ Pushing 5 Account + 26 child record(s) to target…'), row('✅ Inserted 5 Account'), row('  ✅ Contact: 26 created'), row('🧠 31 new record(s) remembered with the source record each one came from — the next scan recognises them whatever their values are. Kept with this deployment, on this computer.'),
      row('🪪 Account, Contact: npc2 has no SFTK_Source_Id__c field there, so the pairing lives in this deployment\'s memory only. To keep it in the org: Identity… on the Deploy page — create the field, then Stamp.'),
      row('✏ Updating 2 drifted record(s) in target…'), row('✅ Updated 2'), row('✅ Transfer complete — refreshing state…')],
    engine: ['insert: ℹ Contact: 🔗 these lookups are filled by finding the record with the same Name in the target: AccountId. To leave one empty, choose 🚫 Set null for it in Lookup Resolution.', 'insert: ℹ Contact: 🎭 data blending: 104 value(s) written disguised. The same value is disguised the same way on every run from this PC.'] },
  stopped: { status: 'partial', stopped: 'network', headline: '⚠ Stopped — the connection to Salesforce dropped: 38 record(s) written. History has this run with its restore point — ↩ Roll back there takes back what it wrote. Once the connection is back, ▶ Continue from History re-ticks the records this run did not reach.',
    summary: { Account: { inserted: 38 }, Contact: { inserted: 0, unconfirmed: 62, writeError: 'The connection to Salesforce dropped' } },
    log: [row('⬆ Pushing 38 Account + 62 child record(s) to target…'), row('✅ Inserted 38 Account'), row('❌ Push failed: The connection to Salesforce dropped — check your network', 'ds-prog-err')],
    engine: [] },
};
const run = RUNS[kind] || RUNS.partial;

// the cards the run log already holds for its refused inserts (drawn by the page's own function)
const cards = [];
const log = () => {}; log.html = (h, cls) => cards.push(`<div class="ds-prog-row ds-prog-block ${cls}">${h}</div>`);
ctx.__log = log; ctx.__summary = run.summary;
await vm.runInContext('_recLogRefused(__log, __summary, false, { sid: "x", orgUrl: "t" })', ctx);

ctx.__entry = { status: run.status, ...(run.stopped ? { stopped: run.stopped } : {}), summary: run.summary };
ctx.__lines = [...run.log, ...run.engine]; ctx.__head = run.headline;
const res = vm.runInContext('sftkRunResult(__entry, __lines, { headline: __head })', ctx);
ctx.__res = res; ctx.__tgt = TGT; ctx.__src = SRC;
const recs = (o, k) => (o[k] || []).map(x => ({ id: x.id, label: x.label, error: x.error }));
ctx.__counts = Object.fromEntries(Object.entries(run.summary).map(([o, s]) => [o, { created: s.inserted || 0, updated: (s.updated || 0) + (s.overwritten || 0), failed: (s.insertedFailed || 0) + (s.updatedFailed || 0) }]));
ctx.__map = {};
for (const [o, s] of Object.entries(run.summary)) { ctx.__o = o; ctx.__f = recs(s, 'failedSourceIds'); vm.runInContext('sftkRunRecsAdd(__map, __o, "failed", __f, { side: "src" })', ctx); }
const drawers = vm.runInContext('_recRunDrawersHtml(sftkRunDrawers(__map, __counts), __tgt, __src)', ctx);
const table = vm.runInContext('_recRunResultHtml(__res, "table")', ctx), body = vm.runInContext('_recRunResultHtml(__res, "notes")', ctx);
const fixN = cards.filter(c => c.includes('data-refuse-fix=')).length;
ctx.__fixN = fixN;
const why = cards.length ? `<div class="ds-prog-verdict-why"><span>${cards.length === 1 ? 'Why:' : `Why — ${cards.length} reasons:`}</span>${vm.runInContext('sftkRefuseAllHtml(__fixN)', ctx)}</div>${cards.join('')}` : '';
const tone = res.verdict.tone;
const steps = `<details class="ds-prog-steps"${res.openSteps ? ' open' : ''}><summary>Step by step: what the run did, and the engine's notes</summary>${run.log.map(l => `<div class="${l.cls}">${esc(l.text)}</div>`).join('')}`
  + (run.engine.length ? `<details class="ds-prog-notes"><summary>Notes of the engine (${run.engine.length}): lookups, skipped fields, data blending</summary>${run.engine.map(t => `<div class="ds-prog-row ds-prog-note">  ℹ ${esc(t.replace(/^[\w-]+(?: \w+)?: ℹ\s*/, ''))}</div>`).join('')}</details>` : '') + '</details>';
writeFileSync(ROOT + '_preview_run_result.html', `<!doctype html><html${dark ? ' class="ds-dark"' : ''}><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="studio.css"></head>
<body class="${dark ? 'sftk-dark dark' : ''}"><div id="app"><div class="ds-layout" style="display:flex"><main class="ds-main" id="dsMain" style="flex:1"><div class="ds-dep-page"><div id="dsRecProgress" class="ds-rec-progress">
<div class="ds-prog-verdict ds-prog-verdict-${tone}"><div class="ds-prog-verdict-hd">${esc(res.verdict.text)}</div>${table}${drawers}${body}${why}</div>${steps}</div></div></main></div></div></body></html>`);
console.log(`preview written: ${ROOT}_preview_run_result.html (${kind}${dark ? ', dark' : ''}) — ${res.rows.length} row(s), ${res.cards.length} card(s), ${res.facts.length} fact(s), steps ${res.openSteps ? 'open' : 'closed'}`);
