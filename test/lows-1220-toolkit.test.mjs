// Minor findings of the hunt, 2026-12-20 (toolkit half): workflow-rule delete, flow interviews, flow list folds,
// flow backup, Lightning Pages form, Flow Access ticks, Apex Debugger purge/compare/delete, Org health package
// fields, Field Audit retry, record window counts. Pure helpers are run; DOM-heavy code is pinned by its source.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction, extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// an indented function of an IIFE file: from its header to the next two-space closing brace
function indented(file, name, scope = {}) {
  const src = read(file);
  const m = new RegExp(`\\n  (?:async )?function ${name}\\(`).exec(src);
  if (!m) throw new Error(`${name} not found in ${file}`);
  const end = src.indexOf('\n  }\n', m.index);
  const body = src.slice(m.index + 1, end + 4);
  return new Function(...Object.keys(scope), `return (${body.trim()});`)(...Object.values(scope));
}

describe('25: a workflow rule delete that Salesforce accepted but could not be re-read is "accepted, not confirmed"', () => {
  const unconfirmed = extractFunction('popup.js', 'sftkWfUnconfirmedText');
  it('the words say accepted, not confirmed, and what to do', () => {
    expect(unconfirmed(1)).toBe('⚠ 1 workflow rule was accepted by Salesforce for deletion, but the org could not be re-read to confirm it. Reload the list to check.');
    expect(unconfirmed(3)).toBe('⚠ 3 workflow rules were accepted by Salesforce for deletion, but the org could not be re-read to confirm it. Reload the list to check.');
  });
  it('onWfDeleteClick keeps a third list and does not put it in the deleted count', () => {
    const src = read('popup.js');
    expect(src).toContain('const gone = [], kept = [], unconfirmed = [];');
    expect(src).toContain('else if (wr.accepted && !wr.verified) { unconfirmed.push(r); selectedWf.delete(r.id); }');
    expect(src).toContain('if (unconfirmed.length) _wfToast(false, sftkWfUnconfirmedText(unconfirmed.length));');
    expect(src).not.toContain('if (wr.ok || (wr.accepted && !wr.verified)) { gone.push(r)');
  });
});

describe('57: one unreadable workflow rule is said in the singular', () => {
  const missedText = extractFunction('popup.js', 'sftkWfMissedText');
  it('one rule of one', () => {
    expect(missedText(['My_Rule'], 1, 'nothing was deleted')).toBe('⚠ The workflow rule could not be read, so it cannot be backed up: nothing was deleted. Not read: My_Rule');
  });
  it('one of two, and two of three', () => {
    expect(missedText(['A'], 2, 'nothing was deleted')).toBe('⚠ 1 of 2 workflow rules could not be read, so it cannot be backed up: nothing was deleted. Not read: A');
    expect(missedText(['A', 'B'], 3, 'nothing was deleted')).toContain('2 of 3 workflow rules could not be read, so they cannot be backed up');
  });
  it('the backup line has its own singular', () => {
    expect(read('popup.js')).toContain('The workflow rule could not be read and is NOT in the zip:');
  });
});

describe('68 + 130: the flow interview read says when it failed or was cut', () => {
  const note = extractFunction('popup.js', 'sftkFlowInterviewsNote');
  const cut = extractFunction('popup.js', 'sftkFlowInterviewsCut');
  it('a failed read is a line above the list, with the way on', () => {
    expect(note({ error: 'no permission', byVersion: {} })).toBe('Flow interviews could not be read (no permission), so no flow shows a failed or paused chip. Reload the list to try again.');
  });
  it('a read that reached its limit says older ones may exist', () => {
    expect(note({ error: null, capped: true })).toContain('Only the newest 2,000 flow interviews were read.');
    expect(note({ error: null, capped: false })).toBe('');
  });
  it('a read that fills the 2,000 limit is flagged; 1,999 rows are whole', () => {
    const rows = n => Array.from({ length: n }, (_, i) => ({ Id: i }));
    expect(cut(rows(2000))).toMatchObject({ capped: true });
    expect(cut(rows(2000)).records).toHaveLength(2000);
    expect(cut(rows(1999)).capped).toBe(false);
    expect(cut(null)).toEqual({ records: [], capped: false });
  });
  it('renderFlowList draws the note', () => {
    expect(read('popup.js')).toContain('const fiNote = sftkFlowInterviewsNote(_flowInterviews);');
  });
});

describe('69: the delete progress panel does not end green when deletes were refused', () => {
  const end = extractFunction('popup.js', 'sftkDeleteEndLine');
  it('no failure: the green line', () => { expect(end(4, 0)).toEqual({ text: '✅ All done! Kitty needs a nap.', color: '#2ecc71' }); });
  it('failures: the numbers, amber, and where the reasons are', () => {
    expect(end(0, 3)).toEqual({ text: 'Finished: 0 deleted, 3 not deleted. The reasons are in the next window.', color: '#f39c12' });
  });
  it('only flow interviews failed: no version is called not deleted', () => {
    const r = end(3, 0, 1);
    expect(r.text).toBe('Finished: 3 deleted. One more thing needs a look: it is in the next window.');
    expect(r.text).not.toContain('not deleted');
    expect(r.color).toBe('#f39c12');
  });
  it('performDeletion uses it', () => { expect(read('popup.js')).toContain('const endLine = sftkDeleteEndLine(deleted, errors.filter(e => e && e.flow).length, errors.filter(e => !e || !e.flow).length);'); });
});

describe('82: a flow backup that read nothing says why and what to do', () => {
  const why = extractFunction('popup.js', 'sftkBackupReadFailure');
  it('with the first error and hint', () => {
    expect(why({ message: 'Your session expired', hint: 'Open the org tab.' })).toBe("Salesforce said: Your session expired. Open the org tab. Reload the org's tab and press ⬇ Backup again.");
  });
  it('without an error it still gives the next step', () => {
    expect(why(null)).toBe("Reload the org's tab and press ⬇ Backup again.");
  });
  it('the loop keeps the first error instead of an empty catch, and the dialog shows it', () => {
    const src = read('popup.js');
    expect(src).toContain('firstReadError');
    expect(src).toContain('<p>${escHtml(readFail)}</p>');
    expect(src).not.toContain('} catch (_) {}\n    done++;');
  });
});

describe('103: a flow opened on the list stays open across repaints', () => {
  const key = extractFunction('popup.js', 'sftkFlowOpenKey');
  it('the key joins the API name and the definition id', () => { expect(key('My_Flow', '300xx')).toBe('My_Flow|300xx'); expect(key()).toBe('|'); });
  it('buildGroupElement reads and writes the set; loadFlows clears it', () => {
    const src = read('popup.js');
    expect(src).toContain('const wasOpen = _flowOpenKeys.has(openKey);');
    expect(src).toContain('if (isOpen) _flowOpenKeys.delete(openKey); else _flowOpenKeys.add(openKey);');
    expect(src).toMatch(/async function loadFlows\(\) \{\n  _flowOpenKeys\.clear\(\);/);
  });
});

describe('104 + 107 + 129: Lightning Pages', () => {
  const src = read('lightning-pages.js');
  it('104: doAdd and doRemove keep the ticks of the form and renderDetail puts them back for the same page', () => {
    expect(src).toContain('_lpFormKeep = failed.length ? lpFormSnap(document.getElementById(\'lpDetailBody\'), page.Id) : null;');
    expect(src).toContain('const formKeep = lpFormSnap(bodyEl, page.Id);');
    expect(src).toContain('_lpFormKeep = formKeep;');
    expect(src).toContain('if (keep && keep.pageId === page.Id) lpFormApply(bodyEl, keep);');
  });
  it('107: the collapsed groups remember being opened', () => {
    expect(src).toContain('const _lpOpenGroups = new Set();');
    expect(src).toContain("${_lpOpenGroups.has(typeKey) ? ' open' : ''}");
    expect(src).toContain("d.addEventListener('toggle'");
  });
  it('129: the line that names what is missing', () => {
    const missing = indented('lightning-pages.js', 'lpArtpMissing');
    expect(missing(2, 3, 0, true, 5)).toBe('Tick at least one: a record type (or All 5 record types).');
    expect(missing(0, 0, 0, true, 5)).toBe('Tick at least one: an app, a record type (or All 5 record types), a profile.');
    expect(missing(1, 0, 1, false, 0)).toBe('Tick at least one: a profile.');
    expect(missing(1, 1, 1, true, 5)).toBe('');
    expect(src).toContain('btn.title = missing;');
  });
});

describe('101: Flow Access keeps the ticks across a reload', () => {
  const keep = extractFunction('flow-permissions.js', 'sftkFlowAccessKeepTicks');
  it('only ids that no longer exist are dropped', () => {
    expect([...keep(new Set(['a', 'b', 'c']), [{ Id: 'a' }, { Id: 'c' }])].sort()).toEqual(['a', 'c']);
    expect(keep(null, null).size).toBe(0);
  });
  it('_loadDataOnce no longer clears them; a fully verified Assign clears them', () => {
    const src = read('flow-permissions.js');
    const load = src.slice(src.indexOf('async function _loadDataOnce'), src.indexOf('async function _loadDataOnce') + 1500);
    expect(load).not.toContain('_selFlows.clear()');
    expect(src).toContain('_selFlows = sftkFlowAccessKeepTicks(_selFlows, _flows);');
    expect(src).toContain('if (wr.ok) { _selFlows.clear(); _selPS.clear(); }');
  });
});

describe('37 + 83 + 113: Apex Debugger', () => {
  it('37: Purge >24h says there was nothing to purge, in words only', () => {
    const t = indented('apex-debugger.js', '_purgeNothingText');
    expect(t()).toBe('No log is older than 24 hours, so there was nothing to purge.');
    expect(read('apex-debugger.js')).toContain("_renderStatus(_purgeNothingText(), 'info')");
  });
  it('83: a comparison that cannot read a log names it, says why and what to do', () => {
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const html = indented('apex-debugger.js', '_compareFailHtml', { _esc: esc });
    const out = html({ Operation: 'ApexTest', StartTime: '2026-12-20T10:00:00Z' }, { message: 'The session expired', hint: 'Reload the org tab.', raw: 'x' }, false);
    expect(out).toContain('the log ApexTest from');
    expect(out).toContain('The session expired');
    expect(out).toContain('Reload the org tab. Refresh the list, then tick two logs again.');
    expect(out).not.toContain('Could not load one of the logs.');
  });
  it('113: a refused delete of a log the org no longer shows counts as deleted, and says so', () => {
    const mark = indented('apex-debugger.js', '_markAlreadyGone');
    const results = [{ accepted: true, ok: true }, { accepted: false, ok: false, text: 'x' }, { accepted: false, ok: false, text: 'y' }];
    const n = mark(results, ['a', 'b', 'c'], new Map([['b', true], ['c', false]]));
    expect(n).toBe(1);
    expect(results[1]).toMatchObject({ accepted: true, verified: true, ok: true, alreadyGone: true });
    expect(results[1].text).toBe('b: the log was already gone from the org (deleted elsewhere), confirmed by re-reading the org');
    expect(results[2]).toMatchObject({ accepted: false, ok: false });
    expect(mark(null, [], null)).toBe(0);
  });
  it('no emoji or arrow glyph came into the UI strings', () => {
    const src = read('apex-debugger.js');
    for (const name of ['_purgeNothingText', '_compareFailHtml', '_markAlreadyGone']) {
      const i = src.indexOf(`function ${name}(`);
      expect(src.slice(i, i + 900)).not.toMatch(/[\u2190-\u21FF\u2600-\u27BF\u{1F300}-\u{1FAFF}]/u);
    }
  });
});

describe('92: Org health sets the fields of installed packages apart', () => {
  const pkg = extractFunction('studio-orghealth.js', 'sftkOhFieldPackage');
  const verdict = extractFunction('studio-orghealth.js', 'sftkOhFieldsVerdict');
  it('a namespaced field with an installed state belongs to a package; an own or unmanaged one does not', () => {
    expect(pkg({ NamespacePrefix: 'npsp', ManageableState: 'installed' })).toBe('npsp');
    expect(pkg({ NamespacePrefix: 'mine', ManageableState: 'unmanaged' })).toBe('');
    expect(pkg({ NamespacePrefix: null, ManageableState: 'installed' })).toBe('');
  });
  it('the verdict does not list them as unused and counts them in their own line', () => {
    const v = verdict({ obj: 'Account', records: 10, custom: 3, hidden: 0, fields: [
      { name: 'Own__c', label: 'Own', type: 'string', state: 'unused' },
      { name: 'npsp__A__c', state: 'skipped', pkg: 'npsp', why: 'installed package field' },
      { name: 'npsp__B__c', state: 'skipped', pkg: 'npsp', why: 'installed package field' },
    ] });
    expect(v.headline).toContain('1 custom field(s) on Account');
    expect(v.lines.join('\n')).toContain('2 fields come from installed packages (npsp): only the package can remove them, so they are not judged');
    expect(v.lines.join('\n')).not.toContain('npsp__A__c');
    expect(v.lines.join('\n')).not.toContain('not judged (formula');
  });
  it('one package field is singular', () => {
    const v = verdict({ obj: 'Account', records: 10, custom: 1, fields: [{ name: 'x__A__c', state: 'skipped', pkg: 'x' }] });
    expect(v.lines.join('\n')).toContain('1 field comes from installed packages (x): only the package can remove it, so it is not judged');
  });
  it('the query reads ManageableState', () => { expect(read('studio-orghealth.js')).toContain('NamespacePrefix, ManageableState, TableEnumOrId FROM CustomField'); });
});

describe('128: Field Audit lets a failed dependency scan be run again', () => {
  const src = read('studio-fields.js');
  it('the error cell carries a retry button on the same handler, and the note says so', () => {
    expect(src).toMatch(/error ⚠<\/span> <button class="ds-btn ds-btn-xs ds-fa-depbtn" data-fa-field="\$\{esc\(f\.api\)\}" title="Scan this field again">↻<\/button>/);
    expect(src).toContain('Press ↻ in the cell to scan again.');
  });
});

describe('115: the record window counts changed rows one way', () => {
  const src = read('studio-valueedit.js');
  it('one paintCounts counts the rows that show as changed and drives both texts', () => {
    expect(src).toContain("const n = host.querySelectorAll('tr.ds-ve-row-on').length;");
    expect(src).toContain("only.disabled = !n;");
    const rt = src.slice(src.indexOf('const rtStatus ='), src.indexOf('const rtStatus =') + 200);
    expect(rt).toContain('paintCounts();');
    const save = src.slice(src.indexOf('const saveRow ='), src.indexOf('const queueSave ='));
    expect(save).toContain('paintCounts();');
    expect(save).not.toContain('.ds-ve-lkp-in-on');
  });
});
