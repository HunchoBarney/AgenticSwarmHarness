import { use, useRef, useState } from "react";
import { T, useGT } from "gt-react";
import {
  ArrowUp,
  Bookmark,
  FileDiff,
  LoaderCircle,
  MessageCircle,
  PanelRightOpen,
  Square,
  UserRound,
  X,
} from "lucide-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  assignedAgent,
  feedStatus,
  relayMentions,
  localScreenshot,
} from "@t3tools/client-runtime/relay-feed";
import { useAssetUrlState } from "../../assets/assetUrls";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { Button } from "../ui/button";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { Avatar, useRelayLabels } from "./Identity";
import { TeamContext } from "./roster";
import { MentionInput } from "./MentionInput";
import { ExpandableText, PostTime } from "./PostText";
import { useDiscussions, stopDiscussion } from "./DiscussionHost";
import {
  isActive,
  isStarting,
  useInterrupt,
  usePostBoard,
  type Snapshot,
  type Worker,
} from "./Swarm";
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

export function StopSwarm({ project, data, threads }: Base) {
  const team = use(TeamContext);
  const discussions = useDiscussions().filter(
    (d) => d.environmentId === project.environmentId && d.projectId === project.id,
  );
  const interrupt = useInterrupt();
  const running = new Map<ThreadId, Worker | undefined>();
  for (const t of threads)
    if (assignedAgent(t.title, team.history) && isActive(t)) running.set(t.id, undefined);
  for (const task of data.tasks)
    for (const w of task.workers) if (isStarting(w)) running.set(w.threadId, w);
  if (!running.size && !discussions.length) return null;
  return (
    <Button
      size="sm"
      variant="destructive"
      onClick={() => {
        for (const d of discussions) stopDiscussion(d.messageId);
        for (const [id, job] of running) void interrupt(project.environmentId, id, job);
      }}
    >
      <Square />
      <T>Stop swarm</T>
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
  const agent = use(TeamContext).history.find((a) => a.name === message.author);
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
  project,
  threads,
  workers,
  messages,
  open,
  changes,
  saved,
  toggle,
}: Omit<Base, "data"> & Actions & { workers: readonly Worker[]; messages: Message[] }) {
  const gt = useGT();
  const labels = useRelayLabels();
  const team = use(TeamContext);
  const interrupt = useInterrupt();
  const publish = usePostBoard();
  // Hide only old history on mount. Never remove a post as a new reply arrives.
  const [hidden, hide] = useState(() => (messages.length > 30 ? messages.length - 21 : 0));
  const [writing, write] = useState(false);
  const [draft, edit] = useState("");
  const [error, fail] = useState("");
  const [pending, send] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const busy = useRef(false);
  const online = useConnectedEnvironmentIds().includes(project.environmentId);
  const peers = workers.map((worker) => ({
    worker,
    thread: threads.find((t) => t.id === worker.threadId),
  }));
  const checkout = peers.find((p) => p.thread)?.thread;
  const root = messages[0]!.root;
  const rows = hidden ? [messages[0]!, ...messages.slice(1 + hidden)] : messages;
  const bookmarkKey = checkout
    ? scopedThreadKey({ environmentId: project.environmentId, threadId: checkout.id })
    : "";
  const bookmarked = saved.includes(bookmarkKey);
  async function submit() {
    if (!draft.trim() || !checkout || !online || busy.current) return;
    if (relayMentions(draft, team.history).some((n) => !team.agents.some((a) => a.name === n))) {
      fail(gt`Enable this agent or choose an available agent in Agents.`);
      return;
    }
    busy.current = true;
    send(true);
    fail("");
    try {
      await publish({
        project,
        checkout,
        request: draft,
        attachments: [],
        reply: { root, peers: peers.filter((p) => p.thread).map((p) => p.worker) },
      });
      edit("");
      write(false);
    } catch {
      fail(gt`Could not send. Your draft is still here.`);
    }
    send(false);
    busy.current = false;
  }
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
          <PublicMessage
            message={m}
            thread={peers.find((p) => p.worker.name === m.author)?.thread}
            open={open}
          />
          {i === 0 && (
            <div className="ms-10 -mt-3 mb-3 flex flex-wrap gap-x-4 gap-y-1">
              {peers.map(({ worker, thread }) => {
                const { name } = worker;
                const state = isStarting(worker)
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
                      <span
                        className={
                          state === "failed" || state === "needs-you"
                            ? "text-destructive"
                            : "text-muted-foreground"
                        }
                      >
                        {labels[state]}
                      </span>
                    </button>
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
            </div>
          )}
        </div>
      ))}
      <div className={styles["post-body"] + " ms-10"}>
        {checkout && (
          <footer>
            <button
              aria-expanded={writing}
              aria-label={gt`Reply on Home`}
              onClick={() => {
                write(!writing);
                requestAnimationFrame(() => input.current?.focus());
              }}
            >
              <MessageCircle size={16} />
              {messages.length - 1 || null}
            </button>
            <button aria-label={gt`Changes`} onClick={() => changes(checkout.id)}>
              <FileDiff size={16} />
            </button>
            <button
              aria-label={bookmarked ? gt`Remove bookmark` : gt`Bookmark`}
              aria-pressed={bookmarked}
              onClick={() => toggle(bookmarkKey)}
            >
              <Bookmark size={16} fill={bookmarked ? "currentColor" : "none"} />
            </button>
          </footer>
        )}
      </div>
      {writing && (
        <form
          className={styles["post-reply"]}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <ComposerSurface.Shell>
            <ComposerSurface.Host>
              <div className={composerMainSurfaceClassName()}>
                <MentionInput
                  rows={2}
                  ref={input}
                  value={draft}
                  onValue={edit}
                  disabled={pending}
                  aria-label={gt`Reply on Home`}
                  placeholder={gt`Ask the team or @mention an agent`}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") write(false);
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                />
                <div className="flex items-center justify-end px-2 pb-2">
                  {error && (
                    <span className="me-auto text-xs text-destructive" role="alert">
                      {error}
                    </span>
                  )}
                  <Button
                    size="icon-sm"
                    type="submit"

                    aria-label={gt`Submit message`}
                    disabled={pending || !draft.trim() || !online || !team.agents.length}
                  >
                    <ArrowUp />
                  </Button>
                </div>
              </div>
            </ComposerSurface.Host>
          </ComposerSurface.Shell>
        </form>
      )}
    </article>
  );
}

export function BoardFeed({
  data,
  query,
  filter,
  error,
  ...props
}: Base & Actions & { error: boolean; query: string; filter: string }) {
  const groups = new Map<string, Message[]>();
  for (const m of data.messages) {
    const rows = groups.get(m.root) ?? [];
    rows.push(m);
    groups.delete(m.root);
    groups.set(m.root, rows);
  }
  const peers = new Map<string, Map<string, Worker>>();
  for (const task of data.tasks) {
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
          return <Topic key={root} {...props} messages={messages} workers={workers} />;
        })}
    </>
  );
}
