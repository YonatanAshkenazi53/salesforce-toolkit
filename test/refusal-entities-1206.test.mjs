// A validation rule whose message holds a quote mark is still named as the rule (found 2026-12-06 on the managed
// package Animal Shelter Starter, while preparing the owner's test: "i want one record for every flow, validation rule,
// duplication rule"). Salesforce returns the message HTML-escaped (&quot;), the rule's metadata holds the plain
// character; unmatched, the refusal was blamed on "a custom error of a flow or an Apex trigger".
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('studio-reconcile.js', ['sftkRefusalSource', 'sftkUnescapeSf']);
const CODE = 'FIELD_CUSTOM_VALIDATION_EXCEPTION';
const rule = { name: 'animalshelters__Check_that_only_one_lookup_is_populated', message: 'You must populate only one of the following lookup fields: Organisation, Contact, or Internal User."' };

describe('sftkRefusalSource reads escaped messages', () => {
  it('the message as Salesforce returns it (&quot;) names the rule', () => {
    const got = F.sftkRefusalSource(CODE, 'You must populate only one of the following lookup fields: Organisation, Contact, or Internal User.&quot;', [rule]);
    expect(got).toEqual({ what: 'a validation rule', by: rule.name });
  });
  it('the other escaped characters too: < > & and the apostrophe', () => {
    const r = { name: 'R', message: "Amount can't be < 5 & > 9" };
    expect(F.sftkRefusalSource(CODE, 'Amount can&#39;t be &lt; 5 &amp; &gt; 9', [r]).by).toBe('R');
    expect(F.sftkRefusalSource(CODE, 'Amount can&apos;t be &lt; 5 &amp; &gt; 9', [r]).by).toBe('R');
  });
  it('a message no rule has is still a custom error of a flow or a trigger', () => {
    expect(F.sftkRefusalSource(CODE, 'Something else &quot;here&quot;', [rule]).what).toContain('a custom error of a flow or an Apex trigger');
  });
});

describe('the card shows the message as its author wrote it', () => {
  it('sftkUnescapeSf turns the escapes back, once', () => {
    expect(F.sftkUnescapeSf('Internal User.&quot;')).toBe('Internal User."');
    expect(F.sftkUnescapeSf('a &amp;lt; b')).toBe('a &lt; b');
    expect(F.sftkUnescapeSf(null)).toBe('');
  });
});

// A flow Salesforce names is spoken of by name in the note under the card (2026-12-06: the heading named the managed
// flow "Animal Action - Create Task for new Actions" and the note below said Salesforce does not say which flow).
describe('the note under a refusal by a named flow', () => {
  const N = extractFunctions('studio-reconcile.js', ['sftkProbePauseNote']).sftkProbePauseNote;
  const src = { what: 'a record-triggered flow that failed', by: 'Animal Action - Create Task for new Actions' };
  it('not ticked: says so by name, and what to do', () => {
    const t = N(src, 'Obj__c', { rules: [], flows: [] });
    expect(t).toContain('Animal Action - Create Task for new Actions is not ticked in the');
    expect(t).not.toContain('does not say which flow');
  });
  it('ticked, and it still refused: it was not off during the dry run (2026-12-06: a dry run switches off what is ticked)', () => {
    const t = N(src, 'Obj__c', { rules: [], flows: [{ label: 'Animal Action - Create Task for new Actions', object: 'Obj__c' }] });
    expect(t).toContain('Animal Action - Create Task for new Actions is ticked, yet it refused these records: it was not off during this dry run.');
  });
  it('a flow error with no name keeps the general note', () => {
    expect(N({ what: 'a custom error of a flow or an Apex trigger', by: '' }, 'Obj__c', { rules: [], flows: [] })).toContain('Salesforce does not say which flow raised it');
  });
});
