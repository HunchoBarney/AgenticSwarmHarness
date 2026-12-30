import { use, useId, useRef, useState, type ComponentPropsWithRef, type RefObject } from "react";
import { CornerDownLeft } from "lucide-react";
import { useGT } from "gt-react";
import { mentionAt, type RelayAgent } from "@t3tools/client-runtime/relay-feed";
import { TeamContext } from "./roster";
import { Avatar } from "./Identity";
import styles from "./home.module.css";

type Props = Omit<ComponentPropsWithRef<"textarea">, "onChange" | "ref" | "value"> & {
  ref: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onValue: (value: string) => void;
  mentions?: boolean;
  suggestions?: readonly RelayAgent[];
};

export function MentionInput({
  ref,
  value,
  onValue,
  suggestions,
  mentions = true,
  onKeyDown,
  ...props
}: Props) {
  const id = useId();
  const gt = useGT();
  const list = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const token = mentions && cursor !== null ? mentionAt(value, cursor) : null;
  const team = use(TeamContext);
  const choices = token
    ? (suggestions ?? team.agents).filter((a) => a.handle.startsWith(token.query))
    : [];
  const active = choices[index] ? index : 0;

  function update(el: HTMLTextAreaElement) {
    setCursor(el.selectionStart === el.selectionEnd ? el.selectionStart : null);
    setIndex(0);
  }
  function insert(agent: RelayAgent) {
    if (!token) return;
    const after = value.slice(token.end);
    const before = value.slice(0, token.start) + "@" + agent.name;
    const space = /^[\s.,!?:;]/.test(after) ? "" : " ";
    onValue(before + space + after);
    setCursor(null);
    const caret = before.length + (space || after.startsWith(" ") ? 1 : 0);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(caret, caret);
    });
  }

  return (
    <div className={styles["mention-input"]}>
      <textarea
        {...props}
        ref={ref}
        value={value}
        aria-autocomplete={mentions ? "list" : undefined}
        aria-controls={choices.length ? id : undefined}
        aria-activedescendant={choices.length ? id + "-" + active : undefined}
        onBlur={() => setCursor(null)}
        onChange={(e) => {
          onValue(e.currentTarget.value);
          update(e.currentTarget);
        }}
        onClick={(e) => update(e.currentTarget)}
        onKeyUp={(e) => {
          if (["ArrowLeft", "ArrowRight", "End", "Home"].includes(e.key)) update(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (
            choices.length &&
            !e.nativeEvent.isComposing &&
            !e.metaKey &&
            !e.ctrlKey &&
            !e.altKey &&
            !e.shiftKey
          ) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const next =
                (active + (e.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length;
              setIndex(next);
              list.current?.children[next]?.scrollIntoView({ block: "nearest" });
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setCursor(null);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              insert(choices[active]!);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {choices.length > 0 && (
        <div
          id={id}
          role="listbox"
          aria-label={gt`Agents`}
          ref={list}
          className={styles["mention-list"]}
        >
          {choices.map((a, i) => (
            <button
              key={a.handle}
              id={id + "-" + i}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setIndex(i)}
              onClick={() => insert(a)}
            >
              <Avatar agent={a} size={24} />
              <strong>{a.name}</strong>
              <span>@{a.handle}</span>
              {i === active && <CornerDownLeft size={13} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
