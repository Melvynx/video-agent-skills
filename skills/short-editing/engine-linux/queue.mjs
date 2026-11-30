// Machine-wide job queue of the Linux driver: every heavy engine job (all sessions, all videos) waits its turn in ONE
// queue sized to the CPU. No daemon: a lock directory + a state file under a FIXED /tmp path (shared by all sessions).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// slots: 1 slot = about 1 core of work. 1.5 x the cores by default, a little over-booked on purpose: no job keeps all its cores
// busy all the time (Chrome boot, single-thread steps, mux), and 3 videos at once finished 15 % sooner at 12 slots than at 8 on
// the 8-core VPS (2026-11-29), with the load at 24 instead of 30 without a queue. SHORT_EDITING_CORES sets it.
export const CORES = +process.env.SHORT_EDITING_CORES || Math.round(os.availableParallelism() * 1.5);
export const QUEUE_DIR = process.env.SHORT_EDITING_QUEUE_DIR || (process.platform === 'win32' ? path.join(os.tmpdir(), 'short-editing-queue') : '/tmp/short-editing-queue');
const STATE = path.join(QUEUE_DIR, 'state.json'), LOCK = path.join(QUEUE_DIR, 'lock');
const LINUX = process.platform === 'linux';
const BACKFILL_MS = (+process.env.SHORT_EDITING_BACKFILL_S || 90) * 1000;
const RESERVE_MB = +process.env.SHORT_EDITING_MEM_RESERVE_MB || 1500;

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const startTime = pid => {
  if (!LINUX) return null;
  try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' ')[19] || null; } catch { return null; }
};
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const alive = e => {
  if (!pidAlive(e.pid)) return false;
  if (LINUX && e.start != null) { const s = startTime(e.pid); if (s != null && s !== e.start) return false; }
  return true;
};

const readState = () => {
  try { const s = JSON.parse(fs.readFileSync(STATE, 'utf8')); return { running: Array.isArray(s.running) ? s.running : [], waiting: Array.isArray(s.waiting) ? s.waiting : [] }; }
  catch { return { running: [], waiting: [] }; }
};
const writeState = s => { const t = `${STATE}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(s)); fs.renameSync(t, STATE); };
const prune = s => { s.running = s.running.filter(alive); s.waiting = s.waiting.filter(alive); return s; };

const tryLock = () => {
  try { fs.mkdirSync(LOCK); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    // steal a stale lock: dead owner or older than 10 s
    try {
      const st = fs.statSync(LOCK); let dead = false;
      try { const pid = +fs.readFileSync(path.join(LOCK, 'owner'), 'utf8').split(' ')[0]; dead = pid > 0 && !pidAlive(pid); } catch {}
      if (dead || Date.now() - st.mtimeMs > 10000) fs.rmSync(LOCK, { recursive: true, force: true });
    } catch {}
    return false;
  }
  try { fs.writeFileSync(path.join(LOCK, 'owner'), `${process.pid} ${Date.now()}`); } catch {}
  return true;
};
const unlock = () => { try { fs.rmSync(LOCK, { recursive: true, force: true }); } catch {} };
async function locked(fn) {
  fs.mkdirSync(QUEUE_DIR, { recursive: true });
  while (!tryLock()) await sleep(20 + Math.random() * 30);
  try { const s = prune(readState()); const r = fn(s); writeState(s); return r; } finally { unlock(); }
}

const memAvailableMB = () => {
  if (!LINUX) return null;
  try { const m = fs.readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/); return m ? Math.round(+m[1] / 1024) : null; } catch { return null; }
};
const memOk = (s, w) => { if (!LINUX || !s.running.length) return true; const m = memAvailableMB(); return m == null || m >= RESERVE_MB + w * 500; };

const dur = ms => { const t = Math.round(ms / 1000), m = Math.floor(t / 60); return m ? `${m}m${String(t % 60).padStart(2, '0')}s` : `${t}s`; };
const usage = s => `${s.running.reduce((x, e) => x + e.weight, 0)}/${CORES} in use${s.running.length ? ': ' + s.running.map(e => `${e.label} ${e.weight}`).join(', ') : ''}`;

export async function acquire({ weight, label, express = false, log = console.log } = {}) {
  const noop = { release() {} };
  if (process.env.SHORT_EDITING_QUEUE === '0' || process.env.SHORT_EDITING_SLOT) return noop;
  const w = Math.max(1, Math.min(CORES, Math.round(+weight || 1)));
  const id = `${process.pid}-${Date.now()}`, t0 = Date.now();
  const me = { id, pid: process.pid, start: startTime(process.pid), weight: w, label: String(label || 'job'), since: t0, ...(express && { express: true }) };
  await locked(s => { s.waiting.push(me); });

  let released = false;
  const releaseSync = () => {
    if (released) return; released = true;
    try { fs.mkdirSync(LOCK); } catch { return; } // busy: pruning catches it
    try { const s = readState(); s.running = s.running.filter(e => e.id !== id); s.waiting = s.waiting.filter(e => e.id !== id); writeState(s); } catch {} finally { unlock(); }
  };
  const sig = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 }, handlers = {};
  process.on('exit', releaseSync);
  for (const [n, k] of Object.entries(sig)) process.on(n, handlers[n] = () => { releaseSync(); process.exit(128 + k); });

  let first = true, lastLog = Date.now();
  for (;;) {
    const r = await locked(s => {
      const used = s.running.reduce((x, e) => x + e.weight, 0), free = CORES - used;
      if (!s.waiting.some(e => e.id === id)) s.waiting.push(me); // pruned by mistake or file lost: re-enter at the back
      const head = s.waiting[0], canPass = Date.now() - head.since < BACKFILL_MS;
      let memBlock = false, pick = null;
      for (let i = 0; i < s.waiting.length; i++) {
        const e = s.waiting[i];
        if (i > 0 && !canPass && !e.express) continue;   // the head waited past the backfill window: only it and the short express jobs may start
        if (e.weight <= free || !s.running.length) { if (memOk(s, e.weight)) { pick = e; break; } if (e.id === id) memBlock = true; }
      }
      if (pick && pick.id === id) {
        s.waiting = s.waiting.filter(e => e.id !== id); me.since = Date.now(); s.running.push(me);
        return { go: true };
      }
      return { go: false, pos: s.waiting.findIndex(e => e.id === id) + 1, n: s.waiting.length, use: usage(s), used, memBlock };
    });
    if (r.go) { if (!first) log(`[short] queue: started after ${dur(Date.now() - t0)}`); break; }
    if (first) log(`[short] queue: waiting for ${w} slots (${r.use}), position ${r.pos} of ${r.n}`);
    else if (Date.now() - lastLog >= 30000) {
      lastLog = Date.now();
      const m = r.memBlock ? `, memory ${(memAvailableMB() / 1024).toFixed(1)} GB free` : '';
      log(`[short] queue: still waiting ${dur(Date.now() - t0)}, position ${r.pos} of ${r.n} (${r.use})${m}`);
    }
    first = false;
    await sleep(1000 + Math.random() * 250);
  }
  process.env.SHORT_EDITING_SLOT = id;

  return {
    async release() {
      if (released) return; released = true;
      process.off('exit', releaseSync); for (const n in handlers) process.off(n, handlers[n]);
      await locked(s => { s.running = s.running.filter(e => e.id !== id); s.waiting = s.waiting.filter(e => e.id !== id); });
      if (process.env.SHORT_EDITING_SLOT === id) delete process.env.SHORT_EDITING_SLOT;
    },
  };
}

export function status() {
  let s = readState();
  s = prune(s);
  return { cores: CORES, used: s.running.reduce((x, e) => x + e.weight, 0), running: s.running, waiting: s.waiting, memAvailableMB: memAvailableMB() };
}
