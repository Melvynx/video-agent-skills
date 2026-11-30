#!/usr/bin/env node
// Motion library of the profile: the HTML components worth reusing live ONCE in <profile>/motion/<name>/, any short copies
// one into its own source/ (a copy, like the style snapshot: improving a model never changes a finished short).
//   <name>/source/<name>.html   the component; `add` puts <script id="motion-config">window.CONFIG = {...};</script> first and a
//                               small setT wrapper last: CONFIG.retime = [[old τ, new τ], ...] moves the model's beats onto new words
//   <name>/assets/...           the logos and images it reads (../assets/...)
//   <name>/meta.json            title, description, tags, dur, alpha, size, bg, at, from, used
//   <name>/preview.mp4 + poster.jpg   built by `preview`, shown in the studio at /illustrations/?kind=video
//
//   node motion.mjs list [query]
//   node motion.mjs add <project> source/<beat>.html --name <name> --title "..." --desc "..." [--tags a,b] [--bg paper|dark] [--dur s] [--at t,t]
//   node motion.mjs preview <name>...|--all            capture the model with its defaults, then preview.mp4 + poster.jpg
//   node motion.mjs use <project> <name> [--as <beat>] [--retime old=new,old=new] [--replace "old text=>new text"]... [--set a.b=value]... [--config file.json]
//       copies it to source/<beat>.html with its assets, applies the settings, prints the capture command
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ENGINE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(`--${k}`); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const opts = k => { const out = []; for (let v; (v = opt(k)) !== null;) out.push(v); return out; };
const expand = p => p.replace(/^~(?=$|\/)/, os.homedir());
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJSON = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 1) + '\n');
const NAME = /^[a-z0-9][a-z0-9-]*$/;
const ASSET = /\.\.\/assets\/([\w ./@-]+?\.[a-z0-9]+)/gi;
const CONFIG = /<script id="motion-config">([\s\S]*?)<\/script>/;
const BG = { paper: '0xF4F2ED', dark: '0x2B2B30' };
const TIME_ID = 'motion-time';
// CONFIG.retime = [[old τ, new τ], ...] sorted: piecewise-linear between anchors, plain shift before the first and after the last
const TIME_SCRIPT = `<script id="${TIME_ID}">
(() => {
  const a = (window.CONFIG || {}).retime || [], set = window.setT;
  if (!a.length || !set) return;
  if (a[0][0] > 0 && a[0][1] > 0) a.unshift([0, 0]);   // the model starts at 0 whatever the first anchor
  window.setT = t => {
    if (t <= a[0][1]) return set(a[0][0] + t - a[0][1]);
    const n = a.length - 1;
    if (t >= a[n][1]) return set(a[n][0] + t - a[n][1]);
    let i = 0; while (t > a[i + 1][1]) i++;
    const [oa, na] = a[i], [ob, nb] = a[i + 1];
    return set(oa + (ob - oa) * (t - na) / (nb - na));
  };
})();
</script>
`;
// the settings block goes first and the time wrapper last; a component that already has window.CONFIG keeps it
function makeConfigurable(html) {
  let out = html;
  if (!CONFIG.test(out)) {
    const own = /<script>(?=\s*(?:\/\/[^\n]*\n\s*)*window\.CONFIG\s*=)/.exec(out);
    if (own) out = out.slice(0, own.index) + '<script id="motion-config">' + out.slice(own.index + own[0].length);
    else {
      const block = '<script id="motion-config">\nwindow.CONFIG = { retime: [] };\n</script>\n', head = /<head[^>]*>\s*(<meta[^>]*>\s*)?/i.exec(out);
      const at = head ? head.index + head[0].length : 0;
      out = out.slice(0, at) + block + out.slice(at);
    }
  }
  if (!out.includes(`id="${TIME_ID}"`)) out = out.replace(/\s*$/, '\n') + TIME_SCRIPT;
  return out;
}

// the profile: $SHORT_EDITING_HOME, else the nearest .short-editing/ in the start folder or a parent, home excluded
const HOME = start => expand(process.env.SHORT_EDITING_HOME || (s => { for (let d = s; d !== path.dirname(d); d = path.dirname(d)) if (d !== os.homedir() && (fs.existsSync(path.join(d, '.short-editing')) || fs.existsSync(path.join(d, 'video-agent')))) return path.join(d, fs.existsSync(path.join(d, '.short-editing')) ? '.short-editing' : 'video-agent'); throw new Error(`no .short-editing/ above ${s}`); })(path.resolve(start)));
const LIB = start => path.join(HOME(start), 'motion');
const modelsOf = lib => fs.existsSync(lib) ? fs.readdirSync(lib).filter(n => readJSON(path.join(lib, n, 'meta.json'))).sort() : [];
const metaOf = (lib, name) => { const m = readJSON(path.join(lib, name, 'meta.json')); if (!m) throw new Error(`no model "${name}" in ${lib}`); return m; };
const slugOf = proj => path.basename(proj).replace(/^short-/, '');

function copyAssets(html, fromRoot, toRoot) {
  const missing = [];
  for (const rel of new Set([...html.matchAll(ASSET)].map(m => m[1]))) {
    const src = path.join(fromRoot, 'assets', rel), dst = path.join(toRoot, 'assets', rel);
    if (!fs.existsSync(src)) { if (!fs.existsSync(dst)) missing.push(rel); continue; }
    if (fs.existsSync(dst)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  return missing;
}

const readConfig = html => {
  const m = CONFIG.exec(html); if (!m) return null;
  const window = {}; new Function('window', m[1])(window);
  return window.CONFIG;
};
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const merge = (a, b) => { for (const [k, v] of Object.entries(b)) a[k] = isObj(v) && isObj(a[k]) ? merge(a[k], v) : v; return a; };
const parseValue = v => { try { return JSON.parse(v); } catch { return v; } };
function setPath(o, dotted, value) {
  const keys = dotted.split('.'), last = keys.pop();
  let cur = o;
  for (const k of keys) cur = isObj(cur[k]) || Array.isArray(cur[k]) ? cur[k] : (cur[k] = {});
  cur[last] = value;
}

function add(proj, rel) {
  proj = path.resolve(expand(proj));
  const name = opt('name'), title = opt('title'), desc = opt('desc'), tags = (opt('tags') || '').split(',').map(s => s.trim()).filter(Boolean), bg = opt('bg') || 'paper', dur = opt('dur'), at = opt('at');
  if (!name || !NAME.test(name) || !title || !desc) throw new Error('add needs --name <kebab-case> --title "..." --desc "..."');
  if (!BG[bg]) throw new Error('--bg paper|dark');
  const texts = (opt('texts') || '').split('|').map(s => s.trim()).filter(Boolean), file = path.resolve(proj, rel), html = makeConfigurable(fs.readFileSync(file, 'utf8')), lib = LIB(proj), dir = path.join(lib, name);
  if (fs.existsSync(dir)) throw new Error(`${name} already exists in ${lib}`);
  fs.mkdirSync(path.join(dir, 'source'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'source', `${name}.html`), html);
  const missing = copyAssets(html, proj, dir);
  const old = (path.basename(file, '.html')), clip = [path.join(proj, 'assets', `${old}.mov`), path.join(proj, 'assets', `${old}.mp4`)].find(fs.existsSync);
  const probe = clip ? spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', clip], { encoding: 'utf8' }).stdout.trim() : '';
  const d = +dur || +probe || 0;
  writeJSON(path.join(dir, 'meta.json'), { name, title, description: desc, tags, texts, dur: +d.toFixed(2), alpha: !clip || clip.endsWith('.mov'), size: '1080x1920', bg, at: at ? at.split(',').map(Number) : [], from: `${slugOf(proj)}/${old}`, created: new Date().toISOString().slice(0, 10), used: [] });
  console.log(`${name}: added from ${path.basename(proj)}${missing.length ? `, missing assets: ${missing.join(', ')}` : ''}${d ? '' : ' (no duration found, pass --dur)'}`);
}

function preview(name, lib) {
  const dir = path.join(lib, name), meta = metaOf(lib, name);
  if (!meta.dur) throw new Error(`${name}: meta.json has no dur`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `motion-${name}-`));
  try {
    fs.cpSync(path.join(dir, 'source'), path.join(tmp, 'source'), { recursive: true });
    if (fs.existsSync(path.join(dir, 'assets'))) fs.cpSync(path.join(dir, 'assets'), path.join(tmp, 'assets'), { recursive: true });
    const args = [path.join(ENGINE, 'short.mjs'), 'capture', tmp, `source/${name}.html`, '--dur', String(meta.dur), '--size', meta.size || '1080x1920', '--out', 'clip.mov', '--alpha'];
    const cap = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: ENGINE });
    if (cap.status) throw new Error(`${name}: capture failed\n${cap.stdout}${cap.stderr}`);
    if (/pageerror|missing:/.test(cap.stdout)) console.log(cap.stdout.split('\n').filter(l => /pageerror|missing:|page:/.test(l)).join('\n'));
    const [w, h] = (meta.size || '1080x1920').split('x').map(Number), pw = 360, ph = Math.round(h * pw / w / 2) * 2;
    const fc = `color=c=${BG[meta.bg] || BG.paper}:s=${w}x${h}:r=30[b];[b][0:v]overlay=shortest=1:format=auto,scale=${pw}:${ph}:flags=lanczos,format=yuv420p`;
    const clip = path.join(tmp, 'clip.mov'), pv = path.join(dir, 'preview.mp4'), po = path.join(dir, 'poster.jpg');
    const ff = a => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...a], { encoding: 'utf8' }); if (r.status) throw new Error(`${name}: ffmpeg ${r.stderr}`); };
    ff(['-i', clip, '-filter_complex', fc, '-c:v', 'libx264', '-crf', '30', '-preset', 'slow', '-movflags', '+faststart', '-an', pv]);
    const posterAt = meta.at?.length ? meta.at[Math.floor(meta.at.length / 2)] : meta.dur * .6;
    ff(['-ss', String(posterAt), '-i', pv, '-frames:v', '1', '-q:v', '3', po]);
    console.log(`${name}: preview.mp4 ${(fs.statSync(pv).size / 1e6).toFixed(2)} MB, poster at ${posterAt.toFixed(2)} s`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function use(proj, name) {
  proj = path.resolve(expand(proj));
  const as = opt('as') || name, sets = opts('set'), replaces = opts('replace'), retime = opt('retime'), cfgFile = opt('config'), lib = LIB(proj), meta = metaOf(lib, name);
  if (!/^[\w-]+$/.test(as)) throw new Error('--as: letters, digits, - and _ only');
  const dst = path.join(proj, 'source', `${as}.html`);
  if (fs.existsSync(dst)) throw new Error(`${path.relative(proj, dst)} already exists, pick another --as`);
  let html = fs.readFileSync(path.join(lib, name, 'source', `${name}.html`), 'utf8');
  for (const r of replaces) {
    const i = r.indexOf('=>'); if (i < 1) throw new Error(`--replace ${r}: expected "old text=>new text"`);
    const from = r.slice(0, i), to = r.slice(i + 2), n = html.split(from).length - 1;
    if (!n) throw new Error(`--replace: "${from}" is not in ${name}`);
    html = html.split(from).join(to);
    console.log(`replaced "${from}" x${n}`);
  }
  const anchors = retime ? retime.split(',').map(p => p.split('=').map(Number)) : [];
  if (anchors.some(a => a.length !== 2 || a.some(Number.isNaN))) throw new Error('--retime old=new,old=new (seconds)');
  anchors.sort((a, b) => a[0] - b[0]);
  if (anchors.some((a, i) => i && a[1] <= anchors[i - 1][1])) throw new Error('--retime: the new times must rise with the old ones');
  if (sets.length || cfgFile || anchors.length) {
    const cfg = readConfig(html);
    if (!cfg) throw new Error(`${name} has no motion-config block, edit the copy by hand`);
    if (cfgFile) merge(cfg, JSON.parse(fs.readFileSync(path.resolve(expand(cfgFile)), 'utf8')));
    if (anchors.length) cfg.retime = anchors;
    for (const s of sets) { const i = s.indexOf('='); if (i < 1) throw new Error(`--set ${s}: expected a.b=value`); setPath(cfg, s.slice(0, i), parseValue(s.slice(i + 1))); }
    html = html.replace(CONFIG, () => `<script id="motion-config">\nwindow.CONFIG = ${JSON.stringify(cfg, null, 2)};\n</script>`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, html);
  const missing = copyAssets(html, path.join(lib, name), proj);
  meta.used = [...new Set([...(meta.used || []), `${slugOf(proj)}/${as}`])];
  writeJSON(path.join(lib, name, 'meta.json'), meta);
  console.log(`source/${as}.html copied from ${name}${missing.length ? `, missing assets: ${missing.join(', ')}` : ''}`);
  const shift = anchors.length ? anchors.at(-1)[1] - anchors.at(-1)[0] : 0;
  console.log(`capture: node ${path.join(ENGINE, 'short.mjs')} capture ${proj} source/${as}.html --dur ${+(meta.dur + shift).toFixed(2)}${meta.alpha ? ' --alpha' : ''}${meta.at?.length && !anchors.length ? ` --at ${meta.at.join(',')}` : ''}`);
  if (meta.texts?.length) console.log(`texts you can change with --replace: ${meta.texts.join(' | ')}`);
}

function list(query) {
  const lib = LIB(process.cwd()), q = (query || '').toLowerCase(), names = modelsOf(lib);
  for (const n of names) {
    const m = metaOf(lib, n);
    if (!q || `${n} ${m.title} ${m.description} ${(m.tags || []).join(' ')}`.toLowerCase().includes(q)) console.log(`${n.padEnd(26)} ${String(m.dur).padStart(5)}s ${String((m.used || []).length).padStart(2)}x  ${m.description}`);
  }
  console.log(`${names.length} models in ${lib}`);
}

try {
  const [cmd, ...rest] = argv;
  if (cmd === 'list') list(rest[0]);
  else if (cmd === 'add' && rest[1]) add(rest[0], rest[1]);
  else if (cmd === 'use' && rest[1]) use(rest[0], rest[1]);
  else if (cmd === 'preview' && rest.length) { const lib = LIB(process.cwd()); (rest[0] === '--all' ? modelsOf(lib) : rest).forEach(n => preview(n, lib)); }
  else throw new Error('usage: motion.mjs list [query] | add <project> source/<beat>.html --name x --title "..." --desc "..." | preview <name>...|--all | use <project> <name> [--as beat] [--retime old=new,...] [--replace "a=>b"]... [--set a.b=v]... [--config f.json]');
} catch (e) { console.error(e.message); process.exit(1); }
