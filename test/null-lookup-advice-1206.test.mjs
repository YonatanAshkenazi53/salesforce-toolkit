// Owner 2026-12-06, on a Contact written without its Account: "why this contact was created without account?"
// The engine's line named the empty lookup; it now also says why and what to do about it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const bg = readFileSync('background.js', 'utf8');

describe('a lookup left empty because its parent is neither in the target nor in the run', () => {
  it('says why, and what to do', () => {
    expect(bg).toContain('record(s) will have null ${fieldName}: the target holds no ${res.matchObject} with the same ${mLabel}, and ${res.matchObject} is not part of this run.');
    expect(bg).toContain('tick the ${res.matchObject} record(s) in the deployment too and run again (or create them in the target first)');
    expect(bg).toContain('Roll back in History takes back what this run wrote.');
  });
});
