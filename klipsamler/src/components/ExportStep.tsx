import { useState } from 'react';
import type { Clip, ExportProgress, ExportSettings } from '../types';
import { Player } from './Player';
import { formatBytes, formatDuration, trimmedDuration } from '../lib/format';
import { autoShortSide, targetSize } from '../lib/engine';
import { native } from '../lib/native';
import { Alert, Back, Check, Close, Download, Film, Play, Share } from './Icons';

export interface ExportResult {
  /** Webappen: filen (eller ZIP'en) i hukommelsen. */
  blob?: Blob;
  url?: string;
  /** Pc-appen: mappen, videoerne er gemt i. */
  folder?: string;
  saved?: { name: string; size: number }[];
  counts?: { copied: number; joined: number; encoded: number };
  size: number;
  fileName: string;
  label: string;
  clipCount: number;
  /** Sat når resultatet er flere separate videoer (blob er så en ZIP). */
  files?: File[];
}

export type ExportPhase = 'main' | 'singles';

interface Props {
  /** Klippene i den samlede video (allerede filtreret til dem, der er med). */
  main: Clip[];
  mainLabel: string;
  /** Kun en del eksporteres (én optagelse eller én samtale). */
  scoped: boolean;
  /** Sat når kun én optagelse eksporteres. */
  onClearScope?: () => void;
  /** null = valget vises ikke (kun én optagelse). */
  outputMode: 'one' | 'perRecording' | null;
  onOutputMode: (m: 'one' | 'perRecording') => void;
  groupCount: number;
  /** Sekunder video, der skal genkodes (resten kopieres eller sættes sammen uden genkodning). */
  encodeDur: number;
  /** Videoer, der kan laves uden genkodning. */
  fastCount: number;
  singles: Clip[];
  /** Fx "4 optagelser + 6 enkeltklip · 14 klip · én MP4". */
  description: string;
  settings: ExportSettings;
  onSettings: (s: ExportSettings) => void;
  pending: boolean;
  running: boolean;
  phase: ExportPhase | null;
  progress: ExportProgress | null;
  error: string | null;
  results: ExportResult[];
  log: string[];
  isMobile: boolean;
  onStart: () => void;
  onCancel: () => void;
  onBack: () => void;
  onReset: () => void;
}

const SOFT_LIMIT_BYTES = 1.5 * 1024 ** 3;
const SOFT_LIMIT_SECONDS = 20 * 60;

function Thumbs({ clips }: { clips: Clip[] }) {
  return (
    <span className="thumbs big" aria-hidden>
      {clips.slice(0, 3).map((c) => (c.thumb ? <img key={c.id} src={c.thumb} alt="" /> : <span key={c.id} className="ph" />))}
    </span>
  );
}

function Segmented<T extends string | number>(props: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled: boolean }) {
  return (
    <div className="field">
      <span className="field-label">{props.label}</span>
      <div className="segmented" role="radiogroup" aria-label={props.label}>
        {props.options.map(([v, text]) => (
          <button
            key={String(v)}
            role="radio"
            aria-checked={props.value === v}
            className={props.value === v ? 'on' : ''}
            onClick={() => props.onChange(v)}
            disabled={props.disabled}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function FolderCard({ r }: { r: ExportResult }) {
  const saved = r.saved ?? [];
  const c = r.counts;
  const fast = c ? c.copied + c.joined : 0;
  return (
    <div className="result-card">
      <ul className="file-list">
        {saved.slice(0, 200).map((f) => (
          <li key={f.name}>
            <Film size={16} /> <span>{f.name}</span> <span className="muted">{formatBytes(f.size)}</span>
          </li>
        ))}
        {saved.length > 200 && <li className="muted">… og {saved.length - 200} mere</li>}
      </ul>
      <div className="result-info">
        <span className="ok-dot">
          <Check size={14} />
        </span>
        <div>
          <h3>{saved.length === 1 ? 'Din video er gemt' : `${saved.length} videoer er gemt`}</h3>
          <p className="muted small">
            {r.label} · {r.clipCount} klip · {formatBytes(r.size)}
            {c && fast > 0 && ` · ${fast} uden genkodning`}
          </p>
          <p className="muted small folder-path">{r.folder}</p>
        </div>
      </div>
      <div className="btn-col">
        <button className="btn primary big" onClick={() => void native?.openFolder(r.folder!)}>
          <Film /> Åbn mappen
        </button>
      </div>
    </div>
  );
}

function ResultCard({ r, isMobile }: { r: ExportResult; isMobile: boolean }) {
  if (r.folder) return <FolderCard r={r} />;
  const blob = r.blob!;
  const files = r.files ?? [new File([blob], r.fileName, { type: blob.type || 'video/mp4' })];
  const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files });
  const share = async () => {
    try {
      await navigator.share({ files });
    } catch {
      /* del-menuen blev lukket */
    }
  };
  return (
    <div className="result-card">
      {r.files ? (
        <ul className="file-list">
          {r.files.map((f) => (
            <li key={f.name}>
              <Film size={16} /> <span>{f.name}</span> <span className="muted">{formatBytes(f.size)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <video src={r.url} controls playsInline />
      )}
      <div className="result-info">
        <span className="ok-dot">
          <Check size={14} />
        </span>
        <div>
          <h3>{r.files ? `${r.files.length} enkeltklip` : 'Din video er klar'}</h3>
          <p className="muted small">
            {r.label} · {r.clipCount} klip · {formatBytes(r.size)}
          </p>
        </div>
      </div>
      <div className="btn-col">
        {canShare && (
          <button className="btn primary big" onClick={() => void share()}>
            <Share /> {isMobile ? (r.files ? `Gem alle ${r.files.length} i Fotos` : 'Gem i Fotos') : 'Del'}
          </button>
        )}
        <a className={`btn big ${canShare ? '' : 'primary'}`} href={r.url} download={r.fileName}>
          <Download /> Download{r.files ? ' ZIP' : ''} ({formatBytes(r.size)})
        </a>
      </div>
    </div>
  );
}

export function ExportStep(p: Props) {
  const { settings: s } = p;
  const set = <K extends keyof ExportSettings>(k: K, v: ExportSettings[K]) => p.onSettings({ ...s, [k]: v });
  const mainDur = p.main.reduce((a, c) => a + trimmedDuration(c), 0);
  const singlesDur = p.singles.reduce((a, c) => a + trimmedDuration(c), 0);
  const bytes = p.main.reduce((a, c) => a + c.size, 0);
  const { w, h } = targetSize(p.main.length ? p.main : p.singles, s);
  const pixels = (w * h) / (720 * 1280);
  const speed = { ultrafast: 0.5, superfast: 0.65, veryfast: 0.8, faster: 1, medium: 1.6 }[s.preset];
  // Webappens FFmpeg kører på én kerne i browseren; pc-appens bruger alle kerner (og evt. grafikkortet).
  const estSec = ((p.encodeDur * s.fps * pixels * speed) / 25) * (native ? 0.12 : p.isMobile ? 3.5 : 1);
  const estText =
    p.encodeDur < 1
      ? 'intet skal genkodes, så det går hurtigt'
      : `ca. ${Math.max(1, Math.round(estSec / 60))} min at behandle${p.fastCount ? ` (${p.fastCount} videoer uden genkodning)` : ''}`;
  const nothing = !p.main.length && !p.singles.length;
  const done = !p.running && p.results.length > 0;
  const pct = Math.round((p.progress?.ratio ?? 0) * 100);
  const perRecording = p.outputMode === 'perRecording';
  const [previewing, setPreviewing] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(p.main[0]?.id ?? null);
  const showPreview = previewing && p.main.length > 0 && !p.running && !done;

  const steps: { text: string; state: 'done' | 'active' | 'todo' }[] = [];
  if (p.main.length) {
    const st = p.phase === 'singles' || done ? 'done' : p.progress?.step;
    steps.push({ text: 'Videomotor indlæst', state: st === 'loading' ? 'active' : st ? 'done' : 'todo' });
    steps.push({ text: `Koder ${p.main.length} klip til samme format`, state: st === 'encoding' ? 'active' : st === 'joining' || st === 'done' ? 'done' : 'todo' });
    if (perRecording) steps.push({ text: `Laver ${p.groupCount} videoer og ${native ? 'gemmer dem i en mappe' : 'pakker dem i én ZIP'}`, state: st === 'done' ? 'done' : st === 'encoding' ? 'active' : 'todo' });
    else steps.push({ text: 'Sætter sammen til én MP4', state: st === 'joining' ? 'active' : st === 'done' ? 'done' : 'todo' });
  }
  if (p.singles.length) {
    steps.push({ text: `Pakker ${p.singles.length} enkeltklip`, state: done ? 'done' : p.phase === 'singles' ? 'active' : 'todo' });
  }

  return (
    <main className="export-step">
      <section className="export-left" aria-label="Indhold og indstillinger">
        <button className="text-btn back" onClick={p.onBack} disabled={p.running}>
          <Back /> Tilbage til gennemse
        </button>
        <h1>{done ? 'Færdig' : 'Klar til eksport'}</h1>

        <div className="out-list">
          {p.main.length > 0 && (
            <div className="out-card">
              <Thumbs clips={p.main} />
              <span className="out-text">
                <strong>{p.scoped ? p.mainLabel : perRecording ? 'Hver optagelse for sig' : 'Samlet video'}</strong>
                <span className="muted small">
                  {p.description}
                </span>
              </span>
              <span className="mono muted small">{formatDuration(mainDur)}</span>
            </div>
          )}
          {p.singles.length > 0 && (
            <div className="out-card">
              <Thumbs clips={p.singles} />
              <span className="out-text">
                <strong>Enkeltklip hver for sig</strong>
                <span className="muted small">{p.singles.length} separate videoer · uændret kvalitet</span>
              </span>
              <span className="mono muted small">{formatDuration(singlesDur)}</span>
            </div>
          )}
          {nothing && <p className="callout">Der er ingen klip med. Gå tilbage og vælg nogle.</p>}
          {p.onClearScope && (
            <button className="text-btn" onClick={p.onClearScope} disabled={p.running}>
              Eksportér hele samlingen i stedet
            </button>
          )}
        </div>

        <div className="panel settings-panel">
          <h2>Indstillinger</h2>
          {p.outputMode && (
            <Segmented
              label="Resultat"
              value={p.outputMode}
              onChange={p.onOutputMode}
              disabled={p.running}
              options={[
                ['perRecording', `Hver for sig (${p.groupCount} videoer)`],
                ['one', 'Én samlet video'],
              ]}
            />
          )}
          <Segmented
            label="Opløsning"
            value={s.shortSide}
            onChange={(v) => set('shortSide', v)}
            disabled={p.running}
            options={[
              ['auto', `Som klippene · ${autoShortSide(p.main.length ? p.main : p.singles)}p`],
              [720, '720p'],
              [1080, '1080p'],
            ]}
          />
          <Segmented
            label="Billedformat"
            value={s.fit}
            onChange={(v) => set('fit', v)}
            disabled={p.running}
            options={[
              ['fill', 'Fyld rammen'],
              ['fit', 'Vis hele billedet'],
            ]}
          />
          <details className="more">
            <summary>Flere indstillinger</summary>
            <div className="more-grid">
              <label>
                Format
                <select value={s.orientation} onChange={(e) => set('orientation', e.target.value as ExportSettings['orientation'])} disabled={p.running}>
                  <option value="auto">Som klippene</option>
                  <option value="portrait">Stående 9:16</option>
                  <option value="landscape">Liggende 16:9</option>
                  <option value="square">Kvadratisk 1:1</option>
                </select>
              </label>
              <label>
                Billeder/sek
                <select value={s.fps} onChange={(e) => set('fps', Number(e.target.value) as ExportSettings['fps'])} disabled={p.running}>
                  <option value={25}>25</option>
                  <option value={30}>30</option>
                  <option value={60}>60</option>
                </select>
              </label>
              <label>
                Kvalitet
                <select value={s.crf} onChange={(e) => set('crf', Number(e.target.value))} disabled={p.running}>
                  <option value={18}>Høj (store filer)</option>
                  <option value={23}>Normal</option>
                  <option value={28}>Lav (små filer)</option>
                </select>
              </label>
              <label>
                Hastighed
                <select value={s.preset} onChange={(e) => set('preset', e.target.value as ExportSettings['preset'])} disabled={p.running}>
                  <option value="ultrafast">Hurtigst</option>
                  <option value="superfast">Meget hurtig</option>
                  <option value="veryfast">Hurtig (anbefalet)</option>
                  <option value="faster">Balanceret</option>
                  <option value="medium">Bedste komprimering</option>
                </select>
              </label>
            </div>
          </details>
          {p.main.length > 0 && (
            <p className="muted small">
              {w}×{h} · H.264/AAC · {formatBytes(bytes)} kildedata · {estText}
            </p>
          )}
        </div>
      </section>

      <section className="export-right" aria-label="Fremdrift og resultat">
        {done ? (
          <>
            {p.results.map((r) => (
              <ResultCard key={r.url ?? r.folder ?? r.fileName} r={r} isMobile={p.isMobile} />
            ))}
            <button className="text-btn" onClick={p.onReset}>
              Eksportér igen med andre indstillinger
            </button>
          </>
        ) : p.running || p.error ? (
          <div className="panel progress-panel">
            {p.error ? (
              <p className="callout danger">
                <Alert />
                <span>
                  <strong>Eksporten fejlede.</strong>
                  <pre>{p.error}</pre>
                </span>
              </p>
            ) : (
              <>
                <div className="progress-top">
                  <span className="muted small">{p.phase === 'singles' ? 'Pakker enkeltklip' : 'Samler video'}</span>
                  <span className="big-pct">{pct} %</span>
                  <span>{p.progress?.message ?? 'Starter…'}</span>
                </div>
                <div className="bar big">
                  <span style={{ width: `${pct}%` }} />
                </div>
              </>
            )}
            <ol className="steps">
              {steps.map((st) => (
                <li key={st.text} className={st.state}>
                  <span className="step-dot">{st.state === 'done' && <Check size={10} />}</span>
                  {st.text}
                </li>
              ))}
            </ol>
            <div className="progress-foot">
              <span className="muted small">
                {native ? 'Du kan bruge pc\'en imens. Lad Klipsamler være åben, til den er færdig.' : p.isMobile ? 'Bliv på siden, og lås ikke telefonen, til den er færdig.' : 'Lad fanen være åben, til den er færdig.'}
              </span>
              {p.running ? (
                <button className="btn" onClick={p.onCancel}>
                  Annullér
                </button>
              ) : (
                <button className="btn primary" onClick={p.onStart}>
                  Prøv igen
                </button>
              )}
            </div>
          </div>
        ) : showPreview ? (
          <div className="panel export-preview">
            <Player
              clips={p.main}
              currentId={previewId}
              onCurrentChange={setPreviewId}
              width={w}
              height={h}
              fill={s.fit === 'fill'}
              title={perRecording ? 'Alle optagelser efter hinanden' : 'Hele videoen'}
              subtitle={`${p.main.length} klip · ${formatDuration(mainDur)}`}
              actions={
                <button className="btn small" onClick={() => setPreviewing(false)}>
                  <Close size={14} /> Luk
                </button>
              }
            />
            <button className="btn primary huge" onClick={p.onStart} disabled={nothing || p.pending}>
              Eksportér
            </button>
          </div>
        ) : (
          <div className="panel start-panel">
            <h2>Alt klar</h2>
            <p className="muted">
              {p.main.length > 0 && (perRecording ? `Du får ${p.groupCount} videoer, én pr. optagelse og enkeltklip, ${native ? 'i en mappe, du vælger' : 'i én ZIP'}` : `Du får én MP4 på ${formatDuration(mainDur)}`)}
              {p.main.length > 0 && p.singles.length > 0 && ' og '}
              {p.singles.length > 0 && `${p.singles.length} enkeltklip som separate videoer`}
              {nothing ? 'Der er ikke noget at eksportere.' : '.'}
            </p>
            {!native && (bytes > SOFT_LIMIT_BYTES || mainDur > SOFT_LIMIT_SECONDS) && (
              <p className="callout warn">
                <Alert />
                <span>
                  Det er en stor samling. Browseren har begrænset hukommelse til video. Fejler det, så eksportér én optagelse ad
                  gangen, eller vælg en lavere opløsning.
                </span>
              </p>
            )}
            {p.pending && <p className="muted small">Venter på, at alle klip er læst…</p>}
            {p.main.length > 0 && (
              <button className="btn big" onClick={() => setPreviewing(true)}>
                <Play size={16} /> Afspil hele videoen først
              </button>
            )}
            <button className="btn primary huge" onClick={p.onStart} disabled={nothing || p.pending}>
              Eksportér
            </button>
          </div>
        )}
        {p.log.length > 0 && (
          <details className="log">
            <summary>Teknisk log</summary>
            <pre>{p.log.slice(-200).join('\n')}</pre>
          </details>
        )}
      </section>
    </main>
  );
}
