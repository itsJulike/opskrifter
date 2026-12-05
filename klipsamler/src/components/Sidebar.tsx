import type { Clip, DatePreference } from '../types';
import { clipDate, fmtTime, formatDuration, formatGap, trimmedDuration } from '../lib/format';
import { Alert, Check, Close, Plus } from './Icons';

export interface Entry {
  key: string;
  kind: 'recording' | 'single' | 'unsure' | 'memory';
  label: string;
  /** Standardnavnet (fx "Optagelse 3"), når brugeren har givet sit eget. */
  fallback?: string;
  clips: Clip[];
}
export type Filter = 'all' | 'recording' | 'single' | 'unsure' | 'memory';
export type Pick = 'any' | 'checked' | 'unchecked';
export type SidebarItem = { type: 'entry'; entry: Entry } | { type: 'gap'; key: string; ms: number };

interface Props {
  heading: string;
  summary: string;
  onAdd: () => void;
  /** Samtaler fundet i chathistorikken: [navn, antal klip]. */
  conversations: [string, number][];
  conversation: string | null;
  onConversation: (c: string | null) => void;
  items: SidebarItem[];
  activeKey: string | null;
  onSelect: (e: Entry) => void;
  datePref: DatePreference;
  /** Enkeltklip der eksporteres hver for sig (null = ikke valgt). */
  separated: Clip[] | null;
  selectedId: string | null;
  onSelectClip: (id: string) => void;
  onUnseparate: () => void;
  ask: Ask | null;
  loading: { done: number; total: number } | null;
  unsure: Clip[];
  filter: Filter;
  counts: Record<Filter, number>;
  onFilter: (f: Filter) => void;
  pick: Pick;
  onPick: (p: Pick) => void;
  pickCounts: { checked: number; unchecked: number };
  onToggle: (e: Entry) => void;
  onRemove: (e: Entry) => void;
  onCheckVisible: (on: boolean) => void;
  visibleCount: number;
  visibleChecked: number;
}

const FILTERS: [Filter, string][] = [
  ['all', 'Alle'],
  ['recording', 'Optagelser'],
  ['single', 'Enkeltklip'],
  ['unsure', 'Tjek'],
  ['memory', 'Minder'],
];
const PICKS: [Pick, string][] = [
  ['any', 'Alle'],
  ['unchecked', 'Ikke valgt'],
  ['checked', 'Valgt'],
];

const shortDay = new Intl.DateTimeFormat('da-DK', { day: 'numeric', month: 'short' });

function Thumbs({ clips }: { clips: Clip[] }) {
  return (
    <span className="thumbs" aria-hidden>
      {clips.slice(0, 3).map((c) =>
        c.thumb ? <img key={c.id} src={c.thumb} alt="" /> : <span key={c.id} className={c.status === 'loading' ? 'ph loading' : 'ph'} />,
      )}
    </span>
  );
}

type Ask = { count: number; onYes: () => void; onNo: () => void };

/** Spørgsmålet om enkeltklip skal eksporteres hver for sig. */
export function AskCard(ask: Ask) {
  return (
    <div className="side-ask" role="group" aria-label="Enkeltklip">
      <p>
        <strong>{ask.count} klip</strong> hænger med sikkerhed ikke sammen med andre. Skal de eksporteres hver for sig, som
        separate videoer?
      </p>
      <div className="btn-row">
        <button className="btn primary" onClick={ask.onYes}>
          Ja, hver for sig
        </button>
        <button className="btn" onClick={ask.onNo}>
          Nej, med i videoen
        </button>
      </div>
    </div>
  );
}

export function Sidebar(p: Props) {
  return (
    <aside className="sidebar" aria-label={p.heading}>
      <div className="side-head">
        <div>
          <h1>{p.heading}</h1>
          <span className="muted small">{p.summary}</span>
        </div>
        <button className="btn small add-btn" onClick={p.onAdd} title="Tilføj flere klip eller en ZIP-fil">
          <Plus size={14} /> Tilføj klip
        </button>
      </div>

      {p.conversations.length > 0 && (
        <label className="conv-select">
          <span className="muted small">Samtale</span>
          <select value={p.conversation ?? ''} onChange={(e) => p.onConversation(e.target.value || null)}>
            <option value="">Alle samtaler</option>
            {p.conversations.map(([name, n]) => (
              <option key={name} value={name}>
                {name} ({n})
              </option>
            ))}
          </select>
        </label>
      )}

      {(
        <div className="filters" role="group" aria-label="Filtrér">
          {FILTERS.filter(([f]) => f !== 'memory' || p.counts.memory > 0).map(([f, label]) => (
            <button
              key={f}
              className={`chip ${p.filter === f ? 'on' : ''} ${f === 'unsure' && p.counts.unsure ? 'warn' : ''}`}
              aria-pressed={p.filter === f}
              onClick={() => p.onFilter(f)}
              disabled={f !== 'all' && !p.counts[f]}
            >
              {label} <span className="count">{p.counts[f]}</span>
            </button>
          ))}
        </div>
      )}

      <div className="filters picks" role="group" aria-label="Filtrér på flueben">
        {PICKS.map(([k, label]) => (
          <button key={k} className={`chip ${p.pick === k ? 'on' : ''}`} aria-pressed={p.pick === k} onClick={() => p.onPick(k)}>
            {label}
            {k !== 'any' && <span className="count">{p.pickCounts[k]}</span>}
          </button>
        ))}
        {p.visibleCount > 0 && (
          <button className="text-btn check-all" onClick={() => p.onCheckVisible(p.visibleChecked < p.visibleCount)}>
            {p.visibleChecked < p.visibleCount ? 'Vælg alle viste' : 'Fravælg alle viste'}
          </button>
        )}
      </div>

      {p.loading && (
        <div className="side-loading" role="status">
          <span className="spinner" aria-hidden />
          Læser klip {p.loading.done} af {p.loading.total}…
          <span className="bar">
            <span style={{ width: `${(p.loading.done / p.loading.total) * 100}%` }} />
          </span>
        </div>
      )}

      {p.ask && <AskCard {...p.ask} />}

      <ul className="entries">
        {p.items.map((it) => {
          if (it.type === 'gap')
            return (
              <li key={it.key} className="side-gap">
                <span>{formatGap(it.ms)} pause</span>
              </li>
            );
          const e = it.entry;
          const inc = e.clips.filter((c) => c.included);
          const checked = inc.length > 0;
          const partial = checked && inc.length < e.clips.filter((c) => c.status !== 'error').length;
          const ms = clipDate(e.clips[0], p.datePref).ms;
          const dur = (checked ? inc : e.clips).reduce((a, c) => a + trimmedDuration(c), 0);
          return (
            <li key={e.key} className={`entry-row ${e.key === p.activeKey ? 'on' : ''} ${checked ? 'checked' : ''}`}>
              <button
                className={`check ${checked ? 'on' : ''} ${partial ? 'partial' : ''}`}
                role="checkbox"
                aria-checked={partial ? 'mixed' : checked}
                aria-label={`${e.label} med i eksporten`}
                onClick={() => p.onToggle(e)}
              >
                {checked && (partial ? <span className="dash" /> : <Check size={14} />)}
              </button>
              <button className="entry" onClick={() => p.onSelect(e)} aria-current={e.key === p.activeKey}>
                <Thumbs clips={e.clips} />
                <span className="entry-text">
                  <span className="entry-name">
                    {e.label}
                    {e.fallback && <span className="muted fallback"> · {e.fallback}</span>}
                    {e.kind === 'unsure' && <span className="tag warn">tjek</span>}
                    {e.kind === 'memory' && <span className="tag info">minde</span>}
                  </span>
                  <span className="muted small">
                    {shortDay.format(ms)} · {fmtTime(ms)}
                    {e.clips.length > 1 ? ` · ${e.clips.length} klip` : ''}
                  </span>
                </span>
                <span className="mono muted small">{formatDuration(dur)}</span>
              </button>
              <button className="drop" onClick={() => p.onRemove(e)} aria-label={`Fjern ${e.label} fra listen`} title="Fjern fra listen">
                <Close size={14} />
              </button>
            </li>
          );
        })}
      </ul>

      {p.separated && p.separated.length > 0 && (
        <section className="side-singles" aria-label="Enkeltklip hver for sig">
          <div className="side-head sub">
            <h2>Enkeltklip</h2>
            <span className="muted small">{p.separated.length} klip · hver for sig</span>
          </div>
          <div className="single-grid">
            {p.separated.map((c) => (
              <button
                key={c.id}
                className={`single ${c.id === p.selectedId ? 'on' : ''} ${c.included ? '' : 'off'}`}
                onClick={() => p.onSelectClip(c.id)}
                aria-label={`Enkeltklip kl. ${fmtTime(clipDate(c, p.datePref).ms)}`}
              >
                {c.thumb ? <img src={c.thumb} alt="" /> : <span className="ph" />}
                {c.included && (
                  <span className="single-check" aria-hidden>
                    <Check size={10} />
                  </span>
                )}
              </button>
            ))}
          </div>
          <p className="muted small">Hænger med sikkerhed ikke sammen med andet. De bliver til separate videoer.</p>
          <button className="text-btn" onClick={p.onUnseparate}>
            Tag dem med i den samlede video i stedet
          </button>
        </section>
      )}

      {p.items.length === 0 && !(p.separated && p.separated.length) && (
        <p className="muted small side-empty">
          {p.pick === 'unchecked' && p.pickCounts.checked > 0 ? 'Du har været hele listen igennem.' : 'Ingen klip i dette filter.'}
        </p>
      )}

      {p.unsure.length > 0 && p.filter !== 'unsure' && (
        <button
          className="side-unsure"
          onClick={() => {
            p.onFilter('unsure');
            p.onSelectClip(p.unsure[0].id);
          }}
        >
          <Alert />
          <span>
            <strong>
              {p.unsure.length} klip skal tjekkes.
            </strong>{' '}
            {p.unsure.length === 1 ? 'Det ligner' : 'De ligner'} enkeltklip, men vi er ikke helt sikre.
          </span>
        </button>
      )}
    </aside>
  );
}
