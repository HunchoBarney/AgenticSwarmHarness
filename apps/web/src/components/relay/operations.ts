import * as Schema from "effect/Schema";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  useLocalStorage,
  readLocalStorageValue,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { issueKey } from "@t3tools/client-runtime/relay-feed";
const Task = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String,
  space: Schema.String,
  priority: Schema.Boolean,
  kind: Schema.Literals(["work", "setup", "dream"]),
  status: Schema.Literals(["backlog", "ready", "sent", "done", "blocked"]),
  after: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  retry: Schema.optional(Schema.Number),
  mode: Schema.optional(RuntimeMode),
  model: Schema.optional(ModelSelection),
  planOnly: Schema.optional(Schema.Boolean),
  goalId: Schema.optional(Schema.String),
  evidence: Schema.optional(Schema.String),
  queuedAt: Schema.optional(Schema.String),
  repairRoot: Schema.optional(Schema.String),
  repairNames: Schema.optional(Schema.Array(Schema.String)),
});
export type Ticket = typeof Task.Type;
const Ops = Schema.Struct({
  goal: Schema.String,
  goalId: Schema.optional(Schema.String),
  continuous: Schema.Boolean,
  reflect: Schema.Boolean,
  space: Schema.String,
  selected: Schema.optional(ModelSelection),
  auto: Schema.Boolean,
  lastReview: Schema.String,
  tickets: Schema.Array(Task),
  accepted: Schema.Array(Schema.String),
  dismissed: Schema.Array(Schema.String),
  skills: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      body: Schema.String,
      active: Schema.Boolean,
      source: Schema.String,
    }),
  ),
  machines: Schema.Array(
    Schema.Struct({ provider: Schema.Literals(["boat", "daytona"]), sandbox: Schema.String }),
  ),
});
export type Operations = typeof Ops.Type;
const empty: Operations = {
  goal: "",
  continuous: false,
  reflect: false,
  space: "",
  auto: true,
  lastReview: "",
  tickets: [],
  accepted: [],
  dismissed: [],
  skills: [],
  machines: [],
};
const key = (repo: string) => "relay.goals.v1." + repo;
export function useOperations(repo: string) {
  return useLocalStorage(key(repo), empty, Ops);
}
export function readOperations(repo: string) {
  return readLocalStorageValue(key(repo), empty, Ops);
}
export function changeOperations(repo: string, update: (ops: Operations) => Operations) {
  writeLocalStorageValue(key(repo), update, empty, Ops);
}
export function ticketKey(ticket: Ticket) {
  return issueKey(ticket);
}
