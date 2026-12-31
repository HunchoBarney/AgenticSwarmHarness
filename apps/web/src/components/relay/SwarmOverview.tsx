import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  assignmentLive,
  stoppedTask,
  activityTime,
  feedStatus,
  type RelayAgent,
  type SwarmJob,
  type SwarmStatus,
  type swarmOverview,
} from "@t3tools/client-runtime/relay-feed";
import { T, useGT } from "gt-react";
import { Bell, ChevronRight, FileDiff, GitFork, Square } from "lucide-react";
import { use, useState } from "react";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { Panel } from "./Dashboard";
import { Avatar, useRelayLabels } from "./Identity";
import { SubscriptionUsage, ThreadTokens } from "./RepoInsights";
import { type Snapshot, isActive, useInterrupt } from "./Swarm";
import { useRunLabels } from "./RunLabels";
import { PostTime } from "./PostText";
import { useOperations, ticketKey } from "./operations";
import { projectKey } from "./project";
import { TeamContext, type Profile } from "./roster";
import styles from "./home.module.css";

export type Swarm = ReturnType<typeof swarmOverview<RelayAgent & Profile>>;
export type SwarmProps = {
  swarm: Swarm;
  board: Snapshot;
  mentions: number;
  notifications: () => void;
  filtered: SwarmStatus | undefined;
  focus: (title: string, roots: string, status?: SwarmStatus) => void;
  profile: (name: string) => void;
  mention: (agent: RelayAgent) => void;
  update: (agent: Profile, lead: boolean) => void;
  goal: (root: string) => void;
  allAgents: () => void;
};
type Props = SwarmProps & {
  project: EnvironmentProject;
  threads: readonly EnvironmentThreadShell[];
  show: (next: Panel) => void;
};
const statuses: SwarmStatus[] = [
  "needs-you",
  "working",
  "waiting",
  "limited",
  "blocked",
  "never_started",
  "failed",
  "offline",
  "idle",
  "paused",
];

function titleOf(job: SwarmJob) {
  const title = job.thread?.title ?? "";
  return title.startsWith(job.name + " · ") ? title.slice(job.name.length + 3) : title;
}
function stoppable(job: SwarmJob) {
  return job.worker ? assignmentLive(job.worker) : !!job.thread && isActive(job.thread);
}

function AgentCell({
  member,
  actions,
  stop,
}: {
  member: Swarm["members"][number];
  actions: Props;
  stop: (job: SwarmJob) => void;
}) {
  const gt = useGT();
  const team = use(TeamContext);
  const labels = useRelayLabels();
  const { agent, primary, status, jobs } = member;
  const { name, paused } = agent;
  const thread = primary?.thread;
  function open() {
    if (thread) actions.show({ tab: "thread", thread: thread.id });
    else if (primary?.root) actions.focus(name, primary.root);
    else if (paused) actions.profile(name);
    else actions.mention(agent);
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" className={styles["agent-cell"]} />}
        aria-label={name + " · " + labels[status]}
        data-status={status}
        data-muted={Boolean(actions.filtered && actions.filtered !== status)}
        onClick={() => actions.profile(name)}
        onKeyDown={openContextMenuFromKeyboard}
        onContextMenu={async (event) => {
          event.preventDefault();
          event.stopPropagation();
          const running = jobs.filter(stoppable);
          const action = await readLocalApi()?.contextMenu.show(
            [
              ...(thread
                ? [
                    { id: "open", label: gt`Open side thread for ${{ name }}` },
                    { id: "changes", label: gt`Changes by ${{ name }}` },
                  ]
                : []),
              ...(!paused ? [{ id: "mention", label: gt`Mention ${{ name }}` }] : []),
              { id: "profile", label: gt`Agent profile` },
              { id: "toggle", label: paused ? gt`Resume` : gt`Pause new tasks` },
              ...(running.length === 1
                ? [{ id: "stop", label: gt`Stop ${{ name }}`, destructive: true }]
                : []),
            ],
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
          if (action === "open") open();
          if (action === "profile") actions.profile(name);
          if (action === "changes" && thread) actions.show({ tab: "changes", thread: thread.id });
          if (action === "mention") actions.mention(agent);
          if (action === "toggle")
            actions.update(
              { ...agent, paused: !paused },
              team.rooms.some((r) => r.lead === name),
            );
          if (action === "stop") {
            if (running.length === 1) stop(running[0]!);
            else actions.profile(name);
          }
        }}
      >
        <Avatar agent={agent} size={25} />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <div className="flex max-w-60 flex-col gap-1 text-xs">
          <strong>
            {name} · {labels[status]}
          </strong>
          {primary && <span className="line-clamp-2 wrap-anywhere">{titleOf(primary)}</span>}
          {thread && (
            <>
              <span className="truncate text-muted-foreground">
                {thread.modelSelection.model} · <RelativeTime timestamp={activityTime(thread)} />
              </span>
              <ThreadTokens project={actions.project} thread={thread} />
            </>
          )}
          {!primary && !paused && <span>{gt`Mention ${{ name }}`}</span>}
          {paused && status !== "paused" && (
            <span>
              <T>Pause new tasks</T> ✓
            </span>
          )}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

export function SwarmOverview(props: Props) {
  const {
    project,
    threads,
    swarm,
    allAgents,
    board,
    show,
    filtered,
    focus,
    mentions,
    notifications,
  } = props;
  const [ops] = useOperations(projectKey(project));
  const labelsForRun = useRunLabels();
  const byRoot = new Map<string, Snapshot["tasks"][number]>();
  for (const task of board.tasks)
    if (!task.key.startsWith("peer-") && task.workers.length) byRoot.set(task.root, task);
  const remaining = new Set(ops.tickets.filter((t) => t.status !== "done").map(ticketKey));
  const objectives = swarm.objectives
    .filter((o) => {
      const t = byRoot.get(o.root);
      return (
        t &&
        !stoppedTask(t) &&
        !ops.accepted.includes(t.key) &&
        (!t.key.startsWith("issue-") || remaining.has(t.key))
      );
    })
    .sort(
      (a, b) =>
        Number(b.jobs.some((j) => j.status === "failed" || j.status === "blocked")) -
        Number(a.jobs.some((j) => j.status === "failed" || j.status === "blocked")),
    );
  const members = swarm.members.filter((m) => !m.agent.retired || m.status !== "paused");
  const preview =
    members.length <= 64
      ? members
      : [...members]
          .sort((a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status))
          .slice(0, 64);
  const gt = useGT();
  const labels = useRelayLabels();
  const interrupt = useInterrupt();
  const [all, setAll] = useState(false);
  function stop(job: SwarmJob) {
    void interrupt(project.environmentId, job.id, job.worker);
  }
  function open(job: SwarmJob) {
    if (job.thread) show({ tab: "thread", thread: job.id });
    else if (job.root) props.goal(job.root);
  }
  const requests = members.flatMap((m) => m.jobs.filter((j) => j.status === "needs-you"));
  const activePaths = new Set(
    members.flatMap((m) =>
      m.jobs.flatMap((j) =>
        j.thread?.worktreePath &&
        (j.status === "working" || j.status === "waiting" || j.status === "needs-you")
          ? [j.thread.worktreePath]
          : [],
      ),
    ),
  );
  const titles = new Map(board.messages.map((m) => [m.id, m.text]));
  return (
    <>
      <section className="border-b border-border px-4 py-3">
        <div className="mb-2 flex items-center gap-1.5">
          <h2 className="text-sm font-semibold">
            <T>Agents</T>
          </h2>
          <span className="text-xs text-muted-foreground tabular-nums">{members.length}</span>
          <Button className="ms-auto -me-1.5" variant="ghost" size="xs" onClick={allAgents}>
            <T>Manage</T>
            <ChevronRight />
          </Button>
        </div>
        <div className="grid grid-cols-8 gap-y-1" role="group" aria-label={gt`Agent activity`}>
          {preview.map((member) => (
            <AgentCell key={member.agent.name} member={member} actions={props} stop={stop} />
          ))}
        </div>
        {members.length > preview.length && (
          <Button size="xs" variant="ghost" onClick={allAgents}>
            {gt`Show all`} · {members.length}
          </Button>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          {statuses.map((status) => {
            const rows = members.filter((m) => m.status === status);
            if (!rows.length && filtered !== status) return null;
            const text = (
              <>
                {rows.length} {labels[status]}
              </>
            );
            if (status === "paused" || status === "idle")
              return (
                <span key={status} className={styles["agent-status"]} data-status={status}>
                  {text}
                </span>
              );
            return (
              <button
                key={status}
                className={styles["agent-status"]}
                data-status={status}
                aria-pressed={filtered === status}
                onClick={() =>
                  focus(
                    labels[status],
                    Array.from(
                      new Set(
                        rows.flatMap((r) =>
                          r.jobs.flatMap((j) => (j.root && j.status === status ? [j.root] : [])),
                        ),
                      ),
                    ).join(","),
                    status,
                  )
                }
              >
                {text}
              </button>
            );
          })}
        </div>
        {(requests.length > 0 || mentions > 0) && (
          <div className="mt-2 max-h-32 overflow-y-auto">
            {mentions > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                onClick={notifications}
              >
                <Bell />
                <T>Mentions</T> · {mentions}
              </Button>
            )}
            {requests.map((job) => (
              <Button
                variant="ghost"
                size="sm"
                key={job.id}
                className="flex w-full justify-start"
                onClick={() => open(job)}
              >
                <strong className="shrink-0">{job.name}</strong>
                <span className="truncate text-muted-foreground">
                  {job.thread?.hasPendingApprovals
                    ? gt`Approval required`
                    : job.thread?.hasActionableProposedPlan
                      ? gt`Review plan`
                      : gt`Needs you`}{" "}
                  · {titleOf(job)}
                </span>
                <ChevronRight className="ms-auto shrink-0" />
              </Button>
            ))}
          </div>
        )}
      </section>

      {!!objectives.length && (
        <section className="border-b border-border px-4 py-3 text-xs">
          <div className="mb-2 flex items-center gap-1.5">
            <h2 className="text-sm font-semibold">
              <T>Work and blockers</T>
            </h2>
            <span className="text-muted-foreground">{objectives.length}</span>
            {!!activePaths.size && (
              <span className="ms-auto flex items-center gap-1 text-muted-foreground">
                <GitFork size={12} />
                <T>Worktrees</T> · {activePaths.size}
              </span>
            )}
          </div>
          {objectives.slice(0, all ? undefined : 3).map(({ root, lead, jobs }) => {
            const task = byRoot.get(root);
            const title = task?.title || titles.get(root) || titleOf(jobs[0]!) || gt`Home`;
            const stopped = task?.workers.filter((w) => w.state === "never_started").length ?? 0;
            const blocked = task?.workers.find(
              (w) =>
                ["blocked", "failed", "interrupted", "cancelled", "rolled_back"].includes(
                  w.state ?? "",
                ) ||
                (!!w.reason && w.reason !== "waiting_plan" && w.reason !== "capacity"),
            );
            const working = jobs.filter((j) => j.status === "working").length;
            const latest = board.messages.findLast((m) => m.root === root && !m.human);
            return (
              <Collapsible key={root} className="my-1">
                <div className="flex items-start gap-1">
                  <CollapsibleTrigger
                    aria-label={title}
                    className="group -ms-1 rounded p-1 hover:bg-accent"
                  >
                    <ChevronRight className="size-3.5 group-aria-expanded:rotate-90" />
                  </CollapsibleTrigger>
                  <button
                    onClick={() => props.goal(root)}
                    className="min-w-0 flex-1 text-start leading-5 hover:underline"
                  >
                    <span className="block truncate font-medium">{title}</span>
                    <span className="flex flex-wrap gap-x-2 text-muted-foreground">
                      {lead && <span>{gt`${{ name: lead }} leads`}</span>}
                      <span>{gt`${{ count: working }} running`}</span>
                      {!!stopped && (
                        <span>
                          {stopped} <T>Never started</T>
                        </span>
                      )}
                      {task && <PostTime timestamp={latest?.at ?? task.at} />}
                    </span>
                    {blocked && (
                      <span className="block break-words text-warning">
                        {blocked.name} · {blocked.provider ? blocked.provider + " · " : ""}
                        {labelsForRun.reason(blocked.reason) ||
                          labelsForRun.state(blocked.state)}{" "}
                        {blocked.error}
                      </span>
                    )}
                    {latest && (
                      <span className="line-clamp-2 text-muted-foreground">{latest.text}</span>
                    )}
                    <span className="text-primary">
                      {blocked ? gt`Inspect blocker` : gt`Open goal`}
                    </span>
                  </button>
                </div>
                <CollapsiblePanel className="max-h-52 overflow-y-auto">
                  {jobs.map((job) => (
                    <div key={job.id} className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="min-w-0 flex-1 justify-start"
                        onClick={() => open(job)}
                      >
                        <span className="truncate">{job.name}</span>
                        <span className={styles["agent-status"]} data-status={job.status}>
                          {job.status === "idle" && job.thread
                            ? labels[feedStatus(job.thread)]
                            : labels[job.status]}
                        </span>
                      </Button>
                      {job.thread && (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Changes by ${{ name: job.name }}`}
                          onClick={() => show({ tab: "changes", thread: job.id })}
                        >
                          <FileDiff />
                        </Button>
                      )}
                      {stoppable(job) && (
                        <Button
                          size="icon-xs"
                          variant="ghost-destructive"
                          aria-label={gt`Stop ${{ name: job.name }}`}
                          onClick={() => stop(job)}
                        >
                          <Square className="size-3" fill="currentColor" />
                        </Button>
                      )}
                    </div>
                  ))}
                </CollapsiblePanel>
              </Collapsible>
            );
          })}
          {objectives.length > 3 && (
            <Button variant="ghost" size="xs" onClick={() => setAll(!all)}>
              {all ? gt`Show less` : gt`Show all`}
            </Button>
          )}
        </section>
      )}
      <SubscriptionUsage project={project} threads={threads} />
    </>
  );
}
