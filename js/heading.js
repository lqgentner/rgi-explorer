/*
 * The phone's compass: which way the top of the screen points, in degrees
 * clockwise from north. The map draws it as a cone on the location dot.
 * Only the device's own sensors take part; nothing leaves the browser.
 */

/* How far each reading moves the shown heading toward itself. The magnetometer is noisy. */
const SMOOTHING = 0.2;

/**
 * Ask for the motion sensors where the browser asks for them first, as iOS
 * Safari does. Safari asks only during a press, so call this from the press
 * itself, before anything awaits. Resolves true when the sensors may be read.
 *
 * @returns {Promise<boolean>}
 */
export function askCompass() {
  const Orientation = /** @type {any} */ (globalThis.DeviceOrientationEvent);
  if (typeof Orientation?.requestPermission !== "function") return Promise.resolve(Boolean(Orientation));
  return Orientation.requestPermission().then(
    (/** @type {string} */ answer) => answer === "granted",
    () => false,
  );
}

/**
 * The heading an orientation event gives, turned by the screen's rotation, or
 * null when the event has none tied to north. Safari gives the compass
 * heading itself, and a negative one while the compass is uncalibrated.
 * Elsewhere an absolute alpha counts counter-clockwise from north.
 *
 * @param {{ alpha?: number | null, absolute?: boolean, webkitCompassHeading?: number }} event
 * @param {number} screenAngle  the screen's rotation from portrait, clockwise, in degrees
 * @returns {number | null}
 */
export function headingOf(event, screenAngle) {
  let heading;
  if (typeof event.webkitCompassHeading === "number") {
    if (event.webkitCompassHeading < 0) return null;
    heading = event.webkitCompassHeading;
  } else if (event.absolute && typeof event.alpha === "number") {
    heading = 360 - event.alpha;
  } else {
    return null;
  }
  return (((heading + screenAngle) % 360) + 360) % 360;
}

/* The screen's rotation from portrait. Safari before 16.4 gives it only as window.orientation. */
const screenAngle = () => window.screen.orientation?.angle ?? /** @type {any} */ (window).orientation ?? 0;

/**
 * Call `callback` with the smoothed heading at most once a frame, from the
 * first reading on, and with null when the readings lose north, as Safari's do
 * while its compass is uncalibrated. A device without a compass never calls
 * it. The smoothing averages directions, not numbers, so 359° and 1° average
 * to 0°, not 180°.
 *
 * @param {(heading: number | null) => void} callback
 * @returns {() => void}  stops listening
 */
export function watchHeading(callback) {
  /* Chrome gives north only in its own event; Safari and Firefox give it in the plain one. */
  const type = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
  let east = 0;
  let north = 0;
  let seen = false;
  let frame = 0;
  const show = () => {
    frame = 0;
    const degrees = (Math.atan2(east, north) * 180) / Math.PI;
    callback((degrees + 360) % 360);
  };
  /** @param {Event} event */
  const read = (event) => {
    const heading = headingOf(/** @type {any} */ (event), screenAngle());
    if (heading === null) {
      if (!seen) return;
      seen = false;
      cancelAnimationFrame(frame);
      frame = 0;
      callback(null);
      return;
    }
    const radians = (heading * Math.PI) / 180;
    const step = seen ? SMOOTHING : 1;
    east += (Math.sin(radians) - east) * step;
    north += (Math.cos(radians) - north) * step;
    seen = true;
    frame ||= requestAnimationFrame(show);
  };
  window.addEventListener(type, read);
  return () => {
    window.removeEventListener(type, read);
    cancelAnimationFrame(frame);
    frame = 0;
  };
}
