import type { DragEvent, PointerEvent } from 'react';
import type { Clip, DatePreference } from '../types';
import { DATE_SOURCE_LABEL, clipDate, fmtDate, fmtTime, formatBytes, formatDuration, trimmedDuration } from '../lib/format';

interface Props {
  clip: Clip;
  position: number;
  selected: boolean;
  isFirst: boolean;
  isLast: boolean;
  datePref: DatePreference;
  dragOver: 'before' | 'after' | null;
  onSelect: () => void;
  onToggle: () => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
  onDragStart: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
  draggable: boolean;
  /** Hænger ikke sammen med andre klip (i "Sammenhængende optagelser"). */
  single: 'sure' | 'unsure' | false;
  dragging: boolean;
  onHandlePointerDown: (e: PointerEvent) => void;
}

export function ClipCard(p: Props) {
  const { clip } = p;
  const date = clipDate(clip, p.datePref);
  const trimmed = clip.trimStart > 0.0005 || clip.trimEnd != null;
  const cls = [
    'clip',
    p.selected && 'selected',
    !clip.included && 'excluded',
    clip.status === 'error' && 'error',
    p.dragOver && `drop-${p.dragOver}`,
    p.dragging && 'dragging',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <li
      className={cls}
      data-clip-id={clip.id}
      draggable={p.draggable}
      onDragStart={p.onDragStart}
      onDragOver={p.onDragOver}
      onDrop={p.onDrop}
      onDragEnd={p.onDragEnd}
      onClick={p.onSelect}
      aria-selected={p.selected}
    >
      <span
        className="clip-handle"
        title="Træk for at flytte"
        aria-hidden
        onPointerDown={p.onHandlePointerDown}
        onClick={(e) => e.stopPropagation()}
      >
        ⋮⋮
      </span>
      <span className="clip-pos">{p.position}</span>
      <div className="clip-thumb">
        {clip.thumb ? (
          <img src={clip.thumb} alt="" loading="lazy" />
        ) : clip.status === 'loading' ? (
          <span className="spinner" aria-hidden />
        ) : (
          <span className="thumb-missing" aria-hidden>
            {clip.status === 'error' ? '⚠' : '🎞'}
          </span>
        )}
        {clip.duration != null && (
          <span className="clip-dur">
            {trimmed ? `${formatDuration(trimmedDuration(clip))} ✂` : formatDuration(clip.duration)}
          </span>
        )}
      </div>
      <div className="clip-info">
        <div className="clip-name" title={clip.name}>
          {clip.name}
        </div>
        <div className="clip-meta">
          <span title={`Tidsstempel fra ${DATE_SOURCE_LABEL[date.source]}`}>
            {fmtDate(date.ms)} · {fmtTime(date.ms)}
          </span>
          {date.source === 'modified' && (
            <span className="badge warn" title="Ingen optagelsesdato fundet – bruger filens ændringsdato">
              ændret-dato
            </span>
          )}
        </div>
        <div className="clip-meta muted">
          {clip.width && clip.height ? `${clip.width}×${clip.height}` : '…'} · {formatBytes(clip.size)}
          {p.single === 'sure' && (
            <span className="badge warn" title="Hænger med sikkerhed ikke sammen med andre klip">
              enkeltklip
            </span>
          )}
          {p.single === 'unsure' && (
            <span
              className="badge"
              title="Ser ikke ud til at hænge sammen med andre klip, men det kunne ikke afgøres sikkert. Det bliver i den samlede video. Tjek det med ▶ Se, og ret evt. med 'Fortsætter det forrige klip'."
            >
              måske enkeltklip
            </span>
          )}
          {clip.seenBefore && (
            <span className="badge info" title="Dette klip er importeret i en tidligere session">
              set før
            </span>
          )}
          {clip.source && (
            <span className="badge" title={`Pakket ud af ${clip.source}`}>
              zip
            </span>
          )}
          {clip.status === 'no-preview' && <span className="badge">ingen forhåndsvisning</span>}
          {clip.status === 'error' && <span className="badge danger">{clip.error ?? 'fejl'}</span>}
        </div>
      </div>
      <div className="clip-actions" onClick={(e) => e.stopPropagation()}>
        <label className="toggle" title={clip.included ? 'Med i videoen – klik for at fravælge' : 'Fravalgt – klik for at medtage'}>
          <input type="checkbox" checked={clip.included} disabled={clip.status === 'error'} onChange={p.onToggle} />
          <span />
        </label>
        <div className="updown">
          <button onClick={() => p.onMove(-1)} disabled={p.isFirst} aria-label="Flyt op" title="Flyt op">
            ▲
          </button>
          <button onClick={() => p.onMove(1)} disabled={p.isLast} aria-label="Flyt ned" title="Flyt ned">
            ▼
          </button>
        </div>
        <button className="icon danger" onClick={p.onRemove} aria-label="Fjern klip" title="Fjern fra listen">
          ✕
        </button>
      </div>
    </li>
  );
}
