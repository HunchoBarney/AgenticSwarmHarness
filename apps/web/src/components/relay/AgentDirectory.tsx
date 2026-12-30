import { use, useState } from "react";
import { T, useGT } from "gt-react";
import { ChevronRight, Pencil, Plus, AtSign } from "lucide-react";
import { activityTime, feedStatus, type RelayAgent } from "@t3tools/client-runtime/relay-feed";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogPopup,
  DialogFooter,
} from "../ui/dialog";
import { Avatar, useRelayLabels } from "./Identity";
import { PostTime } from "./PostText";
import { TeamContext, useTeam, type Profile } from "./roster";
import styles from "./home.module.css";

function ProfileEditor({
  team,
  profile,
  close,
}: {
  team: ReturnType<typeof useTeam>;
  profile: Profile | null;
  close: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(profile?.name ?? "");
  const [instructions, setInstructions] = useState(profile?.instructions ?? "");
  const [paused, setPaused] = useState(profile?.paused ?? false);
  const [lead, setLead] = useState(!!profile && team.lead === profile.name);
  const handle = name.trim().toLowerCase();
  const invalid = !/^[a-z][a-z0-9_]{0,23}$/.test(handle);
  const used =
    !profile &&
    (["karan", "home"].includes(handle) || team.history.some((a) => a.handle === handle));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (used || invalid) return;
            team.update({ name: name.trim(), instructions: instructions.trim(), paused }, lead);
            close();
          }}
        >
          <DialogHeader>
            <DialogTitle>{profile ? gt`Edit agent` : gt`New agent`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <div className="grid gap-2">
                <Label htmlFor="agent-name">
                  <T>Name</T>
                </Label>
                <Input
                  id="agent-name"
                  disabled={!!profile}
                  value={name}
                  maxLength={24}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={gt`Name for @mentions`}
                />
                {used && (
                  <small role="alert">
                    <T>This name is already in use.</T>
                  </small>
                )}
                {invalid && handle && (
                  <small role="alert">
                    <T>Start with a letter. Use letters, numbers and underscores.</T>
                  </small>
                )}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="agent-notes">
                  <T>Instructions</T>
                </Label>
                <Textarea
                  id="agent-notes"
                  rows={5}
                  maxLength={3000}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder={gt`What should this agent focus on in this repository?`}
                />
              </div>
              <Label className="flex items-center justify-between">
                <T>Available on Home</T>
                <Switch checked={!paused} onCheckedChange={(enabled) => setPaused(!enabled)} />
              </Label>
              <Label className="flex items-center justify-between">
                <T>Preferred team lead</T>
                <Switch disabled={paused} checked={!paused && lead} onCheckedChange={setLead} />
              </Label>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={invalid || used}>
              {profile ? gt`Save` : gt`Create agent`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function AgentDirectory({
  repo,
  threads,
  mention,
  view,
  profileName,
}: {
  repo: string;
  threads: readonly EnvironmentThreadShell[];
  mention: (profile: RelayAgent) => void;
  view: (name: string) => void;
  profileName: string;
}) {
  const gt = useGT();
  const labels = useRelayLabels();
  const team = useTeam(repo);
  const { member } = use(TeamContext);
  const [edit, setEdit] = useState<Profile | null | undefined>();
  const agents = profileName ? team.roster.filter((a) => a.name === profileName) : team.roster;
  return (
    <section>
      {!profileName && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
          <span className="text-xs text-muted-foreground">{gt`${{ count: team.agents.length }} available on Home`}</span>
          <Button size="sm" onClick={() => setEdit(null)}>
            <Plus />
            <T>New agent</T>
          </Button>
        </div>
      )}
      {agents.map((agent) => {
        const tasks = threads.filter((t) => member(t)?.name === agent.name);
        const recent = tasks[0];
        const status = tasks.some((t) => feedStatus(t) === "needs-you")
          ? "needs-you"
          : tasks.some((t) => feedStatus(t) === "working")
            ? "working"
            : "idle";
        return (
          <div
            className="flex items-center gap-1 border-b border-border px-4 py-3"
            key={agent.handle}
          >
            <button
              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-start hover:bg-accent"
              onClick={() => view(profileName ? "" : agent.name)}
            >
              <Avatar agent={agent} />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <strong>{agent.name}</strong>
                  {team.lead === agent.name && (
                    <span className="text-xs text-muted-foreground">
                      <T>Preferred team lead</T>
                    </span>
                  )}
                  <span className={styles["agent-status"]} data-status={status}>
                    {agent.paused ? gt`Paused` : labels[status]}
                  </span>
                  <span className="text-xs text-muted-foreground">{gt`Threads · ${{ count: tasks.length }}`}</span>
                </span>
                {agent.instructions && (
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {agent.instructions}
                  </span>
                )}
                {recent && (
                  <span className="flex gap-2 text-xs text-muted-foreground">
                    <span className="truncate">
                      {recent.title.startsWith(agent.name + " · ")
                        ? recent.title.slice(agent.name.length + 3)
                        : recent.title}
                    </span>
                    <span className="shrink-0">
                      <PostTime timestamp={activityTime(recent)} />
                    </span>
                  </span>
                )}
              </span>
              {!profileName && (
                <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
              )}
            </button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Edit ${{ name: agent.name }}`}
              onClick={() => setEdit(agent)}
            >
              <Pencil />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={agent.paused}
              aria-label={gt`Mention ${{ name: agent.name }}`}
              onClick={() => mention(agent)}
            >
              <AtSign />
            </Button>
          </div>
        );
      })}
      {edit !== undefined && (
        <ProfileEditor team={team} profile={edit} close={() => setEdit(undefined)} />
      )}
    </section>
  );
}
