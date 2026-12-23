// The sections of the walkthrough (walkthrough.mjs runs them in this order).
// Each: { id, title (the chapter), writes?, run(ctx), cleanup?(ctx) }.
// ctx = { h, rec, text, has, popup(tab), studio(hash), home() }.
//
// Most sections only read. The ones flagged `writes: true` use a tool for
// real, on FIXTURES only, and leave the org as they found it:
//   flow-switches  three fixture flows OFF, then ↩ Undo from the tool's History
//   api-versions   one fixture flow to the org's API version, then ↩ Undo
//   debugger       a trace on the running user, one save of a fixture Account
//                  that sets the recursion fixture off; the trace is stopped on
//                  camera, `cleanup` removes any trace flag left
//   fields         "Replace all" over the whole fixture (layout, Lightning page,
//                  flows), then the field itself DELETED; `cleanup` rebuilds the
//                  fixture from scratch (fixture.mjs) off camera
//   run            the whole fixture tree into trailheads4, then rolled back
// WRITES=0 leaves all four out. A confirmation that is opened only to show it
// is CANCELLED, never confirmed.
//
// Every caption states what the tool does and nothing more: when a tool
// changes, change its caption here with it.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { rebuildFieldCleanerFixture, removeIdentityField, restoreDuplicateName, removeVolume, enrichVolBlocks, seedVolTwins, seedVolChanged, seedVolExtra, removeVolCampaigns, addDemoRule, removeDemoRule, ensureVolCampaign } from './fixture.mjs';

const J = JSON.stringify;
const FIXTURE = 'docs/fixtures/complex-deployment/profiles.json';
const DEMO = 'Accounts and everything under them';
const BUILT = 'Accounts and their contacts';   // THE deployment of the Data Studio half: built on camera, then scanned, decided, deployed, stamped, rolled back (user 2026-10-25: "only one example of data deployment")
const DEMO_VOL = 'Accounts and their contacts, at volume';
const VOL_WHERE = ['000'].map(b => `Name LIKE 'SFTK VOL Account ${b}%'`).join(' OR ');   // 2026-11-01: one block — 100 accounts, 200 contacts, 100 opportunities; the Developer Edition SOURCE is at its 5 MB storage edge
const OLD_FIELD = 'SFTK_FC_Test_Status__c', NEW_FIELD = 'SFTK_FC_Test_Status2__c';
// the target is a Developer Edition org since 2026-10-15 (the Nonprofit Cloud trial expired)
// 2026-10-30: the source is a Developer Edition (the trial expired); both orgs are orgfarm Developer Editions
const SRC_ORG = 'orgfarm-c449e108c2-dev-ed', TGT_ORG = 'orgfarm-e2c4511b2b-dev-ed';
const SRC_URL = `https://${SRC_ORG}.develop.my.salesforce.com`, TGT_URL = `https://${TGT_ORG}.develop.my.salesforce.com`;

// ── small helpers ──────────────────────────────────────────────────────────
// a Field Cleaner picker: focus, type, pick the item by API name
async function fcPick({ h, rec }, input, drop, api) {
  await h.eval(`(() => { const i = document.querySelector(${J(input)}); i.focus(); i.dispatchEvent(new Event('focus')); return true; })()`);
  await rec.fast(() => h.waitFor(`document.querySelectorAll('${drop} .fc-dd-item').length > 0`, 60000, 500));
  await rec.type(input, api, 28);
  await h.waitFor(`!!document.querySelector('${drop} .fc-dd-item[data-api="${api}"]')`, 30000, 300);
  await rec.point(`${drop} .fc-dd-item[data-api="${api}"]`, 600);
  await h.eval(`(() => { const it = document.querySelector('${drop} .fc-dd-item[data-api="${api}"]'); it.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); return true; })()`);
  await h.sleep(900);
}
const nav = async ({ rec }, view) => { await rec.click(`.ds-nav-btn[data-view="${view}"]`, 1200); };
const waitScanned = ({ h, rec }) => rec.fast(() => h.waitFor("!!document.querySelector('.ds-dep-plan') && !document.querySelector('#dsDepRefresh')?.disabled", 600000, 1000));
// Read both orgs again and wait for it: the button is seen busy first (a wait that starts before the scan does
// passes at once on the scan the page already shows — the blending chapter ticked a stale list, 2026-12-23).
const rescan = async c => {
  const { h, rec } = c;
  await h.eval(`(document.querySelector('#dsDepScan') || document.querySelector('#dsDepRefresh')).click()`);
  await rec.fast(async () => {
    await h.waitFor("!!document.querySelector('#dsDepRefresh')?.disabled || !document.querySelector('.ds-dep-plan')", 6000, 100).catch(() => {});
    await h.waitFor("!!document.querySelector('.ds-dep-plan') && !document.querySelector('#dsDepRefresh')?.disabled", 600000, 1000);
  });
};
const tick = ({ h }, sel) => h.eval(`(() => { const cb = document.querySelector(${J(sel)}); if (!cb) return false; if (!cb.checked) { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
// an org treated as production asks for its name after the first confirmation
const prodGate = async ({ h }) => {
  await h.sleep(500);
  if (await h.eval(`!!document.querySelector('#sftkConfirmProd')`)) {
    await h.eval(`(() => { const i = document.querySelector('#sftkConfirmProd'); i.value = i.placeholder; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await h.eval(`document.querySelector('#sftkConfirmProdGo')?.click()`);
  }
};
// the Salesforce CLI, as JSON
const cliJson = (alias, args) => JSON.parse(execFileSync('sf', [...args, '-o', alias, '--json'], { shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
// any trace flag the Debugger chapter left on the running user (it stops the trace on camera; this is the net)
function clearTraceFlags(alias, log) {
  try {
    const me = cliJson(alias, ['org', 'display', 'user']).result;
    const q = cliJson(alias, ['data', 'query', '--use-tooling-api', '-q', `"SELECT Id FROM TraceFlag WHERE TracedEntityId = '${me.id}'"`]);
    const rows = (q.result && q.result.records) || [];
    for (const r of rows) cliJson(alias, ['data', 'delete', 'record', '--use-tooling-api', '-s', 'TraceFlag', '-i', r.Id]);
    log(`trace flags on ${alias}: ${rows.length} removed`);
  } catch (e) { log('trace flag cleanup:', (e && e.message) || e); }
}
// The one shared confirmation: read out, shown WHOLE (scrolled to its end — user
// 2026-10-09: "all the dialogs shown in the video are fully presented"),
// acknowledged, the production step typed (no word is typed elsewhere; the old word param is ignored, unless
// given), confirmed; then the production step if the org is treated as one.
async function confirmShared(c, { caption = '', hold = 0, word = null, flowBackupOff = false } = {}) {
  const { h, rec } = c;
  await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 120000, 400);
  await h.sleep(400);
  if (caption) await rec.say(caption, hold);
  await rec.reveal('.sftk-cf-host');
  if (flowBackupOff && await h.eval(`!!document.querySelector('#fcFlowBackup')?.checked`)) await rec.click('#fcFlowBackup', 500);   // no file download in a recording
  if (await c.has('#sftkConfirmAck')) { await rec.point('#sftkConfirmAck', 500); await h.eval(`(() => { const a = document.querySelector('#sftkConfirmAck'); if (a && !a.checked) a.click(); return true; })()`); await h.sleep(300); }
  await h.eval(`(() => { const b = document.querySelector('#sftkConfirmGo'); if (b) b.setAttribute('data-demo-go', '1'); return true; })()`);
  await rec.click('#sftkConfirmGo', 600);
  await prodGate(c);
  // gone, or no longer shown (a dialog that is hidden first and removed later — the Deploy run, 2026-10-10)
  await h.waitFor("(() => { const b = document.querySelector('#sftkConfirmGo[data-demo-go]'); return !b || !b.offsetParent; })()", 600000, 300);
}
// The Dependencies page above 150 flow versions does not start its scan by itself (it says
// what the scan costs and waits for you — the four extra fixture flows pushed the org over
// the line, 2026-10-10): the button is pressed on camera, and said once.
async function depScanGate(c, say = false) {
  const { h, rec } = c;
  await h.sleep(1500);
  const there = await h.eval(`(() => { const b = [...document.querySelectorAll('button')].find(b => /Scan dependencies/.test(b.textContent)); if (!b) return false; b.setAttribute('data-demo-depscan', '1'); return true; })()`);
  if (!there) return;
  if (say) await rec.say('Above a hundred and fifty flow versions the scan does not start by itself: the page says what it costs in API calls, and you start it.');
  await rec.click('[data-demo-depscan="1"]', 800);
}
// the shared confirmation (kept for old call sites: the acknowledgement only)
const typedConfirm = (c, word) => confirmShared(c, { word });
// ↩ Undo the newest change of the open tool, from the tool's own History (top bar)
async function undoInTool(c, caption) {
  const { h, rec } = c;
  // 2026-11-16: no History button of its own — History (top bar), then "this tool only"
  await h.waitFor("!!document.querySelector('#sftkFeedBtn')", 30000, 500);
  await rec.click('#sftkFeedBtn', 900);
  await h.waitFor("!!document.querySelector('[data-feed-tool]')", 30000, 300);
  await rec.click('[data-feed-tool]', 900);
  await h.waitFor("document.querySelectorAll('#sftkThModalList .sftk-th-card').length > 0", 30000, 300);
  await rec.say(caption, 5500);
  const undo = '#sftkThModalList [data-th-undo]:not([disabled])';
  if (!(await c.has(undo))) throw new Error('the tool offers no undo for its newest change');
  await rec.click(undo, 600);
  await typedConfirm(c, 'UNDO');
  await rec.fast(() => h.waitFor("!!document.querySelector('#sftkThModalList .sftk-th-said')", 300000, 800));
  const said = await c.text('#sftkThModalList .sftk-th-said', 200);
  if (!/^Undone/.test(said)) throw new Error(`the undo was not verified: ${said}`);
  await rec.say('Undone.', 3800);
  await rec.click('#sftkThClose', 500);
}
// The video's own deployments: the fixture's whole Accounts tree (ten objects
// under Account — user 2026-10-09: "a more complex tree and deploy a lot of
// records"), plus two small ones for the lists. Imported through the product's
// own import.
async function ensureDemo(c) {
  const { h } = c;
  const all = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  const pick = n => all.find(p => (p.profile || p).name === n);
  const base = JSON.parse(JSON.stringify(pick('SFTK CX — Accounts tree')));
  const prof = base.profile || base;
  prof.name = DEMO;
  // The direction is WRITTEN here, never left to the harness: the fixture file
  // names an org that no longer exists, and the harness then stands the logged-
  // in orgs in for it by LOGIN ORDER. On 2026-10-05 a changed login order made
  // the deployment run trailheads4 → trailheads5; it was stopped before it
  // wrote. The names are set, and checked again after the import.
  const list = [base, pick('SFTK CX — Campaigns'), pick('SFTK CX — Leads')].filter(Boolean).map(p => JSON.parse(JSON.stringify(p)));
  for (const p of list) { const q = p.profile || p; q.sourceOrg = SRC_URL; q.targetOrg = TGT_URL; }
  const file = join(resolve(process.env.REC_DIR || 'dist/video/rec'), 'demo-deployments.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(list));
  await h.importProfiles(file);
  const got = await h.eval(`(() => { const p = _profiles.find(p => p.name === ${J(DEMO)}); return p ? { id: p.id, src: p.sourceOrg || '', tgt: p.targetOrg || '' } : null; })()`);
  if (!got) throw new Error('the demo deployment could not be imported');
  if (!got.src.includes(SRC_ORG) || !got.tgt.includes(TGT_ORG)) throw new Error(`the demo deployment points ${got.src} → ${got.tgt}; it must be ${SRC_ORG} → ${TGT_ORG}`);
  return got.id;
}
// The volume deployment (user 2026-10-15: "thousands of them with fast forward … show how the numbers go
// up"): 2,000 of the source's 5,190 SFTK VOL accounts, accounts only (the Developer Edition target holds
// 5 MB), written in batches of 100 through the Collections API so the counter climbs on camera.
async function ensureVolumeDemo(c) {
  const { h } = c;
  const all = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  const base = JSON.parse(JSON.stringify(all.find(p => (p.profile || p).name === 'SFTK VOL — Accounts')));
  const prof = base.profile || base;
  prof.name = DEMO_VOL;
  // SOQL LIKE knows only % and _ (a [01] class matched nothing, 2026-10-16). Blocks 000–006: 700 accounts and
  // their ~1,150 contacts (the Developer Edition target holds 5 MB ≈ 2,500 records in all; user 2026-10-16:
  // "a lot of records. the tree shouldn't be so big… thousands of records for a few objects")
  prof.tree.where = VOL_WHERE;   // 2026-11-01: the same one block as the built deployment
  prof.tree.children = [{ childSObject: 'Contact', field: 'AccountId', matchField: 'Email' }];
  prof.apiMode = 'sync'; prof.batchSize = 25; prof.threads = 1;
  // bypass, as the fixture says: the target's standard Account duplicate rule BLOCKS these — their names fuzzy-match
  // each other (1,896 of 2,000 refused with DUPLICATES_DETECTED on 2026-10-16 with 'respect'); the run says it bypassed
  prof.duplicateRules = 'bypass';
  prof.sourceOrg = SRC_URL; prof.targetOrg = TGT_URL;
  const file = join(resolve(process.env.REC_DIR || 'dist/video/rec'), 'demo-volume.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify([base]));
  await h.importProfiles(file);
  const got = await h.eval(`(() => { const p = _profiles.find(p => p.name === ${J(DEMO_VOL)}); return p ? { id: p.id, src: p.sourceOrg || '', tgt: p.targetOrg || '' } : null; })()`);
  if (!got) throw new Error('the volume deployment could not be imported');
  if (!got.src.includes(SRC_ORG) || !got.tgt.includes(TGT_ORG)) throw new Error(`the volume deployment points ${got.src} → ${got.tgt}; it must be ${SRC_ORG} → ${TGT_ORG}`);
  return got.id;
}
// Before anything is written by a deployment: the page itself must say source → target as intended.
async function assertDirection({ h }) {
  const d = await h.eval(`(() => { const p = (typeof _reconcileProfile !== 'undefined' && _reconcileProfile) || null; return p ? { src: p.sourceOrg || '', tgt: p.targetOrg || '' } : null; })()`);
  if (!d || !d.src.includes(SRC_ORG) || !d.tgt.includes(TGT_ORG)) throw new Error(`the Deploy page is open ${d ? `${d.src} → ${d.tgt}` : 'on nothing'}; this chapter only ever writes ${SRC_ORG} → ${TGT_ORG}`);
}
// The one deployment, as the builder chapter makes it; when a later chapter is recorded on its own it is
// made off camera the same way (no second example).
async function ensureBuilt(c) {
  const { h } = c;
  const have = await h.eval(`(() => { const p = _profiles.find(p => p.name === ${J(BUILT)}); return p ? p.id : null; })()`);
  if (have) return have;
  const all = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  const base = JSON.parse(JSON.stringify(all.find(p => (p.profile || p).name === 'SFTK VOL — Accounts')));
  const prof = base.profile || base;
  prof.name = BUILT;
  prof.tree.where = VOL_WHERE;
  prof.tree.children = [{ childSObject: 'Contact', field: 'AccountId', matchField: 'Email' }, { childSObject: 'Opportunity', field: 'AccountId', matchField: 'Name' }];
  prof.tree.fieldMappings = { ...(prof.tree.fieldMappings || {}), Preferred_Contact_Method__c: 'Preferred_Contact_Channel__c' };
  prof.apiMode = 'sync'; prof.batchSize = 25; prof.threads = 1; prof.duplicateRules = 'bypass';
  prof.sourceOrg = SRC_URL; prof.targetOrg = TGT_URL;
  const file = join(resolve(process.env.REC_DIR || 'dist/video/rec'), 'demo-built.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify([base]));
  await h.importProfiles(file);
  const got = await h.eval(`(() => { const p = _profiles.find(p => p.name === ${J(BUILT)}); return p ? { id: p.id, src: p.sourceOrg || '', tgt: p.targetOrg || '' } : null; })()`);
  if (!got) throw new Error('the deployment could not be made');
  if (!got.src.includes(SRC_ORG) || !got.tgt.includes(TGT_ORG)) throw new Error(`the deployment points ${got.src} → ${got.tgt}; it must be ${SRC_ORG} → ${TGT_ORG}`);
  return got.id;
}
// The run's own settings on the built deployment: Collections in batches of 100 so the counter climbs on
// camera, and the target's standard Account duplicate rule bypassed (it blocks these look-alike names).
async function settleBuilt(c, id) {
  await c.h.eval(`(async () => { const p = _profiles.find(p => p.id === ${J(id)}); if (!p) return false; p.apiMode = 'sync'; p.batchSize = 25; p.threads = 1; p.duplicateRules = 'bypass';
    const kid = (p.tree.children || []).find(x => x.childSObject === 'Contact'); if (kid) kid.matchField = 'Email'; await storageSaveProfiles(); return true; })()`);
}
async function openBuiltScanned(c) {
  const { h } = c;
  if (!(await c.has('.ds-nav-btn'))) await c.studio('');
  const id = await ensureBuilt(c);
  await h.eval(`window.runProfile(${J(id)})`); await h.sleep(1500);
  await h.eval(`(document.querySelector('#dsDepScan') || document.querySelector('#dsDepRefresh')).click()`);
  await waitScanned(c); await h.sleep(2000);
  return id;
}
async function openDemoScanned(c) {
  const { h } = c;
  if (!(await c.has('.ds-nav-btn'))) await c.studio('');
  const id = await ensureDemo(c);
  await h.eval(`window.runProfile(${J(id)})`); await h.sleep(1500);
  await h.eval(`(document.querySelector('#dsDepScan') || document.querySelector('#dsDepRefresh')).click()`);
  await waitScanned(c); await h.sleep(2000);
  return id;
}

export const SECTIONS = [
  // ───────────────────────────── the Toolkit ─────────────────────────────
  { id: 'home', title: 'Admin Toolkit', run: async c => {
    const { h, rec } = c;
    // the popup on a fresh profile: the licence gate is up, nothing behind it is loaded yet
    await h.navigate(`chrome-extension://${h.extId}/popup.html`);
    await h.sleep(1500);
    await rec.resume();
    await rec.say('Admin Toolkit for Salesforce. It runs in your browser, on the Salesforce session you already have open, and talks to your org and to nothing else.');
    if (await c.has('#sftkTermsCb')) {
      await rec.say('On the first start, before anything else, it asks you to accept its terms. The extension is open source under the Apache License 2.0, and the terms say plainly that the tool can change and delete data in your orgs, and that the consequences are yours.');
      await rec.reveal('#sftkTermsTitle');
      await rec.say('The full agreement and the privacy notes are one click away, and you can read them again any time from the Licence button in the top bar. We will not go through them here.');
      await rec.point('#sftkTermsCb', 600);
      await h.eval(`(() => { const cb = document.querySelector('#sftkTermsCb'); if (cb && !cb.checked) cb.click(); return true; })()`);
      await h.sleep(500);
      await rec.click('#sftkTermsYes', 1200);
    }
    await h.eval(`(() => { if (!window.__sftkTourKiller) window.__sftkTourKiller = setInterval(() => { const b = [...document.querySelectorAll('button, a')].find(b => /skip tour/i.test(b.textContent || '')); if (b) b.click(); }, 400); return true; })()`);
    await rec.fast(() => h.waitFor("!document.querySelector('#sftkTermsCb') && document.querySelectorAll('.home-card').length > 0 && !document.querySelector('.home-loading')", 60000, 500));
    await h.sleep(800);
    await rec.say('Accepted once, remembered. It has two parts: the Toolkit works on one org — flows, pages, fields, permissions — and Data Studio moves records between orgs.');
    await rec.point('.home-card[data-fid="flows"]', 900);
    await rec.point('.home-card[data-fid="fields"]', 900);
    // several orgs open: the Toolkit works on one at a time, says which, and switches
    const pickOrg = async part => {
      await rec.click('#homeOrgSelector', 900);
      await rec.fast(() => h.waitFor("document.querySelectorAll('#homeOrgDropdown .home-org-dd-item').length > 1", 20000, 400));
      await rec.pause(1200);
      const ok = await h.eval(`(() => { document.querySelectorAll('[data-demo-org]').forEach(x => x.removeAttribute('data-demo-org')); const it = [...document.querySelectorAll('#homeOrgDropdown .home-org-dd-item')].find(x => x.innerText.includes(${J(part)})); if (!it) return false; it.setAttribute('data-demo-org', '1'); return true; })()`);
      if (!ok) throw new Error(`${part} is not in the org list`);
      await rec.click('#homeOrgDropdown .home-org-dd-item[data-demo-org="1"]', 600);
      await h.waitFor(`(document.querySelector('#homeOrgSelector')?.innerText || '').includes(${J(part)})`, 30000, 400);
      await rec.pause(1000);
    };
    await rec.say('With several orgs open, the Toolkit works on one at a time. The card at the top says which one, and switches.');
    await pickOrg(TGT_ORG);
    await rec.say('Every tool now reads and writes that org, until you switch again. The same switch sits in the top bar of every tool.');
    await pickOrg(SRC_ORG);
    if (!(await c.text('#homeOrgSelector', 200)).includes(SRC_ORG)) throw new Error('could not switch back to the source org');
    // the rest of the top bar, one control at a time
    await rec.click('#dsWhatsNewTop', 1200);
    await rec.say('What’s New: the release notes, per version, inside the app.');
    await rec.reveal('#whatsNewContainer');
    if (await c.has('#homeBtn')) await rec.click('#homeBtn', 900);
    // the tour is dark: it starts there, each press is shown and then named (the button cycles
    // dark → OLED → light → dark), and it lands on dark again for the rest of the tour. The old
    // order said "back to light" over a black screen (user 2026-11-02: "its very messy").
    await h.eval("chrome.storage.local.set({ sftk_dark: true, ds_dark_mode: true, sftk_oled: false })"); await h.sleep(700);
    await rec.point('#sftkDarkToggle', 900);
    await rec.say('One button cycles the theme. The tour runs in dark.');
    await rec.click('#sftkDarkToggle', 1200);
    await rec.say('A press: OLED black, pure black surfaces for OLED screens. One setting for both parts of the extension.');
    await rec.click('#sftkDarkToggle', 1200);
    await rec.say('Another press: light.');
    await rec.click('#sftkDarkToggle', 1200);
    await rec.say('And a third brings dark back, for the rest of the tour.');
    await h.eval("chrome.storage.local.set({ sftk_dark: true, ds_dark_mode: true, sftk_oled: false })"); await h.sleep(700);
    await rec.click('#sftkTermsBtn', 1000);
    await rec.say('The Licence button brings the agreement and the privacy notes back, any time.');
    await rec.reveal('#sftkTermsViewTitle');
    if (await c.has('#sftkTermsViewClose')) await rec.click('#sftkTermsViewClose', 600);
    await rec.point('#dataStudioBtn', 900);
    await rec.say('Data Studio opens in a tab of its own; its chapters come later, with its quick navigation and shortcuts.');
    await rec.say('Every tool reads first and shows what it found. A change is made only after one confirmation that says exactly what will happen, and every change is checked by reading the org again. That rule holds for every tool you will see.');
  } },

  { id: 'flows', title: 'Flows', run: async c => {
    const { h, rec } = c;
    await c.popup('flows');
    await rec.say('Flows. Every flow in the org, with all of its versions.');
    await rec.fast(() => h.waitFor("document.querySelectorAll('.flow-group').length > 0 && getComputedStyle(document.querySelector('#flowList')).display !== 'none'", 240000, 1000));
    await rec.pause(2500);
    await rec.type('#searchInput', 'SFTK');
    await rec.say('Search by name, then open a flow to see each version and which one is active.', 1500);
    await rec.click('.flow-group .flow-group-header', 1800);
    await rec.pause(2000);
    await rec.point('#modeToggle', 1200);
    await rec.say('Old versions can be backed up to a zip file, deleted in bulk, and restored from that backup later.', 5000);
    if (await c.has('.flow-whole-btn')) {
      await rec.point('.flow-whole-btn', 900);
      await rec.say('Or a whole flow at once. Before anything is deleted, a restore point is kept in History: Undo brings the flow back, the version that was active, active again.', 8000);
    }
    if (await c.has('.flow-int-chip')) {
      await rec.point('.flow-int-chip', 900);
      await rec.say('A flow with paused or failed runs says so. Failed ones are only saved error reports, and can be cleared here; a delete removes them first, since Salesforce refuses a version that still has one.', 9000);
    }
    await rec.point('#flowViews', 1200);
    await rec.say('Everything about flows lives on this one page: the versions, what calls what, the switches, and the API versions.', 6000);
  } },

  { id: 'dependencies', title: 'Dependencies', run: async c => {
    const { h, rec } = c;
    await c.popup('flows');
    // The Dependencies section left the Flows page on 2026-11-22: what it showed is on the list itself — a flow and
    // its subflows in one card, the kind tabs, the "What uses…" search with the report and the rescan beside it.
    // Rewritten for the list on 2026-12-11; not recorded since — check the selectors on the first take.
    await rec.fast(() => h.waitFor("document.querySelectorAll('.flow-group').length > 0 && getComputedStyle(document.querySelector('#flowList')).display !== 'none'", 240000, 1000));
    await rec.say('Dependencies. Which flow calls which, on the same list: a flow and its subflows sit together in one card.');
    await depScanGate(c, true);
    await rec.fast(() => h.waitFor("metadataScanState === 'done'", 300000, 1000));
    await rec.pause(3000);
    if (await c.has('#flowTypeFilter .flow-type-btn[data-ftype="RecordTriggeredFlow"]:not(.flow-type-none)')) { await rec.click('#flowTypeFilter .flow-type-btn[data-ftype="RecordTriggeredFlow"]', 1500); await rec.say('Pick a kind in the tabs, for example only record-triggered flows.', 3000); await rec.click('#flowTypeFilter .flow-type-btn[data-ftype="all"]', 1000); }
    if (await c.has('#flowUsesInput')) {
      // User 2026-10-10 on the first cut: "i dont really see the example on the screen of what
      // uses this … didn't show how a full scan goes". So: the search ON camera, its partial
      // answer, the Rescan click, the wait, and the same search over everything.
      const results = () => h.eval(`(() => ({ partial: !DependencyMap.searchCoverage().full, hits: document.querySelectorAll('#flowList .flow-uses-count').length }))()`);
      const showAnswer = async () => {
        await rec.fast(() => h.waitFor("!!(document.querySelector('#flowUsesNote')?.innerText || '').trim()", 60000, 500).catch(() => {}));
        await h.sleep(600);
        await rec.scrollTo('#flowUsesNote', 'center');
        return results();
      };
      await rec.scrollTo('#flowUsesInput', 'center');
      await rec.type('#flowUsesInput', OLD_FIELD, 22);
      await rec.click('#flowUsesGo', 600);
      let st = await showAnswer();
      await rec.say(st.partial
        ? `“What uses this?” — a field name, and the list keeps only the flows that mention it. ${st.hits ? `${st.hits} so far, and` : 'None yet, and'} the line under the search says how much was actually read: not every flow version, so this is not a final answer.`
        : `“What uses this?” — a field name, and the list keeps only the flows that mention it. ${st.hits} flow${st.hits === 1 ? '' : 's'}, each with how many times — the line under the search always says how much was read.`);
      await rec.reveal('#flowUsesNote');
      // the full scan, on camera: every flow version's text read again
      await rec.scrollTo('#flowRescanBtn', 'center');
      await rec.click('#flowRescanBtn', 800);
      await rec.say('Rescan reads the text of every flow version again.');
      await rec.fast(async () => {
        await h.sleep(3000);
        await h.waitFor("(() => { const b = document.querySelector('#flowRescanBtn'); return !!b && !b.disabled && !/rescanning/.test(b.textContent); })()", 600000, 1000);
        await h.sleep(1500);
      });
      // the page runs the same search again by itself once the rescan ends
      st = await showAnswer();
      await rec.say(st.partial
        ? `Read. ${st.hits} flow${st.hits === 1 ? '' : 's'} mention this field among the versions read; the line names what was not searched.`
        : `Read. Every flow version was searched: ${st.hits} flow${st.hits === 1 ? '' : 's'} mention this field, each with how many times.`);
      await rec.reveal('#flowUsesNote');
      await rec.click('#flowUsesClear', 600);
    }
    await rec.scrollTo('#flowViews', 'start');
    await rec.point('#flowViews [data-view="switches"]', 900);
    await rec.point('#flowViews [data-view="apiver"]', 900);
    await rec.say('Two more views of the same page: Switches and API versions. Both are next.', 3500);
  } },

  { id: 'flow-switches', title: 'Flow switches', writes: true, run: async c => {
    const { h, rec } = c;
    const PICKS = ['SFTK_FS_Test_Acc1', 'SFTK_FS_Test_Acc2', 'SFTK_FS_Test_Con1'];
    const rowsReady = "document.querySelectorAll('.dep-fb-cb').length > 0 || /could not|no flows|nothing/i.test(document.querySelector('#depFbBody, #depToolPanel')?.innerText || '')";
    const states = () => h.eval(`${J(PICKS)}.map(v => { const x = document.querySelector('.dep-fb-cb[value="' + v + '"]'); return x ? x.dataset.on : 'missing'; })`);
    await c.popup('flows');
    await rec.say('Flow switches. Before a data load you often want some automation out of the way, and back on afterwards.', 1200);
    await rec.click('#flowViews [data-view="switches"]', 800);
    await rec.fast(async () => { await h.waitFor(rowsReady, 300000, 1500); await h.sleep(1200); });
    const before = await states();
    if (before.some(s => s !== 'on')) throw new Error(`the three fixture flows must be ON before this chapter (they are: ${before.join(', ')})`);
    await rec.scrollTo(`.dep-fb-cb[value="${PICKS[0]}"]`, 'center');
    await rec.say('Every record-triggered flow of the org, grouped by object, and whether it is on. Tick the ones to switch.', 1200);
    for (const v of PICKS) { await rec.point(`.dep-fb-cb[value="${v}"]`, 550); await tick(c, `.dep-fb-cb[value="${v}"]`); }
    await rec.point('#depFbCount', 1000);
    await rec.click('#depFbOff', 600);
    await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 120000, 500);
    await rec.say('The confirmation names every flow and says what switching it off means. Then it asks you to acknowledge and confirm.', 5000);
    await typedConfirm(c, 'OFF');
    await rec.fast(() => h.waitFor("/switched (OFF|ON)|❌|stale/.test(document.querySelector('#depFbOut')?.innerText || '')", 600000, 1000));
    await rec.scrollTo('#depFbOut', 'center');
    await rec.say('Each flow is switched off and then read back from the org. The active versions are remembered, so switching on restores exactly those.', 6500);
    await undoInTool(c, 'The change is now in History, under this tool. Undo writes the earlier state back: here, the three flows on again.');
    // read the list again: the three flows must be ON
    // 1.1: the table follows an undo from History by itself; Reload is offered only when a switch was not confirmed
    await rec.fast(async () => { for (let i = 0; i < 90; i++) { if ((await states()).every(x => x === 'on')) break; if (i === 30) await h.eval(`document.querySelector('#depFbReload')?.click()`); await h.sleep(1000); } await h.sleep(1200); });
    const after = await states();
    if (after.some(s => s !== 'on')) throw new Error(`after the undo the fixture flows are: ${after.join(', ')}`);
    await rec.scrollTo(`.dep-fb-cb[value="${PICKS[0]}"]`, 'center');
    await rec.say('All three are on again.', 3500);
  } },

  { id: 'api-versions', title: 'API versions', writes: true, run: async c => {
    const { h, rec } = c;
    const row = '.dep-av-pick[value="SFTK_AV_Test_A"]';
    await c.popup('flows');
    await rec.say('API versions. A flow keeps the API version it was saved with, so an upgraded org can still be running old flow behaviour.', 1200);
    await rec.click('#flowViews [data-view="apiver"]', 800);
    await rec.fast(async () => { await h.waitFor("document.querySelectorAll('.dep-av-pick').length > 0 || /could not|no flows|nothing/i.test(document.querySelector('#depAvOut')?.innerText || '')", 300000, 1500); await h.sleep(1500); });
    const label = await h.eval(`(document.querySelector(${J(row)})?.closest('label')?.innerText || '')`);
    if (!/behind/.test(label)) throw new Error(`the fixture flow SFTK_AV_Test_A must be behind the org's release before this chapter (it reads: ${label.slice(0, 80)})`);
    await rec.scrollTo(row, 'center');
    await rec.say('Each flow with the version it is pinned to, and how far that is behind the release this org runs.', 5000);
    await rec.point(row, 700); await tick(c, row);
    const target = await h.eval(`(() => { const s = document.querySelector('#depAvTarget'); if (!s || !s.options.length) return ''; s.value = s.options[0].value; s.dispatchEvent(new Event('change', { bubbles: true })); return s.options[0].textContent.trim(); })()`);
    await rec.point('#depAvTarget', 1100);
    await rec.say(`Pick the flows and the version to move them to. Here: one flow, to ${target ? `API ${target}` : 'the org’s release'}.`, 4500);
    await rec.click('#depAvApply', 600);
    await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 120000, 500);
    await rec.say('Changing the version deploys a new version of the flow. Where the flow is active, the tool activates the new one.', 6500);
    await typedConfirm(c, 'CHANGE');
    await rec.fast(() => h.waitFor("/refused the package|changed across/.test(document.querySelector('#depAvLog')?.innerText || '')", 600000, 1500));
    await rec.scrollTo('#depAvLog', 'center');
    await rec.say('Done: the new version is the active one.', 4500);
    await undoInTool(c, 'This too is in History, under this tool. Undo makes the previous version the active one again.');
  } },

  { id: 'debugger', title: 'Debugger', writes: true,
    cleanup: async ({ h }) => { clearTraceFlags('npc', (...a) => h.log(...a)); },
    run: async c => {
      const { h, rec } = c;
      const me = cliJson('npc', ['org', 'display', 'user']).result;
      await c.popup('debugger');
      await h.waitFor("!!document.querySelector('#adbgUserInput')", 60000, 500);
      await rec.say('The Debugger: a trace on one user, that user’s Apex logs as they arrive, and an analysis of each log — what ran, how often, and what it cost.');
      await h.eval(`(() => { const i = document.querySelector('#adbgUserInput'); i.focus(); i.dispatchEvent(new Event('focus')); return true; })()`);
      await rec.fast(() => h.waitFor("document.querySelectorAll('#adbgUserDrop .adbg-uopt').length > 0", 60000, 500));
      const mine = `#adbgUserDrop .adbg-uopt[data-id="${me.id}"]`;
      await h.waitFor(`!!document.querySelector(${J(mine)})`, 60000, 500);
      await rec.click(mine, 600);
      await rec.remask();   // the picked name leaves the field's focus: the mask covers it
      await h.sleep(400);
      await rec.say('Pick the user and a debug level, then Start. The trace runs for an hour, or until you stop it.');
      await rec.point('#adbgProfile', 900);
      await rec.click('#adbgStartBtn', 800);
      await rec.fast(() => h.waitFor("document.querySelector('#adbgStopBtn').style.display !== 'none' || /Error/.test(document.querySelector('#adbgStatusCell')?.innerText || '')", 90000, 500));
      if (await h.eval("document.querySelector('#adbgStopBtn').style.display === 'none'")) throw new Error(`the trace did not start: ${await c.text('#adbgStatusCell', 200)}`);
      await rec.say('Tracing. Now something happens in the org: a record is saved, and a trigger on it updates the record again — which fires the trigger again.');
      await rec.fast(async () => {
        const acc = cliJson('npc', ['data', 'query', '-q', `"SELECT Id FROM Account WHERE Name = 'SFTK PK Account 1' LIMIT 1"`]).result.records[0];
        cliJson('npc', ['data', 'update', 'record', '-s', 'Account', '-i', acc.Id, '-v', '"SFTK_Dbg_Count__c=0"']);
        await h.sleep(4000);
      });
      await rec.click('#adbgRefreshBtn', 800);
      await rec.fast(() => h.waitFor("document.querySelectorAll('#adbgLogList .adbg-badge-new').length > 0", 60000, 1000));
      await h.sleep(800);
      if (await c.has('#adbgLogList .adbg-badge-loop')) await rec.point('#adbgLogList .adbg-badge-loop', 1200);
      await rec.say('The new log carries a LOOP badge before it is even opened: the same automation ran more than once inside one transaction.');
      // the biggest NEW log (one save can leave a flow's small log beside the Apex one)
      const picked = await h.eval(`(() => {
        const rows = [...document.querySelectorAll('#adbgLogList .adbg-log-row')].map(r => { const t = r.innerText.replace(/\\s+/g, ' '); const m = /([0-9.]+) ?(KB|MB|B)\\b/.exec(t) || [0, '0', 'B']; return { r, isNew: !!r.querySelector('.adbg-badge-new'), kb: parseFloat(m[1]) * (m[2] === 'MB' ? 1024 : m[2] === 'KB' ? 1 : 1 / 1024) }; });
        const fresh = rows.filter(x => x.isNew); const best = (fresh.length ? fresh : rows).sort((a, b) => b.kb - a.kb)[0];
        if (!best) return false; best.r.setAttribute('data-demo-pick', '1'); return true; })()`);
      if (!picked) throw new Error('no log row to open');
      await rec.click('[data-demo-pick="1"] .adbg-row-op', 800);
      // a big log can take a while to arrive, and the list may redraw under the click (v6 take
      // 2026-10-10 timed out at 60 s): wait longer, and click the row once more if nothing opened
      const opened = () => h.eval("!!document.querySelector('#adbgLogView') && !document.querySelector('#adbgDetail .adbg-detail-loading')");
      await rec.fast(async () => {
        await h.waitFor("!!document.querySelector('#adbgLogView') && !document.querySelector('#adbgDetail .adbg-detail-loading')", 120000, 500).catch(() => {});
        if (!(await opened())) {
          await h.eval(`(() => { const r = document.querySelector('[data-demo-pick="1"] .adbg-row-op') || document.querySelector('#adbgLogList .adbg-log-row .adbg-row-op'); if (r) r.click(); return !!r; })()`);
          await h.waitFor("!!document.querySelector('#adbgLogView') && !document.querySelector('#adbgDetail .adbg-detail-loading')", 120000, 500);
        }
      });
      await h.sleep(800);
      if (await c.has('.adbg-loop-banner')) await rec.scrollTo('.adbg-loop-banner', 'center');
      await rec.say('Opened: the recursion is named at the top. The trigger fired five times on one save, and the analysis shows the chain.');
      if (await c.has('.adbg-analysis-sum')) {
        await rec.click('.adbg-analysis-sum', 900);
        await rec.say('The analysis: every query and DML statement, the governor limits and how close they came, the slowest units, and each piece of automation with how many times it ran.');
        await rec.reveal('.adbg-analysis-body');
        await rec.click('.adbg-analysis-sum', 600);   // folded again: the log gets the screen
      }
      await rec.scrollTo('#adbgLogFilter', 'center');
      await rec.type('#adbgLogFilter', 'counting up', 70);
      await rec.say('A search keeps only the matching lines: here the trigger’s own debug line, once per pass.');
      await h.eval(`(() => { const i = document.querySelector('#adbgLogFilter'); if (i) { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
      // the view redraws after a pause: the count waits for the whole log to be back (a take counted the 7 search hits as "all")
      await h.waitFor("document.querySelectorAll('#adbgLogView .adbg-log-line').length > 50", 15000, 200).catch(() => {});
      await h.sleep(600);
      // one rendered line = one .adbg-log-line (innerText split in two per line and doubled every count — v7 take)
      const shownLines = () => h.eval(`[...document.querySelectorAll('#adbgLogView .adbg-log-line')].filter(e => getComputedStyle(e).display !== 'none').length`);
      const all = await shownLines();
      await rec.click('.adbg-log-cat[data-cat="soqldml"]', 900);
      await rec.say(`One-click filters. Only the queries and the DML: ${await shownLines()} lines of ${all}.`);
      await rec.click('.adbg-log-cat[data-cat="nonoise"]', 900);
      const quiet = await shownLines();
      await rec.say(`Hide noise drops the lines nobody reads — heap, statement and limit chatter. ${all} lines become ${quiet}; what is left is what happened.`);
      await rec.reveal('#adbgLogView');
      await rec.click('.adbg-log-cat[data-cat=""]', 600);
      if (await c.has('.adbg-det-actions')) {
        await rec.scrollTo('.adbg-det-actions', 'center');
        await rec.click('#adbgCopyReportBtn', 900);
        const copied = /Copied/.test(await h.eval(`document.querySelector('#adbgCopyReportBtn')?.textContent || ''`));
        await rec.say(copied
          ? 'Copy Report puts the analysis on the clipboard as text — the button says Copied — ready to paste into a ticket or a chat.'
          : 'Copy Report puts the analysis on the clipboard as text, ready to paste into a ticket or a chat.');
        await rec.point('#adbgDlReportBtn', 700); await rec.point('#adbgDlBtn', 700);
        await rec.say('Report dot m d downloads the same analysis as a Markdown file; Raw dot log downloads the log exactly as Salesforce returned it.');
      }
      // an error: anonymous Apex that throws, as the traced user — the log shows the exception
      await rec.say('Now an error. A piece of Apex that divides by zero runs in the org.');
      await rec.fast(async () => {
        const apexFile = `${process.env.TEMP || '.'}/sftk-video-${Date.now()}.apex`;
        writeFileSync(apexFile, "System.debug('SFTK video: about to divide by zero'); Integer zero = 0; Integer boom = 10 / zero; System.debug(boom);");
        try { cliJson('npc', ['apex', 'run', '-f', apexFile]); } catch (_) { /* the run fails on purpose; the log is what matters */ }
        await h.sleep(4000);
      });
      const rowsBefore = await h.eval("document.querySelectorAll('#adbgLogList .adbg-log-row').length");
      await rec.click('#adbgRefreshBtn', 800);
      await rec.fast(() => h.waitFor(`document.querySelectorAll('#adbgLogList .adbg-log-row').length > ${rowsBefore}`, 60000, 1000).catch(() => {}));
      await h.sleep(800);
      // the row with Salesforce's own verdict ("Divide by 0") — waited for (it arrives after the refresh), found by id
      const errId = await rec.fast(async () => {
        for (let i = 0; i < 12; i++) {
          const id = await h.eval(`(() => { const r = [...document.querySelectorAll('#adbgLogList .adbg-log-row')].find(r => r.querySelector('.adbg-row-fail') || /Divide by 0|Exception|FATAL/i.test(r.innerText)); return r ? r.dataset.id : ''; })()`);
          if (id) return id;
          await h.eval(`document.querySelector('#adbgRefreshBtn')?.click()`); await h.sleep(5000);
        }
        return '';
      });
      if (errId) {
        const rowSel = `#adbgLogList .adbg-log-row[data-id="${errId}"]`;
        await rec.point(rowSel, 600);
        // opened, and checked: the view must show the divide-by-zero log, not the one before
        await rec.fast(async () => {
          for (let i = 0; i < 3; i++) {
            await h.eval(`(() => { const r = document.querySelector(${J(rowSel)}); const op = r && (r.querySelector('.adbg-row-op') || r); if (op) op.click(); return !!op; })()`);
            const ok = await h.waitFor("!!document.querySelector('#adbgLogView') && !document.querySelector('#adbgDetail .adbg-detail-loading') && /Divide by 0|MathException|FATAL_ERROR/.test(document.querySelector('#adbgDetail')?.innerText || '')", 40000, 500).then(() => true).catch(() => false);
            if (ok) break;
          }
        });
        await h.sleep(800);
        await rec.say('The new log. The header counts the exception, and the Errors filter keeps only the lines that matter: the exception, and where it was thrown.');
        await rec.scrollTo('#adbgLogFilter', 'center');
        await rec.click('.adbg-log-cat[data-cat="errors"]', 900);
        await rec.reveal('#adbgLogView');
        await rec.say(`${await shownLines()} lines: the exception itself. Nothing else to read through.`);
        await rec.click('.adbg-log-cat[data-cat=""]', 600);
      }
      // the search across every log in the list
      await rec.scrollTo('#adbgXSearch', 'center');
      await rec.type('#adbgXSearch', 'counting up', 70);
      await rec.click('#adbgXSearchBtn', 800);
      await rec.say('Search across all logs reads every log in the list and marks the ones that contain the words, with how many lines match.');
      await rec.fast(() => h.waitFor("!/Searching/.test(document.querySelector('#adbgLogCount')?.innerText || '')", 300000, 1000).catch(() => {}));
      await h.sleep(800);
      if (await c.has('.adbg-badge-xhit')) await rec.point('.adbg-badge-xhit', 1000);
      await rec.say(`${await h.eval("document.querySelectorAll('#adbgLogList .adbg-row-xhit').length")} logs mention the trigger’s debug line — the loop logs, and none of the others.`);
      await rec.click('#adbgXSearchClear', 600);
      // the log in a tab of its own: one picture of that tab goes into the recording
      await rec.click('#adbgNewTabBtn', 2500);
      const viewer = (await h.cdp('Target.getTargets', {}, null)).targetInfos.find(t => t.type === 'page' && /apex-log-viewer\.html/.test(t.url));
      if (viewer) {
        const { sessionId } = await h.cdp('Target.attachToTarget', { targetId: viewer.targetId, flatten: true }, null);
        await rec.fast(async () => { for (let i = 0; i < 30; i++) { const r = await h.cdp('Runtime.evaluate', { expression: 'document.body ? document.body.innerText.length : 0', returnByValue: true }, sessionId); if (r.result.value > 200) break; await h.sleep(500); } });
        const title = (await h.cdp('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, sessionId)).result.value;
        rec.state.pages.push({ t: (rec.state.frames.at(-1) || { t: 0 }).t + 1, url: viewer.url, title });
        await rec.frameFrom(sessionId, 300);
        await rec.say('The same log in a tab of its own, with every control, for a long read.');
        await h.cdp('Target.closeTarget', { targetId: viewer.targetId }, null);
        await rec.resume(); await h.sleep(800);
      }
      // two logs side by side
      if ((await h.eval("document.querySelectorAll('#adbgLogList .adbg-cb').length")) >= 2) {
        for (const i of [0, 1]) { await rec.point(`#adbgLogList .adbg-log-row:nth-of-type(${i + 1}) .adbg-row-ck`, 500); await h.eval(`(() => { const cb = document.querySelectorAll('#adbgLogList .adbg-cb')[${i}]; if (cb && !cb.checked) cb.click(); return true; })()`); await h.sleep(400); }
        if (await h.eval("document.querySelector('#adbgCompareBtn')?.style.display !== 'none'")) {
          await rec.click('#adbgCompareBtn', 800);
          await rec.fast(() => h.waitFor("!document.querySelector('#adbgDetail .adbg-detail-loading')", 60000, 500));
          await rec.say('Tick two logs and Compare sets them side by side: duration, queries, rows, DML, exceptions, the peak limit — and which run did better.');
          await rec.reveal('#adbgDetail');
        }
        await h.eval(`(() => { document.querySelectorAll('#adbgLogList .adbg-cb').forEach(cb => { if (cb.checked) cb.click(); }); return true; })()`); await h.sleep(400);
      }
      // purge: the confirmation is shown, and cancelled
      await rec.click('#adbgPurgeOldBtn', 1500);
      if (await c.has('#sftkConfirmGo')) {
        await rec.say('Purge removes the logs older than a day — after this confirmation. Cancelled here.');
        await rec.reveal('.sftk-cf-host');
        await rec.click('#sftkConfirmCancel', 800);
      } else await rec.say('Purge removes the logs older than a day. This org has none that old.');
      await rec.click('#adbgStopBtn', 800);
      await rec.fast(() => h.waitFor("document.querySelector('#adbgStartBtn').style.display !== 'none'", 60000, 500));
      await rec.say('Stop ends the trace, and the tool reads the org back to be sure it is really gone.');
    } },
  { id: 'pages', title: 'Lightning Pages', writes: true, run: async c => {
    const { h, rec } = c;
    const PAGE = /SFTK LP Test Account Page/i;
    const acc = cliJson('npc', ['data', 'query', '-q', `"SELECT Id FROM Account WHERE Name = 'SFTK PK Account 1' LIMIT 1"`]).result.records[0];
    // the app the assignment is made for, and the record page is opened in (a Developer Edition
    // has no "Learning Home"; the Sales app is in every org — 2026-11-01)
    const APP = 'Sales', PROFILE = 'System Administrator';
    const app = cliJson('npc', ['data', 'query', '-q', `"SELECT DurableId FROM AppDefinition WHERE DeveloperName = 'LightningSales'"`]).result.records[0];
    // one picture of an Account record page in Salesforce, in a tab of its own
    const recordFrame = async (caption) => {
      // A brand-new browser session each time (a new browser context, logged in through a fresh
      // frontdoor URL from the CLI): Lightning keeps page assignments in its session caches, and a
      // tab in the old session drew the old page even after the change (dry runs 2026-10-10).
      // The frontdoor URL carries a session id: it is never logged.
      const path = `/lightning/app/${app.DurableId}/r/Account/${acc.Id}/view`;
      const fd = cliJson('npc', ['org', 'open', '--url-only']).result.url;
      const { browserContextId } = await h.cdp('Target.createBrowserContext', {}, null);
      const { targetId } = await h.cdp('Target.createTarget', { url: `${fd}${fd.includes('?') ? '&' : '?'}retURL=${encodeURIComponent(path)}`, browserContextId }, null);
      const { sessionId } = await h.cdp('Target.attachToTarget', { targetId, flatten: true }, null);
      await rec.fast(async () => {
        await h.cdp('Page.enable', {}, sessionId).catch(() => {});
        for (let i = 0; i < 90; i++) {
          const r = await h.cdp('Runtime.evaluate', { expression: "(location.pathname.includes('/r/Account/') && document.body) ? document.body.innerText.length : 0", returnByValue: true }, sessionId).catch(() => ({ result: { value: 0 } }));
          if (r.result.value > 1500) break; await h.sleep(1000);
        }
        await h.sleep(5000);   // the record page draws its components after the shell
        // a promo popover, if one is up ("Slack in Salesforce", "Try the new Salesforce Setup" — seen 2026-11-01 on the Developer Edition), is dismissed first; twice, since one can follow another
        await h.cdp('Runtime.evaluate', { expression: `(() => { const pop = [...document.querySelectorAll('section, div')].find(e => e.children.length < 12 && /Slack in Salesforce|Try the new Salesforce|Salesforce Go|Let's Go/.test(e.innerText || '') && e.querySelector('button')); const b = (pop && (pop.querySelector('.slds-popover__close, button[title*="lose" i], button[aria-label*="lose" i], button[aria-label*="ismiss" i]') || [...pop.querySelectorAll('button')].find(x => /^(dismiss|close|not now|no thanks)$/i.test((x.innerText || '').trim())) || pop.querySelector('button'))) || document.querySelector('.slds-popover__close'); if (b) b.click(); return !!b; })()`, returnByValue: true }, sessionId).catch(() => {});
        await h.sleep(900);
        await h.cdp('Runtime.evaluate', { expression: `(() => { const pop = [...document.querySelectorAll('section, div')].find(e => e.children.length < 12 && /Slack in Salesforce|Try the new Salesforce|Salesforce Go|Let's Go/.test(e.innerText || '') && e.querySelector('button')); const b = pop && ([...pop.querySelectorAll('button')].find(x => /^(dismiss|close|not now|no thanks)$/i.test((x.innerText || '').trim())) || pop.querySelector('.slds-popover__close')); if (b) b.click(); return !!b; })()`, returnByValue: true }, sessionId).catch(() => {});
        await h.sleep(600);
      });
      rec.state.pages.push({ t: (rec.state.frames.at(-1) || { t: 0 }).t + 1, url: `https://${SRC_ORG}.develop.lightning.force.com${path}`, title: 'SFTK PK Account 1 | Salesforce' });
      await rec.frameFrom(sessionId, 300);
      await rec.say(caption);
      await h.cdp('Target.closeTarget', { targetId }, null).catch(() => {});
      await h.cdp('Target.disposeBrowserContext', { browserContextId }, null).catch(() => {});
      await rec.resume(); await h.sleep(600);
    };
    const openFixturePage = async () => {
      await rec.fast(() => h.waitFor("document.querySelectorAll('.lp-row').length > 0", 240000, 1000));
      await h.eval(`(() => { const i = document.querySelector('#lpSearch'); if (i && i.value !== 'SFTK') { i.value = 'SFTK'; i.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
      await h.sleep(900);
      const findRow = `([...document.querySelectorAll('.lp-row')].find(x => ${PAGE}.test(x.querySelector('.lp-row-name')?.textContent || '')))`;
      let open = false;
      for (let i = 0; i < 5 && !open; i++) {
        if (!(await h.eval(`(() => { const r = ${findRow}; if (!r) return false; document.querySelectorAll('[data-demo-row]').forEach(x => x.removeAttribute('data-demo-row')); r.setAttribute('data-demo-row', '1'); return true; })()`))) { await h.sleep(1500); continue; }
        await rec.point('.lp-row[data-demo-row="1"]', 700);
        await h.eval(`(() => { const r = ${findRow}; if (r) r.click(); return !!r; })()`);
        open = await h.waitFor("!!document.querySelector('#lpDetailBody') && !!document.querySelector('#lpDetailBody').offsetParent", 6000, 300).then(() => true).catch(() => false);
      }
      if (!open) throw new Error('the fixture page detail did not open');
      await rec.fast(() => h.waitFor("!!document.querySelector('#lpDetailBody .lp-status-bar')", 180000, 1000));
      await h.sleep(600);
    };

    await c.popup('pages');
    await rec.say('Lightning Pages. Every record page of the org, and where each one is assigned.');
    await rec.fast(() => h.waitFor("document.querySelectorAll('.lp-row').length > 0", 240000, 1000));
    await rec.pause(1500);
    await rec.type('#lpSearch', 'SFTK');
    await openFixturePage();
    await rec.say('A page’s assignments, read from Salesforce each time: the org default, an app default, or an app with a record type and a profile. This test page has none yet, so nobody sees it.');
    await recordFrame(`An Account in this org today, in the ${APP} app: the standard record page, with its tabs, related lists and activity.`);
    // the assignment, for real: the app default of the app the users work in (an org default would be
    // beaten there by the app's own default page — the first dry run showed the same page twice)
    await rec.click('.lp-atab[data-tab="artp"]', 700);
    await rec.say(`The most specific assignment: an app, record types and a profile. The ${APP} app, every record type, and the ${PROFILE} profile — the person about to open the record. It beats the org default and the app default.`);
    const tick = async (listSel, cls, text) => {
      const ok = await h.eval(`(() => { const it = [...document.querySelectorAll(${J(listSel + ' .lp-app-item, ' + listSel + ' .lp-multi-item')})].find(x => ${J(text)} ? new RegExp(${J(text)}, 'i').test(x.innerText) : true); if (!it) return false; document.querySelectorAll('[data-demo-tick]').forEach(e => e.removeAttribute('data-demo-tick')); it.setAttribute('data-demo-tick', '1'); return true; })()`);
      if (!ok) throw new Error(`"${text}" is not offered in ${listSel}`);
      await rec.point('[data-demo-tick="1"]', 600);
      await h.eval(`(() => { const cb = document.querySelector('[data-demo-tick="1"] input[type=checkbox]'); if (cb && !cb.checked) cb.click(); return true; })()`);
      await h.sleep(500);
    };
    await tick('#lpARTPAppList', 'lp-artp-app-cb', APP);
    if (await c.has('#lpARTPRTAll')) { await rec.point('#lpARTPRTAll', 600); await h.eval(`(() => { const cb = document.querySelector('#lpARTPRTAll'); if (cb && !cb.checked) cb.click(); return true; })()`); await h.sleep(500); }
    await tick('#lpARTPProfileList', 'lp-artp-profile-cb', PROFILE);
    await rec.click('#lpAddBtnARTP', 800);
    await confirmShared(c, { caption: 'The confirmation lists every combination it will write: one per app, record type and profile.' });
    // the error box is always in the page, empty: wait for TEXT in either (dry run 2026-10-10)
    await rec.fast(() => h.waitFor("!!document.querySelector('#lpResultNote') || !!(document.querySelector('#lpAddErrARTP')?.innerText || '').trim()", 180000, 500));
    await h.sleep(800);
    if (await c.has('#lpResultNote')) {
      await rec.scrollTo('#lpResultNote', 'center');
      const note = (await c.text('#lpResultNote', 160)) || 'Assigned.';
      const refused = await h.eval(`(() => { const e = [...document.querySelectorAll('.lp-add-err, .error-banner')].find(x => x.offsetParent !== null && /could not be assigned/.test(x.innerText)); return e ? e.innerText.replace(/\\s+/g, ' ').slice(0, 300) : ''; })()`);
      await rec.say(refused ? `${note} One combination Salesforce refused — the Person Account record type cannot take a business page — and the tool says so in Salesforce’s own words.` : note);
    }
    else throw new Error(`the assignment failed: ${await c.text('#lpAddErrARTP', 300)}`);
    await recordFrame('The same Account now, in the same app: the test page — a highlights panel and the details, nothing else — because the Toolkit just assigned it.');
    await rec.point('#lpOpenSfBtn', 900);
    await rec.say('“Open in Salesforce” opens the page in the Lightning App Builder.');
    // who sees what
    await rec.click('#lpBackBtn', 900);
    await rec.fast(() => h.waitFor("!!document.querySelector('#lpProfileMapBtn')", 60000, 500));
    await rec.click('#lpProfileMapBtn', 800);
    await rec.say('“Who sees what?” reads every assignment of the org and answers per object and profile: which page each profile gets, and through which rule.');
    await rec.fast(() => h.waitFor("document.querySelectorAll('.lp-wsw-card').length > 0 && !document.querySelector('#lpWswLoad')", 600000, 1000));
    await h.sleep(800);
    // the Account card first (the list is long): then a short way down it
    await h.eval(`(() => { const c = [...document.querySelectorAll('.lp-wsw-card')].find(x => /^Account|Account Record Page/.test((x.querySelector('.lp-wsw-card-hdr') || x).innerText.trim())); if (c) c.setAttribute('data-demo-card', '1'); return !!c; })()`);
    if (await c.has('[data-demo-card="1"]')) await rec.scrollTo('[data-demo-card="1"]', 'start');
    await rec.say(`One card per object. The Account card now lists the test page for ${PROFILE} inside ${APP}, next to the org default and the other assignments.`);
    await rec.scrollBy(null, 420); await rec.scrollBy(null, 420);
    if (await c.has('details.lp-od-users')) {
      await rec.scrollTo('details.lp-od-users', 'center');
      await h.eval(`(() => { const d = document.querySelector('details.lp-od-users'); d.open = true; d.dispatchEvent(new Event('toggle')); return true; })()`);
      await rec.fast(() => h.waitFor("!/Loading users/.test(document.querySelector('details.lp-od-users')?.innerText || '')", 120000, 500));
      await rec.say('“Show users” lists the people behind a row.');
    }
    // what a user sees
    await rec.click('#lpBackBtn', 900);
    await rec.fast(() => h.waitFor("!!document.querySelector('#lpUserLensBtn')", 60000, 500));
    await rec.click('#lpUserLensBtn', 800);
    await rec.say('“What a user sees” goes the other way: pick one user, and get the page they land on for each object, and which assignment won.');
    await rec.fast(() => h.waitFor("document.querySelectorAll('#lpUlList .lp-row').length > 0", 120000, 500));
    await rec.type('#lpUlSearch', 'Test A', 60);
    await rec.click('#lpUlSearchBtn', 800);
    await rec.fast(() => h.waitFor("[...document.querySelectorAll('#lpUlList .lp-row')].some(r => /Test A/.test(r.innerText))", 120000, 500));
    await h.eval(`(() => { const r = [...document.querySelectorAll('#lpUlList .lp-row')].find(r => /Test A/.test(r.innerText)); if (r) r.setAttribute('data-demo-row', '1'); return !!r; })()`);
    await rec.click('#lpUlList .lp-row[data-demo-row="1"]', 800);
    await rec.fast(() => h.waitFor("!!document.querySelector('#lpUlBack')", 120000, 500));
    await h.sleep(800);
    await rec.say('Per object: the page, and the rule that chose it — and why the others lost.');
    await rec.reveal('#lpDetailBody');
    // removed again
    await rec.click('#lpUlBack', 700);
    await rec.fast(() => h.waitFor("!!document.querySelector('#lpBackBtn')", 60000, 500));
    await rec.click('#lpBackBtn', 900);
    await openFixturePage();
    const rm = '.lp-asgn-row[data-kind="artp"] .lp-rm-btn';
    if (!(await c.has(rm))) throw new Error('the assignment row has no remove button');
    await rec.scrollTo(rm, 'center');
    await rec.click(rm, 800);
    await confirmShared(c, { caption: 'Remove takes the assignments away again — every combination — confirmed, then checked against the org.' });
    await rec.fast(() => h.waitFor("!!document.querySelector('#lpResultNote')", 180000, 500));
    await h.sleep(800);
    // the remove took every combination with it? what is left is said, not assumed
    for (let i = 0; i < 6 && await c.has('.lp-asgn-row[data-kind="artp"] .lp-rm-btn'); i++) {
      await h.eval(`document.querySelector('.lp-asgn-row[data-kind="artp"] .lp-rm-btn').click()`);
      await confirmShared(c, {});
      await rec.fast(() => h.waitFor("!!document.querySelector('#lpResultNote')", 180000, 500)); await h.sleep(800);
    }
    await rec.say('Assign, remove, deactivate or clone a page from here. Every change is confirmed once and then read back from the org.');
  } },

  { id: 'fields', title: 'Field Cleaner', writes: true,
    cleanup: async ({ h }) => {
      rebuildFieldCleanerFixture('npc', (...a) => h.log(...a));
      // the values the chapter copied into the replacement field go again, so the next recording copies them again
      try {
        const q = cliJson('npc', ['data', 'query', '-q', `"SELECT Id FROM Account WHERE SFTK_FC_Test_Status2__c != null"`]).result.records || [];
        for (const r of q) cliJson('npc', ['data', 'update', 'record', '-s', 'Account', '-i', r.Id, '-v', '"SFTK_FC_Test_Status2__c="']);
        h.log(`copied values cleared from ${q.length} record(s)`);
      } catch (e) { h.log('clearing the copied values:', (e && e.message) || e); }
    },
    run: async c => {
      const { h, rec } = c;
      const settled = "!document.querySelector('#sftkConfirmGo') && !document.querySelector('.fc-fix-btn[disabled]')";
      // off camera: eight fixture accounts get a value in the old field, so there is something to copy
      await rec.fast(async () => {
        const ids = (cliJson('npc', ['data', 'query', '-q', `"SELECT Id FROM Account WHERE Name LIKE 'SFTK PK Account%' ORDER BY Name LIMIT 8"`]).result.records || []).map(r => r.Id);
        ids.forEach((id, i) => { try { cliJson('npc', ['data', 'update', 'record', '-s', 'Account', '-i', id, '-v', `"${OLD_FIELD}=${i % 3 === 0 ? 'Closed' : i % 3 === 1 ? 'Reviewed' : 'New'}"`]); } catch (_) {} });
        h.log(`seeded ${ids.length} account(s) with a value in ${OLD_FIELD}`);
      });
      const flowBtn = (name, swap, way) => `.fc-fix-pair[data-type="Flow"][data-name="${name}"] .fc-fix-btn[data-swap="${swap}"]${way ? `[data-way="${way}"]` : ''}`;
      const cardText = async name => (await h.eval(`(() => { const p = document.querySelector('.fc-fix-pair[data-type="Flow"][data-name="${name}"]'); const card = p && p.closest('.fc-flow-card'); return card ? card.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`)).slice(0, 220);
      const flowsLeft = () => h.eval(`document.querySelectorAll('.fc-fix-pair[data-type="Flow"]').length`);
      // one fix on one item: click, the confirmation shown whole and confirmed, the result waited for
      const fixOne = async (sel, caption) => {
        await rec.scrollTo(sel, 'center');
        await rec.click(sel, 600);
        await confirmShared(c, { caption, flowBackupOff: true });
        await rec.fast(() => h.waitFor(settled, 600000, 1000));
        await h.sleep(1200);
      };

      await c.popup('fields');
      await h.waitFor("!!document.querySelector('#fcObjInput')", 60000, 500);
      await rec.say('Field Cleaner retires a field. It finds everything that uses the field; then, item by item, you either replace the field with another one or remove the references; and at the end you delete the field. Every step asks first.');
      await fcPick(c, '#fcObjInput', '#fcObjDrop', 'Account');
      await fcPick(c, '#fcFieldInput', '#fcFieldDrop', OLD_FIELD);
      await rec.fast(() => h.waitFor("!document.querySelector('#fcReplInput')?.disabled || !!document.querySelector('#fcReplNote .fc-repl-bad')", 60000, 500));
      await rec.say('The object, the field to retire, and the field that replaces it — same type.');
      if (await h.eval(`!!document.querySelector('#fcReplInput')?.disabled`)) throw new Error('the replacement picker is not available for the fixture field');
      await fcPick(c, '#fcReplInput', '#fcReplDrop', NEW_FIELD);
      await rec.click('#fcScanBtn', 800);
      await rec.fast(() => h.waitFor("/reference|Nothing references|No references|found|dependenc/i.test(document.querySelector('#fcResults')?.innerText || '') && !/scanning|⏳/i.test(document.querySelector('#fcScanBtn')?.innerText || '')", 600000, 1000));
      await h.sleep(2500);
      await rec.scrollTo('#fcResults');
      const nFlows = await flowsLeft();
      await rec.say(`The scan. Everything that mentions the field, in groups: ${nFlows} flows, the page layout, the Lightning page, who can see the field, and whether it still holds values. Nothing has changed yet.`);
      await rec.reveal(null);
      await rec.scrollTo('#fcResults');
      // the XML inspector on one flow: the flow's own definition with every reference marked
      const inspect = '.fc-inspect-btn[data-type="Flow"]';
      if (await c.has(inspect)) {
        await rec.scrollTo(inspect, 'center');
        await rec.click(inspect, 800);
        await rec.fast(() => h.waitFor("!!document.querySelector('.fc-xml-panel .fc-xml-hdr')", 60000, 500).catch(() => {}));
        if (await c.has('.fc-xml-panel .fc-xml-hdr')) {
          await rec.scrollTo('.fc-xml-panel .fc-xml-hdr', 'start');
          const badge = ((await c.text('.fc-xml-panel .fc-xml-hdr', 200)).replace(/\s+/g, ' ').match(/\d+ field refs?(?: · \d+ blocks? to remove)?/) || [''])[0];
          await rec.say(`The magnifier opens the flow’s XML as Salesforce stores it, with every place the field is used marked${badge ? ` — ${badge}` : ''}. That is what a Replace changes and what a Remove takes out.`);
          await rec.reveal('.fc-xml-panel');
          await rec.click(inspect, 600);
        }
      }
      // 1. access first: the people who can see the old field must see the new one
      if (await c.has('#fcFlsCopyBtn')) {
        await rec.scrollTo('#fcFlsCopyBtn', 'center');
        await rec.click('#fcFlsCopyBtn', 500);
        await confirmShared(c, { caption: 'First, access. Whoever can see the old field gets the same access to the new one. Access is only ever added.' });
        await rec.fast(() => h.waitFor("!document.querySelector('#fcFlsCopyBtn') && !document.querySelector('#sftkConfirmGo')", 120000, 500));
        await h.sleep(1200);
        await rec.say('Copied.');
      }
      // 2. the values in the records: Replace moves references; the data is its own step
      if (await c.has('#fcCopyCompare')) {
        await rec.scrollTo('#fcCopyCompare', 'center');
        await rec.say('Replace moves the places that mention the field. The values stored in the records are a separate step: Stored values compares the two fields, record by record.');
        await rec.click('#fcCopyCompare', 800);
        await rec.fast(() => h.waitFor("!!document.querySelector('#fcCopyGo') || /cannot be copied/.test(document.querySelector('.fc-copy')?.innerText || '')", 180000, 500));
        await h.sleep(600);
        if (await c.has('#fcCopyGo:not([disabled])')) {
          await rec.scrollTo('.fc-copy', 'center');
          const held = ((await h.eval(`(document.querySelector('.fc-copy')?.innerText || '')`)).match(/(\d+) records? holds? a value/) || [])[1];
          await rec.say(`${held ? `${held} records hold a value in the old field. ` : ''}The copy fills the new field where it is empty; a value already there is never overwritten unless you say so.`);
          await rec.reveal('.fc-copy');
          await rec.click('#fcCopyGo', 800);
          await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 120000, 400);
          await h.eval(`(() => { const cb = document.querySelector('#fcCopyCsv'); if (cb && cb.checked) cb.click(); return true; })()`);   // no file download in a recording
          await confirmShared(c, { caption: 'The confirmation counts the records and offers a receipt first: a CSV of every record with the value written and the value that was there.' });
          await rec.fast(() => h.waitFor("/copied|verified|failed|refused/i.test(document.querySelector('#fcCopyResult')?.innerText || '')", 300000, 500));
          await h.sleep(800);
          await rec.scrollTo('#fcCopyResult', 'center');
          await rec.say((await c.text('#fcCopyResult', 160)).replace(/\s+/g, ' ') || 'Copied.');
        } else {
          await rec.say((await c.text('.fc-copy', 160)).replace(/\s+/g, ' ') || 'Nothing to copy here.');
        }
      }
      // 2026-12-23: the flow-off step and its Undo come BEFORE Replace. In the released 1.1.0 an Undo redraws the list, and a
      // flow card finished earlier whose versions were deleted came back as open work (fixed for 1.1.1, fcUndoKeepTarget);
      // the video shows the store build, so the Undo is shown where that build is right: with no other finished flow card.
      // 4. REMOVE on ONE flow, the "flow off" way
      const offBtn = `.fc-fix-pair[data-type="Flow"] .fc-fix-btn[data-swap="0"][data-way="off"]`;
      if (await c.has(offBtn)) {
        const name = await h.eval(`document.querySelector(${J(offBtn)}).closest('.fc-fix-pair').dataset.name`);
        await rec.scrollTo(offBtn, 'center');
        await rec.say('A flow is one card, with its versions. Three buttons: Replace the field; Remove it and keep the flow running; or Delete the versions and switch the flow off. First the last one, for a flow nobody needs any more: the flow is switched off and every version that mentions the field is deleted.');
        await fixOne(offBtn, 'The plan says exactly that, and offers the backup first.');
        await rec.scrollTo(`.fc-fix-pair[data-type="Flow"][data-name="${name}"]`, 'center').catch(() => {});
        await rec.say(`Done: ${name} is off, its versions gone.`);
        // 4b. ↩ Undo on that row (1.1): the flow comes back, and only that row is read again — no scan of the org
        const marked = await h.eval(`(() => { const card = [...document.querySelectorAll('.fc-flow-card')].find(x => (x.innerText.split(String.fromCharCode(10)).map(t => t.trim()).filter(Boolean)[0] || '') === ${J(name)}); const b = card && card.querySelector('.fc-item-undo:not([disabled])'); if (!b) return false; b.setAttribute('data-demo-undo', '1'); return true; })()`);
        if (marked) {
          await rec.scrollTo('[data-demo-undo="1"]', 'center');
          await rec.say('A change of mind is one click. Every change keeps a restore point, and its row carries its own Undo.', 6500);
          await rec.click('[data-demo-undo="1"]', 700);
          await confirmShared(c, { caption: 'It asks first, and says what comes back: the deleted versions, and the flow switched on again.' });
          await rec.fast(async () => {
            await h.waitFor(`!document.querySelector('#sftkConfirmGo') && !!document.querySelector('.fc-fix-pair[data-type="Flow"][data-name=${J(name)}] .fc-fix-btn:not([disabled])')`, 600000, 1000);
            await h.sleep(1200);
          });
          await rec.scrollTo(`.fc-fix-pair[data-type="Flow"][data-name="${name}"]`, 'center').catch(() => {});
          await rec.say(`Back: ${name} runs again, and its row has its buttons again. Only that row was read from the org — the rest of the list stays as it is, so an undo costs seconds, whatever the size of the org.`, 10500);
        } else h.log('NOTE: no row undo offered after the flow-off step');
      }
      // 3. REPLACE on ONE flow
      const one = 'SFTK FC Test Flow 2';
      if (await c.has(flowBtn(one, 1))) {
        await rec.scrollTo(flowBtn(one, 1), 'center');
        await rec.say('Now Replace, on one flow: the flow keeps running, on the new field.');
        await fixOne(flowBtn(one, 1), 'The confirmation is the plan: a new active version of the flow that uses the new field, then the old versions deleted. A backup zip is offered first — switched off for this recording. If those versions still carry flow interviews, paused or failed runs, the tool deletes them first and the plan says so: Salesforce refuses to delete a version while an interview exists. A paused one is a user mid-flow; a failed one is only a saved error report.');
        await rec.scrollTo(`.fc-fix-pair[data-type="Flow"][data-name="${one}"]`, 'center');
        const okLine = (await h.eval(`(() => { const card = [...document.querySelectorAll('.fc-flow-card')].find(x => x.innerText.includes(${J(one)})); const ok = card && card.querySelector('.fc-item-ok'); return ok ? ok.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`)).slice(0, 150);
        await rec.say(okLine ? `Done. The card says: ${okLine}` : 'Done. The card says which version runs now, and that the old versions are gone.');
      }
      h.log('flow group box after replace-one:', await h.eval(`(() => { const b = [...document.querySelectorAll('.fc-fix-allbox')].map(x => x.dataset.type + ':' + x.dataset.n + ' → ' + x.innerText.replace(/\\s+/g, ' ').slice(0, 100)); return b.join(' ‖ ') || '(none)'; })()`), '| pairs:', await h.eval(`[...document.querySelectorAll('.fc-fix-pair[data-type="Flow"]')].map(p => p.dataset.name).join(', ')`));
      // 5. ⚡ All at once (1.1): one plan screen for everything that is left — flows, the layout, the Lightning page —
      // one confirmation, one run, one report. It replaced the walk of one dialog per item (Remove all / Replace all).
      // A chapter that cannot find the button fails here instead of narrating work that never ran (QA 1.1, finding 73).
      const planBtn = '#fcFixEvery .fc-plan-btn';
      if (!(await c.has(planBtn))) throw new Error('fields chapter: the ⚡ All at once button is not on the page, so the bulk step cannot be recorded');
      const leftBefore = await flowsLeft();
      await rec.scrollTo('#fcFixEvery', 'center');
      await rec.say(`Everything that is left, in one go. "All at once" opens a single screen: every item that still uses the field — ${leftBefore} flow${leftBefore === 1 ? '' : 's'}, the page layout, the Lightning page — and what will be done to each. Replaced, removed, or left for you; the tool never sets a flow or code to delete.`);
      await rec.click(planBtn, 800);
      await h.waitFor("!!document.querySelector('.fc-plan-row')", 300000, 500);
      await rec.reveal('.sftk-cf-host');
      await confirmShared(c, { caption: 'One confirmation for the whole plan. Each change keeps its own restore point, and Undo all takes every one of them back.', flowBackupOff: true });
      await rec.fast(() => h.waitFor("!!document.querySelector('#fcPlanRepClose')", 900000, 1000));
      await h.sleep(800);
      const report = (await h.eval(`(document.querySelector('.fc-plan-rep')?.innerText || '')`)).replace(/\s+/g, ' ').trim().slice(0, 200);
      await rec.say(report ? `The report: ${report}` : 'The report lists what was done and what was not.');
      await rec.reveal('.fc-plan-rep');
      await rec.click('#fcPlanRepClose', 800);
      await rec.fast(() => h.waitFor(settled, 600000, 1000));
      await h.sleep(1200);
      await rec.scrollTo('#fcResults');
      const leftAfter = await flowsLeft();
      await rec.say(leftAfter ? `${leftAfter} flow${leftAfter === 1 ? '' : 's'} still use${leftAfter === 1 ? 's' : ''} the field; the plan left ${leftAfter === 1 ? 'it' : 'them'} for you, and the card says why.` : 'Every item is done, and every card says what it is now.');
      await rec.reveal(null);
      // 6. the field itself
      await rec.scrollTo('#fcDeleteZone', 'center');
      await rec.say('Deprecate hides and renames the field, with a one-click way back; Delete removes it, once nothing that blocks it is left.');
      const delOn = await h.eval(`(() => { const b = document.querySelector('#fcDelBtn'); return !!b && !b.disabled; })()`);
      if (delOn) {
        await rec.click('#fcDelBtn', 800);
        await confirmShared(c, { caption: 'The delete asks once more. The tool cannot undo it — Salesforce keeps a deleted field for fifteen days under Setup — and the confirmation says so.' });
        await rec.fast(() => h.waitFor("!!document.querySelector('.fc-success') || !!document.querySelector('.fc-error-msg')", 180000, 500));
        await h.sleep(1200);
        if (await c.has('.fc-success')) { await rec.scrollTo('.fc-success', 'center'); await rec.say('Deleted. The field is gone from the org.'); }
        else { await rec.scrollTo('.fc-error-msg', 'center'); await rec.say('Refused — and the tool says why, in Salesforce’s own words.'); }
      } else {
        await rec.say((await c.text('#fcDeleteNote', 200)) || 'The delete stays blocked until the blockers above are cleared.');
      }
    } },

  { id: 'copy-perms', title: 'Copy Permissions', writes: true,
    // the net: if the refused profile change somehow went through, Test B goes back on Identity User
    cleanup: async ({ h }) => {
      try {
        const b = cliJson('npc', ['data', 'query', '-q', `"SELECT Id, Profile.Name FROM User WHERE Name LIKE 'SFTK%Test B%' LIMIT 1"`]).result.records[0];
        if (b && b.Profile && b.Profile.Name !== 'Identity User') {
          const p = cliJson('npc', ['data', 'query', '-q', `"SELECT Id FROM Profile WHERE Name = 'Identity User' LIMIT 1"`]).result.records[0];
          cliJson('npc', ['data', 'update', 'record', '-s', 'User', '-i', b.Id, '-v', `"ProfileId=${p.Id}"`]);
          h.log('copy-perms cleanup: Test B put back on Identity User');
        } else h.log('copy-perms cleanup: Test B unchanged (Identity User)');
      } catch (e) { h.log('copy-perms cleanup:', (e && e.message) || e); }
    },
    run: async c => {
      const { h, rec } = c;
      await c.popup('copy-perms');
      await h.waitFor("!!document.querySelector('#ucSourceInput')", 60000, 500);
      await h.sleep(1200);
      await rec.say('Copy Permissions. Give one user what another user has: profile, role, permission sets, groups, user permissions, locale.');
      // the picker searches name, username, e-mail, alias AND profile — the administrator is found by profile, so no name is typed on camera
      const pick = async (P, typed, match) => {
        await rec.type(`#${P}Input`, typed, 40);
        await rec.fast(() => h.waitFor(`[...document.querySelectorAll('#${P}List .uc-drop-item')].some(e => !e.classList.contains('uc-drop-loading') && ${match}.test(e.innerText))`, 120000, 500));
        await h.eval(`(() => { const e = [...document.querySelectorAll('#${P}List .uc-drop-item')].find(e => ${match}.test(e.innerText)); if (e) e.click(); return !!e; })()`);
        await rec.remask();
        await h.sleep(900);
      };
      const previewReady = () => rec.fast(() => h.waitFor("!!document.querySelector('#ucProfileCb') || !!document.querySelector('.uc-ps-cb, .uc-grp-cb') || /nothing|no permission/i.test(document.querySelector('#ucPreview')?.innerText || '')", 120000, 500));
      // 1. a source whose licence the target does not have (user 2026-10-10: "how it copies a user
      //    without a matching license … and what occurs if we don't have this license")
      await pick('ucSource', 'System Admin', '/System Administrator/');
      await pick('ucTarget', 'Test B', '/Test B/');
      await previewReady();
      await h.sleep(1200);
      await rec.scrollTo('#ucPreview');
      await rec.say('First, a copy that cannot fully work: the source is an administrator on a Salesforce licence, the target a test user on an Identity licence.');
      if (await c.has('.uc-license-note')) {
        await rec.scrollTo('.uc-license-note', 'center');
        await rec.say('The profile row says it plainly: this would also change the licence, from Identity to Salesforce, and a licence slot must be free for that.');
      }
      if (await c.has('.uc-danger-label')) {
        await rec.scrollTo('.uc-danger-label', 'center');
        const n = await h.eval(`document.querySelectorAll('.uc-row-danger').length`);
        await rec.say(`${n} permission sets cannot be copied at all: each needs a licence the target does not have, and the badge on every row names the licence it needs.`);
        await rec.reveal('#ucPreview');
      }
      // only the profile stays ticked: the refusal is then the only thing that can happen
      await h.eval(`(() => { for (const cb of document.querySelectorAll('#ucPreview input[type=checkbox]')) { if (cb.id !== 'ucProfileCb' && cb.checked && !cb.disabled) { cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true })); } } return true; })()`);
      await h.sleep(500);
      await rec.scrollTo('#ucProfileCb', 'center');
      await rec.say('Only the profile is ticked. This org has no free Salesforce licence — so what happens when the licence is not there?');
      await rec.scrollTo('#ucCopyBtn', 'center');
      await rec.click('#ucCopyBtn', 800);
      await confirmShared(c, { caption: 'The confirmation names the user and the change.' });
      await rec.fast(() => h.waitFor("!!(document.querySelector('#ucResult')?.innerText || '').trim() && !/Copying/.test(document.querySelector('#ucCopyBtn')?.textContent || '')", 180000, 1000));
      await h.sleep(800);
      await rec.scrollTo('#ucResult', 'center');
      const res = await c.text('#ucResult', 300);
      h.log('copy result:', res);
      await rec.say(/error/i.test(res)
        ? 'Salesforce refuses, and the tool says so in Salesforce’s own words: no licence available. Nothing changed on the user — the preview is read again and still shows the Identity profile.'
        : 'Done — the profile changed, so a licence slot was free after all.');
      await rec.reveal('#ucResult');
      // 2. the everyday copy: one test user to another, on the same licence (shown, not run)
      await rec.say('Now the everyday case: one test user to another, on the same licence.');
      await pick('ucSource', 'Test A', '/Test A/');
      await previewReady();
      await h.sleep(1200);
      await rec.scrollTo('#ucPreview');
      await rec.say('It lists what the first user has that the second lacks — here the role — and what they already share. Tick what to copy.');
      await rec.reveal('#ucPreview');
      await rec.point('#ucCopyBtn', 1300);
      await rec.say('It asks once, reads the user back afterwards to confirm, and the copy is in History, under this tool, with its Undo.');
    } },

  { id: 'flow-access', title: 'Flow Access', run: async c => {
    const { h, rec } = c;
    await c.popup('flow-access');
    await rec.say('Flow Access. Who is allowed to run which flow.');
    await rec.fast(() => h.waitFor("document.querySelectorAll('.fp-flow-cb').length > 0 && document.querySelectorAll('.fp-ps-cb').length > 0", 240000, 1000));
    await h.sleep(800);
    await rec.type('#fpFlowSearch', 'SFTK', 60);
    await h.sleep(700);
    const tickFirst = cls => h.eval(`(() => { const cb = [...document.querySelectorAll('.${cls}')].find(x => x.offsetParent && !x.checked); if (!cb) return false; cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await rec.point('.fp-flow-cb', 700); await tickFirst('fp-flow-cb');
    await rec.type('#fpPsSearch', 'SFTK', 60);
    await h.sleep(700);
    await rec.point('.fp-ps-cb', 700); await tickFirst('fp-ps-cb');
    await h.sleep(800);
    await rec.say('Pick flows on the left and profiles or permission sets on the right. The summary says what will be granted.', 5500);
    if (await c.has('#fpAssignBtn')) await rec.point('#fpAssignBtn', 1300);
    await rec.say('Granting is one confirmed change, and it is read back from the org.', 4000);
  } },

  // ───────────────────────────── Data Studio ─────────────────────────────
  { id: 'orgs', title: 'Data Studio — Connected Orgs', run: async c => {
    const { h, rec } = c;
    await c.studio('');
    await rec.say('Data Studio opens in its own tab. It works with every Salesforce org you have open in this browser.', 4500);
    await nav(c, 'orgs');
    await rec.fast(() => h.waitFor("document.querySelectorAll('.ds-org-row').length > 0", 30000, 500).catch(() => {}));
    await rec.point('.ds-org-row', 1200);
    await rec.say('Connected Orgs. Give an org a label, lock it against writes, or guard it like production: then every write asks you to type the org’s name.', 7000);
    // quick navigation: Ctrl+K from anywhere in Data Studio
    await rec.click('#dsCmdPaletteBtn', 900);
    await rec.fast(() => h.waitFor("!!document.querySelector('#dsCmdInput')", 20000, 300));
    await rec.say('Quick nav: Control K from anywhere. Type a view or a deployment, Enter opens it, Escape closes the box.');
    await rec.type('#dsCmdInput', 'hist', 90);
    if (await c.has('.ds-cmd-item')) await rec.point('.ds-cmd-item', 900);
    await h.eval(`(() => { const i = document.querySelector('#dsCmdInput'); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
    await h.sleep(600);
    if (await c.has('#dsCmdInput')) await rec.click('#dsCmdPaletteBtn', 600);
  } },

  { id: 'builder', title: 'Building a deployment',
    run: async c => {
    const { h, rec } = c;
    if (!(await c.has('.ds-nav-btn'))) await c.studio('');
    // off camera: the source blocks carry a phone and, on nine of ten, an account number (the matching chapter)
    enrichVolBlocks('npc', (...a) => h.log(...a));
    await h.eval(`(async () => { const n = _profiles.length; _profiles = _profiles.filter(p => p.name !== ${J(BUILT)}); if (_profiles.length !== n) await storageSaveProfiles(); return true; })()`);
    await nav(c, 'profiles');
    await h.waitFor("!!document.querySelector('#dsNewProfile')", 60000, 500);
    await rec.say('Data Deployment moves records between orgs. It starts with a deployment: a definition you build once and run as often as you like.');
    await rec.click('#dsNewProfile', 900);
    await h.waitFor("!!document.querySelector('#dsProfileName')", 15000, 300); await h.sleep(500);
    await rec.type('#dsProfileName', BUILT, 45);
    const src = await h.eval(`[...document.querySelectorAll('#dsProfileSrcOrg option')].find(o => /${SRC_ORG}/.test(o.value))?.value || ''`);
    const tgt = await h.eval(`[...document.querySelectorAll('#dsProfileTgtOrg option')].find(o => /${TGT_ORG}/.test(o.value))?.value || ''`);
    if (!src || !tgt) throw new Error('both orgs are not offered in the builder');
    await rec.point('#dsProfileSrcOrg', 600);
    await h.eval(`(() => { const s = document.querySelector('#dsProfileSrcOrg'); s.value = ${J(src)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await h.sleep(400);
    await rec.point('#dsProfileTgtOrg', 600);
    await h.eval(`(() => { const t = document.querySelector('#dsProfileTgtOrg'); t.value = ${J(tgt)}; t.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await h.sleep(400);
    await rec.say('A name, the source org and the target org — both open in this browser.');
    await rec.type('#dsRootObj', 'Account', 70); await h.sleep(1200);
    await rec.click('#dsSetRoot', 800);
    await h.waitFor("!!document.querySelector('#dsTreeArea') && /Account/.test(document.querySelector('#dsTreeArea').innerText)", 15000, 300);
    await rec.say('The root object. Under it, the builder lists every object that points at it — add the ones that belong with it.');
    await rec.fast(() => h.waitFor("document.querySelectorAll('[data-add-child]').length > 0", 90000, 1000));
    const add = async (path, obj, field) => {
      const sel = `[data-add-child="${path}"][data-rel-obj="${obj}"]${field ? `[data-rel-field="${field}"]` : ''}`;
      if (!(await c.has(sel))) return false;
      await rec.point(sel, 600);
      await h.eval(`(() => { const r = document.querySelector(${J(sel)}); r.querySelector('button').click(); return true; })()`);
      await h.sleep(1200); return true;
    };
    await add('', 'Contact', 'AccountId');
    await add('', 'Opportunity', 'AccountId');
    // the tree just built is on screen, folded to its shape, while it is described (user 2026-10-27:
    // "you don't scroll down so users can't see the tree you picked"); the children open again after
    const foldChildren = async open => {
      for (const path of await h.eval(`[...document.querySelectorAll('.ds-tree-node--child-1 > .ds-tree-node-card .ds-tree-toggle')].filter(b => b.getAttribute('aria-expanded') === ${open ? "'false'" : "'true'"}).map(b => b.dataset.path)`)) {
        await rec.click(`.ds-tree-toggle[data-path="${path}"]`, 500);
      }
    };
    await foldChildren(false);
    if (await c.has('.ds-tree-node--child-1')) await rec.scrollTo('.ds-tree-node--child-1', 'center');
    await rec.say('The contacts and the opportunities under them. Cases, or a child of a child, go the same way — a tree of any depth.', 6000);
    await foldChildren(true);
    // a filter on the root, and a count
    if (await c.has('[data-where=""]')) {
      await rec.scrollTo('[data-where=""]', 'center');
      await rec.click('[data-where=""]', 500);
      await rec.type('[data-where=""]', VOL_WHERE, 12);
      await h.eval(`(() => { const i = document.querySelector('[data-where=""]'); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); return true; })()`);
      await rec.say('A filter on the root, in SOQL: only these accounts go, and only the children that hang under them.', 6000);
      if (await c.has('[data-preview=""]')) {
        await rec.click('[data-preview=""]', 600);
        await rec.fast(async () => { await h.sleep(2500); });
        await rec.say('Preview counts them in the source before anything else happens.', 4000);
      }
    }
    // matching: the records window of the root
    if (await c.has('[data-records-btn=""]')) {
      await rec.click('[data-records-btn=""]', 800);
      // the matching rule as one question and a sentence (the panel since 2026-11-20; the Single / Composite /
      // External ID radios this chapter used to point at are gone)
      await rec.fast(() => h.waitFor("!!document.querySelector('.ds-match-fold')", 60000, 300));
      await h.sleep(800);
      await h.eval(`(() => { const d = document.querySelector('.ds-match-fold'); if (d && !d.open) d.open = true; return true; })()`);
      await rec.fast(() => h.waitFor("!!document.querySelector('[data-mq-field=\"0\"]')", 30000, 300));
      await h.sleep(600);
      await rec.point('.ds-mq-q', 500);
      await rec.say('Matching is one question: how do we know a record is already in the target? The answer decides what a scan calls missing, changed or in sync, and what a re-run updates.', 8500);
      await rec.point('[data-mq-field="0"]', 700);
      await rec.say('The answer is a sentence. It has the same Name — or the same unique ID, the strongest rule: it survives renames and lets a re-run update instead of duplicating.', 9000);
      await rec.fast(() => h.waitFor("!!document.querySelector('#dsMatchLive .ds-mq-res') && !document.querySelector('#dsMatchLive .ds-mq-spin')", 90000, 400).catch(() => {}));
      if (await c.has('#dsMatchLive .ds-mq-res')) {
        await rec.point('#dsMatchLive', 800);
        await rec.say('Under it, the result on the real records of both orgs, with examples: how many are already in the target, how many a run would create, and how many the rule cannot tell apart. A weak rule is seen here, not after a run.', 10500);
      }
      // several fields, most specific first, and other rules of a chosen depth (user 2026-10-23)
      const addField = async name => h.eval(`(() => { const a = document.querySelector('.ds-mq-add'); if (!a) return false; const o = [...a.options].find(o => o.value === ${J(name)}); if (!o) return false; a.value = o.value; a.dispatchEvent(new Event('change', { bubbles: true })); return o.value; })()`);
      const dropField = async i => h.eval(`(() => { const x = document.querySelector('.ds-mq-sentence [data-mq-field="${i}"]:not(.ds-mq-add)'); if (!x) return false; x.value = ''; x.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      if (await c.has('.ds-mq-add')) {
        await rec.point('.ds-mq-add', 600);
        if (await addField('AccountNumber')) { await rec.fast(() => h.waitFor("!!document.querySelector('.ds-mq-sentence [data-mq-field=\"1\"]:not(.ds-mq-add)')", 30000, 300)); await h.sleep(1200); }
        if (await addField('Phone')) await h.sleep(1500);
        await rec.say('Add a field and the sentence grows: the name first, then the fields that tell records apart.', 5000);
        if (await c.has('.ds-mq-empty')) {
          await rec.scrollTo('.ds-mq-empty', 'center');
          await rec.point('.ds-mq-empty', 800);
          await rec.say('One question follows: a record with no account number — match it by the name alone? Yes means most specific first. A record with all three values is matched on all three; one without a phone on name and number; one with only a name, on the name alone. A value that differs on both sides rules the pair out.', 14500);
        }
        if (await c.has('#dsMqForgive')) {
          await rec.point('#dsMqForgive', 700);
          await rec.say('One switch forgives small differences on both sides: capitals, extra spaces, phone punctuation.', 5500);
        }
        if (await c.has('#dsMatchSuggestBtn')) {
          await rec.click('#dsMatchSuggestBtn', 800);
          await rec.fast(() => h.waitFor("!!document.querySelector('[data-match-depth]')", 30000, 300));
          await rec.scrollTo('#dsMatchSuggestBox', 'start');
          await rec.say('Try another rule asks how many fields it should have. One field: how many records hold a value for it, in both orgs.', 6500);
          await rec.click('[data-match-depth="3"]', 800);
          await rec.fast(() => h.waitFor("(() => { const els = [...document.querySelectorAll('[data-match-grade-out]')].slice(0, 3); return els.length > 0 && els.every(el => el.innerText && !/grading/i.test(el.innerText)); })()", 180000, 500).catch(() => {}));
          await h.sleep(800);
          await rec.say('Three fields: the name first, then the fields that tell records apart, graded against both orgs live. A field nobody fills is named and costs the rule points; the best one wears the star.', 9500);
        }
        // back to the one field the rest of this tour uses
        await dropField(2); await h.sleep(900);
        await dropField(1); await h.sleep(900);
        await rec.fast(() => h.waitFor("!document.querySelector('.ds-mq-sentence [data-mq-field=\"1\"]:not(.ds-mq-add)')", 30000, 300).catch(() => {}));
        await h.sleep(600);
      }
      if (await c.has('#dsMatchTestBtn')) {
        await rec.click('#dsMatchTestBtn', 700);
        await rec.fast(() => h.waitFor("(document.querySelector('#dsMatchTestResults')?.innerText || '').length > 20", 120000, 500).catch(() => {}));
        await h.sleep(800);
        await rec.point('#dsMatchTestResults', 700);
        await rec.say('The full report gives the numbers behind that result, for the source and every target: how many records carry a value, how many values are unique, and how many pairs would match.', 8500);
      }
      if (await c.has('#dsRecSave')) await rec.click('#dsRecSave', 700);
      await h.sleep(600);
      if (await h.modalText()) { await h.closeModal(); await h.sleep(400); }
    }
    // Fields & mapping: a field the target names differently (user 2026-10-16: "two different orgs that some of
    // them have different fields … how we deal with this situation"). The target carries Preferred_Contact_Channel__c
    // (target-metadata fixture) where the source has Preferred_Contact_Method__c.
    if (await c.has('[data-map-btn=""]')) {
      await rec.click('[data-map-btn=""]', 800);
      await rec.fast(() => h.waitFor("!!document.querySelector('#dsFmList .ds-fm-tgt-input') && !document.querySelector('#dsFmList .ds-fm-loading-sm, .ds-fm-loading-sm')", 60000, 300).catch(() => {}));
      await h.sleep(800);
      await rec.say('Fields and mapping: every field of the source object, checked against the target’s schema. Most names are the same in both orgs and need nothing.', 7000);
      const row = '.ds-fm-tgt-input[data-src="Preferred_Contact_Method__c"]';
      if (await c.has(row)) {
        await rec.point(row, 900);
        await rec.say('This one is different: the target has no field of that name, so a run would skip it. The target calls it Preferred Contact Channel — so that is where it is mapped.', 8000);
        await rec.type(row, 'Preferred_Contact_Channel__c', 35);
        await h.sleep(600);
        await rec.say('An org whose names differ again gets the same treatment: clone the deployment for that org and map its names there. All open orgs, later in this tour, runs every deployment against every open org.', 8500);
      }
      if (await c.has('#dsFmSave')) await rec.click('#dsFmSave', 700);
      await h.sleep(600);
      if (await h.modalText()) { await h.closeModal(); await h.sleep(400); }
    }
    await rec.scrollTo('#dsBuilderSave', 'center');
    await rec.click('#dsBuilderSave', 900);
    await rec.fast(() => h.waitFor(`!!document.querySelector('#dsNewProfile') && (document.body.innerText || '').includes(${J(BUILT)})`, 30000, 300));
    await h.sleep(800);
    await rec.say('Saved: a deployment you can run, compare across orgs and export as a file. The rest of this tour runs this one.', 6000);
    // off camera: the run's settings (Collections in batches of 100, the target's look-alike rule bypassed)
    const builtId = await h.eval(`(() => { const p = _profiles.find(p => p.name === ${J(BUILT)}); return p ? p.id : null; })()`);
    if (builtId) await settleBuilt(c, builtId);
  } },

  // writes: the 🔀 Merge step merges the fixture's duplicate pair in trailheads5 for real;
  // the pair is put back off camera (fixture.mjs) so the next chapters see it again
  { id: 'deploy', title: 'Data Deployment', writes: true,
    cleanup: async ({ h }) => { seedVolTwins('npc', 'src', (...a) => h.log(...a)); },
    run: async c => {
    const { h, rec } = c;
    if (!(await c.has('.ds-nav-btn'))) await c.studio('');
    // off camera: the source blocks carry a phone, an account number on nine of ten and a campaign on the
    // opportunities of block 000; two copies of one name on each side; one account the target holds with
    // another phone; one account only the target holds
    enrichVolBlocks('npc', (...a) => h.log(...a));
    seedVolTwins('npc', 'src', (...a) => h.log(...a));
    seedVolTwins('npc2', 'tgt', (...a) => h.log(...a));
    seedVolChanged('npc2', (...a) => h.log(...a));
    seedVolExtra('npc2', (...a) => h.log(...a));
    const id = await ensureBuilt(c);
    await settleBuilt(c, id);
    const fold = async (key, open) => { await h.eval(`(() => { const d = document.querySelector('details[data-fold="${key}"]'); if (d) d.open = ${open ? 'true' : 'false'}; return true; })()`); await h.sleep(500); };
    const foldClick = async key => { if (await c.has(`details[data-fold="${key}"] > summary`)) await rec.click(`details[data-fold="${key}"] > summary`, 700); };
    const tab = async k => { if (await c.has(`.ds-dep-tabs [data-dep-obj=""][data-dep-tab="${k}"]`)) await rec.click(`.ds-dep-tabs [data-dep-obj=""][data-dep-tab="${k}"]`, 900); else if (await c.has(`.ds-dep-tabs [data-dep-tab="${k}"]`)) await rec.click(`.ds-dep-tabs [data-dep-tab="${k}"]`, 900); };
    const scanKids = async () => {
      if (await c.has('#dsDepScanAll')) {
        await rec.click('#dsDepScanAll', 600);
        await rec.fast(() => h.waitFor("!document.querySelector('#dsDepScanAll') && ![...document.querySelectorAll('[data-dep-scan]')].some(b => b.disabled) && !document.querySelector('#dsDepRefresh')?.disabled", 600000, 1000).catch(() => {}));
        await h.sleep(1500);
      }
    };

    // 1. open it
    await nav(c, 'profiles');
    await rec.fast(() => h.waitFor("document.querySelectorAll('.ds-profile-card').length > 0", 30000, 500));
    await rec.say('The saved deployments. Here is the one we just built.', 3500);
    await rec.point(`[data-dsaction="runProfile"][data-arg="${id}"]`, 1000);
    await h.eval(`window.runProfile(${J(id)})`);
    await h.sleep(1800);
    await rec.say('Opening it goes to the Deploy page, which first reads both orgs. Nothing is written.', 5000);
    await rec.click('#dsDepScan, #dsDepRefresh', 500);
    await waitScanned(c);
    await h.sleep(2000);
    await scanKids();
    await rec.fast(() => h.waitFor("!!document.querySelector('details[data-fold=\"parents\"] .ds-ordstep') || !!document.querySelector('.ds-dep-parents-synced')", 180000, 500).catch(() => {}));
    await h.sleep(1500);
    await rec.scrollTo('details[data-fold="info"]', 'start');
    await rec.say('Two sections. About this deployment, on top: what has to be in the target first, what is worth reading, and the deployment as a tree. Below it, what the two orgs hold. Each card folds once it is read.', 9500);

    // 2. parents first — one parent synced on camera
    await fold('notes', false); await fold('tree', false); await fold('parents', true);
    await rec.scrollTo('details[data-fold="parents"]', 'start');
    await rec.say('Start with parents first. Every object these records point at outside the deployment is a row: the opportunities point at a Campaign. The row says whether the target has those records and by which field they are found.', 11000);
    const campRow = await h.eval(`(() => { const r = [...document.querySelectorAll('details[data-fold="parents"] .ds-ordstep')].find(x => /^\\s*\\d+\\s*Campaign\\b/.test(x.innerText) || /Campaign/.test(x.querySelector('.ds-dep-ordwhat strong')?.textContent || '')); if (!r) return ''; r.setAttribute('data-demo-row', '1'); return r.innerText.replace(/\\s+/g, ' ').trim().slice(0, 160); })()`);
    h.log('campaign row:', campRow);
    if (campRow) {
      await rec.point('[data-demo-row="1"]', 1000);
      await rec.say('Campaign: the target is missing some. Open and fix.', 3500);
      const door = await c.has('[data-demo-row="1"] [data-dep-gap]');
      if (door) {
        await rec.click('[data-demo-row="1"] [data-dep-gap]', 800);
        await rec.fast(() => h.waitFor("!!document.querySelector('#dsDepJourneyBack') && !!document.querySelector('.ds-dep-plan') && !document.querySelector('#dsDepRefresh')?.disabled", 300000, 1000));
        await h.sleep(1500);
        await rec.say('The same page, for Campaign: the records the target does not have, and a way back to our deployment at the top.', 6500);
        await tab('ins');
        if (await c.has('#dsDepTickAll')) await rec.click('#dsDepTickAll', 800);
        else await h.eval(`[...document.querySelectorAll('#dsDepList input[type=checkbox]')].forEach(x => { if (!x.checked) x.click(); })`);
        await rec.fast(() => h.waitFor("_recSel.push.size > 0", 30000, 300));
        await rec.scrollTo('#dsRecRunBtn', 'center');
        await rec.say('All of them ticked. Deploy.', 2500);
        const before = await h.eval('_history.length');
        await rec.click('#dsRecRunBtn', 1200);
        for (let i = 0; i < 3; i++) {
          if (await c.has('#sftkConfirmGo')) await confirmShared(c, { caption: i === 0 ? 'The one confirmation.' : '' });
          else if (await h.modalText()) { await h.eval(`(() => { const b = document.querySelector('#dsRecDelOk') || [...document.querySelectorAll('#dsModalBox button')].find(b => /proceed|deploy|confirm/i.test(b.textContent)); if (b) b.click(); return true; })()`); await h.sleep(1500); }
          else break;
        }
        await rec.fast(async () => { const t0 = Date.now(); while ((await h.eval('_history.length')) <= before && Date.now() - t0 < 600000) await h.sleep(500); await h.sleep(2500); await h.waitFor("!document.querySelector('#dsDepRefresh')?.disabled", 300000, 1000).catch(() => {}); });
        // the take says "written" only when the run wrote (dry run 2026-10-25: the target's user could not insert
        // campaigns, every row was refused, and the chapter narrated a success)
        const pr = await h.eval(`(() => { const e = _history[_history.length - 1] || {}; const s = Object.values(e.summary || {}); const sum = k => s.reduce((t, o) => t + (Number(o && o[k]) || 0), 0); return JSON.stringify({ status: e.status, inserted: sum('inserted'), failed: sum('insertedFailed'), err: (((s[0] || {}).failedSourceIds || [])[0] || {}).error || '' }); })()`).then(JSON.parse);
        h.log('parent run:', J(pr));
        if (pr.status !== 'success' || pr.failed) throw new Error(`the parent run did not write (${pr.status}, ${pr.failed} refused: ${pr.err}) — not the take`);
        await rec.say(`Written and read back: ${pr.inserted} campaigns. Now back to our deployment.`, 4000);
        await rec.click('#dsDepJourneyBack', 900);
        await rec.fast(() => h.waitFor("!!document.querySelector('.ds-dep-plan') && !document.querySelector('#dsDepJourneyBack')", 120000, 500).catch(() => {}));
        await h.sleep(1200);
        await rec.click('#dsDepScan, #dsDepRefresh', 500);
        await waitScanned(c);
        await scanKids();
        await rec.fast(() => h.waitFor("[...document.querySelectorAll('details[data-fold=\"parents\"] .ds-ordstep')].some(x => /Campaign/.test(x.innerText) && /in sync/.test(x.innerText))", 180000, 1000));
        await h.sleep(1200);
        await fold('parents', true);
        await rec.scrollTo('details[data-fold="parents"]', 'start');
        await rec.say('Read again: Campaign is in sync. The other rows were never needed — the source has none of those. The parents are in place.', 7000);
      }
    }
    await foldClick('parents');
    await rec.say('Folded, it keeps its one line.', 2500);

    // 3. worth reading
    await fold('notes', true);
    await rec.scrollTo('details[data-fold="notes"]', 'start');
    await rec.say('Worth reading before you deploy: what the scan found that you should know. Here, a name used by more than one record, and records that need a decision — with what to do about each. The tab below handles both.', 9500);
    await foldClick('notes');

    // 4. the tree
    await fold('tree', true);
    await rec.scrollTo('details[data-fold="tree"]', 'start');
    await rec.say('This deployment, as a tree: Account, with Contact and Opportunity under it — how each hangs under its parent, how many records each org holds, and what is left to do. A number on a card opens those records.', 9000);
    if (await c.has('#dsDepTree [data-tree-scan]')) {
      await rec.click('#dsDepTree [data-tree-scan]', 500);
      await rec.fast(async () => { await h.sleep(1500); await h.waitFor("![...document.querySelectorAll('[data-tree-scan]')].some(b => /⏳/.test(b.textContent))", 300000, 1000); await h.sleep(3000); });
      await rec.say('An object that was not read says not counted yet; Count reads it. Unknown is never shown as zero.', 5500);
    }
    await foldClick('tree');

    // 5. what the two orgs hold — tab by tab
    await rec.scrollTo('.ds-dep-plan', 'start');
    await rec.say('What the two orgs hold, object by object: how many to insert, how many changed, how many only the target has, how many are in sync, and how many need a decision. Every number opens its records.', 9000);
    await rec.scrollTo('#dsDepRecords', 'start');
    await tab('ins');
    await rec.say('Insert: the records the target does not have. Nothing is ticked for you — only what you tick is written.', 5500);
    if (await c.has('#dsDepList [data-dep-vals]')) {
      await rec.click('#dsDepList [data-dep-vals]', 900);
      await rec.fast(() => h.waitFor("!!document.querySelector('#dsVeFilter') && document.querySelectorAll('.ds-ve-row').length > 3", 30000, 300));
      await h.sleep(800);
      await rec.say('A record: every writable field and lookup, the source’s value, and a box for the value it is written with instead. A lookup says where it lands in the target — and you can pick the target record yourself.', 9000);
      if (await c.has('[data-ve-land]')) { await rec.scrollTo('[data-ve-land]', 'center'); await rec.point('[data-ve-land]', 1500); }
      await h.closeModal();
      await h.eval(`(() => { const x = document.querySelector('[data-dsaction="closeModal"]'); if (x) x.click(); return true; })()`);
      await h.sleep(600);
    }
    await tab('chg');
    await rec.say('Changed: in both orgs, with values that differ.', 3000);
    if (await c.has('[data-dep-fields]')) {
      await rec.click('[data-dep-fields]', 500);
      await rec.fast(() => h.sleep(4500));
      await rec.say('Side by side, field by field, read live from both orgs. Tick it to write the source’s values over.', 5500);
      await h.closeModal();
      await h.eval(`(() => { const x = document.querySelector('[data-dsaction="closeModal"]'); if (x) x.click(); return true; })()`);
      await h.sleep(600);
    }
    await tab('ext');
    await rec.say('In target only: records the target has and the source does not. They are left alone unless you tick them for deletion.', 5500);
    await tab('same');
    await rec.say('Synced: equal on both sides. Nothing to do.', 3000);
    if (await c.has('.ds-dep-tabs [data-dep-tab="amb"]')) {
      await tab('amb');
      if (await c.has('.ds-amb-group')) {
        await rec.scrollTo('.ds-dep-amb-intro');
        await rec.say('Needs a decision: two records share a name, so the scan never guesses. Copies of the same record? Merge them. Different records that share a name? Say which is which — one sentence per copy.', 8000);
        if (await c.has('.ds-amb-match-fold')) { await h.eval("(() => { document.querySelector('.ds-amb-match-fold').open = true; return true; })()"); await h.sleep(400); }
        const picked = await h.eval(`(() => { const s = [...document.querySelectorAll('select[data-dep-amb-sel]')].find(x => [...x.options].some(o => o.value && o.value !== '__new__')); if (!s) return false; s.setAttribute('data-demo-amb', '1'); return true; })()`);
        if (picked) {
          await rec.point('select[data-demo-amb="1"]', 700);
          await h.eval(`(() => { const s = document.querySelector('select[data-demo-amb="1"]'); const o = [...s.options].find(o => o.value && o.value !== '__new__'); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
          await h.sleep(600);
          await rec.click('[data-dep-amb-one]:not([disabled])', 1500);
          await rec.say('The answer is remembered for this pair of orgs. It is not a change in Salesforce.', 4500);
        }
        if (await c.has('[data-dep-amb-merge="both"]')) {
          await rec.scrollTo('.ds-amb-mergebar', 'center');
          await rec.say('And when the copies are the same record, merge them: the copies in the source, in the target, or both sides, one after the other. The copies are read live from each org.', 8500);
          await rec.click('[data-dep-amb-merge="both"]', 600);
          await rec.fast(() => h.waitFor("!!document.querySelector('.ds-merge-copies')", 60000, 300));
          await h.sleep(800);
          await rec.say('Each copy on its own row: what tells it apart, when it was made, how full it is — the fullest is ticked for you. Under it, every field that differs, with each value and the copies that hold it.', 9000);
          const other = await h.eval(`(() => { const pick = f => [...document.querySelectorAll('.ds-merge-frow[data-merge-field="' + f + '"] .ds-merge-opt[data-merge-idx]')].find(el => el.dataset.mergeIdx.split(',').map(Number).includes(1)); const o = pick('BillingCity') || [...document.querySelectorAll('.ds-merge-frow')].map(r => pick(r.dataset.mergeField)).find(Boolean); const r = o && o.querySelector('input[type="radio"]'); if (!r) return false; r.setAttribute('data-demo-merge', '1'); return true; })()`);
          if (other) {
            await rec.point('input[data-demo-merge="1"]', 700);
            await h.eval(`(() => { const r = document.querySelector('input[data-demo-merge="1"]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await rec.say('Here the first copy stays, with the city of the second.', 3500);
          }
          await rec.click('#dsMergeGo', 600);
          await rec.fast(() => h.waitFor("!!document.querySelector('#sftkConfirmGo')", 30000, 300));
          await h.sleep(800);
          await rec.say('The one confirmation: what is merged, what is written, and that a merge cannot be undone. Salesforce itself performs it.', 6500);
          const hist = await h.eval('_history.length');
          await h.eval(`(() => { const a = document.querySelector('#sftkConfirmAck'); if (a && !a.checked) a.click(); return true; })()`);
          await h.sleep(400);
          await rec.click('#sftkConfirmGo', 600);
          await prodGate(c);
          await rec.fast(() => h.waitFor(`_history.length > ${hist}`, 120000, 500));
          await rec.fast(() => h.waitFor("!!document.querySelector('.ds-merge-copies')", 60000, 300));
          await h.sleep(800);
          await rec.say('The target’s two copies next, the same way. Here the first stays with its own values.', 5500);
          await rec.click('#dsMergeGo', 600);
          await rec.fast(() => h.waitFor("!!document.querySelector('#sftkConfirmGo')", 30000, 300));
          await h.sleep(600);
          await h.eval(`(() => { const a = document.querySelector('#sftkConfirmAck'); if (a && !a.checked) a.click(); return true; })()`);
          await h.sleep(400);
          await rec.click('#sftkConfirmGo', 600);
          await prodGate(c);
          await rec.fast(() => h.waitFor(`_history.length > ${hist + 1}`, 120000, 500));
          await waitScanned(c);
          await h.sleep(1200);
          await rec.scrollTo('.ds-dep-tabs', 'center');
          await rec.say('Done, both recorded in History. Both orgs are read again once: one record on each side now, compared like any other pair, and the tab is empty.', 8000);
        }
      }
    }
    // what can be taken out of the way for a run (shown, then switched back off: this tour runs without them)
    await fold('opts', true);   // the run options are a closed fold since 2026-12-04
    if (await c.has('#dsDepRulePause')) {
      await rec.scrollTo('#dsRecRunBtn', 'center');
      await rec.say('Before a run, you can take the target’s automation out of the way, on just the objects being written.', 4500);
      const show = async (box, list, text, hold) => {
        if (!(await c.has(box))) return;
        await rec.click(box, 600);
        await rec.fast(() => h.waitFor(`(document.querySelector(${J(list)})?.innerText || '').trim().length > 20`, 60000, 500).catch(() => {}));
        await rec.scrollTo(list, 'center');
        await rec.say(text, hold);
        if (await h.eval(`!!document.querySelector(${J(box)})?.checked`)) { await h.eval(`document.querySelector(${J(box)}).click()`); await h.sleep(500); }
      };
      await show('#dsDepRulePause', '#dsDepPausePanel', 'Pause validation rules. The page lists the active rules on these objects. They are switched off after you confirm and back on as soon as the writes end.', 7000);
      await show('#dsDepFlowPause', '#dsDepPausePanel', 'Pause record-triggered flows. They are switched off before the first write and back on at their exact versions afterwards, also when a run fails or is stopped.', 7000);
      if (await c.has('#dsDepDupRules')) {
        await rec.scrollTo('#dsDepDupeBypass', 'center');   // the select itself is hidden
        await rec.point('#dsDepDupeBypass', 1200);
        await rec.say('Duplicate rules: respect them, so a record a rule flags is not written and the run says so, or bypass them for this deployment.', 6500);
        // what Bulk API 2.0 can and cannot do (user 2026-10-16: 'you didn't explain what bulk api 2 supports
        // and what it's not' / 'does bulk api supports batch sizes and threads?' — it does not: background.js ignores both)
        if (await c.has('#dsDepApiMode')) {
          await rec.point('#dsDepApiMode', 900);
          await rec.say('The engine next to it. Collections writes up to two hundred records a call and answers per record at once. Batch size and threads are its settings: a smaller batch isolates a failure and stays under a trigger’s limits; threads run batches in parallel.', 11000);
          if (await c.has('#dsDepBatch')) await rec.point('#dsDepBatch', 700);
          await rec.say('Bulk API 2.0 takes the whole set as one job with far fewer calls and splits it itself, so batch size and threads do not apply, and the page hides them. Its answers come at the end, and it cannot bypass duplicate rules: choose Bypass and the run stays on Collections, and says so.', 12000);
          await rec.say('And no engine gets past a duplicate rule set to Block: those records are refused by Salesforce and named.', 5500);
          // on camera: the page itself says it when Bulk is chosen (user 2026-10-16: "make sure the
          // reconcile window says it when we choose bulk api" / "Also the vid")
          if (await c.has('#dsDepDupRules')) {
            const eng0 = await h.eval(`(() => ({ apiMode: document.querySelector('#dsDepApiMode').value, dup: document.querySelector('#dsDepDupRules').value }))()`);
            const choose = async (sel, value, until) => {
              await h.eval(`(() => { const s = document.querySelector(${J(sel)}); if (!s) return false; s.value = ${J(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
              await rec.fast(() => h.waitFor(until, 15000, 200));
              await h.sleep(700);
            };
            // the demo starts from "respect" (the built deployment runs with Bypass): Bulk + respect hides the batch field
            await rec.fast(() => choose('#dsDepDupRules', 'respect', "document.querySelector('#dsDepDupRules').value === 'respect'"));
            await rec.click('#dsDepApiMode', 600);
            await choose('#dsDepApiMode', 'bulk', "!!document.querySelector('#dsDepEngineNote') && !document.querySelector('#dsDepBatch')");
            await rec.scrollTo('#dsDepEngineNote', 'center');
            await rec.point('#dsDepEngineNote', 900);
            await rec.say('Choose Bulk API 2.0 and the page says it: batch size and threads are gone, and the duplicate rules are the target’s to run.', 6500);
            await rec.point('#dsDepDupeBypass', 600);
            await choose('#dsDepDupRules', 'bypass', "!!document.querySelector('#dsDepEngineNote.ds-dep-enginenote-warn') && !!document.querySelector('#dsDepBatch')");
            await rec.point('#dsDepEngineNote', 900);
            await rec.say('Choose Bypass as well, and the page says the deployment moves to Collections calls, with batch size and threads back. Nothing is decided quietly.', 7000);
            // back to the deployment’s own settings, off camera
            await rec.fast(async () => {
              await choose('#dsDepDupRules', eng0.dup, `document.querySelector('#dsDepDupRules').value === ${J(eng0.dup)}`);
              await choose('#dsDepApiMode', eng0.apiMode, `document.querySelector('#dsDepApiMode').value === ${J(eng0.apiMode)}`);
              await settleBuilt(c, id);
            });
          }
        }
      }
    }
  } },

  // The run (user 2026-10-16: "a lot of records. the tree shouldn't be so big. but it does have to fast forward
  // thousands of records for a few objects" / "show how records are deployed and the bar is moving"): the one
  // deployment — 700 accounts and their ~1,150 contacts, batches of 100; the progress panel fills the view, the
  // first seconds in real time, the rest sped up. The identity field is stamped on these records next, and the
  // rollback is a chapter of its own; a run that did not finish is cleaned off camera there (removeVolume).
  // 2026-12-23, the 1.1 take: the chapter opens with the DRY RUN (title 'Dry run'), and 'The run' starts as a
  // chapter of its own inside the same section, on the same page and the same ticks. One validation rule in the
  // target (fixture.mjs addDemoRule) refuses ten of the hundred accounts: the dry run names it, its card ticks it
  // off for the run, a second dry run passes, and the run's own line says it did what the dry run said.
  { id: 'run', title: 'Dry run', writes: true,
    cleanup: async ({ h }) => { removeDemoRule('npc2', (...a) => h.log(...a)); },
    run: async c => {
    const { h, rec } = c;
    if (!addDemoRule('npc2', (...a) => h.log(...a))) throw new Error('the demo validation rule could not be made in the target');
    ensureVolCampaign('npc2', (...a) => h.log(...a));
    // the target must not hold the blocks before the take (2026-10-16: a cleanup right after a mass insert had
    // skipped every row — Salesforce still held locks — and the take found nothing to insert)
    removeVolume('npc2', (...a) => h.log(...a));
    // The page is opened again: the released 1.1.0 reads the target's Automation list once per page, so a page the
    // Deploy chapter left open does not know the rule made a moment ago (backlog 2026-12-23, for 1.1.1).
    await c.studio('');
    const id = await ensureBuilt(c);
    await settleBuilt(c, id);
    await h.eval(`window.runProfile(${J(id)})`); await h.sleep(1500);
    await rec.say('Before anything is written, a dry run — on the same deployment: a hundred accounts with their contacts and opportunities, which the target does not have.', 7000);
    await rescan(c);
    await h.sleep(1500);
    await assertDirection(c);
    // the Automation list of the page must know the rule made a minute ago (a list read before it existed has no row
    // for the card's button to tick — take 4, 2026-12-23: the second dry run still refused ten)
    const knowsRule = () => h.eval(`/Hold_List/.test(JSON.stringify(((typeof _depRulePause !== 'undefined' && _depRulePause.list) || {}).rules || []))`);
    for (let i = 0; i < 10 && !(await knowsRule()); i++) await rec.fast(async () => { await h.sleep(2000); });
    if (!(await knowsRule())) throw new Error('the Automation list of the page does not hold the demo rule');
    // the children are read under the root's records first (a scan reads the root only)
    if (await c.has('#dsDepScanAll')) {
      await rec.scrollTo('#dsDepScanAll', 'center');
      await rec.click('#dsDepScanAll', 600);
      await rec.fast(() => h.waitFor("!document.querySelector('#dsDepScanAll') && ![...document.querySelectorAll('[data-dep-scan]')].some(b => b.disabled) && !document.querySelector('#dsDepRefresh')?.disabled", 900000, 1000));
      await h.sleep(1500);
    }
    await rec.scrollTo('.ds-dep-plan', 'center');
    await rec.say('The plan, per object: how many to insert. One button ticks every record the target lacks, in every object that was read.', 6500);
    if (await c.has('.ds-dep-tabs [data-dep-tab="ins"]')) await rec.click('.ds-dep-tabs [data-dep-tab="ins"]', 700);
    await rec.scrollTo('#dsDepTickAll', 'center');
    await rec.click('#dsDepTickAll', 900);
    await rec.fast(() => h.waitFor("_recSel.push.size > 0 || Object.values(_recChildSel || {}).some(s => s.push.size > 0)", 30000, 300));
    const ticked = await h.eval(`(() => { let n = 0; for (const k of Object.keys(_recChildSel || {})) n += _recChildSel[k].push.size; return n + _recSel.push.size; })()`);
    if (ticked < 250) throw new Error(`only ${ticked} records ticked`);   // one block: ~100 accounts, ~200 contacts, ~100 opportunities
    const nObjs = await h.eval('(_recSel.push.size ? 1 : 0) + Object.keys(_recChildSel || {}).filter(k => _recChildSel[k].push.size).length');
    await rec.scrollTo('#dsRecRunBtn', 'center');
    await rec.say(`${ticked.toLocaleString()} records across ${nObjs} objects. Parents first: a contact whose account is also new is written after its account, with the new account’s id. Batches of one hundred, so the count can be watched.`, 10000);
    // ── the dry run ──
    const dryRun = async caption => {
      const DRY_N = `_history.filter(e => e.kind === 'dryrun').length`;
      const n0 = await h.eval(DRY_N);
      await rec.scrollTo('#dsRecProbeBtn', 'center');
      await rec.click('#dsRecProbeBtn', 1200);
      await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 60000, 300);
      if (await c.has('input[name="sftkProbeScope"][value="all"]')) { await rec.point('input[name="sftkProbeScope"][value="all"]', 500); await h.eval(`(() => { const r = document.querySelector('input[name="sftkProbeScope"][value="all"]'); if (r && !r.checked) r.click(); return true; })()`); await h.sleep(400); }
      await confirmShared(c, { caption });
      const t = Date.now();
      await rec.fast(async () => { while ((await h.eval(DRY_N)) <= n0 && Date.now() - t < 1200000) await h.sleep(500); await h.sleep(2500); }, { video: 6 });
      if ((await h.eval(DRY_N)) <= n0) throw new Error('the dry run did not finish');
      const said = await h.eval(`(() => { document.querySelectorAll('[data-demo-verdict]').forEach(x => x.removeAttribute('data-demo-verdict')); const all = [...document.querySelectorAll('.ds-dep-lastlog .ds-prog-verdict, #dsRecProgress .ds-prog-verdict, .ds-prog-verdict')].filter(x => x.offsetParent && /Dry run/.test(x.innerText)); const v = all[0]; if (v) v.setAttribute('data-demo-verdict', '1'); return v ? v.innerText.replace(/\\s+/g, ' ').trim().slice(0, 900) : ''; })()`);
      h.log('dry run verdict:', said.slice(0, 260));
      h.log('dry run entry:', await h.eval(`(() => { const e = _history[_history.length - 1] || {}; return JSON.stringify({ kind: e.kind, status: e.status, probe: e.probe }).slice(0, 700); })()`.replace('_history[_history.length - 1]', "_history.filter(e => e.kind === 'dryrun').pop()")));
      return h.eval(`(() => { const e = _history.filter(e => e.kind === 'dryrun').pop() || {}; const p = e.probe || {}; return { refused: Number(p.refused) || 0, cascade: Number(p.cascade) || 0, would: Number(p.would) || 0, probed: Number(p.probed) || 0 }; })()`);
    };
    await rec.say('A dry run is a real write that Salesforce rolls back. The ticked records go to the target in one transaction, together with a record that always fails — so every validation rule, trigger and flow answers, and nothing is kept.', 11000);
    const v1 = await dryRun('The dialog says what will be checked — every ticked record — and, folded below, what a dry run cannot see.');
    if (v1.refused !== 10) throw new Error(`the dry run names ${v1.refused} refusals, not the demo rule's ten`);
    await rec.scrollTo('[data-demo-verdict]', 'start');
    await rec.say('The answer, per object: what would be inserted, and what the target would refuse. Ten accounts would be refused, and their contacts and opportunities left out with them.', 9500);
    const fixSel = '[data-demo-verdict] [data-refuse-fix]:not(:disabled)';
    if (!(await c.has(fixSel))) throw new Error('the refusal card offers no fix');
    await rec.scrollTo(fixSel, 'center');
    await rec.say('The card says why: a validation rule of the target, by name, with its own message and the records it refused. Nothing was written to find this out.', 8500);
    h.log('fix button:', await h.eval(`(() => { const b = document.querySelector(${J(fixSel)}); return b ? b.dataset.refuseFix + ' | ' + b.dataset.refuseName + ' | ' + b.innerText : ''; })()`));
    await rec.click(fixSel, 1200);
    h.log('after the fix click:', await h.eval(`(() => [...document.querySelectorAll('[data-demo-verdict] [data-refuse-fix]')].map(b => (b.disabled ? 'off: ' : 'open: ') + b.innerText).join(' | '))()`));
    await rec.say('And it offers the fix: that rule is ticked in the Automation list. A run switches it off before its first write, and back on when it ends — then reads the org again to confirm.', 9500);
    if (await c.has('.ds-dep-pause-hd')) { await rec.scrollTo('.ds-dep-pause-hd', 'center'); await rec.pause(2500); }
    const v2 = await dryRun('The dry run again. The dialog now lists what is switched off while it runs.');
    if (v2.refused || v2.cascade) throw new Error(`the second dry run still names ${v2.refused} refusals and ${v2.cascade} left out`);
    await rec.scrollTo('[data-demo-verdict]', 'start');
    await rec.say('This time every record would be written. Still nothing has been — the target is exactly as it was.', 6500);
    // ── the run ──
    rec.chapter('The run');
    await rec.scrollTo('#dsRecRunBtn', 'center');
    await rec.say('Now the run itself, on the same ticks. A restore point is taken first, so the run can be rolled back.', 6000);
    const before = await h.eval("_history.filter(e => e.kind !== 'tool' && e.kind !== 'dryrun').length");
    await rec.click('#dsRecRunBtn', 1500);
    for (let i = 0; i < 3; i++) {
      if (await c.has('#sftkConfirmGo')) await confirmShared(c, { caption: i === 0 ? 'One confirmation: what will be written, where, and in which order.' : '' });
      else if (await h.modalText()) {
        await h.eval(`(() => { const b = document.querySelector('#dsRecDelOk') || [...document.querySelectorAll('#dsModalBox button')].find(b => /proceed|deploy|confirm/i.test(b.textContent)); if (b) b.click(); return !!b; })()`);
        await h.sleep(1500);
      } else break;
    }
    // the progress panel fills the view: the first seconds in real time, the rest sped up
    await rec.fast(() => h.waitFor("!!document.querySelector('#dsRecProgress') && (document.querySelector('#dsRecProgress').innerText || '').length > 10", 60000, 300).catch(() => {}));
    await rec.scrollTo('#dsRecProgress', 'start');
    await rec.say('The run, as it happens: the restore point first, then the accounts, batch after batch — Salesforce’s answer for every record, and the count climbing.', 8500);
    await rec.say('Then the contacts, each connected to its new account. A refusal is named with its reason and never counted as done. Pause stops after the batch in flight; History continues the run later.', 9500);
    const t0 = Date.now();
    await rec.fast(async () => { while ((await h.eval("_history.filter(e => e.kind !== 'tool' && e.kind !== 'dryrun').length")) <= before && Date.now() - t0 < 1200000) await h.sleep(500); }, { video: 10 });
    if ((await h.eval("_history.filter(e => e.kind !== 'tool' && e.kind !== 'dryrun').length")) <= before) throw new Error('the deployment did not finish');
    await rec.pause(1500);
    await rec.fast(async () => { await h.sleep(3000); await h.waitFor("!document.querySelector('#dsDepRefresh')?.disabled", 300000, 1000).catch(() => {}); });
    const last = await h.eval(`(() => { const e = _history.filter(e => e.kind !== 'tool' && e.kind !== 'dryrun').pop() || {}; const s = Object.values(e.summary || {}); const sum = k => s.reduce((t, o) => t + (Number(o && o[k]) || 0), 0); return { status: e.status || '', inserted: sum('inserted') || sum('created') || 0, failed: sum('insertedFailed') || 0 }; })()`);
    h.log('deployment result:', J(last));
    // a run that did not write every ticked record is not the take (2026-10-16: a transient HTTP 404 from Salesforce left
    // the contacts at 0 of 1,152 and the chapter narrated it as done) — the chapter fails and keeps its last recording
    if (last.status !== 'success' || Number(last.inserted) < ticked) throw new Error(`the deployment wrote ${last.inserted} of ${ticked} records (status ${last.status}) — not the take`);
    h.log('deployment entry:', await h.eval(`(() => { const e = _history.filter(e => e.kind !== 'tool' && e.kind !== 'dryrun').pop() || {}; return JSON.stringify({ status: e.status, errors: (e.errors || []).slice(0, 5) }); })()`));
    await rec.say(!last.failed
      ? `Done: ${Number(last.inserted).toLocaleString()} records written and read back from the target — the page shows what is true now, not what was sent.`
      : `Finished: ${Number(last.inserted).toLocaleString()} written, ${last.failed} refused, each with Salesforce’s own reason, never counted as done.`, 7000);
    // the run's own comparison with the dry run before it (also on its History card)
    if (await c.has('.ds-hist-drycmp')) {
      await h.eval(`document.querySelectorAll('.ds-hist-drycmp').forEach(d => { d.open = true; })`);
      await rec.scrollTo('.ds-hist-drycmp', 'center');
      const same = /did what the dry run said/.test(await c.text('.ds-hist-drycmp summary', 200));
      h.log('run vs dry run:', await c.text('.ds-hist-drycmp', 600));
      await rec.say(same
        ? 'And the run is compared with the dry run before it, object by object: it did what the dry run said. The same line stays on the run’s card in History.'
        : 'And the run is compared with the dry run before it, object by object. Where they differ, the line says in which object and by how many.', 8500);
    } else h.log('NOTE: no run-versus-dry-run line on the page');
  } },

  // The identity field, on the records the run just wrote (user 2026-10-06: "we didn't cover the external id
  // field creation that should map both orgs and how it works"): created in both orgs on camera, the matched
  // pairs stamped, the re-scan matches by it; cleanup deletes the fields and the permission set again.
  { id: 'identity', title: 'The identity field', writes: true,
    cleanup: async ({ h }) => { removeIdentityField(['npc2', 'npc'], ['Account', 'Contact', 'Opportunity'], (...a) => h.log(...a)); },
    run: async c => {
    const { h, rec } = c;
    await openBuiltScanned(c);
    await assertDirection(c);
    await rec.scrollTo('#dsDepTree');
    await rec.say('The records just written are matched by name from now on. Names change, and two records can share one. The identity field makes the match exact.', 7500);
    await rec.say('Why it matters: every deployment after the first has to recognise the records it already wrote. Matched by name, a renamed account looks like a new one and is created twice; two accounts with one name are a guess.', 9500);
    await rec.say('An identity ends that. A Salesforce Id is unique and never changes, so the source record’s own Id is written into a small external-id field on the target record, and from then on the pair is exact.', 8500);
    await rec.click('#dsDepIdBtn', 800);
    await rec.fast(() => h.waitFor("!!document.querySelector('#dsIdGo')", 60000, 500));
    await h.sleep(800);
    await rec.say('One small field, SFTK underscore ID: on every target record it stores the Id of the source record it came from. The table says which org has it — neither, yet — and how many matched pairs the scan found.', 9500);
    await rec.point('#dsIdS', 800);
    await h.eval(`(() => { const s = document.querySelector('#dsIdS'); if (s && !s.disabled && !s.checked) s.click(); return true; })()`);
    await rec.say('Create it in the target, and in the source as well, so the identity travels when this org is a source for another one.', 6000);
    await rec.click('#dsIdGo', 600);
    await rec.fast(() => h.waitFor("document.querySelectorAll('#dsIdOut .ds-rec-card-line').length > 0", 300000, 1000));
    await h.sleep(1200);
    await rec.say('One metadata deploy per org: the field, plus a permission set that lets you see it.', 6500);
    const stamp = await h.eval(`(() => { const b = [...document.querySelectorAll('[data-id-stamp]')].find(b => /Account/.test(b.closest('tr')?.innerText || '')); return b ? b.innerText.trim() : ''; })()`);
    if (stamp) {
      await rec.point(`[data-id-stamp]`, 800);
      await rec.say(`${stamp.replace('🪪 ', '')} — the Accounts the scan already matched by Name get their source Id written once. From then on they match exactly, whatever their names do.`, 7500);
      await h.eval(`(() => { const b = [...document.querySelectorAll('[data-id-stamp]')].find(b => /Account/.test(b.closest('tr')?.innerText || '')); if (b) b.click(); return true; })()`);
      await rec.fast(() => h.waitFor("!!document.querySelector('#sftkConfirmGo')", 30000, 300));
      await h.sleep(600);
      await rec.say('The one confirmation, as for every write.', 4500);
      const hist = await h.eval('_history.length');
      await rec.click('#sftkConfirmGo', 600);
      await prodGate(c);
      await rec.fast(async () => { for (let i = 0; i < 120 && !(await h.eval(`_history.length > ${hist}`)); i++) await h.sleep(1000); await h.sleep(1500); });
      await rec.say('Done, and recorded in History with an undo — the field can be emptied again from there.', 5000);
    }
    await h.closeModal();
    await h.sleep(400);
    await rec.click('#dsDepRefresh', 600);
    await waitScanned(c);
    await h.sleep(1500);
    await rec.scrollTo('.ds-dep-plan', 'center');
    await rec.say('Now the stamped records match by their identity. New records a deployment creates are stamped as they are written — nothing more to do.', 7000);
    await rec.say('This is what keeps the two orgs aligned over time. The field is an external id, so the scan takes it as the match key and a re-run upserts on it: an existing record is updated, never written twice. A renamed record is still the same record, and a shared name is no longer a guess.', 11000);
    await rec.say('Because it is a plain external-id field, it also serves outside the tool — a lookup can be matched by it, a report can show which source record each one came from, and your own integrations can key on it.', 8000);
  } },

  { id: 'rollback', title: 'Roll back', writes: true,
    cleanup: async ({ h }) => { removeVolume('npc2', (...a) => h.log(...a)); removeVolCampaigns('npc2', (...a) => h.log(...a)); seedVolTwins('npc', 'src', (...a) => h.log(...a)); },
    run: async c => {
    const { h, rec } = c;
    if (!(await c.has('.ds-nav-btn'))) await c.studio('');
    await ensureBuilt(c);
    await rec.click('#sftkFeedBtn', 1200);
    await h.waitFor("document.querySelectorAll('#sftkFeedList [data-dsaction]').length > 0", 20000, 400);
    await h.sleep(600);
    await rec.say('History keeps every run, by day: what was written, and on each line what you can do with it — retry what failed, roll back, open the deployment, download a report by name.', 8000);
    if (!(await c.has('#sftkFeedList [data-dsaction="rollbackRun"]:not([disabled])'))) throw new Error('no rollback offered for the run');
    const rbBefore = await h.eval(`_history.filter(x => x.kind === 'rollback').length`);
    await rec.click('#sftkFeedList [data-dsaction="rollbackRun"]:not([disabled])', 800);
    await rec.say('Roll back opens a page of its own: what the run wrote, compared with the restore point.', 5500);
    await rec.fast(() => h.waitFor("!!document.querySelector('#dsRbGo') || !!document.querySelector('.ds-rec-card-bad')", 300000, 1000));
    await h.sleep(1200);
    if (!(await c.has('#dsRbGo'))) throw new Error('the rollback could not be prepared');
    await rec.scrollTo('.ds-dep-plan', 'center');
    await rec.say('It names every record it would delete or restore, child objects first, and what it leaves alone because someone changed it after the run.', 7000);
    await rec.scrollTo('#dsRbGo', 'center');
    await rec.click('#dsRbGo', 800);
    await confirmShared(c, { caption: 'The confirmation asks you to acknowledge.' });
    await rec.say('The rollback runs like a deployment: live, object by object — the contacts first, then their accounts.', 6000);
    const t1 = Date.now();
    await rec.fast(async () => { while ((await h.eval(`_history.filter(x => x.kind === 'rollback').length`)) <= rbBefore && Date.now() - t1 < 1200000) await h.sleep(500); }, { video: 8 });
    if ((await h.eval(`_history.filter(x => x.kind === 'rollback').length`)) <= rbBefore) throw new Error('the rollback did not finish');
    await h.sleep(1500);
    await rec.scrollTo('#dsRbResult', 'center');
    await rec.say('Rolled back, and the target is as it was. The records are in its Recycle Bin.', 5000);
    if (await c.has('#dsRbOpenReport')) {
      await rec.click('#dsRbOpenReport', 1500);
      await rec.say('“Which records” lists every record the rollback touched, by name.', 4500);
      await rec.reveal(null);
    }
  } },

  // Data blending (1.1), on the same deployment and the same hundred accounts, after the rollback emptied the
  // target: the suggestions are read from the ticked records on the Deploy page, applied, and the run writes
  // blended values. `cleanup` removes the records and the policy again.
  { id: 'blending', title: 'Data blending', writes: true,
    cleanup: async ({ h }) => { removeVolume('npc2', (...a) => h.log(...a)); },
    run: async c => {
    const { h, rec } = c;
    removeVolume('npc2', (...a) => h.log(...a));
    ensureVolCampaign('npc2', (...a) => h.log(...a));
    // a fresh page: take 7 ticked nothing on the page the Roll back chapter left (not seen again in take 8)
    await c.studio('');
    const id = await ensureBuilt(c);
    await settleBuilt(c, id);
    // a take starts with no policy on the deployment (an earlier take applied one)
    await h.eval(`(async () => { const p = _profiles.find(p => p.id === ${J(id)}); if (p) { delete p.piiPolicy; delete p.piiSalt; await storageSaveProfiles(); } return true; })()`);
    await h.eval(`window.runProfile(${J(id)})`); await h.sleep(1500);
    await rec.say('Data blending. A copy of real records into a sandbox carries real people with it — names, e-mail addresses, phone numbers. Blending writes the target with values that look right and belong to nobody.', 10500);
    await rescan(c);
    await h.sleep(1500);
    await assertDirection(c);
    if (await c.has('#dsDepScanAll')) {
      await rec.fast(async () => {
        await h.eval(`document.querySelector('#dsDepScanAll').click()`);
        await h.waitFor("!document.querySelector('#dsDepScanAll') && ![...document.querySelectorAll('[data-dep-scan]')].some(b => b.disabled) && !document.querySelector('#dsDepRefresh')?.disabled", 900000, 1000);
        await h.sleep(1500);
      });
    }
    if (await c.has('.ds-dep-tabs [data-dep-tab="ins"]')) await rec.click('.ds-dep-tabs [data-dep-tab="ins"]', 700);
    await rec.scrollTo('#dsDepTickAll', 'center');
    await rec.click('#dsDepTickAll', 900);
    await rec.fast(() => h.waitFor("_recSel.push.size > 0 || Object.values(_recChildSel || {}).some(s => s.push.size > 0)", 30000, 300));
    const ticked = await h.eval(`(() => { let n = 0; for (const k of Object.keys(_recChildSel || {})) n += _recChildSel[k].push.size; return n + _recSel.push.size; })()`);
    if (ticked < 250) throw new Error(`only ${ticked} records ticked`);
    await rec.scrollTo('#dsDepPiiSel', 'center');
    await rec.say('The same hundred accounts and everything under them, ticked. One button reads those records and suggests which fields to blend.', 7500);
    await rec.click('#dsDepPiiSel', 1200);
    await rec.fast(async () => {
      await h.waitFor("!!document.querySelector('#dsModalBox #dsPiiSugApply')", 300000, 500);
      await h.waitFor("![...document.querySelectorAll('#dsModalBox [data-pii-prev] .ds-pii-prev-none')].some(x => x.textContent.trim() === '…')", 120000, 500).catch(() => {});
      await h.sleep(1200);
    });
    h.log('blending suggestions:', await h.eval(`[...document.querySelectorAll('#dsModalBox [data-pii-key]')].map(cb => cb.dataset.piiKey + (cb.checked ? '*' : '') + '=' + (document.querySelector('#dsModalBox [data-pii-treat="' + CSS.escape(cb.dataset.piiKey) + '"]')?.value || '') + ' [' + (document.querySelector('#dsModalBox [data-pii-prev="' + CSS.escape(cb.dataset.piiKey) + '"]')?.innerText || '').replace(/\\s+/g, ' ').slice(0, 70) + ']').join(' | ').slice(0, 1800)`));
    const nSug = await h.eval(`document.querySelectorAll('#dsModalBox [data-pii-key]').length`);
    if (!nSug) throw new Error('the records gave no blending suggestion');
    const nShown = await h.eval(`[...document.querySelectorAll('#dsModalBox [data-pii-prev]')].filter(x => /→/.test(x.innerText)).length`);
    if (nShown < 3) throw new Error(`only ${nShown} suggestion(s) show an example of the blended value — the records were not read`);
    await rec.say('Field by field, what looks personal in these records. Each row has a treatment and an example taken from your own data: the value as it is, and what would be written instead.', 10000);
    await rec.reveal('#dsModalBox');
    if (await c.has('#dsModalBox [data-pii-treat]')) await rec.point('#dsModalBox [data-pii-treat]', 900);
    await rec.say('The treatment is yours to choose: a new value of the same kind — a name for a name, a phone number that keeps its format — a shifted date, or nothing at all. The same source value always becomes the same new value, so the next scan still recognises the record.', 13000);
    // every suggestion ticked (the sure ones already are)
    await h.eval(`(() => { for (const cb of document.querySelectorAll('#dsModalBox [data-pii-key]')) if (!cb.checked && !cb.disabled) cb.click(); return true; })()`);
    await h.sleep(500);
    await rec.scrollTo('#dsPiiSugApply', 'center');
    await rec.click('#dsPiiSugApply', 900);
    await rec.fast(() => h.waitFor("(() => { const b = document.querySelector('#dsModalBox #dsPiiSugApply'); return !b || !b.offsetParent; })()", 60000, 300));
    await h.sleep(1200);
    const pol = await h.eval(`(() => { const p = _reconcileProfile || {}; return Object.keys(p.piiPolicy || {}).length; })()`);
    h.log('blending policy fields:', pol);
    if (!pol) throw new Error('no blending policy was saved on the deployment');
    if (await c.has('.ds-dep-pii-chip')) { await rec.scrollTo('.ds-dep-pii-chip', 'center'); await rec.point('.ds-dep-pii-chip', 900); }
    await rec.say(`Applied: ${pol} fields of this deployment are never written as they are. It is saved with the deployment, so every later run blends the same way.`, 8000);
    const before = await h.eval('_history.length');
    await rec.scrollTo('#dsRecRunBtn', 'center');
    await rec.click('#dsRecRunBtn', 1500);
    let quiet = 0;
    let asked = 0;
    for (const t0 = Date.now(); Date.now() - t0 < 180000;) {
      if (await h.eval(`(() => { const b = document.querySelector('#sftkConfirmGo'); return !!(b && b.offsetParent); })()`)) { await confirmShared(c, { caption: asked++ ? '' : 'One confirmation, as for every run.' }); continue; }
      const plan = await h.eval(`(() => { const box = document.querySelector('#dsModalBox'); if (!box || !box.offsetParent) return false; const b = document.querySelector('#dsRecDelOk') || [...box.querySelectorAll('button')].find(b => /proceed|deploy|confirm/i.test(b.textContent)); if (!b) return false; b.setAttribute('data-demo-proceed', '1'); return true; })()`);
      if (plan) { if (!asked++) await rec.say('The plan, as for every run: what is written, where, and in which order.', 4500); await rec.click('[data-demo-proceed="1"]', 900); await h.sleep(1200); continue; }
      if (asked && ++quiet >= 4) break;   // a dialog was answered and none came for two seconds: the run is on
      await h.sleep(500);
    }
    await rec.fast(() => h.waitFor("!!document.querySelector('#dsRecProgress') && (document.querySelector('#dsRecProgress').innerText || '').length > 10", 60000, 300).catch(() => {}));
    await rec.scrollTo('#dsRecProgress', 'start');
    await rec.say('The run is the same run: parents first, batch after batch. The values are blended in the browser, before anything is sent to the target.', 8000);
    const t0 = Date.now();
    await rec.fast(async () => { while ((await h.eval('_history.length')) <= before && Date.now() - t0 < 1200000) await h.sleep(500); }, { video: 8 });
    if ((await h.eval('_history.length')) <= before) throw new Error('the blended deployment did not finish');
    await rec.fast(async () => { await h.sleep(3000); await h.waitFor("!document.querySelector('#dsDepRefresh')?.disabled", 300000, 1000).catch(() => {}); });
    const last = await h.eval(`(() => { const e = _history[_history.length - 1] || {}; const s = Object.values(e.summary || {}); const sum = k => s.reduce((t, o) => t + (Number(o && o[k]) || 0), 0); const a = s.map(o => o && o.piiAudit).find(Boolean) || null; return { status: e.status || '', inserted: sum('inserted') || sum('created') || 0, masked: sum('masked') || 0, audit: a ? { records: a.records, sampled: a.sampled, fields: a.fields, hits: Object.values(a.hits || {}).reduce((t, x) => t + (x.n || 0), 0) } : null }; })()`);
    h.log('blended deployment result:', J(last));
    h.log('blended run page:', await h.eval(`(() => { const v = [...document.querySelectorAll('.ds-prog-verdict')].pop(); return v ? v.innerText.replace(/\\s+/g, ' ').trim().slice(0, 900) : ''; })()`));
    if (last.status !== 'success' || Number(last.inserted) < ticked) throw new Error(`the blended deployment wrote ${last.inserted} of ${ticked} records (status ${last.status}) — not the take`);
    if (await c.has('.ds-prog-verdict')) await rec.scrollTo('.ds-prog-verdict', 'start');
    // the numbers that are spoken are the ones the page shows (take 8 spoke "0 values" from a History field that is not there)
    const said = await h.eval(`(() => { const v = [...document.querySelectorAll('.ds-prog-verdict')].pop(); const t = v ? v.innerText : ''; const b = /Data blending:\\s*([\\d,]+)\\s*blended value/.exec(t); const a = /Audit after the write:\\s*([\\d,]+)\\s*record\\(s\\) read back, nothing readable found/.exec(t); return { blended: b ? b[1] : '', audit: a ? a[1] : '' }; })()`);
    if (!said.blended || said.blended === '0') throw new Error('the run card names no blended values — not the take');
    await rec.say(`Done: ${Number(last.inserted).toLocaleString()} records written, with ${said.blended} values blended on the way.`, 6500);
    if (said.audit) await rec.say(`And it is checked, not assumed: after the write, ${said.audit} records were read back from the target and searched for anything that still looks like a source value. Nothing was found.`, 10000);
    else await rec.say('After the write, records are read back from the target and searched for anything that still looks like a source value; what is found is named on the run’s card.', 9000);
  } },

  { id: 'ring', title: 'All open orgs', run: async c => {
    const { h, rec } = c;
    if (!(await c.has('.ds-nav-btn'))) await c.studio('');
    await ensureDemo(c);
    await nav(c, 'ring');
    await h.waitFor("!!document.querySelector('#dsRingSrc')", 60000, 500);
    await rec.say('All open orgs. One org is the source, and every other org you have open is measured against it.', 1500);
    await rec.point('#dsRingSrc', 900);
    const ok = await h.eval(`(() => { const s = document.querySelector('#dsRingSrc'); const o = [...s.options].find(o => (o.value + ' ' + o.textContent).includes(${J(SRC_ORG)})); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    if (!ok) throw new Error('the source org is not offered');
    await rec.fast(() => h.waitFor("!!document.querySelector('[data-ring-cell]')", 60000, 1000));
    await rec.pause(1500);
    await rec.say('Pick the source. Each deployment is a row, each other org a column: how far that org is from the source for that deployment.', 6000);
    if (await c.has('[data-ring-scanall]:not([disabled])')) {
      await rec.click('[data-ring-scanall]:not([disabled])', 600);
      await rec.fast(async () => { await h.sleep(2500); await h.waitFor("![...document.querySelectorAll('[data-ring-scanall]')].some(b => /⏳/.test(b.textContent)) && ![...document.querySelectorAll('[data-ring-cell]')].some(x => /⏳/.test(x.innerText))", 900000, 2000).catch(() => {}); await h.sleep(1500); });
      await rec.say('One Scan compares every deployment with every open org: records missing, changed, or only in the target. A scan changes nothing.', 6500);
    }
    if (await c.has('[data-ring-rec]')) { await rec.point('[data-ring-rec]', 1200); await rec.say('From a cell you open that deployment against that org, and fix it there.', 4000); }
  } },

  { id: 'activity', title: 'History', run: async c => {
    const { h, rec } = c;
    if (!(await c.has('.ds-nav-btn'))) await c.studio('');
    await rec.click('#sftkFeedBtn', 1200);
    // the list is drawn (groups, or the empty words on a fresh profile) — the chapter never waits on a group that is not there
    await h.waitFor("!!document.querySelector('#sftkFeedList') && !/Reading…/.test(document.querySelector('#sftkFeedList').innerText || '')", 20000, 400);
    await h.sleep(800);
    await rec.say('History, in the top bar of both pages: everything the Toolkit and Data Studio did, by day, then by the tool or the deployment.', 6500);
    if (await c.has('#sftkFeedList .sftk-feed-group')) await rec.point('#sftkFeedList .sftk-feed-group', 1200);
    await rec.say('Every line carries what you can do with it: fix what did not finish, undo it, open the deployment, download its report. An undo that is not possible says why.', 7500);
    if (await c.has('[data-feed-app="Toolkit"]')) {
      await rec.click('[data-feed-app="Toolkit"]', 900);
      await rec.say('Filter by app; search by tool, deployment or org.', 3500);
      await rec.click('[data-feed-app=""]', 600);
    }
    await rec.point('#sftkFeedExport', 1000);
    await rec.say('All of it stays on this computer, and Export all writes it to a file.', 4500);
    await h.closeModal();
    await h.eval(`(() => { const x = document.querySelector('[data-dsaction="closeModal"]'); if (x) x.click(); return true; })()`);
    await h.sleep(500);
  } },

  { id: 'compare', title: 'Org Compare', run: async c => {
    const { h, rec } = c;
    if (!(await c.has('.ds-nav-btn'))) await c.studio('');
    await nav(c, 'compare');
    await h.waitFor("!!document.querySelector('#dsOCSrc')", 60000, 500);
    await rec.say('Org Compare. Pick two orgs and any objects, and count the difference.', 1500);
    const setOrg = (sel, part) => h.eval(`(() => { const s = document.querySelector(${J(sel)}); const o = [...s.options].find(o => o.value.includes(${J(part)})); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await rec.point('#dsOCSrc', 600); await setOrg('#dsOCSrc', SRC_ORG); await h.sleep(600);
    await rec.point('#dsOCTgt', 600); await setOrg('#dsOCTgt', TGT_ORG); await h.sleep(600);
    await rec.fast(() => h.waitFor("document.querySelectorAll('[data-oc-obj]').length > 5", 180000, 1000));
    if (await c.has('#dsOCSelNone')) await h.eval(`document.querySelector('#dsOCSelNone').click()`);
    for (const o of ['Account', 'Contact', 'Opportunity', 'Case']) {
      if (!(await c.has(`[data-oc-obj="${o}"]`))) continue;
      await rec.point(`[data-oc-obj="${o}"]`, 450);
      await tick(c, `[data-oc-obj="${o}"]`);
    }
    await rec.click('#dsOCRun', 800);
    await rec.fast(() => h.waitFor("document.querySelectorAll('.ds-oc-table tbody tr').length > 0 && !/comparing/.test(document.querySelector('#dsOCResults')?.innerText || '')", 600000, 2000));
    await h.sleep(800);
    await rec.scrollTo('#dsOCResults');
    await rec.say('Per object: how many records are in both orgs, missing from the target, or only in the target. Read-only.', 6000);
  } },

  { id: 'orghealth', title: 'Org health', run: async c => {
    const { h, rec } = c;
    if (!(await c.has('.ds-nav-btn'))) await c.studio('');
    await nav(c, 'orghealth');
    await h.waitFor("!!document.querySelector('[data-oh-card]')", 30000, 500);
    await h.sleep(2000);
    await rec.say('Org health. One org at a time, one card per finding. Nothing is read until you ask.', 4000);
    await rec.click('#dsOhAll', 1200);
    await rec.fast(() => h.waitFor("![...document.querySelectorAll('[data-oh-check]')].some(b => /checking/.test(b.textContent))", 300000, 1000));
    await h.sleep(1000);
    await rec.say('Licences at their cap, users who have not logged in, flows left switched off, and more. The page says how many API calls the checks used.', 7000);
    await rec.scrollBy(null, 600);
    await rec.pause(2500);
  } },

  { id: 'outro', title: 'Licence and privacy', run: async c => {
    const { h, rec } = c;
    if (!(await c.has('.ds-nav-btn'))) await c.studio('');
    if (await c.has('#sftkTermsBtn')) {
      await rec.click('#sftkTermsBtn', 1200);
      await rec.say('The licence agreement and the privacy notes are one click away, in the Toolkit and in Data Studio.', 5000);
      await h.eval(`document.querySelector('#sftkTermsViewClose')?.click()`);
      await h.sleep(600);
    }
    await c.home();
    await rec.say('Admin Toolkit for Salesforce. It reads before it writes, asks once, and checks the org afterwards.', 5500);
    await rec.say('Thank you for watching.', 3500);
  } },
];
