import type { Clip, DatePreference, DateSource } from '../types';

export function formatDuration(sec: number | null | undefined, withMs = false): string {
  if (sec == null || !isFinite(sec)) return '–';
  const neg = sec < 0;
  sec = Math.abs(sec);
  // Uden hundrededele rundes af (5,99 s er "0:06", ligesom i den færdige video).
  if (!withMs) sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const ss = withMs ? s.toFixed(2).padStart(5, '0') : String(Math.floor(s)).padStart(2, '0');
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  return (neg ? '-' : '') + body;
}

/** Menneskelig tidsafstand: "45 sek", "12 min", "2 t 5 min", "3 dage". */
export function formatGap(ms: number): string {
  const sec = Math.abs(ms) / 1000;
  if (sec < 60) return `${Math.round(sec)} sek`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rm = min % 60;
  if (h < 48) return rm ? `${h} t ${rm} min` : `${h} t`;
  const d = Math.round(h / 24);
  return `${d} dage`;
}

export function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}

const dateFmt = new Intl.DateTimeFormat('da-DK', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const timeFmt = new Intl.DateTimeFormat('da-DK', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('da-DK', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export const fmtDate = (ms: number) => dateFmt.format(ms);
export const fmtTime = (ms: number) => timeFmt.format(ms);
export const fmtDay = (ms: number) => dayFmt.format(ms);

export const DATE_SOURCE_LABEL: Record<DateSource, string> = {
  metadata: 'videometadata',
  filename: 'filnavn',
  modified: 'fil ændret',
};

/** Finder det tidsstempel der skal bruges til sortering, ud fra brugerens valg. */
export function clipDate(clip: Clip, pref: DatePreference): { ms: number; source: DateSource } {
  const order: DateSource[] =
    pref === 'auto' ? ['metadata', 'filename', 'modified'] : [pref, 'metadata', 'filename', 'modified'];
  for (const src of order) {
    const v = clip.dates[src];
    if (v != null) return { ms: v, source: src };
  }
  return { ms: clip.file.lastModified, source: 'modified' };
}

export function trimmedDuration(clip: Clip): number {
  if (clip.duration == null) return 0;
  const end = clip.trimEnd ?? clip.duration;
  return Math.max(0, end - clip.trimStart);
}

export const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
