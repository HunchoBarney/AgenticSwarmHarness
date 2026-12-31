import styles from "./home.module.css";
import { useGT } from "gt-react";
import { relayAgents, type RelayAgent } from "@t3tools/client-runtime/relay-feed";

export function RelayLogo() {
  return (
    <svg width="32" height="30" viewBox="0 0 32 30" fill="currentColor" aria-hidden="true">
      <path d="M1 1h18.8C26 1 30 4.4 30 10c0 5-3.2 8.1-8.7 9L31 29h-9.5L9 15.9l4.9-4.2h5.3c2.4 0 3.4-.8 3.4-2.2s-1.1-2-3.4-2H8v5L1 19zM1 21l6-5 5 5L1 29z" />
    </svg>
  );
}

export function Avatar({ agent, size = 34 }: { agent: RelayAgent; size?: number }) {
  const { color, handle } = agent;
  if (!relayAgents.some((a) => a.handle === handle)) {
    const number = handle.match(/\d+$/)?.[0] ?? "";
    const initials = /^agent\d+$/.test(handle)
      ? number.slice(-3)
      : (handle.slice(0, 2) + (handle.length > 2 ? number.slice(-1) : "")).toUpperCase();
    return (
      <span
        aria-hidden="true"
        className={styles["custom-avatar"]}
        style={{
          background: color,
          width: size,
          height: size,
          fontSize: size * (initials.length === 3 ? 0.34 : 0.44),
        }}
      >
        {initials}
      </span>
    );
  }
  const wide = handle === "atlas" || handle === "ethan";
  return (
    <svg
      className={styles["relay-avatar"]}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      shapeRendering="crispEdges"
    >
      <circle cx="16" cy="16" r="16" fill={color} />
      <g fill="var(--color-robot-outline)">
        <path d="M9 32v-5h3v-3h8v3h3v5zM6 22H3v-7h3v-3h2v-2h2V9h12v1h2v2h2v3h3v7h-3v2h-3v2H9v-2H6z" />
        {wide ? (
          <path d="M14 3h4v4h-1v3h-2V7h-1z" />
        ) : handle === "scout" || handle === "nora" ? (
          <path d="M7 12V7h2v2h2v2h10V9h2V7h2v5z" />
        ) : (
          <path d="M17 9h2V7h2V5h-1V2h4v4h-1v3h-2v2h-4z" />
        )}
      </g>
      <path
        d="M7 15h1v-2h2v-2h12v2h2v2h1v7h-2v2H9v-2H7zM4 17h2v4H4zm22 0h2v4h-2zM11 32v-4h10v4z"
        fill={color}
      />
      <path d="M9 21v-5h2v-2h10v1h2v6h-2v2H11v-2z" fill="var(--color-robot-outline)" />
      <path
        fill="var(--color-robot-highlight)"
        opacity=".8"
        d="M10 12h7v1h-7zM8 14h2v2H8zm4 15h3v3h-3z"
      />
      <path
        fill="var(--color-robot-shadow)"
        opacity=".27"
        d="M7 21h2v2h14v-2h2v2h-2v2H9v-2H7zm10 7h4v4h-4z"
      />
      <path
        fill={color}
        d={
          handle === "ember" || handle === "maya"
            ? "M12 18h3v2h-3zm6 0h3v2h-3z"
            : wide
              ? "M11 17h3v4h-3zm7 0h3v4h-3z"
              : "M12 17h2v4h-2zm6 0h2v4h-2z"
        }
      />
    </svg>
  );
}

export function useRelayLabels() {
  const gt = useGT();
  return {
    "needs-you": gt`Needs you`,
    working: gt`Working`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    blocked: gt`Blocked`,
    never_started: gt`Never started`,
    limited: gt`Limited`,
    stopped: gt`Stopped`,
    offline: gt`Offline`,
    idle: gt`Idle`,
    waiting: gt`Waiting`,
    paused: gt`Paused`,
    Home: gt`Home`,
    Bookmarks: gt`Bookmarks`,
    Messages: gt`Messages`,
    Agents: gt`Agents`,
    Goals: gt`Goals`,
  };
}
