import { describe, expect, it } from "vite-plus/test";
import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import {
  assignedAgent,
  completedUpdate,
  discussionTurn,
  feedStatus,
  feedConversations,
  relayAgents,
  relayPost,
  taskTitle,
  relayMentions,
  mentionAt,
  openDiscussion,
  nextSpeaker,
  taskPrompt,
  readTask,
  relayPeers,
  readmeSummary,
} from "./relayFeed.ts";
import { v2ThreadId, v2Now, v2ThreadShell } from "./state/orchestrationV2TestFixtures.ts";

function message(role: "assistant" | "user", text: string): OrchestrationV2ConversationMessage {
  return {
    role,
    text,
    id: MessageId.make(text),
    threadId: v2ThreadId,
    nodeId: null,
    runId: null,
    attachments: [],
    streaming: false,
    createdBy: role === "assistant" ? "agent" : "user",
    creationSource: role === "assistant" ? "provider" : "web",
    createdAt: v2Now,
    updatedAt: v2Now,
  };
}
describe("Relay tasks", () => {
  it("keeps the agent identity across title serialization and leaves existing tasks alone", () => {
    for (const agent of relayAgents)
      expect(assignedAgent(taskTitle(agent, "Test checkout"))).toBe(agent);
    expect(assignedAgent("Pixel alignment bug")).toBeUndefined();
  });
  it("joins only the same Relay discussion and orders its replies oldest first", () => {
    const group = { id: "relay-a", name: "Check imports" };
    const latest = { ...v2ThreadShell, group };
    const separate = { ...latest, group: { ...group, id: "relay-b" } };
    const workspace = { ...latest, group: { ...group, id: "manual" } };
    const first = { ...latest };
    const rows = feedConversations([latest, separate, workspace, first, workspace]);
    expect(rows).toEqual([[first, latest], [separate], [workspace], [workspace]]);
    expect(rows[0]?.[0]).toBe(first);
    // T3 omits group metadata entirely when the optional workspace setting is disabled.
    const a = { id: ThreadId.make("first") };
    const b = { id: ThreadId.make("second") };
    expect(feedConversations([b, a], { first: group.id, second: group.id })).toEqual([[a, b]]);
    expect(feedConversations([b, a], {})).toEqual([[b], [a]]);
  });

  it("keeps the previous agent update during a queued reply", () => {
    const post = relayPost({
      messages: [
        message("user", "build"),
        message("assistant", "First pass"),
        message("user", "move it"),
      ],
      turnItems: [],
    });
    expect(post).toMatchObject({ text: "First pass", replies: 1, followUp: "move it" });
  });
  it("only mints media requests for local screenshot paths", () => {
    const data = (path: string) =>
      relayPost({
        messages: [message("assistant", "Done\n![Preview](" + path + ")")],
        turnItems: [],
      });
    expect(data("previews/home.png")).toMatchObject({
      text: "Done",
      image: { _tag: "media-file", path: "previews/home.png", threadId: v2ThreadId },
    });
    expect(data("https://example.com/tracking.png").image).toBeNull();
  });
  it("surfaces a delegated question even while the parent is working", () => {
    const shell = {
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      runtime: null,
      latestRun: null,
      hasActionableProposedPlan: false,
      remoteWorking: true,
    };
    expect(feedStatus(shell)).toBe("working");
    expect(feedStatus({ ...shell, pendingSubagentRequest: "user_input" })).toBe("needs-you");
    expect(feedStatus({ ...shell, hasPendingApprovals: true })).toBe("needs-you");
  });
});

describe("Relay Home discussions", () => {
  it("routes real mentions in text order and completes just the token at the caret", () => {
    expect(relayMentions("Ask @mAYA, @Pixel and @Maya!")).toEqual(["Maya", "Pixel"]);
    expect(
      relayMentions(
        "me@Atlas.com @pixel/ui @scout-dev @atlas.dev @Maya2 `@Scout`\n```\n@Pixel\n```",
      ),
    ).toEqual([]);
    expect(mentionAt("test @ma please", 8)).toEqual({ start: 5, end: 8, query: "ma" });
    expect(mentionAt("me@atlas", 8)).toBeNull();
  });
  it("opens the floor without a manager or a fixed specialty", () => {
    expect(relayPeers).toHaveLength(8);
    const room = openDiscussion("Check the layout", ["Ethan", "Nora"]);
    expect(room).toMatchObject({ open: true, speaker: "Ethan" });
    const prompt = taskPrompt(room, "Check the layout");
    expect(prompt).not.toContain("specialty");
    expect(readTask(prompt).request).toBe("Check the layout");
    expect(nextSpeaker(room, "Done")?.speaker).toBe("Nora");
    expect(nextSpeaker(nextSpeaker(room, "Done")!, "Looks good")).toBeNull();
  });
  it("allows a peer to recruit someone else and ask back, but stops at the budget", () => {
    let room = openDiscussion("Fix the crash", ["Atlas", "Pixel"]);
    for (const name of ["Ember", "Atlas", "Scout"]) {
      room = nextSpeaker(room, "Progress\n@" + name + ": can you check?")!;
      expect(room.speaker).toBe(name);
    }
    expect(nextSpeaker(room, "@Pixel: keep going")).toBeNull();
  });
  it("does not wake peers for quoted examples, self mentions or broadcasts from directed work", () => {
    const open = openDiscussion("hello", ["Pixel", "Scout"]);
    const review = nextSpeaker(open, "@Pixel: test\n> @Atlas: try it\n```\n@Ember: try it\n```")!;
    expect(review.speaker).toBe("Scout");
    expect(nextSpeaker(review, "Thanks @Atlas!")).toBeNull();
    const directed = openDiscussion("@Ember @Maya fix it", ["Atlas", "Scout"]);
    expect(directed.speaker).toBe("Ember");
    const last = nextSpeaker(directed, "@Ethan: try it")!;
    expect(last.speaker).toBe("Maya");
    expect(nextSpeaker(last, "@Ethan: try it")).toBeNull();
  });
  it("keeps handoff context out of the Home request even after a follow-up", () => {
    const room = openDiscussion("Fix it", ["Ember", "Pixel"]);
    const prompt = taskPrompt(room, "Fix it", "Scout checked foo");
    expect(readTask(prompt)).toEqual({ request: "Fix it", context: "Scout checked foo" });
    expect(
      relayPost({ messages: [message("assistant", "Hi"), message("user", prompt)], turnItems: [] })
        .followUp,
    ).toBe("Fix it");
    expect(
      readTask(
        "You are Pixel, my coding agent. Your specialty is Frontend implementation and UI. Summarize your result briefly for the project feed. For visual changes, if a preview is available, include a screenshot as a local Markdown image.\n\nOld request",
      ).request,
    ).toBe("Old request");
  });
});

describe("Relay discussion transport", () => {
  const room = openDiscussion("Repair the menu", ["Ethan", "Nora"]);
  const post = message("user", taskPrompt(room, "Repair the menu"));
  const run = {
    id: RunId.make("run-1"),
    threadId: v2ThreadId,
    ordinal: 1,
    providerInstanceId: v2ThreadShell.providerInstanceId,
    modelSelection: v2ThreadShell.modelSelection,
    providerThreadId: null,
    userMessageId: post.id,
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed" as const,
    requestedAt: v2Now,
    startedAt: v2Now,
    completedAt: v2Now,
    checkpointId: null,
    contextHandoffId: null,
  };
  it("ignores incomplete, superseded and stopped work and only relays final output of the matching run", () => {
    const answer = { ...message("assistant", "@Maya: verify the fix"), runId: run.id };
    const messages = [post, answer, message("assistant", "@Pixel: unrelated")];
    expect(completedUpdate({ runs: [], messages }, post.id)).toBe("wait");
    expect(
      completedUpdate({ runs: [run], messages: [post, { ...answer, streaming: true }] }, post.id),
    ).toBe("wait");
    for (const status of ["failed", "cancelled", "interrupted", "rolled_back"] as const) {
      expect(completedUpdate({ runs: [{ ...run, status }], messages }, post.id)).toBe("stop");
    }
    expect(
      completedUpdate(
        { runs: [run, { ...run, ordinal: 2, userMessageId: MessageId.make("other") }], messages },
        post.id,
      ),
    ).toBe("stop");
    expect(completedUpdate({ runs: [run], messages }, post.id)).toEqual({
      post,
      update: answer.text,
    });
  });
  it("preserves provider options, permission mode and worktree across peers and reuses the thread on return", () => {
    const modelSelection = {
      ...run.modelSelection,
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const checkout = {
      ...v2ThreadShell,
      modelSelection,
      branch: "relay/review",
      worktreePath: "/tmp/review",
      runtimeMode: "approval-required" as const,
    };
    const input = {
      room,
      request: "Repair the menu",
      checkout,
      attachments: [],
      messageId: post.id,
      threadId: v2ThreadId,
      createdAt: "2026-06-20T12:00:00Z",
      groupId: "relay-group",
    };
    const first = discussionTurn({
      ...input,
      resume: false,
      checkout: { ...checkout, branch: "release", worktreePath: null },
      newWorktreeRoot: "/repo",
    });
    expect(first.bootstrap?.prepareWorktree).toMatchObject({
      baseBranch: "release",
      projectCwd: "/repo",
    });
    const peer = discussionTurn({
      ...input,
      resume: false,
      room: nextSpeaker(room, "@Maya: verify")!,
    });
    expect(peer.bootstrap?.createThread).toMatchObject({
      modelSelection,
      projectId: checkout.projectId,
      worktreePath: "/tmp/review",
      branch: "relay/review",
      runtimeMode: "approval-required",
      title: "Maya · Repair the menu",
    });
    expect(peer.bootstrap?.prepareWorktree).toBeUndefined();
    expect(peer.modelSelection).toEqual(modelSelection);
    expect(discussionTurn({ ...input, resume: true }).bootstrap).toBeUndefined();
  });
});

it("extracts a concise repository description without front matter, badges or code", () => {
  const text =
    "---\nname: local\n---\n# Demo\n\n[![CI](ci.svg)](actions)\n\nFind **local** recipes\nand [plan meals](doc).\n\n## Install";
  expect(readmeSummary(text)).toBe("Find local recipes and plan meals.");
  expect(readmeSummary("# Sample\n\n## Getting started\n\n~~~\nnpm i\n~~~")).toBe("");
  expect(readmeSummary("x".repeat(305)).length).toBeLessThanOrEqual(180);
});
