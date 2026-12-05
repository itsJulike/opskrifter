import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { Clip, DatePreference, ExportProgress, ExportSettings, GroupMode } from './types';
import { clipDate, fmtDay, fmtTime, formatDuration, sameDay, trimmedDuration } from './lib/format';
import { dateFromFilename, looksLikeVideo, probeInBrowser, readMp4Info, VIDEO_EXTENSIONS } from './lib/metadata';
import { createZip, extractVideosFromZip, isZip } from './lib/zip';
import { forgetAll, remember, seenBefore } from './lib/history';
import { CancelledError, exportVideo, probeWithFFmpeg, setGlobalLogListener, targetSize } from './lib/engine';
import { keepScreenOn } from './lib/wakelock';
import { arrangeByRecording, continuityScore, findLinks, isSurelyAlone } from './lib/continuity';
import { Player, type PlayerApi } from './components/Player';
import { Inspector } from './components/Inspector';
import { Sidebar, type Entry, type Filter, type SidebarItem } from './components/Sidebar';
import { ExportStep, type ExportPhase, type ExportResult } from './components/ExportStep';
import { ImportStep } from './components/ImportStep';
import { Arrow, Check, ChevronLeft, ChevronRight, Lock, Logo, More, Plus, Scissors } from './components/Icons';

let idCounter = 0;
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

/** 'sure' = hænger med sikkerhed ikke sammen med andre; 'unsure' = kunne ikke afgøres sikkert. */
type Single = 'sure' | 'unsure' | false;

/** Kør async-opgaver med begrænset samtidighed (for ikke at åbne 100 video-dekodere på én gang). */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      while (queue.length) await fn(queue.shift()!);
    }),
  );
}

const includable = (c: Clip) => c.included && c.status !== 'error' && c.status !== 'loading';
const stampOf = (ms: number) => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
};

const safeName = (t: string) => t.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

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
  const [groupMode, setGroupMode] = useState<GroupMode>('recording');
  const groupModeRef = useRef(groupMode);
  groupModeRef.current = groupMode;
  // Manuelle rettelser af "hænger sammen": nøgle = "forrigeId|id".
  const [joins, setJoins] = useState<Set<string>>(() => new Set());
  const [breaks, setBreaks] = useState<Set<string>>(() => new Set());
  /** Hvad brugeren har valgt for enkeltklip (klip der ikke hænger sammen med andre). */
  const [singlesMode, setSinglesMode] = useState<'ask' | 'separate' | 'included'>('ask');
  const [datePref, setDatePref] = useState<DatePreference>('auto');
  const [autoSort, setAutoSort] = useState(true);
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
  const [importNotes, setImportNotes] = useState<string[]>([]);
  const [zipStatus, setZipStatus] = useState<string | null>(null);
  const [seenNotice, setSeenNotice] = useState(0);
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
  }, [step]);

  const updateClip = useCallback((id: string, patch: Partial<Clip>) => {
    setClips((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }, []);

  const arrange = useCallback(
    (list: Clip[]) => {
      const timeOf = (c: Clip) => clipDate(c, datePref).ms;
      return arrangeByRecording(sortChronologically(list), findLinks(list, timeOf), timeOf);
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
      const all = dropped.filter((f) => !isZip(f));
      for (const zip of zips) {
        try {
          setZipStatus(`Læser ${zip.name}…`);
          const res = await extractVideosFromZip(zip, (done, total) =>
            setZipStatus(`Pakker videoer ud af ${zip.name}: ${done} af ${total}`),
          );
          res.videos.forEach((v) => sourceOf.set(v, zip.name));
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

      const files = all.filter(looksLikeVideo);
      skipped.push(...all.filter((f) => !looksLikeVideo(f)).map((f) => `${f.name}: ikke en videofil`));
      const existing = new Set(clipsRef.current.map((c) => `${c.name}|${c.size}|${c.file.lastModified}`));
      const fresh = files.filter((f) => {
        const key = `${f.name}|${f.size}|${f.lastModified}`;
        if (existing.has(key)) {
          skipped.push(`${f.name}: er allerede indlæst`);
          return false;
        }
        existing.add(key);
        return true;
      });
      setImportErrors(skipped);
      setImportNotes(notes);
      if (!fresh.length) return;

      // Trin 1 (hurtigt): tidsstempler, så listen kan sorteres med det samme.
      const newClips: Clip[] = await Promise.all(
        fresh.map(async (file) => {
          const dates: Clip['dates'] = { modified: file.lastModified };
          const mp4 = await readMp4Info(file);
          if (mp4.created != null) dates.metadata = mp4.created;
          const fromName = dateFromFilename(file.name, file.lastModified);
          if (fromName != null) dates.filename = fromName;
          return {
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
            included: true,
            trimStart: 0,
            trimEnd: null,
            seenBefore: seenBefore(file.name, file.size),
            source: sourceOf.get(file),
          } satisfies Clip;
        }),
      );
      remember(newClips);
      setSeenNotice(newClips.filter((c) => c.seenBefore).length);
      setClips((cs) => (autoSort ? sortChronologically([...cs, ...newClips]) : [...cs, ...newClips]));
      setStep('review');

      // Trin 2: varighed, opløsning og thumbnail (browser først, ellers FFmpeg).
      await pool(newClips, 3, async (clip) => {
        try {
          const info = await probeInBrowser(clip.url);
          updateClip(clip.id, { ...info, status: 'ready' });
        } catch {
          try {
            const info = await probeWithFFmpeg(clip.file);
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
      // Nu kendes billederne fra start og slut: saml dele af samme optagelse i rigtig rækkefølge.
      if (autoSort && groupModeRef.current === 'recording') setClips((cs) => arrange(cs));
      setSinglesMode('ask');
    },
    [autoSort, sortChronologically, updateClip, arrange],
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
      cs.filter((c) => c.seenBefore).forEach((c) => {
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
    if (!confirm('Glem hvilke klip der er importeret før? Næste gang regnes alle klip som nye.')) return;
    forgetAll();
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
  const links = useMemo(() => findLinks(clips, (c) => clipDate(c, datePref).ms), [clips, datePref]);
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
      let split = i === 0;
      if (prev) {
        const a = clipDate(prev, datePref).ms;
        const b = clipDate(c, datePref).ms;
        if (groupMode === 'recording') split = !isLinked(prev, c);
        else if (groupMode === 'gap') split = b - a > thresholdMs;
        else if (groupMode === 'day') split = !sameDay(a, b);
      }
      if (split) out.push([]);
      out[out.length - 1].push(c);
    });
    return out;
  }, [clips, datePref, groupMode, thresholdMs, isLinked]);

  const singles = useMemo(
    () => (groupMode === 'recording' ? sections.filter((s) => s.length === 1).map((s) => s[0]) : []),
    [sections, groupMode],
  );
  // Kun klip, vi er HELT sikre på står alene, tilbydes som separate videoer. Har brugeren selv
  // skilt klippet fra med "Fortsætter det forrige klip", regnes det også som sikkert.
  const sureSingleIds = useMemo(() => {
    const timeOf = (c: Clip) => clipDate(c, datePref).ms;
    const manual = (id: string) => [...breaks].some((k) => k.split('|').includes(id));
    return new Set(singles.filter((c) => manual(c.id) || isSurelyAlone(c, clips, timeOf)).map((c) => c.id));
  }, [singles, clips, datePref, breaks]);
  const sureSingles = useMemo(() => singles.filter((c) => sureSingleIds.has(c.id)), [singles, sureSingleIds]);
  const singleKind = (c: Clip): Single => (sureSingleIds.has(c.id) ? 'sure' : 'unsure');
  /** Klip, der eksporteres hver for sig og derfor ikke kommer med i den samlede video. */
  const separated = singlesMode === 'separate' ? sureSingleIds : null;
  const mainClips = useMemo(() => (separated ? clips.filter((c) => !separated.has(c.id)) : clips), [clips, separated]);
  const setIncluded = (ids: Set<string>, included: boolean) =>
    setClips((cs) => cs.map((c) => (ids.has(c.id) && c.status !== 'error' ? { ...c, included } : c)));

  // ---------- Sidepanel: optagelser, sektioner og pauser ----------
  const timeOf = useCallback((c: Clip) => clipDate(c, datePref).ms, [datePref]);
  const { sideItems, entries } = useMemo(() => {
    const items: SidebarItem[] = [];
    const list: Entry[] = [];
    let recNo = 0;
    let last: Clip | null = null;
    sections.forEach((sec, si) => {
      if (separated?.has(sec[0].id)) return;
      if (last) {
        const gap = timeOf(sec[0]) - timeOf(last);
        if (gap > thresholdMs) items.push({ type: 'gap', key: `g${sec[0].id}`, ms: gap });
      }
      const single = groupMode === 'recording' && sec.length === 1;
      const kind: Entry['kind'] =
        groupMode !== 'recording' ? 'section' : single ? (sureSingleIds.has(sec[0].id) ? 'single' : 'unsure') : 'recording';
      const label =
        kind === 'recording'
          ? `Optagelse ${++recNo}`
          : kind === 'section'
            ? groupMode === 'none'
              ? 'Alle klip'
              : groupMode === 'day'
                ? fmtDay(timeOf(sec[0])).replace(/^./, (ch) => ch.toUpperCase())
                : `Sektion ${si + 1}`
            : 'Enkeltklip';
      const named = sec[0].title?.trim();
      const entry: Entry = { key: sec[0].id, kind, label: named || label, fallback: named ? label : undefined, clips: sec };
      items.push({ type: 'entry', entry });
      list.push(entry);
      last = sec[sec.length - 1];
    });
    return { sideItems: items, entries: list };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections, separated, groupMode, thresholdMs, timeOf, sureSingleIds]);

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
  const showFilters = groupMode === 'recording';
  const activeFilter: Filter = showFilters ? filter : 'all';
  const counts: Record<Filter, number> = {
    all: entries.length + (separatedClips?.length ?? 0),
    recording: entries.filter((e) => e.kind === 'recording').length,
    single: entries.filter((e) => e.kind === 'single').length + (separatedClips?.length ?? 0),
    unsure: entries.filter((e) => e.kind === 'unsure').length,
  };
  const visibleItems: SidebarItem[] =
    activeFilter === 'all'
      ? sideItems
      : entries.filter((e) => e.kind === activeFilter).map((entry) => ({ type: 'entry', entry }));
  const showSeparated = activeFilter === 'all' || activeFilter === 'single';
  const navList: Entry[] = [
    ...visibleItems.flatMap((it) => (it.type === 'entry' ? [it.entry] : [])),
    ...(showSeparated && separatedClips ? separatedClips.map(sepEntry) : []),
  ];
  const navIndex = activeEntry ? navList.findIndex((e) => e.key === activeEntry.key) : -1;
  const goEntry = (delta: number) => {
    const next = navList[(navIndex < 0 ? (delta > 0 ? -1 : navList.length) : navIndex) + delta];
    if (next) setSelectedId(next.clips[0].id);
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
  const recordingsCount = entries.filter((e) => e.kind === 'recording').length;
  const unsure = groupMode === 'recording' ? singles.filter((c) => !sureSingleIds.has(c.id)) : [];
  const anyManualOrder = useMemo(() => {
    for (let i = 1; i < clips.length; i++) if (timeOf(clips[i]) < timeOf(clips[i - 1])) return true;
    return false;
  }, [clips, timeOf]);
  const mainIncluded = mainClips.filter((c) => c.included);
  const summary =
    groupMode === 'recording'
      ? `${recordingsCount} · ${formatDuration(mainIncluded.reduce((a, c) => a + trimmedDuration(c), 0))}`
      : `${entries.length} · ${formatDuration(mainIncluded.reduce((a, c) => a + trimmedDuration(c), 0))}`;

  // ---------- Eksport ----------
  const exportMain = useMemo(
    () => (exportScope ? clips.filter((c) => exportScope.ids.includes(c.id)) : mainClips).filter(includable),
    [clips, mainClips, exportScope],
  );
  const exportSingles = useMemo(() => (exportScope || !separated ? [] : sureSingles.filter(includable)), [exportScope, separated, sureSingles]);
  const exportDescription = (() => {
    const n = exportMain.length;
    if (exportScope || groupMode !== 'recording') return `${n} klip · én MP4`;
    const rec = entries.filter((e) => e.kind === 'recording' && e.clips.some(includable)).length;
    const loose = entries.filter((e) => e.kind !== 'recording' && e.clips.some(includable)).length;
    const parts = [rec && `${rec} ${rec === 1 ? 'optagelse' : 'optagelser'}`, loose && `${loose} enkeltklip`].filter(Boolean).join(' + ');
    return `${parts ? parts + ' · ' : ''}${n} klip · én MP4`;
  })();

  /** Hvert enkeltklip som sin egen fil. Utrimmede klip bruges som de er (hurtigt og uden kvalitetstab). */
  const buildSingles = async (list: Clip[], signal: AbortSignal): Promise<ExportResult> => {
    const files: File[] = [];
    const used = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (signal.aborted) throw new CancelledError();
      const trimmed = c.trimStart > 0.0005 || c.trimEnd != null;
      const report = (r: number, message: string) =>
        setProgress({ ratio: (i + r) / list.length, step: 'encoding', message: `Enkeltklip ${i + 1} af ${list.length}: ${message}` });
      let blob: Blob = c.file;
      let ext = c.name.match(/\.[a-z0-9]{2,4}$/i)?.[0].toLowerCase() ?? '.mp4';
      if (trimmed) {
        blob = await exportVideo({ clips: [c], settings, signal, onProgress: (pr) => report(pr.ratio, pr.message) });
        ext = '.mp4';
      } else report(1, 'bruges som det er');
      const ms = timeOf(c);
      const base = stampOf(ms) + (c.title?.trim() ? ` ${safeName(c.title)}` : '');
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
      fileName: files.length === 1 ? files[0].name : `enkeltklip-${stampOf(timeOf(list[0])).slice(0, 10)}.zip`,
      label: 'Enkeltklip hver for sig',
      clipCount: files.length,
      files: files.length > 1 ? files : undefined,
    };
  };

  const clearResults = () => {
    results.forEach((r) => URL.revokeObjectURL(r.url));
    setResults([]);
    setProgress(null);
    setPhase(null);
    setExportError(null);
  };

  const runExport = async () => {
    const mainList = exportMain;
    const singleList = exportSingles;
    if (!mainList.length && !singleList.length) return;
    clearResults();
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
      const out: ExportResult[] = [];
      if (mainList.length) {
        setPhase('main');
        const blob = await exportVideo({ clips: mainList, settings, onProgress: setProgress, signal });
        out.push({
          blob,
          url: URL.createObjectURL(blob),
          size: blob.size,
          fileName: exportScope?.title
            ? `${safeName(exportScope.title)}.mp4`
            : `samlet-${stampOf(timeOf(mainList[0])).slice(0, 10)}${exportScope ? '-optagelse' : ''}.mp4`,
          label: exportScope?.label ?? 'Hele samlingen',
          clipCount: mainList.length,
        });
      }
      if (singleList.length) {
        setPhase('singles');
        setProgress({ ratio: 0, step: 'encoding', message: 'Pakker enkeltklip…' });
        out.push(await buildSingles(singleList, signal));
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
  const activeAll = activeClips.length > 0 && activeClips.every((c) => c.included);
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
        onChange={(patch) => updateClip(selected.id, patch)}
        // Efter næste render, så afspilleren kender den nye trim.
        onPreview={(t, play) => requestAnimationFrame(() => playerApi.current?.seek(selected.id, t, play))}
        link={
          groupMode === 'recording' && selectedIndex > 0 && !isSeparatedActive
            ? { linked: isLinked(clips[selectedIndex - 1], selected), onChange: (v) => setLinked(clips[selectedIndex - 1], selected, v) }
            : undefined
        }
        single={groupMode === 'recording' && activeClips.length === 1 ? singleKind(selected) : false}
        onMove={(d) => moveClip(selected.id, d)}
        canMoveUp={selectedIndex > 0}
        canMoveDown={selectedIndex < clips.length - 1}
        onRemove={() => removeClip(selected.id)}
        onClose={isMobile ? () => setEditorOpen(false) : undefined}
      />
    ) : null;

  const notices = (
    <div className="notices">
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
      {seenNotice > 0 && clips.some((c) => c.seenBefore) && (
        <div className="notice info">
          <span>
            <strong>{seenNotice}</strong> klip er importeret før. Vil du kun beholde de nye?
          </span>
          <span className="btn-row">
            <button className="btn primary small" onClick={removeSeen}>
              Fjern dem
            </button>
            <button className="text-btn" onClick={() => setSeenNotice(0)}>
              Behold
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
            <Lock /> Alt sker i din browser
          </span>
          <div className="menu-wrap">
            <button className="icon-btn" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-label="Indstillinger">
              <More />
              {anyManualOrder && <span className="dot" aria-hidden />}
            </button>
            {menuOpen && (
              <div className="menu" role="menu">
                <button className="btn" onClick={() => { setMenuOpen(false); openFiles(); }}>
                  <Plus /> Tilføj flere klip
                </button>
                <label>
                  Opdel efter
                  <select
                    value={groupMode}
                    onChange={(e) => {
                      const mode = e.target.value as GroupMode;
                      setGroupMode(mode);
                      if (mode === 'recording') setClips((cs) => arrange(cs));
                    }}
                  >
                    <option value="recording">Sammenhængende optagelser</option>
                    <option value="gap">Pauser i tid</option>
                    <option value="day">Dage</option>
                    <option value="none">Ingen opdeling</option>
                  </select>
                </label>
                <label>
                  Vis pause, når der er over
                  <span className="inline-field">
                    <input type="number" min={1} max={1440} value={thresholdMin} onChange={(e) => setThresholdMin(Math.max(1, Number(e.target.value) || 1))} />
                    min
                  </span>
                </label>
                <label>
                  Tidsstempel fra
                  <select value={datePref} onChange={(e) => setDatePref(e.target.value as DatePreference)}>
                    <option value="auto">Automatisk</option>
                    <option value="metadata">Videometadata</option>
                    <option value="filename">Filnavn</option>
                    <option value="modified">Fil ændret</option>
                  </select>
                </label>
                <button
                  className="btn"
                  onClick={() => setClips((cs) => (groupMode === 'recording' ? arrange(cs) : sortChronologically(cs)))}
                  disabled={clips.length < 2}
                >
                  Sortér efter tid igen{anyManualOrder ? ' •' : ''}
                </button>
                <label className="check">
                  <input type="checkbox" checked={autoSort} onChange={(e) => setAutoSort(e.target.checked)} /> Sortér ved import
                </label>
                <hr />
                <button className="text-btn" onClick={forgetHistory}>
                  Glem importhistorik
                </button>
                {clips.length > 0 && (
                  <button className="text-btn danger" onClick={() => { setMenuOpen(false); clearAll(); }} disabled={running}>
                    Ryd alle klip
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={['video/*', ...VIDEO_EXTENSIONS.map((e) => `.${e}`), '.zip', 'application/zip'].join(',')}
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
            heading={groupMode === 'recording' ? 'Optagelser' : groupMode === 'day' ? 'Dage' : 'Sektioner'}
            summary={summary}
            items={visibleItems}
            activeKey={activeEntry?.key ?? null}
            onSelect={(e) => setSelectedId(e.clips[0].id)}
            datePref={datePref}
            separated={showSeparated ? separatedClips : null}
            selectedId={selectedId}
            onSelectClip={(id) => setSelectedId(id)}
            onUnseparate={() => setSinglesMode('included')}
            ask={
              groupMode === 'recording' && singlesMode === 'ask' && sureSingles.length > 0 && !loadingCount
                ? { count: sureSingles.length, onYes: () => setSinglesMode('separate'), onNo: () => setSinglesMode('included') }
                : null
            }
            loading={loadingCount ? { done: clips.length - loadingCount, total: clips.length } : null}
            unsure={unsure}
            filter={showFilters ? activeFilter : null}
            counts={counts}
            onFilter={setFilter}
          />
          <div className="studio-main">
            {notices}
            {activeEntry && (
              <Player
                key={activeEntry.key}
                api={playerApi}
                clips={activeClips}
                currentId={selectedId}
                onCurrentChange={setSelectedId}
                joinAt={
                  groupMode === 'recording' && !isSeparatedActive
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
                      Med i videoen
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
                      {groupMode === 'recording' && activeClips.length > 1 && !isMobile && (
                        <>
                          <span className="join on static" aria-hidden>
                            <Check size={10} />
                          </span>
                          Glidende overgang · klik på den for at dele op
                        </>
                      )}
                    </span>
                    <span className="btn-row">
                      {isMobile && (
                        <button className="btn" onClick={() => setEditorOpen(true)}>
                          <Scissors /> Ret klip
                        </button>
                      )}
                      <button className="btn primary" onClick={() => { setExportScope(null); setStep('export'); }} disabled={running && false}>
                        Videre til eksport <Arrow />
                      </button>
                    </span>
                  </>
                }
              />
            )}
          </div>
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
            mainLabel={exportScope?.label ?? 'Samlet video'}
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
