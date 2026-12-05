import type { Signature } from './lib/continuity';

export type ClipStatus = 'loading' | 'ready' | 'no-preview' | 'error';

/** Hvor et klips tidsstempel kommer fra. */
export type DateSource = 'metadata' | 'filename' | 'modified';
export type DatePreference = 'auto' | DateSource;

export interface Clip {
  id: string;
  file: File;
  /** Object-URL til afspilning i browseren. */
  url: string;
  name: string;
  size: number;
  /** Varighed i sekunder (null indtil den er læst). */
  duration: number | null;
  width: number | null;
  height: number | null;
  /** Alle de tidsstempler vi har kunnet finde (ms siden 1970). */
  dates: Partial<Record<DateSource, number>>;
  thumb: string | null;
  status: ClipStatus;
  error?: string;
  /** Med i den samlede video? */
  included: boolean;
  /** Trim i sekunder. trimEnd = null betyder "til slutningen". */
  trimStart: number;
  trimEnd: number | null;
  /** Importeret i en tidligere session (ifølge den lokale importhistorik). */
  seenBefore: boolean;
  /** ZIP-filen klippet kom fra, hvis det kom fra en ZIP. */
  source?: string;
  /** Små billeder fra start og slut, til at finde dele af samme optagelse. */
  sig?: Signature;
  /** Navn, brugeren har givet optagelsen (gemt på dens første klip). */
  title?: string;
}

export type GroupMode = 'recording' | 'gap' | 'day' | 'none';

export interface ExportSettings {
  /** Den korte side, fx 720 → 720×1280 i portræt. 'auto' = som klippene (højst 720). */
  shortSide: 'auto' | 480 | 720 | 1080;
  orientation: 'auto' | 'portrait' | 'landscape' | 'square';
  /** 'fill' beskærer kanterne, så billedet fylder hele rammen; 'fit' viser hele billedet med sorte kanter. */
  fit: 'fill' | 'fit';
  fps: 25 | 30 | 60;
  crf: number;
  preset: 'ultrafast' | 'superfast' | 'veryfast' | 'faster' | 'medium';
}

export interface ExportProgress {
  /** 0–1 samlet fremdrift. */
  ratio: number;
  message: string;
  step: 'loading' | 'encoding' | 'joining' | 'done';
}
