// 2026-12-02 — owner: "dry run said 4 will fail but only 3 really failed" / "i want to see what the dry run gave and
// also see what went in the deploy". The fourth refusal was an UPDATE; a dry run's History card drew its inserts only,
// and the comparison of a run with the dry run before it was said in the run's log and nowhere else.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
globalThis.esc = s => String(s ?? '').replace(/</g, '&lt;'); globalThis.timeAgo = () => '9m ago';
const H = extractFunctions('studio-history.js', ['sftkHistProbeUpdateParts', 'sftkHistDryCompareHtml']);
const R = extractFunctions('studio-reconcile.js', ['sftkDryVsReal']);
const P = 'Parent__c', C = 'Child__c';
const dry = { probe: { byObj: { [P]: { probed: 1, wouldWrite: 0, refused: 1 }, [C]: { probed: 2, wouldWrite: 0, refused: 2 } },
  updates: { [P]: { probed: 1, wouldWrite: 0, refused: 1 }, [C]: { probed: 2, wouldWrite: 2, refused: 0 } } },
  summary: { [P]: { failedSourceIds: [{ id: 'p1', label: 'Parent A', error: 'DUPLICATES_DETECTED' }] }, [C]: { failedSourceIds: [{ id: 'c5', label: 'Child 5' }, { id: 'c6', label: 'Child 6' }] } }, completedAt: '2026-12-02T10:00:00Z' };
const real = (pUpd, pUpdFail) => ({ summary: { [P]: { inserted: 0, insertedFailed: 1, updated: pUpd, updatedFailed: pUpdFail, failedSourceIds: dry.summary[P].failedSourceIds },
  [C]: { inserted: 0, insertedFailed: 2, updated: 2, failedSourceIds: [{ id: 'c5', label: 'Child 5' }, { id: 'c6', label: 'Child 6' }] } } });
const card = r => { const c = R.sftkDryVsReal(dry, r); return H.sftkHistDryCompareHtml({ dryCompare: { dryRunAt: dry.completedAt, same: c.same, rows: c.rows } }); };

describe('a dry run card says what it found about updates too', () => {
  it('written, refused and not checked, each only when there is one', () => {
    expect(H.sftkHistProbeUpdateParts({ probed: 1, wouldWrite: 0, refused: 1 })).toContain('0 would be written</span> <span class="ds-rec-tag ds-rec-tag-fail">1 refused');
    expect(H.sftkHistProbeUpdateParts({ probed: 2, wouldWrite: 2, refused: 0 })).not.toContain('refused');
    expect(H.sftkHistProbeUpdateParts({ probed: 0, unchecked: 4 })).toContain('4 not checked');
    expect(H.sftkHistProbeUpdateParts({ probed: 0 })).toBe('');
    expect(H.sftkHistProbeUpdateParts(undefined)).toBe('');
  });
  it('the card draws them beside the inserts, and an object that only had updates gets a chip of its own', () => {
    const src = read('studio-history.js');
    expect(src).toContain('const up = sftkHistProbeUpdateParts(run.probe && run.probe.updates && run.probe.updates[obj]);');
    expect(src).toContain("Object.keys((run.probe && run.probe.updates) || {}).filter(o => !(run.summary || {})[o])");
  });
});

describe('a run that followed a dry run shows the two side by side', () => {
  it('no comparison kept: nothing is drawn', () => {
    expect(H.sftkHistDryCompareHtml({})).toBe('');
    expect(H.sftkHistDryCompareHtml({ dryCompare: { rows: [] } })).toBe('');
  });
  it('the run did what the dry run said: folded, one line', () => {
    const html = card(real(0, 1));
    expect(html).toContain('<details class="ds-hist-drycmp">');
    expect(html).toContain('the run did what the dry run said');
    expect(html).not.toContain('ds-drycmp-note');
    expect((html.match(/<tr class="">/g) || []).length).toBe(4);
  });
  it('they differ: open, the row marked, and what to do about it', () => {
    const html = card(real(1, 0));   // the dry run said the parent update would be refused; the run wrote it
    expect(html).toContain('<details class="ds-hist-drycmp" open>');
    expect(html).toContain('they differ');
    expect((html.match(/ds-drycmp-diff/g) || []).length).toBe(1);
    expect(html).toContain('<th scope="row">Parent__c</th><td>Update</td>');
    expect(html).toContain('To see how things stand now, scan again and run the dry run again.');
  });
  it('a record refused in only one of the two is named with its error', () => {
    const r = real(0, 1); r.summary[C].failedSourceIds = [{ id: 'c5', label: 'Child 5' }, { id: 'c7', label: 'Child <7>', error: 'a  rule' }];
    const html = card(r);
    expect(html).toContain('Refused in the run and not in the dry run: Child &lt;7> <span class="ds-dep-muted">(a rule)</span>');
    expect(html).toContain('Refused in the dry run and not in the run: Child 6');
  });
  it('the card calls it, and the styles follow the theme variables', () => {
    expect(read('studio-history.js')).toContain('${sftkHistDryCompareHtml(run)}');
    const css = read('studio.css'); const at = css.indexOf('.ds-hist-op {');
    expect(at).toBeGreaterThan(0);
    expect(/#[0-9a-f]{3,6}\b/i.test(css.slice(at))).toBe(false);
  });
});
