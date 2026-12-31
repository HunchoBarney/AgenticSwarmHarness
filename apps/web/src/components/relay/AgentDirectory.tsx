import { useState } from "react";
import { T, useGT } from "gt-react";
import {
  ChevronRight,
  Pencil,
  Plus,
  AtSign,
  FileDiff,
  PanelRight,
  Square,
  Users,
} from "lucide-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  assignmentLive,
  activityTime,
  swarmHandle,
  type RelayAgent,
} from "@t3tools/client-runtime/relay-feed";
import type { Swarm } from "./SwarmOverview";
import type { Panel } from "./Dashboard";
import { type Snapshot, isActive, useInterrupt } from "./Swarm";
import { useComposerTools, useComposerChoices } from "./ComposerTools";
import { useRunLabels } from "./RunLabels";
import { NewTask } from "./NewTask";
import { AgentMap } from "./AgentMap";
import { ScaleSwarm } from "./ScaleSwarm";
import { Checkbox } from "../ui/checkbox";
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
import { useTeam, type Profile } from "./roster";
import styles from "./home.module.css";

function assignmentTitle(name: string, title: string) {
  const prefix = name + " · ";
  return title.startsWith(prefix) ? title.slice(prefix.length) : title;
}

function ProfileEditor({
  project,
  team,
  profile,
  close,
}: {
  project: EnvironmentProject;
  team: ReturnType<typeof useTeam>;
  profile: Profile | null;
  close: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(profile?.name ?? "");
  const [instructions, setInstructions] = useState(profile?.instructions ?? "");
  const [paused, setPaused] = useState(profile?.paused ?? false);
  const [lead, setLead] = useState(!!profile && team.lead === profile.name);
  const [limit, setLimit] = useState(profile?.maxRuns?.toString() ?? "");
  const [override, setOverride] = useState(!!profile?.model);
  const [limitAccess, setLimitAccess] = useState(!!profile?.mode);
  const [choices, change] = useComposerChoices({
    ...(profile?.model ? { model: profile.model } : {}),
    ...(profile?.mode ? { mode: profile.mode } : {}),
  });
  const tools = useComposerTools({
    project,
    choices,
    change,
    prompt: instructions,
    edit: setInstructions,
    busy: false,
  });
  const handle = name.trim().toLowerCase();
  const invalid = !/^[a-z][a-z0-9_]{0,23}$/.test(handle);
  const used =
    !profile &&
    (["karan", "home"].includes(handle) ||
      team.history.some((a) => a.handle === handle) ||
      team.rooms.some((r) => swarmHandle(r.name) === handle));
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
            if (
              used ||
              invalid ||
              (override && !tools.selection) ||
              (limitAccess && !tools.modeAllowed)
            )
              return;
            team.update(
              {
                name: name.trim(),
                instructions: instructions.trim(),
                paused,
                model: override ? (tools.selection ?? undefined) : undefined,
                mode: limitAccess ? tools.mode : undefined,
                maxRuns: limit ? Number(limit) : undefined,
              },
              lead,
            );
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
                <T>Concurrent runs</T>
                <Input
                  type="number"
                  min={1}
                  max={64}
                  className="w-24"
                  placeholder={gt`Default`}
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                />
              </Label>
              <Label className="flex items-center justify-between">
                <T>Pin model</T>
                <Switch checked={override} onCheckedChange={setOverride} />
              </Label>
              {override && (
                <div className="flex flex-wrap items-center gap-1 text-xs">
                  {tools.picker}
                  <p className="text-muted-foreground">
                    <T>New runs use this model without fallback.</T>
                  </p>
                  {!tools.selection && (
                    <Button variant="outline" size="xs" onClick={tools.setup}>
                      <T>Set up a provider</T>
                    </Button>
                  )}
                </div>
              )}
              <Label className="flex items-center justify-between">
                <T>Limit this agent’s access</T>
                <Switch checked={limitAccess} onCheckedChange={setLimitAccess} />
              </Label>
              {limitAccess && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {tools.permissions}
                  <T>The stricter setting wins, even for Full access tasks.</T>
                  {!tools.modeAllowed && (
                    <p className="text-warning">
                      <T>Choose an available permission mode.</T>
                    </p>
                  )}
                </div>
              )}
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
            <Button
              type="submit"
              disabled={
                invalid ||
                used ||
                (override && !tools.selection) ||
                (limitAccess && !tools.modeAllowed)
              }
            >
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
  space,
  project,
  board,
  boardError,
  more,
  home,
  goal,
  show,
  swarm,
  mention,
  view,
  profileName,
}: {
  repo: string;
  space: string;
  project: EnvironmentProject;
  board: Snapshot;
  boardError: boolean;
  more: () => void;
  home: (root?: string, message?: string) => void;
  goal: (root: string) => void;
  show: (panel: Panel) => void;
  swarm: Swarm;
  mention: (profile: RelayAgent) => void;
  view: (name: string) => void;
  profileName: string;
}) {
  const gt = useGT();
  const labels = useRelayLabels();
  const team = useTeam(repo, space);
  const [edit, setEdit] = useState<Profile | null | undefined>();
  const [tab, setTab] = useState<"map" | "grid" | "list" | "chat">("map");
  const [scaling, scale] = useState(false);
  const [selected, select] = useState<string[]>([]);
  const [handoff, delegate] = useState("");
  const [to, address] = useState("");
  const runLabels = useRunLabels();
  const [stopping, confirm] = useState<Swarm["members"][number]["jobs"]>([]);
  const [observer, observe] = useState("");
  const chat =
    observer && team.roster.some((m) => !m.retired && m.name === observer)
      ? board.messages.filter((m) => m.author === observer || m.seen.includes(observer))
      : board.messages;
  const [query, search] = useState("");
  const [sort, order] = useState("roster");
  const interrupt = useInterrupt();
  type Member = Swarm["members"][number];
  const live = swarm.members.filter((m) => m.status !== "paused");
  const states = new Set(live.map((m) => m.status));
  function running(m: Member) {
    return m.jobs.filter((j) =>
      j.worker ? assignmentLive(j.worker) : j.thread && isActive(j.thread),
    );
  }
  function inspectAgent(m: Member) {
    return (
      <Button size="xs" variant="secondary" onClick={() => view(m.agent.name)}>
        <T>Inspect agent</T>
      </Button>
    );
  }
  function controls(m: Member) {
    const name = m.agent.name;
    const thread = m.primary?.thread;
    return (
      <>
        {thread && (
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              title={gt`Open side thread for ${{ name }}`}
              aria-label={gt`Open side thread for ${{ name }}`}
              onClick={() => show({ tab: "thread", thread: thread.id })}
            >
              <PanelRight />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              title={gt`Changes by ${{ name }}`}
              aria-label={gt`Changes by ${{ name }}`}
              onClick={() => show({ tab: "changes", thread: thread.id })}
            >
              <FileDiff />
            </Button>
          </>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Edit ${{ name }}`}
          onClick={() => setEdit(m.agent)}
        >
          <Pencil />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={m.agent.paused}
          aria-label={gt`Mention ${{ name }}`}
          onClick={() => mention(m.agent)}
        >
          <AtSign />
        </Button>
        {!!running(m).length && (
          <Button
            size="icon-sm"
            variant="ghost-destructive"
            title={gt`Stop ${{ name }}`}
            aria-label={gt`Stop ${{ name }}`}
            onClick={() => confirm(running(m))}
          >
            <Square />
          </Button>
        )}
      </>
    );
  }
  const visible = swarm.members.filter((m) =>
    [
      m.agent.name,
      m.agent.handle,
      m.primary?.thread?.title,
      labels[m.status],
      m.primary?.thread?.modelSelection.model,
    ].some((s) => s?.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const keyFor = (m: Member) =>
    sort === "name"
      ? m.agent.name
      : sort === "status"
        ? labels[m.status]
        : (m.primary?.thread?.modelSelection.model ?? "");
  if (sort !== "roster") visible.sort((a, b) => keyFor(a).localeCompare(keyFor(b)));
  const agents = profileName
    ? swarm.members.filter((m) => m.agent.name === profileName)
    : tab === "map"
      ? []
      : visible;
  const checked = agents.filter((m) => selected.includes(m.agent.name));
  const checkedNames = checked.map((m) => m.agent.name);
  const grid = tab === "grid" && !profileName;
  return (
    <section>
      {!profileName && (
        <>
          <div className="flex flex-wrap items-center gap-1 px-4 py-3">
            {(["map", "chat", "grid", "list"] as const).map((mode) => (
              <Button
                key={mode}
                variant={tab === mode ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={tab === mode}
                onClick={() => setTab(mode)}
              >
                {mode === "map"
                  ? gt`Map`
                  : mode === "chat"
                    ? gt`Chat`
                    : mode === "grid"
                      ? gt`Grid`
                      : gt`List`}
              </Button>
            ))}
            <div className="flex-1" />
            <Button variant="ghost" size="sm" onClick={() => setEdit(null)}>
              <Plus />
              <T>New agent</T>
            </Button>
            <Button size="sm" disabled={team.frozen} onClick={() => scale(true)}>
              <Users />
              <T>Scale swarm</T>
            </Button>
          </div>
          {tab !== "map" && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-5 pb-3 text-xs text-muted-foreground">
              <span>{gt`${{ count: team.agents.length }} available on Home`}</span>
              {[...states].map((status) => (
                <span key={status} className={styles["agent-status"]} data-status={status}>
                  {live.filter((m) => m.status === status).length} {labels[status]}
                </span>
              ))}
            </div>
          )}
          {tab === "chat" ? (
            <div className="divide-y divide-border">
              <div className="flex items-center gap-2 p-3 text-xs">
                <select
                  aria-label={gt`Agent activity`}
                  className="rounded-md bg-background px-2 py-1"
                  value={observer}
                  onChange={(e) => observe(e.target.value)}
                >
                  <option value="">{gt`All activity`}</option>
                  {team.roster
                    .filter((a) => !a.retired)
                    .map((a) => (
                      <option key={a.name} value={a.name}>
                        {a.name}
                      </option>
                    ))}
                </select>
                {observer && (
                  <span className="text-muted-foreground">
                    <T>Posted or read by this agent</T>
                  </span>
                )}
              </div>
              {chat.length === 0 && (
                <p className="p-5 text-sm text-muted-foreground">
                  <T>Agent updates will appear here.</T>
                </p>
              )}
              {chat
                .slice()
                .reverse()
                .map((m) => (
                  <button
                    key={m.id}
                    className="flex w-full items-start gap-3 px-5 py-3 text-start text-sm hover:bg-muted/40"
                    onClick={() => home(m.root)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <strong>{m.author}</strong>
                        <span className="text-xs text-muted-foreground">
                          <PostTime timestamp={m.at} />
                        </span>
                      </span>
                      <span className="line-clamp-4 whitespace-pre-wrap break-words">{m.text}</span>
                    </span>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </button>
                ))}
              {board.more && (
                <Button onClick={more} variant="ghost" className="w-full" size="sm">
                  <T>Show more</T>
                </Button>
              )}
            </div>
          ) : tab === "map" ? (
            <AgentMap
              board={board}
              error={boardError}
              members={swarm.members}
              home={home}
              actions={inspectAgent}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b px-5 py-2">
                <Checkbox
                  aria-label={gt`Select visible agents`}
                  checked={!!agents.length && checked.length === agents.length}
                  indeterminate={!!checked.length && checked.length < agents.length}
                  onCheckedChange={(on) => select(on ? agents.map((m) => m.agent.name) : [])}
                />
                <Input
                  type="search"
                  placeholder={gt`Search agents`}
                  aria-label={gt`Search agents`}
                  className="max-w-56"
                  value={query}
                  onChange={(e) => {
                    search(e.target.value);
                    select([]);
                  }}
                />
                <select
                  aria-label={gt`Sort agents`}
                  className="bg-background text-xs text-muted-foreground"
                  value={sort}
                  onChange={(e) => order(e.target.value)}
                >
                  <option value="roster">{gt`Team order`}</option>
                  <option value="name">{gt`Name`}</option>
                  <option value="status">{gt`Status`}</option>
                  <option value="model">{gt`Model`}</option>
                </select>
                {checked.length > 0 && (
                  <>
                    <span className="ml-auto text-xs">{gt`${{ count: checked.length }} selected`}</span>
                    {checked.some((m) => !m.agent.paused) && (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => {
                          team.pause(checkedNames, true);
                          select([]);
                        }}
                      >
                        <T>Pause new tasks</T>
                      </Button>
                    )}
                    {checked.some((m) => m.agent.paused) && (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => {
                          team.pause(checkedNames, false);
                          select([]);
                        }}
                      >
                        <T>Resume</T>
                      </Button>
                    )}
                    {checked.some((m) => running(m).length) && (
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        onClick={() => {
                          confirm(checked.flatMap(running));
                          select([]);
                        }}
                      >
                        <T>Stop selected</T>
                      </Button>
                    )}
                  </>
                )}
              </div>
              {!agents.length && (
                <div className={styles["relay-empty"]}>
                  <T>No matching agents</T>
                </div>
              )}
            </>
          )}
        </>
      )}
      <div
        className={
          grid
            ? "grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-2 p-4"
            : undefined
        }
      >
        {agents.map((m) => {
          const { agent, primary, status, jobs } = m;
          const recent = primary?.thread;
          const count = jobs.filter((j) => j.thread).length;
          return (
            <div
              className={
                grid
                  ? "flex flex-wrap items-center gap-1 rounded-lg border p-3"
                  : "flex flex-wrap items-center gap-1 border-b border-border px-4 py-2"
              }
              key={agent.handle}
            >
              {!profileName && (
                <Checkbox
                  aria-label={gt`Select ${{ name: agent.name }}`}
                  checked={selected.includes(agent.name)}
                  onCheckedChange={(on) =>
                    select((old) =>
                      on ? [...old, agent.name] : old.filter((n) => n !== agent.name),
                    )
                  }
                />
              )}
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
                      {labels[status]}
                    </span>
                    <span className="text-xs text-muted-foreground">{gt`Threads · ${{ count }}`}</span>
                  </span>
                  {agent.instructions && (
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {agent.instructions}
                    </span>
                  )}
                  {recent && (
                    <span className="flex gap-2 text-xs text-muted-foreground">
                      <span className="truncate">{assignmentTitle(agent.name, recent.title)}</span>
                      <span className="shrink-0">
                        <PostTime timestamp={activityTime(recent)} />
                      </span>
                    </span>
                  )}
                </span>
                {!profileName && !grid && (
                  <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
                )}
              </button>
              <div
                className={
                  grid
                    ? "flex w-full items-center gap-1 border-t pt-1"
                    : "flex max-w-full items-center gap-1"
                }
              >
                {recent && (
                  <span className="mr-auto max-w-36 truncate text-xs text-muted-foreground">
                    {recent.modelSelection.model}
                  </span>
                )}
                {controls(m)}
              </div>
            </div>
          );
        })}
      </div>
      {profileName && (
        <section className="border-b px-5 py-3 text-xs">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <strong>
              <T>Assignments</T>
            </strong>
            {agents.map((m) => (
              <Button
                key={m.agent.name}
                size="xs"
                variant="outline"
                onClick={() => team.pause([profileName], !m.agent.paused)}
              >
                {m.agent.paused ? gt`Resume` : gt`Pause new tasks`}
              </Button>
            ))}
          </div>
          <div className="max-h-[50vh] overflow-y-auto">
            {board.tasks
              .filter((t) =>
                t.workers.some(
                  (w) =>
                    w.name === profileName && (!t.key.startsWith("peer-") || assignmentLive(w)),
                ),
              )
              .toReversed()
              .sort(
                (a, b) =>
                  Number(b.workers.some((w) => w.name === profileName && assignmentLive(w))) -
                  Number(a.workers.some((w) => w.name === profileName && assignmentLive(w))),
              )
              .map((t) => {
                const worker = t.workers.find((w) => w.name === profileName)!;
                const title =
                  t.title?.split("\n")[0] ||
                  board.messages.find((m) => m.id === t.root)?.text ||
                  gt`Home conversation`;
                const current = assignmentLive(worker);
                return (
                  <div key={t.key} className="space-y-2 border-t py-3">
                    <button
                      className="block w-full truncate text-start text-sm font-medium hover:underline"
                      onClick={() => goal(t.root)}
                    >
                      {title}
                    </button>
                    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                      <PostTime timestamp={t.at} />
                      <span>{runLabels.state(worker.state)}</span>
                      <span>{worker.model}</span>
                      <span>
                        {runLabels.mode(worker.requestedMode)} →{" "}
                        {runLabels.mode(worker.resolvedMode)}
                      </span>
                    </div>
                    {worker.reason && (
                      <p className="text-warning">
                        {runLabels.reason(worker.reason)} {worker.error}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1">
                      <Button size="xs" variant="ghost" onClick={() => goal(t.root)}>
                        <T>Open goal</T>
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => home(t.root)}>
                        <T>Open in Home</T>
                      </Button>
                      {current ? (
                        <Button
                          size="xs"
                          variant="destructive-outline"
                          disabled={worker.state === "stopping"}
                          onClick={() =>
                            void interrupt(project.environmentId, worker.threadId, worker)
                          }
                        >
                          <T>Stop run</T>
                        </Button>
                      ) : (
                        !t.missingPlan &&
                        !t.key.startsWith("peer-") && (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              delegate(handoff === t.key ? "" : t.key);
                              address("");
                            }}
                          >
                            <T>Reassign</T>
                          </Button>
                        )
                      )}
                    </div>
                    {handoff === t.key && !current && (
                      <div className="space-y-2 py-2">
                        <select
                          className="rounded-md border bg-background p-1"
                          aria-label={gt`Reassign`}
                          value={to}
                          onChange={(e) => address(e.target.value)}
                        >
                          <option value="">{gt`Choose an agent`}</option>
                          {team.agents
                            .filter((a) => a.name !== profileName)
                            .map((a) => (
                              <option key={a.name}>{a.name}</option>
                            ))}
                        </select>
                        {to && (
                          <NewTask
                            key={to}
                            inline
                            initialProject={repo}
                            projects={[project]}
                            initialText={
                              "@" +
                              to +
                              " " +
                              gt`Review the shared thread and take over the remaining work from ${{ name: profileName }}.`
                            }
                            reply={{
                              root: t.root,
                              space,
                              peers: t.workers,
                              target: to,
                              ...(t.repositories ? { repositories: t.repositories } : {}),
                            }}
                            assigned={() => delegate("")}
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </section>
      )}
      <Dialog
        open={!!stopping.length}
        onOpenChange={(v) => {
          if (!v) confirm([]);
        }}
      >
        <DialogPopup className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Stop selected</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {stopping.map((j) => (
              <div key={j.id} className="flex items-center gap-2 border-b py-2 text-xs">
                <span className="truncate">
                  {j.name} ·{" "}
                  {assignmentTitle(
                    j.name,
                    j.thread?.title ?? board.tasks.find((t) => t.root === j.root)?.title ?? j.id,
                  )}
                </span>
                <Button
                  size="xs"
                  variant="destructive-outline"
                  className="ms-auto"
                  onClick={() => {
                    confirm([]);
                    void interrupt(project.environmentId, j.id, j.worker);
                  }}
                >
                  <T>Stop run</T>
                </Button>
              </div>
            ))}
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" onClick={() => confirm([])}>
              <T>Cancel</T>
            </Button>
            {stopping.length > 1 && (
              <Button
                variant="destructive"
                onClick={() => {
                  for (const j of stopping) void interrupt(project.environmentId, j.id, j.worker);
                  confirm([]);
                }}
              >
                <T>Stop selected</T> ({stopping.length})
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      {scaling && (
        <ScaleSwarm
          team={team}
          project={project}
          swarm={swarm}
          board={board}
          close={() => scale(false)}
        />
      )}
      {edit !== undefined && (
        <ProfileEditor
          project={project}
          team={team}
          profile={edit}
          close={() => setEdit(undefined)}
        />
      )}
    </section>
  );
}
