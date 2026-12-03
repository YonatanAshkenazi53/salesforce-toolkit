// "Switch off" in the All at once plan (owner 2026-12-03: "Can we also suggest to switch off?"). A validation rule's
// row carries the switch-off as a way of its own; the plan reads each rule first and picks it where the cut is not
// possible or would leave a rule that refuses more records; a row run that way is not asked again.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('field-cleaner.js', ['fcPlanRulePick', 'fcPlanCounts', 'fcPlanCountsText', 'fcPlanDefault']);
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

describe('fcPlanRulePick', () => {
  it('a cut that is safe stays the cut', () => {
    expect(F.fcPlanRulePick({ changed: true, suggested: true, fires: 'fewer' })).toEqual({ pick: '', note: '' });
    expect(F.fcPlanRulePick({ changed: true, suggested: true })).toEqual({ pick: '', note: '' });
  });
  it('a cut that would make the rule refuse more records: the switch-off, with the reason', () => {
    for (const fires of ['more', 'both']) {
      const r = F.fcPlanRulePick({ changed: true, suggested: true, fires });
      expect(r.pick).toBe('off');
      expect(r.note).toBe('a cut would make it refuse more records');
    }
  });
  it('no cut possible: the switch-off, with the reason', () => {
    const r = F.fcPlanRulePick({ changed: true, suggested: false, off: true });
    expect(r.pick).toBe('off');
    expect(r.note).toContain('the field is in every condition');
  });
  it('a rule that could not be read, or that does not name the field, changes nothing', () => {
    expect(F.fcPlanRulePick(null)).toEqual({ pick: '', note: '' });
    expect(F.fcPlanRulePick({ refused: 'x' })).toEqual({ pick: '', note: '' });
    expect(F.fcPlanRulePick({ changed: false })).toEqual({ pick: '', note: '' });
  });
});

describe('the plan in numbers', () => {
  it('a switch-off is a change that runs, and is named', () => {
    const c = F.fcPlanCounts(['off', 'off', 'remove', 'leave']);
    expect(c).toEqual({ replace: 0, remove: 1, off: 2, delete: 0, leave: 1, run: 3 });
    expect(F.fcPlanCountsText(c)).toBe('1 removed · 2 switched off · 1 left for you');
  });
  it('the general pick never chooses it: it comes from reading the rule', () => {
    expect(F.fcPlanDefault(['remove', 'off', 'delete'], 'ValidationRule', 'must')).toBe('remove');
  });
});

describe('the plan screen and the run', () => {
  it('a validation rule with a cut gets the switch-off as a way of its own', () => {
    expect(FC).toContain("if (kind === 'remove' && type === 'ValidationRule' && !row.opts.some(o => o.kind === 'off')) row.opts.push({ kind: 'off', swap: false, way: b.dataset.way || '',");
    expect(FC).toContain("off: 'Switch off'");
    expect(FC).toContain("chip('off', c.off, 'switched off')");
  });
  it('rules are read before the plan is shown, and the pick and its reason follow', () => {
    expect(FC).toContain("rules[i].rulePick = fcPlanRulePick(await _planRuleRead(rules[i]));");
    expect(FC).toContain("if (r.rulePick && r.rulePick.pick === 'off' && r.suggest === 'remove') { r.suggest = r.pick = 'off'; r.note = r.rulePick.note; }");
  });
  it('with a replacement field chosen nothing is read: the row is replaced', () => {
    expect(FC).toContain("const rules = _replOn() ? [] : rows.filter(r => r.type === 'ValidationRule' && r.opts.some(o => o.kind === 'off'));");
  });
  it('the run tells the rule’s dialog, which then opens on the switch-off and is not asked', () => {
    expect(FC).toContain("_planOff = row.pick === 'off';");
    expect(FC).toContain("finally { _planOff = false; }");
    expect(FC).toContain("const vrPlanOff = vrChoice && _planOff;");
    expect(FC).toContain("planAsk: vrChoice && vrMode === 'off' && !vrPlanOff,");
  });
  it('is styled apart from the delete', () => {
    expect(CSS).toContain('.fc-plan-way.on[data-kind="off"] { background: var(--warning);');
  });
});
