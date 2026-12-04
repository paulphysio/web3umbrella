"use client";

import { motion } from "framer-motion";
import { useMemo } from "react";

/**
 * Weather backdrop. `risk` 0 = sunny (price far above the trigger), 1 = storm
 * (price at the trigger). `raining` = the crash happened and cover paid out.
 */
export function Sky({ risk, raining }: { risk: number; raining: boolean }) {
  const r = Math.min(Math.max(risk, 0), 1);
  const top = mix([56, 132, 255], [38, 48, 74], raining ? 1 : r);
  const bottom = mix([164, 210, 255], [84, 96, 122], raining ? 1 : r);
  const drops = useMemo(
    () =>
      Array.from({ length: 70 }, (_, i) => ({
        left: (i * 37) % 100,
        delay: ((i * 13) % 20) / 20,
        dur: 0.55 + ((i * 7) % 10) / 25,
      })),
    []
  );

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden transition-[background] duration-1000"
      style={{ background: `linear-gradient(180deg, rgb(${top}) 0%, rgb(${bottom}) 100%)` }}
    >
      <motion.div
        className="absolute right-[12%] top-[8%] h-24 w-24 rounded-full bg-amber-200 blur-[1px]"
        animate={{ opacity: raining ? 0 : 1 - r * 0.9, scale: [1, 1.04, 1] }}
        transition={{ opacity: { duration: 1 }, scale: { duration: 6, repeat: Infinity } }}
        style={{ boxShadow: "0 0 80px 30px rgba(253, 224, 138, 0.45)" }}
      />
      {[0, 1, 2, 3].map((i) => (
        <motion.div
          key={i}
          className="absolute rounded-full bg-white/80 blur-md"
          style={{
            width: 260 + i * 60,
            height: 70 + i * 12,
            top: `${6 + i * 9}%`,
            filter: `grayscale(${raining ? 1 : r})`,
          }}
          initial={{ x: -400 }}
          animate={{ x: ["-30vw", "110vw"], opacity: 0.15 + (raining ? 0.75 : r * 0.7) }}
          transition={{ x: { duration: 90 - i * 12, repeat: Infinity, ease: "linear", delay: -i * 20 } }}
        />
      ))}
      {raining &&
        drops.map((d, i) => (
          <motion.span
            key={i}
            className="absolute top-[-10%] block h-6 w-px bg-sky-100/70"
            style={{ left: `${d.left}%` }}
            animate={{ y: ["0vh", "115vh"] }}
            transition={{ duration: d.dur, repeat: Infinity, delay: d.delay, ease: "linear" }}
          />
        ))}
    </div>
  );
}

function mix(a: number[], b: number[], t: number) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(", ");
}

export function UmbrellaIcon({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} fill="none" aria-hidden>
      <path d="M16 4C9 4 3.5 9.2 3 15.5c1.6-1.4 3.4-1.4 5 0 1.6-1.4 3.4-1.4 5 0 1-1 2-1.2 3-1.2s2 .2 3 1.2c1.6-1.4 3.4-1.4 5 0 1.6-1.4 3.4-1.4 5 0C28.5 9.2 23 4 16 4Z" fill="currentColor" />
      <path d="M16 14.5V25a2.5 2.5 0 0 1-5 0" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
