import { use, useRef, useState } from "react";
import { T, useGT } from "gt-react";
import {
  Bookmark,
  FileDiff,
  LoaderCircle,
  MessageCircle,
  PanelRightOpen,
  Square,
  UserRound,
  X,
} from "lucide-react";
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
import { feedStatus, localScreenshot } from "@t3tools/client-runtime/relay-feed";
import { useAssetUrlState } from "../../assets/assetUrls";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Avatar, useRelayLabels } from "./Identity";
import { TeamContext } from "./roster";
import { ExpandableText, PostTime } from "./PostText";
import { useDiscussions, stopDiscussion } from "./DiscussionHost";
import { isActive, isStarting, useInterrupt, stopBoard, type Snapshot, type Worker } from "./Swarm";
import styles from "./home.module.css";

type Base = {
  project: EnvironmentProject;
  threads: readonly EnvironmentThreadShell[];
  data: Snapshot;
};
type Actions = {
  open: (id: ThreadId) => void;
  changes: (id: ThreadId) => void;
  saved: readonly string[];
  toggle: (key: string) => void;
};
type Message = Snapshot["messages"][number];

export function StopSwarm({ project, data, threads, space }: Base & { space?: string }) {
  const gt = useGT();
  const discussions = useDiscussions().filter(
    (d) => !space && d.environmentId === project.environmentId && d.projectId === project.id,
  );
  const interrupt = useInterrupt();
  const running = new Map<ThreadId, Worker | undefined>();
  const owners = new Map(
    data.tasks.flatMap((task) => task.workers.map((w) => [w.threadId, w] as const)),
  );
  for (const w of owners.values()) {
    const t = threads.find((t) => t.id === w.threadId);
    if (isStarting(w) || (t && isActive(t))) running.set(w.threadId, w);
  }
  if (!running.size && !discussions.length) return null;
  return (
    <Button
      size="sm"
      variant="destructive"
      onClick={() => {
        void stopBoard(projectKey(project), space === undefined ? {} : { space }).catch(() =>
          toastManager.add({ type: "error", title: gt`SwarmChat unavailable` }),
        );
        for (const d of discussions) stopDiscussion(d.messageId);
        for (const [id, job] of running)
          void interrupt(project.environmentId, id, job, false, true);
      }}
    >
      <Square />
      {space === undefined && data.tasks.some((t) => !!t.space)
        ? gt`Stop all swarms`
        : gt`Stop swarm`}
      {!!running.size && <span>({running.size})</span>}
    </Button>
  );
}

function PublicMessage({
  message,
  thread,
  open,
}: {
  message: Message;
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
          <strong>{name}</strong>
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
  lead,
  directCount,
  messages,
  open,
  changes,
  saved,
  toggle,
}: Omit<Base, "data"> &
  Actions & {
    workers: readonly Worker[];
    lead: string | undefined;
    directCount: number;
    repositories: readonly string[] | undefined;
    messages: Message[];
  }) {
  const gt = useGT();
  const labels = useRelayLabels();
  const interrupt = useInterrupt();
  const local = usePrimaryEnvironmentId() === project.environmentId;
  const [retry, retryAgent] = useState<string | null>(null);
  const [hidden, hide] = useState(() => (messages.length > 30 ? messages.length - 21 : 0));
  const [writing, write] = useState<string | null>(null);
  const [usage, showUsage] = useState(false);
  const [expandedTeam, expandTeam] = useState(false);
  const byId = new Map(threads.map((t) => [t.id, t]));
  const peers = workers.map((worker) => ({
    worker,
    thread: byId.get(worker.threadId),
  }));
  const active = peers.filter(
    ({ worker, thread }) => isStarting(worker) || (thread && isActive(thread)),
  );
  const checkout =
    peers.find((p) => p.worker.name === retry)?.thread ??
    peers.find((p) => p.worker.name === messages.find((m) => m.id === writing)?.author)?.thread ??
    peers.find((p) => p.thread)?.thread;
  const root = messages[0]!.root;
  const rows = hidden ? [messages[0]!, ...messages.slice(1 + hidden)] : messages;
  const bookmarkKey = "board:" + projectKey(project) + "#" + root;
  const bookmarked = saved.includes(bookmarkKey);
  const linked = peers.flatMap((p) => (p.thread ? [p.thread] : []));
  return (
    <article className={styles["relay-post"]}>
      {rows.map((m, i) => (
        <div key={m.id}>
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
            thread={peers.find((p) => p.worker.name === m.author)?.thread}
            open={open}
          />
          {i > 0 && (
            <Button
              variant="ghost"
              size="xs"
              className="ms-9 mb-2"
              onClick={() => {
                retryAgent(null);
                write(writing === m.id ? null : m.id);
              }}
            >
              <MessageCircle />
              <T>Reply</T>
            </Button>
          )}
          {i === 0 && (
            <div className="ms-10 -mt-3 mb-3 flex flex-wrap gap-x-4 gap-y-1">
              {(expandedTeam ? peers : peers.slice(0, 8)).map(({ worker, thread }) => {
                const { name } = worker;
                const state =
                  worker.state === "queued"
                    ? "waiting"
                    : isStarting(worker)
                      ? "working"
                      : worker.state === "failed"
                        ? "failed"
                        : thread
                          ? feedStatus(thread)
                          : "stopped";
                return (
                  <div key={worker.threadId} className="inline-flex min-w-0 items-center text-xs">
                    <button
                      className="inline-flex min-w-0 items-center gap-1 py-1 enabled:hover:underline"
                      disabled={!thread}
                      onClick={() => open(worker.threadId)}
                    >
                      {state === "working" && (
                        <LoaderCircle size={12} className="animate-spin text-primary" />
                      )}
                      <span className="truncate">{name}</span>
                      {name === lead && (
                        <span className="text-primary">
                          <T>Lead</T>
                        </span>
                      )}
                      <span
                        className={
                          state === "failed" || state === "needs-you"
                            ? "text-destructive"
                            : "text-muted-foreground"
                        }
                      >
                        {worker.state === "queued" ? gt`Queued` : labels[state]}
                      </span>
                    </button>
                    {thread && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={gt`Changes by ${{ name }}`}
                        onClick={() => changes(thread.id)}
                      >
                        <FileDiff />
                      </Button>
                    )}
                    {state === "failed" && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          retryAgent(worker.name);
                          write(root);
                        }}
                      >
                        <T>Retry</T>
                      </Button>
                    )}
                    {worker.state === "stopping" && (
                      <span>
                        <T>Stopping…</T>
                      </span>
                    )}
                    {(isStarting(worker) || (thread && isActive(thread))) && (
                      <Button
                        size="icon-sm"
                        variant="ghost-destructive"
                        className="size-6"
                        aria-label={gt`Stop ${{ name }}`}
                        onClick={() =>
                          void interrupt(project.environmentId, worker.threadId, worker)
                        }
                      >
                        <Square className="size-3" fill="currentColor" />
                      </Button>
                    )}
                  </div>
                );
              })}
              {peers.length > 8 && (
                <Button
                  size="xs"
                  variant="ghost"
                  aria-expanded={expandedTeam}
                  onClick={() => expandTeam(!expandedTeam)}
                >
                  {expandedTeam ? gt`Show less` : gt`Show all`} · {peers.length}
                </Button>
              )}
              {directCount > 0 && (
                <span className="inline-flex items-center text-xs text-muted-foreground">{gt`Agent DMs · ${{ count: directCount }}`}</span>
              )}
            </div>
          )}
        </div>
      ))}
      <div className={styles["post-body"] + " ms-10"}>
        <footer>
          <button
            aria-expanded={!!writing}
            aria-label={gt`Reply on Home`}
            onClick={() => {
              retryAgent(null);
              write(writing ? null : root);
            }}
          >
            <MessageCircle size={16} />
            {messages.length - 1 || null}
          </button>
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
      {usage && <TokenUsage project={project} threads={linked} show={() => {}} detail />}
      {local && !active.length && linked.some((t) => !!t.worktreePath) && (
        <ReviewChanges project={project} root={root} threads={linked} open={open} />
      )}
      {writing && (
        <div className="ms-10 mt-2">
          <NewTask
            key={writing + (retry ?? "")}
            initialText={
              retry ? "@" + retry + " Please retry your part of the original request." : ""
            }
            inline
            initialProject={projectKey(project)}
            projects={[project]}
            initialChoices={
              checkout ? { model: checkout.modelSelection, mode: checkout.runtimeMode } : {}
            }
            reply={{
              root,
              ...(messages[0]!.space ? { space: messages[0]!.space } : {}),
              ...(repositories ? { repositories } : {}),
              parent: writing,
              ...(retry ? { target: retry } : {}),
              peers: peers.filter((p) => p.thread).map((p) => p.worker),
            }}
            assigned={() => {
              write(null);
              retryAgent(null);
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
  const leads = new Map<string, string>();
  const directs = new Map<string, number>();
  const peers = new Map<string, Map<string, Worker>>();
  for (const task of data.tasks) {
    if (task.lead && !task.key.startsWith("peer-")) leads.set(task.root, task.lead);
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
              lead={leads.get(root)}
              directCount={directs.get(root) ?? 0}
            />
          );
        })}
    </>
  );
}
