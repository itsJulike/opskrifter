/** Pc-appens videomotor (Electron). Findes kun, når appen kører som pc-app – ellers undefined. */
import type { ExportProgress, ExportSettings } from '../types';
import { CancelledError, type ProbeResult } from './engine';

export interface NativeJob {
  outDir: string;
  settings: ExportSettings;
  /** Må utrimmede klip sættes sammen uden genkodning (kun når opløsning og retning er "som klippene"). */
  copyAllowed: boolean;
  hw: string | null;
  groups: { name: string; w: number; h: number; files: { path: string; trimStart: number; trimEnd: number | null; duration: number | null }[] }[];
}

export interface NativeResult {
  files: { name: string; size: number }[];
  counts: { copied: number; joined: number; encoded: number };
}

export interface UpdateState {
  /** idle: intet nyt · downloading: henter · ready: installeres ved lukning · available-portable: hent selv */
  status: 'idle' | 'downloading' | 'ready' | 'available-portable';
  current: string;
  version?: string;
  percent?: number;
}

interface KlipNative {
  platform: string;
  pathFor(file: File): string;
  materialize(file: File): Promise<string>;
  probe(path: string): Promise<ProbeResult & { thumb: string | null }>;
  hardware(): Promise<{ name: string; label: string } | null>;
  chooseFolder(suggested: string): Promise<string | null>;
  openFolder(dir: string): Promise<string>;
  exportGroups(jobId: string, job: NativeJob, onProgress: (p: { ratio: number; message: string }) => void): Promise<NativeResult>;
  cancel(jobId: string): Promise<void>;
  updateState(): Promise<UpdateState>;
  onUpdate(fn: (s: UpdateState) => void): void;
  installUpdate(): Promise<void>;
  openUpdatePage(): Promise<void>;
}

export const native: KlipNative | undefined = (window as unknown as { klipNative?: KlipNative }).klipNative;

const paths = new WeakMap<File, Promise<string>>();
/** Filens sti på disken; filer uden sti (fx pakket ud af en ZIP) skrives først til en midlertidig fil. */
export function pathOf(file: File): Promise<string> {
  let p = paths.get(file);
  if (!p) {
    const direct = native!.pathFor(file);
    p = direct ? Promise.resolve(direct) : native!.materialize(file);
    paths.set(file, p);
  }
  return p;
}

/** Kører en eksport i pc-appen og videregiver fremdrift; afbrydes via signal. */
export async function nativeExport(job: NativeJob, signal: AbortSignal, onProgress: (p: ExportProgress) => void): Promise<NativeResult> {
  const id = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const abort = () => void native!.cancel(id);
  signal.addEventListener('abort', abort);
  try {
    return await native!.exportGroups(id, job, (p) => onProgress({ ratio: p.ratio, step: 'encoding', message: p.message }));
  } catch (err) {
    if (signal.aborted || (err instanceof Error && err.message.includes('CANCELLED'))) throw new CancelledError();
    throw err;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
