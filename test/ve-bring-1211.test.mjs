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
  // Owner 2026-12-12: "i want the lookups on the screen populated, if something is brought along, state it but make it
  // simple. if more than one exists, we need to let the user select."
  it('the brought-along case fills the box with the name and says it in four words; the long text is the hover', () => {
    const i = ve.indexOf('else if (sftkVeBringable(refObj))'), blk = ve.slice(i, i + 700);
    expect(i).toBeGreaterThan(0);
    expect(blk).toContain("'ds-ve-land ds-ve-land-ok'");
    expect(blk).toContain('fill(nm);');
    expect(blk).toContain("land.innerHTML = '✓ Brought along by this run';");
    expect(blk).toContain('land.title = ');
    expect(ve).not.toContain('Nothing to pick here');
  });
  it('every case that is written with a name fills the box: one match, the scan pair, inserted in the run, brought along', () => {
    expect(ve).toContain('fill(recs[0].Name);');
    expect(ve).toContain('fill(tn || nm);');
    expect((ve.match(/fill\(nm\);/g) || []).length).toBeGreaterThanOrEqual(3);
    expect(ve).toContain("inp0.value = box.dataset.veAuto || '';");   // taking a pick back puts the name back
  });
  it('an object a run never creates keeps a warning that says what to do', () => {
    expect(ve).toContain('a run never creates a ${esc(refObj)} on its own. Pick one here, or the lookup is written empty');
  });
  it('several records of that name in the target: a choice, one button a record, told apart, nothing chosen for the user', () => {
    const C = extractFunctions('studio-valueedit.js', ['sftkVeCopiesHtml']);
    const h = C.sftkVeCopiesHtml([{ Id: '001000000000001AAA', Name: 'Acme', CreatedDate: '2026-11-27T08:39:53.000+0000' }, { Id: '001000000000002AAA', Name: 'Acme', CreatedDate: '2026-12-01T10:00:00.000+0000' }], 'Acme', 'Account', 'target org', x => String(x));
    expect(h).toContain('⚠ 2 Account records are named “Acme” in target org. Choose one; until you do, the run leaves this lookup empty:');
    expect((h.match(/data-ve-hit=/g) || []).length).toBe(2);
    expect(h).toContain('data-ve-name="Acme"');
    expect(h).toContain('created 2026-11-27 · …001AAA</span>');
    expect(h).not.toContain('choose none');
    expect(h).toContain('created 2026-12-01 · …002AAA</span>');
    expect(C.sftkVeCopiesHtml(new Array(5).fill(0).map((_, i) => ({ Id: '00100000000000' + i + 'AAA', Name: 'A' })), 'A', 'Account', 't')).toContain('⚠ 5+ Account');
    expect(ve).toContain('land.innerHTML = sftkVeCopiesHtml(recs, nm, refObj, tgtL, esc);');
    expect(ve).toContain("const hName = h.dataset.veName || h.textContent;");
  });
  it('the list under the picker says what it is', () => {
    expect(ve).toContain('records in ${esc(tgtL)} (click one to use it instead):');
  });
});
