import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  LAST_USED_PROJECT_STORAGE_KEY,
  lastUsedProjectKeySchema,
} from "../../hooks/useHandleNewThread";
import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";

export function projectKey(project: Pick<EnvironmentProject, "environmentId" | "id">) {
  return scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });
}

export function selectRelayProject(key: string) {
  writeLocalStorageValue(LAST_USED_PROJECT_STORAGE_KEY, key, null, lastUsedProjectKeySchema);
}

export function useRelayProjectKey() {
  return useLocalStorage(LAST_USED_PROJECT_STORAGE_KEY, null, lastUsedProjectKeySchema)[0] ?? "";
}
