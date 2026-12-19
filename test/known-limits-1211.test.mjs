// backlog 2026-11-29: "in the known limits we need to say hm records we support in every operation". Known limits
// in CHANGELOG.md carries one bullet per operation; every number in a bullet is held here against the constant in
// the code, so a limit that is raised (the lists went 5,000 -> 50,000 -> 100,000 on 2026-11-30) fails this file
// until the text follows.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const MD = read('CHANGELOG.md');
// the limits stand in the section of the version they describe (release review 2026-12-19: they were under 1.0.0)
const AT = MD.indexOf('### Known limits');
const SEC = MD.slice(AT, MD.indexOf('\n## ', AT));
const BULLETS = SEC.split(/\n(?=- )/).slice(1).map(b => b.replace(/\s*\n\s+/g, ' ').trim());
const bullet = title => {
  const hit = BULLETS.filter(b => b.startsWith(`- **${title}`));
  expect(hit.length, title).toBe(1);
  return hit[0];
};
const fmt = n => Number(n).toLocaleString('en-US');
// The one number a pattern captures in a source file (exactly one match, or the test says which pattern broke).
const num = (file, re) => {
  const all = [...read(file).matchAll(new RegExp(re.source, 'g'))];
  expect(all.length, `${file}: ${re}`).toBe(1);
  return Number(String(all[0][1]).replace(/_/g, ''));
};
// Every number written in a bullet is either backed by the code or a measured / worked figure named here.
const numbersIn = text => [...text.matchAll(/\d[\d,]*\d|\d/g)].map(m => Number(m[0].replace(/,/g, '')));
const onlyThese = (text, allowed) => { for (const n of numbersIn(text)) expect(allowed, `${n} in: ${text.slice(0, 60)}`).toContain(n); };

const BG = 'background.js';
const C = {
  list:        num('studio-scan.js', /const BUCKET_CAP = (\d+);/),
  linkList:    num('studio-scan.js', /const LINK_CAP {3}= (\d+);/),
  bulkFrom:    num(BG, /const BULK_MIN = Number\(profile\?\.bulkThreshold\) > 0 \? Number\(profile\.bulkThreshold\) : (\d+);/),
  batchMax:    num(BG, /const BATCH_SIZE = Math\.max\(1, Math\.min\((\d+), Number\(profile\?\.batchSize\) \|\| 200\)\);/),
  uploadMb:    num(BG, /const SFTK_BULK_UPLOAD_BYTES = (\d+) \* 1024 \* 1024;/),
  probeFirst:  num('studio-reconcile.js', /const SFTK_PROBE_UPD_MAX = (\d+);/),
  probeAll:    num('studio-reconcile.js', /const SFTK_PROBE_ALL_MAX = (\d+);/),
  piiReread:   num(BG, /const ids = written\.slice\(0, (\d+)\);/),
  piiSuggest:  num('studio-builder.js', /FROM \$\{obj\} ORDER BY LastModifiedDate DESC LIMIT (\d+)` \}\);/),
  rbSlice:     num('studio-undo.js', /const SLICE = (\d+);/),
  rbDeleted:   num('sftk-undo.js', /deletedRecords: r\.deletedRecords\.slice\(0, (\d+)\)/),
  rbRestored:  num('sftk-undo.js', /restoredRecords: r\.restoredRecords\.slice\(0, (\d+)\)/),
  rbFailed:    num('sftk-undo.js', /failedRecords: r\.failedRecords\.slice\(0, (\d+)\)/),
  rbBin:       num('studio-rollback.js', /const SFTK_RB_BIN_CAP = (\d+);/),
  bringMax:    num(BG, /const SFTK_BRING_MAX = (\d+);/),
  bringCheck:  num(BG, /const SFTK_BRING_CHECK_MAX = (\d+);/),
  bringDepth:  num(BG, /const SFTK_BRING_DEPTH = (\d+);/),
  filePairs:   num('studio-scan.js', /const FILE_PAIR_CAP = (\d+);/),
  fileMb:      num(BG, /Number\(opts\.maxBytes\) : (\d+) \* 1024 \* 1024;/),
  fcCopy:      num('field-cleaner.js', /const FC_COPY_CAP {2}= (\d+);/),
  fcCopyUndo:  num('field-cleaner.js', /const FC_COPY_UNDO = (\d+);/),
  fcSample:    num('field-cleaner.js', /query: `SELECT \$\{fld\} FROM \$\{obj\} LIMIT (\d+)` \}\);/),
  fcBackup:    num('field-cleaner.js', /const CAP = (\d+);\n\s+\/\/ Try with Name/),
  interviews:  num('sftk-flowinterviews.js', /FROM FlowInterview ORDER BY CreatedDate DESC LIMIT (\d+)'/),
  wfActive:    num('popup.js', /const SFTK_WF_ACTIVE_MAX = (\d+);/),
  history:     num('sftk-history.js', /const SFTK_HISTORY_CAP = (\d+);/),
  wipeSlice:   num(BG, /const chunk = ids\.slice\(i, i \+ (\d+)\);\n\s+const errBefore/),
};
const undo = extractFunctions('sftk-undo.js', ['sftkUndoMaxRows', 'sftkUndoMaxRuns', 'sftkUndoRowCap']);
const { sftkProbeLimits, sftkProbeDupeParts, sftkFilePlan, sftkRunPartSize } = extractFunctions(BG, ['sftkProbeLimits', 'sftkProbeDupeParts', 'sftkFilePlan', 'sftkRunPartSize']);
const PL = sftkProbeLimits(false), PLALL = sftkProbeLimits(true);

describe('Known limits: the section', () => {
  it('is the last section of the file and holds one bullet per operation', () => {
    expect(SEC.indexOf('\n## ')).toBe(-1);
    for (const t of ['How many records — a deployment.', 'How many records — a dry run.', 'How many records — data blending.',
      'How many records — a scan.', 'How many records — a rollback.', 'How many records — parents outside the deployment.',
      'How many records — files.', 'How many records — Field Cleaner.', 'How many records — Flows.', 'How many entries — History.',
      'How many records — Org Seeder (Labs).', 'Which objects a data deployment takes.']) bullet(t);
  });
  it('names the feature as the app does, and promises nothing of a dry run that is not so', () => {
    expect(SEC).not.toMatch(/\bfake|fabricat|PII masking|\bmasked\b/i);
    expect(SEC).not.toMatch(/dry run (switches|turns) (nothing|no automation) off/i);
  });
  it('a bullet about a tool the store build leaves out says (Labs) on its first line, so pack_store.py drops it', () => {
    const raw = SEC.split('\n').filter(l => /Org Seeder/.test(l));
    expect(raw.length).toBe(1);
    expect(raw[0]).toMatch(/^- \*\*How many records — Org Seeder \(Labs\)\.\*\*/);
    // and no other bullet's title trips the strip list of pack_store.py
    for (const b of BULLETS.filter(x => !x.includes('(Labs)'))) expect(b).not.toMatch(/^- \*\*[^*]*(Picklist Manager|Sequence|Deploy Readiness|Licenses|License Manager|Masked fields|PII mask)/);
  });
});

describe('Known limits: every number is the one in the code', () => {
  it('a deployment', () => {
    const b = bullet('How many records — a deployment.');
    expect(b).toContain(`The lists of the Deploy page show up to ${fmt(C.list)} inserts and ${fmt(C.list)} updates of an object`);
    expect(b).toContain('The records past a list are carried by the scan and selected as a whole with All, so one run writes them too');
    expect(b).toContain(`Under ${fmt(C.bulkFrom)} records of an object go in synchronous calls of up to ${C.batchMax} records (the batch size, 1–${C.batchMax})`);
    expect(b).toContain(`From ${fmt(C.bulkFrom)} the run uses Bulk API 2.0, in uploads of ${C.uploadMb} MB each`);
    expect(b).toContain(`A restore point is taken when the target object holds up to ${fmt(undo.sftkUndoMaxRows())} records`);
    expect(undo.sftkUndoRowCap('update')).toBe(undo.sftkUndoMaxRows());
    // 2026-12-14: the engine's parts (executeProfileTransferParts), and what was measured of them (test/volume-parts-1214.test.mjs)
    expect(b).toContain(`The engine itself reads and writes an object in parts of ${fmt(sftkRunPartSize())} records, one after the other in Id order`);
    expect(b).toContain(`a simulated Salesforce: ${fmt(10 * sftkRunPartSize())} records in 10 parts`);
    expect(b).toContain('Above 120,000 nothing was run against a real org');   // 2026-12-15: 120,000 inserted, updated and both rolled back, live
    // the measured figures of the 2026-11-30 volume test and the worked example
    onlyThese(b, [C.list, C.bulkFrom, C.batchMax, C.uploadMb, undo.sftkUndoMaxRows(), 1, 2.0, 2, 0, 120000, 102, 3, 7, 12, 6, 300000, 3000, 500, 2000, 119500, sftkRunPartSize(), 10 * sftkRunPartSize(), 10]);
  });
  it('a dry run', () => {
    const b = bullet('How many records — a dry run.');
    expect(PL.sample * PL.maxWindows).toBe(C.probeFirst);
    expect(PLALL.sample * PLALL.maxWindows).toBe(sftkRunPartSize());   // 2026-12-17: one part of a dry run; a larger selection goes part by part
    expect(C.probeAll).toBe(2000000);
    expect(b).toContain(`${PL.sample} records of an object in each rolled-back transaction`);
    expect(b).toContain(`It checks the first ${fmt(C.probeFirst)} inserts and ${fmt(C.probeFirst)} updates of an object`);
    expect(b).toContain(`every selected record: a selection above ${fmt(sftkRunPartSize())} records of an object is checked ${fmt(sftkRunPartSize())} at a time`);
    // duplicates inside the run: what sftkProbeDupeParts takes of a large object at the full batch size, and at batch size 1
    const idx = Array.from({ length: 6000 }, (_, i) => i);
    const take = batch => sftkProbeDupeParts(idx, batch, PL.maxSubs, PL.sample).take;
    const big = take(C.batchMax);
    expect(take(50)).toBe(take(100));
    expect(b).toContain(`first ${fmt(big)} records of an object that passed (the first ${take(50)} at some batch sizes, 50 and 100 among them)`);
    expect(b).toContain(`Up to ${PL.maxSubs} object levels in one dry run`);
    expect(b).toContain(`Above ${fmt(C.bulkFrom)} records the real run goes through a different API`);
    onlyThese(b, [PL.sample, C.probeFirst, sftkRunPartSize(), big, PL.maxSubs, C.bulkFrom, 1, 4, 7, 12, 50000, 120000, 50, 100]);
  });
  it('data blending', () => {
    const b = bullet('How many records — data blending.');
    expect(b).toContain(`re-reads the first ${fmt(C.piiReread)} written records of an object`);
    expect(b).toContain(`Suggest PII treatments reads ${C.piiSuggest} records of an object`);
    expect(b).toContain(`of 8,000 written Contacts, ${fmt(C.piiReread)} are read back and the line says so; the other ${fmt(8000 - C.piiReread)} went`);
    onlyThese(b, [C.piiReread, C.piiSuggest, 8000, 8000 - C.piiReread]);
  });
  it('a scan', () => {
    const b = bullet('How many records — a scan.');
    expect(b).toContain(`holds its first ${fmt(C.list)} records, and link differs its first ${fmt(C.linkList)}`);
    onlyThese(b, [C.list, C.linkList]);
  });
  it('a rollback', () => {
    const b = bullet('How many records — a rollback.');
    expect(b).toContain(`Never Bulk: ${C.rbSlice} records in each call`);
    expect(b).toContain(`Restore points are kept for the newest ${undo.sftkUndoMaxRuns()} runs`);
    expect(C.rbRestored).toBe(C.rbDeleted);
    expect(b).toContain(`names the first ${fmt(C.rbDeleted)} deleted and the first ${fmt(C.rbRestored)} restored records of an object and the first ${C.rbFailed} that Salesforce refused`);
    expect(b).toContain(`from the Recycle Bin of the org, up to ${fmt(C.rbBin)} records`);
    expect(b).toContain(`a run that inserted ${fmt(C.list)} records is taken back in ${fmt(C.list / C.rbSlice)} calls, and its report names ${fmt(C.rbDeleted)} of them and counts ${fmt(C.list)}`);
    onlyThese(b, [C.rbSlice, undo.sftkUndoMaxRuns(), C.rbDeleted, C.rbFailed, C.rbBin, C.list, C.list / C.rbSlice]);
  });
  it('parents outside the deployment', () => {
    const b = bullet('How many records — parents outside the deployment.');
    expect(b).toContain(`up to ${fmt(C.bringMax)} records in one run, up to ${C.bringDepth} levels up`);
    expect(b).toContain(`only for an object with up to ${fmt(C.bringCheck)} records in the run`);
    expect(12000).toBeGreaterThan(C.bringCheck);   // the example has to be past the limit
    onlyThese(b, [C.bringMax, C.bringDepth, C.bringCheck, 12000]);
  });
  it('files', () => {
    const b = bullet('How many records — files.');
    expect(b).toContain(`A file larger than ${C.fileMb} MB is skipped and named in the result`);
    const mb = n => n * 1024 * 1024;
    const plan = sftkFilePlan([{ verId: 'v1', docId: 'd1', title: 'video', size: mb(40), linkedTo: ['s1'] }, { verId: 'v2', docId: 'd2', title: 'pdf', size: mb(2), linkedTo: ['s1'] },
      { verId: 'v3', docId: 'd3', title: 'edge', size: mb(C.fileMb), linkedTo: ['s1'] }], {}, { s1: 't1' }, {});
    expect(plan.skippedSize.map(x => x.title)).toEqual(['video']);          // the example of the bullet: 40 MB stays, 2 MB goes
    expect(plan.creates.map(x => x.title).sort()).toEqual(['edge', 'pdf']);  // exactly the limit still goes
    expect(b).toContain(`a scan also compares the files of its first ${fmt(C.filePairs)} records that are in both orgs, and says so when there are more`);
    expect(read('studio-scan.js')).toContain("profile?.tree?.includeFiles === true && (identical.length + changed.length)");   // the root object, matched records
    expect(read('studio-builder-modals.js')).toContain('file check covered the first ${liveScan.fileDrift.pairsChecked} of ${liveScan.fileDrift.pairsTotal} matched pairs');
    onlyThese(b, [C.fileMb, C.filePairs, 40, 2]);
  });
  it('Field Cleaner', () => {
    const b = bullet('How many records — Field Cleaner.');
    expect(b).toContain(`for up to ${fmt(C.fcCopy)} records in one run, 200 in each call`);
    expect(read('field-cleaner.js')).toContain('const chunk = targets.slice(i, i + 200);');
    expect(b).toContain(`History can take a copy back when it wrote up to ${fmt(C.fcCopyUndo)} records`);
    expect(b).toContain(`it reads the first ${fmt(C.fcSample)} records and says the verdict is partial`);
    expect(b).toContain(`saves the first ${fmt(C.fcBackup)} records that hold a value`);
    onlyThese(b, [C.fcCopy, 200, C.fcCopyUndo, C.fcSample, C.fcBackup]);
  });
  it('Flows', () => {
    const b = bullet('How many records — Flows.');
    expect(b).toContain(`its newest ${fmt(C.interviews)}`);
    expect(b).toContain(`for the first ${C.wfActive} rules`);
    expect(b).toContain('"state not read"');
    expect(read('popup.js')).toContain("'state not read'");
    onlyThese(b, [C.interviews, C.wfActive]);
  });
  it('History', () => {
    const b = bullet('How many entries — History.');
    expect(b).toContain(`keeps its newest ${C.history} entries at hand`);
    onlyThese(b, [C.history]);
  });
  it('Org Seeder', () => {
    const b = bullet('How many records — Org Seeder (Labs).');
    expect(b).toContain(`Bulk API 2.0 from ${fmt(C.bulkFrom)} records included`);
    expect(b).toContain(`A wipe deletes every record of an object, ${C.wipeSlice} in each call`);
    expect(read('studio-seed.js')).toContain("type: 'SF_EXECUTE_PROFILE_TRANSFER', profile: prof,");   // a seed IS a deployment run
    onlyThese(b, [C.bulkFrom, C.wipeSlice, 2.0, 2, 0]);
  });
  it('which objects: the badge words are the ones the builder shows', () => {
    const b = bullet('Which objects a data deployment takes.');
    const B = read('studio-builder.js');
    for (const w of ['not deployable', 'read the note']) { expect(b).toContain(`"${w}"`); expect(B).toContain(`'${w}'`); }
    expect(b).toContain('📎 Files'); expect(b).toContain('🎯 Pick Records');
    onlyThese(b, [2]);   // Product2
  });
});
