// TODAY'S SCAN, PINNED (2026-12-15). Owner, on the scan being redesigned to pass 100,000 records: "be very careful
// with it and check regressions..make sure you don't ruin the engine somehow". Before a line of runDiffScan was
// touched, the whole result of seven scans over the simulated orgs of test/scan-world.mjs was written down
// (test/__snapshots__): every list, every row, every count, every warning. A change to the scan that alters any of
// them for an object under the limit fails here, and the snapshot is only ever updated on purpose.
import { describe, it, expect, afterEach } from 'vitest';
import { loadScan, installWorld, stable, CASES } from './scan-world.mjs';

const scan = loadScan();
let world = null;
afterEach(() => { if (world) world.uninstall(); world = null; });

export async function runCase(make, opts) {
  const c = make();
  const fail = c.failDotPaths ? (msg => (/\w__r\.\w/.test(String(msg.query || '')) && /^SF_QUERY/.test(msg.type) ? { error: "INVALID_FIELD: No such relation 'Acc__r'" } : undefined)) : undefined;
  world = installWorld(c.world, { onMessage: fail });
  const res = await scan.runDiffScan(c.profile, c.node, c.scope, ...(opts ? [opts] : []));
  return { res, log: world.log };
}

describe("today's scan, record by record", () => {
  for (const [name, make] of CASES) {
    it(name, async () => {
      const { res } = await runCase(make);
      expect(res.error, res.error).toBeFalsy();
      expect(stable(res)).toMatchSnapshot();
    });
  }
  it('the worlds exercise every list (a snapshot of empty lists would pin nothing)', async () => {
    const seen = {};
    for (const [, make] of CASES) {
      const { res } = await runCase(make); world.uninstall(); world = null;
      for (const k of ['missingInTarget', 'changed', 'identical', 'onlyInTarget', 'ambiguous', 'linkMismatch']) seen[k] = (seen[k] || 0) + ((res[k] || []).length);
      for (const k of ['memoryMatched', 'stampMatched', 'nearMisses', 'lookupCompareDegraded']) if (res[k]) seen[k] = true;
      if ((res.changed || []).some(r => r.viaMemory)) seen.changedViaMemory = true;
      if ((res.changed || []).some(r => r.viaStamp)) seen.changedViaStamp = true;
      if ((res.missingInTarget || []).some(r => r.forcedNew)) seen.forcedNew = true;
      if ((res.missingInTarget || []).some(r => r.dupKey)) seen.dupKey = true;
      if ((res.onlyInTarget || []).some(r => r.orphan)) seen.orphan = true;
      if ((res.picklistGaps || []).length) seen.picklistGaps = true;
      if (res.blankKeys) seen.blankKeys = true;
    }
    for (const k of ['missingInTarget', 'changed', 'identical', 'onlyInTarget', 'ambiguous', 'linkMismatch']) expect(seen[k], k).toBeGreaterThan(0);
    for (const k of ['memoryMatched', 'stampMatched', 'nearMisses', 'changedViaMemory', 'changedViaStamp', 'forcedNew', 'dupKey', 'orphan', 'picklistGaps', 'blankKeys', 'lookupCompareDegraded']) expect(seen[k], k).toBe(true);
  });
});
