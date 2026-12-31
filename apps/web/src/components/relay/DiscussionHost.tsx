import { GoalServices } from "./GoalRunner";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useEffect } from "react";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedProjectKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  appendUpdate,
  completedUpdate,
  discussionTurn,
  feedStatus,
  nextSpeaker,
  readTask,
} from "@t3tools/client-runtime/relay-feed";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useQuietThreadShell, useThreadProjection } from "../../state/entities";
import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { newMessageId, newThreadId, randomUUID } from "../../lib/utils";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { startComposerTurn } from "../../state/threads";
import { readTeam, useTeam } from "./roster";
import { BoardReporters } from "./Swarm";
import { toastManager } from "../ui/toast";

// Only routing identifiers live here. Requests, attachments, results, approvals
// and usage stay in the corresponding T3 threads.
const key = "relay.discussions.v1";
const Name = Schema.String;
const Pending = Schema.Struct({
  groupId: Schema.String,
  mode: RuntimeMode,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: ThreadId,
  messageId: MessageId,
  room: Schema.Struct({
    speaker: Name,
    open: Schema.Boolean,
    queue: Schema.Array(Name),
    remaining: Schema.Int,
  }),
  previous: Schema.Array(Schema.Struct({ name: Name, threadId: ThreadId })),
  expires: Schema.Number,
});
const Active = Schema.Array(Pending);
type Pending = typeof Pending.Type;
const lifetime = 6 * 60 * 60 * 1000;

function remember(entry: Pending) {
  writeLocalStorageValue(
    key,
    (rows) => [...rows.filter((r) => r.expires > Date.now() && r.groupId !== entry.groupId), entry],
    [],
    Active,
    { keepRejected: true },
  );
}

// Claim once, even if the final projection re-renders or React remounts the host.
export function stopDiscussion(id: MessageId) {
  let found = false;
  writeLocalStorageValue(
    key,
    (rows) =>
      rows.filter((r) => {
        if (r.messageId !== id) return true;
        found = true;
        return false;
      }),
    [],
    Active,
    { keepRejected: true },
  );
  return found;
}

export function useDiscussions() {
  return useLocalStorage(key, [], Active)[0];
}

// T3 leaves the group off the shell when workspace grouping is disabled.
// Remember only the IDs of confirmed handoffs, independently of that preference.
const Links = Schema.Record(Schema.String, Schema.String);
const linkKey = (repo: string) => "relay.links.v1." + repo;
export function useDiscussionLinks(repo: string) {
  return useLocalStorage(linkKey(repo), {}, Links)[0];
}

type Launch = Omit<
  Parameters<typeof discussionTurn>[0],
  "createdAt" | "threadId" | "messageId" | "resume" | "groupId"
> & {
  environmentId: EnvironmentId;
  resume?: ThreadId | undefined;
  previous?: Pending;
  parent?: { id: ThreadId; groupId?: string | undefined };
};
export function useStartDiscussion() {
  const start = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  return async function launch({ environmentId, previous, parent, resume, ...task }: Launch) {
    const groupId = previous?.groupId ?? parent?.groupId ?? "relay-" + randomUUID();
    const threadId = resume ?? newThreadId();
    const messageId = newMessageId();
    const repo = scopedProjectKey({ environmentId, projectId: task.checkout.projectId });
    const project = readTeam(repo);
    const input = discussionTurn({
      ...task,
      project,
      threadId,
      messageId,
      groupId,
      createdAt: new Date().toISOString(),
      resume: !!resume,
    });
    const result = await start({ environmentId, input });
    const from = previous?.threadId ?? parent?.id;
    if (result._tag !== "Failure" && from && from !== threadId) {
      writeLocalStorageValue(
        linkKey(repo),
        (links) => ({
          ...links,
          [from]: groupId,
          [threadId]: groupId,
        }),
        {},
        Links,
        { keepRejected: true },
      );
    }
    if (result._tag !== "Failure" && task.room.remaining > 0) {
      remember({
        environmentId,
        projectId: task.checkout.projectId,
        mode: task.checkout.runtimeMode,
        groupId,
        threadId,
        messageId,
        room: task.room,
        expires: previous?.expires ?? Date.now() + lifetime,
        previous: previous
          ? [...previous.previous, { name: previous.room.speaker, threadId: previous.threadId }]
          : [],
      });
    }
    return result;
  };
}

function DiscussionWatcher({ entry }: { entry: Pending }) {
  const gt = useGT();
  const { environmentId, threadId, projectId, messageId, room } = entry;
  const ref = scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(ref);
  const data = useThreadProjection(ref)?.projection;
  const launch = useStartDiscussion();
  const result = data ? completedUpdate(data, messageId) : "wait";
  const team = useTeam(scopedProjectKey({ environmentId, projectId }));
  const next = typeof result === "object" ? nextSpeaker(room, result.update, team.agents) : null;
  const returning = entry.previous.find((p) => p.name === next?.speaker);
  const prior = useQuietThreadShell(
    returning ? scopeThreadRef(environmentId, returning.threadId) : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deliver exactly one completed Home update while the client is connected, independent of the current route.
  useEffect(() => {
    if (entry.expires <= Date.now() || shell?.deletedAt || shell?.archivedAt || result === "stop") {
      stopDiscussion(messageId);
      return;
    }
    if (!shell || !data || result === "wait") return;
    if (
      !next ||
      shell.projectId !== projectId ||
      data.thread.projectId !== projectId ||
      data.thread.id !== threadId ||
      shell.runtimeMode !== entry.mode
    ) {
      stopDiscussion(messageId);
      return;
    }
    if (
      feedStatus(shell) !== "completed" ||
      shell.latestRun?.runId !== data.runs.find((r) => r.userMessageId === messageId)?.id ||
      shell.runningSubagentCount
    )
      return;
    const deliver = async () => {
      if (!stopDiscussion(messageId)) return;
      const { request, context } = readTask(result.post.text);
      const report = () =>
        toastManager.add({
          type: "error",
          title: gt`Could not continue with ${{ name: next.speaker }}. Reply on Home to try again.`,
        });
      if (returning && (!prior || !canResume(prior, shell))) {
        report();
        return;
      }
      const response = await launch({
        environmentId,
        room: next,
        previous: entry,
        checkout: shell,
        request,
        resume: returning?.threadId,
        attachments: result.post.attachments,
        context: appendUpdate(context, room.speaker, result.update),
      });
      if (response._tag === "Failure") report();
    };
    if (navigator.locks) void navigator.locks.request("relay-home-" + messageId, deliver);
    else void deliver();
  }, [
    data,
    entry,
    environmentId,
    gt,
    launch,
    messageId,
    next,
    prior,
    projectId,
    result,
    returning,
    room,
    shell,
    threadId,
  ]);
  return null;
}

function canResume(prior: EnvironmentThreadShell, source: EnvironmentThreadShell) {
  return (
    !prior.archivedAt &&
    !prior.deletedAt &&
    prior.projectId === source.projectId &&
    prior.worktreePath === source.worktreePath &&
    prior.branch === source.branch &&
    prior.runtimeMode === source.runtimeMode &&
    feedStatus(prior) === "completed"
  );
}

export function DiscussionHost() {
  const active = useDiscussions();
  const connected = useConnectedEnvironmentIds();
  return (
    <>
      <BoardReporters />
      <GoalServices />
      {active.map((entry) =>
        connected.includes(entry.environmentId) ? (
          <DiscussionWatcher key={entry.messageId} entry={entry} />
        ) : null,
      )}
    </>
  );
}
