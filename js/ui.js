/*
 * Map-independent DOM helpers. External text must enter through nodes or
 * textContent, never HTML interpolation.
 */

/*
 * A phone: a screen at most 640px wide. Match the query in style.css.
 */
export const PHONE = window.matchMedia("(max-width: 640px)");

export const el = (id) => document.getElementById(id);

/** The width a classic scrollbar takes from `node`; 0 where scrollbars overlay the content. */
export const scrollbarWidth = (node) => Math.max(0, (node?.offsetWidth ?? 0) - (node?.clientWidth ?? 0));

/**
 * Make the page inert around `keep`, for a pane that covers it: each child of
 * the body that holds none of `keep`, except the scripts and the notice, which
 * stays live. Returns the function that undoes it. Elements that were inert
 * already stay so.
 */
export function inertAround(...keep) {
  const nodes = /** @type {HTMLElement[]} */ ([...document.body.children]).filter(
    (node) => !keep.some((kept) => node.contains(kept)) && !node.matches("script, .notice") && !node.inert,
  );
  for (const node of nodes) node.inert = true;
  return () => {
    for (const node of nodes) node.inert = false;
  };
}

/* A dialog opens as a modal, or by its attribute where showModal is missing. */
export const isDialogOpen = (dialog) => dialog.open || dialog.hasAttribute("open");
export function openDialog(dialog) {
  if (typeof dialog.showModal !== "function") dialog.setAttribute("open", "");
  else if (!dialog.open) dialog.showModal();
}
export function closeDialog(dialog) {
  if (typeof dialog.close === "function" && dialog.open) dialog.close();
  else dialog.removeAttribute("open");
}

/*
 * Append children as nodes or text. Set known DOM properties directly and other
 * keys as attributes. `style` takes an object of CSSOM properties. A string
 * throws, because the CSP blocks style attributes.
 */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined) continue;
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "style") {
      if (typeof value !== "object") throw new TypeError("h() takes style as an object of CSSOM properties");
      Object.assign(node.style, value);
    } else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

/**
 * Call `fn` once `node`'s CSS animation ends, or is cancelled, as when the
 * node is hidden partway; at once when it has none.
 */
export function afterAnimation(node, fn) {
  const { animationName } = window.getComputedStyle(node);
  if (!animationName || animationName === "none") {
    fn();
    return;
  }
  const done = () => {
    node.removeEventListener("animationend", done);
    node.removeEventListener("animationcancel", done);
    fn();
  };
  node.addEventListener("animationend", done);
  node.addEventListener("animationcancel", done);
}

/** `items` without the empty ones, with `separator` between them, for a node's children. */
export const joined = (items, separator) =>
  items.filter(Boolean).flatMap((item, i) => (i ? [separator, item] : [item]));

/* A link out of the explorer: the icon says it opens a new tab, and stays on the line of the link's last word. */
export function externalLink(href, text) {
  const words = String(text);
  const cut = words.lastIndexOf(" ") + 1;
  const tail = h("span", { class: "nowrap" }, words.slice(cut), icon("external-link"));
  return h(
    "a",
    { class: "external", href, target: "_blank", rel: "noopener noreferrer", title: "Opens in a new tab" },
    words.slice(0, cut),
    tail,
  );
}

const SVG_NS = "http://www.w3.org/2000/svg";
/* Lucide's sprite holds every icon as a symbol named like the icon. */
const ICON_SPRITE = "node_modules/lucide-static/sprite.svg";

/** An SVG element with attributes, and children as nodes or text; null and undefined are skipped. */
export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

/** An inline SVG for any lucide-static icon name, drawn in the current text color. */
export function icon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `${ICON_SPRITE}#${name}`);
  svg.append(use);
  return svg;
}

/**
 * The page's buttons, built in one place: a button of `className` holding
 * `children`, which calls `onClick` on a press. `label` names it when its
 * children are an icon or a sign; with `tip`, the label is its tooltip too,
 * as on the map's controls. Other `props` go to h().
 *
 * @param {string} className
 * @param {{label?: string, tip?: boolean, onClick?: (event: MouseEvent) => void, [prop: string]: any}} [options]
 * @param {...any} children
 */
export function makeButton(className, { label, tip = false, onClick, ...props } = {}, ...children) {
  const node = h(
    "button",
    { type: "button", class: className, "aria-label": label, title: tip ? label : null, ...props },
    ...children,
  );
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

/**
 * A round button that shows the Lucide icon `glyph`, named `label`.
 * `className` places and colours it in style.css; the options are makeButton's.
 *
 * @param {string} glyph
 * @param {string} label
 * @param {string} [className]
 * @param {Parameters<typeof makeButton>[1]} [options]
 */
export const iconButton = (glyph, label, className = "", options = {}) =>
  makeButton(`icon-button ${className}`.trim(), { label, ...options }, icon(glyph));

/**
 * The round ✕ that closes a surface. `className` places and colours it in
 * style.css; `tour` names it for the tour's ring.
 *
 * @param {{className?: string, label?: string, tour?: string}} [options]
 */
export const closeButton = ({ className = "", label = "Close", tour } = {}) =>
  iconButton("x", label, className, { dataset: tour ? { tour } : null });

/** Write `text` to the clipboard; resolves true when it worked, false when the browser refused. */
export async function copyText(text) {
  try {
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The page's one copy button: a muted copy icon that copies `text`, named
 * `name`, such as "Copy GLIMS ID: G008032E46504N", for the panels, the place
 * pin's card and Use this data. `onCopy(text, button)` copies it and says so
 * beside the button.
 */
export function copyButton(text, name, onCopy) {
  const node = makeButton(
    "copy-value",
    { label: name, title: "Copy", onClick: () => onCopy?.(text, node) },
    icon("copy"),
  );
  return node;
}

/**
 * A row of tabs: a role=tablist whose one selected tab is the only Tab stop,
 * with the arrow keys, Home and End moving between them. `onPick(id, focus)`
 * hears the reader choose a tab, by click (`focus` false) or by key (true);
 * the caller selects it with `select`, and shows its panel.
 *
 * @param {{id: string, label: string}[]} items
 * @param {{prefix: string, label?: string, controls: (id: string) => string, onPick: (id: string, focus: boolean) => void}} options
 */
export function tablist(items, { prefix, label, controls, onPick }) {
  const node = h("div", { class: "tabs", role: "tablist", "aria-label": label });
  const tabs = Object.fromEntries(
    items.map((item) => [
      item.id,
      h(
        "button",
        {
          type: "button",
          class: "tab",
          role: "tab",
          id: `${prefix}-tab-${item.id}`,
          "aria-controls": controls(item.id),
        },
        item.label,
      ),
    ]),
  );
  node.append(...Object.values(tabs));
  let current = items[0].id;

  /** Mark `id` selected, and focus it when asked. */
  function select(id, focus = false) {
    current = id;
    for (const item of items) {
      const on = item.id === id;
      tabs[item.id].setAttribute("aria-selected", String(on));
      tabs[item.id].tabIndex = on ? 0 : -1;
    }
    if (focus) tabs[id].focus();
  }

  node.addEventListener("click", (event) => {
    const item = items.find((t) => tabs[t.id].contains(/** @type {Node} */ (event.target)));
    if (item) onPick(item.id, false);
  });
  node.addEventListener("keydown", (event) => {
    const at = items.findIndex((t) => t.id === current);
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onPick(items[(next + items.length) % items.length].id, true);
  });
  return { node, tabs, select };
}

/**
 * The open and close of a surface that covers the page: a modal dialog, or a
 * pane. `show()` and `hide()` do the surface's own work and `isOpen()` reads
 * it. `open()` remembers the opener, the focus at the time unless given one,
 * and `close()` focuses it again; `close({ refocus: false })` leaves focus to
 * the caller. `onToggle(open)` hears each real change, after it happens.
 *
 * Escape on any of `nodes`, and a dialog's own cancel, run `onEscape`, which
 * is `close` unless given. With `backdrop`, a click outside a dialog's box,
 * that also started there, closes it.
 *
 * @param {{nodes: HTMLElement[], isOpen: () => boolean, show: () => void, hide: () => void,
 *   onToggle?: (open: boolean) => void, onEscape?: () => void, backdrop?: boolean}} options
 */
export function modal({ nodes, isOpen, show, hide, onToggle, onEscape, backdrop = false }) {
  /** @type {Element | null} */
  let opener = null;
  const api = {
    isOpen,
    /** @param {Element | null} [from] */
    open(from = document.activeElement) {
      if (isOpen()) return;
      opener = from;
      show();
      onToggle?.(true);
    },
    close({ refocus = true } = {}) {
      if (!isOpen()) return;
      hide();
      onToggle?.(false);
      const back = opener;
      opener = null;
      if (refocus && back?.isConnected) /** @type {HTMLElement} */ (back).focus?.();
    },
  };
  const onEscapeKey = () => (onEscape ?? api.close)();
  for (const node of nodes) {
    node.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !isOpen()) return;
      event.preventDefault();
      onEscapeKey();
    });
    if (node.tagName !== "DIALOG") continue;
    /* The browser's own Escape closes a modal dialog without the bookkeeping. */
    node.addEventListener("cancel", (event) => {
      event.preventDefault();
      onEscapeKey();
    });
    if (!backdrop) continue;
    /* The dialog's padding is the dialog too: only a point outside its box is the backdrop. */
    const outside = (/** @type {MouseEvent} */ event) => {
      const box = node.getBoundingClientRect();
      return (
        event.target === node &&
        (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
      );
    };
    let pressedOutside = false;
    node.addEventListener("pointerdown", (event) => {
      pressedOutside = outside(event);
    });
    node.addEventListener("click", (event) => {
      if (pressedOutside && outside(event)) api.close();
      pressedOutside = false;
    });
  }
  return api;
}

/**
 * modal() for one `<dialog>`, which it opens and closes as a modal dialog.
 * The other options are modal()'s.
 *
 * @param {HTMLDialogElement} dialog
 * @param {{onToggle?: (open: boolean) => void, onEscape?: () => void, backdrop?: boolean}} [options]
 */
export const dialogModal = (dialog, options = {}) =>
  modal({
    nodes: [dialog],
    isOpen: () => isDialogOpen(dialog),
    show: () => openDialog(dialog),
    hide: () => closeDialog(dialog),
    ...options,
  });

/* The gap between a bubble and what it points at, room for its arrow, in px. */
const BUBBLE_GAP = 8;
/* A bubble keeps this far inside its room's edges, in px. */
const BUBBLE_EDGE = 8;
/* The arrow keeps this far from the bubble's sides, clear of its rounded corners. */
const ARROW_INSET = 12;

const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

/**
 * Where a box of `size` goes beside `target` inside `room`, as `{top, left,
 * side}`, for the tour's card and the bubbles: on the first of `sides`
 * ("above", "below", "left" or "right") where it lies wholly `margin` inside
 * the room, `gap` off the target and centred on it along the other axis; else
 * on the first side. Either way it is kept inside the room's margin.
 *
 * @param {{left: number, top: number, right: number, bottom: number, width: number, height: number}} target
 * @param {{width: number, height: number}} size
 * @param {{left: number, top: number, right: number, bottom: number}} room
 * @param {string[]} sides
 * @param {{gap: number, margin: number}} spacing
 */
export function placeBeside(target, size, room, sides, { gap, margin }) {
  const [minTop, maxTop] = [room.top + margin, room.bottom - margin - size.height];
  const [minLeft, maxLeft] = [room.left + margin, room.right - margin - size.width];
  const centreLeft = clamp(target.left + target.width / 2 - size.width / 2, minLeft, maxLeft);
  const centreTop = clamp(target.top + target.height / 2 - size.height / 2, minTop, maxTop);
  const at = {
    below: { top: target.bottom + gap, left: centreLeft },
    above: { top: target.top - gap - size.height, left: centreLeft },
    right: { top: centreTop, left: target.right + gap },
    left: { top: centreTop, left: target.left - gap - size.width },
  };
  const inside = ({ top, left }) => top >= minTop && top <= maxTop && left >= minLeft && left <= maxLeft;
  const side = sides.find((s) => inside(at[s])) ?? sides[0];
  return { top: clamp(at[side].top, minTop, maxTop), left: clamp(at[side].left, minLeft, maxLeft), side };
}

/**
 * Place `bubble`, a .bubble from style.css, beside `target` on its `prefer`
 * side, "above" or "below", or on the other where `room` has no space there,
 * as placeBeside has it, on whole pixels so its text and edges stay sharp;
 * its arrow points at the target's middle. The rects are the viewport's;
 * `bubble` is set against its containing block.
 *
 * @param {HTMLElement} bubble
 * @param {{left: number, right: number, top: number, bottom: number}} room
 */
export function placeBubble(bubble, target, room, prefer = "below") {
  bubble.style.left = "0px";
  bubble.style.top = "0px";
  const origin = bubble.getBoundingClientRect();
  const at = target.getBoundingClientRect();
  const sides = prefer === "above" ? ["above", "below"] : ["below", "above"];
  const spot = placeBeside(at, origin, room, sides, { gap: BUBBLE_GAP, margin: BUBBLE_EDGE });
  const [left, top] = [Math.round(spot.left), Math.round(spot.top)];
  bubble.style.left = `${left - origin.left}px`;
  bubble.style.top = `${top - origin.top}px`;
  bubble.dataset.side = spot.side;
  const arrow = clamp(at.left + at.width / 2 - left, ARROW_INSET, origin.width - ARROW_INSET);
  bubble.style.setProperty("--arrow-x", `${arrow}px`);
}

/**
 * A row of slides that scrolls sideways in `track`, as the photo strip's and
 * the image viewer's: `slides()` lists them in order, and `align` says where
 * one rests when it is current, its "center" on the track's or its "start" on
 * the track's left edge. A scroll makes the slide resting nearest that spot
 * current, which `onCurrent(index)` hears; on a smooth `scrollTo`, it hears
 * only the slide it heads to, until the scroll ends or the person takes over.
 *
 * @param {HTMLElement} track
 * @param {{slides: () => HTMLElement[], align?: "center" | "start", onCurrent: (index: number) => void}} options
 */
export function scrollTrack(track, { slides, align = "start", onCurrent }) {
  /* The slide a smooth scroll heads to: the counts and arrows would flip back and forth over the ones it passes. */
  let aiming = null;
  const restAt = (slide) =>
    align === "center" ? slide.offsetLeft + slide.offsetWidth / 2 - track.clientWidth / 2 : slide.offsetLeft;
  track.addEventListener(
    "scroll",
    () => {
      const list = slides();
      if (!track.clientWidth || !list.length) return;
      let best = 0;
      let distance = Infinity;
      list.forEach((slide, i) => {
        const d = Math.abs(restAt(slide) - track.scrollLeft);
        if (d < distance) [best, distance] = [i, d];
      });
      if (aiming === null) onCurrent(best);
      else if (best === aiming) aiming = null;
    },
    { passive: true },
  );
  /* The scroll ended, or the person took over: the scroll chooses again. */
  for (const type of ["scrollend", "pointerdown", "touchstart", "wheel"]) {
    track.addEventListener(type, () => (aiming = null), { passive: true });
  }
  return {
    /** Scroll slide `i` to where it rests, smoothly or at once. */
    scrollTo(i, { smooth = false } = {}) {
      const slide = slides()[i];
      if (!slide) return;
      aiming = smooth ? i : null;
      const left = restAt(slide);
      if (typeof track.scrollTo === "function") track.scrollTo({ left, behavior: smooth ? "smooth" : "instant" });
      else track.scrollLeft = left;
    },
  };
}

/** The nearest ancestor of `node` that scrolls up and down, whether it has more to show or not; or null. */
export function scrollerOf(node) {
  for (let at = node.parentElement; at; at = at.parentElement) {
    if (["auto", "scroll"].includes(window.getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/**
 * The box a bubble beside `node` keeps inside: the visible part of the panel
 * that scrolls it, short of its scrollbar, so it stays over the sidebar and
 * off the map; with no such panel, the window.
 */
export function roomOf(node) {
  const at = scrollerOf(node);
  if (!at) return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  const box = at.getBoundingClientRect();
  const left = box.left + at.clientLeft;
  const top = box.top + at.clientTop;
  return { left, top, right: left + at.clientWidth, bottom: top + at.clientHeight };
}

/** A flick that ends a scroll the page makes carries it on for its speed times this, in ms. */
export const GLIDE_MS = 300;
/* Slower flicks, in px/ms, stop where they are. */
const GLIDE_MIN = 0.1;
/** Movement in px before a gesture counts as vertical or horizontal. */
export const LOCK_PX = 8;
/* A drag's speed is measured over this many ms before its release. */
const SPEED_MS = 100;

/** The gesture's axis once it has moved LOCK_PX, before that null. */
export function lockAxis(dx, dy) {
  if (Math.hypot(dx, dy) < LOCK_PX) return null;
  return Math.abs(dy) > Math.abs(dx) ? "y" : "x";
}

/**
 * A drag's recent positions along y. `speed(time)` is its speed at a release
 * at `time` in px/ms, positive upward. Samples at one instant, which coalesced
 * moves can send, count as 1 ms apart, so they read as a fast flick that
 * scrolls. A finger held still sends no moves, so after a pause it is 0.
 */
export function dragSpeed() {
  const samples = [];
  return {
    add(y, time) {
      samples.push({ y, time });
      while (samples.length > 2 && time - samples[0].time > SPEED_MS) samples.shift();
    },
    speed(time) {
      const last = samples.at(-1);
      const first = samples.find((sample) => time - sample.time <= SPEED_MS) ?? last;
      return last ? (first.y - last.y) / (last.time - first.time || 1) : 0;
    },
  };
}

/** Carry on a scroll of `scroller` that a flick at `velocity` px/ms ended, positive downward through the content. */
export function glide(scroller, velocity) {
  if (Math.abs(velocity) > GLIDE_MIN) scroller.scrollBy?.({ top: velocity * GLIDE_MS, behavior: "smooth" });
}

/**
 * What `button` discloses, its open state kept in one place. `set(open)`
 * shows or hides it through `show(open)` and sets the button's aria-expanded.
 * While it is open, Escape in `keys` closes it and takes the key from the
 * page, so the tour does not end on it too, and gives the button the focus
 * when the key came from `inside`; unless `closeOnPress` is false, a press on
 * the page that is not `inside` closes it. `escapeIf()` can turn Escape down.
 * The page listens only while it is open, so a control that is redrawn leaves
 * no listener behind.
 *
 * @param {HTMLElement} button
 * @param {{show: (open: boolean) => void, inside: (node: Node | null) => boolean, keys?: EventTarget,
 *   closeOnPress?: boolean, escapeIf?: () => boolean}} options
 */
export function disclosure(button, { show, inside, keys = document, closeOnPress = true, escapeIf = () => true }) {
  let open = false;
  const onPress = (event) => {
    if (!inside(event.target)) set(false);
  };
  const onKey = (event) => {
    if (event.key !== "Escape" || !escapeIf()) return;
    event.preventDefault();
    /* The button takes the focus first: a control that opens on focus inside it stays closed. */
    if (inside(event.target)) button.focus();
    set(false);
  };
  function set(next) {
    if (next === open) return;
    open = next;
    button.setAttribute("aria-expanded", String(open));
    show(open);
    const listen = open ? "addEventListener" : "removeEventListener";
    if (closeOnPress) document[listen]("pointerdown", onPress, true);
    keys[listen]("keydown", onKey);
  }
  /* It starts closed. */
  button.setAttribute("aria-expanded", "false");
  show(false);
  return { set, toggle: () => set(!open), isOpen: () => open };
}

/* The open popover, so opening another closes it: the page has one open at a time. */
let openPopover = null;

/**
 * A popover that `button` toggles, holding `children`: a bubble, as the place
 * pin's card is. It opens below the button, or above when there is no room,
 * within the width of the panel that holds the button. Insert it beside the
 * button: it sits in the panel's content, so a scroll moves it with the
 * button, as the browser scrolls the rest, with no script to follow. A press
 * elsewhere or Escape closes it, as disclosure has it.
 */
export function popover(button, className, ...children) {
  const node = h("div", { class: `bubble popover ${className}`, hidden: true }, ...children);
  const place = () => placeBubble(node, button, roomOf(button));
  /* Set once disclosure returns; its first show(false) comes before. */
  let state = null;
  state = disclosure(button, {
    inside: (target) => node.contains(target) || button.contains(target),
    show(open) {
      node.hidden = !open;
      if (open) {
        if (openPopover !== state) openPopover?.set(false);
        openPopover = state;
        place();
        window.addEventListener("resize", place);
      } else {
        if (openPopover === state) openPopover = null;
        window.removeEventListener("resize", place);
      }
    },
  });
  button.addEventListener("click", state.toggle);
  return node;
}
