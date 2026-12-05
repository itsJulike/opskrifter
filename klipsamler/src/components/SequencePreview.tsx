import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Clip } from '../types';
import { formatDuration, trimmedDuration } from '../lib/format';

interface Props {
  clips: Clip[];
  /** Den færdige videos format, fx 720×1280 – bruges til at vise sorte kanter som i eksporten. */
  width: number;
  height: number;
  /** Beskær til rammen som i eksporten (i stedet for sorte kanter). */
  fill?: boolean;
  onClose: () => void;
  onEdit: (clipId: string) => void;
  /** Overskrift, fx "Sektion 3 · tirsdag den 3. august 2021". */
  title: string;
  onExport: () => void;
  exportDisabled: boolean;
}

interface Item {
  clip: Clip;
  start: number;
  end: number;
  dur: number;
  offset: number;
  playable: boolean;
}

/**
 * Afspiller de valgte klip efter hinanden med trimning – uden at kode noget.
 * Ét <video>-element skifter kilde mellem klippene. Det er nødvendigt på iPhone, hvor
 * Safari kun lader et element, brugeren selv har startet, fortsætte med lyd.
 */
export function SequencePreview({ clips, width, height, fill, onClose, onEdit, title, onExport, exportDisabled }: Props) {
  const items = useMemo<Item[]>(() => {
    let offset = 0;
    return clips.map((clip) => {
      const start = clip.trimStart;
      const dur = trimmedDuration(clip);
      const item = { clip, start, end: start + dur, dur, offset, playable: clip.status === 'ready' };
      offset += dur;
      return item;
    });
  }, [clips]);
  const total = items.reduce((a, i) => a + i.dur, 0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [idx, setIdx] = useState(0);
  const [local, setLocal] = useState(0); // tid inde i det aktuelle (trimmede) klip
  const [playing, setPlaying] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [ended, setEnded] = useState(false);

  // Værdier som animationsløkken læser uden at blive genstartet.
  const state = useRef({ idx, playing, pendingSeek: 0, imageClock: 0, loaded: false });
  state.current.idx = idx;
  state.current.playing = playing;

  const item = items[idx];

  const goTo = useCallback(
    (i: number, at = 0) => {
      if (i < 0 || i >= items.length) return;
      setEnded(false);
      state.current.pendingSeek = at;
      setLocal(at);
      if (i === state.current.idx) {
        const v = videoRef.current;
        if (v && items[i].playable && v.readyState >= 1) v.currentTime = items[i].start + at;
      } else {
        state.current.loaded = false;
        setIdx(i);
      }
    },
    [items],
  );

  const advance = useCallback(() => {
    const next = state.current.idx + 1;
    if (next >= items.length) {
      videoRef.current?.pause();
      setPlaying(false);
      setEnded(true);
      setLocal(items[items.length - 1].dur);
      return;
    }
    state.current.pendingSeek = 0;
    state.current.loaded = false;
    setLocal(0);
    setIdx(next);
  }, [items]);

  const tryPlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || !items[state.current.idx]?.playable) return;
    v.play().then(
      () => setBlocked(false),
      () => {
        // Safari kan afvise automatisk afspilning af næste klip – så må brugeren trykke ▶.
        setBlocked(true);
        setPlaying(false);
      },
    );
  }, [items]);

  // Animationsløkke: præcist stop ved trim-slut og fremdrift for klip uden forhåndsvisning.
  useEffect(() => {
    if (!playing || !item) return;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const it = items[state.current.idx];
      if (it.playable) {
        const v = videoRef.current;
        if (v && state.current.loaded && v.readyState >= 1 && !v.seeking) {
          const t = v.currentTime - it.start;
          if (v.currentTime >= it.end - 0.03 || v.ended) {
            advance();
            return; // løkken startes igen for næste klip, når React har opdateret
          } else {
            setLocal(Math.max(0, t));
          }
        }
      } else {
        // Klippet kan ikke afspilles i browseren: vis thumbnail i klippets længde.
        state.current.imageClock += (now - last) / 1000;
        if (state.current.imageClock >= it.dur) {
          state.current.imageClock = 0;
          advance();
          return;
        } else {
          setLocal(state.current.imageClock);
        }
      }
      last = now;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, item, items, advance]);

  // Nyt klip: start fra pendingSeek og fortsæt afspilningen, hvis vi spillede.
  useEffect(() => {
    state.current.imageClock = state.current.pendingSeek;
    if (!item?.playable) videoRef.current?.pause();
  }, [idx, item]);

  const togglePlay = () => {
    if (!items.length) return;
    if (ended) {
      setEnded(false);
      setPlaying(true);
      goTo(0);
      if (idx === 0) tryPlay();
      return;
    }
    if (playing) {
      videoRef.current?.pause();
      setPlaying(false);
    } else {
      setPlaying(true);
      tryPlay();
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') goTo(idx + 1);
      else if (e.key === 'ArrowLeft') goTo(local > 1 ? idx : idx - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    document.body.classList.add('sheet-open');
    return () => document.body.classList.remove('sheet-open');
  }, []);

  const seekTimeline = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = Math.max(0, Math.min(total - 0.01, ((e.clientX - r.left) / r.width) * total));
    const i = items.findIndex((it) => t < it.offset + it.dur);
    if (i >= 0) goTo(i, t - items[i].offset);
  };

  if (!items.length) {
    return (
      <div className="preview-modal" role="dialog" aria-modal>
        <div className="preview-box">
          <p>Der er ingen klip med i samlingen.</p>
          <button onClick={onClose}>Luk</button>
        </div>
      </div>
    );
  }

  const globalTime = item.offset + local;

  return (
    <div className="preview-modal" role="dialog" aria-modal aria-label="Forhåndsvisning af samlet video">
      <div className="preview-box">
        <header className="preview-head">
          <div>
            <h2>{title}</h2>
            <p className="muted small">
              {items.length} klip · {formatDuration(total)} · {width}×{height}
            </p>
          </div>
          <button className="primary" onClick={onClose}>
            Luk
          </button>
        </header>

        <div className="preview-stage">
          <div
            className={`preview-frame ${height >= width ? 'tall' : 'wide'}${fill ? ' fill' : ''}`}
            style={{ aspectRatio: `${width} / ${height}` }}
          >
            <video
              ref={videoRef}
              src={item.playable ? item.clip.url : undefined}
              poster={item.clip.thumb ?? undefined}
              playsInline
              preload="auto"
              hidden={!item.playable}
              onLoadedMetadata={(e) => {
                e.currentTarget.currentTime = item.start + state.current.pendingSeek;
                state.current.loaded = true;
                if (state.current.playing) tryPlay();
              }}
              onClick={togglePlay}
            />
            {!item.playable && (
              <div className="preview-still" onClick={togglePlay}>
                {item.clip.thumb && <img src={item.clip.thumb} alt="" />}
                <span>Kan ikke forhåndsvises i browseren – kommer med i eksporten</span>
              </div>
            )}
            <div className="preview-label">
              {idx + 1}/{items.length} · {item.clip.name}
            </div>
            {(blocked || ended) && (
              <button className="preview-overlay-btn" onClick={togglePlay}>
                {ended ? '↻ Afspil igen' : '▶ Fortsæt'}
              </button>
            )}
          </div>
        </div>

        <div className="preview-timeline" onPointerDown={seekTimeline} role="slider" aria-label="Tidslinje" aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(globalTime)}>
          {items.map((it, i) => (
            <div
              key={it.clip.id}
              className={`seg ${i === idx ? 'on' : ''} ${it.playable ? '' : 'still'}`}
              style={{ flexGrow: Math.max(it.dur, 0.01) }}
              title={`${i + 1}. ${it.clip.name} (${formatDuration(it.dur, true)})`}
            >
              {it.clip.thumb && <img src={it.clip.thumb} alt="" draggable={false} />}
            </div>
          ))}
          <div className="preview-playhead" style={{ left: `${(globalTime / total) * 100}%` }} />
        </div>

        <div className="preview-controls">
          <button onClick={() => goTo(local > 1 ? idx : idx - 1)} aria-label="Forrige klip" title="Forrige klip (←)">
            ⏮
          </button>
          <button className="primary play" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Afspil'}>
            {playing ? '❚❚' : '▶'}
          </button>
          <button onClick={() => goTo(idx + 1)} disabled={idx >= items.length - 1} aria-label="Næste klip" title="Næste klip (→)">
            ⏭
          </button>
          <span className="preview-time">
            {formatDuration(globalTime)} / {formatDuration(total)}
          </span>
          <button className="link" onClick={() => onEdit(item.clip.id)}>
            ✂ Ret dette klip
          </button>
        </div>
        <button className="primary big" onClick={onExport} disabled={exportDisabled}>
          🎬 Eksportér{' '}
          {title.startsWith('Optagelse') ? 'denne optagelse' : title.startsWith('Sektion') ? 'denne sektion' : 'video'}
        </button>
        <p className="muted small preview-note">
          Forhåndsvisningen viser rækkefølge, trimning og format. Der kan være et kort hak mellem klippene her,
          men ikke i den færdige video.
        </p>
      </div>
    </div>
  );
}
