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
import { Input } from "../ui/input";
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
type Review = Awaited<ReturnType<typeof reviewChanges>>;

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
  const [result, setResult] = useState<Review>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewed, acknowledge] = useState(false);
  const [confirmation, confirm] = useState("");
  const [checking, track] = useState<ThreadId | null>(null);
  const start = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  const tests = result?.tests;
  const status = tests?.commit === result?.commit ? (tests?.status ?? "untested") : "untested";
  const short = result?.commit?.slice(0, 8);
  const override = status === "untested" && confirmation === short;
  const command =
    result?.verifier && result.folder && result.commit
      ? '"$HOME/Library/Application Support/Relay/SwarmChat/' +
        result.folder +
        "/" +
        result.verifier +
        '/swarmchat" verify ' +
        result.commit
      : undefined;
  async function submit(action: "review" | "apply" | "undo", historyCommit?: string) {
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
        { historyCommit, override: action === "apply" && override, testId: tests?.id ?? null },
      );
      if (response.error) setError(response.error);
      if (response.commit !== result?.commit) track(null);
      setResult(response);
    } catch {
      setError(gt`Could not check the local worktrees.`);
    }
    acknowledge(false);
    confirm("");
    setBusy(false);
  }
  async function test() {
    const checkout = threads[0];
    if (!result?.commit || !checkout || !command) return;
    acknowledge(false);
    confirm("");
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
          ". From the root of this clean verification worktree, run the relevant tests as a single command through " +
          command +
          " 'TEST COMMAND'. Replace TEST COMMAND with the actual test suite. For multiple checks use && to preserve failures. Respect existing permissions. Report the command, exit status, failures and missing prerequisites. Do not change source files, commit, merge or push.",
      }),
    });
    setBusy(false);
    if (response._tag === "Failure")
      setError(gt`Could not start verification. Check the provider and worktree.`);
    else {
      setResult({ ...result, tests: { status: "untested" } });
      track(threadId);
      open(threadId);
    }
  }
  return (
    <div className="ms-10 mt-2 space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void submit("review")}>
          {result?.ready && !result.undone ? (
            <T>Refresh review and tests</T>
          ) : (
            <T>Review combined changes</T>
          )}
        </Button>
        {(error || result?.undone) && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void submit("review", "")}
          >
            <T>Saved reviews</T>
          </Button>
        )}
        {result?.previous && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void submit("review", result.previous)}
          >
            <T>Previous review</T>
          </Button>
        )}
        {result?.next && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void submit("review", result.next)}
          >
            <T>Next review</T>
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="whitespace-pre-wrap text-destructive">
          {error}
        </p>
      )}
      {result?.undone && (
        <p>
          <T>Reverted in a new commit.</T> <code className="break-all">{result.commit}</code>
        </p>
      )}
      {result?.ready && !result.undone && (
        <>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 font-medium">
              {result.historical && <T>Saved review</T>}
              {result.reverted ? <T>Reverted</T> : result.applied ? <T>Applied</T> : <T>Preview</T>}
              <code className="break-all">{result.branch}</code>
            </div>
            <code className="block break-all select-all">{result.commit}</code>
            <div role="status" className="flex flex-wrap items-center gap-2">
              {tests?.pending ? (
                <T>Verification running</T>
              ) : status === "pass" ? (
                <strong className="text-success">
                  <T>Test command passed</T>
                </strong>
              ) : status === "fail" ? (
                <strong className="text-destructive">
                  <T>Test command failed</T>
                </strong>
              ) : (
                <strong>
                  <T>Untested</T>
                </strong>
              )}
              {tests?.exit !== undefined && gt`Exit ${{ code: tests.exit }}`}
              {tests?.at && <time dateTime={tests.at}>{new Date(tests.at).toLocaleString()}</time>}
              {result.override && <T>Applied with an untested exception</T>}
            </div>
            {tests?.reason && <p>{tests.reason}</p>}
            {tests?.command && (
              <details>
                <summary className="cursor-pointer">
                  <T>Verification receipt</T>
                </summary>
                <p>
                  <T>Local checkout</T> · <code className="break-all">{tests.commit}</code>
                </p>
                <p>
                  <T>Command SHA-256</T> · <code className="break-all">{tests.command}</code>
                </p>
              </details>
            )}
          </div>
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
          {result.canUndo && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit("undo")}>
              <T>Revert integration</T>
            </Button>
          )}
          {!result.applied && !result.historical && (
            <>
              {command && (
                <>
                  <div className="flex flex-wrap gap-2">
                    {!tests?.pending &&
                      (!repository || repository.path === project.workspaceRoot) && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void test()}
                        >
                          <T>Run tests in a new worktree</T>
                        </Button>
                      )}
                    {checking && (
                      <Button size="sm" variant="ghost" onClick={() => open(checking)}>
                        <T>View verification</T>
                      </Button>
                    )}
                  </div>
                  <details>
                    <summary className="cursor-pointer">
                      <T>Record a test from Terminal</T>
                    </summary>
                    <p>
                      <T>
                        In a clean, separate worktree at this commit, replace TEST COMMAND with the
                        relevant checks. Refresh the review after they finish.
                      </T>
                    </p>
                    <code className="block break-all select-all">{command} 'TEST COMMAND'</code>
                  </details>
                </>
              )}
              {tests?.pending ? (
                <p>
                  <T>Refresh the review after the command finishes.</T>
                </p>
              ) : status === "fail" ? (
                <p>
                  <T>Fix the changes or rerun verification before applying.</T>
                </p>
              ) : status === "pass" ? (
                <>
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={reviewed}
                      onCheckedChange={(value) => acknowledge(value === true)}
                    />
                    <T>I reviewed the changes and test results</T>
                  </label>
                  <Button
                    size="sm"
                    disabled={!reviewed || busy || !!error}
                    onClick={() => void submit("apply")}
                  >{gt`Apply to ${{ branch: result.branch }}`}</Button>
                </>
              ) : (
                <details>
                  <summary className="cursor-pointer">
                    <T>Apply without a test result</T>
                  </summary>
                  <div className="mt-2 space-y-2">
                    <label className="flex flex-wrap items-center gap-2">
                      {gt`Enter ${{ commit: short }} to record an untested exception.`}
                      <Input
                        className="max-w-32"
                        size="sm"
                        font="mono"
                        autoComplete="off"
                        value={confirmation}
                        onChange={(e) => confirm(e.target.value)}
                      />
                    </label>
                    <Button
                      size="sm"
                      variant="warning-outline"
                      disabled={!override || busy || !!error}
                      onClick={() => void submit("apply")}
                    >{gt`Apply untested to ${{ branch: result.branch }}`}</Button>
                  </div>
                </details>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
