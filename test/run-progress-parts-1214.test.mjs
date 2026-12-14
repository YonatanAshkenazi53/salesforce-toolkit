// 2026-12-14 (volume above 100,000): an object worked through in parts (background.js, executeProfileTransferParts)
// keeps ONE card in the live run view. Its numbers are those of the part being written; the card says which part it
// is and how many records the earlier parts sent. A later engine call of the same run that is not a part says no part.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';

const P = extractFunctions('sftk-run-progress.js', ['sftkRunProgressNewState', '_sftkRunCardKey', '_sftkRunCard', 'sftkRunProgressReduce', 'sftkRunFmtDur', 'sftkRunFmtN', 'sftkRunProgressCardText']);
const text = (st, obj) => P.sftkRunProgressCardText([...st.cards.values()].find(c => c.obj === obj), 100000);

describe('the live run view: an object in parts', () => {
  it('one card, the part named, the earlier parts counted', () => {
    const st = P.sftkRunProgressNewState();
    const ev = (e, t) => P.sftkRunProgressReduce(st, e, t);
    ev({ phase: 'start' }, 1000);
    ev({ phase: 'part', obj: 'Account', part: 1, parts: 3, before: 0, all: 250000 }, 1000);
    ev({ phase: 'node', obj: 'Account' }, 1000);
    expect(text(st, 'Account').title).toBe('Account · part 1 of 3');
    expect(text(st, 'Account').stateText).toBe('reading records…');
    ev({ phase: 'fetched', obj: 'Account', count: 100000 }, 2000);
    ev({ phase: 'batch', obj: 'Account', done: 100000, total: 100000, created: 99900, failed: 100 }, 9000);
    expect(text(st, 'Account').numsText).toBe('100,000 / 100,000 written · 99,900 created · 100 failed');   // part 1: nothing before it
    ev({ phase: 'part', obj: 'Account', part: 2, parts: 3, before: 100000, all: 250000 }, 9000);
    ev({ phase: 'node', obj: 'Account' }, 9000);
    ev({ phase: 'fetched', obj: 'Account', count: 100000 }, 10000);
    ev({ phase: 'batch', obj: 'Account', done: 40000, total: 100000, created: 40000, failed: 0 }, 15000);
    const t = text(st, 'Account');
    expect(t.title).toBe('Account · part 2 of 3');
    expect(t.numsText).toBe('40,000 / 100,000 written · 40,000 created · 100,000 of 250,000 sent in the earlier part(s)');
    expect(st.cards.size).toBe(1);
    // a later call of the same run for the same object that is not a part: the card says no part
    ev({ phase: 'node', obj: 'Account' }, 20000);
    expect(text(st, 'Account').title).toBe('Account');
  });
  it('an object that is not in parts reads as it always did', () => {
    const st = P.sftkRunProgressNewState();
    P.sftkRunProgressReduce(st, { phase: 'node', obj: 'Contact' }, 1000);
    P.sftkRunProgressReduce(st, { phase: 'fetched', obj: 'Contact', count: 10 }, 1000);
    P.sftkRunProgressReduce(st, { phase: 'batch', obj: 'Contact', done: 10, total: 10, created: 10, failed: 0 }, 2000);
    const t = text(st, 'Contact');
    expect(t.title).toBe('Contact'); expect(t.numsText).toBe('10 / 10 written · 10 created');
    // one part only is not "in parts"
    P.sftkRunProgressReduce(st, { phase: 'part', obj: 'Lead', part: 1, parts: 1, before: 0, all: 5 }, 1000);
    P.sftkRunProgressReduce(st, { phase: 'node', obj: 'Lead' }, 1000);
    expect(text(st, 'Lead').title).toBe('Lead');
  });
});
