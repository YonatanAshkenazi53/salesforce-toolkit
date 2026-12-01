// LIVE (2026-12-01, owner: "I take all the suggestions" — the next steps of data blending).
// Part A, npc → npc2, WRITES NOTHING: the suggestions window on docs/fixtures/pii-fixture — every long text field is
//   offered, the button "Long text: write empty" ticks them and sets them to be written empty, a text field offers
//   "Postal code, same area". Screenshots light and dark.
// Part B (RUN=1), the scratch orgs vsrc → vtgt, WRITES twelve Leads to vtgt and removes them (and its own twelve source
//   Leads) at the end: a real run with a title, a first name, a last name, an e-mail, a postal code and a long text
//   blended. The target is read by CLI: the title agrees with the new first name, the postal code keeps its area, the
//   long text is empty, no source value landed; the run's log carries one report line per field.
import { execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { orgUrl } from './_orgs.mjs';
const SHOTS = process.env.LOCALAPPDATA + '/Temp/sftk-headless-shots/';
const NL = String.fromCharCode(10);
const one = s => String(s || '').split(NL).join(' | ');
const cli = (org, soql) => { const t = execSync(`sf data query -o ${org} --json -q "${soql}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); return JSON.parse(t.slice(t.indexOf('{'))).result.records; };
const theme = async (h, dark) => { await h.eval(`(() => { if (!document.getElementById('noTrans')) { const st = document.createElement('style'); st.id = 'noTrans'; st.textContent = '*{transition:none!important}'; document.head.appendChild(st); } document.documentElement.classList.toggle('ds-dark', ${dark}); return true; })()`); await h.sleep(250); };
const shotBoth = async (h, name) => { await theme(h, false); await h.shot(SHOTS + name + '.png'); await theme(h, true); await h.shot(SHOTS + name + '-dark.png'); await theme(h, false); };
const CO = 'SFTK Blend Co';

async function partA(h) {
  await h.login('npc'); await h.login('npc2'); await h.studio(''); await h.watchErrors();
  await h.importProfiles('docs/fixtures/pii-fixture/profiles.json');
  const id = await h.eval(`_profiles.find(p => p.name === 'SFTK PII — Leads')?.id`);
  await h.eval(`window.runProfile(${JSON.stringify(id)})`);
  await h.waitFor("!!document.querySelector('#dsDepPiiSel') && !document.querySelector('#dsDepRefresh')?.disabled && !!document.querySelector('#dsDepTickAll')", 300000, 1000);
  await h.sleep(1000);
  await h.click('#dsDepTickAll'); await h.sleep(800);
  await h.click('#dsDepPiiSel');
  await h.waitFor("!!document.querySelector('#dsPiiSugApply')", 180000, 500);
  await h.waitFor("![...document.querySelectorAll('#dsModalBox [data-pii-prev]')].some(c => /^…$/.test(c.textContent.trim()))", 90000, 500).catch(() => {});
  const rows = () => h.eval("JSON.stringify([...document.querySelectorAll('#dsModalBox .ds-pii-sug-row')].filter(r => r.querySelector('[data-pii-key]').dataset.piiFree === '1').map(r => (r.querySelector('[data-pii-key]').checked ? '[x] ' : '[ ] ') + r.querySelector('[data-pii-key]').dataset.piiKey + ' -> ' + r.querySelector('select').selectedOptions[0].textContent.trim()))");
  h.log('A. LONG TEXT ROWS before:', await rows());
  h.log('A. BUTTON:', await h.eval("(b => b ? b.innerText + ' | ' + b.title : 'MISSING')(document.querySelector('#dsPiiSugStrict'))"));
  await h.click('#dsPiiSugStrict'); await h.sleep(1200);
  h.log('A. LONG TEXT ROWS after:', await rows());
  h.log('A. APPLY BUTTON:', await h.text('#dsPiiSugApply'));
  h.log('A. a postal row offers:', await h.eval("JSON.stringify((s => s ? [...s.options].map(o => o.textContent.trim()) : 'no postal row')(document.querySelector('#dsModalBox [data-pii-treat=\"Lead.PostalCode\"]')))"));
  h.log('A. Salutation row:', await h.eval("(r => r ? one(r.innerText) : 'no row')(document.querySelector('#dsModalBox [data-pii-key=\"Lead.Salutation\"]')?.closest('.ds-pii-sug-row'))".replace('one(r.innerText)', "r.innerText.split(String.fromCharCode(10)).join(' | ')")));
  await h.eval("document.querySelector('#dsPiiSugStrict').scrollIntoView({ block: 'start' })"); await h.sleep(300);
  await shotBoth(h, 'piinext-1-bar');
  await h.eval("document.querySelector('#dsModalBox [data-pii-free=\"1\"]')?.closest('.ds-pii-sug-row').scrollIntoView({ block: 'center' })"); await h.sleep(300);
  await shotBoth(h, 'piinext-2-longtext');
  await h.eval("[...document.querySelectorAll('#dsModalBox .ds-modal-footer button')].find(b => /cancel/i.test(b.textContent)).click()"); await h.sleep(800);
  h.log('A. page errors:', JSON.stringify(await h.eval('(window.__sftkErrors || []).slice(0, 4)')).slice(0, 400));
}

async function partB(h) {
  const SRC = orgUrl('vsrc'), TGT = orgUrl('vtgt');
  const clean = org => { try { const ids = cli(org, `SELECT Id FROM Lead WHERE Company = '${CO}'`).map(r => r.Id); for (const id of ids) execSync(`sf data delete record -o ${org} -s Lead -i ${id}`, { stdio: 'ignore' }); return ids.length; } catch (e) { return -1; } };
  h.log('B. leftovers removed — vsrc:', clean('vsrc'), 'vtgt:', clean('vtgt'));
  const SAL = ['Mr.', 'Ms.', 'Mrs.', 'Dr.'];
  const src = Array.from({ length: 12 }, (_, i) => ({ Salutation: SAL[i % 4], FirstName: 'Realfirst' + i, LastName: 'Reallast' + i, Company: CO, Email: `real${i}@realmail.example.com`,
    PostalCode: ['78767', '10001-4321', 'SW1A 1AA'][i % 3], City: 'Austin', Description: `Call Realfirst${i} Reallast${i} at home, 12 Real Street.` }));
  mkdirSync('dist/tmp', { recursive: true });
  writeFileSync('dist/tmp/blend-leads.apex', `insert new List<Lead>{${src.map(r => `new Lead(${Object.entries(r).map(([k, v]) => `${k}='${String(v).replace(/'/g, "\\'")}'`).join(', ')})`).join(',')}};`);
  execSync('sf apex run -o vsrc -f dist/tmp/blend-leads.apex', { stdio: 'ignore' });
  h.log('B. source Leads:', cli('vsrc', `SELECT Id FROM Lead WHERE Company = '${CO}'`).length);
  const P = pattern => ({ strategy: 'pattern', pattern });
  writeFileSync('dist/tmp/blend-leads.json', JSON.stringify([{ format: 'sftk-profile', schema: 1, exportedBy: 'fixture', exportedAt: '2026-12-01T00:00:00.000Z', profile: { name: 'SFTK Blend — Leads', sourceOrg: SRC, targetOrg: TGT,
    tree: { objectType: 'Lead', where: `Company = '${CO}'`, matchField: 'Email' },
    piiPolicy: { 'Lead.Salutation': P('picklist-pick'), 'Lead.FirstName': P('first-name'), 'Lead.LastName': P('last-name'), 'Lead.Email': P('email-person'), 'Lead.PostalCode': P('postal-area'), 'Lead.Description': { strategy: 'null' } } } }]));
  await h.login('vsrc'); await h.login('vtgt'); await h.studio(''); await h.watchErrors();
  await h.eval(`(async () => { _profiles = _profiles.filter(p => p.name !== 'SFTK Blend — Leads'); await storageSaveProfiles(); return true; })()`);
  await h.importProfiles('dist/tmp/blend-leads.json');
  await h.eval(`(async () => { const p = _profiles.find(p => p.name === 'SFTK Blend — Leads'); bldPiiEnsureSalt(p); await storageSaveProfiles(); return !!p.piiSalt; })()`);   // the harness import writes the store directly; the key of a policy is minted by the page
  const id = await h.eval(`_profiles.find(p => p.name === 'SFTK Blend — Leads')?.id`);
  await h.eval(`window.runProfile(${JSON.stringify(id)})`);
  await h.waitFor("!!document.querySelector('.ds-dep-plan') && !document.querySelector('#dsDepRefresh')?.disabled && !!document.querySelector('#dsDepTickAll')", 300000, 1000); await h.sleep(1500);
  await h.click('#dsDepTickAll'); await h.sleep(1000);
  h.log('B. SUMMARY:', one(await h.text('#dsDepSummary')));
  const before = await h.eval('_history.length');
  await h.click('#dsRecRunBtn'); await h.sleep(2000);
  for (let i = 0; i < 4; i++) {
    if (!(await h.modalText(100))) break;
    await h.eval(`(() => { const a = document.querySelector('#sftkConfirmAck'); if (a && !a.checked) { a.checked = true; a.dispatchEvent(new Event('change', { bubbles: true })); } const b = document.querySelector('#sftkConfirmGo') || [...document.querySelectorAll('#dsModalBox button')].find(b => /proceed|deploy|confirm|continue/i.test(b.textContent)); if (b) b.click(); return !!b; })()`);
    await h.sleep(2000);
  }
  const t0 = Date.now();
  while ((await h.eval('_history.length')) <= before && Date.now() - t0 < 300000) await h.sleep(1500);
  await h.sleep(2500);
  const e = JSON.parse(await h.eval(`JSON.stringify((() => { const e = _history[_history.length - 1] || {}; const s = (e.summary || {}).Lead || {}; return { status: e.status, inserted: s.inserted ?? s.created, failed: s.insertedFailed ?? s.failed, byField: s.maskedByField, of: s.maskedOf, audit: s.piiAudit && { records: s.piiAudit.records, hits: s.piiAudit.hits }, errors: (e.errors || []).map(x => String(x).slice(0, 260)) }; })())`));
  h.log('B. RUN:', JSON.stringify({ status: e.status, inserted: e.inserted, failed: e.failed, of: e.of, audit: e.audit }));
  h.log('B. PER FIELD:', JSON.stringify(e.byField));
  for (const x of e.errors.filter(x => /🎭|🔎/.test(x))) h.log('B.   line:', x);
  for (const x of e.errors.filter(x => !/🎭|🔎/.test(x)).slice(0, 6)) h.log('B.   other:', x);
  await h.eval(`navigateToView('history')`); await h.sleep(2500);
  h.log('B. HISTORY CHIP TITLE:', one(await h.eval(`([...document.querySelectorAll('.ds-history-card .ds-rec-tag')].find(t => /treated/.test(t.textContent)) || {}).title || 'no chip'`)).slice(0, 700));
  await shotBoth(h, 'piinext-3-history');
  const got = cli('vtgt', `SELECT Salutation, FirstName, LastName, Email, PostalCode, City, Description FROM Lead WHERE Company = '${CO}'`);
  h.log('B. TARGET, 4 of', got.length + ':', JSON.stringify(got.slice(0, 4).map(r => [r.Salutation, r.FirstName, r.LastName, r.Email, r.PostalCode, r.Description])));
  const { sftkPiiNameLists } = await import('../../../test/extract.mjs').then(m => m.extractFunctions('sftk-pii.js', ['sftkPiiNameLists']));
  const L = sftkPiiNameLists();
  const g = n => L.firstG[L.first.indexOf(n)];
  const checks = [
    ['twelve Leads landed', got.length === 12],
    ['no source name, e-mail or text landed', !got.some(r => /Real|real/.test([r.FirstName, r.LastName, r.Email, r.Description].join(' ')))],
    ['every title agrees with the new first name', got.every(r => (g(r.FirstName) === 'm' ? r.Salutation === 'Mr.' : g(r.FirstName) === 'f' ? ['Ms.', 'Mrs.'].includes(r.Salutation) : !['Mr.', 'Ms.', 'Mrs.'].includes(r.Salutation)))],
    ['every postal code keeps its area and is not the source one', got.every(r => /^(787\d\d|10001-\d{4}|SW1A \d[A-Z]{2})$/.test(r.PostalCode) && !['78767', '10001-4321', 'SW1A 1AA'].includes(r.PostalCode))],
    ['the long text is empty', got.every(r => !r.Description)],
    ['the city is kept', got.every(r => r.City === 'Austin')],
    ['one report line per field in the log', ['Salutation', 'FirstName', 'LastName', 'Email', 'PostalCode', 'Description'].every(f => e.errors.some(x => x.includes(`🎭 ${f}: 12 `)))],
  ];
  for (const [what, ok] of checks) h.log(ok ? 'OK ' : 'FAILED ', what);
  h.log('B. removed — vtgt:', clean('vtgt'), 'vsrc:', clean('vsrc'));
  h.log('B. page errors:', JSON.stringify(await h.eval('(window.__sftkErrors || []).slice(0, 4)')).slice(0, 400));
  if (checks.some(c => !c[1])) throw new Error('a blending check failed');
}

export default async function (h) {
  if (process.env.RUN === '1') await partB(h); else await partA(h);
  h.log('DONE');
}
