// The video of a SCREEN recording (recorder.mjs with REC_SCREEN=1): each section's screen.mkv, with its waiting
// stretches played faster, the spoken captions laid where they were said, scaled to 1080p — then all sections
// joined. Plain node + ffmpeg, no browser:
//
//   REC_DIR=dist/video/rec11 OUT=dist/video/walkthrough-1.1.mp4 node scripts/dev/video/compose-screen.mjs
//   ONLY=dryrun,blend   just those sections (a check of a chapter after re-recording it)
//
// Out: <OUT>, <OUT minus .mp4>.chapters.txt ("0:00 Title" lines for the YouTube description) and .srt (the captions
// as a subtitle file — the picture is the screen as it was, nothing is drawn on it).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { voiceFile, voiceSeconds, spokenText } from './voice.mjs';

const BASE = resolve(process.env.REC_DIR || 'dist/video/rec11');
const OUT = resolve(process.env.OUT || 'dist/video/walkthrough-1.1.mp4');
const FAST = Number(process.env.FAST || 8);
const ONLY = String(process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
// The picture keeps the size it was recorded at (2378x1338 on this PC): scaling a screen of text down to
// 1920x1080 by a factor of 0.81 softened every letter. OUT_W/OUT_H set a size only when one is asked for.
const W = Number(process.env.OUT_W) || 0, H = Number(process.env.OUT_H) || 0, FPS = 30;
const ff = args => execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: ['ignore', 'inherit', 'inherit'], maxBuffer: 1 << 26 });
const probe = f => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).trim()) || 0;
const stamp = (ms, sep) => { const t = Math.max(0, Math.round(ms)); const p = (n, l = 2) => String(n).padStart(l, '0'); return `${p(Math.floor(t / 3600000))}:${p(Math.floor(t / 60000) % 60)}:${p(Math.floor(t / 1000) % 60)}${sep}${p(t % 1000, 3)}`; };
const mmss = ms => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// PURE. The pieces of one section: plain stretches at 1x, waiting stretches at k x. Times in ms of the manifest.
export function piecesOf(length, fast, FASTK = 8) {
  const fs = (fast || []).filter(s => s.b > s.a).sort((x, y) => x.a - y.a);
  const out = []; let at = 0;
  for (const s of fs) {
    const a = Math.max(at, Math.min(length, s.a)), b = Math.min(length, s.b);
    if (b <= a) continue;
    if (a > at) out.push({ a: at, b: a, k: 1 });
    out.push({ a, b, k: s.v ? Math.max(1, (b - a) / (s.v * 1000)) : Math.max(FASTK, (b - a) / 5000) });
    at = b;
  }
  if (length > at) out.push({ a: at, b: length, k: 1 });
  return out;
}
// PURE. Recording time → video time, through those pieces.
export function warp(pieces, t) {
  let v = 0;
  for (const p of pieces) { if (t >= p.b) v += (p.b - p.a) / p.k; else { if (t > p.a) v += (t - p.a) / p.k; break; } }
  return v;
}

function section(id) {
  const dir = join(BASE, id), man = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  if (!man.screen) throw new Error(`${id}: not a screen recording (record it with REC_SCREEN=1)`);
  const lead = man.screen.lead || 0;                       // manifest zero, in the file
  const pieces = piecesOf(man.length, man.fast, FAST);
  const total = warp(pieces, man.length);
  const src = join(dir, man.screen.file), out = join(dir, 'section.mp4');
  // the picture
  const v = pieces.map((p, i) => `[0:v]trim=start=${((p.a + lead) / 1000).toFixed(3)}:end=${((p.b + lead) / 1000).toFixed(3)},setpts=(PTS-STARTPTS)/${p.k.toFixed(4)}[v${i}]`);
  const vcat = `${pieces.map((_, i) => `[v${i}]`).join('')}concat=n=${pieces.length}:v=1:a=0,fps=${FPS}${W && H ? `,scale=${W}:${H}:flags=lanczos` : ''},format=yuv420p[v]`;
  // the voice: every caption that was spoken, where it was said
  const cues = (man.cues || []).map(c => ({ t: warp(pieces, c.t), text: c.text })).sort((a, b) => a.t - b.t);
  const said = cues.map(c => ({ ...c, file: c.text.trim() ? voiceFile(BASE, c.text) : null })).filter(c => c.file && existsSync(c.file));
  const inputs = ['-i', src, '-f', 'lavfi', '-t', (total / 1000).toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo'];
  said.forEach(c => inputs.push('-i', c.file));
  const a = said.map((c, i) => `[${i + 2}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(c.t)}:all=1[a${i}]`);
  const amix = `[1:a]${said.map((_, i) => `[a${i}]`).join('')}amix=inputs=${said.length + 1}:normalize=0:duration=first[a]`;
  const graph = join(dir, 'graph.txt');
  writeFileSync(graph, [...v, vcat, ...a, amix].join(';\n'));
  ff([...inputs, '-/filter_complex', graph, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium', '-crf', String(Number(process.env.OUT_CRF) || 16), '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-colorspace', 'bt709', '-color_range', 'tv', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', (total / 1000).toFixed(3), '-movflags', '+faststart', out]);
  // the captions, each until the next one (or its own spoken length)
  const subs = cues.filter(c => c.text.trim()).map(c => {
    const next = cues.find(n => n.t > c.t), f = voiceFile(BASE, c.text), len = f && existsSync(f) ? voiceSeconds(f) * 1000 : 3500;
    return { a: c.t, b: Math.min(next ? next.t - 80 : total, c.t + Math.max(len, 1800)), text: spokenText(c.text) };
  });
  return { id, title: man.title || id, out, ms: probe(out) * 1000 || total, subs, spoken: said.length, source: man.length };
}

function main() {
  const order = JSON.parse(readFileSync(join(BASE, 'order.json'), 'utf8')).filter(id => (!ONLY.length || ONLY.includes(id)) && existsSync(join(BASE, id, 'manifest.json')));
  if (!order.length) throw new Error('no recorded section in ' + BASE);
  mkdirSync(dirname(OUT), { recursive: true });
  const done = [];
  for (const id of order) { const s = section(id); done.push(s); console.log(`${id}: ${(s.source / 1000).toFixed(0)} s recorded → ${(s.ms / 1000).toFixed(0)} s of video, ${s.spoken} spoken caption(s)`); }
  const list = join(BASE, 'concat.txt');
  writeFileSync(list, done.map(s => `file '${s.out.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', OUT]);
  let at = 0; const ch = [], srt = [];
  for (const s of done) {
    ch.push(`${mmss(at)} ${s.title}`);
    for (const c of s.subs) srt.push(`${srt.length + 1}\n${stamp(at + c.a, ',')} --> ${stamp(at + c.b, ',')}\n${c.text}\n`);
    at += s.ms;
  }
  const stem = OUT.replace(/\.mp4$/i, '');
  writeFileSync(stem + '.chapters.txt', ch.join('\n') + '\n');
  writeFileSync(stem + '.srt', srt.join('\n'));
  console.log(`video: ${OUT} — ${mmss(at)} · ${done.length} section(s)`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
