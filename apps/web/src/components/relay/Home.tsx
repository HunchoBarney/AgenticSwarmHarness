import styles from "./home.module.css";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { useState, useRef } from "react";
import * as Schema from "effect/Schema";
import {
  Bell,
  Bookmark,
  ChartNoAxesColumn,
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
  X,
  BookMarked,
  UserRound,
} from "lucide-react";
import {
  activityTime,
  assignedAgent,
  assistant,
  feedStatus,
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
import { useConnectedEnvironmentIds } from "../../state/environments";
import { openCommandPalette } from "../../commandPaletteBus";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useRelayLabels, Avatar, RelayLogo } from "./Identity";
import { NewTask, projectKey } from "./NewTask";
import { Post } from "./Post";

const tabs = ["For you", "needs-you", "working", "completed"] as const;
type View = (typeof tabs)[number] | "Bookmarks" | "Messages" | "Agents";
const bookmarkSchema = Schema.Array(Schema.String);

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
  const projects = useProjects().filter((p) => !p.archivedAt);
  const online = useConnectedEnvironmentIds();
  const all = useQuietThreadShells();
  const loaded = useAllEnvironmentShellsBootstrapped();
  const [view, setView] = useState<View>("For you");
  const [agentName, setAgentName] = useState("");
  const [repo, setRepo] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(20);
  const [saved, setSaved] = useLocalStorage("relay.bookmarks.v1", [], bookmarkSchema);
  const [composer, setComposer] = useState<RelayAgent | null>(null);
  const scroller = useRef<HTMLElement>(null);
  const threads = all
    .filter(
      (t) =>
        !t.deletedAt &&
        !t.archivedAt &&
        (t.latestRun || t.visibleItemCount || t.hasPendingUserInput || t.hasPendingApprovals),
    )
    .sort((a, b) => Date.parse(activityTime(b)) - Date.parse(activityTime(a)));
  const projectNames = new Map(projects.map((p) => [projectKey(p), p.title]));
  const filtered = threads.filter(
    (t) =>
      (!repo || repoOf(t) === repo) &&
      (!agentName || agentOf(t) === agentName) &&
      (!query.trim() ||
        [
          agentOf(t),
          assignedAgent(t.title)?.handle,
          t.title,
          projectNames.get(repoOf(t)),
          t.branch,
          t.modelSelection.model,
        ]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase())),
  );
  const count = filtered.filter((t) => feedStatus(t) === "needs-you").length;
  const needs = threads.filter((t) => feedStatus(t) === "needs-you").length;
  const entries = filtered.filter(
    (t) =>
      view === "For you" ||
      view === "Messages" ||
      (view === "Bookmarks" ? saved.includes(keyOf(t)) : feedStatus(t) === view),
  );
  const chosen = relayAgents.find((a) => a.name === agentName) ?? relayAgents[0];
  function show(next: View, name = "", project = "") {
    setView(next);
    setAgentName(name);
    setRepo(project);
    setQuery("");
    setLimit(20);
    scroller.current?.scrollTo(0, 0);
  }
  function toggleAgent(name: string) {
    show("For you", agentName === name ? "" : name);
  }
  function agentRow(agent: RelayAgent, full = false) {
    const tasks = threads.filter((t) => agentOf(t) === agent.name);
    const status = tasks.some((t) => feedStatus(t) === "needs-you")
      ? "needs-you"
      : tasks.some((t) => feedStatus(t) === "working")
        ? "working"
        : "idle";
    return (
      <div key={agent.name} className={styles["relay-person"]}>
        <button onClick={() => toggleAgent(agent.name)} aria-pressed={agentName === agent.name}>
          <Avatar agent={agent} size={44} />
          <span>
            <strong>{agent.name}</strong>
            <small>@{agent.handle}</small>
          </span>
          <span className={styles["agent-status"]} data-status={status}>
            {labels[status]}
          </span>
        </button>
        {full && (
          <button
            onClick={() => setComposer(agent)}
            aria-label={gt`Assign to ${{ name: agent.name }}`}
            className={styles["relay-round"]}
          >
            <Plus size={20} />
          </button>
        )}
      </div>
    );
  }
  const hasFilters = Boolean(repo || agentName || query);
  const forYou = tabs.some((t) => view === t);
  return (
    <div className={styles["relay-home"]}>
      <div className={styles["relay-grid"]}>
        <aside className={styles["relay-side"]}>
          <button
            className={styles["relay-brand"]}
            onClick={() => show("For you")}
            aria-label={gt`Relay home`}
          >
            <RelayLogo />
            <strong>
              <T>Relay</T>
            </strong>
          </button>
          <nav aria-label={gt`Main`}>
            <button
              data-active={forYou && view !== "needs-you"}
              onClick={() => show("For you")}
              aria-label={gt`Home`}
            >
              <House fill="currentColor" />
              <span>
                <T>Home</T>
              </span>
            </button>
            <button
              data-active={view === "needs-you"}
              onClick={() => show("needs-you")}
              aria-label={gt`Notifications`}
            >
              <Bell />
              {needs > 0 && <b>{needs}</b>}
              <span>
                <T>Notifications</T>
              </span>
            </button>
            <button
              data-active={view === "Messages"}
              onClick={() => show("Messages")}
              aria-label={gt`Messages`}
            >
              <Mail />
              <span>
                <T>Messages</T>
              </span>
            </button>
            <button
              data-active={view === "Agents"}
              onClick={() => show("Agents")}
              aria-label={gt`Agents`}
            >
              <UsersRound />
              <span>
                <T>Agents</T>
              </span>
            </button>
            <button
              className={styles["optional"]}
              onClick={() => setComposer(assistant)}
              aria-label={gt`Assistant`}
            >
              <Orbit />
              <span>
                <T>Assistant</T>
              </span>
            </button>
            <button
              className={styles["optional"]}
              data-active={view === "Bookmarks"}
              onClick={() => show("Bookmarks")}
              aria-label={gt`Bookmarks`}
            >
              <Bookmark />
              <span>
                <T>Bookmarks</T>
              </span>
            </button>
            <Link to="/workspace" aria-label={gt`Workspace`}>
              <PanelsTopLeft />
              <span>
                <T>Workspace</T>
              </span>
            </Link>
            <Link to="/usage" aria-label={gt`Usage`}>
              <ChartNoAxesColumn />
              <span>
                <T>Usage</T>
              </span>
            </Link>
            <Link to="/settings/providers" aria-label={gt`Settings`}>
              <Settings />
              <span>
                <T>Settings</T>
              </span>
            </Link>
          </nav>
          <Link
            className={styles["relay-user"]}
            to="/settings/connections"
            aria-label={gt`Connections`}
          >
            <UserRound />
            <span>
              <strong>
                <T>My workspace</T>
              </strong>
              <small>{online.length ? gt`Connected` : gt`Offline`}</small>
            </span>
            <ChevronRight size={17} />
          </Link>
        </aside>
        <main className={styles["relay-timeline"]} ref={scroller} aria-label={gt`Relay`}>
          <div className={styles["relay-tabs"]}>
            {forYou ? (
              tabs.map((t) => (
                <button
                  key={t}
                  aria-pressed={t === view}
                  onClick={() => {
                    setView(t);
                    setLimit(20);
                    scroller.current?.scrollTo(0, 0);
                  }}
                >
                  {labels[t]}
                  {t === "needs-you" && count > 0 && <b>{count}</b>}
                </button>
              ))
            ) : (
              <div className={styles["relay-alternate"]}>
                <h1>{labels[view]}</h1>
                <button aria-label={gt`Back to feed`} onClick={() => show("For you")}>
                  <X size={20} />
                </button>
              </div>
            )}
          </div>
          {hasFilters && (
            <div className={styles["relay-filter"]}>
              <span>{[agentName, projectNames.get(repo), query].filter(Boolean).join(" · ")}</span>
              <button className={styles["relay-text-button"]} onClick={() => show(view)}>
                <T>Clear</T>
              </button>
            </div>
          )}
          {view === "Agents" ? (
            <div className={styles["directory"]}>
              {relayAgents.map((agent) => agentRow(agent, true))}
            </div>
          ) : !loaded && !entries.length ? (
            <div className={styles["relay-empty"]}>
              <LoaderCircle className="animate-spin" />
              <T>Connecting…</T>
            </div>
          ) : !entries.length ? (
            <div className={styles["relay-empty"]}>
              <div className={styles["group-avatars"]}>
                {relayAgents.slice(0, 4).map((a) => (
                  <Avatar key={a.name} agent={a} size={52} />
                ))}
              </div>
              <h1>
                {hasFilters
                  ? gt`No matching tasks`
                  : view === "needs-you"
                    ? gt`You’re caught up`
                    : view === "Bookmarks"
                      ? gt`No bookmarks yet`
                      : view === "working"
                        ? gt`No agents working`
                        : view === "completed"
                          ? gt`No completed tasks`
                          : threads.length
                            ? gt`No conversations yet`
                            : gt`Give your agents a task`}
              </h1>
              <p>
                {hasFilters
                  ? gt`Choose another filter or start a task.`
                  : view === "Bookmarks"
                    ? gt`Bookmark an update to find its thread here.`
                    : view === "needs-you"
                      ? gt`Questions and approval requests will appear here.`
                      : gt`Assign work to a repository. Follow progress and reply right here.`}
              </p>
              <button
                className={styles["blue-button"]}
                onClick={() =>
                  hasFilters
                    ? show("For you")
                    : projects.length
                      ? setComposer(chosen)
                      : openCommandPalette({ open: "add-project" })
                }
              >
                {hasFilters
                  ? gt`Clear filters`
                  : projects.length
                    ? gt`New task`
                    : gt`Add repository`}
              </button>
              {!hasFilters && (
                <Link className={styles["relay-text-button"]} to="/settings/providers">
                  <T>Manage providers</T>
                </Link>
              )}
            </div>
          ) : (
            entries.slice(0, limit).map((t) => {
              const key = keyOf(t);
              return view === "Messages" ? (
                <Link
                  className={styles["relay-conversation"]}
                  key={key}
                  to="/$environmentId/$threadId"
                  params={{ environmentId: t.environmentId, threadId: t.id }}
                >
                  <Avatar agent={assignedAgent(t.title) ?? assistant} />
                  <span>
                    <strong>{agentOf(t)}</strong>
                    <small>{t.title}</small>
                  </span>
                  <MessageCircle size={17} />
                </Link>
              ) : (
                <Post
                  key={key}
                  thread={t}
                  project={projectNames.get(repoOf(t)) ?? gt`Workspace`}
                  filter={toggleAgent}
                  bookmarked={saved.includes(key)}
                  toggleBookmark={() =>
                    setSaved((prev) =>
                      prev.includes(key) ? prev.filter((id) => id !== key) : [...prev, key],
                    )
                  }
                />
              );
            })
          )}
          {view !== "Agents" && entries.length > limit && (
            <button
              className={styles["load-more"] + " " + styles["relay-text-button"]}
              onClick={() => setLimit(limit + 20)}
            >
              <T>Show more</T>
            </button>
          )}
          <button
            className={styles["relay-new"]}

            aria-label={gt`New task`}
            onClick={() => setComposer(chosen)}
          >
            <Plus size={36} strokeWidth={1.8} />
          </button>
        </main>
        <aside className={styles["relay-rail"]}>
          <label className={styles["relay-search"]}>
            <Search size={18} />
            <input
              type="search"
              aria-label={gt`Search tasks`}
              placeholder={gt`Search`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!forYou) setView("For you");
                scroller.current?.scrollTo(0, 0);
              }}
            />
          </label>
          <section>
            <h2>
              <T>Your agents</T>
            </h2>
            {relayAgents.slice(0, 4).map((a) => agentRow(a))}
            <button className={styles["relay-text-button"]} onClick={() => show("Agents")}>
              <T>Show all</T>
            </button>
          </section>
          <section className={styles["relay-repos"]}>
            <header>
              <h2>
                <T>Repositories</T>
              </h2>
              <button
                aria-label={gt`Add repository`}

                onClick={() => openCommandPalette({ open: "add-project" })}
              >
                <Plus size={19} />
              </button>
            </header>
            {projects.map((p) => (
              <button
                key={projectKey(p)}
                aria-pressed={repo === projectKey(p)}
                aria-description={p.workspaceRoot}
                onClick={() => show("For you", "", repo === projectKey(p) ? "" : projectKey(p))}
              >
                <BookMarked size={17} />
                <span>{p.title}</span>
                <ChevronRight size={16} />
              </button>
            ))}
            {!projects.length && (
              <button
                className={styles["relay-text-button"]}
                onClick={() => openCommandPalette({ open: "add-project" })}
              >
                <T>Add repository</T>
              </button>
            )}
          </section>
        </aside>
        {composer && (
          <NewTask
            initialAgent={composer}
            initialProject={repo}
            projects={projects}
            close={() => setComposer(null)}
            assigned={() => {
              setComposer(null);
              show("For you");
            }}
          />
        )}
      </div>
    </div>
  );
}
