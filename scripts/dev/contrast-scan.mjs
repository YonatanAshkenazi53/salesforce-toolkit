// Text contrast of EVERY stylesheet rule, measured in the running extension in
// light and in dark (owner 2026-12-23, after the run confirmation's pale boxes
// read as blank in the dark theme). For each rule a probe element is built
// from its selector, and the computed text colour is compared with the
// background it ends up on. Printed: rules readable in light (>= 3:1) and
// below 3:1 in dark, minus shapes that carry no text (dots, bars, fills).
//
//   SFTK_EXT=. node scripts/dev/headless-studio.mjs scripts/dev/contrast-scan.mjs
//
// Not covered: :hover and other state rules, inline styles written in the
// JavaScript, and rules that only apply inside a container the probe lacks.
import { writeFileSync } from 'node:fs';
const PROBE = String.raw`(() => {
  const lum = c => { const a = c.map(v => { v/=255; return v<=0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); }); return 0.2126*a[0]+0.7152*a[1]+0.0722*a[2]; };
  const parse = s => { const m = /rgba?\(([^)]+)\)/.exec(s); if (!m) return null; const p = m[1].split(/[, /]+/).map(Number); return { rgb: p.slice(0,3), a: p.length > 3 ? p[3] : 1 }; };
  const over = (top, bot) => top.rgb.map((v,i) => v*top.a + bot[i]*(1-top.a));
  const effBg = el => { const stack = []; for (let e = el; e; e = e.parentElement) { const b = parse(getComputedStyle(e).backgroundColor); if (b && b.a > 0) { stack.push(b); if (b.a === 1) break; } }
    let base = [255,255,255]; for (let i = stack.length-1; i >= 0; i--) base = over(stack[i], base); return base; };
  const ratio = (a,b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05); };
  const rules = []; const walk = list => { for (const r of list) { if (r.cssRules && !r.selectorText) { try { walk(r.cssRules); } catch(_){} } else if (r.selectorText) rules.push(r); } };
  for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch(_){} }
  const host = document.createElement('div'); host.style.cssText = 'position:absolute;left:-9999px;top:0'; document.body.appendChild(host);
  const out = [], seen = new Set(); let skipped = 0;
  for (const r of rules) {
    const st = r.style; if (!st) continue;
    const has = st.backgroundColor || st.background || st.color; if (!has) continue;
    for (let sel of r.selectorText.split(/,(?![^(]*\))/)) {
      sel = sel.trim(); if (/::|:(hover|active|focus|checked|disabled|visited|focus-within|focus-visible|not|has|is|where|nth|first|last|empty|placeholder|before|after|root|target|indeterminate|open)/.test(sel)) { skipped++; continue; }
      sel = sel.replace(/^(html|body)[^\s>+~]*\s*/,'').replace(/^(html|body)[^\s>+~]*\s*/,''); if (!sel || seen.has(sel)) continue; seen.add(sel);
      const comps = sel.split(/\s*[>+~]\s*|\s+/).filter(Boolean); let parent = host, leaf = null, ok = true;
      for (const c of comps) { const tag = (/^[a-zA-Z][a-zA-Z0-9]*/.exec(c) || ['div'])[0]; let el; try { el = document.createElement(/^(script|style|link|iframe|img|input|select|textarea|video|audio|svg|path|canvas)$/i.test(tag) ? 'div' : tag); } catch(_) { ok = false; break; }
        const id = /#([\w-]+)/.exec(c); if (id) el.setAttribute('data-probe-id', id[1]);
        for (const m of c.matchAll(/\.([\w-]+)/g)) el.classList.add(m[1]);
        for (const m of c.matchAll(/\[([\w-]+)(?:[~|^$*]?=["']?([^"'\]]*)["']?)?\]/g)) { try { el.setAttribute(m[1], m[2] || ''); } catch(_){} }
        parent.appendChild(el); parent = el; leaf = el; }
      if (!ok || !leaf) continue; leaf.textContent = 'Probe text';
      let match = false; try { match = leaf.matches(sel); } catch(_){}
      if (match) { const cs = getComputedStyle(leaf); const fg = parse(cs.color); if (fg && cs.display !== 'none' && !/gradient|url/.test(cs.backgroundImage)) { const bg = effBg(leaf); const f = over(fg, bg);
        out.push({ sel, fg: cs.color, bg: 'rgb(' + bg.map(Math.round).join(',') + ')', ownBg: parse(cs.backgroundColor)?.a > 0, r: Math.round(ratio(f, bg)*100)/100 }); } }
      host.replaceChildren();
    }
  }
  host.remove(); return JSON.stringify({ n: out.length, skipped, out });
})()`;
export default async function (h) {
  const res = {};
  const pages = [['popup', `chrome-extension://${h.extId}/popup.html`, on => `document.body.classList.toggle('sftk-dark', ${on})`],
                 ['studio', `chrome-extension://${h.extId}/studio.html`, on => `document.documentElement.classList.toggle('ds-dark', ${on}); document.body.classList.toggle('ds-dark', ${on}); document.body.classList.toggle('sftk-dark', ${on})`],
                 ['logviewer', `chrome-extension://${h.extId}/apex-log-viewer.html`, on => `document.body.classList.toggle('sftk-dark', ${on})`]];
  for (const [name, url, theme] of pages) {
    try { await h.navigate(url); await h.sleep(3000);
      await h.eval(theme(false)); await h.sleep(300); const light = JSON.parse(await h.eval(PROBE));
      await h.eval(theme(true)); await h.sleep(300); const dark = JSON.parse(await h.eval(PROBE));
      res[name] = { light, dark }; h.log(name, 'rules probed', light.n, dark.n, 'skipped(pseudo)', dark.skipped);
    } catch (e) { h.log(name, 'FAILED', String(e).slice(0, 200)); }
  }
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(res));
  const DECO = /dot|bar|fill|robot|seg|line$|step\.|pbar|eye|swatch|thumb|track|handle|knob|sv-leg|cat-|pk-|progress|spinner|skeleton|divider|caret|toggle|slider|switch|radio|check|avatar|pulse|ring|glow|shimmer/i;
  const seen = new Set(); let bad = 0;
  for (const [name, v] of Object.entries(res)) {
    const L = Object.fromEntries(v.light.out.map(o => [o.sel, o]));
    for (const o of v.dark.out) { const l = L[o.sel]; if (!l || !o.ownBg && l.fg === o.fg) continue; if (o.r >= 3 || l.r < 3 || DECO.test(o.sel) || seen.has(o.sel)) continue;
      seen.add(o.sel); bad++; h.log(`LOW IN DARK ${o.r} (light ${l.r}) [${name}] ${o.sel} — text ${o.fg} on ${o.bg}`); }
  }
  h.log(`contrast scan: ${bad} text rule(s) below 3:1 in dark only`); h.log('ALL DONE');
}
