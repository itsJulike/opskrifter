import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { Clip, DatePreference, ExportProgress, ExportSettings, GroupMode } from './types';
import { clipDate, fmtDay, fmtTime, formatDuration, formatGap, sameDay, trimmedDuration } from './lib/format';
import { dateFromFilename, looksLikeVideo, probeInBrowser, readMp4Info, VIDEO_EXTENSIONS } from './lib/metadata';
import { extractVideosFromZip, isZip } from './lib/zip';
import { forgetAll, remember, seenBefore } from './lib/history';
import { CancelledError, exportVideo, probeWithFFmpeg, setGlobalLogListener, targetSize } from './lib/engine';
import { ClipCard } from './components/ClipCard';
import { SequencePreview } from './components/SequencePreview';
import { keepScreenOn } from './lib/wakelock';
import { TrimEditor } from './components/TrimEditor';
import { ExportPanel, type ExportResult } from './components/ExportPanel';

let idCounter = 0;
const newId = () => `c${Date.now().toString(36)}${(idCounter++).toString(36)}`;

const DEFAULT_SETTINGS: ExportSettings = { shortSide: 'auto', orientation: 'auto', fps: 30, crf: 23, preset: 'veryfast' };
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
  | { kind: 'section'; key: string; index: number; clips: Clip[] }
  | { kind: 'gap'; key: string; ms: number }
  | { kind: 'clip'; key: string; clip: Clip; position: number };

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
  const [groupMode, setGroupMode] = useState<GroupMode>('gap');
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
    },
    [autoSort, sortChronologically, updateClip],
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
  const sections = useMemo(() => {
    const out: Clip[][] = [];
    clips.forEach((c, i) => {
      const prev = clips[i - 1];
      let split = i === 0;
      if (prev) {
        const a = clipDate(prev, datePref).ms;
        const b = clipDate(c, datePref).ms;
        if (groupMode === 'gap') split = b - a > thresholdMs;
        else if (groupMode === 'day') split = !sameDay(a, b);
      }
      if (split) out.push([]);
      out[out.length - 1].push(c);
    });
    return out;
  }, [clips, datePref, groupMode, thresholdMs]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    let position = 0;
    sections.forEach((sec, si) => {
      const pushGap = (c: Clip, prev: Clip) => {
        const gap = clipDate(c, datePref).ms - clipDate(prev, datePref).ms;
        if (gap > thresholdMs || gap < 0) out.push({ kind: 'gap', key: `g${c.id}`, ms: gap });
      };
      // Pausen mellem to sektioner vises før den nye sektions overskrift.
      if (si > 0) pushGap(sec[0], sections[si - 1][sections[si - 1].length - 1]);
      if (groupMode !== 'none') out.push({ kind: 'section', key: `s${si}-${sec[0].id}`, index: si, clips: sec });
      sec.forEach((c, ci) => {
        const prev = ci > 0 ? sec[ci - 1] : null;
        if (prev) {
          const gap = clipDate(c, datePref).ms - clipDate(prev, datePref).ms;
          if (gap > thresholdMs || gap < 0) out.push({ kind: 'gap', key: `g${c.id}`, ms: gap });
        }
        out.push({ kind: 'clip', key: c.id, clip: c, position: ++position });
      });
    });
    return out;
  }, [sections, groupMode, datePref, thresholdMs]);

  const setIncluded = (ids: Set<string>, included: boolean) =>
    setClips((cs) => cs.map((c) => (ids.has(c.id) && c.status !== 'error' ? { ...c, included } : c)));

  // ---------- Eksport ----------
  const runExport = async (subset: Clip[] | null, label: string) => {
    const list = (subset ?? clips).filter((c) => c.included && c.status !== 'error' && c.status !== 'loading');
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
    return clips.filter(
      (c) => c.included && c.status !== 'error' && c.status !== 'loading' && (!ids || ids.has(c.id)),
    );
  }, [clips, preview]);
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
            <select value={groupMode} onChange={(e) => setGroupMode(e.target.value as GroupMode)}>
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
          <button onClick={() => setClips((cs) => sortChronologically(cs))} disabled={clips.length < 2}>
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
                {groupMode !== 'none' && ` · ${sections.length} ${sections.length === 1 ? 'sektion' : 'sektioner'}`}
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
                        <strong>Sektion {row.index + 1}</strong> · {fmtDay(a)}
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
                              label: `Sektion ${row.index + 1} · ${fmtDay(a)}`,
                              sectionIndex: row.index,
                            })
                          }
                          title="Afspil sektionens klip efter hinanden"
                        >
                          ▶ Se sektion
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
                          onClick={() => void runExport(secClips, `Sektion ${row.index + 1} (${fmtDay(a)})`)}
                          title="Eksportér kun klippene i denne sektion"
                        >
                          Eksportér sektion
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
              clips={clips}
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
