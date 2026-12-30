import { useState } from "react";
import { T, useGT } from "gt-react";
import { maxSwarmSize, swarmSize, swarmSizes } from "@t3tools/client-runtime/relay-feed";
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
import { usePostBoard, type Snapshot } from "./Swarm";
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
  const post = usePostBoard();
  const target = swarmSize(Number(size), 0);
  const cap = swarmSize(Number(parallel), 0);
  const perTask = Math.min(target, swarmSize(Number(defaults), 0));
  const active = swarm.members.filter((m) =>
    ["working", "waiting", "needs-you"].includes(m.status),
  );
  const possible = board.tasks.flatMap((task) => {
    if (
      !task.lead ||
      task.key.startsWith("peer-") ||
      task.workers.length >= target ||
      !task.workers.every((w) => team.agents.some((a) => a.name === w.name))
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
      team.scale(
        target,
        perTask,
        cap,
        active.map((m) => m.agent.name),
      );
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
            <div className="flex flex-col gap-4">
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
                    {gt`Join this task with ${{ count: target - extension.task.workers.length }} more agents using the lead’s model and permissions.`}
                    <br />
                    {extension.lead.modelSelection.model} · {extension.lead.runtimeMode} ·{" "}
                    {extension.task.baseBranch}
                  </>
                ) : join ? (
                  gt`This task is no longer available.`
                ) : (
                  gt`No new task will be started. Running agents can finish their current work.`
                )}
              </p>
              {error && (
                <p role="alert" className="text-xs text-destructive">
                  <T>Could not finish scaling. Check team size and task status before retrying.</T>
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!valid || pending}>
              {join ? gt`Scale and join` : delta && target ? gt`Scale to ${{ target }}` : gt`Save`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
