// Starts the reel drawing in a process of its own and hosts the result like every other media file.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { reelProblems } from './reel-script.js';

const SCRIPT = fileURLToPath(new URL('./reel-render.js', import.meta.url));

/** Draws a checked script. Returns { file, seconds }. */
export async function renderReel(script, { dir, timeoutMs = 5 * 60_000 }) {
  const problems = reelProblems(script);
  if (problems.length) throw new Error(`Reel: ${problems.join('; ')}`);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${crypto.randomUUID()}.mp4`);
  try {
    const out = await new Promise((ok, no) => {
      const p = spawn(process.execPath, [SCRIPT, file], { stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs });
      let text = ''; let err = '';
      p.stdout.on('data', (d) => { text += d; });
      p.stderr.on('data', (d) => { err = (err + d).slice(-1000); });
      p.stdin.on('error', () => {}); // "close" says why
      p.on('error', no);
      p.on('close', (code) => (code === 0 ? ok(text) : no(new Error(`Reel зурж чадсангүй: ${err || 'хугацаа хэтэрсэн'}`))));
      p.stdin.end(JSON.stringify(script));
    });
    return { file, seconds: JSON.parse(out).seconds };
  } catch (e) { await fs.rm(file, { force: true }); throw e; }
}
