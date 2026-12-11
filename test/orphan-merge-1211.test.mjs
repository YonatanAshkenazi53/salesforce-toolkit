// 2026-12-11 — backlog, the two duplicate accounts: "we might offer to merge them, no?". The merge exists
// (_depMergeCopies); the known gap was a record under In target only — a possible orphan above all — that carries the
// match key of a target record the scan paired with the source. The target then holds two records of one key and no
// list offered the merge. sftkDepTargetCopies finds them; the offer runs the same merge, the paired record ticked to stay.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
globalThis.esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); globalThis.orgLabel = u => 'org ' + String(u);
const F = extractFunctions('studio-deploy.js', ['sftkDepOneSidedDups', 'sftkDepPairedDups', 'sftkDepKeyUsable', 'sftkDepTargetCopies', 'sftkDepRepeatedNames', '_depTargetCopiesHtml']);
const DV = read('studio-deploy.js');
globalThis.SFTK_DEP_TCOPY_TIP = /const SFTK_DEP_TCOPY_TIP = '([^']+)';/.exec(DV)[1];
const SEP = String.fromCharCode(1);
const key = r => String(r.matchKey == null ? '' : r.matchKey).split(SEP).join(' · ');
const copies = (scan, known) => F.sftkDepTargetCopies(scan, key, known);

describe('sftkDepTargetCopies: an In target only record with the key of a paired target record', () => {
  it('same key: one group, the paired record first and named as the one that stays', () => {
    const scan = { identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1' }], onlyInTarget: [{ matchKey: 'Acme', targetId: 't2', orphan: true }] };
    expect(copies(scan)).toEqual([{ name: 'Acme', side: 'tgt', ids: ['t1', 't2'], keepId: 't1', matched: 1, extras: 1, orphans: 1, byIdentity: 0 }]);
  });
  it('the paired record is found on Changed and on Link differs too', () => {
    const scan = {
      changed: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1', fields: ['Phone'] }], linkMismatch: [{ matchKey: 'Birch', sourceId: 's2', targetId: 't3' }],
      onlyInTarget: [{ matchKey: 'Acme', targetId: 't2', orphan: true }, { matchKey: 'Birch', targetId: 't4', orphan: true }],
    };
    expect(copies(scan).map(g => [g.name, g.ids])).toEqual([['Acme', ['t1', 't2']], ['Birch', ['t3', 't4']]]);
  });
  it('a record that is not a possible orphan counts as a copy as well, and is not called an orphan', () => {
    const scan = { identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1' }], onlyInTarget: [{ matchKey: 'Acme', targetId: 't2' }] };
    expect(copies(scan)[0]).toMatchObject({ ids: ['t1', 't2'], extras: 1, orphans: 0 });
  });
  it('a different key: nothing — also when it differs by case or by a space only', () => {
    const scan = { identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1' }], onlyInTarget: [{ matchKey: 'Acme Ltd', targetId: 't2', orphan: true }, { matchKey: 'acme', targetId: 't3', orphan: true }, { matchKey: 'Acme ', targetId: 't4', orphan: true }] };
    expect(copies(scan)).toEqual([]);
  });
  it('a key with a blank part is compared whole: a blank part is not a wildcard', () => {
    const scan = {
      identical: [{ matchKey: `Ann Lee${SEP}Acme`, sourceId: 's1', targetId: 't1' }, { matchKey: `Bo Roy${SEP}`, sourceId: 's2', targetId: 't5' }],
      onlyInTarget: [{ matchKey: `Ann Lee${SEP}`, targetId: 't2', orphan: true }, { matchKey: `Bo Roy${SEP}`, targetId: 't6', orphan: true }],
    };
    // Ann Lee of no account is not Ann Lee of Acme; Bo Roy holds the same blank part in both records, so the keys are equal
    expect(copies(scan)).toEqual([{ name: 'Bo Roy · ', side: 'tgt', ids: ['t5', 't6'], keepId: 't5', matched: 1, extras: 1, orphans: 1, byIdentity: 0 }]);
  });
  it('a record without a key is never a copy: an empty key, every part blank, and the scan stand-ins', () => {
    for (const k of ['', null, undefined, SEP, ` ${SEP} `, '(no key)', '(by identity)']) {
      expect(F.sftkDepKeyUsable(k), JSON.stringify(k)).toBe(false);
      expect(copies({ identical: [{ matchKey: k, sourceId: 's1', targetId: 't1' }], onlyInTarget: [{ matchKey: k, targetId: 't2', orphan: true }] })).toEqual([]);
    }
    expect(F.sftkDepKeyUsable('Acme')).toBe(true);
    expect(F.sftkDepKeyUsable(`${SEP}Acme`)).toBe(true);
  });
  it('three copies: the paired record and both unpaired ones are one group, in that order', () => {
    const scan = { identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1' }], onlyInTarget: [{ matchKey: 'Acme', targetId: 't2', orphan: true }, { matchKey: 'Other', targetId: 't8' }, { matchKey: 'Acme', targetId: 't3' }] };
    expect(copies(scan)).toEqual([{ name: 'Acme', side: 'tgt', ids: ['t1', 't2', 't3'], keepId: 't1', matched: 1, extras: 2, orphans: 1, byIdentity: 0 }]);
  });
  it('three copies: the one-org list would merge the two unpaired ones only, so the name is counted once, with its paired record', () => {
    const scan = { identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1' }], onlyInTarget: [{ matchKey: 'Acme', targetId: 't2', orphan: true }, { matchKey: 'Acme', targetId: 't3', orphan: true }] };
    expect(F.sftkDepOneSidedDups(scan, key)).toEqual([{ name: 'Acme', side: 'tgt', ids: ['t2', 't3'], paired: 1 }]);
    expect(F.sftkDepRepeatedNames(scan, key)).toBe(1);
  });
  it('two paired records of the key: both are listed before the unpaired one, the first stays', () => {
    const scan = { identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1', viaStamp: true }], changed: [{ matchKey: 'Acme', sourceId: 's2', targetId: 't7', viaMemory: true, fields: [] }], onlyInTarget: [{ matchKey: 'Acme', targetId: 't2', orphan: true }] };
    expect(copies(scan)).toEqual([{ name: 'Acme', side: 'tgt', ids: ['t7', 't1', 't2'], keepId: 't7', matched: 2, extras: 1, orphans: 1, byIdentity: 2 }]);
  });
  it('a pair found by the identity field or an earlier run is flagged: its key may be the source record\'s', () => {
    const scan = { identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1', viaMemory: true }], onlyInTarget: [{ matchKey: 'Acme', targetId: 't2', orphan: true }] };
    expect(copies(scan)[0].byIdentity).toBe(1);
  });
  it('a name the scan already lists with its copies (scan.dupKeys) is left to that list', () => {
    const scan = {
      identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1', viaMemory: true }], onlyInTarget: [{ matchKey: 'Acme', targetId: 't2' }, { matchKey: 'Birch', targetId: 't4', orphan: true }],
      changed: [{ matchKey: 'Birch', sourceId: 's2', targetId: 't3', fields: [] }],
      dupKeys: { rows: 2, groups: [{ key: 'Acme', src: [], nSrc: 0, tgt: ['t1', 't2'], nTgt: 2 }] },
    };
    const paired = F.sftkDepPairedDups(scan, key, F.sftkDepOneSidedDups(scan, key));
    expect(paired.map(g => g.name)).toEqual(['Acme']);
    expect(copies(scan, paired).map(g => g.name)).toEqual(['Birch']);
    expect(F.sftkDepRepeatedNames(scan, key)).toBe(2);
  });
  it('the same record on both lists, a row with no id, an empty scan: nothing, and no throw', () => {
    expect(copies({ identical: [{ matchKey: 'Acme', sourceId: 's1', targetId: 't1' }], onlyInTarget: [{ matchKey: 'Acme', targetId: 't1' }, { matchKey: 'Acme' }, null] })).toEqual([]);
    expect(copies({})).toEqual([]);
    expect(copies(null)).toEqual([]);
  });
  it('a child object: its scan is read the same way, the key shown as the label of its parts', () => {
    const root = { identical: [{ matchKey: 'Acme', sourceId: 'a1', targetId: 'b1' }], onlyInTarget: [], children: { Contacts: {
      identical: [{ matchKey: `Ann Lee${SEP}ann@acme.test`, sourceId: 'c1', targetId: 'd1' }],
      onlyInTarget: [{ matchKey: `Ann Lee${SEP}ann@acme.test`, targetId: 'd2', orphan: true }, { matchKey: `Cy Poe${SEP}cy@acme.test`, targetId: 'd3', orphan: true }],
    } } };
    expect(copies(root)).toEqual([]);
    expect(copies(root.children.Contacts)).toEqual([{ name: 'Ann Lee · ann@acme.test', side: 'tgt', ids: ['d1', 'd2'], keepId: 'd1', matched: 1, extras: 1, orphans: 1, byIdentity: 0 }]);
  });
});

describe('the list under Needs a decision', () => {
  const p = { sourceOrg: 'https://src.example', targetOrg: 'https://tgt.example/' };
  const g = { name: 'Acme <b>', side: 'tgt', ids: ['001A', '001B', '001C'], keepId: '001A', matched: 1, extras: 2, orphans: 1, byIdentity: 1 };
  const html = F._depTargetCopiesHtml(p, [g], 3);
  it('no group, no list', () => { expect(F._depTargetCopiesHtml(p, [], 0)).toBe(''); });
  it('names the paired record and the ones with no pair, and what a run does with each', () => {
    expect(html).toContain('1 paired with its own record in');
    expect(html).toContain('a run updates it');
    expect(html).toContain('2 with no pair — a run leaves them as they are (1 of them possible orphan: the link field is empty)');
    expect(html).toContain('the merge dialog shows the values of each record before anything is written');
    expect(html).toContain('Showing 1 of 3 names');
  });
  it('links each record in the target org and escapes the name', () => {
    expect(html).toContain('href="https://tgt.example/lightning/r/001A/view"');
    expect(html).toContain('>paired ↗</a>');
    expect(html).toContain('>copy 2 ↗</a>');
    expect(html).toContain('Acme &lt;b>');
    expect(html).not.toContain('Acme <b>');
  });
  it('says what to do: merge, or leave or delete the one with no pair', () => {
    expect(html).toContain('Merge them here. The paired record is ticked to stay');
    expect(html).toContain('Leave them, or delete the one with no pair under 🔵 In target only');
    expect(html).toContain('data-dep-tcopy-merge="Acme &lt;b>"');
    expect(html).toContain('🔀 Merge the 3</button>');
  });
});

describe('the offer runs the one merge there is', () => {
  it('the button calls _depMergeCopies on the target with the paired record to keep — a child object by its name', () => {
    expect(DV).toContain("if (g) _depMergeCopies(p, 'tgt', g.name, g.ids, { ...(isRoot ? {} : { obj: cur.obj }), keepId: g.keepId });");
    expect(DV.split('sftkMergeRun(').length - 1).toBe(1);   // no second merge path
  });
  it('the dialog ticks the named record, falls back to the suggestion when it was not read, and says why it is ticked', () => {
    const flow = DV.slice(DV.indexOf('async function _depMergeCopies('), DV.indexOf('async function _depRescan('));
    expect(flow).toContain("const keepAt = opts.keepId ? recs.findIndex(r => String(r.Id || '').slice(0, 15) === String(opts.keepId).slice(0, 15)) : -1;");
    expect(flow).toContain('const keep0 = keepAt >= 0 ? keepAt : sftkMergeSuggestKeep(recs, okFields);');
    expect(flow).toContain('Ticked for you: the record paired with the source, so the pair is kept.');
    expect(flow).toContain('💡 paired with the source');
  });
  it('the In target only row carries the note and the button; a one-org group of the same name is left out', () => {
    expect(DV).toContain('>copy of a paired record</span>');
    expect(DV).toContain('🔀 Merge into the paired record</button>');
    expect(DV).toContain("sftkDepOneSidedDups(s, key).filter(g => !(g.side === 'tgt' && tgtCopiesAll.some(c => c.name === g.name)))");
    expect(DV).toContain('${_depTargetCopiesHtml(p, tgtCopiesAmb.slice(0, 50), tgtCopiesAmb.length)}');
  });
});
