import { createContext } from "react";
import * as Schema from "effect/Schema";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  assignedAgent,
  assistant,
  relayPeers,
  scaleRoster,
  swarmHandle,
  swarmSize,
  type RelayAgent,
} from "@t3tools/client-runtime/relay-feed";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

export const ownerName = "Karan";
const Profile = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  paused: Schema.Boolean,
  retired: Schema.optional(Schema.Boolean),
  model: Schema.optional(ModelSelection),
  mode: Schema.optional(RuntimeMode),
  maxRuns: Schema.optional(Schema.Number),
  draining: Schema.optional(Schema.Boolean),
});
export type Profile = typeof Profile.Type;
const seatFields = {
  profiles: Schema.Array(Profile),
  cursor: Schema.optional(Schema.Number),
  defaultMode: Schema.optional(RuntimeMode),
  lead: Schema.optional(Schema.String),
  taskSize: Schema.optional(Schema.Number),
  parallel: Schema.optional(Schema.Number),
  paused: Schema.optional(Schema.Boolean),
};
const Room = Schema.Struct({
  ...seatFields,
  id: Schema.String,
  name: Schema.String,
  purpose: Schema.String,
  model: Schema.optional(ModelSelection),
  mode: Schema.optional(RuntimeMode),
  folders: Schema.optional(Schema.Array(Schema.String)),
  archived: Schema.optional(Schema.Boolean),
});
export type SwarmRoom = typeof Room.Type;
const Preferences = Schema.Struct({
  ...seatFields,
  notes: Schema.String,
  shareNotes: Schema.Boolean,
  recall: Schema.optional(Schema.Boolean),
  rooms: Schema.optional(Schema.Array(Room)),
  simple: Schema.optional(Schema.Boolean),
});
type Data = typeof Preferences.Type;
const legacy: Data = { profiles: [], notes: "", shareNotes: false };
const single: Data = {
  ...legacy,
  simple: true,
  taskSize: 1,
  profiles: [{ name: relayPeers[0].name, instructions: "", paused: false }],
};
const preferencesKey = (repo: string) => "relay.project.v1." + repo;
const watched = Schema.Array(Schema.String);
function initial(repo: string) {
  return readLocalStorageValue("relay.swarm.rooms.v1", [], watched).includes(repo)
    ? legacy
    : single;
}
export function rememberRoster(repo: string) {
  const data = initial(repo);
  if (data === single)
    writeLocalStorageValue(preferencesKey(repo), (old) => old, data, Preferences);
}

function spaces(data: Data) {
  // Old releases saved overrides only, so materialize the built-ins before editing.
  const profiles = new Map<string, Profile>();
  if (!data.simple)
    for (const { name } of relayPeers)
      profiles.set(name, { name, instructions: "", paused: false });
  for (const profile of data.profiles) profiles.set(profile.name, profile);
  const primary: SwarmRoom = {
    id: "",
    name: "Home",
    cursor: data.cursor,
    mode: data.defaultMode,
    purpose: "",
    profiles: [...profiles.values()],
    lead: data.lead,
    taskSize: data.taskSize,
    parallel: data.parallel,
    paused: data.paused,
  };
  return [primary, ...(data.rooms ?? [])];
}
function members(room: SwarmRoom) {
  return room.profiles.map((profile, i) => ({
    ...profile,
    handle: profile.name.toLowerCase(),
    color: relayPeers[i % relayPeers.length]!.color,
  }));
}
function resolveTeam(data: Data, id = "") {
  const rooms = spaces(data);
  const room = rooms.find((r) => r.id === id) ?? rooms[0]!;
  const roster = members(room);
  const allMembers = rooms.filter((r) => !r.archived).flatMap(members);
  const history: readonly RelayAgent[] = [
    ...allMembers,
    ...rooms.filter((r) => r.archived).flatMap(members),
    assistant,
  ];
  const frozen = !!room.archived || !!room.paused || id !== room.id;
  return {
    room,
    rooms,
    frozen,
    member: (thread: EnvironmentThreadShell) => assignedAgent(thread.title, history),
    roster,
    lead: room.lead,
    taskSize: swarmSize(room.taskSize),
    parallel: Math.min(64, swarmSize(room.parallel)),
    history,
    allMembers,
    agents: frozen ? [] : roster.filter((p) => !p.paused && !p.retired),
    cursor: room.cursor ?? 0,
    recall: data.recall ?? false,
    memory: [data.shareNotes ? data.notes.trim() : "", room.purpose.trim()]
      .filter(Boolean)
      .join("\n"),
  };
}
export const TeamContext = createContext(resolveTeam(single));

export function readTeam(repo: string, id = "") {
  return resolveTeam(readLocalStorageValue(preferencesKey(repo), initial(repo), Preferences), id);
}
export function liveRooms(rooms: readonly SwarmRoom[]) {
  return rooms.map((room) => ({
    id: room.id,
    name: room.name,
    members: members(room),
    draining:
      room.archived || room.paused
        ? []
        : room.profiles.filter((p) => p.draining).map((p) => p.name),
    limits: Object.fromEntries(
      room.profiles.filter((p) => p.maxRuns).map((p) => [p.name, p.maxRuns]),
    ),
    agents:
      room.archived || room.paused ? [] : room.profiles.filter((p) => !p.paused).map((p) => p.name),
    parallel: Math.min(64, swarmSize(room.parallel)),
  }));
}
function reserved(rooms: readonly SwarmRoom[], id: string) {
  return rooms.flatMap((room) => [
    swarmHandle(room.name),
    ...(room.id === id ? [] : room.profiles.map((p) => p.name)),
  ]);
}
export function useTeam(repo: string, id = "") {
  const [data, save] = useLocalStorage(preferencesKey(repo), initial(repo), Preferences);
  const team = resolveTeam(data, id);
  function modify(change: (room: SwarmRoom, rooms: SwarmRoom[]) => SwarmRoom, target = id) {
    save((old) => {
      const rooms = spaces(old);
      const current = rooms.find((r) => r.id === target);
      if (!current) return old;
      const next = change(current, rooms);
      if (!target)
        return {
          ...old,
          simple: true,
          lead: next.lead,
          defaultMode: next.mode,
          profiles: next.profiles,
          taskSize: next.taskSize,
          parallel: next.parallel,
          paused: next.paused,
        };
      return { ...old, rooms: old.rooms?.map((r) => (r.id === target ? next : r)) };
    });
  }
  return {
    ...team,
    data,
    saveRoom(options: Omit<SwarmRoom, "profiles">, size: number) {
      save((old) => {
        const rooms = spaces(old);
        const current = rooms.find((r) => r.id === options.id);
        const next: SwarmRoom = {
          ...current,
          ...options,
          profiles:
            current?.profiles ??
            scaleRoster(
              [],
              size,
              undefined,
              [],
              [...reserved(rooms, options.id), swarmHandle(options.name)],
            ),
        };
        return {
          ...old,
          rooms: current
            ? old.rooms?.map((r) => (r.id === next.id ? next : r))
            : [...(old.rooms ?? []), next],
        };
      });
    },
    forecast(target: number, busy: string[]) {
      return scaleRoster(
        team.room.profiles,
        target,
        team.lead,
        busy,
        reserved(team.rooms, id),
      ).filter((p) => !p.paused);
    },
    defaultAccess(mode: RuntimeMode) {
      modify((room) => ({ ...room, mode }));
    },
    freeze(paused: boolean) {
      modify((room) => ({ ...room, paused }));
    },
    archive(target: string, archived: boolean) {
      save((old) => ({
        ...old,
        rooms: old.rooms?.map((r) => (r.id === target ? { ...r, archived } : r)),
      }));
    },
    scale(target: number, taskSize: number, parallel: number, busy: string[]) {
      modify((room, rooms) => ({
        ...room,
        profiles: scaleRoster(room.profiles, target, room.lead, busy, reserved(rooms, id)).map(
          (p) => ({
            ...room.profiles.find((a) => a.name === p.name),
            ...p,
            draining: !!p.retired && busy.includes(p.name),
          }),
        ),
        taskSize: Math.min(target, swarmSize(taskSize)),
        parallel: swarmSize(parallel),
      }));
    },
    pause(names: readonly string[], paused: boolean) {
      modify((room) => ({
        ...room,
        lead: paused && room.lead && names.includes(room.lead) ? undefined : room.lead,
        profiles: room.profiles.map((p) =>
          names.includes(p.name) ? { ...p, paused, retired: false, draining: false } : p,
        ),
      }));
    },
    update(profile: Profile, lead: boolean) {
      const owner =
        team.rooms.find((r) => r.profiles.some((p) => p.name === profile.name))?.id ?? id;
      modify(
        (room) => ({
          ...room,
          lead:
            lead && !profile.paused
              ? profile.name
              : room.lead === profile.name
                ? undefined
                : room.lead,
          profiles: room.profiles.some((p) => p.name === profile.name)
            ? room.profiles.map((p) => (p.name === profile.name ? profile : p))
            : [...room.profiles, profile],
        }),
        owner,
      );
    },
    enableRecall(enabled: boolean) {
      save((old) => ({ ...old, recall: enabled }));
    },
    saveNotes(notes: string, shareNotes: boolean) {
      save((old) => ({ ...old, notes, shareNotes }));
    },
  };
}

export function advanceRoster(repo: string, id: string, amount: number) {
  writeLocalStorageValue(
    preferencesKey(repo),
    (old) => {
      if (!id) return { ...old, cursor: (old.cursor ?? 0) + amount };
      return {
        ...old,
        rooms: old.rooms?.map((room) =>
          room.id === id ? { ...room, cursor: (room.cursor ?? 0) + amount } : room,
        ),
      };
    },
    initial(repo),
    Preferences,
  );
}
