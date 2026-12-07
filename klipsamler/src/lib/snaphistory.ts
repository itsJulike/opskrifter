/**
 * Kobler klip til samtaler ud fra Snapchats HTML-udtræk ("Snaphistorik" og "Chathistorik").
 *
 * Siderne (html/snap_history/subpage_….html og html/chat_history/subpage_….html) har én linje pr.
 * snap/besked: afsender, type (VIDEO, IMAGE, MEDIA, TEXT …) og tidspunkt i UTC – men ingen medie-ID'er.
 * Klippene kobles derfor på tid: et klip hører til den afsendelse, der ligger tættest på klippets
 * tidsstempel. Snapchat sender en lang optagelse som flere snaps i samme sekund eller lige efter
 * hinanden; en sådan "afsendelse" (burst) er altså én optagelse.
 */

export interface MediaEvent {
  conv: string;
  sender: string;
  /** ms siden 1970 (UTC). */
  ms: number;
}

export interface HistoryPage {
  /** Samtalens navn; null hvis gruppen ikke har et navn. */
  title: string | null;
  events: MediaEvent[];
}

/** Én afsendelse: snaps fra samme person i samme samtale med højst BURST_GAP_MS imellem. */
export interface Burst {
  id: string;
  conv: string;
  sender: string;
  start: number;
  end: number;
  count: number;
}

export interface HistoryMatch {
  /** Samtalerne klippet blev sendt i (flere, hvis det blev sendt til flere på én gang). */
  convs: string[];
  sender: string;
  /** Afsendelsen klippet hører til; null hvis det kun er gættet ud fra dagen. */
  burst: Burst | null;
  how: 'time' | 'day';
}

export const BURST_GAP_MS = 3_000;
/** Et klip kan være optaget lidt efter sit tidsstempel siger … */
const BEFORE_MS = 2 * 60_000;
/** … og sendes op til 10 minutter efter, det blev optaget. */
const AFTER_MS = 10 * 60_000;
/** Samme klip sendt til flere samtaler: afsendelser højst så langt fra den bedste regnes med. */
const ALSO_MS = 5_000;

/** Kun videoer kan være klip; MEDIA i chathistorikken kan være begge dele. */
const VIDEO_TYPES = new Set(['VIDEO', 'MEDIA']);

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();

const ROW_RE =
  /<h4[^>]*>([^<]*)<\/h4>[\s\S]*?font-weight: bold;[^>]*>([A-Z_]+)<\/span>[\s\S]*?(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) UTC/g;

/** Læser én side fra udtrækket. Returnerer null, hvis det ikke er en snap- eller chathistorik-side. */
export function parseHistoryPage(html: string): HistoryPage | null {
  const h1 = html.match(/<h1>\s*(?:Snaphistorik|Chathistorik|Snap History|Chat History)\s+(?:med|with)\s*([^<]*)<\/h1>/i);
  if (!h1) return null;
  const title = decode(h1[1]) || null;
  const events: MediaEvent[] = [];
  for (const m of html.matchAll(ROW_RE)) {
    if (!VIDEO_TYPES.has(m[2])) continue;
    const [y, mo, d, h, mi, s] = m.slice(3, 9).map(Number);
    events.push({ conv: title ?? '', sender: decode(m[1]), ms: Date.UTC(y, mo - 1, d, h, mi, s) });
  }
  return { title, events };
}

/**
 * Samler siderne til afsendelser. Snap- og chathistorik for samme samtale lægges sammen.
 * Grupper uden navn får navn efter deltagerne (uden dig selv, hvis det kan ses).
 */
export function buildBursts(pages: HistoryPage[]): Burst[] {
  // Dig selv: den afsender, der optræder i flest samtaler.
  const convsOf = new Map<string, Set<HistoryPage>>();
  for (const p of pages) for (const e of p.events) (convsOf.get(e.sender) ?? convsOf.set(e.sender, new Set()).get(e.sender)!).add(p);
  let me: string | null = null;
  let best = 1;
  for (const [s, set] of convsOf) if (set.size > best) [me, best] = [s, set.size];

  const byKey = new Map<string, MediaEvent[]>();
  for (const p of pages) {
    let conv = p.title;
    if (!conv) {
      const people = [...new Set(p.events.map((e) => e.sender))].filter((s) => s !== me).sort();
      conv = people.length ? `Gruppe: ${people.slice(0, 3).join(', ')}${people.length > 3 ? ' …' : ''}` : 'Gruppe uden navn';
    }
    for (const e of p.events) {
      const key = `${conv}\u0000${e.sender}`;
      (byKey.get(key) ?? byKey.set(key, []).get(key)!).push({ ...e, conv });
    }
  }
  const bursts: Burst[] = [];
  for (const list of byKey.values()) {
    // Samme side kan være læst to gange (snap- og chathistorik nævner sjældent samme snap, men
    // samme fil kan trækkes ind igen): ens tidspunkter tæller med, de ændrer ikke afsendelserne.
    list.sort((a, b) => a.ms - b.ms);
    let cur: Burst | null = null;
    for (const e of list) {
      if (cur && e.ms - cur.end <= BURST_GAP_MS) {
        cur.end = e.ms;
        cur.count++;
      } else {
        cur = { id: `${e.conv}|${e.sender}|${e.ms}`, conv: e.conv, sender: e.sender, start: e.ms, end: e.ms, count: 1 };
        bursts.push(cur);
      }
    }
  }
  return bursts.sort((a, b) => a.start - b.start);
}

export interface TimedClip {
  id: string;
  /** Klippets tidsstempel (ms, UTC). */
  ms: number;
  /** Kun datoen er kendt (fx Snapchat-filnavnet uden klokkeslæt): "YYYY-MM-DD". */
  dayOnly?: string;
}

/** Afstand fra klippets tid til afsendelsen; afsendelser før klippet straffes (sendes sjældent før optagelse). */
function cost(ms: number, b: Burst): number | null {
  if (b.end < ms - BEFORE_MS || b.start > ms + AFTER_MS) return null;
  if (ms >= b.start && ms <= b.end) return 0;
  return b.start > ms ? b.start - ms : (ms - b.end) * 3;
}

/** Finder samtale og afsendelse for hvert klip. Klip uden match er ikke med i resultatet. */
export function matchClips(clips: TimedClip[], bursts: Burst[]): Map<string, HistoryMatch> {
  const out = new Map<string, HistoryMatch>();
  if (!bursts.length) return out;
  const starts = bursts.map((b) => b.start);
  const firstFrom = (ms: number) => {
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] < ms) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const byDay = new Map<string, Burst[]>();
  for (const b of bursts) {
    const day = new Date(b.start).toISOString().slice(0, 10);
    (byDay.get(day) ?? byDay.set(day, []).get(day)!).push(b);
  }

  for (const c of clips) {
    if (c.dayOnly) {
      // Kun datoen kendes: sikkert nok, hvis alle videoer den dag kom fra én samtale.
      const day = byDay.get(c.dayOnly);
      const convs = day && [...new Set(day.map((b) => b.conv))];
      if (convs?.length === 1) {
        const senders = [...new Set(day!.map((b) => b.sender))];
        out.set(c.id, { convs, sender: senders.length === 1 ? senders[0] : '', burst: null, how: 'day' });
      }
      continue;
    }
    // Afsendelser varer højst et par minutter, så det er nok at se lidt længere tilbage end vinduet.
    const cands: [Burst, number][] = [];
    for (let i = firstFrom(c.ms - BEFORE_MS - 10 * 60_000); i < bursts.length && bursts[i].start <= c.ms + AFTER_MS; i++) {
      const k = cost(c.ms, bursts[i]);
      if (k != null) cands.push([bursts[i], k]);
    }
    if (!cands.length) continue;
    cands.sort((a, b) => a[1] - b[1]);
    const [best] = cands[0];
    const convs = [best.conv];
    for (const [b] of cands.slice(1)) {
      if (Math.abs(b.start - best.start) <= ALSO_MS && b.sender === best.sender && !convs.includes(b.conv)) convs.push(b.conv);
    }
    out.set(c.id, { convs, sender: best.sender, burst: best, how: 'time' });
  }
  return out;
}

/**
 * Siger historikken noget om, hvorvidt to klip er fra samme optagelse?
 * true: samme afsendelse · false: hver sin afsendelse · null: vi ved det ikke.
 */
export function sameSending(matches: Map<string, HistoryMatch>, a: string, b: string): boolean | null {
  const x = matches.get(a)?.burst;
  const y = matches.get(b)?.burst;
  if (!x || !y) return null;
  return x.id === y.id;
}
