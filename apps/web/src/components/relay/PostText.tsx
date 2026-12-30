import { T } from "gt-react";
import { useState, use, type ReactNode } from "react";
import { TeamContext } from "./roster";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import styles from "./home.module.css";

export function PostTime({ timestamp }: { timestamp: string }) {
  const relative = useRelativeTimeState(timestamp);
  if (relative.status !== "relative") return null;
  return (
    <time dateTime={timestamp} aria-label={relative.label}>
      {relative.value}
    </time>
  );
}

// Keep the timeline text-only. In particular, markdown images, tools and links
// inside a model's answer must not run or fetch anything while scrolling.
export function PostText({ text }: { text: string }) {
  const team = use(TeamContext);
  const result: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(
    /\n{0,2}```[^\n]*\n([\s\S]*?)(?:```|$)\n{0,2}|`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<![\w@])@([a-z][a-z0-9_]*)(?![\w/-]|\.\w)/gi,
  )) {
    const [token, block, code, strong, handle] = match;
    const key = match.index;
    result.push(text.slice(end, key));
    if (block !== undefined) {
      result.push(
        <code key={key} className={styles["post-block"]}>
          {block.trimEnd()}
        </code>,
      );
    } else if (code) {
      result.push(<code key={key}>{code}</code>);
    } else if (strong) {
      result.push(<strong key={key}>{strong}</strong>);
    } else if (team.history.some((a) => a.handle === handle?.toLowerCase())) {
      result.push(
        <span key={key} className={styles["post-mention"]}>
          {token}
        </span>,
      );
    } else {
      result.push(token);
    }
    end = key + token.length;
  }
  result.push(text.slice(end));
  return <span className={styles["post-text"]}>{result}</span>;
}

// Expanding text must never also open an agent's workspace.
export function ExpandableText({ text }: { text: string }) {
  const [more, setMore] = useState(false);
  const cut =
    text.length > 420
      ? text
          .slice(0, 420)
          .replace(/\s+\S*$/, "")
          .trimEnd()
      : "";
  return (
    <>
      <PostText text={cut && !more ? cut + "…" : text} />
      {cut && (
        <>
          {" "}
          <button
            type="button"
            className={styles["post-mention"]}
            aria-expanded={more}
            onClick={() => setMore(!more)}
          >
            {more ? <T>Show less</T> : <T>Show more</T>}
          </button>
        </>
      )}
    </>
  );
}
