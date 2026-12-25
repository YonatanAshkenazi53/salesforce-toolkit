// The SHORT 1.1 demo, in plain words (owner 2026-12-26: "explains every functionality even from someone who is
// less technical ... you copy it to excel change what you want and than open inspector again on the target org,
// and go through data importing and field mappings" / "our tool gives you one view to do everything without
// using excel files"). Two takes on the scratch orgs with the managed package (vsrc -> vtgt):
//   move  records copied org to org on one page: a value set on the way, a dry run, the package's rules and
//         flows switched off for the run, the duplicate rule bypassed, the deploy
//   fc    Field Cleaner: what uses a field, the package's own parts marked (nothing is changed)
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
      const left = await h.eval(`(() => { let box = document.querySelector('#sftkConfirmGo'); let cb = null; while (box && !cb) { box = box.parentElement; cb = box && [...box.querySelectorAll('input[type=checkbox]')].find(c => !c.checked && c.offsetParent); } document.querySelectorAll('[data-demo-tick]').forEach(x => x.removeAttribute('data-demo-tick')); if (!cb) return false; cb.setAttribute('data-demo-tick', '1'); return true; })()`);
      if (!left) break;
      await rec.click('[data-demo-tick]', 500);
    }
    await rec.click('#sftkConfirmGo', 500);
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
    await rec.say('Copying records from one Salesforce org to another usually takes three steps: export them, change them in Excel, then import them into the other org and map every field by hand.');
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
    await rec.say('Eight records copied, each animal linked to its breed. No export, no Excel, no field mapping. And the whole run can be rolled back from History.');
    await rec.pause(1200);
  });

  // ── 2. Field Cleaner, read-only ──────────────────────────────────────────────
  if (want('fc')) { await h.login('vtgt'); await h.popup('fields'); await dark(); await h.sleep(300); }
  await take('fc', 'Field Cleaner', async () => {
    await h.popup('fields'); await rec.resume();
    await h.waitFor("!!document.querySelector('#fcObjInput')", 60000, 500);
    await rec.say('One more tool. Before you delete a field, Field Cleaner shows everything that still uses it.');
    await fcPick('#fcObjInput', '#fcObjDrop', OBJ, 'Animal Action');
    await fcPick('#fcFieldInput', '#fcFieldDrop', FIELD, 'Action Completed');
    await rec.click('#fcScanBtn', 500);
    await rec.fast(() => h.waitFor("!document.querySelector('#fcScanBtn')?.disabled", 600000, 1000));
    await rec.fast(() => h.sleep(4000));
    await rec.scrollTo('.fc-status-hd', 'start');
    await rec.say('Eighteen places: flows, page layouts, a validation rule. It marks what belongs to an installed app, so you know what you can change yourself.');
    await rec.reveal('#fcResults');
    await rec.pause(1200);
  });

  writeFileSync(join(base, 'order.json'), J(order));
  h.log('ORDER:', J(order));
  h.log('ALL DONE');
}
