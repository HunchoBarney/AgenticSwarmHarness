import { useState } from "react";
import { T, useGT } from "gt-react";
import { ArrowRight, ArrowUpRight, Hash, LockKeyhole } from "lucide-react";
import { relayCommunicationMap, type RelayMapEvent } from "@t3tools/client-runtime/relay-feed";
import { useClientSettings } from "../../hooks/useSettings";
import { formatFullTimestamp, formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { MapEmpty, MapNode, MapViewport, useMapStatus, type MapProps } from "./MapViewport";
import styles from "./map.module.css";

export function MessageMap({
  live,
  events,
  topic,
  filter,
  roster,
}: {
  live: MapProps | null;
  events: readonly RelayMapEvent[];
  topic: string;
  filter: (root: string) => void;
  roster: () => void;
}) {
  const gt = useGT();
  const status = useMapStatus();
  const format = useClientSettings((s) => s.timestampFormat);
  const [selection, choose] = useState<{ id: string; grouped: boolean }>();
  const [evidenceLimit, reveal] = useState(20);
  const [limit, show] = useState(30);
  const members = new Map(live?.members.map((m) => [m.agent.name, m]));
  const byTopic = selection?.grouped ?? (members.size >= 16 && !topic);
  function select(id: string) {
    choose(id ? { id, grouped: byTopic } : undefined);
    reveal(20);
  }
  const { connections, people } = relayCommunicationMap(events, byTopic);
  const selected =
    selection && (live || people.has(selection.id) || connections.has(selection.id))
      ? selection.id
      : "";
  const quiet = [...members.values()].filter((m) => !people.has(m.agent.name) && !m.agent.retired);
  const messages = new Map(live?.board.messages.map((m) => [m.id, m.text]));
  const titles = new Map<string, string>();
  for (const task of live?.board.tasks ?? []) {
    if (!task.key.startsWith("peer-") && task.id === task.root && task.title)
      titles.set(task.root, task.title);
  }
  const title = (root: string) => (titles.get(root) || messages.get(root) || root).slice(0, 120);
  const kinds = {
    post: gt`Public post`,
    reply: gt`Public reply`,
    mention: gt`Mention`,
    dm: gt`Agent DM`,
    transfer: gt`Transfer`,
  };
  const target = (event: RelayMapEvent) => (event.kind === "post" ? "#home" : event.to);
  const choice = connections.get(selected);
  const source = choice?.[0];
  const actor = members.get(selected);
  const relevant =
    choice ?? events.filter((e) => !selected || e.from === selected || e.to === selected);
  const topics = new Set(live?.board.activity?.map((e) => e.root));
  const rows = [...connections]
    .reverse()
    .filter(
      ([, group]) =>
        !people.has(selected) || group[0]?.from === selected || group[0]?.to === selected,
    );
  if (byTopic)
    rows.sort(([, a], [, b]) => b[0]!.root.localeCompare(a[0]!.root, undefined, { numeric: true }));
  function node(name: string) {
    const member = members.get(name);
    return (
      <MapNode
        name={name}
        member={member}
        selected={selected === name}
        description={member ? status(member) : undefined}
        select={() => select(name)}
      />
    );
  }
  return (
    <MapViewport
      selected={selected}
      clear={() => select("")}
      toolbar={
        <>
          {live && (
            <select
              value={topic}
              aria-label={gt`Filter by goal or topic`}
              onChange={(e) => {
                filter(e.target.value);
                select("");
                show(30);
              }}
            >
              <option value="">{gt`All topics`}</option>
              {topic && !topics.has(topic) && <option value={topic}>{title(topic)}</option>}
              {[...topics].reverse().map((root) => (
                <option key={root} value={root}>
                  {title(root)}
                </option>
              ))}
            </select>
          )}
          {!!people.size && (
            <select
              value={people.has(selected) ? selected : ""}
              aria-label={gt`Agent activity`}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">{gt`All participants`}</option>
              {[...people].map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          )}
        </>
      }
      inspector={
        <>
          <strong className="flex min-w-0 flex-wrap items-center gap-1.5 pe-5 text-sm">
            {source ? (
              <>
                <span className="truncate">{source.from}</span>
                <ArrowRight size={14} />
                <span className="truncate">{target(source)}</span>
              </>
            ) : selected && !selected.startsWith("[") ? (
              selected
            ) : (
              gt`Recent communication`
            )}
          </strong>
          {source && (
            <span className="text-muted-foreground">
              {kinds[source.kind]} ·{" "}
              {gt`Topics · ${{ count: new Set(relevant.map((e) => e.root)).size }}`}
            </span>
          )}
          {actor && live && <div className="flex flex-wrap gap-1">{live.actions(actor)}</div>}
          {!relevant.length && (
            <p className="text-muted-foreground">
              <T>No matching events in this range.</T>
            </p>
          )}
          <div className="flex flex-col gap-2">
            {relevant
              .slice(-evidenceLimit)
              .reverse()
              .map((event) => {
                const id = event.id.split("/")[0]!;
                const dm = event.kind === "dm";
                const text = dm || event.kind === "transfer" ? undefined : messages.get(id);
                return (
                  <button
                    key={event.kind + event.id}
                    className={styles.evidence}
                    disabled={!live || !event.root}
                    onClick={() => live?.home(event.root, dm ? undefined : id)}
                  >
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      {dm ? <LockKeyhole size={12} /> : <Hash size={12} />}
                      {kinds[event.kind]}
                      {live && <ArrowUpRight className="ms-auto" size={13} />}
                    </span>
                    {!source && (
                      <span className="mt-1 block truncate">
                        {event.from} → {target(event)}
                      </span>
                    )}
                    <strong className="mt-1 line-clamp-2 wrap-anywhere">{title(event.root)}</strong>
                    {text && event.id !== event.root && (
                      <span className="mt-1 line-clamp-3 wrap-anywhere">{text}</span>
                    )}
                    <span className="mt-1 block text-muted-foreground tabular-nums">
                      {formatFullTimestamp(event.at, format)}
                    </span>
                    <span
                      dir="ltr"
                      className="block truncate font-mono text-3xs text-muted-foreground"
                    >
                      {event.id}
                    </span>
                  </button>
                );
              })}
            {relevant.length > evidenceLimit && (
              <Button variant="ghost" size="xs" onClick={() => reveal(evidenceLimit + 20)}>
                {gt`Earlier events · ${{ count: relevant.length - evidenceLimit }}`}
              </Button>
            )}
          </div>
        </>
      }
    >
      {!rows.length && <MapEmpty />}
      <div className={styles.connections}>
        {rows.slice(0, limit).map(([key, group], i) => {
          const first = group[0]!;
          const last = group.at(-1)!;
          const privateMessage = first.kind === "dm";
          const range =
            formatFullTimestamp(first.at, format) + " – " + formatFullTimestamp(last.at, format);
          return (
            <div key={key}>
              {byTopic && first.root !== rows[i - 1]?.[1][0]?.root && (
                <div className="mb-2 truncate text-muted-foreground">{title(first.root)}</div>
              )}
              <div className={styles.connection}>
                {node(first.from)}
                <button
                  className={styles.arrow}
                  data-private={privateMessage}
                  aria-pressed={selected === key}
                  aria-label={
                    first.from +
                    " → " +
                    target(first) +
                    " · " +
                    kinds[first.kind] +
                    " × " +
                    group.length +
                    " · " +
                    range
                  }
                  onClick={() => select(key)}
                >
                  <span>
                    {kinds[first.kind]} × {group.length}
                  </span>
                  <span className={styles.shaft} />
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    {formatShortTimestamp(first.at, format)}
                    {first.at !== last.at && " – " + formatShortTimestamp(last.at, format)}
                  </span>
                </button>
                {first.kind === "post" || first.kind === "transfer" ? (
                  <button
                    className={styles.node}
                    aria-pressed={selected === key}
                    onClick={() => select(key)}
                  >
                    <span className="truncate">{target(first)}</span>
                  </button>
                ) : (
                  node(first.to)
                )}
              </div>
            </div>
          );
        })}
      </div>
      {limit < rows.length && (
        <Button variant="ghost" size="xs" onClick={() => show(limit + 30)}>
          {gt`More connections · ${{ count: rows.length - limit }}`}
        </Button>
      )}
      {live && quiet.length > 0 && (
        <div className="mt-auto flex flex-wrap items-center justify-between gap-1 border-t pt-2 text-muted-foreground">
          {gt`Quiet agents · ${{ count: quiet.length }}`}
          <Button size="xs" variant="ghost" onClick={roster}>
            <T>Show roster</T>
          </Button>
        </div>
      )}
    </MapViewport>
  );
}
