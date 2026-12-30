import { useState } from "react";
import { T, useGT } from "gt-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { soloTurn } from "@t3tools/client-runtime/relay-feed";
import { startComposerTurn } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { newMessageId, newThreadId } from "../../lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { filesystemEnvironment } from "../../state/filesystem";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { reviewChanges } from "./Swarm";

type ReviewProps = {
  project: EnvironmentProject;
  root: string;
  threads: readonly EnvironmentThreadShell[];
  open: (id: ThreadId) => void;
};
type Checkout = { path: string; paths: string[]; name: string };
export function ReviewChanges(props: ReviewProps) {
  const { project, threads } = props;
  const lookup = useAtomQueryRunner(filesystemEnvironment.taskFolder);
  const [list, show] = useState<Checkout[]>();
  const [busy, checking] = useState(false);
  const [error, setError] = useState(false);
  const gt = useGT();
  if (!project.trackedFolders?.length) return <ReviewRepository {...props} />;
  async function inspect() {
    checking(true);
    setError(false);
    try {
      const repos = new Map<string, Checkout>();
      for (const thread of threads) {
        const worktreePath = thread.worktreePath;
        if (!worktreePath) continue;
        const query = await lookup({
          environmentId: project.environmentId,
          input: { worktreePath },
        });
        if (query._tag === "Failure") {
          checking(false);
          setError(true);
          return;
        }
        const folder = query.value.taskFolder;
        const add = (path: string, name: string, checkout: string) => {
          const row = repos.get(path) ?? { path, name, paths: [] };
          row.paths.push(checkout);
          repos.set(path, row);
        };
        if (!folder || folder.projectIsWorktree)
          add(project.workspaceRoot, project.title, worktreePath);
        for (const repository of folder?.repositories ?? [])
          add(repository.repositoryPath, repository.name, repository.worktreePath);
      }
      if (!repos.size) setError(true);
      else show([...repos.values()]);
    } catch {
      setError(true);
    }
    checking(false);
  }
  return (
    <div className="mt-2 text-xs">
      <Button
        size="sm"
        className="ms-10"
        variant="outline"
        disabled={busy}
        onClick={() => (list ? show(undefined) : void inspect())}
      >
        {list ? gt`Close` : gt`Review combined changes`}
      </Button>
      {error && (
        <p role="alert" className="ms-10">
          <T>Could not check the local worktrees.</T>
        </p>
      )}
      {list?.map((repository) => (
        <div className="mt-2 border-t pt-2" key={repository.path}>
          <div className="ms-10 truncate font-medium" aria-description={repository.path}>
            {repository.name} · {repository.path}
          </div>
          <ReviewRepository {...props} repository={repository} />
        </div>
      ))}
    </div>
  );
}
function ReviewRepository({
  project,
  root,
  threads,
  open,
  repository,
}: ReviewProps & { repository?: Checkout }) {
  const gt = useGT();
  const [result, setResult] = useState<Awaited<ReturnType<typeof reviewChanges>>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [verified, verify] = useState(false);
  const [checking, track] = useState<ThreadId | null>(null);
  const start = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  async function submit(action: "review" | "apply" | "undo") {
    setBusy(true);
    setError("");
    try {
      const response = await reviewChanges(
        project,
        root,
        threads,
        action,
        result?.commit,
        repository,
      );
      if (response.error) setError(response.error);
      else {
        setResult(response);
        verify(false);
        track(null);
      }
    } catch {
      setError(gt`Could not check the local worktrees.`);
    }
    setBusy(false);
  }
  async function test() {
    const checkout = threads[0];
    if (!result?.commit || !checkout) return;
    setBusy(true);
    setError("");
    const threadId = newThreadId();
    const response = await start({
      environmentId: project.environmentId,
      input: soloTurn({
        checkout: {
          ...checkout,
          branch: result.commit,
          worktreePath: null,
          interactionMode: "default",
        },
        threadId,
        messageId: newMessageId(),
        createdAt: new Date().toISOString(),
        attachments: [],
        newWorktreeRoot: project.workspaceRoot,
        request:
          "Check the combined Relay changes at " +
          result.commit +
          ". Run the repository's relevant tests and report any failures or missing prerequisites. Do not change source files, commit, merge or push.",
      }),
    });
    setBusy(false);
    if (response._tag === "Failure")
      setError(gt`Could not start verification. Check the provider and worktree.`);
    else {
      track(threadId);
      open(threadId);
    }
  }
  return (
    <div className="ms-10 mt-2 space-y-2 text-xs">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void submit("review")}>
        <T>Review combined changes</T>
      </Button>
      {error && (
        <p role="alert" className="whitespace-pre-wrap text-destructive">
          {error}
        </p>
      )}
      {result?.undone && (
        <p>
          <T>Reverted in a new commit.</T>
        </p>
      )}
      {result?.ready && !result.undone && (
        <>
          <pre className="max-h-64 overflow-auto rounded-lg bg-muted p-3 text-xs">
            {result.summary}
          </pre>
          {result.patch && (
            <details>
              <summary className="cursor-pointer">
                <T>Combined diff</T>
              </summary>
              <pre className="max-h-96 overflow-auto rounded-lg bg-muted p-3 text-xs">
                {result.patch}
              </pre>
              {result.truncated && (
                <p>
                  <T>Preview limited to 64 KB. Review the full changes in each worktree.</T>
                </p>
              )}
            </details>
          )}
          {result.applied ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit("undo")}>
              <T>Revert integration</T>
            </Button>
          ) : (
            <>
              {(!repository || repository.path === project.workspaceRoot) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => (checking ? open(checking) : void test())}
                >
                  {checking ? <T>View verification</T> : <T>Run tests in a new worktree</T>}
                </Button>
              )}
              <label className="flex items-center gap-2">
                <Checkbox checked={verified} onCheckedChange={(value) => verify(value === true)} />
                <T>I reviewed the changes and test results</T>
              </label>
              <Button
                size="sm"
                disabled={!verified || busy || !!error}
                onClick={() => void submit("apply")}
              >{gt`Apply to ${{ branch: result.branch }}`}</Button>
            </>
          )}
        </>
      )}
    </div>
  );
}
