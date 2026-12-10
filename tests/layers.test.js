import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { FakeMap, load, loadPage } from "./helpers/browser.js";

const { window, document } = await loadPage();
const { mountLayers, mountTerrain, mountZoom } = await load("js/layers.js");

const BACKGROUNDS = { standard: "#f8f4f0", imagery: "#3c4043" };
/** The color of the plain picture an image shows. */
const fill = (img) => /fill="([^"]+)"/.exec(decodeURIComponent(img.getAttribute("src")))?.[1];

function layers(extra = {}) {
  const root = document.createElement("div");
  const calls = { bases: [], toggles: [] };
  const api = mountLayers(root, {
    base: "standard",
    layers: new Set(["regions"]),
    onBase: (b) => calls.bases.push(b),
    onToggle: (n, on) => calls.toggles.push([n, on]),
    backgrounds: BACKGROUNDS,
    ...extra,
  });
  return { root, calls, api };
}

const hover = (root, type = "pointerenter") => root.firstElementChild.dispatchEvent(new window.Event(type));

const CSS = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
/** The body of the first rule in `css` whose selectors are exactly `selectors`, one per line. */
function rule(selectors, css = CSS) {
  const head = new RegExp(`(^|\\n)[ \\t]*${selectors.map(RegExp.escape).join(",\\s*")}\\s*\\{`);
  const match = head.exec(css);
  assert.ok(match, `no rule for ${selectors.join(", ")}`);
  const start = match.index + match[0].length;
  return css.slice(start, css.indexOf("}", start));
}

test("the desktop drawer gives its toggles one width, as wide as the longest label, on one line", () => {
  const drawer = rule([".layers-drawer"]);
  assert.match(drawer, /display:\s*grid;/);
  assert.match(drawer, /grid-auto-flow:\s*column;/);
  /*
   * The panel is as wide as its content, so the equal columns grow to the
   * widest toggle. Shrunk to fit the card's narrow width, it would size them
   * at min-content, where 1fr columns keep to their minimum.
   */
  assert.match(drawer, /grid-auto-columns:\s*minmax\(var\(--tile\),\s*1fr\);/);
  assert.match(rule([".layers-panel"]), /(^|[\s;])width:\s*max-content;/);
  const toggle = rule([".layers .layer-toggle"]);
  assert.match(toggle, /white-space:\s*nowrap;/);
  assert.match(
    toggle,
    /(^|[\s;])width:\s*auto;/,
    "the column sets the width, so a long label never runs into the next",
  );
});

test("a tile's name holds room for its bold self, so pressing a toggle moves no column", () => {
  const { root } = layers();
  const names = [...root.querySelectorAll(".layer-name")];
  assert.ok(names.length >= 3, "the three toggles");
  for (const name of names) assert.equal(name.dataset.label, name.textContent);
  const copy = rule([".layer-name::after"]);
  assert.match(copy, /content:\s*attr\(data-label\);/);
  assert.match(copy, /font-weight:\s*600;/, "as bold as a pressed name");
  assert.match(copy, /(^|[\s;])height:\s*0;/);
  assert.match(copy, /visibility:\s*hidden;/, "never seen, and never read out");
  assert.match(rule([".layer-name"]), /flex-direction:\s*column;/, "the copy sits under the name, adding width only");
});

test("each region line in the preview holds whole dashes from end to end, with gaps that square caps leave open", () => {
  const { root } = layers();
  const lines = [...root.querySelectorAll('.layer-toggle[data-name="regions"] path[stroke-dasharray]')];
  assert.ok(lines.length >= 8, "the region's four sides and its subregions' lines");
  assert.ok(
    lines.every((l) =>
      l
        .getAttribute("stroke-dasharray")
        .split(" ")
        .every((n) => Number(n) > 0),
    ),
  );
  for (const line of lines) {
    assert.equal(line.getAttribute("stroke-linecap"), "square");
    const [x1, y1, x2, y2] = line.getAttribute("d").slice(1).split(/[ L]/).map(Number);
    const width = Number(line.getAttribute("stroke-width"));
    const [dash, gap] = line.getAttribute("stroke-dasharray").split(" ").map(Number);
    assert.ok(dash > 0 && gap > width, "a gap stays open between the caps");
    /* With its caps, the line runs half a width past each end: whole periods, then a last dash. */
    const periods = (Math.hypot(x2 - x1, y2 - y1) + width - (dash + width)) / (dash + gap);
    assert.ok(Math.abs(periods - Math.round(periods)) < 0.01, `${line.getAttribute("d")}: ${periods} periods`);
  }
});

test("the narrow window's drawer column lets a long label wrap under its preview", () => {
  const narrow = CSS.slice(CSS.indexOf("@media (min-width: 641px) and (max-width: 814px) {"));
  assert.match(rule(["body.card-open .layers-drawer"], narrow), /grid-auto-flow:\s*row;/);
  assert.match(rule(["body.card-open .layers .layer-toggle"], narrow), /white-space:\s*normal;/);
});

test("every tile's picture sits at the top, so a label that wraps leaves the row of pictures straight", () => {
  assert.match(rule([".layer-toggle", ".base-tile"]), /justify-content:\s*flex-start;/);
});

test("the phone's round button stays out of the desktop, through style.css", () => {
  const { root } = layers();
  assert.ok(root.querySelector(".layers-open"), "drawn for a change of layout");
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const desktop = css.slice(css.indexOf("@media (min-width: 641px) {"));
  assert.match(desktop, /#layers \.layers-open,\s*#sheet\s*\{\s*display:\s*none;/);
});

test("the desktop thumbnail shows the other base map under a Layers badge, names it open and swaps on click", () => {
  const { root, calls } = layers();
  const thumb = root.querySelector(".layers-thumb");
  const caption = () => thumb.querySelector(".layers-caption").textContent;
  assert.equal(fill(thumb.querySelector("img")), "#3c4043", "the imagery's plain background until a picture loads");
  assert.equal(thumb.querySelector(".layers-badge").textContent, "Layers");
  assert.ok(thumb.querySelector(".layers-badge use").getAttribute("href").endsWith("#layers-2"));
  assert.equal(caption(), "Imagery");
  assert.equal(thumb.getAttribute("aria-label"), "Layers: show Imagery map");
  hover(root);
  thumb.click();
  assert.deepEqual(calls.bases, ["imagery"]);
  assert.equal(fill(thumb.querySelector("img")), "#f8f4f0");
  assert.equal(caption(), "Standard");
  assert.equal(thumb.getAttribute("aria-label"), "Layers: show Standard map");
  thumb.click();
  assert.deepEqual(calls.bases, ["imagery", "standard"]);
});

test("setBase swaps the thumbnail without calling onBase", () => {
  const { root, calls, api } = layers();
  api.setBase("imagery");
  assert.equal(root.querySelector(".layers-caption").textContent, "Standard");
  assert.deepEqual(calls.bases, []);
});

test("toggles are pressed buttons that call onToggle, and setLayers syncs them", () => {
  const { root, calls, api } = layers();
  const toggle = (label) => [...root.querySelectorAll(".layer-toggle")].find((b) => b.textContent.includes(label));
  assert.deepEqual(
    [...root.querySelectorAll(".layer-toggle")].map((b) => b.querySelector(".layer-name").textContent),
    ["Glacier regions", "Centerlines", "Intersects"],
  );
  assert.ok(toggle("Centerlines").querySelector("svg"));
  assert.equal(toggle("Glacier regions").getAttribute("aria-pressed"), "true");
  toggle("Intersects").click();
  assert.deepEqual(calls.toggles, [["intersects", true]]);
  assert.equal(toggle("Intersects").getAttribute("aria-pressed"), "true");
  api.setLayers(new Set(["centerlines"]));
  assert.equal(toggle("Glacier regions").getAttribute("aria-pressed"), "false");
  assert.equal(toggle("Centerlines").getAttribute("aria-pressed"), "true");
  assert.equal(toggle("Intersects").getAttribute("aria-pressed"), "false");
  assert.equal(calls.toggles.length, 1);
});

test("the control opens on hover and focus", () => {
  const { root } = layers();
  const panel = root.querySelector(".layers-panel");
  const wrapper = root.firstElementChild;
  const thumb = root.querySelector(".layers-thumb");
  assert.equal(panel.hasAttribute("inert"), true);
  assert.ok(!wrapper.classList.contains("open"));
  assert.equal(thumb.getAttribute("aria-expanded"), "false");
  hover(root);
  assert.equal(panel.hasAttribute("inert"), false);
  assert.ok(wrapper.classList.contains("open"));
  assert.equal(thumb.getAttribute("aria-expanded"), "true");
  hover(root, "pointerleave");
  assert.equal(panel.hasAttribute("inert"), true);
  assert.ok(!wrapper.classList.contains("open"));
  thumb.dispatchEvent(new window.Event("focusin", { bubbles: true }));
  assert.equal(panel.hasAttribute("inert"), false);
});

test("a mouse that leaves keeps the control open while keyboard focus is inside", () => {
  const { root } = layers();
  document.body.append(root);
  const panel = root.querySelector(".layers-panel");
  hover(root);
  root.querySelector(".layers-thumb").focus();
  /* jsdom has no input modality: stand in for the keyboard's :focus-visible. */
  const matches = window.Element.prototype.querySelector;
  root.firstElementChild.querySelector = function (selector) {
    return selector === ":focus-visible" ? document.activeElement : matches.call(this, selector);
  };
  hover(root, "pointerleave");
  assert.equal(panel.hasAttribute("inert"), false);
  root.remove();
});

test("a keyboard click on the open control swaps the base map, whatever an earlier press saw", () => {
  const { root, calls } = layers();
  const thumb = root.querySelector(".layers-thumb");
  /* A press that never became a click, on the closed control. */
  thumb.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  hover(root);
  thumb.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 0 }));
  assert.deepEqual(calls.bases, ["imagery"]);
});

test("the zoom buttons zoom the map", () => {
  const root = document.createElement("div");
  const map = new FakeMap();
  mountZoom(root, { zoomIn: () => map.zoomIn(), zoomOut: () => map.zoomOut() });
  root.querySelector('button[aria-label="Zoom in"]').click();
  root.querySelector('button[aria-label="Zoom out"]').click();
  root.querySelector('button[aria-label="Zoom out"]').click();
  assert.deepEqual(map.calls, ["zoomIn", "zoomOut", "zoomOut"]);
  const text = [...root.querySelectorAll("button")].map((button) => button.textContent);
  assert.deepEqual(text, ["+", "\u2212"], "set in 3D's font, not icons");
});

function terrain(start = false) {
  const root = document.createElement("div");
  const changes = [];
  const api = mountTerrain(root, { on: start, onChange: (on) => changes.push(on) });
  return { root, changes, api, button: root.querySelector(".terrain-btn") };
}

test("the 3D button is a toggle that keeps its name, and reports", () => {
  const { button, changes, api } = terrain();
  const reads = () => [button.textContent, button.getAttribute("aria-label"), button.getAttribute("aria-pressed")];
  assert.deepEqual(reads(), ["3D", "3D terrain", "false"]);
  button.click();
  assert.deepEqual(changes, [true]);
  assert.deepEqual(reads(), ["3D", "3D terrain", "true"]);
  api.set(false);
  assert.deepEqual(reads(), ["3D", "3D terrain", "false"]);
  api.set(true);
  assert.deepEqual(reads(), ["3D", "3D terrain", "true"]);
  assert.deepEqual(changes, [true], "set() does not report");
});

test("a 3D button that opens in 3D is pressed", () => {
  const { button } = terrain(true);
  assert.equal(button.textContent, "3D");
  assert.equal(button.getAttribute("aria-pressed"), "true");
});

test("the pressed 3D button is white on the accent", () => {
  assert.match(CSS, /\.terrain-btn\[aria-pressed="true"\] \{\s*background: var\(--accent\);\s*color: #fff;/);
});

test("3D shows no notice about the terrain's age", () => {
  const { root, button } = terrain();
  button.click();
  assert.equal(root.querySelector(".terrain-notice"), null);
  assert.equal(root.querySelectorAll("button").length, 1, "the 3D button alone");
  assert.doesNotMatch(CSS, /\.terrain-notice/);
});

test("a tap opens the closed control, and only a tap on the open one swaps the base map", () => {
  const { root, calls } = layers();
  document.body.append(root);
  const panel = root.querySelector(".layers-panel");
  const thumb = root.querySelector(".layers-thumb");
  const touch = (node, type) => {
    const event = new window.Event(type, { bubbles: type === "pointerdown" });
    event.pointerType = "touch";
    node.dispatchEvent(event);
  };
  const tap = () => {
    touch(root.firstElementChild, "pointerenter");
    touch(thumb, "pointerdown");
    thumb.dispatchEvent(new window.Event("focusin", { bubbles: true }));
    touch(root.firstElementChild, "pointerleave");
    thumb.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
  };
  tap();
  assert.equal(panel.hasAttribute("inert"), false);
  assert.deepEqual(calls.bases, []);
  tap();
  assert.equal(panel.hasAttribute("inert"), false);
  assert.deepEqual(calls.bases, ["imagery"]);
  touch(document.body, "pointerdown");
  assert.equal(panel.hasAttribute("inert"), true);
  root.remove();
});

test("Escape closes the control and returns focus to the thumbnail", () => {
  const { root } = layers();
  document.body.append(root);
  hover(root);
  const key = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  root.querySelector(".layer-toggle").dispatchEvent(key);
  assert.equal(key.defaultPrevented, true, "the key is the control's, so a running tour does not end on it");
  assert.equal(root.querySelector(".layers-panel").hasAttribute("inert"), true);
  assert.equal(document.activeElement, root.querySelector(".layers-thumb"));
  root.remove();
});
