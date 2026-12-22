// The review of the two "read back only what changed" commits, 2026-12-22 (four readers, each finding checked
// against the code). What they found, pinned here.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction } from './extract.mjs';

const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const FC = src('field-cleaner.js'), DM = src('dependency-map.js'), LP = src('lightning-pages.js'), PU = src('popup.js');
const body = (s, head, end) => { const i = s.indexOf(head); expect(i).toBeGreaterThan(-1); const j = s.indexOf(end, i + head.length); return s.slice(i, j < 0 ? undefined : j); };

describe('Field Cleaner: what a scan held never outlives the field it was of', () => {
  it('picking a field drops the last scan, its report scan and its flow cards', () => {
    const sel = body(FC, '  function selectField(field) {', '\n  }\n');
    expect(sel).toContain("_rptScan = null; _lastScan = null; _orgSweep = null; _rtScanned = null; _everyNote = ''; _flowCards = [];");
    expect(sel.indexOf('_lastScan = null')).toBeLessThan(sel.indexOf("eid('fcResults').innerHTML = ''"));
  });
  it('a scan is stamped with its field, and an undo refresh of another field reads the list instead', () => {
    const isOf = extractFunction('field-cleaner.js', 'fcUndoScanIsOf');
    expect(isOf({ subj: 'Account.A__c' }, 'Account.A__c')).toBe(true);
    expect(isOf({ subj: 'Account.A__c' }, 'Account.B__c')).toBe(false);
    expect(isOf({}, 'Account.B__c')).toBe(true);
    expect(isOf(null, 'Account.B__c')).toBe(false);
    expect(FC).toContain('fieldId, scope, unread: scanUnread, subj: _fcSubject() };');
    const un = body(FC, '  async function _undoRefresh(rowIds, subj, entries) {', '\n  async function undoRow(');
    expect(un).toContain('if (!fcUndoScanIsOf(scan, subj)) return full();');
    expect(un.indexOf('fcUndoScanIsOf(scan, subj)')).toBeLessThan(un.indexOf('renderResults('));
  });
  it('a component an undone step had deleted comes back with a new id: the list is read', () => {
    const was = extractFunction('field-cleaner.js', 'fcUndoWasDelete');
    expect(was({ title: '🗑 Validation Rule — "X" deleted (Account.A__c)' })).toBe(true);
    expect(was({ title: '✂ Validation Rule — "X" removed (Account.A__c)' })).toBe(false);
    expect(was({ title: '⇄ Flow — X (Account.A__c → B__c)' })).toBe(false);
    expect(was(null)).toBe(false);
    const un = body(FC, '  async function _undoRefresh(rowIds, subj, entries) {', '\n  async function undoRow(');
    expect(un).toContain("String(e.row || '') === id && fcUndoWasDelete(e))) return full();");
    expect(un.indexOf('fcUndoWasDelete(e)')).toBeLessThan(un.indexOf('reopened.add(id);'));
  });
  it('the answer of the check-only delete is asked again after an undo, an answer on its way included', () => {
    const un = body(FC, '  async function _undoRefresh(rowIds, subj, entries) {', '\n  async function undoRow(');
    expect(un).toContain('scan.ask = null; scan.askSeq = (scan.askSeq || 0) + 1;');
    expect(un.indexOf('scan.ask = null')).toBeLessThan(un.indexOf('await renderResults(scan.deps, scan.fieldId);'));
    const ask = body(FC, '  async function askSalesforce(opts) {', '\n  function _autoAsk() {');
    expect(ask).toContain('seq = (scan && scan.askSeq) || 0;');
    expect(ask).toContain('if (scan && ((scan.askSeq || 0) !== seq)) { _autoAsk(); return; }');
    expect(ask.indexOf('!== seq)) { _autoAsk(); return; }')).toBeLessThan(ask.indexOf('if (scan) scan.ask = ask;'));
  });
  it('Replace is checked again for the flow version an undo brought back', () => {
    const un = body(FC, '  async function _undoRefresh(rowIds, subj, entries) {', '\n  async function undoRow(');
    expect(un).toContain('if (_lastScan === scan && scan.preDone) { scan.preSwap = null; _preflightSwap(); }');
  });
});

describe('Flows: the dependency map reads a version that joined the list after it was complete', () => {
  it('a complete map is opened again only when the list holds an unread version', () => {
    const has = extractFunction('dependency-map.js', 'depMapHasUnread');
    const scanned = new Set(['301A', '301B']);
    expect(has([{ Id: '301A' }, { Id: '301B' }], scanned)).toBe(false);
    expect(has([{ Id: '301A' }, { Id: '301C' }], scanned)).toBe(true);
    expect(has(null, scanned)).toBe(false);
    const b = body(DM, '  async function buildDependencyMap(flows, orgUrl, sid, progressCallback) {', 'const myToken = _runToken;');
    expect(b).toContain('if (metadataFetched && !depMapHasUnread(flows, _scannedIds)) return dependencyMap;');
    expect(b).not.toMatch(/if \(metadataFetched\) return dependencyMap;/);
    expect(b.indexOf('if (fetchInProgress) return dependencyMap;')).toBeLessThan(b.indexOf('metadataFetched = false;'));
  });
  it('a restore that lands while the scan runs is read by one more pass', () => {
    const r = body(PU, 'async function runDependencyScan(loadOrgUrl, loadSid, again) {', '\nfunction showScanOfferBar(');
    expect(r).toContain('if (st.complete && !again && DependencyMap.pendingCount(allFlows) > 0) return runDependencyScan(loadOrgUrl, loadSid, true);');
  });
});

describe('Flow switches: the table follows an undo, and offers a reload whenever a switch did not end confirmed', () => {
  it('an undo of a switch in History reads the open table again', () => {
    expect(DM).toContain("if (!ev || !ev.detail || ev.detail.tool !== 'Flow switches' || !_fbState) return;");
    expect(DM).toContain("document.addEventListener('sftk:history-undone', ev => {");
    expect(src('sftk-history.js')).toContain("new CustomEvent('sftk:history-undone', { detail })");
  });
  it('a refused or failed switch also gets the Reload button', () => {
    expect(DM).toContain('notOk += batch.results.filter(r => !r || !r.ok).length;');
    expect(DM).toContain("${(unsure || notOk) ? '<button class=\"btn-small\" id=\"depFbReload\">");
  });
});

describe('Lightning Pages: the kept scan is marked again once a write is over', () => {
  it('add, remove and the move of a clone each mark before and after', () => {
    for (const [head, end, n] of [['  async function doAdd(', '\n  async function currentHolders(', 2], ['  async function doRemove(', '\n  function labelToApiName(', 2], ['  async function doClone(', '\n  }\n\n', 2]]) {
      const b = body(LP, head, end);
      expect((b.match(/_wswInvalidate\(/g) || []).length, head).toBeGreaterThanOrEqual(n);
      expect(b).toMatch(/\} finally \{\n\s+_wswInvalidate\(/);
    }
  });
});

// Live 2026-12-22: after a scan, a click on the object box (it shows "Account (Account)") opened "No objects found".
describe('Field Cleaner: a picker box that shows its pick opens the whole list', () => {
  it('the text of a pick is not a search', () => {
    const holds = extractFunction('field-cleaner.js', 'fcDdHoldsPick');
    expect(holds('Account (Account)', { api: 'Account', label: 'Account' })).toBe(true);
    expect(holds('Acc', { api: 'Account', label: 'Account' })).toBe(false);
    expect(holds('Account (Account)', null)).toBe(false);
    expect(holds('', { api: 'Account', label: 'Account' })).toBe(false);
  });
  it('both boxes ask before they filter, and select the text so typing replaces it', () => {
    expect(FC).toContain("const held = fcDdHoldsPick(input.value, _selObj);\n        renderObjDrop(held ? '' : input.value);\n        if (held) input.select();");
    expect(FC).toContain("const held = fcDdHoldsPick(newInput.value, _selField);   // see the object box\n        renderFieldDrop(held ? '' : newInput.value);\n        if (held) newInput.select();");
  });
});

// Owner 2026-12-22, on the two items the QA report listed as known and left: "Can you fix known and left plz"
describe('History: a run counts the children it left out under a refused parent', () => {
  const HS = src('studio-history.js');
  const left = extractFunction('studio-history.js', 'histLeftOutByObj');
  const note = n => `insert: ⚠ Contact: ${n} of 60 selected record(s) not inserted — their Account parent failed to insert in this run (see Account above), or is outside the run's scope; nothing was inserted without its parent. Not inserted: 003A`;
  it('reads the count from the note the engine writes, summed over the parts of a run', () => {
    expect(left({ kind: 'reconcile', errors: ['insert: Account: refused', note(12)] })).toEqual({ Contact: 12 });
    expect(left({ kind: 'reconcile', errors: [note(12), note('1,300')] })).toEqual({ Contact: 1312 });
    expect(left({ kind: 'reconcile', errors: [] })).toEqual({});
    expect(left({ kind: 'dryrun', errors: [note(12)] })).toEqual({});
    expect(left({ kind: 'rollback', errors: [note(12)] })).toEqual({});
    expect(left(null)).toEqual({});
  });
  it('the note it reads is the one the engine still writes', () => {
    expect(src('background.js')).toContain("selected record(s) not inserted — their ${parentObj} parent failed to insert in this run");
  });
  it('the card shows it per object and in its sentence, with what to do', () => {
    expect(HS).toContain("left out (their parent was not written)");
    expect(HS).toContain('const leftOut = histLeftOutByObj(run)[obj];');
    expect(HS).toContain('They are still listed under Insert. Fix what refused the parent, then deploy again.');
  });
});

describe('Lightning Pages: the user counts are read again for a profile they never covered', () => {
  const lacks = extractFunction('lightning-pages.js', 'lpAudienceLacks');
  it('a new profile name means a new read; the same names keep the kept counts', () => {
    const aud = { asked: ['sales user', 'system administrator'] };
    expect(lacks(aud, [{ assignments: [{ profile: 'Sales User' }, { profile: null }] }])).toBe(false);
    expect(lacks(aud, [{ assignments: [{ profile: 'Marketing User' }] }])).toBe(true);
    expect(lacks({}, [{ assignments: [{ profile: 'Sales User' }] }])).toBe(true);
    expect(lacks(aud, [])).toBe(false);
  });
  it('the cache asks before it answers, and remembers what it was asked', () => {
    expect(LP).toContain('if (_lpAudience && !lpAudienceLacks(_lpAudience, pageDataArr)) return _lpAudience;');
    expect(LP).toContain('out.asked = [...names].map(n => n.toLowerCase());');
  });
});
