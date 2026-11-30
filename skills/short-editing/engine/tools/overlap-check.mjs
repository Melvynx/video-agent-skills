// node engine/tools/overlap-check.mjs <project> [--before]
// Counts the frames where two full-frame overlays of one layer draw at once (the shadow blink of 23/11/2026: every soft
// shadow doubles for one frame) and the frames with no overlay, using the engine's own mapSpec + linkScenes + overlay
// draw rule. 0 double-drawn is the gate before a render of any project built from captured components; --before ignores
// the engine's hand-over guard (linkScenes _until) to see what the spec alone would do.
import fs from 'fs';
import path from 'path';
import { mapper, mapSpec } from '../lib/timeline.js';
globalThis.window = globalThis.window || {};
globalThis.document = globalThis.document || { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => ({}) }) }) };
const { linkScenes } = await import('../lib/scenes.js');
const proj = path.resolve(process.argv[2] || '.'), before = process.argv.includes('--before');
eval(fs.readFileSync(path.join(proj, 'source/spec.js'), 'utf8'));
const tl = JSON.parse(fs.readFileSync(path.join(proj, 'assets/timeline.json'), 'utf8'));
const sc = linkScenes((mapSpec(window.SPEC, mapper(tl)).scenes || []).map(s => ({ layer: 'stage', ...s }))).filter(s => s.type === 'overlay');
const full = s => !s.fade && (!s.rect || (s.rect[0] <= 0 && s.rect[1] <= 0 && s.rect[2] >= 1080 && s.rect[3] >= 1080));
const drawn = (s, t) => !(t < s.from || t > (s.to ?? 1e9) || (!before && t >= (s._until ?? 1e9)));
const fps = tl.fps || 30, N = Math.round(tl.duration * fps); let dbl = 0, none = 0;
for (let i = 0; i < N; i++) {
  const t = i / fps, on = sc.filter(s => full(s) && drawn(s, t));
  for (const layer of new Set(on.map(s => s.layer))) {
    const l = on.filter(s => s.layer === layer);
    if (l.length > 1 && ++dbl <= 5) console.log(`double at ${t.toFixed(3)} s (${layer}):`, l.map(s => `${s.media} ${s.from.toFixed(3)}-${(s.to ?? 0).toFixed(3)}`).join(' + '));
  }
  if (!sc.some(s => drawn(s, t))) none++;
}
console.log(`${path.basename(proj)}: ${N} frames, ${dbl} double-drawn, ${none} without overlay`);
process.exitCode = dbl ? 1 : 0;
