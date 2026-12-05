import type { Clip, ExportSettings } from '../../types';
import { SIG_H, SIG_W, type Signature } from '../continuity';

const N = SIG_W * SIG_H;
export const frame = (v: number) => new Uint8Array(N).fill(v);
/** Signatur hvor start- og slutbillederne har ensfarvet lysstyrke. */
export const sig = (start: number, end: number): Signature => ({ s0: frame(start), s1: frame(start), e1: frame(end), e0: frame(end) });

let n = 0;
export function clip(p: Partial<Clip> & { t?: number } = {}): Clip {
  const id = p.id ?? `c${++n}`;
  const t = p.t ?? 0;
  return {
    id,
    file: new File([], `${id}.mp4`),
    url: '',
    name: `${id}.mp4`,
    size: 0,
    duration: 10,
    width: 480,
    height: 854,
    dates: { metadata: t },
    thumb: null,
    status: 'ready',
    included: true,
    trimStart: 0,
    trimEnd: null,
    seenBefore: false,
    ...p,
  };
}
export const timeOf = (c: Clip) => c.dates.metadata ?? 0;

export const settings = (p: Partial<ExportSettings> = {}): ExportSettings => ({
  shortSide: 'auto',
  orientation: 'auto',
  fit: 'fill',
  fps: 30,
  crf: 23,
  preset: 'veryfast',
  ...p,
});
