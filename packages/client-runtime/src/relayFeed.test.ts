import { describe, expect, it } from "vite-plus/test";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import { assignedAgent, feedStatus, relayAgents, relayPost, taskTitle } from "./relayFeed.ts";
import { v2ThreadId, v2Now } from "./state/orchestrationV2TestFixtures.ts";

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
