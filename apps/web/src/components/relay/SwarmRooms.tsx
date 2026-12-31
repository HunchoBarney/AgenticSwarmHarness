import { useState } from "react";
import { T, useGT } from "gt-react";
import { Archive, Pause, Play, Plus, Settings2 } from "lucide-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { maxSwarmSize, swarmSize, swarmHandle } from "@t3tools/client-runtime/relay-feed";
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
  if (!agents && rooms.length === 1) return null;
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
          <Button variant="outline" size="sm" onClick={() => edit(null)}>
            <Plus />
            <T>New swarm</T>
          </Button>
        </>
      )}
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
  const [purpose, setPurpose] = useState(room?.purpose ?? "");
  const [size, setSize] = useState("4");
  const [perTask, setPerTask] = useState("8");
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
  const ready =
    valid &&
    target &&
    participants &&
    Number.isInteger(count) &&
    count > 0 &&
    count <= 64 &&
    folders?.length !== 0;
  function save() {
    if (!ready) return;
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
            <label className="grid gap-1.5">
              <T>Instructions</T>
              <Textarea
                rows={3}
                maxLength={3000}
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder={gt`What should this swarm work on?`}
              />
            </label>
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
                    onClick={() => setSize(String(n))}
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
            <div className="flex flex-wrap gap-2 text-xs">
              {tools.picker}
              {tools.permissions}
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
          <Button disabled={!ready || (!!tools.provider && !tools.modeAllowed)} onClick={save}>
            {room ? gt`Save` : gt`Create swarm`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
