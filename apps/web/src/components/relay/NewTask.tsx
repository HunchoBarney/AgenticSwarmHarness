import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { useRef, useEffect, useState } from "react";
import { Check, ChevronDown, FolderPlus, GitBranch, X } from "lucide-react";
import {
  type RelayAgent,
  relayAgents,
  taskTitle,
  taskPrompt,
} from "@t3tools/client-runtime/relay-feed";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import { openCommandPalette } from "../../commandPaletteBus";
import { newMessageId, newThreadId } from "../../lib/utils";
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

export function projectKey(project: EnvironmentProject) {
  return scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });
}

export function NewTask({
  projects,
  initialProject,
  initialAgent,
  close,
  assigned,
}: {
  projects: readonly EnvironmentProject[];
  initialProject: string;
  initialAgent: RelayAgent;
  close: () => void;
  assigned: () => void;
}) {
  const gt = useGT();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- enter the browser modal layer on mount and return focus when unmounted.
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    input.current?.focus();
    return () => node.close();
  }, []);
  const [prompt, setPrompt] = useState("");
  const [agent, setAgent] = useState(initialAgent);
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
            attachments: [],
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
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      assigned();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : gt`Could not start this task. Check the provider connection.`,
      );
    } finally {
      busy.current = false;
      setSending(false);
    }
  }
  return (
    <dialog
      className={styles["relay-dialog"]}
      ref={dialog}
      aria-labelledby="task-heading"
      onCancel={(e) => {
        e.preventDefault();
        if (!sending) close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current && !sending && !prompt) close();
      }}
    >
      <form
        className={styles["relay-composer"]}
        onSubmit={(e) => {
          e.preventDefault();
          void assign();
        }}
      >
        <header>
          <h2 id="task-heading">
            <T>New task</T>
          </h2>
          <button type="button" aria-label={gt`Close`} disabled={sending} onClick={close}>
            <X size={21} />
          </button>
        </header>
        <fieldset disabled={sending}>
          <div className={styles["role-list"]}>
            {relayAgents.map((item) => (
              <button
                key={item.handle}
                className={styles["role-choice"]}
                aria-description={item.role}
                type="button"
                aria-pressed={agent === item}
                onClick={() => setAgent(item)}
              >
                <Avatar agent={item} size={39} />
                {item.name}
              </button>
            ))}
          </div>
          <textarea
            ref={input}
            aria-label={gt`Task instructions`}
            value={prompt}
            required
            rows={4}
            placeholder={gt`What should ${{ name: agent.name }} work on?`}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void assign();
              }
            }}
          />
          <div className={styles["repo-control"]}>
            <label>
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
              <ChevronDown />
            </label>
            <button
              type="button"
              className={styles["folder-add"]}

              aria-label={gt`Add project`}
              onClick={() => {
                close();
                openCommandPalette({ open: "add-project" });
              }}
            >
              <FolderPlus size={20} />
            </button>
          </div>
          {online && ready.length > 0 && (
            <div className={styles["model-controls"]}>
              <label>
                <T>Provider</T>
                <select
                  value={provider?.instanceId ?? ""}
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
                <ChevronDown />
              </label>
              <label>
                <T>Model</T>
                <select value={activeModel ?? ""} onChange={(e) => setModel(e.target.value)}>
                  {!activeModel && (
                    <option value="">
                      <T>Choose model</T>
                    </option>
                  )}
                  {provider?.models.map((m) => (
                    <option key={m.slug} value={m.slug}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <ChevronDown />
              </label>
            </div>
          )}
          {project && !online && (
            <p role="alert">
              <T>Reconnect to this machine to assign work.</T>
            </p>
          )}
          {online && !provider && (
            <p role="status">
              <T>Choose a connected provider.</T>{" "}
              <Link to="/settings/providers">
                <T>Set up a provider</T>
              </Link>
            </p>
          )}
          {provider?.instanceId === "devReplay" && (
            <p role="status">
              <T>Replay is for testing only.</T>{" "}
              <Link to="/settings/providers">
                <T>Connect a coding agent</T>
              </Link>
            </p>
          )}
          {project && !project.isScratch && (
            <label className={styles["isolate"]}>
              <input
                type="checkbox"
                checked={isolated}
                onChange={(e) => setIsolated(e.target.checked)}
              />
              <GitBranch size={15} /> <T>Use a separate worktree</T>{" "}
              {isolated && <Check size={14} />}
            </label>
          )}
          {error && (
            <p className={styles["relay-error"]} role="alert">
              {error}
            </p>
          )}
          <footer>
            <small>
              <T>Supervised mode</T>
            </small>
            <button
              type="submit"
              className={styles["blue-button"]}
              disabled={!online || !prompt.trim() || !provider || !activeModel || sending}
            >
              {sending ? gt`Assigning…` : gt`Assign task`}
            </button>
          </footer>
        </fieldset>
      </form>
    </dialog>
  );
}
