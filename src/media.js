// Media helpers: combine a generated video with a voiceover / music track using ffmpeg,
// and host the result at a public, unguessable URL Meta can fetch.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';

const MAX_BYTES = 500 * 1024 * 1024;
const KEEP_DAYS = 14;

export async function ensureMediaDir() {
  await fs.mkdir(config.mediaDir, { recursive: true });
}

async function download(url, dest) {
  // Our own /media/ files are read from disk, not fetched back over the internet.
  const own = `${config.baseUrl}/media/`;
  if (url.startsWith(own)) { await fs.copyFile(path.join(config.mediaDir, path.basename(url.slice(own.length))), dest); return; }
  if (!/^https:\/\//.test(url)) throw new Error(`Only https URLs are accepted: ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new Error('File is larger than 500 MB.');
  let seen = 0;
  const guard = new TransformStream({
    transform(chunk, ctl) {
      seen += chunk.byteLength;
      if (seen > MAX_BYTES) ctl.error(new Error('File is larger than 500 MB.'));
      else ctl.enqueue(chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body.pipeThrough(guard)), createWriteStream(dest));
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${err.slice(-800)}`))));
  });
}

function probe(file) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error('Could not read media file (unsupported format?)'));
      const j = JSON.parse(out || '{}');
      resolve({
        duration: Number(j.format?.duration || 0),
        hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio'),
      });
    });
  });
}

export function publicUrl(file) {
  return `${config.baseUrl}/media/${path.basename(file)}`;
}

/**
 * Builds a vertical-ready MP4 from a video plus optional voiceover and music.
 * - voice: full volume; original video audio kept at original_volume (0 drops it)
 * - music: mixed under everything at music_volume
 * - fit_9x16: scale+pad to 1080x1920 (Reels/Stories format)
 * - length follows the video unless end_with_voice is true (then the video is looped/cut to the voice)
 */
const POSITIONS = {
  'top-left': ['M', 'M'],
  'top-center': ['(W-w)/2', 'M'],
  'top-right': ['W-w-M', 'M'],
  center: ['(W-w)/2', '(H-h)/2'],
  'bottom-left': ['M', 'H-h-M'],
  'bottom-center': ['(W-w)/2', 'H-h-M'],
  'bottom-right': ['W-w-M', 'H-h-M'],
};

export async function composeVideo({
  videoUrl, videoUrls, voiceUrl, musicUrl,
  originalVolume = 0, musicVolume = 0.15, fit9x16 = true, endWithVoice = false,
  overlays = [], voiceSpeed = 1,
}) {
  await ensureMediaDir();
  const id = crypto.randomUUID();
  const tmp = await fs.mkdtemp(path.join(config.mediaDir, 'tmp-'));
  try {
    const v = path.join(tmp, 'v');
    const clips = (videoUrls && videoUrls.length ? videoUrls : [videoUrl]).filter(Boolean);
    if (!clips.length) throw new Error('A video_url is needed.');
    if (clips.length === 1) await download(clips[0], v);
    else {
      // Several clips: bring each to 1080x1920 at 30 fps and join them in order (their own audio is dropped).
      const parts = [];
      for (const [i, url] of clips.entries()) { const f = path.join(tmp, `c${i}`); await download(url, f); parts.push(f); }
      const norm = parts.map((_, i) => `[${i}:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[c${i}]`);
      const join = `${parts.map((_, i) => `[c${i}]`).join('')}concat=n=${parts.length}:v=1:a=0[out]`;
      await run('ffmpeg', ['-y', ...parts.flatMap((f) => ['-i', f]), '-filter_complex', [...norm, join].join(';'), '-map', '[out]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-f', 'mp4', v]);
    }
    const vInfo = await probe(v);
    let target = vInfo.duration;
    const inputs = [];
    if (endWithVoice && voiceUrl) inputs.push('-stream_loop', '-1');
    inputs.push('-i', v);

    const audioLabels = [];
    const filters = [];
    let idx = 1;
    if (voiceUrl) {
      const a = path.join(tmp, 'voice');
      await download(voiceUrl, a);
      const speed = Math.min(1.5, Math.max(0.8, Number(voiceSpeed) || 1));
      if (endWithVoice) target = (await probe(a)).duration / speed;
      inputs.push('-i', a);
      // atempo speeds the voice up without raising its pitch.
      const tempo = Math.abs(speed - 1) > 0.001 ? `,atempo=${speed.toFixed(3)}` : '';
      filters.push(`[${idx}:a]aresample=48000${tempo},volume=1.0[voice]`);
      audioLabels.push('[voice]');
      idx += 1;
    }
    if (musicUrl) {
      const m = path.join(tmp, 'music');
      await download(musicUrl, m);
      inputs.push('-stream_loop', '-1', '-i', m);
      // Music fades out over the last second so the clip doesn't end mid-beat.
      const fadeAt = target ? Math.max(0, target - 1).toFixed(3) : null;
      filters.push(`[${idx}:a]aresample=48000,volume=${musicVolume}${fadeAt ? `,afade=t=out:st=${fadeAt}:d=1` : ''}[music]`);
      audioLabels.push('[music]');
      idx += 1;
    }

    // Original audio: probe-free approach, only used when asked (videos from AI tools are often silent).
    if (originalVolume > 0 && vInfo.hasAudio) {
      filters.push(`[0:a]aresample=48000,volume=${originalVolume}[orig]`);
      audioLabels.push('[orig]');
    }

    filters.push(fit9x16
      ? '[0:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30[v0]'
      : '[0:v]fps=30[v0]');

    // Image overlays (logos, end cards): real brand assets on top of the AI footage.
    let vLabel = 'v0';
    for (const [i, o] of overlays.entries()) {
      let img = o.imagePath;
      if (!img) { img = path.join(tmp, `ov${i}`); await download(o.imageUrl, img); }
      inputs.push('-loop', '1', '-i', img);
      const [x, y] = POSITIONS[o.position || 'top-left'] || POSITIONS['top-left'];
      const m = String(o.margin ?? 48);
      const fade = o.fade ?? 0.3;
      const start = o.start ?? 0;
      const end = o.end ?? 9999;
      let chain = `[${idx}:v]format=rgba`;
      if (o.width) chain += `,scale=${Math.round(o.width)}:-1`;
      if (fade > 0 && start > 0) chain += `,fade=t=in:st=${start}:d=${fade}:alpha=1`;
      chain += `[ov${i}]`;
      filters.push(chain);
      const next = `v${i + 1}`;
      filters.push(`[${vLabel}][ov${i}]overlay=x=${x.replaceAll('M', m)}:y=${y.replaceAll('M', m)}:enable='between(t,${start},${end})':shortest=0[${next}]`);
      vLabel = next;
      idx += 1;
    }
    filters.push(`[${vLabel}]format=yuv420p[vout]`);

    const maps = ['-map', '[vout]'];
    if (audioLabels.length) {
      filters.push(`${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:normalize=0,apad[aout]`);
      maps.push('-map', '[aout]');
    }

    const out = path.join(config.mediaDir, `${id}.mp4`);
    const args = [
      '-y', ...inputs,
      '-filter_complex', filters.join(';'),
      ...maps,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
      '-movflags', '+faststart',
    ];
    // Explicit length: the video's, or the voiceover's when end_with_voice (video is looped).
    // apad keeps audio running so a short voice doesn't end the clip early.
    if (!target) throw new Error('Could not determine media duration.');
    args.push('-t', target.toFixed(3));
    args.push(out);
    await run('ffmpeg', args);
    const stat = await fs.stat(out);
    return { url: publicUrl(out), bytes: stat.size };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/** Evenly spaced JPEG frames of a local video file; scratch files go in dir. */
export async function framesFromFile(v, dir, { count = 4, width = 540 } = {}) {
  const { duration } = await probe(v);
  if (!duration) throw new Error('Could not read the video length.');
  const n = Math.max(1, Math.min(8, count));
  const frames = [];
  for (let i = 0; i < n; i += 1) {
    const at = n === 1 ? Math.min(1, duration / 2) : (duration * (i + 0.5)) / n;
    const f = path.join(dir, `f${i}.jpg`);
    await run('ffmpeg', ['-y', '-ss', at.toFixed(2), '-i', v, '-frames:v', '1', '-vf', `scale=${Math.round(width)}:-2`, '-q:v', '4', f]);
    frames.push({ at, jpeg: await fs.readFile(f) });
  }
  return { duration, frames };
}

/**
 * Still frames from a video, evenly spaced (for the critic to look at, and for thumbnails).
 * Returns JPEG buffers about `width` px wide, plus the video's duration in seconds.
 */
export async function videoFrames(videoUrl, { count = 4, width = 540 } = {}) {
  await ensureMediaDir();
  const tmp = await fs.mkdtemp(path.join(config.mediaDir, 'tmp-'));
  try {
    const v = path.join(tmp, 'v');
    const clips = (videoUrls && videoUrls.length ? videoUrls : [videoUrl]).filter(Boolean);
    if (!clips.length) throw new Error('A video_url is needed.');
    if (clips.length === 1) await download(clips[0], v);
    else {
      // Several clips: bring each to 1080x1920 at 30 fps and join them in order (their own audio is dropped).
      const parts = [];
      for (const [i, url] of clips.entries()) { const f = path.join(tmp, `c${i}`); await download(url, f); parts.push(f); }
      const norm = parts.map((_, i) => `[${i}:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[c${i}]`);
      const join = `${parts.map((_, i) => `[c${i}]`).join('')}concat=n=${parts.length}:v=1:a=0[out]`;
      await run('ffmpeg', ['-y', ...parts.flatMap((f) => ['-i', f]), '-filter_complex', [...norm, join].join(';'), '-map', '[out]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-f', 'mp4', v]);
    }
    return await framesFromFile(v, tmp, { count, width });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/** A small MP4 preview of a video (about 360 px wide, low bitrate) for pages that can only show inline data. */
export async function previewVideo(videoUrl, { width = 360, maxSeconds = 60 } = {}) {
  await ensureMediaDir();
  const tmp = await fs.mkdtemp(path.join(config.mediaDir, 'tmp-'));
  try {
    const v = path.join(tmp, 'v');
    const clips = (videoUrls && videoUrls.length ? videoUrls : [videoUrl]).filter(Boolean);
    if (!clips.length) throw new Error('A video_url is needed.');
    if (clips.length === 1) await download(clips[0], v);
    else {
      // Several clips: bring each to 1080x1920 at 30 fps and join them in order (their own audio is dropped).
      const parts = [];
      for (const [i, url] of clips.entries()) { const f = path.join(tmp, `c${i}`); await download(url, f); parts.push(f); }
      const norm = parts.map((_, i) => `[${i}:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[c${i}]`);
      const join = `${parts.map((_, i) => `[c${i}]`).join('')}concat=n=${parts.length}:v=1:a=0[out]`;
      await run('ffmpeg', ['-y', ...parts.flatMap((f) => ['-i', f]), '-filter_complex', [...norm, join].join(';'), '-map', '[out]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-f', 'mp4', v]);
    }
    const out = path.join(tmp, 'p.mp4');
    await run('ffmpeg', ['-y', '-i', v, '-t', String(maxSeconds), '-vf', `scale=${Math.round(width)}:-2,fps=24`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32', '-profile:v', 'main', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-movflags', '+faststart', out]);
    return await fs.readFile(out);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

export async function cleanupOldMedia() {
  try {
    const files = await fs.readdir(config.mediaDir);
    const cutoff = Date.now() - KEEP_DAYS * 86400_000;
    for (const f of files) {
      const p = path.join(config.mediaDir, f);
      const st = await fs.stat(p);
      if (st.mtimeMs < cutoff) await fs.rm(p, { recursive: true, force: true });
    }
  } catch { /* dir may not exist yet */ }
}
