import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRight, Blocks, ChevronRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  providerSkillSearchText,
  resolveProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import { useEnvironmentQuery } from "../../state/query";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { type Choices, useComposerChoices, useComposerTools } from "./ComposerTools";
import { projectKey } from "./project";
import { useTeam } from "./roster";

type Props = {
  project: EnvironmentProject;
  count: number;
  apps: () => void;
  compose: (draft: { text: string; choices: Choices }) => void;
};

function Connections({ project, apps }: Pick<Props, "project" | "apps">) {
  const gt = useGT();
  const { environmentId } = project;
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const github = useEnvironmentQuery(
    sourceControlEnvironment.discovery({ environmentId, input: {} }),
  );
  const host = github.data?.sourceControlProviders.find((p) => p.kind === "github");
  const global = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
  );
  const local = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: { projectId: project.id } }),
  );
  const tools = useEnvironmentQuery(
    serverEnvironment.agentMcpServers({ environmentId, input: {} }),
  );
  const servers = [
    ...new Map(
      [
        ...(global.data?.servers ?? []),
        ...(local.data?.projectId === project.id ? local.data.servers : []),
      ].map((server) => [server.name, server]),
    ).values(),
  ];
  const available =
    tools.data?.servers.filter((server) => !servers.some((s) => s.name === server.name)) ?? [];
  const connected = providers
    .filter((p) => p.auth.status === "authenticated")
    .map((p) => p.displayName ?? p.instanceId);
  if (host?.auth.status === "authenticated") connected.unshift("GitHub");
  return (
    <section className="divide-y divide-border border-b border-border px-5">
      <button
        className="flex w-full items-center gap-2 py-3 text-start hover:text-primary"
        onClick={apps}
      >
        <span className="min-w-0 flex-1">
          <span className="block font-medium">
            <T>Connected apps</T>
          </span>
          <span className="mt-1 block text-xs text-muted-foreground">
            {connected.join(" · ") || gt`Connect GitHub or a model provider`}
          </span>
        </span>
        <ChevronRight size={15} />
      </button>
      <Link
        to="/settings/tools"
        search={{ machine: environmentId }}
        className="block py-3 hover:text-primary"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium">
            <T>Tools and MCP servers</T>
          </h3>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <T>Manage tools</T>
            <ChevronRight size={14} />
          </span>
        </div>
        <div className="mt-1 text-xs text-muted-foreground">
          {servers.map((s) => (
            <div key={s.name} className="flex gap-2 py-1">
              <span className="flex-1 truncate">{s.name}</span>
              <span>
                {s.unavailable || s.signIn === "unreachable"
                  ? gt`Unavailable`
                  : s.signIn === "signed-out"
                    ? gt`Sign in`
                    : s.signIn === "signed-in"
                      ? gt`Connected`
                      : gt`Configured`}
              </span>
            </div>
          ))}
          {available.length > 0 ? (
            <p className="mt-1 break-words">{gt`Available to import · ${{ names: available.map((s) => s.name).join(", ") }}`}</p>
          ) : null}
          {!servers.length &&
            !available.length &&
            (global.isPending
              ? gt`Loading…`
              : global.error || local.error
                ? gt`Tools unavailable`
                : gt`Add a server or import tools from your agents.`)}
        </div>
      </Link>
    </section>
  );
}

function Skills({ project, compose }: Pick<Props, "project" | "compose">) {
  const gt = useGT();
  const [query, search] = useState("");
  const [all, setAll] = useState(false);
  const [choices, change] = useComposerChoices();
  const tools = useComposerTools({
    project,
    choices,
    change,
    busy: false,
    prompt: "",
    edit: () => {},
  });
  const needle = providerSkillSearchText(query.trim());
  const found = tools.skills.filter((s) =>
    providerSkillSearchText(
      [s.name, s.displayName, s.shortDescription, s.description, s.scope].join(" "),
    ).includes(needle),
  );
  return (
    <section className="border-b border-border px-5 py-4">
      <div className="flex flex-wrap items-center gap-1">
        <h3 className="me-auto font-medium">
          <T>Skills and plugins</T>{" "}
          <span className="text-muted-foreground">{tools.skills.length}</span>
        </h3>
        {tools.picker ?? (
          <Button variant="outline" size="sm" onClick={tools.setup}>
            <T>Set up a provider</T>
          </Button>
        )}
        {tools.provider && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Refresh skills`}
            onClick={tools.workspace.refresh}
          >
            <RefreshCw className={tools.workspace.scanning ? "animate-spin" : ""} />
          </Button>
        )}
      </div>
      {tools.skills.length > 0 && (
        <Input
          type="search"
          className="mt-3"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            setAll(false);
          }}
          aria-label={gt`Search skills`}
          placeholder={gt`Search skills`}
        />
      )}
      <div className="mt-2 divide-y divide-border">
        {(all ? found : found.slice(0, 5)).map((skill) => {
          const plugin =
            resolveProviderSkillSourceKind(skill) === "app" ||
            /[/\\]plugins[/\\]/i.test(skill.path) ||
            skill.scope === "plugin";
          const text = (skill.userInvocationOnly ? "/" : "$") + skill.name;
          return (
            <div className="flex items-center gap-3 py-2" key={skill.path + skill.name}>
              <Blocks className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <span className="block truncate">
                  {skill.displayName || skill.name}
                  {plugin && (
                    <span className="ms-2 text-xs text-muted-foreground">
                      <T>Plugin</T>
                    </span>
                  )}
                </span>
                <p className="line-clamp-2 text-xs text-muted-foreground">
                  {skill.shortDescription || skill.description || text}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => compose({ text: text + " ", choices })}
              >
                <T>Use</T>
              </Button>
            </div>
          );
        })}
      </div>
      {!found.length && (
        <p className="text-xs text-muted-foreground">
          {tools.workspace.scanning
            ? gt`Loading…`
            : needle
              ? gt`No matching skills`
              : gt`No skills reported for this provider and repository.`}
        </p>
      )}
      {!all && found.length > 5 && (
        <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
          <T>Show all</T>
        </Button>
      )}
      <nav className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {(
          [
            ["skills.sh", "https://skills.sh/"],
            [gt`OpenAI plugins`, "https://github.com/openai/plugins"],
            [gt`Claude plugins`, "https://claude.com/plugins"],
            [gt`MCP Registry`, "https://registry.modelcontextprotocol.io/"],
          ] as const
        ).map(([name, url]) => (
          <a
            className="flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
            key={url}
            href={url}
            target="_blank"
            rel="noreferrer"
          >
            {name}
            <ArrowUpRight size={12} />
          </a>
        ))}
      </nav>
    </section>
  );
}

export function Library({ project, apps, compose, count }: Props) {
  const gt = useGT();
  const { data, saveNotes, enableRecall } = useTeam(projectKey(project));
  return (
    <div className="text-sm">
      <section className="border-b border-border px-5 py-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <label className="font-medium" htmlFor="repo-memory">
            <T>Project memory</T>
          </label>
          <span className="truncate text-xs text-muted-foreground">{project.title}</span>
        </div>
        <Textarea
          id="repo-memory"
          rows={4}
          maxLength={6000}
          value={data.notes}
          onChange={(e) => saveNotes(e.target.value, data.shareNotes)}
          placeholder={gt`Decisions, conventions, test commands…`}
        />
        <label className="mt-2 flex cursor-pointer items-center gap-3 text-xs text-muted-foreground">
          <span className="flex-1">
            <T>Share these local notes with all agents on new Home tasks</T>
          </span>
          <Switch
            checked={data.shareNotes}
            onCheckedChange={(checked) => saveNotes(data.notes, checked)}
          />
        </label>
        <label className="mt-2 flex cursor-pointer items-center gap-3 text-xs text-muted-foreground">
          <span className="flex-1">
            <T>Include relevant excerpts from saved Home conversations in new tasks</T>
          </span>
          <Switch checked={data.recall ?? false} onCheckedChange={enableRecall} />
        </label>
      </section>
      <Connections project={project} apps={apps} />
      <Skills project={project} compose={compose} />
      <h3 className="px-5 pt-4 font-medium">
        <T>Saved posts</T> <span className="text-muted-foreground">{count}</span>
      </h3>
      {!count && (
        <p className="px-5 pt-1 pb-5 text-xs text-muted-foreground">
          <T>Bookmark a post on Home to keep it here.</T>
        </p>
      )}
    </div>
  );
}
