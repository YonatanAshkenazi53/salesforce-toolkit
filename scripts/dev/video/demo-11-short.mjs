// The SHORT 1.1 demo, in plain words (owner 2026-12-26: "explains every functionality even from someone who is
// less technical ... you copy it to excel change what you want and than open inspector again on the target org,
// and go through data importing and field mappings" / "our tool gives you one view to do everything without
// using excel files"). Two takes on the scratch orgs with the managed package (vsrc -> vtgt):
//   move  records copied org to org on one page: a value set on the way, a dry run, the package's rules and
//         flows switched off for the run, the duplicate rule bypassed, the deploy
//   fc    Field Cleaner (on npc's fixture field): scan, All at once, the report, then Undo all
//
//   SFTK_EXT=dist/store-staging SFTK_WINDOW=1600,900 REC_DIR=dist/video/demo11s [REC_SCREEN=1 SFTK_HEADED=1] \
//     DEMO_PROFILES=<managed-profiles.json> node scripts/dev/headless-studio.mjs scripts/dev/video/demo-11-short.mjs
import { resolve, join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { makeRecorder } from './recorder.mjs';

const J = JSON.stringify;
const OBJ = 'animalshelters__Animal_Action__c', FIELD = 'animalshelters__Action_Completed__c';
const DEPLOYMENT = 'SFTK Managed - Breeds and animals';
const NOTE = 'Copied from the main org';
const FC_OLD = 'SFTK_FC_Test_Status__c', FC_NEW = 'SFTK_FC_Test_Status2__c';

export default async function (h) {
  const only = String(process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
  const want = id => !only.length || only.includes(id);
  const base = resolve(process.env.REC_DIR || 'dist/video/demo11s');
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
      const left = await h.eval(`(() => { let box = document.querySelector('#sftkConfirmGo'); let cb = null; while (box && !cb) { box = box.parentElement; cb = box && [...box.querySelectorAll('input[type=checkbox]')].find(c => !c.checked && c.offsetParent && c.id !== 'fcFlowBackup'); } document.querySelectorAll('[data-demo-tick]').forEach(x => x.removeAttribute('data-demo-tick')); if (!cb) return false; cb.setAttribute('data-demo-tick', '1'); return true; })()`);
      if (!left) break;
      await rec.click('[data-demo-tick]', 500);
    }
    await rec.click('#sftkConfirmGo', 500);
  };


  // a production-type org asks for its name once more (npc is a Developer Edition)
  const prodGate = async () => {
    await h.sleep(500);
    if (await h.eval(`!!document.querySelector('#sftkConfirmProd')`)) {
      await h.eval(`(() => { const i = document.querySelector('#sftkConfirmProd'); i.value = i.placeholder; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await h.eval(`document.querySelector('#sftkConfirmProdGo')?.click()`);
    }
  };

  // ── 1. One page instead of export, Excel, import ─────────────────────────────
  if (want('move')) {
    await h.login('vsrc'); await h.login('vtgt'); await h.studio(''); await dark(); await h.sleep(300);
    await h.eval(`(async () => { _profiles = _profiles.filter(p => p.name !== ${J(DEPLOYMENT)}); await storageSaveProfiles(); return true; })()`);
    await h.importProfiles(process.env.DEMO_PROFILES);
  }
  await take('move', 'Move records between orgs', async () => {
    await h.studio(''); await rec.resume(); await h.sleep(1500);
    const id = await h.eval(`_profiles.find(p => p.name === ${J(DEPLOYMENT)})?.id`);
    if (!id) throw new Error('the demo deployment is not there');
    await h.eval(`window.runProfile(${J(id)})`);
    await rec.say('Copying records from one Salesforce org to another usually takes three steps: export them, change them in Excel, then import them into the other org.');
    await rec.fast(() => h.waitFor("!!document.querySelector('.ds-dep-plan') && !document.querySelector('#dsDepRefresh')?.disabled", 600000, 2000));
    await rec.fast(() => h.sleep(5000));
    await rec.scrollTo('.ds-dep-plan', 'center');
    await rec.say('Here it is one page. You pick the two orgs and it compares them for you: three breeds and five animals are in the first org and missing in the second.');
    await rec.click('#dsDepTickAll', 900);
    await rec.fast(() => h.sleep(2500));
    // the small change on the way: one value on every selected animal
    await rec.click('.ds-dep-objlink[data-dep-obj="0"]', 900);
    await rec.fast(() => h.waitFor("(() => { const b = document.querySelector('[data-dep-vals-many]'); return !!b && !b.disabled && /5 selected/.test(b.textContent); })()", 60000, 500));
    await rec.scrollTo('[data-dep-vals-many]', 'center');
    await rec.click('[data-dep-vals-many]', 900);
    await h.waitFor("!!document.querySelector('#dsVeFilter')", 30000, 300);
    await rec.type('#dsVeFilter', 'Entry Comments', 30);
    await h.sleep(700);
    const box = '.ds-ve-in[data-ve-field="animalshelters__Entry_Comments__c"]';
    await rec.type(box, NOTE, 26);
    await rec.say('Need a small change on the way? Type it here and it is written on every selected record. No spreadsheet.');
    await rec.click('#dsVeSave', 900);
    await rec.fast(() => h.waitFor("!document.querySelector('#dsVeSave')?.offsetParent", 30000, 300));
    // the rehearsal
    await rec.scrollTo('#dsRecProbeBtn', 'center');
    await rec.say('Before anything is saved, a rehearsal. Salesforce really checks every record against its rules, and then undoes it.');
    await rec.click('#dsRecProbeBtn', 700);
    await confirm();
    await rec.fast(async () => { for (let i = 0; i < 90; i++) { await h.sleep(3000); if (!(await h.eval('!!window._sftkRunActive')) && i > 1) break; } await h.sleep(4000); });
    await rec.scrollTo('.ds-prog-verdict', 'start');
    await rec.say('Four records would be rejected, and each card says which rule stopped which record.');
    await rec.scrollTo('[data-refuse-fix-all]', 'center');
    await rec.click('[data-refuse-fix-all]', 900);
    await rec.fast(() => h.sleep(3500));
    if (!(await h.eval(`(() => { const b = document.querySelector('[data-dupfix="bypass"]'); if (!b) return false; b.scrollIntoView({ block: 'center' }); return true; })()`))) throw new Error('no bypass button on the duplicate card');
    await rec.click('[data-dupfix="bypass"]', 900);
    await rec.fast(() => h.sleep(3500));
    await h.eval(`(() => { const d = document.querySelector('#dsDepPausePanel details'); if (d) d.open = true; return true; })()`);
    await rec.scrollTo('#dsDepPausePanel', 'start');
    await rec.say('These rules came with an installed app, so you cannot edit them. One click switches them off for this run only, and they come back on by themselves when it ends.');
    const tabs = JSON.parse(await h.eval(`JSON.stringify([...document.querySelectorAll('#dsDepPausePanel [data-pause-tab]')].map(b => b.dataset.pauseTab))`));
    for (const t of tabs.slice().reverse()) {
      await rec.click(`#dsDepPausePanel [data-pause-tab="${t}"]`, 600);
      await rec.click('#dsDepPausePanel .ds-dep-pause-all[data-want="on"]', 800);
    }
    await rec.say('The same goes for the app\'s automations, its flows.');
    await rec.scrollTo('#dsRecRunBtn', 'center');
    await rec.click('#dsRecRunBtn', 800);
    await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 30000, 300);
    await rec.say('The plan lists exactly what will happen, and a restore point is saved first.');
    await confirm();
    await rec.fast(async () => { for (let i = 0; i < 120; i++) { await h.sleep(3000); if (await h.eval("!!document.querySelector('#sftkConfirmGo')")) await h.eval("document.querySelector('#sftkConfirmGo').click()"); if (!(await h.eval('!!window._sftkRunActive')) && i > 2) break; } await h.sleep(5000); });
    await rec.scrollTo('.ds-prog-verdict', 'start');
    await rec.say('Eight records copied, each animal linked to its breed. No export, no Excel, no import. Tested up to 120,000 records in one run, and every run can be rolled back from History.');
    await rec.pause(1200);
  });

  // ── 2. Field Cleaner: an old field taken out of everything that uses it, then put back ──────────────
  // Owner 2026-12-26 on the first cut (a read-only scan of a package field): "the field cleaner part is wierd and
  // doesn't show much". This take works on the walkthrough's own fixture in npc (SFTK FC Test Status on Account:
  // flows, the page layout, the Lightning page, a report type): scan, "All at once", the report, the Delete button
  // free, then Undo all. Nothing is deleted, so the fixture is as it was when the take ends.
  if (want('fc')) { await h.login('npc'); await h.popup('fields'); await dark(); await h.sleep(300); }
  await take('fc', 'Field Cleaner', async () => {
    const settled = "!document.querySelector('#sftkConfirmGo') && !document.querySelector('.fc-fix-btn[disabled]')";
    await h.popup('fields'); await rec.resume();
    await h.waitFor("!!document.querySelector('#fcObjInput')", 60000, 500);
    await rec.say('One more tool. You want to delete an old field, and Salesforce refuses: flows, a page layout and a Lightning page still use it. Normally you open each one and take the field out by hand.');
    await fcPick('#fcObjInput', '#fcObjDrop', 'Account', 'Account');
    await fcPick('#fcFieldInput', '#fcFieldDrop', FC_OLD, 'SFTK FC Test Status');
    await rec.fast(() => h.waitFor("!document.querySelector('#fcReplInput')?.disabled || !!document.querySelector('#fcReplNote .fc-repl-bad')", 60000, 500));
    await rec.say('Pick the old field, and the field that replaces it.');
    await fcPick('#fcReplInput', '#fcReplDrop', FC_NEW, 'SFTK FC Test Status 2');
    await rec.click('#fcScanBtn', 500);
    await rec.fast(() => h.waitFor("!!document.querySelector('#fcFixEvery .fc-plan-btn') && !/scanning|⏳/i.test(document.querySelector('#fcScanBtn')?.innerText || '')", 600000, 1000));
    // the flows are still being read after the list is drawn ("Reading flow 3 of 5"): the buttons move until that ends
    await rec.fast(async () => { await h.sleep(3000); await h.waitFor("!/Reading flow \\d+ of \\d+/.test(document.body.innerText)", 600000, 1000); await h.sleep(1500); });
    await rec.scrollTo('.fc-status-hd', 'start');
    const nFlows = await h.eval(`document.querySelectorAll('.fc-fix-pair[data-type="Flow"]').length`);
    h.log('FC SCAN:', (await h.text('.fc-status-hd', 300)).replace(/\s+/g, ' '), '| flows', nFlows);
    await rec.say(`Field Cleaner finds every place that uses it: ${nFlows} flows, the page layout, the Lightning page and a report type.`);
    await rec.reveal('#fcResults');
    await rec.scrollTo('#fcFixEvery', 'center');
    await rec.say('One button opens the plan for all of them: in each place, the old field is swapped for the new one.');
    await rec.click('#fcFixEvery .fc-plan-btn', 700);
    await h.waitFor("!!document.querySelector('.fc-plan-row')", 300000, 500);
    await rec.pause(2500);
    if (await h.eval(`!!document.querySelector('#fcFlowBackup')?.checked`)) await rec.click('#fcFlowBackup', 400);   // no file download in a recording
    await confirm();
    await prodGate();
    // a flow with failed runs asks once more by design (their error reports are deleted with the old versions, a loss
    // the plan screen did not show): that one dialog is answered on camera, and said
    let asked = 0;
    for (;;) {
      await rec.fast(() => h.waitFor("!!document.querySelector('#fcPlanRepClose') || !!document.querySelector('#sftkConfirmGo')?.offsetParent", 900000, 1000));
      if (await h.eval(`!!document.querySelector('#fcPlanRepClose')`)) break;
      if (!asked++) await rec.say('One flow has failed runs on its old versions, so it asks about that one once more.');
      if (await h.eval(`!!document.querySelector('#fcFlowBackup')?.checked`)) await rec.click('#fcFlowBackup', 400);
      await confirm();
      await prodGate();
      await h.sleep(1500);
    }
    await h.sleep(800);
    h.log('FC REPORT:', (await h.eval(`(document.querySelector('.fc-plan-rep')?.innerText || '')`)).replace(/\s+/g, ' ').slice(0, 400));
    const nDone = Number(((await h.eval(`(document.querySelector('.fc-plan-rep .fc-plan-ok')?.innerText || '')`)).match(/\d+/) || [0])[0]);
    await rec.say(`One run, and ${nDone} places are changed. The flows keep running, now on the new field.`);
    await rec.click('#fcPlanRepClose', 600);
    await rec.fast(() => h.waitFor(settled, 600000, 1000));
    await h.sleep(1200);
    await rec.scrollTo('#fcDeleteZone', 'center');
    h.log('FC DELETE BUTTON free:', await h.eval(`(() => { const b = document.querySelector('#fcDelBtn'); return !!b && !b.disabled; })()`), '|', (await h.text('#fcDeleteNote', 200)).replace(/\s+/g, ' '));
    await rec.say('Nothing uses the old field any more, so now it can be deleted.');
    await rec.point('#fcDelBtn', 900);
    await rec.scrollTo('#fcUndoAllBtn', 'center');
    await rec.say('Changed your mind? Every change kept a restore point. Undo all puts each one back.');
    await rec.click('#fcUndoAllBtn', 600);
    await confirm();
    await prodGate();
    await rec.fast(async () => {
      await h.waitFor(`!document.querySelector('#sftkConfirmGo') && document.querySelectorAll('.fc-fix-pair[data-type="Flow"] .fc-fix-btn:not([disabled])').length > 0 && !document.querySelector('#fcUndoAllBtn')`, 900000, 1500);
      await h.sleep(1500);
    });
    await rec.scrollTo('.fc-status-hd', 'start');
    h.log('FC AFTER UNDO:', (await h.text('.fc-status-hd', 300)).replace(/\s+/g, ' '), '| flows', await h.eval(`document.querySelectorAll('.fc-fix-pair[data-type="Flow"]').length`));
    await rec.say('Everything is back as it was, and the whole story is in History.');
    await rec.reveal('#fcResults');
    await rec.pause(1200);
  });

  writeFileSync(join(base, 'order.json'), J(order));
  h.log('ORDER:', J(order));
  h.log('ALL DONE');
}
