// The 120-second pilot (brief 2026-12-30): one Contact fails a dry run on a target validation rule, is fixed in
// the source org, passes, is deployed with a blended e-mail and checked in the target.
//
// Four takes of raw footage, each with TIME MARKS (marks.json beside manifest.json): the edit
// (pilot-120-edit.py) cuts scenes from mark to mark, crops to the rectangle a mark names and lays the narration on.
// Nothing is spoken while recording and nothing is drawn on the page: the recorder's e-mail mask is off (the
// fixture's addresses are example.com and the blended one is the evidence) and its click ring is hidden.
//
//   fixture: docs/fixtures/pilot-demo (two disposable scratch orgs, aliases dsrc and dtgt)
//   REC_SCREEN=1 SFTK_HEADED=1 SFTK_EXT=dist/store-staging SFTK_WINDOW=1600,987 REC_DIR=dist/video/pilot120/takes \
//     DEMO_PROFILES=<pilot-profile.json> node scripts/dev/headless-studio.mjs scripts/dev/video/pilot-120.mjs
import { join, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { makeRecorder } from './recorder.mjs';

const J = JSON.stringify;
const NAME = 'Northwind Demo';
const q = (o, soql) => JSON.parse(execFileSync('sf', ['data', 'query', '-o', o, '-q', `"${soql}"`, '--json'], { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'ignore'] })).result.records;

export default async function (h) {
  const only = String(process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
  const want = id => !only.length || only.includes(id);
  const base = resolve(process.env.REC_DIR || 'dist/video/pilot120/takes');
  const rec = makeRecorder(h, base, { voice: false, viewport: { width: 1600, height: 900, scale: 1.2 } });
  rec.mask = async () => {}; rec.remask = async () => {}; rec.maskIn = async () => {};
  const SHOTS = process.env.SHOTS || '';
  const dark = () => h.eval("chrome.storage.local.set({ sftk_dark: true, ds_dark_mode: true, sftk_oled: false })");
  const quiet = () => h.eval(`(() => { if (!document.querySelector('#sftkPilotQuiet')) { const s = document.createElement('style'); s.id = 'sftkPilotQuiet'; s.textContent = '[data-sftk-demo-ring]{display:none!important}'; document.documentElement.appendChild(s); } return true; })()`).catch(() => {});
  let marks = [];
  const rectOf = sel => h.eval(`(() => { const el = document.querySelector(${J(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
  const mark = async (name, sel, hold = 0) => {
    const v = JSON.parse(await h.eval('JSON.stringify({ vw: innerWidth, vh: innerHeight, ow: outerWidth, oh: outerHeight })'));
    const rect = !sel ? null : typeof sel === 'object' ? sel : (await rectOf(sel)) || (await deepRect(sel));
    marks.push({ name, t: Date.now() - rec.state.t0, rect, ...v });
    h.log('MARK', name, J(rect));
    if (SHOTS) { try { await h.shot(join(SHOTS, `m-${String(marks.length).padStart(2, '0')}-${name}.png`)); } catch (_) {} }
    if (hold) await h.sleep(hold);
  };
  // Salesforce's own pages keep their controls inside shadow roots: found by walking them, pressed with a real mouse event
  const DQ = `(function dq(sel, root) { root = root || document; const el = root.querySelector(sel); if (el) return el; for (const n of root.querySelectorAll('*')) { if (n.shadowRoot) { const r = dq(sel, n.shadowRoot); if (r) return r; } } return null; })`;
  const deepHas = sel => h.eval(`!!${DQ}(${J(sel)})`);
  const deepRect = sel => h.eval(`(() => { const el = ${DQ}(${J(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
  const deepClick = async (sel, after = 700) => {
    const r = await h.eval(`(() => { const el = ${DQ}(${J(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); document.querySelectorAll('[data-pilot-proxy]').forEach(x => x.remove()); const d = document.createElement('div'); d.setAttribute('data-pilot-proxy', '1'); d.style.cssText = 'position:fixed;pointer-events:none;opacity:0;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px'; document.body.appendChild(d); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!r) { h.log('deep click: no element for', sel); return false; }
    await rec.point('[data-pilot-proxy]', 800);
    await h.eval(`document.querySelectorAll('[data-pilot-proxy]').forEach(x => x.remove())`);
    for (const type of ['mousePressed', 'mouseReleased']) await h.cdp('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await h.sleep(after);
    return true;
  };
  const closeDialog = async () => {
    await tag(`[...document.querySelectorAll('#dsModalBox button')].find(b => b.offsetParent && b.textContent.trim() === 'Close')`, 'data-pilot-close');
    await rec.click('[data-pilot-close]', 1500);
  };
  const order = [];
  const take = async (id, fn) => {
    if (!want(id)) return;
    marks = [];
    try {
      await rec.begin(join(base, id)); await quiet();
      await fn();
      await h.sleep(1200);
      const m = await rec.end({ id, title: id });
      writeFileSync(join(base, id, 'marks.json'), J(marks));
      order.push(id);
      h.log(`RECORDED ${id}: ${Math.round((m.length || 0) / 1000)} s, ${marks.length} marks`);
    } catch (e) {
      h.log(`TAKE FAILED ${id}:`, (e && e.stack) || e);
      try { await rec.end({ id, title: id }); writeFileSync(join(base, id, 'marks.json'), J(marks)); } catch (_) {}
      throw e;
    }
  };
  const vis = sel => h.eval(`(() => { const b = document.querySelector(${J(sel)}); return !!(b && b.offsetParent); })()`);
  // a confirmation: every box that needs a tick gets a real click, then the dialog's own button
  const confirm = async () => {
    await h.waitFor(`(() => { const b = document.querySelector('#sftkConfirmGo'); return !!(b && b.offsetParent); })()`, 30000, 300);
    await h.sleep(900);
    for (let i = 0; i < 4; i++) {
      const left = await h.eval(`(() => { let box = document.querySelector('#sftkConfirmGo'); let cb = null; while (box && !cb) { box = box.parentElement; cb = box && [...box.querySelectorAll('input[type=checkbox]')].find(c => !c.checked && c.offsetParent); } document.querySelectorAll('[data-demo-tick]').forEach(x => x.removeAttribute('data-demo-tick')); if (!cb) return false; cb.setAttribute('data-demo-tick', '1'); return true; })()`);
      if (!left) break;
      await rec.click('[data-demo-tick]', 400);
    }
    await rec.click('#sftkConfirmGo', 500);
  };
  const runEnd = async () => {
    for (let i = 0; i < 120; i++) { await h.sleep(2000); if (await vis('#sftkConfirmGo')) await confirm(); if (!(await h.eval('!!window._sftkRunActive')) && i > 1) break; }
    await h.sleep(3500);
  };
  const selected = () => h.eval(`(() => { const b = document.querySelector('#dsRecProbeBtn, #dsRecRunBtn'); return (document.querySelector('#dsDepRescanAll')?.innerText || '') + ' | ' + (b ? b.innerText : ''); })()`);
  const tag = (js, attr) => h.eval(`(() => { document.querySelectorAll('[${attr}]').forEach(x => x.removeAttribute('${attr}')); const el = (${js}); if (!el) return false; el.setAttribute('${attr}', '1'); return true; })()`);
  const openDeployment = async () => {
    const id = await h.eval(`_profiles.find(p => p.name === ${J(NAME)})?.id`);
    if (!id) throw new Error('the demo deployment is not there');
    await h.eval(`window.runProfile(${J(id)})`);
    await h.waitFor("!!document.querySelector('.ds-dep-plan') && !document.querySelector('#dsDepRefresh')?.disabled", 600000, 1500);
    await h.sleep(4000); await quiet();
  };
  const main = () => h.session;
  const toTab = async sess => { h.session = sess; await h.cdp('Page.bringToFront', {}, sess).catch(() => {}); await h.sleep(700); await rec.resume(); await quiet(); };

  // A recorded screen shows whatever window is in front. Windows does not let a new window take the front while the
  // owner types elsewhere (take 1, 2026-12-30, recorded another app for six minutes), so this harness's own Chrome
  // window is made topmost, and the window under the middle of the recorded area is checked to be that Chrome.
  const front = () => {
    if (!rec.screen) return 'not a screen take';
    const ps = `
Add-Type -Namespace W -Name U -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct P { public int x; public int y; } [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(P p); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][W.U]::SetProcessDPIAware()
$b = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*sftk-headless-${process.pid}*' -and $_.CommandLine -notlike '*--type=*' } | Select-Object -First 1
if (-not $b) { 'NO CHROME'; exit }
$h = (Get-Process -Id $b.ProcessId).MainWindowHandle
if ($h -eq 0) { 'NO WINDOW'; exit }
[void][W.U]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x43)
Start-Sleep -Milliseconds 600
$p = New-Object W.U+P; $p.x = 1200; $p.y = 800
$top = [W.U]::GetAncestor([W.U]::WindowFromPoint($p), 2)
$procId = 0; [void][W.U]::GetWindowThreadProcessId($top, [ref]$procId)
if ($top -eq $h) { 'OK' } else { 'COVERED by ' + (Get-Process -Id $procId).ProcessName }
`;
    try { return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], { input: ps, encoding: 'utf8' }).trim().split(/\r?\n/).pop(); }
    catch (e) { return 'check failed: ' + String((e && e.message) || e).slice(0, 200); }
  };
  // ── before the camera: both orgs signed in, the deployment imported, no blending policy on it ──
  // Salesforce asks to show notifications on a record page: a browser bubble over the record (take 2, 2026-12-30).
  try { await h.cdp('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'denied' }); } catch (e) { h.log('notifications permission:', String(e.message || e).slice(0, 120)); }
  await h.login('dsrc'); await h.login('dtgt');
  const studioTab = h.session, srcTab = h.orgTabs.dsrc, tgtTab = h.orgTabs.dtgt, srcOrigin = h.orgUrls[0], tgtOrigin = h.orgUrls[1];
  await h.studio(''); await dark(); await h.sleep(300);
  if (want('story')) {
    await h.eval(`(async () => { _profiles = _profiles.filter(p => p.name !== ${J(NAME)}); await storageSaveProfiles(); return true; })()`);
    await h.importProfiles(process.env.DEMO_PROFILES);
  }
  const srcCon = q('dsrc', "SELECT Id, Department FROM Contact WHERE Demo_Key__c='NW-C-001'")[0];
  if (!srcCon) throw new Error('the source has no Alex Rivera — run seed-source.apex');
  // the source record page is loaded now, so the camera only has to bring its tab forward
  h.session = srcTab; await h.cdp('Page.bringToFront', {}, srcTab).catch(() => {});
  await h.navigate(`${srcOrigin}/lightning/r/Contact/${srcCon.Id}/view`);
  await h.waitFor(`!!${DQ}('button[name="Edit"]')`, 120000, 1000).catch(e => h.log('source record page:', e.message));
  await h.sleep(3000);
  h.session = studioTab; await h.cdp('Page.bringToFront', {}, studioTab).catch(() => {});

  // ── ONE take, start to finish: the edit cuts it by its marks ──
  { const f = front(); h.log('WINDOW IN FRONT:', f); if (rec.screen && f !== 'OK') throw new Error('the recorded area does not show this Chrome window: ' + f); }
  await take('story', async () => {
    await h.studio(''); await rec.resume(); await quiet(); await h.sleep(1800);
    // 1. two orgs
    await mark('orgs', { x: 0, y: 0, w: 1600, h: 900 }, 5500);
    await openDeployment();
    await h.eval('window.scrollTo(0, 0)'); await h.sleep(600);
    await mark('deployment', { x: 0, y: 0, w: 1600, h: 900 }, 8500);
    // 2. one update, one insert
    await rec.scrollTo('.ds-dep-plan', 'start');
    await rec.click('.ds-dep-objlink[data-dep-obj=""]', 2500);
    if (await vis('.ds-dep-tabs [data-dep-tab="chg"]')) await rec.click('.ds-dep-tabs [data-dep-tab="chg"]', 1800);
    await rec.scrollTo('.ds-dep-tabs', 'center');
    await mark('account-row', '.ds-dep-tabs', 1500);
    await rec.click('[data-dep-fields]', 2500);
    await h.waitFor(`/differs/.test(document.querySelector('#dsModalBox')?.innerText || '')`, 30000, 400);
    await tag(`[...document.querySelectorAll('#dsModalBox tr, #dsModalBox .ds-ve-row')].find(r => /Account Phone/.test(r.innerText) && /differs/.test(r.innerText))`, 'data-pilot-phone');
    await rec.point('[data-pilot-phone]', 900);
    await mark('phone-differs', '[data-pilot-phone]', 6500);
    await closeDialog();
    await rec.click('.ds-dep-objlink[data-dep-obj="0"]', 2500);
    if (await vis('.ds-dep-tabs [data-dep-tab="ins"]')) await rec.click('.ds-dep-tabs [data-dep-tab="ins"]', 1800);
    await rec.scrollTo('.ds-dep-tabs', 'center');
    await rec.point('[data-dep-vals]', 900);
    await mark('contact-new', '.ds-dep-tabs', 5000);
    await rec.scrollTo('#dsDepTickAll', 'center');
    await rec.click('#dsDepTickAll', 1500);
    await h.sleep(1500);
    await mark('ticked', '.ds-dep-plan', 5500);
    h.log('SELECTED', await selected());
    // 3. blend the e-mail, keep the rule on
    await rec.scrollTo('#dsDepPiiSel', 'center');
    await rec.click('#dsDepPiiSel', 1200);
    await h.waitFor("!!document.querySelector('#dsModalBox #dsPiiSugApply')", 300000, 500);
    await h.waitFor("![...document.querySelectorAll('#dsModalBox [data-pii-prev] .ds-pii-prev-none')].some(x => x.textContent.trim() === '…')", 120000, 500).catch(() => {});
    await h.sleep(1200);
    // only the e-mail is blended in this story: the other suggestions are unticked (off camera: the edit starts after)
    await h.eval(`(() => { for (const cb of document.querySelectorAll('#dsModalBox [data-pii-key]')) { const w = cb.dataset.piiKey === 'Contact.Email'; if (cb.checked !== w && !cb.disabled) cb.click(); } const e = document.querySelector('#dsModalBox [data-pii-key="Contact.Email"]'); (e.closest('.ds-pii-sug-row') || e.parentElement).setAttribute('data-pilot-email', '1'); e.scrollIntoView({ block: 'center' }); return true; })()`);
    await h.sleep(900);
    await rec.point('[data-pilot-email]', 900);
    await mark('blend-email', '[data-pilot-email]', 6000);
    await rec.scrollTo('#dsPiiSugApply', 'center');
    await rec.click('#dsPiiSugApply', 900);
    await h.waitFor("(() => { const b = document.querySelector('#dsModalBox #dsPiiSugApply'); return !b || !b.offsetParent; })()", 60000, 300);
    await h.sleep(1200);
    h.log('POLICY', await h.eval(`JSON.stringify((_reconcileProfile || {}).piiPolicy || null)`));
    if (await vis('.ds-dep-pii-chip')) { await rec.scrollTo('.ds-dep-pii-chip', 'center'); await rec.point('.ds-dep-pii-chip', 900); await mark('blend-chip', '.ds-dep-pii-chip', 2500); }
    await h.eval(`(() => { const d = document.querySelector('#dsDepPausePanel details'); if (d) d.open = true; return true; })()`);
    await rec.scrollTo('#dsDepPausePanel', 'start');
    if (await vis('#dsDepPausePanel [data-pause-tab="Contact"]')) await rec.click('#dsDepPausePanel [data-pause-tab="Contact"]', 1200);
    await mark('rule-on', '#dsDepPausePanel', 6000);
    await rec.scrollTo('#dsRecProbeBtn', 'center');
    await rec.point('#dsRecProbeBtn', 900);
    await mark('dry1-button', '#dsRecProbeBtn', 800);
    await rec.click('#dsRecProbeBtn', 700);
    await confirm();
    await mark('dry1-running', null, 0);
    await runEnd();
    // 4. why did Alex fail?
    await rec.scrollTo('.ds-prog-verdict', 'start');
    await mark('dry1-result', '.ds-prog-verdict', 6000);
    h.log('DRY1', (await h.text('.ds-prog-verdict')).replace(/\s+/g, ' ').slice(0, 300));
    await tag(`[...document.querySelectorAll('.ds-prog-verdict *')].filter(e => /would be refused by a validation rule/.test(e.innerText || '') && /Record:/.test(e.innerText || '')).pop()`, 'data-pilot-why');
    await rec.scrollTo('[data-pilot-why]', 'center');
    await rec.point('[data-pilot-why]', 900);
    await mark('why', '[data-pilot-why]', 10500);
    // the record itself: its Department is empty
    await rec.scrollTo('.ds-dep-tabs', 'center');
    await rec.click('[data-dep-vals]', 2000);
    await h.waitFor("!!document.querySelector('#dsVeFilter')", 30000, 300);
    await rec.type('#dsVeFilter', 'Department', 60);
    await h.sleep(900);
    await tag(`[...document.querySelectorAll('#dsModalBox tr, #dsModalBox .ds-ve-row')].find(r => /Department/.test(r.innerText) && r.querySelector('input, .ds-ve-in'))`, 'data-pilot-dept');
    await rec.point('[data-pilot-dept]', 900);
    await mark('dept-empty', '[data-pilot-dept]', 7000);
    await closeDialog();
    // 5. the fix, in the source org
    await toTab(srcTab);
    await mark('src-record', { x: 0, y: 0, w: 1600, h: 900 }, 2500);
    if (!(await deepClick('button[name="Edit"]', 1500))) await h.navigate(`${srcOrigin}/lightning/r/Contact/${srcCon.Id}/edit`);
    await h.waitFor(`!!${DQ}('input[name="Department"]')`, 90000, 700);
    await h.sleep(1500); await quiet();
    await deepClick('input[name="Department"]', 600);
    await mark('src-edit', 'input[name="Department"]', 1200);
    for (const ch of 'Support') { await h.cdp('Input.insertText', { text: ch }); await h.sleep(110); }
    await mark('src-typed', 'input[name="Department"]', 3500);
    await deepClick('button[name="SaveEdit"]', 600);
    await mark('src-save', null, 0);
    await h.waitFor(`!${DQ}('button[name="SaveEdit"]')`, 60000, 500).catch(e => h.log('save:', e.message));
    await h.sleep(2500);
    await mark('src-saved', { x: 0, y: 0, w: 1600, h: 900 }, 3000);
    const after = q('dsrc', "SELECT Department FROM Contact WHERE Demo_Key__c='NW-C-001'")[0];
    h.log('SOURCE DEPARTMENT', J(after && after.Department));
    if (!after || after.Department !== 'Support') throw new Error('the source record was not saved with Department = Support');
    // 6. back in the toolkit: rescan, the same selection, the check again
    await toTab(studioTab);
    await rec.scrollTo('#dsDepRescanAll', 'center');
    h.log('SELECTED BEFORE RESCAN', await selected());
    await rec.point('#dsDepRescanAll', 900);
    await mark('rescan', '#dsDepRescanAll', 600);
    await rec.click('#dsDepRescanAll', 1500);
    await h.waitFor("!document.querySelector('#dsDepRefresh')?.disabled && ![...document.querySelectorAll('[data-dep-scan]')].some(b => b.disabled)", 600000, 1500);
    await h.sleep(3500);
    h.log('SELECTED AFTER RESCAN', await selected());
    await mark('rescanned', '.ds-dep-plan', 1500);
    await rec.scrollTo('#dsRecProbeBtn', 'center');
    await rec.click('#dsRecProbeBtn', 700);
    await confirm();
    await mark('dry2-running', null, 0);
    await runEnd();
    await rec.scrollTo('.ds-prog-verdict', 'start');
    await mark('dry2-result', '.ds-prog-verdict', 8000);
    const dry2 = (await h.text('.ds-prog-verdict')).replace(/\s+/g, ' ');
    h.log('DRY2', dry2.slice(0, 300));
    if (/refused/.test(dry2.slice(0, 120)) && !/0 refused/.test(dry2.slice(0, 120))) throw new Error('the second dry run still refuses a record — not the take');
    // 7. the same selection, for real
    await rec.scrollTo('#dsRecRunBtn', 'center');
    await rec.point('#dsRecRunBtn', 900);
    await mark('deploy-button', '#dsRecRunBtn', 600);
    await rec.click('#dsRecRunBtn', 800);
    await h.waitFor(`(() => { const b = document.querySelector('#sftkConfirmGo'); return !!(b && b.offsetParent); })()`, 30000, 300);
    await h.sleep(700);
    await tag(`(() => { let b = document.querySelector('#sftkConfirmGo'); while (b && b.parentElement && b.getBoundingClientRect().height < 160) b = b.parentElement; return b; })()`, 'data-pilot-plan');
    await mark('deploy-plan', '[data-pilot-plan]', 4500);
    await confirm();
    await mark('deploy-running', null, 0);
    await runEnd();
    await rec.scrollTo('.ds-prog-verdict', 'start');
    await mark('run-result', '.ds-prog-verdict', 5000);
    const run = (await h.text('.ds-prog-verdict')).replace(/\s+/g, ' ');
    h.log('RUN', run.slice(0, 900));
    if (await vis('.ds-hist-drycmp')) { await h.eval(`document.querySelector('.ds-hist-drycmp').open = true`); await rec.scrollTo('.ds-hist-drycmp', 'center'); await rec.point('.ds-hist-drycmp summary', 900); await mark('prediction-actual', '.ds-hist-drycmp', 6500); }
    // 8. the evidence in the target org
    const t = q('dtgt', "SELECT Id, Name, Email, Department, Account.Name, Account.Phone FROM Contact WHERE Demo_Key__c='NW-C-001'");
    h.log('TARGET CONTACT', J(t.map(r => ({ Name: r.Name, Email: r.Email, Department: r.Department, Account: r.Account && r.Account.Name, Phone: r.Account && r.Account.Phone }))));
    if (!t.length) throw new Error('the target has no Alex Rivera after the run');
    h.session = tgtTab; await h.cdp('Page.bringToFront', {}, tgtTab).catch(() => {});
    await mark('tgt-loading', null, 0);
    await h.navigate(`${tgtOrigin}/lightning/r/Contact/${t[0].Id}/view`);
    await h.waitFor(`!!${DQ}('button[name="Edit"]')`, 120000, 1000).catch(e => h.log('target record page:', e.message));
    await h.sleep(4500); await rec.resume(); await quiet();
    await mark('tgt-record', (await deepRect('records-highlights2')) || { x: 0, y: 150, w: 1060, h: 170 }, 8000);
    // History, and what a rollback would take back (not confirmed)
    await toTab(studioTab);
    await rec.click('#sftkFeedBtn', 1200);
    await h.waitFor("document.querySelectorAll('#sftkFeedList [data-dsaction]').length > 0", 20000, 400);
    await h.sleep(1200);
    await mark('history', '#sftkFeedList', 4500);
    await rec.click('#sftkFeedList [data-dsaction="rollbackRun"]:not([disabled])', 800);
    await h.waitFor("!!document.querySelector('#dsRbGo') || !!document.querySelector('.ds-rec-card-bad')", 300000, 1000);
    await h.sleep(1500);
    await h.eval('window.scrollTo(0, 0)'); await h.sleep(700);
    await rec.point('#dsRbGo', 900);
    await mark('rollback-preview', { x: 0, y: 0, w: 1600, h: 900 }, 8000);
    h.log('ROLLBACK PREVIEW', await h.eval(`(document.querySelector('#dsRbGo')?.parentElement?.innerText || '').replace(/\\s+/g, ' ').slice(0, 300)`));
    // left unconfirmed
    { const f = front(); h.log('WINDOW IN FRONT AT THE END:', f); if (rec.screen && f !== 'OK') throw new Error('another window covered the recorded area during the take: ' + f); }
  });
  writeFileSync(join(base, 'order.json'), J(order));
  h.log('ORDER:', J(order));
  h.log('ALL DONE');
}
