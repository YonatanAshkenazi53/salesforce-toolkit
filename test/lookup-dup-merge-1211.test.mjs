// 2026-12-11 — backlog, the two duplicate accounts, the case the owner meant: a record of the deployment (a Contact)
// points at a parent (its Account), and the TARGET holds two Accounts that both match that parent. The engine and the
// update leave such a lookup alone and say so in a note. With the note they now hand over the records behind the key
// (lookupDups), and the card of the run offers the one merge there is (_depMergeCopies) on those records.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
globalThis.esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
globalThis.orgLabel = u => 'org ' + String(u).replace(/^https:\/\//, '');
globalThis._recLkDupShown = new Set();
const F = extractFunctions('studio-reconcile.js', ['sftkLookupDupGroups', 'sftkLookupDupSide', 'sftkLookupDupCardHtml', '_recLogLookupDups']);
Object.assign(globalThis, F);
const BG = read('background.js'), RC = read('studio-reconcile.js'), DP = read('studio-deploy.js'), CSS = read('studio.css');
const A1 = '001000000000001AAA', A2 = '001000000000002AAA', A3 = '001000000000003AAA', B1 = '001000000000004AAA', B2 = '001000000000005AAA';
const TGT = 'https://tgt.example';
const one = (keys, more) => ({ org: TGT, field: 'Contact.AccountId', obj: 'Account', by: 'Name', total: keys.length, keys, ...(more || {}) });

describe('sftkLookupDupGroups: the records behind a lookup key more than one target record carries', () => {
  it('a Contact whose Account name two target Accounts carry: one group, the value with both ids', () => {
    expect(F.sftkLookupDupGroups([one([{ name: 'Acme', ids: [A1, A2] }])])).toEqual([{ org: TGT, field: 'Contact.AccountId', obj: 'Account', by: 'Name', total: 1, keys: [{ name: 'Acme', ids: [A1, A2] }] }]);
  });
  it('three candidates stay three; the same value from two legs of a run is listed once, its ids joined', () => {
    const g = F.sftkLookupDupGroups([one([{ name: 'Acme', ids: [A1, A2] }]), one([{ name: 'Acme', ids: [A2, A3] }, { name: 'Birch', ids: [B1, B2] }])]);
    expect(g).toHaveLength(1);
    expect(g[0].keys).toEqual([{ name: 'Acme', ids: [A1, A2, A3] }, { name: 'Birch', ids: [B1, B2] }]);
    expect(g[0].total).toBe(2);
  });
  it('another lookup field, another parent object or another org is its own group', () => {
    const g = F.sftkLookupDupGroups([one([{ name: 'Acme', ids: [A1, A2] }]), one([{ name: 'Acme', ids: [A1, A2] }], { field: 'Contact.Partner__c' }), one([{ name: 'Acme', ids: [A1, A2] }], { org: 'https://src.example' })]);
    expect(g.map(x => [x.org, x.field])).toEqual([[TGT, 'Contact.AccountId'], [TGT, 'Contact.Partner__c'], ['https://src.example', 'Contact.AccountId']]);
  });
  it('nothing to merge, nothing listed: one id, the same id twice, an id that is not one, a blank value', () => {
    expect(F.sftkLookupDupGroups([one([{ name: 'Acme', ids: [A1] }, { name: 'Birch', ids: [B1, B1] }, { name: 'Cedar', ids: [A1, "x' OR 1=1"] }, { name: ' ', ids: [A1, A2] }])])).toEqual([]);
  });
  it('a key of several fields is one value, written with its parts', () => {
    const g = F.sftkLookupDupGroups([one([{ name: 'Acme + London', ids: [A1, A2] }], { by: 'Name + BillingCity' })]);
    expect(g[0]).toMatchObject({ by: 'Name + BillingCity', keys: [{ name: 'Acme + London', ids: [A1, A2] }] });
  });
  it('the engine named more values than it sent: the total is kept', () => {
    expect(F.sftkLookupDupGroups([one([{ name: 'Acme', ids: [A1, A2] }], { total: 31 })])[0].total).toBe(31);
  });
  it('an object name that is not one, no org, no list: nothing, and no throw', () => {
    expect(F.sftkLookupDupGroups([one([{ name: 'Acme', ids: [A1, A2] }], { obj: 'Account; DROP' }), one([{ name: 'Acme', ids: [A1, A2] }], { org: '' }), null, { org: TGT, obj: 'Account' }])).toEqual([]);
    expect(F.sftkLookupDupGroups(undefined)).toEqual([]);
    expect(F.sftkLookupDupGroups('x')).toEqual([]);
  });
});

describe('sftkLookupDupSide: the org of the records against the deployment on the page', () => {
  const p = { sourceOrg: 'https://SRC.example', targetOrg: 'https://tgt.example' };
  const key = u => String(u).replace(/^https:\/\//, '');
  it('the target, the source (a pull writes there), and neither', () => {
    expect(F.sftkLookupDupSide(p, 'https://TGT.example', key)).toBe('tgt');
    expect(F.sftkLookupDupSide(p, 'https://src.example', key)).toBe('src');
    expect(F.sftkLookupDupSide(p, 'https://other.example', key)).toBe('');
    expect(F.sftkLookupDupSide(p, '', key)).toBe('');
    expect(F.sftkLookupDupSide(null, 'https://tgt.example', key)).toBe('');
  });
});

describe('the card of the run', () => {
  const g = F.sftkLookupDupGroups([one([{ name: 'Acme <b>', ids: [A1, A2] }], { total: 3 })])[0];
  const html = F.sftkLookupDupCardHtml(g, 'org tgt');
  it('says what was found and what the run did about it', () => {
    expect(html).toContain('Contact.AccountId: more than one Account in org tgt carries the same Name');
    expect(html).toContain('Linking to either would be a guess, so this run did not set Contact.AccountId for those records.');
    expect(html).toContain('⚠ 3 values');
  });
  it('lists the value with a link to each record and the merge of exactly those records', () => {
    expect(html).toContain(`href="https://tgt.example/lightning/r/Account/${A1}/view"`);
    expect(html).toContain(`href="https://tgt.example/lightning/r/Account/${A2}/view"`);
    expect(html).toContain(`data-lkdup-merge data-lkdup-org="https://tgt.example" data-lkdup-obj="Account" data-lkdup-field="Contact.AccountId" data-lkdup-name="Acme &lt;b&gt;" data-lkdup-ids="${A1},${A2}"`);
    expect(html).toContain('>Merge the 2</button>');
    expect(html).not.toContain('Acme <b>');
  });
  it('says what happens after the merge, and what to do when they are different records', () => {
    expect(html).toContain('Both orgs are read again after the merge. Then run again: the lookup finds the one Account that stayed, and the records link to it.');
    expect(html).toContain('Different records that share the value?');
    expect(html).toContain('Match this lookup on a field that tells them apart');
    expect(html).toContain('Showing 1 of 3 values. Merge these and run again: the next ones are listed then.');
  });
  it('one card per lookup field, and a value a leg of the run already listed is not listed twice', () => {
    const rows = []; const log = () => {}; log.html = (h, cls) => rows.push([h, cls]);
    globalThis._recLkDupShown.clear();
    F._recLogLookupDups(log, [one([{ name: 'Acme', ids: [A1, A2] }])]);
    F._recLogLookupDups(log, [one([{ name: 'Acme', ids: [A1, A2] }])]);
    F._recLogLookupDups(log, [one([{ name: 'Acme', ids: [A1, A2] }, { name: 'Birch', ids: [B1, B2] }])]);
    F._recLogLookupDups(log, undefined);
    expect(rows.map(r => r[1])).toEqual(['ds-prog-lkdup', 'ds-prog-lkdup']);
    expect(rows[1][0]).toContain('data-lkdup-name="Birch"');
    expect(rows[1][0]).not.toContain('data-lkdup-name="Acme"');
    expect(() => F._recLogLookupDups(() => {}, [one([{ name: 'Acme', ids: [A1, A2] }])])).not.toThrow();   // a log without cards
  });
});

describe('the engine and the update hand over the records, and never link to one of them', () => {
  it('the insert engine keeps every target id of an ambiguous anchor, still leaves the lookup empty, and returns the list', () => {
    expect(BG).toContain('if (tgtAnchorMap.has(v)) { const held = ambiguousIds.get(v) || [tgtAnchorMap.get(v)]; if (!held.includes(r.Id)) held.push(r.Id); ambiguousIds.set(v, held); }');
    expect(BG).toContain('if (tgtAnchorMap.has(v)) { ambiguousAnchors.add(v); continue; }');
    expect(BG).toContain('for (const v of ambiguousAnchors) tgtAnchorMap.delete(v);');
    expect(BG).toContain('if (mine.length) lookupDups.push({ org: tgtOrgUrl, field: `${objType}.${fieldName}`, obj: res.matchObject, by: mLabel, total: mine.length,');   // 2026-12-12: only the keys a record of the run carries (lookup-dup-engine-1212)
    expect(BG).toContain('...(lookupDups.length ? { lookupDups: lookupDups.slice(0, 20) } : {})');
  });
  it('the update does the same, in a dry run too', () => {
    expect(RC).toContain('const ids = (rp.dupIds = rp.dupIds || new Map()).get(k) || [rp.byKey.get(k)];');
    expect(RC).toContain('for (const k of rp.dupKeys) rp.byKey.delete(k);');
    expect(RC).toContain('if (mine.length) lookupDups.push({ org: tgtSess.orgUrl, field: `${objType}.${rp.sf}`, obj: rp.parentObj, by: rp.by, total: mine.length,');
    expect(RC).toContain('if (opts && opts.probe) return _recProbeUpdates(objType, payloads, rowMeta, tgtSess, dupFields, warnings, lookupDups);');
    expect(RC).toContain('if (lookupDups && lookupDups.length) out.lookupDups = lookupDups;');
    expect(RC).toContain('failedRecords, srcByTgt, ...(lookupDups.length ? { lookupDups } : {}) };');
  });
  it('every leg of a run that prints the engine\'s lines prints the cards too, and a new run starts its list afresh', () => {
    expect((RC.match(/if \(typeof _recLogLookupDups === 'function'\) _recLogLookupDups\(log, (res|result|r)\.lookupDups\);/g) || []).length).toBe(8);
    expect(RC).toContain("if (typeof _recLkDupShown !== 'undefined') _recLkDupShown.clear();");
  });
  it('the cards go to the top of the result, under their own heading, and are not folded with the notes', () => {
    expect(RC).toContain("const lkCards = [...prog.querySelectorAll('.ds-prog-lkdup')];");
    expect(RC).toContain("h.textContent = 'Lookups this run did not set:'; top.appendChild(h); for (const c of lkCards) top.appendChild(c);");
  });
});

describe('the button runs the one merge there is', () => {
  const fn = DP.slice(DP.indexOf('async function _depLookupDupMerge('), DP.indexOf('// PURE. The few words a note above a record list is folded into'));
  it('the same dialog and safety: _depMergeCopies on the parent object, in the org the records are in', () => {
    expect(fn).toContain('done = await _depMergeCopies(full, side, name, ids, { obj });');
    expect(DP.split('sftkMergeRun(').length - 1).toBe(1);   // no second merge path
    expect(fn).not.toContain('SF_PATCH');
    expect(fn).not.toContain('SF_DELETE');
  });
  it('refuses during a run and for another deployment, and says what to do', () => {
    expect(fn).toContain('A run is in progress, so nothing was merged. Wait for the run to finish, then press Merge again.');
    expect(fn).toContain('Open the deployment the run belongs to and run it again, or merge the records in Salesforce.');
  });
  it('after the merge it says what is next: run again, the lookup links to the record that stayed', () => {
    expect(fn).toContain("finds the record that stayed and links to it.");
    expect(fn).toContain("e.target.closest('[data-lkdup-merge]')");
  });
  it('the 🔗 Lookup targets panel no longer says the first match wins, and offers the merge outside the record window', () => {
    expect(RC).not.toContain('first match wins at run time');
    expect(RC).toContain('a run does not guess between them: it leaves this lookup as it is.');
    expect(RC).toContain("const inModal = !!(host && host.closest && host.closest('#dsModalBox'));");
    expect(RC).toContain('data-lkdup-ids="${esc(sug.ids.join(\',\'))}"');
  });
  it('the card uses the theme variables, no colour of its own', () => {
    const css = CSS.slice(CSS.indexOf('.ds-lkdup {'), CSS.indexOf('.ds-lkdup-key a:hover'));
    expect(css).toContain('var(--warning)');
    expect(/#[0-9a-f]{3,6}/i.test(css)).toBe(false);
    expect(css).toContain('var(--brand)');
  });
});
