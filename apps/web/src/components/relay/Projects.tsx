import { useState } from "react";
import { T, useGT } from "gt-react";
import { Check, ChevronsUpDown, Folders, Plus, Users, UserRound } from "lucide-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import { feedStatus } from "@t3tools/client-runtime/relay-feed";
import { projectEnvironment } from "../../state/projects";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { openCommandPalette } from "../../commandPaletteBus";
import { ProjectRepositoriesSettings } from "../settings/ProjectRepositoriesSettings";
import { ProjectFavicon } from "../ProjectFavicon";
import { SidebarMenuButton } from "../ui/sidebar";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { projectKey } from "./project";

export function ProjectMenu({
  projects,
  current,
  threads,
  select,
  manage,
}: {
  projects: readonly EnvironmentProject[];
  current: EnvironmentProject | null;
  threads: readonly EnvironmentThreadShell[];
  select: (key: string) => void;
  manage: () => void;
}) {
  const gt = useGT();
  const unread = new Set<string>();
  const counts = new Map<string, { working: number; waiting: number }>();
  for (const t of threads) {
    if (t.deletedAt || t.archivedAt) continue;
    const key = scopedProjectKey(t);
    const status = feedStatus(t);
    if (
      status === "completed" &&
      t.latestRun?.completedAt &&
      (!t.lastVisitedAt || Date.parse(t.latestRun.completedAt) > Date.parse(t.lastVisitedAt))
    )
      unread.add(key);
    if (status !== "working" && status !== "needs-you") continue;
    const count = counts.get(key) ?? { working: 0, waiting: 0 };
    if (status === "working") count.working++;
    else count.waiting++;
    counts.set(key, count);
  }
  const other =
    projects.some((p) => p !== current && unread.has(projectKey(p))) ||
    [...counts].some(([key, c]) => c.waiting && (!current || key !== projectKey(current)));
  return (
    <Menu>
      <MenuTrigger render={<SidebarMenuButton aria-label={gt`Switch project`} />}>
        {current ? <ProjectFavicon project={current} className="size-4" /> : <Folders />}
        <span className="min-w-0 flex-1 truncate font-medium">
          {current?.title ?? gt`Projects`}
        </span>
        {other && <span className="size-2 rounded-full bg-primary" aria-label={gt`Needs you`} />}
        <ChevronsUpDown className="text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start" className="w-72">
        <div className="max-h-80 overflow-auto">
          {projects.map((p) => {
            const key = projectKey(p);
            const count = counts.get(key);
            return (
              <MenuItem key={key} onClick={() => select(key)}>
                <ProjectFavicon project={p} className="size-4" />
                <span className="min-w-0 flex-1 truncate">
                  {p.title}
                  <small className="block truncate text-muted-foreground">{p.workspaceRoot}</small>
                </span>
                {count?.waiting ? (
                  <small className="text-warning-foreground">
                    {count.waiting} {gt`Needs you`}
                  </small>
                ) : count?.working ? (
                  <small>
                    {count.working} {gt`Working`}
                  </small>
                ) : null}
                {current && key === projectKey(current) ? (
                  <Check />
                ) : (
                  unread.has(key) && (
                    <span className="size-2 rounded-full bg-primary" aria-label={gt`Unread`} />
                  )
                )}
              </MenuItem>
            );
          })}
        </div>
        {projects.length > 0 && <MenuSeparator />}
        <MenuItem onClick={() => openCommandPalette({ open: "add-project" })}>
          <Plus />
          <T>New project</T>
        </MenuItem>
        {current && (
          <MenuItem onClick={manage}>
            <Folders />
            <T>Manage project</T>
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function ProjectSettings({
  project,
  close,
  newSwarm,
  solo,
}: {
  project: EnvironmentProject;
  close: () => void;
  newSwarm: () => void;
  solo: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(project.title);
  const [busy, setBusy] = useState(false);
  const rename = useOrchestrationCommand(projectEnvironment.update);
  async function save() {
    if (!name.trim() || busy) return;
    if (project.title !== name.trim()) {
      setBusy(true);
      const result = await rename({
        environmentId: project.environmentId,
        input: { projectId: project.id, title: name.trim() },
      });
      setBusy(false);
      if (result._tag === "Failure") return;
    }
    close();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Manage project</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <label className="grid gap-2 text-sm">
              <T>Name</T>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
                disabled={!!project.isScratch}
              />
            </label>
            <ProjectRepositoriesSettings
              members={[
                {
                  ...project,
                  physicalProjectKey: projectKey(project),
                  environmentLabel: project.title,
                },
              ]}
            />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={project.title !== name.trim()} onClick={solo}>
                <UserRound />
                <T>Single agent</T>
              </Button>
              <Button variant="outline" disabled={project.title !== name.trim()} onClick={newSwarm}>
                <Users />
                <T>New swarm</T>
              </Button>
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            <T>Close</T>
          </Button>
          <Button disabled={busy || !name.trim()} onClick={save}>{gt`Save`}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
