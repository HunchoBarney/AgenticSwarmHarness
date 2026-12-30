import { createContext } from "react";
import * as Schema from "effect/Schema";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  assignedAgent,
  assistant,
  relayPeers,
  type RelayAgent,
} from "@t3tools/client-runtime/relay-feed";
import { readLocalStorageValue, useLocalStorage } from "../../hooks/useLocalStorage";

export const ownerName = "Karan";
const Profile = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  paused: Schema.Boolean,
});
export type Profile = typeof Profile.Type;
const Preferences = Schema.Struct({
  profiles: Schema.Array(Profile),
  lead: Schema.optional(Schema.String),
  notes: Schema.String,
  shareNotes: Schema.Boolean,
  recall: Schema.optional(Schema.Boolean),
});
const defaults: typeof Preferences.Type = { profiles: [], notes: "", shareNotes: false };
const preferencesKey = (repo: string) => "relay.project.v1." + repo;

function resolveTeam(data: typeof Preferences.Type) {
  const profiles: Profile[] = relayPeers.map(({ name }) => ({
    name,
    instructions: "",
    paused: false,
  }));
  for (const profile of data.profiles) {
    const i = profiles.findIndex((p) => p.name === profile.name);
    if (i === -1) profiles.push(profile);
    else profiles[i] = profile;
  }
  const roster = profiles.map((p, i) => ({
    ...p,
    handle: p.name.toLowerCase(),
    color: relayPeers[i % relayPeers.length]!.color,
  }));
  return {
    member: (thread: EnvironmentThreadShell) => assignedAgent(thread.title, [...roster, assistant]),
    roster,
    lead: data.lead,
    // Keep paused profiles and old Assistant threads identifiable in history.
    history: [...roster, assistant] as readonly RelayAgent[],
    agents: roster.filter((p) => !p.paused),
    recall: data.recall ?? false,
    memory: data.shareNotes ? data.notes.trim() : "",
  };
}
export const TeamContext = createContext(resolveTeam(defaults));

export function readTeam(repo: string) {
  return resolveTeam(readLocalStorageValue(preferencesKey(repo), defaults, Preferences));
}
export function useTeam(repo: string) {
  const [data, save] = useLocalStorage(preferencesKey(repo), defaults, Preferences);
  return {
    ...resolveTeam(data),
    data,
    update(profile: Profile, lead: boolean) {
      save((old) => ({
        ...old,
        lead:
          lead && !profile.paused ? profile.name : old.lead === profile.name ? undefined : old.lead,
        profiles: [...old.profiles.filter((p) => p.name !== profile.name), profile],
      }));
    },
    enableRecall(enabled: boolean) {
      save((old) => ({ ...old, recall: enabled }));
    },
    saveNotes(notes: string, shareNotes: boolean) {
      save((old) => ({ ...old, notes, shareNotes }));
    },
  };
}
