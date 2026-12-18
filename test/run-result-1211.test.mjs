// The result of a REAL run as one verdict, one table and cards (owner 2026-11-29, on the full log of a real run, some
// twenty-five lines: "all of this info is a mess no one will read it"). The dry run has its table since 2026-11-23
// and the real run its drawers and fold since 2026-12-03; this is the rest: sftkRunResult turns the run's History
// entry and its lines into { verdict, rows per object, cards each with what to do, facts }, and the step-by-step log
// opens by itself when the run did not finish.
// The log replayed below is shaped on the lines the engine and runReconcile really write (background.js diagnostics,
// studio-reconcile.js log calls). Not run live here: the page is checked by the coordinator.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const R = extractFunctions('studio-reconcile.js', ['sftkRunResult', 'sftkRunRefusalTodo', 'sftkRefusalSource', 'sftkUnescapeSf', '_recRunResultHtml']);
const REC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../studio.css', import.meta.url), 'utf8');

// the log of the run: its own lines (the page's), then the run's whole list of engine lines
const LOG = [
  { text: '⏸ Switching off 2 validation rule(s) in npc2…', cls: 'ds-prog-row ' },
  { text: '✅ 2 validation rule(s) switched off — verified by re-reading the org; they go back on as soon as the writes end', cls: 'ds-prog-row ' },
  { text: '⬆ Pushing 40 Account + 62 child record(s) to target…', cls: 'ds-prog-row ' },
  { text: '⚠ Inserted 38 Account, 2 failed', cls: 'ds-prog-row ds-prog-err' },
  { text: '  ⚠ Contact: 60 created, 2 failed', cls: 'ds-prog-row ds-prog-err' },
  { text: '🧠 98 new record(s) remembered with the source record each one came from — the next scan recognises them whatever their values are. Kept with this deployment, on this computer.', cls: 'ds-prog-row ' },
  { text: '🪪 Account, Contact: each new record carries its source record\'s Id in SFTK_Source_Id__c, so it is recognised from any computer.', cls: 'ds-prog-row ' },
  { text: '⇄ Relinking 5 Contact in target…', cls: 'ds-prog-row ' },
  { text: '✅ Relinked 3 Contact, 2 skipped (no parent in target)', cls: 'ds-prog-row ' },
  { text: '✏ Updating 12 drifted record(s) in target…', cls: 'ds-prog-row ' },
  { text: '⚠ Updated 11, 1 failed', cls: 'ds-prog-row ds-prog-err' },
  { text: '⚠ ⚠ Contact: 4 lookup value(s) left empty (ReportsToId) — the Contact record they point at is neither in the target nor created by this run. Deploy it first, or widen this deployment to include it.', cls: 'ds-prog-row ds-prog-warn' },
  { text: '▶ Switching 2 validation rule(s) back on…', cls: 'ds-prog-row ' },
  { text: '⚠ 1 back on; NOT: Phone_Required (Account) — the Deploy page lists them with a button', cls: 'ds-prog-row ds-prog-err' },
  { text: "✅ This run compared with the dry run of 14:05 (the dry run's own result stays as it was): the two agree. This run did what the dry run of the same selection said it would.", cls: 'ds-prog-row ' },
  { text: '⚠ Finished with errors: 112 record(s) written, 5 failed. History has this run with its restore point — ↩ Roll back there takes back what it wrote.', cls: 'ds-prog-row ds-prog-warn' },
  // the engine's lines, as the run keeps them (each with the step it came from)
  'insert: ℹ Account: 🔗 these lookups are filled by finding the record with the same Name in the target: ParentId, OwnerId. To leave one empty, choose 🚫 Set null for it in Lookup Resolution.',
  'insert: ℹ Account.ParentId: 9/10 lookups resolved via Account.Name in the target — the other 1 are inserted with an empty ParentId and connected after insert if this run creates the Account they point at',
  'insert: ℹ Account: 🎭 data blending: 80 value(s) written blended, 3 left empty, 1 set to a fixed value. The same value is blended the same way on every run from this PC.',
  'insert: ℹ Contact: 🎭 data blending: 1,240 value(s) written blended. The same value is blended the same way on every run from this PC.',
  'insert: ℹ Account: written 50 at a time (this deployment\'s batch size): 1 request(s) to Salesforce instead of 1.',
  'insert: ℹ 🔎 Account: PII audit after the write — 38 record(s) read back, 190 value(s) in 5 text field(s): nothing that looks like an e-mail, a phone, a card, an IBAN, an SSN or an Israeli ID outside the fields data blending covers.',
  'insert: ℹ Contact: 3 Person Account contact(s) left out — Salesforce creates that Contact together with the Person Account and refuses a second one ("Cannot select a person account"); their details travel on the Account\'s Person fields.',
  'update: ℹ 🎭 data blending: 20 value(s) written blended, 0 left empty',
  '⚠ Contact: 4 lookup value(s) left empty (ReportsToId) — the Contact record they point at is neither in the target nor created by this run. Deploy it first, or widen this deployment to include it.',
];
const ENTRY = { id: 'r1', kind: 'reconcile', status: 'partial', summary: {
  Account: { inserted: 38, insertedFailed: 2, updated: 11, updatedFailed: 1, deleted: 0, pulled: 0,
    failedSourceIds: [
      { id: '001000000000001AAA', label: 'Negev Solar', error: 'A phone number is required.', code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION' },
      { id: '001000000000002AAA', label: 'Carmel Wines', error: 'A phone number is required.', code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION' }],
    failedRecords: [{ id: '001000000000009AAA', label: 'Galil Dairy', error: 'accepted by Salesforce, but the org still shows a different value' }] },
  Contact: { inserted: 60, insertedFailed: 2, relinked: 3, relinkFailed: 0, overwritten: 0, overwrittenFailed: 0,
    failedSourceIds: [
      { id: '003000000000001AAA', label: 'Noa Levi', error: 'Use one of these records?', code: 'DUPLICATES_DETECTED' },
      { id: '003000000000002AAA', label: 'Omer Katz', error: 'Required fields are missing: [LastName]', code: 'REQUIRED_FIELD_MISSING' }] } } };

describe('sftkRunResult: a replayed run', () => {
  const r = R.sftkRunResult(ENTRY, LOG, {});
  it('the replay is about twenty-five lines', () => { expect(LOG.length).toBeGreaterThanOrEqual(24); });

  it('one row per object: inserted, updated, refused, skipped, and the total adds up', () => {
    expect(r.rows.map(x => x.obj)).toEqual(['Account', 'Contact']);
    expect(r.rows[0]).toMatchObject({ inserted: 38, updated: 11, refused: 3, skipped: 0 });
    expect(r.rows[1]).toMatchObject({ inserted: 60, updated: 0, refused: 2, skipped: 5 });
    expect(r.total).toEqual({ inserted: 98, updated: 11, refused: 5, skipped: 5 });
  });
  it('the last cell of a row says what else happened and why a record was skipped', () => {
    expect(r.rows[1].why).toEqual(['3 relinked', '2 skipped: no parent in the target', '3 skipped: written with their Person Account']);
    expect(r.rows[0].why).toEqual([]);
  });

  it('the verdict: partial is a warning, the run finished, the fold stays closed', () => {
    expect(r.verdict).toMatchObject({ tone: 'warn', finished: true });
    expect(r.verdict.text).toBe('Finished with errors: 112 record(s) written, 5 failed, 5 skipped. The reasons are below, each with what to do.');
    expect(r.openSteps).toBe(false);
  });
  it('the words the run already ends on are kept when given', () => {
    expect(R.sftkRunResult(ENTRY, LOG, { headline: '⚠ Finished with errors: 112 record(s) written, 5 failed.' }).verdict.text).toBe('⚠ Finished with errors: 112 record(s) written, 5 failed.');
  });

  it('every reason is a card, and every card says what to do', () => {
    expect(r.cards.length).toBe(6);
    for (const c of r.cards) { expect(c.title).toBeTruthy(); expect(c.todo).toMatch(/^What to do: /); }
  });
  it('two records refused for one message are one card', () => {
    const c = r.cards.find(x => x.kind === 'refused' && x.obj === 'Account' && x.op === 'Insert');
    expect(c.n).toBe(2);
    expect(c.names).toEqual(['Negev Solar', 'Carmel Wines']);
    expect(c.message).toBe('A phone number is required.');
    expect(c.shown).toBe(true);   // the log already holds the card of a refused insert
  });
  it('a duplicate rule: the card never offers to switch the rule off', () => {
    const c = r.cards.find(x => /duplicate rule/.test(x.title));
    expect(c.title).toBe('1 Contact was refused by a duplicate rule');
    expect(c.todo).toContain('The rule itself is never switched off.');
    expect(c.todo).toContain('a rule set to Block never does');
  });
  it('a required field names the field', () => {
    const c = r.cards.find(x => /required field/.test(x.title));
    expect(c.title).toBe('1 Contact was refused by a required field that is empty: LastName');
    expect(c.todo).toContain('fill LastName in the source record');
  });
  it('an update the org did not keep is a card of its own, drawn by the result', () => {
    const c = r.cards.find(x => x.op === 'Update');
    expect(c).toMatchObject({ obj: 'Account', n: 1, shown: false });
    expect(c.title).toBe('1 Account written, and the org still shows another value');
    expect(c.todo).toContain('Scan again');
  });
  it('lookups left empty: said by the log and by the engine list, one card', () => {
    const cs = r.cards.filter(x => x.kind === 'lookup');
    expect(cs.length).toBe(1);
    expect(cs[0].title).toBe('4 Contact lookup value(s) left empty (ReportsToId)');
    expect(cs[0].todo).toContain('deploy the Contact records they point at first');
  });
  it('automation that did not come back on is a card with the button to press', () => {
    const c = r.cards.find(x => x.kind === 'automation');
    expect(c.message).toBe('Phone_Required (Account)');
    expect(c.todo).toContain('the Deploy page lists each one with a button that switches it back on');
  });

  it('the notes of the engine as facts: lookups by name, data blending, batch size, audit, remembered, identity, dry run', () => {
    const by = Object.fromEntries(r.facts.map(x => [x.key, x.text]));
    expect(by.lookups).toBe('Lookups filled by name: 2 field(s), 1 value(s) had no match in the target when written');   // the engine names a count only for a field with values left without a match: never "N of M" over the run
    expect(by.blending).toBe('Data blending: 1,340 blended value(s), 3 left empty, 1 set to a fixed value');
    expect(by.batch).toBe('Batch size: 50');
    expect(by.audit).toBe('Audit after the write: 38 record(s) read back, nothing readable found');
    expect(by.remembered).toBe('Remembered: 98 new record(s) paired with their source');
    expect(by.identity).toBe('Identity field: SFTK_Source_Id__c');
    expect(by.dry).toBe('Same as the dry run');
  });
  it('lookups: a field resolved in full writes no count line, so the fact never reads as N of M of the run', () => {
    const only = R.sftkRunResult({ status: 'success', summary: { Contact: { inserted: 62 } } }, ['insert: ℹ Contact: 🔗 these lookups are filled by finding the record with the same Name in the target: AccountId. To leave one empty, choose 🚫 Set null for it in Lookup Resolution.'], {});
    expect(only.facts.find(x => x.key === 'lookups').text).toBe('Lookups filled by name: 1 field(s)');
    const ext = R.sftkRunResult({ status: 'partial', summary: { Contact: { inserted: 62 } } }, ['insert: Contact.AccountId: 60/62 lookups resolved via Account.Ext_Id__c — 2 record(s) will have null AccountId: the target holds no Account with the same Ext_Id__c, and Account is not part of this run.'], {});
    const x = ext.facts.find(y => y.key === 'lookups');
    expect(x.text).toBe('Lookups matched in the target: 1 field(s), 2 value(s) had no match in the target when written');   // matched on another field than Name: not called "by name"
    expect(x.title).toContain('Contact.AccountId');
    expect(x.title).toContain('Step by step below');
  });
  it('data blending screens never say fake or fabricated', () => {
    const all = JSON.stringify({ c: r.cards.map(c => [c.title, c.todo]), f: r.facts });
    expect(all).not.toMatch(/fake|fabricat/i);
  });
});

describe('sftkRunResult: the other endings', () => {
  it('a clean run: one sentence, no card', () => {
    const r = R.sftkRunResult({ status: 'success', summary: { Account: { inserted: 5, updated: 2 } } }, ['✅ Inserted 5 Account', '✅ Transfer complete — refreshing state…'], {});
    expect(r.verdict).toEqual({ tone: 'ok', finished: true, text: 'Deploy complete: 7 record(s) written.' });
    expect(r.cards).toEqual([]);
    expect(r.openSteps).toBe(false);
  });
  it('a step that broke: the run did not finish and the log opens', () => {
    const r = R.sftkRunResult({ status: 'failed', summary: { Account: { inserted: 0, insertedFailed: 0 } } }, [{ text: '❌ Push failed: The connection to Salesforce dropped', cls: 'ds-prog-row ds-prog-err' }], {});
    expect(r.verdict.finished).toBe(false);
    expect(r.verdict.tone).toBe('bad');
    expect(r.verdict.text).toBe('The run did not finish: nothing was written. Step by step below shows where it stopped. Scan again and deploy the records that are still listed.');
    expect(r.openSteps).toBe(true);
  });
  it('a line that repeats why a record was refused is not a broken step (live 2026-12-18)', () => {
    const r = R.sftkRunResult({ status: 'failed', summary: { Breed__c: { inserted: 0, insertedFailed: 1, failedSourceIds: [{ id: 'a', label: 'Dog', error: 'Use one of these records?', code: 'DUPLICATES_DETECTED' }] } } },
      [{ text: '❌ Breed__c: Use one of these records? [DUPLICATES_DETECTED]', cls: 'ds-prog-row ds-prog-err' }], {});
    expect(r.verdict.finished).toBe(true);
    expect(r.openSteps).toBe(false);
  });
  it('a paused run did not finish either', () => {
    expect(R.sftkRunResult({ status: 'partial', stopped: 'pause', summary: { Account: { inserted: 3 } } }, [], {}).openSteps).toBe(true);
  });
  it('every record refused is a finished run: the end line and the engine\'s indented lines do not open the log', () => {
    const r = R.sftkRunResult({ status: 'failed', summary: { Lead: { inserted: 0, insertedFailed: 2, failedSourceIds: [{ id: 'a', label: 'A', error: 'bad value for restricted picklist field: Status: Hot', code: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST' }, { id: 'b', label: 'B', error: 'unable to obtain exclusive access to this record', code: 'UNABLE_TO_LOCK_ROW' }] } } },
      [{ text: '  ❌ Lead: row 2 failed', cls: 'ds-prog-row ds-prog-err' }, { text: '❌ The run did not complete: nothing was confirmed written, 2 failed. History has this run.', cls: 'ds-prog-row ds-prog-err' }], {});
    expect(r.verdict.finished).toBe(true);
    expect(r.openSteps).toBe(false);
    expect(r.cards.map(c => c.title)).toEqual(['1 Lead was refused by a restricted picklist that does not have this value: Status', '1 Lead was refused by a record lock (another process was writing the same records)']);
    expect(r.cards[0].todo).toContain('add the value to the picklist Status in the target org');
    expect(r.cards[1].todo).toContain('lower the batch size or the threads');
  });
  it('records not confirmed written: a card, and the row says so', () => {
    const r = R.sftkRunResult({ status: 'partial', summary: { Account: { inserted: 10, unconfirmed: 4, writeError: 'HTTP 503' } } }, [], {});
    expect(r.rows[0].why).toEqual(['4 not confirmed written']);
    const c = r.cards.find(x => x.kind === 'unconfirmed');
    expect(c).toMatchObject({ n: 4, message: 'HTTP 503' });
    expect(c.todo).toContain('scan again');
  });
  it('an audit that found a readable value is a card: roll back, widen the policy', () => {
    const r = R.sftkRunResult({ status: 'partial', summary: { Contact: { inserted: 5 } } },
      ['insert: 🔎 Contact: PII audit after the write — 5 record(s) read back, 40 value(s) in 3 field(s): 2 e-mail address(es) in Description in field(s) the policy does not cover. Something readable landed — roll the run back from History and widen the policy.'], {});
    const c = r.cards.find(x => x.kind === 'audit');
    expect(c.message).toBe('2 e-mail address(es) in Description');
    expect(c.todo).toBe('What to do: roll the run back from History, add those fields to the data blending policy, and deploy again.');
    expect(r.facts.find(x => x.key === 'audit')).toBeUndefined();
  });
  it('no identity field in the target: a fact that carries the engine\'s own advice', () => {
    const r = R.sftkRunResult({ status: 'success', summary: { Account: { inserted: 1 } } },
      ['🪪 Account: npc2 has no SFTK_Source_Id__c field there, so the pairing lives in this deployment\'s memory only. To keep it in the org: Identity… on the Deploy page — create the field, then Stamp.'], {});
    const x = r.facts.find(y => y.key === 'identity');
    expect(x.text).toBe('Identity field: none in the target');
    expect(x.title).toContain('create the field, then Stamp');
  });
  it('an object the run did nothing to has no row; nothing at all is an empty result', () => {
    expect(R.sftkRunResult({ status: 'success', summary: { Account: { inserted: 0 }, Case: { inserted: 2 } } }, [], {}).rows.map(x => x.obj)).toEqual(['Case']);
    const none = R.sftkRunResult(null, null, {});
    expect(none.rows).toEqual([]); expect(none.cards).toEqual([]); expect(none.facts).toEqual([]);
  });
});

describe('sftkRunRefusalTodo', () => {
  it('a named validation rule: change the value or tick the rule', () => {
    const t = R.sftkRunRefusalTodo({ what: 'a validation rule', by: 'Phone_Required' }, 'Account');
    expect(t).toContain('so it passes Phone_Required');
    expect(t).toContain('tick Phone_Required in the Automation panel');
  });
  it('a flow, named or not', () => {
    expect(R.sftkRunRefusalTodo({ what: 'a record-triggered flow that failed', by: 'Set Region' }, 'Lead')).toContain('tick Set Region in the Automation panel');
    expect(R.sftkRunRefusalTodo({ what: 'a record-triggered flow that failed', by: '' }, 'Lead')).toContain('record-triggered flows of Lead');
  });
  it('an Apex trigger is not offered a switch', () => {
    const t = R.sftkRunRefusalTodo({ what: 'an Apex trigger that failed', by: 'AccountTrigger' }, 'Account');
    expect(t).toContain('cannot be switched off from here');
    expect(t).toContain('about AccountTrigger');
  });
  it('every kind sftkRefusalSource knows has a way out, and none is the same empty sentence', () => {
    const codes = ['DUPLICATES_DETECTED', 'CANNOT_EXECUTE_FLOW_TRIGGER', 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', 'REQUIRED_FIELD_MISSING', 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
      'FIELD_FILTER_VALIDATION_EXCEPTION', 'STRING_TOO_LONG', 'DUPLICATE_VALUE', 'INVALID_CROSS_REFERENCE_KEY', 'INSUFFICIENT_ACCESS', 'UNABLE_TO_LOCK_ROW', 'STORAGE_LIMIT_EXCEEDED',
      'NUMBER_OUTSIDE_VALID_RANGE', 'FIELD_CUSTOM_VALIDATION_EXCEPTION', 'SOMETHING_ELSE'];
    const out = codes.map(c => R.sftkRunRefusalTodo(R.sftkRefusalSource(c, 'x', undefined), 'Account'));
    for (const t of out) expect(t).toMatch(/^What to do: .{40,}/);
    expect(new Set(out).size).toBe(codes.length);
  });
});

describe('the page', () => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const H = new Function('esc', 'sftkUnescapeSf', `return (${R._recRunResultHtml.toString()});`)(esc, R.sftkUnescapeSf);
  const html = H(R.sftkRunResult(ENTRY, LOG, {}));
  it('the table is the dry run\'s table: same classes, a total under two objects', () => {
    expect(html).toContain('<table class="ds-probe-table ds-run-table">');
    expect(html).toContain('<tr class="ds-probe-total"><th scope="row">Total</th><td class="ds-probe-n ds-probe-ok">98</td><td class="ds-probe-n ds-probe-ok">11</td><td class="ds-probe-n ds-probe-bad">5</td><td class="ds-probe-n ds-probe-warn">5</td>');
    expect(html).toContain('<td class="ds-probe-n ds-probe-zero">–</td>');
  });
  it('a card the log already drew is not drawn twice; the others are, each ending on what to do', () => {
    expect(html).not.toContain('A phone number is required.');
    expect(html).toContain('<span class="ds-refuse-op">Update</span> 1 Account written, and the org still shows another value');
    expect((html.match(/class="ds-refuse-note">What to do: /g) || []).length).toBe(3);   // the update, the lookups, the automation
    expect(html).toContain('class="ds-refuse ds-refuse-warn"');
  });
  it('the facts are one line of chips', () => {
    expect(html).toContain('class="ds-prog-verdict-note ds-run-facts"');
    expect((html.match(/class="ds-diff-chip/g) || []).length).toBe(7);
  });
  it('one object: no total row; nothing: nothing', () => {
    expect(H(R.sftkRunResult({ status: 'success', summary: { Account: { inserted: 5 } } }, [], {}))).not.toContain('ds-probe-total');
    expect(H(R.sftkRunResult(null, null, {}))).toBe('');
    expect(H(null)).toBe('');
  });
  it('the table stands above the drawers as in a dry run, the facts and the cards under them: two parts, nothing lost', () => {
    const r = R.sftkRunResult(ENTRY, LOG, {});
    expect(H(r, 'table')).toMatch(/^<table class="ds-probe-table ds-run-table">.*<\/table>$/);
    expect(H(r, 'notes')).not.toContain('<table');
    expect(H(r, 'table') + H(r, 'notes')).toBe(H(r));
  });
  it('the run hands its result to the top of the log, and a run that did not finish opens the fold', () => {
    expect(REC).toContain("tableHtml: _runRes ? _runRes.tableHtml : '', resultHtml: _runRes ? _runRes.resultHtml : '', openSteps: !!(_runRes && _runRes.openSteps)");
    expect(REC).toContain("_runRes = { tableHtml: _recRunResultHtml(_rr, 'table') + _cmpHtml, resultHtml: _recRunResultHtml(_rr, 'notes'), openSteps: !!_rr.openSteps };");   // inside the try: a throw never leaves the run flagged active
    expect(REC).toContain("+ _recProbeTableHtml(o.table) + (o.tableHtml || '')");
    expect(REC).toContain("+ (o.resultHtml || '')");
    expect(REC).toContain('if (o.openSteps) d.open = true;');
    expect(REC).toContain("typeof sftkRunResult === 'function'");
  });
  it('a refused record of a real run carries its way out on the card (a dry run keeps its own note)', () => {
    expect(REC).toContain("const note = probe ? sftkProbePauseNote(src, obj, window._sftkProbePaused) : (typeof sftkRunRefusalTodo === 'function' ? sftkRunRefusalTodo(src, obj) : '');");
  });
  it('the styles use the theme\'s variables', () => {
    expect(CSS).toContain('.ds-refuse.ds-refuse-warn { border-left-color: var(--c-warn-fg); }');
    expect(CSS).toContain('.ds-run-facts .ds-run-fact-warn { color: var(--c-warn-fg); }');
    expect(CSS).toContain('.ds-run-facts { display: flex; flex-wrap: wrap; gap: 6px; }');
  });
});
