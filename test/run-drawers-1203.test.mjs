// The result of a real run as drawers (owner 2026-12-03, on a run log of some forty lines: "we dont need all of this
// text on the screen. i want you to show the written records in a collapsble list with a link and record view" ·
// "should collapse and show the records but not on default" · "like a drawer" · "the record edit view we have on
// insert, update, etc"), and the read of every object when a deployment is opened (owner 2026-12-03: "on load of the
// deployment page. i want you to scan all the objects").
// Live: vsrc -> vtgt, 3 updates + 4 inserts + 1 insert refused by a validation rule made for it — one closed drawer
// "7 written, 1 failed", opened: Failed (1) / Created (4) / Updated (3); View opened the record window for each kind.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const R = extractFunctions('studio-reconcile.js', ['sftkRunRecsAdd', 'sftkRunDrawers', 'sftkRunNodeOf']);
const D = extractFunctions('studio-deploy.js', ['sftkDeployOpenRescan']);
const REC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
const DEP = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../studio.css', import.meta.url), 'utf8');

describe('sftkRunRecsAdd', () => {
  it('keeps a record with the org it is in and the source record it came from', () => {
    const m = {};
    R.sftkRunRecsAdd(m, 'Account', 'created', [{ id: 'T1', label: 'Acme' }], { srcOf: [['S1', 'T1']] });
    R.sftkRunRecsAdd(m, 'Account', 'updated', [{ id: 'T2', label: 'Bolt', changes: { Phone: {} } }], { srcOf: new Map([['T2', 'S2']]) });
    R.sftkRunRecsAdd(m, 'Account', 'failed', [{ id: 'S3', label: 'Cog', error: 'needs a Website' }], { side: 'src' });
    expect(m.Account.created).toEqual([{ id: 'T1', label: 'Acme', side: 'tgt', srcId: 'S1' }]);
    expect(m.Account.updated).toEqual([{ id: 'T2', label: 'Bolt', side: 'tgt', srcId: 'S2' }]);
    expect(m.Account.failed).toEqual([{ id: 'S3', label: 'Cog', error: 'needs a Website', side: 'src', srcId: 'S3' }]);
  });
  it('lists the first 200 of a kind and counts the rest', () => {
    const m = {};
    R.sftkRunRecsAdd(m, 'Contact', 'created', Array.from({ length: 250 }, (_, i) => ({ id: `T${i}` })));
    expect(m.Contact.created.length).toBe(200);
    expect(m.Contact.more.created).toBe(50);
  });
  it('an empty list, a row without an id and an unknown kind change nothing', () => {
    const m = {};
    R.sftkRunRecsAdd(m, 'Account', 'created', []);
    R.sftkRunRecsAdd(m, 'Account', 'created', [null, {}, { label: 'x' }]);
    R.sftkRunRecsAdd(m, 'Account', 'nope', [{ id: 'T1' }]);
    expect(m.Account.created).toEqual([]);
    expect(m.Account.nope).toBeUndefined();
  });
});

describe('sftkRunDrawers', () => {
  it('one drawer per object with the run\'s own numbers, the failed records first', () => {
    const m = {};
    R.sftkRunRecsAdd(m, 'Account', 'created', [{ id: 'T1' }]);
    R.sftkRunRecsAdd(m, 'Account', 'updated', [{ id: 'T2' }]);
    R.sftkRunRecsAdd(m, 'Account', 'failed', [{ id: 'S3', error: 'e' }], { side: 'src' });
    const d = R.sftkRunDrawers(m, { Account: { created: 5, updated: 114, failed: 1 }, Contact: { created: 26, updated: 199, failed: 0 }, Case: { created: 0, updated: 0, failed: 0 } });
    expect(d.map(x => x.obj)).toEqual(['Account', 'Contact']);
    expect(d[0].state).toBe('119 written, 1 failed');
    expect(d[0].nums).toBe('5 created · 114 updated · 1 failed');
    expect(d[0].failPct).toBe(1);
    expect(d[0].groups.map(g => g.kind)).toEqual(['failed', 'created', 'updated']);
    expect(d[1].state).toBe('225 written');
    expect(d[1].groups).toEqual([]);
  });
  it('an object where every record failed says so', () => {
    expect(R.sftkRunDrawers({}, { Lead: { created: 0, updated: 0, failed: 3 } })[0].state).toBe('3 failed');
  });
});

describe('sftkRunNodeOf', () => {
  const tree = { objectType: 'Account', children: [{ childSObject: 'Contact', children: [{ childSObject: 'Case' }] }, { childSObject: 'Opportunity' }] };
  it('finds the object and its path in the deployment', () => {
    expect(R.sftkRunNodeOf(tree, 'Account').pathKey).toBe('');
    expect(R.sftkRunNodeOf(tree, 'Contact').pathKey).toBe('0');
    expect(R.sftkRunNodeOf(tree, 'Case').pathKey).toBe('0.0');
    expect(R.sftkRunNodeOf(tree, 'Opportunity').pathKey).toBe('1');
    expect(R.sftkRunNodeOf(tree, 'Lead')).toBe(null);
  });
});

describe('the run log', () => {
  it('a real run ends on a headline and its drawers, the lines folded under them', () => {
    expect(REC).toContain("{ real: true, fold: true, drawersHtml: _recRunDrawersHtml(_drawers, profile.targetOrg, profile.sourceOrg), tableHtml: ");   // 2026-12-11: the table and the notes of the run follow (run-result-1211)
    expect(REC).toContain("s.textContent = 'Step by step: what the run did, and the engine\\'s notes'");   // 2026-12-12: a dry run has no such card
    expect(REC).toContain("(prog.querySelector(':scope > details.ds-prog-steps') || prog).appendChild(row);");
  });
  it('a drawer is closed until it is opened, and a record has its link and View', () => {
    expect(REC).toContain('<details class="ds-run-drawer${d.failed ? \' ds-run-drawer-bad\' : \'\'}">');
    expect(REC).not.toContain('<details class="ds-run-drawer" open');
    expect(REC).toContain('/lightning/r/${esc(obj)}/${esc(r.id)}/view" target="_blank" rel="noopener"');
    expect(REC).toContain("sftkOpenValueEditor(prof, obj, at.node, [srcId], tgtId || null, btn.dataset.runLabel || srcId, tgtId ? 'chg' : 'ins', null, btn.dataset.runFocus ? { focus: btn.dataset.runFocus } : undefined);");   // 2026-12-14: a card of a required field opens the window on that field
  });
  it('a refusal told on a card is not told again as an error line', () => {
    expect(REC).toContain("const tail = errs[i].replace(/^[^:]{1,80}:\\s*/, ''); if (tail && told.includes(tail)) errs.splice(i, 1);");
  });
  it('is styled', () => {
    expect(CSS).toContain('.ds-run-drawer > summary {');
    expect(CSS).toContain(".ds-run-drawer[open] .ds-run-drawer-hint::before { content: 'Hide '; }");
  });
});

describe('opening a deployment reads every object', () => {
  it('unless its scan is under a minute old', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    expect(D.sftkDeployOpenRescan('2026-12-03T09:00:00Z', now)).toBe(true);
    expect(D.sftkDeployOpenRescan(now - 61000, now)).toBe(true);
    expect(D.sftkDeployOpenRescan(now - 20000, now)).toBe(false);
    expect(D.sftkDeployOpenRescan(undefined, now)).toBe(true);
  });
  it('the page asks for the whole read, not only the objects never read, and never during a run', () => {
    expect(DEP).toContain("if (!offline.length && _depAutoScanFor !== p.id && !rescanQueued && !_depRescanBusy && !window._sftkRunActive && !window._sftkRunTail) {");
    expect(DEP).toContain("if (typeof setTimeout === 'function' && sftkDeployOpenRescan(scan.runAt, Date.now())) { rescanQueued = true; setTimeout(() => _depRescan(p), 0); }");
    expect(DEP).toContain("_depAutoScanFor = null;   // opening a deployment, also the one opened last: its objects are read again");
  });
});
