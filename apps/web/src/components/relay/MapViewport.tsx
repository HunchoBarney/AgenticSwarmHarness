import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { T, useGT } from "gt-react";
import { List, Minus, Network, Plus, X } from "lucide-react";
import { Button } from "../ui/button";
import { Avatar, useRelayLabels } from "./Identity";
import { useRunLabels } from "./RunLabels";
import type { Snapshot } from "./Swarm";
import type { Swarm } from "./SwarmOverview";
import styles from "./map.module.css";

export type MapMember = Swarm["members"][number];
export type MapProps = {
  members: Swarm["members"];
  board: Snapshot;
  home: (root: string, messageId?: string) => void;
  actions: (person: MapMember) => ReactNode;
  error: boolean;
};

export function useMapStatus() {
  const labels = useRelayLabels();
  const run = useRunLabels();
  return (member: MapMember) => {
    const state = member.primary?.worker?.state;
    return state === "blocked" || state === "never_started"
      ? run.state(state)
      : labels[member.status];
  };
}

export function MapViewport({
  toolbar,
  children,
  canvas,
  inspector,
  selected,
  clear,
}: {
  toolbar: ReactNode;
  children: ReactNode;
  canvas?: ReactNode;
  inspector: ReactNode;
  selected: string;
  clear: () => void;
}) {
  const gt = useGT();
  const [list, showList] = useState(false);
  const [zoom, scale] = useState(100);
  const viewport = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLElement>(null);
  const asList = list || canvas === null;
  const trigger = useRef<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the chosen node visible when the compact inspector opens over the lower rows.
  useLayoutEffect(() => {
    if (!selected) return;
    const active = viewport.current?.ownerDocument.activeElement;
    const button =
      active instanceof HTMLElement &&
      viewport.current?.contains(active) &&
      active.matches('[aria-pressed="true"]')
        ? active
        : viewport.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (details.current) details.current.scrollTop = 0;
    if (button) {
      trigger.current = button;
      button.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (button.matches(":focus-visible")) details.current?.focus({ preventScroll: true });
    }
  }, [selected]);
  function dismiss() {
    const origin = trigger.current;
    if (origin && origin.isConnected) origin.focus();
    else viewport.current?.querySelector<HTMLElement>("iframe")?.focus();
    clear();
  }
  return (
    <div
      className={styles.frame}
      data-open={!!selected}
      data-list={asList}
      onKeyDown={(event) => {
        if (event.key === "Escape" && selected) {
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      <div className={styles.tools}>
        {toolbar}
        <div className="ms-auto flex items-center gap-0.5">
          {!asList && canvas === undefined && (
            <>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={zoom <= 75}
                aria-label={gt`Zoom out`}
                onClick={() => scale(zoom - 25)}
              >
                <Minus />
              </Button>
              <Button
                variant="ghost"
                size="xs"
                aria-label={zoom === 100 ? gt`Fit` : gt`Reset zoom`}
                onClick={() => {
                  scale(100);
                  viewport.current?.scrollTo(0, 0);
                }}
              >
                {zoom === 100 ? gt`Fit` : zoom + "%"}
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={zoom >= 175}
                aria-label={gt`Zoom in`}
                onClick={() => scale(zoom + 25)}
              >
                <Plus />
              </Button>
            </>
          )}
          {canvas !== null && (
            <Button
              variant={list ? "secondary" : "ghost"}
              size="xs"
              aria-pressed={list}
              onClick={() => showList(!list)}
            >
              {list ? <Network /> : <List />}
              {list ? gt`Diagram` : gt`List`}
            </Button>
          )}
        </div>
      </div>
      <div className={styles.body}>
        <div className={styles.viewport} ref={viewport}>
          {canvas && (
            <div className={styles.canvas} aria-hidden={asList}>
              {canvas}
            </div>
          )}
          {(!canvas || asList) && (
            <div className={styles.diagram} style={{ zoom: asList ? 1 : zoom / 100 }}>
              {children}
            </div>
          )}
        </div>
        <aside
          className={styles.inspector}
          aria-label={gt`Map details`}
          ref={details}
          tabIndex={-1}
        >
          {selected && (
            <div className={styles.close}>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Clear selection`}
                onClick={dismiss}
              >
                <X />
              </Button>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-3 p-4" key={selected}>
            {inspector}
          </div>
        </aside>
      </div>
    </div>
  );
}

export function MapNode({
  name,
  description,
  member,
  selected,
  select,
  warning,
}: {
  name: string;
  description?: string | undefined;
  member?: MapMember | undefined;
  selected: boolean;
  select: () => void;
  warning?: boolean | undefined;
}) {
  return (
    <button className={styles.node} data-warning={warning} aria-pressed={selected} onClick={select}>
      {member ? (
        <Avatar agent={member.agent} size={27} />
      ) : (
        <span className={styles.initials} aria-hidden="true">
          {name.slice(0, 2)}
        </span>
      )}
      <span className="min-w-0">
        <span className="block truncate font-medium">{name}</span>
        {description && <span className={styles.description}>{description}</span>}
      </span>
    </button>
  );
}

export function MapEmpty({ count, showRoster }: { count?: number; showRoster?: () => void }) {
  const gt = useGT();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-muted-foreground">
      <Network className="mb-1 size-6 opacity-65" />
      <strong className="text-sm text-foreground">
        <T>No activity yet</T>
      </strong>
      {count !== undefined && <span>{gt`Available agents · ${{ count }}`}</span>}
      {showRoster && (
        <Button size="xs" variant="outline" onClick={showRoster}>
          <T>Show roster</T>
        </Button>
      )}
    </div>
  );
}
