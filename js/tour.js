/*
 * The guided tour: five steps, each a small popover beside one control with a
 * ring around it, that move on when the reader does what the step asks. While
 * Use this data or the photo viewer covers the page, the tour only asks the
 * reader to close it, and picks up again when they do. Nothing else on the
 * page is blocked.
 */

import { closeButton, h, icon, PHONE } from "./ui.js";

/* The popover's distance from its target, and from the viewport's edge. */
const GAP = 12;
const MARGIN = 8;

const PANEL_SIDES = ["right", "above", "below"];
const COUNTED = 4;
/* `[?]` in a text is the info buttons' icon; `**…**` sets a control's name in bold. */
const STEPS = {
  find: {
    n: 1,
    title: "Find a glacier",
    text: "To start, click a glacier on the map or search for one.",
    anchor: "search",
    /* The ring goes round the bar alone; the popover follows the whole search, results included. */
    ring: "searchBar",
    sides: ["below"],
    /* No Skip: past step 1 no card is open, so it would skip the card steps too. */
  },
  card: { n: 2, anchor: "panel", sides: PANEL_SIDES, skipTo: "data", needsPanel: true },
  data: {
    n: 3,
    title: "Use this data",
    text: "This map reads the cloud-native RGI catalog directly, with no download. Open **Use this data** to read it in Python, DuckDB or QGIS, or to cite it.",
    anchor: "useData",
    sides: PANEL_SIDES,
    skipTo: "layers",
    needsPanel: true,
  },
  /*
   * On the desktop the layers step docks above the Layers control, clear of
   * the drawer that opens beside it; the last card docks beside the map's
   * controls, level with the lowest. style.css places both. On the phone both
   * sit at the top, level with the round Layers button. On the desktop a pick
   * in the drawer finishes the step; on the phone, opening the pane does, so
   * closing it again always moves on.
   */
  layers: {
    n: 4,
    title: "Layers",
    text: "Open Layers to see the world in Imagery or to view other RGI layers.",
    anchor: "layers",
    dock: "layers",
    skipTo: "done",
  },
  done: { title: "You're all set.", text: "Have fun exploring the glaciers on your own.", dock: "controls" },
};
/* Step 2 names what is open, and on the phone first asks to raise the sheet. */
const CARD = {
  glacier: { title: "The glacier card", what: "its area, elevations and hypsometry" },
  complex: { title: "The complex panel", what: "its area and its glaciers" },
};
const COVER_TEXT = "Close to continue the tour";
/* The anchor of the close button that continues the tour, by what covers it. */
const COVER_CLOSE = { useData: "useDataClose", viewer: "viewerClose", layers: "layersClose" };

function cardText(kind) {
  const { what } = CARD[kind];
  const lead = PHONE.matches ? `Swipe up to see ${what}.` : `${what[0].toUpperCase()}${what.slice(1)}.`;
  return `${lead} Tap a [?] to see what a value means.`;
}

/** A step's text as nodes, with each `[?]` drawn as the info icon and each `**…**` in bold. */
function textNodes(text) {
  return text
    .split(/(\[\?\]|\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map((part) => {
      if (part.startsWith("**")) return h("strong", {}, part.slice(2, -2));
      if (part !== "[?]") return part;
      const glyph = icon("circle-question-mark");
      glyph.classList.add("inline-icon");
      return glyph;
    });
}

const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

/**
 * Where a box of `box` size goes beside `target`, as `{top, left, side}`: the
 * first of `sides` where it lies wholly inside the viewport's margin, centred
 * on the target along the other axis; else the first side, clamped inside.
 */
export function placeNear(target, box, viewport, sides) {
  const maxTop = viewport.height - MARGIN - box.height;
  const maxLeft = viewport.width - MARGIN - box.width;
  const centreLeft = clamp(target.left + target.width / 2 - box.width / 2, MARGIN, maxLeft);
  const centreTop = clamp(target.top + target.height / 2 - box.height / 2, MARGIN, maxTop);
  const at = {
    below: { top: target.bottom + GAP, left: centreLeft },
    above: { top: target.top - GAP - box.height, left: centreLeft },
    right: { top: centreTop, left: target.right + GAP },
    left: { top: centreTop, left: target.left - GAP - box.width },
  };
  const inside = ({ top, left }) => top >= MARGIN && top <= maxTop && left >= MARGIN && left <= maxLeft;
  const side = sides.find((s) => inside(at[s])) ?? sides[0];
  return { top: clamp(at[side].top, MARGIN, maxTop), left: clamp(at[side].left, MARGIN, maxLeft), side };
}
/**
 * Mount the tour on `root`. `anchor(name)` finds a step's control in the
 * current layout; `panel()` says what is open: null, "glacier" or "complex";
 *  `onTakeMe()` opens the sample glacier and
 * may return a promise of false when there is none, which removes the offer;
 * `onStep(step)` hears each step the tour enters ("find", "card", "data",
 * "layers", "done"), so the app can reveal its control; `onEnd()` hears the
 * tour end.
 *
 * The app tells the tour what changed: `refresh()` after a panel opens or
 * closes or the layout changes; `layersChanged()` when the reader picks a base map or
 * flips a layer toggle, which finishes the layers step; `interacted()` after the
 * reader used the card; `cover(by, open)` when Use this data ("useData"),
 * the viewer ("viewer") or the phone's layers pane ("layers") opens or closes.
 * Closing Use this data finishes step 3, and closing the phone's pane step 4.
 *
 * @returns {{start(): void, end(): void, refresh(): void, layersChanged(): void, interacted(): void, cover(by: string, open: boolean): void, readonly running: boolean}}
 */
export function mountTour(root, { anchor, panel, onTakeMe, onStep, onEnd }) {
  let step = "find";
  let node = null;
  let ringed = null;
  /* Aborts the listeners of the whole tour. */
  let running = null;
  /* Watches the anchor as it grows and shrinks, as the search does with its results; the popover follows. */
  let watcher = null;
  /* "Take me to a glacier": offered, working, or gone for this tour when there is no glacier. */
  let takeMe = "offered";
  /* Whether the reader used the card on step 2. */
  let used = false;
  /* What covers the page now: null, "useData", "viewer" or "layers" (the phone's pane). */
  let covered = null;
  /* The step the app last heard of. */
  let told = null;

  /* The node the popover is placed against and follows as it grows or shrinks: the step's anchor. */
  let watched = null;
  function watch(target) {
    if (watched === target) return;
    watcher?.disconnect();
    watcher = null;
    watched = target;
    if (target && typeof window.ResizeObserver === "function") {
      watcher = new window.ResizeObserver(() => place());
      watcher.observe(target);
    }
  }

  function ring(target) {
    if (ringed === target) return;
    ringed?.classList.remove("tour-target");
    ringed = target;
    ringed?.classList.add("tour-target");
  }

  function place() {
    if (node && covered === "layers") aboveThePane();
    if (!node || covered) return;
    const at = watched;
    /*
     * On the phone style.css places it: the card steps dock to the sheet's
     * edge and follow a swipe frame by frame; the others sit at the top,
     * under the search.
     */
    if (PHONE.matches) {
      if (step === "card") node.dataset.dock = "sheet";
      else if (step === "data") dockToButton();
      else delete node.dataset.dock;
      node.style.top = "";
      node.style.left = "";
      return;
    }
    node.style.top = "";
    node.style.left = "";
    if (STEPS[step].dock) {
      node.dataset.dock = STEPS[step].dock;
      return;
    }
    delete node.dataset.dock;
    if (!at) return;
    const spot = placeNear(
      at.getBoundingClientRect(),
      node.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
      STEPS[step].sides,
    );
    node.style.top = `${spot.top}px`;
    node.style.left = `${spot.left}px`;
  }

  /* The message over the layers pane sits just above the pane, whose height is its content's. */
  function aboveThePane() {
    const pane = watched?.closest(".layers-pane") ?? anchor("layersClose")?.closest(".layers-pane");
    if (pane) node.style.setProperty("--tour-above", `${Math.round(pane.getBoundingClientRect().height)}px`);
  }

  /*
   * Use this data rides with its button: above the sheet's edge at compact,
   * under the button once the sheet is raised, so the button stays in view.
   * The button's place in the sheet only changes with the sheet's level.
   */
  function dockToButton() {
    node.dataset.dock = "button";
    const sheet = anchor("panel")?.getBoundingClientRect();
    const button = watched?.getBoundingClientRect();
    if (sheet && button) node.style.setProperty("--tour-below", `${Math.round(button.bottom - sheet.top + GAP - 4)}px`);
  }

  /* Move on while a step's condition already holds, and back when its panel is gone. */
  function settle() {
    for (;;) {
      const kind = panel();
      if (step === "find" && kind) {
        step = "card";
        used = false;
      } else if (STEPS[step].needsPanel && !kind) step = "find";
      else return;
    }
  }

  /* At most one filled button per step: its main action. */
  const button = (label, onClick, { primary = false, disabled = false } = {}) => {
    const btn = h("button", { type: "button", class: primary ? "btn primary" : "btn", disabled }, label);
    btn.addEventListener("click", onClick);
    return btn;
  };

  function buttons() {
    if (step === "done") return [button("Done", () => end(), { primary: true })];
    const skip = () => go(STEPS[step].skipTo);
    if (step === "card" && used) return [button("Next", () => go("data"), { primary: true })];
    if (step === "find") {
      const busy = takeMe === "working";
      return takeMe === "gone"
        ? []
        : [button(busy ? "Opening…" : "Take me to a glacier", takeMeThere, { disabled: busy })];
    }
    return [button("Skip", skip)];
  }

  function show({ focus = false } = {}) {
    if (!node) return;
    const close = closeButton({ className: "tour-close", label: "End tour" });
    close.addEventListener("click", () => end());
    node.classList.toggle("covering", Boolean(covered));
    if (covered) node.dataset.cover = covered;
    else delete node.dataset.cover;
    /* No X of its own: the ring points at the close button that continues the tour. */
    if (covered) {
      delete node.dataset.dock;
      watch(null);
      ring(anchor(COVER_CLOSE[covered]));
      node.style.top = "";
      node.style.left = "";
      node.replaceChildren(h("p", { id: "tour-title" }, COVER_TEXT));
      if (covered === "layers") aboveThePane();
      raise();
      return;
    }
    settle();
    if (step !== told) {
      told = step;
      onStep?.(step);
    }
    const kind = panel();
    const { n, anchor: name } = STEPS[step];
    const title = step === "card" ? CARD[kind].title : STEPS[step].title;
    const text = step === "card" ? cardText(kind) : STEPS[step].text;
    /*
     * The popover follows its anchor as it grows. The ring marks what to use:
     * none on the last card, and none on the card once it was used, so Next
     * reads as the way on.
     */
    const target = anchor(name ?? "done");
    watch(target);
    const done = step === "done" || (step === "card" && used);
    ring(done ? null : STEPS[step].ring ? anchor(STEPS[step].ring) : target);
    node.replaceChildren(
      h("h2", { id: "tour-title" }, title),
      h("p", {}, ...textNodes(text)),
      h(
        "div",
        { class: "tour-actions" },
        n ? h("span", { class: "tour-count" }, `${n} of ${COUNTED}`) : null,
        ...buttons(),
      ),
      close,
    );
    place();
    if (focus) node.focus();
  }

  /*
   * Over a modal dialog the message must sit in the top layer too: shown as a
   * manual popover after the dialog opened, it draws above it.
   */
  function raise() {
    if (typeof node.showPopover !== "function") return;
    if (node.matches(":popover-open")) node.hidePopover();
    node.showPopover();
  }

  function lower() {
    if (typeof node?.hidePopover === "function" && node.matches(":popover-open")) node.hidePopover();
  }

  /* The sample glacier can take a while: the glacier index loads first. */
  function takeMeThere() {
    takeMe = "working";
    show();
    node.focus();
    Promise.resolve(onTakeMe())
      .then(
        (found) => {
          takeMe = found === false ? "gone" : "offered";
        },
        () => {
          takeMe = "gone";
        },
      )
      .then(() => {
        if (node) show();
      });
  }

  /* A crossing of the breakpoint swaps the layout's controls and step 2's text. */
  const reanchor = () => show();

  function go(next) {
    step = next;
    if (next === "card") used = false;
    show({ focus: true });
  }

  function end() {
    if (!node) return;
    running.abort();
    PHONE.removeEventListener("change", reanchor);
    ring(null);
    watch(null);
    lower();
    node.remove();
    node = null;
    covered = null;
    onEnd();
  }

  return {
    start() {
      if (node) end();
      step = "find";
      takeMe = "offered";
      used = false;
      covered = null;
      told = null;
      node = h("div", {
        class: "tour",
        role: "dialog",
        "aria-modal": "false",
        "aria-labelledby": "tour-title",
        tabIndex: -1,
      });
      if ("popover" in node) node.popover = "manual";
      root.append(node);
      running = new window.AbortController();
      const { signal } = running;
      /*
       * Escape ends the tour from the tour or from nowhere in particular. One
       * that another control handled, or one typed in the search or a
       * popover, stays with that control.
       */
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          const at = document.activeElement;
          if (at && at !== document.body && !node.contains(at)) return;
          end();
        },
        { signal },
      );
      window.addEventListener("resize", place, { signal });
      document.addEventListener("transitionend", place, { signal });
      PHONE.addEventListener("change", reanchor);
      /* Outside the top layer the popover draws by its z-index, as before. */
      if (typeof node.showPopover === "function") node.showPopover();
      show({ focus: true });
    },
    end,
    /** Re-read what is open, the layers and the layout, move on if a step is done, and re-anchor. */
    refresh() {
      show();
    },
    /** The reader picked a base map or flipped a layer toggle: any one finishes the layers step. */
    layersChanged() {
      if (!node || step !== "layers") return;
      step = "done";
      show();
    },
    /** The reader used the card: on step 2, Skip becomes Next. */
    interacted() {
      if (!node || step !== "card" || used) return;
      used = true;
      show();
    },
    /** Use this data or the viewer opened (`open`) or closed. */
    cover(by, open) {
      if (!node) return;
      if (open) covered = by;
      else if (covered === by) {
        covered = null;
        if (by === "useData" && step === "data") step = panel() ? "layers" : "find";
        if (by === "layers" && step === "layers") step = "done";
      } else return;
      show();
    },
    get running() {
      return node !== null;
    },
  };
}
