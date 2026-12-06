import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Clip } from '../types';
import { formatDuration, trimmedDuration } from '../lib/format';
import { Check, Next, Pause, Play, Prev } from './Icons';
import { native } from '../lib/native';

export interface PlayerApi {
  /** Vis et bestemt tidspunkt (i sekunder fra filens start) i et klip; afspil evt. derfra. */
  seek: (clipId: string, timeInFile: number, play?: boolean) => void;
}

interface Props {
  /** Alle klip i den valgte optagelse/sektion – også fravalgte (de springes over ved afspilning). */
  clips: Clip[];
  currentId: string | null;
  onCurrentChange: (id: string) => void;
  /** Samlingen mellem klip i-1 og i (kun for optagelser). null = ingen markør. */
  joinAt?: (i: number) => { linked: boolean; toggle: () => void } | null;
  width: number;
  height: number;
  fill: boolean;
  title: ReactNode;
  subtitle: ReactNode;
  actions?: ReactNode;
  /** Knapper under tidslinjen. */
  footer?: ReactNode;
  api?: RefObject<PlayerApi | null>;
}

interface Item {
  clip: Clip;
  start: number;
  end: number;
  dur: number;
  offset: number;
  playable: boolean;
  skip: boolean;
}

/**
 * Afspiller klippene i en optagelse efter hinanden med trimning – uden at kode noget – og
 * viser dem som blokke på en tidslinje. Ét <video>-element skifter kilde mellem klippene. Det
 * er nødvendigt på iPhone, hvor Safari kun lader et element, brugeren selv har startet,
 * fortsætte med lyd.
 */
export function Player(p: Props) {
  const { clips, currentId, onCurrentChange } = p;
  const items = useMemo<Item[]>(() => {
    let offset = 0;
    // Er ingen af klippene valgt til eksport, afspilles de alle (man er ved at gennemse dem).
    // Er nogle valgt, springes de fravalgte over, så man ser resultatet.
    const anyIncluded = clips.some((c) => c.included);
    return clips.map((clip) => {
      const start = clip.trimStart;
      const dur = trimmedDuration(clip);
      const item = {
        clip,
        start,
        end: start + dur,
        dur,
        offset,
        playable: clip.status === 'ready',
        skip: (anyIncluded && !clip.included) || clip.status === 'error' || clip.status === 'loading',
      };
      offset += dur;
      return item;
    });
  }, [clips]);
  const total = items.reduce((a, i) => a + i.dur, 0) || 1;

  const videoRef = useRef<HTMLVideoElement>(null);
  const [idx, setIdx] = useState(() => Math.max(0, items.findIndex((i) => i.clip.id === currentId)));
  const [local, setLocal] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [blocked, setBlocked] = useState(false);

  const state = useRef({ idx, playing, pendingSeek: 0, imageClock: 0, loaded: false, reported: currentId });
  state.current.idx = idx;
  state.current.playing = playing;

  const safeIdx = Math.min(idx, Math.max(0, items.length - 1));
  const item = items[safeIdx];

  const goTo = useCallback(
    (i: number, at = 0) => {
      if (i < 0 || i >= items.length) return;
      state.current.pendingSeek = at;
      setLocal(at);
      if (i === state.current.idx) {
        const v = videoRef.current;
        if (v && items[i].playable && v.readyState >= 1) v.currentTime = items[i].start + at;
        state.current.imageClock = at;
      } else {
        state.current.loaded = false;
        setIdx(i);
      }
    },
    [items],
  );

  // Valgt udefra (sidebar, tidslinje, inspektør): hop til klippet.
  useEffect(() => {
    if (!currentId || currentId === state.current.reported) return;
    state.current.reported = currentId;
    const i = items.findIndex((it) => it.clip.id === currentId);
    if (i >= 0 && i !== state.current.idx) goTo(i, 0);
  }, [currentId, items, goTo]);

  // Afspilningen er gået videre: fortæl det, så inspektøren følger med.
  useEffect(() => {
    const id = items[safeIdx]?.clip.id;
    if (id && id !== state.current.reported) {
      state.current.reported = id;
      onCurrentChange(id);
    }
  }, [safeIdx, items, onCurrentChange]);

  const stop = useCallback(() => {
    videoRef.current?.pause();
    setPlaying(false);
  }, []);

  const advance = useCallback(() => {
    let next = state.current.idx + 1;
    while (next < items.length && items[next].skip) next++;
    if (next >= items.length) {
      stop();
      setLocal(items[state.current.idx].dur);
      return;
    }
    state.current.pendingSeek = 0;
    state.current.loaded = false;
    setLocal(0);
    setIdx(next);
  }, [items, stop]);

  const tryPlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || !items[state.current.idx]?.playable) return;
    v.play().then(
      () => setBlocked(false),
      () => {
        setBlocked(true);
        setPlaying(false);
      },
    );
  }, [items]);

  useEffect(() => {
    if (p.api) p.api.current = {
      seek: (clipId, timeInFile, play = false) => {
        const i = items.findIndex((it) => it.clip.id === clipId);
        if (i < 0) return;
        const at = Math.max(0, Math.min(items[i].dur, timeInFile - items[i].start));
        if (!play) stop();
        goTo(i, at);
        if (play) {
          setPlaying(true);
          if (i === state.current.idx) tryPlay();
        }
      },
    };
  });

  // Animationsløkke: præcist stop ved trim-slut og fremdrift for klip uden forhåndsvisning.
  useEffect(() => {
    if (!playing || !item) return;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const it = items[state.current.idx];
      if (!it) return;
      if (it.playable) {
        const v = videoRef.current;
        if (v && state.current.loaded && v.readyState >= 1 && !v.seeking) {
          if (v.currentTime >= it.end - 0.03 || v.ended) {
            advance();
            return;
          }
          setLocal(Math.max(0, v.currentTime - it.start));
        }
      } else {
        state.current.imageClock += (now - last) / 1000;
        if (state.current.imageClock >= it.dur) {
          state.current.imageClock = 0;
          advance();
          return;
        }
        setLocal(state.current.imageClock);
      }
      last = now;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, item, items, advance]);

  useEffect(() => {
    state.current.imageClock = state.current.pendingSeek;
    if (!item?.playable) videoRef.current?.pause();
  }, [safeIdx, item]);

  const atEnd = !playing && safeIdx === items.length - 1 && local >= (item?.dur ?? 0) - 0.05;
  const togglePlay = () => {
    if (!items.length) return;
    if (playing) return stop();
    if (atEnd) {
      const first = items.findIndex((i) => !i.skip);
      setPlaying(true);
      goTo(Math.max(0, first), 0);
      if (Math.max(0, first) === safeIdx) tryPlay();
      return;
    }
    setPlaying(true);
    tryPlay();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
      // Mellemrum på en knap eller et link skal trykke på den, ikke starte videoen.
      if (e.key === ' ' && (tag === 'BUTTON' || tag === 'A' || el?.closest('summary'))) return;
      if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') goTo(safeIdx + 1);
      else if (e.key === 'ArrowLeft') goTo(local > 1 ? safeIdx : safeIdx - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const scrub = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = e.currentTarget.getBoundingClientRect();
    const t = Math.max(0, Math.min(total - 0.01, ((e.clientX - r.left) / r.width) * total));
    const i = items.findIndex((it) => t < it.offset + it.dur);
    if (i >= 0) goTo(i, t - items[i].offset);
  };

  if (!item) return null;
  const globalTime = item.offset + local;
  const tick = total > 60 ? 15 : total > 25 ? 5 : total > 8 ? 2 : 1;
  const ticks = Array.from({ length: Math.floor(total / tick) + 1 }, (_, i) => i * tick);

  return (
    <div className="studio-center">
      <div className="player">
        <div className="player-head">
          <div className="player-title">
            <h2>{p.title}</h2>
            <span className="muted">{p.subtitle}</span>
          </div>
          {p.actions && <div className="player-actions">{p.actions}</div>}
        </div>
        <div className="player-stage">
          <div
            className={`frame ${p.height >= p.width ? 'tall' : 'wide'}${p.fill ? ' fill' : ''}`}
            style={{ aspectRatio: `${p.width} / ${p.height}` }}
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
              <div className="frame-still" onClick={togglePlay}>
                {item.clip.thumb && <img src={item.clip.thumb} alt="" />}
                <span>
                  {item.clip.status === 'loading'
                    ? 'Læser klippet…'
                    : item.clip.status === 'error'
                      ? item.clip.error ?? 'Klippet kunne ikke læses'
                      : native ? 'Kan ikke vises her, men kommer med i eksporten' : 'Kan ikke vises i browseren, men kommer med i eksporten'}
                </span>
              </div>
            )}
            <span className="frame-badge mono">
              Klip {safeIdx + 1} af {items.length}
            </span>
            {item.skip && item.clip.status !== 'loading' && <span className="frame-off">Ikke med i videoen</span>}
            {!playing && (
              <button className="frame-play" onClick={togglePlay} aria-label={atEnd ? 'Afspil igen' : 'Afspil'}>
                <Play size={26} />
              </button>
            )}
            {blocked && <span className="frame-off">Tryk ▶ for at fortsætte</span>}
          </div>
        </div>
        <div className="player-controls">
          <button className="round" onClick={() => goTo(local > 1 ? safeIdx : safeIdx - 1)} aria-label="Forrige klip" title="Forrige klip (←)">
            <Prev />
          </button>
          <button className="round play" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Afspil'} title="Afspil/pause (mellemrum)">
            {playing ? <Pause size={20} /> : <Play size={20} />}
          </button>
          <button className="round" onClick={() => goTo(safeIdx + 1)} disabled={safeIdx >= items.length - 1} aria-label="Næste klip" title="Næste klip (→)">
            <Next />
          </button>
          <span className="time mono">
            <strong>{formatDuration(globalTime, true)}</strong> / {formatDuration(total)}
          </span>
        </div>
      </div>

      <section className="timeline" aria-label="Tidslinje">
        <div className="ruler mono" aria-hidden>
          {ticks.map((t) => (
            <span key={t} style={{ left: `${(t / total) * 100}%` }}>
              {formatDuration(t)}
            </span>
          ))}
        </div>
        <div className="track" onPointerDown={scrub}>
          {items.map((it, i) => {
            const join = i > 0 ? p.joinAt?.(i) : null;
            return (
              <div key={it.clip.id} className="track-item" style={{ flexGrow: Math.max(it.dur, 0.05) }}>
                {join && (
                  <button
                    className={`join ${join.linked ? 'on' : ''}`}
                    onClick={join.toggle}
                    title={join.linked ? 'Glidende overgang. Klik for at dele optagelsen op her.' : 'Sæt sammen med forrige klip'}
                    aria-label={join.linked ? 'Del optagelsen op her' : 'Sæt sammen med forrige klip'}
                  >
                    <Check size={10} />
                  </button>
                )}
                <button
                  className={`block ${it.clip.id === item.clip.id ? 'on' : ''} ${it.skip ? 'off' : ''}`}
                  style={it.clip.thumb ? { backgroundImage: `url(${it.clip.thumb})` } : undefined}
                  onClick={() => {
                    onCurrentChange(it.clip.id);
                    state.current.reported = it.clip.id;
                    goTo(i, 0);
                  }}
                  aria-label={`Klip ${i + 1}, ${formatDuration(it.dur, true)}`}
                  aria-current={it.clip.id === item.clip.id}
                >
                  <span className="mono">{formatDuration(it.dur, true)}</span>
                </button>
              </div>
            );
          })}
          <div className="playhead" style={{ left: `${(globalTime / total) * 100}%` }} />
        </div>
        {p.footer && <div className="timeline-foot">{p.footer}</div>}
      </section>
    </div>
  );
}
