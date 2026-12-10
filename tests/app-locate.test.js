/* The locate button, on a desktop page that then crosses to the phone. The tests run in order. */

import assert from "node:assert/strict";
import { test } from "node:test";

import * as hyparquet from "hyparquet";

import { load, loadPage, settle, waitFor } from "./helpers/browser.js";
import { parquetFiles, servedFetch } from "./helpers/served.js";

const page = await loadPage({ fetch: servedFetch(parquetFiles()) });
const { document, window } = page;
globalThis.hyparquet = hyparquet;
window.sessionStorage.clear();
Object.defineProperty(globalThis.navigator, "geolocation", { configurable: true, value: {} });
/* Safari's compass, which asks during a press, and frames that run at once. */
let compassAsks = 0;
globalThis.DeviceOrientationEvent = {
  requestPermission: async () => {
    compassAsks += 1;
    return "granted";
  },
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = clearTimeout;
await load("js/app.js");
/* The button draws with the page; the search shows that the map is wired. */
await waitFor(() => document.querySelector("#search input"));
const $ = (sel) => document.querySelector(sel);
const click = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
const button = () => $("#controls .locate-btn");
const geolocate = () => page.map.controls[0];

test("the button follows the zoom buttons, with the locate icon and a dot for the location", () => {
  const names = [...$("#controls").children].map((n) => n.className);
  assert.equal(names.indexOf("locate-btn"), names.indexOf("zoom-control") + 1);
  assert.equal(button().getAttribute("aria-label"), "Show my location");
  const icon = button().querySelector(".locate-icon");
  assert.ok(icon.querySelector(".locate-dot"), "drawn here, not from the Lucide sprite, so it holds the dot");
  assert.equal(icon.getAttribute("aria-hidden"), "true", "the button's label names it");
});

test("MapLibre's geolocate control finds the reader once, with the GPS, and draws the dot", () => {
  assert.equal(page.map.controls.length, 1);
  const { options } = geolocate();
  assert.equal(options.positionOptions.enableHighAccuracy, true);
  assert.ok(options.positionOptions.timeout > 0);
  assert.notEqual(options.trackUserLocation, true);
  assert.equal(options.fitBoundsOptions.maxZoom, 15, "replacing the fit options keeps MapLibre's zoom limit");
  assert.ok(options.fitBoundsOptions.maxDuration > 0, "a long flight jumps, as the page's own fits do");
  assert.equal(geolocate().triggers, 0, "nothing asks before a press");
  click(button());
  assert.equal(geolocate().triggers, 1);
  const { padding } = geolocate().options.fitBoundsOptions;
  assert.deepEqual(
    padding,
    { top: 24, right: 24, bottom: 24, left: 24 },
    "the fit leaves room, as the page's own fits do",
  );
  assert.equal(geolocate().options.fitBoundsOptions.maxZoom, 15);
});

test("the press asks for the compass once, and the cone waits hidden for a heading", async () => {
  assert.equal(compassAsks, 1, "the first press that locates asks");
  click(button());
  assert.equal(compassAsks, 1, "a later press does not ask again");
  const cones = page.map.markers.filter((marker) => marker.element.className === "location-heading");
  assert.equal(cones.length, 1);
  const [cone] = cones;
  assert.equal(cone.element.className, "location-heading");
  assert.equal(cone.options.rotationAlignment, "map", "the cone keeps its bearing as the map turns");
  assert.equal(cone.options.pitchAlignment, "map", "and lies flat on a tilted map");
  assert.equal(cone.map, null, "no cone before a position");
  geolocate().find(8.5, 46.5);
  assert.equal(cone.map, page.map);
  assert.deepEqual(cone.lngLat, [8.5, 46.5]);
  assert.equal(cone.element.hidden, true, "no cone before a heading");
  const reading = Object.assign(new window.Event("deviceorientation"), { webkitCompassHeading: 45 });
  window.dispatchEvent(reading);
  await waitFor(() => !cone.element.hidden);
  assert.ok(Math.abs(cone.rotation - 45) < 1e-9);
});

test("a compass that loses north hides the cone until it finds north again", async () => {
  const cone = page.map.markers.find((marker) => marker.element.className === "location-heading");
  window.dispatchEvent(Object.assign(new window.Event("deviceorientation"), { webkitCompassHeading: -1 }));
  await waitFor(() => cone.element.hidden);
  window.dispatchEvent(Object.assign(new window.Event("deviceorientation"), { webkitCompassHeading: 90 }));
  await waitFor(() => !cone.element.hidden);
  assert.ok(Math.abs(cone.rotation - 90) < 1e-9, "the first reading after the loss shows as it is");
});

test("a fix that fails takes the cone away and stops the compass; the next press starts it again", async () => {
  const cone = page.map.markers.find((marker) => marker.element.className === "location-heading");
  geolocate().fail(3);
  assert.equal(cone.map, null);
  assert.equal(cone.element.hidden, true);
  window.dispatchEvent(Object.assign(new window.Event("deviceorientation"), { webkitCompassHeading: 10 }));
  await settle();
  assert.equal(cone.element.hidden, true, "a stopped compass shows nothing");
  click(button());
  await settle();
  assert.equal(compassAsks, 2, "the press asks Safari again, which answers at once once allowed");
  geolocate().find(8.5, 46.5);
  assert.equal(cone.map, page.map);
  window.dispatchEvent(Object.assign(new window.Event("deviceorientation"), { webkitCompassHeading: 10 }));
  await waitFor(() => !cone.element.hidden);
});

test("a compass allowed only after its fix failed does not start", async () => {
  const cone = page.map.markers.find((marker) => marker.element.className === "location-heading");
  const ask = globalThis.DeviceOrientationEvent.requestPermission;
  let allow;
  globalThis.DeviceOrientationEvent.requestPermission = () => new Promise((resolve) => (allow = resolve));
  geolocate().fail(3);
  click(button());
  geolocate().fail(3);
  allow("granted");
  await settle();
  window.dispatchEvent(Object.assign(new window.Event("deviceorientation"), { webkitCompassHeading: 10 }));
  await settle();
  assert.equal(cone.element.hidden, true);
  assert.equal(cone.map, null);
  globalThis.DeviceOrientationEvent.requestPermission = ask;
});

test("the button has no dot until a press, breathes until the fix, then is blue until the map moves", () => {
  const state = () => [button().dataset.state ?? "off", button().title, button().getAttribute("aria-description")];
  geolocate().fail(3);
  assert.deepEqual(state(), ["off", "Show my location", null]);
  click(button());
  assert.deepEqual(state(), ["waiting", "Finding your location…", "Finding your location…"]);
  assert.equal(button().getAttribute("aria-label"), "Show my location", "the label names the action, as before");
  geolocate().find(8.5, 46.5);
  assert.deepEqual(state(), ["on", "Showing your location", "Showing your location"]);
  page.map.fire("movestart", { geolocateSource: true });
  page.map.fire("movestart", Object.assign([{}], { keepsLocation: true }));
  assert.equal(state()[0], "on", "MapLibre's own move and the zoom buttons' keep it on");
  page.map.fire("movestart", { originalEvent: new window.MouseEvent("mousedown") });
  assert.deepEqual(state(), ["off", "Show my location", null], "a pan leaves the location");
  click(button());
  geolocate().find(8.5, 46.5);
  page.map.fire("movestart", {});
  assert.equal(state()[0], "off", "so does a move the page makes, such as fitting a glacier");
});

test("the zoom buttons zoom about the free middle, here the canvas's, so they mark their moves as keeping the location", () => {
  const calls = [];
  const { zoomTo } = page.map;
  const zoom = page.map.getZoom();
  page.map.zoomTo = (...args) => calls.push(args);
  click($(".zoom-control button[aria-label='Zoom in']"));
  click($(".zoom-control button[aria-label='Zoom out']"));
  assert.deepEqual(calls, [
    [zoom + 1, {}, { keepsLocation: true }],
    [zoom - 1, {}, { keepsLocation: true }],
  ]);
  Object.assign(page.map, { zoomTo });
});

/** Run `act` while recording the map's eases and zooms, as [options, eventData]. */
function recordMoves(act) {
  const moves = [];
  const { easeTo, zoomTo } = page.map;
  page.map.easeTo = (options, eventData) => moves.push([options, eventData]);
  page.map.zoomTo = (_zoom, options, eventData) => moves.push([options, eventData]);
  try {
    act();
  } finally {
    Object.assign(page.map, { easeTo, zoomTo });
  }
  return moves;
}

test("while the location shows, the camera buttons turn and zoom about the reader's place", () => {
  click(button());
  geolocate().find(8.5, 46.5);
  const moves = recordMoves(() => {
    click($('button[aria-label="Rotate left"]'));
    click($(".zoom-control button[aria-label='Zoom in']"));
  });
  const keeps = { keepsLocation: true };
  assert.deepEqual(moves, [
    [{ bearing: 45, around: [8.5, 46.5] }, keeps],
    [{ around: [8.5, 46.5] }, keeps],
  ]);
  assert.equal(button().dataset.state, "on");
  page.map.fire("movestart", { originalEvent: new window.MouseEvent("mousedown") });
});

test("a wait that hears nothing, as when Firefox's prompt is dismissed, ends on its own", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  click(button());
  assert.equal(button().dataset.state, "waiting");
  t.mock.timers.tick(29_000);
  assert.equal(button().dataset.state, "waiting");
  t.mock.timers.tick(1_000);
  assert.equal(button().dataset.state, "off");
});

test("a refusal and a position not found each show a notice at the button", () => {
  geolocate().fail(1);
  assert.equal($("#notice").textContent, "Location access is off for this site.");
  geolocate().fail(3);
  assert.equal($("#notice").textContent, "Your location couldn't be found.");
  /* The live region only speaks; a dark bubble in the page, off any panel, points at the button. */
  assert.ok($("#notice").hasAttribute("data-quiet"));
  const pill = $(".notice-pill");
  assert.equal(pill.parentElement, document.body);
  assert.equal(pill.textContent, "Your location couldn't be found.");
  assert.ok(pill.classList.contains("bubble") && pill.dataset.side);
});

test("after a refusal MapLibre draws no dot, so a later fix shows no cone and the button does not claim it", () => {
  const cone = page.map.markers.find((marker) => marker.element.className === "location-heading");
  click(button());
  geolocate().find(9, 47);
  assert.equal(cone.map, null);
  assert.equal(button().dataset.state, "off");
});

test("a browser without geolocation shows a notice and asks nothing", () => {
  const before = geolocate().triggers;
  delete globalThis.navigator.geolocation;
  click(button());
  assert.equal(geolocate().triggers, before);
  assert.equal($("#notice").textContent, "Your browser can't share your location.");
  Object.defineProperty(globalThis.navigator, "geolocation", { configurable: true, value: {} });
});

test("on the phone the same button stays in the column and still locates, clear of the search bar", () => {
  const node = button();
  page.setPhone(true);
  assert.equal(button(), node);
  const before = geolocate().triggers;
  click(button());
  assert.equal(geolocate().triggers, before + 1);
  assert.ok(geolocate().options.fitBoundsOptions.padding.top > 24, "the phone's fit keeps below the search bar");
});

test("on the phone the camera buttons move about the middle the search bar and the sheet leave", () => {
  const [[options]] = recordMoves(() => click($(".zoom-control button[aria-label='Zoom in']")));
  const { top, bottom } = geolocate().options.fitBoundsOptions.padding;
  assert.notEqual(top, bottom);
  assert.deepEqual(options.around, page.map.unproject([512, (768 + top - bottom) / 2]));
});

test("a press before MapLibre has set the control up does nothing and says nothing", () => {
  $("#notice").textContent = "";
  geolocate().trigger = () => false;
  click(button());
  assert.equal($("#notice").textContent, "");
});
