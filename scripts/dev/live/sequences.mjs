// Live: 🔗 Sequences — a two-step sequence of fixture deployments (Leads, then Campaigns —
// CampaignMember needs the Leads first), trailheads5 → trailheads4: the run confirmation,
// the run itself, the result. Then CLI-verify the target. Reset the target afterwards with
// cleanup.apex + seed-target.apex (docs/fixtures/complex-deployment/README.md).
//   STEPS="SFTK CX — Leads,SFTK CX — Campaigns"   profile names, in order
//   SCAN_ONLY=1   stop at the confirmation (nothing written)
import { orgUrl, orgKey } from './_orgs.mjs';   // the orgs by sf alias — the trailheads trials are gone (2026-11-15)
const dump = async (h, sel, n = 2500) => (await h.eval(`(document.querySelector(${JSON.stringify(sel)})?.innerText || '')`)).slice(0, n).split(String.fromCharCode(10)).map(x => x.trim()).filter(Boolean).join(' | ');
export default async function (h) {
  await h.login('npc'); await h.login('npc2');
  await h.studio(''); await h.watchErrors();
  await h.importProfiles('docs/fixtures/complex-deployment/profiles.json');
  const names = (process.env.STEPS || 'SFTK CX — Leads,SFTK CX — Campaigns').split(',').map(x => x.trim());
  const made = await h.eval(`(async () => { const ids = ${JSON.stringify(names)}.map(n => _profiles.find(p => p.name === n)?.id); if (ids.some(x => !x)) return 'missing profile: ' + JSON.stringify(ids); const seq = { id: 'seq_live_' + Date.now(), name: 'SFTK CX live sequence', sourceOrg: 'https://trailheads5.my.salesforce.com', targetOrg: 'https://trailheads4.my.salesforce.com', steps: ids, createdAt: new Date().toISOString() }; _sequences = (_sequences || []).filter(s => s.name !== seq.name); _sequences.push(seq); await storageSaveSequences(); if (typeof renderProfiles === 'function') renderProfiles(); return seq.id; })()`);
  h.log('sequence:', made);
  if (!String(made).startsWith('seq_')) return;
  await h.eval(`document.querySelector('[data-view="profiles"]')?.click()`);
  await h.waitFor(`!!document.querySelector('[data-seq-run="${made}"]')`, 60000, 500); await h.sleep(500);
  h.log('card:', await h.eval(`document.querySelector('[data-seq-run="${made}"]')?.closest('.ds-seq-card, [class*=seq]')?.innerText.replace(/\\s+/g, ' ').slice(0, 300)`));
  h.log('run button:', await h.eval(`(() => { const b = document.querySelector('[data-seq-run="${made}"]'); return b.textContent.trim() + (b.disabled ? ' (off)' : ''); })()`));
  // GUARD=1: mark the target as 🛑 guarded-as-production first, so the typed-name step must appear
  if (process.env.GUARD === '1') {
    h.log('guard:', await h.eval(`(async () => { const u = ${JSON.stringify(orgUrl('npc2'))}; _orgs[u] = { ...(_orgs[u] || {}), guardAsProd: true }; await storageSaveOrgs(); return 'guarded ' + u; })()`));
  }
  await h.eval(`document.querySelector('[data-seq-run="${made}"]').click()`);
  await h.waitFor("!!document.querySelector('#sftkConfirmGo') || !!document.querySelector('#seqRunBody')", 60000, 500);
  await h.sleep(500);
  const gate = await h.eval(`!!document.querySelector('#sftkConfirmGo')`);
  h.log('CONFIRM shown:', gate, '|', await dump(h, '#dsModalBox', 1500));
  if (!gate) { h.log('❌ NO CONFIRMATION — the run started on the click'); return; }
  h.log('Go before ack:', await h.eval(`document.querySelector('#sftkConfirmGo')?.disabled ? 'disabled' : 'ENABLED'`));
  await h.shot(h.shots + '/seq-confirm.png');
  if (process.env.SCAN_ONLY === '1' && process.env.GUARD !== '1') { await h.eval(`document.querySelector('#sftkConfirmCancel')?.click()`); h.log('SCAN_ONLY — cancelled'); return; }
  await h.eval(`(() => { const a = document.querySelector('#sftkConfirmAck'); a.checked = true; a.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await h.sleep(300);
  h.log('Go after ack:', await h.eval(`document.querySelector('#sftkConfirmGo')?.disabled ? 'disabled' : 'enabled'`));
  await h.eval(`document.querySelector('#sftkConfirmGo')?.click()`);
  await h.sleep(800);
  if (await h.eval(`!!document.querySelector('#sftkConfirmProd')`)) {
    h.log('TYPED GATE:', await dump(h, '#dsModalBox', 500));
    h.log('Proceed before typing:', await h.eval(`document.querySelector('#sftkConfirmProdGo')?.disabled ? 'disabled' : 'ENABLED'`));
    await h.eval(`(() => { const i = document.querySelector('#sftkConfirmProd'); i.value = 'wrong name'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    h.log('Proceed after a wrong name:', await h.eval(`document.querySelector('#sftkConfirmProdGo')?.disabled ? 'disabled' : 'ENABLED'`));
    if (process.env.TYPE_IT !== '1') { await h.eval(`document.querySelector('#sftkConfirmProdCancel')?.click()`); h.log('cancelled at the typed gate (TYPE_IT not set)'); return; }
    await h.eval(`(() => { const i = document.querySelector('#sftkConfirmProd'); i.value = i.placeholder; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    h.log('Proceed after the right name:', await h.eval(`document.querySelector('#sftkConfirmProdGo')?.disabled ? 'disabled' : 'enabled'`));
    await h.eval(`document.querySelector('#sftkConfirmProdGo')?.click()`);
  } else if (process.env.GUARD === '1') { h.log('❌ NO TYPED GATE although the target is guarded'); return; }
  await h.waitFor("!!document.querySelector('#seqRunClose') && !document.querySelector('#seqRunClose')?.disabled", 900000, 2000);
  await h.sleep(1000);
  h.log('RUN LOG:', await dump(h, '#dsSeqRunLog', 3000));
  h.log('RESULT:', await dump(h, '#seqRunBody', 1500));
  await h.shot(h.shots + '/seq-result.png');
  await h.eval(`document.querySelector('#seqRunClose')?.click()`); await h.sleep(500);
  await h.eval(`navigateToView('history')`); await h.sleep(1500);
  h.log('HISTORY newest:', await dump(h, '.ds-history-card, .ds-history-item', 600));
  if (process.env.ROLLBACK !== '1') return;
  // ↩ Roll back sequence — the newest History entry (same session: History lives in the profile's storage)
  await h.waitFor("!!document.querySelector('[data-dsaction=\"rollbackRun\"]:not([disabled])')", 20000, 500);
  await h.eval(`document.querySelector('[data-dsaction="rollbackRun"]:not([disabled])').click()`);
  // Roll back is a page: the plan is ready when Go exists, or the page says what is wrong (retry-and-rollback.mjs)
  await h.waitFor("!!document.querySelector('#dsRbGo') || !!document.querySelector('.ds-rec-card-bad')", 300000, 1000);
  await h.sleep(1000);
  h.log('ROLLBACK PAGE:', await dump(h, '.ds-dep-plan', 4000));
  h.log('force boxes ticked:', await h.eval(`(() => { let n = 0; document.querySelectorAll('[data-rb-pick^="force|"]').forEach(c => { if (!c.checked) { c.click(); n++; } }); return n; })()`));
  if (!(await h.eval(`!!document.querySelector('#dsRbGo') && !document.querySelector('#dsRbGo').disabled`))) throw new Error('Roll back cannot start: its Go button is missing or disabled');
  const rbBefore = await h.eval(`_history.filter(x => x.kind === 'rollback').length`);
  await h.eval(`document.querySelector('#dsRbGo').click()`);
  await h.waitFor("!!document.querySelector('#sftkConfirmGo')", 20000, 300); await h.sleep(300);
  await h.eval(`(() => { const a = document.querySelector('#sftkConfirmAck'); if (a && !a.checked) a.click(); return true; })()`); await h.sleep(300);
  await h.eval(`document.querySelector('#sftkConfirmGo').click()`); await h.sleep(500);
  if (await h.eval(`!!document.querySelector('#sftkConfirmProd')`)) {
    await h.eval(`(() => { const i = document.querySelector('#sftkConfirmProd'); i.value = i.placeholder; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await h.sleep(300);
    await h.eval(`document.querySelector('#sftkConfirmProdGo').click()`);
  }
  await h.waitFor(`_history.filter(x => x.kind === 'rollback').length > ${rbBefore}`, 600000, 1000);
  await h.sleep(2000);
  await h.shot(h.shots + '/seq-rollback.png');
  await h.eval(`(() => { if (typeof closeModal === 'function') closeModal(); return true; })()`); await h.sleep(500);
  await h.eval(`navigateToView('history')`); await h.sleep(1500);
  h.log('HISTORY after rollback:', await dump(h, '.ds-history-card, .ds-history-item', 700));
}
