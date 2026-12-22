// Sounds: cut, loudness-normalise, crossfade loop points, encode as Ogg Opus and MP3 (ffmpeg-static).
// Usage: node tools/assets/audio.mjs [--raw=<assets-raw>] [--only=tyres,music]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { SOUNDS } from './catalog.mjs';
import { OUT, ensureDir, kb, parseArgs, rawDir } from './config.mjs';

const XFADE = 0.6;

function ffmpeg(args) {
  const r = spawnSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
}

export function buildAudio(args = parseArgs()) {
  const raw = rawDir(args);
  const outDir = ensureDir(path.join(OUT, 'sounds'));
  const only = args.only ? new Set(String(args.only).split(',')) : null;
  for (const s of SOUNDS) {
    if (only && !only.has(s.id)) continue;
    const src = path.join(raw, s.src);
    const norm = s.music ? '' : 'loudnorm=I=-18:TP=-1.5:LRA=11,';
    const input = [];
    let graph;
    if (s.loop && !s.music) {
      // Seamless loop: the audio just after the loop end fades out over the faded-in head.
      input.push('-ss', String(s.start), '-t', String(s.dur), '-i', src);
      input.push('-ss', String(s.start + s.dur), '-t', String(XFADE), '-i', src);
      graph =
        `[0:a]aresample=48000,afade=t=in:d=${XFADE}:curve=qsin[main];` +
        `[1:a]aresample=48000,afade=t=out:d=${XFADE}:curve=qsin[tail];` +
        `[main][tail]amix=inputs=2:duration=first:normalize=0,${norm}aresample=48000[o]`;
    } else {
      if (s.dur > 0) input.push('-ss', String(s.start), '-t', String(s.dur));
      input.push('-i', src);
      const fade = s.loop ? '' : `,afade=t=out:st=${Math.max(0, s.dur - 0.15)}:d=0.15`;
      graph = `[0:a]${norm}aresample=48000${fade}[o]`;
    }
    const ch = s.mono ? ['-ac', '1'] : ['-ac', '2'];
    const ogg = path.join(outDir, `${s.id}.ogg`);
    const mp3 = path.join(outDir, `${s.id}.mp3`);
    ffmpeg([...input, '-filter_complex', graph, '-map', '[o]', ...ch, '-c:a', 'libopus', '-b:a', `${s.kbps}k`, '-vbr', 'on', ogg]);
    ffmpeg([...input, '-filter_complex', graph, '-map', '[o]', ...ch, '-c:a', 'libmp3lame', '-b:a', `${s.kbps}k`, mp3]);
    console.log(`sound ${s.id.padEnd(8)} ogg ${kb(fs.statSync(ogg).size)}  mp3 ${kb(fs.statSync(mp3).size)}`);
  }
}

if (process.argv[1]?.endsWith('audio.mjs')) buildAudio();
