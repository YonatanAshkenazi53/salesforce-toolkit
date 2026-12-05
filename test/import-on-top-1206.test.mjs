// An imported deployment stands first on the Data Deployment page (owner 2026-12-06, on one that landed under every
// older card: "when something is imported it should apear on top of the page.").
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const B = readFileSync(new URL('../studio-builder.js', import.meta.url), 'utf8');
const a = B.indexOf('window.importProfileFromFile = function'), z = B.indexOf('dsImpCheckTargets', a);
const imp = B.slice(a, z);

describe('import puts the deployment first', () => {
  it('one export and a bundle are both put at the head of the list, never at its end', () => {
    expect(a).toBeGreaterThan(0);
    expect(imp).toContain('_profiles.unshift(...got);');
    expect(imp).toContain('_profiles.unshift(prof);');
    expect(imp).not.toContain('_profiles.push(');
  });
  it('the page is brought to its top after the list is drawn', () => {
    expect(imp.split('renderProfiles(); _bldImportedToTop();').length - 1).toBe(2);
    expect(B).toContain("function _bldImportedToTop() { const m = document.getElementById('dsMain'); if (m) m.scrollTop = 0; }");
  });
});
