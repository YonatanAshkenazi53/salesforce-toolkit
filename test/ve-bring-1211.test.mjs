// Owner 2026-12-11, on the record window of a Contact whose Account is outside the deployment and not in the target,
// drawn as an orange warning under an empty box ("still empty."): the run brings that parent along, so the line says
// what the lookup is written as; the warning stays only for an object a run never creates, with what to do.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const ve = readFileSync(new URL('../studio-valueedit.js', import.meta.url), 'utf8');
const V = extractFunctions('studio-valueedit.js', ['sftkVeBringable']);
const B = extractFunctions('background.js', ['sftkBringableParent']);
const list = (src, fn) => { const i = src.indexOf('function ' + fn + '('); const body = src.slice(i, src.indexOf('return !!refObj', i)); return [...body.matchAll(/'([A-Za-z0-9]+)'/g)].map(m => m[1]).sort(); };

describe('the record window and a parent the run brings along', () => {
  it('the page and the engine hold the same list of objects a run never creates', () => {
    const bg = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
    const a = list(ve, 'sftkVeBringable'), b = list(bg, 'sftkBringableParent');
    expect(a.length).toBeGreaterThan(20);
    expect(a).toEqual(b);
    for (const o of ['Account', 'Contact', 'My_Obj__c', 'User', 'RecordType', 'Pricebook2', '']) expect(V.sftkVeBringable(o)).toBe(B.sftkBringableParent(o));
  });
  it('an account is brought along, a user is not', () => {
    expect(V.sftkVeBringable('Account')).toBe(true);
    expect(V.sftkVeBringable('User')).toBe(false);
  });
  it('the brought-along case is said as what the lookup is written as, in the ok style, and names the place in the confirmation', () => {
    const i = ve.indexOf('else if (sftkVeBringable(refObj))'), blk = ve.slice(i, i + 900);
    expect(i).toBeGreaterThan(0);
    expect(blk).toContain("'ds-ve-land ds-ve-land-ok'");
    expect(blk).toContain('✓ written as <b>${esc(nm)}</b>');
    expect(blk).toContain('Brought along first');
    expect(blk).not.toContain('lands empty');
  });
  it('an object a run never creates keeps a warning that says what to do', () => {
    expect(ve).toContain('a run never creates a ${esc(refObj)} on its own. Pick one here, or the lookup is written empty');
  });
  it('the list under the picker says what it is', () => {
    expect(ve).toContain('records in ${esc(tgtL)} (click one to use it instead):');
  });
});
