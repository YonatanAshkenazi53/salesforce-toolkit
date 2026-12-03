// A field cut out of a validation rule can leave a rule that refuses MORE records (live on a target org 2026-12-02:
// AND(ISPICKVAL(Color, "Red"), ISBLANK(Tag__c)) became ISPICKVAL(Color, "Red") and the rule, still active, refused
// every red record; owner: "yes, we shuold warn."). The cut says which way the rule moves, the dialog warns, chooses
// the switch-off first, and a run that does not ask stops to ask.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const M = extractFunctions('sftk-mdapi.js', ['sftkFormulaDropField', '_sftkMdSwapToken']);
const MD = readFileSync(new URL('../sftk-mdapi.js', import.meta.url), 'utf8');
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const d = f => M.sftkFormulaDropField(f, 'Obj__c', 'Tag__c');

describe('sftkFormulaDropField says which way the rule moves', () => {
  it('a condition out of AND( ) or &&: the formula is true more often', () => {
    expect(d('AND(ISPICKVAL(Color__c, "Red"), ISBLANK(Tag__c))')).toEqual({ mode: 'operand', text: 'ISPICKVAL(Color__c, "Red")', n: 1, fires: 'more' });
    expect(d('ISPICKVAL(Color__c, "Red") && ISBLANK(Tag__c)').fires).toBe('more');
  });
  it('a condition out of OR( ) or ||: less often', () => {
    expect(d('OR(ISPICKVAL(Color__c, "Red"), ISBLANK(Tag__c))').fires).toBe('fewer');
    expect(d('ISPICKVAL(Color__c, "Red") || ISBLANK(Tag__c)').fires).toBe('fewer');
  });
  it('under NOT( ) it is the other way round', () => {
    expect(d('NOT(AND(A__c, ISBLANK(Tag__c)))')).toEqual({ mode: 'operand', text: 'NOT(A__c)', n: 1, fires: 'fewer' });
    expect(d('NOT(OR(A__c, ISBLANK(Tag__c)))').fires).toBe('more');
    expect(d('NOT(NOT(AND(A__c, ISBLANK(Tag__c))))').fires).toBe('more');
  });
  it('cuts in both kinds of group: both', () => {
    expect(d('AND(A__c > 1, OR(B__c > 2, ISBLANK(Tag__c)), ISBLANK(Tag__c))')).toEqual({ mode: 'operand', text: 'AND(A__c > 1, B__c > 2)', n: 2, fires: 'both' });
  });
  it('a whole group that goes counts by the group it sat in', () => {
    expect(d('AND(A__c > 1, OR(ISBLANK(Tag__c), Tag__c = "x"))').fires).toBe('more');
    expect(d('OR(A__c > 1, AND(ISBLANK(Tag__c), Tag__c = "x"))').fires).toBe('fewer');
  });
  it('nothing left is not a cut and carries no direction', () => {
    expect(d('ISBLANK(Tag__c)').fires).toBeUndefined();
  });
});

describe('the edit of the rule carries it', () => {
  it('sftkMdEditField hands fires on from the cut', () => {
    expect(MD).toContain("fires = d.fires || null;");
    expect(MD).toContain("off, suggested, ...(fires ? { fires } : {}) }");
  });
});

describe('the dialog', () => {
  it('a stricter rule is warned about with the formula now and after, and what to do', () => {
    expect(FC).toContain("const vrStricter = vrChoice && !!ed.suggested && (ed.fires === 'more' || ed.fires === 'both');");
    expect(FC).toContain('Taking the field out would make this rule refuse more records.');
    expect(FC).toContain('<b>What to do:</b> switch the rule off');
    expect(FC).toContain('extraHtml: vrChoice ? `${vrWarn}${vrWays}${cfEdit.html}`');
  });
  it('the switch-off is chosen first, so a run that does not ask stops here', () => {
    expect(FC).toContain("let vrMode = vrChoice ? (ed.suggested && !vrStricter && !vrPlanOff ? 'remove' : 'off') : '';");
    expect(FC).toContain("planAsk: vrChoice && vrMode === 'off' && !vrPlanOff,");
  });
  it('the cut stays possible, and says what it does', () => {
    expect(FC).toContain('The rule will then REFUSE MORE RECORDS than it does now');
    expect(FC).toContain('The rule will then refuse fewer records than it does now.');
  });
  it('is styled with theme variables only', () => {
    const rule = CSS.split('\n').filter(l => l.startsWith('.fc-vr-warn')).join('\n');
    expect(rule).toContain('var(--warning)');
    expect(rule).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});
