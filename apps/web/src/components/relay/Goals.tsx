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
  open: (id: ThreadId) => void;
};
export function Goals({ project, board, error, home, open }: Props) {
  const gt = useGT();
  const repo = projectKey(project);
  const [ops, save] = useOperations(repo);
  const team = useTeam(repo, ops.space);
  const [visible, expand] = useState(30);
  const [tab, show] = useState(0);
  const [draft, edit] = useState<Ticket>();
  const [target, changeTarget] = useState<string>();
  const tools = useComposerTools({
    project,
    choices: {
      mode: "approval-required",
      ...(!ops.auto && ops.selected ? { model: ops.selected } : {}),
    },
    change: (c) => save((old) => ({ ...old, auto: false, selected: c.model })),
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
    tasks.set(t.root, t);
    byKey.set(t.key, t);
  }
  const active = new Set(board.tasks.filter(activeTask).map((t) => t.root));
  const issued = new Set(ops.tickets.map((t) => "issue-" + t.id));
  for (const [root, t] of tasks) if (issued.has(t.key.replace(/-\d+$/, ""))) tasks.delete(root);
  const cards: Card[] = ops.tickets.map((ticket) => {
    const first = byKey.get(ticketKey(ticket));
    const task = first ? (tasks.get(first.root) ?? first) : undefined;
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
  const count = lanes[3]!.items.length;
  const percent = cards.length ? Math.round((count * 100) / cards.length) : 0;
  const auto = ops.auto && tools.available.length > 0;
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
      space: proposal?.space ?? (kind === "work" ? ops.space : (stewards?.id ?? "new")),
      source: proposal?.id,
    });
  }
  function commit(ticket: Ticket) {
    let next = ticket;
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
          mode: "approval-required",
          parallel: 4,
          taskSize: 4,
        },
        4,
      );
      next = { ...ticket, space: id };
    }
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
    show(0);
  }
  function review(c: Card, done: boolean) {
    save((old) => ({
      ...old,
      tickets: old.tickets.map((t) =>
        t.id === c.ticket?.id ? { ...t, status: done ? "done" : "sent" } : t,
      ),
      accepted: !c.task
        ? old.accepted
        : done
          ? [...old.accepted, c.task.key]
          : old.accepted.filter((k) => k !== c.task?.key),
    }));
    log(done ? "accepted" : "reopened", c.title, c.space, c.task?.root, { id: c.id });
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
                    save({ ...ops, goal: target.trim() });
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
                <button
                  className="flex max-w-full items-center gap-2 text-start font-medium"
                  onClick={() => changeTarget(ops.goal)}
                >
                  <span className="line-clamp-2 break-words">
                    {ops.goal || gt`Set a project goal`}
                  </span>
                  <Pencil className="shrink-0 text-muted-foreground" size={13} />
                </button>
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                {gt`${{ count }} of ${{ total: cards.length }} issues done`} ·{" "}
                {gt`${{ count: active.size }} running`}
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
              value={ops.space}
              className="max-w-36 bg-background"
              aria-label={gt`Default swarm`}
              onChange={(e) => save({ ...ops, space: e.target.value })}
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
                Running one issue at a time while Relay is open. Dependencies wait for your review.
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
                    const failed =
                      workers.some((w) => w.state === "failed" || w.state === "stopped") ||
                      ticket?.status === "blocked";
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
                          onClick={() => (task ? home(task.root) : edit(ticket))}
                        >
                          {c.title}
                        </button>
                        {dep && (
                          <p className="truncate text-warning">{gt`Waiting for ${{ title: dep.title }}`}</p>
                        )}
                        {task?.missingPlan && (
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
                                    onClick={() => open(w.threadId)}
                                  >
                                    <Avatar agent={agent} size={21} />
                                  </button>
                                ) : null;
                              })}
                            </div>
                            <span className="ms-auto truncate text-muted-foreground">
                              {index === 1
                                ? gt`${{ working }} / ${{ total: workers.length }} working`
                                : failed
                                  ? gt`Interrupted`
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
                                  (w.state === "completed"
                                    ? "bg-success"
                                    : w.state === "running" || w.state === "starting"
                                      ? "bg-primary"
                                      : w.state === "failed" || w.state === "stopped"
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
                                commit({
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
                            <Button variant="outline" size="xs" onClick={() => review(c, true)}>
                              <Check />
                              <T>Mark done</T>
                            </Button>
                          )}
                          {index === 3 && (
                            <Button size="xs" variant="ghost" onClick={() => review(c, false)}>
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
                    aria-label={gt`Swarm`}
                    onChange={(e) => edit({ ...draft, space: e.target.value })}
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
                <p className="text-xs text-muted-foreground">
                  {draft.kind === "dream"
                    ? gt`Plan mode · Local review only`
                    : gt`Supervised · New worktree for edits`}
                </p>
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
                disabled={!draft.title.trim()}
                onClick={() => commit({ ...draft, note: undefined, status: "ready" })}
              >
                <Play />
                <T>Queue issue</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        )}
      </Dialog>
    </div>
  );
}
