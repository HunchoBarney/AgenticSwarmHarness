import { useNowMinute } from "../../hooks/useNowMinute";
import { subscriptionModels } from "@t3tools/client-runtime/relay-feed";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  dedupeProviderSkillsByName,
  isProviderSkillUserInvocable,
  resolveProviderSkillsForCwd,
  resolveProvidersForCwd,
} from "@t3tools/client-runtime/providerSkills";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { createModelSelection, normalizeSelectionOptions } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useMergedSettings } from "../../hooks/useSettings";
import {
  getCustomModelOptionsByInstance,
  resolveEffectiveDefaultModelSelection,
} from "../../modelSelection";
import {
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
} from "../../providerInstances";
import { useEnvironment, useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import {
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";
import { ComposerFooterModeControls } from "../chat/ComposerFooterControls";
import {
  ComposerEffortColumn,
  ComposerPickerFooter,
  describeComposerEffort,
} from "../chat/ComposerModelEffort";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { resolveCompatibleRuntimeMode, resolveRuntimeModeOptions } from "../chat/runtimeModeConfig";
import { useProviderWorkspaceSnapshotRefresh } from "../chat/useProviderWorkspaceSnapshotRefresh";
import { rememberedModelOptions } from "../chat/useComposerSelection";
import { readPromptUltrathink, type TraitsSelectionInput } from "../chat/TraitsPicker";

export type Choices = { model?: ModelSelection; mode?: RuntimeMode };
type ToolProps = {
  project: EnvironmentProject | undefined;
  thread?: EnvironmentThreadShell;
  choices: Choices;
  change: (value: Choices) => void;
  prompt: string;
  edit: (apply: (value: string) => string) => void;
  busy: boolean;
  close?: (() => void) | undefined;
};

export function useComposerTools(props: ToolProps) {
  const { project, thread, choices, change, edit, prompt, close } = props;
  const m = useMessages();
  const navigate = useNavigate();
  const environmentId = project?.environmentId ?? thread?.environmentId ?? null;
  const cwd = thread?.worktreePath ?? project?.workspaceRoot ?? null;
  const all = useEnvironmentProvidersIgnoringCheckedAt();
  const environment = useEnvironment(environmentId);
  const settings = useMergedSettings(
    environment?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
  );
  const providers = environmentId ? resolveProvidersForCwd(all.get(environmentId) ?? [], cwd) : [];
  const entries = providerInstanceEntriesFor(providers, settings, project?.id ?? null);
  const defaults = resolveProjectSettings(settings, project?.id ?? null, project);
  const preferred =
    choices.model ?? thread?.modelSelection ?? defaults.settings.defaultModelSelection;
  const ready = entries.filter(
    (p) =>
      isProviderInstancePickerReady(p) &&
      p.snapshot.auth.status !== "unauthenticated" &&
      p.models.length,
  );
  const provider =
    ready.find((p) => p.instanceId === preferred?.instanceId) ??
    (!choices.model && !thread
      ? (ready.find((p) => p.driverKind !== "devReplay") ?? ready[0])
      : undefined);
  const slug = provider ? getDefaultProviderInstanceModel(providers, provider.instanceId) : null;
  const selection =
    provider && preferred?.instanceId === provider.instanceId
      ? resolveEffectiveDefaultModelSelection(settings, providers, preferred)
      : provider && slug
        ? createModelSelection(
            provider.instanceId,
            slug,
            rememberedModelOptions(provider.instanceId, slug),
          )
        : null;
  const options = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const policy = useManagedPolicy(environmentId);
  const limits = useProviderRuntimeModeLimits(
    runtimeModeLimitsTarget(environmentId, provider?.instanceId, cwd),
  );
  const { modes } = resolveCompatibleRuntimeMode(
    "approval-required",
    provider?.snapshot.supportedRuntimeModes,
  );
  const runtimeOptions = resolveRuntimeModeOptions(modes, policy, m, limits);
  const mode = choices.mode ?? thread?.runtimeMode ?? "approval-required";
  const modeAllowed = runtimeOptions.some(
    (option) => option.mode === mode && !option.disabledReason,
  );
  const setMode = (next: RuntimeMode) => change({ ...choices, mode: next });
  const traits: TraitsSelectionInput | null =
    provider && selection
      ? {
          provider: provider.driverKind,
          instanceId: provider.instanceId,
          models: provider.models,
          model: selection.model,
          modelOptions: selection.options,
          promptUltrathink: readPromptUltrathink(prompt),
          onPromptEdit: edit,
          onModelOptionsChange: (next) =>
            change({
              ...choices,
              model: createModelSelection(selection.instanceId, selection.model, next),
            }),
        }
      : null;
  const effort = describeComposerEffort(traits, settings.effortDisplay, thread ? "xs" : "sm", m);
  const setup = () => {
    close?.();
    void navigate({
      to: "/settings/providers",
      search: environmentId ? { environmentId } : {},
    });
  };
  const picker = provider && selection && environmentId && (
    <ProviderModelPicker
      environmentId={environmentId}
      workspaceCwd={cwd}
      activeInstanceId={selection.instanceId}
      model={selection.model}
      lockedProvider={thread ? provider.driverKind : null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      compact={false}
      isComposerOwned
      popupAlign="end"
      size={thread ? "xs" : "sm"}
      disabled={props.busy}
      triggerClassName="group/model-trigger min-w-13 shrink data-popup-open:bg-accent data-popup-open:text-foreground"
      triggerSuffix={effort.suffix}
      triggerDetail={effort.detail}
      effortColumn={<ComposerEffortColumn traits={traits} />}
      footer={
        <ComposerPickerFooter
          traits={traits}
          runtimeMode={mode}
          runtimeModeOptions={runtimeOptions}
          onRuntimeModeChange={setMode}
        />
      }
      onOpenProviderSetup={(instanceId) => {
        close?.();
        void navigate({ to: "/settings/providers", search: { environmentId, instanceId } });
      }}
      onAddProvider={setup}
      onInstanceModelChange={(instanceId, model) => {
        if (instanceId === selection.instanceId && model === selection.model) return;
        const entry = entries.find((p) => p.instanceId === instanceId);
        change({
          ...choices,
          model: normalizeSelectionOptions(
            createModelSelection(instanceId, model, rememberedModelOptions(instanceId, model)),
            entry?.driverKind,
            entry?.models.find((candidate) => candidate.slug === model)?.capabilities,
          ),
        });
      }}
    />
  );
  const permissions = provider && (
    <ComposerFooterModeControls
      runtimeMode={mode}
      runtimeModeOptions={runtimeOptions}
      size="xs"
      onRuntimeModeChange={setMode}
    />
  );
  const workspace = useProviderWorkspaceSnapshotRefresh({
    environmentId: thread ? null : environmentId,
    gitCwd: cwd,
    instanceId: provider?.instanceId,
  });
  const skills = provider
    ? dedupeProviderSkillsByName(
        resolveProviderSkillsForCwd(provider.snapshot, cwd).filter(isProviderSkillUserInvocable),
      )
    : [];
  const now = Date.parse(useNowMinute() + ":00Z");
  const accounts = ready.map((entry) => entry.snapshot);
  const catalog = subscriptionModels(accounts, now);
  // A full usage window can temporarily remove one choice without changing the user's auto-mix preference.
  const connected = subscriptionModels(
    accounts.map((p) => ({ ...p, usageLimits: undefined })),
    now,
  );
  const first = useProviderRuntimeModeLimits(
    runtimeModeLimitsTarget(environmentId, catalog[0]?.instanceId, cwd),
  );
  const second = useProviderRuntimeModeLimits(
    runtimeModeLimitsTarget(environmentId, catalog[1]?.instanceId, cwd),
  );
  const available = catalog.filter((model, index) => {
    const entry = ready.find((p) => p.instanceId === model.instanceId);
    if (!entry) return false;
    const supported = resolveCompatibleRuntimeMode(
      "approval-required",
      entry.snapshot.supportedRuntimeModes,
    );
    return resolveRuntimeModeOptions(supported.modes, policy, m, index === 0 ? first : second).some(
      (option) => option.mode === mode && !option.disabledReason,
    );
  });
  return {
    available,
    connected,
    picker,
    permissions,
    provider,
    selection,
    mode,
    modeAllowed,
    skills,
    workspace,
    setup,
  };
}

export function ReplyTools(props: ToolProps) {
  const tools = useComposerTools(props);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {tools.picker}
      {tools.permissions}
    </div>
  );
}

export function useComposerChoices(initial: Choices = {}) {
  return useState<Choices>(initial);
}
