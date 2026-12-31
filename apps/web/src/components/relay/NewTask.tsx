import { isRuntimeModeAbove } from "@t3tools/contracts/providerPolicy";
import { useRunLabels } from "./RunLabels";
import { useAtomValue } from "@effect/atom-react";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../../state/vcs";
import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { ChevronDown, GitBranch, Paperclip, X, ListChecks, Wrench, Blocks } from "lucide-react";
import {
  type RelayAgent,
  availablePeers,
  boardLead,
  distributeModels,
  feedStatus,
  boardRecipients,
  resolveSwarmAddress,
  swarmHandle,
  maxSwarmSize,
  swarmSizes,
  soloTurn,
  type RelayCheckout,
  openDiscussion,
  relayMentions,
  unknownAddress,
} from "@t3tools/client-runtime/relay-feed";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ComposerControl } from "../chat/ComposerControl";
import { useWorktreeRepositoryChoices } from "../../hooks/useWorktreeRepositoryChoices";
import { resolveWorktreeRepositorySelection } from "@t3tools/client-runtime/state/thread-repositories";
import { MenuCheckboxItem } from "../ui/menu";
import { TeamContext, useTeam, liveRooms } from "./roster";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import { BranchToolbarEnvModeSelector } from "../BranchToolbarEnvModeSelector";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuPopup, MenuItem, MenuTrigger, MenuSeparator } from "../ui/menu";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { Input } from "../ui/input";
import { type Choices, useComposerTools } from "./ComposerTools";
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

function TaskSize({
  count,
  available,
  choose,
}: {
  count: number;
  available: number;
  choose: (size: number) => void;
}) {
  const gt = useGT();
  const [open, toggle] = useState(false);
  const [value, setValue] = useState("");
  const max = Math.min(maxSwarmSize, available);
  const valid = Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= max;
  function pick(size: number) {
    choose(size);
    toggle(false);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setValue(String(count));
        toggle(next);
      }}
    >
      <PopoverTrigger
        render={<Button variant="ghost" size="xs" aria-label={gt`Agents for this task`} />}
      >
        {count === 1 ? gt`1 agent` : gt`${{ count }} agents`} <ChevronDown />
      </PopoverTrigger>
      <PopoverPopup align="end" side="top" width="sm" padding="compact">
        <div className="flex flex-col gap-2">
          <div className="text-xs text-muted-foreground">{gt`Agents for this task`}</div>
          <div className="grid grid-cols-4 gap-1">
            {[...new Set([...swarmSizes.filter((n) => n <= max), max])].map((n) => (
              <Button
                key={n}
                size="sm"
                variant={n === count ? "secondary" : "outline"}
                aria-pressed={n === count}
                onClick={() => pick(n)}
              >
                {n}
              </Button>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              type="number"
              min={1}
              max={max}
              aria-label={gt`Custom agent count`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (valid) pick(Number(value));
                }
              }}
            />
            <Button
              size="sm"
              disabled={!valid}
              onClick={() => pick(Number(value))}
            >{gt`Apply`}</Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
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
  space = "",
  reply,
  solo,
  initialAgent,
  initialText = "",
  initialChoices,
  startAsTask = false,
  inline = false,
  close,
  assigned,
}: {
  projects: readonly EnvironmentProject[];
  initialProject: string;
  space?: string;
  reply?: BoardReply;
  solo?: (id: ThreadId) => void;
  initialAgent?: RelayAgent;
  initialText?: string;
  initialChoices?: Choices;
  startAsTask?: boolean;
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
      (space ? "." + space : "") +
      "." +
      (solo ? "solo" : (reply?.root ?? (inline ? "home" : "composer"))),
    defaultPrompt,
    Schema.String,
  );
  const [temporary, setTemporary] = useState(defaultPrompt);
  const prompt = inline && !reply?.target ? stored : temporary;
  const setPrompt = inline && !reply?.target ? saveDraft : setTemporary;
  const [commentSelected, setComment] = useState(!!reply && !reply.target && !startAsTask);
  const comment = commentSelected || !!reply?.commentOnly;
  const threads = useQuietThreadShells();
  const fileInput = useRef<HTMLInputElement>(null);
  const [images, setImages] = useState<UploadChatImageAttachment[]>([]);
  const [preparing, setPreparing] = useState(false);
  const selectedRoom = reply?.space ?? (selected === initialProject ? space : "");
  const projectTeam = useTeam(selected, selectedRoom);
  const rooms = liveRooms(projectTeam.rooms);
  const route = resolveSwarmAddress(solo || comment ? "" : prompt, rooms, selectedRoom, !!reply);
  const team = useTeam(selected, route.id);
  const scope = selected + "/" + route.id;
  const [custom, setCustom] = useState<{ scope: string; values: Choices }>({
    scope,
    values: initialChoices ?? {},
  });
  const overrides = custom.scope === scope ? custom.values : {};
  const change = (values: Choices) => setCustom({ scope, values });
  const choices: Choices = {
    ...(!solo && team.room.model ? { model: team.room.model } : {}),
    ...(!solo && team.room.mode ? { mode: team.room.mode } : {}),
    ...overrides,
  };
  const aliases = projectTeam.rooms
    .filter((r) => r.id && !r.archived && !r.paused && (!reply || r.id === selectedRoom))
    .map((r) => ({
      name: r.name.replace(/\s+/g, "_"),
      handle: swarmHandle(r.name),
      color: "#76c4ff",
    }));
  const suggestions = reply
    ? team.agents
    : rooms.flatMap((r) => r.members.filter((m) => r.agents.includes(m.name)));
  const paused =
    !solo &&
    !comment &&
    relayMentions(prompt, team.history).find((name) => !team.agents.some((a) => a.name === name));
  const unknown = !solo && !comment && unknownAddress(prompt, [...team.roster, ...aliases]);
  const addressed = relayMentions(prompt, team.agents);
  const [override, setOverride] = useState<{ repo: string; count: number } | null>(null);
  const returning = reply?.peers.map((peer) => peer.name) ?? [];
  const size =
    override?.repo === scope
      ? override.count
      : returning.filter((name) => team.agents.some((p) => p.name === name)).length ||
        team.taskSize;
  const invited = boardRecipients(
    prompt,
    team.agents,
    size,
    team.lead,
    returning,
    route.handle,
    team.cursor,
  );
  const count = invited.length;
  const lead = boardLead(invited, team.lead);
  const separate =
    !solo &&
    hasBoard() &&
    !comment &&
    (count > 1 ||
      (!!reply?.peers.length &&
        !reply.peers.some(
          (peer) =>
            peer.name === invited[0] &&
            threads.some((t) => t.id === peer.threadId && t.worktreePath && !t.archivedAt),
        )));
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
  const tracked = useWorktreeRepositoryChoices(project ?? null, { revalidateOnReturn: true });
  const [picked, setPicked] = useState<{ scope: string; paths: string[] } | null>(null);
  const preset = reply?.repositories ?? (!solo ? team.room.folders : undefined);
  const candidates =
    tracked.choices?.filter((c) => !preset || preset.includes(c.repositoryPath)) ?? null;
  const chosen = picked?.scope === scope ? picked.paths : preset;
  const selectionOfRepos = resolveWorktreeRepositorySelection({ choices: candidates, chosen });
  const paths = selectionOfRepos.selected;
  const repositories = candidates?.length ? paths : undefined;
  const requiresSelection = !!candidates?.length && !paths.length;
  const sharedPlan =
    separate &&
    plan &&
    (!checkout?.isRepo || !checkout.headSha) &&
    tracked.choices !== null &&
    !candidates?.length;
  const worktree = !sharedPlan && (isolated || separate || !!(preset && repositories?.length));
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
  const runLabels = useRunLabels();
  const capped = team.agents.filter(
    (agent) => invited.includes(agent.name) && agent.mode && isRuntimeModeAbove(mode, agent.mode),
  );
  const [balance, setBalance] = useLocalStorage("relay.mixed.v1." + scope, true, Schema.Boolean);
  const canMix =
    !solo &&
    hasBoard() &&
    !reply &&
    count > 1 &&
    tools.connected.length === 2 &&
    tools.available.length > 0 &&
    tools.connected.some((m) => m.instanceId === selection?.instanceId);
  const mixed = canMix && balance;
  const load = threads
    .filter((t) => t.environmentId === project?.environmentId && feedStatus(t) === "working")
    .map((t) => t.modelSelection.instanceId);
  const gpt = mixed
    ? distributeModels(invited, tools.available, load).filter(
        (m) => m.instanceId === tools.connected[0]?.instanceId,
      ).length
    : 0;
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
    if (!solo && route.conflict) {
      setError(gt`Mention one swarm at a time.`);
      return;
    }
    if (!solo && team.room.archived) {
      setError(gt`Swarm paused`);
      return;
    }
    if (!solo && hasBoard() && project && primary !== project.environmentId) {
      setError(gt`Home requires a local project. Use Messages for a remote conversation.`);
      return;
    }
    if (comment && !solo) {
      if (!hasBoard()) {
        setError(gt`SwarmChat unavailable`);
        return;
      }
      if (busy.current || !project || !prompt.trim()) return;
      busy.current = true;
      setSending(true);
      try {
        await postComment(projectKey(project), prompt, reply, route.id);
        setPrompt("");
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
    if (!solo && !hasBoard() && (route.id || navigator.userAgent.includes("RelayMac/"))) {
      setError(gt`SwarmChat unavailable`);
      return;
    }
    busy.current = true;
    setSending(true);
    setError("");
    try {
      if (
        worktree &&
        (requiresSelection ||
          tracked.choices === null ||
          (!!preset && !!tracked.choices?.length && !paths.length && !checkout?.isRepo))
      ) {
        setError(gt`Choose repositories`);
        busy.current = false;
        setSending(false);
        return;
      }
      if (worktree && (!checkout?.isRepo || !checkout.headSha) && !repositories?.length) {
        busy.current = false;
        setSending(false);
        setError(
          gt`Parallel edits need a Git repository with a first commit. Choose Plan to inspect the files without editing.`,
        );
        return;
      }
      const location: RelayCheckout = {
        projectId: project.id,
        modelSelection: selection,
        runtimeMode: mode,
        branch: worktree ? (checkout?.refName ?? null) : null,
        worktreePath: null,
        interactionMode: plan ? "plan" : "default",
      };
      const task = {
        checkout: location,
        request: prompt,
        attachments: images,
        newWorktreeRoot: worktree ? project.workspaceRoot : undefined,
        repositories: worktree ? repositories : undefined,
      };
      const threadId = newThreadId();
      if (!solo && hasBoard()) {
        await board({
          project,
          ...task,
          size,
          pool: mixed ? tools.available : undefined,
          load,
          space: route.id,
          sharedPlan,
          reply: reply
            ? {
                ...reply,
                keepSettings: !overrides.model,
              }
            : undefined,
        });
        setOverride(null);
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
            <T>Project</T>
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
              <SelectTrigger className="min-w-0 flex-1" aria-label={gt`Project`}>
                <SelectValue placeholder={gt`Choose a project`} />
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
                  autoFocus={startAsTask}
                  mentions={!solo}
                  suggestions={[...aliases, ...suggestions]}
                  aria-label={
                    solo ? gt`Message` : reply ? gt`Reply on Home` : gt`Task instructions`
                  }
                  value={prompt}
                  required
                  rows={inline ? 2 : 4}
                  placeholder={
                    comment
                      ? gt`Post a comment without starting work`
                      : reply && !reply.target
                        ? gt`What should the team do next?`
                        : solo
                          ? gt`Ask anything`
                          : team.room.id
                            ? gt`Message ${{ name: team.room.name }}`
                            : team.agents.length === 1 && team.rooms.length === 1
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
                      title={
                        comment
                          ? gt`Switch to task to start work`
                          : gt`Switch to comment without starting work`
                      }
                      aria-pressed={comment}
                      disabled={!!images.length || !!reply?.commentOnly}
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
                  {!comment && online && canMix && (
                    <Button
                      type="button"
                      size="xs"
                      variant={mixed ? "secondary" : "ghost"}
                      aria-pressed={mixed}
                      onClick={() => setBalance(!balance)}
                      title={gt`GPT-6.3 Astra High + Opus 5.6 High`}
                    >
                      {mixed ? (
                        <>
                          <span className="size-1.5 rounded-full bg-primary" />
                          {gpt} GPT <span className="size-1.5 rounded-full bg-warning" />
                          {count - gpt} <T>Opus</T> · <T>High</T>
                        </>
                      ) : (
                        <T>Auto mix</T>
                      )}
                    </Button>
                  )}
                  {!comment && online && !mixed && tools.picker}
                  {comment ? (
                    <Button type="submit" disabled={sending || !prompt.trim()} size="sm">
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
                        !unknown &&
                        (!!solo || !route.conflict)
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
                    {worktree && !!candidates?.length && !reply?.peers.length && (
                      <Menu
                        onOpenChange={(v) => {
                          if (v) tracked.refresh();
                        }}
                      >
                        <MenuTrigger
                          render={
                            <ComposerControl size="xs" aria-label={gt`Choose repositories`} />
                          }
                        >
                          {selectionOfRepos.label}
                          <ChevronDown />
                        </MenuTrigger>
                        <MenuPopup className="max-h-64 overflow-auto">
                          {candidates.map((c) => (
                            <MenuCheckboxItem
                              key={c.repositoryPath}
                              checked={paths.includes(c.repositoryPath)}
                              onCheckedChange={(v) =>
                                setPicked({
                                  scope,
                                  paths: v
                                    ? [...paths, c.repositoryPath]
                                    : paths.filter((p) => p !== c.repositoryPath),
                                })
                              }
                            >
                              {c.relativePath ?? c.name}
                            </MenuCheckboxItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    )}
                    {separate || !!reply?.peers.length || !!(worktree && preset) ? (
                      <span className="truncate text-xs text-muted-foreground">
                        {sharedPlan
                          ? gt`Shared folder`
                          : count === 1
                            ? gt`Agent checkout`
                            : gt`Separate worktrees`}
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
                {!solo && hasBoard() && project && !unknown && count > 0 && (
                  <span className="flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground">
                    {team.rooms.length > 1 && (
                      <span className="truncate">
                        {team.room.id ? team.room.name : gt`General`} ·{" "}
                      </span>
                    )}
                    {addressed.length ? (
                      <span className="truncate">{addressed.join(", ")}</span>
                    ) : (
                      <TaskSize
                        count={count}
                        available={team.agents.length}
                        choose={(n) => setOverride({ repo: scope, count: n })}
                      />
                    )}
                    {lead && <span className="truncate">· {gt`${{ name: lead }} leads`}</span>}
                    {count > team.parallel && (
                      <span className="shrink-0">· {gt`${{ count: team.parallel }} at once`}</span>
                    )}
                  </span>
                )}
                {online && tools.permissions}
              </ComposerSurface.ContextStrip>
            )}
          </ComposerSurface.Shell>
        </TeamContext>
        {!solo && hasBoard() && project && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pt-1 text-xs text-muted-foreground">
            <span>{team.room.id ? team.room.name : gt`General`}</span>
            {comment ? (
              <span>
                · <T>Public comment · No new runs</T>
              </span>
            ) : (
              <details className="min-w-0">
                <summary className="cursor-pointer truncate">
                  {" "}
                  {reply ? gt`Start or steer` : gt`Invited`} · {invited.slice(0, 3).join(", ")}{" "}
                  {count > 3 ? "+" + (count - 3) : ""}
                </summary>
                <div className="max-h-32 overflow-auto py-1">
                  {invited.map((name) => {
                    const a = team.agents.find((agent) => agent.name === name);
                    return (
                      <div key={name}>
                        {name} · {a?.model?.model ?? (mixed ? gt`Auto mix` : selection?.model)} ·{" "}
                        {runLabels.mode(
                          a?.mode && isRuntimeModeAbove(mode, a.mode) ? a.mode : mode,
                        )}
                        {a?.maxRuns ? " · " + a.maxRuns : ""}
                      </div>
                    );
                  })}

                  {reply && (
                    <p>
                      <T>Sending as a task can start new provider runs.</T>
                    </p>
                  )}
                </div>
              </details>
            )}
            {!comment && modeAllowed && mode !== (team.room.mode ?? "approval-required") && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => team.defaultAccess(mode)}
              >
                {gt`Use ${{ access: runLabels.mode(mode) }} as swarm default`}
              </Button>
            )}
            {!comment && capped.length > 0 && (
              <span className="basis-full text-warning">
                {gt`Agent limits apply`} ·{" "}
                {capped.map((a) => a.name + " (" + runLabels.mode(a.mode) + ")").join(", ")}
              </span>
            )}
            {reply?.commentOnly && (
              <span className="text-warning">
                <T>Retry the plan in Goals.</T>
              </span>
            )}
          </div>
        )}
        {!solo && route.conflict && (
          <p role="alert">
            <T>Mention one swarm at a time.</T>
          </p>
        )}
        {unknown && !route.conflict && (
          <p role="alert">{gt`Unknown agent @${{ name: unknown }}. Check the mention before sending.`}</p>
        )}
        {project && !solo && team.frozen && (
          <p role="alert">
            <T>Swarm paused</T>
            {team.room.id === route.id && !team.room.archived && (
              <Button type="button" size="xs" variant="ghost" onClick={() => team.freeze(false)}>
                <T>Resume assignments</T>
              </Button>
            )}
          </p>
        )}
        {project && !comment && !solo && !team.frozen && (!team.agents.length || paused) && (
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
