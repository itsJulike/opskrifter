import type { Clip, ExportProgress, ExportSettings } from '../types';
import { formatBytes, formatDuration, trimmedDuration } from '../lib/format';
import { autoShortSide, targetSize } from '../lib/engine';

export interface ExportResult {
  blob: Blob;
  url: string;
  size: number;
  fileName: string;
  label: string;
  clipCount: number;
  /** Sat når resultatet er flere separate videoer (blob er så en ZIP). */
  files?: File[];
}

interface Props {
  clips: Clip[];
  isMobile: boolean;
  settings: ExportSettings;
  onSettings: (s: ExportSettings) => void;
  progress: ExportProgress | null;
  running: boolean;
  error: string | null;
  result: ExportResult | null;
  log: string[];
  onExport: () => void;
  onPreview: () => void;
  onCancel: () => void;
  onDismissResult: () => void;
}

const SOFT_LIMIT_BYTES = 1.5 * 1024 ** 3;
const SOFT_LIMIT_SECONDS = 20 * 60;

export function ExportPanel(p: Props) {
  const included = p.clips.filter((c) => c.included && c.status !== 'error' && c.status !== 'loading');
  const totalDur = included.reduce((a, c) => a + trimmedDuration(c), 0);
  const totalBytes = included.reduce((a, c) => a + c.size, 0);
  const pending = p.clips.some((c) => c.status === 'loading');
  const { w, h } = targetSize(included, p.settings);
  const set = <K extends keyof ExportSettings>(k: K, v: ExportSettings[K]) => p.onSettings({ ...p.settings, [k]: v });
  // Groft skøn: x264 i single-threaded wasm koder ca. 15–40 fps ved 720p afhængigt af maskinen.
  const pixelsFactor = (w * h) / (720 * 1280);
  const speedFactor = { ultrafast: 0.5, superfast: 0.65, veryfast: 0.8, faster: 1, medium: 1.6 }[p.settings.preset];
  // Telefoner koder typisk 3–4 gange langsommere end en computer.
  const estSeconds = ((totalDur * p.settings.fps * pixelsFactor * speedFactor) / 25) * (p.isMobile ? 3.5 : 1);
  const shareFiles = p.result
    ? p.result.files ?? [new File([p.result.blob], p.result.fileName, { type: p.result.blob.type || 'video/mp4' })]
    : null;
  const canShare = !!shareFiles && typeof navigator.canShare === 'function' && navigator.canShare({ files: shareFiles });
  const share = async () => {
    if (!shareFiles) return;
    try {
      await navigator.share({ files: shareFiles });
    } catch {
      /* brugeren lukkede del-menuen */
    }
  };

  return (
    <section className="export" aria-label="Eksport">
      <h2>Saml og eksportér</h2>

      <div className="export-grid">
        <label>
          Opløsning
          <select
            value={p.settings.shortSide}
            onChange={(e) =>
              set('shortSide', (e.target.value === 'auto' ? 'auto' : Number(e.target.value)) as ExportSettings['shortSide'])
            }
            disabled={p.running}
          >
            <option value="auto">Som klippene ({autoShortSide(included)}p)</option>
            <option value={480}>480p (hurtigst)</option>
            <option value={720}>720p (anbefalet)</option>
            <option value={1080}>1080p (langsom)</option>
          </select>
        </label>
        <label>
          Format
          <select value={p.settings.orientation} onChange={(e) => set('orientation', e.target.value as ExportSettings['orientation'])} disabled={p.running}>
            <option value="auto">Som klippene</option>
            <option value="portrait">Stående 9:16</option>
            <option value="landscape">Liggende 16:9</option>
            <option value="square">Kvadratisk 1:1</option>
          </select>
        </label>
        <label>
          Kanter
          <select value={p.settings.fit} onChange={(e) => set('fit', e.target.value as ExportSettings['fit'])} disabled={p.running}>
            <option value="fill">Fyld billedet (beskær kanter)</option>
            <option value="fit">Vis hele billedet (sorte kanter)</option>
          </select>
        </label>
        <label>
          Billeder/sek
          <select value={p.settings.fps} onChange={(e) => set('fps', Number(e.target.value) as ExportSettings['fps'])} disabled={p.running}>
            <option value={25}>25</option>
            <option value={30}>30</option>
            <option value={60}>60</option>
          </select>
        </label>
        <label>
          Kvalitet
          <select value={p.settings.crf} onChange={(e) => set('crf', Number(e.target.value))} disabled={p.running}>
            <option value={18}>Høj (store filer)</option>
            <option value={23}>Normal</option>
            <option value={28}>Lav (små filer)</option>
          </select>
        </label>
        <label>
          Hastighed
          <select value={p.settings.preset} onChange={(e) => set('preset', e.target.value as ExportSettings['preset'])} disabled={p.running}>
            <option value="ultrafast">Hurtigst</option>
            <option value="superfast">Meget hurtig</option>
            <option value="veryfast">Hurtig (anbefalet)</option>
            <option value="faster">Balanceret</option>
            <option value="medium">Bedste komprimering</option>
          </select>
        </label>
      </div>

      <p className="export-summary">
        <strong>{included.length}</strong> klip · <strong>{formatDuration(totalDur)}</strong> · {w}×{h} H.264/AAC ·{' '}
        <span className="muted">
          {formatBytes(totalBytes)} kildedata · ca. {Math.max(1, Math.round(estSeconds / 60))} min at behandle
        </span>
      </p>

      {(totalBytes > SOFT_LIMIT_BYTES || totalDur > SOFT_LIMIT_SECONDS) && (
        <p className="notice warn">
          Det er en stor samling. Browseren har begrænset hukommelse til videobehandling (typisk 2–4 GB).
          Fejler eksporten, så eksportér én sektion ad gangen eller vælg 480p/720p.
        </p>
      )}
      {pending && <p className="notice">Venter på at alle klip er læst…</p>}
      {p.isMobile && p.running && (
        <p className="notice warn">
          📱 Bliv på denne side, til eksporten er færdig. Skifter du app eller låser telefonen, stopper Safari
          behandlingen. Skærmen holdes tændt automatisk, så længe du bliver her.
        </p>
      )}

      {!p.running ? (
        <div className="export-buttons">
          <button className="big" onClick={p.onPreview} disabled={!included.length}>
            ▶ Forhåndsvis samlet video
          </button>
          <button className="primary big" onClick={p.onExport} disabled={!included.length || pending}>
            🎬 Saml og eksportér video
          </button>
        </div>
      ) : (
        <button className="big" onClick={p.onCancel}>
          Annullér
        </button>
      )}

      {p.progress && (p.running || p.progress.step === 'done') && (
        <div className="progress" role="status" aria-live="polite">
          <div className="progress-bar">
            <div style={{ width: `${Math.round(p.progress.ratio * 100)}%` }} />
          </div>
          <div className="progress-text">
            <span>{p.progress.message}</span>
            <span>{Math.round(p.progress.ratio * 100)} %</span>
          </div>
        </div>
      )}

      {p.error && (
        <div className="notice danger" role="alert">
          <strong>Eksporten fejlede.</strong>
          <pre>{p.error}</pre>
        </div>
      )}

      {p.result && (
        <div className="result">
          {p.result.files ? (
            <ul className="result-files">
              {p.result.files.map((f) => (
                <li key={f.name}>
                  🎞 {f.name} <span className="muted">{formatBytes(f.size)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <video src={p.result.url} controls playsInline />
          )}
          <div className="result-actions">
            {canShare && (
              <button className="primary big" onClick={() => void share()}>
                {p.isMobile ? '📲 Gem i Fotos / del' : '📲 Del'}
              </button>
            )}
            <a
              className={`button big ${canShare ? '' : 'primary'}`}
              href={p.result.url}
              download={p.result.fileName}
            >
              ⬇ Download{p.result.files ? ' ZIP' : ''} ({formatBytes(p.result.size)})
            </a>
            <button className="link" onClick={p.onDismissResult}>
              Luk
            </button>
          </div>
          <p className="muted small">
            {p.result.fileName} · {p.result.label} · {p.result.clipCount} klip
            {canShare &&
              p.isMobile &&
              (p.result.files
                ? ` · Vælg "Gem ${p.result.files.length} videoer" i del-menuen for at lægge dem i Fotos.`
                : ' · Vælg "Gem video" i del-menuen for at lægge den i Fotos.')}
          </p>
        </div>
      )}

      {p.log.length > 0 && (
        <details className="log">
          <summary>FFmpeg-log</summary>
          <pre>{p.log.slice(-200).join('\n')}</pre>
        </details>
      )}
    </section>
  );
}
