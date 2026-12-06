// Laver små testklip med ffmpeg (CLI skal være installeret). Kun syntetiske data.
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ff = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
const enc = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest'];
const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=10'];

/** Returnerer stier: to dele af én optagelse (med omvendte navne) + ét klip der står alene. */
export function makeFixtures(dir) {
  mkdirSync(dir, { recursive: true });
  const full = join(dir, 'full.mp4');
  const p1 = join(dir, 'b-del.mp4'); // første del, men navnet sorterer sidst
  const p2 = join(dir, 'a-del.mp4');
  const alone = join(dir, 'alene.mp4');
  if (!existsSync(alone)) {
    ff(['-f', 'lavfi', '-i', 'testsrc2=size=480x854:rate=30:duration=6', ...tone, ...enc, full]);
    const t = '2025-06-01T12:00:00.000000Z';
    ff(['-i', full, '-t', '3', ...enc, '-metadata', `creation_time=${t}`, p1]);
    ff(['-ss', '3', '-i', full, '-t', '3', ...enc, '-metadata', `creation_time=${t}`, p2]);
    ff(['-f', 'lavfi', '-i', 'mandelbrot=size=480x854:rate=30', ...tone, '-t', '3', ...enc, '-metadata', 'creation_time=2025-06-01T12:10:00.000000Z', alone]);
  }
  const memory = join(dir, 'minde.mp4');
  if (!existsSync(memory)) {
    ff(['-f', 'lavfi', '-i', 'smptebars=size=480x854:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=13', '-t', '12', ...enc, '-metadata', 'creation_time=2025-06-01T13:00:00.000000Z', memory]);
  }
  // Endnu et enligt klip, 10 min senere (til en ny import).
  const alone2 = join(dir, 'alene-2.mp4');
  if (!existsSync(alone2)) ff(['-i', alone, '-c', 'copy', '-metadata', 'creation_time=2025-06-01T12:20:00.000000Z', alone2]);
  return { parts: [p2, p1], alone, alone2, memory };
}
