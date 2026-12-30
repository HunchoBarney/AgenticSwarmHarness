import * as DateTime from "effect/DateTime";
import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { use, useEffect, useRef, useState } from "react";
import {
  BadgeCheck,
  Bookmark,
  ChevronRight,
  Ellipsis,
  ExternalLink,
  FileDiff,
  UserRound,
  GitBranch,
  MessageCircle,
  PanelRightOpen,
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
import { PostText, PostTime } from "./PostText";
import { Menu, MenuPopup, MenuItem, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TeamContext } from "./roster";
import { Button } from "../ui/button";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import { ReplyTools, useComposerChoices } from "./ComposerTools";
import type { SideDraft } from "./Dashboard";
import { MentionInput } from "./MentionInput";
import { stopDiscussion, useStartDiscussion, useDiscussions } from "./DiscussionHost";
import { useRelayLabels, Avatar } from "./Identity";

type CardProps = {
  thread: EnvironmentThreadShell;
  project: string;
  repository: EnvironmentProject | undefined;
  bookmarked: boolean;
  conversation: boolean;
  side: SideDraft | undefined;
  groupId: string | undefined;
  connected: boolean;
  reviewChanges: () => void;
  openPanel: () => void;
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
  const [inlineDraft, setInlineDraft] = useState("");
  const draft = props.side?.value ?? inlineDraft;
  const setDraft = props.side?.edit ?? setInlineDraft;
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
  const team = use(TeamContext);
  const agent = assignedAgent(thread.title, team.history);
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
  const latestRequest = projection?.messages.findLast(
    (m) => m.role === "user" && !m.senderThreadId,
  );
  const history = props.conversation
    ? projection?.messages.filter(
        (m) =>
          m.role !== "system" &&
          m.text.trim() &&
          m.id !== post?.revision &&
          !(m === latestRequest && (post?.followUp || !post?.revision)),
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
  const allowMentions = !!agent && !simple && (!props.conversation || !!props.side);
  const addressed = allowMentions ? relayMentions(draft, team.agents) : [];
  const pausedMention =
    allowMentions &&
    relayMentions(draft, team.history).some(
      (recipient) => recipient !== agent?.name && !team.agents.some((a) => a.name === recipient),
    );
  const peerReply = addressed.some((recipient) => recipient !== agent?.name);
  const waitForPeers = peerReply && (!!exchange || working);
  const link = { to: "/$environmentId/$threadId", params: { environmentId, threadId } } as const;
  async function send(value: string) {
    if (busy.current || !online || review || !value.trim()) return;
    if (pausedMention) {
      setError(gt`Enable this agent or choose an available agent in Agents.`);
      return;
    }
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
                parent: { id: thread.id, groupId: props.groupId },
                room: openDiscussion(value, [], team.agents),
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
  const replyContext =
    !props.conversation && latestRequest && latestRequest !== original && !post?.followUp
      ? readTask(latestRequest.text).request
      : null;
  const content = excerpt || (post?.image ? "" : shared?.request || title);
  const openSide = gt`Open side thread for ${{ name }}`;
  const openWorkspace = gt`Open thread ${{ title }}`;
  const bookmarkLabel = bookmarked ? gt`Remove bookmark` : gt`Bookmark`;
  const replyLabel = gt`Reply to ${{ name }}`;
  const collapsed = !props.side && content.length > 420;
  return (
    <article
      className={styles["relay-post"]}
      ref={element}
      data-side={Boolean(props.side)}
      data-connected={props.connected}
    >
      {history?.map((m) => {
        const own = m.role === "user" && !m.senderThreadId;
        const text = own && agent ? readTask(m.text).request : m.text;
        return (
          <div className={styles["post-history"]} key={m.id}>
            {own ? (
              <span className={styles["post-you"]}>
                <UserRound size={17} />
              </span>
            ) : (
              <Avatar agent={agent ?? assistant} size={30} />
            )}
            <div className="min-w-0 flex-1">
              <header>
                <strong>{own ? gt`You` : name}</strong>
                <span>·</span>
                <PostTime timestamp={DateTime.formatIso(m.createdAt)} />
              </header>
              <PostText text={text} />
              {m === original && shared?.context && (
                <details className={styles["prior-posts"]} open={shared.context.length < 420}>
                  <summary>
                    <T>Earlier posts</T>
                  </summary>
                  <PostText text={shared.context} />
                </details>
              )}
            </div>
          </div>
        );
      })}
      <div className={styles["post-line"]}>
        <button
          className={styles["post-avatar"]}
          aria-label={gt`Filter by ${{ name }}`}
          onClick={() => filter(name)}
        >
          <Avatar agent={agent ?? assistant} size={props.conversation ? 30 : 36} />
        </button>
        <div className={styles["post-body"]}>
          <header>
            <button className={styles["post-byline"]} onClick={() => filter(name)}>
              <strong>{name}</strong>
              {agent && (
                <BadgeCheck
                  size={15}
                  fill="var(--info)"
                  stroke="var(--background)"
                  strokeWidth={2.5}
                />
              )}
              <span>@{agent?.handle ?? "agent"}</span>
            </button>
            <span>·</span>
            <PostTime timestamp={activityTime(thread)} />
            {state !== "completed" && (
              <span className={styles["post-state"]} data-status={state}>
                {labels[state]}
              </span>
            )}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="ms-auto size-6"
                    aria-label={gt`More actions`}
                  />
                }
              >
                <Ellipsis size={17} />
              </MenuTrigger>
              <MenuPopup align="end">
                <div className="max-w-64 px-2 py-1 text-xs leading-relaxed text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <GitBranch size={13} className="shrink-0" />
                    <span className="truncate">
                      {project}
                      {thread.branch && " · " + thread.branch}
                    </span>
                  </div>
                  <div className="truncate">
                    {thread.runtime?.providerName ?? thread.providerInstanceId}
                    {thread.modelSelection.model !== "default" &&
                      " · " + thread.modelSelection.model}
                  </div>
                </div>
                <MenuSeparator />
                {!props.side && (
                  <MenuItem onClick={props.openPanel}>
                    <PanelRightOpen />
                    <T>Side thread</T>
                  </MenuItem>
                )}
                <MenuItem render={<Link {...link} />}>
                  <ExternalLink />
                  <T>Open thread</T>
                </MenuItem>
                <MenuItem onClick={() => filter(name)}>
                  <UserRound />
                  {gt`Filter by ${{ name }}`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </header>
          <div className={styles["post-content"]}>
            {replyContext && (
              <button className={styles["post-context"]} onClick={props.openPanel}>
                <strong>
                  <T>You</T>
                </strong>
                <span className="truncate">{replyContext}</span>
              </button>
            )}
            {props.side ? (
              <PostText text={content} />
            ) : (
              <button
                className={styles["post-main"]}
                aria-label={openSide}
                onClick={() => {
                  if (window.getSelection()?.isCollapsed !== false) props.openPanel();
                }}
              >
                <PostText text={collapsed ? content.slice(0, 420) : content} />
                {collapsed && (
                  <span className={styles["post-mention"]}>
                    <T>… Show more</T>
                  </span>
                )}
              </button>
            )}
            {post?.followUp && (
              <div className={styles["post-context"]}>
                <strong>
                  <T>You</T>
                </strong>
                <PostText text={post.followUp} />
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
          {(pr || exchange) && (
            <div className={styles["relay-meta"]}>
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
            </div>
          )}
          <footer>
            {(!props.conversation || !showInput) && (
              <SharedTooltipTrigger
                label={canReply ? replyLabel : gt`Open the thread for details`}
                render={
                  <button
                    aria-label={replyLabel}
                    disabled={!canReply}
                    aria-expanded={showInput}
                    onClick={() => {
                      setWriting(!writing);
                      setNotice("");
                      requestAnimationFrame(() => input.current?.focus());
                    }}
                  >
                    <MessageCircle size={16} />
                    {!!post?.replies && <span>{post.replies}</span>}
                  </button>
                }
              />
            )}
            <SharedTooltipTrigger
              label={gt`Changes`}
              render={
                <button aria-label={gt`Changes`} onClick={props.reviewChanges}>
                  <FileDiff size={16} />
                </button>
              }
            />
            <SharedTooltipTrigger
              label={gt`Open conversation, activity, and code changes`}
              render={
                <Link {...link} aria-label={openWorkspace}>
                  <ExternalLink size={16} />
                </Link>
              }
            />
            <SharedTooltipTrigger
              label={bookmarkLabel}
              render={
                <button
                  aria-pressed={bookmarked}
                  aria-label={bookmarkLabel}
                  onClick={toggleBookmark}
                >
                  <Bookmark size={16} fill={bookmarked ? "currentColor" : "none"} />
                </button>
              }
            />
          </footer>
        </div>
      </div>
      {showInput && (
        <form
          className={styles["post-reply"]}
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <ComposerSurface.Shell>
            <ComposerSurface.Host>
              <div className={composerMainSurfaceClassName()}>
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
                    if (e.key === "Escape" && !props.conversation) setWriting(false);
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void send(draft);
                    }
                  }}
                />
                <div className="flex items-center justify-between gap-2 px-2 pb-2">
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
                  <div className="ms-auto">
                    <ComposerPrimaryActions
                      compact={false}
                      canOperateThread={online}
                      pendingAction={null}
                      isRunning={false}
                      canInterrupt={false}
                      isSendBusy={pending}
                      isSendHeld={false}
                      sendDisabledReason={null}
                      isEnvironmentUnavailable={!online}
                      isPreparingWorktree={false}
                      hasSendableContent={!!draft.trim()}
                      hideCompactToggle
                      onPreviousPendingQuestion={() => {}}
                      onInterrupt={() => {}}
                    />
                  </div>
                </div>
              </div>
            </ComposerSurface.Host>
          </ComposerSurface.Shell>
        </form>
      )}
    </article>
  );
}
