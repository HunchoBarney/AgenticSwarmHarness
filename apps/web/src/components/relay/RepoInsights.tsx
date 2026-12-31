import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRight, ChevronRight, FileCode2, Folder, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { activityTime, packageDetails, repoStack } from "@t3tools/client-runtime/relay-feed";
import { useServerConfigs } from "../../state/entities";
import { useClientSettings } from "../../hooks/useSettings";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { openUsageLimits, ThreadDetailsUsage } from "../chat/ThreadDetailsUsage";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { useFilesystemReadAccess } from "../../state/filesystem";
import { orchestrationEnvironment } from "../../state/orchestration";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import { Button } from "../ui/button";
import type { Panel } from "./Dashboard";

type Props = {
  project: EnvironmentProject;
  threads: readonly EnvironmentThreadShell[];
  show: (next: Panel) => void;
  root: string;
};

export function SubscriptionUsage({ project, threads }: Pick<Props, "project" | "threads">) {
  const gt = useGT();
  const { environmentId, workspaceRoot } = project;
  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    workspaceRoot,
  );
  const sources = useServerConfigs().get(environmentId)?.usageLimitSources ?? [];
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  return (
    <div className="relative border-b border-border">
      <details className="group/subscription px-1">
        <summary className="cursor-pointer py-3 ps-3 pe-10 text-xs">
          <span className="font-medium">
            <T>Usage limits</T>
          </span>
          {providers
            .filter((p) => p.enabled && p.usageLimits?.windows.length)
            .map((p) => {
              const window =
                p.usageLimits?.windows.find((w) => w.kind === "weekly" && !w.modelIds?.length) ??
                p.usageLimits?.windows[0];
              if (!window) return null;
              return (
                <span
                  className="ms-3 inline-flex items-center gap-1 text-muted-foreground"
                  key={p.instanceId}
                  aria-label={window.label}
                >
                  {p.driver === "claudeAgent"
                    ? "Claude"
                    : p.driver === "codex"
                      ? "Codex"
                      : p.instanceId}
                  <strong className="font-mono font-normal text-foreground">
                    {Math.round(showUsed ? window.usedPercent : 100 - window.usedPercent)}%
                  </strong>
                  {showUsed
                    ? gt({ context: "consumed usage" })`Used`
                    : gt({ context: "remaining usage" })`Left`}
                </span>
              );
            })}
        </summary>
        <div className="hidden px-4 pb-1 text-end text-xs text-muted-foreground group-has-[[data-limit-window]]/subscription:block">
          <T>Resets in</T> ·{" "}
          {showUsed
            ? gt({ context: "consumed usage" })`Used`
            : gt({ context: "remaining usage" })`Left`}
        </div>
        <div>
          {providers
            .filter((p) => p.enabled && (p.usageLimits || sources.length))
            .map((provider) => (
              <ThreadDetailsUsage
                key={provider.instanceId}
                overview
                environmentId={environmentId}
                providerInstanceId={provider.instanceId}
                cwd={workspaceRoot}
                sources={sources}
                model={
                  threads.find((t) => t.providerInstanceId === provider.instanceId)?.modelSelection
                    .model ?? null
                }
              />
            ))}
          <p className="hidden px-4 pt-1.5 pb-1 text-xs text-muted-foreground only:block">
            <T>Usage unavailable</T>
          </p>
        </div>
      </details>
      <Link
        to="/usage"
        aria-label={gt`Usage limits`}
        title={gt`Usage limits`}
        onClick={openUsageLimits}
        className="absolute end-2 top-1.5 flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <ArrowUpRight className="size-3.5" />
      </Link>
    </div>
  );
}

function useTokenLedger(
  project: EnvironmentProject,
  recent: readonly EnvironmentThreadShell[],
  refresh: number,
) {
  return useEnvironmentQuery(
    recent.length
      ? orchestrationEnvironment.relayTokenUsage({
          environmentId: project.environmentId,
          input: {
            threadIds: recent.map((t) => t.id),
            refresh,
            revisions: recent.map((t) =>
              [activityTime(t), t.latestRun?.runId, t.latestRun?.status].join("/"),
            ),
          },
        })
      : null,
  );
}

export function ThreadTokens({
  project,
  thread,
}: {
  project: EnvironmentProject;
  thread: EnvironmentThreadShell;
}) {
  const usage = useTokenLedger(project, [thread], 0).data?.[0];
  return usage?.reported ? (
    <span>
      <T>Token usage</T> · {(usage.input + usage.output).toLocaleString()}
    </span>
  ) : null;
}

export function TokenUsage({
  project,
  threads,
  show,
  detail,
}: Omit<Props, "root"> & { detail?: boolean }) {
  const gt = useGT();
  const [refresh, setRefresh] = useState(0);
  const recent = threads;
  const ledger = useTokenLedger(project, recent, refresh);
  const usage = ledger.data ?? [];
  const sum = (field: "input" | "output" | "cached" | "reported") =>
    usage.reduce((total, u) => total + (u?.[field] ?? 0), 0);
  const incomplete = usage.some((u) => !u || u.missing || !u.reported);
  const total = sum("input") + sum("output");
  const count = recent.length;
  return (
    <section className="border-b border-border px-4 py-3 text-xs">
      <div className="flex items-center gap-1">
        <Link
          to="/usage"
          className="flex items-center gap-1 font-medium text-foreground hover:underline"
        >
          {detail ? <T>Token usage</T> : <T>Usage</T>}
          <ArrowUpRight className="size-3" />
        </Link>
        <span className="ms-auto text-muted-foreground">{gt`Threads · ${{ count }}`}</span>
        {count > 0 && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => setRefresh(Date.now())}
            aria-label={gt`Refresh token usage`}
          >
            <RefreshCw className={ledger.isPending ? "animate-spin" : ""} />
          </Button>
        )}
      </div>
      {detail &&
        threads.map((t, i) => {
          const u = usage[i];
          const run = t.latestRun;
          const duration =
            run?.startedAt && run.completedAt
              ? Math.round((Date.parse(run.completedAt) - Date.parse(run.startedAt)) / 1000)
              : null;
          return (
            <div className="my-1 flex justify-between gap-2" key={t.id}>
              <span className="truncate">{t.title}</span>
              <span className="shrink-0 tabular-nums">
                {duration !== null ? gt`${{ duration }}s · ` : ""}
                {u?.reported ? (u.input + u.output).toLocaleString() : gt`Unavailable`}
              </span>
            </div>
          );
        })}
      {sum("reported") ? (
        <>
          <div className="mt-1.5 flex items-baseline gap-2 tabular-nums">
            <strong className="text-lg font-medium">{total.toLocaleString()}</strong>
            {incomplete && (
              <span className="text-muted-foreground">
                <T>Partial data</T>
              </span>
            )}
          </div>
          <div className="mt-1.5 mb-2 flex h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
            <div
              className="bg-primary"
              style={{ width: `${(100 * sum("input")) / (total || 1)}%` }}
            />
            <div
              className="bg-muted-foreground/60"
              style={{ width: `${(100 * sum("output")) / (total || 1)}%` }}
            />
          </div>
          <dl className="grid grid-cols-3 gap-2 tabular-nums">
            {(
              [
                [gt`Input`, sum("input")],
                [gt`Output`, sum("output")],
                [gt`Cached input`, sum("cached")],
              ] as const
            ).map(([key, n]) => (
              <div key={key}>
                <dt className="text-muted-foreground">{key}</dt>
                <dd className="mt-0.5">{n.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
          {!detail && (
            <details className="mt-2">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                <T>By thread</T>
              </summary>
              {recent.map((thread, i) => {
                const u = usage[i];
                return (
                  <button
                    key={thread.id}
                    className="flex w-full items-center gap-2 py-1.5 text-start hover:underline"
                    onClick={() => show({ tab: "thread", thread: thread.id })}
                  >
                    <span className="flex-1 truncate">{thread.title}</span>
                    <span className="tabular-nums">
                      {u?.reported ? (u.input + u.output).toLocaleString() : gt`Unknown`}
                    </span>
                  </button>
                );
              })}
            </details>
          )}
        </>
      ) : (
        <p className="mt-1.5 text-muted-foreground">
          {count && ledger.isPending
            ? gt`Loading…`
            : usage.includes(null)
              ? gt`Usage unavailable`
              : gt`No token counts reported yet.`}
        </p>
      )}
    </section>
  );
}

type TreeProps = Omit<Props, "threads">;
function Directory({
  project,
  root,
  show,
  path,
  depth,
}: { path: string; depth: number } & TreeProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState("");
  const [all, setAll] = useState(false);
  const directory = useEnvironmentQuery(
    projectEnvironment.listEntries({
      environmentId: project.environmentId,
      input: { cwd: root, directoryPath: path },
    }),
  );
  const entries =
    directory.data?.entries.filter(
      (e) => !e.ignored && !/(^|\/)(\.|node_modules$|target$|build$|dist$)/.test(e.path),
    ) ?? [];
  const names = entries.map((e) => e.path.split("/").at(-1)!);
  const prefix = path ? path + "/" : "";
  const manifest = useProjectFileQuery(
    project.environmentId,
    root,
    prefix + "package.json",
    names.includes("package.json"),
  );
  const stack = repoStack(names, manifest.data?.contents ?? "");
  const info = packageDetails(manifest.data?.contents ?? "");
  const items = entries.filter(
    (e) =>
      depth ||
      e.kind === "directory" ||
      /(\.(md|toml|go|swift|json|py|rs|tsx?|jsx?)|Dockerfile)$/i.test(e.path),
  );
  const rank = (e: (typeof items)[number]) =>
    /^(apps|packages|services|src|server|client|lib|web|backend|frontend|api)$/.test(e.path)
      ? 0
      : e.kind === "directory"
        ? 1
        : 2;
  items.sort((a, b) => rank(a) - rank(b));
  const visible = all ? items : items.slice(0, depth ? 8 : 5);
  return (
    <>
      {!depth && (
        <div className="mb-1 flex items-center justify-between">
          <span className="truncate" dir="auto">
            {project.title}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Refresh architecture`}
            onClick={() => {
              directory.refresh();
              if (names.includes("package.json")) manifest.refresh();
            }}
          >
            <RefreshCw />
          </Button>
        </div>
      )}
      {info.description && (
        <p className="mb-1 line-clamp-2 text-muted-foreground">{info.description}</p>
      )}
      {stack.length > 0 && (
        <p className="mb-2 leading-relaxed text-muted-foreground">{stack.join(" · ")}</p>
      )}
      {info.entry && (
        <button
          className="mb-1 block w-full truncate text-start hover:underline"
          onClick={() => show({ tab: "files", path: prefix + info.entry.replace(/^\.\//, "") })}
        >
          <T>Entry point</T> · <code>{info.entry}</code>
        </button>
      )}
      {info.scripts.length > 0 && (
        <details className="my-1.5">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
            <T>Package scripts</T> · {info.scripts.length}
          </summary>
          <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-2 gap-y-1">
            {info.scripts.map(([name, command]) => (
              <div key={name} className="contents">
                <dt className="break-all">{name}</dt>
                <dd className="select-text break-all font-mono text-muted-foreground">{command}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {directory.error && <p className="text-muted-foreground">{directory.error}</p>}
      {!directory.error && !visible.length && (
        <p className="text-muted-foreground">{directory.isPending ? gt`Loading…` : gt`No files`}</p>
      )}
      {visible.map((e) => {
        const folder = e.kind === "directory";
        const open = expanded === e.path;
        return (
          <div key={e.path}>
            <button
              className="flex w-full items-center gap-2 rounded py-1 pe-1 text-start text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-expanded={folder ? open : undefined}
              onClick={() =>
                folder ? setExpanded(open ? "" : e.path) : show({ tab: "files", path: e.path })
              }
            >
              {folder ? (
                <Folder className="size-3.5 shrink-0" />
              ) : (
                <FileCode2 className="size-3.5 shrink-0" />
              )}
              <bdi dir="ltr" className="flex-1 truncate font-mono">
                {e.path.split("/").at(-1)}
                {folder ? "/" : ""}
              </bdi>
              {folder && <ChevronRight className={open ? "size-3 rotate-90" : "size-3"} />}
            </button>
            {folder && open && (
              <div
                className={
                  depth < 4 ? "ms-1.5 border-s border-border ps-3" : "border-s border-border ps-1"
                }
              >
                <Directory
                  project={project}
                  root={root}
                  show={show}
                  path={e.path}
                  depth={depth + 1}
                />
              </div>
            )}
          </div>
        );
      })}
      {items.length > visible.length && (
        <button className="mt-1 text-muted-foreground hover:underline" onClick={() => setAll(true)}>
          <T>Show all</T>
        </button>
      )}
    </>
  );
}
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-t border-border">
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full items-center gap-1.5 px-4 py-3 text-xs font-medium text-muted-foreground hover:text-foreground">
          <ChevronRight className="size-3.5 group-aria-expanded:rotate-90 rtl:rotate-180" />
          {label}
        </CollapsibleTrigger>
        <CollapsiblePanel className="-mt-2">{children}</CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
export function RepoInsights(props: Props) {
  const gt = useGT();
  const access = useFilesystemReadAccess(props.project.environmentId);
  return (
    <>
      <Detail label={gt`Token usage`}>
        <TokenUsage {...props} />
      </Detail>
      {access.canReadFiles && (
        <Detail label={gt`Architecture`}>
          <section className="px-4 py-3 text-xs">
            <Directory {...props} key={props.root} path="" depth={0} />
          </section>
        </Detail>
      )}
    </>
  );
}
