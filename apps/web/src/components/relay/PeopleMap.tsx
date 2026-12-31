import { useEffect, useState } from "react";
import { T, useGT } from "gt-react";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { Avatar } from "./Identity";
import { hasBoard, swarmMapDocument } from "./Swarm";
import { MapEmpty, MapNode, MapViewport, useMapStatus, type MapProps } from "./MapViewport";

export function PeopleMap({ members, board, actions }: MapProps) {
  const gt = useGT();
  const [focus, select] = useState("");
  const status = useMapStatus();
  const appearance = useRenderedAppearance();
  const [port, connect] = useState<MessagePort | null>(null);
  const [page, setPage] = useState<string | null>(null);
  const roster = members.filter(
    (m) => !m.agent.retired || m.status !== "paused" || m.agent.name === focus,
  );
  const current = roster.find((m) => m.agent.name === focus);
  const membership = gt`Roster membership`;
  const sent = new Map<string, number>();
  for (const event of board.activity ?? []) {
    if (event.kind !== "mention") sent.set(event.from, (sent.get(event.from) ?? 0) + 1);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load the installed canvas through the native WebKit bridge.
  useEffect(() => {
    if (!hasBoard()) return;
    let active = true;
    void swarmMapDocument().then(
      (html) => {
        if (active) setPage(html);
      },
      () => {
        if (active) setPage("");
      },
    );
    return () => {
      active = false;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Each sandboxed iframe owns one transferred channel.
  useEffect(() => () => port?.close(), [port]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Send only roster fields and counts. Validate picks against this room.
  useEffect(() => {
    if (!port) return;
    const onPick = ({ data }: MessageEvent<unknown>) => {
      if (
        !data ||
        typeof data !== "object" ||
        !("kind" in data) ||
        data.kind !== "select" ||
        !("person" in data)
      )
        return;
      if (data.person === null) select("");
      else {
        const match = roster.find((m) => m.agent.name === data.person);
        if (match) select(match.agent.name);
      }
    };
    const people = roster.map((member) => ({
      id: member.agent.name,
      name: member.agent.name,
      fields: { status: status(member), model: member.primary?.thread?.modelSelection.model ?? "" },
      sent: sent.get(member.agent.name) ?? 0,
    }));
    port.addEventListener("message", onPick);
    port.start();
    port.postMessage({ people, focus, appearance, label: membership });
    return () => port.removeEventListener("message", onPick);
  }, [port, roster, focus, status, appearance, membership, sent]);

  return (
    <MapViewport
      selected={focus}
      clear={() => select("")}
      toolbar={
        <>
          <span className="text-muted-foreground">
            {membership} · {roster.length}
          </span>
          <select
            aria-label={gt`Agent activity`}
            value={focus}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">{gt`All agents`}</option>
            {roster.map(({ agent }) => (
              <option key={agent.name}>{agent.name}</option>
            ))}
          </select>
        </>
      }
      canvas={
        roster.length && hasBoard() && page ? (
          <iframe
            title={gt`SwarmChat Map`}
            sandbox="allow-scripts"
            className="size-full border-0"
            srcDoc={page}
            onLoad={(event) => {
              const target = event.currentTarget.contentWindow;
              if (!target) return;
              const channel = new MessageChannel();
              target.postMessage(null, "*", [channel.port2]);
              connect(channel.port1);
            }}
          />
        ) : null
      }
      inspector={
        current ? (
          <>
            <div className="flex items-center gap-2 pe-6">
              <Avatar agent={current.agent} size={28} />
              <strong className="truncate text-sm">{current.agent.name}</strong>
            </div>
            <span className="wrap-anywhere text-muted-foreground">
              {status(current)} ·{" "}
              {current.primary?.thread?.modelSelection.model || gt`Model unknown`}
            </span>
            <div className="flex flex-wrap items-center gap-1">{actions(current)}</div>
          </>
        ) : (
          <>
            <strong className="pe-6 text-sm">{focus || membership}</strong>
            <p className="text-muted-foreground">
              {focus
                ? gt`No longer on this roster.`
                : gt`Select a person to see their current status. Lines show membership. Open Messages to see who communicated.`}
            </p>
          </>
        )
      }
    >
      {!roster.length && <MapEmpty count={0} />}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-1.5">
        {roster.map((m) => (
          <MapNode
            key={m.agent.name}
            member={m}
            name={m.agent.name}
            description={status(m)}
            selected={focus === m.agent.name}
            select={() => select(m.agent.name)}
          />
        ))}
      </div>
      {page === "" && (
        <p role="status">
          <T>SwarmChat unavailable</T>
        </p>
      )}
    </MapViewport>
  );
}
