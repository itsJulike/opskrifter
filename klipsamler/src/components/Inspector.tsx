import { useEffect, useRef, useState } from 'react';
import type { Clip, DatePreference } from '../types';
import { DATE_SOURCE_LABEL, clipDate, fmtDay, fmtTime, formatBytes, formatDuration, trimmedDuration } from '../lib/format';
import { RangeSlider } from './RangeSlider';
import { Alert, Close, Down, Info, Play, Trash, Up } from './Icons';

interface Props {
  clip: Clip;
  /** Nummer i optagelsen og antal klip i den. */
  position: number;
  count: number;
  datePref: DatePreference;
  onChange: (patch: Partial<Clip>) => void;
  /** Vis et tidspunkt i afspilleren (ved trimning) eller afspil fra klippets start. */
  onPreview: (timeInFile: number, play?: boolean) => void;
  link?: { linked: boolean; onChange: (linked: boolean) => void };
  single: 'sure' | 'unsure' | false;
  /** Brugeren bekræfter, at et "tjek"-klip står alene. */
  onConfirmAlone: () => void;
  /** Over 10,5 sek: et minde i fuld længde. */
  memory: boolean;
  onMove: (delta: number) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onRemove: () => void;
  /** Sat på telefon, hvor inspektøren er et vindue nedefra. */
  onClose?: () => void;
  /** Fra Snapchats historik: hvem sendte klippet, og i hvilke samtaler. */
  sent?: { convs: string[]; sender: string; how: 'time' | 'day' };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Talfelt, der først gemmer, når man forlader feltet eller trykker Enter. Ellers ville et tomt
 * felt (mens man skriver) straks blive rettet til grænseværdien.
 */
function TimeField({ label, value, max, onCommit }: { label: string; value: number; max: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(String(round(value)));
  const [editing, setEditing] = useState(false);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!editing) setDraft(String(round(value)));
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(String(round(value)));
      return;
    }
    const v = Number(draft.replace(',', '.'));
    if (draft.trim() !== '' && isFinite(v)) onCommit(v);
    else setDraft(String(round(value)));
  };
  return (
    <label>
      {label}
      <input
        className="mono"
        type="text"
        inputMode="decimal"
        value={draft}
        aria-label={`${label} i sekunder (højst ${round(max)})`}
        onFocus={() => setEditing(true)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}

/** Det valgte klip: med i videoen, beskæring, sammenhæng og metadata. */
export function Inspector({ clip, position, count, datePref, onChange, onPreview, link, single, onConfirmAlone, memory, onMove, canMoveUp, canMoveDown, onRemove, onClose, sent }: Props) {
  const duration = clip.duration ?? 0;
  const start = clip.trimStart;
  const end = clip.trimEnd ?? duration;
  const trimmed = start > 0.0005 || clip.trimEnd != null;
  const date = clipDate(clip, datePref);

  const setStart = (s: number) => {
    s = round(Math.max(0, Math.min(s, end - 0.05)));
    onChange({ trimStart: s });
    onPreview(s);
  };
  const setEnd = (e: number) => {
    e = round(Math.min(duration, Math.max(e, start + 0.05)));
    onChange({ trimEnd: e >= duration - 0.0005 ? null : e });
    onPreview(Math.max(start, e - 0.05));
  };

  return (
    <div className="inspector" aria-label="Valgt klip">
      <header className="insp-head">
        <div>
          <h2>
            Klip {position} <span className="muted">af {count}</span>
          </h2>
          <span className="muted small">
            {fmtDay(date.ms)} · {fmtTime(date.ms)}
          </span>
        </div>
        {onClose && (
          <button className="icon-btn" onClick={onClose} aria-label="Luk">
            <Close />
          </button>
        )}
      </header>

      {memory && (
        <p className="callout">
          <Info />
          <span>
            <strong>Minde.</strong> Klippet er over 10 sekunder, så det er gemt i fuld længde og behøver ikke at blive samlet
            med noget. Sæt kun flueben, hvis du vil have det med i eksporten alligevel.
          </span>
        </p>
      )}
      {single === 'unsure' && (
        <p className="callout warn">
          <Alert />
          <span>
            <strong>Tjek dette klip.</strong> Det ligner et enkeltklip, men vi er ikke helt sikre. Hører det til klippet før,
            så slå "Fortsætter forrige klip" til.
            <button className="btn small confirm-alone" onClick={onConfirmAlone}>
              Det står alene
            </button>
          </span>
        </p>
      )}
      {clip.status === 'error' && (
        <p className="callout danger">
          <Alert />
          <span>{clip.error ?? 'Klippet kunne ikke læses.'}</span>
        </p>
      )}

      <label className="row-toggle">
        <span>Klippet med i eksporten</span>
        <input
          type="checkbox"
          className="switch"
          checked={clip.included}
          disabled={clip.status === 'error'}
          onChange={(e) => onChange({ included: e.target.checked })}
        />
      </label>

      {duration > 0 && (
        <section className="insp-group">
          <div className="insp-label">
            <span>Beskær</span>
            <button className="text-btn" disabled={!trimmed} onClick={() => onChange({ trimStart: 0, trimEnd: null })}>
              Nulstil
            </button>
          </div>
          <RangeSlider
            min={0}
            max={duration}
            start={start}
            end={end}
            onChange={(s, e) => {
              if (s !== start) setStart(s);
              if (e !== end) setEnd(e);
            }}
          />
          <div className="field-pair">
            <TimeField label="Start" value={start} max={duration} onCommit={setStart} />
            <TimeField label="Slut" value={end} max={duration} onCommit={setEnd} />
          </div>
          <div className="insp-sub">
            <span className="muted small mono">
              {formatDuration(trimmedDuration(clip), true)} af {formatDuration(duration, true)}
            </span>
            <button className="text-btn" onClick={() => onPreview(start, true)}>
              <Play size={12} /> Afspil herfra
            </button>
          </div>
        </section>
      )}

      {link && (
        <section className="insp-group">
          <div className="insp-label">
            <span>Sammenhæng</span>
          </div>
          <label className="row-toggle tall">
            <span>
              Fortsætter forrige klip
              <small>
                {link.linked ? 'Del af samme optagelse. Slå fra, hvis de ikke hører sammen.' : 'Slå til for at sætte det sammen med klippet før.'}
              </small>
            </span>
            <input type="checkbox" className="switch ok" checked={link.linked} onChange={(e) => link.onChange(e.target.checked)} />
          </label>
        </section>
      )}

      <section className="insp-group">
        <div className="insp-label">
          <span>Rækkefølge</span>
        </div>
        <div className="btn-row">
          <button className="btn" onClick={() => onMove(-1)} disabled={!canMoveUp}>
            <Up /> Tidligere
          </button>
          <button className="btn" onClick={() => onMove(1)} disabled={!canMoveDown}>
            <Down /> Senere
          </button>
          <button className="btn danger" onClick={onRemove} title="Fjern fra listen">
            <Trash /> Fjern
          </button>
        </div>
      </section>

      <dl className="meta">
        <dt>Fil</dt>
        <dd title={clip.name}>{clip.name}</dd>
        <dt>Optaget</dt>
        <dd>
          <span className="mono">{fmtTime(date.ms)}</span> <span className="muted">({DATE_SOURCE_LABEL[date.source]})</span>
        </dd>
        <dt>Opløsning</dt>
        <dd className="mono">{clip.width && clip.height ? `${clip.width}×${clip.height}` : '–'}</dd>
        <dt>Størrelse</dt>
        <dd>{formatBytes(clip.size)}</dd>
        {sent && (
          <>
            <dt>Samtale</dt>
            <dd>
              {sent.convs.join(', ')}
              {sent.sender && <span className="muted"> · sendt af {sent.sender}</span>}
              {sent.how === 'day' && <span className="muted"> (ud fra dagen)</span>}
            </dd>
          </>
        )}
        {clip.source && (
          <>
            <dt>Kilde</dt>
            <dd>{clip.source}</dd>
          </>
        )}
        {(single === 'sure' || clip.seenBefore) && (
          <>
            <dt>Mærker</dt>
            <dd>
              {single === 'sure' && <span className="tag">enkeltklip</span>} {clip.seenBefore && <span className="tag info">set før</span>}
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}
