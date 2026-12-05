import { useCallback, useEffect, useRef, useState } from 'react';
import type { Clip, DatePreference } from '../types';
import { DATE_SOURCE_LABEL, clipDate, fmtDay, fmtTime, formatBytes, formatDuration, trimmedDuration } from '../lib/format';
import { RangeSlider } from './RangeSlider';

interface Props {
  clip: Clip;
  index: number;
  count: number;
  datePref: DatePreference;
  onChange: (patch: Partial<Clip>) => void;
  onSelectOffset: (offset: number) => void;
  /** Sat på telefon, hvor editoren vises som et fuldskærmsvindue. */
  onClose?: () => void;
  /** Hænger klippet sammen med det forrige? (kun i "Sammenhængende optagelser") */
  link?: { linked: boolean; onChange: (linked: boolean) => void };
}

/** Afspiller + præcis trimning (start/slut) af det valgte klip. */
export function TrimEditor({ clip, index, count, datePref, onChange, onSelectOffset, onClose, link }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const rafRef = useRef<number>(0);
  const [time, setTime] = useState(clip.trimStart);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [videoError, setVideoError] = useState(false);

  const duration = clip.duration ?? 0;
  const start = clip.trimStart;
  const end = clip.trimEnd ?? duration;
  const canPlay = clip.status === 'ready' && !videoError;

  // Hold styr på værdier uden at genstarte animationsløkken.
  const bounds = useRef({ start, end, loop });
  bounds.current = { start, end, loop };

  useEffect(() => {
    setVideoError(false);
    setPlaying(false);
    setTime(clip.trimStart);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);

  // Præcis stop ved slutpunktet: tjekkes hver frame mens videoen spiller.
  const tick = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const { start: s, end: e, loop: l } = bounds.current;
    if (v.currentTime >= e - 0.01) {
      if (l) {
        v.currentTime = s;
      } else {
        v.pause();
        v.currentTime = e;
      }
    }
    setTime(v.currentTime);
    if (!v.paused) rafRef.current = requestAnimationFrame(tick);
  }, []);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const seek = (t: number) => {
    const v = videoRef.current;
    if (v) v.currentTime = Math.max(0, Math.min(duration, t));
    setTime(t);
  };

  const playSelection = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (!v.paused) {
      v.pause();
      return;
    }
    const { start: s, end: e } = bounds.current;
    if (v.currentTime < s || v.currentTime >= e - 0.05) v.currentTime = s;
    void v.play().catch(() => undefined);
  }, []);

  const setStart = (s: number) => {
    s = round(Math.max(0, Math.min(s, end - 0.05)));
    onChange({ trimStart: s });
  };
  const setEnd = (e: number) => {
    e = round(Math.min(duration, Math.max(e, start + 0.05)));
    onChange({ trimEnd: e >= duration - 0.0005 ? null : e });
  };

  // Tastaturgenveje: mellemrum, I/O, piletaster.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ev.metaKey || ev.ctrlKey) return;
      const v = videoRef.current;
      if (ev.key === ' ' && canPlay) {
        ev.preventDefault();
        playSelection();
      } else if ((ev.key === 'i' || ev.key === 'I') && v) {
        setStart(v.currentTime);
      } else if ((ev.key === 'o' || ev.key === 'O') && v) {
        setEnd(v.currentTime);
      } else if (ev.key === 'ArrowLeft' && v) {
        ev.preventDefault();
        seek(v.currentTime - (ev.shiftKey ? 1 : 1 / 30));
      } else if (ev.key === 'ArrowRight' && v) {
        ev.preventDefault();
        seek(v.currentTime + (ev.shiftKey ? 1 : 1 / 30));
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        onSelectOffset(-1);
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        onSelectOffset(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const date = clipDate(clip, datePref);
  const trimmed = start > 0.0005 || clip.trimEnd != null;

  return (
    <section className="editor" aria-label="Forhåndsvisning og trimning">
      <header className="editor-head">
        <div>
          <h2 title={clip.name}>{clip.name}</h2>
          <p className="muted">
            {fmtDay(date.ms)} kl. {fmtTime(date.ms)} <span className="badge">{DATE_SOURCE_LABEL[date.source]}</span>
          </p>
        </div>
        <div className="editor-nav">
          <button onClick={() => onSelectOffset(-1)} disabled={index === 0} title="Forrige klip (↑)">
            ‹
          </button>
          <span className="muted">
            {index + 1} / {count}
          </span>
          <button onClick={() => onSelectOffset(1)} disabled={index === count - 1} title="Næste klip (↓)">
            ›
          </button>
          {onClose && (
            <button className="primary sheet-close" onClick={onClose}>
              Færdig
            </button>
          )}
        </div>
      </header>

      <div className="player">
        {canPlay ? (
          <video
            key={clip.id}
            ref={videoRef}
            src={clip.url}
            playsInline
            preload="auto"
            onLoadedMetadata={(e) => {
              e.currentTarget.currentTime = clip.trimStart;
            }}
            onPlay={() => {
              setPlaying(true);
              cancelAnimationFrame(rafRef.current);
              rafRef.current = requestAnimationFrame(tick);
            }}
            onPause={(e) => {
              setPlaying(false);
              setTime(e.currentTarget.currentTime);
            }}
            onSeeked={(e) => setTime(e.currentTarget.currentTime)}
            onError={() => setVideoError(true)}
            onClick={playSelection}
          />
        ) : (
          <div className="player-fallback">
            {clip.thumb && <img src={clip.thumb} alt="" />}
            <p>
              {clip.status === 'loading'
                ? 'Læser klip…'
                : clip.status === 'error'
                  ? clip.error ?? 'Klippet kunne ikke læses.'
                  : 'Browseren kan ikke afspille dette format, men det kan stadig trimmes med tal og eksporteres.'}
            </p>
          </div>
        )}
      </div>

      {duration > 0 && (
        <div className="trim">
          <RangeSlider
            min={0}
            max={duration}
            start={start}
            end={end}
            playhead={canPlay ? time : undefined}
            onChange={(s, e) => {
              if (s !== start) setStart(s);
              if (e !== end) setEnd(e);
            }}
            onScrub={canPlay ? seek : undefined}
          />
          <div className="trim-row">
            <label>
              Start (sek)
              <input
                type="number"
                min={0}
                max={duration}
                step={0.001}
                value={start}
                onChange={(e) => setStart(Number(e.target.value))}
              />
            </label>
            <div className="trim-buttons">
              {canPlay && (
                <>
                  <button onClick={() => setStart(time)} title="Sæt start ved afspilningshovedet (I)">
                    ⇤ Start her
                  </button>
                  <button className="primary" onClick={playSelection} title="Afspil det trimmede udsnit (mellemrum)">
                    {playing ? '❚❚ Pause' : '▶ Afspil udsnit'}
                  </button>
                  <button onClick={() => setEnd(time)} title="Sæt slut ved afspilningshovedet (O)">
                    Slut her ⇥
                  </button>
                </>
              )}
            </div>
            <label>
              Slut (sek)
              <input
                type="number"
                min={0}
                max={duration}
                step={0.001}
                value={round(end)}
                onChange={(e) => setEnd(Number(e.target.value))}
              />
            </label>
          </div>
          <div className="trim-row small">
            <span className="muted">
              Afspilning {formatDuration(time, true)} · Udsnit {formatDuration(start, true)}–{formatDuration(end, true)} ={' '}
              <strong>{formatDuration(trimmedDuration(clip), true)}</strong> af {formatDuration(duration, true)}
            </span>
            <span className="trim-tools">
              <label className="check">
                <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Gentag
              </label>
              <button className="link" disabled={!trimmed} onClick={() => onChange({ trimStart: 0, trimEnd: null })}>
                Nulstil trim
              </button>
            </span>
          </div>
        </div>
      )}

      {link && (
        <label className="link-row">
          <span>
            <strong>Fortsætter det forrige klip</strong>
            <span className="muted small">
              {link.linked
                ? ' Del af samme optagelse. Slå fra, hvis det ikke hænger sammen.'
                : ' Ikke en del af det forrige klips optagelse. Slå til for at sætte dem sammen.'}
            </span>
          </span>
          <span className="toggle">
            <input type="checkbox" checked={link.linked} onChange={(e) => link.onChange(e.target.checked)} />
            <span />
          </span>
        </label>
      )}

      <dl className="meta">
        <div>
          <dt>Opløsning</dt>
          <dd>{clip.width && clip.height ? `${clip.width}×${clip.height}` : '–'}</dd>
        </div>
        <div>
          <dt>Varighed</dt>
          <dd>{formatDuration(clip.duration, true)}</dd>
        </div>
        <div>
          <dt>Størrelse</dt>
          <dd>{formatBytes(clip.size)}</dd>
        </div>
        <div>
          <dt>Tidsstempler</dt>
          <dd>
            {(Object.keys(clip.dates) as (keyof typeof clip.dates)[]).map((k) => (
              <span key={k} className="stamp">
                {DATE_SOURCE_LABEL[k]}: {fmtTime(clip.dates[k]!)} {new Date(clip.dates[k]!).toLocaleDateString('da-DK')}
              </span>
            ))}
          </dd>
        </div>
      </dl>
      <p className="hint muted desktop-only">
        Genveje: <kbd>mellemrum</kbd> afspil udsnit · <kbd>I</kbd>/<kbd>O</kbd> sæt start/slut · <kbd>←</kbd>/<kbd>→</kbd>{' '}
        én frame (<kbd>shift</kbd> = 1 sek) · <kbd>↑</kbd>/<kbd>↓</kbd> forrige/næste klip
      </p>
    </section>
  );
}

const round = (v: number) => Math.round(v * 1000) / 1000;
