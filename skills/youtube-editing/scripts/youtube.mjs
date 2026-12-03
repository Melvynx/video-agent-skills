#!/usr/bin/env node
// Simple YouTube edit: a screen recording + a camera recording into one 1920x1080 video on a white background.
// Three views only, picked by what is said: `screen` (the screen big, the camera as a small rounded square bottom left),
// `split` (screen left, camera right), `cam` (the camera big). Rounded cards with a soft shadow, the views glide into
// each other (size and position eased over 0.6 s), silences cut from the sound itself, filler words and the hand-written
// cuts (retakes, mistakes, asides) removed, voice at -14 LUFS. No captions, no music. Always 1080p.
// Node 20+ and ffmpeg only, macOS, Windows and Linux. Words: ElevenLabs Scribe with a key, else whisper.cpp (short-editing).
// Render: segments in parallel, the Apple hardware encoder when there, YUV all along, masks drawn by Node.
//
//   node youtube.mjs init <dir> --screen <file> --cam <file> [--offset <s>] [--audio cam|screen]
//   node youtube.mjs words <dir> [lang]
//   node youtube.mjs plan <dir> [--force]
//   node youtube.mjs render <dir> [--draft] [--from <s>] [--to <s>]
//   node youtube.mjs stills <dir> [--visuals]
//   node youtube.mjs review <dir>
//   node youtube.mjs find <dir> <words said>      (prints when they are said, camera time and video time)
// Visuals (optional): plan.json `motion`, four modes (float, side, board, bottom), each thing arriving on its word with a
// light sound made in code. Captured from templates/card.html by the short-editing engine.
//   node youtube.mjs shot <dir> <url> <name>       a web page as it looks -> assets/images/<name>.png
//   node youtube.mjs grab <dir> <camera s> <name>   a frame of the screen recording (--cam: of the camera) -> assets/images/<name>.png
//
// <dir> = video-agent/edits/youtube-<slug>. Files: project.json (sources), assets/words-scribe.json (words),
// files/plan.json (the cuts and the views, the one file to edit), files/transcript.md (what is said, with times and the
// draft view), output/youtube-<slug>.mp4, stills/sheet.jpg. Every time in plan.json is a time of the CAMERA recording.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILLS = path.resolve(HERE, '..', '..');
const ENGINE = path.join(SKILLS, 'short-editing', 'engine');
const exists = f => { try { return fs.existsSync(f); } catch { return false; } };
const plat = exists(path.join(ENGINE, 'platform.mjs')) ? await import(pathToFileURL(path.join(ENGINE, 'platform.mjs')).href) : null;
const FFMPEG = plat?.FFMPEG || process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = plat?.FFPROBE || process.env.FFPROBE_PATH || 'ffprobe';

const FPS = 30, SR = 48000;
const FILLERS = /^(euh|heu|hum|hmm|uh|um|uhm|erm|eh)[,.!?…]*$/i;   // said alone, never a real word
const W0 = 1920, H0 = 1080;

// ---- the look (1920x1080 coordinates). Edit here to change it everywhere.
const LOOK = {
  bg: '#F5F5F4',          // the white background
  radius: 26,             // corner radius of every card (a card that fills the frame has square corners, no white border)
  shadow: 0.20,           // shadow strength (0 = none)
  dur: 0.6,               // length of a view change, seconds
  accent: '#2F6BFF',      // the one accent color of the visuals (plan.json "accent" changes it for one video)
};
const FULL = { x: 0, y: 0, w: 1920, h: 1080 };   // full screen and full cam fill the frame, edge to edge
const VIEWS = {
  screen: { screen: FULL, cam: { x: 48, y: 772, w: 260, h: 260 } },
  split: { screen: { x: 56, y: 188, w: 1252, h: 704 }, cam: { x: 1336, y: 188, w: 528, h: 704 } },
  cam: { screen: { x: -1350, y: 188, w: 1252, h: 704 }, cam: FULL },
  side: { screen: { x: -1350, y: 188, w: 1252, h: 704 }, cam: { x: 1196, y: 150, w: 668, h: 780 } },   // a visual drawn on the left, the face on the right
};

// ---- small helpers
const die = m => { console.error(m); process.exit(1); };
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const flag = name => process.argv.includes('--' + name);
const readJSON = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJSON = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); };
const r3 = x => Math.round(x * 1000) / 1000;
const snap = x => Math.round(x * FPS) / FPS;
const tc = s => { s = Math.max(0, s); const m = Math.floor(s / 60), r = s - m * 60; return `${String(m).padStart(2, '0')}:${r.toFixed(1).padStart(4, '0')}`; };
const run = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 30, ...opts }); if (r.status) die(`${path.basename(cmd)} failed:\n${(r.stderr || '').slice(-1500)}`); return r; };
const probe = f => {
  const r = run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', f]);
  const j = JSON.parse(r.stdout), v = j.streams.find(s => s.codec_type === 'video');
  return { dur: +j.format.duration, w: v?.width || 0, h: v?.height || 0, video: !!v, audio: j.streams.some(s => s.codec_type === 'audio') };
};

function project(dir) {
  const D = path.resolve(dir), pj = path.join(D, 'project.json');
  if (!exists(pj)) die(`no project at ${dir}: run init first`);
  const P = readJSON(pj);
  return { D, P, slug: path.basename(D).replace(/^youtube-/, ''), plan: path.join(D, 'files/plan.json'), words: path.join(D, 'assets/words-scribe.json') };
}

// ---- init
function init(dir) {
  const screen = arg('screen'), cam = arg('cam');
  if (!screen || !cam) die('usage: youtube.mjs init <dir> --screen <file> --cam <file> [--offset <s>] [--audio cam|screen]');
  for (const f of [screen, cam]) if (!exists(f)) die(`not found: ${f}`);
  const S = probe(screen), C = probe(cam);
  if (!S.video || !C.video) die('both files need a video track');
  const audio = arg('audio', C.audio ? 'cam' : S.audio ? 'screen' : null);
  if (!audio) die('no audio in either file: the voice is needed to cut and to pick the views');
  const D = path.resolve(dir);
  for (const d of ['assets', 'files', 'output', 'stills']) fs.mkdirSync(path.join(D, d), { recursive: true });
  const offset = +arg('offset', 0);
  const P = {
    screen: path.resolve(screen), cam: path.resolve(cam), audio, offset,
    screenSize: [S.w, S.h], camSize: [C.w, C.h], duration: r3(C.dur),
    camFocus: [0.5, 0.4],   // the point of the camera (0..1) kept in the middle of every card: x = the nose
  };
  writeJSON(path.join(D, 'project.json'), P);
  console.log(`init: ${path.relative(process.cwd(), D)}  screen ${S.w}x${S.h} ${S.dur.toFixed(1)}s, cam ${C.w}x${C.h} ${C.dur.toFixed(1)}s, voice from ${audio}, offset ${offset}s`);
  if (Math.abs(S.dur - C.dur) > 2) console.log(`warning: the two files differ by ${(S.dur - C.dur).toFixed(1)}s. If they did not start together, set --offset (screen time = camera time + offset).`);
}

// ---- words: ElevenLabs Scribe when a key is set (it hears every retake and false start), else whisper.cpp (free, offline)
function elevenKey() {
  const k = process.env.ELEVENLABS_API_KEY || process.env.ELEVEN_KEY;
  if (k) return k;
  for (const f of [path.join(process.cwd(), 'video-agent', '.env'), path.join(process.cwd(), '.env')]) {
    const m = exists(f) && /^\s*(?:export\s+)?(?:ELEVENLABS_API_KEY|ELEVEN_KEY)\s*=\s*["']?([^"'\s#]+)/m.exec(fs.readFileSync(f, 'utf8'));
    if (m) return m[1];
  }
  return null;
}
async function scribe(D, lang, wav, key) {
  const w16 = path.join(D, 'assets/voice-16k.flac'), t0 = Date.now();
  run(FFMPEG, ['-v', 'error', '-y', '-i', wav, '-ac', '1', '-ar', '16000', w16]);
  console.log('words: ElevenLabs Scribe (about 1 min for 15 min of video)');
  for (let k = 1; ; k++) {
    const fd = new FormData();
    fd.append('model_id', 'scribe_v1'); fd.append('timestamps_granularity', 'word'); fd.append('tag_audio_events', 'false');
    if (lang) fd.append('language_code', lang);
    fd.append('file', new Blob([fs.readFileSync(w16)], { type: 'audio/flac' }), 'voice.flac');
    let r;
    try { r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': key }, body: fd, signal: AbortSignal.timeout(900000) }); }
    catch (e) { if (k >= 3) throw e; await new Promise(z => setTimeout(z, 5000 * k)); continue; }
    if (!r.ok) { if (k >= 3 || ![429, 500, 502, 503, 504].includes(r.status)) die(`ElevenLabs HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`); await new Promise(z => setTimeout(z, 5000 * k)); continue; }
    const res = await r.json();
    fs.writeFileSync(path.join(D, 'assets/words-scribe.json'), JSON.stringify(res, null, 2));
    console.log(`words: ${(res.words || []).filter(w => w.type === 'word').length} words (${((Date.now() - t0) / 1000).toFixed(0)}s, Scribe) -> assets/words-scribe.json`);
    return;
  }
}
async function words(dir, lang) {
  const { D, P } = project(dir);
  const wav = path.join(D, 'assets/voice.wav');
  const src = P.audio === 'screen' ? P.screen : P.cam;
  if (!exists(wav)) run(FFMPEG, ['-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-ar', String(SR), '-c:a', 'pcm_s16le', wav]);
  const key = elevenKey();
  if (key && !flag('whisper')) return scribe(D, lang || P.lang, wav, key);
  const wm = path.join(ENGINE, 'whisper.mjs');
  if (!exists(wm)) die('the short-editing skill is needed next to this one (its whisper.cpp setup): node <skills>/short-editing/engine/setup.mjs');
  const { whisperWords } = await import(pathToFileURL(wm).href);
  await whisperWords(D, lang || P.lang, wav);
}

// ---- plan: silence cuts + a draft of the views from what moves on the screen
function loadWords(file) {
  if (!exists(file)) die('no words yet: run words first');
  return readJSON(file).words.filter(w => w.type === 'word');
}

// where the voice really is, from the sound itself (10 ms windows): word timings smear over pauses, the waveform does not.
// Threshold between the room noise and the voice level, holes under 0.15 s filled (inside words), blips under 0.08 s dropped.
function readWav(wav) {
  const buf = fs.readFileSync(wav), at = buf.indexOf('data') + 8;
  return new Int16Array(buf.buffer, buf.byteOffset + at, Math.floor((buf.length - at) / 2));
}
function speechOf(wav) {
  const pcm = readWav(wav), N = SR / 100, n = Math.floor(pcm.length / N), db = new Float32Array(n);
  for (let i = 0; i < n; i++) { let e = 0; for (let k = i * N; k < (i + 1) * N; k++) e += pcm[k] * pcm[k]; db[i] = 10 * Math.log10(e / N / 32768 / 32768 + 1e-12); }
  const sorted = Float32Array.from(db).sort(), pct = p => sorted[Math.floor(p * (n - 1))];
  const floor = pct(0.1), loud = pct(0.97), thr = Math.max(floor + 14, loud - 22);
  const on = Array.from(db, v => v > thr);
  const runs = []; let a = -1;
  for (let i = 0; i <= n; i++) { if (i < n && on[i]) { if (a < 0) a = i; } else if (a >= 0) { runs.push([a / 100, i / 100]); a = -1; } }
  const merged = [];
  for (const r of runs) { const l = merged.at(-1); if (l && r[0] - l[1] < 0.15) l[1] = r[1]; else merged.push([...r]); }
  return { thr: r3(thr), floor: r3(floor), loud: r3(loud), regions: merged.filter(([x, y]) => y - x >= 0.08).map(([x, y]) => [r3(x), r3(y)]) };
}

// keeps (camera time): the voice regions with 0.07 s before and 0.12 s after, so no pause longer than about 0.35 s stays.
// A silence where the screen moves (a demo without words) is kept up to 3 s (longer: its first and last 1.5 s).
// Then the cuts written by hand (retakes, mistakes, dead moments) come out.
function keepsOf(ws, P, plan, act = [], speech = null) {
  const lead = 0.07, tail = 0.12, merge = plan.pause ?? 0.15;
  const moves = (a, b) => act.some(x => x.v > 1.2 && x.t > a && x.t < b);
  let regions = speech?.regions || ws.map(w => [w.start, w.end]);
  // a word the threshold missed (a quiet word end) still gets in
  for (const w of ws) if (!regions.some(([a, b]) => b > w.start && a < w.end)) regions.push([w.start, w.end]);
  // a sound with no word in it is noise (fixing the mic, a clap, the chair, reaching for the stop button): out.
  // So nothing before the first word and nothing after the last one.
  const said = ws.filter(w => !FILLERS.test(w.text));
  regions = regions.filter(([a, b]) => said.some(w => w.end > a && w.start < b)).sort((x, y) => x[0] - y[0]);
  let keeps = [];
  for (const [ra, rb] of regions) {
    const a = Math.max(0, ra - lead), b = Math.min(P.duration, rb + tail), last = keeps.at(-1);
    const gap = last ? a - last[1] : 0;
    if (last && (gap < merge || (gap <= 3 && moves(last[1], a)))) last[1] = Math.max(last[1], b);
    else if (last && moves(last[1], a)) { last[1] += 1.5; keeps.push([a - 1.5, b]); }
    else keeps.push([a, b]);
  }
  // filler words (euh, um...) come out on their own, with the breath around them
  const fill = plan.fillers === false ? [] : ws.filter(w => FILLERS.test(w.text)).map((w, i, all) => [w.start - 0.03, w.end + 0.03]);
  for (const [a, b] of [...(plan.cut || []), ...fill]) {
    keeps = keeps.flatMap(([x, y]) => (b <= x || a >= y) ? [[x, y]] : [[x, a], [b, y]].filter(([p, q]) => q - p > 0.08));
  }
  if (said.length) {
    const first = said[0].start - lead, last = said.at(-1).end + tail;
    keeps = keeps.map(([a, b]) => [Math.max(a, first), Math.min(b, last)]).filter(([a, b]) => b > a);
  }
  return keeps.map(([a, b]) => [snap(a), snap(b)]).filter(([a, b]) => b - a >= 3 / FPS);
}
function loadKeeps(D, P, plan) {
  const ws = loadWords(path.join(D, 'assets/words-scribe.json'));
  const af = path.join(D, 'assets/activity.json'), sf = path.join(D, 'assets/speech.json');
  return keepsOf(ws, P, plan, exists(af) ? readJSON(af) : [], exists(sf) ? readJSON(sf) : null);
}

// screen activity per 0.5 s (mean pixel change at 160x90), camera time
function activity(P) {
  const w = 160, h = 90, step = 0.5;
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', P.screen, '-vf', `fps=${1 / step},scale=${w}:${h},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 2 ** 31 });
  if (r.status) die(`ffmpeg could not read the screen: ${String(r.stderr).slice(-400)}`);
  const buf = r.stdout, n = Math.floor(buf.length / (w * h)), out = [];
  for (let i = 1; i < n; i++) {
    let s = 0; const a = (i - 1) * w * h, b = i * w * h;
    for (let k = 0; k < w * h; k++) s += Math.abs(buf[b + k] - buf[a + k]);
    out.push({ t: i * step - P.offset, v: s / (w * h) });
  }
  return out;
}

function draftViews(P, keeps, act) {
  const end = keeps.at(-1)[1], start = keeps[0][0];
  const moving = t => act.some(a => a.v > 1.2 && Math.abs(a.t - t) <= 2.5);
  // one label per second of the voice, then merged into shots of 4 s or more
  const secs = [];
  for (const [a, b] of keeps) for (let t = Math.ceil(a); t < b; t++) secs.push(t);
  let shots = [];
  let still = 0;
  for (const t of secs) {
    let v;
    if (t - start < 8 || end - t < 8) v = 'cam';            // the intro and the outro on the face
    else if (moving(t)) { v = 'screen'; still = 0; }
    else { still++; v = still >= 12 ? 'cam' : still >= 5 ? 'split' : 'screen'; }
    const last = shots.at(-1);
    if (last && last.view === v) continue;
    shots.push({ t, view: v });
  }
  // no shot under 4 s: a short one takes the view before it
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 1; i < shots.length; i++) {
      const next = i + 1 < shots.length ? shots[i + 1].t : end;
      if (next - shots[i].t < 4) { shots.splice(i, 1); changed = true; break; }
    }
    for (let i = 1; i < shots.length; i++) if (shots[i].view === shots[i - 1].view) { shots.splice(i, 1); changed = true; break; }
  }
  return shots.map(s => [s.t, s.view]);
}

function plan(dir) {
  const { D, P, plan: pf, words: wf } = project(dir);
  const ws = loadWords(wf);
  const old = exists(pf) ? readJSON(pf) : {};
  const af = path.join(D, 'assets/activity.json');
  if (!exists(af) || flag('force')) { console.log('plan: measuring what moves on the screen (about 1 s per minute of video)'); writeJSON(af, activity(P)); }
  const act = readJSON(af);
  const sf = path.join(D, 'assets/speech.json'), wav = path.join(D, 'assets/voice.wav');
  if (!exists(sf) || flag('force')) { const sp = speechOf(wav); writeJSON(sf, sp); console.log(`plan: voice found above ${sp.thr} dB (room ${sp.floor} dB, voice ${sp.loud} dB), ${sp.regions.length} regions`); }
  const keeps = keepsOf(ws, P, old, act, readJSON(sf));
  let views = old.views;
  if (!views || flag('force')) views = draftViews(P, keeps, act);
  const p = { pause: old.pause ?? 0.15, fillers: old.fillers ?? true, cut: old.cut || [], views, ...(old.motion ? { motion: old.motion } : {}) };
  writeJSON(pf, p);
  // transcript: one line per sentence, camera time, with the view at that moment
  const viewAt = t => { let v = views[0][1]; for (const [k, name] of views) if (k <= t + 1e-6) v = name; return v; };
  const lines = [];
  let cur = null;
  for (const w of ws) {
    if (!cur) cur = { t: w.start, text: [] };
    cur.text.push(w.text);
    if (/[.!?…]$/.test(w.text) || cur.text.length >= 22) { lines.push(cur); cur = null; }
  }
  if (cur) lines.push(cur);
  const kept = keeps.reduce((s, [a, b]) => s + b - a, 0);
  const md = [`# ${path.basename(D)}`, '', `Camera time. View = the view at that moment in files/plan.json. Cut: ${tc(P.duration)} -> ${tc(kept)}.`, '',
    ...lines.map(l => `${tc(l.t)}  [${viewAt(l.t)}]  ${l.text.join(' ')}`)].join('\n');
  fs.writeFileSync(path.join(D, 'files/transcript.md'), md + '\n');
  const time = { screen: 0, split: 0, cam: 0 };
  views.forEach(([t, v], i) => { time[v] += (views[i + 1]?.[0] ?? keeps.at(-1)[1]) - t; });
  console.log(`plan: ${keeps.length} keeps, ${tc(P.duration)} -> ${tc(kept)}, ${views.length} shots (screen ${Math.round(time.screen)}s, split ${Math.round(time.split)}s, cam ${Math.round(time.cam)}s) -> files/plan.json, files/transcript.md`);
}

// ---- visuals (plan.json `motion`): four modes, one per beat, mixed in one video. Every time = camera time.
//   float  : the camera stays full, blurred and dimmed; ONE thing floats over it (a logo, a post, a number, a punch word)
//   side   : the visual drawn straight on the white background on the left, the face slides to the right
//   board  : the white background takes the whole frame, one big illustration on it (a diagram, a page, a comparison)
//   bottom : the camera stays sharp, a frosted band at the bottom with 1 to 4 steps said out loud
// kinds: title {title, sub, subAt}, list {title, items}, number {value, label}, image {img, title, sub},
//        logos {items: [{img, at}], sub}, flow {items: [{img | code, text, at}]}, steps (bottom) {items: [{text, at}]}
// *word* = the word in the accent color. Images: files of the project (assets/images/x.png): `shot` and `grab` make them.
const MODES = {
  float: { view: 'cam', area: { x: 260, y: 140, w: 1400, h: 800 }, blur: 'full' },
  side: { view: 'side', area: { x: 72, y: 120, w: 1080, h: 840 } },
  board: { view: null, area: { x: 120, y: 100, w: 1680, h: 880 } },
  bottom: { view: 'cam', area: { x: 160, y: 900, w: 1600, h: 112 }, blur: 'band' },   // the band hugs its steps: w set per beat
};
const BEAT_IN = 0.15;
// the bottom band hugs its steps with 40 px on each side (text width estimated: Inter 44 px semibold, about 0.56 em a character)
function bandArea(c) {
  const list = c.items?.length ? c.items : [{ text: c.title || '' }], n = list.length > 1;
  const w = list.reduce((s, it) => s + String(it.text || '').replace(/\*/g, '').length * 44 * 0.56 + (n ? 62 + 18 : 0), 0) + 56 * (list.length - 1) + 80;
  const W = Math.min(1720, Math.round(w / 2) * 2), A = MODES.bottom.area;
  return { x: Math.round((1920 - W) / 2), y: A.y, w: W, h: A.h };
}
function viewsOf(pl) {
  let views = (pl.views || [[0, 'cam']]).slice().sort((a, b) => a[0] - b[0]);
  const at = t => { let v = views[0][1]; for (const [k, name] of views) if (k <= t + 1e-6) v = name; return v; };
  for (const c of (pl.motion || []).slice().sort((a, b) => a.at - b.at)) {
    const after = at(c.to), m = MODES[c.mode] || MODES.side;
    views = [...views.filter(([t]) => t < c.at || t >= c.to), [c.at, m.view || after], [c.to, after]].sort((a, b) => a[0] - b[0]);
  }
  return views;
}
// the beats on the output timeline, with the moments a sound plays (each thing arriving)
function beatsOf(pl, map) {
  return (pl.motion || []).map((c, i) => {
    const mode = MODES[c.mode] ? c.mode : 'side', start = map(c.at), dur = Math.max(1, map(c.to) - start), rel = t => t == null ? undefined : r3(Math.max(0, map(t) - start));
    const img = f => f ? path.posix.join('..', '..', f) : undefined;
    const { at, to, ...rest } = c;
    const items = (c.items || []).map(it => ({ ...it, at: rel(it.at), img: img(it.img) }));
    const cfg = { ...rest, mode, kind: c.kind || (mode === 'bottom' ? 'steps' : 'title'), dur: r3(dur), accent: pl.accent || LOOK.accent, area: mode === 'bottom' ? bandArea(c) : MODES[mode].area,
      subAt: rel(c.subAt), imgAt: rel(c.imgAt), img: img(c.img), items };
    const first = mode === 'bottom' && items.length ? [] : [BEAT_IN], lead = cfg.title && mode !== 'bottom' ? 1 : 0;
    const hits = [...first.map(t => ({ t, kind: mode === 'float' || mode === 'board' ? 'soft' : 'pop' })),
      ...items.map((it, k) => ({ t: it.at ?? BEAT_IN + 0.35 * (k + lead), kind: mode === 'bottom' ? 'step' : 'pop', n: k })),
      ...(cfg.sub ? [{ t: cfg.subAt ?? BEAT_IN + 0.35 * (items.length + 1), kind: 'pop' }] : [])]
      .sort((x, y) => x.t - y.t).filter((h, k, all) => !k || h.t - all[k - 1].t > 0.1);
    return { i, mode, start: r3(start), dur: r3(dur), cfg, hits: hits.map(h => ({ ...h, t: r3(start + h.t) })), file: `assets/motion/beat-${i + 1}.mov` };
  });
}
// capture the beats that changed (templates/card.html, through the short-editing engine's capture, with transparency)
function captureBeats(D, beats) {
  if (!beats.length) return;
  const tpl = fs.readFileSync(path.join(HERE, '..', 'templates', 'card.html'), 'utf8');
  const short = path.join(ENGINE, 'short.mjs');
  if (!exists(short)) die('visuals need the short-editing skill next to this one (its capture): node <skills>/short-editing/engine/setup.mjs');
  fs.mkdirSync(path.join(D, 'assets/motion'), { recursive: true });
  measureBands(D, beats, tpl);
  for (const b of beats) {
    for (const f of [b.cfg.img, ...b.cfg.items.map(it => it.img)].filter(Boolean))
      if (!exists(path.join(D, 'assets/motion', f))) die(`visual ${b.i + 1}: image not found: ${path.relative(D, path.join(D, 'assets/motion', f))}`);
    const sig = JSON.stringify({ cfg: b.cfg, tpl: tpl.length }), sf = path.join(D, b.file + '.json');
    if (exists(path.join(D, b.file)) && exists(sf) && fs.readFileSync(sf, 'utf8') === sig) continue;
    const html = path.join(D, `assets/motion/beat-${b.i + 1}.html`);
    fs.writeFileSync(html, tpl.replace('<head>', `<head>\n<script>window.CONFIG = ${JSON.stringify(b.cfg)};</script>`));
    console.log(`render: visual ${b.i + 1} (${b.mode} ${b.cfg.kind}, ${b.dur.toFixed(1)} s)`);
    run(process.execPath, [short, 'capture', D, html, '--dur', String(b.dur), '--size', '1920x1080', '--alpha', '--out', path.join(D, b.file)], { stdio: ['ignore', 'ignore', 'pipe'] });
    fs.writeFileSync(sf, sig);
  }
}
// the bottom band hugs its steps: measured in Chrome with the engine's fonts, so the blur under it fits the border exactly
function measureBands(D, beats, tpl) {
  const todo = beats.filter(b => b.mode === 'bottom');
  if (!todo.length) return;
  const faces = fs.readFileSync(path.join(ENGINE, 'short.html'), 'utf8').match(/@font-face[^}]*\}/g).join('\n')
    .replace(/url\('fonts\//g, `url('${pathToFileURL(path.join(ENGINE, 'fonts')).href}/`);
  const pages = todo.map(b => tpl.replace('<head>', `<head>\n<style>${faces}</style>\n<script>window.CONFIG = ${JSON.stringify({ ...b.cfg, measure: true })};</script>`));
  const job = path.join(D, 'assets/motion/.measure.json');
  fs.writeFileSync(job, JSON.stringify(pages));
  const code = `const { createRequire } = require('node:module'); const fs = require('node:fs');
    const { chromium } = createRequire(${JSON.stringify(path.join(ENGINE, 'package.json'))})('playwright-core');
    (async () => { const b = await chromium.launch({ executablePath: ${JSON.stringify(plat?.CHROME || '')} || undefined, headless: true });
      const p = await b.newPage({ viewport: { width: 1920, height: 1080 } }); const out = [];
      for (const html of JSON.parse(fs.readFileSync(${JSON.stringify(job)}, 'utf8'))) {
        await p.setContent(html); await p.evaluate(() => document.fonts.ready);
        out.push(await p.evaluate(() => Math.ceil(document.getElementById('band').getBoundingClientRect().width))); }
      console.log(JSON.stringify(out)); await b.close(); })();`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  fs.rmSync(job, { force: true });
  let widths;
  try { widths = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { console.log('render: could not measure the bottom bands, estimated instead'); return; }
  todo.forEach((b, i) => { const w = Math.min(1720, Math.round(widths[i] / 2) * 2 + 4); b.cfg.area = { ...b.cfg.area, x: Math.round((1920 - w) / 2), w }; });
}
// light sounds made in code, only when something appears (never on an exit or a view change), about 22 dB under the voice:
// pop = a thing arriving, soft = a float or a board opening, step = a step of the bottom band (one note higher each)
function addPops(file, hits) {
  if (!hits.length) return;
  const buf = fs.readFileSync(file), at = buf.indexOf('data') + 8;
  const pcm = new Int16Array(buf.buffer, buf.byteOffset + at, Math.floor((buf.length - at) / 2));
  const make = h => {
    const soft = h.kind === 'soft', base = h.kind === 'step' ? 600 * Math.pow(2, (h.n || 0) * 3 / 12) : soft ? 300 : 540;
    const len = Math.round((soft ? 0.25 : 0.12) * SR), o = new Float32Array(len), amp = 32767 * Math.pow(10, (soft ? -25 : -24) / 20);
    let ph1 = 0, ph2 = 0, seed = 7;
    for (let k = 0; k < len; k++) {
      const t = k / SR, f = base + base * 0.7 * Math.exp(-t / 0.018), env = Math.min(1, t / (soft ? 0.008 : 0.003)) * Math.exp(-t / (soft ? 0.07 : 0.028));
      ph1 += 2 * Math.PI * f / SR; ph2 += 2 * Math.PI * f * 2.01 / SR;
      seed = (seed * 16807) % 2147483647;
      const air = soft ? 0.35 * ((seed / 2147483647) * 2 - 1) * Math.exp(-t / 0.03) : 0;
      o[k] = amp * env * (Math.sin(ph1) + 0.25 * Math.sin(ph2) + air);
    }
    return o;
  };
  for (const h of hits) {
    const o = make(h), i0 = Math.round(h.t * SR);
    for (let k = 0; k < o.length && i0 + k < pcm.length; k++) if (i0 + k >= 0) pcm[i0 + k] = Math.max(-32768, Math.min(32767, pcm[i0 + k] + o[k]));
  }
  fs.writeFileSync(file, buf);
  // the sounds land on top of the leveled voice: limit again (a click overshoots in AAC more than a voice), so the peaks stay under -1.5 dB
  const tmp = file.replace(/\.wav$/, '-lim.wav');
  run(FFMPEG, ['-v', 'error', '-y', '-i', file, '-af', `volume=0.6dB,alimiter=limit=0.72:attack=1:release=60:level=false,aresample=${SR}`, '-c:a', 'pcm_s16le', tmp]);
  fs.renameSync(tmp, file);
}
// a real thing for a visual: a web page as it looks (shot) or a frame of the recordings (grab), into assets/images/
async function shot(dir, url, name) {
  const { D } = project(dir);
  if (!url || !name) die('usage: shot <dir> <url> <name> [--size 1440x900] [--crop x,y,w,h]');
  const { createRequire } = await import('node:module');
  let chromium;
  try { ({ chromium } = createRequire(path.join(ENGINE, 'package.json'))('playwright-core')); } catch { die('run the short-editing setup first: node <skills>/short-editing/engine/setup.mjs'); }
  const [w, h] = String(arg('size', '1440x900')).split('x').map(Number), out = path.join(D, 'assets/images', `${name}.png`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const b = await chromium.launch({ executablePath: plat?.CHROME, headless: true });
  try {
    const page = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1, locale: 'fr-FR' });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const crop = arg('crop');   // x,y,w,h: keep only that part (a cookie banner at the bottom, a header)
    await page.screenshot({ path: out, ...(crop ? { clip: Object.fromEntries(crop.split(',').map(Number).map((v, i) => [['x', 'y', 'width', 'height'][i], v])) } : {}) });
  } finally { await b.close(); }
  console.log(`shot: ${url} -> ${path.relative(process.cwd(), out)} (look at it: a cookie banner or a login wall means another page)`);
}
function grab(dir, t, name) {
  const { D, P } = project(dir);
  if (t == null || !name) die('usage: grab <dir> <camera s> <name> [--cam] [--crop x,y,w,h]');
  const cam = flag('cam'), crop = arg('crop'), out = path.join(D, 'assets/images', `${name}.png`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  run(FFMPEG, ['-v', 'error', '-y', '-ss', String(cam ? +t : +t + P.offset), '-i', cam ? P.cam : P.screen, '-frames:v', '1',
    ...(crop ? ['-vf', (([x, y, w, h]) => `crop=${w}:${h}:${x}:${y}`)(crop.split(','))] : []), out]);
  console.log(`grab: ${cam ? 'camera' : 'screen'} at ${t}s -> ${path.relative(process.cwd(), out)}`);
}

// ---- render
function mapper(keeps) {
  const outStart = []; let acc = 0;
  for (const [a, b] of keeps) { outStart.push(acc); acc += b - a; }
  // camera time -> output time (a time inside a cut lands on the next keep)
  const map = t => {
    for (let i = 0; i < keeps.length; i++) {
      const [a, b] = keeps[i];
      if (t < a) return outStart[i];
      if (t <= b) return outStart[i] + t - a;
    }
    return acc;
  };
  return { map, total: acc };
}

const n = x => String(Math.round(x * 100) / 100);
// an eased track: v0 + sum of (v_i - v_{i-1}) * smootherstep((t - t_i) / dur). tv = the time variable of the filter.
function track(keys, prop, s, tv = 't') {
  let e = n(keys[0].rect[prop] * s);
  for (let i = 1; i < keys.length; i++) {
    const dv = (keys[i].rect[prop] - keys[i - 1].rect[prop]) * s;
    if (Math.abs(dv) < 0.01) continue;
    e += `+${n(dv)}*(st(0,clip((${tv}-${r3(keys[i].t)})/${LOOK.dur},0,1));ld(0)*ld(0)*ld(0)*(ld(0)*(6*ld(0)-15)+10))`;
  }
  return e;
}

// One card: the source covering its rect, cut by a rounded mask, with a soft shadow under it.
// No frame ever changes size inside the graph (ffmpeg drops frames when a size changes mid-stream): the source is
// scaled once (lanczos) to its biggest size, then `perspective` places it on the frame each frame. The rounded mask is
// drawn by Node (anti-aliased, the same eased track) and piped in: drawing it in ffmpeg cost 3x the render time.
function cardGraph(name, input, maskIn, keys, srcSize, focus, s, OW, OH) {
  const A = srcSize[0] / srcSize[1], R = Math.round(LOOK.radius * s);
  const cover = (w, h) => Math.max(w, h * A);
  const PW = Math.ceil(Math.max(...keys.map(k => cover(k.rect.w, k.rect.h))) * s / 2) * 2, PH = Math.ceil(PW / A / 2) * 2;
  const g = [];
  // the picture: perspective knows only the input frame number (in)
  {
    // each corner is one short expression: the tracks are computed once into variables (st/ld), not repeated
    const tv = `((in-1)/${FPS})`, X = track(keys, 'x', s, tv), Y = track(keys, 'y', s, tv), Wd = track(keys, 'w', s, tv), Ht = track(keys, 'h', s, tv);
    // 1 = x, 2 = y, 3 = w, 4 = h, 5 = cover w, 6 = cover h, 7 = left, 8 = top (min(max()) and not clip(): clip() gives NaN
    // when its bounds cross by a rounding error, and perspective fails on NaN)
    const base = `st(1,${X});st(2,${Y});st(3,${Wd});st(4,${Ht});st(5,max(ld(3),ld(4)*${A}));st(6,ld(5)/${A});` +
      `st(7,min(max(ld(1)+ld(3)/2-ld(5)*${focus[0]},ld(1)+ld(3)-ld(5)),ld(1)));st(8,min(max(ld(2)+ld(4)/2-ld(6)*${focus[1]},ld(2)+ld(4)-ld(6)),ld(2)))`;
    const px = right => `'${base};ld(7)${right ? `+ld(5)/${PW}*${OW}` : ''}'`, py = low => `'${base};ld(8)${low ? `+ld(6)/${PH}*${OH}` : ''}'`;
    // YUV all along (the video's own format): RGBA cost 4x more per frame
    g.push(`${input}scale=${PW}:${PH}:flags=bicubic,format=yuv420p,pad=${OW}:${OH}:0:0:black,` +
      `perspective=x0=${px(0)}:y0=${py(0)}:x1=${px(1)}:y1=${py(0)}:x2=${px(0)}:y2=${py(1)}:x3=${px(1)}:y3=${py(1)}:sense=destination:eval=frame[${name}pic]`);
  }
  // the mask comes from Node (maskStream below), one gray frame per frame, both cards side by side
  g.push(`${maskIn}split=2[${name}mask][${name}ms]`);
  // shadow: the mask moved down, blurred at quarter size
  const dy = Math.round(14 * s), qq = 4;
  g.push(`[${name}ms]crop=${OW}:${OH - dy}:0:0,pad=${OW}:${OH}:0:${dy},scale=${OW / qq}:${OH / qq},boxblur=${Math.round(9 * s)}:2,scale=${OW}:${OH},format=gray,lut=y='val*${LOOK.shadow}'[${name}sm]`);
  g.push(`color=black:s=${OW}x${OH}:r=${FPS},format=yuv420p[${name}sb]`);
  g.push(`[${name}sb][${name}sm]alphamerge[${name}shadow]`);
  g.push(`[${name}pic][${name}mask]alphamerge[${name}card]`);
  return g;
}

// the same eased track in JS, for the mask (t in seconds of the output)
const ease = u => u * u * u * (u * (6 * u - 15) + 10);
function rectAt(keys, t, s) {
  const r = {};
  for (const p of ['x', 'y', 'w', 'h']) {
    let v = keys[0].rect[p];
    for (let i = 1; i < keys.length; i++) v += (keys[i].rect[p] - keys[i - 1].rect[p]) * ease(Math.min(1, Math.max(0, (t - keys[i].t) / LOOK.dur)));
    r[p] = v * s;
  }
  return r;
}
// a rounded rect, anti-aliased (edges by coverage, corners by distance to the corner circle), into a gray buffer
function drawRound(buf, stride, off, OW, OH, { x: X, y: Y, w: W, h: H }, R) {
  const x0 = Math.max(0, Math.floor(X)), x1 = Math.min(OW, Math.ceil(X + W)), y0 = Math.max(0, Math.floor(Y)), y1 = Math.min(OH, Math.ceil(Y + H));
  const cl = v => v < 0 ? 0 : v > 1 ? 1 : v;
  for (let y = y0; y < y1; y++) {
    const yc = y + 0.5, cy = cl(Math.min(yc - Y, Y + H - yc) + 0.5), row = y * stride + off;
    if (cy <= 0) continue;
    const top = yc < Y + R, bot = yc > Y + H - R, ccy = top ? Y + R : Y + H - R;
    for (let x = x0; x < x1; x++) {
      const xc = x + 0.5;
      let cov;
      if ((top || bot) && (xc < X + R || xc > X + W - R)) { const ccx = xc < X + R ? X + R : X + W - R; cov = cl(R + 0.5 - Math.hypot(xc - ccx, yc - ccy)); }
      else cov = cl(Math.min(xc - X, X + W - xc) + 0.5) * cy;
      buf[row + x] = cov * 255 + 0.5;
    }
  }
}
// writes the masks of both cards (screen left, camera right), frame after frame, to ffmpeg's stdin
async function maskStream(stdin, frames, layers, s, OW, OH) {
  const R = LOOK.radius * s, stride = OW * layers.length;
  let buf = Buffer.alloc(stride * OH), last = '';
  for (let i = 0; i < frames; i++) {
    const t = i / FPS, rects = layers.map(k => rectAt(k, t, s)), key = JSON.stringify(rects);
    if (key !== last) {
      buf = Buffer.alloc(stride * OH);
      // corners go square as a card reaches the frame edges (no white border on a full view), round again as it leaves
      rects.forEach((r, j) => drawRound(buf, stride, j * OW, OW, OH, r, R * Math.min(1, Math.max(0, Math.min(OW - r.w, OH - r.h) / (80 * s)))));
      last = key;
    }
    if (!stdin.write(buf)) await new Promise(ok => stdin.once('drain', ok));
  }
  stdin.end();
}

function selectExpr(keeps, shift) {
  return keeps.map(([a, b]) => `between(t,${r3(a + shift)},${r3(b + shift - 0.5 / FPS)})`).join('+');
}

// the voice cut on the keeps, 8 ms fades at every join, then -14 LUFS (measured, then gain + limiter)
function cutAudio(D, P, keeps, out) {
  const wav = path.join(D, 'assets/voice.wav'), src = P.audio === 'screen' ? P.screen : P.cam;
  if (!exists(wav)) run(FFMPEG, ['-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-ar', String(SR), '-c:a', 'pcm_s16le', wav]);
  const buf = fs.readFileSync(wav);
  const dataAt = buf.indexOf('data') + 8, pcm = new Int16Array(buf.buffer, buf.byteOffset + dataAt, Math.floor((buf.length - dataAt) / 2));
  const total = keeps.reduce((s, [a, b]) => s + Math.round(b * SR) - Math.round(a * SR), 0);
  const o = new Int16Array(total), F = Math.round(0.008 * SR);
  let p = 0;
  for (const [a, b] of keeps) {
    const i0 = Math.round(a * SR), i1 = Math.round(b * SR), len = i1 - i0;
    for (let k = 0; k < len; k++) {
      const g = Math.min(1, k / F, (len - 1 - k) / F);
      o[p + k] = (pcm[i0 + k] || 0) * Math.max(0, g);
    }
    p += len;
  }
  const raw = path.join(D, 'assets/voice-cut.wav');
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + o.length * 2, 4); hdr.write('WAVEfmt ', 8); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(SR, 24); hdr.writeUInt32LE(SR * 2, 28); hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(o.length * 2, 40);
  fs.writeFileSync(raw, Buffer.concat([hdr, Buffer.from(o.buffer)]));
  const m = run(FFMPEG, ['-hide_banner', '-i', raw, '-af', 'highpass=f=70,loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-']);
  const j = JSON.parse(m.stderr.slice(m.stderr.lastIndexOf('{'), m.stderr.lastIndexOf('}') + 1));
  // exact gain to -14 LUFS, then a limiter so the peaks stay under -1.5 dBTP after the AAC encode
  // the limiter eats some loudness: measure again and correct, twice
  const loud = f => { const r = run(FFMPEG, ['-hide_banner', '-i', f, '-af', 'ebur128', '-f', 'null', '-']); return +/I:\s+(-?[\d.]+) LUFS\s*\n\s*Threshold/.exec(r.stderr.slice(r.stderr.lastIndexOf('Summary')))[1]; };
  let gain = -14 - +j.input_i;
  for (let pass = 0; pass < 3; pass++) {
    run(FFMPEG, ['-v', 'error', '-y', '-i', raw, '-af', `highpass=f=70,volume=${gain.toFixed(2)}dB,alimiter=limit=0.8:attack=2:release=60:level=false,aresample=${SR}`, '-c:a', 'pcm_s16le', out]);
    const got = loud(out);
    if (Math.abs(got + 14) < 0.3) break;
    gain += -14 - got;
  }
}

function ffmajor() { const m = /version n?(\d+)/.exec(run(FFMPEG, ['-version']).stdout); return m ? +m[1] : 7; }

// keeps of one window of the OUTPUT [from, to) (seconds), as source ranges
function windowKeeps(keeps, from, to) {
  let acc = 0; const win = [];
  for (const [a, b] of keeps) { const o0 = acc, o1 = acc + b - a; acc = o1; const x = Math.max(o0, from), y = Math.min(o1, to); if (y > x + 1e-6) win.push([snap(a + x - o0), snap(a + y - o0)]); }
  return win.filter(([a, b]) => b - a >= 1 / FPS - 1e-6);
}
function runFF(args, stdinWriter) {
  return new Promise((ok, ko) => {
    const p = spawn(FFMPEG, args, { stdio: [stdinWriter ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
    if (stdinWriter) { p.stdin.on('error', () => {}); stdinWriter(p.stdin).catch(() => {}); }
    let err = '';
    p.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-8000); });
    p.on('close', c => c ? ko(new Error(`ffmpeg exited ${c}\n${err.slice(-1500)}`)) : ok());
  });
}

// The render is cut into segments rendered side by side (one ffmpeg each, a few cores each), then joined without
// re-encoding: on an 8 to 12 core laptop that is 3 to 4 times faster than one ffmpeg. H.264 on the Apple hardware encoder
// when ffmpeg has it (VideoToolbox), else x264. Always 1920x1080 (960x540 for --draft), 30 fps.
async function render(dir) {
  const { D, P, slug, plan: pf } = project(dir);
  if (!exists(pf)) die('no plan yet: run plan first');
  const pl = readJSON(pf);
  const keeps = loadKeeps(D, P, pl);
  const draft = flag('draft'), s = draft ? 0.5 : 1, OW = W0 * s, OH = H0 * s;
  const M = mapper(keeps);
  // view keys on the output timeline: a change starts 0.15 s before the word it sits on
  const views = viewsOf(pl);
  for (const [, v] of views) if (!VIEWS[v]) die(`unknown view "${v}" in plan.json (screen, split or cam)`);
  const beats = beatsOf(pl, M.map);
  captureBeats(D, beats);
  const keysFor = layer => {
    const ks = [{ t: -10, rect: VIEWS[views[0][1]][layer] }];
    for (let i = 1; i < views.length; i++) {
      const tOut = M.map(views[i][0]) - 0.15;
      if (tOut <= 0) { ks[0] = { t: -10, rect: VIEWS[views[i][1]][layer] }; continue; }
      ks.push({ t: Math.max(tOut, ks.at(-1).t + LOOK.dur), rect: VIEWS[views[i][1]][layer] });
    }
    return ks;
  };
  const kS = keysFor('screen'), kC = keysFor('cam');
  // --from / --to: a window of the OUTPUT, to check a passage fast
  const F0 = Math.round(+arg('from', 0) * FPS), F1 = Math.min(Math.round(M.total * FPS), Math.round(+arg('to', M.total) * FPS));
  const total = F1 - F0;
  if (total <= 0) die('nothing to render in that window');
  console.log('render: voice cut and leveled (-14 LUFS)');
  const audio = path.join(D, 'assets/voice-final.wav');
  cutAudio(D, P, keeps, audio);
  addPops(audio, beats.flatMap(b => b.hits));
  const n = Math.max(1, Math.min(8, Math.floor(os.cpus().length / 3), Math.ceil(total / (FPS * 20))));
  const bounds = Array.from({ length: n + 1 }, (_, i) => F0 + Math.round(total * i / n));
  const vt = plat?.hasEncoder?.('h264_videotoolbox');
  const enc = vt ? ['-c:v', 'h264_videotoolbox', '-b:v', draft ? '4M' : '14M', '-maxrate', draft ? '6M' : '20M', '-g', '60']
    : ['-c:v', 'libx264', '-preset', draft ? 'ultrafast' : 'veryfast', '-crf', draft ? '26' : '19', '-g', '60'];
  const gArgs = ffmajor() >= 7 ? '-/filter_complex' : '-filter_complex_script';
  const tmp = fs.mkdtempSync(path.join(D, 'files', '.render-'));
  console.log(`render: ${tc(total / FPS)} of video at ${OW}x${OH}, ${views.length} shots, ${n} segments in parallel, ${vt ? 'Apple hardware encoder' : 'x264'}`);
  const t0 = Date.now();
  let done = 0;
  const segment = async k => {
    const f0 = bounds[k], f1 = bounds[k + 1], frames = f1 - f0;
    const wk = windowKeeps(keeps, f0 / FPS, f1 / FPS);
    const ssC = Math.max(0, snap(wk[0][0] - 1)), ssS = Math.max(0, snap(wk[0][0] + P.offset - 1));
    const len = wk.at(-1)[1] - wk[0][0] + 2;
    const shift = keys => keys.map(x => ({ t: x.t - f0 / FPS, rect: x.rect }));
    const sk = shift(kS), ck = shift(kC);
    // the visuals of this window: the blur under a float or a bottom band, then the captured beat over the whole frame
    const T0s = f0 / FPS, T1s = f1 / FPS, mine = beats.filter(b => b.start < T1s && b.start + b.dur > T0s);
    const blurred = mine.filter(b => MODES[b.mode].blur), bottoms = blurred.filter(b => b.mode === 'bottom');
    const vg = [];
    let cur = 'v0';
    if (blurred.length) {
      vg.push(`[v0]split=2[v0m][vb]`, `[vb]scale=${OW / 4}:${OH / 4},boxblur=${Math.max(2, Math.round(7 * s))}:2,scale=${OW}:${OH},lutyuv=y='val*0.70',split=${blurred.length}${blurred.map((b, j) => `[bl${j}]`).join('')}`);
      cur = 'v0m';
      blurred.forEach((b, j) => {
        const a0 = r3(b.start - T0s), a1 = r3(b.start + b.dur - T0s);
        const fades = `${a0 > 0 ? `,fade=t=in:st=${a0}:d=0.45:alpha=1` : ''},fade=t=out:st=${r3(Math.max(0, a1 - 0.4))}:d=0.4:alpha=1`;
        if (b.mode === 'float') vg.push(`[bl${j}]format=yuva420p${fades}[bf${j}]`, `[${cur}][bf${j}]overlay=eof_action=pass[vf${j}]`);
        else {
          const A = b.cfg.area, [x, y, w, h] = [A.x, A.y, A.w, A.h].map(v => Math.round(v * s));
          vg.push(`[bl${j}]crop=${w}:${h}:${x}:${y},format=yuva420p[bc${j}]`, `[${3 + mine.length + bottoms.indexOf(b)}:v]format=gray,trim=end_frame=${frames}[bm${j}]`,
            `[bc${j}][bm${j}]alphamerge${fades}[bf${j}]`, `[${cur}][bf${j}]overlay=${x}:${y}:eof_action=pass[vf${j}]`);
        }
        cur = `vf${j}`;
      });
    }
    mine.forEach((b, j) => {
      const off = r3(Math.max(0, T0s - b.start)), st = r3(Math.max(0, b.start - T0s));
      vg.push(`[${3 + j}:v]fps=${FPS},${s < 1 ? `scale=${OW}:${OH},` : ''}trim=start=${off},setpts=PTS-STARTPTS+${st}/TB[mo${j}]`, `[${cur}][mo${j}]overlay=eof_action=pass[vm${j}]`);
      cur = `vm${j}`;
    });
    const bandMasks = bottoms.map((b, j) => {
      const f = path.join(tmp, `band-${k}-${j}.pgm`), [w, h] = [Math.round(b.cfg.area.w * s), Math.round(b.cfg.area.h * s)], px = Buffer.alloc(w * h);
      drawRound(px, w, 0, w, h, { x: 0, y: 0, w, h }, 18 * s);
      fs.writeFileSync(f, Buffer.concat([Buffer.from(`P5\n${w} ${h}\n255\n`), px]));
      return f;
    });
    // tpad + trim: each segment has exactly its frame count, so the joined video never drifts from the voice
    const g = [
      `[0:v]fps=${FPS},select='${selectExpr(wk, P.offset - ssS)}',setpts='round(N/${FPS}/TB)',tpad=stop=-1:stop_mode=clone,trim=end_frame=${frames}[scr]`,
      `[1:v]fps=${FPS},select='${selectExpr(wk, -ssC)}',setpts='round(N/${FPS}/TB)',tpad=stop=-1:stop_mode=clone,trim=end_frame=${frames}[cam]`,
      `[2:v]split=2[mA][mB]`, `[mA]crop=${OW}:${OH}:0:0[mS]`, `[mB]crop=${OW}:${OH}:${OW}:0[mC]`,
      `color=${LOOK.bg}:s=${OW}x${OH}:r=${FPS},format=yuv420p[bg]`,
      ...cardGraph('s', '[scr]', '[mS]', sk, P.screenSize, [0.5, 0.5], s, OW, OH),
      ...cardGraph('c', '[cam]', '[mC]', ck, P.camSize, P.camFocus || [0.5, 0.4], s, OW, OH),
      `[bg][sshadow]overlay=shortest=1[l1]`, `[l1][scard]overlay=shortest=1[l2]`, `[l2][cshadow]overlay=shortest=1[l3]`, `[l3][ccard]overlay=shortest=1,format=yuv420p[v0]`, ...vg, `[${cur}]format=yuv420p[v]`,
    ];
    const script = path.join(tmp, `graph-${k}.txt`), out = path.join(tmp, `seg-${String(k).padStart(2, '0')}.mp4`);
    fs.writeFileSync(script, g.join(';\n'));
    await runFF(['-hide_banner', '-v', 'error', '-y', '-ss', String(ssS), '-t', String(r3(len)), '-i', P.screen, '-ss', String(ssC), '-t', String(r3(len)), '-i', P.cam,
      '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${OW * 2}x${OH}`, '-r', String(FPS), '-i', 'pipe:0', ...mine.flatMap(b => ['-i', path.join(D, b.file)]),
      ...bandMasks.flatMap(f => ['-loop', '1', '-framerate', String(FPS), '-t', String(r3(frames / FPS + 1)), '-i', f]), gArgs, script,
      '-map', '[v]', ...enc, '-frames:v', String(frames), out], stdin => maskStream(stdin, frames, [sk, ck], s, OW, OH));
    done++;
    console.log(`render: segment ${done}/${n} done (${Math.round((Date.now() - t0) / 1000)}s)`);
    return out;
  };
  const segs = await Promise.all(bounds.slice(0, -1).map((_, k) => segment(k))).catch(e => die(e.message));
  const list = path.join(tmp, 'list.txt');
  fs.writeFileSync(list, segs.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
  const out = draft ? path.join(D, `output/draft-${slug}.mp4`) : path.join(D, `output/youtube-${slug}.mp4`);
  await runFF(['-hide_banner', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-ss', String(r3(F0 / FPS)), '-t', String(r3(total / FPS)), '-i', audio,
    '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', out]).catch(e => die(e.message));
  fs.rmSync(tmp, { recursive: true, force: true });
  const q = probe(out);
  writeJSON(path.join(D, 'files/render.json'), { out: path.relative(D, out), from: r3(F0 / FPS), duration: r3(q.dur), keeps: keeps.length, views: views.length, seconds: Math.round((Date.now() - t0) / 1000) });
  console.log(`render: done in ${Math.round((Date.now() - t0) / 1000)}s, ${q.w}x${q.h}, ${tc(q.dur)} -> ${path.relative(process.cwd(), out)}`);
}

// ---- stills: the middle of every shot + the middle of every change, one sheet
function stills(dir) {
  const { D, P, slug, plan: pf, words: wf } = project(dir);
  const rj = path.join(D, 'files/render.json');
  if (!exists(rj)) die('render first');
  const R = readJSON(rj), file = path.join(D, R.out);
  const pl = readJSON(pf), keeps = loadKeeps(D, P, pl), { map } = mapper(keeps);
  const views = viewsOf(pl);
  const times = [];
  views.forEach(([t, v], i) => {
    const a = map(t), b = i + 1 < views.length ? map(views[i + 1][0]) : R.duration;
    if (i) times.push([a + LOOK.dur / 2 - 0.15, `${tc(a)} change`]);
    times.push([(a + b) / 2, `${tc((a + b) / 2)} ${v}`]);
  });
  // every visual once all its things have arrived (just before it leaves)
  const vis = beatsOf(pl, map).map(b => [b.start + b.dur - 0.45, `${tc(b.start)} visual ${b.i + 1} ${b.mode} ${b.cfg.kind}`]);
  if (flag('visuals')) times.length = 0;   // --visuals: only the visuals, one sheet to check their spacing
  times.push(...vis);
  times.sort((x, y) => x[0] - y[0]);
  const pick = times.filter(([t]) => t >= (R.from || 0) && t < (R.from || 0) + R.duration - 0.1).map(([t, l]) => [t - (R.from || 0), l]).slice(0, 60);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-stills-'));
  pick.forEach(([t, label], i) => run(FFMPEG, ['-v', 'error', '-y', '-ss', String(r3(t)), '-i', file, '-frames:v', '1',
    '-vf', 'scale=480:270', path.join(tmp, `${String(i).padStart(3, '0')}.jpg`)]));
  const cols = 4, rows = Math.ceil(pick.length / cols);
  const out = path.join(D, flag('visuals') ? 'stills/visuals.jpg' : 'stills/sheet.jpg');
  run(FFMPEG, ['-v', 'error', '-y', '-framerate', '1', '-i', path.join(tmp, '%03d.jpg'), '-vf', `tile=${cols}x${rows}:padding=6:color=white`, '-frames:v', '1', out]);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`stills: ${pick.length} frames, left to right then down -> ${path.relative(process.cwd(), out)}`);
  console.log(pick.map(([, l], i) => `${String(i + 1).padStart(2)}. ${l}`).join('\n'));
}

// ---- review: what is left to fix after a render (pauses still too long, crumbs of keeps, the share of each view)
function review(dir) {
  const { D, P, plan: pf } = project(dir);
  const rj = path.join(D, 'files/render.json');
  if (!exists(rj)) die('render first');
  const R = readJSON(rj), file = path.join(D, R.out), pl = readJSON(pf), keeps = loadKeeps(D, P, pl), { map } = mapper(keeps);
  const r = run(FFMPEG, ['-hide_banner', '-i', file, '-af', 'silencedetect=n=-42dB:d=0.6', '-vn', '-f', 'null', '-']);
  const sil = [...r.stderr.matchAll(/silence_start: ([\d.]+)[\s\S]*?silence_end: ([\d.]+)/g)].map(m => [+m[1] + (R.from || 0), +m[2] + (R.from || 0)]);
  console.log(`review: ${tc(R.duration)}, ${keeps.length} keeps, ${pl.views.length} shots`);
  console.log(sil.length ? `  pauses over 0.6 s left (video time, a silent demo is normal): ${sil.map(([a, b]) => `${tc(a)} (${(b - a).toFixed(1)}s)`).join(', ')}` : '  no pause over 0.6 s left');
  const crumbs = keeps.filter(([a, b]) => b - a < 0.3).map(([a]) => tc(map(a)));
  if (crumbs.length) console.log(`  ${crumbs.length} keeps under 0.3 s (can sound choppy): ${crumbs.slice(0, 20).join(', ')}`);
  const views = pl.views.slice().sort((a, b) => a[0] - b[0]), end = keeps.at(-1)[1], time = { screen: 0, split: 0, cam: 0 };
  let longest = [0, ''];
  views.forEach(([t, v], i) => { const d = map(views[i + 1]?.[0] ?? end) - map(t); time[v] += d; if (d > longest[0]) longest = [d, `${v} at ${tc(map(t))}`]; });
  const tot = time.screen + time.split + time.cam;
  console.log(`  screen ${Math.round(100 * time.screen / tot)} %, split ${Math.round(100 * time.split / tot)} %, cam ${Math.round(100 * time.cam / tot)} %, longest shot ${Math.round(longest[0])} s (${longest[1]})`);
  const short = views.filter(([t], i) => i && map(views[i + 1]?.[0] ?? end) - map(t) < 4).map(([t, v]) => `${v} at ${tc(map(t))}`);
  if (short.length) console.log(`  shots under 4 s: ${short.join(', ')}`);
}

// ---- find: where a sentence is said (to write a cut or a view change at the right time)
function find(dir, text) {
  const { D, P, plan: pf } = project(dir);
  const ws = loadWords(path.join(D, 'assets/words-scribe.json'));
  const map = exists(pf) ? mapper(loadKeeps(D, P, readJSON(pf))).map : null;   // camera time -> time in the edited video
  const norm = x => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9']/g, '');
  const q = text.split(/\s+/).map(norm).filter(Boolean);
  for (let i = 0; i + q.length <= ws.length; i++) {
    if (q.every((w, k) => norm(ws[i + k].text) === w)) {
      const ctx = ws.slice(Math.max(0, i - 4), i + q.length + 6).map(w => w.text).join(' ');
      console.log(`${r3(ws[i].start)} -> ${r3(ws[i + q.length - 1].end)}  (camera ${tc(ws[i].start)}${map ? `, video ${tc(map(ws[i].start))}` : ''})  ...${ctx}...`);
    }
  }
}

const [cmd, dir, extra] = process.argv.slice(2);
if (!cmd || !dir) die('usage: youtube.mjs init|words|plan|render|stills|review|find|shot|grab <dir> ...');
if (cmd === 'init') init(dir);
else if (cmd === 'words') await words(dir, extra && !extra.startsWith('--') ? extra : undefined);
else if (cmd === 'plan') plan(dir);
else if (cmd === 'render') await render(dir);
else if (cmd === 'stills') stills(dir);
else if (cmd === 'review') review(dir);
else if (cmd === 'find') find(dir, process.argv.slice(4).join(' '));
else if (cmd === 'shot') await shot(dir, process.argv[4], process.argv[5]);
else if (cmd === 'grab') grab(dir, process.argv[4], process.argv[5]);
else die(`unknown command ${cmd}`);
