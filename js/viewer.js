/*
 * The image viewer: a modal dialog that shows the strip's images whole, one
 * at a time. Each image's large file and credit are fetched only when it is
 * shown, once. The credit and ‹ n / N › sit in one dock fixed under the
 * images and ✕ in the corner, so no control moves from image to image. Swipe,
 * the arrow keys or the arrows (desktop only) move between images; Escape, ✕
 * and, on the desktop, a click outside the image close it.
 */

import {
  afterAnimation,
  closeDialog,
  h,
  icon,
  isDialogOpen,
  modal,
  openDialog,
  PHONE,
  closeButton as roundClose,
} from "./ui.js";

/**
 * @typedef {object} ViewerItem
 * @property {string} alt
 * @property {string} [thumb]  shown until the large file arrives
 * @property {number} [ratio]  width / height, when known before anything loads: a placeholder of that shape shows meanwhile
 * @property {() => Promise<string | null> | string | null} large
 * @property {() => Node} credit
 */

let dialog = null;
let track = null;
let prev = null;
let next = null;
let closeButton = null;
let credit = null;
let controls = null;
let count = null;
/* Tells a screen reader what the shown image is, and its place, as it changes. */
let status = null;
/* The phone's background, behind the track so a swipe does not move it: blurred pictures, each fading in over the last. */
let backdrops = null;
/* The slide an arrow's smooth scroll is heading to: until it gets there, the scroll does not choose the current image. */
let aiming = null;
/** The open viewer: { items, slides, srcs, credits, blurs, wanted, index, loaded, onClose, returnFocus }. */
let state = null;

const isOpen = () => Boolean(dialog && isDialogOpen(dialog));

/* Who hears the viewer open and close: the tour. */
const toggleListeners = new Set();

/** Hear the viewer open (`fn(true)`) and close (`fn(false)`), by any route. */
export function onViewerToggle(fn) {
  toggleListeners.add(fn);
}

/* Escape, the dialog's cancel and the listeners' bookkeeping; close() returns focus itself. */
/** @type {ReturnType<typeof modal> | null} */
let surface = null;
const show = () => surface?.open(null);
const hide = () => surface?.close({ refocus: false });

/*
 * Close, then let the caller show the image closed on, then focus it without
 * scrolling: the browser's own focus restore and a scrolling focus would both
 * bring back the image that opened the viewer.
 */
function close() {
  if (!state) return;
  const { index, onClose, returnFocus } = state;
  state = null;
  hide();
  onClose?.(index);
  const target = typeof returnFocus === "function" ? returnFocus(index) : returnFocus;
  target?.focus({ preventScroll: true });
}

/** Fill slide `i` the first time it is shown: its stand-in, its large file and its credit. */
function load(i) {
  const mine = state;
  if (mine.loaded.has(i)) return;
  mine.loaded.add(i);
  const item = mine.items[i];
  const { img } = mine.slides[i];
  const setSrc = (src) => {
    img.src = src;
    mine.srcs[i] = src;
    if (mine.index === i) backdrop(i);
  };
  if (item.thumb) setSrc(item.thumb);
  mine.credits[i] = item.credit();
  let answer;
  try {
    answer = item.large();
  } catch {
    return;
  }
  Promise.resolve(answer)
    .then((url) => {
      if (url && state === mine) setSrc(url);
    })
    .catch(() => {});
}

/* How many pixels tall the blur keeps of a picture: so few that only its colours remain. */
const BLUR_ROWS = 5;
/* How many pixels tall the drawn background is: style.css stretches it the rest of the way, smoothly from this size. */
const BACKDROP_ROWS = BLUR_ROWS * 32;
/* Dark enough that white text reads over an all-white glacier: white comes out #666, 5.7:1. */
export const BACKDROP_BRIGHTNESS = 0.4;

/**
 * Draw `src` so blurred that only its colours remain, darkened, on a canvas
 * of the picture's shape, which style.css crops to cover the viewer: halving
 * the picture down to BLUR_ROWS tall averages every pixel of it, and
 * doubling it back up to BACKDROP_ROWS bends the colours into smooth
 * gradients. It is drawn once, as fixed pixels: a CSS filter is drawn again
 * whenever the browser repaints the layer, as it fades and the track
 * scrolls, and need not come out the same: on a phone the background
 * lightened mid-swipe and darkened as it came to rest. A canvas without
 * filters leaves out the saturation. Resolves with null when the picture
 * fails.
 *
 * @param {string} src
 * @returns {Promise<HTMLCanvasElement | null>}
 */
async function blur(src) {
  try {
    const picture = h("img", { src });
    await picture.decode();
    const { naturalWidth: width, naturalHeight: height } = picture;
    const draw = (rows, from, filter = "none") => {
      const to = h("canvas", { width: Math.max(1, Math.round((rows * width) / height)), height: rows });
      const ctx = to.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.filter = filter;
      ctx.drawImage(from, 0, 0, to.width, to.height);
      return to;
    };
    let rows = BLUR_ROWS;
    while (rows * 2 <= Math.min(height, 256)) rows *= 2;
    let drawn = draw(rows, picture, "saturate(1.5)");
    while (rows > BLUR_ROWS) {
      rows /= 2;
      drawn = draw(rows, drawn);
    }
    while (rows < BACKDROP_ROWS) {
      rows *= 2;
      drawn = draw(rows, drawn);
    }
    const ctx = drawn.getContext("2d");
    const grey = Math.round(255 * BACKDROP_BRIGHTNESS);
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = `rgb(${grey} ${grey} ${grey})`;
    ctx.fillRect(0, 0, drawn.width, drawn.height);
    return drawn;
  } catch {
    return null;
  }
}

/*
 * On the phone, fade the background to slide `i`'s colours, drawn from the
 * first file the slide has, its thumbnail or its large file: blurred this
 * far, either looks the same, so a later file changes nothing. The shown
 * colours stay until the picture is drawn. The desktop shows no background:
 * crossing to the phone draws it.
 */
function backdrop(i) {
  const mine = state;
  const src = mine.srcs[i];
  if (!src || !PHONE.matches || mine.wanted === i) return;
  mine.wanted = i;
  mine.blurs[i] ??= blur(src);
  const drawn = mine.blurs[i];
  drawn.then((picture) => {
    if (state !== mine) return;
    if (!picture) {
      /* A later file may draw where this one failed: now, if the slide has one already. */
      if (mine.blurs[i] === drawn) mine.blurs[i] = undefined;
      if (mine.wanted !== i) return;
      mine.wanted = null;
      if (mine.index === i && mine.srcs[i] !== src) backdrop(i);
      return;
    }
    if (mine.wanted === i) reveal(picture);
  });
}

/*
 * Lay a copy of `picture` over the background, where it fades in (style.css);
 * then the layers under it go. A layer that comes while another still fades
 * in lies over it, and only the layer under both goes at once.
 */
function reveal(picture) {
  const layer = h("canvas", { class: "viewer-backdrop", width: picture.width, height: picture.height });
  layer.getContext("2d")?.drawImage(picture, 0, 0);
  for (const old of [...backdrops.children].slice(0, -1)) old.remove();
  backdrops.append(layer);
  afterAnimation(layer, () => {
    if (layer.isConnected) while (layer.previousElementSibling) layer.previousElementSibling.remove();
  });
}

function scrollTo(i, smooth) {
  const { figure } = state.slides[i];
  const left = figure.offsetLeft;
  if (typeof track.scrollTo === "function") track.scrollTo({ left, behavior: smooth ? "smooth" : "instant" });
  else track.scrollLeft = left;
}

/** Make image `i` the current one; `scroll` moves the track there too. */
function go(i, { scroll = true, smooth = false } = {}) {
  if (!state) return;
  const index = Math.max(0, Math.min(state.items.length - 1, i));
  state.index = index;
  for (const [j, { figure }] of state.slides.entries()) figure.classList.toggle("current", j === index);
  /* Disabled, not hidden, at the ends: the controls keep their places. */
  const focused = document.activeElement;
  prev.disabled = index === 0;
  next.disabled = index === state.items.length - 1;
  /* A disabled arrow would drop focus to the page: hand it to the other arrow, or ✕. */
  if (focused === next && next.disabled) (prev.disabled ? closeButton : prev).focus();
  else if (focused === prev && prev.disabled) (next.disabled ? closeButton : next).focus();
  count.textContent = `${index + 1} / ${state.items.length}`;
  const { alt } = state.items[index];
  status.textContent = state.items.length > 1 ? `${alt}, image ${index + 1} of ${state.items.length}` : alt;
  load(index);
  /* The neighbours' thumbnails are already loaded by the strip: show them, so a swipe never reveals an empty slide. */
  for (const j of [index - 1, index + 1]) {
    const img = state.slides[j]?.img;
    if (img && !img.getAttribute("src") && state.items[j].thumb) img.src = state.items[j].thumb;
  }
  credit.replaceChildren(state.credits[index]);
  backdrop(index);
  aiming = scroll && smooth ? index : null;
  if (scroll) scrollTo(index, smooth);
}

function build() {
  closeButton = roundClose({ className: "viewer-close", tour: "viewer-close" });
  /* Not a Tab stop: Chromium would otherwise focus the scroller and ring the whole screen. */
  track = h("div", { class: "viewer-track", tabindex: "-1" });
  prev = h(
    "button",
    { type: "button", class: "icon-button viewer-prev", "aria-label": "Previous image" },
    icon("chevron-left"),
  );
  next = h(
    "button",
    { type: "button", class: "icon-button viewer-next", "aria-label": "Next image" },
    icon("chevron-right"),
  );
  credit = h("div", { class: "viewer-credit" });
  count = h("span", { class: "viewer-count", "aria-hidden": "true" });
  status = h("span", { class: "viewer-status visually-hidden", "aria-live": "polite" });
  controls = h("div", { class: "viewer-controls" }, prev, count, next);
  const dock = h("div", { class: "viewer-dock" }, credit, controls, status);
  backdrops = h("div", { class: "viewer-backdrops", "aria-hidden": "true" });
  dialog = h("dialog", { class: "viewer", "aria-label": "Images" }, backdrops, track, dock, closeButton);
  document.body.append(dialog);
  const node = dialog;
  surface = modal({
    nodes: [node],
    isOpen: () => isDialogOpen(node),
    show: () => openDialog(node),
    hide: () => closeDialog(node),
    onToggle: (open) => {
      for (const fn of toggleListeners) fn(open);
    },
    onEscape: close,
  });

  /* On the desktop, a click around the image closes, as on the page behind it. The phone swipes there. */
  track.addEventListener("click", (event) => {
    if (!state || PHONE.matches) return;
    if (event.target.closest(".viewer-image")) return;
    close();
  });

  closeButton.addEventListener("click", close);
  /*
   * An arrow or arrow key cuts to the next image on the desktop: across a
   * large screen a scroll takes long and only distracts. On the phone, where
   * the images swipe, it scrolls as a swipe would. The next step starts from
   * state.index, which is already the target of a scroll still on its way.
   */
  const step = (by) => go(state.index + by, { smooth: PHONE.matches });
  prev.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  dialog.addEventListener("keydown", (event) => {
    if (!state || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? -1 : 1);
  });
  /* A swipe moves the track; the slide that starts nearest its left edge becomes current, whatever the gap between slides. */
  track.addEventListener(
    "scroll",
    () => {
      if (!state || !track.clientWidth) return;
      let best = 0;
      let distance = Infinity;
      state.slides.forEach(({ figure }, i) => {
        const d = Math.abs(figure.offsetLeft - track.scrollLeft);
        if (d < distance) [best, distance] = [i, d];
      });
      /* On an arrow's way, the slides it passes are not current: the counter and credit would flip back and forth. */
      if (aiming !== null) {
        if (best === aiming) aiming = null;
        return;
      }
      if (best !== state.index) go(best, { scroll: false });
    },
    { passive: true },
  );
  /* The scroll ended, or the person took over: the scroll chooses again. */
  for (const type of ["scrollend", "pointerdown", "touchstart", "wheel"]) {
    track.addEventListener(type, () => (aiming = null), { passive: true });
  }
  /* The layouts size the slides alike, but the viewport changed: centre the current one again. The phone shows its background. */
  PHONE.addEventListener("change", () => {
    if (!state) return;
    scrollTo(state.index, false);
    backdrop(state.index);
  });
}

/**
 * Opens the viewer on `items` at `index`. `onClose(index)` hears the image it
 * closed on; focus then goes to `returnFocus`, an element or a function of
 * that index.
 *
 * @param {ViewerItem[]} items
 * @param {number} index
 * @param {{onClose?: (index: number) => void, returnFocus?: HTMLElement | ((index: number) => HTMLElement | null | undefined)}} [options]
 */
export function openViewer(items, index, { onClose, returnFocus } = {}) {
  if (!items.length) return;
  if (!dialog) build();
  if (isOpen()) hide();
  const slides = items.map((item) => {
    const img = h("img", { class: "viewer-image", alt: item.alt });
    const stage = h("div", { class: "viewer-stage" }, img);
    /*
     * The picture's shape, so style.css draws any file in it, the thumbnail
     * too, as large as fits: nothing jumps when the large one comes. A shape
     * known beforehand also draws a placeholder until the picture loads.
     */
    const shape = (ratio) => stage.style.setProperty("--ar", String(ratio));
    if (item.ratio) shape(item.ratio);
    img.addEventListener("load", () => {
      if (img.naturalWidth && img.naturalHeight) shape(img.naturalWidth / img.naturalHeight);
    });
    const figure = h("figure", { class: "viewer-slide" }, stage);
    return { figure, img };
  });
  backdrops.replaceChildren();
  aiming = null;
  controls.hidden = items.length < 2;
  track.replaceChildren(...slides.map((s) => s.figure));
  state = {
    items,
    slides,
    srcs: [],
    credits: [],
    blurs: [],
    wanted: null,
    index: 0,
    loaded: new Set(),
    onClose,
    returnFocus,
  };
  show();
  go(index);
  /* Focus starts on ✕, not on the dialog, which would ring the whole screen. */
  closeButton.focus();
}
