// The narration: every caption of the recorded sections, spoken into a file.
//
// Two engines:
//   edge (the default since 2026-10-09, user: "less robotic", "like NotebookLM")
//        — Microsoft's neural voices through the edge-tts package (the voices
//        Edge's Read Aloud uses), MP3 + a subtitle file whose last cue gives the
//        duration. The caption text goes to Microsoft's speech endpoint.
//        VOICE_NAME=en-US-AndrewNeural (default)  RATE="+0%"  PY=<python.exe>
//   sapi — Windows System.Speech (offline, the old robotic voice) → WAV.
//        VOICE_ENGINE=sapi VOICE_NAME="Microsoft David Desktop" RATE=1
//   azure — Microsoft's official Speech service (the same Andrew voice as edge, reliable,
//        free tier 500k characters a month). The key and region live in
//        .secrets/azure-speech.json ({ "key", "region" }), a git-ignored file the user fills;
//        the key is never logged. WAV (24 kHz).  VOICE_ENGINE=azure VOICE_NAME=en-US-AndrewNeural RATE=+0%
//   piper — a neural voice that runs ON THIS PC (piper-tts, installed 2026-10-10 with the
//        user's permission after Microsoft's endpoint began refusing every request):
//        the Ryan voice model under C:/Users/yonas/AppData/Local/piper-voices/. WAV.
//        VOICE_ENGINE=piper PIPER_MODEL=<file.onnx> PIPER_LENGTH=1.0 (bigger = slower)
//
//   REC_DIR=dist/video/rec node scripts/dev/video/voice.mjs
//
// Files land in REC_DIR/voice/<hash>.(mp3|wav), keyed by a hash of engine +
// text + voice + rate, so a caption that did not change is not spoken again.
// compose.mjs (VOICE=1) finds them through the same hash (voiceFile below) and
// reads their length with voiceSeconds.
//
// SAPI's speech commands go to PowerShell on its standard input: this PC does
// not run PowerShell script FILES, and that setting is left as it is.
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const _eng = (process.env.VOICE_ENGINE || 'edge').toLowerCase();
export const ENGINE = _eng === 'sapi' ? 'sapi' : _eng === 'piper' ? 'piper' : _eng === 'azure' ? 'azure' : 'edge';
export const PIPER_MODEL = process.env.PIPER_MODEL || 'C:/Users/yonas/AppData/Local/piper-voices/en_US-ryan-high.onnx';
export const VOICE = process.env.VOICE_NAME || (ENGINE === 'edge' ? 'en-US-BrianMultilingualNeural' /* owner 2026-12-22, picked from five samples */ : ENGINE === 'azure' ? 'en-US-AndrewNeural' : ENGINE === 'piper' ? basename(PIPER_MODEL).replace(/\.onnx$/i, '') : 'Microsoft David Desktop');
export const RATE = ENGINE === 'edge' || ENGINE === 'azure'
  ? (process.env.RATE && /^[+-]\d+%$/.test(process.env.RATE) ? process.env.RATE : '+0%')
  : ENGINE === 'piper'
    ? (Number.isFinite(Number(process.env.PIPER_LENGTH)) && process.env.PIPER_LENGTH ? Number(process.env.PIPER_LENGTH) : 1)
    : (Number.isFinite(Number(process.env.RATE)) && process.env.RATE !== undefined && process.env.RATE !== '' ? Number(process.env.RATE) : 1);
// The Python that has edge-tts (the bare `python` on this PC can be the Store alias).
const PY = process.env.PY || 'C:/Users/yonas/AppData/Local/Python/pythoncore-3.14-64/python.exe';

// What is said for a caption: the caption itself, minus what a voice should not read aloud.
export function spokenText(caption) {
  return String(caption || '')
    .replace(/[“”"]/g, '')
    .replace(/›/g, ', ')
    .replace(/×/g, ' times ')
    .replace(/\s+/g, ' ')
    .trim();
}
export function voiceFile(dir, caption) {
  const text = spokenText(caption);
  if (!text) return null;
  const hash = createHash('sha1').update(`${ENGINE === 'edge' ? 'edge|' : ENGINE === 'piper' ? 'piper|' : ENGINE === 'azure' ? 'azure|' : ''}${VOICE}|${RATE}|${text}`).digest('hex').slice(0, 16);
  return join(dir, 'voice', `${hash}.${ENGINE === 'edge' ? 'mp3' : 'wav'}`);
}
// Seconds of a voice file: a WAV from its header; an MP3 from the subtitle file
// edge-tts wrote beside it (the last cue's end, plus the tail it leaves after
// the final word).
export function voiceSeconds(file) {
  if (/\.wav$/i.test(file)) return wavSeconds(file);
  const srt = file.replace(/\.mp3$/i, '.srt');
  if (!existsSync(srt)) return 0;
  const ends = [...readFileSync(srt, 'utf8').matchAll(/--> (\d\d):(\d\d):(\d\d)[,.](\d{3})/g)].map(m => (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / 1000);
  return ends.length ? Math.max(...ends) + 0.25 : 0;
}
// Seconds of a PCM WAV file, from its own header (data bytes / byte rate).
export function wavSeconds(file) {
  const b = readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let off = 12, byteRate = 0, data = 0;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4), size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') byteRate = b.readUInt32LE(off + 16);
    if (id === 'data') { data = Math.min(size, b.length - off - 8); break; }
    off += 8 + size + (size % 2);
  }
  return byteRate ? data / byteRate : 0;
}
// Every caption of the recording, in order (one recording, or the walkthrough's sections).
export function captionsOf(dir) {
  const out = [];
  const add = f => { for (const c of (JSON.parse(readFileSync(f, 'utf8')).cues || [])) if (c.text) out.push(c.text); };
  if (existsSync(join(dir, 'order.json'))) {
    for (const id of JSON.parse(readFileSync(join(dir, 'order.json'), 'utf8'))) { const f = join(dir, id, 'manifest.json'); if (existsSync(f)) add(f); }
  } else add(join(dir, 'manifest.json'));
  return out;
}

// One caption, spoken now if its file is not there yet (the recorder calls this
// while recording, so a sentence's length is known before the next action).
// Returns the file, or null for a caption with nothing to say.
// A child process, awaited — the recorder's event loop keeps running while a sentence is
// made (a blocking call stamped every screencast frame of that stretch late).
function runPy(args, input) {
  return new Promise(resolve => {
    const p = spawn(PY, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('error', e => resolve({ status: -1, stdout: out, stderr: String(e) }));
    p.on('close', code => resolve({ status: code, stdout: out, stderr: err }));
    p.stdin.end(input == null ? '' : input);
  });
}
export async function speakOne(dir, caption) {
  const file = voiceFile(dir, caption);
  if (!file) return null;
  if (existsSync(file) && statSync(file).size >= 1000) return file;
  mkdirSync(join(dir, 'voice'), { recursive: true });
  const text = spokenText(caption);
  if (ENGINE === 'edge') {
    const r = await runPy(['-m', 'edge_tts', '--voice', VOICE, `--rate=${RATE}`, '--text', text, '--write-media', file, '--write-subtitles', file.replace(/\.mp3$/i, '.srt')]);
    if (r.status !== 0 || !existsSync(file)) throw new Error(`edge-tts could not speak a caption: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
    return file;
  }
  if (ENGINE === 'azure') { await speakAzure(text, file); return file; }
  if (ENGINE === 'piper') {
    const t = /[.!?…]$/.test(text.trim()) ? text.trim() : text.trim() + '.';
    const r = await runPy(['-m', 'piper', '--model', PIPER_MODEL, '--length_scale', String(RATE), '--sentence_silence', '0.25', '--output_file', file], t);
    if (r.status !== 0 || !existsSync(file) || statSync(file).size < 1000) throw new Error(`piper could not speak a caption: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
    return file;
  }
  speakAll.sapi(dir, [{ text, file }]);
  return file;
}

// Azure Speech, one sentence → WAV (24 kHz, 16-bit mono). The key is read from the
// secrets file at call time and never written anywhere else.
function azureSecrets() {
  const file = resolve('.secrets/azure-speech.json');
  if (!existsSync(file)) throw new Error('no .secrets/azure-speech.json — the Azure Speech key and region go there');
  const s = JSON.parse(readFileSync(file, 'utf8'));
  if (!s.key || /PASTE/.test(s.key) || !s.region) throw new Error('.secrets/azure-speech.json needs "key" and "region"');
  return s;
}
async function speakAzure(text, file) {
  const { key, region } = azureSecrets();
  const esc = x => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="en-US"><voice name="${esc(VOICE)}"><prosody rate="${esc(RATE)}">${esc(text)}</prosody></voice></speak>`;
  const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm', 'User-Agent': 'sftk-walkthrough' },
    body: ssml,
  });
  if (!res.ok) throw new Error(`Azure Speech answered ${res.status} ${res.statusText}${res.status === 401 ? ' — the key or the region in .secrets/azure-speech.json is wrong' : ''}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error('Azure Speech returned no audio');
  writeFileSync(file, buf);
}

export async function speakAll(dir) {
  const texts = [...new Set(captionsOf(dir))];
  mkdirSync(join(dir, 'voice'), { recursive: true });
  const list = texts.map(t => ({ text: spokenText(t), file: voiceFile(dir, t) })).filter(x => x.file);
  const todo = list.filter(x => !existsSync(x.file) || statSync(x.file).size < 1000);
  if (todo.length && ENGINE === 'edge') {
    for (const it of todo) {
      const r = spawnSync(PY, ['-m', 'edge_tts', '--voice', VOICE, `--rate=${RATE}`, '--text', it.text, '--write-media', it.file, '--write-subtitles', it.file.replace(/\.mp3$/i, '.srt')], { encoding: 'utf8' });
      if (r.status !== 0 || !existsSync(it.file)) throw new Error(`edge-tts could not speak a caption: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
    }
  } else if (todo.length && ENGINE === 'azure') { for (const it of todo) await speakAzure(it.text, it.file); }
  else if (todo.length && ENGINE === 'piper') speakAll.piper(dir, todo);
  else if (todo.length) speakAll.sapi(dir, todo);
  const missing = list.filter(x => !existsSync(x.file));
  if (missing.length) throw new Error(`${missing.length} caption(s) have no voice file`);
  const total = list.reduce((n, x) => n + voiceSeconds(x.file), 0);
  return { captions: list.length, made: todo.length, seconds: total };
}
// Piper, on this PC, for a list of { text, file } (WAV, 22 kHz mono): the text goes on
// standard input, one caption per call. A sentence ends with a full stop, or Piper
// clips the last word.
speakAll.piper = function (dir, todo) {
  for (const it of todo) {
    const text = /[.!?…]$/.test(it.text.trim()) ? it.text.trim() : it.text.trim() + '.';
    const r = spawnSync(PY, ['-m', 'piper', '--model', PIPER_MODEL, '--length_scale', String(RATE), '--sentence_silence', '0.25', '--output_file', it.file], { input: text, encoding: 'utf8' });
    if (r.status !== 0 || !existsSync(it.file) || statSync(it.file).size < 1000) throw new Error(`piper could not speak a caption: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
  }
};
// Windows System.Speech, for a list of { text, file } (WAV)
speakAll.sapi = function (dir, todo) {
  {
    const listFile = join(dir, 'voice', 'list.json');
    writeFileSync(listFile, JSON.stringify(todo), 'utf8');
    const q = s => `'${String(s).replace(/'/g, "''")}'`;
    const ps = [
      'Add-Type -AssemblyName System.Speech',
      `$items = Get-Content -Raw -Encoding UTF8 -LiteralPath ${q(listFile)} | ConvertFrom-Json`,
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      `$s.SelectVoice(${q(VOICE)})`,
      `$s.Rate = ${Math.max(-10, Math.min(10, Math.round(RATE)))}`,
      '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(44100, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
      'foreach ($it in $items) { $s.SetOutputToWaveFile($it.file, $fmt); $s.Speak([string]$it.text); $s.SetOutputToNull() }',
      '$s.Dispose()',
      "'done'",
      '',
    ].join('\n');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], { input: ps, encoding: 'utf8' });
    if (r.status !== 0 || !/done/.test(r.stdout || '')) throw new Error(`the voice could not be made: ${(r.stderr || r.stdout || '').trim().slice(0, 400)}`);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = resolve(process.env.REC_DIR || 'dist/video/rec');
  const r = await speakAll(dir);
  console.log(`voice: ${ENGINE} ${VOICE}, rate ${RATE} — ${r.captions} captions, ${r.made} newly spoken, ${r.seconds.toFixed(0)} s of speech → ${join(dir, 'voice')}`);
}
