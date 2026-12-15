// Owner 2026-12-06/07, on a Contact written without its Account and then listed under Insert again, with its own copy
// under In target only: "why the contact didn't match"; on matching it by its key instead: "I'm not sure it's the
// correct scalable way to fix it". The fix is identity, not the key: the pair the deployment kept (or the stamp on
// the record) is checked against the children outside the tracked parents too, and the pair lands under Link differs.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const { sftkIdentityStrays: S } = extractFunctions('sftk-matching.js', ['sftkIdentityStrays']);
const scan = readFileSync('studio-scan.js', 'utf8'), dep = readFileSync('studio-deploy.js', 'utf8'), rec = readFileSync('studio-reconcile.js', 'utf8');
const T1 = '003h9000005Dfc8AAC', T2 = '003h9000005Dfc9AAC', T3 = '003h9000005DfcAAAS';

describe('remembered target records a child scan did not read', () => {
  it('asks for the remembered pair of a source record when the scan does not hold it', () => {
    expect(S([{ Id: 'S1' }, { Id: 'S2' }], new Set([T2]), { S1: T1, S2: T2 }, '__new__', 10)).toEqual({ ids: [T1], more: 0 });
  });
  it('never asks for insert-as-new, for a value that is not an Id, for a record of another scan, or twice', () => {
    expect(S([{ Id: 'S1' }, { Id: 'S2' }, { Id: 'S3' }, { Id: 'S4' }], new Set(), { S1: '__new__', S2: "x' OR Name != '", S3: T1, S4: T1, S9: T2 }, '__new__', 10)).toEqual({ ids: [T1], more: 0 });
    expect(S([], new Set(), { S1: T1 }, '__new__', 10)).toEqual({ ids: [], more: 0 });
    expect(S([{ Id: 'S1' }], null, null, '__new__', 10)).toEqual({ ids: [], more: 0 });
  });
  it('past the cap it counts what it leaves out', () => {
    expect(S([{ Id: 'S1' }, { Id: 'S2' }, { Id: 'S3' }], new Set(), { S1: T1, S2: T2, S3: T3 }, '__new__', 2)).toEqual({ ids: [T1, T2], more: 1 });
  });
});

describe('a child outside the tracked parents is matched by identity, never by its key', () => {
  it('the identity check of a child scan also sees the children under no parent and the remembered ones', () => {
    expect(scan).toContain('for (const tr of _orphanRecs) add(tr);');
    expect(scan).toContain('const stray = sftkIdentityStrays(srcRes.records || [], have, mem, SFTK_MEM_NEW, 2000);');
    expect(scan).toContain('identityExtra.length ? (tgtRes.records || []).concat(identityExtra) : (tgtRes.records || []), mem, _stampF, SFTK_MEM_NEW);');
    // they take no part in key matching: the key indexes still read tgtRes.records alone
    expect(scan).toContain('const tMap = collectKeys(tgtRes.records || [], tgtMatching);');
  });
  it('a record paired this way is not listed as a possible orphan as well', () => {
    expect(scan).toContain('if (!tr?.Id || seenTgt.has(tr.Id) || memPairedTgt.has(tr.Id)) continue;');
  });
  it('a limit or a failed read is said, with what to do', () => {
    expect(scan).toContain('Press 🔄 Rescan; if it stays, pair it by hand in Match Review.');
    expect(scan).toContain('Deploy the parents first and rescan, or narrow the record filter.');
  });
});

describe('the children of a parent whose own link differs', () => {
  it('are read by the scan', () => {
    expect(scan).toContain('...(scanBasis.linkMismatch    || []).map(r => r.sourceId)');
    expect(scan).toContain('...(scanBasis.linkMismatch || []).map(r => r.targetId),');
    expect(scan).toContain("const feeds = ['missingInTarget', 'changed', 'identical', 'onlyInTarget', 'linkMismatch'];");
  });
  it('can be ticked, and the run attaches them to that parent', () => {
    // 2026-12-15: both lines also take the parents a scan carries past its lists (...pm.exists / ..._om.exists)
    expect((dep.match(/\.\.\.\(ps\.linkMismatch \|\| \[\]\)\.map\(r => r\.sourceId\), \.\.\.pm\.exists\]\);/g) || []).length).toBe(2);
    expect(rec).toContain('parentExists: new Set([...[...(ps.changed || []), ...(ps.identical || []), ...(ps.linkMismatch || [])].map(r => r.sourceId), ..._om.exists]),');
    expect(rec).toContain('const _pairs = new Map([...(_pScan.changed || []), ...(_pScan.identical || []), ...(_pScan.linkMismatch || [])].filter(');
  });
});
