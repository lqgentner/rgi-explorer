/* The compass: headings from orientation events, their smoothing, and Safari's permission. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadPage } from "./helpers/browser.js";

const { window } = await loadPage();
const { askCompass, headingOf, watchHeading } = await import("../js/heading.js");

/* The frames the page asked for, run when a test says so. */
let frames = [];
globalThis.requestAnimationFrame = (fn) => frames.push(fn);
globalThis.cancelAnimationFrame = () => {
  frames = [];
};
const runFrames = () => {
  const due = frames;
  frames = [];
  for (const fn of due) fn();
};

/** An orientation event of `type` that carries `fields`, as the browser sends it. */
const orientation = (type, fields) => Object.assign(new window.Event(type), fields);

test("Safari's compass heading is read as it is, and an uncalibrated one is none", () => {
  assert.equal(headingOf({ webkitCompassHeading: 90 }, 0), 90);
  assert.equal(headingOf({ webkitCompassHeading: -1 }, 0), null);
});

test("an absolute alpha counts the other way round, and a relative one is none", () => {
  assert.equal(headingOf({ alpha: 90, absolute: true }, 0), 270);
  assert.equal(headingOf({ alpha: 0, absolute: true }, 0), 0);
  assert.equal(headingOf({ alpha: 90, absolute: false }, 0), null);
  assert.equal(headingOf({ alpha: null, absolute: true }, 0), null);
});

test("a screen turned to landscape turns the heading with it, within 0 to 360", () => {
  assert.equal(headingOf({ webkitCompassHeading: 300 }, 90), 30);
  assert.equal(headingOf({ alpha: 10, absolute: true }, 270), 260);
});

test("the heading shows once a frame, starts at the first reading, and smooths across north", () => {
  window.ondeviceorientationabsolute = null;
  const shown = [];
  const stop = watchHeading((heading) => shown.push(heading));
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 10, absolute: true }));
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 10, absolute: true }));
  assert.equal(frames.length, 1, "two readings in one frame ask for one frame");
  runFrames();
  assert.equal(shown.length, 1);
  assert.ok(Math.abs(shown[0] - 350) < 1e-9, "the first reading shows as it is");
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 350, absolute: true }));
  runFrames();
  const next = shown.at(-1);
  assert.ok(next > 350 && next < 360, `350° moves a little toward 10° across north, not back through 180°: ${next}`);
  stop();
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 350, absolute: true }));
  assert.equal(frames.length, 0, "a stopped watch hears nothing");
});

test("readings that lose north after a heading report null once, and the next heading starts afresh", () => {
  const shown = [];
  const stop = watchHeading((heading) => shown.push(heading));
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 90, absolute: true }));
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 90, absolute: false }));
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 90, absolute: false }));
  assert.deepEqual(shown, [null], "the lost reading cancels the frame and reports once");
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 0, absolute: true }));
  runFrames();
  assert.ok(Math.abs(shown.at(-1)) < 1e-9, "north again, unsmoothed by the old heading");
  stop();
});

test("a reading with no north shows nothing", () => {
  const shown = [];
  const stop = watchHeading((heading) => shown.push(heading));
  window.dispatchEvent(orientation("deviceorientationabsolute", { alpha: 10, absolute: false }));
  runFrames();
  assert.deepEqual(shown, []);
  stop();
});

test("Safari's permission is asked for and its answer kept; elsewhere none is needed", async () => {
  globalThis.DeviceOrientationEvent = { requestPermission: async () => "granted" };
  assert.equal(await askCompass(), true);
  globalThis.DeviceOrientationEvent = { requestPermission: async () => "denied" };
  assert.equal(await askCompass(), false);
  globalThis.DeviceOrientationEvent = { requestPermission: () => Promise.reject(new Error("no press")) };
  assert.equal(await askCompass(), false);
  globalThis.DeviceOrientationEvent = class {};
  assert.equal(await askCompass(), true);
  delete globalThis.DeviceOrientationEvent;
  assert.equal(await askCompass(), false, "a browser without orientation events has no compass");
});
