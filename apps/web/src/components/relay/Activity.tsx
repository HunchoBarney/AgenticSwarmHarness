import { useEffect, useState } from "react";
import { useGT, T } from "gt-react";
import * as Schema from "effect/Schema";
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  Cloud,
  Laptop,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { request } from "./Swarm";
import { useOperations } from "./operations";
import { useTeam } from "./roster";
import { Avatar } from "./Identity";

const Receipt = Schema.Struct({
  count: Schema.Number,
  head: Schema.String,
  valid: Schema.Boolean,
  entries: Schema.Array(
    Schema.Struct({
      seq: Schema.Number,
      actor: Schema.String,
      action: Schema.String,
      at: Schema.String,
      thread: Schema.String,
      root: Schema.String,
      digest: Schema.String,
      detail: Schema.String,
      evidence: Schema.Unknown,
      previous: Schema.String,
    }),
  ),
});
const parse = Schema.decodeUnknownSync(Receipt);
type Props = {
  repo: string;
  home: (root: string) => void;
  open: (id: ThreadId) => void;
  space: string;
  revision: string;
};
export function Activity({ repo, home, open, space, revision }: Props) {
  const gt = useGT();
  const team = useTeam(repo, space);
  const [room, setRoom] = useState(space);
  const [offset, page] = useState(-1);
  const [reload, refresh] = useState(0);
  const [receipt, set] = useState<typeof Receipt.Type>();
  const [error, fail] = useState(false);
  const [query, filter] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh an integrity check after a change to the native journal.
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void request(repo, "audit", { space: room, after: offset, limit: 100, revision, reload })
        .then(parse)
        .then((data) => {
          if (active) {
            set(data);
            fail(false);
          }
        })
        .catch(() => {
          if (active) fail(true);
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [repo, room, revision, offset, reload]);
  const entries =
    receipt?.entries
      .toReversed()
      .filter((e) =>
        [e.detail, e.action, e.actor, e.digest, e.root]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
      ) ?? [];
  return (
    <section className="mx-auto max-w-4xl">
      <div className="flex flex-wrap items-center gap-3 py-3">
        <select
          className="max-w-48 bg-background text-sm"
          aria-label={gt`Swarm`}
          value={room}
          onChange={(e) => {
            setRoom(e.target.value);
            set(undefined);
            page(-1);
          }}
        >
          {team.rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.id ? r.name : gt`General`}
            </option>
          ))}
        </select>
        <Input
          type="search"
          className="max-w-64"
          value={query}
          onChange={(e) => filter(e.target.value)}
          placeholder={gt`Filter this page`}
        />
        <div className="flex-1" />
        {receipt &&
          !error &&
          (receipt.valid ? (
            <span className="flex items-center gap-1 text-xs text-success">
              <ShieldCheck size={15} />
              {gt`${{ count: receipt.count }} records verified`}
            </span>
          ) : (
            <strong className="text-destructive">
              <T>Log integrity check failed</T>
            </strong>
          ))}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Refresh`}
          onClick={() => refresh((i) => i + 1)}
        >
          <RefreshCw />
        </Button>
      </div>
      {error ? (
        <T>SwarmChat unavailable</T>
      ) : (
        receipt && (
          <>
            <div className="mb-3 break-all font-mono text-xs text-muted-foreground">
              <T>SHA-256</T> · {receipt.head || "…"}
            </div>
            {entries.map((e) => {
              const actor = team.history.find((a) => a.handle === e.actor.toLowerCase());
              return (
                <details className="border-t py-2 text-xs" key={e.seq}>
                  <summary className="flex cursor-pointer items-center gap-2">
                    <time
                      className="w-16 shrink-0 text-muted-foreground tabular-nums"
                      dateTime={e.at}
                    >
                      {new Date(e.at).toLocaleTimeString([], { hour12: false })}
                    </time>
                    {actor ? (
                      <Avatar agent={actor} size={22} />
                    ) : (
                      <span className="grid size-[22px] place-items-center rounded-full bg-muted">
                        {e.actor[0]}
                      </span>
                    )}
                    <strong className="w-20 truncate">{actor?.name ?? e.actor}</strong>
                    <span className="shrink-0 font-mono">{e.action.replaceAll("_", " ")}</span>
                    <span className="truncate text-muted-foreground">{e.detail}</span>
                    <code className="ms-auto text-muted-foreground">{e.digest.slice(0, 8)}</code>
                  </summary>
                  <div className="mt-2 rounded-md bg-muted/50 p-3">
                    <pre className="whitespace-pre-wrap break-all">
                      {JSON.stringify(e, null, 2)}
                    </pre>
                    {e.root && (
                      <Button variant="outline" size="xs" onClick={() => home(e.root)}>
                        <T>Home</T>
                        <ArrowUpRight />
                      </Button>
                    )}
                    {e.thread && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => open(ThreadId.make(e.thread))}
                      >
                        <T>Side thread</T>
                        <ArrowUpRight />
                      </Button>
                    )}
                  </div>
                </details>
              );
            })}
            {!entries.length && (
              <p className="py-8 text-sm text-muted-foreground">
                <T>No events to show</T>
              </p>
            )}
            <div className="flex gap-2 py-3">
              <Button
                variant="outline"
                size="sm"
                disabled={(receipt.entries[0]?.seq ?? 0) <= 1}
                onClick={() => page(Math.max(0, (receipt.entries[0]?.seq ?? 0) - 101))}
              >
                <T>Earlier events</T>
              </Button>
              <Button variant="ghost" size="sm" disabled={offset === -1} onClick={() => page(-1)}>
                <T>Latest</T>
              </Button>
            </div>
          </>
        )
      )}
    </section>
  );
}
export function Compute({ repo }: { repo: string }) {
  const gt = useGT();
  const [ops, save] = useOperations(repo);
  const [provider, pick] = useState<"boat" | "daytona">("boat");
  const [sandbox, type] = useState("");
  const [checking, wait] = useState(false);
  const [status, set] = useState("");
  const valid =
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(sandbox) &&
    !ops.machines.some((m) => m.sandbox === sandbox && m.provider === provider);
  async function connect() {
    wait(true);
    set("");
    try {
      const result = await request(repo, "probe", { provider, sandbox });
      if (result === "available") {
        save((old) => ({ ...old, machines: [...old.machines, { provider, sandbox }] }));
        type("");
      } else
        set(
          result === "missing"
            ? gt`Install the CLI and sign in on this Mac.`
            : gt`Check your CLI login and sandbox ID.`,
        );
    } catch {
      set(gt`SwarmChat unavailable`);
    }
    wait(false);
  }
  return (
    <section className="mx-auto max-w-2xl space-y-4 py-5 text-sm">
      <h2>
        <T>Execution environments</T>
      </h2>
      <div className="flex items-center gap-3 border-b pb-3">
        <Laptop size={18} />
        <span>
          <T>This Mac</T>
        </span>
        <span className="ms-auto text-xs text-muted-foreground">
          <T>T3 · SwarmChat</T>
        </span>
      </div>
      {ops.machines.map((m) => (
        <div className="flex items-center gap-3 border-b pb-3" key={m.provider + m.sandbox}>
          <Cloud size={18} />
          {m.provider === "boat" ? gt`Boat` : gt`Daytona`}
          <code className="truncate text-xs">{m.sandbox}</code>
          <Button
            className="ms-auto"
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Disconnect`}
            onClick={() => save({ ...ops, machines: ops.machines.filter((x) => x !== m) })}
          >
            <X />
          </Button>
        </div>
      ))}
      <p className="text-xs leading-relaxed text-muted-foreground">
        <T>
          Connect a running sandbox with its signed-in CLI. Agents on new coding tasks can upload
          committed files and run verification commands there. Machines are shared in rotation.
          Model sessions and edits stay on your Mac. Cloud charges may apply.
        </T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-8 rounded-md border bg-background px-2"
          disabled={checking}
          value={provider}
          onChange={(e) => {
            pick(e.target.value === "boat" ? "boat" : "daytona");
            set("");
          }}
          aria-label={gt`Provider`}
        >
          <option value="boat">
            <T>Boat</T>
          </option>
          <option value="daytona">
            <T>Daytona</T>
          </option>
        </select>
        <Input
          className="min-w-36 flex-1"
          disabled={checking}
          value={sandbox}
          placeholder={gt`Sandbox ID`}
          onChange={(e) => type(e.target.value.trim())}
        />
        <Button size="sm" disabled={checking || !valid} onClick={() => void connect()}>
          <Check />
          <T>Verify and connect</T>
        </Button>
      </div>
      {status && (
        <p role="alert" className="flex gap-2 text-xs text-destructive">
          <CircleAlert size={16} />
          {status}
        </p>
      )}
      <code className="text-xs text-muted-foreground">
        {provider === "boat" ? "boat info" : "daytona sandbox get"} {sandbox || "<id>"}
      </code>
    </section>
  );
}
