/* The base map pictures follow the view once the map rests; the toggle previews stay fixed. */

import assert from "node:assert/strict";
import fs from "node:fs";
import test, { mock } from "node:test";

import { FakeMap, load, loadPage } from "./helpers/browser.js";

const { window, document } = await loadPage();
const { mountLayers } = await load("js/layers.js");

mock.timers.enable({ apis: ["setTimeout"] });

const BACKGROUNDS = { standard: "#f8f4f0", imagery: "#3c4043" };

function setup(base = "standard", standardPicture = async () => "data:image/jpeg;standard") {
  const root = document.createElement("div");
  const map = new FakeMap({ center: [0, 0], zoom: 11 });
  const api = mountLayers(root, {
    base,
    layers: new Set(),
    onBase() {},
    onToggle() {},
    map,
    standardPicture,
    backgrounds: BACKGROUNDS,
  });
  const rest = () => {
    map.fire("idle");
    mock.timers.tick(500);
  };
  return { root, map, rest, api, image: root.querySelector(".layers-thumb img") };
}

test("the toggle previews stay fixed when the map rests", () => {
  const { root, rest } = setup();
  const before = root.querySelector('.layer-toggle[data-name="intersects"] svg').outerHTML;
  root.firstElementChild.dispatchEvent(new window.Event("pointerenter"));
  rest();
  assert.equal(root.querySelector('.layer-toggle[data-name="intersects"] svg').outerHTML, before);
});

test("a move before the delay ends waits for the next rest", () => {
  const { map, image } = setup();
  map.fire("idle");
  mock.timers.tick(300);
  map.fire("movestart");
  mock.timers.tick(500);
  assert.doesNotMatch(image.dataset.want, /arcgisonline/);
});

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

test("the imagery thumbnail asks Esri for the view", async () => {
  const { image, rest } = setup();
  rest();
  await flush();
  assert.match(image.dataset.want, /^https:\/\/server\.arcgisonline\.com\/.*\/export\?bbox=/);
  assert.match(
    decodeURIComponent(image.getAttribute("src")),
    /^data:image\/svg\+xml,.*fill="#3c4043"/,
    "the plain background stays until the picture loads",
  );
});

test("the standard thumbnail shows the hidden map's picture of the view", async () => {
  const sizes = [];
  const { image, rest } = setup("imagery", async (px) => {
    sizes.push(px);
    return "data:image/jpeg;standard";
  });
  rest();
  await flush();
  assert.deepEqual(sizes, [192]);
  assert.equal(image.dataset.want, "data:image/jpeg;standard");
});

test("a picture that arrives after the base map changed is dropped", async () => {
  let finish;
  const { image, rest, api } = setup("imagery", () => new Promise((resolve) => (finish = resolve)));
  rest();
  api.setBase("standard");
  finish("data:image/jpeg;late");
  await flush();
  assert.notEqual(image.dataset.want, "data:image/jpeg;late");
});

test("a new picture of the view cross-fades in: a copy of the old one lies over it until its fade ends", async (t) => {
  /* jsdom loads no images: catch the one that preloads the picture, to fire its load. */
  const create = document.createElement.bind(document);
  const created = [];
  t.mock.method(document, "createElement", (...args) => {
    const node = create(...args);
    created.push(node);
    return node;
  });
  /* jsdom runs no CSS: the copy's fade is under way. */
  t.mock.method(window, "getComputedStyle", () => ({ animationName: "picture-fade-out" }));
  const { image, rest } = setup("imagery");
  /* Laid out, as jsdom never is. */
  Object.defineProperty(image, "offsetParent", { configurable: true, get: () => image.parentElement });
  const before = image.getAttribute("src");
  rest();
  await flush();
  created
    .find((node) => node.getAttribute?.("src") === "data:image/jpeg;standard")
    .dispatchEvent(new window.Event("load"));
  assert.equal(image.getAttribute("src"), "data:image/jpeg;standard");
  const ghost = image.nextElementSibling;
  assert.ok(ghost.classList.contains("picture-ghost"));
  assert.equal(ghost.getAttribute("src"), before, "the old picture, over the new");
  ghost.dispatchEvent(new window.Event("animationend"));
  assert.equal(ghost.isConnected, false, "gone once faded");
});

test("the copy over a base map picture fades out in style.css", () => {
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  assert.match(css, /img\.picture-ghost\s*{[^}]*position:\s*absolute;[^}]*animation:\s*picture-fade-out\b/);
  assert.match(css, /@keyframes picture-fade-out\s*{\s*to\s*{\s*opacity:\s*0;/);
});
