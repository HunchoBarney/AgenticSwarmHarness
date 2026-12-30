import { lazy, Suspense, use } from "react";
import { T } from "gt-react";
import { LoaderCircle } from "lucide-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { assignedAgent, feedStatus } from "@t3tools/client-runtime/relay-feed";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ComposerHandleContext } from "../../composerHandleContext";
import { useComposerDraftStore } from "../../composerDraftStore";
import { OwnerMessageAuthorContext } from "../chat/TimelineRowParts";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { TeamContext, ownerName } from "./roster";
import { Avatar, useRelayLabels } from "./Identity";

const ChatView = lazy(() => import("../ChatView"));
export function RelayThread({
  thread,
  changes,
}: {
  thread: EnvironmentThreadShell;
  changes: () => void;
}) {
  const member = assignedAgent(thread.title, use(TeamContext).history);
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const labels = useRelayLabels();
  const state = feedStatus(thread);
  return (
    <div data-side-chat-pane className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-xs">
        {member && <Avatar agent={member} size={22} />}
        <strong className="min-w-0 flex-1 truncate">{member?.name ?? thread.title}</strong>
        {state === "working" && <LoaderCircle className="size-3 animate-spin text-primary" />}
        <span className="text-muted-foreground">{labels[state]}</span>
      </div>
      <Suspense
        fallback={
          <p className="p-4 text-sm">
            <T>Loading…</T>
          </p>
        }
      >
        <OwnerMessageAuthorContext value={ownerName}>
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                key={thread.id}
                environmentId={thread.environmentId}
                threadId={thread.id}
                routeKind="server"
                forceExpandedMobileComposer
                embedded={{
                  hostRef: ref,
                  openToolDiff: changes,
                  runShellCommand: (command) =>
                    useComposerDraftStore.getState().setPrompt(ref, command),
                }}
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        </OwnerMessageAuthorContext>
      </Suspense>
    </div>
  );
}
