import { useEffect, useRef, useState } from "react";

const DURATION_MS = 600;

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Lleva el numero mostrado hasta el nuevo valor. Sin dato, o al volver de no tenerlo, salta: no
 *  hay un punto de partida desde el que animar. */
export function useAnimatedNumber(target: number | null): number | null {
  const [shown, setShown] = useState(target);
  const current = useRef(target);

  useEffect(() => {
    const from = current.current;
    if (from === target) return;
    const jump = target === null || from === null || reducedMotion();
    const startedAt = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const k = jump ? 1 : Math.min(1, Math.max(0, now - startedAt) / DURATION_MS);
      const value = k === 1 ? target : from! + (target! - from!) * (1 - (1 - k) ** 3);
      current.current = value;
      setShown(value);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [target]);

  return shown;
}
