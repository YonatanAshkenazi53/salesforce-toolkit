// 2026-11-29 (owner): "why it says act on 6" / "the child records has 6 ticked records in total both under insert and
// update ... and it says act on 10" — the object switcher added the five tabs up.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const DV = readFileSync(new URL('../studio-deploy.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const grab = name => { const a = DV.indexOf('function ' + name + '('); let d = 0, i = DV.indexOf('{', a); for (; i < DV.length; i++) { if (DV[i] === '{') d++; else if (DV[i] === '}' && --d === 0) break; } return new Function('return ' + DV.slice(a, i + 1))(); };
const chip = grab('sftkDepObjChipCount');
const cells = (ins, chg, ext, link, amb) => ({ ins: { n: ins }, chg: { n: chg }, ext: { n: ext }, link: { n: link }, amb: { n: amb } });

describe('the object switcher counts the records a deployment writes', () => {
  it('the owner\'s parent: 4 to insert, 1 changed, 1 only in the target → 5 to deploy, the sixth named apart', () => {
    const c = chip(cells(4, 1, 1, 0, 0));
    expect(c.deploy).toBe(5);
    expect(c.text).toBe('5 to deploy · 1 in target only');
    expect(c.title).toContain('4 to insert · 1 changed');
  });
  it('the owner\'s child: 2 to insert, 4 changed, the same 4 linked differently → 6, not 10', () => {
    const c = chip(cells(2, 4, 0, 4, 0));
    expect(c.deploy).toBe(6);
    expect(c.text).toBe('6 to deploy');
    expect(c.title).toContain('4 linked to a different parent');
  });
  it('records that need a decision are said, and not added in; nothing to do reads 0', () => {
    expect(chip(cells(1, 0, 0, 0, 3)).text).toBe('1 to deploy · 3 need a decision');
    expect(chip(cells(0, 0, 0, 0, 0)).text).toBe('0 to deploy');
    expect(chip(null).deploy).toBe(0);
    expect(chip(cells(1200, 34, 0, 0, 0)).text).toBe('1,234 to deploy');
  });
  it('the switcher uses it, and the old sum of five tabs is gone', () => {
    expect(DV).toContain('const work = pr && pr.scanned ? sftkDepObjChipCount(pr.cells) : null;');
    expect(DV).not.toContain('to act on`}</small>');
  });
});

// 2026-11-29 (owner, on the near-match note): "what this message means? what the user can do about it?"
describe('the near-match note says what it means and what to do', () => {
  const note = grab('sftkDepNearNote');
  it('names the record and the difference, the consequence, and both ways out', () => {
    const t = note(1, [{ name: 'SFTK PKG PARENT A', nearMiss: { reason: 'letter case' } }, { name: 'Other' }]);
    expect(t).toContain('1 record in the source looks like a record the target already holds: "SFTK PKG PARENT A" (letter case).');
    expect(t).toContain('creates a second copy in the target');
    expect(t).toContain('switch on Ignore case or Trim spaces, then rescan');
    expect(t).toContain('If they really are different records, nothing needs doing.');
  });
  it('more than three are counted, not listed; no rows still reads', () => {
    const rows = [1, 2, 3, 4, 5].map(i => ({ name: 'R' + i, nearMiss: { reason: 'spaces' } }));
    expect(note(5, rows)).toContain('"R1" (spaces), "R2" (spaces), "R3" (spaces) and 2 more.');
    expect(note(2, null)).toContain('2 records in the source look like records the target already holds. ');
  });
  it('the page draws it, escaped', () => {
    expect(DV).toContain('notes.push(esc(sftkDepNearNote(scan.nearMisses, scan.missingInTarget)));');
  });
});

// 2026-11-29 (owner, on four refusal cards each reading "✗ 1"): "i dont think the red number in the picture
// corresponbds the number of failed records" — it did, and read like a numbering. It now says what it counts.
describe('a refusal card says what its red number counts', () => {
  it('"✗ 1 record" / "✗ 3 records", with the count of the records that share the reason', () => {
    const RC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8');
    expect(RC).toContain("✗ ${esc(Number(n).toLocaleString('en-US'))} ${n === 1 ? 'record' : 'records'}</span>");
    expect(RC).toContain('const n = g.names.length;');
  });
});

// 2026-11-29 (owner): the automation card above the results; "why its greyed out?" on a duplicate rule's box; and a
// duplicate-rule refusal that named no way out.
describe('the duplicate rule in the automation panel and in the dry run result', () => {
  const RC = readFileSync(new URL('../studio-reconcile.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const g2 = name => { const a = RC.indexOf('function ' + name + '('); let d = 0, i = RC.indexOf('{', a); for (; i < RC.length; i++) { if (RC[i] === '{') d++; else if (RC[i] === '}' && --d === 0) break; } return new Function('return ' + RC.slice(a, i + 1))(); };
  it('the box of a duplicate rule is never locked (owner 2026-12-06: "why is it greyed out?")', () => {
    expect(DV).not.toContain('tipDupeLocked');
    expect(DV).not.toContain("kind === 'dupe' && !bypass ? 'disabled'");
    expect(DV).toContain("if (kind === 'dupe') return !bypass ? { cls: 'on', text: 'Respected — a record it flags is refused' }");
  });
  it('a duplicate-rule refusal comes with what to do; rules and flows keep their own notes', () => {
    const note = g2('sftkProbePauseNote');
    const t = note({ what: 'a duplicate rule', by: '' }, 'Thing__c', { rules: [], flows: [] });
    expect(t).toContain('Duplicate rules are respected on Thing__c');
    expect(t).toContain('tick the rule in the ⏸ Automation list, or “bypass duplicate rules” under Options');
    expect(t).toContain('The rule itself is never switched off.');
    expect(note({ what: 'a validation rule', by: 'R1' }, 'Thing__c', { rules: [], flows: [] })).toContain('R1 is not ticked');
    expect(note({ what: 'a required field', by: '' }, 'Thing__c', { rules: [], flows: [] })).toBe('');
  });
});
