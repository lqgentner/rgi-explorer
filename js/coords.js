/*
 * Coordinates typed or pasted into the search, and the two forms the place
 * pin copies: decimal degrees and degrees, minutes and seconds. Each form the
 * pin copies reads back here.
 */

/*
 * One coordinate's number: decimal degrees, or whole degrees with minutes and
 * maybe seconds. Minutes and seconds need their marks, so two plain numbers
 * stay two coordinates.
 */
const NUMBER =
  "([-+])?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:°\\s*(?:(\\d+(?:\\.\\d+)?)\\s*'\\s*(?:(\\d+(?:\\.\\d+)?)\\s*\"\\s*)?)?)?";
/*
 * A hemisphere letter goes before every number or after every number. After
 * is tried first: "46.5N 7.9" is 46.5° N, not 7.9° N.
 */
const LETTER = "([NSEW])?\\s*";
const BEFORE = `(${LETTER}${NUMBER})`;
const AFTER = `(${NUMBER}${LETTER})`;
/* Two coordinates, apart by a comma, a semicolon, a slash or space, or by nothing after a mark or a letter. */
const SEPARATOR = "(\\s*[,;/]?\\s*)";
const PAIRS = [
  { pattern: new RegExp(`^${AFTER}${SEPARATOR}${AFTER}$`, "i"), letterFirst: false },
  { pattern: new RegExp(`^${BEFORE}${SEPARATOR}${BEFORE}$`, "i"), letterFirst: true },
];

const MAX_LENGTH = 80;

/**
 * The marks pasted text uses for degrees, minutes, seconds and minus, in the forms NUMBER reads.
 * @type {[RegExp, string][]}
 */
const MARKS = [
  [/[º˚]/g, "°"],
  [/[″“”]/g, '"'],
  [/[′‘’´`]/g, "'"],
  [/''/g, '"'],
  [/[−–]/g, "-"],
];

/*
 * One coordinate's value, and the axis its letter names, from its groups:
 * [letter, sign, degrees, minutes, seconds]. Null where they disagree.
 */
function partOf([letter, sign, degrees, minutes, seconds]) {
  const hemisphere = letter?.toUpperCase();
  if (hemisphere && sign) return null;
  if (minutes !== undefined && degrees.includes(".")) return null;
  if (seconds !== undefined && minutes.includes(".")) return null;
  const [m, s] = [Number(minutes ?? 0), Number(seconds ?? 0)];
  if (m >= 60 || s >= 60) return null;
  const size = Number(degrees) + m / 60 + s / 3600;
  const negative = sign === "-" || hemisphere === "S" || hemisphere === "W";
  return {
    value: negative ? -size : size,
    axis: hemisphere === "N" || hemisphere === "S" ? "lat" : hemisphere === "E" || hemisphere === "W" ? "lon" : null,
  };
}

/* The two coordinates of a match, or null. Groups: part, its five, separator, part, its five. */
function pairOf(match, letterFirst) {
  const groups = match.slice(1);
  const [text1, separator, text2] = [groups[0], groups[6], groups[7]];
  /* "1234" or "12-34" is no pair: two numbers need something between them. */
  if (!separator && /\d$/.test(text1) && /^[-+\d]/.test(text2)) return null;
  /* "46,5" is one number with a decimal comma. */
  if (separator === "," && /^\d+$/.test(text1) && /^\d+$/.test(text2)) return null;
  /* Letters first, the groups run letter, sign, degrees...; letters last, sign, degrees..., letter. */
  const order = (five) => (letterFirst ? five : [five[4], ...five.slice(0, 4)]);
  const first = partOf(order(groups.slice(1, 6)));
  const second = partOf(order(groups.slice(8, 13)));
  return first && second ? [first, second] : null;
}

/**
 * The place a query names as coordinates, or null when it names none. Without
 * hemisphere letters the first number is the latitude, unless only the other
 * order is valid. A latitude beyond ±90° or a longitude beyond ±180° names none.
 *
 * @param {string} text
 * @returns {{lat: number, lon: number} | null}
 */
export function parseCoords(text) {
  /* No pair of coordinates is longer; a long paste would only make the patterns backtrack. */
  if (text.length > MAX_LENGTH) return null;
  let normal = text.trim().replace(/\s+/g, " ");
  for (const [mark, plain] of MARKS) normal = normal.replace(mark, plain);
  let pair = null;
  for (const { pattern, letterFirst } of PAIRS) {
    const match = pattern.exec(normal);
    pair = match && pairOf(match, letterFirst);
    if (pair) break;
  }
  if (!pair) return null;
  const [first, second] = pair;

  let lat;
  let lon;
  if (first.axis || second.axis) {
    const firstAxis = first.axis ?? (second.axis === "lat" ? "lon" : "lat");
    const secondAxis = second.axis ?? (firstAxis === "lat" ? "lon" : "lat");
    if (firstAxis === secondAxis) return null;
    [lat, lon] = firstAxis === "lat" ? [first.value, second.value] : [second.value, first.value];
  } else if (Math.abs(first.value) > 90 && Math.abs(second.value) <= 90) {
    [lat, lon] = [second.value, first.value];
  } else {
    [lat, lon] = [first.value, second.value];
  }
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  /* -0 reads as 0. */
  return { lat: lat + 0, lon: lon + 0 };
}

/** "46.4804° N, 7.9724° E": the card's and the search's form. */
export function formatCoord(lat, lon) {
  const part = (v, pos, neg) => `${Math.abs(v).toFixed(4)}° ${v < 0 ? neg : pos}`;
  return `${part(lat, "N", "S")}, ${part(lon, "E", "W")}`;
}

/** "-52.80000, -73.10000": signed degrees to five decimals, about a metre. */
export function formatDecimal(lat, lon) {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`.replace(/-(0\.0+)(?=,|$)/g, "$1");
}

/* 52°48'00.0"S: whole degrees and minutes, seconds to a tenth, about 3 m. */
function dms(value, pos, neg) {
  const tenths = Math.round(Math.abs(value) * 36000);
  const degrees = Math.floor(tenths / 36000);
  const minutes = Math.floor((tenths % 36000) / 600);
  const seconds = (tenths % 600) / 10;
  const hemisphere = value < 0 && tenths > 0 ? neg : pos;
  return `${degrees}°${String(minutes).padStart(2, "0")}'${seconds.toFixed(1).padStart(4, "0")}"${hemisphere}`;
}

/** `52°48'00.0"S 73°06'00.0"W`. */
export function formatDms(lat, lon) {
  return `${dms(lat, "N", "S")} ${dms(lon, "E", "W")}`;
}
