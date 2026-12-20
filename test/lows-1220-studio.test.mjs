// 2026-12-20: the minor findings of the hunt that sit in the Studio pages (Deploy, Builder, Transfer, Scan, History,
// Roll back): one record read as "1 are", the old words masked / disguised for data blending, a list that jumped to
// its top, a card that forgot its state, a tooltip with a limit that no longer holds. Each fix is pinned here.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunction, extractFunctions } from './extract.mjs';

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const DEP = read('studio-deploy.js'), BLD = read('studio-builder.js'), TRF = read('studio-transfer.js'),
  SCAN = read('studio-scan.js'), HIST = read('studio-history.js'), RB = read('studio-rollback.js');

describe('Deploy page', () => {
  it('10: the help no longer sends the user round in runs for a list past 100,000 of the main object', () => {
    expect(DEP).toContain('For the main object, ✓ All (Insert) and → all (Changed) also select the records past the list, and one run writes them all.');
    expect(DEP).not.toContain('A list holds up to 100,000 records; with more, run what is listed');
  });
  it('12 / 55: Blend all and Blend only the ticked speak of one record in the singular', () => {
    const { sftkDepBlendAllLine, sftkDepBlendTickedLine } = extractFunctions('studio-deploy.js', ['sftkDepBlendAllLine', 'sftkDepBlendTickedLine']);
    expect(sftkDepBlendAllLine('Account', 1)).toBe('🎭 The one Account of this list is blended.');
    expect(sftkDepBlendAllLine('Account', 5)).toBe('🎭 All 5 Account of this list are blended.');
    expect(sftkDepBlendTickedLine('Account', 1, 0)).toBe('🎭 The one Account of this list is ticked, so it is blended. To write it with its real values, untick it and press this again, or press 🎭 on its row.');
    expect(sftkDepBlendTickedLine('Account', 3, 0)).toContain('so all 3 are blended and none is marked as not blended.');
    expect(sftkDepBlendTickedLine('Account', 2, 1)).toContain('1 marked as not blended: it is written with its real values when you deploy it. 🎭 Blend all puts it back.');
    expect(sftkDepBlendTickedLine('Account', 2, 4)).toContain('4 marked as not blended: they are written with their real values when you deploy them.');
    expect(DEP).not.toMatch(/all \$\{pick\.blend\.length[^}]*\} are blended/);
  });
  it('13: Retry and Continue say "is" for one record under Changed or lost', () => {
    const { sftkDeployRetryLine, sftkDeployContinueLine } = extractFunctions('studio-deploy.js', ['sftkDeployRetryLine', 'sftkDeployContinueLine']);
    const one = sftkDeployRetryLine({ total: 3, found: 1, inChanged: 1, lost: 1 });
    expect(one).toContain('1 is under 🟡 Changed — pick which org wins it.');
    expect(one).toContain('1 is not in an Insert list of the last scan');
    const many = sftkDeployRetryLine({ total: 9, found: 4, inChanged: 3, lost: 2 });
    expect(many).toContain('3 are under 🟡 Changed — pick which org wins each row.');
    expect(many).toContain('2 are not in an Insert list');
    expect(sftkDeployContinueLine({ total: 4, found: 2, inChanged: 1, inTarget: 0, lost: 0 })).toContain('1 is under 🟡 Changed — pick which org wins it.');
  });
  it('20: a repaint of the list keeps its scroll position', () => {
    const body = DEP.slice(DEP.indexOf('const repaint = () => {'), DEP.indexOf("host.querySelectorAll('[data-dep-how]')"));
    expect(body).toContain("host.querySelector('.ds-dep-list')");
    expect(body).toContain('scrollTop');
    expect(body.indexOf('scrollTop')).toBeLessThan(body.indexOf('_depPaintList'));
  });
  it('21: a refusal card and a lookup-duplicate card write their state back into the saved log', () => {
    const done = DEP.slice(DEP.indexOf('function _depRefuseCardDone'), DEP.indexOf('function _depRefuseCardDone') + 700);
    expect(done).toContain('_depDupFixKeep(b)');
    expect(DEP).toContain("all.textContent = 'All ' + done + ' will be off for the run'; _depDupFixKeep(all);");
    expect(DEP).toContain("allBtn.textContent = 'All will be off for the run'; _depDupFixKeep(allBtn);");
    expect(DEP).toContain("b.textContent = 'Merged'; _depDupFixKeep(b);");
  });
  it('38: the disabled bulk buttons say why', () => {
    expect(DEP).toContain('data-dep-bulk="all" ${relinkBlocked ? \'disabled title="Master-detail and not reparentable');
    expect(DEP).toContain('id="dsDepAmbApply" disabled title="Choose an answer on at least one name first');
  });
  it('63: a box pressed while the list is being read wins over the saved ticks', () => {
    expect(DEP).toContain('_depRulePause.all = box.checked; _depRulePause.touched = true;');
    expect(DEP).toContain('_depFlowPause.all = box.checked; _depFlowPause.touched = true;');
    expect(DEP).toContain("if (_depRulePause.touched || !sftkDepAutoApply('rule'");
    expect(DEP).toContain("if (_depFlowPause.touched || !sftkDepAutoApply('flow'");
  });
  it('93: the Dry run tooltip names the automation switched off, and no longer states a 5,000 ceiling for all', () => {
    const t = DEP.slice(DEP.indexOf('id="dsRecProbeBtn" disabled title="'), DEP.indexOf('id="dsRecProbeBtn" disabled title="') + 900);
    expect(t).toContain('The validation rules and flows ticked in the Automation panel are switched off for it');
    expect(t).toContain('the first 5,000 records of each object, or every selected record');
    expect(t).not.toContain('so every validation rule, trigger, flow and duplicate rule runs');
    expect(t).not.toContain('Deletes, updates and relinks');
  });
  it('95: a list of one record has buttons without "all 1" and titles without "record(s)"', () => {
    expect(DEP).toContain("const oneRec = rows.length + more.length === 1, nTail = oneRec ? '' : ' ' + nAll;");
    for (const lbl of ['✓ All${nTail}', '→ all${nTail}', '🗑 all${nTail}', '⇄ all${nTail}']) expect(DEP).toContain(lbl);
    expect(DEP).not.toContain('record(s) ${more.length');
    expect(DEP).not.toContain('Select every ${nAll} record(s) in this list for deletion');
  });
  it('97: a deployment of one object reads Scan / Rescan, not "all 1"', () => {
    const f = extractFunction('studio-deploy.js', '_depRescanLabel');
    expect(f(1, 1)).toBe('🔎 Scan');
    expect(f(1, 0)).toBe('🔄 Rescan');
    expect(DEP).toContain("if (k === 1) return '🔄 Rescan the selected one';");
  });
  it('the pause boxes of the Automation panel carry no old wording about the dry run switching nothing off', () => {
    expect(DEP).not.toMatch(/dry run switches nothing off/i);
  });
});

describe('Builder: one word for data blending (11)', () => {
  it('the chip, the window, its buttons and both toasts say blended', () => {
    expect(BLD).toContain("${nMask === 1 ? 'field' : 'fields'} blended</button>");
    expect(BLD).toContain('Blended fields of ${esc(objectApi)}');
    expect(BLD).toContain('✕ Write the real value</button>');
    expect(BLD).toContain('No field of this object is blended.');
    expect(BLD).toContain('✕ Stop blending all ${rules.length} — write the real values');
    expect(BLD).toContain('✕ Stop blending this field — write its real value');
    expect(BLD).toContain('will be blended at write time: ${bldPiiRuleWords(rule)}');
    expect(BLD).toContain('Blending removed — ${objectApi}.${field} will be written with its real value.');
    expect(BLD).toContain('The one blended field of ${objectApi} is written with its real value from now on.');
    for (const old of ['Masked fields of', '✕ Unmask', 'No field of this object is masked', 'will be masked (pseudonymized)', 'Mask rule removed', "'fields'} masked"]) expect(BLD).not.toContain(old);
  });
});

describe('Transfer dry run log (59)', () => {
  it('the per-object line says blended, with a real singular', () => {
    const f = extractFunction('studio-transfer.js', 'sftkPiiDryPlanLine');
    expect(f('Contact', { counts: { hashed: 3, nulled: 1, fixed: 0 }, total: 4 })).toBe('Contact: 4 fields blended before writing (3 blended, 1 written empty)');
    expect(f('Contact', { counts: { hashed: 1, nulled: 0, fixed: 0 }, total: 1 })).toBe('Contact: 1 field blended before writing (1 blended, 0 written empty)');
  });
  it('no line of the check says masked, hashed or disguises, and each warning says what to do', () => {
    const dry = TRF.slice(TRF.indexOf('async function sftkDryRunAgainst'));
    for (const old of ['which this policy masks', 'MASKED values the PII policy', 'masked values could NOT', 'its masked value(s)', 'instead of hashing']) expect(dry).not.toContain(old);
    expect(dry).toContain('Match by a field that data blending does not cover.');
    expect(dry).toContain('Match owners by a field that data blending does not cover.');
    expect(dry).toContain('Use an External Id that data blending does not cover.');
    expect(dry).toContain('Press the dry run again once the source org answers.');
  });
});

describe('Scan page', () => {
  it('53: the blind-key warning says data blending covers the field', () => {
    const f = extractFunction('studio-scan.js', 'sftkScanPiiBlindLine');
    const line = f('Contact', { keys: ['Email'], filter: [] });
    expect(line).toMatch(/^🎭 data blending covers Email — the field Contact records are matched by\./);
    expect(line).not.toContain('disguises');
  });
  it('84: failed records of an object that left the deployment are named, with what to do', () => {
    const f = extractFunction('studio-scan.js', 'sftkRetryUnmappedLine');
    expect(f({ Contact: ['a', 'b'] }, new Set())).toBe('Contact is no longer in this deployment, so its 2 failed records cannot be ticked. Add it back in ✏ Profile, then press ↻ Retry failed again.');
    expect(f({ Contact: ['a'] }, new Set())).toContain('so its one failed record cannot be ticked.');
    expect(f({ Contact: ['a'], Lead: ['b', 'c'] }, new Set(['Account']))).toContain('Contact, Lead are no longer in this deployment, so their 3 failed records are not ticked here. Add them back');
    expect(f({ Account: ['a'] }, new Set(['Account']))).toBe('');
    const rf = SCAN.slice(SCAN.indexOf('window.retryFailedRun = function'));
    expect(rf).toContain('if (unmappedLine && !mappedTypes.size) return showToast(unmappedLine');
  });
  it('99: the single-field push entry says blended values and what to do', () => {
    expect(SCAN).toContain('some fields may hold blended values or lookup Ids resolved in the target');
    expect(SCAN).toContain('open the record in the target and correct the value by hand');
    expect(SCAN).not.toContain('some fields may be PII-masked');
  });
});

describe('History card', () => {
  it('29: the failed-insert count is the real one, a dry run counts its refused records', () => {
    const f = extractFunction('studio-history.js', 'sftkHistFailedInsCount');
    const listed = Array.from({ length: 200 }, (_, i) => ({ id: 'x' + i }));
    expect(f({ insertedFailed: 450 }, listed, null)).toBe(450);
    expect(f({ failedSourceIds: [...listed, ...Array.from({ length: 250 }, (_, i) => 'y' + i)] }, listed, null)).toBe(450);
    expect(f({}, listed, { refused: 450 })).toBe(450);
    expect(f({ insertedFailed: 1 }, [{ id: 'a' }], null)).toBe(1);
    expect(HIST).toContain("insN === 1 ? 'failed insert' : 'failed inserts'");
  });
  it('118: the sample chip names the 5,000 of each object, not 200', () => {
    expect(HIST).toContain('the first 5,000 of each object, unless Every selected record was chosen in its dialog');
    expect(HIST).not.toContain('A dry run sends the first 200 records of each object.');
  });
});

describe('Roll back page', () => {
  it('56: one deleted record reads in the singular', () => {
    expect(RB).toContain("Number(s.deleted) === 1 ? 'the deleted record' : `the ${n(s.deleted)} deleted records`");
    expect(RB).toContain('Number(s.deleted) === 1 ? `the deleted ${esc(me.objKey)} record`');
    expect(RB).toContain('1 restored record is counted but not named');
  });
  it('86: the Failed tab says that the rest is counted and not named', () => {
    expect(RB).toContain("me.tab === 'failed' && tab.n > stored.failed.length");
    expect(RB).toContain('Fix the cause shown on the rows, then roll the run back again');
  });
  it('96: a plan with one record has singular buttons and sentences', () => {
    const { sftkRbPartLines, sftkRbAllLabel } = extractFunctions('studio-rollback.js', ['sftkRbPartLines', 'sftkRbAllLabel']);
    const N = v => Number(v || 0).toLocaleString('en-US');
    expect(sftkRbAllLabel(1)).toBe('✓ Tick it');
    expect(sftkRbAllLabel(1200)).toBe('✓ All 1,200');
    expect(sftkRbPartLines({ none: 1, notRun: 1 }, N).none).toMatch(/^1 has no such field/);
    expect(sftkRbPartLines({ none: 1, notRun: 1 }, N).notRun).toMatch(/^1 is not among the records History lists as changed by the run: .* nothing to take back on it\.$/);
    expect(sftkRbPartLines({ none: 3, notRun: 2 }, N).none).toMatch(/^3 have no such field/);
    expect(sftkRbPartLines({ none: 3, notRun: 2 }, N).notRun).toMatch(/^2 are not among the records/);
    expect(sftkRbPartLines({}, N)).toEqual({ none: '', notRun: '' });
    expect(RB).toContain("partRows.length === 1 ? 'this one'");
  });
});
