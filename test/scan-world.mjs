// A simulated pair of orgs for the REAL runDiffScan (2026-12-15, "a scan above 100,000"): a small SOQL reader that
// honours the SELECT list (a field that was not asked for is NOT in the record — a test that reads a field the scan
// forgot to ask for fails here, as it would in an org) and the WHERE forms the scan writes. No org, no browser.
//
// Used by test/scan-golden-1215.test.mjs (today's scan, pinned record by record) and by the equivalence test of the
// large-object path: the same world through both paths must give the same lists.
import { extractFunctions } from './extract.mjs';

export const SRC_ORG = 'https://six.develop.my.salesforce.com';
export const TGT_ORG = 'https://seven.develop.my.salesforce.com';
export const MEM_NEW = '__insert_as_new__';

export function loadScan() {
  return extractFunctions('studio-scan.js', [
    'runDiffScan', 'deriveScanConfig', 'buildLookupCompareMap', '_lookupMatchFields', '_lookupByWords',
    '_lookupSelectExpr', '_lookupResolvedVal', 'sftkPhantomStateCountry', 'sftkEngineCompareSet', 'sftkParentScopeCap',
    'sftkParentScopeNote', 'sftkOrphanLabel', 'sftkOrphanCapNote', 'sftkBucketCap', 'sftkBucketCapNote',
    'sftkScanBucketInfo', 'sftkBucketCapShipped', 'sftkBucketCountLabel', 'sftkMultiSelNorm', 'sftkScanPiiCovered',
    'sftkScanPiiBlind', 'sftkScanPiiBlindKeysMatter', 'sftkScanPiiBlindLine', 'sftkPicklistGaps', 'sftkFileDriftCompare',
  ], { 'sftk-matching.js': [
    'sftkMatchingFromNode', 'sftkMatchingFields', 'sftkMatchingTgtFields', 'sftkMatchKey', 'sftkPathValue',
    'sftkNormalizeValue', 'sftkNearMissFold', 'sftkNearMissReason', 'sftkMatchKeyLabel', 'sftkScanKeyClasses',
    'sftkIdentityPrepass', 'sftkIdentityStrays', 'sftkIdentityStampAsk', 'sftkAmbiguousInsight', 'sftkTieredPairs',
  ], 'sftk-identity.js': ['sftkIdFieldName'], 'studio-reconcile.js': ['sftkRecPiiPlain'] });
}

const fld = (name, type, extra) => Object.assign({ name, label: name, type, createable: true, updateable: true, nillable: true, length: 255, referenceTo: [] }, extra || {});

// ── the SOQL the scan writes ─────────────────────────────────────────────────────────────────────────────────────
const splitTop = (s, sep) => {   // split on ` AND ` / `,` outside brackets and quotes
  const out = []; let depth = 0, q = false, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" && s[i - 1] !== '\\') q = !q;
    if (!q) { if (c === '(') depth++; else if (c === ')') depth--; }
    if (!q && depth === 0 && s.startsWith(sep, i)) { out.push(cur); cur = ''; i += sep.length - 1; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
};
const path = (rec, p) => { let v = rec; for (const k of p.split('.')) { if (v == null) return null; v = v[k]; } return v === undefined ? null : v; };
const lits = s => splitTop(s, ',').map(x => x.replace(/^'|'$/g, ''));
function test(rec, clause) {
  let c = clause.trim();
  const parts = splitTop(c, ' AND ');
  if (parts.length > 1) return parts.every(p => test(rec, p));
  if (c.startsWith('(') && c.endsWith(')')) return test(rec, c.slice(1, -1));
  let m;
  if ((m = /^([\w.]+)\s+IN\s+\((.*)\)$/s.exec(c))) return lits(m[2]).includes(String(path(rec, m[1])));
  if ((m = /^([\w.]+)\s*=\s*null$/i.exec(c))) return path(rec, m[1]) == null;
  if ((m = /^([\w.]+)\s*!=\s*null$/i.exec(c))) return path(rec, m[1]) != null;
  if ((m = /^([\w.]+)\s*=\s*'(.*)'$/s.exec(c))) return String(path(rec, m[1])) === m[2];
  if ((m = /^([\w.]+)\s*!=\s*'(.*)'$/s.exec(c))) return String(path(rec, m[1])) !== m[2];
  if ((m = /^([\w.]+)\s*(>=|<=|>|<)\s*'(.*)'$/s.exec(c))) { const v = String(path(rec, m[1])); return m[2] === '>' ? v > m[3] : m[2] === '<' ? v < m[3] : m[2] === '>=' ? v >= m[3] : v <= m[3]; }
  throw new Error('scan-world: a WHERE clause this simulator does not read: ' + c);
}
function project(rec, fields, obj) {
  const out = { attributes: { type: obj, url: `/services/data/v62.0/sobjects/${obj}/${rec.Id}` } };
  for (const f of fields) {
    if (!f.includes('.')) { out[f] = rec[f] === undefined ? null : rec[f]; continue; }
    const ks = f.split('.'); let src = rec, dst = out;
    for (let i = 0; i < ks.length; i++) {
      const k = ks[i];
      if (i === ks.length - 1) { dst[k] = src == null || src[k] === undefined ? null : src[k]; break; }
      src = src == null ? null : src[k];
      if (src == null) { dst[k] = null; break; }
      dst = dst[k] = (dst[k] && typeof dst[k] === 'object') ? dst[k] : {};
    }
  }
  return out;
}
// → { records, totalSize } | { count } ; throws on a field the object does not have (as Salesforce answers 400)
export function soql(world, side, query, known) {
  const m = /^SELECT\s+(.+?)\s+FROM\s+(\w+)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER BY\s+([\w.]+))?(?:\s+LIMIT\s+(\d+))?$/s.exec(String(query).trim());
  if (!m) throw new Error('scan-world: a query this simulator does not read: ' + query);
  const [, sel, obj, where, order, limit] = m;
  let rows = ((world[side] || {})[obj] || []).filter(r => !where || test(r, where));
  if (/^COUNT\(\)$/i.test(sel.trim())) return { count: rows.length };
  const fields = splitTop(sel, ',');
  if (known) for (const f of fields) if (!known(obj, f.split('.')[0], side)) throw new Error(`INVALID_FIELD: No such column '${f}' on entity '${obj}'`);
  if (order) rows = rows.slice().sort((a, b) => String(path(a, order)) < String(path(b, order)) ? -1 : 1);
  if (limit) rows = rows.slice(0, Number(limit));
  return { records: rows.map(r => project(r, fields, obj)), totalSize: rows.length };
}

// ── install: the globals runDiffScan reads ───────────────────────────────────────────────────────────────────────
// world = { src: { Obj: [rec] }, tgt: { Obj: [rec] }, desc: { src: { Obj: describe }, tgt: {...} }, blend?: fn(rec) → {field: value} }
export const GLOBALS = ['_orgKey', 'orgLabel', '_buildAllSessions', '_resolveSession', 'describe', 'window', 'sendBg', 'SFTK_MEM_NEW'];
export function installWorld(world, opts) {
  const o = opts || {};
  const log = [];
  const sideOf = url => (url === SRC_ORG ? 'src' : 'tgt');
  const known = (obj, f, side) => { const d = world.desc[side][obj]; return !d || d.fields.some(x => x.name === f || x.relationshipName === f); };
  globalThis._orgKey = u => String(u || '').toLowerCase();
  globalThis.orgLabel = u => (u === SRC_ORG ? 'Source' : 'Target');
  globalThis._buildAllSessions = () => [{ orgUrl: SRC_ORG, sid: 'A' }, { orgUrl: TGT_ORG, sid: 'B' }];
  globalThis._resolveSession = (url, all) => all.find(s => s.orgUrl === url) || null;
  globalThis.describe = async (obj, orgUrl) => world.desc[sideOf(orgUrl)][obj] || null;
  globalThis.window = {};
  globalThis.SFTK_MEM_NEW = MEM_NEW;
  globalThis.sendBg = async msg => {
    const side = sideOf(msg.orgUrl), q = String(msg.query || '');
    log.push([msg.type, side, q]);
    if (typeof o.onMessage === 'function') { const r = await o.onMessage(msg, side); if (r !== undefined) return r; }
    if (msg.type === 'SFTK_PII_BLEND_ROWS') return { rows: msg.recs.map(r => { const b = world.blend ? world.blend(r) : {}; const out = {}; for (const k of Object.keys(b)) out[k] = { value: b[k] }; return out; }) };
    if (msg.type !== 'SF_QUERY_ALL' && msg.type !== 'SF_QUERY') return { error: 'unexpected ' + msg.type };
    try {
      const r = soql(world, side, q, known);
      if ('count' in r) return { records: [], totalSize: r.count, done: true };
      // what the page's own sendBg puts together for SF_QUERY_ALL: the records and Salesforce's count of them
      if (msg.type === 'SF_QUERY_ALL' && Number(msg.abortAbove) > 0 && r.records.length > Number(msg.abortAbove)) return { tooLarge: r.records.length, serverTotal: r.records.length };
      // SF_QUERY answers one page of at most 2,000 and the true total
      const recs = msg.type === 'SF_QUERY' ? r.records.slice(0, 2000) : r.records;
      return { records: recs, totalSize: r.totalSize, ...(msg.type === 'SF_QUERY_ALL' ? { serverTotal: r.totalSize } : {}), done: recs.length === r.totalSize };
    } catch (e) { return { error: String(e.message || e) }; }
  };
  return { log, uninstall() { for (const k of GLOBALS) delete globalThis[k]; } };
}

// ── the worlds ───────────────────────────────────────────────────────────────────────────────────────────────────
const sid = (p, i) => p + String(i).padStart(12, '0') + 'AAA';   // 18 characters, in creation order
const ACC = n => ({ Name: 'Account ' + n });

// ROOT: one object with every state a scan files a record under.
export function rootWorld(opts) {
  const o = Object.assign({ stamp: false, n: 300 }, opts || {});
  const desc = side => ({ name: 'Vol__c', fields: [
    fld('Id', 'id', { createable: false }), fld('Name', 'string', { nameField: true }),
    fld('Email__c', 'email'), fld('City__c', 'string'), fld('Note__c', 'textarea'),
    fld('Stage__c', 'picklist', { picklistValues: (side === 'tgt' ? ['New', 'Open'] : ['New', 'Open', 'Closed']).map(v => ({ value: v, label: v, active: true })), restrictedPicklist: true }),
    fld('Acc__c', 'reference', { referenceTo: ['Account'], relationshipName: 'Acc__r' }),
    ...(side === 'tgt' && o.stamp ? [fld('SFTK_ID__c', 'string', { externalId: true, length: 18 })] : []),
  ] });
  const S = [], T = [], memory = {};
  const src = (i, over) => Object.assign({ Id: sid('a0S', i), Name: 'Record ' + i, Email__c: `r${i}@x.example`, City__c: ['Haifa', 'Lod', 'Arad', null][i % 4], Note__c: 'note ' + i,
    Stage__c: ['New', 'Open', 'Closed'][i % 3], Acc__c: sid('001', i % 7), Acc__r: ACC(i % 7) }, over || {});
  const tgt = (i, over) => { const s = src(i); return Object.assign({ ...s, Id: sid('a0T', i), Acc__c: sid('0T1', i % 7) }, over || {}); };
  for (let i = 0; i < o.n; i++) {
    if (i < 100) { S.push(src(i)); T.push(tgt(i)); }                                            // identical
    else if (i < 130) { S.push(src(i)); T.push(tgt(i, { City__c: 'Changed ' + i })); }           // a changed text field
    else if (i < 140) { S.push(src(i)); T.push(tgt(i, { Acc__r: ACC(99) })); }                   // a lookup that points at another record
    else if (i < 150) { S.push(src(i)); T.push(tgt(i, { Name: 'Renamed ' + i, ...(i === 141 ? { Note__c: 'edited' } : {}) })); memory[sid('a0S', i)] = sid('a0T', i); }   // remembered pairs
    else if (i < 160) { S.push(src(i)); T.push(tgt(i, { Name: 'Stamped ' + i, ...(o.stamp ? { SFTK_ID__c: sid('a0S', i) } : {}), ...(i === 151 ? { City__c: 'Moved' } : {}) })); }   // stamped pairs (or strangers without the stamp field)
    else if (i < 170) { S.push(src(i, { Name: 'Twin ' + (i >> 1) })); }                          // two source copies, none in the target
    else if (i < 180) { S.push(src(i, { Name: 'Amb ' + (i >> 1) })); if (i % 2 === 0) T.push(tgt(i, { Name: 'Amb ' + (i >> 1) })); }   // a key both orgs hold, twice in the source
    else if (i < 190) { S.push(src(i)); T.push(tgt(i, { Name: i % 2 ? 'record ' + i : 'Record ' + i + ' ' })); }   // near misses: case, a trailing space
    else if (i < 195) { S.push(src(i, { Name: null })); }                                        // a blank key
    else if (i < 200) { S.push(src(i)); T.push(tgt(i)); memory[sid('a0S', i)] = MEM_NEW; }       // marked "insert as new"
    else S.push(src(i));                                                                          // not in the target
  }
  for (let i = 0; i < 20; i++) T.push(tgt(9000 + i));                                             // in the target only
  for (let i = 0; i < 6; i++) T.push(tgt(9100 + i, { Name: 'Extra twin ' + (i >> 1) }));          // target copies, none in the source
  T.push(tgt(9200, { Name: null }));
  memory[sid('a0S', 250)] = sid('a0T', 777777);                                                   // remembered, and gone from the target
  return { src: { Vol__c: S }, tgt: { Vol__c: T }, desc: { src: { Vol__c: desc('src') }, tgt: { Vol__c: desc('tgt') } }, memory,
    blend: r => ({ Email__c: 'blend-' + String(r.Id).slice(3, 15) + '@blend.example', City__c: 'Blendville' }) };
}

// CHILD: records under the parents a root scan tracks, with links that differ and records under no parent.
export function childWorld() {
  const pdesc = { name: 'Vol__c', fields: [fld('Id', 'id', { createable: false }), fld('Name', 'string', { nameField: true })] };
  const desc = { name: 'Kid__c', fields: [
    fld('Id', 'id', { createable: false }), fld('Name', 'string', { nameField: true }), fld('Qty__c', 'double'), fld('Color__c', 'string'),
    fld('Parent__c', 'reference', { referenceTo: ['Vol__c'], relationshipName: 'Parent__r' }),
  ] };
  const P = 40, S = [], T = [], memory = {};
  const sp = p => sid('a0S', p), tp = p => sid('a0T', p);
  const kid = (side, i, p, over) => Object.assign({ Id: sid(side === 'src' ? 'a1S' : 'a1T', i), Name: 'Kid ' + i, Qty__c: i % 9, Color__c: ['red', 'blue', null][i % 3],
    Parent__c: p == null ? null : (side === 'src' ? sp(p) : tp(p)), Parent__r: p == null ? null : { Name: 'Record ' + p } }, over || {});
  for (let i = 0; i < 400; i++) {
    const p = i % P;
    if (i < 200) { S.push(kid('src', i, p)); T.push(kid('tgt', i, p)); }
    else if (i < 240) { S.push(kid('src', i, p)); T.push(kid('tgt', i, p, { Color__c: 'changed' })); }
    else if (i < 260) { S.push(kid('src', i, p)); T.push(kid('tgt', i, (p + 1) % P)); }                       // under another parent
    else if (i < 270) { S.push(kid('src', i, p)); T.push(kid('tgt', i, (p + 1) % P, { Qty__c: 77 })); }       // another parent AND a changed field
    else if (i < 280) { S.push(kid('src', i, p)); T.push(kid('tgt', i, null, { Name: 'Loose ' + i })); memory[sid('a1S', i)] = sid('a1T', i); }   // remembered, under no parent in the target
    else if (i < 290) { S.push(kid('src', i, p)); T.push(kid('tgt', i, p, { Name: 'Renamed kid ' + i })); memory[sid('a1S', i)] = sid('a1T', i); }
    else if (i < 300) { S.push(kid('src', i, null)); }                                                         // a source record with no parent: outside a child scan
    else S.push(kid('src', i, p));
  }
  for (let i = 0; i < 15; i++) T.push(kid('tgt', 8000 + i, i % P));
  for (let i = 0; i < 8; i++) T.push(kid('tgt', 8100 + i, null));                                               // possible orphans
  const ids = n => Array.from({ length: n }, (_, p) => p);
  return { src: { Kid__c: S }, tgt: { Kid__c: T }, desc: { src: { Kid__c: desc, Vol__c: pdesc }, tgt: { Kid__c: desc, Vol__c: pdesc } }, memory,
    scope: { parentField: 'Parent__c', srcParentIds: ids(P).map(sp), tgtParentIds: ids(P).map(tp), parentMatching: { strategy: 'field', fields: ['Name'], tgtFields: ['Name'], normalize: {} } } };
}

export const rootProfile = (world, extra) => Object.assign({
  id: 'p1', name: 'Volume', sourceOrg: SRC_ORG, targetOrg: TGT_ORG,
  scanConfig: { matchField: 'Name', compareFields: [] },
  tree: { objectType: 'Vol__c', where: '', children: [] },
}, extra || {});
export const withMemory = (profile, memory) => Object.assign(profile, { matchMemory: { [TGT_ORG.toLowerCase()]: memory } });
export const childProfile = world => ({
  id: 'p2', name: 'Kids', sourceOrg: SRC_ORG, targetOrg: TGT_ORG, scanConfig: { matchField: 'Name', compareFields: [] },
  tree: { objectType: 'Vol__c', where: '', children: [{ childSObject: 'Kid__c', objectType: 'Kid__c', field: 'Parent__c', where: '', children: [] }] },
});

// A scan's result without the time it ran — everything else is compared.
export const stable = res => { const o = JSON.parse(JSON.stringify(res)); delete o.runAt; return o; };

// The scans both tests run: [name, () => ({ world, profile, node, scope })]
export const CASES = [
  ['root, plain', () => { const w = rootWorld(); const p = rootProfile(w); return { world: w, profile: p, node: p.tree, scope: null }; }],
  ['root, remembered pairs', () => { const w = rootWorld(); const p = withMemory(rootProfile(w), w.memory); return { world: w, profile: p, node: p.tree, scope: null }; }],
  ['root, stamp and remembered pairs, with a record filter', () => { const w = rootWorld({ stamp: true }); const p = withMemory(rootProfile(w), w.memory); p.tree.where = 'City__c != null'; return { world: w, profile: p, node: p.tree, scope: null }; }],
  ['root, data blending', () => {
    const w = rootWorld();
    // the target holds what a blended run wrote for the first 60 records, and real values for the rest
    for (const t of w.tgt.Vol__c.slice(0, 60)) { const b = w.blend({ Id: t.Id.replace('a0T', 'a0S') }); t.Email__c = b.Email__c; t.City__c = b.City__c; }
    const p = withMemory(rootProfile(w, { piiSalt: 's', piiPolicy: { 'Vol__c.Email__c': { strategy: 'hash' }, 'Vol__c.City__c': { strategy: 'hash' } }, piiPlain: {} }), w.memory);
    return { world: w, profile: p, node: p.tree, scope: null };
  }],
  ['root, a composite key with normalisation', () => { const w = rootWorld(); const p = rootProfile(w); p.tree.matching = { strategy: 'composite', fields: ['Name', 'Email__c'], normalize: { trim: true, collapseWs: true, emailLower: true } }; return { world: w, profile: p, node: p.tree, scope: null }; }],
  ['root, a lookup the target cannot resolve by name (plain compare)', () => {
    const w = rootWorld();
    return { world: w, profile: rootProfile(w), node: null, scope: null, failDotPaths: true };
  }],
  ['child, links tracked', () => { const w = childWorld(); const p = withMemory(childProfile(w), w.memory); return { world: w, profile: p, node: p.tree.children[0], scope: w.scope }; }],
];
