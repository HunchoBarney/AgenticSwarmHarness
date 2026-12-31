import { type ReactNode, useEffect, useState } from "react";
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
import { useRunLabels } from "./RunLabels";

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
type Entry = (typeof Receipt.Type)["entries"][number];
const access = {
  requestedMode: Schema.optional(Schema.NullOr(Schema.String)),
  resolvedMode: Schema.optional(Schema.String),
  deniedMode: Schema.optional(Schema.String),
  errorCategory: Schema.optional(Schema.String),
};
const isAttempt = Schema.is(
  Schema.Struct({
    ...access,
    attempt: Schema.String,
    reason: Schema.optional(Schema.String),
    receipt: Schema.optional(Schema.NullOr(Schema.Struct(access))),
  }),
);
const isCommand = Schema.is(
  Schema.Struct({
    commit: Schema.optional(Schema.String),
    status: Schema.optional(Schema.String),
    exit: Schema.optional(Schema.Number),
    reason: Schema.optional(Schema.String),
    provider: Schema.optional(Schema.String),
    sandbox: Schema.optional(Schema.String),
    remoteStop: Schema.optional(Schema.String),
    dirty: Schema.optional(Schema.Array(Schema.String)),
    dirtyCount: Schema.optional(Schema.Number),
    excluded: Schema.optional(Schema.Array(Schema.String)),
    excludedCount: Schema.optional(Schema.Number),
  }),
);

function Evidence({ entry }: { entry: Entry }) {
  const gt = useGT();
  const labels = useRunLabels();
  const data = entry.evidence;
  const raw = <pre className="whitespace-pre-wrap break-all">{JSON.stringify(entry, null, 2)}</pre>;
  let summary;
  if (isAttempt(data)) {
    const requested = data.requestedMode ?? data.receipt?.requestedMode;
    const resolved = data.resolvedMode ?? data.receipt?.resolvedMode;
    const denied = data.deniedMode ?? data.receipt?.deniedMode;
    const category = data.errorCategory ?? data.receipt?.errorCategory ?? data.reason;
    summary = (
      <>
        <p>
          <T>Attempt</T> · <code>{data.attempt}</code>
        </p>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>
            <T>Requested</T> · {labels.mode(requested ?? undefined)}
          </span>
          <span>
            <T>Resolved by T3</T> · {labels.mode(resolved)}
          </span>
          {denied && (
            <span className="text-destructive">
              <T>Denied</T> · {labels.mode(denied)}
            </span>
          )}
        </div>
        {category && (
          <p>
            {labels.reason(category)} · <code>{category}</code>
          </p>
        )}
      </>
    );
  } else if (
    ["remote start", "remote exit", "test start", "test exit"].includes(entry.action) &&
    isCommand(data)
  ) {
    const finished = entry.action.endsWith("exit") && data.commit && data.exit !== undefined;
    summary = (
      <>
        <div className="flex flex-wrap items-center gap-2">
          {finished && data.status === "pass" && data.exit === 0 ? (
            <strong className="text-success">
              <T>Command passed</T>
            </strong>
          ) : finished && data.status === "fail" ? (
            <strong className="text-destructive">
              <T>Command failed</T>
            </strong>
          ) : (
            <strong>
              <T>Untested</T>
            </strong>
          )}
          {data.exit !== undefined && gt`Exit ${{ code: data.exit }}`}
          {data.provider && (
            <code>
              {data.provider} · {data.sandbox}
            </code>
          )}
        </div>
        {data.commit && (
          <p>
            <T>Source commit</T> · <code className="select-all">{data.commit}</code>
          </p>
        )}
        {data.dirtyCount !== undefined && (
          <p>
            {gt`Upload blocked by local changes (${{ count: data.dirtyCount }})`} ·{" "}
            <code>{data.dirty?.join(", ")}</code>
          </p>
        )}
        {data.excludedCount !== undefined && (
          <p>
            {gt`Excluded paths (${{ count: data.excludedCount }})`}{" "}
            <code>{data.excluded?.join(", ")}</code>
          </p>
        )}
        {((data.dirtyCount ?? 0) > 32 || (data.excludedCount ?? 0) > 32) && (
          <T>Showing the first 32 paths.</T>
        )}
        {data.reason && <p>{data.reason}</p>}
        {data.remoteStop && (
          <p>
            <T>Remote stop</T> · {data.remoteStop}
          </p>
        )}
      </>
    );
  }
  if (!summary) return raw;
  return (
    <div className="space-y-1 break-all">
      {summary}
      <details>
        <summary className="cursor-pointer text-muted-foreground">
          <T>Full receipt</T>
        </summary>
        {raw}
      </details>
    </div>
  );
}

function ActivityRow({
  entry,
  children,
  home,
  open,
}: Pick<Props, "home" | "open"> & { entry: Entry; children: ReactNode }) {
  const [expanded, expand] = useState(false);
  return (
    <details
      className="border-t py-2 text-xs"
      onToggle={(event) => expand(event.currentTarget.open)}
    >
      {children}
      {expanded && (
        <div className="mt-2 space-y-2 rounded-md bg-muted/50 p-3">
          <Evidence entry={entry} />
          <div className="flex flex-wrap gap-2">
            {entry.root && (
              <Button variant="outline" size="xs" onClick={() => home(entry.root)}>
                <T>Home</T>
                <ArrowUpRight />
              </Button>
            )}
            {entry.thread && (
              <Button variant="outline" size="xs" onClick={() => open(ThreadId.make(entry.thread))}>
                <T>Side thread</T>
                <ArrowUpRight />
              </Button>
            )}
          </div>
        </div>
      )}
    </details>
  );
}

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
              {gt`${{ count: receipt.count }} records · chain intact`}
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
                <ActivityRow key={e.seq} entry={e} home={home} open={open}>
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
                </ActivityRow>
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
      if (result === "metadata") {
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
          <span className="text-xs text-muted-foreground">
            <T>Metadata only</T>
          </span>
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
          Connecting checks sandbox metadata only. Agents can run commands on these machines in
          rotation. Cloud charges may apply. The runner requires a clean checkout and uploads a Git
          archive without links or common credential files.
        </T>
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        <T>
          Check Activity for the commit, excluded paths and command result. A local stop can leave
          remote processes running. Confirm they stopped in the sandbox.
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
          <T>Check ID and connect</T>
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
