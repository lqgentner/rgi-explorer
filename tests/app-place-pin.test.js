/*
 * The pin on a place or coordinates picked in the search, or on a panel's
 * point: where it goes, its card and the copies it makes, and what takes it
 * away. The tests run in order
 * on one page.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import * as hyparquet from "hyparquet";

import { load, loadPage, settle, waitFor } from "./helpers/browser.js";
import { parquetFiles, servedFetch } from "./helpers/served.js";

const ALETSCH = "RGI2000-v7.0-G-11-02596";
const PLACES = {
  zermatt: {
    properties: { name: "Zermatt", osm_value: "village", country: "Switzerland" },
    geometry: { type: "Point", coordinates: [7.7491, 46.0207] },
  },
  alps: {
    properties: { name: "Alps", osm_value: "mountain_range", extent: [5.05, 48.41, 16.61, 43.41] },
    geometry: { type: "Point", coordinates: [10.5, 46.3] },
  },
};

const photon = [];
async function extra(url) {
  const u = new URL(url);
  if (u.host !== "photon.komoot.io") return null;
  photon.push(u.searchParams.get("q"));
  const place = PLACES[u.searchParams.get("q")];
  return new Response(JSON.stringify({ features: place ? [place] : [] }), { status: 200 });
}

const page = await loadPage({ fetch: servedFetch(parquetFiles(), [], extra) });
const { document, window } = page;
globalThis.hyparquet = hyparquet;
const copied = [];
Object.defineProperty(globalThis.navigator, "clipboard", {
  configurable: true,
  value: { writeText: async (text) => void copied.push(text) },
});
await load("js/app.js");
await waitFor(() => document.querySelector("#search input"));
const { map } = page;

const $ = (sel) => document.querySelector(sel);
const click = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
const input = () => $("#search input");
const pin = () => map.markers.find((marker) => marker.element.classList.contains("place-pin"));
const pinButton = () => pin().element.querySelector(".place-pin-button");
const card = () => pin().element.querySelector(".place-pin-card");

function type(text) {
  input().focus();
  input().value = text;
  input().dispatchEvent(new window.Event("input", { bubbles: true }));
}
async function pick(text, title) {
  type(text);
  const row = await waitFor(() =>
    [...document.querySelectorAll("#search li")].find((li) => li.querySelector(".title").textContent === title),
  );
  click(row);
  input().blur();
}

test("no pin shows before a pick", () => {
  assert.equal(pin().map, null);
});

test("a picked place gets a pin at its point, with its card closed", async () => {
  await pick("zermatt", "Zermatt");
  assert.deepEqual(map.getCenter(), { lng: 7.7491, lat: 46.0207 });
  assert.equal(map.getZoom(), 12);
  assert.equal(pin().map, map);
  assert.deepEqual(pin().lngLat, [7.7491, 46.0207]);
  assert.equal(pin().options.anchor, "bottom", "the drop's tip is on the place");
  assert.equal(pinButton().getAttribute("aria-label"), "Pin: Zermatt");
  assert.equal(pinButton().getAttribute("aria-expanded"), "false");
  assert.equal(card().hidden, true);
});

test("a press on the pin opens its card, with the coordinates as the panels show them and a copy button", async () => {
  click(pinButton());
  assert.equal(card().hidden, false);
  assert.equal(pinButton().getAttribute("aria-expanded"), "true");
  assert.ok(card().classList.contains("bubble"), "the card looks as a panel's popover does");
  assert.equal(card().querySelector(".place-pin-name").textContent, "Zermatt");
  assert.equal(card().querySelector(".place-pin-coords").textContent, "46.0207° N, 7.7491° E");
  click(card().querySelector(".place-pin-coords span"));
  assert.deepEqual(copied, [], "the text itself copies nothing");
  click(card().querySelector(".copy-value"));
  await settle();
  assert.deepEqual(copied, ["46.0207° N, 7.7491° E"]);
  assert.equal($("#notice").textContent, "Copied");
});

test("a press off the map closes the card, as a popover's light dismiss does", () => {
  assert.equal(card().hidden, false);
  $("#search input").dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }));
  assert.equal(card().hidden, true);
  click(pinButton());
  map.getContainer().dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }));
  assert.equal(card().hidden, false, "a press on the map may be a drag, and leaves it to the map's click");
});

test("a press on the card does not reach the map", () => {
  let mapClicks = 0;
  map.on("click", () => (mapClicks += 1));
  /* MapLibre hears clicks on its canvas container, which holds the markers. */
  const container = document.createElement("div");
  container.addEventListener("click", () => (mapClicks += 1));
  container.append(pin().element);
  click(card().querySelector(".place-pin-name"));
  click(pinButton());
  click(pinButton());
  assert.equal(mapClicks, 0);
  container.remove();
});

test("a press that opens the card focuses the pin, so Escape reaches the card", () => {
  document.body.append(pin().element);
  if (!card().hidden) click(pinButton());
  input().focus();
  click(pinButton());
  assert.equal(document.activeElement, pinButton());
  pinButton().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal(card().hidden, true);
  pin().element.remove();
});

test("Escape closes the card and gives the pin the focus", () => {
  document.body.append(pin().element);
  if (card().hidden) click(pinButton());
  assert.equal(card().hidden, false);
  const form = card().querySelector(".copy-value");
  form.focus();
  form.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal(card().hidden, true);
  assert.equal(document.activeElement, pinButton());
  pin().element.remove();
});

test("a press on the map closes the card and keeps the pin", () => {
  click(pinButton());
  assert.equal(card().hidden, false);
  map.rendered = [];
  map.fire("click", { point: { x: 5, y: 5 } });
  assert.equal(card().hidden, true);
  assert.equal(pin().map, map);
});

test("a place with an extent is fitted whole, no closer than zoom 15, and pinned at its point", async () => {
  await pick("alps", "Alps");
  assert.deepEqual(map.lastFit.bounds, [
    [5.05, 43.41],
    [16.61, 48.41],
  ]);
  assert.equal(map.lastFit.options.maxZoom, 15);
  assert.deepEqual(pin().lngLat, [10.5, 46.3]);
  assert.equal(pinButton().getAttribute("aria-label"), "Pin: Alps");
  assert.equal(map.markers.filter((marker) => marker.element.classList.contains("place-pin")).length, 1);
});

test("coordinates are pinned without asking Photon", async () => {
  const asked = photon.length;
  await pick(`52°48'00.0"S 73°06'00.0"W`, "52.8000° S, 73.1000° W");
  await settle();
  assert.equal(photon.length, asked, "Photon never hears coordinates");
  assert.deepEqual(map.getCenter(), { lng: -73.1, lat: -52.8 });
  assert.deepEqual(pin().lngLat, [-73.1, -52.8]);
  assert.equal(pinButton().getAttribute("aria-label"), "Pin: 52.8000° S, 73.1000° W");
  click(pinButton());
  assert.equal(card().querySelector(".place-pin-name").textContent, "Coordinates");
  assert.equal(card().querySelector(".place-pin-coords").textContent, "52.8000° S, 73.1000° W");
});

test("emptying the search takes the pin away", async () => {
  type("");
  assert.equal(pin().map, null);
  await pick("zermatt", "Zermatt");
  assert.equal(pin().map, map);
});

test("a region pick takes the pin away", async () => {
  await pick("Central Europe", "Central Europe");
  assert.equal(pin().map, null);
  await pick("zermatt", "Zermatt");
});

test("an opened glacier takes the pin away", async () => {
  map.rendered = [
    {
      layer: { id: "glaciers-fill" },
      properties: { rgi_id: ALETSCH, display_name: "Grosser Aletsch Gletscher", o1region: "11" },
    },
  ];
  map.fire("click", { point: { x: 700, y: 400 } });
  await settle();
  assert.equal($("#card").hidden, false);
  assert.equal(pin().map, null);
});

const rowOf = (label) =>
  [...document.querySelectorAll("#card .row")].find(
    (row) => row.querySelector(".row-label").firstChild.textContent === label,
  );

test("the card's central point drops the same pin, named for the point", async () => {
  const button = await waitFor(() => rowOf("Central point")?.querySelector("button.link"));
  click(button);
  assert.equal(pin().map, map);
  assert.equal(map.markers.filter((marker) => marker.element.classList.contains("place-pin")).length, 1);
  assert.deepEqual(pin().lngLat, [7.972367555085556, 46.480362]);
  assert.equal(pinButton().getAttribute("aria-label"), "Pin: Central point");
  click(pinButton());
  assert.equal(card().querySelector(".place-pin-name").textContent, "Central point");
});

test("a copy button in the card copies its value and says so", async () => {
  copied.length = 0;
  click(rowOf("GLIMS ID").querySelector(".copy-value"));
  await settle();
  assert.deepEqual(copied, ["G008032E46504N"]);
  assert.equal($("#notice").textContent, "Copied");
});

test("closing the glacier takes its point's pin away", () => {
  map.rendered = [];
  map.fire("click", { point: { x: 5, y: 5 } });
  assert.equal($("#card .card").hidden, true);
  assert.equal(pin().map, null);
});

test("a place picked while a glacier is open keeps its pin when the glacier closes", async () => {
  map.rendered = [
    {
      layer: { id: "glaciers-fill" },
      properties: { rgi_id: ALETSCH, display_name: "Grosser Aletsch Gletscher", o1region: "11" },
    },
  ];
  map.fire("click", { point: { x: 700, y: 400 } });
  await settle();
  click(await waitFor(() => rowOf("Terminus point")?.querySelector("button.link")));
  await pick("zermatt", "Zermatt");
  assert.equal(pinButton().getAttribute("aria-label"), "Pin: Zermatt");
  assert.equal($("#card .card").hidden, false, "a place pick leaves the glacier open");
  map.rendered = [];
  map.fire("click", { point: { x: 5, y: 5 } });
  assert.equal($("#card .card").hidden, true);
  assert.equal(pin().map, map, "the search's pin stays");
});
