import { useId, type CSSProperties } from 'react';
import './Warshtek_Logo.css';

/**
 * Warshtek brand mark: a hex nut (the workshop) with an amber W. The W's right tip turns into a wire that
 * breaks out through the nut and ends in a spark (the tech).
 * Motion: the nut spins in and tightens, the W is drawn, the wire runs out and the spark lights up.
 * `loop` repeats the build every few seconds (login / splash); otherwise it plays once on mount.
 *
 * Geometry is on a 512 grid - the same numbers as Docs/Brand_Logos/Warshtek_Icon.svg and the Android app.
 */
export const WK_GEOMETRY = {
  face: 'M256 94 L401.5 178 L401.5 346 L256 430 L110.5 346 L110.5 178 Z',
  rim: 'M388 170.2 L401.5 178 L401.5 346 L256 430 L110.5 346 L110.5 178 L256 94 L350 148.3', // open where the wire leaves
  w: 'M168 204 L212 336 L256 246 L300 336 L344 204',
  wire: 'M344 204 L378 146 L430 146',
  node: [444, 146] as const,
};
const G = WK_GEOMETRY;

function useWkId() {
  return 'wk' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
}

function Defs({ id }: { id: string }) {
  return (
    <defs>
      <radialGradient id={`${id}-bg`} cx="30%" cy="22%" r="95%"><stop offset="0" stopColor="#18395A" /><stop offset=".55" stopColor="#0F2236" /><stop offset="1" stopColor="#0A1724" /></radialGradient>
      <linearGradient id={`${id}-face`} x1="0" y1="0" x2=".3" y2="1"><stop offset="0" stopColor="#1A4467" /><stop offset="1" stopColor="#0D2236" /></linearGradient>
      <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6EF0E4" /><stop offset=".45" stopColor="#19C3B5" /><stop offset="1" stopColor="#0B7F7A" /></linearGradient>
      <linearGradient id={`${id}-gold`} gradientUnits="userSpaceOnUse" x1="180" y1="140" x2="220" y2="340"><stop offset="0" stopColor="#FFD98A" /><stop offset=".55" stopColor="#F2B544" /><stop offset="1" stopColor="#DE9026" /></linearGradient>
      <radialGradient id={`${id}-spark`}><stop offset="0" stopColor="#FFF4D6" /><stop offset=".45" stopColor="#F2B544" stopOpacity=".8" /><stop offset="1" stopColor="#F2B544" stopOpacity="0" /></radialGradient>
    </defs>
  );
}

/** The nut, W, wire and spark (512 grid). */
function Mark_Body({ id, spark = true }: { id: string; spark?: boolean }) {
  const gold: CSSProperties = { stroke: `url(#${id}-gold)` };
  return (
    <>
      <g className="wk-nut">
        <path d={G.face} fill={`url(#${id}-face)`} />
        <path d={G.rim} fill="none" stroke={`url(#${id}-rim)`} strokeWidth={22} strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <path className="wk-tr" d={G.wire} pathLength={100} strokeWidth={14} style={gold} />
      <path className="wk-w" d={G.w} pathLength={100} strokeWidth={36} style={gold} />
      {spark && <circle className="wk-pl" cx={G.node[0]} cy={G.node[1]} r={40} fill={`url(#${id}-spark)`} />}
      <circle className="wk-nd" cx={G.node[0]} cy={G.node[1]} r={18} fill="#FFE2A0" stroke="#F2B544" strokeWidth={6} />
    </>
  );
}

/** The full mark (no tile), for heroes, splash and sign-in screens. */
export function Warshtek_Mark({ size = 200, loop = false, className = '', title = 'Warshtek' }: { size?: number; loop?: boolean; className?: string; title?: string }) {
  const id = useWkId();
  return (
    <svg width={size} height={(size * 400) / 450} viewBox="40 60 450 400" role="img" aria-label={title}
      className={`wk ${loop ? 'wk-loop' : ''} ${className}`} style={{ overflow: 'visible' }}>
      <Defs id={id} />
      <g className="wk-cycle"><Mark_Body id={id} /></g>
    </svg>
  );
}

/** App-icon tile for headers, tabs and small places. Builds once, tightens on hover. */
export function Brand_Glyph({ size = 36, animated = true }: { size?: number; animated?: boolean }) {
  const id = useWkId();
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" className={`wk wk-tile ${animated ? '' : 'wk-still'}`}>
      <Defs id={id} />
      <rect width="512" height="512" rx="116" fill={`url(#${id}-bg)`} />
      <Mark_Body id={id} spark={size >= 40} />
    </svg>
  );
}

/** "Warsh" slides in, "tek" types itself in teal, with a blinking caret. */
export function Warshtek_Wordmark({ loop = false, caret = true, className = '', tone = 'inherit' }: { loop?: boolean; caret?: boolean; className?: string; tone?: 'light' | 'dark' | 'inherit' }) {
  const delay = (s: number): CSSProperties => ({ animationDelay: `${s}s` });
  return (
    <span className={`wk ${loop ? 'wk-loop' : ''} inline-flex items-baseline whitespace-nowrap font-display font-bold tracking-tight ${className}`} dir="ltr" aria-label="Warshtek">
      <span className="wk-cycle inline-flex items-baseline" aria-hidden="true">
        <span className={`wk-slide ${tone === 'light' ? 'text-white' : tone === 'dark' ? 'text-ink' : ''}`}>Warsh</span>
        <span className="wk-type text-[#19C3B5]">t</span>
        <span className="wk-type text-[#19C3B5]" style={delay(0.12)}>e</span>
        <span className="wk-type text-[#19C3B5]" style={delay(0.24)}>k</span>
        {caret && <span className="wk-caret" />}
      </span>
    </span>
  );
}

/** Bare mark (no tile) for glass surfaces like the navbar: builds once, tightens on hover, soft teal glow. */
export function Brand_Nut({ size = 34 }: { size?: number }) {
  const id = useWkId();
  return (
    <svg width={size} height={size} viewBox="60 52 420 420" aria-hidden="true" className="wk wk-tile overflow-visible drop-shadow-[0_0_10px_rgba(25,195,181,0.45)]">
      <Defs id={id} />
      <Mark_Body id={id} spark={false} />
    </svg>
  );
}
