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

test("the button follows the zoom buttons, with the location dot for its icon", () => {
  const names = [...$("#controls").children].map((n) => n.className);
  assert.equal(names.indexOf("locate-btn"), names.indexOf("zoom-control") + 1);
  assert.equal(button().getAttribute("aria-label"), "Show my location");
  const icon = button().querySelector(".locate-icon");
  assert.ok(icon, "the dot, not a Lucide icon");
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
  const [cone] = page.map.markers;
  assert.equal(page.map.markers.length, 1);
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
  const [cone] = page.map.markers;
  window.dispatchEvent(Object.assign(new window.Event("deviceorientation"), { webkitCompassHeading: -1 }));
  await waitFor(() => cone.element.hidden);
  window.dispatchEvent(Object.assign(new window.Event("deviceorientation"), { webkitCompassHeading: 90 }));
  await waitFor(() => !cone.element.hidden);
  assert.ok(Math.abs(cone.rotation - 90) < 1e-9, "the first reading after the loss shows as it is");
});

test("a fix that fails takes the cone away and stops the compass; the next press starts it again", async () => {
  const [cone] = page.map.markers;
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

test("a position MapLibre draws no dot for, as after a refusal, shows no cone", () => {
  const [cone] = page.map.markers;
  geolocate().find(9, 47, { dot: false });
  assert.equal(cone.map, null);
  assert.equal(cone.element.hidden, true);
});

test("a refusal and a position not found each show a notice at the button", () => {
  geolocate().fail(1);
  assert.equal($("#notice").textContent, "Location access is off for this site.");
  geolocate().fail(3);
  assert.equal($("#notice").textContent, "Your location couldn't be found.");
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

test("a press before MapLibre has set the control up does nothing and says nothing", () => {
  $("#notice").textContent = "";
  geolocate().trigger = () => false;
  click(button());
  assert.equal($("#notice").textContent, "");
});
