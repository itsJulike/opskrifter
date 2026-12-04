interface Props {
  min: number;
  max: number;
  start: number;
  end: number;
  step?: number;
  playhead?: number;
  onChange: (start: number, end: number) => void;
  onScrub?: (time: number) => void;
}

/** Dual-range slider: to håndtag (start/slut) over samme spor + afspilningsmarkør. */
export function RangeSlider({ min, max, start, end, step = 0.01, playhead, onChange, onScrub }: Props) {
  const span = max - min || 1;
  const pct = (v: number) => ((v - min) / span) * 100;
  const minGap = Math.min(0.1, span / 10);

  return (
    <div className="range">
      <div className="range-track" />
      <div className="range-selected" style={{ left: `${pct(start)}%`, width: `${pct(end) - pct(start)}%` }} />
      {playhead != null && <div className="range-playhead" style={{ left: `${pct(playhead)}%` }} />}
      <input
        type="range"
        aria-label="Starttidspunkt"
        min={min}
        max={max}
        step={step}
        value={start}
        onChange={(e) => {
          const v = Math.min(Number(e.target.value), end - minGap);
          onChange(Math.max(min, v), end);
          onScrub?.(Math.max(min, v));
        }}
      />
      <input
        type="range"
        aria-label="Sluttidspunkt"
        min={min}
        max={max}
        step={step}
        value={end}
        onChange={(e) => {
          const v = Math.max(Number(e.target.value), start + minGap);
          onChange(start, Math.min(max, v));
          onScrub?.(Math.min(max, v));
        }}
      />
    </div>
  );
}
