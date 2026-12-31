import { isRuntimeModeAbove } from "@t3tools/contracts/providerPolicy";
import { useState } from "react";
import { T, useGT } from "gt-react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronsUp,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Cloud,
  ListChecks,
  Moon,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCw,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { useComposerTools } from "./ComposerTools";
import { Activity, Compute } from "./Activity";
import {
  assignmentLive,
  stoppedTask,
  assignmentState,
  boardRecipients,
  goalProgress,
  launchMode,
  needsRepair,
} from "@t3tools/client-runtime/relay-feed";
import { useRunLabels } from "./RunLabels";
import { GoalDetail } from "./GoalDetail";
import { activeTask, template } from "./GoalRunner";
import { Avatar } from "./Identity";
import { projectKey } from "./project";
import { ticketKey, useOperations, type Ticket } from "./operations";
import { hasBoard, request, type Snapshot } from "./Swarm";
import { useTeam } from "./roster";

type Task = Snapshot["tasks"][number];
type Proposal = NonNullable<Snapshot["drafts"]>[number];
type Card = {
  ticket?: Ticket;
  task?: Task | undefined;
  title: string;
  lane: number;
  id: string;
  space: string;
};
type Props = {
  project: EnvironmentProject;
  board: Snapshot;
  error: boolean;
  home: (root: string) => void;
  activeSpace: string;
  initialRoot?: string | undefined;
  inspect: (name: string) => void;
  changes: (id: ThreadId) => void;
  open: (id: ThreadId) => void;
};
export function Goals({
  project,
  board,
  error,
  home,
  open,
  activeSpace,
  initialRoot,
  inspect,
  changes,
}: Props) {
  const gt = useGT();
  const repo = projectKey(project);
  const [ops, save] = useOperations(repo);
  const [chosenRoom, chooseRoom] = useState(activeSpace || ops.space);
  const team = useTeam(repo, chosenRoom);
  const defaultSpace = team.rooms.some((r) => r.id === chosenRoom && !r.archived) ? chosenRoom : "";
  const [visible, expand] = useState(30);
  const [tab, show] = useState(0);
  const [draft, edit] = useState<Ticket>();
  const [detail, see] = useState(initialRoot);
  const [summary, summarize] = useState(false);
  const [workerId, pickWorker] = useState("");
  const [confirm, ask] = useState<Card>();
  const [evidence, record] = useState("");
  const labels = useRunLabels();
  const targetRoom = team.rooms.find((r) => r.id === (draft?.space ?? defaultSpace));
  const mode = launchMode(draft?.kind ?? "work", draft?.mode, targetRoom?.mode);
  const inviteTeam = useTeam(repo, draft?.space ?? defaultSpace);
  const invite =
    draft?.repairNames ??
    boardRecipients(
      draft?.kind === "work" ? draft.title : "",
      inviteTeam.agents,
      inviteTeam.taskSize,
      inviteTeam.lead,
      [],
      undefined,
      inviteTeam.cursor,
    );
  const [target, changeTarget] = useState<string>();
  const previewModel = draft?.model ?? ops.selected ?? targetRoom?.model;
  const tools = useComposerTools({
    project,
    choices: {
      mode,
      ...((draft?.model || !ops.auto) && previewModel ? { model: previewModel } : {}),
    },
    change: (c) => {
      if (draft && c.mode !== mode && c.mode) edit({ ...draft, mode: c.mode });
      else if (draft) edit({ ...draft, model: c.model });
      else save((old) => ({ ...old, auto: false, selected: c.model }));
    },
    prompt: "",
    edit: () => {},
    busy: false,
  });
  const rooms = team.rooms.filter((r) => !r.archived);
  const stewards = rooms.find((r) => r.name.toLowerCase() === "stewards");
  const options = rooms.map((r) => (
    <option key={r.id} value={r.id}>
      {r.id ? r.name : gt`General`}
    </option>
  ));
  const pending = board.drafts?.filter((d) => !ops.dismissed.includes(d.id)) ?? [];
  const tasks = new Map<string, Task>();
  const byKey = new Map<string, Task>();
  for (const t of board.tasks) {
    if (t.key.startsWith("peer-")) continue;
    if (t.workers.length) tasks.set(t.root, t);
    byKey.set(t.key, t);
  }
  const active = new Set(board.tasks.filter(activeTask).map((t) => t.root));
  const latest = new Map(tasks);
  const issued = new Set(ops.tickets.map((t) => "issue-" + t.id));
  for (const t of board.tasks) if (issued.has(t.key.replace(/-\d+$/, ""))) tasks.delete(t.root);
  const cards: Card[] = ops.tickets.map((ticket) => {
    const first = byKey.get(ticketKey(ticket));
    const task = first ? (latest.get(first.root) ?? first) : undefined;
    if (first) tasks.delete(first.root);
    const lane =
      task && active.has(task.root)
        ? 1
        : ticket.status === "done"
          ? 3
          : task || ticket.status === "blocked" || ticket.status === "sent"
            ? 2
            : ticket.status === "ready"
              ? 1
              : 0;
    return { ticket, task, lane, title: ticket.title, space: ticket.space, id: ticket.id };
  });
  for (const task of tasks.values()) {
    const title =
      task.title || board.messages.find((m) => m.id === task.root)?.text || gt`Home conversation`;
    cards.push({
      id: task.key,
      title,
      task,
      lane: active.has(task.root) ? 1 : ops.accepted.includes(task.key) ? 3 : 2,
      space: task.space ?? "",
    });
  }
  const lanes = [
    { name: gt`Backlog`, icon: CircleDashed, color: "text-muted-foreground" },
    { name: gt`In progress`, icon: CircleDot, color: "text-primary" },
    { name: gt`Review`, icon: Circle, color: "text-warning" },
    { name: gt`Done`, icon: CircleCheck, color: "text-success" },
  ].map((lane, i) => ({
    ...lane,
    items: cards
      .filter((c) => c.lane === i)
      .reverse()
      .sort(
        (a, b) =>
          Number(!!b.ticket?.priority) - Number(!!a.ticket?.priority) ||
          (b.task?.at ?? "").localeCompare(a.task?.at ?? ""),
      ),
  }));
  const { count, total, percent } = goalProgress(ops.tickets, ops.goalId);
  const selected = detail
    ? cards.find(
        (c) => c.id === detail || c.task?.root === detail || c.ticket?.repairRoot === detail,
      )
    : undefined;
  const linked = cards.filter((c) => c.ticket && c.ticket.goalId === ops.goalId);
  const runningRoots = new Set(
    board.tasks
      .filter((t) => t.workers.some((w) => ["running", "steered"].includes(w.state ?? "")))
      .map((t) => t.root),
  );
  const running = linked.filter((c) => c.task && runningRoots.has(c.task.root));
  const queued = linked.filter((c) => c.lane === 1 && (!c.task || !runningRoots.has(c.task.root)));
  const held = new Set(
    cards
      .filter(
        (c) =>
          c.ticket?.kind === "setup" &&
          c.lane !== 3 &&
          (c.ticket.status === "blocked" || (c.task && needsRepair(c.task))),
      )
      .map((c) => c.space),
  );
  const auto = !draft?.model && ops.auto && tools.available.length > 0;
  function log(choice: string, title: string, space = "", root = "", evidence?: unknown) {
    void request(repo, "decision", { choice, title, space, root, evidence }).catch(() =>
      toastManager.add({ type: "error", title: gt`Could not record this decision.` }),
    );
  }
  function create(kind: Ticket["kind"], proposal?: Proposal) {
    const title =
      proposal?.title ??
      (kind === "work"
        ? ""
        : kind === "dream"
          ? gt`Review recent work`
          : gt`Set up this repository`);
    edit({
      id: randomUUID(),
      title,
      body: proposal?.body ?? template(kind),
      priority: false,
      kind,
      status: "backlog",
      space:
        proposal?.space ??
        (kind === "work" || defaultSpace ? defaultSpace : (stewards?.id ?? "new")),
      source: proposal?.id,
      goalId: ops.goalId,
      goal: ops.goal,
    });
  }
  function commit(ticket: Ticket) {
    let next: Ticket = {
      ...ticket,
      queuedAt: ticket.status === "ready" ? new Date().toISOString() : undefined,
    };
    if (ticket.space === "new") {
      const id = randomUUID();
      const taken = new Set([
        ...team.rooms.map((r) => r.name.toLowerCase()),
        ...team.history.map((a) => a.handle),
      ]);
      let name = "Stewards";
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = "Stewards" + n;
      team.saveRoom(
        {
          id,
          name,
          purpose:
            "Improve project reliability. Investigate failures, maintain project instructions, verify changes independently and propose useful skills.",
          mode: launchMode(ticket.kind, ticket.mode),
          parallel: 4,
          taskSize: 4,
        },
        4,
      );
      next = { ...next, space: id };
    }
    if (ticket.space === "new") chooseRoom(next.space);
    const existing = ops.tickets.some((t) => t.id === ticket.id);
    save((old) => ({
      ...old,
      space: ticket.space === "new" ? next.space : old.space,
      dismissed: ticket.source ? [...old.dismissed, ticket.source] : old.dismissed,
      tickets: existing
        ? old.tickets.map((t) => (t.id === ticket.id ? next : t))
        : [...old.tickets, next],
    }));
    log(next.status === "ready" ? "issue_queued" : "issue_saved", ticket.title, next.space, "", {
      id: ticket.id,
      after: ticket.after,
      proposal: ticket.source,
    });
    edit(undefined);
    if (next.status === "ready") see(next.id);
    show(0);
  }
  function repair(c: Card, original?: string) {
    if (c.task && active.has(c.task.root)) return;
    const requestText = (original || c.task?.title || c.title).trim();
    const [title, ...lines] = requestText.split("\n");
    const previous =
      c.ticket && (!c.task || c.task.key === ticketKey(c.ticket))
        ? c.ticket
        : {
            ...c.ticket,
            id: c.ticket?.id ?? randomUUID(),
            title: title || c.title,
            body: lines.join("\n"),
            goal: "",
            mode:
              c.task?.workers.find((w) => w.name === c.task?.lead)?.requestedMode ??
              c.task?.workers[0]?.requestedMode,
            model: rooms.find((r) => r.id === c.space)?.model,
            space: c.space,
            kind: "work" as const,
            priority: false,
          };
    const names = c.task?.workers
      .filter((w) => c.task?.missingPlan || needsRepair({ workers: [w] }))
      .map((w) => w.name)
      .sort((a, b) => Number(b === c.task?.lead) - Number(a === c.task?.lead));
    see(undefined);
    edit({
      ...previous,
      retry: (c.ticket?.retry ?? 0) + 1,
      repairRoot: c.task?.root ?? c.ticket?.repairRoot,
      repairNames: names?.length ? names : c.ticket?.repairNames,
      status: "backlog",
      note: undefined,
      evidence: undefined,
    });
  }
  async function review(c: Card, done: boolean) {
    if (done && !evidence.trim()) return;
    try {
      await request(repo, "decision", {
        choice: done ? (c.task && needsRepair(c.task) ? "override" : "accepted") : "reopened",
        title: c.title,
        space: c.space,
        root: c.task?.root ?? "",
        evidence: { id: c.id, attempt: c.task?.key, reason: done ? evidence.trim() : undefined },
      });
    } catch {
      toastManager.add({ type: "error", title: gt`Could not record this decision.` });
      return;
    }
    save((old) => ({
      ...old,
      tickets: old.tickets.map((t) =>
        t.id === c.ticket?.id
          ? { ...t, evidence: done ? evidence.trim() : undefined, status: done ? "done" : "sent" }
          : t,
      ),
      accepted: !c.task
        ? old.accepted
        : done
          ? [...old.accepted, c.task.key]
          : old.accepted.filter((k) => k !== c.task?.key),
    }));
    ask(undefined);
    record("");
  }
  function decide(d: Proposal, use: boolean) {
    save((old) => ({
      ...old,
      dismissed: [...old.dismissed, d.id],
      skills: use
        ? [...old.skills, { id: d.id, title: d.title, body: d.body, active: true, source: d.root }]
        : old.skills,
    }));
    log(use ? "skill_approved" : "dismissed", d.title, d.space, d.root, {
      id: d.id,
      actor: d.actor,
    });
  }
  if (!hasBoard() || error)
    return (
      <p className="p-6 text-sm">
        <T>SwarmChat unavailable</T>
      </p>
    );
  return (
    <div className="@container px-5 pb-8 text-sm">
      <div className="flex flex-wrap items-center gap-1 border-b py-2">
        {[
          { icon: ListChecks, name: gt`Issues` },
          { icon: BookOpen, name: gt`Proposals` },
          { icon: ShieldCheck, name: gt`Activity` },
          { icon: Cloud, name: gt`Compute` },
        ].map(({ icon: Icon, name }, i) => (
          <Button
            key={name}
            size="sm"
            variant={tab === i ? "secondary" : "ghost"}
            aria-pressed={tab === i}
            onClick={() => show(i)}
          >
            <Icon />
            {name}
            {i === 1 && pending.length > 0 && (
              <span className="text-primary">{pending.length}</span>
            )}
          </Button>
        ))}
        <Button className="ms-auto" size="sm" onClick={() => create("work")}>
          <Plus />
          <T>New issue</T>
        </Button>
      </div>
      {tab === 0 && (
        <>
          <div className="flex flex-wrap items-center gap-4 py-5">
            <div className="relative grid size-14 place-items-center font-mono text-xs">
              <svg
                className="absolute inset-0 size-full -rotate-90"
                viewBox="0 0 44 44"
                aria-hidden
              >
                <circle
                  cx="22"
                  cy="22"
                  r="19"
                  fill="none"
                  className="stroke-muted"
                  strokeWidth="3"
                />
                <circle
                  cx="22"
                  cy="22"
                  r="19"
                  fill="none"
                  pathLength="100"
                  strokeDasharray={percent + " 100"}
                  strokeWidth="3"
                  strokeLinecap="round"
                  className="stroke-success"
                />
              </svg>
              {percent}%
            </div>
            <div className="min-w-44 flex-1">
              {target !== undefined ? (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const goal = target.trim();
                    if (goal !== ops.goal)
                      save({
                        ...ops,
                        goal,
                        goalId: randomUUID(),
                        tickets: ops.tickets.map((t) => ({ ...t, goal: t.goal ?? ops.goal })),
                      });
                    changeTarget(undefined);
                    log("goal", target.trim());
                  }}
                >
                  <Input
                    autoFocus
                    maxLength={240}
                    aria-label={gt`Project goal`}
                    value={target}
                    onChange={(e) => changeTarget(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") changeTarget(undefined);
                    }}
                  />
                  <Button size="sm" type="submit">
                    <T>Save</T>
                  </Button>
                </form>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    className="line-clamp-2 break-words text-start font-medium hover:underline"
                    onClick={() => (ops.goal ? summarize(true) : changeTarget(""))}
                  >
                    {ops.goal || gt`Set a project goal`}
                  </button>
                  {ops.goal && (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Edit`}
                      onClick={() => changeTarget(ops.goal)}
                    >
                      <Pencil />
                    </Button>
                  )}
                </div>
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                {gt`${{ count }} of ${{ total }} issues done`} ·{" "}
                {gt`${{ count: running.length }} running`} ·{" "}
                {gt`${{ count: queued.length }} queued`}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => create("setup")}>
              <Workflow />
              <T>Set up repo</T>
            </Button>
            <Button variant="outline" size="sm" onClick={() => create("dream")}>
              <Moon />
              <T>Review now</T>
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-y py-2 text-xs">
            <select
              value={defaultSpace}
              className="max-w-36 bg-background"
              aria-label={gt`Default swarm`}
              onChange={(e) => {
                chooseRoom(e.target.value);
                save({ ...ops, space: e.target.value });
              }}
            >
              {options}
            </select>
            {tools.available.length > 0 && (
              <label className="flex items-center gap-1.5">
                <Checkbox
                  checked={ops.auto}
                  onCheckedChange={(v) => save({ ...ops, auto: v === true })}
                />
                <T>Auto mix</T>
              </label>
            )}
            {auto ? (
              <span className="text-muted-foreground">
                {tools.available.map((m) => m.model).join(" + ")}
              </span>
            ) : (
              tools.picker
            )}
            <label
              aria-description={gt`Review new activity after the project goes idle. Drafts require approval.`}
              className="ms-auto flex items-center gap-1.5"
            >
              <Checkbox
                checked={ops.reflect}
                onCheckedChange={(v) => {
                  save({ ...ops, reflect: v === true });
                  log(v ? "reviews_on" : "reviews_off", "", ops.space);
                }}
              />
              <T>Idle reviews</T>
            </label>
            <Button
              size="sm"
              variant={ops.continuous ? "secondary" : "outline"}
              onClick={() => {
                save({ ...ops, continuous: !ops.continuous });
                log(ops.continuous ? "paused" : "continuous", "");
              }}
            >
              {ops.continuous ? (
                <>
                  <Pause />
                  <T>Pause backlog</T>
                </>
              ) : (
                <>
                  <Play />
                  <T>Run backlog</T>
                </>
              )}
            </Button>
          </div>
          {ops.continuous && (
            <p className="pt-2 text-xs text-muted-foreground">
              <T>
                One issue per swarm. A failed setup holds that swarm. Independent swarms can
                continue.
              </T>
            </p>
          )}
          <div className="grid grid-cols-1 gap-3 pt-4 @md:grid-cols-2 @4xl:grid-cols-4">
            {lanes.map(({ name, items, icon: Icon, color }, index) => (
              <section key={name} className="min-w-0">
                <header className="mb-2 flex items-center gap-2 text-xs font-medium">
                  <Icon className={color} size={15} />
                  {name}
                  <span className="text-muted-foreground">{items.length}</span>
                  {index === 0 && (
                    <Button
                      className="ms-auto"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`New issue`}
                      onClick={() => create("work")}
                    >
                      <Plus />
                    </Button>
                  )}
                </header>
                <div className="space-y-2 rounded-lg bg-muted/35 p-1.5">
                  {items.length === 0 && (
                    <p className="flex h-20 items-center justify-center text-xs text-muted-foreground">
                      {
                        [
                          gt`Add an issue to plan work`,
                          gt`No running issues`,
                          gt`Nothing awaiting review`,
                          gt`No completed issues`,
                        ][index]
                      }
                    </p>
                  )}
                  {items.slice(0, visible).map((c) => {
                    const { task, ticket } = c;
                    const workers = task?.workers ?? [];
                    const dep = ops.tickets.find(
                      (t) => t.id === ticket?.after && t.status !== "done",
                    );
                    const failed = (task && needsRepair(task)) || ticket?.status === "blocked";
                    const working = workers.filter(
                      (w) => w.state === "running" || w.state === "starting",
                    ).length;
                    const room = team.rooms.find((r) => r.id === c.space);
                    return (
                      <article
                        key={c.id}
                        className="space-y-2 rounded-md border bg-card p-3 text-xs"
                      >
                        <div className="flex items-center gap-1 text-muted-foreground">
                          {ticket?.priority && <ChevronsUp size={14} className="text-warning" />}
                          <span className="truncate">{room?.id ? room.name : gt`General`}</span>
                          {task ? (
                            <Button
                              className="ms-auto"
                              size="icon-xs"
                              variant="ghost"
                              onClick={() => home(task.root)}
                              aria-label={gt`Open in Home`}
                            >
                              <ArrowUpRight />
                            </Button>
                          ) : (
                            ticket && (
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                className="ms-auto"
                                aria-label={gt`Edit`}
                                onClick={() => edit(ticket)}
                              >
                                <Pencil />
                              </Button>
                            )
                          )}
                        </div>
                        <button
                          className="line-clamp-3 text-start font-medium break-words"
                          aria-label={c.title}
                          onClick={() => {
                            pickWorker("");
                            see(c.id);
                          }}
                        >
                          {c.title}
                        </button>
                        {dep && (
                          <p className="truncate text-warning">{gt`Waiting for ${{ title: dep.title }}`}</p>
                        )}
                        {!task && ticket?.kind !== "setup" && held.has(c.space) && index !== 3 && (
                          <p className="text-warning">
                            <T>Waiting for setup</T>
                          </p>
                        )}
                        {room?.paused && index !== 3 && (
                          <p className="text-warning">
                            <T>Swarm paused</T>
                          </p>
                        )}
                        {task?.missingPlan && !stoppedTask(task) && index !== 3 && (
                          <p className="text-warning">
                            <T>
                              The lead finished without posting a plan. Waiting agents did not
                              start.
                            </T>
                          </p>
                        )}
                        {ticket?.note && (
                          <p className="break-words text-destructive">{ticket.note}</p>
                        )}
                        {task ? (
                          <div className="flex items-center gap-2">
                            <div className="flex -space-x-1">
                              {workers.slice(0, 5).map((w) => {
                                const agent = team.history.find((a) => a.name === w.name);
                                return agent ? (
                                  <button
                                    key={w.threadId}
                                    className="rounded-full ring-2 ring-card"
                                    aria-label={[w.name, w.state, w.model]
                                      .filter(Boolean)
                                      .join(" · ")}
                                    onClick={() => {
                                      pickWorker(w.messageId);
                                      see(c.id);
                                    }}
                                  >
                                    <Avatar agent={agent} size={21} />
                                  </button>
                                ) : null;
                              })}
                            </div>
                            <span className="ms-auto truncate text-muted-foreground">
                              {index === 1
                                ? working
                                  ? gt`${{ working }} / ${{ total: workers.length }} working`
                                  : gt`Queued`
                                : stoppedTask(task) && index !== 3
                                  ? labels.state("stopped")
                                  : failed && index !== 3
                                    ? gt`Blocked`
                                    : workers.length === 1
                                      ? gt`1 agent`
                                      : gt`${{ total: workers.length }} agents`}
                            </span>
                          </div>
                        ) : (
                          ticket?.status === "ready" && (
                            <p className="text-muted-foreground">
                              <T>Queued</T>
                            </p>
                          )
                        )}
                        {task && workers.length > 1 && (
                          <div className="flex gap-0.5" aria-hidden>
                            {workers.map((w) => (
                              <span
                                key={w.threadId}
                                className={
                                  "h-1 flex-1 rounded-sm " +
                                  (assignmentState(task, w) === "completed"
                                    ? "bg-muted-foreground/60"
                                    : w.state === "running" || w.state === "starting"
                                      ? "bg-primary"
                                      : ["failed", "blocked", "stopped", "interrupted"].includes(
                                            w.state ?? "",
                                          )
                                        ? "bg-warning"
                                        : "bg-muted")
                                }
                              />
                            ))}
                          </div>
                        )}
                        {task && (
                          <span className="block truncate font-mono text-3xs text-muted-foreground">
                            {[...new Set(workers.map((w) => w.model).filter(Boolean))].join(" + ")}
                          </span>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {ticket && (!task || (failed && index === 2)) && (
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={!!dep && index !== 1}
                              onClick={() =>
                                failed
                                  ? repair(c)
                                  : commit({
                                      ...ticket,
                                      retry: (ticket.retry ?? 0) + (task ? 1 : 0),
                                      note: undefined,
                                      status: index === 1 ? "backlog" : "ready",
                                    })
                              }
                            >
                              {index === 1 ? gt`Backlog` : failed ? gt`Retry` : gt`Run`}
                            </Button>
                          )}
                          {index === 2 && task && (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => {
                                record("");
                                ask(c);
                              }}
                            >
                              <Check />
                              {failed ? gt`Override…` : gt`Mark done`}
                            </Button>
                          )}
                          {index === 3 && (
                            <Button size="xs" variant="ghost" onClick={() => void review(c, false)}>
                              <RotateCw />
                              <T>Reopen</T>
                            </Button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                  {items.length > visible && (
                    <Button size="sm" variant="ghost" onClick={() => expand(visible + 30)}>
                      <T>Show more</T>
                    </Button>
                  )}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
      {tab === 1 && (
        <div className="mx-auto max-w-3xl divide-y">
          {pending.length === 0 && (
            <div className="flex items-center gap-3 py-5 text-xs text-muted-foreground">
              <T>
                No pending proposals. Review recent work to find repeat failures and draft skills.
              </T>
              <Button
                className="ms-auto"
                size="sm"
                variant="outline"
                onClick={() => create("dream")}
              >
                <Moon />
                <T>Review now</T>
              </Button>
            </div>
          )}
          {pending.map((d) => (
            <section key={d.id} className="space-y-3 py-4 text-sm">
              <button
                className="flex items-center gap-2 text-xs text-muted-foreground"
                onClick={() => home(d.root)}
              >
                {d.actor} · {d.kind === "issue" ? gt`Issue` : gt`Skill`}
                <ArrowUpRight size={13} />
              </button>
              <h3 className="font-medium">{d.title}</h3>
              <p className="whitespace-pre-wrap break-words">{d.body}</p>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() => (d.kind === "issue" ? create("work", d) : decide(d, true))}
                >
                  {d.kind === "issue" ? gt`Create issue` : gt`Approve project skill`}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => decide(d, false)}>
                  <T>Dismiss</T>
                </Button>
              </div>
            </section>
          ))}
          <h2 className="py-3 font-medium">
            <T>Project skills</T>
          </h2>
          <p className="py-3 text-xs text-muted-foreground">
            <T>Enabled skills supply instructions to new tasks in this repository.</T>
          </p>
          {ops.skills.map((s) => (
            <div key={s.id} className="py-3">
              <label className="flex items-center gap-2 font-medium">
                <Checkbox
                  checked={s.active}
                  onCheckedChange={(v) => {
                    save({
                      ...ops,
                      skills: ops.skills.map((skill) =>
                        skill === s ? { ...s, active: v === true } : skill,
                      ),
                    });
                    log(v ? "enabled" : "disabled", s.title, "", s.source);
                  }}
                />
                {s.title}
              </label>
              <p className="my-2 whitespace-pre-wrap break-words text-xs">{s.body}</p>
              <Button variant="ghost" size="xs" onClick={() => home(s.source)}>
                <T>Open in Home</T>
                <ArrowUpRight />
              </Button>
            </div>
          ))}
        </div>
      )}
      {tab === 2 && (
        <Activity repo={repo} revision={board.revision} space={ops.space} home={home} open={open} />
      )}
      {tab === 3 && <Compute repo={repo} />}
      {summary && (
        <Dialog open onOpenChange={summarize}>
          <DialogPopup className="sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>{ops.goal}</DialogTitle>
              <div className="flex gap-3 text-xs text-muted-foreground">
                <span>{gt`${{ count }} of ${{ total }} issues done`}</span>
                <span>{gt`${{ count: running.length }} running`}</span>
                <span>{gt`${{ count: queued.length }} queued`}</span>
              </div>
            </DialogHeader>
            <DialogPanel>
              <div
                className="mb-4 flex h-1 gap-px overflow-hidden rounded-full bg-muted"
                aria-hidden
              >
                {linked.map((c) => (
                  <span
                    key={c.id}
                    className={
                      "flex-1 " +
                      (c.lane === 3
                        ? "bg-success"
                        : c.task && needsRepair(c.task)
                          ? "bg-warning"
                          : c.lane === 1
                            ? "bg-primary"
                            : "bg-muted-foreground/40")
                    }
                  />
                ))}
              </div>
              {linked.map((c) => (
                <button
                  key={c.id}
                  className="flex w-full items-center gap-3 border-b py-3 text-start text-sm hover:bg-muted/40"
                  onClick={() => {
                    summarize(false);
                    pickWorker("");
                    see(c.id);
                  }}
                >
                  <span className="flex-1 truncate">{c.title}</span>
                  <span className="flex -space-x-1">
                    {c.task?.workers.slice(0, 4).map((w) => {
                      const a = team.history.find((p) => p.name === w.name);
                      return a ? <Avatar key={w.messageId} agent={a} size={20} /> : null;
                    })}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {c.lane === 2 &&
                    ((c.task && needsRepair(c.task)) || c.ticket?.status === "blocked")
                      ? gt`Blocked`
                      : lanes[c.lane]?.name}
                  </span>
                </button>
              ))}
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => summarize(false)}>
                <T>Close</T>
              </Button>
              <Button
                onClick={() => {
                  summarize(false);
                  create("work");
                }}
              >
                <Plus />
                <T>New issue</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
      {selected && (
        <GoalDetail
          initialWorker={workerId}
          key={selected.id}
          project={project}
          card={selected}
          all={board}
          close={() => see(undefined)}
          open={(id) => {
            see(undefined);
            open(id);
          }}
          home={home}
          inspect={inspect}
          changes={(id) => {
            see(undefined);
            changes(id);
          }}
          edit={() => {
            see(undefined);
            edit(selected.ticket);
          }}
          repair={(original) => repair(selected, original)}
          review={() => {
            record("");
            ask(selected);
          }}
        />
      )}
      <Dialog
        open={!!confirm}
        onOpenChange={(v) => {
          if (!v) ask(undefined);
        }}
      >
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {confirm?.task && needsRepair(confirm.task)
                ? gt`Override blocked work`
                : gt`Verify result`}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3 text-sm">
              <strong>{confirm?.title}</strong>
              <p className="text-muted-foreground">
                <T>
                  This decision unlocks dependent issues. Record checks or explain the exception in
                  Activity.
                </T>
              </p>
              <Textarea
                aria-label={gt`Evidence`}
                value={evidence}
                maxLength={1000}
                onChange={(e) => record(e.target.value)}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" onClick={() => ask(undefined)}>
              <T>Cancel</T>
            </Button>
            <Button
              disabled={
                !evidence.trim() ||
                !!board.tasks.find(
                  (t) => t.root === confirm?.task?.root && t.workers.some(assignmentLive),
                )
              }
              onClick={() => {
                if (confirm) void review(confirm, true);
              }}
            >
              {confirm?.task && needsRepair(confirm.task) ? gt`Record override` : gt`Mark done`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={!!draft}
        onOpenChange={(v) => {
          if (!v) edit(undefined);
        }}
      >
        {draft && (
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {draft.kind === "setup"
                  ? gt`Set up repo`
                  : draft.kind === "dream"
                    ? gt`Review recent work`
                    : gt`Issue`}
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                <Input
                  autoFocus
                  aria-label={gt`Title`}
                  placeholder={gt`Title`}
                  value={draft.title}
                  maxLength={200}
                  onChange={(e) => edit({ ...draft, title: e.target.value })}
                />
                <Textarea
                  className="max-h-64 min-h-28"
                  placeholder={gt`Scope, evidence and acceptance checks`}
                  value={draft.body}
                  onChange={(e) => edit({ ...draft, body: e.target.value })}
                />
                <div className="flex flex-wrap gap-3 text-xs">
                  <select
                    className="max-w-48 rounded-md border bg-background p-2"
                    value={draft.space}
                    disabled={!!draft.repairRoot}
                    aria-label={gt`Swarm`}
                    onChange={(e) => edit({ ...draft, space: e.target.value, mode: undefined })}
                  >
                    {options}
                    {!stewards && (
                      <option value="new">
                        <T>New Stewards swarm · 4 agents</T>
                      </option>
                    )}
                  </select>
                  <select
                    className="max-w-40 rounded-md border bg-background p-2"
                    value={draft.after ?? ""}
                    aria-label={gt`Depends on`}
                    onChange={(e) => edit({ ...draft, after: e.target.value })}
                  >
                    <option value="">
                      <T>No dependency</T>
                    </option>
                    {ops.tickets
                      .filter((t) => t.id !== draft.id && !t.after)
                      .map((t) => (
                        <option value={t.id} key={t.id}>
                          {t.title}
                        </option>
                      ))}
                  </select>
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={draft.priority}
                      onCheckedChange={(v) => edit({ ...draft, priority: v === true })}
                    />
                    <T>Priority</T>
                  </label>
                </div>
                <div className="space-y-2 border-t pt-3 text-xs text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-2">
                    {draft.kind === "dream" ? gt`Plan mode · Local review only` : tools.permissions}
                    <span>
                      {draft.mode ? gt`Issue override` : gt`Swarm default`} · {labels.mode(mode)}
                    </span>
                    {draft.mode && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => edit({ ...draft, mode: undefined })}
                      >
                        <T>Reset</T>
                      </Button>
                    )}
                  </div>
                  {draft.kind !== "dream" && (
                    <p>
                      {draft.space === "new"
                        ? gt`New Stewards swarm · 4 agents`
                        : invite.join(", ")}{" "}
                      · {draft.planOnly ? gt`Plan only` : gt`New worktree for edits`}
                    </p>
                  )}
                  {invite.map((name) => {
                    const profile = inviteTeam.agents.find((a) => a.name === name);
                    if (!profile?.mode && !profile?.model) return null;
                    return (
                      <p key={name}>
                        {name} ·{" "}
                        {profile.model?.model ?? (auto ? gt`Auto mix` : tools.selection?.model)} ·{" "}
                        {labels.mode(
                          profile.mode && isRuntimeModeAbove(mode, profile.mode)
                            ? profile.mode
                            : mode,
                        )}
                      </p>
                    );
                  })}
                  {draft.repairRoot && (
                    <p>
                      <T>
                        Retry in this conversation. Previous attempts stay in history. Attachments
                        are not copied.
                      </T>
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    {tools.picker}
                    {ops.auto &&
                      (draft.model ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => edit({ ...draft, model: undefined })}
                        >
                          <T>Use auto mix</T>
                        </Button>
                      ) : (
                        <span>
                          {gt`Auto mix`} · {tools.available.map((m) => m.model).join(" + ")}
                        </span>
                      ))}
                    {draft.kind !== "dream" && (
                      <label className="flex items-center gap-2">
                        <Checkbox
                          checked={!!draft.planOnly}
                          onCheckedChange={(value) => edit({ ...draft, planOnly: value === true })}
                        />
                        <T>Plan only · No file edits</T>
                      </label>
                    )}
                  </div>
                  {!tools.modeAllowed && (
                    <p className="text-warning">
                      <T>Choose an available permission mode.</T>
                    </p>
                  )}
                  {draft.kind === "setup" && (
                    <p>
                      <T>For a new repository without a commit, choose Plan only.</T>
                    </p>
                  )}
                  <T>The lead posts a plan on Home before teammates start.</T>
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={!draft.title.trim()}
                onClick={() => commit({ ...draft, note: undefined, status: "backlog" })}
              >
                {ops.continuous ? gt`Add to running backlog` : gt`Backlog`}
              </Button>
              <Button
                disabled={!draft.title.trim() || !tools.modeAllowed || !tools.selection}
                onClick={() => commit({ ...draft, note: undefined, status: "ready" })}
              >
                <Play />
                {draft.retry ? gt`Retry task` : draft.after ? gt`Queue issue` : gt`Start task`}
              </Button>
            </DialogFooter>
          </DialogPopup>
        )}
      </Dialog>
    </div>
  );
}
