import { useEffect, useState } from "react";
import { T, useGT } from "gt-react";
import { History, Pause, Play, Workflow, MessagesSquare, UsersRound } from "lucide-react";
import { relayMapEvents, type RelayMapEvent } from "@t3tools/client-runtime/relay-feed";
import { useClientSettings } from "../../hooks/useSettings";
import { formatFullTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { type MapProps } from "./MapViewport";
import { MessageMap } from "./MessageMap";
import { PeopleMap } from "./PeopleMap";
import { WorkMap } from "./WorkMap";

type Mode = "work" | "messages" | "people";

export function AgentMap(props: MapProps) {
  const gt = useGT();
  const [mode, show] = useState<Mode>("work");
  const [topic, filter] = useState("");
  const [recording, record] = useState<readonly RelayMapEvent[] | null>(null);
  const [cursor, seek] = useState(1);
  const [playing, play] = useState(false);
  const format = useClientSettings((s) => s.timestampFormat);
  const events =
    recording ??
    (mode === "messages"
      ? relayMapEvents((props.board.activity ?? []).filter((e) => !topic || e.root === topic))
      : []);
  const first = events[0];
  const last = events.at(-1);
  const advancing = playing && cursor < events.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drive a local clock over a frozen event sequence, never the live board.
  useEffect(() => {
    if (!recording || !advancing) return;
    const timer = window.setTimeout(() => seek(cursor + 1), 900);
    return () => window.clearTimeout(timer);
  }, [recording, advancing, cursor]);

  return (
    <section aria-label={gt`Swarm map`} className="text-xs">
      <div className="flex flex-wrap items-center gap-1 border-b px-4 py-2">
        {(
          [
            ["work", gt`Work`, Workflow],
            ["messages", gt`Messages`, MessagesSquare],
            ["people", gt`People`, UsersRound],
          ] as const
        ).map(([value, label, Icon]) => (
          <Button
            key={value}
            size="xs"
            variant={mode === value ? "secondary" : "ghost-muted"}
            disabled={!!recording && value !== "messages"}
            aria-pressed={value === mode}
            onClick={() => show(value)}
          >
            <Icon />
            {label}
          </Button>
        ))}
        {mode === "messages" && (
          <div className="ms-auto flex items-center gap-2">
            {recording ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  record(null);
                  play(false);
                }}
              >
                <T>Back to live</T>
              </Button>
            ) : (
              <>
                {!props.error && (
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span className="size-1.5 rounded-full bg-success" />
                    <T>Live</T>
                  </span>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!events.length}
                  onClick={() => {
                    record(events);
                    seek(1);
                    play(!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
                  }}
                >
                  <History />
                  <T>Replay</T>
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {!recording && props.error && (
        <p className="px-4 py-2 text-warning-foreground" role="status">
          <T>SwarmChat unavailable</T>
        </p>
      )}
      {mode === "work" && (
        <WorkMap
          {...props}
          messages={(root) => {
            filter(root);
            show("messages");
          }}
          roster={() => show("people")}
        />
      )}
      {mode === "people" && <PeopleMap {...props} />}
      {mode === "messages" && (
        <>
          {first && last && (
            <div
              className={
                recording
                  ? "border-b bg-warning-surface px-4 py-2"
                  : "px-4 pt-2 text-muted-foreground"
              }
            >
              {recording && (
                <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <strong className="text-warning-foreground">
                    <T>Communication replay</T>
                  </strong>
                  <span>
                    <T>Historical status and model unknown. Return to live for actions.</T>
                  </span>
                </div>
              )}
              <span className="tabular-nums">
                {gt`Retained events · ${{ count: events.length }}`} ·{" "}
                {formatFullTimestamp(first.at, format)} – {formatFullTimestamp(last.at, format)}
              </span>
              {recording && (
                <div className="mt-2 flex flex-wrap items-center gap-2 tabular-nums">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={advancing ? gt`Pause` : gt`Play`}
                    onClick={() => {
                      if (cursor >= recording.length) {
                        seek(1);
                        play(true);
                      } else play(!playing);
                    }}
                  >
                    {advancing ? <Pause /> : <Play />}
                  </Button>
                  <input
                    type="range"
                    min={1}
                    max={recording.length}
                    value={cursor}
                    aria-label={gt`Communication history`}
                    className="min-w-16 flex-1 accent-primary"
                    onChange={(event) => {
                      play(false);
                      seek(Number(event.target.value));
                    }}
                  />
                  <span>
                    {cursor} / {recording.length} ·{" "}
                    {formatFullTimestamp(recording[cursor - 1]!.at, format)}
                  </span>
                </div>
              )}
            </div>
          )}
          <MessageMap
            key={recording ? "replay" : "live"}
            live={recording ? null : props}
            events={recording ? recording.slice(0, cursor) : events}
            topic={topic}
            filter={filter}
            roster={() => show("people")}
          />
        </>
      )}
    </section>
  );
}
