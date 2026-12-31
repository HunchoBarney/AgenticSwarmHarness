// Only the People view uses the isolated upstream canvas. Messages and Work
// are keyboard-navigable diagrams in Relay, outside this frame.
/* global S, MAP, MapView, RANK */
globalThis.replay = { on: false };
const theme = () => document.documentElement.dataset.theme;
globalThis.INK = null;
let port;
let view;
let signature;
let counts;
let membership;

class RelayMap extends MapView {
  constructor(main) {
    super(main);
    this.resize.disconnect();
    this.resize = new ResizeObserver(() => {
      this.size();
      if (this.selected !== null) this.revealSelection();
      else if (MAP.mode === "ring") this.fit();
      this.draw();
    });
    this.resize.observe(this.canvas);
  }

  revealSelection() {
    const node = this.nodes[this.selected];
    const { x, y, k } = this.view;
    if (
      Math.abs(node.x - x) * k > this.canvas.w / 2 - 44 ||
      Math.abs(node.y - y) * k > this.canvas.h / 2 - 44
    ) {
      this.view.x = node.x;
      this.view.y = node.y;
    }
  }

  onRoute() {
    const index = this.index.get("u:" + S.route.person) ?? null;
    const changed = index !== this.selected;
    this.selected = index;
    if (changed && index !== null) this.revealSelection();
    this.kick();
  }

  colors() {
    super.colors();
    this.legend.querySelector(".shapes")?.remove();
    const grouping = this.legend.querySelector("select[data-colorby]");
    if (grouping && grouping.options.length < 2) grouping.closest(".lh")?.remove();
    this.legend.querySelector(".hint").textContent = membership;
    this.main.querySelector('[data-mode="web"]').title = membership;
    this.main.querySelector('[data-mode="ring"]').title = membership;
  }

  showCard() {
    super.showCard();
    const description = this.card.querySelector(".cs");
    if (description) description.textContent = membership;
  }

  build(fresh) {
    // The stock ring refits every time fields or membership change. Preserve
    // the camera, rotating the new ring about the selected member's old angle.
    const camera = this.view;
    const prev = this.nodes?.[this.selected];
    super.build(fresh);
    if (fresh || !camera) return;
    this.view = camera;
    const next = prev && this.nodes[this.index.get(prev.key)];
    if (MAP.mode === "ring" && next) {
      const angle = prev.ang - next.ang;
      for (const n of this.nodes) {
        const { x, y } = n;
        n.x = x * Math.cos(angle) - y * Math.sin(angle);
        n.y = y * Math.cos(angle) + x * Math.sin(angle);
        if (n.kind === "agent") n.ang += angle;
      }
      for (const arc of this.arcs) {
        arc.a0 += angle;
        arc.a1 += angle;
      }
    }
    this.selected = next ? this.index.get(next.key) : null;
  }

  layout(fresh) {
    const pin = !fresh && this.nodes.find((n) => n.user === S.route.person);
    const anchor = pin && MAP.pos.get(pin.key);
    super.layout(fresh);
    if (!this.worker) return;
    const updatePositions = this.worker.onmessage;
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.worker.onmessage = (event) => {
      if (reduceMotion && !event.data.done) return;
      if (anchor) {
        const index = this.index.get(pin.key);
        event.data.x[index] = anchor.x;
        event.data.y[index] = anchor.y;
      }
      updatePositions(event);
    };
  }

  draw() {
    super.draw();
    if (!this.ready && this.canvas.w && (MAP.mode === "ring" || this.moved)) {
      this.ready = true;
      port.postMessage({ kind: "ready", mode: MAP.mode, count: S.users.size });
    }
  }
}

globalThis.go = ({ person }) => port.postMessage({ kind: "select", person });

function update({ people, appearance, focus, label }) {
  membership = label;
  const themeChanged = theme() !== appearance;
  if (themeChanged) {
    document.documentElement.dataset.theme = appearance;
    globalThis.INK = null;
  }
  S.route = { person: focus };
  const fields = JSON.stringify([people.map(({ id, fields }) => [id, fields]), label]);
  const totals = people.map((p) => p.sent).join(",");
  S.sent = new Map(people.map((p) => [p.id, p.sent]));
  if (fields !== signature) {
    RANK = null;
    S.users = new Map(people.map((p) => [p.id, p]));
    const roster = {
      id: "members",
      name: label,
      kind: "channel",
      messages: 0,
      sent: Object.create(null),
      members: [...S.users.keys()],
    };
    S.chats = new Map([[roster.id, roster]]);
    if (!view) view = new RelayMap(document.getElementById("main"));
    else {
      view.hover = view.hoverEdge = null;
      view.card.hidden = true;
      view.build(false);
    }
    signature = fields;
  } else {
    if (themeChanged) view.onTheme();
    if (totals !== counts) view.weigh();
  }
  counts = totals;
  view.onRoute();
}

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") port?.postMessage({ kind: "select", person: null });
  else view?.onKey(event);
});
window.addEventListener("message", (event) => {
  if (event.source !== parent || port || !event.ports[0]) return;
  port = event.ports[0];
  port.onmessage = (event) => update(event.data);
});
