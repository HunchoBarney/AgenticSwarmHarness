import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import { Blocks, ChevronRight, Cpu, RefreshCw } from "lucide-react";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { sourceControlHostSettingsSearchId } from "../settings/settingsSearch";
import { SourceControlAppSignInSettings } from "../settings/SourceControlAppSignInSettings";
import { GitHubIcon } from "../Icons";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";

export function ConnectedApps({
  environmentId,
  project,
  close,
}: {
  environmentId: EnvironmentId;
  project: EnvironmentProject | undefined;
  close: () => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const configs = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .mcpServers;
  const servers = Object.entries(configs)
    .filter(([, server]) => server.enabled)
    .map(([name]) => name);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const discovery = useEnvironmentQuery(
    sourceControlEnvironment.discovery({ environmentId, input: {} }),
    useMessages(),
  );
  const item = discovery.data?.sourceControlProviders.find((p) => p.kind === "github");
  const github = item && sourceControlClients.find(item.kind);
  const app = github?.credentials?.appSignIn;
  const signedIn = item?.auth.status === "authenticated";
  const localMac =
    usePrimaryEnvironmentId() === environmentId && navigator.userAgent.includes("RelayMac/");
  const refresh = () => {
    if (!discovery.isPending) discovery.refresh();
  };
  useLiveRefresh(refresh, {
    enabled: true,
    key: "source-control-discovery:" + environmentId,
    intervalMs: null,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Connected apps</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <section className="flex flex-col gap-3 rounded-xl border border-border p-3">
            <div className="flex items-center gap-2">
              <GitHubIcon className="size-4" />
              <strong className="text-sm">GitHub</strong>
              <span className="ms-auto text-xs text-muted-foreground" role="status">
                {signedIn
                  ? gt`Connected`
                  : discovery.isPending
                    ? gt`Checking…`
                    : item?.auth.status === "unauthenticated"
                      ? gt`Not signed in`
                      : gt`Unavailable`}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Rescan Git and hosting integrations`}
                disabled={discovery.isPending}
                onClick={refresh}
              >
                <RefreshCw className="size-3.5" />
              </Button>
            </div>
            {item?.appSignIn && app && github && (
              <SourceControlAppSignInSettings
                environmentId={environmentId}
                definition={github}
                appSignIn={app}
                account={Option.getOrNull(item.auth.account)}
                onChanged={refresh}
              />
            )}
            <div className="flex flex-wrap gap-2">
              {localMac && !signedIn && !item?.appSignIn && !discovery.isPending && (
                <Button size="sm" render={<a href="relay-mac:github-sign-in" />}>
                  <T>Sign in with GitHub CLI</T>
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                render={
                  <Link
                    onClick={close}
                    hash={sourceControlHostSettingsSearchId("github")}
                    to="/settings/source-control"
                    search={{ machine: environmentId }}
                  />
                }
              >
                <T>Source control</T>
                <ChevronRight />
              </Button>
            </div>
          </section>
          <div className="mt-3 divide-y divide-border rounded-xl border border-border text-sm">
            <Link
              className="flex items-center gap-3 rounded-t-xl p-3 hover:bg-accent"
              onClick={close}
              to="/settings/tools"
              search={{ machine: environmentId }}
            >
              <Blocks className="size-4" />
              <div className="min-w-0 flex-1">
                <strong>
                  <T>Tools and MCP servers</T>
                </strong>
                <div className="truncate text-xs text-muted-foreground">
                  {servers.join(", ") || gt`Add a server or import tools from your agents.`}
                </div>
              </div>
              <ChevronRight className="size-4 text-muted-foreground" />
            </Link>
            <Link
              className="flex items-center gap-3 rounded-b-xl p-3 hover:bg-accent"
              onClick={close}
              to="/settings/providers"
              search={{ environmentId }}
            >
              <Cpu className="size-4" />
              <div className="min-w-0 flex-1">
                <strong>
                  <T>Model providers</T>
                </strong>
                <div className="truncate text-xs text-muted-foreground">
                  {providers
                    .filter((p) => p.auth.status === "authenticated")
                    .map((p) => p.displayName ?? p.instanceId)
                    .join(", ") || gt`Set up a provider`}
                </div>
              </div>
              <ChevronRight className="size-4 text-muted-foreground" />
            </Link>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
