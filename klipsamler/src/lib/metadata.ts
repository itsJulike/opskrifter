import { grabSignatureFrame, signatureTimes, type Signature } from './continuity';
/**
 * Læsning af metadata direkte i browseren – uden FFmpeg, så importen er hurtig.
 *  - Optagelsestid fra MP4/MOV 'mvhd'-boksen (creation_time).
 *  - Dato i filnavnet (fx 2024-05-12_13-45-10.mp4 eller 20240512_134510.mp4).
 *  - Varighed, opløsning og thumbnail via et skjult <video>-element.
 */

const MP4_EPOCH_OFFSET = 2082844800; // sekunder mellem 1904-01-01 og 1970-01-01

async function readBytes(file: Blob, start: number, length: number): Promise<DataView> {
  const buf = await file.slice(start, start + length).arrayBuffer();
  return new DataView(buf);
}

function boxType(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

/** Finder en boks blandt søskende i [start, end). Returnerer indholdets start og slut. */
async function findBox(
  file: Blob,
  type: string,
  start: number,
  end: number,
): Promise<{ start: number; end: number } | null> {
  let offset = start;
  let guard = 0;
  while (offset + 8 <= end && guard++ < 10000) {
    const head = await readBytes(file, offset, 16);
    if (head.byteLength < 8) return null;
    let size = head.getUint32(0);
    const t = boxType(head, 4);
    let headerSize = 8;
    if (size === 1) {
      if (head.byteLength < 16) return null;
      size = Number(head.getBigUint64(8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize) return null;
    if (t === type) return { start: offset + headerSize, end: offset + size };
    offset += size;
  }
  return null;
}

/** Optagelsestidspunkt og varighed fra MP4/MOV-metadata ('mvhd'-boksen). */
export async function readMp4Info(file: File): Promise<{ created: number | null; duration: number | null }> {
  const none = { created: null, duration: null };
  try {
    const moov = await findBox(file, 'moov', 0, file.size);
    if (!moov) return none;
    const mvhd = await findBox(file, 'mvhd', moov.start, moov.end);
    if (!mvhd) return none;
    const v = await readBytes(file, mvhd.start, 32);
    const version = v.getUint8(0);
    const secs = version === 1 ? Number(v.getBigUint64(4)) : v.getUint32(4);
    const timescale = version === 1 ? v.getUint32(20) : v.getUint32(12);
    const units = version === 1 ? Number(v.getBigUint64(24)) : v.getUint32(16);
    const ms = secs ? (secs - MP4_EPOCH_OFFSET) * 1000 : NaN;
    return {
      created: secs && plausible(ms) ? ms : null,
      duration: timescale && units ? units / timescale : null,
    };
  } catch {
    return none;
  }
}

function plausible(ms: number): boolean {
  const year = new Date(ms).getFullYear();
  return year >= 2005 && ms <= Date.now() + 86400000;
}

/**
 * Forsøger at finde dato/tid i filnavnet.
 * Indeholder navnet kun en dato (som Snapchat-udtræk: "2024-05-12_b~….mp4"), bruges
 * klokkeslættet fra `sameDayTime` hvis det ligger på samme dag – ellers kl. 12.
 */
export function dateFromFilename(name: string, sameDayTime?: number): number | null {
  // 2024-05-12 13.45.10 / 2024-05-12_13-45-10 / 2024-05-12T13:45:10 / 20240512_134510
  const full = name.match(
    /(20\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])[ _T-]?([01]\d|2[0-3])[-_.:h]?([0-5]\d)[-_.:m]?([0-5]\d)/,
  );
  if (full) {
    const [, y, mo, d, h, mi, s] = full.map(Number);
    const ms = new Date(y, mo - 1, d, h, mi, s).getTime();
    if (plausible(ms)) return ms;
  }
  const dateOnly = name.match(/(20\d{2})[-_.](0[1-9]|1[0-2])[-_.](0[1-9]|[12]\d|3[01])/);
  if (dateOnly) {
    const [, y, mo, d] = dateOnly.map(Number);
    const ms = new Date(y, mo - 1, d, 12, 0, 0).getTime();
    if (sameDayTime != null && new Date(sameDayTime).toDateString() === new Date(ms).toDateString()) {
      return sameDayTime;
    }
    if (plausible(ms)) return ms;
  }
  // Unix-tid i millisekunder (13 cifre), fx "video_1715512345678.mp4"
  const unix = name.match(/(?:^|\D)(1[3-9]\d{11})(?:\D|$)/);
  if (unix) {
    const ms = Number(unix[1]);
    if (plausible(ms)) return ms;
  }
  return null;
}

export interface BrowserProbe {
  duration: number;
  width: number;
  height: number;
  thumb: string | null;
  sig?: Signature;
}

/** Hop til et tidspunkt og vent på billedet. false hvis browseren ikke svarer i tide. */
function seekTo(video: HTMLVideoElement, t: number, timeoutMs = 4000): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      resolve(ok);
    };
    const onSeeked = () => done(true);
    const timer = window.setTimeout(() => done(false), timeoutMs);
    video.addEventListener('seeked', onSeeked);
    video.currentTime = t;
  });
}

/**
 * Læser varighed og opløsning, laver en thumbnail og tager fire små billeder fra start og
 * slut (til at finde dele af samme optagelse) med et skjult <video>-element.
 * Afvises hvis browseren ikke kan afkode filen (fx HEVC i nogle browsere).
 */
const IOS = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export function probeInBrowser(url: string, timeoutMs = 30000): Promise<BrowserProbe> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    // Kun det nødvendige læses (hoppene henter selv billederne). iOS kan ignorere "metadata" og så
    // aldrig hoppe, så dér beholdes "auto".
    video.preload = IOS ? 'auto' : 'metadata';
    video.playsInline = true;
    let done = false;
    const timer = window.setTimeout(() => finish(new Error('Tidsgrænse overskredet ved læsning af video')), timeoutMs);

    function finish(err: Error | null, value?: BrowserProbe) {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      if (err) reject(err);
      else resolve(value!);
    }

    video.onerror = () => finish(new Error('Browseren kan ikke afspille dette format'));
    video.onloadedmetadata = async () => {
      if (!video.videoWidth || !video.videoHeight) {
        finish(new Error('Browseren kan ikke afkode billedsporet'));
        return;
      }
      const duration = isFinite(video.duration) ? video.duration : 0;
      const base = { duration, width: video.videoWidth, height: video.videoHeight };
      const times = signatureTimes(duration);

      // Hoppene tages fremad i tid (start, lidt inde, slut), så afkoderen ikke skal gå tilbage.
      // Svarer det første hop ikke (kan ske på iPhone med skjulte videoer), bruger vi metadata
      // uden billeder i stedet for at vente forgæves.
      const small = document.createElement('canvas');
      if (!(await seekTo(video, times.s0))) {
        finish(null, { ...base, thumb: null });
        return;
      }
      let s0: Uint8Array;
      try {
        s0 = grabSignatureFrame(video, small);
      } catch {
        finish(null, { ...base, thumb: null });
        return;
      }
      if (!(await seekTo(video, times.s1))) {
        finish(null, { ...base, thumb: null });
        return;
      }
      let thumb: string | null = null;
      let s1: Uint8Array;
      try {
        const scale = Math.min(1, 320 / video.videoWidth);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
        thumb = canvas.toDataURL('image/jpeg', 0.75);
        s1 = grabSignatureFrame(video, small);
      } catch {
        finish(null, { ...base, thumb });
        return;
      }

      const frames: Partial<Signature> = { s0, s1 };
      for (const key of ['e1', 'e0'] as const) {
        if (!(await seekTo(video, times[key]))) {
          finish(null, { ...base, thumb }); // uden signatur: klippet regnes som enkeltklip
          return;
        }
        frames[key] = grabSignatureFrame(video, small);
      }
      finish(null, { ...base, thumb, sig: frames as Signature });
    };
    video.src = url;
    video.load(); // nødvendigt på iOS, hvor preload ellers kan blive ignoreret
  });
}

export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', '3gp', 'mts', 'ts'];

export function looksLikeVideo(file: File): boolean {
  if (file.type.startsWith('video/')) return true;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return VIDEO_EXTENSIONS.includes(ext);
}
