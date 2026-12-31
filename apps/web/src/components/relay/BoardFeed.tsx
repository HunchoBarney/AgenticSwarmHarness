import { use, useRef, useState } from "react";
import { T, useGT } from "gt-react";
import {
  Bookmark,
  ArrowUpRight,
  MessageCircle,
  Play,
  PanelRightOpen,
  Square,
  UserRound,
  X,
} from "lucide-react";
import { useTeam } from "./roster";
import { projectKey } from "./project";
import { ReviewChanges } from "./ReviewChanges";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { NewTask } from "./NewTask";
import { TokenUsage } from "./RepoInsights";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { changeOperations } from "./operations";
import { useRunLabels } from "./RunLabels";
import {
  assignmentLive,
  stoppedTask,
  feedStatus,
  needsRepair,
  localScreenshot,
} from "@t3tools/client-runtime/relay-feed";
import { useAssetUrlState } from "../../assets/assetUrls";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Avatar } from "./Identity";
import { TeamContext } from "./roster";
import { ExpandableText, PostTime } from "./PostText";
import { useDiscussions, stopDiscussion } from "./DiscussionHost";
import { isActive, useInterrupt, stopBoard, type Snapshot, type Worker } from "./Swarm";
import styles from "./home.module.css";

type Base = {
  project: EnvironmentProject;
  threads: readonly EnvironmentThreadShell[];
  data: Snapshot;
};
type Actions = {
  open: (id: ThreadId) => void;
  goal: (root: string) => void;
  inspect: (name: string) => void;
  highlight?: string | undefined;
  saved: readonly string[];
  toggle: (key: string) => void;
};
type Message = Snapshot["messages"][number];

export function StopSwarm({
  project,
  data,
  threads,
  space,
  root,
}: Base & { space?: string; root?: string }) {
  const gt = useGT();
  const team = useTeam(projectKey(project), space);
  const discussions = useDiscussions().filter(
    (d) =>
      space === undefined &&
      !root &&
      d.environmentId === project.environmentId &&
      d.projectId === project.id,
  );
  const interrupt = useInterrupt();
  const running = new Map<ThreadId, Worker | undefined>();
  const owners = new Map(
    data.tasks
      .filter(
        (task) =>
          (!root || task.root === root) && (space === undefined || (task.space ?? "") === space),
      )
      .flatMap((task) => task.workers.map((w) => [w.threadId, w] as const)),
  );
  for (const w of owners.values()) {
    const t = threads.find((t) => t.id === w.threadId);
    if (assignmentLive(w) || (!w.state && t && isActive(t))) running.set(w.threadId, w);
  }
  if (!running.size && !discussions.length) return null;
  return (
    <Button
      size="sm"
      variant="destructive"
      onClick={() => {
        if (!root && space !== undefined) team.freeze(true);
        if (!root && space === undefined)
          changeOperations(projectKey(project), (old) => ({
            ...old,
            continuous: false,
            reflect: false,
            tickets: old.tickets.map((t) =>
              t.status === "ready" ? { ...t, status: "backlog", queuedAt: undefined } : t,
            ),
          }));
        void stopBoard(
          projectKey(project),
          root ? { root } : space === undefined ? {} : { space },
        ).catch(() => toastManager.add({ type: "error", title: gt`SwarmChat unavailable` }));
        for (const d of discussions) stopDiscussion(d.messageId);
        for (const [id, job] of running)
          void interrupt(project.environmentId, id, job, false, true);
      }}
    >
      <Square />
      {root
        ? gt`Stop task`
        : space === undefined && data.tasks.some((t) => !!t.space)
          ? gt`Stop all swarms`
          : gt`Stop swarm`}
      {!!running.size && <span>({running.size})</span>}
    </Button>
  );
}

function PublicMessage({
  message,
  inspect,
  thread,
  open,
}: {
  message: Message;
  inspect: Actions["inspect"];
  thread: EnvironmentThreadShell | undefined;
  open: Actions["open"];
}) {
  const gt = useGT();
  const team = use(TeamContext);
  const label = team.rooms.find((r) => r.id === message.space)?.name;
  const agent = team.history.find((a) => a.name === message.author);
  const screenshot = thread && !message.human ? localScreenshot(message.text, thread.id) : null;
  const image = useAssetUrlState(thread?.environmentId ?? null, screenshot?.image ?? null);
  const dialog = useRef<HTMLDialogElement>(null);
  const name = message.author;
  return (
    <div className={styles["post-history"]}>
      {agent ? (
        <Avatar agent={agent} size={30} />
      ) : (
        <span className={styles["post-you"]}>
          <UserRound size={16} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <header>
          {agent ? (
            <button onClick={() => inspect(name)} className="hover:underline">
              <strong>{name}</strong>
            </button>
          ) : (
            <strong>{name}</strong>
          )}
          {message.space && label && <span className="truncate">{label}</span>}
          {agent && <span>@{agent.handle}</span>}· <PostTime timestamp={message.at} />
          {message.seen.length > 0 && (
            <span className="min-w-0 truncate text-xs">{gt`Seen by ${{ names: message.seen.join(", ") }}`}</span>
          )}
          {thread && (
            <Button
              className="ms-auto size-6"
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Open side thread for ${{ name }}`}
              onClick={() => open(thread.id)}
            >
              <PanelRightOpen />
            </Button>
          )}
        </header>
        <ExpandableText
          text={screenshot && image._tag === "Success" ? screenshot.text : message.text}
        />
        {image._tag === "Success" && (
          <>
            <button
              className={styles["post-media"]}
              aria-label={gt`Enlarge screenshot`}
              onClick={() => dialog.current?.showModal()}
            >
              <img alt={name} src={image.url} />
            </button>
            <dialog
              className={styles["relay-preview"]}
              ref={dialog}
              onClick={() => dialog.current?.close()}
            >
              <button aria-label={gt`Close preview`}>
                <X />
              </button>
              <img alt={name} src={image.url} />
            </dialog>
          </>
        )}
      </div>
    </div>
  );
}

function Topic({
  repositories,
  project,
  threads,
  workers,
  task,
  directCount,
  messages,
  open,
  inspect,
  goal,
  highlight,
  saved,
  toggle,
}: Omit<Base, "data"> &
  Actions & {
    workers: readonly Worker[];
    task: Snapshot["tasks"][number] | undefined;
    directCount: number;
    repositories: readonly string[] | undefined;
    messages: Message[];
  }) {
  const gt = useGT();

  const interrupt = useInterrupt();
  const local = usePrimaryEnvironmentId() === project.environmentId;

  const [hidden, hide] = useState(() =>
    messages.length > 30 && !highlight ? messages.length - 21 : 0,
  );
  const [writing, write] = useState<string | null>(null);
  const [continuing, setContinuing] = useState(false);
  const [usage, showUsage] = useState(false);

  const byId = new Map(threads.map((t) => [t.id, t]));
  const peers = workers.map((worker) => ({
    worker,
    thread: byId.get(worker.threadId),
  }));
  const active = peers.filter(({ worker }) => assignmentLive(worker));
  const labels = useRunLabels();
  const blocked = !!task && !!needsRepair(task) && !active.length;
  const stuck =
    task?.workers.find((w) => w.reason && !assignmentLive(w) && w.state !== "completed") ??
    task?.workers.find((w) => needsRepair({ workers: [w] }));
  const approval = active.find(({ thread }) => thread && feedStatus(thread) === "needs-you");
  const busy = active.filter(({ worker }) => worker.state !== "queued");
  const deferred = active.find(
    ({ worker }) =>
      worker.state === "queued" &&
      worker.reason &&
      worker.reason !== "capacity" &&
      worker.reason !== "waiting_plan",
  )?.worker;
  const mismatch = task?.workers.find(
    (w) => w.resolvedMode && w.requestedMode && w.resolvedMode !== w.requestedMode,
  );
  const stopped = task && stoppedTask(task);
  const root = messages[0]!.root;
  const rows = hidden ? [messages[0]!, ...messages.slice(1 + hidden)] : messages;
  const bookmarkKey = "board:" + projectKey(project) + "#" + root;
  const bookmarked = saved.includes(bookmarkKey);
  const linked = peers.flatMap((p) => (p.thread ? [p.thread] : []));
  return (
    <article className={styles["relay-post"]}>
      {rows.map((m, i) => (
        <div
          key={m.id}
          className={highlight === m.id ? "bg-accent/60 rounded-md" : undefined}
          ref={(node) => {
            if (node && highlight === m.id && !node.dataset.focused) {
              node.dataset.focused = "true";
              node.scrollIntoView({ block: "center" });
            }
          }}
        >
          {hidden > 0 && i === 1 && (
            <button
              type="button"
              className={styles["relay-text-button"] + " mb-3 ms-10 text-sm"}
              onClick={() => hide(0)}
            >
              <T>Earlier posts</T> ({messages.length - rows.length})
            </button>
          )}
          {m.parent && m.parent !== root && (
            <span className="ms-10 text-xs text-muted-foreground">{gt`Replying to ${{ name: messages.find((row) => row.id === m.parent)?.author ?? "Home" }}`}</span>
          )}
          <PublicMessage
            message={m}
            inspect={inspect}
            thread={peers.find((p) => p.worker.name === m.author)?.thread}
            open={open}
          />
        </div>
      ))}
      <div className={styles["post-body"] + " ms-10"}>
        {task && (
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {approval ? (
              <button
                className="text-warning hover:underline"
                onClick={() => open(approval.worker.threadId)}
              >
                {gt`${{ name: approval.worker.name }} needs you · Open thread`}
              </button>
            ) : active.length ? (
              <>
                {!!busy.length && (
                  <span className="text-primary">{gt`${{ count: busy.length }} active`}</span>
                )}
                {active.length > busy.length && (
                  <span>{gt`${{ count: active.length - busy.length }} queued`}</span>
                )}
                {deferred ? (
                  <span className="text-warning">
                    {deferred.name} · {labels.reason(deferred.reason)}
                  </span>
                ) : (
                  task.lead &&
                  !task.planId && (
                    <span>{gt`Waiting for ${{ name: task.lead }} to post a plan`}</span>
                  )
                )}
              </>
            ) : stopped ? (
              gt`Stopped`
            ) : blocked ? (
              <span className="line-clamp-2 break-words text-warning">
                {stuck?.name ?? task.lead} ·{" "}
                {stuck?.error ||
                  labels.reason(stuck?.reason) ||
                  (task.missingPlan ? labels.reason("missing_plan") : labels.state(stuck?.state))}
              </span>
            ) : (
              gt`Turn ended`
            )}
            {mismatch && (
              <span className="text-warning">
                {mismatch.name} · {labels.mode(mismatch.requestedMode)} →{" "}
                {labels.mode(mismatch.resolvedMode)}
              </span>
            )}
          </div>
        )}
        <footer>
          <button
            aria-expanded={!!writing && !continuing}
            aria-label={gt`Reply on Home`}
            onClick={() => {
              setContinuing(false);
              write(writing && !continuing ? null : (messages.at(-1)?.id ?? root));
            }}
          >
            <MessageCircle size={16} />
            <T>Reply</T> {messages.length - 1 || null}
          </button>
          {task && !active.length && !blocked && (
            <button
              aria-expanded={!!writing && continuing}
              onClick={() => {
                setContinuing(true);
                write(writing && continuing ? null : (messages.at(-1)?.id ?? root));
              }}
            >
              <Play size={13} />
              <T>Continue task</T>
            </button>
          )}
          {!!workers.length && (
            <button onClick={() => goal(root)}>
              <ArrowUpRight size={14} />
              {blocked ? (stopped ? gt`Restart task` : gt`Review and retry`) : gt`Open goal`}
            </button>
          )}
          {!!linked.length && (
            <button aria-expanded={usage} onClick={() => showUsage(!usage)}>
              <T>Usage</T>
            </button>
          )}
          {!!active.length && (
            <button
              onClick={() => {
                void stopBoard(projectKey(project), { root }).catch(() =>
                  toastManager.add({ type: "error", title: gt`SwarmChat unavailable` }),
                );
                for (const { worker } of active)
                  void interrupt(project.environmentId, worker.threadId, worker, false, true);
              }}
            >
              <Square size={13} />
              <T>Stop task</T>
            </button>
          )}
          <button
            aria-label={bookmarked ? gt`Remove bookmark` : gt`Bookmark`}
            aria-pressed={bookmarked}
            onClick={() => toggle(bookmarkKey)}
          >
            <Bookmark size={16} fill={bookmarked ? "currentColor" : "none"} />
          </button>
        </footer>
      </div>
      {usage && (
        <>
          {directCount > 0 && (
            <span className="text-xs text-muted-foreground">{gt`Agent DMs · ${{ count: directCount }}`}</span>
          )}
          <TokenUsage project={project} threads={linked} show={() => {}} detail />
        </>
      )}
      {local && !active.length && linked.some((t) => !!t.worktreePath) && (
        <ReviewChanges project={project} root={root} threads={linked} open={open} />
      )}
      {writing && (
        <div className="ms-10 mt-2">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <T>Replying to</T>
            <select
              className="min-w-0 max-w-full bg-background"
              value={writing}
              onChange={(e) => write(e.target.value)}
            >
              {messages.map((msg) => (
                <option key={msg.id} value={msg.id}>
                  {msg.author} · {msg.text.slice(0, 54)}
                </option>
              ))}
            </select>
          </label>
          <NewTask
            key={continuing ? "task" : "comment"}
            startAsTask={continuing}
            inline
            initialProject={projectKey(project)}
            projects={[project]}
            reply={{
              root,
              ...(messages[0]!.space ? { space: messages[0]!.space } : {}),
              ...(repositories ? { repositories } : {}),
              parent: writing,
              peers: task?.workers ?? workers,
              commentOnly: !!task?.missingPlan,
            }}
            assigned={() => {
              write(null);
            }}
          />
        </div>
      )}
    </article>
  );
}

export function BoardFeed({
  data,
  query,
  roots,
  filter,
  error,
  ...props
}: Base & Actions & { error: boolean; query: string; filter: string; roots: Set<string> | null }) {
  const groups = new Map<string, Message[]>();
  for (const m of data.messages) {
    if (roots && !roots.has(m.root)) continue;
    const rows = groups.get(m.root) ?? [];
    rows.push(m);
    groups.delete(m.root);
    groups.set(m.root, rows);
  }
  const latest = new Map<string, Snapshot["tasks"][number]>();
  const directs = new Map<string, number>();
  const peers = new Map<string, Map<string, Worker>>();
  for (const task of data.tasks) {
    if (task.workers.length && !task.key.startsWith("peer-")) latest.set(task.root, task);
    if (task.directCount) directs.set(task.root, (directs.get(task.root) ?? 0) + task.directCount);
    const entries = peers.get(task.root) ?? new Map<string, Worker>();
    for (const w of task.workers) entries.set(w.name, w);
    peers.set(task.root, entries);
  }
  return (
    <>
      {error && (
        <p role="alert" className={styles["relay-error"]}>
          <T>SwarmChat unavailable</T>
        </p>
      )}
      {Array.from(groups.entries())
        .reverse()
        .map(([root, messages]) => {
          const workers = Array.from(peers.get(root)?.values() ?? []);
          if (
            filter &&
            !workers.some((w) => w.name === filter) &&
            !messages.some((m) => m.author === filter)
          )
            return null;
          if (
            query &&
            !messages.some((m) => (m.author + " " + m.text).toLowerCase().includes(query))
          )
            return null;
          return (
            <Topic
              repositories={data.tasks.find((t) => t.root === root && t.repositories)?.repositories}
              key={root}
              {...props}
              messages={messages}
              workers={workers}
              task={latest.get(root)}
              directCount={directs.get(root) ?? 0}
            />
          );
        })}
    </>
  );
}
