import { useState } from "react";
import { T, useGT } from "gt-react";
import { isRuntimeModeAbove } from "@t3tools/contracts/providerPolicy";
import { useRunLabels } from "./RunLabels";
import { projectKey } from "./project";
import { toastManager } from "../ui/toast";
import {
  assignmentLive,
  boardRecipients,
  boardLead,
  maxSwarmSize,
  swarmSize,
  swarmSizes,
} from "@t3tools/client-runtime/relay-feed";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogPopup,
  DialogFooter,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { request, usePostBoard, type Snapshot } from "./Swarm";
import type { Swarm } from "./SwarmOverview";
import type { useTeam } from "./roster";

export function ScaleSwarm({
  team,
  project,
  swarm,
  board,
  close,
}: {
  team: ReturnType<typeof useTeam>;
  project: EnvironmentProject;
  swarm: Swarm;
  board: Snapshot;
  close: () => void;
}) {
  const gt = useGT();
  const [size, setSize] = useState(String(Math.min(maxSwarmSize, team.agents.length || 8)));
  const [defaults, setDefaults] = useState(String(Math.min(Number(size), team.taskSize)));
  const [parallel, setParallel] = useState(String(team.parallel));
  const [join, setJoin] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [resized, saved] = useState(false);
  const [cancelQueue, cancel] = useState(false);
  const labels = useRunLabels();
  const post = usePostBoard();
  const target = swarmSize(Number(size), 0);
  const cap = swarmSize(Number(parallel), 0);
  const perTask = Math.min(target, swarmSize(Number(defaults), 0));
  const active = board.tasks
    .filter((t) => (t.space ?? "") === team.room.id)
    .flatMap((t) => t.workers.filter(assignmentLive));
  const busy = [
    ...new Set([
      ...active.map((w) => w.name),
      ...swarm.members
        .filter((m) => ["working", "waiting", "needs-you"].includes(m.status))
        .map((m) => m.agent.name),
    ]),
  ];
  const forecast = target
    ? team.forecast(target, busy).map((a) => ({ ...a, handle: a.name.toLowerCase(), color: "" }))
    : [];
  const next = boardRecipients("", forecast, perTask, team.lead, [], undefined, team.cursor);
  const leader = boardLead(next, team.lead);
  const draining = busy.filter(
    (n) => team.agents.some((a) => a.name === n) && !forecast.some((p) => p.name === n),
  );
  const queued = active.filter((w) => draining.includes(w.name) && w.state === "queued");
  const possible = board.tasks.flatMap((task) => {
    if (
      (task.space ?? "") !== team.room.id ||
      !task.lead ||
      task.missingPlan ||
      task.key.startsWith("peer-") ||
      task.workers.length >= target ||
      !task.workers.every((w) => forecast.some((a) => a.name === w.name))
    )
      return [];
    const group = swarm.objectives.find((o) => o.root === task.root);
    const lead = group?.jobs.find(
      (j) => j.name === task.lead && task.workers.some((w) => w.threadId === j.id),
    )?.thread;
    const root = board.messages.find((m) => m.id === task.id);
    if (
      !lead ||
      !root ||
      (!task.baseBranch && !task.repositories?.length) ||
      !group?.jobs.some(
        (j) =>
          task.workers.some((w) => w.threadId === j.id) &&
          ["working", "waiting", "needs-you"].includes(j.status),
      )
    )
      return [];
    return [{ task, lead, root }];
  });
  const extension = possible.find((p) => p.task.key === join);
  const joining = forecast.filter((a) => !extension?.task.workers.some((w) => w.name === a.name));
  const delta = target - team.agents.length;
  function resize(next: string) {
    setSize(next);
    setJoin("");
  }
  const valid = target && cap && cap <= 64 && perTask && target >= perTask && (!join || extension);
  async function apply() {
    if (!valid || pending) return;
    setPending(true);
    setError(false);
    try {
      if (!resized) {
        if (cancelQueue)
          for (const w of queued) {
            await request(projectKey(project), "stop", {
              threadId: w.threadId,
              messageId: w.messageId,
              queuedOnly: true,
            });
          }
        team.scale(target, perTask, cap, busy);
        saved(true);
      }
      if (extension) {
        const { task, lead, root } = extension;
        await post({
          project,
          size: target,
          extend: task,
          repositories: task.repositories,
          checkout: {
            projectId: project.id,
            branch: task.baseBranch ?? null,
            worktreePath: null,
            modelSelection: lead.modelSelection,
            interactionMode: lead.interactionMode,
            runtimeMode: lead.runtimeMode,
          },
          request: root.text,
          attachments: [],
          newWorktreeRoot: project.workspaceRoot,
        });
      }
      toastManager.add({
        type: "success",
        title: extension ? gt`Team saved · Joined task` : gt`Team saved`,
      });
      close();
    } catch {
      setError(true);
      setPending(false);
    }
  }
  const keep = gt`Future tasks only`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void apply();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Scale swarm</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <fieldset disabled={pending || resized} className="flex min-w-0 flex-col gap-4">
              <div className="text-xs truncate text-muted-foreground">
                {project.title} · {gt`${{ count: team.agents.length }} available on Home`}
              </div>
              <div className="grid gap-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="team-count">
                    <T>Team size</T>
                  </Label>
                  <Input
                    id="team-count"
                    type="number"
                    min={1}
                    max={maxSwarmSize}
                    required
                    value={size}
                    className="w-20"
                    onChange={(e) => resize(e.target.value)}
                  />
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {swarmSizes.map((n) => (
                    <Button
                      key={n}
                      type="button"
                      variant={target === n ? "default" : "outline"}
                      size="sm"
                      aria-pressed={target === n}
                      onClick={() => resize(String(n))}
                    >
                      {n}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  {!target
                    ? gt`Choose between 1 and ${{ maxSwarmSize }}.`
                    : delta < 0
                      ? gt`Pause ${{ count: -delta }} for new tasks. Keep their history.`
                      : delta > 0
                        ? gt`Activate ${{ count: delta }} more. Previously scaled-down agents return first.`
                        : gt`Keep the current team.`}
                </p>
              </div>
              <div className="grid grid-cols-[1fr_5rem] items-center gap-2 border-y py-3">
                <Label htmlFor="task-size">
                  <T>Default agents per task</T>
                </Label>
                <Input
                  type="number"
                  id="task-size"
                  min={1}
                  max={target || maxSwarmSize}
                  required
                  value={Number(defaults) > target && target ? String(target) : defaults}
                  onChange={(e) => setDefaults(e.target.value)}
                />
                <Label htmlFor="task-limit">
                  <T>Concurrent Home launches</T>
                </Label>
                <Input
                  type="number"
                  id="task-limit"
                  min={1}
                  max={64}
                  required
                  value={parallel}
                  onChange={(e) => setParallel(e.target.value)}
                />
                <div className="col-span-2 text-xs text-muted-foreground">
                  <T>Extra participants wait for a free slot. @mentions choose who joins.</T>
                </div>
              </div>
              {!!target && !!draining.length && (
                <div className="grid gap-1 text-xs text-warning">
                  <p>
                    <T>Finishing existing work</T> · {draining.join(", ")}
                  </p>
                  {!!queued.length && (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={cancelQueue}
                        onChange={(e) => cancel(e.target.checked)}
                      />
                      <T>Cancel queued assignments instead</T> ({queued.length})
                    </label>
                  )}
                </div>
              )}
              {!!next.length && (
                <p className="max-h-20 overflow-auto text-xs text-muted-foreground">
                  <T>Next task</T> · {next.join(", ")}
                  {leader && <> · {gt`${{ name: leader }} leads`}</>}
                </p>
              )}
              {(possible.length > 0 || join) && (
                <div className="grid gap-2">
                  <Label>
                    <T>Apply to</T>
                  </Label>
                  <Select
                    value={join}
                    items={[
                      { value: "", label: keep },
                      ...possible.map((p) => ({
                        value: p.task.key,
                        label: p.root.text.slice(0, 60),
                      })),
                    ]}
                    onValueChange={(v) => setJoin(v ?? "")}
                  >
                    <SelectTrigger className="w-full min-w-0" aria-label={gt`Apply to`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="">{keep}</SelectItem>
                      {possible.map((p) => (
                        <SelectItem key={p.task.key} value={p.task.key}>
                          {p.root.text.slice(0, 60)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                {extension ? (
                  <>
                    <T>Shared thread and plan · No prior attachments</T> ·{" "}
                    {extension.task.baseBranch ?? extension.task.repositories?.join(", ")}
                    {joining.map((a) => {
                      const profile = team.roster.find((p) => p.name === a.name);
                      const mode = extension.lead.runtimeMode;
                      return (
                        <span className="block" key={a.name}>
                          {a.name} · {profile?.model?.model ?? extension.lead.modelSelection.model}{" "}
                          ·{" "}
                          {labels.mode(
                            profile?.mode && isRuntimeModeAbove(mode, profile.mode)
                              ? profile.mode
                              : mode,
                          )}
                        </span>
                      );
                    })}
                  </>
                ) : join ? (
                  gt`This task is no longer available.`
                ) : (
                  gt`No new task will be started. Running agents can finish their current work.`
                )}
              </p>
            </fieldset>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {resized
                  ? gt`Team saved. Could not join this task. Retry joining only.`
                  : gt`Could not finish scaling. Check team size and task status before retrying.`}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!valid || pending}>
              {resized
                ? gt`Retry join`
                : join
                  ? gt`Scale and join`
                  : delta && target
                    ? gt`Scale to ${{ target }}`
                    : gt`Save`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
