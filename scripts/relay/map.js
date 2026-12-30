// Loaded after SwarmChat's pinned helpers and MapView in an isolated frame.
// Relay owns the inspector, the clock and the single channel to the window.
/* global S, MAP, MapView, RANK */
globalThis.replay = { on: false };
const theme = () => document.documentElement.dataset.theme;
globalThis.INK = null;
let port;
let view;
let roster;
let previous = new Set();
let signature;
let roots;

// Keep upstream drawing, physics, picking, lens, legend and keyboard controls.
// The selected conversation opens in Relay instead of SwarmChat's standalone router.
class RelayMap extends MapView {
  onRoute() {
    this.selected = this.index.get("u:" + S.route.person) ?? null;
    this.kick();
  }

  draw() {
    super.draw();
    // Require a real draw, including a result from the layout worker on Web.
    if (!this.ready && this.canvas.w && (MAP.mode === "ring" || this.moved)) {
      this.ready = true;
      port.postMessage({ kind: "ready", mode: MAP.mode, count: S.users.size });
    }
  }
}

globalThis.go = ({ person, chat }) => {
  port.postMessage(chat ? { kind: "topic", root: roots.get(chat) } : { kind: "select", person });
};

// Public replies and @mentions occur in #home. Only true agent DMs get direct
// edges. The frame receives IDs, participant names, fields and counts, no text.
function update({ people, events, appearance, focus, playback }) {
  const themeChanged = theme() !== appearance;
  if (themeChanged) {
    document.documentElement.dataset.theme = appearance;
    globalThis.INK = null;
  }
  const ids = JSON.stringify(people.map((p) => p.id));
  const fields = JSON.stringify(people);
  const changes = [];
  S.route = { person: focus };
  S.users = new Map(people.map((p) => [p.id, p]));
  S.sent = new Map();
  const home = {
    id: "home",
    name: "home",
    kind: "channel",
    messages: 0,
    sent: Object.create(null),
    members: [...S.users.keys()],
  };
  const chats = new Map([[home.id, home]]);
  const now = new Set();
  roots = new Map();
  for (const { id, from, to, kind, root } of events) {
    if (kind === "mention" || !S.users.has(from)) continue;
    let chat = home;
    if (kind === "dm") {
      if (from === to || !S.users.has(to)) continue;
      const members = [from, to].sort();
      const key = members.join("/");
      chat = chats.get(key) || {
        id: key,
        members,
        kind: "direct",
        messages: 0,
        sent: Object.create(null),
      };
      chats.set(key, chat);
      roots.set(key, root);
    }
    chat.messages++;
    chat.sent[from] = (chat.sent[from] || 0) + 1;
    S.sent.set(from, (S.sent.get(from) || 0) + 1);
    now.add(id);
    if (!previous.has(id)) changes.push({ kind: "message", chat: chat.id, from });
  }
  const rewired = chats.size !== S.chats.size || [...chats.keys()].some((id) => !S.chats.has(id));
  S.chats = chats;
  const changed = ids !== roster;
  if (changed) {
    view?.destroy();
    RANK = null;
    MAP.mode = MAP.view = null;
    MAP.pos.clear();
    view = new RelayMap(document.getElementById("main"));
  } else {
    if (rewired || fields !== signature) {
      view.hover = view.hoverEdge = null;
      view.card.hidden = true;
      view.build(false);
    } else if (themeChanged) view.onTheme();
    view.onRoute();
    if (playback === view.playback && changes.length <= 8) {
      view.onEvents({ lines: changes });
    } else {
      view.pulses = [];
      view.lit.clear();
      view.weigh();
    }
  }
  view.playback = playback;
  previous = now;
  roster = ids;
  signature = fields;
}

window.addEventListener("keydown", (event) => view?.onKey(event));
window.addEventListener("message", (event) => {
  if (event.source !== parent || port || !event.ports[0]) return;
  port = event.ports[0];
  port.onmessage = (event) => update(event.data);
});
