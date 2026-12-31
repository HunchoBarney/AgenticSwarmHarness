import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { Fragment, use, useState, useRef } from "react";
import * as Schema from "effect/Schema";
import {
  ArrowLeft,
  Bell,
  Target,
  Bookmark,
  Blocks,
  ChartNoAxesColumn,
  PanelRightOpen,
  ChevronDown,
  ChevronRight,
  Home as House,
  LoaderCircle,
  PanelsTopLeft,
  Mail,
  MessageCircle,
  SquarePen,
  Plus,
  Search,
  Settings,
  UsersRound,
  UserRound,
} from "lucide-react";
import {
  assignmentLive,
  activityTime,
  swarmOverview,
  type SwarmStatus,
  assignedAgent,
  feedStatus,
  feedConversations,
  type RelayAgent,
} from "@t3tools/client-runtime/relay-feed";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  useProjects,
  useQuietThreadShells,
  useAllEnvironmentShellsBootstrapped,
} from "../../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironment } from "../../state/environments";
import { openCommandPalette } from "../../commandPaletteBus";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { isElectron } from "../../env";
import { pickHomeProject } from "../../homeDraft";
import { HomeSidebar } from "../AppSidebarLayout";
import { SidebarChromeHeader } from "../sidebar/SidebarChrome";
import {
  SidebarContent,
  SidebarInset,
  SidebarFooter,
  SidebarMenuButton,
  useSidebarMobile,
} from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { ProjectFavicon } from "../ProjectFavicon";
import { useRelayLabels } from "./Identity";
import { Dashboard, type Panel } from "./Dashboard";
import { ConnectedApps } from "./ConnectedApps";
import { Goals } from "./Goals";
import { NewTask } from "./NewTask";
import { projectKey, selectRelayProject, useRelayProjectKey } from "./project";
import { useDiscussionLinks } from "./DiscussionHost";
import { Post } from "./Post";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { RelayMessages } from "../chat/relayMessages";
import { RelayThread } from "./RelayThread";
import { useOperations, ticketKey, type Operations } from "./operations";
import { hasBoard, useBoard, type Snapshot } from "./Swarm";
import { BoardFeed, StopSwarm } from "./BoardFeed";
import { ProjectMenu, ProjectSettings } from "./Projects";
import { RoomEditor, RoomsBar } from "./SwarmRooms";
import { ownerName, TeamContext, useTeam, type SwarmRoom } from "./roster";
import { PanelResize } from "./PanelResize";
import { AgentDirectory } from "./AgentDirectory";
import type { Choices } from "./ComposerTools";
import { Library } from "./Library";
import { PostTime } from "./PostText";
const widthSchema = Schema.NullOr(Schema.Finite);

type View = "Home" | "needs-you" | "Bookmarks" | "Messages" | "Agents" | "Goals";
const bookmarkSchema = Schema.Array(Schema.String);
const addRepository = () => openCommandPalette({ open: "add-project" });

function keyOf(thread: EnvironmentThreadShell) {
  return scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
}
function repoOf(thread: EnvironmentThreadShell) {
  return scopedProjectKey({ environmentId: thread.environmentId, projectId: thread.projectId });
}
export function RelayHome() {
  const gt = useGT();
  const labels = useRelayLabels();
  const sidebar = use(HomeSidebar);
  const { setOpenMobile } = useSidebarMobile();
  const projects = useProjects().filter((p) => !p.archivedAt);
  const online = useConnectedEnvironmentIds();
  const all = useQuietThreadShells();
  const loaded = useAllEnvironmentShellsBootstrapped();
  const selectedKey = useRelayProjectKey();
  const primary = usePrimaryEnvironment();
  const [apps, showApps] = useState(false);
  const current = pickHomeProject({
    projects,
    threads: all,
    primary,
    connectedEnvironmentIds: online,
    selectedKey,
  });
  const machine = current?.environmentId ?? primary?.environmentId;
  const repo = current ? projectKey(current) : "";
  const [space, chooseSpace] = useLocalStorage("relay.active-swarm.v1." + repo, "", Schema.String);
  const team = useTeam(repo, space);
  const [operations, saveOperations] = useOperations(repo);
  const accepted = new Set([
    ...operations.accepted,
    ...operations.tickets.filter((t) => t.status === "done").map(ticketKey),
  ]);
  const [manage, settings] = useState("");
  const [editor, edit] = useState<{ repo: string; room: SwarmRoom | null } | null>(null);

  const [width, saveWidth] = useLocalStorage("relay.panelWidth.v1", null, widthSchema);
  const links = useDiscussionLinks(repo);
  const [view, setView] = useState<View>("Home");
  const [agentName, setAgentName] = useState("");
  const [query, setQuery] = useState("");
  const [goalRoot, seek] = useState("");
  const [focus, setFocus] = useState<{
    repo: string;
    title: string;
    include: string;
    message?: string | undefined;
    status?: SwarmStatus;
  } | null>(null);
  const focused = focus?.repo === repo && view === "Home" ? focus : null;
  const [limit, setLimit] = useState(20);
  const [saved, setSaved] = useLocalStorage("relay.bookmarks.v1", [], bookmarkSchema);

  const [chat, setChat] = useState<{ repo: string; id: ThreadId | null } | null>(null);
  const bookmarkPrefix = "board:" + repo + "#";
  const topics = saved
    .filter((k) => k.startsWith(bookmarkPrefix))
    .map((k) => k.slice(bookmarkPrefix.length));
  const source = useBoard(
    repo,
    query.trim(),
    limit,
    view === "Bookmarks"
      ? topics.join(",")
      : view === "Goals"
        ? goalRoot
        : (focused?.include ?? ""),
    view === "needs-you",
    view === "Agents" && !agentName,
  );
  const topic = focused && !focused.status ? focused.include : "";
  const filterRoom = (view === "Home" && (!!space || !!topic)) || view === "Agents";
  const same = (item: { space?: string | undefined; root?: string }) =>
    topic ? item.root === topic : (item.space ?? "") === space;
  const board = filterRoom
    ? {
        ...source,
        data: {
          ...source.data,
          tasks: source.data.tasks.filter(same),
          messages: source.data.messages.filter(same),
          ...(source.data.activity ? { activity: source.data.activity.filter(same) } : {}),
        },
      }
    : source;
  const identities = new Map(
    source.data.tasks.flatMap((task) => task.workers.map((w) => [w.threadId, w.name] as const)),
  );
  const agentOf = (t: EnvironmentThreadShell) => {
    const name = identities.get(t.id);
    if (name) return team.history.find((a) => a.name === name);
    if (!hasBoard() || links[t.id] || t.group?.id.startsWith("relay-"))
      return assignedAgent(t.title, team.history);
    return undefined;
  };
  const [seen, markSeen] = useLocalStorage("relay.mentions." + repo, [], bookmarkSchema);
  const alerts = board.data.mentions.filter((id) => !seen.includes(id));
  const questions = new Set(
    board.data.messages.filter((m) => board.data.mentions.includes(m.id)).map((m) => m.root),
  );
  const messages = new Map<string, string>();
  const byId = new Map(board.data.messages.map((m) => [m.id, m.text]));
  for (const task of board.data.tasks) {
    if (task.key.startsWith("peer-")) continue;
    const original = byId.get(task.id);
    if (original) for (const worker of task.workers) messages.set(worker.messageId, original);
  }
  const boardThreads = new Set(
    source.data.tasks.flatMap((task) => task.workers.map((w) => w.threadId)),
  );
  function newChat() {
    if (!current) {
      addRepository();
      return;
    }
    setQuery("");
    setSearching(false);
    setChat({ repo, id: null });
  }
  function conversationId(t: EnvironmentThreadShell) {
    return links[t.id] ?? (t.group?.id.startsWith("relay-") ? t.group.id : undefined);
  }
  const [composer, setComposer] = useState<
    RelayAgent | string | { text: string; choices: Choices } | null
  >(null);
  const [desk, setDesk] = useState<{ repo: string; panel: Panel; visible: boolean } | null>(null);
  const activeDesk = desk?.repo === repo ? desk : null;
  const panel = activeDesk?.panel ?? { tab: "overview" as const };
  const [searching, setSearching] = useState(false);
  function reveal(next: Panel) {
    setDesk({ repo, panel: next, visible: true });
  }
  function closePanel() {
    setDesk({ repo, panel, visible: false });
  }
  const scroller = useRef<HTMLDivElement>(null);
  const threads = all
    .filter(
      (t) =>
        repoOf(t) === repo &&
        !t.deletedAt &&
        !t.archivedAt &&
        (t.latestRun || t.visibleItemCount || t.hasPendingUserInput || t.hasPendingApprovals),
    )
    .sort((a, b) => Date.parse(activityTime(b)) - Date.parse(activityTime(a)));
  const combined = view === "Home" && !space && !topic;
  const activeNames = new Set(
    board.data.tasks.flatMap((t) => t.workers.filter(assignmentLive).map((w) => w.name)),
  );
  const participants = new Set(board.data.tasks.flatMap((t) => t.workers.map((w) => w.name)));
  const roster = (combined ? team.allMembers : team.roster).filter(
    (member) =>
      (!topic || participants.has(member.name)) &&
      (!member.retired || member.name === agentName || activeNames.has(member.name)),
  );
  const names = new Set(roster.map((m) => m.name));
  const localThreads = threads.filter((t) => {
    const agent = agentOf(t);
    if (topic)
      return board.data.tasks.some((task) => task.workers.some((w) => w.threadId === t.id));
    return !agent || names.has(agent.name);
  });
  const swarm = swarmOverview(
    roster,
    localThreads,
    (combined ? source.data.tasks : source.data.tasks.filter(same)).map((t) =>
      accepted.has(t.key) && !t.workers.some(assignmentLive) ? { ...t, workers: [] } : t,
    ),
    agentOf,
  );
  const matches = focused?.status
    ? swarm.members.flatMap((m) =>
        m.status === focused.status ? m.jobs.filter((j) => j.status === focused.status) : [],
      )
    : [];
  const matchingThreads = new Set(matches.map((j) => j.id));
  const roots = !focused
    ? null
    : focused.status
      ? new Set(matches.flatMap((j) => (j.root ? [j.root] : [])))
      : new Set([focused.include]);
  const chatting = view === "Messages" && chat?.repo === repo && !!current;
  const selectedChat = chatting && threads.find((t) => t.id === chat?.id);
  const needs = alerts.length + threads.filter((t) => feedStatus(t) === "needs-you").length;
  const search = query.trim().toLowerCase();
  const entries = threads.filter((t) => {
    if (view === "Goals") return false;
    const agent = agentOf(t);
    if ((view === "Home" || view === "Agents") && (board.loading || boardThreads.has(t.id)))
      return false;
    if (filterRoom && !localThreads.includes(t)) return false;
    if (focused && !matchingThreads.has(t.id)) return false;
    if (view === "Messages" && agent) return false;
    if ((view === "Home" || view === "Agents") && !agent) return false;
    if (view === "Bookmarks" && !saved.includes(keyOf(t))) return false;
    if (view === "needs-you" && feedStatus(t) !== view) return false;
    if (agentName && agent?.name !== agentName) return false;
    return (
      !search ||
      [
        agent?.name,
        agent?.handle,
        t.title,
        t.branch,
        t.modelSelection.model,
        t.runtime?.providerName,
        t.providerInstanceId,
      ]
        .join(" ")
        .toLowerCase()
        .includes(search)
    );
  });
  function show(next: View, name = "") {
    // A full-width dashboard can obscure the navigation target on small windows.
    if (
      activeDesk?.visible &&
      scroller.current &&
      getComputedStyle(scroller.current).visibility === "hidden"
    )
      closePanel();
    if (next === "needs-you") markSeen(board.data.mentions);
    if ((next === "Agents" && !name) || next === "Goals") closePanel();
    if ((view === "Agents" || view === "Goals") && next === "Home" && !activeDesk?.visible)
      setDesk(null);
    seek("");
    setView(next);
    setFocus(null);
    setAgentName(name);
    setSearching(false);
    setQuery("");
    setChat(null);
    setLimit(20);
    scroller.current?.scrollTo(0, 0);
  }
  function inspectAgent(name: string) {
    chooseSpace(team.rooms.find((r) => r.profiles.some((p) => p.name === name))?.id ?? space);
    show("Agents", name);
  }
  function openGoal(root: string) {
    show("Goals");
    seek(root);
  }
  function openTopic(root?: string, message?: string) {
    show("Home");
    if (!root) return;
    const task = source.data.tasks.find((t) => t.root === root);
    const room = task?.space ?? source.data.messages.find((m) => m.root === root)?.space ?? space;
    chooseSpace(room);
    const name = team.rooms.find((r) => r.id === room)?.name;
    setFocus({
      repo,
      title:
        (room ? name : gt`General`) + " · " + (task?.title?.split("\n")[0] ?? gt`Conversation`),
      include: root,
      message,
    });
  }
  function switchRoom(id: string) {
    chooseSpace(id);
    setComposer(null);
    show(view === "Agents" ? "Agents" : "Home");
  }
  function selectProject(key: string) {
    if (key !== repo) {
      setDesk(null);
    }
    selectRelayProject(key);
    setComposer(null);
    show("Home");
  }
  function assigned(key: string) {
    setComposer(null);
    selectProject(key);
    show("Home");
  }
  function toggleAgent(name: string) {
    show("Home", agentName === name ? "" : name);
  }
  function post(t: EnvironmentThreadShell, first: boolean, connected = false) {
    const key = keyOf(t);
    return (
      <Post
        key={key}
        thread={t}
        repository={current ?? undefined}
        project={current?.title ?? gt`Workspace`}
        filter={(name) => {
          toggleAgent(name);
        }}
        first={first}
        groupId={conversationId(t)}
        connected={connected}
        reviewChanges={() => reveal({ tab: "changes", thread: t.id })}
        openPanel={() => reveal({ tab: "thread", thread: t.id })}

        bookmarked={saved.includes(key)}
        toggleBookmark={() =>
          setSaved((prev) =>
            prev.includes(key) ? prev.filter((id) => id !== key) : [...prev, key],
          )
        }
      />
    );
  }
  const hasFilters = Boolean(agentName || search || focused);
  const home = view === "Home";
  const timeline = home ? feedConversations(entries, links) : entries.map((t) => [t]);
  return (
    <TeamContext value={{ ...team, member: agentOf }}>
      <RelayMessages value={messages}>
        {sidebar(
          <>
            <SidebarChromeHeader isElectron={isElectron} />
            <SidebarContent onClick={() => setOpenMobile(false)}>
              <div className="flex flex-col gap-0.5 px-(--sidebar-content-inset)">
                <ProjectMenu
                  projects={projects}
                  current={current}
                  threads={all}
                  select={selectProject}
                  manage={() => settings(repo)}
                />
                <SidebarMenuButton isActive={home} onClick={() => show("Home")}>
                  <House />
                  <T>Home</T>
                </SidebarMenuButton>
                <SidebarMenuButton
                  isActive={view === "needs-you"}
                  onClick={() => show("needs-you")}
                  aria-label={gt`Notifications`}
                >
                  <Bell />
                  <T>Notifications</T>
                  {needs > 0 && (
                    <span className="ml-auto text-xs text-muted-foreground">{needs}</span>
                  )}
                </SidebarMenuButton>
                <SidebarMenuButton isActive={view === "Messages"} onClick={() => show("Messages")}>
                  <Mail />
                  <T>Messages</T>
                </SidebarMenuButton>
                <SidebarMenuButton isActive={view === "Goals"} onClick={() => show("Goals")}>
                  <Target />
                  <T>Goals</T>
                </SidebarMenuButton>
                <SidebarMenuButton isActive={view === "Agents"} onClick={() => show("Agents")}>
                  <UsersRound />
                  <T>Agents</T>
                </SidebarMenuButton>
                <SidebarMenuButton
                  isActive={view === "Bookmarks"}
                  onClick={() => show("Bookmarks")}
                >
                  <Bookmark />
                  <T>Bookmarks</T>
                </SidebarMenuButton>
                <div className="mx-2 my-2 h-px bg-sidebar-border" />
                <SidebarMenuButton render={<Link to="/workspace" />}>
                  <PanelsTopLeft />
                  <T>Workspace</T>
                </SidebarMenuButton>
                <SidebarMenuButton render={<Link to="/usage" />}>
                  <ChartNoAxesColumn />
                  <T>Usage</T>
                </SidebarMenuButton>
                <SidebarMenuButton
                  onClick={() => {
                    showApps(true);
                    setOpenMobile(false);
                  }}
                  disabled={!machine}
                >
                  <Blocks />
                  <T>Connected apps</T>
                </SidebarMenuButton>
                <SidebarMenuButton render={<Link to="/settings/providers" />}>
                  <Settings />
                  <T>Settings</T>
                </SidebarMenuButton>
              </div>
            </SidebarContent>
            <SidebarFooter>
              <SidebarMenuButton
                size="lg"
                render={<Link to="/settings/connections" />}
                aria-label={gt`Connections`}
                onClick={() => setOpenMobile(false)}
              >
                <UserRound />
                <span className="min-w-0 truncate">
                  {ownerName}
                  <small className="block text-xs text-muted-foreground">
                    {online.length ? gt`Connected` : gt`Offline`}
                  </small>
                </span>
                <ChevronRight className="ml-auto" />
              </SidebarMenuButton>
            </SidebarFooter>
          </>,
        )}
        <SidebarInset className="h-dvh min-h-0 overflow-hidden" aria-label={gt`Relay`}>
          <div className={styles["relay-home"]}>
            <div
              className={styles["relay-grid"]}
              style={
                width === null ? undefined : { ["--relay-panel-width" as string]: width + "px" }
              }
              data-panel={
                !current || activeDesk?.visible === false ? "hidden" : activeDesk ? "open" : "auto"
              }
              data-detail={Boolean(panel.path || panel.tab === "thread")}
            >
              <section className={styles["feed"]}>
                <WorkspacePageHeader electron={isElectron} className="border-b border-border">
                  {(!home || hasFilters) && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={chatting ? gt`Messages` : gt`Back to feed`}
                      onClick={() =>
                        show(
                          chatting
                            ? "Messages"
                            : agentName && view === "Agents"
                              ? "Agents"
                              : "Home",
                        )
                      }
                    >
                      <ArrowLeft />
                    </Button>
                  )}
                  <h1 className="shrink-0 truncate text-sm font-medium max-w-30">
                    {view === "Agents" && agentName
                      ? agentName
                      : view === "needs-you"
                        ? gt`Notifications`
                        : labels[view]}
                  </h1>
                  {(home || view === "Agents" || view === "Goals") && current && (
                    <StopSwarm
                      project={current}
                      threads={threads}
                      data={board.data}
                      {...(topic ? { root: topic } : filterRoom ? { space } : {})}
                    />
                  )}
                  {view === "Messages" && !chatting && (
                    <Button
                      size="sm"
                      variant="secondary"

                      onClick={newChat}
                    >
                      <SquarePen />
                      <span className={styles["chat-action-label"]}>
                        <T>New chat</T>
                      </span>
                    </Button>
                  )}
                  <div className={styles["repo-picker"]}>
                    {current && (
                      <label aria-description={current.workspaceRoot}>
                        <ProjectFavicon project={current} className="size-3.5 shrink-0" />
                        <span>{current.title}</span>
                        <ChevronDown size={13} />
                        <select
                          aria-label={gt`Project`}
                          value={repo}
                          onChange={(e) => selectProject(e.target.value)}
                        >
                          {projects.map((p) => (
                            <option key={projectKey(p)} value={projectKey(p)}>
                              {p.title} · {p.workspaceRoot}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <Button
                      size={current ? "icon-sm" : "sm"}
                      variant="ghost"
                      aria-label={current ? gt`Manage project` : gt`New project`}
                      title={current ? gt`Manage project` : gt`New project`}
                      onClick={current ? () => settings(repo) : addRepository}
                    >
                      <Plus />
                      {!current && <T>Add repository</T>}
                    </Button>
                  </div>
                  {!chatting &&
                    view !== "Goals" &&
                    view !== "Bookmarks" &&
                    (view !== "Agents" || agentName) && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={gt`Search tasks`}
                        aria-pressed={searching}
                        onClick={() => {
                          setSearching(!searching);
                          setQuery("");
                        }}
                      >
                        <Search />
                      </Button>
                    )}
                  {current && (
                    <div className={styles["open-panel"]}>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={gt`Repository dashboard`}
                        onClick={() => reveal(panel)}
                      >
                        <PanelRightOpen />
                      </Button>
                    </div>
                  )}
                </WorkspacePageHeader>
                {current && (home || (view === "Agents" && !agentName)) && (
                  <RoomsBar
                    team={team}
                    agents={!home}
                    select={switchRoom}
                    edit={(room) => edit({ room, repo })}
                  />
                )}
                {searching && (
                  <div className="shrink-0 border-b border-border px-4">
                    <label className={styles["relay-search"]}>
                      <Search size={15} />
                      <input
                        type="search"
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setSearching(false);
                            setQuery("");
                          }
                        }}
                        aria-label={gt`Search tasks`}
                        placeholder={gt`Search`}
                        value={query}
                        onChange={(e) => {
                          setQuery(e.target.value);
                          setLimit(20);
                          scroller.current?.scrollTo(0, 0);
                        }}
                      />
                    </label>
                  </div>
                )}
                {chatting &&
                  chat &&
                  current &&
                  (chat.id ? (
                    selectedChat ? (
                      <RelayThread
                        thread={selectedChat}
                        changes={() => reveal({ tab: "changes", thread: selectedChat.id })}
                      />
                    ) : (
                      <p className="p-4 text-sm text-muted-foreground">
                        <T>Loading…</T>
                      </p>
                    )
                  ) : (
                    <div className="flex min-h-0 flex-1 flex-col justify-center overflow-auto scrollbar-gutter-both">
                      <div className="mx-auto w-full max-w-3xl">
                        <h2 className="text-center text-lg">
                          <T>New chat</T>
                        </h2>
                        <NewTask
                          key={"chat" + repo}
                          initialProject={repo}
                          inline
                          projects={projects}
                          assigned={assigned}
                          solo={(id) => setChat({ repo, id })}
                        />
                      </div>
                    </div>
                  ))}
                <div hidden={!!chatting} className={styles["relay-timeline"]} ref={scroller}>
                  <div
                    className={
                      (view === "Agents" && !agentName) || view === "Goals"
                        ? "mx-auto max-w-7xl"
                        : styles["timeline-inner"]
                    }
                  >
                    {home && !focused && current && (
                      <QueueStatus
                        operations={operations}
                        board={source.data}
                        space={space}
                        goals={openGoal}
                        toggle={() =>
                          saveOperations((old) => ({ ...old, continuous: !old.continuous }))
                        }
                      />
                    )}
                    <div hidden={!home || !!focused}>
                      <NewTask
                        inline
                        key={repo + ":" + space}
                        space={space}
                        initialProject={repo}
                        projects={projects}
                        assigned={assigned}
                      />
                    </div>
                    {hasFilters && view !== "Agents" && (
                      <div className={styles["relay-filter"]}>
                        <span>
                          {[focused?.title, agentName, query].filter(Boolean).join(" · ")}
                        </span>
                        <button className={styles["relay-text-button"]} onClick={() => show(view)}>
                          <T>Clear</T>
                        </button>
                      </div>
                    )}
                    {view === "Bookmarks" && current && (
                      <Library
                        key={"bookmarks:" + repo}
                        project={current}
                        count={entries.length + topics.length}
                        compose={setComposer}
                        apps={() => showApps(true)}
                      />
                    )}
                    {view === "Agents" && current && (
                      <AgentDirectory
                        key={"agents:" + repo + ":" + space}
                        space={space}
                        repo={repo}
                        project={current}
                        board={board.data}
                        boardError={board.error}
                        more={() => setLimit(limit + 20)}
                        show={reveal}
                        home={openTopic}
                        goal={openGoal}
                        swarm={swarm}
                        profileName={agentName}
                        mention={setComposer}
                        view={(name) => show("Agents", name)}
                      />
                    )}
                    {(home ||
                      view === "Bookmarks" ||
                      view === "needs-you" ||
                      (view === "Agents" && !!agentName)) &&
                      current && (
                        <BoardFeed
                          roots={
                            view === "Bookmarks"
                              ? new Set(topics)
                              : view === "needs-you"
                                ? questions
                                : roots
                          }
                          key={"board:" + repo + ":" + space}
                          saved={saved}
                          toggle={(key) =>
                            setSaved((prev) =>
                              prev.includes(key) ? prev.filter((id) => id !== key) : [...prev, key],
                            )
                          }
                          goal={openGoal}
                          inspect={inspectAgent}
                          highlight={focused?.message}
                          project={current}
                          data={board.data}
                          error={board.error}
                          threads={threads}
                          query={search}
                          filter={agentName}
                          open={(id) => reveal({ tab: "thread", thread: id })}
                        />
                      )}
                    {view === "Goals" && current && (
                      <Goals
                        key={repo}
                        activeSpace={space}
                        project={current}
                        board={source.data}
                        error={source.error}
                        open={(id) => reveal({ tab: "thread", thread: id })}
                        home={openTopic}
                        initialRoot={goalRoot || undefined}
                        inspect={inspectAgent}
                        changes={(id) => reveal({ tab: "changes", thread: id })}
                      />
                    )}
                    {(((home && board.data.messages.some((m) => !roots || roots.has(m.root))) ||
                      (view === "needs-you" && questions.size > 0) ||
                      (view === "Agents" && !!agentName)) &&
                      !entries.length) ||
                    (view === "Goals" && current) ||
                    (view === "Agents" && !agentName && current) ||
                    (view === "Bookmarks" && current && !entries.length) ? null : !loaded &&
                      !entries.length ? (
                      <div className={styles["relay-empty"]}>
                        <LoaderCircle className="animate-spin" size={16} />
                        <T>Connecting…</T>
                      </div>
                    ) : !entries.length ? (
                      <div className={styles["relay-empty"]}>
                        {!current ? (
                          <Button variant="outline" onClick={addRepository}>
                            <Plus />
                            <T>Add repository</T>
                          </Button>
                        ) : hasFilters ? (
                          gt`No matching tasks`
                        ) : view === "needs-you" ? (
                          gt`You’re caught up`
                        ) : view === "Messages" ? (
                          <T>Ask a question or start a task with one model.</T>
                        ) : (
                          gt`Agent updates will appear here.`
                        )}
                      </div>
                    ) : (
                      timeline.slice(0, limit).map((bundle) => {
                        const t = bundle[0]!;
                        const key = keyOf(t);
                        return view === "Messages" ? (
                          <button
                            className={styles["relay-conversation"]}
                            key={key}
                            onClick={() => {
                              setSearching(false);
                              setChat({ repo, id: t.id });
                            }}
                          >
                            <MessageCircle size={17} />
                            <span className="min-w-0 flex-1">
                              <strong>{t.title}</strong>
                              <small>
                                {t.runtime?.providerName ?? t.providerInstanceId} ·{" "}
                                {t.modelSelection.model}
                              </small>
                            </span>
                            <span className="text-xs text-muted-foreground">
                              <PostTime timestamp={activityTime(t)} />
                            </span>
                            <ChevronRight size={16} />
                          </button>
                        ) : (
                          <Fragment key={home ? (conversationId(t) ?? key) : key}>
                            {bundle.map((entry, index) =>
                              post(entry, index === 0, index < bundle.length - 1),
                            )}
                          </Fragment>
                        );
                      })
                    )}
                    {view !== "Goals" &&
                      (view !== "Agents" || agentName) &&
                      (timeline.length > limit ||
                        (!focused &&
                          board.data.more &&
                          view !== "Messages" &&
                          view !== "Bookmarks")) && (
                        <button
                          className={styles["load-more"]}
                          onClick={() => setLimit(limit + 20)}
                        >
                          <T>Show more</T>
                        </button>
                      )}
                  </div>
                </div>
              </section>
              {current && activeDesk?.visible !== false && (
                <aside className={styles["relay-rail"]} aria-label={gt`Repository dashboard`}>
                  <PanelResize save={saveWidth} />
                  <Dashboard
                    key={repo}
                    project={current}
                    threads={threads}
                    panel={panel}
                    show={reveal}
                    close={closePanel}
                    ask={setComposer}
                    swarm={swarm}
                    board={board.data}
                    filtered={focused?.status}
                    mentions={alerts.length}
                    notifications={() => show("needs-you")}
                    mention={setComposer}
                    profile={inspectAgent}
                    goal={openGoal}
                    update={team.update}
                    focus={(title, include, status) => {
                      if (!status && include) {
                        openTopic(include);
                        return;
                      }
                      show("Home");
                      if (!status || status !== focused?.status)
                        setFocus({ repo, title, include, ...(status ? { status } : {}) });
                    }}
                    allAgents={() => {
                      show("Agents");
                      closePanel();
                    }}
                  />
                </aside>
              )}
            </div>
            {current && manage === repo && (
              <ProjectSettings
                key={repo}
                project={current}
                close={() => settings("")}
                newSwarm={() => {
                  settings("");
                  show("Agents");
                  edit({ repo, room: null });
                }}
                solo={() => {
                  settings("");
                  newChat();
                  setView("Messages");
                }}
              />
            )}
            {current && editor?.repo === repo && (
              <RoomEditor
                project={current}
                room={editor.room}
                team={team}
                select={(id) => {
                  chooseSpace(id);
                  setComposer(null);
                  show(editor.room ? view : "Home");
                }}
                close={() => edit(null)}
              />
            )}
            {apps && machine && (
              <ConnectedApps
                environmentId={machine}
                project={current ?? undefined}
                close={() => showApps(false)}
              />
            )}
            {composer && (
              <NewTask
                {...(typeof composer === "string"
                  ? { initialText: composer }
                  : "text" in composer
                    ? { initialText: composer.text, initialChoices: composer.choices }
                    : { initialAgent: composer })}
                initialProject={repo}
                space={space}
                projects={projects}
                close={() => setComposer(null)}
                assigned={assigned}
              />
            )}
          </div>
        </SidebarInset>
      </RelayMessages>
    </TeamContext>
  );
}

function QueueStatus({
  operations,
  board,
  space,
  goals,
  toggle,
}: {
  operations: Operations;
  board: Snapshot;
  space: string;
  goals: (id: string) => void;
  toggle: () => void;
}) {
  const gt = useGT();
  const team = use(TeamContext);
  const queued = operations.tickets.filter((t) => !space || t.space === space);
  const backlog = operations.tickets.filter((t) => t.status === "backlog").length;
  const pending =
    queued.find((t) => t.status === "blocked") ??
    queued.find(
      (t) => t.status === "ready" && !board.tasks.some((job) => job.key === ticketKey(t)),
    );
  if (!pending && !operations.continuous && !backlog) return null;
  const room = pending && team.rooms.find((r) => r.id === pending.space);
  const wait =
    pending?.note ||
    (room?.paused
      ? gt`Assignments paused`
      : room?.archived
        ? gt`Swarm archived`
        : pending?.after &&
            !operations.tickets.some((t) => t.id === pending.after && t.status === "done")
          ? gt`Waiting for a dependency`
          : "");
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
      {pending && (
        <button
          type="button"
          className="min-w-0 flex-1 text-start hover:underline"
          onClick={() => goals(pending.id)}
        >
          <strong className={wait ? "text-warning" : "text-primary"}>
            {wait ? gt`Waiting` : gt`Queued`}
          </strong>
          <span className="ms-2">{pending.title}</span>
          {wait && <span className="mt-1 block break-words">{wait}</span>}
          <span className="ms-2 text-primary">
            {pending.note ? gt`Review and retry` : gt`Open goal`}
          </span>
        </button>
      )}
      {(operations.continuous || backlog > 0) && (
        <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
          <Button variant="ghost" size="xs" onClick={() => goals("")}>
            {operations.continuous ? gt`Auto-run on` : gt`Auto-run off`} · {gt`Project backlog`}{" "}
            {backlog}
          </Button>
          <Button variant="outline" size="xs" onClick={toggle}>
            {operations.continuous ? gt`Pause backlog` : gt`Run backlog`}
          </Button>
        </div>
      )}
    </div>
  );
}
