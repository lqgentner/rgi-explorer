/* The image viewer: opening at an image, loading its large file once, moving, closing. */

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { load, loadPage, settle } from "./helpers/browser.js";

const { document, window, setPhone } = await loadPage();
const { openViewer, BACKDROP_BRIGHTNESS } = await load("js/viewer.js");
const { h } = await load("js/ui.js");

const click = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
const key = (node, k) => node.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true }));
const dialog = () => document.querySelector("dialog.viewer");
const isOpen = () => Boolean(dialog()?.open || dialog()?.hasAttribute("open"));
const current = () => dialog().querySelector(".viewer-slide.current");
const count = () => dialog().querySelector(".viewer-dock .viewer-count").textContent;

/** Three fake items; `large` answers `answers[i]` and every call is recorded. */
function items(answers = ["https://big/0.jpg", "https://big/1.jpg", null]) {
  const calls = { large: [], credit: [] };
  const list = answers.map((answer, i) => ({
    alt: `Image ${i}`,
    thumb: i === 2 ? `https://thumb/${i}.jpg` : i === 0 ? undefined : `https://thumb/${i}.jpg`,
    large: () => {
      calls.large.push(i);
      return Promise.resolve(answer);
    },
    credit: () => {
      calls.credit.push(i);
      return h("div", {}, `credit ${i}`);
    },
  }));
  return { list, calls };
}

function closeIfOpen() {
  if (isOpen()) key(dialog(), "Escape");
}

test("the viewer opens at the given image with its counter", () => {
  const { list } = items();
  openViewer(list, 1, {});
  assert.ok(isOpen());
  assert.equal(dialog().parentElement, document.body);
  assert.equal(dialog().querySelectorAll(".viewer-slide").length, 3);
  assert.equal(count(), "2 / 3");
  closeIfOpen();
});

test("only the shown image asks for its large file, once", async () => {
  const { list, calls } = items();
  openViewer(list, 1, {});
  assert.deepEqual(calls.large, [1]);
  assert.deepEqual(calls.credit, [1]);
  key(dialog(), "ArrowRight");
  assert.deepEqual(calls.large, [1, 2]);
  key(dialog(), "ArrowLeft");
  assert.deepEqual(calls.large, [1, 2], "a slide loads once");
  await settle();
  closeIfOpen();
});

test("the large file replaces the thumbnail, a null keeps it, and no thumb waits empty", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { list } = items();
  list[0].large = () => gate;
  openViewer(list, 0, {});
  const first = dialog().querySelectorAll(".viewer-slide .viewer-image")[0];
  assert.equal(first.getAttribute("src"), null, "the imagery has no stand-in");
  release("https://big/0.jpg");
  await settle();
  assert.equal(first.getAttribute("src"), "https://big/0.jpg");
  key(dialog(), "ArrowRight");
  key(dialog(), "ArrowRight");
  const third = dialog().querySelectorAll(".viewer-slide .viewer-image")[2];
  assert.equal(third.getAttribute("src"), "https://thumb/2.jpg");
  await settle();
  assert.equal(third.getAttribute("src"), "https://thumb/2.jpg", "a null answer keeps the thumbnail");
  closeIfOpen();
});

test("Escape closes, reports the image and returns focus", () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const closed = [];
  const { list } = items();
  openViewer(list, 0, { onClose: (i) => closed.push(i), returnFocus: opener });
  key(dialog(), "ArrowRight");
  key(dialog(), "Escape");
  assert.equal(isOpen(), false);
  assert.deepEqual(closed, [1]);
  assert.equal(document.activeElement, opener);
});

test("the close button closes too", () => {
  const closed = [];
  const { list } = items();
  openViewer(list, 2, { onClose: (i) => closed.push(i) });
  const close = dialog().querySelector(".viewer-close");
  assert.ok(close.querySelector('use[href$="#x"]'));
  assert.equal(close.getAttribute("aria-label"), "Close");
  click(close);
  assert.equal(isOpen(), false);
  assert.deepEqual(closed, [2]);
});

test("the arrows carry Lucide's chevrons and stay in place at the ends: disabled, not hidden", () => {
  const { list } = items();
  openViewer(list, 0, {});
  const prev = dialog().querySelector(".viewer-prev");
  const next = dialog().querySelector(".viewer-next");
  assert.ok(prev.querySelector('use[href$="#chevron-left"]'));
  assert.ok(next.querySelector('use[href$="#chevron-right"]'));
  assert.equal(prev.hidden, false);
  assert.equal(prev.disabled, true);
  assert.equal(next.disabled, false);
  click(next);
  click(next);
  assert.equal(count(), "3 / 3");
  assert.equal(next.disabled, true);
  assert.equal(next.hidden, false);
  assert.equal(prev.disabled, false);
  closeIfOpen();
});

test("one image has no counter or arrows", () => {
  const { list } = items(["https://big/0.jpg"]);
  openViewer(list, 0, {});
  assert.equal(dialog().querySelector(".viewer-controls").hidden, true);
  closeIfOpen();
});

test("the credit and controls sit in one dock outside the images, the same for every image", () => {
  const { list } = items();
  openViewer(list, 0, {});
  const dock = dialog().querySelector(".viewer-dock");
  assert.equal(dialog().querySelector(".viewer-track").contains(dock), false);
  assert.equal(dock.querySelector(".viewer-credit").textContent, "credit 0");
  assert.equal(count(), "1 / 3");
  key(dialog(), "ArrowRight");
  assert.equal(dialog().querySelector(".viewer-dock"), dock);
  assert.equal(dock.querySelector(".viewer-credit").textContent, "credit 1");
  assert.equal(count(), "2 / 3");
  key(dialog(), "ArrowLeft");
  assert.equal(dock.querySelector(".viewer-credit").textContent, "credit 0", "a credit built once is shown again");
  closeIfOpen();
});

test("on the desktop a click outside the image closes the viewer; the image, the dock and the phone's background do not", () => {
  const { list } = items();
  openViewer(list, 1, {});
  click(current().querySelector(".viewer-image"));
  assert.ok(isOpen(), "a click on the image keeps it open");
  click(dialog().querySelector(".viewer-dock .viewer-credit"));
  assert.ok(isOpen(), "a click on the credit keeps it open");
  setPhone(true);
  try {
    click(current().querySelector(".viewer-stage"));
    assert.ok(isOpen(), "on the phone a tap between swipes does not close it");
  } finally {
    setPhone(false);
  }
  click(current().querySelector(".viewer-stage"));
  assert.equal(isOpen(), false, "on the desktop the area around the image closes it");
});

/*
 * On the phone, where the background shows. jsdom neither decodes pictures
 * nor draws on canvases: decode() here waits for the test to settle each
 * picture, 400 by 300 pixels, and getContext() hands out a context that
 * records what is filled. Everything is undone after test `t`.
 */
function fakeDrawing(t) {
  const decodes = new Map();
  const fills = [];
  const image = window.HTMLImageElement.prototype;
  image.decode = function () {
    return new Promise((resolve, reject) => decodes.set(this.getAttribute("src"), { resolve, reject }));
  };
  t.after(() => delete image.decode);
  t.mock.getter(image, "naturalWidth", () => 400);
  t.mock.getter(image, "naturalHeight", () => 300);
  t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => {
    const ctx = {
      drawImage() {},
      fillRect() {
        fills.push({ mode: ctx.globalCompositeOperation, style: ctx.fillStyle });
      },
    };
    return ctx;
  });
  setPhone(true);
  t.after(() => {
    closeIfOpen();
    setPhone(false);
  });
  return {
    fills,
    asked: (src) => decodes.has(src),
    async decoded(src, ok = true) {
      const pending = decodes.get(src);
      if (ok) pending.resolve();
      else pending.reject(new Error("broken"));
      await settle();
    },
  };
}

const backdropLayers = () => [...dialog().querySelectorAll(".viewer-backdrops canvas.viewer-backdrop")];

test("the phone's background lies outside the track, and follows the shown image once its blur is drawn, from its first file", async (t) => {
  const drawing = fakeDrawing(t);
  const { list } = items();
  openViewer(list, 1, {});
  const holder = dialog().querySelector(".viewer-backdrops");
  assert.equal(dialog().querySelector(".viewer-track").contains(holder), false, "a swipe does not move it");
  assert.equal(holder.getAttribute("aria-hidden"), "true");
  assert.equal(backdropLayers().length, 0, "nothing shows before the picture is drawn");
  await drawing.decoded("https://thumb/1.jpg");
  assert.equal(backdropLayers().length, 1, "the thumbnail's blur");
  assert.equal(
    drawing.asked("https://big/1.jpg"),
    false,
    "the large file draws no second blur: it would look the same",
  );
  const before = backdropLayers()[0];
  key(dialog(), "ArrowRight");
  assert.deepEqual(backdropLayers(), [before], "the previous colours stay until the next blur is drawn");
  await drawing.decoded("https://thumb/2.jpg");
  assert.equal(backdropLayers().length, 1, "without an animation to wait for, the layer under it goes at once");
  assert.notEqual(backdropLayers()[0], before, "the next image's colours");
  key(dialog(), "ArrowLeft");
  await settle();
  assert.equal(backdropLayers().length, 1);
  assert.notEqual(backdropLayers()[0], before, "each layer is a copy, drawn afresh from the blur kept for its image");
});

test("a picture that fails keeps the background, and the slide's large file may draw it instead", async (t) => {
  const drawing = fakeDrawing(t);
  const { list } = items();
  openViewer(list, 1, {});
  await drawing.decoded("https://thumb/1.jpg", false);
  assert.equal(backdropLayers().length, 0);
  assert.ok(drawing.asked("https://big/1.jpg"), "the large file tries");
  await drawing.decoded("https://big/1.jpg");
  assert.equal(backdropLayers().length, 1);
});

test("the desktop draws no background, and crossing to the phone draws it", async (t) => {
  const drawing = fakeDrawing(t);
  setPhone(false);
  const { list } = items();
  openViewer(list, 1, {});
  await settle();
  assert.equal(drawing.asked("https://thumb/1.jpg"), false);
  setPhone(true);
  await drawing.decoded("https://big/1.jpg");
  assert.equal(backdropLayers().length, 1, "from the file the slide shows by then");
});

test("the blur is darkened so white text reads over a white glacier, without a text shadow", async (t) => {
  const drawing = fakeDrawing(t);
  const { list } = items();
  openViewer(list, 1, {});
  await drawing.decoded("https://thumb/1.jpg");
  /* White at 0.4 is #666: white text on it has a contrast of about 5.7:1, past the 4.5:1 that WCAG asks. */
  const grey = Math.round(255 * BACKDROP_BRIGHTNESS);
  assert.ok(BACKDROP_BRIGHTNESS <= 0.4, `brightness ${BACKDROP_BRIGHTNESS}`);
  assert.deepEqual(drawing.fills, [{ mode: "multiply", style: `rgb(${grey} ${grey} ${grey})` }]);
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.viewer[\w-]*\s*{[^}]*text-shadow/, "no text shadow in the viewer");
});

test("on the phone each background fades in over the last, with no CSS filter to draw again while it does", () => {
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const phone = [...css.matchAll(/@media \(max-width: 640px\)\s*{([\s\S]*?)\n}/g)].map((m) => m[1]).join("\n");
  const rule = /\.viewer-backdrop\s*{([^}]*)}/.exec(phone)?.[1] ?? "";
  assert.match(rule, /animation:\s*fade-in\b/);
  assert.match(rule, /object-fit:\s*cover/, "the picture's shape, cropped to the viewer's");
  assert.doesNotMatch(rule, /filter/);
  assert.match(css, /@keyframes fade-in\s*{\s*from\s*{\s*opacity:\s*0;/);
});

test("on the desktop an arrow key cuts to the next image; on the phone it scrolls there", () => {
  const { list } = items(["https://big/0.jpg", "https://big/1.jpg", "https://big/2.jpg", "https://big/3.jpg"]);
  openViewer(list, 0, {});
  const track = dialog().querySelector(".viewer-track");
  const behaviours = [];
  track.scrollTo = ({ behavior }) => behaviours.push(behavior);
  key(dialog(), "ArrowRight");
  click(dialog().querySelector(".viewer-next"));
  assert.deepEqual(behaviours.splice(0), ["instant", "instant"]);
  setPhone(true);
  try {
    /* Crossing the breakpoint centres the slide again, at once. */
    behaviours.length = 0;
    key(dialog(), "ArrowLeft");
    assert.deepEqual(behaviours, ["smooth"]);
  } finally {
    setPhone(false);
  }
  delete track.scrollTo;
  closeIfOpen();
});

test("on the phone an arrow key's smooth scroll does not flip the counter back on its way, and a second press starts from its target", (t) => {
  const { list } = items(["https://big/0.jpg", "https://big/1.jpg", "https://big/2.jpg", "https://big/3.jpg"]);
  setPhone(true);
  t.after(() => setPhone(false));
  openViewer(list, 0, {});
  const track = dialog().querySelector(".viewer-track");
  const slides = [...track.querySelectorAll(".viewer-slide")];
  for (const [i, slide] of slides.entries())
    Object.defineProperty(slide, "offsetLeft", { configurable: true, get: () => i * 140 });
  Object.defineProperty(track, "clientWidth", { configurable: true, get: () => 100 });
  const scroll = (left) => {
    track.scrollLeft = left;
    track.dispatchEvent(new window.Event("scroll"));
  };
  key(dialog(), "ArrowRight");
  assert.equal(count(), "2 / 4");
  scroll(20);
  assert.equal(count(), "2 / 4", "the old slide is still nearest early in the scroll");
  assert.equal(dialog().querySelector(".viewer-prev").disabled, false);
  key(dialog(), "ArrowRight");
  assert.equal(count(), "3 / 4", "from the target, not from where the scroll is");
  scroll(160);
  assert.equal(count(), "3 / 4");
  scroll(280);
  assert.equal(count(), "3 / 4");
  /* Once there, or once the person takes over, the scroll leads again. */
  track.dispatchEvent(new window.Event("pointerdown"));
  scroll(0);
  assert.equal(count(), "1 / 4");
  closeIfOpen();
});

test("on the desktop the stand-in is drawn at the large file's size: the image takes its shape from what loads", () => {
  const { list } = items();
  openViewer(list, 1, {});
  const img = current().querySelector(".viewer-image");
  Object.defineProperty(img, "naturalWidth", { configurable: true, get: () => 640 });
  Object.defineProperty(img, "naturalHeight", { configurable: true, get: () => 427 });
  img.dispatchEvent(new window.Event("load"));
  const stage = current().querySelector(".viewer-stage");
  assert.ok(Math.abs(Number(stage.style.getPropertyValue("--ar")) - 640 / 427) < 1e-6);
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const rule = (sel) =>
    [...css.matchAll(new RegExp(`(^|\\n)\\s*${sel}\\s*{([^}]*)}`, "g"))].map((m) => m[2]).join("\n");
  assert.match(rule("\\.viewer-stage"), /container-type:\s*size/);
  assert.match(
    rule("\\.viewer-image"),
    /width:\s*min\(100cqw,\s*100cqh \* var\(--ar\)\)/,
    "as large as fits, whatever file is in it",
  );
  closeIfOpen();
});

test("the track is no Tab stop of its own, so no ring goes round the whole screen", () => {
  const { list } = items();
  openViewer(list, 0, {});
  assert.equal(dialog().querySelector(".viewer-track").getAttribute("tabindex"), "-1");
  closeIfOpen();
});

test("a screen reader hears what each image shows, and its place, as it changes", () => {
  const { list } = items();
  openViewer(list, 0, {});
  const status = dialog().querySelector(".viewer-status");
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.equal(status.textContent, "Image 0, image 1 of 3");
  key(dialog(), "ArrowRight");
  assert.equal(status.textContent, "Image 1, image 2 of 3");
  closeIfOpen();
  openViewer(items().list.slice(0, 1), 0, {});
  assert.equal(status.textContent, "Image 0", "one image has no place to tell");
  closeIfOpen();
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  assert.match(css, /\.visually-hidden\s*{[^}]*clip-path:\s*inset\(50%\)/);
  assert.ok(status.classList.contains("visually-hidden"));
});

test("the neighbours show their thumbnails at once, so a swipe never reveals an empty slide", () => {
  const { list, calls } = items(["https://big/0.jpg", "https://big/1.jpg", "https://big/2.jpg", "https://big/3.jpg"]);
  list[3].thumb = "https://thumb/3.jpg";
  openViewer(list, 2, {});
  const images = [...dialog().querySelectorAll(".viewer-slide .viewer-image")];
  assert.equal(images[1].getAttribute("src"), "https://thumb/1.jpg");
  assert.equal(images[3].getAttribute("src"), "https://thumb/3.jpg");
  assert.equal(images[0].getAttribute("src"), null, "not a neighbour, and with no thumbnail besides");
  assert.deepEqual(calls.large, [2], "the neighbours' large files still wait");
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.viewer-image:not\(\[src\]\)\s*{[^}]*visibility:\s*hidden/,
    "an image with nothing yet shows nothing",
  );
  closeIfOpen();
});

test("a swipe makes the slide nearest the track's left edge current, whatever the gap between slides", () => {
  const { list } = items(["https://big/0.jpg", "https://big/1.jpg", "https://big/2.jpg", "https://big/3.jpg"]);
  openViewer(list, 0, {});
  const track = dialog().querySelector(".viewer-track");
  const slides = [...track.querySelectorAll(".viewer-slide")];
  /* 100px slides with a 40px gap: slide i starts at 140 i. */
  for (const [i, slide] of slides.entries())
    Object.defineProperty(slide, "offsetLeft", { configurable: true, get: () => i * 140 });
  Object.defineProperty(track, "clientWidth", { configurable: true, get: () => 100 });
  track.scrollLeft = 280;
  track.dispatchEvent(new window.Event("scroll"));
  assert.equal(count(), "3 / 4", "280 is where slide 2 starts, though 280 / 100 rounds to 3");
  closeIfOpen();
});

test("on the phone the slides have a gap, so the blur shows between images while swiping", () => {
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const phone = [...css.matchAll(/@media \(max-width: 640px\)\s*{([\s\S]*?)\n}/g)].map((m) => m[1]).join("\n");
  assert.match(phone, /\.viewer-track\s*{[^}]*gap:\s*\d+px/);
});

test("the layer pane and the dialog share the light scrim, and the desktop viewer has the strong one", () => {
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const rule = (sel) =>
    [...css.matchAll(new RegExp(`(^|\\n)\\s*${sel}\\s*{([^}]*)}`, "g"))].map((m) => m[2]).join("\n");
  assert.match(css, /--scrim:\s*rgb\(20 35 43 \/ 40%\)/);
  assert.match(css, /--scrim-strong:\s*rgb\(20 35 43 \/ 80%\)/);
  assert.match(rule("\\.layers-scrim"), /background:\s*var\(--scrim\)/);
  assert.match(
    rule("dialog\\.modal::backdrop"),
    /background:\s*var\(--scrim\)/,
    "Use this data and the privacy note share it",
  );
  assert.match(rule("dialog\\.viewer"), /background:\s*var\(--scrim-strong\)/, "the full-screen dialog is the scrim");
  const phone = [...css.matchAll(/@media \(max-width: 640px\)\s*{([\s\S]*?)\n}/g)].map((m) => m[1]).join("\n");
  assert.match(phone, /\.viewer-backdrops\s*{[^}]*display:\s*block/, "and the phone's background over it");
});

test("crossing the breakpoint keeps the viewer open on the same image", () => {
  const { list } = items();
  openViewer(list, 2, {});
  setPhone(true);
  try {
    assert.ok(isOpen());
    assert.equal(count(), "3 / 3");
  } finally {
    setPhone(false);
    closeIfOpen();
  }
});

test("closing hands focus to returnFocus(index) without scrolling, after onClose", () => {
  const order = [];
  const target = document.createElement("button");
  document.body.append(target);
  const options = [];
  const real = target.focus.bind(target);
  target.focus = (opts) => {
    options.push(opts);
    order.push("focus");
    real(opts);
  };
  const { list } = items();
  openViewer(list, 0, { onClose: (i) => order.push(`close ${i}`), returnFocus: (i) => (i === 1 ? target : null) });
  key(dialog(), "ArrowRight");
  key(dialog(), "Escape");
  assert.deepEqual(order, ["close 1", "focus"]);
  assert.deepEqual(options, [{ preventScroll: true }]);
  assert.equal(document.activeElement, target);
});

test("an image of known shape has a placeholder of that shape at once, so a swipe to it never shows an empty slide", () => {
  const { list } = items(["https://big/0.jpg", "https://big/1.jpg", "https://big/2.jpg"]);
  list[0].ratio = 1.5;
  openViewer(list, 2, {});
  const stages = [...dialog().querySelectorAll(".viewer-stage")];
  assert.equal(stages[0].style.getPropertyValue("--ar"), "1.5", "set before the slide loads, two slides away");
  assert.equal(stages[1].style.getPropertyValue("--ar"), "", "a photo's shape comes from its picture");
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const before = /(^|\n)\.viewer-stage::before\s*{([^}]*)}/.exec(css)?.[2] ?? "";
  assert.match(before, /aspect-ratio:\s*var\(--ar\)/);
  assert.match(
    before,
    /width:\s*min\(100cqw,\s*100cqh \* var\(--ar\)\)/,
    "the image's own size, so the image covers it exactly",
  );
  assert.match(before, /background:/);
  assert.match(css, /\.viewer-image\s*{[^}]*grid-area:\s*1 \/ 1/);
  const phone = [...css.matchAll(/@media \(max-width: 640px\)\s*{([\s\S]*?)\n}/g)].map((m) => m[1]).join("\n");
  assert.doesNotMatch(
    phone,
    /\.viewer-image\s*{[^}]*width:\s*100%/,
    "the phone sizes its image as the desktop does, so the placeholder matches it",
  );
  closeIfOpen();
});
