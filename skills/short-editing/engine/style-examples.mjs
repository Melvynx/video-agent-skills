#!/usr/bin/env node
// Style examples: one 2 to 3 s clip per element of a style (a mode, a transition, a zoom, a sound), cut from real renders,
// shown on the studio's style page /styles/<style>/ (section Examples, review/styles-pages.mjs), so a style is judged and
// iterated element by element: change the style, render, run this again, reload the page.
//
//   node .agents/skills/short-editing/engine/style-examples.mjs styles/<style> [--only id,id] [--force]
//
// <style>/examples/examples.json = { "items": [{ "id", "mode", "title", "rule", "source": "<mp4, repo-relative or absolute>",
//   "from": s, "to": s }] }, in the order the page shows them. Writes <style>/examples/<id>.mp4 (1280x720 H.264 + AAC,
// faststart, sound kept: the style's SFX are part of the example) and <id>.jpg (the poster, mid-clip). A clip whose source,
// times and file did not change is kept (examples/.stamps.json). An item with "kind": "sound" is one sound of the style
// (no from/to): copied to <id>.m4a with its peak at -14 dBFS, so the page can play each sound alone. The manifest may also
// hold "summary", "effects" ([{ mode, name, summary, when, params: [[label, value]] }], the sections of the page, in order)
// and "papers" ([{ name, color, grid: { pitch, alpha, color }, note }], the board papers drawn in the Look section).
// Run from the repo root.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2), flag = k => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : null; };
const dir = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
if (!dir) { console.error('usage: style-examples.mjs styles/<style> [--only id,id] [--force]'); process.exit(1); }
const ex = path.resolve(dir, 'examples'), manifest = path.join(ex, 'examples.json');
if (!fs.existsSync(manifest)) { console.error(`no ${manifest}`); process.exit(1); }
const { items = [] } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
const only = flag('only') ? new Set(flag('only').split(',')) : null, force = argv.includes('--force');
const stampsFile = path.join(ex, '.stamps.json');
let stamps = {}; try { stamps = JSON.parse(fs.readFileSync(stampsFile, 'utf8')); } catch {}
const expand = p => path.resolve(String(p).replace(/^~(?=$|\/)/, os.homedir()));

let made = 0;
for (const it of items) {
  if (only && !only.has(it.id)) continue;
  if (!/^[a-z0-9-]+$/.test(it.id || '')) { console.error(`skip: bad id ${JSON.stringify(it.id)}`); continue; }
  const src = expand(it.source);
  if (!fs.existsSync(src)) {   // a test render cleaned up after its clip was cut: the clip is the example now
    if (fs.existsSync(path.join(ex, `${it.id}.${it.kind === 'sound' ? 'm4a' : 'mp4'}`))) { console.log(`${it.id}: kept (source gone)`); continue; }
    console.error(`${it.id}: source missing ${src}`); continue;
  }
  if (it.kind === 'sound') {   // a sound of the style, heard alone: copied to <id>.m4a with its peak at -14 dBFS (comfortable to compare)
    const out = path.join(ex, `${it.id}.m4a`), st = fs.statSync(src), key = JSON.stringify([src, st.size, Math.round(st.mtimeMs), 'sound-14']);
    if (!force && stamps[it.id] === key && fs.existsSync(out)) { console.log(`${it.id}: up to date`); continue; }
    const vd = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', src, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    const peak = +(/max_volume:\s*(-?[\d.]+) dB/.exec(vd)?.[1] ?? 0);
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', src, '-af', `volume=${(-14 - peak).toFixed(2)}dB`, '-c:a', 'aac', '-b:a', '160k', '-ac', '2', out], { stdio: 'inherit' });
    if (r.status) { console.error(`${it.id}: ffmpeg failed`); continue; }
    stamps[it.id] = key; made++;
    console.log(`${it.id}: sound ${path.basename(src)} -> ${path.relative(process.cwd(), out)} (peak ${peak} -> -14 dBFS)`);
    continue;
  }
  const out = path.join(ex, `${it.id}.mp4`), poster = path.join(ex, `${it.id}.jpg`);
  const dur = +(it.to - it.from).toFixed(3);
  if (!(dur > 0 && dur <= 8)) { console.error(`${it.id}: from/to must give 0 to 8 s (got ${dur})`); continue; }
  const st = fs.statSync(src), key = JSON.stringify([src, st.size, Math.round(st.mtimeMs), it.from, it.to]);
  if (!force && stamps[it.id] === key && fs.existsSync(out) && fs.existsSync(poster)) { console.log(`${it.id}: up to date`); continue; }
  const tmp = path.join(ex, `.${it.id}.part.mp4`);
  const r = spawnSync('nice', ['-n', '10', 'ffmpeg', '-v', 'error', '-y', '-ss', String(it.from), '-i', src, '-t', String(dur),
    '-vf', 'scale=1280:-2:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', tmp], { stdio: 'inherit' });
  if (r.status) { try { fs.unlinkSync(tmp); } catch {} console.error(`${it.id}: ffmpeg failed`); continue; }
  fs.renameSync(tmp, out);
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', (dur / 2).toFixed(3), '-i', out, '-frames:v', '1', '-q:v', '3', poster], { stdio: 'inherit' });
  stamps[it.id] = key; made++;
  console.log(`${it.id}: ${dur} s from ${path.basename(src)} @ ${it.from} s -> ${path.relative(process.cwd(), out)} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
}
fs.writeFileSync(stampsFile, JSON.stringify(stamps, null, 1));
console.log(`${made} clip(s) made, ${items.length} in ${path.relative(process.cwd(), manifest)}`);
