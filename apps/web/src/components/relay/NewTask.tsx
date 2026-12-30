import { useAtomValue } from "@effect/atom-react";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../../state/vcs";
import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { GitBranch, Paperclip, X, ListChecks, Wrench, Blocks } from "lucide-react";
import {
  type RelayAgent,
  availablePeers,
  boardLead,
  soloTurn,
  type RelayCheckout,
  openDiscussion,
  relayMentions,
  unknownAddress,
} from "@t3tools/client-runtime/relay-feed";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ComposerControl } from "../chat/ComposerControl";
import { TeamContext, useTeam } from "./roster";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import { BranchToolbarEnvModeSelector } from "../BranchToolbarEnvModeSelector";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuPopup, MenuItem, MenuTrigger, MenuSeparator } from "../ui/menu";
import { type Choices, useComposerChoices, useComposerTools } from "./ComposerTools";
import {
  isProviderSendTurnSupportedImageMimeType,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type UploadChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import { prepareImageForAttachment, readFileAsDataUrl } from "../../lib/imageCompression";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { projectKey } from "./project";
import { openCommandPalette } from "../../commandPaletteBus";
import { newThreadId, newMessageId, randomUUID } from "../../lib/utils";
import { startComposerTurn } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { hasBoard, postComment, usePostBoard, type BoardReply } from "./Swarm";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useQuietThreadShells } from "../../state/entities";
import { MentionInput } from "./MentionInput";
import { useStartDiscussion } from "./DiscussionHost";
async function prepareAttachments(
  files: File[],
  existing: UploadChatImageAttachment[],
  unsupported: string,
) {
  const next: UploadChatImageAttachment[] = [];
  for (const file of files) {
    const prepared = await prepareImageForAttachment(file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
    if (!prepared.ok || !isProviderSendTurnSupportedImageMimeType(prepared.file.type)) {
      throw new Error(unsupported);
    }
    const image = prepared.file;
    const issue = getProviderAttachmentLimitError([
      ...existing,
      ...next,
      { type: "image", mimeType: image.type, sizeBytes: image.size },
    ]);
    if (issue) throw new Error(issue);
    next.push({
      id: randomUUID(),
      type: "image",
      name: image.name,
      mimeType: image.type,
      sizeBytes: image.size,
      dataUrl: await readFileAsDataUrl(image),
    });
  }
  return next;
}

export function NewTask({
  projects,
  initialProject,
  reply,
  solo,
  initialAgent,
  initialText = "",
  initialChoices,
  inline = false,
  close,
  assigned,
}: {
  projects: readonly EnvironmentProject[];
  initialProject: string;
  reply?: BoardReply;
  solo?: (id: ThreadId) => void;
  initialAgent?: RelayAgent;
  initialText?: string;
  initialChoices?: Choices;
  inline?: boolean;
  close?: () => void;
  assigned: (key: string) => void;
}) {
  const gt = useGT();
  const input = useRef<HTMLTextAreaElement>(null);
  const [selected, setSelected] = useState(initialProject);
  const defaultPrompt = initialAgent ? "@" + initialAgent.name + " " : initialText;
  const [stored, saveDraft] = useLocalStorage(
    "relay.draft.v2." +
      selected +
      "." +
      (solo ? "solo" : (reply?.root ?? (inline ? "home" : "composer"))),
    defaultPrompt,
    Schema.String,
  );
  const [temporary, setTemporary] = useState(defaultPrompt);
  const prompt = inline && !reply?.target ? stored : temporary;
  const setPrompt = inline && !reply?.target ? saveDraft : setTemporary;
  const [comment, setComment] = useState(!!reply && !reply.peers.length && !reply.target);
  const threads = useQuietThreadShells();
  const fileInput = useRef<HTMLInputElement>(null);
  const [images, setImages] = useState<UploadChatImageAttachment[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [choices, change] = useComposerChoices(initialChoices);
  const team = useTeam(selected);
  const paused =
    !solo &&
    !comment &&
    relayMentions(prompt, team.history).find((name) => !team.agents.some((a) => a.name === name));
  const unknown = !solo && !comment && unknownAddress(prompt, team.roster);
  const addressed = relayMentions(prompt, team.agents);
  const count = addressed.length || team.agents.length;
  const lead = boardLead(
    addressed.length ? addressed : team.agents.map((agent) => agent.name),
    team.lead,
  );
  const separate =
    !solo &&
    hasBoard() &&
    !comment &&
    (count > 1 ||
      (!!reply?.peers.length &&
        !reply.peers.some((peer) => peer.name === (addressed[0] ?? team.agents[0]?.name))));
  const [plan, setPlan] = useState(false);
  const [isolated, setIsolated] = useState(false);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const connected = useConnectedEnvironmentIds();
  const primary = usePrimaryEnvironmentId();
  const project =
    projects.find((p) => projectKey(p) === selected) ??
    (!selected ? projects.find((p) => connected.includes(p.environmentId)) : undefined);
  const online = project && connected.includes(project.environmentId);
  const checkout = useAtomValue(
    online && project
      ? chatGitStatusAtom(
          vcsEnvironment.status({
            environmentId: project.environmentId,
            input: { cwd: project.workspaceRoot },
          }),
        )
      : NO_CHAT_GIT_STATUS_ATOM,
  );
  const tools = useComposerTools({
    project,
    choices,
    change,
    prompt,
    edit: setPrompt,
    busy: sending,
    close,
  });
  const { provider, selection, mode, modeAllowed } = tools;
  async function attach(files: File[]) {
    if (busy.current || !files.length) return;
    busy.current = true;
    setPreparing(true);
    setError("");
    try {
      const next = await prepareAttachments(files, images, gt`Unsupported image type`);
      setImages((prev) => [...prev, ...next]);
    } catch (err) {
      setError(err instanceof Error ? err.message : gt`Unsupported image type`);
    }
    busy.current = false;
    setPreparing(false);
  }
  const start = useStartDiscussion();
  const board = usePostBoard();
  const direct = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  async function assign() {
    if (!solo && hasBoard() && project && primary !== project.environmentId) {
      setError(gt`Home requires a local project. Use Messages for a remote conversation.`);
      return;
    }
    if (comment && !solo && hasBoard()) {
      if (busy.current || !project || !prompt.trim()) return;
      busy.current = true;
      setSending(true);
      try {
        await postComment(projectKey(project), prompt, reply);
        setPrompt("");
        setComment(false);
        assigned(projectKey(project));
      } catch {
        setError(gt`Could not send. Your draft is still here.`);
      }
      setSending(false);
      busy.current = false;
      return;
    }
    if (
      busy.current ||
      (!solo && !team.agents.length) ||
      paused ||
      unknown ||
      !project ||
      !online ||
      !provider ||
      !selection ||
      !modeAllowed ||
      !prompt.trim()
    )
      return;
    if (!solo && !hasBoard() && navigator.userAgent.includes("RelayMac/")) {
      setError(gt`SwarmChat unavailable`);
      return;
    }
    busy.current = true;
    setSending(true);
    setError("");
    try {
      if (separate && !checkout?.isRepo) {
        busy.current = false;
        setSending(false);
        setError(gt`Parallel coding needs a Git repository. Mention one agent to use this folder.`);
        return;
      }
      const location: RelayCheckout = {
        projectId: project.id,
        modelSelection: selection,
        runtimeMode: mode,
        branch: isolated || separate ? (checkout?.refName ?? null) : null,
        worktreePath: null,
        interactionMode: plan ? "plan" : "default",
      };
      const task = {
        checkout: location,
        request: prompt,
        attachments: images,
        newWorktreeRoot: isolated || separate ? project.workspaceRoot : undefined,
      };
      const threadId = newThreadId();
      if (!solo && hasBoard()) {
        await board({
          project,
          ...task,
          reply: reply
            ? {
                ...reply,
                keepSettings:
                  !plan &&
                  choices.model === initialChoices?.model &&
                  choices.mode === initialChoices?.mode,
              }
            : undefined,
        });
        setPrompt("");
        setImages([]);
        assigned(projectKey(project));
        busy.current = false;
        setSending(false);
        return;
      }
      const result = solo
        ? await direct({
            environmentId: project.environmentId,
            input: soloTurn({
              ...task,
              threadId,
              messageId: newMessageId(),
              createdAt: new Date().toISOString(),
            }),
          })
        : await start({
            environmentId: project.environmentId,
            ...task,
            room: openDiscussion(
              prompt,
              availablePeers(
                threads.filter(
                  (t) => t.environmentId === project.environmentId && t.projectId === project.id,
                ),
                parseInt(randomUUID().slice(-2), 16) % team.agents.length,
                team.agents,
              ),
              team.agents,
            ),
          });
      if (result._tag === "Failure") {
        const cause = squashAtomCommandFailure(result);
        setError(
          cause instanceof Error
            ? cause.message
            : gt`Could not start this task. Check the provider connection.`,
        );
      } else {
        setPrompt("");
        setImages([]);
        if (solo) solo(threadId);
        else assigned(projectKey(project));
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : gt`Could not start this task. Check the provider connection.`,
      );
    }
    busy.current = false;
    setSending(false);
  }
  const form = (
    <form
      className={styles["relay-composer"]}
      onSubmit={(e) => {
        e.preventDefault();
        void assign();
      }}
    >
      <div className="min-w-0" inert={sending} aria-busy={sending}>
        {!inline && (
          <div className={styles["dialog-project"]}>
            <T>Repository</T>
            <Select
              value={project ? projectKey(project) : null}
              items={projects.map((p) => ({ value: projectKey(p), label: p.title }))}
              onValueChange={(key) => {
                if (!key) return;
                setSelected(key);
                change({});
                setIsolated(false);
              }}
            >
              <SelectTrigger className="min-w-0 flex-1" aria-label={gt`Repository`}>
                <SelectValue placeholder={gt`Choose a repository`} />
              </SelectTrigger>
              <SelectPopup>
                {projects.map((p) => (
                  <SelectItem key={projectKey(p)} value={projectKey(p)}>
                    <span className="font-medium">{p.title}</span>
                    <span className="ms-2 text-muted-foreground">{p.workspaceRoot}</span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        )}
        <TeamContext value={team}>
          <ComposerSurface.Shell contextRow>
            <ComposerSurface.Host>
              <div className={composerMainSurfaceClassName(styles["composer-box"])}>
                <MentionInput
                  ref={input}
                  mentions={!solo}
                  aria-label={
                    solo ? gt`Message` : reply ? gt`Reply on Home` : gt`Task instructions`
                  }
                  value={prompt}
                  required
                  rows={inline ? 2 : 4}
                  placeholder={
                    comment
                      ? gt`Post a comment without starting work`
                      : solo
                        ? gt`Ask anything`
                        : gt`Ask the team or @mention an agent`
                  }
                  onValue={setPrompt}
                  onPaste={(e) => {
                    if (!comment && e.clipboardData.files.length) {
                      e.preventDefault();
                      void attach(Array.from(e.clipboardData.files));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!e.shiftKey && e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void assign();
                    }
                  }}
                />
                {images.length > 0 && (
                  <div className={styles["images"]}>
                    {images.map((img) => (
                      <button
                        type="button"
                        key={img.id}
                        aria-description={img.name}
                        aria-label={gt`Remove attachment`}
                        onClick={() => setImages((items) => items.filter((item) => item !== img))}
                      >
                        <img src={img.dataUrl} alt={img.name} />
                        <X size={14} />
                      </button>
                    ))}
                  </div>
                )}
                <footer>
                  {!solo && hasBoard() && (
                    <ComposerControl
                      aria-pressed={comment}
                      disabled={!!images.length}
                      onClick={() => {
                        setComment(!comment);
                        setError("");
                      }}
                    >
                      {comment ? <T>Comment</T> : <T>Task</T>}
                    </ComposerControl>
                  )}
                  {!comment && (
                    <>
                      <input
                        hidden
                        type="file"
                        ref={fileInput}
                        accept="image/png,image/jpeg,image/gif,image/webp,image/heic"
                        multiple
                        onChange={(e) => {
                          void attach(Array.from(e.target.files ?? []));
                          e.target.value = "";
                        }}
                      />
                      <ComposerControl
                        disabled={preparing}
                        aria-label={gt`Attach images`}
                        onClick={() => fileInput.current?.click()}
                      >
                        <Paperclip />
                      </ComposerControl>
                      <Menu
                        onOpenChange={(open) => {
                          if (open) tools.workspace.refresh();
                        }}
                      >
                        <MenuTrigger render={<ComposerControl aria-label={gt`Skills and tools`} />}>
                          <Wrench />
                        </MenuTrigger>
                        <MenuPopup align="start" className="max-h-72 overflow-auto">
                          {tools.skills.map((skill) => (
                            <MenuItem
                              key={skill.path + skill.name}
                              onClick={() => {
                                setPrompt(
                                  (value) =>
                                    value +
                                    (value && !value.endsWith(" ") ? " " : "") +
                                    (skill.userInvocationOnly ? "/" : "$") +
                                    skill.name +
                                    " ",
                                );
                                requestAnimationFrame(() => input.current?.focus());
                              }}
                            >
                              <Wrench />
                              {(skill.userInvocationOnly ? "/" : "$") + skill.name}
                            </MenuItem>
                          ))}
                          {tools.skills.length > 0 && <MenuSeparator />}
                          <MenuItem render={<Link to="/settings/tools" onClick={close} />}>
                            <Blocks />
                            <T>Manage tools</T>
                          </MenuItem>
                          <MenuItem onClick={tools.setup}>
                            <T>Manage providers</T>
                          </MenuItem>
                        </MenuPopup>
                      </Menu>
                      <ComposerControl aria-pressed={plan} onClick={() => setPlan(!plan)}>
                        <ListChecks />
                        <T>Plan</T>
                      </ComposerControl>
                    </>
                  )}
                  <div className="flex-1" />
                  {!comment && online && tools.picker}
                  {comment ? (
                    <Button type="submit" disabled={!prompt.trim()} size="sm">
                      <T>Post</T>
                    </Button>
                  ) : project ? (
                    <ComposerPrimaryActions
                      compact={false}
                      canOperateThread={!!online}
                      pendingAction={null}
                      isRunning={false}
                      canInterrupt={false}
                      isSendBusy={sending}
                      isSendHeld={preparing}
                      sendDisabledReason={
                        !modeAllowed ? gt`Choose an available permission mode.` : null
                      }
                      isEnvironmentUnavailable={!online}
                      isPreparingWorktree={false}
                      hasSendableContent={
                        !!prompt.trim() &&
                        !!selection &&
                        !preparing &&
                        (!!solo || !!team.agents.length) &&
                        !paused &&
                        !unknown
                      }
                      hideCompactToggle
                      onPreviousPendingQuestion={() => {}}
                      onInterrupt={() => {}}
                    />
                  ) : (
                    <Button
                      size="sm-pill"
                      type="button"
                      onClick={() => {
                        close?.();
                        openCommandPalette({ open: "add-project" });
                      }}
                    >
                      <T>Add repository</T>
                    </Button>
                  )}
                </footer>
              </div>
            </ComposerSurface.Host>
            {!comment && (
              <ComposerSurface.ContextStrip className={styles["task-options"]}>
                {project && !project.isScratch && (
                  <>
                    {separate || !!reply?.peers.length ? (
                      <span className="truncate text-xs text-muted-foreground">
                        {count === 1 ? gt`Agent checkout` : gt`Separate worktrees`}
                      </span>
                    ) : (
                      <BranchToolbarEnvModeSelector
                        envLocked={false}
                        effectiveEnvMode={isolated ? "worktree" : "local"}
                        activeWorktreePath={null}
                        onEnvModeChange={(env) => setIsolated(env === "worktree")}
                      />
                    )}
                    {checkout?.refName && (
                      <span className="flex min-w-0 items-center gap-1.5">
                        <GitBranch size={13} className="shrink-0" />
                        <span className="truncate">{checkout.refName}</span>
                      </span>
                    )}
                  </>
                )}
                <div className="flex-1" />
                {!solo && hasBoard() && project && (
                  <span className="truncate text-xs text-muted-foreground">
                    {unknown
                      ? ""
                      : addressed.length
                        ? addressed.join(", ")
                        : gt`${{ count }} agents`}
                    {!unknown && lead && <> · {gt`${{ name: lead }} leads`}</>}
                  </span>
                )}
                {online && tools.permissions}
              </ComposerSurface.ContextStrip>
            )}
          </ComposerSurface.Shell>
        </TeamContext>
        {unknown && (
          <p role="alert">{gt`Unknown agent @${{ name: unknown }}. Check the mention before sending.`}</p>
        )}
        {project && !comment && !solo && (!team.agents.length || paused) && (
          <p role="alert">
            <T>Enable this agent or choose an available agent in Agents.</T>
          </p>
        )}
        {!comment && online && (!provider || provider.instanceId === "devReplay") && (
          <p>
            <Link to="/settings/providers" onClick={close}>
              {provider ? gt`Replay is for testing only.` : gt`Set up a provider`}
            </Link>
          </p>
        )}
        {!comment && online && provider && !modeAllowed && (
          <p role="alert">
            <T>Choose an available permission mode.</T>
          </p>
        )}
        {project && !online && (
          <p role="alert">
            <T>Reconnect to this machine to assign work.</T>
          </p>
        )}
        {error && (
          <p className={styles["relay-error"]} role="alert">
            {error}
          </p>
        )}
      </div>
    </form>
  );
  if (inline) return form;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) close?.();
      }}
    >
      <DialogPopup initialFocus={input} className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>New task</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className={styles["relay-dialog"]}>{form}</div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
