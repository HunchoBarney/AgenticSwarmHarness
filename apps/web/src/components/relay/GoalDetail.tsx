import { useState } from "react";
import { T, useGT } from "gt-react";
import { ArrowUpRight, FileDiff, Square } from "lucide-react";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  assignmentLive,
  assignmentState,
  needsRepair,
  stoppedTask,
} from "@t3tools/client-runtime/relay-feed";
import { useQuietThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { NewTask } from "./NewTask";
import { type Snapshot, useBoard, useInterrupt } from "./Swarm";
import { type Ticket } from "./operations";
import { PostTime, ExpandableText } from "./PostText";
import { Avatar } from "./Identity";
import { projectKey } from "./project";
import { useTeam } from "./roster";
import { useRunLabels } from "./RunLabels";

type Task = Snapshot["tasks"][number];
export function GoalDetail({
  initialWorker,
  project,
  card,
  all,
  close,
  home,
  open,
  inspect,
  changes,
  repair,
  edit,
  review,
}: {
  project: EnvironmentProject;
  initialWorker: string;
  card: { task?: Task | undefined; ticket?: Ticket; lane: number; title: string; space: string };
  all: Snapshot;
  close: () => void;
  home: (root: string) => void;
  open: (id: ThreadId) => void;
  inspect: (name: string) => void;
  changes: (id: ThreadId) => void;
  repair: (original?: string) => void;
  edit: () => void;
  review: () => void;
}) {
  const { task, ticket } = card;
  const gt = useGT();
  const labels = useRunLabels();
  const root = task?.root ?? ticket?.repairRoot ?? "";
  const repo = projectKey(project);
  const team = useTeam(repo, card.space);
  const snapshot = useBoard(root ? repo : "", "", 1, root, false);
  const history = all.tasks.filter(
    (t) =>
      !t.key.startsWith("peer-") &&
      t.workers.length &&
      ((!!root && t.root === root) || (ticket && t.key.startsWith("issue-" + ticket.id + "-"))),
  );
  const [chosen, choose] = useState("");
  const selected = history.find((t) => t.key === chosen) ?? task;
  const updates = snapshot.data.messages.filter((m) => m.root === (selected?.root ?? root));
  const threads = useQuietThreadShells().filter(
    (t) =>
      t.environmentId === project.environmentId &&
      t.projectId === project.id &&
      !t.archivedAt &&
      !t.deletedAt,
  );
  const interrupt = useInterrupt();
  const live = all.tasks.some((t) => t.root === root && t.workers.some(assignmentLive));
  const blocked = ticket?.status === "blocked" || (task && needsRepair(task));
  const workers = selected?.workers ?? [];
  const [selectedWorker, selectWorker] = useState(
    initialWorker ||
      workers.find((w) => w.state === "blocked" || w.state === "failed")?.messageId ||
      "",
  );
  const [count, limit] = useState(4);
  const peers = task?.workers ?? [];
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogPopup className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <span className="line-clamp-2">{card.title}</span>
          </DialogTitle>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {team.room.id ? team.room.name : gt`General`} ·{" "}
            <strong className={blocked ? "text-warning" : "text-foreground"}>
              {card.lane === 3
                ? gt`Done`
                : task && stoppedTask(task)
                  ? labels.state("stopped")
                  : blocked
                    ? gt`Blocked`
                    : card.lane === 1
                      ? live
                        ? gt`In progress`
                        : gt`Queued`
                      : card.lane === 2
                        ? gt`Review`
                        : gt`Backlog`}
            </strong>
            {ticket?.goal && <span className="truncate">{ticket.goal}</span>}
            {root && (
              <Button className="ms-auto" variant="ghost" size="xs" onClick={() => home(root)}>
                <T>Open in Home</T>
                <ArrowUpRight />
              </Button>
            )}
          </div>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4 text-sm">
            {ticket?.body && (
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  <T>Instructions</T>
                </summary>
                <p className="mt-2 whitespace-pre-wrap break-words">{ticket.body}</p>
              </details>
            )}
            {ticket?.note && <p className="text-warning">{ticket.note}</p>}
            {ticket?.evidence && <p className="break-words text-success">{ticket.evidence}</p>}
            {team.frozen && (
              <Button
                size="sm"
                variant="outline"
                disabled={!!team.room.archived}
                onClick={() => team.freeze(false)}
              >
                <T>Resume assignments</T>
              </Button>
            )}
            {history.length > 1 && (
              <label className="flex gap-3 text-xs">
                <T>History</T>
                <select
                  className="min-w-0 bg-background"
                  value={selected?.key ?? ""}
                  onChange={(e) => choose(e.target.value)}
                >
                  {history.map((t, i) => (
                    <option key={t.key} value={t.key}>
                      {i + 1} · {new Date(t.at).toLocaleString()} · {t.workers.length} ·{" "}
                      {stoppedTask(t)
                        ? labels.state("stopped")
                        : needsRepair(t)
                          ? gt`Blocked`
                          : t.workers.some(assignmentLive)
                            ? gt`In progress`
                            : gt`Review`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {selected && (
              <>
                <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted/40 px-3 py-2 text-xs">
                  <span>
                    <T>Home</T> · {workers.filter((w) => w.readAt).length}/{workers.length}
                  </span>
                  {selected.lead && (
                    <span className={selected.planId ? "text-success" : "text-warning"}>
                      {selected.planId
                        ? gt`Plan published`
                        : stoppedTask(selected)
                          ? gt`Stopped`
                          : selected.missingPlan
                            ? gt`Missing plan`
                            : gt`Waiting for the lead’s plan.`}
                    </span>
                  )}
                  <span className="ms-auto">
                    <PostTime timestamp={selected.at} />
                  </span>
                </div>
                <div className="relative max-h-96 divide-y overflow-auto">
                  {workers.map((w) => {
                    const profile = team.history.find((a) => a.name === w.name);
                    const thread = threads.find((t) => t.id === w.threadId);
                    const state = assignmentState(selected, w);
                    const expanded = selectedWorker === w.messageId;
                    return (
                      <div
                        key={w.messageId}
                        ref={
                          w.messageId === initialWorker
                            ? (node) => {
                                if (node && node.parentElement)
                                  node.parentElement.scrollTop =
                                    node.offsetTop - node.parentElement.offsetTop;
                              }
                            : undefined
                        }
                        className="py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() => selectWorker(expanded ? "" : w.messageId)}
                            className="flex min-w-28 items-center gap-2 font-medium hover:underline"
                          >
                            {profile && <Avatar agent={profile} size={22} />}
                            {w.name}
                          </button>
                          <span
                            className={
                              state === "blocked" || state === "failed"
                                ? "text-warning"
                                : state === "running"
                                  ? "text-success"
                                  : "text-muted-foreground"
                            }
                          >
                            {labels.state(state)}
                          </span>
                          <span className="truncate text-muted-foreground">{w.model}</span>
                          <div className="ms-auto flex items-center gap-1">
                            {thread && state !== "never_started" && (
                              <>
                                <Button variant="ghost" size="xs" onClick={() => open(w.threadId)}>
                                  <T>Open thread</T>
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={gt`Changes by ${{ name: w.name }}`}
                                  onClick={() => changes(w.threadId)}
                                >
                                  <FileDiff />
                                </Button>
                              </>
                            )}
                            {assignmentLive(w) && (
                              <Button
                                variant="ghost-destructive"
                                size="icon-xs"
                                aria-label={gt`Stop ${{ name: w.name }}`}
                                onClick={() => void interrupt(project.environmentId, w.threadId, w)}
                              >
                                <Square />
                              </Button>
                            )}
                            <Button size="xs" variant="ghost" onClick={() => inspect(w.name)}>
                              <T>Profile</T>
                            </Button>
                          </div>
                        </div>
                        {!stoppedTask(selected) && (w.reason || w.error) && (
                          <p className="mt-1 break-words text-muted-foreground">
                            {labels.reason(w.reason)} {w.error}
                          </p>
                        )}
                        {expanded && (
                          <div className="mt-2 grid gap-1 break-all rounded bg-muted/35 p-2">
                            <span>
                              <T>Requested</T> · {labels.mode(w.requestedMode)} / T3 ·{" "}
                              {labels.mode(w.resolvedMode)}
                            </span>
                            <span>
                              <T>Home</T> ·{" "}
                              {w.readAt ? new Date(w.readAt).toLocaleString() : gt`Unconfirmed`}
                            </span>
                            <span>
                              {w.provider} · {w.run ?? w.messageId}
                            </span>
                            <span>{thread?.worktreePath ?? thread?.branch}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            {snapshot.error && (
              <p role="alert">
                <T>SwarmChat unavailable</T>
              </p>
            )}
            {updates.length > count && (
              <Button variant="ghost" size="xs" onClick={() => limit(count + 15)}>
                <T>Earlier posts</T>
              </Button>
            )}
            {updates.slice(-count).map((m) => (
              <div key={m.id} className="space-y-1 break-words">
                <p className="text-xs text-muted-foreground">
                  <strong className="text-foreground">{m.author}</strong> ·{" "}
                  <PostTime timestamp={m.at} />
                </p>
                <ExpandableText text={m.text} />
              </div>
            ))}
            {root && (
              <NewTask
                inline
                projects={[project]}
                initialProject={repo}
                reply={{
                  root,
                  space: card.space,
                  peers,
                  ...(task?.repositories ? { repositories: task.repositories } : {}),
                  commentOnly: !!task?.missingPlan,
                }}
                assigned={() => {}}
              />
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {ticket && !task && (
            <Button variant="outline" onClick={edit}>
              {ticket.status === "backlog" ? gt`Review and start` : gt`Edit`}
            </Button>
          )}
          {blocked && !live && card.lane === 2 && (
            <Button onClick={() => repair(updates.find((m) => m.id === (task?.id ?? root))?.text)}>
              <T>Retry</T>
            </Button>
          )}
          {task && card.lane === 2 && !live && (
            <Button variant="outline" onClick={review}>
              {blocked ? gt`Override…` : gt`Mark done`}
            </Button>
          )}
          <Button variant="ghost" onClick={close}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
