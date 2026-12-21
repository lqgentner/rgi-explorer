/*
 * The pole constraint under MapLibre's own camera: its drag, the ease after a
 * flick, and its wheel zoom, run as MapLibre runs them on the globe. They ask
 * the constraint in steps (a centre at the old zoom, then a zoom that keeps
 * the globe's size, then the same zoom again with the old centre), and a
 * constraint that answers one step in a way the next does not expect grows or
 * shrinks the globe. MapLibre exports none of these functions, so the test
 * imports a copy of its build that does: a MapLibre update that renames them
 * fails here, and is the moment to check the constraint again.
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import { poleConstraint } from "../js/map.js";

const INTERNALS = [
  "createCameraContext",
  "createCameraViewState",
  "getCameraMotions",
  "projectCamera",
  "getCameraMath",
  "constrainState",
  "Camera",
  "createMapStore",
];
const build = readFileSync(new URL("../node_modules/maplibre-gl/dist/maplibre-gl-dev.mjs", import.meta.url), "utf8");
const exported = build.replace(
  /\nexport \{([^}]*)\};\s*(\/\/# sourceMappingURL=\S*\s*)?$/,
  (_, names) => `\nexport {${names}, ${INTERNALS.join(", ")} };\n`,
);
assert.notEqual(exported, build, "MapLibre's build ends with its export list");
const dir = mkdtempSync(join(tmpdir(), "maplibre-camera-"));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, "maplibre.mjs"), exported);
const ml = await import(pathToFileURL(join(dir, "maplibre.mjs")).href);
const { LngLat, Point } = ml;
/* MapLibre asks for reduced motion before it eases. */
globalThis.matchMedia ??= () => /** @type {any} */ ({ matches: false, addEventListener() {}, addListener() {} });

/* The page's map: a 1280 x 900 canvas and its zoom limits. */
const [WIDTH, HEIGHT, MIN_ZOOM, MAX_ZOOM] = [1280, 900, 0.5, 18];
const cosDeg = (lat) => Math.cos((lat * Math.PI) / 180);
const radius = ({ center, zoom }) => (512 * 2 ** zoom) / (2 * Math.PI * cosDeg(center.lat));

/** A globe camera at `lat`, `zoom`, constrained as the page constrains it, with MapLibre's moves. */
function globe(lat, zoom) {
  const camera = { view: { center: new LngLat(-113.6, lat), zoom } };
  let onMove = () => {};
  const map = {
    getCanvas: () => ({ style: { width: `${WIDTH}px`, height: `${HEIGHT}px` } }),
    getCenter: () => camera.view.center,
    getZoom: () => camera.view.zoom,
    on: (_type, listener) => {
      onMove = listener;
    },
  };
  const context = ml.createCameraContext({
    projection: "vertical-perspective",
    constrainOverride: poleConstraint(map, LngLat),
  });
  const motions = ml.getCameraMotions(context);
  const settle = (view) => {
    camera.view = ml.constrainState(view, context);
    onMove();
  };
  settle({
    ...ml.createCameraViewState({ minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM }),
    width: WIDTH,
    height: HEIGHT,
    center: new LngLat(-113.6, lat),
    zoom,
  });
  /* One frame of a mouse drag `dy` pixels down at `y`, as MapLibre's handlers run it. */
  const frame = (dy, y) => {
    const around = new Point(WIDTH / 2, y);
    const panDelta = new Point(0, dy);
    const projected = ml.projectCamera(camera.view, context);
    const from = ml
      .getCameraMath(projected)
      .screenPointToLocation(projected, context.worldCoordinateHelper, around.sub(panDelta));
    settle(motions.pan(camera.view, context, { panDelta, around, zoomDelta: 0 }, from));
  };
  return {
    get view() {
      return camera.view;
    },
    /** A drag of `frames` steps of `dy` pixels down, about the canvas's middle. */
    drag(dy, frames) {
      for (let f = 1; f <= frames; f++) frame(dy, HEIGHT / 2 - (dy * frames) / 2 + f * dy);
    },
    /** A drag `dy` pixels down that ends in a flick of `fling` pixels, with the ease MapLibre adds after it. */
    flick(dy, fling) {
      this.drag(dy, 10);
      const projected = ml.projectCamera(camera.view, context);
      const { easingCenter, easingOffset } = motions.panInertia(projected, new Point(0, fling));
      const ease = motions.easeTo(camera.view, context, {
        center: easingCenter,
        offset: easingOffset,
        offsetAsPoint: Point.convert(easingOffset),
        padding: camera.view.padding,
        bearing: 0,
        pitch: 0,
        roll: 0,
      });
      for (let i = 1; i <= 30; i++) settle(ease.easeFunc(camera.view, context, i / 30));
    },
    /** One turn of the wheel, `zoomDelta` about the pointer at `y`. */
    wheel(zoomDelta, y) {
      settle(motions.rollPitchBearingZoom(camera.view, context, { zoomDelta, around: new Point(WIDTH / 2, y) }));
    },
  };
}

const same = (actual, expected, what) =>
  assert.ok(Math.abs(actual / expected - 1) < 1e-9, `${what}: ${actual} px, not ${expected} px`);

test("a drag toward the north pole stops there at the globe's size, and drags against the stop leave it", () => {
  const camera = globe(78.3631, 1.27);
  const size = radius(camera.view);
  camera.drag(20, 20);
  same(radius(camera.view), size, "dragged north");
  const stop = camera.view.center.lat;
  assert.ok(stop > 75 && stop < 85, `stopped at ${stop}°`);
  for (let i = 0; i < 5; i++) {
    camera.drag(-5, 4);
    camera.drag(20, 10);
    same(radius(camera.view), size, `back and forth ${i}`);
  }
  for (let i = 0; i < 3; i++) {
    camera.flick(20, 300);
    same(radius(camera.view), size, `flick ${i}`);
  }
  assert.ok(Math.abs(camera.view.center.lat - stop) < 1e-6, `${camera.view.center.lat}° after ${stop}°`);
});

test("the south pole holds a drag the same way", () => {
  const camera = globe(-60, Math.log2((1000 * 2 * Math.PI * cosDeg(60)) / 512));
  const size = radius(camera.view);
  camera.drag(-20, 20);
  same(radius(camera.view), size, "dragged south");
  assert.ok(camera.view.center.lat < -75, `stopped at ${camera.view.center.lat}°`);
  for (let i = 0; i < 3; i++) {
    camera.drag(5, 4);
    camera.drag(-20, 10);
    camera.flick(-20, -300);
    same(radius(camera.view), size, `back and forth ${i}`);
  }
});

test("at the stop each turn of the wheel zooms as far as it asks, wherever the pointer is", () => {
  for (const y of [700, HEIGHT / 2, 200]) {
    const camera = globe(78.3631, 1.27);
    camera.drag(20, 20);
    for (const zoomDelta of [-0.25, -0.25, -0.25, 0.25, 0.25, 0.25]) {
      const asked = radius(camera.view) * 2 ** zoomDelta;
      camera.wheel(zoomDelta, y);
      same(radius(camera.view), asked, `${zoomDelta} about y ${y}, at ${camera.view.center.lat}°`);
    }
  }
});

/*
 * MapLibre raises a moving camera above the terrain while it works out the
 * camera that getZoom() and its siblings return, and calls the constraint on
 * the way. A constraint that reads one of them recurses until the stack ends.
 */
test("a tilt that the terrain lifts ends, and does not call the constraint from itself", () => {
  const frames = [];
  let raised = 0;
  const camera = new ml.Camera({
    store: ml.createMapStore(),
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    minPitch: 0,
    maxPitch: 60,
    bearingSnap: 0,
    zoomSnap: 0,
    renderWorldCopies: true,
    centerClampedToGround: false,
    /* Ground above the camera, wherever it is. */
    terrain: {
      getElevationForLngLat: () => {
        raised += 1;
        return 1e7;
      },
      getElevationAndDEMStateForLngLat: () => ({ elevation: 0, demState: "loaded" }),
      getMinTileElevationForLngLatZoom: () => 0,
      getCoverageIndex: () => null,
    },
    renderLoop: { requestRenderFrame: (callback) => frames.push(callback), cancelRenderFrame: () => {} },
  });
  camera.resize(WIDTH, HEIGHT, true);
  camera.getCanvas = () => ({ style: { width: `${WIDTH}px`, height: `${HEIGHT}px` } });
  camera.jumpTo({ center: [7.4514, 46.9605], zoom: 17.99 });
  camera.setConstrainOverride(poleConstraint(camera, LngLat));
  raised = 0;
  camera.easeTo({ pitch: 60, duration: 1000 });
  for (let i = 0; i < 3; i++) for (const frame of frames.splice(0)) frame();
  assert.ok(raised > 0, "the terrain was asked");
  assert.ok(Number.isFinite(camera.getZoom()));
});

test("the constraint reads no camera from the map while it runs, at the pole limit either", () => {
  let running = false;
  const camera = (value) => () => {
    assert.ok(!running, "read the camera inside the constraint");
    return value;
  };
  const constrain = poleConstraint(
    {
      getCanvas: () => ({ style: { width: `${WIDTH}px`, height: `${HEIGHT}px` } }),
      getCenter: camera({ lat: 78 }),
      getZoom: camera(1.27),
      on: () => {},
    },
    LngLat,
  );
  running = true;
  for (const zoom of [1.27, 17.99]) {
    const { center } = constrain(new LngLat(0, 89), zoom);
    assert.ok(center.lat < 89, `held back at zoom ${zoom}`);
  }
});
