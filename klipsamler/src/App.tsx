import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { Clip, DatePreference, ExportProgress, ExportSettings, GroupMode } from './types';
import { clipDate, fmtDay, fmtTime, formatDuration, formatGap, sameDay, trimmedDuration } from './lib/format';
import { dateFromFilename, looksLikeVideo, probeInBrowser, readMp4Info, VIDEO_EXTENSIONS } from './lib/metadata';
import { createZip, extractVideosFromZip, isZip } from './lib/zip';
import { forgetAll, remember, seenBefore } from './lib/history';
import { CancelledError, exportVideo, probeWithFFmpeg, setGlobalLogListener, targetSize } from './lib/engine';
import { ClipCard } from './components/ClipCard';
import { SequencePreview } from './components/SequencePreview';
import { keepScreenOn } from './lib/wakelock';
import { arrangeByRecording, continuityScore, findLinks, isSurelyAlone } from './lib/continuity';
import { TrimEditor } from './components/TrimEditor';
import { ExportPanel, type ExportResult } from './components/ExportPanel';

let idCounter = 0;
const newId = () => `c${Date.now().toString(36)}${(idCounter++).toString(36)}`;

const DEFAULT_SETTINGS: ExportSettings = { shortSide: 'auto', orientation: 'auto', fit: 'fill', fps: 30, crf: 23, preset: 'veryfast' };
// Telefoner er langsommere: vælg en hurtigere x264-indstilling som udgangspunkt.
const MOBILE_SETTINGS: ExportSettings = { ...DEFAULT_SETTINGS, preset: 'superfast' };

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

type Row =
  | { kind: 'section'; key: string; index: number; label: string; clips: Clip[] }
  | { kind: 'gap'; key: string; ms: number }
  | { kind: 'singles'; key: string; clips: Clip[] }
  | { kind: 'clip'; key: string; clip: Clip; position: number; single: Single };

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

export default function App() {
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
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; where: 'before' | 'after' } | null>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const isMobile = useMediaQuery('(max-width: 760px)');
  const isTouch = useMediaQuery('(pointer: coarse)');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  /** Åben forhåndsvisning: ids = null betyder hele samlingen, ellers kun de klip (en sektion). */
  const [preview, setPreview] = useState<{ ids: string[] | null; label: string; sectionIndex?: number } | null>(null);
  const [importNotes, setImportNotes] = useState<string[]>([]);
  const [zipStatus, setZipStatus] = useState<string | null>(null);
  const [seenNotice, setSeenNotice] = useState(0);

  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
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

  // Luk ⚙-menuen, når man trykker uden for topbaren.
  useEffect(() => {
    if (!settingsOpen) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.topbar')) setSettingsOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [settingsOpen]);

  // Lås baggrunden, mens trim-vinduet er åbent på telefonen.
  useEffect(() => {
    const open = isMobile && editorOpen && !!selectedId;
    document.body.classList.toggle('sheet-open', open);
    return () => document.body.classList.remove('sheet-open');
  }, [isMobile, editorOpen, selectedId]);

  // Advar før man lukker fanen og mister sit arbejde.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (clipsRef.current.length || running) e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [running]);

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
      setSelectedId((id) => id ?? newClips[0]?.id ?? null);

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

  const moveTo = (id: string, targetId: string, where: 'before' | 'after') => {
    if (id === targetId) return;
    setClips((cs) => {
      const moving = cs.find((c) => c.id === id);
      if (!moving) return cs;
      const rest = cs.filter((c) => c.id !== id);
      let idx = rest.findIndex((c) => c.id === targetId);
      if (idx < 0) return cs;
      if (where === 'after') idx++;
      rest.splice(idx, 0, moving);
      return rest;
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

  const rows = useMemo(() => {
    const out: Row[] = [];
    let position = 0;
    let recordingNo = 0;
    let lastVisible: Clip | null = null;
    const pushGap = (c: Clip) => {
      if (!lastVisible) return;
      const gap = clipDate(c, datePref).ms - clipDate(lastVisible, datePref).ms;
      if (gap > thresholdMs || gap < 0) out.push({ kind: 'gap', key: `g${c.id}`, ms: gap });
    };
    sections.forEach((sec, si) => {
      const single: Single = groupMode === 'recording' && sec.length === 1 && singleKind(sec[0]);
      if (separated?.has(sec[0].id)) return; // vises samlet nederst
      // Pausen mellem to sektioner vises før den nye sektions overskrift.
      pushGap(sec[0]);
      if (groupMode !== 'none' && !single) {
        const label = groupMode === 'recording' ? `Optagelse ${++recordingNo}` : `Sektion ${si + 1}`;
        out.push({ kind: 'section', key: `s${si}-${sec[0].id}`, index: si, label, clips: sec });
      }
      sec.forEach((c, ci) => {
        if (ci > 0) pushGap(c);
        out.push({ kind: 'clip', key: c.id, clip: c, position: ++position, single });
        lastVisible = c;
      });
    });
    if (separated && sureSingles.length) {
      out.push({ kind: 'singles', key: 'singles', clips: sureSingles });
      for (const c of sureSingles) out.push({ kind: 'clip', key: c.id, clip: c, position: ++position, single: 'sure' });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections, groupMode, datePref, thresholdMs, separated, sureSingles]);

  const setIncluded = (ids: Set<string>, included: boolean) =>
    setClips((cs) => cs.map((c) => (ids.has(c.id) && c.status !== 'error' ? { ...c, included } : c)));

  // ---------- Eksport ----------
  const runExport = async (subset: Clip[] | null, label: string) => {
    const list = (subset ?? mainClips).filter((c) => c.included && c.status !== 'error' && c.status !== 'loading');
    if (!list.length) return;
    abortRef.current = new AbortController();
    setRunning(true);
    const wake = await keepScreenOn();
    let wentToBackground = false;
    const onVisibility = () => {
      if (document.hidden) wentToBackground = true;
      else void wake.reacquire();
    };
    document.addEventListener('visibilitychange', onVisibility);
    setExportError(null);
    setLog([]);
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    try {
      const blob = await exportVideo({
        clips: list,
        settings,
        onProgress: setProgress,
        signal: abortRef.current.signal,
      });
      const first = clipDate(list[0], datePref).ms;
      const stamp = new Date(first).toISOString().slice(0, 10);
      setResult({
        blob,
        url: URL.createObjectURL(blob),
        size: blob.size,
        fileName: `samlet-${stamp}${subset ? '-sektion' : ''}.mp4`,
        label,
        clipCount: list.length,
      });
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
      }
    } finally {
      document.removeEventListener('visibilitychange', onVisibility);
      wake.release();
      setRunning(false);
      abortRef.current = null;
    }
  };

  /** Eksporterer hvert klip som sin egen video. Utrimmede klip bruges som de er (hurtigt og uden kvalitetstab). */
  const runSeparate = async (subset: Clip[]) => {
    const list = subset.filter((c) => c.included && c.status !== 'error' && c.status !== 'loading');
    if (!list.length) return;
    abortRef.current = new AbortController();
    const signal = abortRef.current.signal;
    setRunning(true);
    const wake = await keepScreenOn();
    setExportError(null);
    setLog([]);
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    try {
      const files: File[] = [];
      const used = new Set<string>();
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (signal.aborted) throw new CancelledError();
        const trimmed = c.trimStart > 0.0005 || c.trimEnd != null;
        const step = (r: number, message: string) =>
          setProgress({ ratio: (i + r) / list.length, step: 'encoding', message: `Klip ${i + 1} af ${list.length}: ${message}` });
        let blob: Blob = c.file;
        let ext = c.name.match(/\.[a-z0-9]{2,4}$/i)?.[0].toLowerCase() ?? '.mp4';
        if (trimmed) {
          blob = await exportVideo({
            clips: [c],
            settings,
            signal,
            onProgress: (p) => step(p.ratio, p.message),
          });
          ext = '.mp4';
        } else step(1, 'bruges som det er');
        const ms = clipDate(c, datePref).ms;
        const d = new Date(ms);
        const pad = (n: number) => String(n).padStart(2, '0');
        const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
        let name = base + ext;
        for (let n = 2; used.has(name); n++) name = `${base}-${n}${ext}`;
        used.add(name);
        files.push(new File([blob], name, { type: blob.type || 'video/mp4', lastModified: ms }));
      }
      setProgress({ ratio: 0.99, step: 'joining', message: 'Pakker filerne…' });
      const out =
        files.length === 1 ? files[0] : await createZip(files.map((f) => ({ name: f.name, blob: f, mtime: f.lastModified })));
      const stamp = new Date(clipDate(list[0], datePref).ms).toISOString().slice(0, 10);
      setProgress({ ratio: 1, step: 'done', message: 'Færdig' });
      setResult({
        blob: out,
        url: URL.createObjectURL(out),
        size: out.size,
        fileName: files.length === 1 ? files[0].name : `enkeltklip-${stamp}.zip`,
        label: 'Enkeltklip hver for sig',
        clipCount: files.length,
        files: files.length > 1 ? files : undefined,
      });
    } catch (err) {
      setProgress(null);
      if (!(err instanceof CancelledError)) setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      wake.release();
      setRunning(false);
      abortRef.current = null;
    }
  };

  // ---------- Drag-and-drop ----------
  const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

  const onCardDragOver = (e: DragEvent, id: string) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const where = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (dropTarget?.id !== id || dropTarget.where !== where) setDropTarget({ id, where });
  };

  // Flyt klip med fingeren: hold på ⋮⋮-håndtaget og træk (HTML5 drag-and-drop virker ikke med touch).
  const startTouchDrag = (e: ReactPointerEvent, id: string) => {
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();
    setDragId(id);
    let target: { id: string; where: 'before' | 'after' } | null = null;
    let x = e.clientX;
    let y = e.clientY;
    const find = () => {
      const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-clip-id]');
      const tid = el?.dataset.clipId;
      if (!el || !tid || tid === id) return;
      const r = el.getBoundingClientRect();
      const where = y < r.top + r.height / 2 ? 'before' : 'after';
      if (target?.id !== tid || target.where !== where) {
        target = { id: tid, where };
        setDropTarget(target);
      }
    };
    // Rul automatisk, når fingeren er tæt på kanten af skærmen.
    let raf = 0;
    const loop = () => {
      const edge = 90;
      if (y < edge) window.scrollBy(0, -Math.ceil((edge - y) / 6));
      else if (y > window.innerHeight - edge) window.scrollBy(0, Math.ceil((y - window.innerHeight + edge) / 6));
      find();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const move = (ev: PointerEvent) => {
      x = ev.clientX;
      y = ev.clientY;
      ev.preventDefault();
    };
    const end = (ev: PointerEvent) => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (ev.type === 'pointerup' && target) moveTo(id, target.id, target.where);
      setDragId(null);
      setDropTarget(null);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const previewClips = useMemo(() => {
    const ids = preview?.ids ? new Set(preview.ids) : null;
    return (ids ? clips : mainClips).filter(
      (c) => c.included && c.status !== 'error' && c.status !== 'loading' && (!ids || ids.has(c.id)),
    );
  }, [clips, mainClips, preview]);
  const previewSize = targetSize(previewClips, settings);

  const selectedIndex = clips.findIndex((c) => c.id === selectedId);
  const selected = selectedIndex >= 0 ? clips[selectedIndex] : null;
  const includedCount = clips.filter((c) => c.included).length;
  const anyManualOrder = useMemo(() => {
    for (let i = 1; i < clips.length; i++)
      if (clipDate(clips[i], datePref).ms < clipDate(clips[i - 1], datePref).ms) return true;
    return false;
  }, [clips, datePref]);

  return (
    <div
      className={`app ${fileDrag ? 'file-drag' : ''}`}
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
          <span className="logo">🎬</span>
          <div>
            <h1>Klipsamler</h1>
            <p className="muted small tagline">Alt foregår lokalt i din browser – intet bliver uploadet.</p>
          </div>
        </div>
        <div className="toolbar">
          <button className="primary" onClick={() => fileInput.current?.click()}>
            + Tilføj{isMobile ? '' : ' klip'}
          </button>
          <button
            className={`settings-toggle ${settingsOpen ? 'on' : ''}`}
            onClick={() => setSettingsOpen((o) => !o)}
            aria-expanded={settingsOpen}
            aria-label="Indstillinger for sortering og opdeling"
          >
            ⚙{anyManualOrder ? ' •' : ''}
          </button>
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
          <div className={`settings ${settingsOpen ? 'open' : ''}`}>
          <label>
            Tidsgab over
            <input
              type="number"
              min={1}
              max={1440}
              value={thresholdMin}
              onChange={(e) => setThresholdMin(Math.max(1, Number(e.target.value) || 1))}
              className="narrow"
            />
            min
          </label>
          <div className="chips" role="group" aria-label="Tærskel-forvalg">
            {[5, 15, 60].map((m) => (
              <button key={m} className={thresholdMin === m ? 'chip on' : 'chip'} onClick={() => setThresholdMin(m)}>
                {m < 60 ? `${m} min` : '1 t'}
              </button>
            ))}
          </div>
          <label>
            Opdel i
            <select
              value={groupMode}
              onChange={(e) => {
                const mode = e.target.value as GroupMode;
                setGroupMode(mode);
                if (mode === 'recording') setClips((cs) => arrange(cs));
              }}
            >
              <option value="recording">Sammenhængende optagelser</option>
              <option value="gap">Sektioner ved tidsgab</option>
              <option value="day">Dage</option>
              <option value="none">Ingen opdeling</option>
            </select>
          </label>
          <label>
            Tidsstempel
            <select value={datePref} onChange={(e) => setDatePref(e.target.value as DatePreference)}>
              <option value="auto">Automatisk</option>
              <option value="metadata">Videometadata</option>
              <option value="filename">Filnavn</option>
              <option value="modified">Fil ændret</option>
            </select>
          </label>
          <button
            onClick={() => setClips((cs) => (groupMode === 'recording' ? arrange(cs) : sortChronologically(cs)))}
            disabled={clips.length < 2}
          >
            ⇅ Sortér kronologisk{anyManualOrder ? ' •' : ''}
          </button>
          <label className="check">
            <input type="checkbox" checked={autoSort} onChange={(e) => setAutoSort(e.target.checked)} /> Sortér ved import
          </label>
          <button className="link" onClick={forgetHistory} title="Glem hvilke klip der er importeret i tidligere sessioner">
            Glem importhistorik
          </button>
          {clips.length > 0 && (
            <button className="link danger" onClick={clearAll} disabled={running}>
              Ryd alt
            </button>
          )}
          </div>
        </div>
      </header>

      {zipStatus && (
        <div className="notice banner" role="status">
          <span>
            <span className="spinner inline" aria-hidden /> {zipStatus}
          </span>
        </div>
      )}
      {importNotes.length > 0 && !zipStatus && (
        <div className="notice banner">
          <span>📦 {importNotes.join(' · ')}</span>
          <button className="link" onClick={() => setImportNotes([])}>
            Luk
          </button>
        </div>
      )}
      {groupMode === 'recording' &&
        singlesMode === 'ask' &&
        sureSingles.length > 0 &&
        !clips.some((c) => c.status === 'loading') && (
          <div className="notice info banner singles-ask" role="alertdialog" aria-label="Enkeltklip">
            <span>
              <strong>
                {sureSingles.length} {sureSingles.length === 1 ? 'klip hænger' : 'klip hænger'}
              </strong>{' '}
              med sikkerhed ikke sammen med andre klip. Vil du samle {sureSingles.length === 1 ? 'det' : 'dem'} i en
              eksport for sig, hvor hvert klip bliver sin egen video?
            </span>
            <span className="banner-actions">
              <button className="small-btn primary" onClick={() => setSinglesMode('separate')}>
                Ja, hver for sig
              </button>
              <button className="small-btn" onClick={() => setSinglesMode('included')}>
                Nej, med i den samlede video
              </button>
            </span>
          </div>
        )}

      {seenNotice > 0 && clips.some((c) => c.seenBefore) && (
        <div className="notice info banner">
          <span>
            <strong>{seenNotice}</strong> klip er importeret før (markeret med
            "set før"). Vil du kun se de nye?
          </span>
          <span className="banner-actions">
            <button className="small-btn primary" onClick={removeSeen}>
              Fjern dem fra listen
            </button>
            <button className="link" onClick={() => setSeenNotice(0)}>
              Behold
            </button>
          </span>
        </div>
      )}
      {importErrors.length > 0 && (
        <div className="notice warn banner">
          <span>
            {importErrors.length} fil(er) blev sprunget over: {importErrors.slice(0, 4).join(' · ')}
            {importErrors.length > 4 ? ' …' : ''}
          </span>
          <button className="link" onClick={() => setImportErrors([])}>
            Luk
          </button>
        </div>
      )}

      {clips.length === 0 ? (
        <main className="empty">
          <div className="dropzone" onClick={() => fileInput.current?.click()} role="button" tabIndex={0}>
            <div className="dropzone-icon">⬇</div>
            <h2>{isTouch ? 'Tryk for at vælge videoklip' : 'Træk dine videoklip herind'}</h2>
            <p>eller klik for at vælge filer (.mp4, .mov m.fl.) – du kan vælge mange på én gang.</p>
            <p className="muted">
              📦 Du kan også trække <strong>ZIP-filen fra Snapchats "Download my data"</strong> direkte herind –
              videoerne pakkes ud lokalt, og klip du har importeret før bliver markeret.
            </p>
            <ol className="steps muted">
              <li>Klippene sorteres efter optagelsestid, og pauser markeres.</li>
              <li>Tjek, sortér, fravælg og trim hvert klip.</li>
              <li>Saml dem til én MP4 – uden at noget forlader din computer.</li>
            </ol>
          </div>
        </main>
      ) : (
        <main className="workspace">
          <section className="list-col" aria-label="Klip">
            <div className="list-head">
              <span>
                <strong>{clips.length}</strong> klip · <strong>{includedCount}</strong> med ·{' '}
                {formatDuration(clips.filter((c) => c.included).reduce((a, c) => a + trimmedDuration(c), 0))}
                {groupMode === 'recording'
                  ? ` · ${sections.length - singles.length} optagelser · ${singles.length} enkeltklip` +
                    (singles.length > sureSingles.length ? ` (${singles.length - sureSingles.length} usikre)` : '')
                  : groupMode !== 'none' && ` · ${sections.length} ${sections.length === 1 ? 'sektion' : 'sektioner'}`}
              </span>
              <span className="muted small">Træk i kortene eller brug ▲▼ for at ændre rækkefølgen</span>
            </div>
            <ul className="clip-list">
              {rows.map((row) => {
                if (row.kind === 'section') {
                  const secClips = row.clips;
                  const inc = secClips.filter((c) => c.included);
                  const a = clipDate(secClips[0], datePref).ms;
                  const b = clipDate(secClips[secClips.length - 1], datePref).ms;
                  const ids = new Set(secClips.map((c) => c.id));
                  return (
                    <li key={row.key} className="section-head">
                      <div>
                        <strong>{row.label}</strong> · {fmtDay(a)}
                        <div className="muted small">
                          {fmtTime(a)}
                          {!sameDay(a, b) ? ` – ${fmtDay(b)} ${fmtTime(b)}` : ` – ${fmtTime(b)}`} · {inc.length}/
                          {secClips.length} klip med · {formatDuration(inc.reduce((s, c) => s + trimmedDuration(c), 0))}
                        </div>
                      </div>
                      <div className="section-actions">
                        <button
                          className="small-btn primary"
                          disabled={!inc.some((c) => c.status !== 'loading' && c.status !== 'error')}
                          onClick={() =>
                            setPreview({
                              ids: secClips.map((c) => c.id),
                              label: `${row.label} · ${fmtDay(a)}`,
                              sectionIndex: row.index,
                            })
                          }
                          title="Afspil sektionens klip efter hinanden"
                        >
                          ▶ Se {groupMode === 'recording' ? 'optagelse' : 'sektion'}
                        </button>
                        <button className="link" onClick={() => setIncluded(ids, true)}>
                          Medtag alle
                        </button>
                        <button className="link" onClick={() => setIncluded(ids, false)}>
                          Fravælg alle
                        </button>
                        <button
                          className="small-btn"
                          disabled={running || !inc.length || secClips.some((c) => c.status === 'loading')}
                          onClick={() => void runExport(secClips, `${row.label} (${fmtDay(a)})`)}
                          title="Eksportér kun klippene i denne sektion"
                        >
                          Eksportér
                        </button>
                      </div>
                    </li>
                  );
                }
                if (row.kind === 'singles') {
                  const inc = row.clips.filter((c) => c.included && c.status !== 'error');
                  const ids = new Set(row.clips.map((c) => c.id));
                  return (
                    <li key={row.key} className="section-head singles-head">
                      <div>
                        <strong>Enkeltklip · hver for sig</strong>
                        <div className="muted small">
                          {inc.length}/{row.clips.length} klip med · bliver separate videoer i én download, ikke en del af
                          den samlede video
                        </div>
                      </div>
                      <div className="section-actions">
                        <button
                          className="small-btn primary"
                          disabled={running || !inc.length}
                          onClick={() => void runSeparate(row.clips)}
                          title="Hvert klip bliver sin egen videofil"
                        >
                          Eksportér {inc.length} hver for sig
                        </button>
                        <button className="link" onClick={() => setIncluded(ids, true)}>
                          Medtag alle
                        </button>
                        <button className="link" onClick={() => setIncluded(ids, false)}>
                          Fravælg alle
                        </button>
                        <button className="link" onClick={() => setSinglesMode('included')}>
                          Flyt til den samlede video
                        </button>
                      </div>
                    </li>
                  );
                }
                if (row.kind === 'gap') {
                  return (
                    <li key={row.key} className={`gap ${row.ms < 0 ? 'back' : ''}`} aria-label="Tidsgab">
                      <span>
                        {row.ms < 0
                          ? `↺ ${formatGap(row.ms)} tidligere end forrige klip (manuel rækkefølge)`
                          : `⏱ ${formatGap(row.ms)} pause`}
                      </span>
                    </li>
                  );
                }
                const c = row.clip;
                const idx = clips.indexOf(c);
                return (
                  <ClipCard
                    key={row.key}
                    clip={c}
                    position={row.position}
                    single={row.single}
                    selected={c.id === selectedId}
                    isFirst={idx === 0}
                    isLast={idx === clips.length - 1}
                    datePref={datePref}
                    dragOver={dropTarget?.id === c.id && dragId !== c.id ? dropTarget.where : null}
                    onSelect={() => {
                      setSelectedId(c.id);
                      if (isMobile) setEditorOpen(true);
                    }}
                    draggable={!isTouch}
                    dragging={dragId === c.id}
                    onHandlePointerDown={(e) => startTouchDrag(e, c.id)}
                    onToggle={() => updateClip(c.id, { included: !c.included })}
                    onMove={(d) => moveClip(c.id, d)}
                    onRemove={() => removeClip(c.id)}
                    onDragStart={(e) => {
                      setDragId(c.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', c.id);
                    }}
                    onDragOver={(e) => onCardDragOver(e, c.id)}
                    onDrop={(e) => {
                      if (!dragId) return;
                      e.preventDefault();
                      e.stopPropagation();
                      moveTo(dragId, c.id, dropTarget?.where ?? 'before');
                      setDragId(null);
                      setDropTarget(null);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setDropTarget(null);
                    }}
                  />
                );
              })}
            </ul>
            <button className="add-more" onClick={() => fileInput.current?.click()}>
              + Tilføj flere klip eller ZIP-filer (eller træk dem herind)
            </button>
          </section>

          <section className="side-col">
            {selected && (!isMobile || editorOpen) && (
              <div className={isMobile ? 'sheet' : 'editor-wrap'} role={isMobile ? 'dialog' : undefined} aria-modal={isMobile || undefined}>
              <TrimEditor
                link={
                  groupMode === 'recording' && selectedIndex > 0
                    ? {
                        linked: isLinked(clips[selectedIndex - 1], selected),
                        onChange: (v) => setLinked(clips[selectedIndex - 1], selected, v),
                      }
                    : undefined
                }
                onClose={isMobile ? () => setEditorOpen(false) : undefined}
                clip={selected}
                index={selectedIndex}
                count={clips.length}
                datePref={datePref}
                onChange={(patch) => updateClip(selected.id, patch)}
                onSelectOffset={(o) => {
                  const next = clips[selectedIndex + o];
                  if (next) setSelectedId(next.id);
                }}
              />
              </div>
            )}
            <ExportPanel
              clips={mainClips}
              isMobile={isTouch}
              settings={settings}
              onSettings={setSettings}
              progress={progress}
              running={running}
              error={exportError}
              result={result}
              log={log}
              onExport={() => void runExport(null, 'Hele samlingen')}
              onPreview={() => setPreview({ ids: null, label: 'Hele samlingen' })}
              onCancel={() => abortRef.current?.abort()}
              onDismissResult={() => {
                if (result) URL.revokeObjectURL(result.url);
                setResult(null);
                setProgress(null);
              }}
            />
          </section>
        </main>
      )}

      {preview && (
        <SequencePreview
          clips={previewClips}
          title={preview.label}
          width={previewSize.w}
          height={previewSize.h}
          fill={settings.fit === 'fill'}
          onClose={() => setPreview(null)}
          exportDisabled={running || clips.some((c) => c.status === 'loading' && (!preview.ids || preview.ids.includes(c.id)))}
          onExport={() => {
            const subset = preview.ids ? clips.filter((c) => preview.ids!.includes(c.id)) : null;
            const label = preview.ids ? preview.label : 'Hele samlingen';
            setPreview(null);
            void runExport(subset, label);
            requestAnimationFrame(() => document.querySelector('.export')?.scrollIntoView({ behavior: 'smooth' }));
          }}
          onEdit={(id) => {
            setPreview(null);
            setSelectedId(id);
            if (isMobile) setEditorOpen(true);
            else
              requestAnimationFrame(() =>
                document.querySelector(`[data-clip-id="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
              );
          }}
        />
      )}

      {fileDrag && (
        <div className="drop-overlay" aria-hidden>
          <div>Slip for at tilføje klip</div>
        </div>
      )}
    </div>
  );
}
