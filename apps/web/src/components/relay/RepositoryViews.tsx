import { FileDiff } from "@pierre/diffs/react";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeft, FileCode2, MessageSquarePlus, RefreshCw } from "lucide-react";
import { useEnvironmentQuery } from "../../state/query";
import { reviewEnvironment } from "../../state/review";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { getRenderablePatch, useDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { DIFF_VIEW_UNSAFE_CSS } from "../diffs/StyledDiffCodeView";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import ReadOnlySourcePreview from "../files/ReadOnlySourcePreview";
import FileBrowserPanel from "../files/FileBrowserPanel";
import { Button } from "../ui/button";
import type { Panel } from "./Dashboard";

type Props = {
  environmentId: EnvironmentId;
  cwd: string;
  name: string;
  panel: Panel;
  revision: string | null;
  show: (panel: Panel) => void;
  ask: (path: string) => void;
};

export function Files({ environmentId, cwd, name, revision, show, panel }: Props) {
  const open = (path: string) => show({ ...panel, path });
  return (
    <FileBrowserPanel
      environmentId={environmentId}
      cwd={cwd}
      projectName={name}
      selectedPath={null}
      selectedPathRevealId={0}
      workspaceMutationId={revision}
      onOpenFile={open}
      onOpenFilePreview={open}
    />
  );
}

export function Source(props: Props & { path: string; changed: boolean }) {
  const { environmentId, cwd, path, show, panel, ask } = props;
  const file = useProjectFileQuery(environmentId, cwd, path);
  return (
    <>
      <PathBar
        path={path}
        back={() => show({ tab: "files", thread: panel.thread })}
        refresh={file.refresh}
        ask={ask}
      >
        {props.changed && (
          <Button size="xs" variant="outline" onClick={() => show({ ...panel, tab: "changes" })}>
            <T>Diff</T>
          </Button>
        )}
      </PathBar>
      {file.data ? (
        <>
          {file.data.truncated && (
            <div className="px-4 py-2 text-xs text-muted-foreground">
              <T>Preview truncated</T>
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            <ReadOnlySourcePreview name={path} text={file.data.contents} wordWrap />
          </div>
        </>
      ) : (
        <div className="break-words p-4 text-sm text-muted-foreground">
          {file.error ?? <T>Loading…</T>}
        </div>
      )}
    </>
  );
}

function PathBar({
  path,
  back,
  refresh,
  ask,
  children,
}: {
  path: string;
  back: () => void;
  refresh: () => void;
  ask: (path: string) => void;
  children: React.ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-2">
      <Button size="icon-sm" variant="ghost" aria-label={gt`Back`} onClick={back}>
        <ArrowLeft />
      </Button>
      <span className="me-auto truncate text-xs font-medium" dir="auto" aria-description={path}>
        {path}
      </span>
      {children}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={gt`Ask about this file`}
        onClick={() => ask(path)}
      >
        <MessageSquarePlus />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label={gt`Refresh`} onClick={refresh}>
        <RefreshCw />
      </Button>
    </div>
  );
}

export function Patch({
  environmentId,
  cwd,
  panel,
  path,
  show,
  ask,
  revision,
  commitSha,
}: Props & { path: string; commitSha?: string | undefined }) {
  const gt = useGT();
  const messages = useMessages();
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const kind = commitSha ? "commit" : "working-tree";
  const preview = useEnvironmentQuery(
    revisionedQuery(
      reviewEnvironment.diffPreview({
        environmentId,
        input: {
          cwd,
          ...(commitSha ? { commitSha } : { sourceKind: "working-tree" as const }),
          file: { path, previousPath: panel.previousPath ?? null, sourceKind: kind },
        },
      }),
      revision,
    ),
    messages,
  );
  const source = preview.data?.sources.find((s) => s.kind === kind);
  const patch = getRenderablePatch(source?.diff, "relay-review", {}, messages);
  return (
    <>
      <PathBar
        path={path}
        back={() => show({ tab: "changes", thread: panel.thread, commit: panel.commit })}
        refresh={preview.refresh}
        ask={ask}
      >
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Open file`}
          onClick={() => show({ tab: "files", path, thread: panel.thread })}
        >
          <FileCode2 />
        </Button>
      </PathBar>
      <div className="min-h-0 flex-1 overflow-auto text-xs">
        {source?.truncated && (
          <p className="p-3 text-muted-foreground">
            <T>Preview truncated</T>
          </p>
        )}
        {patch?.kind === "files" ? (
          patch.files.map((file) => (
            <FileDiff
              key={file.name}
              fileDiff={file}
              options={{
                theme,
                themeType: appearance,
                preferredHighlighter: PREFERRED_HIGHLIGHTER,
                disableFileHeader: true,
                diffStyle: "unified",
                overflow: "wrap",
                unsafeCSS: DIFF_VIEW_UNSAFE_CSS,
              }}
            />
          ))
        ) : patch?.kind === "raw" ? (
          <pre className="p-3 whitespace-pre-wrap break-all">{patch.text}</pre>
        ) : (
          <p className="p-4 text-muted-foreground">
            {preview.error ?? (preview.isPending ? gt`Loading…` : gt`No text changes to show.`)}
          </p>
        )}
      </div>
    </>
  );
}
