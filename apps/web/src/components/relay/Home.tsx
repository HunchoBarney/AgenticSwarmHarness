import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { Fragment, use, useState, useRef } from "react";
import * as Schema from "effect/Schema";
import {
  ArrowLeft,
  Bell,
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
  Orbit,
  Plus,
  Search,
  Settings,
  UsersRound,
  UserRound,
} from "lucide-react";
import {
  activityTime,
  assignedAgent,
  assistant,
  feedStatus,
  feedConversations,
  relayAgents,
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
import { useRelayLabels, Avatar } from "./Identity";
import { Dashboard, type Panel, type SideDraft } from "./Dashboard";
import { ConnectedApps } from "./ConnectedApps";
import { NewTask } from "./NewTask";
import { projectKey, selectRelayProject, useRelayProjectKey } from "./project";
import { useDiscussionLinks } from "./DiscussionHost";
import { Post } from "./Post";

type View = "Home" | "needs-you" | "Bookmarks" | "Messages" | "Agents";
const bookmarkSchema = Schema.Array(Schema.String);
const addRepository = () => openCommandPalette({ open: "add-project" });

function keyOf(thread: EnvironmentThreadShell) {
  return scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
}
function repoOf(thread: EnvironmentThreadShell) {
  return scopedProjectKey({ environmentId: thread.environmentId, projectId: thread.projectId });
}
function agentOf(thread: EnvironmentThreadShell) {
  return (
    assignedAgent(thread.title)?.name || thread.runtime?.providerName || thread.providerInstanceId
  );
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
  const links = useDiscussionLinks(repo);
  function conversationId(t: EnvironmentThreadShell) {
    return links[t.id] ?? (t.group?.id.startsWith("relay-") ? t.group.id : undefined);
  }
  const [view, setView] = useState<View>("Home");
  const [agentName, setAgentName] = useState("");
  const [query, setQuery] = useState("");
  const [conversation, setConversation] = useState("");
  const [limit, setLimit] = useState(20);
  const [saved, setSaved] = useLocalStorage("relay.bookmarks.v1", [], bookmarkSchema);
  const [composer, setComposer] = useState<RelayAgent | string | null>(null);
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
  const needs = threads.filter((t) => feedStatus(t) === "needs-you").length;
  const search = query.trim().toLowerCase();
  const activeChat = view === "Messages" && threads.find((t) => keyOf(t) === conversation);
  const entries = activeChat
    ? [activeChat]
    : threads.filter(
        (t) =>
          (view !== "Bookmarks" || saved.includes(keyOf(t))) &&
          (view !== "needs-you" || feedStatus(t) === view) &&
          (!agentName || agentOf(t) === agentName) &&
          (!search ||
            [
              agentOf(t),
              assignedAgent(t.title)?.handle,
              t.title,
              current?.title,
              t.branch,
              t.modelSelection.model,
            ]
              .join(" ")
              .toLowerCase()
              .includes(search)),
      );
  function show(next: View, name = "") {
    setView(next);
    setAgentName(name);
    setSearching(false);
    setQuery("");
    setConversation("");
    setLimit(20);
    scroller.current?.scrollTo(0, 0);
  }
  function selectProject(key: string) {
    if (key !== repo) {
      setDesk(null);
    }
    selectRelayProject(key);
    show("Home");
  }
  function assigned(key: string) {
    setComposer(null);
    selectProject(key);
  }
  function toggleAgent(name: string) {
    show("Home", agentName === name ? "" : name);
  }
  function agentRow(agent: RelayAgent) {
    const tasks = threads.filter((t) => agentOf(t) === agent.name);
    const status = tasks.some((t) => feedStatus(t) === "needs-you")
      ? "needs-you"
      : tasks.some((t) => feedStatus(t) === "working")
        ? "working"
        : "idle";
    return (
      <div key={agent.name} className={styles["relay-person"]}>
        <button onClick={() => toggleAgent(agent.name)} aria-pressed={agentName === agent.name}>
          <Avatar agent={agent} size={32} />
          <span>
            <strong>{agent.name}</strong>
            <small>@{agent.handle}</small>
          </span>
          <span className={styles["agent-status"]} data-status={status}>
            {labels[status]}
          </span>
        </button>
        <Button
          onClick={() => setComposer(agent)}
          aria-label={gt`Mention ${{ name: agent.name }}`}
          size="icon-sm"
          variant="ghost"
        >
          <Plus />
        </Button>
      </div>
    );
  }
  function post(t: EnvironmentThreadShell, side?: SideDraft, connected = false) {
    const key = keyOf(t);
    return (
      <Post
        key={key}
        thread={t}
        repository={current ?? undefined}
        project={current?.title ?? gt`Workspace`}
        filter={(name) => {
          toggleAgent(name);
          if (side) closePanel();
        }}
        side={side}
        groupId={conversationId(t)}
        connected={connected}
        reviewChanges={() => reveal({ tab: "changes", thread: t.id })}
        openPanel={() => reveal({ tab: "thread", thread: t.id })}
        conversation={Boolean(side || activeChat)}
        bookmarked={saved.includes(key)}
        toggleBookmark={() =>
          setSaved((prev) =>
            prev.includes(key) ? prev.filter((id) => id !== key) : [...prev, key],
          )
        }
      />
    );
  }
  const hasFilters = Boolean(agentName || search);
  const home = view === "Home";
  const timeline = home ? feedConversations(entries, links) : entries.map((t) => [t]);
  return (
    <>
      {sidebar(
        <>
          <SidebarChromeHeader isElectron={isElectron} />
          <SidebarContent onClick={() => setOpenMobile(false)}>
            <div className="flex flex-col gap-0.5 px-(--sidebar-content-inset)">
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
              <SidebarMenuButton isActive={view === "Agents"} onClick={() => show("Agents")}>
                <UsersRound />
                <T>Agents</T>
              </SidebarMenuButton>
              <SidebarMenuButton onClick={() => setComposer(assistant)}>
                <Orbit />
                <T>Assistant</T>
              </SidebarMenuButton>
              <SidebarMenuButton isActive={view === "Bookmarks"} onClick={() => show("Bookmarks")}>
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
                <T>My workspace</T>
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
                    aria-label={gt`Back to feed`}
                    onClick={() => show(activeChat ? "Messages" : "Home")}
                  >
                    <ArrowLeft />
                  </Button>
                )}
                <h1 className="truncate text-sm font-medium">
                  {activeChat
                    ? agentOf(activeChat)
                    : view === "needs-you"
                      ? gt`Notifications`
                      : labels[view]}
                </h1>
                <div className={styles["repo-picker"]}>
                  {current && (
                    <label aria-description={current.workspaceRoot}>
                      <ProjectFavicon project={current} className="size-3.5 shrink-0" />
                      <span>{current.title}</span>
                      <ChevronDown size={13} />
                      <select
                        aria-label={gt`Repository`}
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
                    aria-label={gt`Add repository`}
                    onClick={addRepository}
                  >
                    <Plus />
                    {!current && <T>Add repository</T>}
                  </Button>
                </div>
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
              {searching && (
                <div className="shrink-0 border-b border-border px-4">
                  {" "}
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
                        setView("Home");
                        setLimit(20);
                        scroller.current?.scrollTo(0, 0);
                      }}
                    />
                  </label>
                </div>
              )}
              <div className={styles["relay-timeline"]} ref={scroller}>
                <div className={styles["timeline-inner"]}>
                  <div hidden={!home}>
                    <NewTask
                      inline
                      key={repo}
                      initialProject={repo}
                      projects={projects}
                      assigned={assigned}
                    />
                  </div>
                  {hasFilters && (
                    <div className={styles["relay-filter"]}>
                      <span>{[agentName, query].filter(Boolean).join(" · ")}</span>
                      <button className={styles["relay-text-button"]} onClick={() => show(view)}>
                        <T>Clear</T>
                      </button>
                    </div>
                  )}
                  {view === "Agents" ? (
                    <div className={styles["directory"]}>{relayAgents.map((a) => agentRow(a))}</div>
                  ) : !loaded && !entries.length ? (
                    <div className={styles["relay-empty"]}>
                      <LoaderCircle className="animate-spin" size={16} />
                      <T>Connecting…</T>
                    </div>
                  ) : !entries.length ? (
                    <div className={styles["relay-empty"]}>
                      {hasFilters
                        ? gt`No matching tasks`
                        : view === "needs-you"
                          ? gt`You’re caught up`
                          : view === "Bookmarks"
                            ? gt`No bookmarks yet`
                            : view === "Messages"
                              ? gt`No conversations yet`
                              : gt`Agent updates will appear here.`}
                    </div>
                  ) : (
                    timeline.slice(0, limit).map((bundle) => {
                      const t = bundle[0]!;
                      const key = keyOf(t);
                      return view === "Messages" && !activeChat ? (
                        <button
                          className={styles["relay-conversation"]}
                          key={key}
                          onClick={() => {
                            setConversation(key);
                            scroller.current?.scrollTo(0, 0);
                          }}
                        >
                          <Avatar agent={assignedAgent(t.title) ?? assistant} />
                          <span>
                            <strong>{agentOf(t)}</strong>
                            <small>{t.title}</small>
                          </span>
                          <MessageCircle size={16} />
                        </button>
                      ) : (
                        <Fragment key={home ? (conversationId(t) ?? key) : key}>
                          {bundle.map((entry, index) =>
                            post(entry, undefined, index < bundle.length - 1),
                          )}
                        </Fragment>
                      );
                    })
                  )}
                  {view !== "Agents" && timeline.length > limit && (
                    <button className={styles["load-more"]} onClick={() => setLimit(limit + 20)}>
                      <T>Show more</T>
                    </button>
                  )}
                </div>
              </div>
            </section>
            {current && activeDesk?.visible !== false && (
              <aside className={styles["relay-rail"]} aria-label={gt`Repository dashboard`}>
                <Dashboard
                  key={repo}
                  project={current}
                  threads={threads}
                  panel={panel}
                  show={reveal}
                  close={closePanel}
                  renderThread={post}
                  ask={setComposer}
                  allAgents={() => {
                    show("Agents");
                    closePanel();
                  }}
                />
              </aside>
            )}
          </div>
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
                : { initialAgent: composer })}
              initialProject={repo}
              projects={projects}
              close={() => setComposer(null)}
              assigned={assigned}
            />
          )}
        </div>
      </SidebarInset>
    </>
  );
}
