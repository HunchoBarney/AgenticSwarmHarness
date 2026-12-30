import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { use, lazy, Suspense, useState, type ReactNode } from "react";
import { T, useGT } from "gt-react";
import {
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  MessageSquare,
  PanelRightClose,
  RefreshCw,
  ArrowUp,
  ArrowDown,
  ChevronRight,
} from "lucide-react";
import {
  assignedAgent,
  assistant,
  feedStatus,
  readmeSummary,
  activityTime,
} from "@t3tools/client-runtime/relay-feed";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { VcsStatusResult } from "@t3tools/contracts/git";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { workingTreeStatusRevision } from "@t3tools/client-runtime/state/revisionedQuery";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { reviewEnvironment } from "../../state/review";
import { useFilesystemReadAccess } from "../../state/filesystem";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { ProjectFavicon } from "../ProjectFavicon";
import { RepoInsights } from "./RepoInsights";
import { TeamContext } from "./roster";
import { Avatar, useRelayLabels } from "./Identity";
import styles from "./home.module.css";

const Files = lazy(() => import("./RepositoryViews").then((m) => ({ default: m.Files })));
const Source = lazy(() => import("./RepositoryViews").then((m) => ({ default: m.Source })));
const Patch = lazy(() => import("./RepositoryViews").then((m) => ({ default: m.Patch })));

export type Panel = {
  tab: "overview" | "files" | "changes" | "thread";
  thread?: ThreadId | undefined;
  path?: string;
  previousPath?: string | null;
  commit?: boolean | undefined;
};

export type SideDraft = {
  value: string;
  edit: (value: string | ((previous: string) => string)) => void;
};

type Props = {
  project: EnvironmentProject;
  threads: readonly EnvironmentThreadShell[];
  panel: Panel;
  show: (next: Panel) => void;
  close: () => void;
  ask: (path: string) => void;
  allAgents: () => void;
  renderThread: (thread: EnvironmentThreadShell, draft: SideDraft) => ReactNode;
};

function Stats({ added, removed }: { added: number; removed: number }) {
  // Git does not include line counts for untracked files or binary changes.
  if (!added && !removed) return null;
  return (
    <span className="flex shrink-0 gap-1.5 font-mono text-xs tabular-nums">
      <span className="text-diff-addition-foreground">+{added}</span>
      <span className="text-diff-deletion-foreground">−{removed}</span>
    </span>
  );
}

function Activity({ threads, show, allAgents }: Pick<Props, "threads" | "show" | "allAgents">) {
  const labels = useRelayLabels();
  const team = use(TeamContext);
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const recent = threads
    .filter((t) => assignedAgent(t.title, team.history))
    .toSorted((a, b) => {
      const priority = (t: EnvironmentThreadShell) =>
        feedStatus(t) === "needs-you" ? 0 : feedStatus(t) === "working" ? 1 : 2;
      return priority(a) - priority(b);
    });
  const working = recent.filter((t) => feedStatus(t) === "working").length;
  const review = recent.filter((t) => feedStatus(t) === "needs-you").length;
  return (
    <div className="p-3">
      <div className="mb-1 flex items-center justify-between px-1">
        <h2 className="font-semibold text-sm">
          <T>Agent activity</T>
        </h2>
        <Button size="sm" variant="ghost" onClick={allAgents}>
          <T>Agents</T>
          <ChevronRight />
        </Button>
      </div>
      <div className="mb-2 flex gap-4 px-1 text-xs text-muted-foreground">
        <span className={styles["agent-status"]} data-status="working">
          {working} {labels.working}
        </span>
        <span className={styles["agent-status"]} data-status="needs-you">
          {review} {labels["needs-you"]}
        </span>
      </div>
      {!recent.length && (
        <p className="p-1 text-xs text-muted-foreground">
          <T>Agent updates will appear here.</T>
        </p>
      )}
      {recent.slice(0, expanded ? undefined : 8).map((thread) => {
        const agent = assignedAgent(thread.title, team.history);
        const name = agent?.name ?? thread.runtime?.providerName ?? thread.providerInstanceId;
        const title = agent ? thread.title.slice(name.length + 3) : thread.title;
        const status = feedStatus(thread);
        return (
          <button
            key={thread.id}
            className={styles["activity-row"]}
            onClick={() => show({ tab: "thread", thread: thread.id })}
            aria-label={gt`Open side thread for ${{ name }}`}
            aria-description={title}
          >
            <Avatar agent={agent ?? assistant} size={27} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <strong className="truncate">{name}</strong>
                <span className={styles["agent-status"]} data-status={status}>
                  {labels[status]}
                </span>
              </span>
              <span className="block truncate text-xs text-muted-foreground">{title}</span>
            </span>
            <span className="self-start text-xs text-muted-foreground">
              <RelativeTime timestamp={activityTime(thread)} />
            </span>
          </button>
        );
      })}
      {!expanded && recent.length > 8 && (
        <Button size="sm" variant="ghost" onClick={() => setExpanded(true)}>
          <T>Show all</T>
        </Button>
      )}
    </div>
  );
}

function Summary({
  project,
  git,
  show,
  refresh,
}: Pick<Props, "project" | "show"> & { git: VcsStatusResult | null; refresh: () => void }) {
  const gt = useGT();
  const filename = "README.md";
  const file = useProjectFileQuery(project.environmentId, project.workspaceRoot, filename);
  const summary = readmeSummary(file.data?.contents ?? "");
  return (
    <div className="border-b border-border px-4 py-3">
      <div className="flex items-center gap-2">
        <ProjectFavicon project={project} className="size-5 shrink-0" />
        <h2
          className="min-w-0 flex-1 truncate font-semibold text-sm"
          aria-description={project.workspaceRoot}
        >
          {project.title}
        </h2>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Refresh`}
          onClick={() => {
            refresh();
            file.refresh();
          }}
        >
          <RefreshCw className="size-3.5" />
        </Button>
      </div>
      {file.data && (
        <button
          className="mt-2 block text-start text-xs leading-relaxed text-muted-foreground hover:text-foreground"
          onClick={() => show({ tab: "files", path: filename })}
        >
          {summary || filename}
        </button>
      )}
      {git?.isRepo && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <GitBranch size={14} className="shrink-0" />
            <span className="truncate">{git.refName ?? "HEAD"}</span>
          </span>
          {git.headSha && (
            <button
              className="flex items-center gap-1.5 font-mono hover:text-foreground"
              aria-label={gt`Latest commit`}
              onClick={() => show({ tab: "changes", commit: true })}
            >
              <GitCommitHorizontal size={15} />
              {git.headSha.slice(0, 7)}
            </button>
          )}
          {git.hasUpstream && (
            <span className="flex items-center gap-1">
              <ArrowUp size={12} />
              {git.aheadCount}
              <ArrowDown size={12} />
              {git.behindCount}
            </span>
          )}
          {git.pr && /^https?:\/\//i.test(git.pr.url) && (
            <a
              className="flex items-center gap-1 hover:underline"
              href={git.pr.url}
              target="_blank"
              rel="noreferrer"
            >
              <PullRequestGlyph.pullRequest className="size-3.5" />#{git.pr.number}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

function ChangedFiles({
  project,
  git,
  panel,
  show,
  cwd,
}: Pick<Props, "project" | "panel" | "show"> & { git: VcsStatusResult; cwd: string }) {
  const overview = panel.tab === "overview";
  const commit = panel.commit && git.headSha ? git.headSha : null;
  const history = useEnvironmentQuery(
    commit
      ? reviewEnvironment.diffPreview({
          environmentId: project.environmentId,
          input: { cwd, commitSha: commit, metadataOnly: true },
        })
      : null,
  );
  const snapshot = history.data?.sources.find((s) => s.kind === "commit");
  const fileList = commit
    ? (snapshot?.files ?? []).map((f) => ({
        path: f.path,
        previousPath: f.previousPath,
        insertions: f.additions,
        deletions: f.deletions,
      }))
    : git.workingTree.files.map((f) => ({ ...f, previousPath: null }));
  const stats = commit
    ? fileList.reduce(
        (sum, file) => ({
          insertions: sum.insertions + file.insertions,
          deletions: sum.deletions + file.deletions,
        }),
        { insertions: 0, deletions: 0 },
      )
    : git.workingTree;
  return (
    <div className={overview ? "border-b border-border p-3" : "p-3"}>
      {overview ? (
        <button
          className="mb-1 flex w-full items-center gap-1.5 p-1 text-sm hover:underline"
          onClick={() => show({ tab: "changes" })}
        >
          <strong>
            <T>Changes</T>
          </strong>
          <span className="me-auto text-xs text-muted-foreground">
            {git.workingTree.fileCount ?? fileList.length}
          </span>
          <Stats added={stats.insertions} removed={stats.deletions} />
          <ChevronRight size={14} className="text-muted-foreground" />
        </button>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-1">
            <Button
              size="sm"
              variant={commit ? "ghost" : "secondary"}
              onClick={() => show({ tab: "changes", thread: panel.thread })}
            >
              <T>Working tree</T>
            </Button>
            {git.headSha && (
              <Button
                size="sm"
                variant={commit ? "secondary" : "ghost"}
                onClick={() => show({ tab: "changes", thread: panel.thread, commit: true })}
              >
                <T>Latest commit</T>
              </Button>
            )}
            <div className="ms-auto">
              <Stats added={stats.insertions} removed={stats.deletions} />
            </div>
          </div>
          {commit && (
            <div className="mb-2 px-1 text-xs text-muted-foreground">
              <span className="font-mono">{commit.slice(0, 7)}</span> {snapshot?.commitSubject}
            </div>
          )}
        </>
      )}
      {!fileList.length && (
        <div className="p-1 text-xs text-muted-foreground">
          {commit ? (
            (history.error ??
            (history.isPending ? <T>Loading…</T> : <T>No text changes to show.</T>))
          ) : (
            <T>Working tree clean</T>
          )}
        </div>
      )}
      {fileList.slice(0, overview ? 4 : undefined).map((file) => (
        <button
          className={styles["change-row"]}
          key={file.path}
          onClick={() =>
            show({ ...panel, tab: "changes", path: file.path, previousPath: file.previousPath })
          }
        >
          <FileCode2 size={14} className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-left" dir="rtl">
            <bdi dir="ltr">{file.path}</bdi>
          </span>
          <Stats added={file.insertions} removed={file.deletions} />
        </button>
      ))}
      {overview && fileList.length > 4 && (
        <Button size="sm" variant="ghost" onClick={() => show({ tab: "changes" })}>
          <T>Show all</T>
        </Button>
      )}
    </div>
  );
}

export function Dashboard(props: Props) {
  const { project, panel, threads, show, close, ask } = props;
  const gt = useGT();
  const target = threads.find((t) => t.id === panel.thread);
  const cwd = target?.worktreePath ?? project.workspaceRoot;
  const environmentId = project.environmentId;
  const status = useEnvironmentQuery(
    vcsEnvironment.status({ environmentId, input: { cwd, omitWorkingTreeFiles: false } }),
  );
  const git = status.data;
  const access = useFilesystemReadAccess(environmentId);
  const revision = workingTreeStatusRevision(git) ?? null;
  const repo = git?.workingTree.rootPath ?? cwd;

  // Keep unsent replies while the user inspects files or another thread in this repository.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft: SideDraft | undefined = target && {
    value: drafts[target.id] ?? "",
    edit: (value) =>
      setDrafts((current) => ({
        ...current,
        [target.id]: typeof value === "function" ? value(current[target.id] ?? "") : value,
      })),
  };
  function askAbout(path: string) {
    const reference = "`" + path + "` ";
    if (!target || !draft) {
      ask(reference);
      return;
    }
    draft.edit(draft.value ? draft.value.trimEnd() + " " + reference : reference);
    show({ tab: "thread", thread: target.id });
  }
  const viewProps = {
    panel,
    show,
    ask: askAbout,
    environmentId,
    cwd: repo,
    name: project.title,
    revision,
  };
  const overview = panel.tab === "overview";
  const count = git?.workingTree.fileCount ?? git?.workingTree.files.length ?? 0;
  return (
    <>
      <nav className={styles["panel-nav"]}>
        <Button
          size="sm"
          variant={overview ? "secondary" : "ghost"}
          aria-pressed={overview}
          onClick={() => show({ tab: "overview" })}
        >
          <T>Overview</T>
        </Button>
        <Button
          size="sm"
          variant={panel.tab === "files" ? "secondary" : "ghost"}
          aria-pressed={panel.tab === "files"}
          onClick={() => show({ tab: "files", thread: panel.thread })}
        >
          <T>Files</T>
        </Button>
        <Button
          size="sm"
          variant={panel.tab === "changes" ? "secondary" : "ghost"}
          aria-pressed={panel.tab === "changes"}
          onClick={() => show({ tab: "changes", thread: panel.thread })}
        >
          <T>Changes</T>
          {count > 0 && <span className="text-xs tabular-nums text-muted-foreground">{count}</span>}
        </Button>
        {target && (
          <Button
            size="icon-sm"
            variant={panel.tab === "thread" ? "secondary" : "ghost"}
            aria-label={gt`Side thread`}
            onClick={() => show({ tab: "thread", thread: target.id })}
          >
            <MessageSquare />
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          className="ms-auto"
          aria-label={gt`Close panel`}
          onClick={close}
        >
          <PanelRightClose />
        </Button>
      </nav>
      {target?.worktreePath && (
        <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2 text-xs text-muted-foreground">
          <GitBranch size={14} />
          <span className="truncate" aria-description={cwd}>
            {target.branch ?? cwd}
          </span>
        </div>
      )}
      <Suspense
        fallback={
          <p className="p-4 text-sm text-muted-foreground">
            <T>Loading…</T>
          </p>
        }
      >
        {panel.tab === "thread" ? (
          <div className={styles["panel-scroll"]}>
            {target && draft ? (
              props.renderThread(target, draft)
            ) : (
              <p className="p-4 text-sm">
                <T>Thread unavailable</T>
              </p>
            )}
          </div>
        ) : !overview && !access.canReadFiles ? (
          <p className="p-4 text-sm">{access.error ?? <T>Loading…</T>}</p>
        ) : panel.tab === "files" ? (
          panel.path ? (
            <Source
              {...viewProps}
              key={panel.path}
              path={panel.path}
              changed={!!git?.workingTree.files.some((f) => f.path === panel.path)}
            />
          ) : (
            <Files key={repo} {...viewProps} />
          )
        ) : panel.path && git?.isRepo ? (
          <Patch
            {...viewProps}
            key={panel.path}
            path={panel.path}
            commitSha={panel.commit ? git.headSha : undefined}
          />
        ) : (
          <div className={styles["panel-scroll"]} key={panel.tab}>
            {overview && (
              <>
                <Summary project={project} git={git} show={show} refresh={status.refresh} />
                <RepoInsights project={project} threads={threads} show={show} root={repo} />
              </>
            )}
            {git?.isRepo ? (
              <ChangedFiles project={project} git={git} panel={panel} show={show} cwd={repo} />
            ) : (
              <div className="p-4 text-xs text-muted-foreground">
                {status.error ?? (status.isPending ? <T>Loading…</T> : <T>Not a Git repository</T>)}
              </div>
            )}
            {overview && <Activity {...props} />}
          </div>
        )}
      </Suspense>
    </>
  );
}
