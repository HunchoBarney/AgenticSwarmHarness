import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import {
  distributeModels,
  subscriptionModels,
  assignedAgent,
  swarmOverview,
  goalProgress,
  launchMode,
  assignmentState,
  eligibleIssues,
  availablePeers,
  completedUpdate,
  discussionTurn,
  feedStatus,
  feedConversations,
  relayAgents,
  relayPost,
  boardRecipients,
  resolveSwarmAddress,
  scaleRoster,
  boardLead,
  soloTurn,
  taskTitle,
  relayMentions,
  mentionAt,
  openDiscussion,
  nextSpeaker,
  taskPrompt,
  readTask,
  relayPeers,
  readmeSummary,
  usageForTurns,
  repoStack,
  packageDetails,
} from "./relayFeed.ts";
import { presentThreadShell } from "./state/models.ts";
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
  it("scales to a total and restores retired identities without unpausing explicit holds", () => {
    const roster = relayPeers.map(({ name }) => ({ name, instructions: name, paused: false }));
    const expanded = scaleRoster([...roster, { name: "ARIA", instructions: "", paused: true }], 64);
    expect(expanded.filter((p) => !p.paused)).toHaveLength(64);
    expect(new Set(expanded.map((p) => p.name.toLowerCase())).size).toBe(65);
    const smaller = scaleRoster(expanded, 2, "Nora", ["Scout"]);
    expect(smaller.filter((p) => !p.paused).map((p) => p.name)).toEqual(["Scout", "Nora"]);
    expect(scaleRoster(smaller, 64)).toEqual(expanded);
    const large = scaleRoster(smaller, 256);
    expect(large.filter((p) => !p.paused)).toHaveLength(256);
    expect(new Set(large.map((p) => p.name.toLowerCase())).size).toBe(257);
    expect(() => scaleRoster(smaller, 257)).toThrow();
  });
  it("limits new tasks, keeps existing participants first and honors explicit mentions", () => {
    expect(boardRecipients("Fix it", relayPeers, 2, "Nora")).toEqual(["Nora", "Pixel"]);
    expect(boardRecipients("Fix it", relayPeers, 2, "Nora", ["Atlas", "Maya"])).toEqual([
      "Atlas",
      "Maya",
    ]);
    expect(boardRecipients("@Maya @Ethan", relayPeers, 1, "Nora")).toEqual(["Maya", "Ethan"]);
  });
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
    const solo = soloTurn({ ...input, request: "@Maya Can you explain this?" });
    expect(solo.message.text).toBe("@Maya Can you explain this?");
    expect(solo.bootstrap?.createThread?.group).toBeUndefined();
    expect(solo.bootstrap?.createThread?.title).toBe("@Maya Can you explain this?");
    const first = discussionTurn({
      ...input,
      resume: false,
      checkout: { ...checkout, branch: "release", worktreePath: null },
      newWorktreeRoot: "/repo",
    });
    expect(first.bootstrap?.prepareWorktree).toMatchObject({
      branch: expect.stringMatching(/^relay\//),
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

it("routes project profiles, remembers their work when paused and shares only selected context", () => {
  const qa = {
    name: "QA_2",
    handle: "qa_2",
    color: "#cccccc",
    instructions: "Reproduce before editing.",
  };
  const agents = [...relayPeers, qa];
  expect(mentionAt("@qa_2", 5)?.query).toBe("qa_2");
  expect(relayMentions("@QA_2 @qa_2 `@Pixel` @qa_2/pkg", agents)).toEqual(["QA_2"]);
  expect(assignedAgent("QA_2 · check", agents)).toBe(qa);
  const room = openDiscussion("@qa_2 check", [], agents);
  const text = taskPrompt(room, "@qa_2 check", "", { agents, memory: "Use pnpm." });
  expect(text).toContain(qa.instructions);
  expect(text).toContain("Use pnpm.");
  expect(readTask(text)).toEqual({ request: "@qa_2 check", context: "" });
  const open = openDiscussion("check", ["Atlas", "QA_2"], agents);
  expect(nextSpeaker(open, "@qa_2: reproduce", agents)?.speaker).toBe("QA_2");
  expect(nextSpeaker(open, "@qa_2: reproduce", relayPeers)).toBeNull();
  expect(availablePeers([], 0, [qa])).toEqual(["QA_2"]);
});
it("uses the provider ledger without adding cached input or reasoning twice", () => {
  const usage = {
    usageStatus: "complete" as const,
    usageScope: "main_agent" as const,
    hasSubagents: false,
    inputTokens: 100,
    cachedInputTokens: 30,
    outputTokens: 20,
    reasoningTokens: 5,
  };
  expect(
    usageForTurns([
      { turnTokenUsage: usage },
      { turnTokenUsage: { ...usage, localCommand: true } },
      { turnTokenUsage: { ...usage, otherUsage: { inputTokens: 8, outputTokens: 2 } } },
      {},
    ]),
  ).toMatchObject({
    input: 208,
    output: 42,
    cached: 60,
    reported: 2,
    missing: 1,
  });
});
it("reports architecture from tracked project evidence", () => {
  expect(
    repoStack(["go.mod", "tsconfig.json", "pnpm-lock.yaml"], '{"dependencies":{"next":"15.0.0"}}'),
  ).toEqual(expect.arrayContaining(["Go", "TypeScript", "pnpm", "Next.js"]));
  expect(repoStack([], "{")).toEqual([]);
  expect(
    packageDetails(
      '{"scripts":{"test":"vp test","build":false},"description":"Web client","main":"./app.ts"}',
    ),
  ).toEqual({ description: "Web client", entry: "./app.ts", scripts: [["test", "vp test"]] });
  expect(packageDetails('{"main":"../elsewhere","scripts":"ignore"}')).toEqual({
    description: "",
    entry: "",
    scripts: [],
  });
});

it("publishes to every enabled peer by default and only wakes the named peers when addressed", () => {
  expect(boardRecipients("Review #41", relayPeers)).toEqual(relayPeers.map((a) => a.name));
  expect(boardRecipients("Ask @Ethan with @maya @Ethan", relayPeers)).toEqual(["Ethan", "Maya"]);
  expect(boardRecipients("Only code `@Ethan`", relayPeers.slice(0, 2))).toEqual(["Pixel", "Atlas"]);
  expect(boardRecipients("Anyone?", [])).toEqual([]);
});

it("wakes agents with a SwarmChat reference and requires a fresh read of the public thread", () => {
  const board = { root: "abcd:1", id: "abcd:3", command: "swarmchat", invited: ["Maya", "Rowan"] };
  const prompt = taskPrompt(
    { speaker: "Maya", open: true, queue: [], remaining: 0 },
    "This is a private test sentence",
    "stale copy",
    undefined,
    board,
  );
  expect(prompt).toContain("swarmchat home abcd:1");
  expect(prompt).toContain("send '#home' 'your update' --reply-to abcd:1");
  expect(prompt).toContain("post abcd:3");
  expect(prompt).not.toContain("This is a private test sentence");
  expect(prompt).not.toContain("stale copy");
  expect(readTask(prompt).request).toBe("SwarmChat #home · abcd:3");
});

it("delivers the canonical Home request and lead plan without requiring a terminal read", () => {
  const board = {
    root: "abcd:1",
    id: "abcd:3",
    command: "swarmchat",
    invited: ["Maya", "Rowan"],
    lead: "Maya",
  };
  const briefing = {
    request: "Repair the menu",
    original: "Check navigation",
    recent: [{ author: "Karan", text: "Check phones too" }],
  };
  const prompt = (speaker: string, plan?: string) =>
    taskPrompt(
      { speaker, open: true, queue: [], remaining: 0 },
      "stale client copy",
      "",
      undefined,
      { ...board, briefing: { ...briefing, plan } },
    );
  const lead = prompt("Maya");
  const worker = prompt("Rowan", "Rowan checks mobile");
  expect(lead).toContain("Team plan abcd:3");
  expect(worker).toContain("Home abcd:3");
  expect(worker).toContain("Rowan checks mobile");
  expect(worker).not.toContain("Team plan abcd:3");
  for (const message of [lead, worker]) {
    expect(message).toContain(briefing.request);
    expect(message).toContain("Check phones too");
    expect(message).not.toContain("stale client copy");
    expect(message).not.toMatch(/swarmchat (?:home|brief|plan) /);
    expect(readTask(message).request).toBe("SwarmChat #home · abcd:3");
  }
});

it("gives one invited agent the plan and workers a shared briefing with direct peer access", () => {
  const invited = ["Rowan", "Maya", "Pixel"];
  const board = { root: "abcd:1", id: "abcd:3", command: "swarmchat", invited, lead: "Maya" };
  const prompt = (speaker: string, address = board) =>
    taskPrompt({ speaker, open: true, queue: [], remaining: 0 }, "Work", "", undefined, address);
  expect(boardLead(invited, "Maya")).toBe("Maya");
  expect(boardLead(invited, "Ethan")).toBe("Rowan");
  expect(boardLead(["Pixel"], "Pixel")).toBeUndefined();
  expect(prompt("Maya")).toContain("swarmchat plan abcd:3");
  expect(prompt("Maya")).not.toContain("swarmchat brief");
  expect(prompt("Rowan")).toContain("swarmchat brief abcd:3");
  expect(prompt("Rowan")).not.toContain("swarmchat plan");
  expect(prompt("Pixel")).toContain("swarmchat dm abcd:3");
  expect(prompt("Pixel")).toContain("swarmchat home abcd:1");
  const solo = prompt("Pixel", { ...board, invited: ["Pixel"] });
  expect(solo).not.toContain("swarmchat dm");
  expect(solo).not.toContain("swarmchat brief");
  expect(solo).not.toContain("swarmchat plan");
});

it("never broadcasts an unresolved address, and accepts slash-separated people", () => {
  expect(boardRecipients("@Myaa check this", relayPeers)).toEqual([]);
  expect(boardRecipients("@Maya @Rown", relayPeers)).toEqual([]);
  expect(boardRecipients("@Maya/@Rowan", relayPeers)).toEqual(["Maya", "Rowan"]);
  expect(boardRecipients("use @scope/package and x@y.com", relayPeers)).toHaveLength(8);
});

it("passes explicit skill requests through the Home envelope", () => {
  const input = taskPrompt(
    { speaker: "Maya", open: true, remaining: 0, queue: [] },
    "$ui-audit check navigation",
    undefined,
    undefined,
    { root: "abcd:1", id: "abcd:1", command: "swarmchat", invited: ["Maya"] },
  );
  expect(input).toContain("$ui-audit");
});

it("counts reported child usage even if the main agent has no figures", () => {
  expect(
    usageForTurns([
      {
        turnTokenUsage: {
          usageStatus: "unavailable",
          usageScope: "main_agent",
          hasSubagents: true,
          otherUsage: { inputTokens: 501, outputTokens: 15 },
        },
      },
    ]),
  ).toMatchObject({ input: 501, output: 15, missing: 1 });
});

describe("Relay swarm overview", () => {
  const roster = relayPeers.map((agent) => ({ ...agent, paused: agent.name === "Ember" }));
  function shell(
    id: string,
    name: string,
    status: "running" | "completed" | "failed" | "queued" = "running",
  ) {
    return presentThreadShell(EnvironmentId.make("local"), {
      ...v2ThreadShell,
      id: ThreadId.make(id),
      title: name + " · Task",
      latestRunId: RunId.make(id),
      status,
    });
  }
  function job(threadId: string, name: string, state: string) {
    return {
      name,
      state,
      threadId: ThreadId.make(threadId),
      messageId: MessageId.make(threadId + state),
    };
  }
  it("pins stalled setup without counting unstarted peers as failures", () => {
    const task = {
      root: "incident",
      key: "issue-a-0",
      lead: "Atlas",
      missingPlan: true,
      workers: [job("aa", "Atlas", "completed"), job("ab", "Maya", "failed")],
    };
    const summary = swarmOverview(roster, [shell("aa", "Atlas", "completed")], [task], (t) =>
      assignedAgent(t.title),
    );
    expect(summary.objectives.map((o) => o.root)).toEqual(["incident"]);
    expect(summary.members.find((m) => m.agent.name === "Atlas")?.status).toBe("blocked");
    expect(summary.members.find((m) => m.agent.name === "Maya")?.status).toBe("never_started");
    expect(task.workers.map((w) => assignmentState(task, w))).toEqual(["blocked", "never_started"]);
  });
  it("counts each member once, keeps every active thread and ignores private chats", () => {
    const summary = swarmOverview(
      roster,
      [
        shell("new", "Atlas"),
        shell("old", "Atlas"),
        shell("chat", "Maya"),
        shell("queue", "Pixel", "queued"),
        shell("done", "Scout", "completed"),
        shell("error", "Scout", "failed"),
      ],
      [
        {
          root: "r",
          key: "a",
          lead: "Atlas",
          workers: [job("new", "Atlas", "running"), job("queue", "Pixel", "starting")],
        },
        { root: "r", key: "peer-b", workers: [job("new", "Atlas", "running")] },
      ],
      (t) => (t.id === ThreadId.make("chat") ? undefined : assignedAgent(t.title)),
    );
    expect(summary.members.map((m) => m.status)).toEqual([
      "waiting",
      "working",
      "idle",
      "paused",
      "idle",
      "idle",
      "idle",
      "idle",
    ]);
    expect(summary.members[1]?.jobs.map((j) => j.id)).toEqual(["new", "old"]);
    expect(summary.objectives.map((o) => [o.root, o.lead, o.jobs.length])).toEqual([
      ["r", "Atlas", 2],
    ]);
  });
  it("keeps approvals actionable, includes failed starts and drops superseded dispatches", () => {
    const summary = swarmOverview(
      roster,
      [shell("busy", "Ember"), { ...shell("approval", "Ember"), hasPendingApprovals: true }],
      [
        {
          root: "r",
          key: "a",
          workers: [job("busy", "Ember", "failed"), job("aborted", "Maya", "failed")],
        },
        { root: "r", key: "peer-b", workers: [job("busy", "Ember", "running")] },
      ],
      (t) => assignedAgent(t.title),
    );
    expect(summary.members[3]?.status).toBe("needs-you");
    expect(summary.members[3]?.primary?.id).toBe("approval");
    expect(summary.members[5]?.status).toBe("failed");
    expect(summary.objectives[0]?.jobs.map((j) => j.status)).toEqual(["working", "failed"]);
  });
});

it("routes mentions to a single project room and pins replies to the original room", () => {
  const rooms = [
    { id: "", name: "Home", members: relayAgents.slice(0, 1) },
    { id: "web", name: "Product team", members: relayAgents.slice(1, 3) },
    { id: "mkt", name: "Marketing", members: relayAgents.slice(3, 6) },
  ];
  const route = (text: string, locked = false) => resolveSwarmAddress(text, rooms, "web", locked);
  expect(route("Run tests").id).toBe("web");
  expect(route("@Marketing new launch").id).toBe("mkt");
  expect(route("@Maya new launch").id).toBe("mkt");
  expect(route("`@Marketing` check @product_team").id).toBe("web");
  expect(route("@Maya reply", true).conflict).toBe(true);
  expect(route("@Atlas @Marketing launch").conflict).toBe(true);
  expect(
    boardRecipients("@product_team check", rooms[1]!.members, 2, undefined, [], "product_team"),
  ).toEqual(["Atlas", "Scout"]);
  expect(
    boardRecipients(
      "@product_team @Scout check",
      rooms[1]!.members,
      2,
      undefined,
      [],
      "product_team",
    ),
  ).toEqual(["Scout"]);
  const first = scaleRoster([], 64);
  const other = scaleRoster(
    [],
    64,
    undefined,
    [],
    first.map((p) => p.name),
  );
  expect(new Set([...first, ...other].map((p) => p.name)).size).toBe(128);
});

it("mixes signed-in subscriptions and respects model-specific limits and active load", () => {
  const profile = (driver: string, type: string, slug: string) => ({
    driver: ProviderDriverKind.make(driver),
    instanceId: ProviderInstanceId.make(driver),
    enabled: true,
    status: "ready" as const,
    auth: { status: "authenticated" as const, type },
    models: [{ slug, name: slug, isCustom: false, capabilities: null }],
  });
  const codex = profile("codex", "chatgpt", "gpt-6.3-astra");
  const opus = profile("claudeAgent", "max", "claude-opus-5-6");
  const now = Date.parse("2026-06-20T00:00:00Z");
  const pool = subscriptionModels([codex, opus], now);
  expect(pool.map((m) => m.options)).toEqual([
    [{ id: "reasoningEffort", value: "high" }],
    [{ id: "effort", value: "high" }],
  ]);
  const names = relayPeers.map((p) => p.name);
  const jobs = distributeModels(names, pool, []);
  expect(jobs.filter((j) => j.instanceId === opus.instanceId)).toHaveLength(4);
  expect(
    distributeModels(["one", "two"], pool, ["codex", "codex"]).map((j) => j.instanceId),
  ).toEqual(["claudeAgent", "claudeAgent"]);
  const limited = {
    ...opus,
    usageLimits: {
      checkedAt: "2026-06-20T00:00:00Z",
      windows: [{ id: "week", kind: "weekly" as const, label: "limit", usedPercent: 100 }],
    },
  };
  expect(subscriptionModels([codex, limited], now)).toEqual([pool[0]]);
  expect(
    subscriptionModels(
      [
        { ...codex, auth: { ...codex.auth, endpoint: "custom" } },
        { ...opus, auth: { ...opus.auth, type: "apiKey" } },
      ],
      now,
    ),
  ).toEqual([]);
});

it("preserves room access except for explicit restrictions and plan-only work", () => {
  expect(launchMode("setup", undefined, "full-access")).toBe("full-access");
  expect(launchMode("work", "approval-required", "full-access")).toBe("approval-required");
  expect(launchMode("dream", "full-access", "full-access")).toBe("approval-required");
});
it("holds related backlog on setup failure without locking another team", () => {
  const setup = { id: "a", space: "A", status: "sent", kind: "setup", priority: false };
  const other = { ...setup, id: "b", space: "B", status: "ready", kind: "work" };
  const after = { ...other, id: "c", after: "a" };
  const same = { ...other, id: "d", space: "A", status: "backlog" };
  const failed = { key: "issue-a-0", root: "r", space: "A", missingPlan: true, workers: [] };
  expect(eligibleIssues([setup, other, after, same], [failed], true, []).map((t) => t.id)).toEqual([
    "b",
  ]);
  expect(eligibleIssues([setup, other, after, same], [failed], true, ["B"])).toEqual([]);
  expect(
    eligibleIssues([{ ...setup, status: "done" }, other, after, same], [failed], true, []).length,
  ).toBe(3);
});
it("ties accepted progress to one goal version", () => {
  const old = { goalId: "a", status: "done" };
  expect(goalProgress([old, { ...old, goalId: "b", status: "ready" }], "a")).toEqual({
    count: 1,
    total: 1,
    percent: 100,
  });
});
it("rotates fresh assignments while preserving explicit recipients", () => {
  expect(boardRecipients("do", relayPeers, 2, undefined, [], undefined, 2)).toEqual([
    "Scout",
    "Ember",
  ]);
  expect(boardRecipients("do", relayPeers, 2, undefined, ["Atlas", "Maya"], undefined, 2)).toEqual([
    "Atlas",
    "Maya",
  ]);
  const old = scaleRoster([], 256);
  expect(
    scaleRoster(
      [],
      4,
      undefined,
      [],
      old.map((a) => a.name),
    ).every((a) => !a.name.startsWith("Agent")),
  ).toBe(true);
});
