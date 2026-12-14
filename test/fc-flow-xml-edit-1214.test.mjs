// backlog 2026-11-21 → built 2026-12-14: ✎ Edit XML on a FLOW in Field Cleaner's 🔍. A flow deploy makes a new
// VERSION or lands on a draft newer than the active one, and the <status> in the XML decides whether it runs — so
// the editor says which version is edited, what the save does and whether it runs; restore points first; the
// result is read back from the version that was WRITTEN; a refusal changes nothing and says what to do. A package's
// flow stays listed (pill, counted apart), with no ✂ / ✎ and a line saying what can be done instead.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
const FCN = FC.split('\r\n').join('\n');
const F = extractFunctions('sftk-flowsurgery.js', ['sftkFlowXmlInner', 'sftkFlowXmlStatus', 'sftkFlowEditRefusal', 'sftkFlowEditPlan',
  'sftkFlowEditLines', 'sftkFlowEditResult', 'sftkFlowEditDoneLines', 'sftkFlowSurgeryPlan']);
const M = extractFunctions('sftk-mdapi.js', ['sftkMdJsonKindEditSpec', 'sftkMdEditFiles', 'sftkMdPackageFiles', 'sftkMdDeleteSpec', '_sftkMdDeleteTable',
  '_sftkPkgXml', 'sftkMdRecordFileXml', 'sftkMdFindElement', 'sftkMdEscape', 'sftkMdPretty', 'sftkMdLineDiff']);
const { fcPkgOfState } = extractFunctions('field-cleaner.js', ['fcPkgOfState']);
// an inner function of the FieldCleaner module, run with its free names handed in (as test/qa11r-fc.test.mjs does)
const nested = name => {
  const at = FCN.indexOf(`\n  function ${name}(`) >= 0 ? FCN.indexOf(`\n  function ${name}(`) : FCN.indexOf(`\n  async function ${name}(`);
  if (at < 0) throw new Error(`not found in field-cleaner.js: ${name}`);
  return FCN.slice(at + 1, FCN.indexOf('\n  }\n', at + 1) + 4);
};
const runNested = (name, deps) => new Function('D', `const { ${Object.keys(deps).join(', ')} } = D;\n${nested(name)}\nreturn ${name};`)(deps);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const V = (Id, VersionNumber, Status) => ({ Id, VersionNumber, Status });
const ACTIVE_OBS = [V('301A3', 3, 'Active'), V('301A2', 2, 'Obsolete'), V('301A1', 1, 'Obsolete')];
const ACTIVE_DRAFT = [V('301B4', 4, 'Draft'), V('301B3', 3, 'Active'), V('301B2', 2, 'Obsolete')];
const NO_ACTIVE = [V('301C2', 2, 'Obsolete'), V('301C1', 1, 'Obsolete')];
const text = rows => rows.map(r => `${r.k}: ${r.text}`).join('\n');

describe('the text of the editor: one version, its <status> a line of it', () => {
  const doc = '<?xml version="1.0" encoding="UTF-8"?>\n<Flow xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <label>My Flow</label>\n    <status>Active</status>\n</Flow>';
  it('what is inside the <Flow> root, and the file of the deploy wraps it again', () => {
    const inner = F.sftkFlowXmlInner(doc);
    expect(inner).toBe('    <apiVersion>62.0</apiVersion>\n    <label>My Flow</label>\n    <status>Active</status>');
    const files = M.sftkMdEditFiles('Flow', 'My_Flow', inner);
    expect(files.map(f => f.name)).toEqual(['package.xml', 'flows/My_Flow.flow']);
    expect(files[0].text).toContain('<members>My_Flow</members>'); expect(files[0].text).toContain('<name>Flow</name>');
    expect(files[1].text).toContain('<Flow xmlns="http://soap.sforce.com/2006/04/metadata"'); expect(files[1].text).toContain('<status>Active</status>');
    expect(M.sftkMdJsonKindEditSpec('Flow').what).toBe('flow');
  });
  it('the status is the TOP-LEVEL line: an element’s own <status> is not the flow’s', () => {
    expect(F.sftkFlowXmlStatus('<label>x</label><status>Draft</status>')).toEqual({ value: 'Draft', count: 1 });
    expect(F.sftkFlowXmlStatus('<thing><status>Active</status></thing>\n<status> Draft </status>')).toEqual({ value: 'Draft', count: 1 });
    expect(F.sftkFlowXmlStatus('<thing><status>Active</status></thing><empty/>')).toEqual({ value: null, count: 0 });
    expect(F.sftkFlowXmlStatus('<status>Draft</status><a x="1"/><status>Active</status>').count).toBe(2);
  });
  it('a <status> inside a comment or CDATA is not the flow’s: Salesforce does not read it (review 2026-12-14)', () => {
    expect(F.sftkFlowXmlStatus('<!-- <status>Active</status> -->\n<status>Draft</status>')).toEqual({ value: 'Draft', count: 1 });
    expect(F.sftkFlowXmlStatus('<label>x</label><!--\n<status>Active</status>\n-->')).toEqual({ value: null, count: 0 });
    expect(F.sftkFlowXmlStatus('<description><![CDATA[</description><status>Active</status>]]></description><status>Draft</status>')).toEqual({ value: 'Draft', count: 1 });
    expect(F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', F.sftkFlowXmlStatus('<!-- <status>Active</status> -->')).refuse).toContain('holds no <status> line');
  });
  it('“Runs: yes” says what a production org does with an Active deploy, before the save (review 2026-12-14)', () => {
    const withActive = F.sftkFlowEditLines(F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', 'Active')).find(r => r.k === 'Runs').text;
    expect(withActive).toContain('In a production org this needs Setup → Process Automation Settings → “Deploy processes and flows as active”: without it Salesforce saves v4 inactive, v3 keeps running');
    const none = F.sftkFlowEditLines(F.sftkFlowEditPlan(NO_ACTIVE, '301C2', 'Active')).find(r => r.k === 'Runs').text;
    expect(none).toContain('without it Salesforce saves v3 inactive, and the result here says so');
    expect(F.sftkFlowEditLines(F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', 'Draft')).find(r => r.k === 'Runs').text).not.toContain('production org');
  });
});

describe('the plan: which version, new or over a draft, runs or not', () => {
  it('the active version, kept Active, newest is not a draft → a NEW version that runs in place of it', () => {
    const p = F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', 'Active');
    expect(p).toMatchObject({ refuse: '', creates: true, expectNew: 4, overwrite: null, runs: true, replacesActive: true });
    expect(p.restore).toEqual(['301A3']);
    const t = text(F.sftkFlowEditLines(p));
    expect(t).toContain('Editing: v3, the ACTIVE version: the one that runs now.');
    expect(t).toContain('Saving: makes a NEW version, v4, that holds your text.');
    expect(t).toContain('nothing is deleted');
    expect(t).toContain('Runs: yes. <status> is Active, so v4 becomes the version that RUNS in place of v3');
    expect(t).toContain('↩ Undo in History puts v3 back as the active version');
  });
  it('the active version with a NEWER DRAFT → saved over the draft: its content goes, and the words say so', () => {
    const p = F.sftkFlowEditPlan(ACTIVE_DRAFT, '301B3', 'Active');
    expect(p).toMatchObject({ creates: false, expectNew: 4, overSelf: false, runs: true, replacesActive: true });
    expect(p.overwrite).toEqual({ id: '301B4', num: 4, status: 'Draft' });
    expect(p.restore).toEqual(['301B3', '301B4']);   // the edited version and the draft whose content goes
    const rows = F.sftkFlowEditLines(p), t = text(rows);
    expect(t).toContain('Saving: does NOT make a new version: v4 is a draft newer than the active v3');
    expect(t).toContain('What v4 holds now GOES and your text takes its place; it is kept as a restore point first.');
    expect(rows.find(r => r.k === 'Saving').warn).toBe(true);
  });
  it('the same arithmetic as the ✂ fix (sftkFlowSurgeryPlan): the number and the draft agree', () => {
    for (const vs of [ACTIVE_OBS, ACTIVE_DRAFT]) {
      const act = vs.find(v => v.Status === 'Active');
      const sp = F.sftkFlowSurgeryPlan(vs, [act.Id]), p = F.sftkFlowEditPlan(vs, act.Id, 'Active');
      expect(p.expectNew).toBe(sp.expectNew);
      expect(p.overwrite ? p.overwrite.id : null).toBe(sp.overwrite ? sp.overwrite.id : null);
    }
  });
  it('the draft itself, kept Draft → saved over itself, does not run, the active version keeps running', () => {
    const p = F.sftkFlowEditPlan(ACTIVE_DRAFT, '301B4', 'Draft');
    expect(p).toMatchObject({ creates: false, expectNew: 4, overSelf: true, runs: false, replacesActive: false });
    expect(p.restore).toEqual(['301B4', '301B3']);   // the active version too: the undo deploys it back if it stops running
    const t = text(F.sftkFlowEditLines(p));
    expect(t).toContain('Editing: v4, a DRAFT: it does not run. The active version is v3.');
    expect(t).toContain('Saving: writes OVER this draft: v4 keeps its number');
    expect(t).toContain('Runs: no. <status> is Draft, so v4 is saved and does not run; the active v3 keeps running as it is.');
    expect(t).toContain('write Active in <status>');
  });
  it('the draft, with Active written in → it becomes the version that runs', () => {
    const p = F.sftkFlowEditPlan(ACTIVE_DRAFT, '301B4', 'Active');
    expect(p).toMatchObject({ overSelf: true, runs: true, replacesActive: true });
    expect(text(F.sftkFlowEditLines(p))).toContain('v4 becomes the version that RUNS in place of v3');
  });
  it('the active version, with Draft written in → the edit is saved aside and what runs does not change', () => {
    const p = F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', 'Draft');
    expect(p).toMatchObject({ creates: true, expectNew: 4, runs: false, replacesActive: false });
    expect(text(F.sftkFlowEditLines(p))).toContain('Runs: no. <status> is Draft, so v4 is saved and does not run; the active v3 keeps running as it is.');
  });
  it('a flow with no active version', () => {
    const d = F.sftkFlowEditPlan(NO_ACTIVE, '301C2', 'Draft');
    expect(d).toMatchObject({ refuse: '', creates: true, expectNew: 3, runs: false, active: null });
    expect(text(F.sftkFlowEditLines(d))).toContain('no version of this flow is active, and that stays so');
    const a = F.sftkFlowEditPlan([V('301D2', 2, 'Draft'), V('301D1', 1, 'Obsolete')], '301D1', 'Active');
    expect(a).toMatchObject({ creates: false, expectNew: 2, overSelf: false, runs: true, replacesActive: false });
    const t = text(F.sftkFlowEditLines(a));
    expect(t).toContain('v2 is a draft newer than every other version');
    expect(t).toContain('so v2 starts to RUN; no version of this flow runs now');
  });
  it('a status that is not saved from here is refused before anything is sent, with what to write instead', () => {
    const o = F.sftkFlowEditPlan(ACTIVE_OBS, '301A2', F.sftkFlowXmlStatus('<status>Obsolete</status>'));
    expect(o.refuse).toContain('<status> is “Obsolete”'); expect(o.refuse).toContain('Write Draft'); expect(o.refuse).toContain('or Active');
    expect(o.restore).toEqual([]);
    const rows = F.sftkFlowEditLines(o);
    expect(rows.map(r => r.k)).toEqual(['Editing', 'Not saved']);
    expect(rows[0].text).toBe('v2, an inactive version (Obsolete): it does not run. The active version is v3.');
    expect(F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', F.sftkFlowXmlStatus('<label>x</label>')).refuse).toContain('holds no <status> line at its top level. Add <status>Draft</status>');
    expect(F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', F.sftkFlowXmlStatus('<status>Draft</status><status>Active</status>')).refuse).toContain('more than one <status> line');
    expect(F.sftkFlowEditPlan(ACTIVE_OBS, '301ZZ', 'Draft').refuse).toContain('no longer in the org');
  });
  it('a 15-character id names the same version as its 18-character form', () => {
    const vs = [V('301000000000001AAA', 1, 'Active')];
    expect(F.sftkFlowEditPlan(vs, '301000000000001', 'Draft').edited.id).toBe('301000000000001AAA');
  });
});

describe('the result: read from the versions before and after, the written version is the one that was not there', () => {
  it('a new active version → the undo puts the version that ran back', () => {
    const plan = F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', 'Active');
    const after = [V('301A4', 4, 'Active'), V('301A3', 3, 'Obsolete'), V('301A2', 2, 'Obsolete'), V('301A1', 1, 'Obsolete')];
    const r = F.sftkFlowEditResult(ACTIVE_OBS, after, plan);
    expect(r.written).toEqual({ id: '301A4', num: 4, status: 'Active' });
    expect(r).toMatchObject({ overwrote: false, lost: null, runs: true, activeChanged: true, undo: 'reactivate' });
    const t = F.sftkFlowEditDoneLines(r, []).map(l => l.text).join('\n');
    expect(t).toContain('v4 is a new version and holds your text.');
    expect(t).toContain('Read back from v4 itself, not from the active version.');
    expect(t).toContain('v4 is the ACTIVE version now: it runs in place of v3, which stays in the org as an obsolete version.');
  });
  it('a draft saved over (a new record under the old number), still a draft → the undo deploys its old content back', () => {
    const plan = F.sftkFlowEditPlan(ACTIVE_DRAFT, '301B4', 'Draft');
    const after = [V('301B4x', 4, 'Draft'), V('301B3', 3, 'Active'), V('301B2', 2, 'Obsolete')];
    const r = F.sftkFlowEditResult(ACTIVE_DRAFT, after, plan);
    expect(r.written).toEqual({ id: '301B4x', num: 4, status: 'Draft' });
    expect(r).toMatchObject({ overwrote: true, runs: false, activeChanged: false, undo: 'draft-back' });
    expect(r.lost).toEqual({ id: '301B4', num: 4, status: 'Draft' });
    const t = F.sftkFlowEditDoneLines(r, []).map(l => l.text).join('\n');
    expect(t).toContain('v4 holds your text: it was saved over the draft that had this number.');
    expect(t).toContain('v4 is a Draft: it does not run. The active v3 keeps running as it was.');
  });
  it('a new draft beside a running version → the undo deletes the added version', () => {
    const plan = F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', 'Draft');
    const r = F.sftkFlowEditResult(ACTIVE_OBS, [V('301A4', 4, 'Draft'), ...ACTIVE_OBS], plan);
    expect(r).toMatchObject({ overwrote: false, runs: false, activeChanged: false, undo: 'delete-new' });
  });
  it('Active was written but Salesforce left the version inactive: said, with what to do', () => {
    const plan = F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', 'Active');
    const r = F.sftkFlowEditResult(ACTIVE_OBS, [V('301A4', 4, 'Draft'), ...ACTIVE_OBS], plan);
    expect(r).toMatchObject({ runs: false, wantedRun: true, undo: 'delete-new' });
    const warn = F.sftkFlowEditDoneLines(r, []).find(l => l.warn);
    expect(warn.text).toContain('You wrote Active, but Salesforce saved v4 as Draft and did not activate it; v3 still runs.');
    expect(warn.text).toContain('activate v4 in Flow Builder');
  });
  it('the version that ran stopped running though a draft was saved: the undo still puts it back', () => {
    const plan = F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', 'Draft');
    const after = [V('301A4', 4, 'Draft'), V('301A3', 3, 'Obsolete'), V('301A2', 2, 'Obsolete'), V('301A1', 1, 'Obsolete')];
    const r = F.sftkFlowEditResult(ACTIVE_OBS, after, plan);
    expect(r.undo).toBe('reactivate');
    expect(F.sftkFlowEditDoneLines(r, []).some(l => l.warn && l.text.includes('no version is active now: the flow does not run. ↩ Undo in History puts v3 back'))).toBe(true);
  });
  it('a flow that ran nothing and runs the saved version; nothing written found; a line that is not there', () => {
    const plan = F.sftkFlowEditPlan(NO_ACTIVE, '301C2', 'Active');
    expect(F.sftkFlowEditResult(NO_ACTIVE, [V('301C3', 3, 'Active'), ...NO_ACTIVE], plan).undo).toBe('switch-off');
    const none = F.sftkFlowEditResult(NO_ACTIVE, NO_ACTIVE, plan);
    expect(none).toMatchObject({ written: null, undo: 'none' });
    expect(F.sftkFlowEditDoneLines(none, [])[0].text).toContain('Open the flow in Flow Builder');
    const r = F.sftkFlowEditResult(NO_ACTIVE, [V('301C3', 3, 'Active'), ...NO_ACTIVE], plan);
    expect(F.sftkFlowEditDoneLines(r, ['<label>Mine</label>']).pop().text).toContain('1 line you wrote is not in v3 word for word');
  });
});

describe('the save, run with a stand-in org', () => {
  const XML = '<label>My Flow</label>\n<status>Draft</status>';
  // S: { versions, after, editedId, status, confirm, deploy } → the calls it made
  const run = async (S, newText) => {
    const calls = { gets: [], snaps: [], deploys: 0, confirms: [], says: [], ended: null, order: [] };
    const out = { set innerHTML(h) { calls.says.push(h); } };
    let deployed = false;
    const recOf = id => ({ Id: id, FullName: 'My_Flow-1', Metadata: { label: `content of ${id}` }, xml: id === S.editedId ? XML : `<label>${id}</label>` });
    const bg = async m => {
      if (m.type === 'SF_TOOLING_GET') { calls.gets.push(m.id); calls.order.push(`get ${m.id}`); return S.unreadable === m.id ? { error: 'timed out' } : recOf(m.id); }
      if (m.type === 'SF_METADATA_DEPLOY') { calls.deploys++; calls.order.push('deploy'); deployed = !(S.deploy && S.deploy.error); return S.deploy || { success: true }; }
      throw new Error(`unexpected ${m.type}`);
    };
    const deps = {
      bg, esc, _orgUrl: 'https://x', _sid: 's', _feText: s => String(s),
      _flowEditRead: async id => ({ versionId: id, defId: '300D', versions: S.versions, api: 'My_Flow', rec: recOf(id), xml: S.changedSince ? `${XML}\n<x/>` : XML }),
      _flowEditVersions: async () => (deployed ? S.after : S.versions),
      _flowEditXmlOf: rec => (S.writtenXml != null ? S.writtenXml : rec.xml),
      _flowEditRowsHtml: rows => rows.map(r => `[${r.k}] ${r.text}`).join(' '),
      _xmlDiffHtml: () => '<pre>diff</pre>', _zipOf: () => 'ZIP', buildFlowZip: (api, md) => `ZIP:${api}:${md.label}:${md.status}`,
      _snapshotFix: async (type, id, name) => { calls.snaps.push([type, id, name]); calls.order.push(`snap ${id}`); },
      sftkOrgWriteGate: async () => ({ production: false }),
      sftkConfirmDestructive: async o => { calls.confirms.push(o); return S.confirm !== false; },
      sftkHistoryBegin: o => ({ title: o.title }), sftkHistoryEnd: async (j, o) => { calls.ended = o; },
      sftkWriteVerified: async o => { const raw = await o.write(); if (!raw || raw.error) return { accepted: false, ok: false, raw }; const v = await o.verify(); return { accepted: true, ok: !!v.ok, raw }; },
      sftkMdLineDiff: M.sftkMdLineDiff, sftkMdPretty: M.sftkMdPretty,
      sftkFlowEditPlan: F.sftkFlowEditPlan, sftkFlowXmlStatus: F.sftkFlowXmlStatus, sftkFlowEditLines: F.sftkFlowEditLines, sftkFlowEditResult: F.sftkFlowEditResult,
    };
    deps._flowEditUndo = runNested('_flowEditUndo', { buildFlowZip: deps.buildFlowZip });
    const ctx = { componentName: 'My Flow', flow: { versionId: S.editedId, versions: S.versions, xml: XML } };
    const r = await runNested('_flowEditDeploy', deps)(ctx, newText, out, [{ name: 'flows/My_Flow.flow', text: newText }]);
    return { r, calls, ctx };
  };
  const EDIT = '<label>My Flow 2</label>\n<status>Draft</status>';

  it('a draft edited as a draft: restore points first, then the deploy, then the WRITTEN version is read back — not the active one', async () => {
    const after = [V('301B4x', 4, 'Draft'), V('301B3', 3, 'Active'), V('301B2', 2, 'Obsolete')];
    const { r, calls, ctx } = await run({ versions: ACTIVE_DRAFT, after, editedId: '301B4', writtenXml: EDIT }, EDIT);
    expect(r).toBe('deployed');
    expect(calls.snaps).toEqual([['Flow', '301B4', 'My Flow v4'], ['Flow', '301B3', 'My Flow v3']]);
    const dep = calls.order.indexOf('deploy');
    expect(calls.order.slice(0, dep).filter(x => x.startsWith('snap'))).toHaveLength(2);   // every restore point before the write
    expect(calls.order.slice(dep + 1)).toEqual(['get 301B4x']);                            // the re-read is of the version written
    expect(ctx.flow.done.res.written).toEqual({ id: '301B4x', num: 4, status: 'Draft' });
    expect(ctx.flow.done.missing).toEqual([]);
    expect(ctx.flow.done.xml).toBe(EDIT);
    // the confirm held the plan in words and the diff
    expect(calls.confirms[0].revOverride.html).toContain('[Editing] v4, a DRAFT: it does not run. The active version is v3.');
    expect(calls.confirms[0].revOverride.html).toContain('[Saving] writes OVER this draft');
    expect(calls.confirms[0].revOverride.html).toContain('[Runs] no.');
    expect(calls.confirms[0].extraHtml).toContain('<pre>diff</pre>');
    // the undo: the draft's old content deployed back as a draft, proved by a record that is not the edited one
    const step = calls.ended.undo.steps[0];
    expect(step.msg).toEqual({ type: 'SF_METADATA_DEPLOY', zipBase64: 'ZIP:My_Flow:content of 301B4:Draft' });
    expect(step.verify.query).toContain("VersionNumber = 4 AND Status != 'Active' AND Id != '301B4x'");
    expect(ctx.flow.done.undo).toBe(true);
  });
  it('the active version edited and kept Active: the undo deploys the version that ran back as the active one', async () => {
    const after = [V('301A4', 4, 'Active'), V('301A3', 3, 'Obsolete'), V('301A2', 2, 'Obsolete'), V('301A1', 1, 'Obsolete')];
    const text2 = '<label>My Flow 2</label>\n<status>Active</status>';
    const { r, calls, ctx } = await run({ versions: ACTIVE_OBS, after, editedId: '301A3', writtenXml: text2 }, text2);
    expect(r).toBe('deployed');
    expect(calls.snaps).toEqual([['Flow', '301A3', 'My Flow v3']]);
    expect(calls.order.slice(calls.order.indexOf('deploy') + 1)).toEqual(['get 301A4']);
    expect(ctx.flow.done.res.undo).toBe('reactivate');
    const step = calls.ended.undo.steps[0];
    expect(step.describe).toBe('My Flow: put v3, the version that ran before the edit, back as the active version');
    expect(step.msg.zipBase64).toBe('ZIP:My_Flow:content of 301A3:Active');
    expect(step.verify.query).toContain("Status = 'Active' AND Id != '301A4'");
    expect(calls.ended.undo.note).toContain('What comes back: v3 as the active version');
  });
  it('a new draft beside the running version: the undo deletes the version the edit added', async () => {
    const { calls } = await run({ versions: ACTIVE_OBS, after: [V('301A4', 4, 'Draft'), ...ACTIVE_OBS], editedId: '301A3', writtenXml: EDIT }, EDIT);
    const step = calls.ended.undo.steps[0];
    expect(step.msg).toEqual({ type: 'SF_TOOLING_DELETE', sobject: 'Flow', id: '301A4' });
    expect(step.verify).toMatchObject({ query: "SELECT Id FROM Flow WHERE Id = '301A4'", tooling: true, absent: true });
  });
  it('a refused deploy: the versions are read again, nothing changed, Salesforce’s words and what to do; no undo', async () => {
    const { r, calls, ctx } = await run({ versions: ACTIVE_DRAFT, after: ACTIVE_DRAFT, editedId: '301B4', deploy: { error: 'FLOW_ERROR: element X is not connected' } }, EDIT);
    expect(r).toBe('refused');
    const said = calls.says.pop();
    expect(said).toContain('❌ Salesforce refused the save — nothing was changed: the flow’s versions were read again and are as they were');
    expect(said).toContain('FLOW_ERROR: element X is not connected');
    expect(said).toContain('What to do: correct the text above and press ✓ Validate, which asks Salesforce and writes nothing');
    expect(calls.ended.undo).toEqual({ none: 'nothing was accepted by Salesforce, so there is nothing to undo' });
    expect(ctx.flow.done).toBe(null);
  });
  it('a status that is not saved, a version that changed meanwhile, an unreadable restore point, Cancel: nothing is sent', async () => {
    const obs = await run({ versions: ACTIVE_DRAFT, editedId: '301B4' }, '<label>My Flow 2</label>\n<status>Obsolete</status>');
    expect(obs.r).toBe('bad'); expect(obs.calls.deploys).toBe(0); expect(obs.calls.confirms).toHaveLength(0); expect(obs.calls.snaps).toHaveLength(0);
    expect(obs.calls.says[0]).toContain('Not saved'); expect(obs.calls.says[0]).toContain('Write Draft');
    const chg = await run({ versions: ACTIVE_DRAFT, editedId: '301B4', changedSince: true }, EDIT);
    expect(chg.r).toBe('bad'); expect(chg.calls.deploys).toBe(0);
    expect(chg.calls.says[0]).toContain('this version changed in the org after the editor opened'); expect(chg.calls.says[0]).toContain('open ✎ Edit XML again');
    const unr = await run({ versions: ACTIVE_DRAFT, editedId: '301B4', unreadable: '301B3' }, EDIT);
    expect(unr.r).toBe('bad'); expect(unr.calls.deploys).toBe(0); expect(unr.calls.confirms).toHaveLength(0);
    expect(unr.calls.says[0]).toContain('v3 could not be read for its restore point'); expect(unr.calls.says[0]).toContain('Nothing was changed. Press ⬆ Deploy again');
    const can = await run({ versions: ACTIVE_DRAFT, editedId: '301B4', confirm: false }, EDIT);
    expect(can.r).toBe('cancel'); expect(can.calls.deploys).toBe(0); expect(can.calls.snaps).toHaveLength(0); expect(can.calls.ended).toBe(null);
  });
});

describe('the editor is the one every kind has, extended — not a second one', () => {
  it('the 🔍 of a flow gets ✎ Edit XML from the same table; the editor and its deploy branch on ctx.flow', () => {
    expect(FC.split('function _xmlEditorOpen(').length).toBe(2);
    expect(FC).toContain('const flow = type === \'Flow\' ? await _flowEditRead(componentId, componentName) : null;');
    expect(FC).toContain('if (ctx.flow) return _flowEditDeploy(ctx, text, out, deployFiles);');
    expect(FC).toContain('if (ctx.flow) return esc(sftkFlowEditPlan(ctx.flow.versions, ctx.flow.versionId, sftkFlowXmlStatus(text)).refuse);');
    expect(FC).toContain('flowBox.innerHTML = _flowEditRowsHtml(sftkFlowEditLines(fp));');
    expect(FC).toContain('if (flowBox) sync();');
    expect(FC).toContain('if (flow && note && flow.done) { _flowEditShowDone(panel, componentName, flow, inspBtn); return; }');
  });
  it('the version is read by ITS id (Tooling), and a package’s flow or a process is refused at the read', () => {
    const body = nested('_flowEditRead');
    expect(body).toContain("sobject: 'Flow', id: versionId");
    expect(body).toContain('const no = sftkFlowEditRefusal(rec);');
    expect(body.indexOf('if (no) throw new Error(no);')).toBeGreaterThan(-1);
  });
  it('a Process Builder process gets no ✎', () => {
    expect(FC).toContain("${pkgRow ? '<span class=\"fc-item-tag\">read-only</span>' : pbRow ? '' : sftkMdJsonKindEditSpec(type) ? `<button class=\"btn btn-secondary btn-sm fc-xml-edit-btn\"");
    expect(F.sftkFlowEditRefusal({ ProcessType: 'Workflow', ManageableState: 'unmanaged' })).toContain('Process Builder process');
  });
});

describe('a flow from a managed package: listed, marked, counted apart, no fix buttons, and what to do instead', () => {
  const NS_VER = { Id: '301P00000000001', DefinitionId: '300P00000000001', VersionNumber: 2, Status: 'Active', ManageableState: 'installed', FullName: 'dlrs__Rollup_Child-2', ProcessType: 'AutoLaunchedFlow' };
  const info = { '301P00000000001': { defId: '300P00000000001', num: 2, status: 'Active', pkg: fcPkgOfState(NS_VER.ManageableState, 'dlrs'), pb: false },
    '301Q00000000001': { defId: '300Q00000000001', num: 1, status: 'Active', pkg: fcPkgOfState('unmanaged', null), pb: false } };
  const cards = runNested('_flowCardsOf', { _flowVerInfo: info })([
    { MetadataComponentId: '301P00000000001', MetadataComponentName: 'dlrs__Rollup_Child' },
    { MetadataComponentId: '301Q00000000001', MetadataComponentName: 'My_Own_Flow' }]);
  it('its card carries the package; the org’s own flow does not', () => {
    expect(cards.map(c => [c.name, c.pkg])).toEqual([['dlrs__Rollup_Child', 'dlrs'], ['My_Own_Flow', '']]);
  });
  it('it is LISTED with the package pill and 🔍, and has no fix buttons', () => {
    const pill = runNested('_pkgPillHtml', { esc });
    const render = runNested('renderFlowCard', { esc, _pkgPillHtml: pill, _fixBtnsHtml: () => '<button>FIX</button>', _pbNoteHtml: () => '', _flowVersHtml: () => '' });
    const pkgHtml = render(cards[0]), ownHtml = render(cards[1]);
    expect(pkgHtml).toContain('📦 package dlrs'); expect(pkgHtml).toContain('fc-inspect-btn'); expect(pkgHtml).toContain('↗ Setup');
    expect(pkgHtml).not.toContain('FIX');
    expect(ownHtml).toContain('FIX'); expect(ownHtml).not.toContain('📦 package');
    expect(FC).toContain("if (card && card.pkg) return '';");
  });
  it('it is counted with the rows “from a package”, apart from this org’s flows', () => {
    expect(FC).toContain('const pkgCards = _flowCards.filter(c => c.pkg).length;');
    expect(FC).toContain('const pkgCount = pkgCards + ');
    expect(FC).toContain("const nFix = type === 'Flow' ? _flowCards.filter(c => !c.pb && !c.pkg).length");
    expect(FC).toContain('📦 ${pkgCount} from a package');
  });
  it('its 🔍 is read-only: the row’s package is found from the flow card, so no ✂ Remove selected, no ticks and no ✎', () => {
    const pkgOf = runNested('_pkgOfRow', { _lastScan: { deps: [{ MetadataComponentId: '301P00000000001', MetadataComponentType: 'Flow' }] }, _flowCards: cards });
    expect(pkgOf('301P00000000001')).toBe('dlrs');
    expect(pkgOf('301Q00000000001')).toBe('');
    expect(FC).toContain('const fixable = cfg.fixable && !pkgRow;');
    expect(FC).toContain("const selectable = type === 'Flow' && !pkgRow;");
    expect(FC).toContain("${pkgRow ? '<span class=\"fc-item-tag\">read-only</span>' : pbRow ? ''");
  });
  it('the panel says what the user can do instead', () => {
    const at = FC.indexOf("const hintHtml = pkgRow && type === 'Flow'");
    const line = FC.slice(at, FC.indexOf('\n        : pkgRow', at));
    expect(line).toContain('This flow belongs to the package <b>${esc(pkgRow)}</b>, so it is shown read-only');
    expect(line).toContain('What you can do: switch it off in Setup where the package allows it (↗ Setup on the row)');
    expect(line).toContain('ask its vendor');
  });
  it('and the editor itself refuses it, by the version’s own ManageableState, naming the package and the way out', () => {
    const why = F.sftkFlowEditRefusal(NS_VER);
    expect(why).toContain('the installed package dlrs');
    expect(why).toContain('Salesforce refuses every change to a package’s flow from this org');
    expect(why).toContain('What you can do: switch it off in Setup');
    expect(F.sftkFlowEditRefusal({ ManageableState: 'installedEditable', FullName: 'Plain_Name-1' })).toContain('an installed package');
    expect(F.sftkFlowEditRefusal({ ManageableState: 'unmanaged', FullName: 'My_Own_Flow-1', ProcessType: 'Flow' })).toBe('');
  });
});

describe('the words', () => {
  it('every refusal and warning says what to do; no arrows of blame, no quotes of a conversation', () => {
    const all = [
      ...['Obsolete', null].map(s => F.sftkFlowEditPlan(ACTIVE_OBS, '301A3', s == null ? F.sftkFlowXmlStatus('') : s).refuse),
      F.sftkFlowEditPlan(ACTIVE_OBS, '301ZZ', 'Draft').refuse,
      F.sftkFlowEditRefusal({ ManageableState: 'installed', FullName: 'ns__F-1' }), F.sftkFlowEditRefusal({ ProcessType: 'Workflow' }),
    ];
    for (const t of all) expect(t).toMatch(/Write |Add |Press |What you can do|Open it in Setup/);
  });
});
