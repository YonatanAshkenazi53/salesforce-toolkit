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
    // 2026-12-08 (owner: "all of this text is so hard to read... ordered and easier to read... maybe shorter"): one row per object
    expect(h).toContain('Switched off during this dry run');
    expect(h).toContain('2 validation rules and 1 record-triggered flow in <strong>Target org</strong>');
    expect(h).toContain('<strong>A__c</strong><span class="ds-dryrun-count">2 validation rules</span>');
    expect(h).toContain('<li>R1</li><li>R2</li>');
    expect(h).toContain('<strong>B__c</strong><span class="ds-dryrun-count">1 flow</span>');
    expect(h).toContain('<li>Flow one</li>');
    expect(h).toContain('<strong>Back on</strong> when the dry run ends, also when it fails or is stopped');
    expect(h).toContain('<strong>To check with everything on</strong>, untick them first.');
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
