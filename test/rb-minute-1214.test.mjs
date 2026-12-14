// Seen live 2026-12-14: an edit made 0.5 s after a run was restored over,
// because the "edited after the run" line has a one-minute tolerance. The
// page's opening card has to say that minute, with an example.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
const src = fs.readFileSync('studio-rollback.js', 'utf8');
const lib = fs.readFileSync('sftk-undo.js', 'utf8');
describe('roll back intro names the one-minute tolerance', () => {
  it('says one minute after the run ended, with an example', () => {
    expect(src).toContain('one minute after the run ended cannot be told apart');
    expect(src).toContain('edits 30 seconds after the run');
    expect(src).not.toContain('and the end of the run cannot be told apart');
  });
  it('the engine still uses that minute', () => {
    expect(lib).toContain('t > end + 60000');
  });
});

describe('the unique note of a blending suggestion sits under its row', () => {
  it('carries an order after the field, the treatment and the examples', () => {
    const css = fs.readFileSync('studio.css', 'utf8');
    expect(css).toMatch(/\.ds-pii-sug-row \.ds-pii-sug-uniq \{[^}]*order: 6;/);
  });
});
