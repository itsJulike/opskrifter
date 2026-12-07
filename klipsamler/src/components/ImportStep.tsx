import { Arrow, Download, Info, Lock, Upload } from './Icons';
import { native } from '../lib/native';

export const DESKTOP_URL = 'https://github.com/itsJulike/opskrifter/releases/tag/klipsamler-desktop';

interface Props {
  isTouch: boolean;
  onPick: () => void;
  busy: string | null;
  /** Antal klip der allerede er indlæst (når man går tilbage til trin 1). */
  existing: number;
  onContinue: () => void;
}

export function ImportStep({ isTouch, onPick, busy, existing, onContinue }: Props) {
  return (
    <main className="import-step">
      <div className="import-intro">
        <h1>Saml dine Snapchat-klip til én video</h1>
        <p>
          Klipsamler finder selv de klip, der hører til samme optagelse, sætter dem i rækkefølge og samler dem. Dine videoer
          forlader aldrig {isTouch ? 'telefonen' : 'computeren'}.
        </p>
      </div>

      <button className="dropzone" onClick={onPick} disabled={!!busy}>
        <span className="dz-icon">
          <Upload />
        </span>
        {busy ? (
          <>
            <span className="dz-title">
              <span className="spinner" aria-hidden /> {busy}
            </span>
            <span className="muted">Det kan tage lidt tid med store udtræk.</span>
          </>
        ) : (
          <>
            <span className="dz-title">{isTouch ? 'Vælg fra Filer' : 'Træk ZIP-filer eller videoer herind'}</span>
            <span className="muted">ZIP fra Snapchats "Download my data" · MP4 · MOV · snap- og chathistorik (HTML) · flere på én gang</span>
            <span className="btn primary big">{existing ? 'Tilføj flere filer' : 'Vælg filer'}</span>
          </>
        )}
      </button>

      {existing > 0 && (
        <button className="btn big" onClick={onContinue}>
          Fortsæt med dine {existing} klip <Arrow />
        </button>
      )}

      {isTouch ? (
        <div className="tips">
          <p className="callout">
            <Info />
            <span>Brug Filer-appen frem for Fotos. Fotos kan give klippene en ny dato, så rækkefølgen bliver forkert.</span>
          </p>
          <p className="callout">
            <Lock />
            <span>Alt sker på telefonen. Dine videoer bliver ikke uploadet.</span>
          </p>
        </div>
      ) : (
        <ol className="how">
          <li>
            <span className="mono num">01</span>
            <h2>Importér</h2>
            <p>Træk hele ZIP-udtrækket ind. Videoerne pakkes ud, alt andet springes over. Klip, du har haft inde før, markeres.</p>
          </li>
          <li>
            <span className="mono num">02</span>
            <h2>Gennemse</h2>
            <p>Se hver optagelse afspillet i ét stræk. Ret, hvis to klip ikke hører sammen, og beskær starten eller slutningen.</p>
          </li>
          <li>
            <span className="mono num">03</span>
            <h2>Eksportér</h2>
            <p>Få én samlet MP4, og enkeltklippene som separate videoer. Klar til at gemme eller dele.</p>
          </li>
        </ol>
      )}

      {!isTouch && !native && (
        <p className="callout desktop-tip">
          <Download size={16} />
          <span>
            Mange klip? <a href={DESKTOP_URL} target="_blank" rel="noreferrer">Hent Klipsamler til Windows</a>. Pc-appen bruger
            hele computerens kraft, sætter optagelser sammen uden genkodning og gemmer videoerne direkte i en mappe.
          </span>
        </p>
      )}

      <p className="muted small">
        Har du ikke dine data endnu?{' '}
        <a href="https://accounts.snapchat.com/" target="_blank" rel="noreferrer">
          Bestil dem hos Snapchat
        </a>{' '}
        under "My Data", og vælg gemte medier og chathistorik.
      </p>
    </main>
  );
}
