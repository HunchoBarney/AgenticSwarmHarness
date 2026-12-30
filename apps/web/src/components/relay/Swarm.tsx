import { useEffect, useRef, useState } from "react";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedProjectKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  boardRecipients,
  discussionTurn,
  feedStatus,
  type RelayCheckout,
} from "@t3tools/client-runtime/relay-feed";
import { readThreadShell, useThreadProjection } from "../../state/entities";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { startComposerTurn, threadEnvironment } from "../../state/threads";
import { newMessageId, newThreadId, randomUUID } from "../../lib/utils";
import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { readTeam } from "./roster";
import { projectKey } from "./project";
import { toastManager } from "../ui/toast";

type Bridge = { postMessage: (value: string) => Promise<string> };
function bridge() {
  return (window as Window & { webkit?: { messageHandlers?: { relayBoard?: Bridge } } }).webkit
    ?.messageHandlers?.relayBoard;
}
export const hasBoard = () => !!bridge();
const Worker = Schema.Struct({
  name: Schema.String,
  threadId: ThreadId,
  messageId: MessageId,
  state: Schema.optional(Schema.String),
});
export type Worker = typeof Worker.Type;
const Board = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      root: Schema.String,
      author: Schema.String,
      text: Schema.String,
      at: Schema.String,
      human: Schema.Boolean,
      seen: Schema.Array(Schema.String),
    }),
  ),
  tasks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      root: Schema.String,
      key: Schema.String,
      at: Schema.String,
      workers: Schema.Array(Worker),
    }),
  ),
});
export type Snapshot = typeof Board.Type;
const Address = Schema.Struct({
  root: Schema.String,
  folder: Schema.String,
  id: Schema.String,
});
const decodeBoard = Schema.decodeUnknownSync(Board);
const decodeAddress = Schema.decodeUnknownSync(Address);
const empty: Snapshot = { messages: [], tasks: [] };
const changed = new EventTarget();
function refresh(repo: string) {
  changed.dispatchEvent(new Event(repo));
}
async function request(repo: string, op: string, data: object = {}) {
  const pipe = bridge();
  if (!pipe) throw new Error("SwarmChat unavailable");
  // WKScriptMessageHandlerWithReply takes just the body. It is not Window.postMessage.
  const send = pipe.postMessage.bind(pipe);
  const raw = await send(
    JSON.stringify({ repo, agents: readTeam(repo).agents.map((a) => a.name), op, ...data }),
  );
  const response: unknown = JSON.parse(raw);
  if (typeof response !== "object" || !response || !("value" in response))
    throw new Error("SwarmChat unavailable");
  return response.value;
}
export function useBoard(repo: string) {
  const [snapshot, update] = useState<{ repo: string; data: Snapshot; error: boolean } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the external SwarmChat log, including messages posted by CLI processes.
  useEffect(() => {
    if (!repo || !hasBoard()) return;
    let active = true,
      busy = false,
      again = false;
    const poll = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        const data = decodeBoard(await request(repo, "read"));
        if (active)
          update((old) =>
            old?.repo === repo && !old.error && JSON.stringify(old.data) === JSON.stringify(data)
              ? old
              : { repo, data, error: false },
          );
      } catch {
        if (active)
          update((old) => ({ repo, data: old?.repo === repo ? old.data : empty, error: true }));
      }
      busy = false;
      if (again && active) {
        again = false;
        void poll();
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      if (!document.hidden) void poll();
    }, 2500);
    const sync = () => void poll();
    changed.addEventListener(repo, sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      active = false;
      window.clearInterval(timer);
      changed.removeEventListener(repo, sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [repo]);
  return snapshot?.repo === repo
    ? { ...snapshot, loading: false }
    : { data: empty, error: false, loading: !!repo && hasBoard() };
}

const Job = Schema.Struct({
  ...Worker.fields,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  key: Schema.String,
  expires: Schema.Number,
});
type Job = typeof Job.Type;
const Jobs = Schema.Array(Job);
const jobsKey = "relay.swarm.active.v1";
function pending(change: (old: readonly Job[]) => readonly Job[]) {
  writeLocalStorageValue(jobsKey, change, [], Jobs, { keepRejected: true });
}
function forget(job: Job) {
  pending((old) => old.filter((j) => j.messageId !== job.messageId));
}
const repoOf = (job: Job) => scopedProjectKey(job);
async function state(job: Job, status: string) {
  await request(repoOf(job), "state", { key: job.key, messageId: job.messageId, state: status });
  refresh(repoOf(job));
}
const forwarding = new Set<MessageId>();
function Reporter({ job }: { job: Job }) {
  const data = useThreadProjection(scopeThreadRef(job.environmentId, job.threadId))?.projection;
  const [revision, retry] = useState(0);
  const sent = useRef(new Set<MessageId>());
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forward new completed message IDs to SwarmChat, never partial deltas or tool output.
  useEffect(() => {
    if (job.expires < Date.now()) {
      forget(job);
      return;
    }
    const run = data?.runs.find((r) => r.userMessageId === job.messageId);
    // A follow-up may have steered a running turn. The original reporter already
    // covers it, so never publish that run's output a second time.
    if (
      !run &&
      data?.messages.some(
        (m) =>
          m.id === job.messageId &&
          m.runId &&
          data.runs.some((r) => r.id === m.runId && r.userMessageId !== job.messageId),
      )
    ) {
      forget(job);
      return;
    }
    if (!run || !data || data.thread.projectId !== job.projectId || forwarding.has(job.messageId))
      return;
    const reports = data.messages.filter(
      (m) =>
        !sent.current.has(m.id) &&
        m.runId === run.id &&
        m.role === "assistant" &&
        !m.streaming &&
        m.text.trim(),
    );
    const done =
      !!run.completedAt ||
      ["failed", "interrupted", "cancelled", "rolled_back", "completed"].includes(run.status);
    if (!reports.length && !done) return;
    const publish = async () => {
      forwarding.add(job.messageId);
      try {
        for (const m of reports) {
          await request(repoOf(job), "update", {
            key: job.key,
            messageId: job.messageId,
            source: m.id,
            text: m.text,
          });
          sent.current.add(m.id);
        }
        if (done) {
          await state(job, run.status);
          forget(job);
        }
        refresh(repoOf(job));
        if (done) {
          forwarding.delete(job.messageId);
          return;
        }
      } catch {
        if (!revision) toastManager.add({ type: "error", title: gt`SwarmChat unavailable` });
        await new Promise((resolve) => window.setTimeout(resolve, 4500));
      }
      forwarding.delete(job.messageId);
      retry((n) => n + 1);
    };
    void publish();
  }, [data, job, revision, gt]);
  return null;
}
export function BoardReporters() {
  const [jobs] = useLocalStorage(jobsKey, [], Jobs);
  return hasBoard() ? jobs.map((job) => <Reporter key={job.messageId} job={job} />) : null;
}
const cancelled = new Set<MessageId>();
const sending = new Set<MessageId>();
export function isStarting(w: Worker) {
  return sending.has(w.messageId);
}
export function isActive(t: EnvironmentThreadShell) {
  return (
    feedStatus(t) === "working" || (feedStatus(t) === "needs-you" && !t.latestRun?.completedAt)
  );
}
export function useInterrupt() {
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const gt = useGT();
  return async (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    job?: Worker,
    dispatched = false,
  ) => {
    if (job && sending.has(job.messageId)) cancelled.add(job.messageId);
    const t = readThreadShell(scopeThreadRef(environmentId, threadId));
    // A successful dispatch can precede the first shell snapshot.
    if ((!t || !isActive(t)) && !(job && cancelled.has(job.messageId))) return;
    if (job && sending.has(job.messageId) && !t && !dispatched) return;
    const result = await interrupt({ environmentId, input: { threadId } });
    if (result._tag === "Failure")
      toastManager.add({ type: "error", title: gt`Could not stop this agent.` });
  };
}
type Launch = {
  project: EnvironmentProject;
  checkout: RelayCheckout;
  request: string;
  attachments: Parameters<typeof discussionTurn>[0]["attachments"];
  newWorktreeRoot?: string | undefined;
  reply?: { root: string; peers: readonly Worker[]; target?: string };
};

export function usePostBoard() {
  const start = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  const interrupt = useInterrupt();
  const gt = useGT();
  return async ({
    project,
    checkout,
    request: text,
    attachments,
    newWorktreeRoot,
    reply,
  }: Launch) => {
    const repo = projectKey(project);
    const team = readTeam(repo);
    const { environmentId, id: projectId } = project;
    const invited = reply?.target ? [reply.target] : boardRecipients(text, team.agents);
    if (!invited.length)
      throw new Error(gt`Enable this agent or choose an available agent in Agents.`);
    const key = "relay-" + randomUUID();
    const jobs = invited.map((name) => ({
      name,
      key,
      environmentId,
      projectId,
      messageId: newMessageId(),
      expires: Date.now() + 24 * 60 * 60 * 1000,
      threadId: reply?.peers.find((a) => a.name === name)?.threadId ?? newThreadId(),
    }));
    const info = decodeAddress(
      await request(repo, "post", { key, workers: jobs, root: reply?.root, text: text.trim() }),
    );
    if (
      !/^[a-f0-9]{32}$/.test(info.folder) ||
      ![info.root, info.id].every((id) => /^[a-f0-9]+:\d+$/.test(id))
    )
      throw new Error(gt`SwarmChat unavailable`);
    for (const job of jobs) sending.add(job.messageId);
    refresh(repo);
    // A successful channel post is durable, even if a provider declines one participant.
    async function wake(job: Job, location: RelayCheckout, prepare?: string) {
      const result = await dispatch(job, location, prepare);
      sending.delete(job.messageId);
      cancelled.delete(job.messageId);
      refresh(repo);
      return result;
    }
    async function dispatch(job: Job, location: RelayCheckout, prepare?: string) {
      const { threadId, name, messageId } = job;
      try {
        if (cancelled.has(messageId)) {
          await state(job, "stopped");
          return;
        }
        const resume = !!reply?.peers.some((a) => a.threadId === threadId);
        const input = discussionTurn({
          room: { speaker: name, remaining: 0, queue: [], open: true },
          request: text,
          attachments,
          threadId,
          messageId,
          createdAt: new Date().toISOString(),
          groupId: key,

          checkout: location,
          resume,
          newWorktreeRoot: prepare,
          project: team,
          board: {
            root: info.root,
            id: info.id,
            invited,
            command:
              '"$HOME/Library/Application Support/Relay/SwarmChat/' +
              info.folder +
              "/" +
              name.toLowerCase() +
              '/swarmchat"',
          },
        });
        const result = await start({
          environmentId,
          input: resume ? { ...input, dispatchMode: "auto" } : input,
        });
        if (result._tag === "Failure") return failed(job);
        pending((old) => [...old, job]);
        if (cancelled.has(messageId)) await interrupt(environmentId, threadId, job, true);
        return true;
      } catch {
        return failed(job);
      }
    }
    async function failed(job: Job) {
      const { name } = job;
      await state(job, "failed").catch(() =>
        toastManager.add({ type: "error", title: gt`SwarmChat unavailable` }),
      );
      toastManager.add({
        type: "error",
        title: gt`Could not start ${{ name }}. Check your provider.`,
      });
      return false;
    }
    async function launch() {
      if (!newWorktreeRoot) {
        await Promise.all(jobs.map((job) => wake(job, checkout)));
        return;
      }
      // Prepare a single shared checkout. Nobody silently falls back to main.
      const [first, ...rest] = jobs;
      if (!first) return;
      const started = await wake(first, checkout, newWorktreeRoot);
      for (let i = 0; started && i < 180 && rest.length; i++) {
        const t = readThreadShell(scopeThreadRef(environmentId, first.threadId));
        if (t?.worktreePath) {
          const shared = { ...checkout, branch: t.branch, worktreePath: t.worktreePath };
          await Promise.all(rest.map((job) => wake(job, shared)));
          return;
        }
        if (rest.every((job) => cancelled.has(job.messageId)) || (t && feedStatus(t) === "failed"))
          break;
        await new Promise((resolve) => window.setTimeout(resolve, 500));
      }
      for (const job of rest) {
        sending.delete(job.messageId);
        await state(job, cancelled.delete(job.messageId) ? "stopped" : "failed");
      }
    }
    void launch().catch(() =>
      toastManager.add({ type: "error", title: gt`SwarmChat unavailable` }),
    );
  };
}
