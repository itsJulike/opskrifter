import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { Clip, DatePreference, ExportProgress, ExportSettings } from './types';
import { clipDate, fmtTime, formatDuration, sameDay, trimmedDuration } from './lib/format';
import { dateFromFilename, looksLikeVideo, probeInBrowser, readMp4Info, VIDEO_EXTENSIONS } from './lib/metadata';
import { safeName, stampOf, withTitle } from './lib/names';
import { conversationFor, parseChatHistory, type ChatIndex } from './lib/chat';
import { buildBursts, matchClips, parseHistoryPage, type Burst, type HistoryMatch, type HistoryPage, type TimedClip } from './lib/snaphistory';
import { applyEdit, forgetEdits, forgetRemoved, fpOf, linkKeys, loadEdits, rememberRemoved, saveEdits } from './lib/edits';
import { createZip, extractVideosFromZip, isZip } from './lib/zip';
import { fingerprint, forgetAll, remember, seenBefore } from './lib/history';
import { CancelledError, exportVideo, probeWithFFmpeg, setGlobalLogListener, targetSize } from './lib/engine';
import { keepScreenOn } from './lib/wakelock';
import { native, nativeExport, pathOf, type UpdateState } from './lib/native';
import { arrangeByRecording, continuityScore, findLinks, isMemory, surelyAloneIds } from './lib/continuity';
import { Player, type PlayerApi } from './components/Player';
import { Inspector } from './components/Inspector';
import { AskCard, Sidebar, type Entry, type Filter, type Pick, type SidebarItem } from './components/Sidebar';
import { ExportStep, type ExportPhase, type ExportResult } from './components/ExportStep';
import { ImportStep } from './components/ImportStep';
import { Arrow, Check, ChevronLeft, ChevronRight, Lock, Logo, More, Plus, Scissors } from './components/Icons';

/** Tidsstempler vælges automatisk: videometadata, så filnavn, så filens ændringstid. */
const datePref: DatePreference = 'auto';

let idCounter = 0;
/** Klippets tid til at slå op i Snapchats historik; Snapchat-filnavne uden klokkeslæt giver kun dagen. */
function timedClip(c: Clip): TimedClip {
  const { ms, source } = clipDate(c, datePref);
  const d = new Date(ms);
  const day = c.name.match(/^(\d{4}-\d{2}-\d{2})_/)?.[1];
  const noon = d.getHours() === 12 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;
  return source === 'filename' && day && noon ? { id: c.id, ms, dayOnly: day } : { id: c.id, ms };
}
/** Sendt som én enkelt snap: klippet er en hel optagelse for sig. */
const sentAlone = (m?: HistoryMatch) => m?.burst?.count === 1;
const historyFor = (list: Clip[], bursts: Burst[]) => matchClips(list.map(timedClip), bursts);

const newId = () => `c${Date.now().toString(36)}${(idCounter++).toString(36)}`;

const DEFAULT_SETTINGS: ExportSettings = { shortSide: 'auto', orientation: 'auto', fit: 'fill', fps: 30, crf: 23, preset: 'veryfast' };
// Telefoner er langsommere: vælg en hurtigere x264-indstilling som udgangspunkt.
const MOBILE_SETTINGS: ExportSettings = { ...DEFAULT_SETTINGS, preset: 'superfast' };

type Step = 'import' | 'review' | 'export';
const STEPS: [Step, string][] = [
  ['import', 'Importér'],
  ['review', 'Gennemse'],
  ['export', 'Eksportér'],
];
const shortDay = new Intl.DateTimeFormat('da-DK', { weekday: 'short', day: 'numeric', month: 'short' });

function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** En fil i en ZIP: et enkeltklip eller en hel optagelse. */
interface FileGroup {
  clips: Clip[];
  title?: string;
}

/** 'sure' = hænger med sikkerhed ikke sammen med andre; 'unsure' = kunne ikke afgøres sikkert. */
type Single = 'sure' | 'unsure' | false;

/** Kør async-opgaver med begrænset samtidighed (for ikke at åbne 100 video-dekodere på én gang). */
/** Klip, der læses ad gangen. Pc-appen har ingen faneblade at dele med og kan tage flere. */
const PROBE_WORKERS = native ? Math.max(3, Math.min(8, navigator.hardwareConcurrency || 4)) : 3;

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      while (queue.length) await fn(queue.shift()!);
    }),
  );
}

const includable = (c: Clip) => c.included && c.status !== 'error' && c.status !== 'loading';
/** Titel, der kan klikkes og omdøbes. Tomt navn = standardnavnet. */
function TitleEdit({ value, fallback, onSave }: { value: string; fallback: string; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  if (editing)
    return (
      <input
        className="title-input"
        autoFocus
        value={draft}
        placeholder={fallback}
        aria-label="Navn"
        maxLength={80}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => {
          setEditing(false);
          onSave(draft.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            setDraft(value);
            setEditing(false);
          }
        }}
      />
    );
  return (
    <button
      className="title-btn"
      onClick={() => {
        setDraft(value);
        setEditing(true);
      }}
      title="Klik for at give et navn"
    >
      {value || fallback}
      <svg width="13" height="13" viewBox="0 0 18 18" aria-hidden="true">
        <path d="M11.5 3.5l3 3L6 15H3v-3z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

export default function App() {
  const [step, setStep] = useState<Step>('import');
  const [clips, setClips] = useState<Clip[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [thresholdMin, setThresholdMin] = useState(15);
  // Manuelle rettelser af "hænger sammen": nøgle = "forrigeId|id".
  const [joins, setJoins] = useState<Set<string>>(() => new Set());
  const [breaks, setBreaks] = useState<Set<string>>(() => new Set());
  /** Klip, brugeren har bekræftet står alene (fra "tjek"). */
  const [confirmedAlone, setConfirmedAlone] = useState<Set<string>>(() => new Set());
  /** Medie-ID → samtale, fra chat_history.json. */
  const [chatIndex, setChatIndex] = useState<ChatIndex>(() => new Map());
  const [conversation, setConversation] = useState<string | null>(null);
  /** Sider fra Snapchats HTML-udtræk (snap- og chathistorik), nøgle = indholdets fingeraftryk. */
  const [historyPages, setHistoryPages] = useState<Map<string, HistoryPage>>(() => new Map());
  const bursts = useMemo(() => buildBursts([...historyPages.values()]), [historyPages]);
  const burstsRef = useRef<Burst[]>(bursts);
  burstsRef.current = bursts;
  /** Eksportér én samlet video eller én video pr. optagelse. */
  const [outputMode, setOutputModeState] = useState<'one' | 'perRecording'>(() =>
    localStorage.getItem('klipsamler:outputMode') === 'one' ? 'one' : 'perRecording',
  );
  const setOutputMode = (m: 'one' | 'perRecording') => {
    setOutputModeState(m);
    try {
      localStorage.setItem('klipsamler:outputMode', m);
    } catch {
      /* valget huskes bare ikke */
    }
  };
  /** Hvad brugeren har valgt for enkeltklip (klip der ikke hænger sammen med andre). */
  const [singlesMode, setSinglesMode] = useState<'ask' | 'separate' | 'included'>('ask');
  const [settings, setSettings] = useState<ExportSettings>(() =>
    window.matchMedia('(pointer: coarse)').matches ? MOBILE_SETTINGS : DEFAULT_SETTINGS,
  );
  const [fileDrag, setFileDrag] = useState(false);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const isMobile = useMediaQuery('(max-width: 760px)');
  const isTouch = useMediaQuery('(pointer: coarse)');
  const [menuOpen, setMenuOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  /** Filter på flueben: alle, valgte eller ikke valgte. */
  const [pick, setPick] = useState<Pick>('any');
  /** Sidst fjernede optagelse, så den kan fortrydes. */
  const [undo, setUndo] = useState<{ label: string; clips: { clip: Clip; index: number }[] } | null>(null);
  const [importNotes, setImportNotes] = useState<string[]>([]);
  const [zipStatus, setZipStatus] = useState<string | null>(null);
  const [seenNotice, setSeenNotice] = useState(0);
  // Pc-appen: ny udgave hentet eller fundet.
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [updateHidden, setUpdateHidden] = useState(false);
  useEffect(() => {
    if (!native) return;
    void native.updateState().then(setUpdate);
    native.onUpdate(setUpdate);
  }, []);
  /** Eksportér kun disse klip (én optagelse) i stedet for hele samlingen. */
  const [exportScope, setExportScope] = useState<{ ids: string[]; label: string; title?: string } | null>(null);

  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [phase, setPhase] = useState<ExportPhase | null>(null);
  const [running, setRunning] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [results, setResults] = useState<ExportResult[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const playerApi = useRef<PlayerApi | null>(null);
  const removedIds = useRef(new Set<string>());
  const clipsRef = useRef(clips);
  clipsRef.current = clips;

  // FFmpeg-log samles i små portioner for ikke at re-rendre for hver linje.
  useEffect(() => {
    let buffer: string[] = [];
    let timer = 0;
    setGlobalLogListener((line) => {
      buffer.push(line);
      if (!timer)
        timer = window.setTimeout(() => {
          const chunk = buffer;
          buffer = [];
          timer = 0;
          setLog((l) => [...l, ...chunk].slice(-500));
        }, 250);
    });
    return () => setGlobalLogListener(null);
  }, []);

  // Fejlsøgning: med ?debug i adressen kan klippene og overgangsscorerne læses i konsollen.
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('debug')) return;
    (window as unknown as { klipsamler: unknown }).klipsamler = { clips, continuityScore, findLinks };
  }, [clips]);

  // Luk menuen, når man trykker uden for den.
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.menu-wrap')) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menuOpen]);

  // Lås baggrunden, mens klip-vinduet er åbent på telefonen.
  useEffect(() => {
    const open = isMobile && editorOpen && step === 'review';
    document.body.classList.toggle('sheet-open', open);
    return () => document.body.classList.remove('sheet-open');
  }, [isMobile, editorOpen, step]);

  // Advar før man lukker fanen og mister sit arbejde.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (clipsRef.current.length || running) e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [running]);

  useEffect(() => {
    if (!clips.length && step !== 'import') setStep('import');
  }, [clips.length, step]);

  useEffect(() => {
    window.scrollTo(0, 0);
    // "Eksportér kun denne" gælder kun den ene tur til eksport.
    if (step === 'review') setExportScope(null);
  }, [step]);

  // Husk rettelser (navne, beskæring, fravalg, koblinger) til næste gang de samme klip importeres.
  useEffect(() => {
    if (!clips.length) return;
    const t = window.setTimeout(() => saveEdits(clips, confirmedAlone, joins, breaks), 400);
    return () => window.clearTimeout(t);
  }, [clips, confirmedAlone, joins, breaks]);

  const updateClip = useCallback((id: string, patch: Partial<Clip>) => {
    setClips((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }, []);

  const arrange = useCallback(
    (list: Clip[]) => {
      const timeOf = (c: Clip) => clipDate(c, datePref).ms;
      const hist = historyFor(list, burstsRef.current);
      return arrangeByRecording(sortChronologically(list), findLinks(list, timeOf, (id) => hist.get(id)?.burst?.id ?? null), timeOf);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [datePref],
  );

  const sortChronologically = useCallback(
    (list: Clip[]) =>
      [...list].sort((a, b) => {
        const diff = clipDate(a, datePref).ms - clipDate(b, datePref).ms;
        if (Math.abs(diff) >= 1000) return diff;
        // Samme sekund: typisk dele af én lang snap. De fulde dele kommer før den korte rest.
        return (b.duration ?? 0) - (a.duration ?? 0) || diff || a.name.localeCompare(b.name);
      }),
    [datePref],
  );

  // ---------- Import ----------
  const addFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const dropped = Array.from(fileList);
      const skipped: string[] = [];
      const notes: string[] = [];
      const sourceOf = new Map<File, string>();

      // ZIP-filer (fx Snapchats "Download my data"): pak videoerne ud lokalt.
      const zips = dropped.filter(isZip);
      const jsons = dropped.filter((f) => /\.json$/i.test(f.name));
      const htmls = dropped.filter((f) => /\.html?$/i.test(f.name));
      const all = dropped.filter((f) => !isZip(f) && !jsons.includes(f) && !htmls.includes(f));
      const chatTexts: string[] = [];
      for (const j of jsons) chatTexts.push(await j.text());
      const htmlTexts: string[] = [];
      for (const h of htmls) htmlTexts.push(await h.text());
      for (const zip of zips) {
        try {
          setZipStatus(`Læser ${zip.name}…`);
          const res = await extractVideosFromZip(zip, (done, total) =>
            setZipStatus(`Pakker videoer ud af ${zip.name}: ${done} af ${total}`),
          );
          res.videos.forEach((v) => sourceOf.set(v, zip.name));
          if (res.chatHistory) chatTexts.push(res.chatHistory);
          htmlTexts.push(...res.historyPages);
          all.push(...res.videos);
          skipped.push(...res.errors);
          notes.push(
            `${zip.name}: ${res.videos.length} ${res.videos.length === 1 ? 'video' : 'videoer'} fundet` +
              (res.skippedOther ? `, ${res.skippedOther} andre filer (billeder, overlays, data) ignoreret` : ''),
          );
        } catch (err) {
          skipped.push(`${zip.name}: ${err instanceof Error ? err.message : 'kunne ikke læses'}`);
        }
      }
      setZipStatus(null);
      if (chatTexts.length) {
        const found = chatTexts.map(parseChatHistory);
        const count = found.reduce((a, m) => a + m.size, 0);
        if (count) {
          setChatIndex((prev) => {
            const next = new Map(prev);
            found.forEach((m) => m.forEach((v, k) => next.set(k, v)));
            return next;
          });
          notes.push(`Samtaler: ${count} medie-ID'er fundet i chathistorikken`);
        } else notes.push('Chathistorikken blev læst, men indeholdt ingen medie-ID\'er, så videoerne kan ikke kobles til samtaler');
      }

      if (htmlTexts.length) {
        const pages = new Map<string, HistoryPage>();
        for (const html of htmlTexts) {
          const page = parseHistoryPage(html);
          if (!page) continue;
          const ev = page.events;
          pages.set(`${page.title}|${ev.length}|${ev[0]?.ms}|${ev[ev.length - 1]?.ms}|${ev[0]?.sender}`, page);
        }
        const videos = [...pages.values()].reduce((a, p) => a + p.events.length, 0);
        if (pages.size) {
          setHistoryPages((prev) => new Map([...prev, ...pages]));
          notes.push(`Snapchat-historik: ${pages.size} ${pages.size === 1 ? 'samtale' : 'samtaler'} med ${videos} sendte videoer`);
        } else if (!all.length) notes.push('HTML-filerne var ikke snap- eller chathistorik fra Snapchat');
      }

      const files = all.filter(looksLikeVideo);
      skipped.push(...all.filter((f) => !looksLikeVideo(f)).map((f) => `${f.name}: ikke en videofil`));
      const existing = new Set(clipsRef.current.map((c) => `${c.name}|${c.size}|${c.file.lastModified}`));
      const storedEdits = loadEdits();
      let skippedRemoved = 0;
      const fresh = files.filter((f) => {
        if (storedEdits.clips[fingerprint(f.name, f.size)]?.removed) {
          skippedRemoved++;
          return false;
        }
        const key = `${f.name}|${f.size}|${f.lastModified}`;
        if (existing.has(key)) {
          skipped.push(`${f.name}: er allerede indlæst`);
          return false;
        }
        existing.add(key);
        return true;
      });
      if (skippedRemoved) notes.push(`${skippedRemoved} klip, du har fjernet før, er sprunget over`);
      setImportErrors(skipped);
      setImportNotes(notes);
      if (!fresh.length) {
        if (clipsRef.current.length && (chatTexts.length || htmlTexts.length)) {
          // Historik til klip, der allerede er indlæst: ordn dem igen med de nye oplysninger.
          if (htmlTexts.length) requestAnimationFrame(() => setClips((cs) => arrange(cs)));
          setStep('review');
        }
        return;
      }
      const stored = loadEdits();

      // Trin 1 (hurtigt): tidsstempler, så listen kan sorteres med det samme.
      const newClips: Clip[] = await Promise.all(
        fresh.map(async (file) => {
          const dates: Clip['dates'] = { modified: file.lastModified };
          const mp4 = await readMp4Info(file);
          if (mp4.created != null) dates.metadata = mp4.created;
          const fromName = dateFromFilename(file.name, file.lastModified);
          if (fromName != null) dates.filename = fromName;
          return applyEdit({
            id: newId(),
            file,
            url: URL.createObjectURL(file),
            name: file.name,
            size: file.size,
            duration: mp4.duration,
            width: null,
            height: null,
            dates,
            thumb: null,
            status: 'loading',
            // Intet er valgt til eksport, før man sætter flueben.
            included: false,
            trimStart: 0,
            trimEnd: null,
            seenBefore: seenBefore(file.name, file.size),
            source: sourceOf.get(file),
          } satisfies Clip, stored.clips[fingerprint(file.name, file.size)]);
        }),
      );
      remember(newClips);
      // Gemte rettelser: bekræftede enkeltklip og manuelle koblinger.
      const aloneIds = newClips.filter((c) => stored.clips[fpOf(c)]?.alone).map((c) => c.id);
      if (aloneIds.length) setConfirmedAlone((s) => new Set([...s, ...aloneIds]));
      const everyone = [...clipsRef.current, ...newClips];
      const j = linkKeys(stored.joins, everyone);
      const b = linkKeys(stored.breaks, everyone);
      if (j.length) setJoins((s) => new Set([...s, ...j]));
      if (b.length) setBreaks((s) => new Set([...s, ...b]));
      setSeenNotice(newClips.filter((c) => c.seenBefore).length);
      setClips((cs) => sortChronologically([...cs, ...newClips]));
      setStep('review');

      // Trin 2: varighed, opløsning og thumbnail (browser først, ellers FFmpeg).
      // Resultaterne samles og lægges ind et par gange i sekundet: med tusindvis af klip koster det
      // mere at gentegne listen for hvert enkelt klip end at læse klippet.
      const pending = new Map<string, Partial<Clip>>();
      let flushTimer = 0;
      const flush = () => {
        flushTimer = 0;
        if (!pending.size) return;
        const batch = new Map(pending);
        pending.clear();
        setClips((cs) => cs.map((c) => (batch.has(c.id) ? { ...c, ...batch.get(c.id) } : c)));
      };
      const updateClip = (id: string, patch: Partial<Clip>) => {
        pending.set(id, { ...pending.get(id), ...patch });
        if (!flushTimer) flushTimer = window.setTimeout(flush, newClips.length > 50 ? 400 : 0);
      };
      await pool(newClips, PROBE_WORKERS, async (clip) => {
        // Fjernet imens (fx "Fjern dem" for klip, der er importeret før): spring over.
        if (removedIds.current.has(clip.id)) return;
        try {
          const info = await probeInBrowser(clip.url);
          updateClip(clip.id, { ...info, status: 'ready' });
        } catch {
          try {
            const info = native ? await native.probe(await pathOf(clip.file)) : await probeWithFFmpeg(clip.file);
            const patch: Partial<Clip> = {
              duration: info.duration,
              width: info.width,
              height: info.height,
              thumb: info.thumb,
              status: info.duration ? 'no-preview' : 'error',
              error: info.duration ? undefined : 'Ukendt varighed',
            };
            if (info.creationTime != null && clip.dates.metadata == null) {
              patch.dates = { ...clip.dates, metadata: info.creationTime };
            }
            if (patch.status === 'error') patch.included = false;
            updateClip(clip.id, patch);
          } catch (err) {
            updateClip(clip.id, {
              status: 'error',
              included: false,
              error: err instanceof Error ? err.message : 'Filen kunne ikke læses',
            });
          }
        }
      });
      window.clearTimeout(flushTimer);
      flush();
      // Nu kendes billederne fra start og slut: saml dele af samme optagelse i rigtig rækkefølge.
      // Valget om enkeltklip bevares: det gælder også for de nye klip.
      setClips((cs) => arrange(cs));
    },
    [sortChronologically, arrange],
  );

  const removeClip = (id: string) => {
    setClips((cs) => {
      const c = cs.find((x) => x.id === id);
      if (c) {
        URL.revokeObjectURL(c.url);
        if (c.thumb?.startsWith('blob:')) URL.revokeObjectURL(c.thumb);
      }
      const idx = cs.findIndex((x) => x.id === id);
      const next = cs.filter((x) => x.id !== id);
      if (selectedId === id) setSelectedId(next[Math.min(idx, next.length - 1)]?.id ?? null);
      return next;
    });
  };

  const clearAll = () => {
    if (!confirm('Fjern alle klip fra listen?')) return;
    clips.forEach((c) => {
      URL.revokeObjectURL(c.url);
      if (c.thumb?.startsWith('blob:')) URL.revokeObjectURL(c.thumb);
    });
    setClips([]);
    setSelectedId(null);
  };

  const removeSeen = () => {
    setClips((cs) => {
      // Er alle klip set før, beholdes de: ellers ender man tomhændet tilbage ved importen.
      if (!cs.some((c) => !c.seenBefore)) return cs;
      cs.filter((c) => c.seenBefore).forEach((c) => {
        removedIds.current.add(c.id);
        URL.revokeObjectURL(c.url);
        if (c.thumb?.startsWith('blob:')) URL.revokeObjectURL(c.thumb);
      });
      const next = cs.filter((c) => !c.seenBefore);
      if (!next.some((c) => c.id === selectedId)) setSelectedId(next[0]?.id ?? null);
      return next;
    });
    setSeenNotice(0);
  };

  const forgetHistory = () => {
    if (!confirm('Glem hvilke klip der er importeret før, og de gemte rettelser (navne, beskæring, fravalg)? Det, der er indlæst nu, bliver ikke ændret.')) return;
    forgetAll();
    forgetEdits();
    setClips((cs) => cs.map((c) => (c.seenBefore ? { ...c, seenBefore: false } : c)));
    setSeenNotice(0);
  };

  const moveClip = (id: string, delta: number) => {
    setClips((cs) => {
      const i = cs.findIndex((c) => c.id === id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= cs.length) return cs;
      const next = [...cs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };

  // ---------- Sektioner og tidsgab ----------
  const thresholdMs = thresholdMin * 60 * 1000;
  const history = useMemo(() => historyFor(clips, bursts), [clips, bursts]);
  const links = useMemo(
    () => findLinks(clips, (c) => clipDate(c, datePref).ms, (id) => history.get(id)?.burst?.id ?? null),
    [clips, history],
  );
  const isLinked = useCallback(
    (prev: Clip, cur: Clip) => {
      const k = `${prev.id}|${cur.id}`;
      if (joins.has(k)) return true;
      return links.get(prev.id) === cur.id && !breaks.has(k);
    },
    [links, joins, breaks],
  );
  const setLinked = (prev: Clip, cur: Clip, linked: boolean) => {
    const k = `${prev.id}|${cur.id}`;
    const natural = links.get(prev.id) === cur.id;
    setJoins((s) => {
      const n = new Set(s);
      if (linked && !natural) n.add(k);
      else n.delete(k);
      return n;
    });
    setBreaks((s) => {
      const n = new Set(s);
      if (!linked && natural) n.add(k);
      else n.delete(k);
      return n;
    });
  };

  const sections = useMemo(() => {
    const out: Clip[][] = [];
    clips.forEach((c, i) => {
      const prev = clips[i - 1];
      if (!prev || !isLinked(prev, c)) out.push([]);
      out[out.length - 1].push(c);
    });
    return out;
  }, [clips, isLinked]);

  const singles = useMemo(() => sections.filter((s) => s.length === 1).map((s) => s[0]), [sections]);
  // Kun klip, vi er HELT sikre på står alene, tilbydes som separate videoer. Har brugeren selv
  // skilt klippet fra med "Fortsætter det forrige klip", regnes det også som sikkert.
  const sureSingleIds = useMemo(() => {
    const timeOf = (c: Clip) => clipDate(c, datePref).ms;
    const manualIds = new Set([...breaks].flatMap((k) => k.split('|')));
    const rest = singles.filter((c) => !isMemory(c) && !confirmedAlone.has(c.id) && !manualIds.has(c.id) && !sentAlone(history.get(c.id)));
    const restIds = new Set(rest.map((c) => c.id));
    const byPicture = surelyAloneIds(rest, clips, timeOf);
    return new Set(singles.filter((c) => !isMemory(c) && (!restIds.has(c.id) || byPicture.has(c.id))).map((c) => c.id));
  }, [singles, clips, breaks, confirmedAlone, history]);
  // ---------- Samtaler (fra chat_history.json) ----------
  const convOf = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of clips) {
      const names = new Set(history.get(c.id)?.convs ?? []);
      const byId = chatIndex.size ? conversationFor(c.name, chatIndex) : null;
      if (byId) names.add(byId);
      if (names.size) m.set(c.id, [...names]);
    }
    return m;
  }, [clips, chatIndex, history]);
  const conversations = useMemo(() => {
    const n = new Map<string, number>();
    convOf.forEach((names) => names.forEach((name) => n.set(name, (n.get(name) ?? 0) + 1)));
    return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'da'));
  }, [convOf]);
  const activeConversation = conversation && conversations.some(([n]) => n === conversation) ? conversation : null;
  const inConv = useCallback((c: Clip) => !activeConversation || !!convOf.get(c.id)?.includes(activeConversation), [activeConversation, convOf]);

  const sureSingles = useMemo(() => singles.filter((c) => sureSingleIds.has(c.id) && inConv(c)), [singles, sureSingleIds, inConv]);
  const singleKind = (c: Clip): Single => (sureSingleIds.has(c.id) ? 'sure' : c.status === 'error' || isMemory(c) ? false : 'unsure');
  /** Klip, der eksporteres hver for sig og derfor ikke kommer med i den samlede video. */
  const separated = singlesMode === 'separate' ? sureSingleIds : null;
  const mainClips = useMemo(() => clips.filter((c) => inConv(c) && !separated?.has(c.id)), [clips, separated, inConv]);
  const setIncluded = (ids: Set<string>, included: boolean) =>
    setClips((cs) => cs.map((c) => (ids.has(c.id) && c.status !== 'error' ? { ...c, included } : c)));

  // ---------- Sidepanel: optagelser, sektioner og pauser ----------
  const timeOf = useCallback((c: Clip) => clipDate(c, datePref).ms, [datePref]);
  const { sideItems, entries } = useMemo(() => {
    const items: SidebarItem[] = [];
    const list: Entry[] = [];
    let recNo = 0;
    let last: Clip | null = null;
    sections.forEach((sec) => {
      // Et klip, der ikke kunne læses, kan ikke tjekkes – det er bare et (fravalgt) enkeltklip.
      const kind: Entry['kind'] =
        sec.length > 1
          ? 'recording'
          : isMemory(sec[0])
            ? 'memory'
            : sureSingleIds.has(sec[0].id) || sec[0].status === 'error'
              ? 'single'
              : 'unsure';
      const label = kind === 'recording' ? `Optagelse ${++recNo}` : kind === 'memory' ? 'Minde' : 'Enkeltklip';
      if (separated?.has(sec[0].id) || !sec.some(inConv)) return;
      if (last) {
        const gap = timeOf(sec[0]) - timeOf(last);
        if (gap > thresholdMs) items.push({ type: 'gap', key: `g${sec[0].id}`, ms: gap });
      }
      const named = sec[0].title?.trim();
      const entry: Entry = { key: sec[0].id, kind, label: named || label, fallback: named ? label : undefined, clips: sec };
      items.push({ type: 'entry', entry });
      list.push(entry);
      last = sec[sec.length - 1];
    });
    return { sideItems: items, entries: list };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections, separated, thresholdMs, timeOf, sureSingleIds, inConv]);

  const separatedClips = separated ? sureSingles : null;
  const sepEntry = (c: Clip): Entry => ({
    key: `single-${c.id}`,
    kind: 'single',
    label: c.title?.trim() || 'Enkeltklip',
    fallback: c.title?.trim() ? 'Enkeltklip' : undefined,
    clips: [c],
  });
  const activeEntry: Entry | null = useMemo(() => {
    const sep = separatedClips?.find((c) => c.id === selectedId);
    if (sep) return sepEntry(sep);
    return entries.find((e) => e.clips.some((c) => c.id === selectedId)) ?? entries[0] ?? null;
  }, [entries, separatedClips, selectedId]);

  // Sørg for, at der altid er valgt et klip i den aktive optagelse.
  useEffect(() => {
    if (activeEntry && !activeEntry.clips.some((c) => c.id === selectedId)) setSelectedId(activeEntry.clips[0].id);
  }, [activeEntry, selectedId]);

  // ---------- Filter og navigation mellem optagelser ----------
  const activeFilter: Filter = filter;
  const counts: Record<Filter, number> = {
    all: entries.length + (separatedClips?.length ?? 0),
    recording: entries.filter((e) => e.kind === 'recording').length,
    single: entries.filter((e) => e.kind === 'single').length + (separatedClips?.length ?? 0),
    unsure: entries.filter((e) => e.kind === 'unsure').length,
    memory: entries.filter((e) => e.kind === 'memory').length,
  };
  const isChecked = (e: Entry) => e.clips.some((c) => c.included);
  // Minder er allerede i fuld længde: de tæller ikke med som "mangler", medmindre man ser på minderne.
  const countsAsTodo = (e: Entry) => e.kind !== 'memory' || activeFilter === 'memory';
  const pickOk = (e: Entry) => pick === 'any' || (pick === 'checked' ? isChecked(e) : !isChecked(e) && countsAsTodo(e));
  const kindOk = (e: Entry) => activeFilter === 'all' || e.kind === activeFilter;
  const allEntries: Entry[] = [...entries, ...(separatedClips ?? []).map(sepEntry)];
  const inKind = allEntries.filter(kindOk);
  const pickCounts = {
    checked: inKind.filter(isChecked).length,
    unchecked: inKind.filter((e) => !isChecked(e) && countsAsTodo(e)).length,
  };
  const visibleItems: SidebarItem[] =
    activeFilter === 'all' && pick === 'any'
      ? sideItems
      : entries.filter((e) => kindOk(e) && pickOk(e)).map((entry) => ({ type: 'entry', entry }));
  const showSeparated = activeFilter === 'all' || activeFilter === 'single';
  const visibleSeparated = showSeparated && separatedClips ? separatedClips.filter((c) => pickOk(sepEntry(c))) : null;
  const navList: Entry[] = [
    ...visibleItems.flatMap((it) => (it.type === 'entry' ? [it.entry] : [])),
    ...(visibleSeparated ?? []).map(sepEntry),
  ];
  const navIndex = activeEntry ? navList.findIndex((e) => e.key === activeEntry.key) : -1;
  const goEntry = (delta: number) => {
    let next: Entry | undefined;
    if (navIndex >= 0) next = navList[navIndex + delta];
    else if (activeEntry) {
      // Den valgte er faldet ud af filteret (fx lige sat flueben ved "Ikke valgt"): gå til nabo i tid.
      const t = timeOf(activeEntry.clips[0]);
      next = delta > 0 ? navList.find((e) => timeOf(e.clips[0]) > t) : [...navList].reverse().find((e) => timeOf(e.clips[0]) < t);
    } else next = navList[0];
    if (next) setSelectedId(next.clips[0].id);
  };
  const toggleEntry = (e: Entry) => setIncluded(new Set(e.clips.map((c) => c.id)), !isChecked(e));
  const checkVisible = (on: boolean) => setIncluded(new Set(navList.flatMap((e) => e.clips.map((c) => c.id))), on);
  /** Fjern en optagelse fra listen (huskes til næste import). Kan fortrydes. */
  const removeEntry = (e: Entry) => {
    const ids = new Set(e.clips.map((c) => c.id));
    const removed = clips.flatMap((clip, index) => (ids.has(clip.id) ? [{ clip, index }] : []));
    if (activeEntry?.key === e.key) {
      const i = navList.findIndex((x) => x.key === e.key);
      const nb = navList[i + 1] ?? navList[i - 1];
      setSelectedId(nb && nb.key !== e.key ? nb.clips[0].id : null);
    }
    setClips((cs) => cs.filter((c) => !ids.has(c.id)));
    rememberRemoved(removed.map((r) => r.clip));
    setUndo({ label: e.label, clips: removed });
  };
  const undoRemove = () => {
    if (!undo) return;
    setClips((cs) => {
      const next = [...cs];
      for (const { clip, index } of undo.clips) next.splice(Math.min(index, next.length), 0, clip);
      return next;
    });
    forgetRemoved(undo.clips.map((r) => r.clip));
    setSelectedId(undo.clips[0].clip.id);
    setUndo(null);
  };
  // Et filter, der ikke længere har klip, falder tilbage til "Alle".
  useEffect(() => {
    if (filter !== 'all' && !counts[filter]) setFilter('all');
  }, [filter, counts]);
  // Skift af filter: vælg den første, hvis den valgte ikke er med.
  useEffect(() => {
    if (navIndex < 0 && navList.length && step === 'review') setSelectedId(navList[0].clips[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFilter]);
  // ↑/↓ skifter optagelse.
  useEffect(() => {
    if (step !== 'review') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        goEntry(e.key === 'ArrowUp' ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const rename = (entry: Entry, name: string) => {
    const ids = entry.clips.map((c) => c.id);
    setClips((cs) => cs.map((c) => (c.id === ids[0] ? { ...c, title: name || undefined } : ids.includes(c.id) && c.title ? { ...c, title: undefined } : c)));
  };

  const selectedIndex = clips.findIndex((c) => c.id === selectedId);
  const selected = selectedIndex >= 0 ? clips[selectedIndex] : null;
  const loadingCount = clips.filter((c) => c.status === 'loading').length;
  const ask =
    singlesMode === 'ask' && outputMode === 'one' && sureSingles.length > 0 && !loadingCount
      ? { count: sureSingles.length, onYes: () => setSinglesMode('separate'), onNo: () => setSinglesMode('included') }
      : null;
  const unsure = singles.filter((c) => !sureSingleIds.has(c.id) && c.status !== 'error' && !isMemory(c) && inConv(c));
  const anyManualOrder = useMemo(() => {
    for (let i = 1; i < clips.length; i++) if (timeOf(clips[i]) < timeOf(clips[i - 1])) return true;
    return false;
  }, [clips, timeOf]);
  const mainIncluded = mainClips.filter((c) => c.included);
  const checkedCount = allEntries.filter(isChecked).length;
  const todoTotal = allEntries.filter((e) => e.kind !== 'memory' || isChecked(e)).length;
  const summary = `${checkedCount} af ${todoTotal} valgt · ${formatDuration(mainIncluded.reduce((a, c) => a + trimmedDuration(c), 0))}`;

  // ---------- Eksport ----------
  /** Hver optagelse og hvert enkeltklip som sin egen video, i tidsorden – til "hver for sig". */
  const exportGroups: FileGroup[] = useMemo(() => {
    const groups = entries.flatMap((e) => {
      const list = e.clips.filter((c) => includable(c) && inConv(c));
      return list.length ? [{ clips: list, title: e.fallback ? e.label : undefined }] : [];
    });
    for (const c of separatedClips ?? []) if (includable(c) && inConv(c)) groups.push({ clips: [c], title: c.title });
    return groups.sort((a, b) => timeOf(a.clips[0]) - timeOf(b.clips[0]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, inConv, separatedClips, timeOf]);
  const perRecording = outputMode === 'perRecording' && !exportScope && exportGroups.length > 1;
  const exportMain = useMemo(
    () =>
      perRecording
        ? exportGroups.flatMap((g) => g.clips)
        : (exportScope ? clips.filter((c) => exportScope.ids.includes(c.id)) : mainClips).filter(includable),
    [clips, mainClips, exportScope, perRecording, exportGroups],
  );
  const exportSingles = useMemo(
    () => (perRecording || exportScope || !separated ? [] : sureSingles.filter(includable)),
    [perRecording, exportScope, separated, sureSingles],
  );
  const exportDescription = (() => {
    const n = exportMain.length;
    const out = perRecording ? `${exportGroups.length} videoer i ${native ? 'en mappe' : 'én ZIP'}` : 'én MP4';
    if (exportScope) return `${n} klip · ${out}`;
    const rec = (perRecording ? exportGroups : entries.map((e) => ({ clips: e.clips.filter((c) => includable(c) && inConv(c)) })))
      .filter((g) => g.clips.length > 1).length;
    const loose = (perRecording ? exportGroups : entries.map((e) => ({ clips: e.clips.filter((c) => includable(c) && inConv(c)) })))
      .filter((g) => g.clips.length === 1).length;
    const parts = [rec && `${rec} ${rec === 1 ? 'optagelse' : 'optagelser'}`, loose && `${loose} enkeltklip`].filter(Boolean).join(' + ');
    return `${parts ? parts + ' · ' : ''}${n} klip · ${out}`;
  })();
  // Kun det, der skal genkodes, tager tid: utrimmede enkeltklip kopieres, og i pc-appen sættes
  // utrimmede optagelser sammen uden genkodning, når opløsning og retning står til "som klippene".
  const copyAllowed = settings.shortSide === 'auto' && settings.orientation === 'auto';
  const untrimmed = (list: Clip[]) => list.every((c) => c.trimStart <= 0.0005 && c.trimEnd == null);
  const plannedGroups = [
    ...(perRecording ? exportGroups.map((g) => g.clips) : exportMain.length ? [exportMain] : []),
    ...exportSingles.map((c) => [c]),
  ];
  const fastGroup = (list: Clip[]) =>
    untrimmed(list) && (list.length === 1 || (!!native && copyAllowed && (perRecording || !!exportScope)));
  const encodeDur = plannedGroups.filter((g) => !fastGroup(g)).reduce((a, g) => a + g.reduce((b, c) => b + trimmedDuration(c), 0), 0);
  const fastCount = plannedGroups.filter(fastGroup).length;
  const mainLabel = exportScope?.label ?? (activeConversation ? `Samtale: ${activeConversation}` : 'Samlet video');

  // Resultater, der ikke længere passer til det valgte, fjernes (fx efter man har rettet et klip).
  const exportKey = JSON.stringify([
    exportMain.map((c) => [c.id, c.trimStart, c.trimEnd, c.title]),
    exportSingles.map((c) => [c.id, c.trimStart, c.trimEnd, c.title]),
    perRecording && exportGroups.map((g) => [g.clips.map((c) => c.id), g.title]),
    settings,
    exportScope?.title,
  ]);
  const resultsKey = useRef<string | null>(null);

  /**
   * Hver gruppe som sin egen fil (enkeltklip, eller én video pr. optagelse). Et utrimmet enkeltklip
   * bruges som det er (hurtigt og uden kvalitetstab).
   */
  const buildFiles = async (groups: FileGroup[], signal: AbortSignal, what: string, label: string, zipPrefix: string): Promise<ExportResult> => {
    const files: File[] = [];
    const used = new Set<string>();
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (signal.aborted) throw new CancelledError();
      const first = g.clips[0];
      const asIs = g.clips.length === 1 && first.trimStart <= 0.0005 && first.trimEnd == null;
      const report = (r: number, message: string) =>
        setProgress({ ratio: (i + r) / groups.length, step: 'encoding', message: `${what} ${i + 1} af ${groups.length}: ${message}` });
      let blob: Blob = first.file;
      let ext = first.name.match(/\.[a-z0-9]{2,4}$/i)?.[0].toLowerCase() ?? '.mp4';
      if (!asIs) {
        blob = await exportVideo({ clips: g.clips, settings, signal, onProgress: (pr) => report(pr.ratio, pr.message) });
        ext = '.mp4';
      } else report(1, 'bruges som det er');
      const ms = timeOf(first);
      const base = withTitle(stampOf(ms), g.title);
      let name = base + ext;
      for (let n = 2; used.has(name); n++) name = `${base}-${n}${ext}`;
      used.add(name);
      files.push(new File([blob], name, { type: blob.type || 'video/mp4', lastModified: ms }));
    }
    const out = files.length === 1 ? files[0] : await createZip(files.map((f) => ({ name: f.name, blob: f, mtime: f.lastModified })));
    return {
      blob: out,
      url: URL.createObjectURL(out),
      size: out.size,
      fileName: files.length === 1 ? files[0].name : `${zipPrefix}-${stampOf(timeOf(groups[0].clips[0])).slice(0, 10)}.zip`,
      label,
      clipCount: groups.reduce((a, g) => a + g.clips.length, 0),
      files: files.length > 1 ? files : undefined,
    };
  };

  const clearResults = useCallback(() => {
    setResults((rs) => {
      rs.forEach((r) => r.url && URL.revokeObjectURL(r.url));
      return [];
    });
    setResults([]);
    setProgress(null);
    setPhase(null);
    setExportError(null);
    resultsKey.current = null;
  }, []);
  useEffect(() => {
    if (!running && resultsKey.current != null && resultsKey.current !== exportKey) clearResults();
  }, [exportKey, running, clearResults]);

  /** Pc-appen: alt gemmes direkte i en mappe med den rigtige FFmpeg (flere kerner, evt. grafikkort). */
  const runNativeExport = async (signal: AbortSignal): Promise<ExportResult[]> => {
    const nameOf = (clips: Clip[], title?: string) => withTitle(stampOf(timeOf(clips[0])), title);
    const groups: { name: string; clips: Clip[] }[] = [];
    if (perRecording) exportGroups.forEach((g) => groups.push({ name: nameOf(g.clips, g.title), clips: g.clips }));
    else if (exportMain.length) {
      const first = timeOf(exportMain[0]);
      groups.push({
        name:
          (exportScope?.title && safeName(exportScope.title)) ||
          (activeConversation && !exportScope && `${safeName(activeConversation)} ${stampOf(first).slice(0, 10)}`) ||
          `samlet-${stampOf(first).slice(0, 10)}${exportScope ? '-optagelse' : ''}`,
        clips: exportMain,
      });
    }
    exportSingles.forEach((c) => groups.push({ name: nameOf([c], c.title), clips: [c] }));
    const folderName = withTitle(`Klipsamler ${stampOf(Date.now()).slice(0, 16)}`, activeConversation ?? undefined);
    const outDir = await native!.chooseFolder(folderName);
    if (!outDir) throw new CancelledError();
    setPhase(exportMain.length ? 'main' : 'singles');
    setProgress({ ratio: 0, step: 'encoding', message: 'Gør klar…' });
    const hw = settings.preset === 'medium' ? null : ((await native!.hardware())?.name ?? null);
    const job = {
      outDir,
      settings,
      copyAllowed,
      hw,
      groups: await Promise.all(
        groups.map(async (g) => ({
          name: g.name,
          ...targetSize(g.clips, settings),
          files: await Promise.all(
            g.clips.map(async (c) => ({ path: await pathOf(c.file), trimStart: c.trimStart, trimEnd: c.trimEnd, duration: c.duration })),
          ),
        })),
      ),
    };
    const res = await nativeExport(job, signal, setProgress);
    return [
      {
        folder: outDir,
        saved: res.files,
        counts: res.counts,
        size: res.files.reduce((a, f) => a + f.size, 0),
        fileName: outDir,
        label: exportScope?.label ?? (activeConversation ? `Samtale: ${activeConversation}` : perRecording ? 'Hver optagelse for sig' : 'Hele samlingen'),
        clipCount: groups.reduce((a, g) => a + g.clips.length, 0),
      },
    ];
  };

  const runExport = async () => {
    const mainList = exportMain;
    const singleList = exportSingles;
    if (!mainList.length && !singleList.length) return;
    clearResults();
    resultsKey.current = exportKey;
    abortRef.current = new AbortController();
    const signal = abortRef.current.signal;
    setRunning(true);
    setLog([]);
    const wake = await keepScreenOn();
    let wentToBackground = false;
    const onVisibility = () => {
      if (document.hidden) wentToBackground = true;
      else void wake.reacquire();
    };
    document.addEventListener('visibilitychange', onVisibility);
    try {
      if (native) {
        setResults(await runNativeExport(signal));
        setProgress({ ratio: 1, step: 'done', message: 'Færdig' });
        return;
      }
      const out: ExportResult[] = [];
      if (mainList.length && perRecording) {
        setPhase('main');
        out.push(await buildFiles(exportGroups, signal, 'Video', activeConversation ? `Samtale: ${activeConversation} · hver for sig` : 'Hver optagelse for sig', 'optagelser'));
      } else if (mainList.length) {
        setPhase('main');
        const blob = await exportVideo({ clips: mainList, settings, onProgress: setProgress, signal });
        out.push({
          blob,
          url: URL.createObjectURL(blob),
          size: blob.size,
          fileName: `${
            (exportScope?.title && safeName(exportScope.title)) ||
            (activeConversation && !exportScope && `${safeName(activeConversation)} ${stampOf(timeOf(mainList[0])).slice(0, 10)}`) ||
            `samlet-${stampOf(timeOf(mainList[0])).slice(0, 10)}${exportScope ? '-optagelse' : ''}`
          }.mp4`,
          label: exportScope?.label ?? (activeConversation ? `Samtale: ${activeConversation}` : 'Hele samlingen'),
          clipCount: mainList.length,
        });
      }
      if (singleList.length) {
        setPhase('singles');
        setProgress({ ratio: 0, step: 'encoding', message: 'Pakker enkeltklip…' });
        out.push(
          await buildFiles(
            singleList.map((c) => ({ clips: [c], title: c.title })),
            signal,
            'Enkeltklip',
            'Enkeltklip hver for sig',
            'enkeltklip',
          ),
        );
      }
      setResults(out);
      setProgress({ ratio: 1, step: 'done', message: 'Færdig' });
    } catch (err) {
      setProgress(null);
      if (!(err instanceof CancelledError)) {
        const msg = err instanceof Error ? err.message : String(err);
        setExportError(
          wentToBackground
            ? 'Eksporten blev sandsynligvis afbrudt, fordi Safari blev sendt i baggrunden eller skærmen låste. ' +
                'Start den igen, og bliv på siden til den er færdig.\n\n' + msg
            : msg,
        );
      } else setPhase(null);
    } finally {
      document.removeEventListener('visibilitychange', onVisibility);
      wake.release();
      setRunning(false);
      abortRef.current = null;
    }
  };

  // ---------- Visning ----------
  const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const canGo = (s: Step) => !running && (s === 'import' || clips.length > 0);
  const stepIndex = STEPS.findIndex(([s]) => s === step);
  const activeClips = activeEntry?.clips ?? [];
  const activeIncluded = activeClips.filter(includable);
  const frame = targetSize(activeIncluded.length ? activeIncluded : activeClips, settings);
  const activeAll = activeClips.some((c) => c.included);
  const isSeparatedActive = !!activeEntry && activeEntry.key.startsWith('single-');
  const activeMs = activeClips[0] ? timeOf(activeClips[0]) : 0;
  const activeDur = activeIncluded.reduce((a, c) => a + trimmedDuration(c), 0);
  const posInEntry = selected ? activeClips.findIndex((c) => c.id === selected.id) : -1;

  const openFiles = () => fileInput.current?.click();

  const inspector =
    selected && posInEntry >= 0 ? (
      <Inspector
        clip={selected}
        position={posInEntry + 1}
        count={activeClips.length}
        datePref={datePref}
        sent={history.get(selected.id)}
        onChange={(patch) => updateClip(selected.id, patch)}
        // Efter næste render, så afspilleren kender den nye trim.
        onPreview={(t, play) => requestAnimationFrame(() => playerApi.current?.seek(selected.id, t, play))}
        link={
          selectedIndex > 0 && !isSeparatedActive
            ? { linked: isLinked(clips[selectedIndex - 1], selected), onChange: (v) => setLinked(clips[selectedIndex - 1], selected, v) }
            : undefined
        }
        single={activeClips.length === 1 ? singleKind(selected) : false}
        memory={isMemory(selected)}
        onConfirmAlone={() => setConfirmedAlone((s) => new Set(s).add(selected.id))}
        onMove={(d) => moveClip(selected.id, d)}
        canMoveUp={selectedIndex > 0}
        canMoveDown={selectedIndex < clips.length - 1}
        onRemove={() => removeClip(selected.id)}
        onClose={isMobile ? () => setEditorOpen(false) : undefined}
      />
    ) : null;

  const notices = (
    <div className="notices">
      {bursts.length > 0 && clips.length > 0 && !loadingCount && history.size === 0 && (
        <div className="notice warn" role="status">
          <span>
            Snapchat-historikken er indlæst, men ingen af klippene passer i tid med en sendt video, så de kan ikke sorteres efter
            samtale. Historikken skal være fra samme udtræk som klippene.
          </span>
        </div>
      )}
      {zipStatus && step !== 'import' && (
        <div className="notice" role="status">
          <span>
            <span className="spinner" aria-hidden /> {zipStatus}
          </span>
        </div>
      )}
      {importNotes.length > 0 && !zipStatus && (
        <div className="notice">
          <span>{importNotes.join(' · ')}</span>
          <button className="text-btn" onClick={() => setImportNotes([])}>
            Luk
          </button>
        </div>
      )}
      {undo && (
        <div className="notice">
          <span>
            <strong>{undo.label}</strong> er fjernet fra listen.
          </span>
          <span className="btn-row">
            <button className="btn small" onClick={undoRemove}>
              Fortryd
            </button>
            <button className="text-btn" onClick={() => setUndo(null)}>
              Luk
            </button>
          </span>
        </div>
      )}
      {update && !updateHidden && (update.status === 'ready' || update.status === 'available-portable') && (
        <div className="notice info update-notice">
          {update.status === 'ready' ? (
            <span>
              <strong>Ny udgave {update.version}</strong> er hentet. Den installeres, når du lukker Klipsamler.
            </span>
          ) : (
            <span>
              <strong>Ny udgave {update.version}</strong> er klar. Den bærbare udgave opdaterer ikke sig selv.
            </span>
          )}
          <span className="btn-row">
            {update.status === 'ready' ? (
              <button className="btn primary small" onClick={() => void native?.installUpdate()} disabled={running}>
                Genstart nu
              </button>
            ) : (
              <button className="btn primary small" onClick={() => void native?.openUpdatePage()}>
                Hent den
              </button>
            )}
            <button className="text-btn" onClick={() => setUpdateHidden(true)}>
              Senere
            </button>
          </span>
        </div>
      )}
      {seenNotice > 0 && clips.some((c) => c.seenBefore) && (
        <div className="notice info">
          <span>
            {clips.every((c) => c.seenBefore) ? (
              <>
                {clips.length === 1 ? 'Klippet' : <>Alle <strong>{clips.length}</strong> klip</>} er importeret før – der er ingen nye.
              </>
            ) : (
              <>
                <strong>{seenNotice}</strong> klip er importeret før. Vil du kun beholde de nye?
              </>
            )}
          </span>
          <span className="btn-row">
            {clips.some((c) => !c.seenBefore) && (
              <button className="btn primary small" onClick={removeSeen}>
                Fjern dem
              </button>
            )}
            <button className="text-btn" onClick={() => setSeenNotice(0)}>
              {clips.some((c) => !c.seenBefore) ? 'Behold' : 'OK'}
            </button>
          </span>
        </div>
      )}
      {importErrors.length > 0 && (
        <div className="notice warn">
          <span>
            {importErrors.length} {importErrors.length === 1 ? 'fil blev' : 'filer blev'} sprunget over: {importErrors.slice(0, 3).join(' · ')}
            {importErrors.length > 3 ? ' …' : ''}
          </span>
          <button className="text-btn" onClick={() => setImportErrors([])}>
            Luk
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div
      className={`app step-${step} ${fileDrag ? 'file-drag' : ''}`}
      onDragOver={(e) => {
        if (isFileDrag(e)) {
          e.preventDefault();
          setFileDrag(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.relatedTarget) setFileDrag(false);
      }}
      onDrop={(e) => {
        if (isFileDrag(e)) {
          e.preventDefault();
          setFileDrag(false);
          void addFiles(e.dataTransfer.files);
        }
      }}
    >
      <header className="topbar">
        <div className="brand">
          <Logo />
          <span>Klipsamler</span>
        </div>
        <nav className="stepper" aria-label="Trin">
          {STEPS.map(([s, label], i) => {
            const state = i < stepIndex ? 'done' : i === stepIndex ? 'current' : 'todo';
            return (
              <button
                key={s}
                className={`step ${state}`}
                onClick={() => canGo(s) && setStep(s)}
                disabled={!canGo(s) || state === 'current'}
                aria-current={state === 'current' ? 'step' : undefined}
              >
                <span className="step-num">{state === 'done' ? <Check /> : i + 1}</span>
                <span className="step-label">{label}</span>
              </button>
            );
          })}
        </nav>
        <div className="top-right">
          <span className="privacy">
            <Lock /> {native ? 'Alt sker på din computer' : 'Alt sker i din browser'}
          </span>
          <div className="menu-wrap">
            <button className="icon-btn" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-label="Indstillinger">
              <More />
              {anyManualOrder && <span className="dot" aria-hidden />}
            </button>
            {menuOpen && (
              <div className="menu" role="menu">
                <label>
                  Vis pause i listen, når der er over
                  <span className="inline-field">
                    <input type="number" min={1} max={1440} value={thresholdMin} onChange={(e) => setThresholdMin(Math.max(1, Number(e.target.value) || 1))} />
                    min
                  </span>
                </label>
                <button className="btn" onClick={() => setClips((cs) => arrange(cs))} disabled={clips.length < 2}>
                  Sortér efter tid igen{anyManualOrder ? ' •' : ''}
                </button>
                <hr />
                <button className="text-btn" onClick={forgetHistory}>
                  Glem importhistorik og gemte rettelser
                </button>
                {clips.length > 0 && (
                  <button className="text-btn danger" onClick={() => { setMenuOpen(false); clearAll(); }} disabled={running}>
                    Ryd alle klip
                  </button>
                )}
                {update && (
                  <p className="muted small">
                    Klipsamler {update.current}
                    {update.status === 'downloading' && ` · henter ${update.version ?? 'ny udgave'}${update.percent != null ? ` (${update.percent} %)` : ''}`}
                    {update.status === 'ready' && ` · ${update.version} installeres ved lukning`}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={['video/*', ...VIDEO_EXTENSIONS.map((e) => `.${e}`), '.zip', 'application/zip', '.json', '.html', '.htm'].join(',')}
          hidden
          onChange={(e) => {
            if (e.target.files) void addFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </header>

      {step === 'import' && (
        <>
          {notices}
          <ImportStep isTouch={isTouch} onPick={openFiles} busy={zipStatus} existing={clips.length} onContinue={() => setStep('review')} />
        </>
      )}

      {step === 'review' && (
        <div className="studio">
          <Sidebar
            heading="Optagelser"
            onAdd={openFiles}
            conversations={isMobile ? [] : conversations}
            conversation={activeConversation}
            onConversation={(c) => setConversation(c)}
            summary={summary}
            items={visibleItems}
            activeKey={activeEntry?.key ?? null}
            onSelect={(e) => setSelectedId(e.clips[0].id)}
            datePref={datePref}
            separated={visibleSeparated}
            selectedId={selectedId}
            onSelectClip={(id) => setSelectedId(id)}
            onUnseparate={() => setSinglesMode('included')}
            ask={isMobile ? null : ask}
            loading={loadingCount ? { done: clips.length - loadingCount, total: clips.length } : null}
            unsure={unsure}
            filter={activeFilter}
            pick={pick}
            onPick={setPick}
            pickCounts={pickCounts}
            onToggle={toggleEntry}
            onRemove={removeEntry}
            onCheckVisible={checkVisible}
            visibleCount={navList.length}
            visibleChecked={navList.filter(isChecked).length}
            counts={counts}
            onFilter={setFilter}
          />
          <main className="studio-main">
            {notices}
            {isMobile && conversations.length > 0 && (
              // På telefonen står sidepanelet under afspilleren; samtalevalget skal kunne ses med det samme.
              <label className="conv-select conv-top">
                <span className="muted small">Samtale</span>
                <select value={activeConversation ?? ''} onChange={(e) => setConversation(e.target.value || null)}>
                  <option value="">Alle samtaler ({clips.length})</option>
                  {conversations.map(([name, n]) => (
                    <option key={name} value={name}>
                      {name} ({n})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {isMobile && ask && <AskCard {...ask} />}
            {activeEntry && (
              <Player
                key={activeEntry.key}
                api={playerApi}
                clips={activeClips}
                currentId={selectedId}
                onCurrentChange={setSelectedId}
                joinAt={
                  !isSeparatedActive
                    ? (i) => ({ linked: isLinked(activeClips[i - 1], activeClips[i]), toggle: () => setLinked(activeClips[i - 1], activeClips[i], false) })
                    : undefined
                }
                width={frame.w}
                height={frame.h}
                fill={settings.fit === 'fill'}
                title={
                  <span className="rec-nav">
                    <button className="round small" onClick={() => goEntry(-1)} disabled={navIndex <= 0} aria-label="Forrige optagelse" title="Forrige optagelse (↑)">
                      <ChevronLeft />
                    </button>
                    <button className="round small" onClick={() => goEntry(1)} disabled={navIndex < 0 || navIndex >= navList.length - 1} aria-label="Næste optagelse" title="Næste optagelse (↓)">
                      <ChevronRight />
                    </button>
                    <TitleEdit
                      key={activeEntry.key}
                      value={activeEntry.fallback ? activeEntry.label : ''}
                      fallback={activeEntry.fallback ?? activeEntry.label}
                      onSave={(v) => rename(activeEntry, v)}
                    />
                    {navList.length > 1 && navIndex >= 0 && (
                      <span className="muted small nav-pos">
                        {navIndex + 1} af {navList.length}
                      </span>
                    )}
                  </span>
                }
                subtitle={
                  <>
                    {shortDay.format(activeMs)} · {fmtTime(activeMs)}
                    {!sameDay(activeMs, timeOf(activeClips[activeClips.length - 1])) ? ' →' : ''} · {activeClips.length} klip ·{' '}
                    {formatDuration(activeDur)}
                  </>
                }
                actions={
                  <>
                    <label className="pill-toggle">
                      <input
                        type="checkbox"
                        className="switch"
                        checked={activeAll}
                        onChange={() => setIncluded(new Set(activeClips.map((c) => c.id)), !activeAll)}
                      />
                      Med i eksporten
                    </label>
                    {!isSeparatedActive && activeClips.length > 1 && (
                      <button
                        className="btn small"
                        disabled={!activeIncluded.length || running}
                        onClick={() => {
                          setExportScope({
                            ids: activeClips.map((c) => c.id),
                            label: `${activeEntry.label} (${shortDay.format(activeMs)})`,
                            title: activeEntry.fallback ? activeEntry.label : undefined,
                          });
                          setStep('export');
                        }}
                      >
                        Eksportér kun denne
                      </button>
                    )}
                  </>
                }
                footer={
                  <>
                    <span className="legend muted small">
                      {activeClips.length > 1 && !isMobile && (
                        <>
                          <span className="join on static" aria-hidden>
                            <Check size={10} />
                          </span>
                          Glidende overgang · klik på den for at dele op
                        </>
                      )}
                    </span>
                    {!isMobile && (
                      <button className="btn primary" onClick={() => setStep('export')}>
                        Videre til eksport <Arrow />
                      </button>
                    )}
                  </>
                }
              />
            )}
          </main>
          {isMobile && (
            <div className="mobile-bar">
              <button className="btn big" onClick={() => setEditorOpen(true)} disabled={!inspector}>
                <Scissors /> Ret klip
              </button>
              <button className="btn primary big" onClick={() => setStep('export')}>
                Videre til eksport <Arrow />
              </button>
            </div>
          )}
          {(!isMobile || editorOpen) && inspector && (
            <aside className={isMobile ? 'sheet' : 'inspector-col'} role={isMobile ? 'dialog' : undefined} aria-modal={isMobile || undefined}>
              {inspector}
            </aside>
          )}
          {isMobile && editorOpen && <div className="sheet-backdrop" onClick={() => setEditorOpen(false)} />}
        </div>
      )}

      {step === 'export' && (
        <>
          {notices}
          <ExportStep
            main={exportMain}
            mainLabel={mainLabel}
            scoped={!!exportScope || !!activeConversation}
            outputMode={exportScope || exportGroups.length < 2 ? null : outputMode}
            onOutputMode={setOutputMode}
            groupCount={exportGroups.length}
            encodeDur={encodeDur}
            fastCount={fastCount}
            onClearScope={exportScope ? () => setExportScope(null) : undefined}
            singles={exportSingles}
            description={exportDescription}
            settings={settings}
            onSettings={setSettings}
            pending={!!loadingCount}
            running={running}
            phase={phase}
            progress={progress}
            error={exportError}
            results={results}
            log={log}
            isMobile={isTouch}
            onStart={() => void runExport()}
            onCancel={() => abortRef.current?.abort()}
            onBack={() => setStep('review')}
            onReset={clearResults}
          />
        </>
      )}

      {fileDrag && (
        <div className="drop-overlay" aria-hidden>
          <div>
            <Plus size={28} /> Slip for at tilføje klip
          </div>
        </div>
      )}
    </div>
  );
}
