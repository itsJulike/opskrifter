/**
 * Videomotoren i pc-appen: den rigtige FFmpeg (alle kerner, evt. grafikkortet) i stedet for
 * FFmpeg.wasm. Filerne læses og skrives direkte på disken, så store samlinger ikke skal ligge i
 * hukommelsen.
 *
 * For hver gruppe (en optagelse, et enkeltklip eller hele samlingen) vælges den hurtigste vej:
 *  1. Ét utrimmet klip: filen kopieres uændret.
 *  2. Flere utrimmede klip med samme format: delene pakkes om og sættes sammen uden genkodning.
 *  3. Ellers: hvert klip kodes til samme format og sættes sammen (som i webappen).
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

class CancelledError extends Error {
  constructor() {
    super('Eksporten blev annulleret');
    this.name = 'CancelledError';
  }
}

function ffmpegPath() {
  if (process.env.KLIPSAMLER_FFMPEG) return process.env.KLIPSAMLER_FFMPEG;
  // I den pakkede app ligger binæren udenfor app.asar.
  return require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
}

/** Kører FFmpeg. Afviser ikke ved fejlkode – kalderen afgør, hvad en fejl betyder. */
function run(args, { signal, onLine, stdout } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const child = spawn(ffmpegPath(), args, { windowsHide: true });
    const log = [];
    const chunks = [];
    let buf = '';
    const onAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort);
    child.stderr.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split(/\r\n|\r|\n/);
      buf = lines.pop();
      for (const l of lines) {
        log.push(l);
        if (log.length > 400) log.shift();
        onLine?.(l);
      }
    });
    if (stdout) child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (buf) log.push(buf);
      if (signal?.aborted) return reject(new CancelledError());
      resolve({ code, log, out: stdout ? Buffer.concat(chunks) : null });
    });
  });
}

function parseTime(line) {
  const m = line.match(/time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
}

/** Læser stream-oplysninger fra "ffmpeg -i" (samme fortolkning som webappen). */
function parseProbe(log) {
  const text = log.join('\n');
  const dur = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : null;
  const videoLine = log.find((l) => /Stream #\d+:\d+.*Video:/.test(l)) ?? '';
  const audioLine = log.find((l) => /Stream #\d+:\d+.*Audio:/.test(l)) ?? '';
  const res = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})/);
  let width = res ? +res[1] : null;
  let height = res ? +res[2] : null;
  const rotm = text.match(/rotation of (-?\d+(?:\.\d+)?) degrees/) ?? text.match(/rotate\s*:\s*(-?\d+)/);
  const rotation = rotm ? Math.round(+rotm[1]) : 0;
  if (Math.abs(rotation) % 180 === 90 && width && height) [width, height] = [height, width];
  const ct = text.match(/creation_time\s*:\s*(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/);
  let creationTime = ct ? Date.parse(ct[1]) : null;
  if (creationTime != null && (isNaN(creationTime) || new Date(creationTime).getFullYear() < 2005)) creationTime = null;
  return {
    duration,
    width,
    height,
    hasVideo: !!videoLine,
    hasAudio: !!audioLine,
    creationTime,
    // Det, der skal være ens, for at klip kan sættes sammen uden genkodning.
    signature: JSON.stringify([streamKey(videoLine, 'Video'), streamKey(audioLine, 'Audio'), rotation]),
  };
}

/** Codec, profil, pixelformat, opløsning / samplerate og kanaler – uden bitrate og billedrate. */
function streamKey(line, type) {
  if (!line) return null;
  const body = line.slice(line.indexOf(`${type}:`) + type.length + 1);
  return body
    .split(',')
    .map((s) => s.trim())
    .filter((s) => !/kb\/s|fps|tbr|tbn|tbc|\(default\)|SAR|DAR/.test(s))
    .map((s) => s.replace(/\s*\(\w+ \/ 0x[0-9A-F]+\)/i, '').replace(/\s*\[SAR.*$/, ''))
    .join(', ');
}

async function probe(file, signal) {
  const { log } = await run(['-hide_banner', '-i', file], { signal });
  return parseProbe(log);
}

/**
 * Hvor mange sekunder videosporet starter efter lydsporet. Telefoner (og Snapchat) gemmer ofte
 * klip, hvor lyden begynder før det første billede; afspillere som iPhone viser så sort billede,
 * indtil videoen går i gang. Måles på de første afkodede billeder/lydstykker med de rigtige
 * tidsstempler (-copyts).
 */
function parseLead(log) {
  let v = null;
  let a = null;
  for (const l of log) {
    const m = l.match(/pts_time:\s*(-?[\d.]+)/);
    if (!m) continue;
    if (/ashowinfo/.test(l)) a ??= +m[1];
    else if (/showinfo/.test(l)) v ??= +m[1];
  }
  if (v == null || a == null) return 0;
  const lead = v - Math.min(v, a);
  return lead > 0.03 ? Math.round(lead * 1000) / 1000 : 0;
}

async function videoLead(file, signal) {
  const { log } = await run(
    ['-hide_banner', '-nostdin', '-copyts', '-i', file,
      '-map', '0:v:0', '-frames:v', '1', '-vf', 'showinfo', '-f', 'null', '-',
      '-map', '0:a:0', '-frames:a', '1', '-af', 'ashowinfo', '-f', 'null', '-'],
    { signal },
  );
  return parseLead(log);
}

/**
 * Pakker et klip om uden genkodning, så video og lyd begynder samtidig: lyden før det første
 * billede skæres fra, og begge spor rykkes til 0.
 */
function alignArgs(file, lead, hasAudio) {
  if (!lead || !hasAudio) return ['-i', file, '-map', '0:v:0', ...(hasAudio ? ['-map', '0:a:0'] : [])];
  return ['-itsoffset', String(-lead), '-i', file, '-ss', String(lead), '-i', file, '-map', '0:v:0', '-map', '1:a:0'];
}

/** Et lille billede til listen (som data-URL). */
async function thumbnail(file, at) {
  const { code, out } = await run(
    ['-hide_banner', '-ss', String(Math.max(0, at)), '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'],
    { stdout: true },
  );
  return code === 0 && out?.length ? `data:image/jpeg;base64,${out.toString('base64')}` : null;
}

// ---------- Grafikkort ----------

const HW = [
  { name: 'h264_nvenc', label: 'NVIDIA', args: (q) => ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', String(q), '-b:v', '0'] },
  { name: 'h264_qsv', label: 'Intel', args: (q) => ['-c:v', 'h264_qsv', '-global_quality', String(q), '-look_ahead', '0'] },
  { name: 'h264_amf', label: 'AMD', args: (q) => ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', String(q), '-qp_p', String(q)] },
];
let hwCache = null;

/** Finder en hardware-encoder, der faktisk virker på denne pc (prøvekoder et halvt sekund). */
async function detectHardware() {
  if (hwCache) return hwCache;
  hwCache = (async () => {
    const { log } = await run(['-hide_banner', '-encoders']);
    const listed = log.join('\n');
    for (const hw of HW) {
      if (!listed.includes(hw.name)) continue;
      const { code } = await run([
        '-hide_banner', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=0.5',
        ...hw.args(23), '-pix_fmt', 'yuv420p', '-f', 'null', '-',
      ]);
      if (code === 0) return { name: hw.name, label: hw.label };
    }
    return null;
  })();
  return hwCache;
}

// ---------- Eksport ----------

const tmpDir = () => fsp.mkdtemp(path.join(os.tmpdir(), 'klipsamler-'));

/** Sætter utrimmede klip sammen uden genkodning. Returnerer false, hvis det ikke kan lade sig gøre. */
async function joinCopy(files, out, { signal, onRatio }) {
  const infos = [];
  for (const f of files) infos.push(await probe(f.path, signal));
  if (infos.some((i) => !i.hasVideo) || new Set(infos.map((i) => i.signature)).size !== 1) return false;
  const leads = [];
  for (let i = 0; i < files.length; i++) leads.push(infos[i].hasAudio ? await videoLead(files[i].path, signal) : 0);
  const dir = await tmpDir();
  try {
    // Pak hver del om, så video- og lydspor står i samme rækkefølge og med samme tidsskala.
    const parts = [];
    for (let i = 0; i < files.length; i++) {
      const p = path.join(dir, `del_${String(i).padStart(4, '0')}.mp4`);
      const args = ['-hide_banner', '-nostdin', '-y', ...alignArgs(files[i].path, leads[i], infos[i].hasAudio)];
      args.push('-c', 'copy', '-video_track_timescale', '90000', '-map_metadata', '-1', p);
      const { code } = await run(args, { signal });
      if (code !== 0) return false;
      parts.push(p);
      onRatio?.(((i + 1) / files.length) * 0.5);
    }
    const list = path.join(dir, 'list.txt');
    await fsp.writeFile(list, parts.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    const { code } = await run(['-hide_banner', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out], { signal });
    if (code !== 0) return false;
    await alignResult(out, signal);
    // Kontrol: den færdige fil skal være lige så lang som delene tilsammen.
    const expected = infos.reduce((a, i, k) => a + (i.duration ?? 0) - leads[k], 0);
    const got = (await probe(out, signal)).duration ?? 0;
    if (Math.abs(got - expected) > 0.3 + 0.1 * files.length) {
      await fsp.rm(out, { force: true });
      return false;
    }
    onRatio?.(1);
    return true;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/** Ét klip, hvor videoen starter for sent: pakkes om uden genkodning med sporene rettet ind. */
async function copyAligned(file, out, lead, signal) {
  const { code } = await run(
    ['-hide_banner', '-nostdin', '-y', ...alignArgs(file, lead, true), '-c', 'copy', '-movflags', '+faststart', out],
    { signal },
  );
  if (code !== 0) await fsp.rm(out, { force: true });
  return code === 0;
}

/** Efter sammensætning: rykker sporene på plads, hvis videoen alligevel endte med at starte efter lyden. */
async function alignResult(out, signal) {
  const lead = await videoLead(out, signal);
  if (!lead) return;
  const tmp = out.replace(/(\.\w+)$/, '.ret$1');
  if (await copyAligned(out, tmp, lead, signal)) await fsp.rename(tmp, out);
}

function filters(w, h, s) {
  const vf = [
    ...(s.fit === 'fill'
      ? [`scale=${w}:${h}:force_original_aspect_ratio=increase:flags=bicubic`, `crop=${w}:${h}`]
      : [`scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=bicubic`, `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`]),
    'setsar=1',
    `fps=${s.fps}`,
    'format=yuv420p',
  ].join(',');
  const af = 'aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo';
  return { vf, af };
}

/** Koder hvert klip til samme format og sætter dem sammen. */
async function encodeJoin(files, out, { w, h, settings, hw, signal, onRatio, onMessage }) {
  const dir = await tmpDir();
  try {
    const { vf, af } = filters(w, h, settings);
    const weights = files.map((f) => Math.max(0.05, (f.trimEnd ?? f.duration ?? 0) - f.trimStart));
    const total = weights.reduce((a, b) => a + b, 0);
    let done = 0;
    const parts = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const info = await probe(f.path, signal);
      if (!info.hasVideo) throw new Error(`"${path.basename(f.path)}" har intet læsbart videospor.`);
      const full = f.duration ?? info.duration ?? 0;
      // Starter videoen efter lyden, begynder klippet ved det første billede (ellers sort start).
      const lead = info.hasAudio ? await videoLead(f.path, signal) : 0;
      const start = Math.max(0, f.trimStart, lead);
      const end = Math.min(f.trimEnd ?? full, full || Infinity);
      const dur = Math.max(0.05, end - start);
      const seg = path.join(dir, `seg_${String(i).padStart(4, '0')}.mp4`);
      const base = ['-hide_banner', '-nostdin', '-y'];
      if (start > 0) base.push('-ss', start.toFixed(3));
      base.push('-t', dur.toFixed(3), '-i', f.path);
      if (!info.hasAudio) base.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
      const tail = [
        '-map', '0:v:0', '-map', info.hasAudio ? '0:a:0' : '1:a:0',
        '-vf', vf, '-af', af,
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
        '-video_track_timescale', '90000', '-t', dur.toFixed(3), '-map_metadata', '-1', seg,
      ];
      const x264 = ['-c:v', 'libx264', '-preset', settings.preset, '-crf', String(settings.crf), '-profile:v', 'high'];
      const onLine = (l) => {
        const t = parseTime(l);
        if (t != null) {
          onRatio?.((done + Math.min(1, t / dur) * weights[i]) / total);
          onMessage?.(`klip ${i + 1} af ${files.length}`);
        }
      };
      const hwArgs = hw ? HW.find((x) => x.name === hw)?.args(settings.crf) : null;
      let res = await run([...base, ...(hwArgs ?? x264), ...tail], { signal, onLine });
      // Fejler grafikkortet, kodes klippet med processoren i stedet.
      if (res.code !== 0 && hwArgs) res = await run([...base, ...x264, ...tail], { signal, onLine });
      if (res.code !== 0) {
        const msg = res.log.filter((l) => l.trim()).slice(-6).join('\n');
        throw new Error(`FFmpeg kunne ikke behandle "${path.basename(f.path)}" (kode ${res.code}).\n\n${msg}`);
      }
      parts.push(seg);
      done += weights[i];
    }
    const list = path.join(dir, 'list.txt');
    await fsp.writeFile(list, parts.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    const { code, log } = await run(['-hide_banner', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out], { signal });
    if (code !== 0) throw new Error(`Sammensætningen fejlede (kode ${code}).\n\n${log.slice(-6).join('\n')}`);
    await alignResult(out, signal);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

function uniqueName(dir, base, ext, used) {
  let name = base + ext;
  for (let n = 2; used.has(name.toLowerCase()) || fs.existsSync(path.join(dir, name)); n++) name = `${base}-${n}${ext}`;
  used.add(name.toLowerCase());
  return name;
}

/**
 * Eksporterer grupper til en mappe.
 * job = { outDir, settings, copyAllowed, hw, groups: [{ name, w, h, files: [{ path, trimStart, trimEnd, duration }] }] }
 * Kalder onProgress({ ratio, message, done, total, method }).
 */
async function exportGroups(job, { signal, onProgress }) {
  await fsp.mkdir(job.outDir, { recursive: true });
  const used = new Set();
  const results = [];
  const n = job.groups.length;
  const counts = { copied: 0, joined: 0, encoded: 0 };
  for (let i = 0; i < n; i++) {
    if (signal?.aborted) throw new CancelledError();
    const g = job.groups[i];
    const report = (r, message) => onProgress?.({ ratio: (i + Math.min(1, r)) / n, message: `Video ${i + 1} af ${n}: ${message}`, done: i, total: n });
    const untrimmed = g.files.every((f) => f.trimStart <= 0.0005 && f.trimEnd == null);
    let out;
    if (g.files.length === 1 && untrimmed) {
      const ext = path.extname(g.files[0].path).toLowerCase() || '.mp4';
      out = path.join(job.outDir, uniqueName(job.outDir, g.name, ext, used));
      report(0, 'kopierer');
      const info = await probe(g.files[0].path, signal);
      const lead = info.hasVideo && info.hasAudio ? await videoLead(g.files[0].path, signal) : 0;
      if (lead && (await copyAligned(g.files[0].path, out, lead, signal))) counts.joined++;
      else {
        await fsp.copyFile(g.files[0].path, out);
        counts.copied++;
      }
    } else {
      out = path.join(job.outDir, uniqueName(job.outDir, g.name, '.mp4', used));
      let ok = false;
      if (untrimmed && job.copyAllowed) {
        report(0, 'sætter sammen uden genkodning');
        ok = await joinCopy(g.files, out, { signal, onRatio: (r) => report(r, 'sætter sammen uden genkodning') });
        if (ok) counts.joined++;
      }
      if (!ok) {
        await encodeJoin(g.files, out, {
          w: g.w,
          h: g.h,
          settings: job.settings,
          hw: job.hw,
          signal,
          onRatio: (r) => report(r, 'koder'),
          onMessage: (m) => report(0, `koder ${m}`),
        });
        counts.encoded++;
      }
    }
    const st = await fsp.stat(out);
    results.push({ name: path.basename(out), size: st.size });
    report(1, 'færdig');
  }
  onProgress?.({ ratio: 1, message: 'Færdig', done: n, total: n });
  return { files: results, counts };
}

module.exports = { probe, videoLead, parseLead, thumbnail, detectHardware, exportGroups, joinCopy, parseProbe, streamKey, CancelledError };
