// Owner 2026-12-18 (the open step log of a finished run marked): "this info is just too match on the screen and we
// have most of it above it in the sheet". Lines the result already says leave the step log; errors never do.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
const R = extractFunctions('studio-reconcile.js', ['sftkRunStepSaidAbove']);
const said = (t, cls = 'ds-prog-row', o = { cmp: true }) => R.sftkRunStepSaidAbove(cls, t, o);
describe('the step log of a finished run', () => {
  it('drops what the table, the headline, the facts and the comparison say', () => {
    expect(said('✅ animalshelters__Animal__c: 5 created')).toBe(true);
    expect(said('✅ Account: 1,200 updated')).toBe(true);
    expect(said('⚠ Finished with errors: 11 record(s) written, 1 failed. History has this run with its restore point')).toBe(true);
    expect(said('✅ Deploy complete: 2,500 record(s) written.')).toBe(true);
    expect(said('🧠 11 new record(s) remembered with the source record each one came from — the next scan recognises them')).toBe(true);
    expect(said('✅ This run compared with the dry run of 21:39 (the dry run\'s own result stays as it was): the two agree. This run did what')).toBe(true);
    expect(said('✓ animalshelters__Breed__c · Insert: as the dry run said — 2 written, 1 refused')).toBe(true);
  });
  it('keeps what only the log says', () => {
    expect(said('✅ 6 validation rule(s) back on — verified by re-reading the org')).toBe(false);
    expect(said('▶ Switching 14 record-triggered flow(s) back on…')).toBe(false);
    expect(said('✅ Breed__c: 2 created, 1 failed')).toBe(false);
    expect(said('✗ Breed__c · Insert: the dry run said 2 would be written and 1 refused; this run wrote 1 and refused 2')).toBe(false);
    expect(said('✅ Animal__c: 5 created', 'ds-prog-row ds-prog-err')).toBe(false);
    expect(said('✓ Breed__c · Insert: as the dry run said — 2 written, 1 refused', 'ds-prog-row', { cmp: false })).toBe(false);   // no table on screen: the lines stay
    expect(said('This run compared with the dry run of 21:39 (…): the two differ. This run did not do what the dry run said', 'ds-prog-row')).toBe(false);
  });
});
