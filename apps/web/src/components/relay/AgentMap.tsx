import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { T, useGT } from "gt-react";
import { ArrowRight, Pause, Play, History, X } from "lucide-react";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Avatar, useRelayLabels } from "./Identity";
import { hasBoard, swarmMapDocument, type Snapshot } from "./Swarm";
import type { Swarm } from "./SwarmOverview";
import styles from "./agents.module.css";
import homeStyles from "./home.module.css";

type Person = Swarm["members"][number];
type Events = NonNullable<Snapshot["activity"]>;

export function AgentMap({
  members,
  board,
  home,
  actions,
  error,
}: {
  members: Swarm["members"];
  board: Snapshot;
  home: (root?: string) => void;
  actions: (person: Person) => ReactNode;
  error: boolean;
}) {
  const gt = useGT();
  const labels = useRelayLabels();
  const [focus, select] = useState("");
  const [recording, record] = useState<Events | null>(null);
  const [cursor, seek] = useState(1);
  const [playing, play] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Advance only the local replay clock, never a SwarmChat cursor.
  useEffect(() => {
    if (!recording || !playing || cursor >= recording.length) return;
    const timer = window.setTimeout(() => seek(cursor + 1), 650);
    return () => window.clearTimeout(timer);
  }, [recording, playing, cursor]);
  const events = recording ? recording.slice(0, cursor) : (board.activity ?? []);
  const current = members.find((m) => m.agent.name === focus);
  const appearance = useRenderedAppearance();
  const [port, connect] = useState<MessagePort | null>(null);
  const [mapFrame, setDocument] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load the installed MapView through the native WebKit bridge for this frame's lifetime.
  useEffect(() => {
    if (!hasBoard()) return;
    let active = true;
    void swarmMapDocument().then(
      (html) => {
        if (active) setDocument(html);
      },
      () => {
        if (active) setDocument("");
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const selected = events.filter((e) => !current || e.from === focus || e.to === focus);
  const kinds = { post: gt`Post`, reply: gt`Reply`, mention: gt`Mention`, dm: gt`Agent DM` };
  const messages = new Map(board.messages.map((m) => [m.id, m.text]));
  const playback = !!recording;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close each transferred channel when its iframe is replaced or removed.
  useEffect(() => () => port?.close(), [port]);

  // The iframe runs only the bundled MapView. Keep the app bridge and message
  // text outside it, and validate all picks against this room's current data.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the isolated SwarmChat window in sync and subscribe to its picks on this port.
  useEffect(() => {
    if (!port) return;
    const onPick = ({ data }: MessageEvent<unknown>) => {
      if (!data || typeof data !== "object" || !("kind" in data)) return;
      if (data.kind === "select" && "person" in data) {
        const match = members.find((m) => m.agent.name === data.person);
        if (data.person === "Karan") home();
        else select(match?.agent.name ?? "");
      } else if (data.kind === "topic" && "root" in data) {
        const target = events.find((e) => e.root === data.root);
        if (!data.root || target) home(target?.root);
      }
    };
    const people = members.map(({ agent, status, primary }) => ({
      id: agent.name,
      name: agent.name,
      fields: { status: labels[status], model: primary?.thread?.modelSelection.model ?? "" },
    }));
    if (events.some((e) => e.from === "Karan")) {
      people.push({ id: "Karan", name: "Karan", fields: { status: "", model: "" } });
    }
    port.addEventListener("message", onPick);
    port.start();
    port.postMessage({ people, events, focus, appearance, playback });
    return () => {
      port.removeEventListener("message", onPick);
    };
  }, [port, members, events, appearance, labels, focus, playback, home]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
        <span className="mr-auto font-medium">SwarmChat</span>
        <select
          className="max-w-44 truncate rounded-md bg-background px-2 py-1"
          aria-label={gt`Agent activity`}
          value={current ? focus : ""}
          onChange={(event) => select(event.target.value)}
        >
          <option value="">{gt`All agents`}</option>
          {members.map(({ agent }) => (
            <option key={agent.name}>{agent.name}</option>
          ))}
        </select>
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
          <Button
            size="xs"
            variant="ghost"
            disabled={!events.length}
            onClick={() => {
              record(events);
              seek(1);
              play(true);
            }}
          >
            <History />
            <T>Replay</T>
          </Button>
        )}
      </div>
      {recording && (
        <div className="flex items-center gap-3 border-b px-4 py-2 text-xs text-muted-foreground">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={playing && cursor < recording.length ? gt`Pause` : gt`Play`}
            onClick={() => {
              if (cursor >= recording.length) {
                seek(1);
                play(true);
              } else play(!playing);
            }}
          >
            {playing && cursor < recording.length ? <Pause /> : <Play />}
          </Button>
          <input
            type="range"
            min={1}
            max={recording.length}
            value={cursor}
            aria-label={gt`Communication history`}
            className="min-w-0 flex-1 accent-primary"
            onChange={(e) => {
              play(false);
              seek(Number(e.target.value));
            }}
          />
          <span>
            {cursor} / {recording.length}
          </span>
        </div>
      )}
      <div className={styles.layout}>
        {mapFrame ? (
          <iframe
            title={gt`SwarmChat Map`}
            sandbox="allow-scripts"
            className={styles.map}
            srcDoc={mapFrame}
            onLoad={(event) => {
              const target = event.currentTarget.contentWindow;
              if (!target) return;
              const channel = new MessageChannel();
              target.postMessage(null, "*", [channel.port2]);
              connect(channel.port1);
            }}
          />
        ) : (
          <div className="grid min-h-40 place-items-center text-sm text-muted-foreground">
            {mapFrame === "" || !hasBoard() ? gt`SwarmChat unavailable` : gt`Loading…`}
          </div>
        )}
        <div className={styles.inspector}>
          {current && (
            <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
              <Avatar agent={current.agent} size={26} />
              <strong>{current.agent.name}</strong>
              <span className={homeStyles["agent-status"]} data-status={current.status}>
                {labels[current.status]}
              </span>
              <span className="mr-auto truncate text-xs text-muted-foreground">
                {current.primary?.thread?.modelSelection.model}
              </span>
              {actions(current)}
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => select("")}
                aria-label={gt`Clear selection`}
              >
                <X />
              </Button>
            </div>
          )}
          <div className="px-4 py-3 text-xs">
            <div className="mb-2 font-medium text-muted-foreground">
              {recording ? gt`Communication replay` : gt`Recent communication`}
            </div>
            {error && <div role="status">{gt`SwarmChat unavailable`}</div>}
            {!error && !selected.length && (
              <div className="text-muted-foreground">
                <T>No communication to show yet.</T>
              </div>
            )}
            {selected
              .slice(-30)
              .reverse()
              .map((e) => (
                <button
                  key={e.id}
                  className="block w-full min-w-0 rounded p-1.5 text-start hover:bg-accent"
                  onClick={() => home(e.root)}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{e.from}</span>
                    <ArrowRight size={12} className="shrink-0 text-muted-foreground" />
                    <span className="mr-auto truncate">{e.to === "home" ? "#home" : e.to}</span>
                    <span className="shrink-0 text-muted-foreground">{kinds[e.kind]}</span>
                    <RelativeTime timestamp={e.at} />
                  </span>
                  {(e.kind === "post" || e.kind === "reply") && messages.has(e.id) && (
                    <span className="mt-1 line-clamp-3 wrap-anywhere text-sm leading-5">
                      {messages.get(e.id)}
                    </span>
                  )}
                </button>
              ))}
          </div>
        </div>
      </div>
    </>
  );
}
