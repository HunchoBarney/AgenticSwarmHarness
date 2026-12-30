import { useAtomValue } from "@effect/atom-react";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../../state/vcs";
import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { useRef, useEffect, useState } from "react";
import { ChevronDown, GitBranch, Paperclip, X } from "lucide-react";
import {
  type RelayAgent,
  relayAgents,
  taskTitle,
  taskPrompt,
} from "@t3tools/client-runtime/relay-feed";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  isProviderSendTurnSupportedImageMimeType,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type UploadChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import { prepareImageForAttachment, readFileAsDataUrl } from "../../lib/imageCompression";
import { Button } from "../ui/button";
import { projectKey } from "./project";
import { openCommandPalette } from "../../commandPaletteBus";
import { newMessageId, newThreadId, randomUUID } from "../../lib/utils";
import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
  getDefaultProviderInstanceModel,
} from "../../providerInstances";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useConnectedEnvironmentIds,
} from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Avatar } from "./Identity";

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
  initialAgent,
  inline = false,
  close,
  assigned,
}: {
  projects: readonly EnvironmentProject[];
  initialProject: string;
  initialAgent: RelayAgent;
  inline?: boolean;
  close?: () => void;
  assigned: (key: string) => void;
}) {
  const gt = useGT();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- enter the browser modal layer on mount and return focus when unmounted.
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    input.current?.focus();
    return () => node.close();
  }, []);
  const [prompt, setPrompt] = useState("");
  const [selectedAgent, setAgent] = useState<RelayAgent | null>(null);
  const agent = selectedAgent ?? initialAgent;
  const fileInput = useRef<HTMLInputElement>(null);
  const [images, setImages] = useState<UploadChatImageAttachment[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [selected, setSelected] = useState(initialProject);
  const [instance, setInstance] = useState("");
  const [model, setModel] = useState("");
  const [isolated, setIsolated] = useState(false);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const connected = useConnectedEnvironmentIds();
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
  const all = useEnvironmentProvidersIgnoringCheckedAt();
  const providers = project
    ? resolveProvidersForCwd(all.get(project.environmentId) ?? [], project.workspaceRoot)
    : [];
  const ready = deriveProviderInstanceEntries(providers).filter(
    (p) =>
      isProviderInstancePickerReady(p) &&
      p.models.length &&
      p.snapshot.auth.status !== "unauthenticated",
  );
  const provider =
    ready.find((p) => p.instanceId === instance) ??
    (!instance
      ? (ready.find((p) => p.instanceId === project?.defaultModelSelection?.instanceId) ??
        ready.find((p) => p.driverKind === "codex") ??
        ready.find((p) => p.instanceId !== "devReplay") ??
        ready[0])
      : undefined);
  const preferred =
    provider && project?.defaultModelSelection?.instanceId === provider.instanceId
      ? project.defaultModelSelection.model
      : null;
  const activeModel =
    provider?.models.find((m) => m.slug === (model || preferred))?.slug ??
    (!model && provider
      ? getDefaultProviderInstanceModel(providers, provider.instanceId)
      : undefined);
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
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  async function assign() {
    if (busy.current || !project || !online || !provider || !activeModel || !prompt.trim()) return;
    busy.current = true;
    setSending(true);
    setError("");
    try {
      const modelSelection = { instanceId: provider.instanceId, model: activeModel };
      const runtimeMode = "approval-required" as const;
      const interactionMode = "default" as const;
      const createdAt = new Date().toISOString();
      const result = await start({
        environmentId: project.environmentId,
        input: {
          threadId: newThreadId(),
          runtimeMode,
          interactionMode,
          modelSelection,
          createdAt,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: taskPrompt(agent, prompt),
            attachments: images,
          },
          bootstrap: {
            createThread: {
              projectId: project.id,
              title: taskTitle(agent, prompt),
              runtimeMode,
              interactionMode,
              modelSelection,
              branch: null,
              worktreePath: null,
              createdAt,
            },
            ...(isolated
              ? { prepareWorktree: { projectCwd: project.workspaceRoot, requireWorktree: true } }
              : {}),
          },
        },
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
        assigned(projectKey(project));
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
      {!inline && (
        <header>
          <h2 id="task-heading">
            <T>New task</T>
          </h2>
          <Button
            size="icon-sm"
            variant="ghost"
            type="button"
            aria-label={gt`Close`}
            disabled={sending}
            onClick={close}
          >
            <X />
          </Button>
        </header>
      )}
      <fieldset disabled={sending}>
        {!inline && (
          <label className={styles["dialog-project"]}>
            <T>Repository</T>
            <select
              value={project ? projectKey(project) : ""}
              onChange={(e) => {
                setSelected(e.target.value);
                setInstance("");
                setModel("");
                setIsolated(false);
              }}
            >
              {!project && (
                <option value="">
                  <T>Choose a repository</T>
                </option>
              )}
              {projects.map((p) => (
                <option key={projectKey(p)} value={projectKey(p)}>
                  {p.title} · {p.workspaceRoot}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className={styles["composer-box"]}>
          <textarea
            ref={input}
            aria-label={gt`Task instructions`}
            value={prompt}
            required
            rows={inline ? 2 : 4}
            placeholder={gt`What should ${{ name: agent.name }} work on?`}
            onChange={(e) => setPrompt(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                void attach(Array.from(e.clipboardData.files));
              }
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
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
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              disabled={preparing}
              aria-label={gt`Attach images`}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip className="size-4" />
            </Button>
            <label className={styles["choice"]}>
              <Avatar agent={agent} size={20} />
              <span>{agent.name}</span>
              <ChevronDown size={12} />
              <select
                aria-label={gt`Agent`}
                value={agent.handle}
                onChange={(e) =>
                  setAgent(relayAgents.find((a) => a.handle === e.target.value) ?? initialAgent)
                }
              >
                {relayAgents.map((a) => (
                  <option key={a.handle} value={a.handle}>
                    {a.name} · @{a.handle}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex-1" />
            {online && ready.length > 0 && (
              <>
                <label className={styles["choice"]}>
                  <span>{provider?.displayName ?? gt`Provider`}</span>
                  <ChevronDown size={12} />
                  <select
                    value={provider?.instanceId ?? ""}
                    aria-label={gt`Provider`}
                    onChange={(e) => {
                      setInstance(e.target.value);
                      setModel("");
                    }}
                  >
                    {!provider && (
                      <option value="">
                        <T>Choose provider</T>
                      </option>
                    )}
                    {ready.map((p) => (
                      <option key={p.instanceId} value={p.instanceId}>
                        {p.displayName}
                      </option>
                    ))}
                  </select>
                </label>
                {provider && (
                  <label className={styles["choice"]}>
                    <span>
                      {provider.models.find((m) => m.slug === activeModel)?.name ??
                        gt`Choose model`}
                    </span>
                    <ChevronDown size={12} />
                    <select
                      value={activeModel ?? ""}
                      aria-label={gt`Model`}
                      onChange={(e) => setModel(e.target.value)}
                    >
                      {!activeModel && (
                        <option value="">
                          <T>Choose model</T>
                        </option>
                      )}
                      {provider.models.map((m) => (
                        <option key={m.slug} value={m.slug}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {project ? (
              <Button
                type="submit"
                size="sm-pill"
                disabled={
                  !online || !prompt.trim() || !provider || !activeModel || sending || preparing
                }
              >
                {sending ? gt`Assigning…` : inline ? gt`Post` : gt`Assign task`}
              </Button>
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
        <div className={styles["task-options"]}>
          {project && !project.isScratch && (
            <label className={styles["choice"]}>
              <GitBranch size={13} />
              <span>
                {isolated ? gt`New worktree` : gt`Current checkout`}
                {!isolated && checkout?.refName && " · " + checkout.refName}
              </span>
              <ChevronDown size={12} />
              <select
                aria-label={gt`Use a separate worktree`}
                value={isolated ? "worktree" : "current"}
                onChange={(e) => setIsolated(e.target.value === "worktree")}
              >
                <option value="current">{gt`Current checkout`}</option>
                <option value="worktree">{gt`New worktree`}</option>
              </select>
            </label>
          )}
          {online && (!provider || provider.instanceId === "devReplay") ? (
            <Link to="/settings/providers" onClick={close}>
              {provider ? gt`Replay is for testing only.` : gt`Set up a provider`}
            </Link>
          ) : (
            <span>
              <T>Supervised mode</T>
            </span>
          )}
        </div>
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
      </fieldset>
    </form>
  );
  if (inline) return form;
  return (
    <dialog
      className={styles["relay-dialog"]}
      ref={dialog}
      aria-labelledby="task-heading"
      onCancel={(e) => {
        e.preventDefault();
        if (!sending) close?.();
      }}
      onClick={(e) => {
        if (e.target === dialog.current && !sending && !prompt && !images.length) close?.();
      }}
    >
      {form}
    </dialog>
  );
}
