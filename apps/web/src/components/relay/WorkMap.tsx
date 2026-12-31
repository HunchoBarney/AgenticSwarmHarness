import { useState } from "react";
import { T, useGT } from "gt-react";
import { ArrowUpRight, FileText, MessagesSquare, X } from "lucide-react";
import { assignmentState, relayWorkMap } from "@t3tools/client-runtime/relay-feed";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Avatar } from "./Identity";
import { MapEmpty, MapNode, MapViewport, type MapProps } from "./MapViewport";
import { useRunLabels } from "./RunLabels";
import styles from "./map.module.css";

type Task = MapProps["board"]["tasks"][number];

export function WorkMap({
  members,
  board,
  home,
  actions,
  messages,
  roster,
}: MapProps & { messages: (root: string) => void; roster: () => void }) {
  const gt = useGT();
  const labels = useRunLabels();
  const format = useClientSettings((s) => s.timestampFormat);
  const [key, pin] = useState("");
  const [selected, select] = useState("");
  const [expanded, expand] = useState(false);
  const attempts = relayWorkMap(board.tasks);
  const work = attempts.find((a) => a.task.key === key) ?? attempts[0];
  if (!work) {
    return (
      <MapViewport
        toolbar={<T>Assignments</T>}
        selected=""
        clear={() => {}}
        canvas={null}
        inspector={
          <p className="text-muted-foreground">
            <T>Assigned work and team plans will appear here.</T>
          </p>
        }
      >
        <MapEmpty
          count={members.filter((m) => !m.agent.paused && !m.agent.retired).length}
          showRoster={roster}
        />
      </MapViewport>
    );
  }
  const { task, lead, running, plan, downstream } = work;
  const people = new Map(members.map((m) => [m.agent.name, m]));
  const worker = task.workers.find(
    (w) => w.name === (selected || task.lead || task.workers[0]?.name),
  );
  const person = worker && people.get(worker.name);
  const state = worker && assignmentState(task, worker);
  const reason = labels.reason(worker?.reason || (task.missingPlan ? "missing_plan" : undefined));
  const plans = {
    missing: gt`Missing`,
    recorded: gt`Published`,
    pending: gt`Pending`,
    unknown: gt`Unknown`,
  };
  const planLabel = plan === null ? "" : plans[plan];
  function title(item: Task) {
    const goal =
      item.goal === "setup" ? gt`Set up this repository` : item.title?.split("\n")[0] || item.root;
    const attempt = /^issue-.+-(\d+)$/.exec(item.key);
    return attempt ? gt`${{ goal }} · Attempt ${{ number: Number(attempt[1]) + 1 }}` : goal;
  }
  function pick(name: string) {
    pin(task.key);
    select(name);
  }
  const showAll = expanded || downstream.length <= 8;
  const visible = downstream.filter(
    (w, i) =>
      showAll ||
      i < 8 ||
      selected === w.name ||
      w.state === "failed" ||
      w.state === "blocked" ||
      w.reason === "paused",
  );
  function node(w: (typeof downstream)[number]) {
    const step = assignmentState(task, w);
    const status = w.reason === "paused" ? gt`Paused` : labels.state(step);
    return (
      <MapNode
        member={people.get(w.name)}
        name={w.name}
        description={w === lead ? gt`Lead · ${{ status }}` : status}
        selected={w.name === selected}
        warning={step === "blocked" || step === "failed"}
        select={() => pick(w.name)}
      />
    );
  }
  const assignments = (
    <div className={styles.branches} data-waiting={plan !== "recorded"}>
      {!task.workers.length && (
        <span className="text-muted-foreground">
          <T>Unassigned</T>
        </span>
      )}
      {visible.map((w) => (
        <div className={styles.branch} key={w.name}>
          {node(w)}
        </div>
      ))}
      {visible.length !== downstream.length && (
        <Button size="xs" variant="ghost" onClick={() => expand(true)}>
          {gt`Show ${{ count: downstream.length - visible.length }} more`}
        </Button>
      )}
      {downstream.length > 8 && expanded && (
        <Button size="xs" variant="ghost" onClick={() => expand(false)}>
          <T>Show less</T>
        </Button>
      )}
    </div>
  );
  const planMessage =
    task.planId && board.messages.find((m) => m.id === task.planId && m.root === task.root);
  const report =
    worker &&
    board.messages.findLast(
      (m) => m.id === worker.lastPost && m.root === task.root && m.author === worker.name,
    );
  return (
    <MapViewport
      selected={selected}
      clear={() => select("")}
      toolbar={
        <select
          aria-label={gt`Goal or assignment`}
          value={task.key}
          onChange={(e) => {
            pin(e.target.value);
            select("");
            expand(false);
          }}
        >
          {attempts.map(({ task: t, blocked, active }) => (
            <option key={t.key} value={t.key}>
              {title(t)} · {blocked ? gt`Blocked` : active ? gt`In progress` : gt`Ended`} ·{" "}
              {formatDateTimeTimestamp(t.at, format)}
            </option>
          ))}
        </select>
      }
      inspector={
        <>
          <div className="flex items-center gap-2 pe-6">
            {person && <Avatar agent={person.agent} size={27} />}
            <strong className="truncate text-sm">
              {worker?.name || (plan ? gt`Team plan` : title(task))}
            </strong>
            {worker && worker.name === lead?.name && (
              <span className="ms-auto text-muted-foreground">
                <T>Lead</T>
              </span>
            )}
          </div>
          {reason && <p className="leading-relaxed">{reason}</p>}
          {worker?.error && (
            <p className="line-clamp-4 wrap-anywhere text-muted-foreground">{worker.error}</p>
          )}
          {report && (
            <button className={styles.evidence} onClick={() => home(task.root, report.id)}>
              <span className="line-clamp-4 wrap-anywhere">{report.text}</span>
              <span className="mt-1 flex items-center gap-1 text-muted-foreground">
                {formatDateTimeTimestamp(report.at, format)} <ArrowUpRight size={12} />
              </span>
            </button>
          )}
          <dl className={styles.facts}>
            {worker && (
              <>
                <dt>
                  <T>Assignment</T>
                </dt>
                <dd>{labels.state(state)}</dd>
              </>
            )}
            {worker?.turnState && (
              <>
                <dt>
                  <T>Provider turn</T>
                </dt>
                <dd>{labels.state(worker.turnState)}</dd>
              </>
            )}
            {worker?.requestedMode && (
              <>
                <dt>
                  <T>Requested access</T>
                </dt>
                <dd>{labels.mode(worker.requestedMode)}</dd>
                <dt>
                  <T>Resolved access</T>
                </dt>
                <dd>{labels.mode(worker.resolvedMode)}</dd>
              </>
            )}
            {worker?.model && (
              <>
                <dt>
                  <T>Model</T>
                </dt>
                <dd>{worker.model}</dd>
              </>
            )}
            {worker?.readAt && (
              <>
                <dt>
                  <T>Home read</T>
                </dt>
                <dd>{formatDateTimeTimestamp(worker.readAt, format)}</dd>
              </>
            )}
            {plan && (
              <>
                <dt>
                  <T>Team plan</T>
                </dt>
                <dd className={plan === "missing" ? "text-warning-foreground" : ""}>{planLabel}</dd>
                <dt>
                  <T>Downstream</T>
                </dt>
                <dd>{downstream.length}</dd>
              </>
            )}
          </dl>
          {planMessage && selected === "#plan" && (
            <p className="line-clamp-6 whitespace-pre-line wrap-anywhere">{planMessage.text}</p>
          )}
          {person && <div className="flex flex-wrap items-center gap-1">{actions(person)}</div>}
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <Button
              size="xs"
              variant="outline"
              onClick={() => home(task.root, task.planId ?? task.id)}
            >
              {task.planId ? gt`Open plan` : gt`View on Home`}
              <ArrowUpRight />
            </Button>
            <Button size="xs" variant="ghost" onClick={() => messages(task.root)}>
              <MessagesSquare />
              <T>View messages</T>
            </Button>
          </div>
        </>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-1 text-muted-foreground">
        <span>{gt`${{ running }} running / ${{ count: task.workers.length }} assigned`}</span>
        {plan === "missing" && (
          <span className="text-warning-foreground">
            <T>No plan received</T>
          </span>
        )}
      </div>
      {plan ? (
        <div className={styles.handoff}>
          {lead ? (
            node(lead)
          ) : (
            <span className="text-muted-foreground">
              <T>Unassigned</T>
            </span>
          )}
          <span className={styles.link} data-blocked={plan === "missing"} aria-hidden="true">
            {plan === "missing" && <X size={16} />}
          </span>
          <button
            className={styles.plan}
            data-warning={plan === "missing"}
            aria-pressed={selected === "#plan"}
            onClick={() => pick("#plan")}
          >
            <FileText size={16} />
            <strong>
              <T>Team plan</T>
            </strong>
            <span>{planLabel}</span>
          </button>
          {assignments}
        </div>
      ) : (
        assignments
      )}
      {plan && (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-muted-foreground">
          {plan === "missing" && (
            <span className={styles.keyBlocked}>
              <T>Blocked step</T>
            </span>
          )}
          <span className={styles.keyPlan} data-waiting={plan !== "recorded"}>
            {plan === "recorded"
              ? gt`Plan published`
              : plan === "unknown"
                ? gt`Plan status unknown`
                : gt`Waiting for prerequisite`}
          </span>
        </div>
      )}
    </MapViewport>
  );
}
