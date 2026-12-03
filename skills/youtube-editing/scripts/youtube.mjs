#!/usr/bin/env node
// Simple YouTube edit: a screen recording + a camera recording into one 1920x1080 video on a white background.
// Three views only, picked by what is said: `screen` (the screen big, the camera as a small rounded square bottom left),
// `split` (screen left, camera right), `cam` (the camera big). Rounded cards with a soft shadow, the views glide into
// each other (size and position eased over 0.6 s), silences cut, voice at -14 LUFS. No captions, no text, no music.
// Node 20+ and ffmpeg only, macOS, Windows and Linux. Words come from whisper.cpp through the short-editing skill.
//
//   node youtube.mjs init <dir> --screen <file> --cam <file> [--offset <s>] [--audio cam|screen]
//   node youtube.mjs words <dir> [lang]
//   node youtube.mjs plan <dir> [--force]
//   node youtube.mjs render <dir> [--draft] [--from <s>] [--to <s>]
//   node youtube.mjs stills <dir>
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
const W0 = 1920, H0 = 1080;

// ---- the look (1920x1080 coordinates). Edit here to change it everywhere.
const LOOK = {
  bg: '#F5F5F4',          // the white background
  radius: 26,             // corner radius of every card, same on all sizes
  shadow: 0.20,           // shadow strength (0 = none)
  dur: 0.6,               // length of a view change, seconds
};
const FULL = { x: 72, y: 40, w: 1776, h: 999 };
const VIEWS = {
  screen: { screen: FULL, cam: { x: 104, y: 747, w: 260, h: 260 } },
  split: { screen: { x: 56, y: 188, w: 1252, h: 704 }, cam: { x: 1336, y: 188, w: 528, h: 704 } },
  cam: { screen: { x: -1350, y: 188, w: 1252, h: 704 }, cam: FULL },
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

// ---- words (whisper.cpp through the short-editing engine)
async function words(dir, lang) {
  const { D, P } = project(dir);
  const wav = path.join(D, 'assets/voice.wav');
  const src = P.audio === 'screen' ? P.screen : P.cam;
  if (!exists(wav)) run(FFMPEG, ['-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-ar', String(SR), '-c:a', 'pcm_s16le', wav]);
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

// keeps (camera time) = the voice, every pause over `pause` s shortened to about 0.3 s
// a silence where the screen moves (a demo without words) is kept, up to 4 s (longer: its first and last 2 s)
function keepsOf(ws, P, plan, act = []) {
  const lead = 0.12, tail = 0.22, pause = plan.pause ?? 0.5;
  const moves = (a, b) => act.some(x => x.v > 1.2 && x.t > a && x.t < b);
  let keeps = [];
  for (const w of ws) {
    const a = Math.max(0, w.start - lead), b = Math.min(P.duration, w.end + tail), last = keeps.at(-1);
    const gap = last ? a - last[1] : 0;
    if (last && (gap < pause - lead - tail || (gap <= 4 && moves(last[1], a)))) last[1] = Math.max(last[1], b);
    else if (last && moves(last[1], a)) { last[1] += 2; keeps.push([a - 2, b]); }   // a long silent demo: its first and last 2 s
    else keeps.push([a, b]);
  }
  for (const [a, b] of plan.cut || []) {   // extra cuts written by hand (retakes, mistakes), camera time
    keeps = keeps.flatMap(([x, y]) => (b <= x || a >= y) ? [[x, y]] : [[x, a], [b, y]].filter(([p, q]) => q - p > 0.08));
  }
  keeps = keeps.map(([a, b]) => [snap(a), snap(b)]).filter(([a, b]) => b - a >= 2 / FPS);
  return keeps;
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
  const keeps = keepsOf(ws, P, old, act);
  let views = old.views;
  if (!views || flag('force')) views = draftViews(P, keeps, act);
  const p = { pause: old.pause ?? 0.5, cut: old.cut || [], views };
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
// scaled once (lanczos) to its biggest size, then `perspective` places it on the frame each frame, and the mask is
// built from full-frame and fixed-size pieces moved by overlay.
function cardGraph(name, input, keys, srcSize, focus, s, OW, OH) {
  const A = srcSize[0] / srcSize[1], R = Math.round(LOOK.radius * s);
  const cover = (w, h) => Math.max(w, h * A);
  const PW = Math.ceil(Math.max(...keys.map(k => cover(k.rect.w, k.rect.h))) * s / 2) * 2, PH = Math.ceil(PW / A / 2) * 2;
  const g = [];
  // the picture: perspective knows only the input frame number (in)
  {
    const tv = `((in-1)/${FPS})`, X = track(keys, 'x', s, tv), Y = track(keys, 'y', s, tv), Wd = track(keys, 'w', s, tv), Ht = track(keys, 'h', s, tv);
    const CW = `max((${Wd}),(${Ht})*${A})`, CH = `((${CW})/${A})`;
    // min(max()) and not clip(): clip() gives NaN when its bounds cross by a rounding error, and perspective fails on NaN
    const ox = `min(max((${X})+(${Wd})/2-(${CW})*${focus[0]},(${X})+(${Wd})-(${CW})),${X})`;
    const oy = `min(max((${Y})+(${Ht})/2-${CH}*${focus[1]},(${Y})+(${Ht})-${CH}),${Y})`;
    const kx = `(${CW})/${PW}*${OW}`, ky = `${CH}/${PH}*${OH}`;
    g.push(`${input}format=rgba,scale=${PW}:${PH}:flags=lanczos,pad=${OW}:${OH}:0:0:black,` +
      `perspective=x0='${ox}':y0='${oy}':x1='${ox}+${kx}':y1='${oy}':x2='${ox}':y2='${oy}+${ky}':x3='${ox}+${kx}':y3='${oy}+${ky}':sense=destination:eval=frame[${name}pic]`);
  }
  // the mask: white from (X, Y) on, black right of X+W and below Y+H, then the four corners rounded
  const X = track(keys, 'x', s), Y = track(keys, 'y', s), Wd = track(keys, 'w', s), Ht = track(keys, 'h', s);
  const ov = (a, b, x, y, out) => g.push(`[${a}][${b}]overlay=x='${x}':y='${y}':eval=frame:format=rgb:shortest=1[${out}]`);
  g.push(`color=black:s=${OW}x${OH}:r=${FPS},format=rgba[${name}m0]`);
  g.push(`color=white:s=${OW}x${OH}:r=${FPS},format=rgba[${name}wf]`);
  g.push(`color=black:s=${OW}x${OH}:r=${FPS},format=rgba,split=2[${name}bx][${name}by]`);
  g.push(`color=black:s=${R}x${R}:r=${FPS},format=rgba,split=4[${name}q0][${name}q1][${name}q2][${name}q3]`);
  ov(`${name}m0`, `${name}wf`, X, Y, `${name}m1`);
  ov(`${name}m1`, `${name}bx`, `(${X})+(${Wd})`, 0, `${name}m2`);
  ov(`${name}m2`, `${name}by`, 0, `(${Y})+(${Ht})`, `${name}m3`);
  const q = [[X, Y], [`(${X})+(${Wd})-${R}`, Y], [X, `(${Y})+(${Ht})-${R}`], [`(${X})+(${Wd})-${R}`, `(${Y})+(${Ht})-${R}`]];
  q.forEach(([x, y], i) => ov(`${name}m${3 + i}`, `${name}q${i}`, x, y, `${name}m${4 + i}`));
  g.push(`[${name === 's' ? 'disc' : 'disc2'}]split=4[${name}d0][${name}d1][${name}d2][${name}d3]`);
  const d = [[X, Y], [`(${X})+(${Wd})-${2 * R}`, Y], [X, `(${Y})+(${Ht})-${2 * R}`], [`(${X})+(${Wd})-${2 * R}`, `(${Y})+(${Ht})-${2 * R}`]];
  d.forEach(([x, y], i) => ov(`${name}m${7 + i}`, `${name}d${i}`, x, y, `${name}m${8 + i}`));
  g.push(`[${name}m11]format=gray,split=2[${name}mask][${name}ms]`);
  // shadow: the mask moved down, blurred at quarter size
  const dy = Math.round(14 * s), qq = 4;
  g.push(`[${name}ms]crop=${OW}:${OH - dy}:0:0,pad=${OW}:${OH}:0:${dy},scale=${OW / qq}:${OH / qq},boxblur=${Math.round(9 * s)}:2,scale=${OW}:${OH},format=gray[${name}sm]`);
  g.push(`color=black:s=${OW}x${OH}:r=${FPS},format=rgba[${name}sb]`);
  g.push(`[${name}sb][${name}sm]alphamerge,colorchannelmixer=aa=${LOOK.shadow}[${name}shadow]`);
  g.push(`[${name}pic][${name}mask]alphamerge[${name}card]`);
  return g;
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

async function render(dir) {
  const { D, P, slug, plan: pf, words: wf } = project(dir);
  if (!exists(pf)) die('no plan yet: run plan first');
  const pl = readJSON(pf), ws = loadWords(wf);
  const actF = path.join(D, 'assets/activity.json');
  let keeps = keepsOf(ws, P, pl, exists(actF) ? readJSON(actF) : []);
  const draft = flag('draft'), s = draft ? 0.5 : 1, OW = W0 * s, OH = H0 * s;
  const { map, total } = mapper(keeps);
  // --from / --to: a window of the OUTPUT, to check a passage fast
  const from = +arg('from', 0), to = +arg('to', total);
  if (from > 0 || to < total) {
    let acc = 0; const win = [];
    for (const [a, b] of keeps) { const o0 = acc, o1 = acc + b - a; acc = o1; const x = Math.max(o0, from), y = Math.min(o1, to); if (y > x) win.push([snap(a + x - o0), snap(a + y - o0)]); }
    keeps = win.filter(([a, b]) => b - a >= 2 / FPS);
  }
  const M = mapper(keeps);
  // view keys on the output timeline: a change starts 0.15 s before the word it sits on
  const views = (pl.views || [[0, 'cam']]).slice().sort((a, b) => a[0] - b[0]);
  for (const [, v] of views) if (!VIEWS[v]) die(`unknown view "${v}" in plan.json (screen, split or cam)`);
  const keysFor = layer => {
    const ks = [{ t: -10, rect: VIEWS[views[0][1]][layer] }];
    for (let i = 1; i < views.length; i++) {
      const tOut = Math.max(0, M.map(views[i][0]) - 0.15);
      if (tOut <= 0) { ks[0] = { t: -10, rect: VIEWS[views[i][1]][layer] }; continue; }
      ks.push({ t: Math.max(tOut, ks.at(-1).t + LOOK.dur), rect: VIEWS[views[i][1]][layer] });
    }
    return ks;
  };
  const camShift = 0, scrShift = P.offset;
  const disc = Math.round(LOOK.radius * s) * 2;
  const g = [
    `[0:v]fps=${FPS},select='${selectExpr(keeps, scrShift)}',setpts='round(N/${FPS}/TB)'[scr]`,
    `[1:v]fps=${FPS},select='${selectExpr(keeps, camShift)}',setpts='round(N/${FPS}/TB)'[cam]`,
    `color=white@0:s=${disc}x${disc}:r=${FPS},format=rgba,geq=r=255:g=255:b=255:a='255*clip(${disc / 2}+0.5-hypot(X+0.5-${disc / 2},Y+0.5-${disc / 2}),0,1)',split=2[disc][disc2]`,
    `color=${LOOK.bg}:s=${OW}x${OH}:r=${FPS},format=rgba[bg]`,
  ];
  g.push(...cardGraph('s', '[scr]', keysFor('screen'), P.screenSize, [0.5, 0.5], s, OW, OH));
  g.push(...cardGraph('c', '[cam]', keysFor('cam'), P.camSize, P.camFocus || [0.5, 0.4], s, OW, OH));
  g.push(`[bg][sshadow]overlay=shortest=1[l1]`, `[l1][scard]overlay=shortest=1[l2]`, `[l2][cshadow]overlay=shortest=1[l3]`, `[l3][ccard]overlay=shortest=1,format=yuv420p[v]`);
  const script = path.join(D, 'files/graph.txt');
  fs.writeFileSync(script, g.join(';\n'));
  const audio = path.join(D, 'assets/voice-final.wav');
  console.log(`render: voice cut and leveled (-14 LUFS)`);
  cutAudio(D, P, keeps, audio);
  const out = draft ? path.join(D, `output/draft-${slug}.mp4`) : path.join(D, `output/youtube-${slug}.mp4`);
  const gArgs = ffmajor() >= 7 ? ['-/filter_complex', script] : ['-filter_complex_script', script];
  const args = ['-hide_banner', '-v', 'error', '-stats', '-y', '-i', P.screen, '-i', P.cam, '-i', audio, ...gArgs,
    '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-preset', draft ? 'ultrafast' : 'veryfast', '-crf', draft ? '26' : '19',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-t', String(r3(M.total)), out];
  console.log(`render: ${tc(M.total)} of video at ${OW}x${OH}, ${views.length} shots -> ${path.relative(process.cwd(), out)} (runs in real time or faster)`);
  const t0 = Date.now();
  await new Promise((ok, ko) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'inherit', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { const t = String(d); err += t; if (err.length > 20000) err = err.slice(-8000); process.stderr.write(t); });
    p.on('close', c => c ? ko(new Error(`ffmpeg exited ${c}\n${err.slice(-1500)}`)) : ok());
  }).catch(e => die(e.message));
  const q = probe(out);
  writeJSON(path.join(D, 'files/render.json'), { out: path.relative(D, out), duration: r3(q.dur), keeps: keeps.length, views: views.length, seconds: Math.round((Date.now() - t0) / 1000) });
  console.log(`\nrender: done in ${Math.round((Date.now() - t0) / 1000)}s, ${q.w}x${q.h}, ${tc(q.dur)} -> ${path.relative(process.cwd(), out)}`);
}

// ---- stills: the middle of every shot + the middle of every change, one sheet
function stills(dir) {
  const { D, P, slug, plan: pf, words: wf } = project(dir);
  const rj = path.join(D, 'files/render.json');
  if (!exists(rj)) die('render first');
  const R = readJSON(rj), file = path.join(D, R.out);
  const actF = path.join(D, 'assets/activity.json');
  const pl = readJSON(pf), keeps = keepsOf(loadWords(wf), P, pl, exists(actF) ? readJSON(actF) : []), { map } = mapper(keeps);
  const views = pl.views.slice().sort((a, b) => a[0] - b[0]);
  const times = [];
  views.forEach(([t, v], i) => {
    const a = map(t), b = i + 1 < views.length ? map(views[i + 1][0]) : R.duration;
    if (i) times.push([a + LOOK.dur / 2 - 0.15, `${tc(a)} change`]);
    times.push([(a + b) / 2, `${tc((a + b) / 2)} ${v}`]);
  });
  const pick = times.filter(([t]) => t < R.duration - 0.1).slice(0, 48);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-stills-'));
  pick.forEach(([t, label], i) => run(FFMPEG, ['-v', 'error', '-y', '-ss', String(r3(t)), '-i', file, '-frames:v', '1',
    '-vf', 'scale=480:270', path.join(tmp, `${String(i).padStart(3, '0')}.jpg`)]));
  const cols = 4, rows = Math.ceil(pick.length / cols);
  const out = path.join(D, 'stills/sheet.jpg');
  run(FFMPEG, ['-v', 'error', '-y', '-framerate', '1', '-i', path.join(tmp, '%03d.jpg'), '-vf', `tile=${cols}x${rows}:padding=6:color=white`, '-frames:v', '1', out]);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`stills: ${pick.length} frames, left to right then down -> ${path.relative(process.cwd(), out)}`);
  console.log(pick.map(([, l], i) => `${String(i + 1).padStart(2)}. ${l}`).join('\n'));
}

const [cmd, dir, extra] = process.argv.slice(2);
if (!cmd || !dir) die('usage: youtube.mjs init|words|plan|render|stills <dir> ...');
if (cmd === 'init') init(dir);
else if (cmd === 'words') await words(dir, extra && !extra.startsWith('--') ? extra : undefined);
else if (cmd === 'plan') plan(dir);
else if (cmd === 'render') await render(dir);
else if (cmd === 'stills') stills(dir);
else die(`unknown command ${cmd}`);
