import type { AssetResource } from "@t3tools/contracts/assets";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { resolveThreadListStatus } from "./state/threadStatus.ts";
import { turnItemOutputImages } from "./work-log/itemDetail.ts";

export const relayAgents = [
  { name: "Pixel", handle: "frontend", color: "#c6a8ff", role: "Frontend implementation and UI" },
  { name: "Atlas", handle: "backend", color: "#97efb0", role: "Backend services and data" },
  { name: "Scout", handle: "testing", color: "#ffdb62", role: "Testing and code review" },
  { name: "Ember", handle: "design", color: "#ff9b98", role: "Product design and accessibility" },
  { name: "Relay", handle: "assistant", color: "#89cbff", role: "General coding assistant" },
] as const;
export type RelayAgent = (typeof relayAgents)[number];
export const assistant = relayAgents[4];

// The prefix travels with the thread between clients. Unknown threads keep their provider identity.
export function assignedAgent(title: string) {
  return relayAgents.find((agent) => title.startsWith(agent.name + " · "));
}

export function taskTitle(agent: RelayAgent, task: string) {
  const summary = task.trim().replace(/\s+/g, " ");
  return (
    agent.name + " · " + (summary.length > 100 ? summary.slice(0, 99).trimEnd() + "…" : summary)
  );
}

export function taskPrompt(agent: RelayAgent, task: string) {
  return (
    "You are " +
    agent.name +
    ", my coding agent. Your specialty is " +
    agent.role +
    ". Summarize your result briefly for the project feed. For visual changes, if a preview is available, include a screenshot as a local Markdown image.\n\n" +
    task.trim()
  );
}

export function feedStatus(
  thread: Parameters<typeof resolveThreadListStatus>[0] &
    Pick<EnvironmentThreadShell, "latestRun" | "hasActionableProposedPlan">,
) {
  const status = resolveThreadListStatus(thread);
  switch (status) {
    case "input":
    case "approval":
    case "action":
    case "request":
      return "needs-you";
    case "preparing":
    case "working":
    case "waiting":
      return "working";
    case "failed":
      return "failed";
    case "limited":
      return "limited";
    case "connecting":
    case "reconnecting":
    case "offline":
      return "offline";
    default:
      if (thread.hasActionableProposedPlan) return "needs-you";
      if (thread.latestRun?.status === "completed") return "completed";
      if (thread.latestRun?.status === "failed") return "failed";
      return "stopped";
  }
}

export function activityTime(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "updatedAt" | "pendingUserInputAt">,
) {
  return (
    thread.pendingUserInputAt ??
    thread.latestRun?.completedAt ??
    thread.latestRun?.startedAt ??
    thread.latestRun?.requestedAt ??
    thread.updatedAt
  );
}

export function relayPost(data: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">) {
  const last = data.messages.findLast((m) => m.role === "assistant" && m.text.trim());
  const latest = data.messages.findLast((m) => m.role !== "system");
  const prompt = data.messages.findLast((m) => m.role === "user" && !m.senderThreadId);
  const post = latest?.role === "assistant" ? latest : last;
  const attachment = post?.attachments.find((file) => file.type === "image");
  let image: AssetResource | null = null;
  let text = post?.text.trim() ?? "";
  if (attachment) {
    image = { _tag: "attachment", attachmentId: attachment.id, disposition: "inline" };
  } else if (post) {
    // Embedded remote images must not cause a request to an arbitrary host on feed load.
    const match = /!\[[^\]]*\]\(<?([^)\n>]+?\.(?:png|webp|jpe?g|gif))>?\)/i.exec(text);
    if (match && match[1] && !/^(?:[a-z]+:|\/\/)/i.test(match[1])) {
      image = { _tag: "media-file", threadId: post.threadId, path: match[1], hostOnly: true };
      text = text.replace(match[0], "").trim();
    } else {
      const captured = data.turnItems.findLast(
        (item) =>
          item.runId === post.runId &&
          item.type === "dynamic_tool" &&
          item.toolName?.includes("screenshot") &&
          turnItemOutputImages(item).length > 0,
      );
      if (captured) image = turnItemOutputImages(captured)[0] ?? null;
    }
  }
  return {
    image,
    text,
    revision: post?.id,
    followUp: latest?.role === "user" && last && latest.id === prompt?.id ? prompt.text : null,
    replies: Math.max(
      0,
      data.messages.filter((m) => m.role === "user" && !m.senderThreadId).length - 1,
    ),
  };
}
