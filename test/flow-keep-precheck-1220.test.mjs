// Owner 2026-12-20, on a flow whose only decision tests the field: the Remove button was offered and refused on the
// click. The scan now runs the fix on a copy of each of the org's own active flows and says it before the click.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction } from './extract.mjs';

const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
const refusal = extractFunction('sftk-flowsurgery.js', 'sftkFlowKeepRefusal');

describe('Remove on a flow, known before the click', () => {
  it('nothing can be taken out: the element is named with what to use instead', () => {
    const t = refusal({ removed: [], emptied: [], remaining: [{ kind: 'Decision', label: 'Is completed' }] }, null);
    expect(t).toContain('Decision "Is completed"');
    expect(t).toContain('Delete versions · flow off');
    expect(t).toContain('Flow Builder');
  });
  it('taking it out leaves an element empty and no outcome can go as a whole', () => {
    const pv = { removed: [{}], emptied: [{ kind: 'Assignment', label: 'Set flag' }] };
    expect(refusal(pv, null)).toContain('leaves Assignment "Set flag" with nothing in it');
    expect(refusal(pv, { empty: true, emptied: [] })).not.toBe('');
    expect(refusal(pv, { empty: false, emptied: [{}] })).not.toBe('');
  });
  it('it can work, or nothing is known: no refusal', () => {
    expect(refusal({ removed: [{}], emptied: [] }, null)).toBe('');
    expect(refusal({ removed: [{}], emptied: [{ kind: 'Decision', label: 'X' }] }, { empty: false, emptied: [] })).toBe('');   // the outcomes way stands
    // review 2026-12-21: the plain way takes nothing out, the outcome as a whole can go — the button stays
    expect(refusal({ removed: [], emptied: [], remaining: [{ kind: 'Decision', label: 'X' }] }, { empty: false, emptied: [] })).toBe('');
    expect(refusal({ removed: [], emptied: [], remaining: [{ kind: 'Decision', label: 'X' }] }, { empty: true, emptied: [] })).not.toBe('');
    expect(refusal(null, null)).toBe('');
    expect(refusal({ swap: true, removed: [], emptied: [] }, null)).toBe('');
  });
  it('the scan asks for each of the org own active flows and the card drops the button', () => {
    const pre = FC.slice(FC.indexOf('async function _preflight()'), FC.indexOf('function _wireAsk()'));
    expect(pre).toContain('if (!c.active || c.pkg || c.pb) return;');   // one card at a time since 2026-12-21 (_preflightFlow)
    expect(pre).toContain('sftkFlowKeepRefusal(pv, pvO)');
    expect(pre).toContain('scan.pre[c.primaryId] = why; _paintPre(c.primaryId);');
    expect(FC).toContain("return move + (_preWhy(id) ? '' : keep) + off;");
  });
});
