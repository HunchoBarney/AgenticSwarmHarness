import { describe, expect, it } from "vite-plus/test";
import {
  relayCommunicationMap,
  stoppedTask,
  relayMapEvents,
  relayWorkMap,
  type RelayMapEvent,
} from "./relayMap.ts";

const dm = {
  id: "dm1",
  from: "Aria",
  to: "Ezra",
  kind: "dm",
  root: "one",
  at: "2026-01-01T12:00:00Z",
} as const;

describe("Relay communication map", () => {
  it("keeps both topics for the same directed pair, separate from replies, mentions and posts", () => {
    const later = { ...dm, id: "dm2", root: "two", at: "2026-01-01T12:01:00Z" };
    const activity = relayMapEvents([
      later,
      dm,
      { ...dm, id: "reverse", from: "Ezra", to: "Aria" },
      { ...dm, id: "reply", kind: "reply" },
      { ...dm, id: "reply/Ezra", kind: "mention" },
      { ...dm, id: "post", kind: "post", to: "home" },
      { ...dm, id: "moved", kind: "transfer", to: "@design" },
    ]);
    const { connections, people } = relayCommunicationMap(activity);
    expect(people).toEqual(new Set(["Aria", "Ezra"]));
    expect([...connections.values()].map((events) => events.map((e) => [e.id, e.root]))).toEqual([
      [
        ["dm1", "one"],
        ["dm2", "two"],
      ],
      [["reverse", "one"]],
      [["reply", "one"]],
      [["reply/Ezra", "one"]],
      [["post", "one"]],
      [["moved", "one"]],
    ]);
    expect(relayCommunicationMap(activity, true).connections.size).toBe(7);
  });

  it("replays only retained participants and metadata, including people no longer on the roster", () => {
    const history = [{ ...dm, text: "private", model: "live" }];
    const activity: RelayMapEvent[] = history;
    const recording = relayMapEvents(activity);
    activity.push({ ...dm, id: "late", from: "Morgan" });
    expect(recording).toEqual([dm]);
    expect(relayCommunicationMap(recording).people).toEqual(new Set(["Aria", "Ezra"]));
    expect(relayCommunicationMap([]).connections.size).toBe(0);
  });
});

describe("Relay work map", () => {
  it("keeps the blocked lead and unstarted workers on their own attempt across retries", () => {
    const first = {
      key: "issue-1-0",
      at: dm.at,
      lead: "Aria",
      missingPlan: true,
      workers: [
        { name: "Ezra", state: "never_started" },
        { name: "Aria", state: "blocked" },
      ],
    };
    const retry = {
      key: "issue-1-1",
      workers: [{ name: "Ezra", state: "completed" }],
      at: "2026-01-01T12:01:00Z",
    };
    const attempts = relayWorkMap([retry, { ...first, key: "peer-later" }, first]);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.task.key).toBe(retry.key);
    expect(attempts[1]).toMatchObject({
      lead: { name: "Aria", state: "blocked" },
      downstream: [{ name: "Ezra", state: "never_started" }],
      plan: "missing",
      blocked: true,
      running: 0,
    });
    expect(attempts[0]?.lead).toBeUndefined();
    expect(attempts[0]?.plan).toBeNull();
  });
});

it("separates an explicit stop before the plan from an unexpected interruption", () => {
  const task = {
    key: "run",
    at: dm.at,
    lead: "Aria",
    missingPlan: true,
    workers: [
      { name: "Aria", state: "interrupted", stopRequested: true },
      { name: "Ezra", state: "never_started" },
    ],
  };
  expect(stoppedTask(task)).toBe(true);
  expect(relayWorkMap([task])[0]).toMatchObject({ active: false, blocked: false, plan: null });
  task.workers[0]!.stopRequested = false;
  expect(stoppedTask(task)).toBe(false);
  expect(relayWorkMap([task])[0]).toMatchObject({ active: false, blocked: true, plan: "missing" });
});
