/**
 * Videomotoren: en tynd, køstyret indpakning om FFmpeg.wasm (single-threaded @ffmpeg/core).
 *
 * Single-threaded core kræver ikke SharedArrayBuffer og dermed ikke COOP/COEP-headers,
 * så appen virker direkte på GitHub Pages og andre statiske hosts.
 *
 * Hukommelsesstrategi (wasm-heapen er begrænset til ca. 2–4 GB):
 *  - Inputfiler monteres med WORKERFS, så de læses direkte fra disken i stedet for at
 *    blive kopieret ind i wasm-hukommelsen.
 *  - Hvert normaliseret segment læses ud som en Blob og slettes straks fra MEMFS.
 *  - Ved sammensætningen monteres segment-blobs igen med WORKERFS, så kun den
 *    færdige fil ligger i wasm-hukommelsen.
 */
import { FFmpeg } from '@ffmpeg/ffmpeg';
import type { FFFSType } from '@ffmpeg/ffmpeg';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';
import type { Clip, ExportProgress, ExportSettings } from '../types';
import { trimmedDuration } from './format';

const WORKERFS = 'WORKERFS' as FFFSType;

let ffmpeg: FFmpeg | null = null;
let loading: Promise<FFmpeg> | null = null;
let logSink: ((line: string) => void) | null = null;
let globalLogListener: ((line: string) => void) | null = null;
let mountCounter = 0;

export function setGlobalLogListener(fn: ((line: string) => void) | null) {
  globalLogListener = fn;
}

export class CancelledError extends Error {
  constructor() {
    super('Eksporten blev annulleret');
    this.name = 'CancelledError';
  }
}

async function getFFmpeg(): Promise<FFmpeg> {
  if (ffmpeg?.loaded) return ffmpeg;
  if (loading) return loading;
  loading = (async () => {
    const ff = new FFmpeg();
    ff.on('log', ({ message }) => {
      logSink?.(message);
      globalLogListener?.(message);
    });
    await ff.load({ coreURL, wasmURL });
    ffmpeg = ff;
    return ff;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

/** Smider FFmpeg-instansen væk (fx efter en fejl eller annullering) så den næste start er frisk. */
export function resetEngine() {
  try {
    ffmpeg?.terminate();
  } catch {
    /* ignorer */
  }
  ffmpeg = null;
}

export const isEngineLoaded = () => !!ffmpeg?.loaded;

// Alle FFmpeg-kald køres ét ad gangen.
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

async function withMount<T>(
  ff: FFmpeg,
  options: { files?: File[]; blobs?: { name: string; data: Blob }[] },
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = `/mnt${++mountCounter}`;
  await ff.createDir(dir);
  await ff.mount(WORKERFS, options, dir);
  try {
    return await fn(dir);
  } finally {
    await ff.unmount(dir).catch(() => undefined);
    await ff.deleteDir(dir).catch(() => undefined);
  }
}

/** Kører en FFmpeg-kommando og opsamler loggen. */
async function run(ff: FFmpeg, args: string[], onLine?: (line: string) => void): Promise<{ code: number; log: string[] }> {
  const log: string[] = [];
  logSink = (line) => {
    log.push(line);
    if (log.length > 400) log.shift();
    onLine?.(line);
  };
  try {
    const code = await ff.exec(args);
    return { code, log };
  } finally {
    logSink = null;
  }
}

export interface ProbeResult {
  duration: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  hasVideo: boolean;
  creationTime: number | null;
}

function parseProbe(log: string[]): ProbeResult {
  const text = log.join('\n');
  const dur = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : null;
  const videoLine = log.find((l) => /Stream #\d+:\d+.*Video:/.test(l)) ?? '';
  const res = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})/);
  let width = res ? +res[1] : null;
  let height = res ? +res[2] : null;
  const rot = text.match(/rotation of (-?\d+(?:\.\d+)?) degrees/) ?? text.match(/rotate\s*:\s*(-?\d+)/);
  if (rot && Math.abs(Math.round(+rot[1])) % 180 === 90 && width && height) {
    [width, height] = [height, width];
  }
  const ct = text.match(/creation_time\s*:\s*(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/);
  let creationTime = ct ? Date.parse(ct[1]) : null;
  if (creationTime != null && (isNaN(creationTime) || new Date(creationTime).getFullYear() < 2005)) creationTime = null;
  return {
    duration,
    width,
    height,
    hasVideo: !!videoLine,
    hasAudio: log.some((l) => /Stream #\d+:\d+.*Audio:/.test(l)),
    creationTime,
  };
}

async function probeMounted(ff: FFmpeg, path: string): Promise<ProbeResult> {
  // "ffmpeg -i fil" uden output afslutter med fejlkode, men skriver alle stream-oplysninger i loggen.
  const { log } = await run(ff, ['-hide_banner', '-i', path]);
  return parseProbe(log);
}

/**
 * Fallback for filer browseren ikke selv kan afspille (fx HEVC/H.265 .mov i Firefox):
 * lad FFmpeg læse metadata og lave en thumbnail.
 */
export function probeWithFFmpeg(file: File): Promise<ProbeResult & { thumb: string | null }> {
  return enqueue(async () => {
    const ff = await getFFmpeg();
    return withMount(ff, { files: [file] }, async (dir) => {
      const path = `${dir}/${file.name}`;
      const info = await probeMounted(ff, path);
      if (!info.hasVideo) throw new Error('Filen indeholder ikke et læsbart videospor');
      let thumb: string | null = null;
      try {
        const t = info.duration ? Math.min(0.5, info.duration * 0.1) : 0;
        const { code } = await run(ff, [
          '-hide_banner', '-ss', t.toFixed(3), '-i', path,
          '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', '-y', '/thumb.jpg',
        ]);
        if (code === 0) {
          const data = await ff.readFile('/thumb.jpg');
          thumb = URL.createObjectURL(new Blob([data as BlobPart], { type: 'image/jpeg' }));
          await ff.deleteFile('/thumb.jpg').catch(() => undefined);
        }
      } catch {
        thumb = null;
      }
      return { ...info, thumb };
    });
  });
}

/** 1 sekunds stille stereo-WAV (48 kHz). Loopes for klip uden lydspor. */
function silentWav(): Uint8Array {
  const rate = 48000;
  const channels = 2;
  const samples = rate;
  const dataSize = samples * channels * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + dataSize, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, dataSize, true);
  return new Uint8Array(buf);
}

/**
 * Vælger opløsning efter klippenes egen: at forstørre fx Snapchats 480×854 til 720p giver
 * ikke bedre billede, men gør eksporten over dobbelt så langsom. Højst 720p automatisk.
 */
export function autoShortSide(clips: Clip[]): 480 | 720 {
  const sides = clips.filter((c) => c.width && c.height).map((c) => Math.min(c.width!, c.height!));
  if (!sides.length) return 720;
  return Math.max(...sides) <= 540 ? 480 : 720;
}

export function targetSize(clips: Clip[], s: ExportSettings): { w: number; h: number } {
  const sized = clips.filter((c) => c.width && c.height);
  let orientation = s.orientation;
  if (orientation === 'auto') {
    let portrait = 0;
    let landscape = 0;
    for (const c of sized) {
      if (c.height! > c.width!) portrait++;
      else if (c.width! > c.height!) landscape++;
    }
    orientation = landscape > portrait ? 'landscape' : 'portrait';
  }
  const short = s.shortSide === 'auto' ? autoShortSide(clips) : s.shortSide;
  if (orientation === 'square') return { w: short, h: short };

  // Forholdet lang/kort side. Automatisk: klippenes eget (det mest brugte, vægtet efter
  // varighed), så fx Snapchats høje 9:19-klip ikke får sorte kanter i en 9:16-ramme.
  let ratio = 16 / 9;
  if (s.orientation === 'auto') {
    const votes = new Map<number, number>();
    const sums = new Map<number, number>();
    for (const c of sized) {
      const r = Math.max(c.width!, c.height!) / Math.min(c.width!, c.height!);
      if (orientation === 'portrait' ? c.height! < c.width! : c.width! < c.height!) continue;
      const key = Math.round(r * 50) / 50;
      const v = trimmedDuration(c) || 1;
      votes.set(key, (votes.get(key) ?? 0) + v);
      sums.set(key, (sums.get(key) ?? 0) + r * v);
    }
    let best = 0;
    for (const [k, v] of votes) if (v > best) [best, ratio] = [v, sums.get(k)! / v];
    ratio = Math.min(2.4, Math.max(1, ratio));
  }
  const long = Math.round((short * ratio) / 2) * 2;
  return orientation === 'portrait' ? { w: short, h: long } : { w: long, h: short };
}

function parseTime(line: string): number | null {
  const m = line.match(/time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
}

function friendlyError(err: unknown, log: string[] = []): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (/memory|OOM|Cannot enlarge|out of bounds|Aborted/i.test(msg)) {
    return new Error(
      'Browseren løb tør for hukommelse under behandlingen. Prøv at eksportere én sektion ad gangen, ' +
        'vælg en lavere opløsning eller luk andre faner.',
    );
  }
  const tail = log.filter((l) => !/^\s*$/.test(l)).slice(-6).join('\n');
  return new Error(tail ? `${msg}\n\n${tail}` : msg);
}

export interface ExportJob {
  clips: Clip[];
  settings: ExportSettings;
  onProgress: (p: ExportProgress) => void;
  signal: AbortSignal;
}

export function exportVideo(job: ExportJob): Promise<Blob> {
  return enqueue(() => doExport(job));
}

async function doExport({ clips, settings, onProgress, signal }: ExportJob): Promise<Blob> {
  if (!clips.length) throw new Error('Der er ingen klip med i samlingen.');
  const onAbort = () => resetEngine();
  signal.addEventListener('abort', onAbort);
  const check = () => {
    if (signal.aborted) throw new CancelledError();
  };

  let lastLog: string[] = [];
  try {
    onProgress({ ratio: 0, step: 'loading', message: 'Indlæser videomotoren (ca. 31 MB første gang)…' });
    const ff = await getFFmpeg();
    check();

    const { w, h } = targetSize(clips, settings);
    const fps = settings.fps;
    const durations = clips.map((c) => trimmedDuration(c));
    const total = durations.reduce((a, b) => a + b, 0) || clips.length;
    const ENCODE_SHARE = 0.94;
    let doneSec = 0;

    await ff.writeFile('/silence.wav', silentWav());

    const vf = [
      ...(settings.fit === 'fill'
        ? [`scale=${w}:${h}:force_original_aspect_ratio=increase:flags=bicubic`, `crop=${w}:${h}`]
        : [
            `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=bicubic`,
            `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`,
          ]),
      'setsar=1',
      `fps=${fps}`,
      'format=yuv420p',
    ].join(',');
    const af = 'aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo';

    const segments: { name: string; data: Blob }[] = [];

    for (let i = 0; i < clips.length; i++) {
      check();
      const clip = clips[i];
      const label = `Klip ${i + 1} af ${clips.length}: ${clip.name}`;
      onProgress({ ratio: (doneSec / total) * ENCODE_SHARE, step: 'encoding', message: `${label} – læser…` });

      const segName = `seg_${String(i).padStart(4, '0')}.mp4`;
      await withMount(ff, { files: [clip.file] }, async (dir) => {
        const input = `${dir}/${clip.file.name}`;
        const info = await probeMounted(ff, input);
        check();
        if (!info.hasVideo) throw new Error(`"${clip.name}" har intet læsbart videospor.`);

        const fullDur = clip.duration ?? info.duration ?? 0;
        const start = Math.max(0, clip.trimStart);
        const end = Math.min(clip.trimEnd ?? fullDur, fullDur || Infinity);
        const dur = Math.max(0.05, end - start);
        const weight = durations[i] || dur;

        const args = ['-hide_banner', '-nostdin', '-y'];
        if (start > 0) args.push('-ss', start.toFixed(3));
        args.push('-t', dur.toFixed(3), '-i', input);
        if (!info.hasAudio) args.push('-stream_loop', '-1', '-i', '/silence.wav');
        args.push(
          '-map', '0:v:0',
          '-map', info.hasAudio ? '0:a:0' : '1:a:0',
          '-vf', vf,
          '-af', af,
          '-c:v', 'libx264',
          '-preset', settings.preset,
          '-crf', String(settings.crf),
          '-profile:v', 'high',
          '-pix_fmt', 'yuv420p',
          '-c:a', 'aac',
          '-b:a', '160k',
          '-ar', '48000',
          '-ac', '2',
          '-video_track_timescale', '90000',
          '-t', dur.toFixed(3),
          '-map_metadata', '-1',
          `/${segName}`,
        );

        const { code, log } = await run(ff, args, (line) => {
          const t = parseTime(line);
          if (t != null) {
            const within = Math.min(1, t / dur) * weight;
            onProgress({
              ratio: ((doneSec + within) / total) * ENCODE_SHARE,
              step: 'encoding',
              message: `${label} – koder ${Math.round(Math.min(1, t / dur) * 100)} %`,
            });
          }
        });
        lastLog = log;
        check();
        if (code !== 0) {
          await ff.deleteFile(`/${segName}`).catch(() => undefined);
          throw friendlyError(new Error(`FFmpeg kunne ikke behandle "${clip.name}" (kode ${code}).`), log);
        }
        doneSec += weight;
      });

      // Flyt segmentet ud af wasm-hukommelsen med det samme.
      const data = await ff.readFile(`/${segName}`);
      await ff.deleteFile(`/${segName}`);
      segments.push({ name: segName, data: new Blob([data as BlobPart], { type: 'video/mp4' }) });
    }

    check();
    onProgress({ ratio: ENCODE_SHARE, step: 'joining', message: 'Samler klippene til én fil…' });

    const totalOut = durations.reduce((a, b) => a + b, 0);
    const out = await withMount(ff, { blobs: segments }, async (dir) => {
      const list = segments.map((s) => `file '${dir}/${s.name}'`).join('\n');
      await ff.writeFile('/list.txt', new TextEncoder().encode(list));
      const { code, log } = await run(
        ff,
        ['-hide_banner', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', '/list.txt',
          '-c', 'copy', '-movflags', '+faststart', '/output.mp4'],
        (line) => {
          const t = parseTime(line);
          if (t != null && totalOut > 0) {
            onProgress({
              ratio: ENCODE_SHARE + (1 - ENCODE_SHARE) * Math.min(1, t / totalOut),
              step: 'joining',
              message: 'Samler klippene til én fil…',
            });
          }
        },
      );
      lastLog = log;
      await ff.deleteFile('/list.txt').catch(() => undefined);
      if (code !== 0) throw friendlyError(new Error(`Sammensætningen fejlede (kode ${code}).`), log);
      const data = await ff.readFile('/output.mp4');
      await ff.deleteFile('/output.mp4').catch(() => undefined);
      return new Blob([data as BlobPart], { type: 'video/mp4' });
    });
    await ff.deleteFile('/silence.wav').catch(() => undefined);

    onProgress({ ratio: 1, step: 'done', message: 'Færdig!' });
    return out;
  } catch (err) {
    // Efter en fejl kan wasm-heapen være i en ubrugelig tilstand – start forfra næste gang.
    resetEngine();
    if (signal.aborted || err instanceof CancelledError) throw new CancelledError();
    if (err instanceof Error && err.message.startsWith('FFmpeg kunne ikke') ) throw err;
    if (err instanceof Error && err.message.startsWith('Sammensætningen')) throw err;
    throw friendlyError(err, lastLog);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
