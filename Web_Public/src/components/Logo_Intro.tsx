'use client';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Warshtek_Mark, Warshtek_Wordmark } from './Warshtek_Logo';

/**
 * Brand splash: the Warshtek mark builds itself and the name types in, then the mark bursts
 * forward while the curtain closes into the centre to reveal the page.
 * `oncePerSession` shows it only on the first page view of a browser session. Click or Esc skips it.
 */
export function Logo_Intro({ oncePerSession = false, hold = 2200, tagline }: { oncePerSession?: boolean; hold?: number; tagline?: string }) {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    if (oncePerSession) {
      try {
        if (sessionStorage.getItem('wk-intro')) return;
        sessionStorage.setItem('wk-intro', '1');
      } catch { /* storage blocked: just show it */ }
    }
    setShow(true);
    const t = setTimeout(() => setShow(false), hold);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShow(false); };
    window.addEventListener('keydown', onKey);
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey); };
  }, [oncePerSession, hold]);

  return (
    <AnimatePresence>
      {show && (
        <motion.div key="wk-intro" onClick={() => setShow(false)} aria-hidden="true"
          className="fixed inset-0 z-[100] flex cursor-pointer flex-col items-center justify-center gap-6 bg-[#0D1B2A]"
          initial={{ clipPath: 'circle(150% at 50% 50%)' }}
          exit={{ clipPath: 'circle(0% at 50% 46%)', transition: { duration: 0.75, ease: [0.7, 0, 0.2, 1] } }}>
          {/* faint circuit grid */}
          <div className="pointer-events-none absolute inset-0 opacity-60 [background-image:linear-gradient(to_right,rgba(25,195,181,.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(25,195,181,.06)_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_70%)]" />
          <motion.div exit={{ scale: 1.6, rotate: 30, opacity: 0, transition: { duration: 0.6, ease: [0.7, 0, 0.2, 1] } }}>
            <Warshtek_Mark size={170} />
          </motion.div>
          <motion.div className="flex flex-col items-center gap-2" exit={{ y: 20, opacity: 0, transition: { duration: 0.3 } }}>
            <Warshtek_Wordmark tone="light" className="text-5xl sm:text-6xl" />
            <span className="wk wk-rise font-arabic text-2xl font-bold text-[#F2B544]" lang="ar">ورشتك</span>
            {tagline && <span className="wk wk-rise mt-1 text-sm tracking-wide text-[#9FB3C8]">{tagline}</span>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
