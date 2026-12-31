import { useGT } from "gt-react";

export function useRunLabels() {
  const gt = useGT();
  const states: Record<string, string> = {
    running: gt`Running`,
    starting: gt`Starting`,
    queued: gt`Queued`,
    stopping: gt`Stopping…`,
    steered: gt`Running`,
    failed: gt`Failed`,
    stopped: gt`Stopped`,
    completed: gt`Turn ended`,
    blocked: gt`Blocked`,
    never_started: gt`Never started`,
    interrupted: gt`Interrupted`,
    cancelled: gt`Cancelled`,
    rolled_back: gt`Rolled back`,
  };
  const modes: Record<string, string> = {
    "full-access": gt`Full access`,
    "approval-required": gt`Supervised`,
    "auto-accept-edits": gt`Auto-accept edits`,
    auto: gt`Auto`,
  };
  const reasons: Record<string, string> = {
    owner_missing: gt`Original run unavailable. Check the thread before retrying.`,
    paused: gt`Paused. Resume assignments in Agents.`,
    capacity: gt`Waiting for an available slot.`,
    waiting_plan: gt`Waiting for the lead’s plan.`,
    missing_plan: gt`The lead did not publish a plan.`,
    read_unconfirmed: gt`The agent didn’t confirm the Home post. Retry to resend it.`,
    read_denied: gt`SwarmChat access denied. Review permissions before retrying.`,
    read_unreachable: gt`SwarmChat unreachable. Check the local connection.`,
    no_provider: gt`Sign in under Providers. Checking every 15 seconds.`,
    no_model: gt`Check model availability and limits. Checking every 15 seconds.`,
    permission: gt`This access mode is unavailable. Check permissions.`,
    missing_checkout: gt`Check the checkout and branch.`,
    dispatch: gt`T3 declined the assignment.`,
  };
  return {
    state: (s?: string) => states[s ?? ""] ?? s ?? gt`Unknown`,
    mode: (s?: string) => modes[s ?? ""] ?? s ?? gt`Unconfirmed`,
    reason: (s?: string) => reasons[s ?? ""] ?? s ?? "",
  };
}
