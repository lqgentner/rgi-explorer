/* Coordinates read from the search, and the forms the place pin copies. */

import assert from "node:assert/strict";
import test from "node:test";

import { formatCoord, formatDecimal, formatDms, parseCoords } from "../js/coords.js";

const AT = { lat: -52.8, lon: -73.1 };
const near = (actual, expected) =>
  assert.ok(
    actual && Math.abs(actual.lat - expected.lat) < 1e-9 && Math.abs(actual.lon - expected.lon) < 1e-9,
    `${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`,
  );

test("signed decimal degrees, apart by a comma, a semicolon, a slash or space", () => {
  for (const q of [
    "-52.800000, -73.100000",
    "-52.8,-73.1",
    "-52.8 -73.1",
    "-52.8; -73.1",
    "-52.8/-73.1",
    " -52.8 ,  -73.1 ",
  ]) {
    near(parseCoords(q), AT);
  }
  near(parseCoords("+46.5, 8"), { lat: 46.5, lon: 8 });
  near(parseCoords("0, 0"), { lat: 0, lon: 0 });
  near(parseCoords("46, 5"), { lat: 46, lon: 5 });
  near(parseCoords("46.5,8"), { lat: 46.5, lon: 8 });
});

test("hemisphere letters before or after every number, in any case", () => {
  for (const q of ["52.8 S 73.1 W", "52.8S, 73.1W", "52.8S73.1W", "S 52.8 W 73.1", "S52.8W73.1", "s52.8 w73.1"]) {
    near(parseCoords(q), AT);
  }
  near(parseCoords("73.1 W 52.8 S"), AT);
  near(parseCoords("46.5N 7.9"), { lat: 46.5, lon: 7.9 });
  near(parseCoords("46.5 N 7.9"), { lat: 46.5, lon: 7.9 });
  near(parseCoords("46.5N, 7.9"), { lat: 46.5, lon: 7.9 });
  near(parseCoords("52.8 S, -73.1"), AT);
});

test("degrees with minutes, and with seconds, in ASCII or typographic marks", () => {
  for (const q of [
    `52°48'00.0"S 73°06'00.0"W`,
    "52°48′00″S 73°06′00″W",
    "52º48’00”S 73º06’00”W",
    "52°48'00''S 73°06'00''W",
    "52°48′00′′S 73°06′00′′W",
    "52° 48' S, 73° 6' W",
    "52°48.0'S 73°6.0'W",
    "52.8°S 73.1°W",
  ]) {
    near(parseCoords(q), AT);
  }
  near(parseCoords("52° 48.5' S, 73° 6' W"), { lat: -(52 + 48.5 / 60), lon: -73.1 });
  near(parseCoords("−52.8, −73.1"), AT);
});

test("the first number is the latitude, unless only the other order is valid", () => {
  near(parseCoords("-73.1, -52.8"), { lat: -73.1, lon: -52.8 });
  near(parseCoords("120, 45"), { lat: 45, lon: 120 });
  near(parseCoords("-170.5 -60"), { lat: -60, lon: -170.5 });
});

test("text that is no pair of coordinates names none", () => {
  for (const q of [
    "",
    "52.8",
    "Aletsch",
    "Route 66",
    "1234",
    "12-34",
    "11-02596",
    "G-11-02596",
    "RGI2000-v7.0-G-11-02596",
    "91, 181",
    "95, 95",
    "52.8 N 73.1 N",
    "52.8 E 73.1 W",
    "-52.8 S, 73.1 W",
    "S 52.8 S",
    "52°60' S 73 W",
    `52°48'60"S 73 W`,
    "52.5°30' S 73 W",
    "1 2 3",
    "46,5",
    `${"1 ".repeat(50)}x`,
  ]) {
    assert.equal(parseCoords(q), null, q);
  }
});

test("both copied forms read back", () => {
  for (const [lat, lon] of [
    [-52.8, -73.1],
    [46.480362, 7.972367],
    [89.99999, -179.99999],
    [0, 0],
  ]) {
    const back = parseCoords(formatDecimal(lat, lon));
    near(back, { lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) });
    const dms = parseCoords(formatDms(lat, lon));
    assert.ok(Math.abs(dms.lat - lat) < 0.05 / 3600 && Math.abs(dms.lon - lon) < 0.05 / 3600, formatDms(lat, lon));
  }
});

test("decimal degrees to five places, without a minus on zero", () => {
  assert.equal(formatDecimal(-52.8, -73.1), "-52.80000, -73.10000");
  assert.equal(formatDecimal(-0.000001, 7), "0.00000, 7.00000");
  assert.equal(formatDecimal(1, -0.000001), "1.00000, 0.00000");
});

test("degrees, minutes and seconds to a tenth, carried when they round up", () => {
  assert.equal(formatDms(-52.8, -73.1), `52°48'00.0"S 73°06'00.0"W`);
  assert.equal(formatDms(46.480362, 7.972367), `46°28'49.3"N 7°58'20.5"E`);
  assert.equal(formatDms(45.99999999, 0), `46°00'00.0"N 0°00'00.0"E`);
  assert.equal(formatDms(-0.000001, -0.000001), `0°00'00.0"N 0°00'00.0"E`);
});

test("the card's form: four decimals and a hemisphere", () => {
  assert.equal(formatCoord(46.480362, 7.972367), "46.4804° N, 7.9724° E");
  assert.equal(formatCoord(-12.5, -70.25), "12.5000° S, 70.2500° W");
});
