import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  BadgeCheck,
  Bookmark,
  ChevronRight,
  ExternalLink,
  GitBranch,
  MessageCircle,
  Send,
  X,
} from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  activityTime,
  assignedAgent,
  assistant,
  feedStatus,
  relayPost,
  relayMentions,
  openDiscussion,
  appendUpdate,
  readTask,
} from "@t3tools/client-runtime/relay-feed";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { useThreadProjection } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { startComposerTurn, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useAssetUrlState } from "../../assets/assetUrls";
import { newMessageId } from "../../lib/utils";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { ReplyTools, useComposerChoices } from "./ComposerTools";
import { MentionInput } from "./MentionInput";
import { stopDiscussion, useStartDiscussion, useDiscussions } from "./DiscussionHost";
import { useRelayLabels, Avatar } from "./Identity";

type CardProps = {
  thread: EnvironmentThreadShell;
  project: string;
  repository: EnvironmentProject | undefined;
  bookmarked: boolean;
  conversation: boolean;
  toggleBookmark: () => void;
  filter: (name: string) => void;
};

export function Post(props: CardProps) {
  // Each mounted thread projection subscribes to updates from the server. Detach readers that scroll away.
  const gt = useGT();
  const labels = useRelayLabels();
  const element = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [writing, setWriting] = useState(props.conversation);
  const [draft, setDraft] = useState("");
  const [choices, change] = useComposerChoices();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe the post in the scrolling feed and detach its subscription offscreen.
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        // Keep a tall screenshot from collapsing above the user's scroll position.
        const node = entry.target as HTMLElement;
        node.style.minHeight = entry.isIntersecting ? "" : entry.boundingClientRect.height + "px";
        setVisible(entry.isIntersecting);
      },
      { rootMargin: "130px" },
    );
    observer.observe(element.current!);
    return () => observer.disconnect();
  }, []);
  const { thread, project, bookmarked, toggleBookmark, filter } = props;
  const threadId = thread.id;
  const { environmentId } = thread;
  const online = useConnectedEnvironmentIds().includes(environmentId);
  const ref = scopeThreadRef(environmentId, threadId);
  const projection = useThreadProjection(visible || writing || pending ? ref : null)?.projection;
  const post = projection ? relayPost(projection) : null;
  const requests = projection ? derivePendingThreadRequests(projection) : null;
  const activeInput = requests?.userInputs[0];
  const question = activeInput?.questions[0];
  const simple =
    activeInput &&
    question &&
    activeInput.questions.length === 1 &&
    !question.multiSelect &&
    question.initialAnswer === undefined &&
    !thread.source.pendingRuntimeRequest?.userOnly &&
    (activeInput.responseCapability === "live" || activeInput.responseCapability === "message");
  const answer = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const start = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  const agent = assignedAgent(thread.title);
  const name = agent?.name || thread.runtime?.providerName || thread.providerInstanceId;
  const title = agent ? thread.title.slice(agent.name.length + 3) : thread.title;
  const state = feedStatus(thread);
  const working = state === "working";
  const review =
    thread.hasPendingApprovals ||
    !!thread.pendingSubagentRequest ||
    !!requests?.approvals.length ||
    (state === "needs-you" && !simple);
  const canReply =
    online && !review && (!activeInput || (simple && question?.allowCustomAnswer !== false));
  const pr = thread.linkedPullRequest ?? thread.branchPullRequest;
  const image = useAssetUrlState(environmentId, post?.image ?? null, post?.revision);
  const preview = useRef<HTMLDialogElement>(null);
  const showInput = canReply && (writing || simple);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear the notice timer if its post unmounts or a new reply replaces it.
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const excerpt = question?.question ?? post?.text ?? "";
  const [expanded, setExpanded] = useState(props.conversation);
  const history = expanded
    ? projection?.messages.filter(
        (m) => m.role !== "system" && m.text.trim() && m.id !== post?.revision,
      )
    : null;
  const startPeer = useStartDiscussion();
  const exchange = useDiscussions().find(
    (d) =>
      d.environmentId === environmentId &&
      d.projectId === thread.projectId &&
      (d.threadId === threadId || d.previous.some((p) => p.threadId === threadId)),
  );
  const original = projection?.messages.find((m) => m.role === "user" && !m.senderThreadId);
  const shared = original && agent ? readTask(original.text) : null;
  const allowMentions = !simple && !props.conversation;
  const addressed = allowMentions ? relayMentions(draft) : [];
  const peerReply = addressed.some((recipient) => recipient !== agent?.name);
  const waitForPeers = peerReply && (!!exchange || working);
  const link = { to: "/$environmentId/$threadId", params: { environmentId, threadId } } as const;
  async function send(value: string) {
    if (busy.current || !online || review || !value.trim()) return;
    if (waitForPeers) {
      setError(gt`Wait for the current turn to finish before inviting another agent.`);
      return;
    }
    busy.current = true;
    setPending(true);
    setError("");
    setNotice("");
    const runtimeMode = choices.mode ?? thread.runtimeMode;
    const modelSelection = choices.model ?? thread.modelSelection;
    try {
      const result =
        simple && activeInput && question
          ? await answer({
              environmentId,
              input: {
                threadId,
                requestId: activeInput.requestId,
                answers: { [question.id]: value },
              },
            })
          : peerReply
            ? await startPeer({
                environmentId,
                room: openDiscussion(value, []),
                resume: addressed[0] === agent?.name ? threadId : undefined,
                request: value,
                checkout: { ...thread, runtimeMode, modelSelection },
                context: appendUpdate(shared?.request ?? title, name, post?.text ?? ""),
                attachments: original?.attachments ?? [],
              })
            : await start({
                environmentId,
                input: {
                  threadId,
                  runtimeMode,
                  ...(choices.model ? { modelSelection } : {}),
                  interactionMode: thread.interactionMode,
                  message: {
                    messageId: newMessageId(),
                    role: "user",
                    text: value.trim(),
                    attachments: [],
                  },
                  dispatchMode: working ? "queue" : "auto",
                },
              });
      if (result._tag === "Failure") {
        const cause = squashAtomCommandFailure(result);
        setError(
          cause instanceof Error ? cause.message : gt`Could not send. Your draft is still here.`,
        );
      } else {
        setDraft("");
        change({});
        setWriting(props.conversation);
        setNotice(simple ? gt`Answer sent` : working ? gt`Follow-up queued` : gt`Reply sent`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : gt`Could not send. Your draft is still here.`);
    }
    setPending(false);
    busy.current = false;
  }
  return (
    <article className={styles["relay-post"]} ref={element}>
      <button
        className={styles["post-avatar"]}
        aria-label={gt`Filter by ${{ name }}`}
        onClick={() => filter(name)}
      >
        <Avatar agent={agent ?? assistant} />
      </button>
      <div className={styles["post-body"]}>
        <header>
          <button className={styles["post-byline"]} onClick={() => filter(name)}>
            <strong>{name}</strong>
            {agent && (
              <BadgeCheck
                size={15}
                fill="var(--primary)"
                stroke="var(--primary-foreground)"
                strokeWidth={2.5}
              />
            )}
            <span>@{agent?.handle ?? "agent"}</span>
          </button>
          <span>·</span>
          <time dateTime={activityTime(thread)}>
            <RelativeTime timestamp={activityTime(thread)} />
          </time>
          {state !== "completed" && (
            <span className={styles["post-state"]} data-status={state}>
              {labels[state]}
            </span>
          )}
          <Link className={styles["post-open"]} {...link} aria-label={gt`Open thread ${{ title }}`}>
            <ChevronRight size={18} />
          </Link>
        </header>
        <div className={styles["post-content"]}>
          {excerpt && (
            <button
              className={styles["post-title"]}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {title}
            </button>
          )}
          {shared?.context && (
            <details className={styles["prior-posts"]}>
              <summary>
                <T>Earlier posts</T>
              </summary>
              <div>{shared.context}</div>
            </details>
          )}
          {history?.map((m) => {
            const own = m.role === "user" && !m.senderThreadId;
            const text = own && agent ? readTask(m.text).request : m.text;
            if (
              (own && text === title) ||
              (post?.followUp && m === history.at(-1) && text === post.followUp)
            )
              return null;
            return (
              <div className={styles["post-followup"]} key={m.id}>
                <strong>{own ? gt`You` : name}</strong> {text}
              </div>
            );
          })}
          <div className={styles["post-text"]}>
            {excerpt ? (expanded ? excerpt : excerpt.slice(0, 420)) : title}
            {excerpt.length > 420 && (
              <button
                className={styles["relay-text-button"]}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? gt` Show less` : gt`… Show more`}
              </button>
            )}
          </div>
          {post?.followUp && (
            <div className={styles["post-followup"]}>
              <strong>
                <T>You</T>
              </strong>{" "}
              {post.followUp}
            </div>
          )}
          {(state === "failed" || state === "limited") && (
            <p className={styles["relay-error"]} role="alert">
              {thread.runtime?.lastError ??
                thread.source.lastError ??
                gt`This run failed. Open the thread to review the error.`}{" "}
              <Link className={styles["relay-text-button"]} to="/settings/providers">
                <T>Provider settings</T>
              </Link>
            </p>
          )}
        </div>
        {post?.image && image._tag === "Failure" && (
          <Link
            className={styles["relay-text-button"] + " " + styles["relay-attachment-error"]}
            {...link}
          >
            {image.reason === "missing-file-access"
              ? gt`File access required`
              : gt`Preview unavailable`}{" "}
            <T>· Open thread</T>
          </Link>
        )}
        {image._tag === "Success" && (
          <>
            <button
              className={styles["post-media"]}
              aria-label={gt`Enlarge screenshot`}
              onClick={() => preview.current?.showModal()}
            >
              <img alt={title} src={image.url} />
            </button>
            <dialog
              ref={preview}
              className={styles["relay-preview"]}
              onClick={() => preview.current?.close()}
            >
              <button aria-label={gt`Close preview`}>
                <X />
              </button>
              <img src={image.url} alt={title} />
            </dialog>
          </>
        )}
        {simple && !review && question.options.length > 0 && (
          <div className={styles["relay-choices"]}>
            {question.options.map((opt) => (
              <button
                disabled={!online || pending}
                type="button"
                aria-description={opt.description}
                key={opt.value ?? opt.label}
                onClick={() => void send(opt.value ?? opt.label)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
        {review ? (
          <Link className={styles["relay-review"]} {...link}>
            {thread.hasPendingApprovals ? gt`Review approval` : gt`Open request`}{" "}
            <ChevronRight size={16} />
          </Link>
        ) : null}
        {showInput && (
          <form
            className={styles["post-reply"]}
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft);
            }}
          >
            <MentionInput
              mentions={allowMentions}
              rows={1}
              ref={input}
              value={draft}
              placeholder={gt`Reply to ${{ name }}…`}
              aria-label={gt`Reply to ${{ name }}`}
              disabled={pending}
              onValue={setDraft}
              onKeyDown={(e) => {
                if (e.key === "Escape") setWriting(false);
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send(draft);
                }
              }}
            />
            <div className="flex items-center justify-between gap-2">
              {!simple && (
                <ReplyTools
                  project={props.repository}
                  thread={thread}
                  choices={choices}
                  change={change}
                  prompt={draft}
                  edit={setDraft}
                  busy={pending}
                />
              )}
              <Button
                type="submit"
                size="icon-sm"
                variant="ghost"
                className="ms-auto"
                aria-description={working ? gt`Queue follow-up` : undefined}
                aria-label={gt`Send reply`}
                disabled={pending || !draft.trim()}
              >
                <Send size={16} />
              </Button>
            </div>
          </form>
        )}
        {error && (
          <p className={styles["relay-error"]} role="alert">
            {error}
          </p>
        )}
        {notice && (
          <small className={styles["relay-notice"]} role="status">
            {notice}
          </small>
        )}
        <div className={styles["relay-meta"]}>
          <GitBranch size={14} />
          <span>{project}</span>
          {thread.branch && <span>· {thread.branch}</span>}
          {pr && /^https?:\/\//i.test(pr.url) && (
            <a href={pr.url} target="_blank" rel="noreferrer">
              <PullRequestGlyph.pullRequest size={13} /> {gt`PR #${{ number: pr.number }}`}
            </a>
          )}
          {exchange && (
            <button
              className={styles["relay-text-button"]}
              onClick={() => stopDiscussion(exchange.messageId)}
            >
              <T>Stop handoffs</T>
            </button>
          )}
          <span className={styles["post-model"]}>
            {thread.runtime?.providerName ?? thread.providerInstanceId}
            {thread.modelSelection.model !== "default" && " · " + thread.modelSelection.model}
          </span>
        </div>
        <footer>
          <button
            aria-description={canReply ? undefined : gt`Open the thread for details`}
            aria-label={gt`Reply to ${{ name }}`}
            disabled={!canReply}
            onClick={() => {
              setWriting(!writing);
              if (!writing) setExpanded(true);
              setNotice("");
              requestAnimationFrame(() => input.current?.focus());
            }}
          >
            <MessageCircle size={17} />
            {post?.replies || gt`Reply`}
          </button>
          <Link {...link} aria-description={gt`Open conversation, activity, and code changes`}>
            <ExternalLink size={16} />
            <T>Open thread</T>
          </Link>
          <button
            aria-pressed={bookmarked}
            aria-label={bookmarked ? gt`Remove bookmark` : gt`Bookmark`}
            onClick={toggleBookmark}
          >
            <Bookmark size={17} fill={bookmarked ? "currentColor" : "none"} />
          </button>
        </footer>
      </div>
    </article>
  );
}
