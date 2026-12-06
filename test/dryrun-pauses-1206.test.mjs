// Owner 2026-12-06: "i think it needs to reflect what i selected. if i selected to ignore a validation rule dry run
// should also do it". A dry run now switches off what is ticked in the Automation panel, like the real run, and its
// dialog names what it switches off.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const R = extractFunctions('studio-reconcile.js', ['sftkProbePauseHtml']);
const rec = readFileSync('studio-reconcile.js', 'utf8'), dep = readFileSync('studio-deploy.js', 'utf8');

describe('a dry run does what the ticks say', () => {
  it('nothing ticked: the dialog adds nothing', () => {
    expect(R.sftkProbePauseHtml(null, null, 'Org')).toBe('');
    expect(R.sftkProbePauseHtml({ rules: [] }, { flows: [] }, 'Org')).toBe('');
  });
  it('names the rules and flows it really switches off, and when they come back', () => {
    const h = R.sftkProbePauseHtml({ rules: [{ name: 'R1', object: 'A__c' }, { name: 'R2', object: 'A__c' }] }, { flows: [{ label: 'Flow one', object: 'B__c' }] }, 'Target org');
    expect(h).toContain('Really switched off in Target org while this dry run runs');
    expect(h).toContain('2 validation rules: R1 (A__c), R2 (A__c)');
    expect(h).toContain('1 record-triggered flow: Flow one (B__c)');
    expect(h).toContain('Each is switched back on when the dry run ends, also when it fails or is stopped');
    expect(h).toContain('To check with everything on, untick them first.');
  });
  it('the dialog asks for a tick of its own when something is switched off, and no text says a dry run switches nothing', () => {
    expect(rec).toContain("needsCheckbox: true, ack: 'I understand the ticked rules and flows are off in the target while the dry run runs'");
    for (const s of [rec, dep]) {
      expect(s).not.toContain('A dry run switches nothing off');
      expect(s).not.toContain('Pauses are not applied');
      expect(s).not.toContain('dry run switches nothing off;');
    }
  });
});
