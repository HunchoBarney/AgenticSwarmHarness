import { useState } from "react";
import { T, useGT } from "gt-react";
import { Archive, Pause, Play, Plus, Settings2 } from "lucide-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  scaleRoster,
  maxSwarmSize,
  swarmSize,
  swarmHandle,
} from "@t3tools/client-runtime/relay-feed";
import { changeOperations } from "./operations";
import { projectKey } from "./project";
import { hasBoard } from "./Swarm";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogHeader,
  DialogFooter,
  DialogPanel,
} from "../ui/dialog";
import { Menu, MenuItem, MenuTrigger, MenuPopup } from "../ui/menu";
import { useComposerTools, useComposerChoices } from "./ComposerTools";
import { type SwarmRoom, type useTeam } from "./roster";
type Team = ReturnType<typeof useTeam>;

export function RoomsBar({
  team,
  agents,
  select,
  edit,
}: {
  team: Team;
  agents: boolean;
  select: (id: string) => void;
  edit: (room: SwarmRoom | null) => void;
}) {
  const gt = useGT();
  const archived = team.rooms.filter((r) => r.archived);
  const rooms = team.rooms.filter((r) => !r.archived);

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2">
      <div className="flex min-w-24 flex-1 gap-1 overflow-x-auto">
        {rooms.map((r) => (
          <Button
            key={r.id}
            size="sm"
            variant={r.id === team.room.id ? "secondary" : "ghost"}
            aria-pressed={r.id === team.room.id}
            onClick={() => select(r.id)}
          >
            {r.id ? r.name : agents ? gt`General` : gt`All activity`}
            {r.paused && <Pause />}
          </Button>
        ))}
      </div>
      {agents && (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={team.frozen ? gt`Resume assignments` : gt`Pause assignments`}
            title={team.frozen ? gt`Resume assignments` : gt`Pause assignments`}
            onClick={() => team.freeze(!team.frozen)}
          >
            {team.frozen ? <Play /> : <Pause />}
          </Button>
          {team.room.id && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Edit swarm`}
              onClick={() => edit(team.room)}
            >
              <Settings2 />
            </Button>
          )}
          {!!archived.length && (
            <Menu>
              <MenuTrigger
                render={<Button variant="ghost" size="icon-sm" aria-label={gt`Restore swarm`} />}
              >
                <Archive />
              </MenuTrigger>
              <MenuPopup>
                {archived.map((r) => (
                  <MenuItem
                    key={r.id}
                    onClick={() => {
                      team.archive(r.id, false);
                      select(r.id);
                    }}
                  >
                    {gt`Restore swarm`} · {r.name}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          )}
        </>
      )}
      <Button variant="outline" size="sm" onClick={() => edit(null)}>
        <Plus />
        <T>New swarm</T>
      </Button>
    </div>
  );
}

export function RoomEditor({
  team,
  room,
  project,
  close,
  select,
}: {
  team: Team;
  room: SwarmRoom | null;
  project: EnvironmentProject;
  close: () => void;
  select: (id: string) => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(room?.name ?? "");
  const [task, setTask] = useState("");
  const [planOnly, setPlanOnly] = useState(false);
  const start = !room && !!task.trim();
  const local = usePrimaryEnvironmentId() === project.environmentId && hasBoard();
  const [purpose, setPurpose] = useState(room?.purpose ?? "");
  const [size, setSize] = useState("4");
  const [perTask, setPerTask] = useState("4");
  const [slots, setSlots] = useState(String(room?.parallel ?? 4));
  const [folders, setFolders] = useState(room?.folders);
  const [choices, change] = useComposerChoices({
    ...(room?.model ? { model: room.model } : {}),
    ...(room?.mode ? { mode: room.mode } : {}),
  });
  const tools = useComposerTools({
    project,
    choices,
    change,
    prompt: purpose,
    edit: setPurpose,
    busy: false,
  });
  const target = room ? room.profiles.filter((p) => !p.retired).length : swarmSize(Number(size), 0);
  const count = Number(slots);
  const participants = Math.min(target, swarmSize(Number(perTask), 0));
  const handle = swarmHandle(name);
  const taken =
    ["home", "karan", "general"].includes(handle) ||
    team.history.some((a) => a.handle === handle) ||
    team.rooms.some((r) => r.id !== room?.id && swarmHandle(r.name) === handle);
  const valid = /^[a-z][a-z0-9_]{0,31}$/.test(handle) && !taken;
  const preview =
    room?.profiles.filter((p) => !p.paused) ??
    (target
      ? scaleRoster(
          [],
          target,
          undefined,
          [],
          [
            ...team.history.map((m) => m.name),
            ...team.rooms.map((r) => swarmHandle(r.name)),
            handle,
          ],
        )
      : []);
  const ready =
    valid &&
    target &&
    participants &&
    Number.isInteger(count) &&
    count > 0 &&
    count <= 64 &&
    folders?.length !== 0;
  function save() {
    if (!ready || (start && (!tools.selection || !local || !tools.modeAllowed))) return;
    const id = room?.id ?? randomUUID();
    team.saveRoom(
      {
        id,
        name: name.trim(),
        purpose: purpose.trim(),
        taskSize: room?.taskSize ?? participants,
        parallel: count,
        model: tools.selection ?? undefined,
        mode: tools.mode,
        folders,
      },
      target,
    );
    if (start && tools.selection) {
      const ticketId = randomUUID();
      const title = task.trim().split("\n")[0]!;
      const body = task.trim().slice(title.length + 1);
      changeOperations(projectKey(project), (old) => ({
        ...old,
        space: id,
        tickets: [
          ...old.tickets,
          {
            id: ticketId,
            title,
            body,
            space: id,
            priority: false,
            kind: "work",
            mode: tools.mode,
            model: tools.selection ?? undefined,
            planOnly,
            status: "ready",
            // A standalone first request must not inherit unrelated project instructions.
            goal: "",
            queuedAt: new Date().toISOString(),
          },
        ],
      }));
    }
    select(id);
    close();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {room ? gt`Edit swarm` : gt`New swarm`} · {project.title}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4 text-sm">
            <label className="grid gap-1.5">
              <T>Name</T>
              <Input
                placeholder={gt`Engineering`}
                value={name}
                maxLength={32}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {name && (
              <span className="-mt-3 text-xs text-muted-foreground">
                {taken
                  ? gt`This name is already in use.`
                  : valid
                    ? "@" + handle
                    : gt`Start with a letter. Use letters, numbers and underscores.`}
              </span>
            )}
            {!name && (
              <p className="-mt-2 text-xs text-muted-foreground">
                <T>Enter a name to create your swarm.</T>
              </p>
            )}
            {!room && (
              <label className="grid gap-1.5">
                <T>First task</T>
                <Textarea
                  value={task}
                  onChange={(e) => setTask(e.target.value)}
                  placeholder={gt`What should the swarm do first?`}
                  aria-label={gt`First task`}
                />
                <span className="text-xs text-muted-foreground">
                  {start
                    ? gt`Starts on Home with the model and access below.`
                    : gt`Leave blank to create the swarm without starting work.`}
                </span>
              </label>
            )}
            <details open={!!room}>
              <summary className="cursor-pointer text-xs text-muted-foreground">
                <T>Standing instructions</T>
              </summary>
              <Textarea
                className="mt-2"
                aria-label={gt`Instructions`}
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder={gt`Guidance to use on every task`}
              />
            </details>
            <div className="flex items-end gap-2">
              {!room && (
                <label className="grid flex-1 gap-1.5">
                  <T>Agents</T>
                  <Input
                    type="number"
                    min={1}
                    max={maxSwarmSize}
                    value={size}
                    onChange={(e) => setSize(e.target.value)}
                  />
                </label>
              )}
              {!room && (
                <label className="grid flex-1 gap-1.5">
                  <T>Default agents per task</T>
                  <Input
                    type="number"
                    min={1}
                    max={target || maxSwarmSize}
                    value={Number(perTask) > target && target ? String(target) : perTask}
                    onChange={(e) => setPerTask(e.target.value)}
                  />
                </label>
              )}
              <label className="grid flex-1 gap-1.5">
                <T>Run at once</T>
                <Input
                  type="number"
                  min={1}
                  max={64}
                  value={slots}
                  onChange={(e) => setSlots(e.target.value)}
                />
              </label>
            </div>
            {!room && (
              <div className="-mt-2 flex gap-1">
                {[1, 4, 8, 16, 32, 64].map((n) => (
                  <Button
                    size="xs"
                    key={n}
                    variant={Number(size) === n ? "secondary" : "outline"}
                    onClick={() => {
                      setSize(String(n));
                      setPerTask(String(Math.min(8, n)));
                    }}
                  >
                    {n}
                  </Button>
                ))}
              </div>
            )}
            {!room && target > 0 && (
              <span className="text-xs text-muted-foreground">
                {gt`${{ count: participants }} agents per task`} ·{" "}
                {gt`${{ count: Math.min(participants, count) }} at once`}
              </span>
            )}
            {!room && participants > 0 && target > 0 && (
              <div className="space-y-2 rounded-md bg-muted/40 p-3 text-xs">
                <div className="flex flex-wrap gap-1" aria-hidden>
                  {preview.slice(0, 64).map((p, i) => (
                    <span
                      key={p.name}
                      className={
                        "size-2.5 rounded-sm " +
                        (i === 0
                          ? "bg-warning"
                          : i < Math.min(participants, count)
                            ? "bg-success"
                            : i < participants
                              ? "bg-primary"
                              : "border border-muted-foreground/50")
                      }
                    />
                  ))}
                </div>
                <p className="text-muted-foreground">
                  {participants > 1
                    ? gt`The lead starts first. Others wait for a plan.`
                    : gt`1 agent`}
                </p>
                <details>
                  <summary className="cursor-pointer">
                    {preview[0]?.name} · {participants > 1 ? gt`Lead` : gt`Invited`} ·{" "}
                    {Math.max(0, participants - count)} <T>Queued</T>
                  </summary>
                  <p className="mt-1 break-words">
                    {preview
                      .slice(0, participants)
                      .map((p) => p.name)
                      .join(", ")}
                  </p>
                </details>
              </div>
            )}
            {(project.trackedFolders?.length ?? 0) > 0 && (
              <fieldset className="grid gap-2">
                <legend className="mb-2">
                  <T>Working folders</T>
                </legend>
                <div className="grid max-h-40 gap-2 overflow-auto">
                  {project.trackedFolders?.map((folder) => (
                    <label
                      key={folder.path}
                      className="flex items-center gap-2 text-xs"
                      aria-description={folder.path}
                    >
                      <Checkbox
                        checked={!folders || folders.includes(folder.path)}
                        onCheckedChange={(checked) => {
                          const next = new Set(
                            folders ?? project.trackedFolders?.map((f) => f.path),
                          );
                          if (checked) next.add(folder.path);
                          else next.delete(folder.path);
                          setFolders([...next]);
                        }}
                      />
                      <span className="truncate">
                        {folder.name} · {folder.path}
                      </span>
                    </label>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Git selections control new worktrees. Plain folders are shared. Provider
                    permissions still apply.
                  </T>
                </p>
              </fieldset>
            )}
            {start && (
              <label className="flex items-center gap-2 text-xs">
                <Checkbox checked={planOnly} onCheckedChange={(v) => setPlanOnly(v === true)} />
                <T>Plan only · no file edits</T>
              </label>
            )}
            {start && !local && (
              <p role="alert">
                <T>Home requires a local project. Use Messages for a remote conversation.</T>
              </p>
            )}
            <div className="flex flex-wrap gap-2 text-xs">
              {tools.picker}
              {tools.permissions}
              {!!tools.provider && !tools.modeAllowed && (
                <p role="alert">
                  <T>Choose an available permission mode.</T>
                </p>
              )}
              {!tools.provider && (
                <Button size="xs" variant="ghost" onClick={tools.setup}>
                  <T>Set up a provider</T>
                </Button>
              )}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          {room && (
            <Button
              variant="ghost"
              onClick={() => {
                team.archive(room.id, true);
                select("");
                close();
              }}
            >
              <Archive />
              <T>Archive</T>
            </Button>
          )}
          <Button variant="ghost" onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button
            disabled={
              !ready ||
              (!!tools.provider && !tools.modeAllowed) ||
              (start && (!local || !tools.selection))
            }
            onClick={save}
          >
            {room ? gt`Save` : start ? gt`Create and start` : gt`Create swarm`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
