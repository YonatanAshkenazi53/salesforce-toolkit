# The edit of the 120-second pilot (brief 2026-12-30). Cuts the raw take of pilot-120.mjs by its time marks,
# crops each shot to the rectangle its mark names, lays a short caption chip and the narration on.
#
#   py -3 -X utf8 scripts/dev/video/pilot-120-edit.py <take dir> <out dir> [narration.json]
#
# Exports (all from the same footage):
#   Toolkit-Deployment-120s.mp4 (+ .srt)   narrated, 1920x1080, 30 fps, 3,600 frames
#   Toolkit-Reddit.mp4                     silent, captions burned in
#   Toolkit-Pilot-30s.mp4                  00:49-01:19 of the narrated cut
#   clips/  audio/  timeline.json  thumbnail.png
# Nothing here draws a screen: every picture is recorded footage; the only drawn things are the caption chips,
# the "cut" labels and the closing card (logo + two addresses).
import json, os, subprocess, sys, shutil
from PIL import Image, ImageDraw, ImageFont

TAKE, OUT = sys.argv[1], sys.argv[2]
NARR = sys.argv[3] if len(sys.argv) > 3 else None
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
W, H, FPS = 1920, 1080, 30
FONT_B, FONT_R = 'C:/Windows/Fonts/segoeuib.ttf', 'C:/Windows/Fonts/segoeui.ttf'
os.makedirs(os.path.join(OUT, 'clips'), exist_ok=True); os.makedirs(os.path.join(OUT, 'audio'), exist_ok=True); os.makedirs(os.path.join(OUT, 'work'), exist_ok=True)

def run(args):
    r = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode: raise SystemExit('ffmpeg failed:\n' + ' '.join(args)[:600] + '\n' + r.stderr[-1500:])
    return r
def probe(f, what='duration'):
    return float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=' + what, '-of', 'csv=p=0', f], capture_output=True, text=True).stdout.strip() or 0)

man = json.load(open(os.path.join(TAKE, 'manifest.json'), encoding='utf-8'))
marks = {m['name']: m for m in json.load(open(os.path.join(TAKE, 'marks.json'), encoding='utf-8'))}
any_mark = next(iter(marks.values()))
VW, VH = any_mark['vw'], any_mark['vh']

# ── the source picture: the page area of the recorded window ──
if man.get('screen'):
    SRC = os.path.join(TAKE, man['screen']['file']); LEAD = man['screen'].get('lead', 0)
    SW, SH = man['screen']['w'], man['screen']['h']
    border = max(0, (any_mark.get('ow', VW) - VW) / 2)
    K = SW / VW                                              # CSS px -> recorded px
    OY = max(0, (any_mark.get('oh', VH) - VH - border)) * K  # the tab strip and the address bar, above the page
    OX = 0
else:
    # a hidden rehearsal: screencast frames with their times -> one file (development only, never an export)
    SRC = os.path.join(OUT, 'work', 'rehearsal-src.mp4'); LEAD = 0
    fr = man['frames']; im = Image.open(os.path.join(TAKE, 'frames', fr[0]['f'])); SW, SH = im.size
    if not os.path.exists(SRC):
        lst = os.path.join(OUT, 'work', 'frames.txt')
        with open(lst, 'w', encoding='utf-8') as f:
            for i, x in enumerate(fr):
                nxt = fr[i + 1]['t'] if i + 1 < len(fr) else man['length']
                f.write("file '%s'\nduration %.3f\n" % (os.path.join(TAKE, 'frames', x['f']).replace('\\', '/'), max(0.02, (nxt - x['t']) / 1000)))
        run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', lst, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '14', SRC])
        # the concat list starts at the first frame's time
    LEAD = -fr[0]['t']
    K = SW / VW; OX = 0; OY = 0
CW, CH = VW * K, min(VH * K, SH - OY)

def crop_for(rect, pad=40, minw=900, full=False, up=0.0):
    """A 16:9 crop (recorded px) around a CSS-px rectangle. up: shift the picture up, leaving room under it."""
    maxw = min(CW, CH * 16 / 9)
    if full or not rect: w = maxw; cx, cy = CW / 2, CH / 2
    else:
        w = max(minw, rect['w'] + 2 * pad, (rect['h'] + 2 * pad) * 16 / 9) * K
        w = min(w, maxw); cx = (rect['x'] + rect['w'] / 2) * K; cy = (rect['y'] + rect['h'] / 2) * K
    h = w * 9 / 16
    cy += up * h
    x = min(max(0, cx - w / 2), CW - w); y = min(max(0, cy - h / 2), CH - h)
    ev = lambda v: int(v // 2 * 2)
    return ev(w), ev(h), ev(OX + x), ev(OY + y)

# ── drawn overlays: the caption chip, the cut label, the closing card ──
def chip(text, file, size=40, pos='bl', band=84):
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    f = ImageFont.truetype(FONT_B, size)
    lines = text.split('\n'); tw = max(d.textlength(l, font=f) for l in lines); lh = int(size * 1.32); th = lh * len(lines)
    px, py = int(size * 0.62), int(size * 0.36)
    bw, bh = int(tw + 2 * px), int(th + 2 * py)
    y = H - band + (band - bh) // 2
    if pos == 'bl': x = (W - bw) // 2
    elif pos == 'tr': x = W - 28 - bw
    else: x = (W - bw) // 2
    if pos == 'tr': d.rounded_rectangle([x, y, x + bw, y + bh], radius=int(size * 0.34), fill=(24, 30, 44, 255), outline=(110, 122, 144, 255), width=2)
    for i, l in enumerate(lines):
        lw = d.textlength(l, font=f)
        d.text((x + (bw - lw) / 2 if pos == 'bc' else x + px, y + py + i * lh - size * 0.08), l, font=f, fill=(255, 255, 255, 255) if pos != 'tr' else (210, 218, 232, 255))
    im.save(file); return file
def endcard(file):
    im = Image.new('RGB', (W, H), (13, 17, 27)); d = ImageDraw.Draw(im)
    logo = Image.open(os.path.join(ROOT, 'icons', 'icon128.png')).convert('RGBA').resize((256, 256), Image.LANCZOS)
    im.paste(logo, ((W - 256) // 2, 190), logo)
    def c(t, y, f, fill): d.text(((W - d.textlength(t, font=f)) / 2, y), t, font=f, fill=fill)
    c('Admin Toolkit for Salesforce', 490, ImageFont.truetype(FONT_B, 76), (255, 255, 255))
    c('Free and open source', 600, ImageFont.truetype(FONT_R, 44), (170, 184, 206))
    c('Chrome Web Store:  search  “Admin Toolkit for Salesforce”', 740, ImageFont.truetype(FONT_R, 40), (120, 176, 255))
    c('github.com/YonatanAshkenazi53/salesforce-toolkit', 810, ImageFont.truetype(FONT_R, 40), (120, 176, 255))
    c('Not affiliated with Salesforce', 960, ImageFont.truetype(FONT_R, 28), (110, 122, 144))
    im.save(file); return file

CUT = {b: chip('cut · wait skipped', os.path.join(OUT, 'work', 'cut-%d.png' % b), size=24, pos='tr', band=b) for b in (84, 150)}
CARD = endcard(os.path.join(OUT, 'work', 'endcard.png'))

def shot(name, m, off, dur, crop, chipfile=None, cut=False, band=84):
    """One clip: dur seconds from mark m (+off), cropped, exactly dur*30 frames."""
    out = os.path.join(OUT, 'clips', name + '.mp4'); n = round(dur * FPS)
    if m == 'card':
        ins = ['-loop', '1', '-framerate', str(FPS), '-i', CARD]; vf = '[0:v]format=yuv420p[b]'
    else:
        t = (marks[m]['t'] + LEAD) / 1000 + off
        avail = man['length'] / 1000 - (marks[m]['t'] / 1000 + off)
        if avail < dur: print('  note: %s needs %.1f s, the take has %.1f s after the mark - last frame held' % (name, dur, avail))
        w, h, x, y = crop
        ins = ['-ss', '%.3f' % max(0, t), '-i', SRC]
        fh = H - band; fw = int(W * fh / H) // 2 * 2
        vf = '[0:v]crop=%d:%d:%d:%d,scale=%d:%d:flags=lanczos,fps=%d,tpad=stop_mode=clone:stop_duration=6,pad=%d:%d:%d:0:color=0x0D111B,format=yuv420p[b]' % (w, h, x, y, fw, fh, FPS, W, H, (W - fw) // 2)
    k = 1; last = 'b'
    for f, en in ((chipfile, None), (CUT[band] if cut else None, "lt(t,2.2)")):
        if not f: continue
        ins += ['-loop', '1', '-i', f]
        vf += ';[%s][%d:v]overlay=0:0%s[o%d]' % (last, k, (":enable='%s'" % en) if en else '', k); last = 'o%d' % k; k += 1
    run(['ffmpeg', '-y', '-loglevel', 'error'] + ins + ['-filter_complex', vf, '-map', '[%s]' % last, '-frames:v', str(n), '-r', str(FPS), '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-pix_fmt', 'yuv420p',
         '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', out])
    return out

R = lambda name: marks[name]['rect']
VIEW = {'x': 232, 'y': 46, 'w': VW - 232 - 8, 'h': (VW - 240) * 9 / 16}          # the page without the side menu
FULL = dict(full=True)

# ── the narrated cut: scene = (start, length, chip, [shots]); shot = (mark, offset s, length s, crop options, cut label) ──
SCENES = [
    ('s1', 0, 9, 'One contact failed', [('why', 0.4, 9, dict(rect='why', pad=40, minw=860, wcap=800), False)]),
    ('s2', 9, 12, 'Two orgs: source and target', [('orgs', 0.6, 4.5, dict(rect=VIEW, pad=0, minw=0), False), ('deployment', 0.6, 7.5, dict(rect=VIEW, pad=0, minw=0), True)]),
    ('s3', 21, 14, 'One update · One insert', [('phone-differs', 0.3, 5.5, dict(rect='phone-differs', pad=70, minw=1060), False), ('contact-new', 0.3, 4, dict(rect='contact-new', pad=60, minw=1150), False), ('ticked', 0.3, 4.5, dict(rect='ticked', pad=40, minw=1200), False)]),
    ('s4', 35, 14, 'Blend the e-mail · Keep validation on', [('blend-email', 0.3, 5, dict(rect='blend-email', pad=60, minw=1000), False), ('rule-on', 0.3, 5.5, dict(rect='rule-on', pad=30, minw=1150), False), ('dry1-button', -0.7, 3.5, dict(rect='dry1-button', pad=200, minw=1200), False)]),
    ('s5', 49, 18, 'Why did Alex fail?', [('dry1-result', 0.3, 5.5, dict(rect='dry1-result', pad=24, minw=940, wcap=900), True), ('why', 0.4, 6.5, dict(rect='why', pad=40, minw=860, wcap=800), False), ('dept-empty', 0.3, 6, dict(rect='dept-empty', pad=110, minw=1100), False)]),
    ('s6', 67, 12, 'Fix the record', [('src-edit', 0.0, 4.6, dict(rect='src-edit', pad=260, minw=1000), False), ('src-saved', 0.2, 2.0, dict(rect={'x': 0, 'y': 0, 'w': 1180, 'h': 664}, pad=0, minw=0), False), ('rescan', -0.8, 1.6, dict(rect='rescan', pad=300, minw=1200), False), ('dry2-result', 0.3, 3.8, dict(rect='dry2-result', pad=24, minw=940, wcap=900), True)]),
    ('s7', 79, 14, 'Prediction vs. actual', [('dry2-result', 4.1, 2.6, dict(rect='dry2-result', pad=24, minw=940, wcap=900), False), ('deploy-plan', 0.3, 3.6, dict(rect='deploy-plan', pad=90, minw=1000), False), ('run-result', 0.3, 3.3, dict(rect='run-result', pad=24, minw=940, wcap=900), True), ('prediction-actual', 0.3, 4.5, dict(rect='prediction-actual', pad=50, minw=1100), False)]),
    ('s8', 93, 17, 'Check the target', [('tgt-record', 0.3, 7, dict(rect='tgt-record', pad=40, minw=940, wcap=900), True), ('history', 0.3, 3.5, dict(rect='history', pad=60, minw=1100), False), ('rollback-preview', 0.3, 6.5, dict(rect=VIEW, pad=0, minw=0), False)]),
    ('s9', 110, 10, None, [('card', 0, 10, None, False)]),
]
# ── the silent cut for Reddit: (mark, offset, length, crop options, caption, cut label) ──
REDDIT = [
    ('why', 0.4, 7, dict(rect='why', pad=40, minw=860, wcap=800), 'A dry run refused one contact —\nbefore a single record was saved', False),
    ('rule-on', 0.3, 5.5, dict(rect='rule-on', pad=30, minw=1150), "The target's validation rule stays on", False),
    ('dept-empty', 0.3, 6, dict(rect='dept-empty', pad=110, minw=1100), 'The rule needs a Department. It is empty.', False),
    ('src-edit', 0.0, 5, dict(rect='src-edit', pad=260, minw=1000), 'Fix it in the source org', False),
    ('src-saved', 0.2, 2.5, dict(rect={'x': 0, 'y': 0, 'w': 1180, 'h': 664}, pad=0, minw=0), 'Saved', False),
    ('rescan', -0.8, 2, dict(rect='rescan', pad=300, minw=1200), 'Rescan, then the dry run again', False),
    ('dry2-result', 0.3, 7, dict(rect='dry2-result', pad=24, minw=940, wcap=900), 'Now every record would be written', True),
    ('deploy-plan', 0.3, 4, dict(rect='deploy-plan', pad=90, minw=1000), 'Deploy the same selection', False),
    ('run-result', 0.3, 4.5, dict(rect='run-result', pad=24, minw=940, wcap=900), '2 records written', True),
    ('prediction-actual', 0.3, 6, dict(rect='prediction-actual', pad=50, minw=1100), 'The run did what the dry run said', False),
    ('tgt-record', 0.3, 8, dict(rect='tgt-record', pad=40, minw=940, wcap=900), 'In the target: Alex under Northwind Demo,\ne-mail blended', True),
    ('card', 0, 5, None, None, False),
]

def opts(o):
    o = dict(o); r = o.pop('rect', None); cap = o.pop('wcap', None)
    if isinstance(r, str): r = R(r)
    if r and cap: r = dict(r, w=min(r['w'], cap))      # the left part of a wide card: where its text is
    return crop_for(r, **o)
def concat(files, out):
    lst = os.path.join(OUT, 'work', 'concat.txt')
    open(lst, 'w', encoding='utf-8').write('\n'.join("file '%s'" % f.replace('\\', '/') for f in files))
    run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', out])

timeline = {'source': os.path.basename(SRC), 'screen': bool(man.get('screen')), 'scenes': [], 'reddit': []}
clips = []
for sid, start, length, cap, shots in SCENES:
    cf = chip(cap, os.path.join(OUT, 'work', sid + '-chip.png')) if cap else None
    tot = 0
    for i, (m, off, dur, o, cut) in enumerate(shots):
        name = '%s-%d-%s' % (sid, i + 1, m)
        clips.append(shot(name, m, off, dur, opts(o) if o else None, cf, cut)); tot += dur
        timeline['scenes'].append({'scene': sid, 'at': start + tot - dur, 'clip': name + '.mp4', 'mark': m, 'offset': off, 'length': dur, 'crop': opts(o) if o else None, 'chip': cap, 'cutLabel': cut})
    assert abs(tot - length) < 1e-6, (sid, tot, length)
silent = os.path.join(OUT, 'work', 'narrated-video.mp4'); concat(clips, silent)

# ── the narration: each line at its scene's start, measured from its own audio file ──
narr = json.load(open(NARR, encoding='utf-8')) if NARR and os.path.exists(NARR) else []
srt = []; ins = ['-i', silent, '-f', 'lavfi', '-t', '120', '-i', 'anullsrc=r=48000:cl=stereo']; fl = []; lab = []
for i, n in enumerate(narr):
    start = SCENES[i][1] + 0.35; f = os.path.join(os.path.dirname(NARR), 'voice', n['file']); d = probe(f)
    if d > SCENES[i][2] - 0.5: print('  WARNING: line %d is %.1f s in a %d s scene' % (i + 1, d, SCENES[i][2]))
    shutil.copy(f, os.path.join(OUT, 'audio', '%02d-%s%s' % (i + 1, SCENES[i][0], os.path.splitext(f)[1])))
    ins += ['-i', f]; fl.append('[%d:a]aresample=48000,aformat=channel_layouts=stereo,adelay=%d:all=1[a%d]' % (i + 2, round(start * 1000), i)); lab.append('[a%d]' % i)
    st = lambda s: '%02d:%02d:%02d,%03d' % (s // 3600, s % 3600 // 60, s % 60, round(s % 1 * 1000) % 1000)
    srt.append('%d\n%s --> %s\n%s\n' % (i + 1, st(start), st(start + d), n['text']))
    timeline.setdefault('narration', []).append({'at': start, 'seconds': round(d, 2), 'text': n['text']})
final = os.path.join(OUT, 'Toolkit-Deployment-120s.mp4')
if narr:
    fl.append('[1:a]%samix=inputs=%d:normalize=0:duration=first[a]' % (''.join(lab), len(lab) + 1))
    run(['ffmpeg', '-y', '-loglevel', 'error'] + ins + ['-filter_complex', ';'.join(fl), '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', '120', '-movflags', '+faststart', final])
    open(os.path.join(OUT, 'Toolkit-Deployment-120s.srt'), 'w', encoding='utf-8').write('\n'.join(srt))
else:
    shutil.copy(silent, final)
run(['ffmpeg', '-y', '-loglevel', 'error', '-ss', '49', '-i', final, '-t', '30', '-c:v', 'libx264', '-crf', '15', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', os.path.join(OUT, 'Toolkit-Pilot-30s.mp4')])

# ── Reddit ──
rclips = []; at = 0
for i, (m, off, dur, o, cap, cut) in enumerate(REDDIT):
    cf = chip(cap, os.path.join(OUT, 'work', 'r%02d-chip.png' % (i + 1)), size=44, pos='bc', band=150) if cap else None
    name = 'reddit-%02d-%s' % (i + 1, m)
    rclips.append(shot(name, m, off, dur, opts(o) if o else None, cf, cut, band=150))
    timeline['reddit'].append({'at': at, 'clip': name + '.mp4', 'mark': m, 'offset': off, 'length': dur, 'caption': cap, 'cutLabel': cut}); at += dur
concat(rclips, os.path.join(OUT, 'work', 'reddit-v.mp4'))
run(['ffmpeg', '-y', '-loglevel', 'error', '-i', os.path.join(OUT, 'work', 'reddit-v.mp4'), '-c', 'copy', '-an', '-movflags', '+faststart', os.path.join(OUT, 'Toolkit-Reddit.mp4')])

# ── thumbnail: the refusal, as recorded, with the title ──
run(['ffmpeg', '-y', '-loglevel', 'error', '-ss', '3', '-i', clips[0], '-frames:v', '1', os.path.join(OUT, 'work', 'thumb-src.png')])
th = Image.open(os.path.join(OUT, 'work', 'thumb-src.png')).convert('RGBA')
ov = Image.open(chip('Which rule blocked it?', os.path.join(OUT, 'work', 'thumb-chip.png'), size=58, pos='bc', band=84))
Image.alpha_composite(th, ov).convert('RGB').save(os.path.join(OUT, 'thumbnail.png'))
json.dump(timeline, open(os.path.join(OUT, 'timeline.json'), 'w', encoding='utf-8'), indent=1)

def frames(f): return int(subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f], capture_output=True, text=True).stdout.strip() or 0)
for f in ('Toolkit-Deployment-120s.mp4', 'Toolkit-Pilot-30s.mp4', 'Toolkit-Reddit.mp4'):
    p = os.path.join(OUT, f); print('%s: %.2f s, %d frames, %.1f MB' % (f, probe(p), frames(p), os.path.getsize(p) / 1e6))
