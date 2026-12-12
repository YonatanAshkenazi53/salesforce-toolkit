// Owner 2026-12-12, in the debugger with a FINEST log open: "where is the replay?" Replay was only in the new-tab
// viewer, behind an icon. The log's toolbar has its own Replay button, and the viewer opens with Replay on.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const DBG = readFileSync(new URL('../apex-debugger.js', import.meta.url), 'utf8');
const ALV = readFileSync(new URL('../apex-log-viewer.js', import.meta.url), 'utf8');

describe('Replay has a door in the debugger', () => {
  it('a text button in the toolbar of the open log, saying what it does and what it needs', () => {
    const i = DBG.indexOf('id="adbgReplayBtn"'), blk = DBG.slice(i, i + 420);
    expect(i).toBeGreaterThan(0);
    expect(blk).toContain('>Replay</button>');
    expect(blk).toContain('FINEST');
  });
  it('it opens the viewer tab with replay asked for', () => {
    expect(DBG).toContain("document.getElementById('adbgReplayBtn')?.addEventListener('click', e => _openLogInNewTab(p, e.currentTarget, true));");
    expect(DBG).toContain("${replay ? '&replay=1' : ''}");
  });
  it('the viewer turns Replay on when asked', () => {
    expect(ALV).toContain("if (params.get('replay') === '1') _replayToggle();");
  });
});
