/**
 * Husker brugerens rettelser (navne, beskæring, fravalg, koblinger) i browseren, så de kommer
 * igen, når de samme klip importeres. Klip genkendes på filnavn + størrelse. Kun afvigelser fra
 * standarden gemmes. Intet forlader enheden.
 */
import type { Clip } from '../types';
import { fingerprint } from './history';

const KEY = 'klipsamler:edits:v2';
const MAX_CLIPS = 5000;

export interface ClipEdit {
  title?: string;
  trimStart?: number;
  trimEnd?: number;
  /** Valgt til eksport (flueben). Standard er ikke valgt. */
  checked?: true;
  /** Fjernet fra listen med krydset: springes over ved næste import. */
  removed?: true;
  /** Brugeren har bekræftet, at klippet står alene. */
  alone?: true;
}
export interface StoredEdits {
  clips: Record<string, ClipEdit>;
  /** "fpA>fpB" – manuelt sat sammen / skilt ad. */
  joins: string[];
  breaks: string[];
}

const empty = (): StoredEdits => ({ clips: {}, joins: [], breaks: [] });

export function loadEdits(): StoredEdits {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty();
    const d = JSON.parse(raw) as Partial<StoredEdits>;
    return { clips: d.clips ?? {}, joins: d.joins ?? [], breaks: d.breaks ?? [] };
  } catch {
    return empty();
  }
}

export const fpOf = (c: Pick<Clip, 'name' | 'size'>) => fingerprint(c.name, c.size);

export function editOf(c: Clip, alone: boolean): ClipEdit | null {
  const e: ClipEdit = {};
  if (c.title?.trim()) e.title = c.title.trim();
  if (c.trimStart > 0.0005) e.trimStart = c.trimStart;
  if (c.trimEnd != null) e.trimEnd = c.trimEnd;
  if (c.included && c.status !== 'error') e.checked = true;
  if (alone) e.alone = true;
  return Object.keys(e).length ? e : null;
}

/** Lægger rettelserne for de aktuelle klip oven i det gemte (andre klip bevares). */
export function saveEdits(clips: Clip[], alone: Set<string>, joins: Set<string>, breaks: Set<string>) {
  const stored = loadEdits();
  const byId = new Map(clips.map((c) => [c.id, c]));
  const current = new Set(clips.map(fpOf));
  for (const c of clips) {
    const e = editOf(c, alone.has(c.id));
    if (e) stored.clips[fpOf(c)] = e;
    else delete stored.clips[fpOf(c)];
  }
  const pair = (k: string) => {
    const [a, b] = k.split('|').map((id) => byId.get(id));
    return a && b ? `${fpOf(a)}>${fpOf(b)}` : null;
  };
  const involvesCurrent = (k: string) => k.split('>').some((fp) => current.has(fp));
  const keep = (list: string[], now: Set<string>) => [
    ...list.filter((k) => !involvesCurrent(k)),
    ...[...now].map(pair).filter((k): k is string => !!k),
  ];
  stored.joins = keep(stored.joins, joins);
  stored.breaks = keep(stored.breaks, breaks);
  const keys = Object.keys(stored.clips);
  if (keys.length > MAX_CLIPS) for (const k of keys.slice(0, keys.length - MAX_CLIPS)) delete stored.clips[k];
  try {
    localStorage.setItem(KEY, JSON.stringify(stored));
  } catch {
    /* fuld eller blokeret lagring: rettelserne huskes bare ikke */
  }
}

/** Sætter gemte rettelser på nye klip. */
export function applyEdit(c: Clip, e: ClipEdit | undefined): Clip {
  if (!e) return c;
  return {
    ...c,
    title: e.title ?? c.title,
    trimStart: e.trimStart ?? c.trimStart,
    trimEnd: e.trimEnd ?? c.trimEnd,
    included: !!e.checked,
  };
}

/** Oversætter gemte koblinger til id-par ("forrigeId|id") for de klip, der er indlæst. */
export function linkKeys(list: string[], clips: Clip[]): string[] {
  const idOf = new Map(clips.map((c) => [fpOf(c), c.id]));
  return list.flatMap((k) => {
    const [a, b] = k.split('>');
    const ia = idOf.get(a);
    const ib = idOf.get(b);
    return ia && ib ? [`${ia}|${ib}`] : [];
  });
}

/** Husk at disse klip er fjernet fra listen (de springes over ved næste import). */
export function rememberRemoved(clips: Clip[]) {
  const stored = loadEdits();
  for (const c of clips) stored.clips[fpOf(c)] = { removed: true };
  try {
    localStorage.setItem(KEY, JSON.stringify(stored));
  } catch {
    /* ikke kritisk */
  }
}

/** Glem at disse klip er fjernet (fortryd). */
export function forgetRemoved(clips: Clip[]) {
  const stored = loadEdits();
  for (const c of clips) if (stored.clips[fpOf(c)]?.removed) delete stored.clips[fpOf(c)];
  try {
    localStorage.setItem(KEY, JSON.stringify(stored));
  } catch {
    /* ikke kritisk */
  }
}

export function forgetEdits() {
  localStorage.removeItem(KEY);
}
