// The walkthrough recorder — helpers for a harness script (headless-studio.mjs).
//
// What it records: the page's own screencast (DevTools Page.startScreencast,
// JPEG frames with their times), the captions the script speaks (rec.say),
// the chapters (rec.chapter) and the stretches that are only waiting
// (rec.fast) so the composer can play them faster. Everything lands in one
// folder: frames/000001.jpg … and manifest.json. compose.mjs turns that into
// an MP4 with the captions burned in, using Chrome's own encoder — nothing is
// downloaded or installed.
//
// Privacy: rec.mask() rewrites e-mail addresses (and any names passed in) in
// the page before they are drawn, so the recording never shows them. It
// touches the DISPLAY only, in this throwaway headless profile.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { speakOne, voiceSeconds } from './voice.mjs';

export function makeRecorder(h, dir, opts = {}) {
  const state = { dir, framesDir: join(dir, 'frames'), t0: 0, frames: [], cues: [], chapters: [], fast: [], pages: [], pointer: [], lastPtr: null, on: false, n: 0, names: opts.names || [], sized: false };
  const voiceDir = dir;   // the voice files live beside the sections (compose.mjs looks there too)
  const now = () => Date.now() - state.t0;
  const J = JSON.stringify;
  // ── SCREEN mode (owner 2026-12-22: "like you record it with windows recorder or something. not fake frames") ──
  // REC_SCREEN=1 with SFTK_HEADED=1: the picture is the SCREEN itself — the visible Chrome window with its real tab
  // strip, address bar and mouse pointer — grabbed by ffmpeg (ddagrab) into <section>/screen.mkv. No screencast
  // frames, no viewport override; the real pointer glides to whatever is clicked. compose-screen.mjs makes the video.
  const SCREEN = opts.screen !== undefined ? !!opts.screen : process.env.REC_SCREEN === '1';
  const scr = { ff: null, geo: null, ps: null, at: null, startedAt: 0, stoppedAt: 0 };
  // the window on the screen, in Chrome's own units (x dpr = real pixels, what the DPI-aware pointer helper takes)
  const geometry = async () => {
    const w = (await h.cdp('Browser.getWindowForTarget', { targetId: h.targetId }, null)).bounds;
    const v = JSON.parse(await h.eval('JSON.stringify({ iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio })'));
    const b = Math.max(0, (w.width - v.iw) / 2);                    // the invisible resize border, left / right / bottom
    scr.geo = { left: w.left, top: w.top, width: w.width, height: w.height, dpr: v.dpr, b, cx: w.left + b, cy: w.top + w.height - v.ih - b };
    return scr.geo;
  };
  // The pointer helper, alive for the whole take. It also keeps the display on (an execution-state request of its own
  // process, gone when it exits) and wakes it with a one-pixel nudge: with the display off the Desktop Duplication
  // grab delivers no frame at all and the recorder never starts (2026-12-22, the owner asleep, display off after 5 min).
  const helper = async () => {
    if (scr.ps) return;
    scr.ps = spawn('powershell', ['-NoProfile', '-Command', "Add-Type -Namespace W -Name U -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x, int y); [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); [DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f); [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f, int dx, int dy, uint d, System.UIntPtr e);'; [W.U]::SetProcessDPIAware() | Out-Null; [W.U]::SetThreadExecutionState([uint32]2147483651) | Out-Null; [W.U]::mouse_event(1, 2, 2, 0, [UIntPtr]::Zero); [W.U]::mouse_event(1, -2, -2, 0, [UIntPtr]::Zero); while (($l = [Console]::In.ReadLine()) -ne $null) { $p = $l.Split(' '); [W.U]::SetCursorPos([int]$p[0], [int]$p[1]) | Out-Null }"], { stdio: ['pipe', 'ignore', 'ignore'] });
    process.on('exit', () => { try { scr.ps.kill(); } catch (_) {} });
    await h.sleep(4000);
  };
  const cursorTo = async (x, y, ms = 380) => {
    if (!SCREEN) return;
    await helper();
    const from = scr.at || { x: x + 270, y: y + 180 }, n = Math.max(1, Math.round(ms / 16));
    for (let i = 1; i <= n; i++) {
      const k = i / n, e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;   // ease in and out
      try { scr.ps.stdin.write(`${Math.round(from.x + (x - from.x) * e)} ${Math.round(from.y + (y - from.y) * e)}\n`); } catch (_) {}
      await h.sleep(16);
    }
    scr.at = { x, y };
  };
  const screenStart = async () => {
    await helper();
    const g = await geometry();
    const even = n => Math.floor(n / 2) * 2, inset = Math.ceil(g.b * g.dpr);
    const X = Math.max(0, Math.round(g.left * g.dpr) + inset), Y = Math.max(0, Math.round(g.top * g.dpr));
    const W = even(Math.round(g.width * g.dpr) - 2 * inset), H = even(Math.round(g.height * g.dpr) - inset);
    const file = join(state.dir, 'screen.mkv');
    h.log('screen:', J(g), `grab ${W}x${H} at ${X},${Y}`);
    scr.ff = spawn('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-stats_period', '0.1', '-progress', 'pipe:1', // GDI, not Desktop Duplication (owner 2026-12-24: "why the quality is so low and washed out"): on this PC
      // ddagrab returns the desktop with its dark colours lifted (the app's #20232B surface came out #393D4A, in
      // the raw take already), as it does when Windows composes in HDR; gdigrab returns the colours the page set.
      // The matrix and the tags are BT.709, which is what a player assumes for a picture this size.
      '-f', 'gdigrab', '-framerate', '30', '-draw_mouse', '1', '-offset_x', String(X), '-offset_y', String(Y), '-video_size', `${W}x${H}`, '-i', 'desktop',
      '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-colorspace', 'bt709', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', String(Number(process.env.REC_CRF) || 14), '-g', '30', file], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = ''; scr.ff.stderr.on('data', d => { err += d; });
    scr.exited = new Promise(r => scr.ff.on('exit', code => { if (code) h.log('ffmpeg (screen) exit', code, err.slice(-300)); r(code); }));
    await new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error('the screen recorder did not start: ' + err.slice(-300))), 20000);
      scr.ff.stdout.on('data', d => { if (/frame=\s*[1-9]/.test(String(d))) { clearTimeout(to); res(); } });
      scr.ff.on('exit', () => { clearTimeout(to); rej(new Error('the screen recorder stopped at once: ' + err.slice(-300))); });
    });
    scr.startedAt = Date.now();
    scr.meta = { file: 'screen.mkv', w: W, h: H, fps: 30 };
  };
  const screenStop = async () => {
    if (!scr.ff) return null;
    scr.stoppedAt = Date.now();
    try { scr.ff.stdin.write('q'); scr.ff.stdin.end(); } catch (_) {}
    await Promise.race([scr.exited, h.sleep(20000)]);
    scr.ff = null;
    // where the manifest's zero is in the file: the last picture is the moment of the stop, so the file began
    // its own length before that (the encoder's start-up is not in it)
    let dur = 0;
    try { dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(state.dir, 'screen.mkv')], { encoding: 'utf8' }).trim()) || 0; } catch (_) {}
    return { ...scr.meta, duration: dur, lead: dur ? Math.round(state.t0 - (scr.stoppedAt - dur * 1000)) : 0 };
  };

  h.onEvent(m => {
    if (m.method !== 'Page.screencastFrame') return;
    // always acknowledge, or Chrome stops sending
    h.cdp('Page.screencastFrameAck', { sessionId: m.params.sessionId }, m.sessionId).catch(() => {});
    if (!state.on || m.sessionId !== h.session) return;
    const i = ++state.n;
    const file = String(i).padStart(6, '0') + '.jpg';
    // The frame's time is the browser's own capture time (metadata.timestamp, seconds since
    // the epoch), not the moment this handler ran: while a sentence was being synthesised the
    // handler could run seconds late, and every frame of that stretch was stamped late — the
    // picture then lagged the voice (user 2026-10-10: "the voice is not in sync").
    const ts = m.params.metadata && Number(m.params.metadata.timestamp);
    let t = now();
    if (Number.isFinite(ts) && ts > 1e9) { const cand = Math.round(ts * 1000 - state.t0); if (cand >= -2000 && cand <= t + 2000) t = Math.max(0, cand); }
    try { writeFileSync(join(state.framesDir, file), Buffer.from(m.params.data, 'base64')); state.frames.push({ f: file, t }); } catch (_) { /* a lost frame is a held frame */ }
  });

  const rec = {
    dir, state,
    // One recording = one folder (frames/ + manifest.json). The walkthrough makes
    // one per SECTION, so a single section can be recorded again on its own and
    // the composer joins whatever folders are there (order.json).
    async begin(toDir) {
      state.dir = toDir || dir; state.framesDir = join(state.dir, 'frames');
      try { rmSync(state.dir, { recursive: true, force: true }); } catch (_) {}
      mkdirSync(state.framesDir, { recursive: true });
      state.frames = []; state.cues = []; state.chapters = []; state.fast = []; state.pages = []; state.pointer = []; state.lastPtr = null; state.n = 0;
      if (SCREEN) { await h.cdp('Page.bringToFront').catch(() => {}); await h.sleep(400); await screenStart(); }
      else if (!state.sized) {
        // 1600×727 CSS px drawn at 1.2× = 1920×872 real pixels: the composer's page area under
        // its browser frame (88 px), with no resampling
        const vp = opts.viewport || { width: 1600, height: 727, scale: 1.2 };
        try { await h.cdp('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.scale, mobile: false }); state.sized = true; } catch (e) { h.log('viewport override failed:', e.message); }
      }
      state.t0 = Date.now(); state.on = true;
      await rec.resume();
    },
    // after every navigation: the screencast and the page-side helpers belong to a document
    async resume() {
      // a screencast only delivers frames of the tab in front; an org login opens its own tab, so come back first
      try { await h.cdp('Page.bringToFront'); } catch (_) {}
      if (!SCREEN) { try { await h.cdp('Page.startScreencast', { format: 'jpeg', quality: 88, everyNthFrame: 2 }); } catch (_) {} }
      else { try { await geometry(); await h.eval(rec.quietTips()); } catch (_) {} }
      await rec.mask();
      await rec.page();
    },
    // the address and title the composer's browser frame shows from now on — noted
    // whenever they changed (a view change inside the page moves the hash)
    async page() {
      try {
        const p = JSON.parse(await h.eval(`JSON.stringify({ url: location.href, title: document.title })`));
        const last = state.pages[state.pages.length - 1];
        if (!last || last.url !== p.url || last.title !== p.title) state.pages.push({ t: now(), ...p });
      } catch (_) {}
    },
    async end(extra) {
      state.on = false;
      try { await h.cdp('Page.stopScreencast'); } catch (_) {}
      const length = now();
      const screen = SCREEN ? await screenStop() : null;
      const manifest = { length, ...(screen ? { screen } : {}), frames: state.frames, cues: state.cues, chapters: state.chapters, fast: state.fast, pages: state.pages, pointer: state.pointer, ...(extra || {}) };
      writeFileSync(join(state.dir, 'manifest.json'), J(manifest));
      h.log(`recording: ${state.frames.length} frames, ${(manifest.length / 1000).toFixed(0)} s, ${state.cues.length} captions → ${state.dir}`);
      return manifest;
    },
    start() { return rec.begin(dir); },
    stop() { return rec.end(); },
    // ── what the viewer reads ──
    // A caption, and the picture holds at least as long as the sentence takes to
    // say (user 2026-10-09: "feature show on the screen in sync with the voice and
    // subtitles"): the sentence is spoken now (voice.mjs, cached by text), its length
    // read, and only then does the script go on. A longer holdMs still wins.
    async say(text, holdMs = 0) {
      await rec.remask(); await rec.page();
      state.cues.push({ t: now(), text: String(text) }); h.log('SAY:', text);
      let hold = holdMs;
      if (opts.voice !== false && String(text).trim()) {
        try { const f = await speakOne(voiceDir, String(text)); if (f) hold = Math.max(hold, Math.round(voiceSeconds(f) * 1000) + 350); }
        catch (e) { h.log('voice while recording:', (e && e.message) || e); }
      }
      if (hold) await h.sleep(hold);
    },
    hush() { state.cues.push({ t: now(), text: '' }); },
    chapter(title) { state.chapters.push({ t: now(), title: String(title) }); h.log('CHAPTER:', title); },
    // a stretch that is only waiting (a scan, a login): played faster by the composer
    async fast(fn, o) { const a = now(); try { return await fn(); } finally { const b = now(); if (b - a > 1500) state.fast.push({ a, b, ...(o && o.video ? { v: Number(o.video) } : {}) }); } },
    async pause(ms) { await h.sleep(ms); },

    // ── what the viewer sees happen ──
    // a ring around the element, so a click is visible in a recording without a mouse pointer
    async point(sel, ms = 900) {
      const ok = await h.eval(`(() => {
        const el = (typeof ${J(sel)} === 'string') ? document.querySelector(${J(sel)}) : null; if (!el) return false;
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        const r = el.getBoundingClientRect();
        const d = document.createElement('div');
        d.setAttribute('data-sftk-demo-ring', '1');
        d.style.cssText = 'position:fixed;left:' + (r.left - 6) + 'px;top:' + (r.top - 6) + 'px;width:' + (r.width + 12) + 'px;height:' + (r.height + 12) + 'px;border:3px solid #ff2d78;border-radius:10px;box-shadow:0 0 0 6px rgba(255,45,120,.22);z-index:2147483647;pointer-events:none;transition:opacity .25s';
        document.body.appendChild(d);
        setTimeout(() => { d.style.opacity = '0'; }, ${Math.max(200, ms - 250)});
        setTimeout(() => d.remove(), ${ms + 100});
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, vw: window.innerWidth }; })()`);
      if (ok) {
        state.lastPtr = { x: ok.x, y: ok.y, vw: ok.vw }; state.pointer.push({ t: now(), ...state.lastPtr });
        if (SCREEN && scr.geo) await cursorTo(Math.round((scr.geo.cx + ok.x) * scr.geo.dpr), Math.round((scr.geo.cy + ok.y) * scr.geo.dpr));   // real pixels: the helper is DPI-aware
        await h.sleep(ms);
      }
      return !!ok;
    },
    async click(sel, after = 700) {
      const ok = await rec.point(sel, 800);
      if (!ok) { h.log('demo click: no element for', sel); return false; }
      if (state.lastPtr) state.pointer.push({ t: now(), ...state.lastPtr, click: 1 });   // the press, where the pointer is
      await h.eval(`(() => { const el = document.querySelector(${J(sel)}); if (el) el.click(); return !!el; })()`);
      await h.sleep(after);
      await rec.page();
      return true;
    },
    // type into an input the way a person would (the tool's own input handlers fire)
    async type(sel, text, perChar = 55) {
      await rec.point(sel, 600);
      await h.eval(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.focus(); i.dispatchEvent(new Event('focus')); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      for (let k = 1; k <= text.length; k++) {
        await h.eval(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.value = ${J(text.slice(0, k))}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await h.sleep(perChar);
      }
      await h.sleep(350);
    },
    // A picture of ANOTHER tab (a log opened in a new tab), put into the recording as
    // one frame: the screencast only ever shows the tab in front.
    async frameFrom(sessionId, holdMs = 0) {
      // on a recorded screen the other tab is simply shown, for as long as the picture is held
      if (SCREEN) {
        try { await rec.maskIn(sessionId); await h.cdp('Page.bringToFront', {}, sessionId); await h.sleep(Math.max(1500, holdMs)); } catch (e) { h.log('frameFrom:', (e && e.message) || e); }
        try { await h.cdp('Page.bringToFront'); await h.sleep(500); } catch (_) {}
        return;
      }
      try {
        await rec.maskIn(sessionId); await h.sleep(300);
        const r = await h.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 88 }, sessionId);
        const i = ++state.n, file = String(i).padStart(6, '0') + '.jpg';
        writeFileSync(join(state.framesDir, file), Buffer.from(r.data, 'base64')); state.frames.push({ f: file, t: now() });
      } catch (e) { h.log('frameFrom:', (e && e.message) || e); }
      if (holdMs) await h.sleep(holdMs);
    },
    // Show ALL of a dialog or a page (user 2026-10-09: "if we need to scroll down, make
    // the scroll"): the scrollable box inside (or around) sel is scrolled to its end
    // in steps a viewer can follow. Returns false when nothing needed scrolling.
    async reveal(sel = null, step = 230, ms = 420) {
      const extra = await h.eval(`(() => {
        document.querySelectorAll('[data-sftk-reveal]').forEach(e => e.removeAttribute('data-sftk-reveal'));
        const root = ${sel ? `document.querySelector(${J(sel)})` : 'null'};
        const can = el => { if (!el || el.nodeType !== 1) return false; if (el === document.scrollingElement) return el.scrollHeight > el.clientHeight + 12;
          const cs = getComputedStyle(el); return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 12; };
        const cands = [];
        if (root) { cands.push(...root.querySelectorAll('*')); cands.push(root); let p = root.parentElement; while (p) { cands.push(p); p = p.parentElement; } }
        cands.push(document.scrollingElement);
        const el = cands.find(can); if (!el) return 0;
        el.setAttribute('data-sftk-reveal', '1'); el.scrollTop = 0;
        return el.scrollHeight - el.clientHeight; })()`);
      if (!extra) return false;
      await h.sleep(500);
      for (let i = 0; i < 60; i++) {
        const atEnd = await h.eval(`(() => { const el = document.querySelector('[data-sftk-reveal]'); if (!el) return true; el.scrollTop += ${step}; return el.scrollTop + el.clientHeight >= el.scrollHeight - 2; })()`);
        await h.sleep(ms);
        if (atEnd) break;
      }
      await h.sleep(600);
      await h.eval(`(() => { document.querySelectorAll('[data-sftk-reveal]').forEach(e => e.removeAttribute('data-sftk-reveal')); return 1; })()`);
      return true;
    },
    async scrollTo(sel, block = 'start') {
      await h.eval(`(() => { const el = document.querySelector(${J(sel)}); if (el) el.scrollIntoView({ block: ${J(block)}, behavior: 'auto' }); return !!el; })()`);
      await h.sleep(900);
    },
    async scrollBy(sel, px) {
      await h.eval(`(() => { const el = ${sel ? `document.querySelector(${J(sel)})` : 'document.scrollingElement'}; if (el) el.scrollBy({ top: ${px}, behavior: 'auto' }); return !!el; })()`);
      await h.sleep(900);
    },

    // A pointer that rests on a control makes the browser's own tooltip appear over the page; on a recorded
    // screen that covers what is being shown. The title is taken off while the pointer is on the element and
    // put back when it leaves — nothing else about the page changes.
    quietTips() {
      return `(() => { if (window.__sftkQuietTips) return true; window.__sftkQuietTips = true;
        document.addEventListener('mouseover', e => { for (let el = e.target; el && el.getAttribute; el = el.parentElement) { const t = el.getAttribute('title'); if (t) { el.setAttribute('data-sftk-tip', t); el.removeAttribute('title'); } } }, true);
        document.addEventListener('mouseout', e => { for (let el = e.target; el && el.getAttribute; el = el.parentElement) { const t = el.getAttribute('data-sftk-tip'); if (t !== null && !el.getAttribute('title')) { el.setAttribute('title', t); el.removeAttribute('data-sftk-tip'); } } }, true);
        return true; })()`;
    },
    cursorTo, screen: SCREEN,

    // ── privacy: e-mail addresses and given names never reach a frame ──
    // the mask again, now: a field that was typed into shows its real value until
    // it loses focus (the walk skips the active element), so the focus is dropped first
    async remask() {
      try { await h.eval(`(() => { if (document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) document.activeElement.blur(); if (window.__sftkDemoWalk) window.__sftkDemoWalk(); return true; })()`); } catch (_) {}
    },
    maskSource() {
      return `(() => {
          if (window.__sftkDemoMask) return true;
          const names = ${J(state.names.filter(Boolean))};
          const mail = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/g;
          const fix = s => {
            let out = s.replace(mail, m => m[0].toLowerCase() + '•••@example.com');
            for (const [from, to] of names) if (from && out.includes(from)) out = out.split(from).join(to);
            return out;
          };
          const walk = root => {
            const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            let n; while ((n = w.nextNode())) { const v = n.nodeValue; if (v && v.length > 3) { const f = fix(v); if (f !== v) n.nodeValue = f; } }
            if (root.querySelectorAll) for (const el of root.querySelectorAll('[title], input, option')) {
              const t = el.getAttribute && el.getAttribute('title'); if (t) { const f = fix(t); if (f !== t) el.setAttribute('title', f); }
              if (el.tagName === 'INPUT' && el.type !== 'password' && el.value && el !== document.activeElement) { const f = fix(el.value); if (f !== el.value) el.value = f; }
            }
          };
          let busy = false;
          const run = nodes => { if (busy) return; busy = true; try { for (const n of nodes) walk(n.nodeType === 3 ? n.parentNode || n : n); } finally { busy = false; } };
          window.__sftkDemoMask = new MutationObserver(ms => run(ms.map(m => m.type === 'characterData' ? m.target : m.target)));
          window.__sftkDemoMask.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
          window.__sftkDemoWalk = () => walk(document.documentElement);
          walk(document.documentElement);
          return true; })()`;
    },
    async mask() {
      try { await h.eval(rec.maskSource()); } catch (_) { /* a page that cannot be scripted shows nothing of the tool anyway */ }
    },
    // the same mask inside another tab (a Salesforce record page, before its picture is taken)
    async maskIn(sessionId) {
      try { await h.cdp('Runtime.evaluate', { expression: rec.maskSource(), returnByValue: true }, sessionId); } catch (_) {}
    },
  };
  return rec;
}
