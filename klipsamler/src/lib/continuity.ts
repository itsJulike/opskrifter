/**
 * Finder klip, der er dele af samme optagelse (Snapchat deler lange optagelser op i
 * flere snaps), ved at sammenligne SLUTNINGEN af ét klip med STARTEN af et andet.
 *
 * For hvert klip gemmes fire små gråtonebilleder (32×18): ved start, 0,4 sek inde,
 * 0,55 sek før slut og helt ved slut. Hoppet fra A's sidste billede til B's første
 * sammenlignes med, hvor meget billedet i forvejen ændrer sig inde i klippene omkring
 * skiftet. Er hoppet ikke større end den normale bevægelse, er det samme optagelse.
 * En fast grænse duer ikke: et kamera i bevægelse giver store forskelle selv inde i ét klip.
 *
 * Kalibreret på rigtige Snapchat-chatmedier i browseren: sammenhængende par lå på 0,12–0,85
 * (det højeste var et kamera i bevægelse), alle andre på 1,03 eller derover. Grænsen er 0,95.
 */
import type { Clip } from '../types';

export const SIG_W = 32;
export const SIG_H = 18;

export interface Signature {
  s0: Uint8Array; // første billede
  s1: Uint8Array; // ca. 0,4 sek inde
  e1: Uint8Array; // ca. 0,55 sek før slut
  e0: Uint8Array; // sidste billede
}

/** Tidspunkterne der skal tages billeder ved, for et klip af en given længde. */
export function signatureTimes(duration: number) {
  const d = Math.max(0, duration);
  return {
    s1: Math.min(0.4, d / 3),
    s0: 0,
    e1: Math.max(0, d - 0.55),
    e0: Math.max(0, d - 0.15),
  };
}

/**
 * Tegner det aktuelle videobillede ned i 32×18 gråtoner. Billedet tegnes først i 128×72 og
 * midles derefter over 4×4-felter, så resultatet svarer til en rigtig gennemsnitsskalering.
 * En direkte nedskalering i ét hop tager enkelte pixels og giver for meget støj.
 */
export function grabSignatureFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): Uint8Array {
  const F = 4;
  const bw = SIG_W * F;
  const bh = SIG_H * F;
  canvas.width = bw;
  canvas.height = bh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(video, 0, 0, bw, bh);
  const { data } = ctx.getImageData(0, 0, bw, bh);
  const out = new Uint8Array(SIG_W * SIG_H);
  for (let y = 0; y < SIG_H; y++) {
    for (let x = 0; x < SIG_W; x++) {
      let sum = 0;
      for (let dy = 0; dy < F; dy++) {
        for (let dx = 0; dx < F; dx++) {
          const i = ((y * F + dy) * bw + (x * F + dx)) * 4;
          sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        }
      }
      out[y * SIG_W + x] = Math.round(sum / (F * F));
    }
  }
  return out;
}

function diff(a: Uint8Array, b: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

/** Hvor godt B fortsætter A. Lavt = glidende overgang. null = kan ikke vurderes. */
export function continuityScore(a: Clip, b: Clip): number | null {
  if (!a.sig || !b.sig) return null;
  const cross = diff(a.sig.e0, b.sig.s0);
  const intra = (diff(a.sig.e1, a.sig.e0) + diff(b.sig.s0, b.sig.s1)) / 2;
  return cross / Math.max(intra, 4);
}

export const MAX_RATIO = 0.95;

/**
 * Snapchat deler optagelser i stykker på højst ca. 10 sek (målt op til 10,1 sek). Et klip, der er
 * klart længere, er et "minde": gemt i fuld længde og aldrig en del af en opdelt optagelse.
 */
export const MEMORY_MIN_SEC = 10.5;
export const isMemory = (c: Clip) => (c.duration ?? 0) > MEMORY_MIN_SEC;
/** Dele af samme optagelse har næsten samme tidsstempel (typisk 0–1 sek imellem). */
export const WINDOW_MS = 10_000;
/**
 * Tidsreglen: klip med højst 15 sek mellem tidsstemplerne regnes som samme optagelse, også
 * når billederne ikke afgør det (fx et kamera i hurtig bevægelse, eller et klip uden forhåndsvisning).
 * Kan altid skilles ad med "Fortsætter det forrige klip".
 */
export const TIME_LINK_MS = 15_000;

/**
 * Finder hvilke klip der fortsætter hvilke. Returnerer id → id for næste del.
 * Inden for en klynge af klip med næsten samme tidspunkt matches de bedste overgange
 * først, så hver del højst får én forgænger og én efterfølger, uden ringe.
 */
export function findLinks(
  clips: Clip[],
  timeOf: (c: Clip) => number,
  /** Fra Snapchats historik: hvilken afsendelse klippet hører til (null = ukendt). */
  sendingOf?: (id: string) => string | null,
): Map<string, string> {
  const next = new Map<string, string>();
  const prev = new Map<string, string>();
  const sorted = [...clips].filter((c) => c.sig && !isMemory(c)).sort((a, b) => timeOf(a) - timeOf(b));

  const clusters: Clip[][] = [];
  for (const c of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && timeOf(c) - timeOf(last[last.length - 1]) <= WINDOW_MS) last.push(c);
    else clusters.push([c]);
  }

  for (const cluster of clusters) {
    if (cluster.length < 2) continue;
    const candidates: { a: Clip; b: Clip; score: number }[] = [];
    for (const a of cluster) {
      for (const b of cluster) {
        if (a === b || Math.abs(timeOf(b) - timeOf(a)) > WINDOW_MS) continue;
        const score = continuityScore(a, b);
        if (score != null && score <= MAX_RATIO) candidates.push({ a, b, score });
      }
    }
    candidates.sort((x, y) => x.score - y.score);
    for (const { a, b } of candidates) {
      if (next.has(a.id) || prev.has(b.id)) continue;
      // Undgå ringe: følg kæden fra b – når vi a, ville det lukke en ring.
      let cur: string | undefined = b.id;
      let cycle = false;
      while (cur) {
        if (cur === a.id) {
          cycle = true;
          break;
        }
        cur = next.get(cur);
      }
      if (cycle) continue;
      next.set(a.id, b.id);
      prev.set(b.id, a.id);
    }
  }

  // Tidsreglen: klip tæt på hinanden i tid kobles, i tidsorden, når billederne ikke allerede har gjort det.
  // Hele kæder sættes efter hinanden (slutningen af den ene til starten af den næste), så delene bevarer rækkefølgen.
  const headOf = (id: string) => {
    let cur = id;
    for (let p = prev.get(cur); p; p = prev.get(cur)) cur = p;
    return cur;
  };
  const tailOf = (id: string) => {
    let cur = id;
    for (let n = next.get(cur); n; n = next.get(cur)) cur = n;
    return cur;
  };
  const join = (a: string, b: string) => {
    const headB = headOf(b);
    if (headOf(a) === headB) return;
    const tail = tailOf(a);
    next.set(tail, headB);
    prev.set(headB, tail);
  };
  const timed = clips.filter((c) => !isMemory(c) && c.status !== 'error').sort((a, b) => timeOf(a) - timeOf(b));
  for (let i = 1; i < timed.length; i++) {
    const a = timed[i - 1];
    const b = timed[i];
    // Historikken vinder over tidsreglen: sendt hver for sig er to optagelser, også med få sekunder imellem.
    const sa = sendingOf?.(a.id);
    const sb = sendingOf?.(b.id);
    if (timeOf(b) - timeOf(a) > TIME_LINK_MS || (sa && sb && sa !== sb)) continue;
    join(a.id, b.id);
  }
  // Klip fra samme afsendelse er dele af samme optagelse, også når der er længere imellem.
  if (sendingOf) {
    const last = new Map<string, string>();
    for (const c of timed) {
      const s = sendingOf(c.id);
      if (!s) continue;
      const before = last.get(s);
      if (before) join(before, c.id);
      last.set(s, c.id);
    }
  }
  return next;
}

/** Ordner klippene, så hver optagelses dele står samlet og i rigtig rækkefølge, efter tid. */
export function arrangeByRecording(clips: Clip[], links: Map<string, string>, timeOf: (c: Clip) => number): Clip[] {
  const byId = new Map(clips.map((c) => [c.id, c]));
  const hasPrev = new Set([...links].filter(([a, b]) => byId.has(a) && byId.has(b)).map(([, b]) => b));
  const chains: Clip[][] = [];
  for (const c of clips) {
    if (hasPrev.has(c.id)) continue;
    const chain = [c];
    let n = links.get(c.id);
    while (n && byId.has(n)) {
      chain.push(byId.get(n)!);
      n = links.get(n);
    }
    chains.push(chain);
  }
  const chainTime = (ch: Clip[]) => Math.min(...ch.map(timeOf));
  chains.sort((x, y) => chainTime(x) - chainTime(y) || (x[0].name < y[0].name ? -1 : 1));
  const out = chains.flat();
  // Sikkerhedsnet: ingen klip må forsvinde.
  const seen = new Set(out.map((c) => c.id));
  return [...out, ...clips.filter((c) => !seen.has(c.id))];
}

/** Grænser for "helt sikkert ikke en del af en anden optagelse". */
export const SURE_RATIO = 1.5;
export const SURE_WINDOW_MS = 60_000;

/**
 * Er klippet med sikkerhed alene? Kun hvis det er analyseret, og hvert andet klip inden for
 * et minut også er analyseret og har en klart dårlig overgang i begge retninger (langt over
 * grænsen på 0,95). Ved det mindste tvivlstilfælde er svaret nej.
 */
export function isSurelyAlone(clip: Clip, clips: Clip[], timeOf: (c: Clip) => number): boolean {
  return surelyAloneIn(clip, clips, timeOf);
}

/** Som isSurelyAlone for mange klip på én gang: kun naboer inden for et minut sammenlignes. */
export function surelyAloneIds(candidates: Clip[], clips: Clip[], timeOf: (c: Clip) => number): Set<string> {
  const sorted = [...clips].sort((a, b) => timeOf(a) - timeOf(b));
  const times = sorted.map(timeOf);
  const out = new Set<string>();
  for (const c of candidates) {
    if (!c.sig) continue;
    const t = timeOf(c);
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < t - SURE_WINDOW_MS) lo = mid + 1;
      else hi = mid;
    }
    let end = lo;
    while (end < times.length && times[end] <= t + SURE_WINDOW_MS) end++;
    if (surelyAloneIn(c, sorted.slice(lo, end), timeOf)) out.add(c.id);
  }
  return out;
}

function surelyAloneIn(clip: Clip, clips: Clip[], timeOf: (c: Clip) => number): boolean {
  if (!clip.sig) return false;
  const t = timeOf(clip);
  for (const o of clips) {
    if (o === clip || isMemory(o) || Math.abs(timeOf(o) - t) > SURE_WINDOW_MS) continue;
    if (o.status === 'loading' || !o.sig) return false;
    const a = continuityScore(clip, o);
    const b = continuityScore(o, clip);
    if (a == null || b == null || a < SURE_RATIO || b < SURE_RATIO) return false;
  }
  return true;
}
