// THE INSERT LIST PAST 100,000 (2026-12-15, owner: "Do B. But be very careful with it and check regressions").
// A root scan that finds more records to insert than a list holds carries the Ids of the rest, packed; the Deploy
// page selects them as a whole and says so; a run writes whatever is selected; the notices that said a run was
// "picked from a truncated list" no longer say it for Insert. Under the cap nothing is added to a scan.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
import { loadScan, installWorld, rootProfile, SRC_ORG, TGT_ORG } from './scan-world.mjs';

const SC = readFileSync(new URL('../studio-scan.js', import.meta.url), 'utf8');
const DEP = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8');
const { sftkScanMoreInsertIds, sftkScanMoreChangedPairs, sftkScanMoreMax, sftkBucketCapNote, sftkCappedWriteNote } = extractFunctions('studio-scan.js',
  ['sftkScanMoreChangedPairs', 'sftkScanMoreInsertIds', 'sftkScanMoreMax', 'sftkBucketCapNote', 'sftkCappedWriteNote', 'sftkScanBucketInfo', 'sftkBucketCapShipped', 'sftkBucketCountLabel']);
const { sftkDepMoreInsertLine, sftkDepMoreChangedLine } = extractFunctions('studio-deploy.js', ['sftkDepMoreInsertLine', 'sftkDepMoreChangedLine']);
const REC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
const { sftkDepSelRestore, sftkDepSelPack } = extractFunctions('sftk-depsel.js', ['sftkDepSelRestore', 'sftkDepSelPack', 'sftkDepSelKinds', 'sftkDepSelCount']);

const id = i => 'a0S' + String(i).padStart(12, '0') + 'AAA';
// a scan as the scan stores it: `listed` rows under Insert, `more` Ids past them
const scanWith = (listed, more) => ({
  status: 'success', runAt: '2026-12-15T10:00:00.000Z',
  missingInTarget: Array.from({ length: listed }, (_, i) => ({ matchKey: 'R' + i, sourceId: id(i) })), changed: [], identical: [], onlyInTarget: [],
  ...(more ? { moreInsert: Array.from({ length: more }, (_, i) => id(listed + i)).join('') } : {}),
  bucketCaps: { cap: listed, linkCap: 2000, missingInTarget: { shown: listed, total: listed + more, capped: more > 0, cap: listed }, changed: { shown: 0, total: 0, capped: false, cap: listed }, identical: { shown: 0, total: 0, capped: false, cap: listed }, onlyInTarget: { shown: 0, total: 0, capped: false, cap: listed } },
});

describe('the Ids a scan carries past its Insert list', () => {
  it('are unpacked in order; text that is not whole Ids gives none', () => {
    expect(sftkScanMoreInsertIds(scanWith(3, 4))).toEqual([id(3), id(4), id(5), id(6)]);
    expect(sftkScanMoreInsertIds(scanWith(3, 0))).toEqual([]);
    expect(sftkScanMoreInsertIds({ moreInsert: 'abc' })).toEqual([]);
    expect(sftkScanMoreInsertIds(null)).toEqual([]);
    expect(sftkScanMoreMax()).toBe(2000000);
  });
  it('the scan writes them for a root scan only, after the cap, and only when every Id packs', () => {
    expect(SC).toContain("if (!scope && missingInTarget.length > BUCKET_CAP) {");
    expect(SC).toContain("const rest = missingInTarget.slice(BUCKET_CAP, BUCKET_CAP + sftkScanMoreMax());");
    expect(SC).toContain("if (rest.every(r => r && typeof r.sourceId === 'string' && r.sourceId.length === 18)) _moreInsert = rest.map(r => r.sourceId).join('');");
    expect(SC).toContain("...(_moreInsert ? { moreInsert: _moreInsert } : {}),");
  });
});

describe('a real scan under the cap carries nothing more', () => {
  let world = null;
  afterEach(() => { if (world) world.uninstall(); world = null; });
  it('no moreInsert key at all', async () => {
    const scan = loadScan();
    const f = (name, type, extra) => Object.assign({ name, label: name, type, createable: true, updateable: true, nillable: true, length: 255, referenceTo: [] }, extra || {});
    const desc = { name: 'Vol__c', fields: [f('Id', 'id', { createable: false }), f('Name', 'string', { nameField: true })] };
    const w = { src: { Vol__c: Array.from({ length: 50 }, (_, i) => ({ Id: id(i), Name: 'R' + i })) }, tgt: { Vol__c: [] }, desc: { src: { Vol__c: desc }, tgt: { Vol__c: desc } } };
    world = installWorld(w);
    const p = rootProfile(w);
    const res = await scan.runDiffScan(p, p.tree, null);
    expect(res.error, res.error).toBeFalsy();
    expect(res.missingInTarget.length).toBe(50);
    expect('moreInsert' in res).toBe(false);
    expect(SRC_ORG && TGT_ORG).toBeTruthy();
  });
});

describe('the notices of a cut list', () => {
  it('a scan whose Insert rest is carried is not called truncated, and Insert is not "picked from a truncated list"', () => {
    const s = scanWith(5, 7);
    expect(sftkBucketCapNote(s, 'Vol__c')).toBe('');
    expect(sftkCappedWriteNote(s, ['push'], 'Vol__c').text).toBe('');
  });
  it('a cut Insert list with no carried Ids still says so, as before', () => {
    const s = scanWith(5, 7); delete s.moreInsert;
    expect(sftkBucketCapNote(s, 'Vol__c')).toMatch(/TRUNCATED — in source only 5 of 12/);
    expect(sftkCappedWriteNote(s, ['push'], 'Vol__c').lines.length).toBe(1);
  });
  it('carried Ids that do not cover the rest leave the notices as they were', () => {
    const s = scanWith(5, 7); s.moreInsert = s.moreInsert.slice(0, 18 * 3);
    expect(sftkBucketCapNote(s, 'Vol__c')).toMatch(/TRUNCATED/);
    expect(sftkCappedWriteNote(s, ['push'], 'Vol__c').lines.length).toBe(1);
  });
  it('another cut list of the same scan still says so', () => {
    const s = scanWith(5, 7);
    s.changed = Array.from({ length: 5 }, (_, i) => ({ matchKey: 'C' + i, sourceId: id(900 + i), targetId: 'x' }));
    s.bucketCaps.changed = { shown: 5, total: 9, capped: true, cap: 5 };
    expect(sftkBucketCapNote(s, 'Vol__c')).toMatch(/TRUNCATED — changed 5 of 9\./);
    expect(sftkCappedWriteNote(s, ['push', 'overwrite'], 'Vol__c').lines.length).toBe(1);
  });
});

describe('the Deploy page', () => {
  it('the note says how many are listed, how many are not, how they are selected and how many are selected now', () => {
    expect(sftkDepMoreInsertLine(100000, 20000, 0, false, 'Account')).toBe('ℹ 120,000 Account records are not in the target. This list shows the first 100,000; the other 20,000 are not listed one by one. ✓ All selects the listed records and the other 20,000 together, ✗ None clears them, and one run writes whatever is selected. None of them is selected.');
    expect(sftkDepMoreInsertLine(100000, 20000, 20000, false, 'Account')).toMatch(/All 20,000 of them are selected\.$/);
    expect(sftkDepMoreInsertLine(100000, 20000, 5, false, 'Account')).toMatch(/ 5 of them are selected\.$/);
    expect(sftkDepMoreInsertLine(100000, 20000, 0, true, 'Account')).toMatch(/Clear the filter to select them: ✓ All/);
  });
  it('✓ All and ✗ None take the carried records, "every insert" takes them, and a name filter leaves them alone', () => {
    expect(DEP).toContain("const more = q ? [] : moreAll;");
    expect(DEP).toContain("if (m.length) every.picks[''] = (every.picks[''] || []).concat(m); }");
    expect(DEP).toContain("const nAll = (rows.length + more.length).toLocaleString('en-US');");
  });
  it('a saved selection of carried records comes back on the same scan; one the scan no longer holds is dropped', () => {
    const s = scanWith(3, 4);
    const packed = sftkDepSelPack({ push: new Set([id(0), id(4), id(6), id(99)]), overwrite: new Set(), updSrc: new Set(), del: new Set(), pull: new Set() }, {});
    const r = sftkDepSelRestore(packed, s);
    expect([...r.recSel.push].sort()).toEqual([id(0), id(4), id(6)]);
    expect(r.kept).toBe(3); expect(r.dropped).toBe(1);
  });
});

describe('found on the live 120,000 run', () => {
  const BG = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
  it('the "parents are not looked up above 10,000" warning is said only of an object that has a lookup outside the deployment', () => {
    const lks = BG.indexOf('if (!lks.length) continue;');
    const warn = BG.indexOf('if (leg.ids.length > SFTK_BRING_CHECK_MAX) {');
    expect(lks).toBeGreaterThan(0);
    expect(warn).toBeGreaterThan(lks);
    expect(BG.split('if (leg.ids.length > SFTK_BRING_CHECK_MAX) {').length).toBe(2);
  });
  it('the Deploy page says "blended", never "masked", of a field with no treatment', () => {
    expect(DEP).toContain("'no field is blended yet'");
    expect(DEP).not.toContain('is masked yet');
  });
});

// THE CHANGED LIST PAST 100,000 — the same carrying, as pairs (an update needs the target record too).
describe('the Changed pairs a scan carries past its list', () => {
  const tid = i => 'a0T' + String(i).padStart(12, '0') + 'AAA';
  const chgScan = (listed, more) => {
    const s = scanWith(0, 0);
    s.changed = Array.from({ length: listed }, (_, i) => ({ matchKey: 'C' + i, sourceId: id(i), targetId: tid(i), fields: ['Note__c'] }));
    s.bucketCaps.changed = { shown: listed, total: listed + more, capped: more > 0, cap: listed };
    if (more) s.moreChanged = Array.from({ length: more }, (_, i) => id(listed + i) + tid(listed + i)).join('');
    return s;
  };
  it('are unpacked as the rows a run pairs by; text that is not whole pairs gives none', () => {
    expect(sftkScanMoreChangedPairs(chgScan(2, 2))).toEqual([{ sourceId: id(2), targetId: tid(2) }, { sourceId: id(3), targetId: tid(3) }]);
    expect(sftkScanMoreChangedPairs({ moreChanged: 'x'.repeat(18) })).toEqual([]);
    expect(sftkScanMoreChangedPairs(chgScan(2, 0))).toEqual([]);
  });
  it('the scan writes them for a root scan only, and only when both Ids of every pair pack', () => {
    expect(SC).toContain("if (!scope && changed.length > BUCKET_CAP) {");
    expect(SC).toContain("if (rest.every(r => r && ok(r.sourceId) && ok(r.targetId))) _moreChanged = rest.map(r => r.sourceId + r.targetId).join('');");
    expect(SC).toContain("...(_moreChanged ? { moreChanged: _moreChanged } : {}),");
  });
  it('an update of the target is not "picked from a truncated list"; an update of the SOURCE from that list still is', () => {
    const s = chgScan(5, 7);
    expect(sftkBucketCapNote(s, 'Vol__c')).toBe('');
    expect(sftkCappedWriteNote(s, ['overwrite'], 'Vol__c').text).toBe('');
    expect(sftkCappedWriteNote(s, ['updSrc'], 'Vol__c').lines.length).toBe(1);
    delete s.moreChanged;
    expect(sftkBucketCapNote(s, 'Vol__c')).toMatch(/TRUNCATED — changed 5 of 12/);
    expect(sftkCappedWriteNote(s, ['overwrite'], 'Vol__c').lines.length).toBe(1);
  });
  it('the note says what is listed, what is not, that the differing fields are not shown for those, and how they are selected', () => {
    expect(sftkDepMoreChangedLine(100000, 20000, 20000, false, 'Account')).toBe('ℹ 120,000 Account records differ between the orgs. This list shows the first 100,000; the other 20,000 are not listed one by one, so which fields differ is not shown for them. → all selects the listed records and the other 20,000 together for an update of the target, ✗ None clears them, and one run updates whatever is selected. All 20,000 of them are selected.');
  });
  it('the Deploy page selects them into the update set, "tick all" takes them, and a run pairs the selected ones', () => {
    expect(DEP).toContain("const moreSet = tabDef.k === 'chg' ? _recSel.overwrite : _recSel.push;");
    expect(DEP).toContain("for (const id of more) { if (on) moreSet.add(id); else moreSet.delete(id); }");
    expect(DEP).toContain("if (m.length) everyChg[''] = (everyChg[''] || []).concat(m); }");
    expect(REC).toContain("const add = more.filter(r => want.has(r.sourceId));");
    expect(REC).toContain("await reconcileOverwrite(profile, objType, ovwIds, _driftRows, srcSess, tgtSess, _dupFields);");
    expect(REC).toContain("jobs.push({ obj: objType, ids: ovwIds, rows: _driftRows, prof: profile });");
  });
  it('a saved update selection of carried records comes back', () => {
    const s = chgScan(3, 4);
    const packed = sftkDepSelPack({ push: new Set(), overwrite: new Set([id(1), id(5), id(77)]), updSrc: new Set(), del: new Set(), pull: new Set() }, {});
    const r = sftkDepSelRestore(packed, s);
    expect([...r.recSel.overwrite].sort()).toEqual([id(1), id(5)]);
    expect(r.dropped).toBe(1);
  });
});

describe('an update of more records than a restore point reads', () => {
  const { sftkBigUpdateNoRestoreLine } = extractFunctions('studio-reconcile.js', ['sftkBigUpdateNoRestoreLine']);
  it('is asked before the run writes, with what to do and an example', () => {
    expect(sftkBigUpdateNoRestoreLine('Account', 120000, 100000, 'UAT')).toBe('Account: this run updates 120,000 records in UAT — more than the 100,000 rows a restore point reads, so it cannot be rolled back from History. To keep a way back, export these records from UAT first (Setup → Data Export, or a report of the fields this deployment writes). For example, a field this run overwrites on all 120,000 records keeps its old values only in such an export.');
    // what decides is how many records the target holds: a few updates of a large object are asked too
    expect(sftkBigUpdateNoRestoreLine('Account', 500, 250000, 'UAT', 300000)).toContain('Account: UAT holds 300,000 Account records — more than the 250,000 rows a restore point reads, so the 500 updates of this run cannot be rolled back from History. To keep a way back, export these records from UAT first');
    expect(sftkBigUpdateNoRestoreLine('Account', 1, 250000, 'UAT', 300000)).toContain('so the 1 update of this run cannot');
    expect(sftkBigUpdateNoRestoreLine('Account', 300000, 250000, 'UAT', 300000)).toContain('Account: this run updates 300,000 records in UAT');
    // 2026-12-17: and only when the run changes more records than a restore point holds (test/undo-targeted-1217.test.mjs)
    expect(REC).toContain("if (!PROBE && _undoCap && ovwIds.length && _tgtHeld > _undoCap && _rootTouchN > _undoCap) {");
    expect(REC).toContain("const _tgtHeld = Math.max(ovwIds.length, Number(profile.lastScan && profile.lastScan.fetched && (profile.lastScan.fetched.tgtTotal || profile.lastScan.fetched.tgt)) || 0);");
    // its own block, title and banner: it is not a "truncated scan" notice, and the dialog must not promise a restore point
    expect(REC).toContain("_noRestoreLine = sftkBigUpdateNoRestoreLine(objType, ovwIds.length, _undoCap, orgLabel(profile.targetOrg), _tgtHeld);");
    expect(REC).not.toContain('capWarnLines.push(sftkBigUpdateNoRestoreLine(');
    expect(REC).toContain('`⚠ Confirm the run — this ${_noRestoreWhat} cannot be rolled back`');
    expect(REC).toContain('<strong>No restore point for ${esc(objType)}</strong>');
    expect(REC).toContain("capWarnLines.length || _noRestoreLine || _fp");
  });
});

// THE PARENTS PAST A LIST REACH THE CHILD SCAN (2026-12-15, live: 120,000 parents and 3,000 children, of which the
// child scan listed 1,000 — the children of the 20,000 parents past the Changed list were in no list).
describe('a child scan is scoped to the parents past the lists too', () => {
  const F = extractFunctions('studio-scan.js', ['sftkScanMoreParents', 'sftkScanMoreCovers', 'sftkScanMoreScopeMax', 'sftkParentScopeCap', 'sftkScanBucketInfo', 'sftkBucketCapShipped']);
  const cap = (shown, total) => ({ shown, total, capped: total > shown, cap: shown || 5 });
  it('the carried parents of all four lists, per side', () => {
    const p = F.sftkScanMoreParents({ moreInsert: id(1) + id(2), moreChanged: id(3) + id(13), moreSame: id(4) + id(14) + id(5) + id(15), moreExtra: id(16) });
    expect(p.src).toEqual([id(1), id(2), id(3), id(4), id(5)]);
    expect(p.tgt).toEqual([id(13), id(14), id(15), id(16)]);
    expect(F.sftkScanMoreParents({})).toEqual({ src: [], tgt: [] });
    expect(F.sftkScanMoreParents({ moreSame: 'abc', moreExtra: 'x' })).toEqual({ src: [], tgt: [] });   // not whole Ids
  });
  it('a list is covered only when every record past it is carried', () => {
    expect(F.sftkScanMoreCovers({ moreChanged: (id(1) + id(2)).repeat(2) }, 'changed', 2)).toBe(true);
    expect(F.sftkScanMoreCovers({ moreChanged: id(1) + id(2) }, 'changed', 2)).toBe(false);
    expect(F.sftkScanMoreCovers({ moreSame: id(1) + id(2) }, 'identical', 1)).toBe(true);
    expect(F.sftkScanMoreCovers({ moreExtra: id(1) }, 'onlyInTarget', 1)).toBe(true);
    expect(F.sftkScanMoreCovers({ moreInsert: id(1) }, 'missingInTarget', 1)).toBe(true);
    expect(F.sftkScanMoreCovers({}, 'identical', 1)).toBe(false);
    expect(F.sftkScanMoreCovers({ moreSame: id(1) + id(2) }, 'linkMismatch', 1)).toBe(false);
  });
  it('the "parents were never in scope" note goes when they are carried, and stays for a list that is not', () => {
    const base = { missingInTarget: [], changed: Array(5).fill({}), identical: Array(5).fill({}), onlyInTarget: [],
      bucketCaps: { cap: 5, linkCap: 2000, missingInTarget: cap(0, 0), changed: cap(5, 7), identical: cap(5, 6), onlyInTarget: cap(0, 0) } };
    expect(F.sftkParentScopeCap(base)).toEqual({ buckets: ['changed', 'identical'], parentsMissed: 3 });
    expect(F.sftkParentScopeCap({ ...base, moreChanged: (id(1) + id(2)).repeat(2) })).toEqual({ buckets: ['identical'], parentsMissed: 1 });
    expect(F.sftkParentScopeCap({ ...base, moreChanged: (id(1) + id(2)).repeat(2), moreSame: id(3) + id(4) })).toBe(null);
  });
  it('the scan carries them for a root object only, up to a size of their own, and the child scan reads them', () => {
    expect(F.sftkScanMoreScopeMax()).toBe(400000);
    expect(SC).toContain("if (!scope && typeof sftkScanMoreScopeMax === 'function') {");
    expect(SC).toContain("if (identical.length > BUCKET_CAP && identical.length - BUCKET_CAP <= max) {");
    expect(SC).toContain("...(_moreSame ? { moreSame: _moreSame } : {}),");
    expect(SC).toContain("...(_moreExtra ? { moreExtra: _moreExtra } : {}),");
    expect(SC).toContain("const _moreP = (typeof sftkScanMoreParents === 'function') ? sftkScanMoreParents(scanBasis) : { src: [], tgt: [] };");
    expect(SC).toContain("    ..._moreP.src,\n    ...(scanBasis.missingInTarget || []).map(r => r.sourceId),");
    expect(SC).toContain("    ..._moreP.tgt,\n    ...(scanBasis.changed      || []).map(r => r.targetId),");
  });
});

describe('a child row under a parent past the lists is judged like any other', () => {
  const F = extractFunctions('studio-scan.js', ['sftkScanMoreSrc']);
  it('the carried parents, as the judges of a child row read them', () => {
    const m = F.sftkScanMoreSrc({ moreInsert: id(1), moreChanged: id(2) + id(12), moreSame: id(3) + id(13), moreExtra: id(14) });
    expect(m.missing).toEqual([id(1)]);
    expect(m.exists).toEqual([id(2), id(3)]);
    expect(m.pairs).toEqual([[id(2), id(12)], [id(3), id(13)]]);
    expect(F.sftkScanMoreSrc(null)).toEqual({ missing: [], exists: [], pairs: [] });
  });
  it('every place that decides a child row from its parent reads them', () => {
    // the Deploy page (which rows can be ticked, and the picks of a retry), the classic page, the run (which group a
    // child insert goes in, the one-pass plan) and the pairs a child is attached by
    expect(DEP.split("...pm.missing]);").length - 1).toBe(2);
    expect(DEP.split("...pm.exists]);").length - 1).toBe(2);
    expect(REC).toContain("const rootMissingBySrc = new Set([...missing.map(r => r.sourceId), ..._rootMore.missing]);");
    expect(REC).toContain("const rootMissingSrc   = new Set([...(rootScan.missingInTarget || []).map(r => r.sourceId), ..._rootMoreRun.missing]);");
    expect(REC).toContain("pMissingSet  = new Set([...(a.parentScan.missingInTarget || []).map(r => r.sourceId), ..._pm.missing]);");
    expect(REC).toContain("parentMissing: new Set([...(ps.missingInTarget || []).map(r => r.sourceId), ..._om.missing]),");
    expect(REC).toContain("for (const pr of (typeof sftkScanMoreSrc === 'function' ? sftkScanMoreSrc(_pScan) : { missing: [], exists: [], pairs: [] }).pairs) if (!_pairs.has(pr[0])) _pairs.set(pr[0], pr[1]);");
  });
});
