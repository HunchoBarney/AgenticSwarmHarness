import { useGT } from "gt-react";
import { useResizeDrag } from "../../hooks/useResizeDrag";
import styles from "./home.module.css";

export function PanelResize({ save }: { save: (width: number | null) => void }) {
  const gt = useGT();
  const drag = useResizeDrag<HTMLButtonElement>((event) => {
    const panel = event.currentTarget.parentElement!;
    const grid = panel.parentElement!;
    const width = panel.getBoundingClientRect().width;
    return {
      edge: "left",
      width,
      bounds: { min: 288, max: Math.max(288, grid.clientWidth - 365) },
      resize: (value) => {
        grid.style.setProperty("--relay-drag-width", value + "px");
        return value;
      },
      cleanup: () => grid.style.removeProperty("--relay-drag-width"),
      finish: (value, moved) => {
        if (moved) save(Math.round(value));
      },
    };
  });
  return (
    <button
      ref={drag.ref}
      onPointerDown={drag.onPointerDown}
      onPointerUp={drag.onPointerUp}
      onPointerMove={drag.onPointerMove}
      onPointerCancel={drag.onPointerCancel}
      onLostPointerCapture={drag.onLostPointerCapture}
      aria-label={gt`Resize panel`}
      className={styles["panel-resize"]}
      onDoubleClick={() => save(null)}
      onKeyDown={(e) => {
        if (e.key === "Home") {
          save(null);
          return;
        }
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const panel = e.currentTarget.parentElement!;
        const dx = (e.shiftKey ? 60 : 20) * (e.key === "ArrowLeft" ? 1 : -1);
        save(
          Math.max(288, Math.min(panel.parentElement!.clientWidth - 365, panel.clientWidth + dx)),
        );
      }}
    />
  );
}
