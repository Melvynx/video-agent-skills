#!/usr/bin/env node
// short-editing engine CLI. Every heavy step runs niced (and optionally on efficiency cores with --eco).
//   node short.mjs init    <project> [--source take.mp4|latest]   new project: folders, starter spec framed on the take, style snapshot
//   node short.mjs words   <project> [lang]     word timestamps: whisper.cpp on this computer (ElevenLabs Scribe when ELEVEN_KEY is set) -> assets/words-scribe.json (lang: profile creator.lang)
//   node short.mjs prepare <project>            tighten silences, splice voice, extract cam + media frames
//   node short.mjs rough   <project>            silences cut, full frame, spliced voice -> output/<slug>-rough.mp4 (studio first pass)
//   node short.mjs stills  <project> [t...]     render PNG stills (SHORT time; suffix "s" = source time) + contact sheet
//   node short.mjs capture <project> <page.html> --dur <s> [--size 1080x1920] [--alpha] [--out assets/x.mov] [--at t,t]  HTML motion component (window.setT) -> clip + sheet
//   node short.mjs render  <project> [--scale .5] [--fps 30] [--from a --to b] [--workers 2] [--jpeg] [--eco] [--out file.mp4]
//   node short.mjs audio   <project>            music bed + SFX + ducked voice -> assets/mix.wav
//   node short.mjs final   <project>            mux, poster, QC -> output/<slug>.mp4
//   node short.mjs all     <project>            render (audio mixed beside it) + final
//
// This file only picks the driver of this machine and runs it: the part that drives Chrome and encodes with ffmpeg lives in
// ../engine-macos/short.mjs (macOS, Windows: VideoToolbox when ffmpeg has it) and ../engine-linux/short.mjs (Linux: a
// machine-wide job queue, tuned for a many-core server without GPU). Everything they share stays here (short.html, lib/,
// fonts/, templates/, platform.mjs, chrome.mjs, audio.mjs, camera.mjs...). SHORT_EDITING_DRIVER=macos|linux forces one.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), want = process.env.SHORT_EDITING_DRIVER;
const linux = path.join(HERE, '../engine-linux/short.mjs'), macos = path.join(HERE, '../engine-macos/short.mjs');
const driver = want === 'linux' ? linux : want === 'macos' ? macos : process.platform === 'linux' && fs.existsSync(linux) ? linux : macos;
await import(pathToFileURL(driver).href);
