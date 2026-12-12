// Live: the dependency tools of the Flows list on the fixture tree SFTK_Dep_Test_Account_Trigger → L1 → L2 → L3 → L4
// (docs/fixtures/dep-test-flows): the tree card of the trigger, 🧨 blast radius, ⛓ chain, the "What uses…" search,
// ⬇ Export — all read-only. With DELETE=1: tick L4 on the list → 🗑 Delete → the parents modal (L3 calls L4)
// → CHOICE=cancel|ignore|parents → the final confirmation → result toast, then CLI-verify.
//   ROOT=SFTK_Dep_Test_Account_Trigger  LEAF=SFTK_Dep_Test_L4  SEARCH=SFTK_Dep_Test_L4
// The Dependencies section (its tree, right-click menu and own search) left the Flows page on 2026-11-22; this script
// was rewritten for the list on 2026-12-11 and has NOT been run since: check its selectors on the first run.
const dump = async (h, sel, n = 2500) => (await h.eval(`(document.querySelector(${JSON.stringify(sel)})?.innerText || '')`)).slice(0, n).split(String.fromCharCode(10)).map(x => x.trim()).filter(Boolean).join(' | ');
// the list's group of a flow, found by API name (a group carries its label); page-side source of a function
const GROUP = `(api => { const label = Object.keys(flowGroups).find(l => (flowGroups[l][0] || {}).ApiName === api); return label ? [...document.querySelectorAll('.flow-group')].find(g => g.dataset.label === label) : null; })`;
// the 🧨 / ⛓ button on a flow's row (the two panels the old view opened on a right-click)
const tool = (h, api, glyph) => h.eval(`(() => { const g = ${GROUP}(${JSON.stringify(api)}); if (!g) return 'no row'; const b = [...g.querySelectorAll('.flow-dep-btn')].find(b => b.textContent.trim() === ${JSON.stringify(glyph)}); if (!b) return 'no button'; b.click(); return 'clicked'; })()`);
export default async function (h) {
  await h.login('npc');
  await h.popup('flows');
  await h.watchErrors();
  await h.waitFor("document.querySelectorAll('.flow-group').length > 0", 240000, 1000);
  // above 150 flow versions the scan waits for its button; the list's markers, trees and panels read the scan
  await h.sleep(2500);
  await h.eval("(() => { const b = [...document.querySelectorAll('button')].find(b => /Scan dependencies/.test(b.textContent)); if (b) b.click(); return !!b; })()");
  await h.waitFor("metadataScanState === 'done'", 300000, 1000);
  await h.sleep(1500);
  const ROOT = process.env.ROOT || 'SFTK_Dep_Test_Account_Trigger', LEAF = process.env.LEAF || 'SFTK_Dep_Test_L4';
  h.log('flows on the list:', await h.eval(`document.querySelectorAll('.flow-group').length`), 'section gone:', await h.eval("!document.getElementById('flowDepsFold') && !document.getElementById('depTreeContainer')"));
  // the fixture tree: the card that holds the trigger lists the whole chain
  const chain = await h.eval(`(() => { const g = ${GROUP}(${JSON.stringify(ROOT)}); if (!g) return 'ROOT NOT FOUND'; const box = g.closest('.flow-treebox'); return box ? [...box.querySelectorAll('.flow-group')].map(x => x.dataset.label) : 'the trigger is not in a tree card'; })()`);
  h.log('TREE:', JSON.stringify(chain));
  await h.eval(`(() => { ${GROUP}(${JSON.stringify(ROOT)})?.scrollIntoView({ block: 'center' }); return true; })()`); await h.sleep(300);
  await h.shot(h.shots + '/dep-tree.png');
  // 🧨 blast radius of the trigger
  h.log('blast:', await tool(h, ROOT, '🧨'));
  await h.waitFor("!!document.querySelector('.dep-blast-panel')", 30000, 300); await h.sleep(800);
  h.log('BLAST:', await dump(h, '.dep-blast-panel', 1800));
  await h.shot(h.shots + '/dep-blast.png');
  await h.eval(`document.querySelector('.dep-blast-close')?.click()`);
  // ⛓ chain of L2 (up and down)
  h.log('chain:', await tool(h, 'SFTK_Dep_Test_L2', '⛓'));
  await h.waitFor("!!document.querySelector('.dep-chain-panel')", 30000, 300); await h.sleep(800);
  h.log('CHAIN L2:', await dump(h, '.dep-chain-panel', 1800));
  await h.shot(h.shots + '/dep-chain.png');
  await h.eval(`document.querySelector('.dep-blast-close')?.click()`);
  // 🔎 What uses… narrows the list
  const uses = async term => { await h.eval(`(() => { const i = document.querySelector('#flowUsesInput'); i.value = ${JSON.stringify(term)}; document.querySelector('#flowUsesGo').click(); return true; })()`); await h.waitFor("!!document.querySelector('#flowUsesNote')?.innerText", 30000, 300); await h.sleep(500);
    h.log('SEARCH', JSON.stringify(term) + ':', await dump(h, '#flowUsesNote', 600), '| rows:', await h.eval("[...document.querySelectorAll('.flow-group')].filter(g => g.querySelector('.flow-uses-count')).map(g => g.dataset.label + ' ' + g.querySelector('.flow-uses-count').textContent).join(' | ')")); };
  await uses(process.env.SEARCH || LEAF);
  await uses('Account');
  await h.eval("document.querySelector('#flowUsesClear')?.click()"); await h.sleep(500);
  // ⬇ Export — headless has no download sink; the status text is what we can read
  await h.eval(`document.querySelector('#flowExportBtn')?.click()`); await h.sleep(2500);
  h.log('EXPORT status:', await dump(h, '#flowExportStatus', 400));
  if (process.env.DELETE !== '1') return;

  // ── delete L4: every version of it ticked on the list ──
  h.log('select for deletion:', await h.eval(`(() => { const g = ${GROUP}(${JSON.stringify(LEAF)}); const cb = g && g.querySelector('.flow-group-checkbox'); if (!cb) return 'no row'; if (!cb.checked) cb.click(); return 'ticked'; })()`));
  await h.sleep(1500);
  h.log('selection summary:', await dump(h, '#selectionSummary, .selection-summary, #actionBar', 300));
  h.log('delete button:', await h.eval(`(() => { const b = document.querySelector('#deleteBtn'); return b ? b.textContent.trim() + (b.disabled ? ' (off)' : '') : null; })()`));
  await h.eval(`document.querySelector('#deleteBtn')?.click()`);
  const choice = (process.env.CHOICE || 'cancel').toLowerCase();
  // up to four modals: scan-before-delete, interviews, parents, the final confirmation
  for (let i = 0; i < 6; i++) {
    await h.sleep(1500);
    const m = await h.eval(`(() => { const o = document.querySelector('#modalOverlay'); const box = document.querySelector('#modalBox'); const vis = o && getComputedStyle(o).display !== 'none'; const go = document.querySelector('#sftkConfirmGo'); return { modal: vis ? (box?.innerText || '').replace(/\\s+/g, ' ').slice(0, 1200) : '', buttons: vis ? [...box.querySelectorAll('button')].map(b => (b.id || b.className) + ':' + b.textContent.trim() + (b.disabled ? '(off)' : '')) : [], final: !!go }; })()`);
    if (!m.modal && !m.final) { h.log('no modal open (', i, ')'); if (i >= 2) break; continue; }
    if (m.final) {
      h.log('FINAL CONFIRM:', await h.eval(`(document.querySelector('#sftkConfirmGo')?.closest('.sftk-confirm, [class*=confirm]')?.innerText || document.body.innerText).replace(/\\s+/g, ' ').slice(0, 900)`));
      if (choice === 'cancel') { await h.eval(`(() => { const c = [...document.querySelectorAll('button')].find(b => /cancel/i.test(b.textContent)); if (c) c.click(); return true; })()`); h.log('cancelled at the final confirmation'); return; }
      await h.eval(`(() => { const a = document.querySelector('#sftkConfirmAck'); if (a && !a.checked) { a.checked = true; a.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`); await h.sleep(300);
      h.log('Go enabled:', await h.eval(`!document.querySelector('#sftkConfirmGo')?.disabled`));
      await h.eval(`document.querySelector('#sftkConfirmGo')?.click()`);
      // deactivate → delete → 2 s victory → a toast (success) or a modal (errors)
      // deactivate → delete → re-read → (retry passes) → 2 s victory → a toast (success) or a modal (errors);
      // logged every 20 s so a slow or stuck run shows WHERE it is
      for (let t = 0; t < 540; t += 20) {
        const done = await h.eval(`!!document.querySelector('.result-toast') || (document.querySelector('#modalOverlay') && getComputedStyle(document.querySelector('#modalOverlay')).display !== 'none' && /Close/.test(document.querySelector('#modalBox')?.innerText || ''))`);
        if (done) break;
        h.log(`  …${t}s progress:`, await h.eval(`(document.querySelector('#progressStatus')?.innerText || '') + ' | ' + (document.querySelector('#progressLabel, .progress-label')?.innerText || '') + ' | modal: ' + ((document.querySelector('#modalOverlay') && getComputedStyle(document.querySelector('#modalOverlay')).display !== 'none') ? (document.querySelector('#modalBox')?.innerText || '').replace(/\\s+/g, ' ').slice(0, 200) : 'none')`));
        await h.sleep(20000);
      }
      await h.sleep(800);
      h.log('TOAST:', await h.eval(`[...document.querySelectorAll('.result-toast')].map(e => e.innerText.replace(/\\s+/g, ' ').slice(0, 400)).join(' || ')`));
      h.log('RESULT MODAL:', await h.eval(`(() => { const o = document.querySelector('#modalOverlay'); return (o && getComputedStyle(o).display !== 'none') ? (document.querySelector('#modalBox')?.innerText || '').replace(/\\s+/g, ' ').slice(0, 1200) : ''; })()`));
      await h.shot(h.shots + '/dep-delete-result.png');
      return;
    }
    h.log(`MODAL ${i}:`, m.modal); h.log('buttons:', JSON.stringify(m.buttons));
    if (m.buttons.some(b => b.startsWith('modalScan'))) { await h.eval(`document.querySelector('#modalScan').click()`); h.log('→ Scan now'); await h.sleep(4000); continue; }
    if (m.buttons.some(b => b.startsWith('modalConfirm'))) { await h.eval(`document.querySelector('#modalConfirm').click()`); h.log('→ interviews: confirm'); continue; }
    if (m.buttons.some(b => b.startsWith('proceedIgnoreBtn'))) {
      h.log('PARENTS TABLE:', await dump(h, '#depTableBody', 800));
      if (choice === 'cancel') { await h.eval(`document.querySelector('#modalCancel').click()`); h.log('→ Cancel at the parents modal'); return; }
      if (choice === 'ignore') { await h.eval(`document.querySelector('#proceedIgnoreBtn').click()`); h.log('→ Proceed anyway'); continue; }
      await h.eval(`(() => { document.querySelectorAll('.parent-del-cb').forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); }); return true; })()`); await h.sleep(300);
      h.log('deactivate+delete parents enabled:', await h.eval(`!document.querySelector('#deactivateDeleteBtn')?.disabled`));
      await h.eval(`document.querySelector('#deactivateDeleteBtn').click()`); h.log('→ Deactivate + delete parents'); continue;
    }
    if (m.buttons.some(b => b.startsWith('modalSkip'))) { await h.eval(`document.querySelector('#modalCancel')?.click()`); h.log('→ stale/unverified check offered — cancelled (never delete unverified)'); return; }
    h.log('unknown modal — cancelling'); await h.eval(`document.querySelector('#modalCancel')?.click()`); return;
  }
}
