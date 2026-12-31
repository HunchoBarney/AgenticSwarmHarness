export type RelayMapEvent = {
  readonly id: string;
  readonly root: string;
  readonly from: string;
  readonly to: string;
  readonly at: string;
  readonly kind: "post" | "reply" | "mention" | "dm" | "transfer";
};

// The replay owns only historical event metadata. In particular it must not
// acquire current profiles, private text or a new event when the board polls.
export function relayMapEvents(activity: readonly RelayMapEvent[]) {
  return activity
    .map(({ id, root, from, to, at, kind }) => ({ id, root, from, to, at, kind }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function relayCommunicationMap(events: readonly RelayMapEvent[], byTopic = false) {
  const connections = new Map<string, RelayMapEvent[]>();
  const people = new Set<string>();
  for (const event of events) {
    const { from, to, kind, root } = event;
    people.add(from);
    if (kind !== "post" && kind !== "transfer") people.add(to);
    const key = JSON.stringify([from, to, kind, byTopic ? root : null]);
    const group = connections.get(key);
    if (group) group.push(event);
    else connections.set(key, [event]);
  }
  return { connections, people };
}

type Assignment = {
  readonly name: string;
  readonly state?: string | undefined;
  readonly reason?: string | undefined;
  readonly stopRequested?: boolean | undefined;
};

type Attempt = {
  readonly key: string;
  readonly at: string;
  readonly lead?: string | undefined;
  readonly planId?: string | undefined;
  readonly missingPlan?: boolean | undefined;
  readonly workers: readonly Assignment[];
};

type Plan = Pick<Attempt, "lead" | "missingPlan">;

// T3 reports a user cancellation as an interruption. Keep its actual outcome
// for the ledger while distinguishing a requested stop from a failed plan.
function wasStopped(w: Assignment) {
  return (
    w.state === "stopped" ||
    w.state === "cancelled" ||
    (w.stopRequested && w.state === "interrupted")
  );
}
export function stoppedTask(task: Pick<Attempt, "workers">) {
  return (
    task.workers.some(wasStopped) &&
    task.workers.every(
      (w) => wasStopped(w) || w.state === "completed" || w.state === "never_started",
    )
  );
}
export function assignmentState(task: Plan, worker: Assignment) {
  if (wasStopped(worker)) return "stopped";
  if (task.missingPlan) {
    if (worker.name === task.lead) return "blocked";
    return "never_started";
  }
  return worker.state ?? "unknown";
}

export function needsRepair(task: Plan & { readonly workers: readonly Assignment[] }) {
  return (
    task.missingPlan ||
    task.workers.some((w) =>
      [
        "blocked",
        "stopped",
        "failed",
        "interrupted",
        "cancelled",
        "rolled_back",
        "never_started",
      ].includes(w.state ?? ""),
    )
  );
}

export function assignmentLive(w: Assignment) {
  return ["starting", "running", "stopping", "steered", "queued"].includes(w.state ?? "");
}

export function relayWorkMap<T extends Attempt>(tasks: readonly T[]) {
  const latest = new Map<string, number>();
  for (const { key } of tasks) {
    const issue = /^(issue-.+)-(\d+)$/.exec(key);
    if (issue) latest.set(issue[1]!, Math.max(latest.get(issue[1]!) ?? 0, Number(issue[2])));
  }
  return tasks
    .filter((task) => !task.key.startsWith("peer-"))
    .map((task) => {
      const lead = task.workers.find((worker) => worker.name === task.lead);
      const downstream = task.workers.filter((worker) => worker !== lead);
      const running = task.workers.filter((worker) =>
        ["running", "steered"].includes(assignmentState(task, worker)),
      ).length;
      const active = !task.missingPlan && task.workers.some(assignmentLive);
      const stopped = stoppedTask(task);
      const blocked =
        !stopped && (needsRepair(task) || task.workers.some(({ reason }) => reason === "paused"));
      const plan =
        !task.lead || (stopped && !task.planId)
          ? null
          : task.missingPlan
            ? "missing"
            : task.planId
              ? "recorded"
              : active
                ? "pending"
                : "unknown";
      const issue = /^(issue-.+)-(\d+)$/.exec(task.key);
      const historical = !!issue && Number(issue[2]) !== latest.get(issue[1]!);
      return { task, lead, downstream, running, active, blocked, plan, historical } as const;
    })
    .sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        Number(a.historical) - Number(b.historical) ||
        Number(b.blocked) - Number(a.blocked) ||
        Date.parse(b.task.at) - Date.parse(a.task.at),
    );
}
