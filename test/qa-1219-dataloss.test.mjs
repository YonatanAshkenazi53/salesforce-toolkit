// The release review of 2026-12-19 (qa-1-1): the findings that could lose or expose data.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFunctions } from './extract.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');
const FC = read('field-cleaner.js'), POP = read('popup.js'), BG = read('background.js'), CORE = read('studio-core.js');

describe('several Data Studio tabs, one History', () => {
  const H = extractFunctions('studio-core.js', ['_historyText', '_historySig', '_historyMergeStored']);
  const merge = (local, before, now) => { H._historyMergeStored(local, H._historySig(before), now); return local.map(e => e.id); };
  const e = (id, at, more) => ({ id, kind: 'reconcile', startedAt: at, ...more });
  it('a deployment of another tab is added, in order', () => {
    expect(merge([e('a', '1'), e('c', '3')], [e('a', '1')], [e('a', '1'), e('b', '2')])).toEqual(['a', 'b', 'c']);
  });
  it('what this tab deleted does not come back; what another tab cleared goes', () => {
    expect(merge([e('a', '1')], [e('a', '1'), e('b', '2')], [e('a', '1'), e('b', '2')])).toEqual(['a']);
    expect(merge([e('a', '1'), e('b', '2')], [e('a', '1'), e('b', '2')], [])).toEqual([]);
  });
  it('a run still writing here stays when another tab clears History', () => {
    expect(merge([e('r', '1', { running: true })], [e('r', '1', { running: true })], [])).toEqual(['r']);
  });
  it('the end of a run in another tab replaces this tab’s running copy, whatever order the keys came back in', () => {
    const mine = [{ kind: 'reconcile', startedAt: '1', running: true, id: 'r' }];
    H._historyMergeStored(mine, H._historySig([e('r', '1', { running: true })]), [e('r', '1', { status: 'success' })]);
    expect(mine[0].status).toBe('success'); expect(mine[0].running).toBeUndefined();
  });
  it('an entry this tab changed itself is kept', () => {
    const mine = [e('a', '1', { note: 'mine' })];
    H._historyMergeStored(mine, H._historySig([e('a', '1')]), [e('a', '1', { note: 'theirs' })]);
    expect(mine[0].note).toBe('mine');
  });
  it('a run is closed as interrupted only when no tab holds its lock, and after storage is read again', () => {
    const close = CORE.slice(CORE.indexOf('const _ledgerClose ='), CORE.indexOf('const closed = sftkRunLedgerClose('));
    expect(close.indexOf('sftkRunLockHeld(h.id)')).toBeGreaterThan(-1);
    expect(close.indexOf('sftkRunLockHeld(h.id)')).toBeLessThan(close.indexOf("type: 'SFTK_RUN_ACTIVE'"));
    expect(close.indexOf('_history[i] = saved')).toBeGreaterThan(close.indexOf("type: 'SFTK_RUN_ACTIVE'"));
  });
});

describe('automation switched off for a run is remembered before the first switch', () => {
  it('the memory is written first, and a memory that cannot be written stops the run', () => {
    for (const [f, mem, sw] of [['sftk-vrpause.js', '_sftkVpMemory', '_sftkVpSwitch(sess, rules, false'], ['sftk-flowpause.js', '_sftkFpMemory', '_sftkFpSwitch(sess, flows, false']]) {
      const s = read(f), at = s.indexOf(`r = await ${sw}`);
      const first = s.lastIndexOf(`await ${mem}(`, at);
      expect(first).toBeGreaterThan(s.indexOf('let touched = [];'));
      expect(s.slice(first, at)).toContain('orgKey, true);');
      expect(s).toContain('if (strict) throw new Error(');
    }
  });
});

describe('a phone number with a country code lands on the reserved range too', () => {
  for (const f of ['sftk-pii.js', 'background.js']) {
    const { sftkPiiPhoneKeepShape: P } = extractFunctions(f, ['sftkPiiPhoneKeepShape', 'sftkPiiRefillDigits']);
    const hex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    it(`${f}: US`, () => {
      expect(P('+1 (415) 867-5309', hex)).toMatch(/^\+1 \(415\) 555-01\d\d$/);
      expect(P('+14158675309', hex)).toMatch(/^\+141555501\d\d$/);
      expect(P('001 415 867 5309', hex)).toMatch(/^001 415 555 01\d\d$/);
      expect(P('1-415-867-5309', hex)).toMatch(/^1-415-555-01\d\d$/);
      expect(P('(415) 867-5309', hex)).toMatch(/^\(415\) 555-01\d\d$/);
    });
    it(`${f}: UK and Israel mobiles`, () => {
      expect(P('+44 7911 123456', hex)).toMatch(/^\+44 7700 900\d{3}$/);
      expect(P('+44 (0)7911 123456', hex)).toMatch(/^\+44 \(0\)7700 900\d{3}$/);
      expect(P('+972-52-846-1930', hex)).toMatch(/^\+972-52-\d{3}-\d{4}$/);
    });
  }
});

describe('the -meta.xml of a redeployed component keeps what it held', () => {
  const M = extractFunctions('sftk-mdapi.js', ['sftkMdCodeFiles', 'sftkMdBundleFiles', 'sftkMdDeleteSpec', '_sftkMdDeleteTable', 'sftkMdEscape', '_sftkApiVer', '_sftkPkgXml']);
  it('an LWC keeps its capabilities, first in the file', () => {
    const t = M.sftkMdBundleFiles('LightningComponentBundle', 'x', [{ path: 'lwc/x/x.js', source: '' }], { apiVersion: 62, isExposed: true, capabilities: { capability: ['lightningCommunity__RelaxedCSP'] } }).pop().text;
    expect(t).toContain('</apiVersion><capabilities><capability>lightningCommunity__RelaxedCSP</capability></capabilities><isExposed>true');
  });
  it('Apex keeps the package version it runs against; without one nothing is added', () => {
    const t = pv => M.sftkMdCodeFiles('ApexClass', 'A', 'class A {}', 62, { status: 'Active', packageVersions: pv })[2].text;
    expect(t([{ majorNumber: 3, minorNumber: 1, namespace: 'ns' }])).toContain('</apiVersion><packageVersions><majorNumber>3</majorNumber><minorNumber>1</minorNumber><namespace>ns</namespace></packageVersions><status>');
    expect(t([])).not.toContain('packageVersions');
  });
});

describe('a running change holds its org and its field', () => {
  it('both org switchers and the Field Cleaner pickers ask first', () => {
    expect(POP.split("const busy = isCurrent ? '' : sftkOrgSwitchBusy();").length - 1).toBe(2);
    expect(POP).toContain('sftkHoldOrg(onRestoreClick)');
    expect(FC).toContain('isWriting: _subjectBusy');
    for (const f of ['async function selectObject(', 'function selectField(', 'function _setReplField(']) expect(FC.slice(FC.indexOf(`  ${f}`)).split('\n')[1]).toContain('if (_subjectBusy()) return;');
  });
  it('the plan stops when the org, the field or the replacement is no longer the confirmed one', () => {
    expect(FC).toContain('if (!same()) _planRun.stop = true;');
  });
  it('a copy of permissions writes to the org it was confirmed for', () => {
    expect(read('user-copy.js')).toContain('async function runCopy(sourceUser, targetUser, _orgUrl, _sid) {');
  });
  it('Select All takes only the flows the “What uses…” search shows', () => {
    expect(POP).toContain('if (_flowUses && !versions.some(v => _flowUses.counts[v.Id])) continue;');
  });
});

describe('a deploy that may have gone through is never told as a refusal', () => {
  it('the submit: a timeout, and an answer to a second send', () => {
    const s = BG.slice(BG.indexOf('async function sfMetadataDeploy('), BG.indexOf('// 2. Poll until done'));
    expect(s).toMatch(/timed out\/i[\s\S]{0,60}sftkDeploySubmittedError\(/);
    expect(s.indexOf('if (resent && !deployRes.ok)')).toBeLessThan(s.indexOf("throw new Error('SESSION_EXPIRED')"));
  });
});

describe('text with line breaks in the record window', () => {
  it('is edited in a box that holds them, and compared without minding \\r\\n', () => {
    const VE = read('studio-valueedit.js');
    expect(VE).toContain("multi(f, boxText) ? 'textarea rows=\"3\"' : 'input type=\"text\"'");
    const norm = new Function(`${/const norm = s => .*;/.exec(VE)[0]} return norm;`)();
    expect(norm('line 1\nline 2')).toBe(norm('line 1\r\nline 2'));
  });
});
