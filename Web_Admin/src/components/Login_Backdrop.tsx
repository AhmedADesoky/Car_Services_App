'use client';
import { motion, useReducedMotion } from 'motion/react';

/** Stations (nodes) light up one by one and send pulses into the Warshtek nut at the centre: "many stations, one platform, isolated". */
const HUB = { x: 400, y: 300 };
const NODES = [
  { x: 120, y: 120 }, { x: 260, y: 70 }, { x: 560, y: 90 }, { x: 690, y: 170 }, { x: 720, y: 360 },
  { x: 610, y: 500 }, { x: 420, y: 540 }, { x: 210, y: 500 }, { x: 90, y: 360 }, { x: 300, y: 240 }, { x: 520, y: 250 },
];

/** Pointy-top hexagon path (the Warshtek nut). */
const hex = (cx: number, cy: number, r: number) =>
  Array.from({ length: 6 }, (_, i) => { const a = (Math.PI / 3) * i - Math.PI / 2; return `${i ? 'L' : 'M'}${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`; }).join(' ') + ' Z';

export function Login_Backdrop() {
  const reduce = useReducedMotion();
  return (
    <svg viewBox="0 0 800 600" className="h-full w-full" aria-hidden="true">
      <defs>
        <radialGradient id="hubGlow">
          <stop offset="0%" stopColor="#7FD3CF" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#7FD3CF" stopOpacity="0" />
        </radialGradient>
      </defs>
      <motion.circle cx={HUB.x} cy={HUB.y} r={120} fill="url(#hubGlow)"
        animate={reduce ? undefined : { r: [110, 135, 110] }} transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }} />
      {NODES.map((n, i) => (
        <g key={i}>
          <motion.path d={`M${n.x} ${n.y} Q ${(n.x + HUB.x) / 2 + (i % 2 ? 40 : -40)} ${(n.y + HUB.y) / 2} ${HUB.x} ${HUB.y}`}
            fill="none" stroke="#1C3D63" strokeWidth={1.4}
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.2, delay: 0.2 + i * 0.12, ease: [0.2, 0, 0, 1] }} />
          {!reduce && (
            <motion.circle r={3} fill="#7FD3CF"
              initial={{ offsetDistance: '0%', opacity: 0 }}
              animate={{ offsetDistance: ['0%', '100%'], opacity: [0, 1, 0] }}
              style={{ offsetPath: `path("M${n.x} ${n.y} Q ${(n.x + HUB.x) / 2 + (i % 2 ? 40 : -40)} ${(n.y + HUB.y) / 2} ${HUB.x} ${HUB.y}")` }}
              transition={{ duration: 2.6, delay: 1.5 + i * 0.35, repeat: Infinity, repeatDelay: 2.5, ease: 'easeInOut' }} />
          )}
          <motion.g initial={{ scale: 0, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 260, damping: 18, delay: 0.3 + i * 0.12 }} style={{ originX: `${n.x}px`, originY: `${n.y}px` }}>
            <rect x={n.x - 14} y={n.y - 10} width={28} height={20} rx={6} fill="#0F2C4F" stroke="#7FD3CF" strokeOpacity={0.5} />
            <rect x={n.x - 8} y={n.y - 3} width={16} height={6} rx={2} fill={i % 3 === 0 ? '#F2B544' : '#7FD3CF'} opacity={0.85} />
          </motion.g>
        </g>
      ))}
      {/* the hub is Warshtek: every station is wired into the nut */}
      {!reduce && (
        <motion.circle cx={HUB.x} cy={HUB.y} r={66} fill="none" stroke="#19C3B5" strokeOpacity={0.35} strokeWidth={1.2} strokeDasharray="4 10"
          animate={{ rotate: 360 }} transition={{ duration: 30, repeat: Infinity, ease: 'linear' }} style={{ originX: `${HUB.x}px`, originY: `${HUB.y}px` }} />
      )}
      <motion.g initial={{ rotate: -120, scale: 0.4, opacity: 0 }} animate={{ rotate: 0, scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 120, damping: 11, delay: 0.15 }} style={{ originX: `${HUB.x}px`, originY: `${HUB.y}px` }}>
        <path d={hex(HUB.x, HUB.y, 48)} fill="#14324F" stroke="#19C3B5" strokeWidth={4} strokeLinejoin="round" />
      </motion.g>
      <motion.path d={`M${HUB.x - 20} ${HUB.y - 13} L${HUB.x - 10} ${HUB.y + 17} L${HUB.x} ${HUB.y - 3} L${HUB.x + 10} ${HUB.y + 17} L${HUB.x + 20} ${HUB.y - 13}`}
        fill="none" stroke="#F2B544" strokeWidth={8} strokeLinecap="round" strokeLinejoin="round"
        initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.9, delay: 0.75, ease: [0.2, 0, 0, 1] }} />
      {/* a spark answers every pulse that reaches the hub */}
      {!reduce && (
        <motion.circle cx={HUB.x} cy={HUB.y} r={48} fill="none" stroke="#19C3B5" strokeWidth={2}
          initial={{ opacity: 0 }} animate={{ r: [48, 92], opacity: [0.5, 0] }} transition={{ duration: 2.2, delay: 1.6, repeat: Infinity, repeatDelay: 0.6, ease: 'easeOut' }} />
      )}
    </svg>
  );
}
