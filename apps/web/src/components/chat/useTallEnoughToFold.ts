import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

// The folds clip with `max-h-44`, which is 11rem.
const FOLDED_HEIGHT_REM = 11;

/**
 * Put `ref` on the unclipped content inside a fold. `tallEnough` is true when that content is at
 * least twice the folded height, so opening a fold always at least doubles what was on screen.
 */
export function useTallEnoughToFold(enabled = true) {
  const ref = useRef<HTMLDivElement>(null);
  const [tallEnough, setTallEnough] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the fold depends on the rendered height, which only the DOM knows
  useLayoutEffect(() => {
    const content = ref.current;
    if (!enabled || !content) return;
    // A fold resizes the containing virtual list row. Measure the initial fold before
    // paint, and never change an observed ancestor inside a ResizeObserver callback.
    let frame: number | undefined;
    const measure = () => {
      frame = undefined;
      const remPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setTallEnough(content.offsetHeight >= FOLDED_HEIGHT_REM * 2 * remPx);
    };
    measure();
    const stop = observeResize(content, () => {
      if (frame === undefined) frame = requestAnimationFrame(measure);
    });
    return () => {
      stop();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [enabled]);
  return { ref, tallEnough: enabled && tallEnough };
}
