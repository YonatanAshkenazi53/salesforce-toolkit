// The short 1.1 demo (owner 2026-12-25: "i want to show field cleaner, very fast. and a data deployment when
// turning of package validation rules, dupe rules, and flows"). Two takes, on the two scratch orgs that hold the
// managed package Animal Shelter Starter (vsrc -> vtgt):
//   fc      Field Cleaner on a package field: the package's own components marked, one fix and its undo
//   deploy  a dry run refused by the package's duplicate rule and validation rules, the rules and the
//           package's flows switched off for the run, the duplicate rule bypassed, the deploy
// Before a take the target side is reset (the SFTK animals and breeds deleted from vtgt, the old Beagle kept).
//
//   SFTK_EXT=dist/store-staging SFTK_WINDOW=1600,900 REC_DIR=dist/video/demo11 [REC_SCREEN=1 SFTK_HEADED=1] \
//     DEMO_PROFILES=<managed-profiles.json> node scripts/dev/headless-studio.mjs scripts/dev/video/demo-11.mjs
import { resolve, join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { makeRecorder } from './recorder.mjs';

const J = JSON.stringify;
const OBJ = 'animalshelters__Animal_Action__c', FIELD = 'animalshelters__Action_Completed__c';
const DEPLOYMENT = 'SFTK Managed - Breeds and animals';

export default async function (h) {
  const only = String(process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
  const want = id => !only.length || only.includes(id);
  const base = resolve(process.env.REC_DIR || 'dist/video/demo11');
  const rec = makeRecorder(h, base, {});
  const dark = () => h.eval("chrome.storage.local.set({ sftk_dark: true, ds_dark_mode: true, sftk_oled: false })");
  const order = [];
  const take = async (id, title, fn) => {
    if (!want(id)) return;
    try {
      await rec.begin(join(base, id)); rec.chapter(title);
      await fn();
      await rec.pause(1200);
      const m = await rec.end({ id, title });
      order.push(id);
      h.log(`RECORDED ${id}: ${Math.round((m.length || 0) / 1000)} s`);
    } catch (e) { h.log(`TAKE FAILED ${id}:`, (e && e.stack) || e); try { await rec.end({ id, title }); } catch (_) {} }
  };
  const fcPick = async (input, drop, api, typed) => {
    await h.eval(`(() => { const i = document.querySelector(${J(input)}); i.focus(); i.dispatchEvent(new Event('focus')); return true; })()`);
    await rec.fast(() => h.waitFor(`document.querySelectorAll('${drop} .fc-dd-item').length > 0`, 60000, 500));
    await rec.type(input, typed, 30);
    await h.waitFor(`!!document.querySelector('${drop} .fc-dd-item[data-api="${api}"]')`, 30000, 300);
    await rec.point(`${drop} .fc-dd-item[data-api="${api}"]`, 500);
    await h.eval(`(() => { const it = document.querySelector('${drop} .fc-dd-item[data-api="${api}"]'); it.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); return true; })()`);
    await h.sleep(700);
  };
  // a confirmation: every box that needs a tick is ticked with a real click, then the dialog's own button
  const confirm = async () => {
    await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 30000, 300);
    await rec.pause(1200);
    for (let i = 0; i < 4; i++) {
      const left = await h.eval(`(() => { let box = document.querySelector('#sftkConfirmGo'); let cb = null; while (box && !cb) { box = box.parentElement; cb = box && [...box.querySelectorAll('input[type=checkbox]')].find(c => !c.checked && c.offsetParent); } document.querySelectorAll('[data-demo-tick]').forEach(x => x.removeAttribute('data-demo-tick')); if (!cb) return false; cb.setAttribute('data-demo-tick', '1'); return true; })()`);
      if (!left) break;
      await rec.click('[data-demo-tick]', 500);
    }
    await rec.click('#sftkConfirmGo', 500);
  };

  // ── 1. Field Cleaner ────────────────────────────────────────────────────────
  await h.login('vtgt');
  await h.popup('fields'); await dark(); await h.sleep(300);
  await take('fc', 'Field Cleaner', async () => {
    await h.popup('fields'); await rec.resume();
    await h.waitFor("!!document.querySelector('#fcObjInput')", 60000, 500);
    await rec.say('Field Cleaner answers one question: what uses this field? Here, a field that came with a managed package.');
    await fcPick('#fcObjInput', '#fcObjDrop', OBJ, 'Animal Action');
    await fcPick('#fcFieldInput', '#fcFieldDrop', FIELD, 'Action Completed');
    await rec.click('#fcScanBtn', 500);
    await rec.fast(() => h.waitFor("!document.querySelector('#fcScanBtn')?.disabled", 600000, 1000));
    await rec.fast(() => h.sleep(4000));
    await rec.scrollTo('.fc-status-hd', 'start');
    await rec.say('Eighteen places use it. Fifteen came with the package: they are marked, and left alone. Three were built in this org, and those can be fixed here.');
    const row = '[id="fcItem_sl_animalshelters__Animal_Action__c_searchResultsAdditionalFields"]';
    await rec.scrollTo(row, 'center');
    await rec.click(`${row} .fc-fix-btn`, 500);
    await confirm();
    await rec.fast(() => h.waitFor(`!!document.querySelector('${row}.fc-item-fixed') || !!document.querySelector('${row} .fc-item-err')`, 300000, 800));
    await rec.say('One click removes the field from the search layout. And one click puts it back.');
    const undo = await h.eval(`(() => { const b = [...document.querySelectorAll('${row} button')].find(x => /Undo/.test(x.textContent)); if (!b) return ''; b.setAttribute('data-demo-undo', '1'); return b.textContent.trim(); })()`);
    if (!undo) throw new Error('no Undo button on the fixed row');
    await rec.click('[data-demo-undo]', 500);
    await confirm();
    await rec.fast(() => h.waitFor(`!document.querySelector('${row}.fc-item-fixed') && !!document.querySelector('${row} .fc-fix-btn')`, 300000, 800));
    await rec.scrollTo(row, 'center');
    await rec.say('The undo is recorded in History, like every change.');
    await rec.pause(1500);
  });

  // ── 2. Data Deployment ──────────────────────────────────────────────────────
  if (want('deploy')) {
    await h.login('vsrc'); await h.login('vtgt'); await h.studio(''); await dark(); await h.sleep(300);
    await h.eval(`(async () => { _profiles = _profiles.filter(p => p.name !== ${J(DEPLOYMENT)}); await storageSaveProfiles(); return true; })()`);
    await h.importProfiles(process.env.DEMO_PROFILES);
  }
  await take('deploy', 'Data Deployment', async () => {
    await h.studio(''); await rec.resume(); await h.sleep(1500);
    const id = await h.eval(`_profiles.find(p => p.name === ${J(DEPLOYMENT)})?.id`);
    if (!id) throw new Error('the demo deployment is not there');
    await h.eval(`window.runProfile(${J(id)})`);
    await rec.say('Data Deployment copies records from one org to another. This one moves breeds and their animals, objects of a managed package.');
    await rec.fast(() => h.waitFor("!!document.querySelector('.ds-dep-plan') && !document.querySelector('#dsDepRefresh')?.disabled", 600000, 2000));
    await rec.fast(() => h.sleep(5000));
    await rec.scrollTo('.ds-dep-plan', 'center');
    await rec.say('It read both orgs: three breeds and five animals are missing in the target.');
    await rec.click('#dsDepTickAll', 900);
    await rec.fast(() => h.sleep(2500));
    await rec.scrollTo('#dsRecProbeBtn', 'center');
    await rec.say('First a dry run: a real write that Salesforce rolls back.');
    await rec.click('#dsRecProbeBtn', 700);
    await confirm();
    await rec.fast(async () => { for (let i = 0; i < 90; i++) { await h.sleep(3000); if (!(await h.eval('!!window._sftkRunActive')) && i > 1) break; } await h.sleep(4000); });
    await rec.scrollTo('.ds-prog-verdict', 'start');
    await rec.say('Four of the eight would be refused: one by the package\'s duplicate rule, three by its validation rules. Each card names the rule and the record.');
    await rec.scrollTo('[data-refuse-fix-all]', 'center');
    await rec.click('[data-refuse-fix-all]', 900);
    await rec.fast(() => h.sleep(3500));
    const byp = await h.eval(`(() => { const b = document.querySelector('[data-dupfix="bypass"]'); if (!b) return ''; b.scrollIntoView({ block: 'center' }); return b.textContent.trim(); })()`);
    if (!byp) throw new Error('no bypass button on the duplicate card');
    await rec.click('[data-dupfix="bypass"]', 900);
    await rec.fast(() => h.sleep(3500));
    await h.eval(`(() => { const d = document.querySelector('#dsDepPausePanel details'); if (d) d.open = true; return true; })()`);
    await rec.scrollTo('#dsDepPausePanel', 'start');
    await rec.say('Two clicks ticked them in the Automation list. It shows every flow, validation rule and duplicate rule on these objects, the package\'s included.');
    const tabs = JSON.parse(await h.eval(`JSON.stringify([...document.querySelectorAll('#dsDepPausePanel [data-pause-tab]')].map(b => b.dataset.pauseTab))`));
    for (const t of tabs.slice().reverse()) {
      await rec.click(`#dsDepPausePanel [data-pause-tab="${t}"]`, 700);
      await rec.click('#dsDepPausePanel .ds-dep-pause-all[data-want="on"]', 900);
    }
    await rec.say('The package\'s flows are ticked too. Flows and validation rules are switched off for the run and back on after it. The duplicate rule is never switched off: the run bypasses it.');
    await rec.scrollTo('#dsRecRunBtn', 'center');
    await rec.click('#dsRecRunBtn', 800);
    await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 30000, 300);
    await rec.say('The plan says exactly what will be switched off, and that a restore point is taken first.');
    await confirm();
    await rec.fast(async () => { for (let i = 0; i < 120; i++) { await h.sleep(3000); if (await h.eval("!!document.querySelector('#sftkConfirmGo')")) await h.eval("document.querySelector('#sftkConfirmGo').click()"); if (!(await h.eval('!!window._sftkRunActive')) && i > 2) break; } await h.sleep(5000); });
    await rec.scrollTo('.ds-prog-verdict', 'start');
    await rec.say('Eight records written. The flows and the validation rules are back on, checked by reading the org again. And the whole run can be rolled back from History.');
    await rec.pause(1500);
  });

  writeFileSync(join(base, 'order.json'), J(order));
  h.log('ORDER:', J(order));
  h.log('ALL DONE');
}
