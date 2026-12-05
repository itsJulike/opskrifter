/** Små streg-ikoner (arver tekstfarven via currentColor). */
type P = { size?: number };
const svg = (size: number, children: React.ReactNode, vb = 18) => (
  <svg width={size} height={size} viewBox={`0 0 ${vb} ${vb}`} aria-hidden="true" focusable="false">
    {children}
  </svg>
);
const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export const Logo = ({ size = 26 }: P) => (
  <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden="true">
    <rect x="1" y="1" width="24" height="24" rx="7" fill="var(--accent)" />
    <path d="M8 9h10M8 13h6M8 17h10" stroke="var(--accent-ink)" strokeWidth="2.2" strokeLinecap="round" />
  </svg>
);
export const Play = ({ size = 18 }: P) => svg(size, <path d="M5.5 3.5v11l9-5.5z" fill="currentColor" />);
export const Pause = ({ size = 18 }: P) => svg(size, <path d="M5 3.5h2.6v11H5zM10.4 3.5H13v11h-2.6z" fill="currentColor" />);
export const Prev = ({ size = 18 }: P) => svg(size, <path d="M5 4v10M14 4.5v9L7.5 9z" {...S} />);
export const Next = ({ size = 18 }: P) => svg(size, <path d="M13 4v10M4 4.5v9L10.5 9z" {...S} />);
export const Check = ({ size = 12 }: P) => svg(size, <path d="M3.5 9.3l3 3 7-7.6" {...S} strokeWidth={2.2} />);
export const Lock = ({ size = 14 }: P) =>
  svg(size, <><rect x="3.5" y="8" width="11" height="8" rx="2" {...S} /><path d="M6 8V6a3 3 0 016 0v2" {...S} /></>);
export const Upload = ({ size = 28 }: P) =>
  svg(size, <><path d="M9 11.5V2.8M5.6 6.2L9 2.8l3.4 3.4" {...S} /><path d="M3 10.5v3.5A1.8 1.8 0 004.8 15.8h8.4A1.8 1.8 0 0015 14v-3.5" {...S} /></>);
export const Arrow = ({ size = 16 }: P) => svg(size, <path d="M3.5 9h11M10 4.5L14.5 9 10 13.5" {...S} />);
export const Back = ({ size = 16 }: P) => svg(size, <path d="M14.5 9h-11M8 4.5L3.5 9 8 13.5" {...S} />);
export const More = ({ size = 18 }: P) =>
  svg(size, <><circle cx="4" cy="9" r="1.4" fill="currentColor" /><circle cx="9" cy="9" r="1.4" fill="currentColor" /><circle cx="14" cy="9" r="1.4" fill="currentColor" /></>);
export const Scissors = ({ size = 16 }: P) =>
  svg(size, <><circle cx="4.5" cy="5" r="2.3" {...S} /><circle cx="4.5" cy="13" r="2.3" {...S} /><path d="M6.5 6.3L15 13.5M6.5 11.7L15 4.5" {...S} /></>);
export const Split = ({ size = 16 }: P) => svg(size, <path d="M9 2.5v13M4 6l-2.5 3L4 12M14 6l2.5 3L14 12" {...S} />);
export const Trash = ({ size = 16 }: P) =>
  svg(size, <path d="M3 5h12M7.2 5V3.4h3.6V5M4.6 5l.8 10h7.2l.8-10" {...S} />);
export const Up = ({ size = 16 }: P) => svg(size, <path d="M9 14V4M4.5 8.5L9 4l4.5 4.5" {...S} />);
export const Down = ({ size = 16 }: P) => svg(size, <path d="M9 4v10M4.5 9.5L9 14l4.5-4.5" {...S} />);
export const Info = ({ size = 16 }: P) =>
  svg(size, <><circle cx="9" cy="9" r="7" {...S} strokeWidth={1.5} /><path d="M9 8.2v4.3M9 5.6v.3" {...S} strokeWidth={1.9} /></>);
export const Alert = ({ size = 16 }: P) =>
  svg(size, <><circle cx="9" cy="9" r="7" {...S} strokeWidth={1.5} /><path d="M9 5.2v4.4M9 12.4v.3" {...S} strokeWidth={1.9} /></>);
export const Download = ({ size = 18 }: P) =>
  svg(size, <><path d="M9 2.8v8.7M5.6 8.1L9 11.5l3.4-3.4" {...S} /><path d="M3 12v2A1.8 1.8 0 004.8 15.8h8.4A1.8 1.8 0 0015 14v-2" {...S} /></>);
export const Share = ({ size = 18 }: P) =>
  svg(size, <><path d="M9 11.5V2.8M5.6 6.2L9 2.8l3.4 3.4" {...S} /><path d="M5 8.5H4.5A1.5 1.5 0 003 10v4.3a1.5 1.5 0 001.5 1.5h9a1.5 1.5 0 001.5-1.5V10a1.5 1.5 0 00-1.5-1.5H13" {...S} /></>);
export const Film = ({ size = 18 }: P) =>
  svg(size, <><rect x="3" y="2.5" width="12" height="13" rx="2" {...S} /><path d="M6 2.5v13M12 2.5v13M3 6.5h3M3 11.5h3M12 6.5h3M12 11.5h3" {...S} strokeWidth={1.3} /></>);
export const Close = ({ size = 16 }: P) => svg(size, <path d="M4.5 4.5l9 9M13.5 4.5l-9 9" {...S} />);
export const Plus = ({ size = 16 }: P) => svg(size, <path d="M9 3.5v11M3.5 9h11" {...S} />);
export const ChevronLeft = ({ size = 16 }: P) => svg(size, <path d="M11 4L6 9l5 5" {...S} strokeWidth={2} />);
export const ChevronRight = ({ size = 16 }: P) => svg(size, <path d="M7 4l5 5-5 5" {...S} strokeWidth={2} />);
