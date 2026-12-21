/* The map: base maps, the RGI layers and the selection. */

import { forgetfulCache } from "./archive.js";
import { fetchJson } from "./catalog.js";
import {
  clampLat,
  GLYPHS,
  LIBERTY_STYLE,
  MAX_LAT,
  MIN_PICK_PX,
  MIN_VISIBLE_FRACTION,
  startView,
  TERRAIN_TILEJSON,
  TIMEOUT_MS,
} from "./config.js";
import { askCompass, watchHeading } from "./heading.js";
import { IMAGERY_PROTOCOL, IMAGERY_TILES, imageryTile } from "./imagery.js";
import { BASE_PAINT, rgiStyle, TOGGLES } from "./styles.js";
import { PREVIEW_SPAN } from "./viewpreview.js";

/** @typedef {import("maplibre-gl").ExpressionSpecification} ExpressionSpecification */

const SELECTION_RED = "#cc3311";
/* How long the browser may take to find the reader: a GPS that starts cold needs more than MapLibre's 6 s. */
const LOCATE_TIMEOUT_MS = 10000;
/* How long the locate button waits before it gives up: the timeout, and time to answer the browser's prompt. */
const LOCATE_WAIT_MS = 30000;
/*
 * A selection dims the rest of the map under a veil of this opacity: grey on
 * the light standard map, whose selection draws its fill again above it, and
 * white on the darker imagery. Imagery has no fill to draw again, so its veil
 * goes under it: the imagery screens onto a grey of the veil's opacity, with
 * the selection cut out in black, which leaves the selection's imagery as it is.
 * There the veil covers the imagery alone, not the lines and labels above it,
 * and shows where tiles have not loaded. A white veil hardly shows on light
 * imagery, but a grey one, as on the standard map, needs a hole cut in it,
 * which no blend can do: it would take the selection's own geometry.
 */
const DIM_OPACITY = { standard: 0.15, imagery: 0.2 };
const DIM_GREY = "#5f6368";
/* Red dashes over solid white, wider than OUTLINE_WIDTH and DIVIDE_WIDTH so that they cover them. */
const SELECTION_WIDTH = ["interpolate", ["linear"], ["zoom"], 0, 2.2, 8, 1.8, 10, 2.4, 12, 2.5];
const SELECTION_UNDER = { "line-color": "#ffffff" };
const SELECTION_LINE = { "line-color": SELECTION_RED, "line-dasharray": [1, 0.8] };
const SELECTION_DOT = {
  "circle-color": SELECTION_RED,
  "circle-radius": ["interpolate", ["linear"], ["zoom"], 0, 4, 6, 5],
  "circle-stroke-color": "#ffffff",
  "circle-stroke-width": 1.5,
};
/* Fainter over the light standard map, which the haze pales. Sky and fog stay clear. */
const ATMOSPHERE = { standard: 0.5, imagery: 0.8 };
const sky = (base) => ({
  "sky-color": "transparent",
  "horizon-color": "transparent",
  "fog-color": "transparent",
  "fog-ground-blend": 1,
  "atmosphere-blend": ATMOSPHERE[base] ?? ATMOSPHERE.standard,
});
/* As on openstreetmap.org, and past most of Esri's imagery. MapLibre's 22 enlarges it eightfold. */
const MAX_ZOOM = 18;
/*
 * The smallest globe: the size it has at this zoom on the equator, about 230 px
 * across. MapLibre's globe lowers the limit away from the equator, where the
 * same zoom draws a larger globe.
 */
const MIN_ZOOM = 0.5;
/* The background on imagery, where the imagery has not loaded yet. */
export const IMAGERY_BACKGROUND = "#3c4043";
/*
 * Over imagery each label's text turns light (see lightText), its halo's
 * lightness turns round, and every halo turns opaque and hard: a soft one
 * loses light text on snow. These are
 * MapLibre's colours when a style gives none.
 */
const LABEL_DEFAULTS = { "text-color": "#000000", "text-halo-color": "rgba(0, 0, 0, 0)" };

/** The [r, g, b, a] of a CSS hex, rgb() or hsl() colour, 0-1; null for any other value. */
function parseColor(value) {
  if (typeof value !== "string") return null;
  const color = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(color);
  if (hex) {
    let digits = hex[1];
    if (digits.length === 3 || digits.length === 4) digits = [...digits].map((d) => d + d).join("");
    if (digits.length !== 6 && digits.length !== 8) return null;
    const [r, g, b, a = 255] = digits.match(/../g).map((pair) => parseInt(pair, 16));
    return [r / 255, g / 255, b / 255, a / 255];
  }
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(color);
  if (!fn) return null;
  const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const number = (part, scale) => (part.endsWith("%") ? parseFloat(part) / 100 : parseFloat(part) / scale);
  const alpha = parts[3] === undefined ? 1 : number(parts[3], 1);
  if (fn[1].startsWith("rgb")) return [number(parts[0], 255), number(parts[1], 255), number(parts[2], 255), alpha];
  const [h, sat, l] = [parseFloat(parts[0]) / 360, number(parts[1], 100), number(parts[2], 100)];
  return [...hslToRgb(h, sat, l), alpha];
}

function hslToRgb(h, s, l) {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [channel(h + 1 / 3), channel(h), channel(h - 1 / 3)];
}

/**
 * `value` with each colour in it, a CSS colour or one in an expression,
 * changed in HSL by `change`, as rgba() with its alpha kept; any other value
 * as it is.
 *
 * @param {(h: number, s: number, l: number) => [number, number, number]} change
 */
function changeHsl(value, change) {
  if (Array.isArray(value)) return value.map((item) => changeHsl(item, change));
  const rgba = parseColor(value);
  if (!rgba) return value;
  const [r, g, b, a] = rgba;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d + 6) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const [r2, g2, b2] = hslToRgb(...change(h, s, l)).map((c) => Math.round(c * 255));
  return `rgba(${r2}, ${g2}, ${b2}, ${Math.round(a * 1000) / 1000})`;
}

/** A colour, or each colour in an expression, with its HSL lightness turned round, l to 1 - l. */
export const invertLightness = (value) => changeHsl(value, (h, s, l) => [h, s, 1 - l]);

/**
 * A label's text colour over imagery: its hue, its saturation doubled, so a
 * lake's greyish blue stays blue, and lightness 1 - s / 4, whatever its lightness was. A grey name turns white,
 * and a full colour, such as a river's blue, a light tint at 75 %, near
 * Mapbox's satellite water labels.
 */
export const lightText = (value) =>
  changeHsl(value, (h, s) => {
    const saturation = Math.min(1, s * 2);
    return [h, saturation, 1 - saturation / 4];
  });

/** A colour, or each colour in an expression, made opaque; a clear one, no halo, stays clear. */
export function opaque(value) {
  if (Array.isArray(value)) return value.map(opaque);
  const rgba = parseColor(value);
  if (!rgba || rgba[3] === 0) return value;
  const [r, g, b] = rgba.map((c) => Math.round(c * 255));
  return `rgba(${r}, ${g}, ${b}, 1)`;
}

/** A label's colours for `base`, from its standard map colours. */
const labelPaint = (paint, base) =>
  base !== "imagery"
    ? paint
    : {
        "text-color": lightText(paint["text-color"] ?? LABEL_DEFAULTS["text-color"]),
        "text-halo-color": opaque(invertLightness(paint["text-halo-color"] ?? LABEL_DEFAULTS["text-halo-color"])),
        "text-halo-blur": 0,
      };
const LABEL_KEYS = /** @type {const} */ (["text-color", "text-halo-color", "text-halo-blur"]);
/*
 * Liberty gives most street names a halo width but no colour, so no halo, and
 * a path's name a halo half as wide: each gets the place names' white one, as
 * wide, which turns dark over imagery like theirs.
 */
const STREET_HALO = { "text-halo-color": "#fff" };
const STREET_HALO_WIDTH = { "text-halo-width": 1 };
/* A fit that would fly longer than this, in ms, jumps there: a far flight is a long wait. */
const FLY_MAX_MS = 2000;
/** @type {ExpressionSpecification} */
const POINTS = ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]];
/* The camera tilt in 3D, in degrees from straight down. */
const TERRAIN_PITCH = 60;
const NONE = { visibility: "none" };
/*
 * The toggled layers that a selection's lift would hide, drawn again above it.
 * The divides are not: they run along the outline, which the lift leaves showing.
 */
const SELECTION_OVERLAYS = ["centerlines"];
const EMPTY = { type: "FeatureCollection", features: [] };
/* The overview rule of rgi-catalog's `tiles.write_overview`. */
const SHAPE_COMPLETE_ZOOM = 10;
const SHAPE_MIN_PX = 3;
const TILE_PX = 512;
const EARTH_RADIUS_M = 6378137;
const MERCATOR_MAX_LAT = 85.0511287798;

/**
 * The zoom from which the tiles hold a glacier or complex as its outline, by
 * the catalog's rule.
 *
 * @param {{ xmin: number, ymin: number, xmax: number, ymax: number }} bbox in degrees
 */
export function shapeMinzoom({ xmin, ymin, xmax, ymax }) {
  const x = (lon) => (EARTH_RADIUS_M * lon * Math.PI) / 180;
  const y = (lat) => {
    const clamped = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat));
    return EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
  };
  const extent = Math.max(x(xmax) - x(xmin), y(ymax) - y(ymin));
  const pixel = (zoom) => (2 * Math.PI * EARTH_RADIUS_M) / (TILE_PX * 2 ** zoom);
  for (let zoom = 0; zoom < SHAPE_COMPLETE_ZOOM; zoom++) if (extent >= SHAPE_MIN_PX * pixel(zoom)) return zoom;
  return SHAPE_COMPLETE_ZOOM;
}
const WORLD = {
  type: "Feature",
  properties: {},
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [-180, -90],
        [180, -90],
        [180, 90],
        [-180, 90],
        [-180, -90],
      ],
    ],
  },
};

let protocol = null;

/**
 * The archive at `url`, read with `cache: "no-store"`. Every tile is a range
 * request to the same URL, and Chrome lets one request per URL write a cache
 * entry at a time, so a view's tiles would queue behind that lock instead of
 * loading at once. The data host marks its responses no-cache, so the cache
 * could at best revalidate a read: a round trip either way. pmtiles sets this
 * flag itself only for Chrome on Windows; the lock is not Windows-only. After
 * an ETag mismatch, an archive replaced mid-session, pmtiles reads with
 * cache: "reload" instead.
 */
function uncachedArchive(url) {
  const { FetchSource, PMTiles } = globalThis.pmtiles;
  const source = new FetchSource(url);
  if (!("chromeWindowsNoCache" in source)) console.warn("pmtiles: FetchSource has no chromeWindowsNoCache flag");
  source.chromeWindowsNoCache = true;
  return new PMTiles(source, forgetfulCache());
}

/** Serves pmtiles:// URLs, the archive at `url` past the HTTP cache. */
function registerProtocol(url) {
  if (!protocol) {
    protocol = new globalThis.pmtiles.Protocol();
    globalThis.maplibregl.addProtocol("pmtiles", protocol.tile);
  }
  if (!protocol.get(url)) protocol.add(uncachedArchive(url));
}

/* A failed read of the RGI source is tried again after 2 s, then after twice as long each time, up to a minute. */
const RETRY_FIRST = 2000;
const RETRY_LONGEST = 60_000;

/**
 * MapLibre adds the source's ID to its errors and data events, and the tile
 * to a tile's.
 *
 * @typedef {{ sourceId?: string, sourceDataType?: string, error?: Error, tile?: { tileID?: { canonical: { x: number, y: number, z: number } } } }} SourceEvent
 */

/**
 * Reads the RGI source at `url` again after a failed read. The archive's
 * reader forgets a failed read, but MapLibre asks for neither the source's
 * TileJSON nor a failed tile again by itself, so the outlines would stay
 * blank. A failed TileJSON reloads the source; failed tiles reload alone,
 * those in view. The wait doubles while retries fail, and starts again at
 * 2 s once the TileJSON or a retried tile loads. Coming back online retries
 * at once.
 *
 * @param {import("maplibre-gl").Map} map
 * @param {string} url
 */
function retrySource(map, url) {
  let failures = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  let sourceFailed = false;
  /* The tiles that failed since the last retry, and those it reloaded, by "z/x/y". */
  /** @type {Map<string, {x: number, y: number, z: number}>} */
  const failed = new Map();
  let retried = new Set();
  const tileKey = (/** @type {SourceEvent} */ event) => {
    const canonical = event.tile?.tileID?.canonical;
    return canonical ? `${canonical.z}/${canonical.x}/${canonical.y}` : null;
  };
  const retry = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (sourceFailed) {
      /** @type {import("maplibre-gl").VectorTileSource} */ (map.getSource("data")).setUrl(`pmtiles://${url}`);
    } else if (failed.size) {
      map.refreshTiles("data", [...failed.values()]);
    }
    retried = new Set(failed.keys());
    sourceFailed = false;
    failed.clear();
  };
  map.on("error", (error) => {
    const event = /** @type {SourceEvent} */ (/** @type {unknown} */ (error));
    if (event.sourceId !== "data" || event.error?.name === "AbortError") return;
    const key = tileKey(event);
    if (key) {
      const { x, y, z } = event.tile.tileID.canonical;
      failed.set(key, { x, y, z });
    } else {
      sourceFailed = true;
    }
    if (timer !== null) return;
    timer = setTimeout(retry, Math.min(RETRY_FIRST * 2 ** failures, RETRY_LONGEST));
    failures += 1;
  });
  map.on("sourcedata", (data) => {
    const event = /** @type {SourceEvent} */ (/** @type {unknown} */ (data));
    if (event.sourceId !== "data") return;
    if (event.sourceDataType === "metadata" || retried.has(tileKey(event))) failures = 0;
  });
  window.addEventListener("online", () => {
    if (sourceFailed || failed.size) retry();
  });
}

/** Liberty's style, which needs no catalog: start it early and pass the promise to createMap. */
export const fetchLiberty = () => fetchJson(LIBERTY_STYLE);

const isSymbol = (layer) => layer.type === "symbol";

/**
 * The standard map's colours of the text labels, Liberty's and RGI's, by
 * layer ID. A complex's member names copy the glacier labels.
 *
 * @returns {Map<string, Record<string, unknown>>}
 */
function labelColors(liberty, rgi) {
  const labels = new Map(
    [...libertyLayers(liberty), ...rgi.layers]
      /* A road shield's text sits on its own white icon, which it keeps on imagery. */
      .filter((layer) => isSymbol(layer) && layer.layout?.["text-field"] && !layer.id.includes("shield"))
      .map((layer) => [layer.id, Object.fromEntries(LABEL_KEYS.map((key) => [key, layer.paint?.[key]]))]),
  );
  if (labels.has("glacier-labels")) labels.set("complex-labels", labels.get("glacier-labels"));
  return labels;
}
const visibility = (on) => (on ? "visible" : "none");

/** The catalog layers that belong to a toggle, by source layer. */
function toggleOf(layer) {
  return Object.keys(TOGGLES).find((name) => TOGGLES[name].includes(layer["source-layer"]));
}

/** Liberty's layers, with its own glacier fill hidden: RGI is the only glacier layer. */
function libertyLayers(liberty) {
  return liberty.layers.map((layer) => {
    const copy = structuredClone(layer);
    if (copy.id === "landcover_ice") copy.layout = { ...copy.layout, ...NONE };
    if (copy.id.startsWith("highway-name")) copy.paint = { ...STREET_HALO, ...copy.paint, ...STREET_HALO_WIDTH };
    return copy;
  });
}

/**
 * Liberty's layers split where the imagery goes: above its fills and lines,
 * below its borders and labels. `covered` names the layers off on imagery:
 * all but the labels and the background, which shows while imagery loads.
 */
function splitLiberty(liberty) {
  const base = libertyLayers(liberty);
  const lastFlat = base.findLastIndex((layer) => !isSymbol(layer));
  const firstBorder = base.findIndex((layer) => layer["source-layer"] === "boundary");
  const cut = firstBorder !== -1 && firstBorder <= lastFlat ? firstBorder : lastFlat + 1;
  const covered = base
    .filter(
      (layer, index) =>
        (index < cut || !isSymbol(layer)) && layer.type !== "background" && layer.layout?.visibility !== "none",
    )
    .map((layer) => layer.id);
  const background = base.find((layer) => layer.type === "background");
  return { base, cut, covered, background };
}

/**
 * One style: Liberty, the imagery layer, the RGI layers and the selection
 * layers. The imagery and the RGI fills and lines go between Liberty's flat
 * layers and its borders and labels (see splitLiberty).
 *
 * @returns {import("maplibre-gl").StyleSpecification}
 */
function buildStyle(liberty, rgi, state) {
  const labels = labelColors(liberty, rgi);
  const { base, cut, covered, background } = splitLiberty(liberty);
  if (state.base === "imagery") {
    for (const layer of base) if (covered.includes(layer.id)) layer.layout = { ...layer.layout, ...NONE };
    if (background) background.paint = { ...background.paint, "background-color": IMAGERY_BACKGROUND };
  }
  const esri = {
    id: "esri",
    type: "raster",
    source: "esri",
    layout: { visibility: visibility(state.base === "imagery") },
  };
  /* What the imagery screens onto while a selection shows (see DIM_OPACITY). */
  const grey = Math.round(255 * DIM_OPACITY.imagery);
  const lift = { "fill-color": "#000000" };
  const imageryDim = [
    {
      id: "imagery-dim",
      type: "fill",
      source: "world",
      layout: NONE,
      paint: { "fill-color": `rgb(${grey}, ${grey}, ${grey})` },
    },
    { id: "imagery-lift", type: "fill", source: "data", "source-layer": "glaciers", layout: NONE, paint: { ...lift } },
    {
      id: "imagery-lift-complex",
      type: "fill",
      source: "data",
      "source-layer": "complexes",
      layout: NONE,
      paint: { ...lift },
    },
  ];

  const basePaint = BASE_PAINT[state.base] ?? BASE_PAINT.standard;
  const selectionWidth = { "line-width": SELECTION_WIDTH };
  const rgiLayers = rgi.layers.map((layer) => {
    const name = toggleOf(layer);
    if (name) layer.layout = { ...layer.layout, visibility: visibility(state.layers.has(name)) };
    if (basePaint[layer.id]) layer.paint = { ...layer.paint, ...basePaint[layer.id] };
    return layer;
  });
  const glaciersFill = rgiLayers.find((layer) => layer.id === "glaciers-fill");
  const glacierLabels = rgiLayers.find((layer) => layer.id === "glacier-labels");
  const glaciersOutline = rgiLayers.find((layer) => layer.id === "glaciers-outline");

  const selection = [
    {
      id: "selection-dim",
      type: "fill",
      source: "world",
      layout: NONE,
      paint: { "fill-color": DIM_GREY, "fill-opacity": DIM_OPACITY.standard },
    },
    {
      id: "selection-fill",
      type: "fill",
      source: "data",
      "source-layer": "glaciers",
      layout: NONE,
      paint: structuredClone(glaciersFill?.paint ?? {}),
    },
    /* A selected complex. The label tiles do not name a glacier's complex, so every glacier name is drawn again above the lift. */
    {
      id: "complex-fill",
      type: "fill",
      source: "data",
      "source-layer": "complexes",
      layout: NONE,
      paint: structuredClone(glaciersFill?.paint ?? {}),
    },
    {
      id: "complex-members",
      type: "line",
      source: "data",
      "source-layer": "glaciers",
      layout: NONE,
      paint: structuredClone(glaciersOutline?.paint ?? {}),
    },
    /* The selection's own centerlines, drawn again above its lift, which hides the plain ones. They show with their toggle. */
    ...SELECTION_OVERLAYS.map((id) => {
      const plain = rgiLayers.find((layer) => layer.id === id);
      return {
        ...structuredClone(plain),
        id: `selection-${id}`,
        layout: { ...structuredClone(plain?.layout ?? {}), ...NONE },
      };
    }),
    {
      id: "selection-under",
      type: "line",
      source: "data",
      "source-layer": "glaciers",
      layout: NONE,
      paint: { ...SELECTION_UNDER, ...selectionWidth },
    },
    {
      id: "selection-outline",
      type: "line",
      source: "data",
      "source-layer": "glaciers",
      layout: NONE,
      paint: { ...SELECTION_LINE, ...selectionWidth },
    },
    {
      id: "selection-dot",
      type: "circle",
      source: "data",
      "source-layer": "glaciers",
      filter: POINTS,
      layout: NONE,
      paint: { ...SELECTION_DOT },
    },
    {
      id: "complex-labels",
      type: "symbol",
      source: "data",
      "source-layer": "glacier-labels",
      ...(glacierLabels?.minzoom === undefined ? {} : { minzoom: glacierLabels.minzoom }),
      ...(glacierLabels?.filter ? { filter: structuredClone(glacierLabels.filter) } : {}),
      layout: { ...structuredClone(glacierLabels?.layout ?? {}), ...NONE },
      paint: structuredClone(glacierLabels?.paint ?? {}),
    },
    {
      id: "complex-under",
      type: "line",
      source: "data",
      "source-layer": "complexes",
      layout: NONE,
      paint: { ...SELECTION_UNDER, ...selectionWidth },
    },
    {
      id: "complex-outline",
      type: "line",
      source: "data",
      "source-layer": "complexes",
      layout: NONE,
      paint: { ...SELECTION_LINE, ...selectionWidth },
    },
    {
      id: "complex-dot",
      type: "circle",
      source: "data",
      "source-layer": "complexes",
      filter: POINTS,
      layout: NONE,
      paint: { ...SELECTION_DOT },
    },
    /* The selection's own dot below its outline zoom, where the tiles may drop its point. */
    {
      id: "selection-point",
      type: "circle",
      source: "selection-point",
      filter: ["<", ["zoom"], ["get", "outline_zoom"]],
      paint: { ...SELECTION_DOT },
    },
    /* The selected name in red, on the plain name's lines. The plain name gives way to it. */
    {
      id: "selection-label",
      type: "symbol",
      source: "data",
      "source-layer": "glacier-labels",
      ...(glacierLabels?.filter ? { filter: structuredClone(glacierLabels.filter) } : {}),
      layout: {
        ...structuredClone(glacierLabels?.layout ?? {}),
        "text-allow-overlap": true,
        ...NONE,
      },
      paint: { "text-color": SELECTION_RED, "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
    },
  ];

  return {
    version: 8,
    /* MapLibre turns the globe into Mercator as it zooms in. */
    projection: { type: "globe" },
    sky: sky(state.base),
    ...(liberty.sprite ? { sprite: liberty.sprite } : {}),
    glyphs: GLYPHS,
    sources: {
      ...liberty.sources,
      ...rgi.sources,
      esri: { type: "raster", tiles: [IMAGERY_TILES], tileSize: 256 },
      world: { type: "geojson", data: WORLD },
      "selection-point": { type: "geojson", data: EMPTY },
    },
    layers: [
      ...base.slice(0, cut),
      ...imageryDim,
      esri,
      ...rgiLayers.filter((layer) => !isSymbol(layer)),
      ...base.slice(cut),
      ...rgiLayers.filter(isSymbol),
      ...selection,
    ].map((layer) =>
      state.base === "imagery" && labels.has(layer.id)
        ? { ...layer, paint: { ...layer.paint, ...labelPaint(labels.get(layer.id), "imagery") } }
        : layer,
    ),
  };
}

/**
 * MapLibre's padding, a number for every side or some of the sides, as four numbers.
 * @param {number | { top?: number, right?: number, bottom?: number, left?: number }} [padding]
 */
function sides(padding = 0) {
  if (typeof padding === "number") return { top: padding, right: padding, bottom: padding, left: padding };
  const { top = 0, right = 0, bottom = 0, left = 0 } = padding ?? {};
  return { top, right, bottom, left };
}

/*
 * How many screen pixels apart a place and the place unproject finds at its
 * screen point may be and still count as one: the terrain's depth is coarse.
 */
const SAME_PLACE_PX = 4;
/* A bbox is drawn on screen as the box around this many points along each side, corners included. */
const BBOX_SAMPLES = 5;

/**
 * The Standard map's picture of a view: a hidden map of OpenFreeMap's Liberty
 * as it comes, its own glaciers included, but without its symbol layers: no
 * labels, icons or shields. It is PREVIEW_SPAN CSS pixels square and made on
 * first use. It draws at the main map's zoom, so it asks for the tiles the
 * main map already holds, from the browser's cache; its pixel ratio shrinks
 * the drawing to the picture's size. `picture(view, px)`
 * resolves with a JPEG data URL, or null when the map fails or takes longer
 * than TIMEOUT_MS.
 */
function standardPictures(liberty) {
  let mini = null;
  let ready = null;
  let px = 0;

  function make(size) {
    const { maplibregl } = globalThis;
    const holder = document.createElement("div");
    holder.className = "picture-map";
    holder.setAttribute("aria-hidden", "true");
    Object.assign(holder.style, { width: `${PREVIEW_SPAN}px`, height: `${PREVIEW_SPAN}px` });
    document.body.append(holder);
    px = size;
    mini = new maplibregl.Map({
      container: holder,
      style: {
        version: 8,
        ...(liberty.sprite ? { sprite: liberty.sprite } : {}),
        sources: liberty.sources,
        layers: liberty.layers.filter((layer) => !isSymbol(layer)),
      },
      center: [0, 0],
      zoom: 0,
      interactive: false,
      attributionControl: false,
      pixelRatio: size / PREVIEW_SPAN,
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });
    ready = new Promise((resolve) => mini.once("load", resolve));
  }

  /* Resolve on the map's next idle, or with false after TIMEOUT_MS. */
  const idle = () =>
    new Promise((resolve) => {
      const done = (value) => {
        clearTimeout(timer);
        mini.off("idle", onIdle);
        resolve(value);
      };
      const onIdle = () => done(true);
      const timer = setTimeout(() => done(false), TIMEOUT_MS);
      mini.on("idle", onIdle);
    });

  /* The last picture, kept while the view and size it shows stay the same: an idle without a move asks again. */
  let last = null;
  return async function picture({ center, zoom }, size) {
    const key = `${center}|${zoom}|${size}`;
    if (last?.key === key) return last.url;
    try {
      if (!mini) make(size);
      else if (size !== px) {
        px = size;
        mini.setPixelRatio(size / PREVIEW_SPAN);
      }
      await ready;
      const settled = idle();
      mini.jumpTo({ center, zoom, bearing: 0, pitch: 0 });
      mini.triggerRepaint();
      const url = (await settled) ? mini.getCanvas().toDataURL("image/jpeg", 0.85) : null;
      last = url ? { key, url } : null;
      return url;
    } catch (error) {
      console.warn("standard picture:", error.message);
      return null;
    }
  };
}

/* MapLibre's own limit for the globe's scale at a latitude. */
const SCALE_MAX_LAT = 85.051129;
const cosLat = (lat) => Math.cos((Math.min(Math.abs(lat), SCALE_MAX_LAT) * Math.PI) / 180);
/* MapLibre's globe turns into the flat Mercator map between these zooms. */
const FLAT_FROM = 11;
const FLAT_AT = 12;
/** The latitude at a Mercator y, 0 at the tiles' north edge and 1 at their south edge. */
const latOfMercatorY = (y) => (360 / Math.PI) * Math.atan(Math.exp(Math.PI * (1 - 2 * y))) - 90;
/* The cosine of the globe's limit at the smallest globes: about 66°, where Google Maps' globe stops. */
const SMALL_GLOBE_COS = 0.4;

/**
 * How far from the equator the centre may go at `zoom`, on a canvas `width`
 * by `height` CSS pixels: the latitude the constraint holds it to.
 *
 * The limit depends on the zoom alone, as MapLibre's own globe limit does:
 * a centre moved at one zoom, as an ease moves it, cannot slip past it.
 * poleConstraint decides how a centre past it moves back.
 *
 * On the globe the centre may come nearer a pole the larger the globe is
 * drawn. With the centre at the limit, the globe's radius R on screen and m
 * the canvas's shorter side, cos(limit) = 0.2 (m / R)^(2/3), so a drag stops
 * near 66° on a globe of radius under m / 3, at 71.5° on one of radius m / 2,
 * 78.5° on one of radius m, and 85.05° from radius 3.5 m. MapLibre's radius
 * is K / cos(lat), where K = 512 * 2^zoom / 2π, which makes this
 * cos(limit) = 0.008 (m / K)^2.
 *
 * On the flat map half the canvas's height stays inside the tiles' edge, as
 * MapLibre's own constraint keeps it, so nothing past the edge shows. The
 * flat map's limit takes over across the zooms where the globe flattens, so
 * the limit does not jump half a canvas at once.
 */
export function poleLimit(zoom, width, height) {
  const side = Math.min(width, height);
  const equatorRadius = (512 * 2 ** zoom) / (2 * Math.PI);
  const onGlobe = Math.min(
    MAX_LAT,
    (Math.acos(Math.min(SMALL_GLOBE_COS, 0.008 * (side / equatorRadius) ** 2)) * 180) / Math.PI,
  );
  const onFlat = latOfMercatorY(height / 2 / (512 * 2 ** zoom));
  const flatness = Math.max(0, Math.min(1, (zoom - FLAT_FROM) / (FLAT_AT - FLAT_FROM)));
  return Math.min(MAX_LAT, onGlobe + (onFlat - onGlobe) * flatness);
}

/** `lat` held to the pole limit at `zoom` on a canvas `width` by `height`. */
const holdFromPoles = (lat, zoom, width, height) => {
  const limit = poleLimit(zoom, width, height);
  return Math.max(-limit, Math.min(limit, lat));
};

/** The globe's radius on screen, in CSS pixels, with the centre at `lat` and the map at `zoom`: MapLibre's. */
const globeRadius = (lat, zoom) => (512 * 2 ** zoom) / (2 * Math.PI * cosLat(lat));

/**
 * The latitude where a globe drawn `radius` pixels across meets the pole
 * limit, on a canvas `width` by `height`: a drag keeps the globe's size, so
 * this is where one stops.
 */
function stopAt(radius, width, height) {
  const zoomAt = (lat) => Math.log2((radius * 2 * Math.PI * cosLat(lat)) / 512);
  if (poleLimit(zoomAt(MAX_LAT), width, height) >= MAX_LAT) return MAX_LAT;
  let [low, high] = [0, MAX_LAT];
  for (let step = 0; step < 40; step++) {
    const lat = (low + high) / 2;
    if (poleLimit(zoomAt(lat), width, height) >= lat) low = lat;
    else high = lat;
  }
  return low;
}

/**
 * The constraint `map` keeps its camera with, as setTransformConstrain takes
 * it: the centre held back from the poles (poleLimit), and the zoom within
 * the map's limits, the lower one by the globe's size, as MapLibre's own
 * constraint keeps it. The canvas's size is the one MapLibre writes into its
 * style before it constrains a resized map, which reads no layout.
 *
 * A centre past the limit moves back as a drag moves it, at the globe's size
 * on screen, to where that size meets the limit (stopAt), so the zoom changes
 * with it. A drag keeps the globe's size: MapLibre moves the centre at the
 * old zoom and then lowers the zoom, and it is the lower zoom that takes the
 * centre past the limit. Held there at that zoom instead, the globe would
 * shrink a little each time a drag reached the stop.
 *
 * The size is the one asked for, but no larger than the globe drawn now. A
 * centre moved at an unchanged zoom, as the last step of the ease after a
 * flick moves it, asks for a larger globe the further it goes toward a pole.
 * Once the globe starts to flatten, the centre stops at the limit for its
 * zoom, as MapLibre's flat map stops it.
 *
 * MapLibre's setZoom keeps only the zoom of an answer, and asks again with
 * the old centre and that zoom; the second ask gets the first answer.
 *
 * The constraint must not read the camera from `map`, not even its zoom limits.
 * While a move runs with terrain on, MapLibre calls it to work out the camera
 * that map.getZoom() and its siblings return, so such a read would call the
 * constraint again without end. It keeps the camera of the last move instead.
 *
 * The wheel first asks how far it may zoom, keeps only the zoom of the answer,
 * and then zooms there. An answer that moved the centre back would count its
 * change of zoom twice, once in the wheel's target and once in the move, and
 * undo two thirds of each step out. So while the wheel works out its frame the
 * constraint keeps to the zoom limits, and the pole limit holds the move.
 *
 * @param {{getCanvas(): HTMLCanvasElement, getCenter(): {lat: number}, getZoom(): number, on(type: "move", listener: () => void): unknown, scrollZoom: {renderFrame(): any}}} map
 * @param {new (lng: number, lat: number) => any} LngLat
 */
export function poleConstraint(map, LngLat) {
  let last = null;
  const read = () => ({ lat: map.getCenter().lat, zoom: map.getZoom() });
  let drawn = read();
  map.on("move", () => {
    drawn = read();
  });
  let wheelAsks = false;
  const wheel = map.scrollZoom;
  const renderFrame = wheel.renderFrame.bind(wheel);
  wheel.renderFrame = () => {
    /* MapLibre keeps the camera it derives here, so that it is not derived without the pole limit below. */
    map.getZoom();
    wheelAsks = true;
    try {
      return renderFrame();
    } finally {
      wheelAsks = false;
    }
  };
  const inLimits = (lat, zoom) => Math.min(Math.max(MIN_ZOOM + Math.log2(cosLat(lat)), zoom), MAX_ZOOM);
  return (lngLat, zoom) => {
    if (wheelAsks) return { center: lngLat, zoom: inLimits(lngLat.lat, zoom) };
    if (last && lngLat.lng === last.lng && lngLat.lat === last.lat && zoom === last.answer.zoom) return last.answer;
    const { style } = map.getCanvas();
    const width = Number.parseFloat(style.width) || 0;
    const height = Number.parseFloat(style.height) || 0;
    let [lat, wanted] = [lngLat.lat, Math.min(zoom, MAX_ZOOM)];
    const limited = holdFromPoles(lat, wanted, width, height);
    if (limited !== lat && wanted >= FLAT_FROM) {
      /* The flat map's scale does not change with latitude, and MapLibre pans it at one zoom. */
      lat = limited;
    } else if (limited !== lat) {
      const radius = Math.min(globeRadius(lat, wanted), globeRadius(drawn.lat, drawn.zoom));
      lat = Math.sign(lat) * stopAt(radius, width, height);
      wanted = Math.log2((radius * 2 * Math.PI * cosLat(lat)) / 512);
    }
    const answer = {
      center: lat === lngLat.lat ? lngLat : new LngLat(lngLat.lng, lat),
      zoom: inLimits(lat, wanted),
    };
    last = lat === lngLat.lat ? null : { lng: lngLat.lng, lat: lngLat.lat, answer };
    return answer;
  };
}

/**
 * Builds the map and resolves once its style has loaded, while the first
 * view's tiles still arrive: the page's controls need the style's layers, not
 * the tiles. MapLibre's `load` waits for every tile in view, seconds on a slow
 * data host. The RGI layers share one source, the catalog's PMTiles file.
 * `liberty` is the promise of fetchLiberty.
 */
export async function createMap(container, catalog, state, liberty = fetchLiberty()) {
  liberty = await liberty;
  const rgi = rgiStyle(catalog.collections.glaciers.pmtilesUrl);
  const labels = labelColors(liberty, rgi);
  /** The plain glacier names' filter, which the selection's name follows. */
  const NAME_LINES = /** @type {ExpressionSpecification} */ (
    rgi.layers.find((layer) => layer.id === "glacier-labels")?.filter ?? true
  );

  registerProtocol(catalog.collections.glaciers.pmtilesUrl);
  const { maplibregl } = globalThis;
  maplibregl.addProtocol(IMAGERY_PROTOCOL, imageryTile);
  const view = state.view ?? startView();
  const startLat = holdFromPoles(clampLat(view.lat), view.zoom, container.clientWidth, container.clientHeight);
  /* The status line holds every credit, so MapLibre adds no attribution control. */
  const map = new maplibregl.Map({
    container,
    style: buildStyle(liberty, rgi, state),
    center: [view.lon, startLat],
    zoom: view.zoom,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    attributionControl: false,
    // Turn and tilt around the point under the pointer, not the center.
    dragRotate: { around: "pointer" },
    /*
     * Past a source's maxzoom MapLibre cuts the deepest tile into smaller ones
     * by default, keeping only the source layers a visible style layer reads,
     * and caches the cut. A layer shown later, such as the complex selection,
     * then finds its source layer missing at those zooms. Undefined stretches
     * the deepest tile instead, with every source layer in it.
     */
    zoomLevelsToOverscale: undefined,
  });
  /*
   * A constraint, unlike transformCameraUpdate, also holds the camera a
   * gesture builds on, so a drag past the limit turns back at once. It
   * replaces MapLibre's own.
   */
  map.setTransformConstrain(poleConstraint(map, maplibregl.LngLat));
  retrySource(map, catalog.collections.glaciers.pmtilesUrl);
  /** @type {Promise<void>} */
  const loaded = new Promise((resolve, reject) => {
    const fail = (event) => {
      if (event?.sourceId || event?.tile) return;
      map.off("error", fail);
      reject(event?.error ?? new Error("The map failed to load"));
    };
    map.on("error", fail);
    map.once("style.load", () => {
      map.off("error", fail);
      resolve();
    });
  });
  await loaded;

  const rgiToggles = rgi.layers.map((layer) => [layer.id, toggleOf(layer)]).filter(([, n]) => n);
  /** @type {(id: string) => ExpressionSpecification} */
  const idFilter = (id) => ["==", ["get", "rgi_id"], id];
  const SELECTION = ["selection-fill", "selection-under", "selection-outline", "selection-dot", "selection-label"];
  const COMPLEX = [
    "complex-fill",
    "complex-members",
    "complex-labels",
    "complex-under",
    "complex-outline",
    "complex-dot",
  ];
  const show = (id, on) => map.setLayoutProperty(id, "visibility", visibility(on));
  /* The base map shown, and what the dimming lifts out: "glacier", "complex" or null for no dimming. */
  let shownBase = state.base;
  let lifted = null;
  const showDim = () => {
    const imagery = shownBase === "imagery";
    show("selection-dim", !imagery && lifted !== null);
    show("imagery-dim", imagery && lifted !== null);
    show("imagery-lift", imagery && lifted === "glacier");
    show("imagery-lift-complex", imagery && lifted === "complex");
    /* A blend draws the imagery off screen every frame, so only while it dims. */
    map.setPaintProperty("esri", "raster-layer-blend", imagery && lifted !== null ? "screen" : "normal");
  };
  /* The toggles that are on, and the glaciers whose centerlines the selection draws again. */
  const toggles = new Set(state.layers);
  let picked = null;
  /* The glacier or complex whose own dot the selection-point layer draws. */
  let pointId = null;
  const setPoint = (id, feature) => {
    pointId = id;
    /** @type {import("maplibre-gl").GeoJSONSource} */ (map.getSource("selection-point")).setData(feature ?? EMPTY);
  };
  const OVERLAY_FILTERS = {
    centerlines: (ids) => ["in", ["get", "rgi_g_id"], ["literal", ids]],
  };
  const showOverlays = () => {
    for (const id of SELECTION_OVERLAYS) {
      if (picked !== null) map.setFilter(`selection-${id}`, OVERLAY_FILTERS[id](picked));
      show(`selection-${id}`, picked !== null && rgiToggles.some(([layer, name]) => layer === id && toggles.has(name)));
    }
  };
  const { covered, background } = splitLiberty(liberty);
  const picture = standardPictures(liberty);
  /* The bearing the arrows' last turn eases to, while it runs. */
  let turnTo = null;
  map.on("moveend", () => {
    if (!map.isMoving()) turnTo = null;
  });
  /*
   * Each camera request takes the next number: every camera method below, and
   * each move by the reader, which MapLibre marks with its input event. A fit
   * that waits for a read moves the camera only if no request came after it.
   */
  let requests = 0;
  map.on("movestart", (event) => {
    if (event?.originalEvent) requests += 1;
  });

  /*
   * MapLibre's geolocate control finds the reader once, fits the camera to the
   * position's accuracy and draws the blue dot with its accuracy circle. The
   * page draws its own button (js/layers.js), and style.css hides the
   * control's. A glacier is often far from a phone mast, so it asks for the GPS.
   */
  /* MapLibre's own zoom limit, and the page's: a flight longer than FLY_MAX_MS jumps. */
  const LOCATE_FIT = { maxZoom: 15, maxDuration: FLY_MAX_MS };
  const geolocate = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true, maximumAge: 0, timeout: LOCATE_TIMEOUT_MS },
    fitBoundsOptions: LOCATE_FIT,
  });
  map.addControl(geolocate);

  /*
   * After a refusal, code 1, MapLibre's control turns off for good: it still
   * moves the camera to later fixes but no longer draws or moves the dot. So
   * from then on neither the cone nor the button's "on" claims a dot.
   */
  let dotFrozen = false;
  geolocate.on("error", (/** @type {{ code: number }} */ { code }) => {
    if (code === 1) dotFrozen = true;
  });

  /*
   * The cone on the dot shows which way the phone points. It is a marker of
   * its own, laid flat on the map, so MapLibre turns it with the map's bearing
   * and tilts it with the pitch. It shows only with the dot and only while
   * the compass gives a heading, which a device without one never does. A
   * failed fix takes it away and stops the compass until the next press.
   */
  const coneElement = document.createElement("div");
  coneElement.className = "location-heading";
  coneElement.hidden = true;
  const cone = new maplibregl.Marker({ element: coneElement, rotationAlignment: "map", pitchAlignment: "map" });
  /** @type {(() => void) | null} */
  let stopCompass = null;
  /* Counts the stops, so a compass allowed only after its fix failed does not start. */
  let compassRun = 0;
  let askingCompass = false;
  const stopCone = () => {
    compassRun += 1;
    cone.remove();
    stopCompass?.();
    stopCompass = null;
    coneElement.hidden = true;
  };
  geolocate.on("geolocate", ({ coords }) => {
    if (dotFrozen) stopCone();
    else cone.setLngLat([coords.longitude, coords.latitude]).addTo(map);
  });
  geolocate.on("error", stopCone);
  geolocate.on("outofmaxbounds", stopCone);
  /* Safari asks for the compass only during a press; a refusal there is asked again at the next one. */
  const startCompass = () => {
    if (stopCompass || askingCompass) return;
    askingCompass = true;
    const run = compassRun;
    askCompass().then((granted) => {
      askingCompass = false;
      if (!granted || stopCompass || run !== compassRun) return;
      stopCompass = watchHeading((heading) => {
        if (heading !== null) cone.setRotation(heading);
        coneElement.hidden = heading === null;
      });
    });
  };

  /*
   * Where the locate button stands: "waiting" from a press until the fix or
   * an error, "on" from the fix until the camera moves the reader's place, and
   * "off" otherwise. MapLibre marks its own camera move to the fix; a resize
   * and the page's camera buttons, which then move about the reader's place
   * (pivot), keep it there.
   * Firefox says nothing when its location prompt is dismissed, so a wait
   * ends on its own after LOCATE_WAIT_MS.
   */
  /** @type {Set<(state: "off" | "waiting" | "on") => void>} */
  const locateListeners = new Set();
  /** @type {"off" | "waiting" | "on"} */
  let locateState = "off";
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let waitTimer;
  const setLocateState = (/** @type {"off" | "waiting" | "on"} */ state) => {
    clearTimeout(waitTimer);
    if (state === "waiting") waitTimer = setTimeout(() => setLocateState("off"), LOCATE_WAIT_MS);
    if (state === locateState) return;
    locateState = state;
    for (const listener of locateListeners) listener(state);
  };
  /** @type {[number, number] | null} The reader's place at the last fix, where the dot is. */
  let fix = null;
  geolocate.on("geolocate", ({ coords }) => {
    fix = [coords.longitude, coords.latitude];
    setLocateState(dotFrozen ? "off" : "on");
  });
  geolocate.on("error", () => setLocateState("off"));
  geolocate.on("outofmaxbounds", () => setLocateState("off"));
  map.on("movestart", (/** @type {any} */ event) => {
    if (locateState !== "on" || event?.geolocateSource || event?.keepsLocation) return;
    if (typeof ResizeObserverEntry !== "undefined" && event?.[0] instanceof ResizeObserverEntry) return;
    setLocateState("off");
  });

  /*
   * Whether `lonLat`, drawn at the screen `point`, is on the near side of the
   * globe. A place on the far side projects onto the near side's disc, so the
   * place must also come back from its screen point: unproject finds the
   * near-side place there.
   */
  const nearSide = ([lng, lat], { x, y }) => {
    const back = map.unproject([x, y]);
    /* Degrees per pixel along a parallel, and along a meridian in Mercator: both shrink with its cosine. */
    const cos = Math.abs(Math.cos((lat * Math.PI) / 180));
    const perPx = (360 / (512 * 2 ** map.getZoom())) * cos;
    const dLng = ((((back.lng - lng) % 360) + 540) % 360) - 180;
    return Math.hypot(dLng * cos, back.lat - lat) <= SAME_PLACE_PX * perPx;
  };

  /**
   * The edges the panels cover now, as MapLibre padding; js/app.js says which through setCover.
   * @type {() => Parameters<typeof sides>[0]}
   */
  let cover = () => 0;

  /*
   * The camera buttons turn, tilt and zoom about the reader's place while the
   * locate button shows it, so the dot stays put even if a panel opened or
   * closed since the fix. Otherwise they move about the middle of the map that
   * the panels leave in view, where the fits and centerOn put what they show,
   * and not about the canvas's middle, which a card or the phone's sheet
   * moves off it. MapLibre's padding would do it too but stays on the map, so
   * the map would slide whenever a panel opens; an `around` place for each
   * ease does not. As easeTo options: `around` that place, or none where it is
   * the canvas's middle or off the globe.
   */
  const pivot = () => {
    if (locateState === "on" && fix) return { around: fix };
    const { top, right, bottom, left } = sides(cover());
    if (left === right && top === bottom) return {};
    const canvas = map.getCanvas();
    const point = { x: (canvas.clientWidth + left - right) / 2, y: (canvas.clientHeight + top - bottom) / 2 };
    const place = map.unproject([point.x, point.y]);
    const back = map.project([place.lng, place.lat]);
    return Math.hypot(back.x - point.x, back.y - point.y) <= SAME_PLACE_PX ? { around: place } : {};
  };
  /* A move about the pivot leaves the reader's place where it is. */
  const KEEPS_LOCATION = { keepsLocation: true };

  const api = {
    map,

    /* Each base map's plain background, which shows before its tiles arrive. */
    backgrounds: { standard: background?.paint?.["background-color"], imagery: IMAGERY_BACKGROUND },

    /** A JPEG data URL of the Standard map around the view's centre, `px` pixels square, or null. */
    standardPicture(px) {
      const { lng, lat } = map.getCenter();
      return picture({ center: [lng, lat], zoom: map.getZoom() }, px);
    },

    setBase(base) {
      shownBase = base;
      show("esri", base === "imagery");
      for (const id of covered) show(id, base !== "imagery");
      if (background) {
        const color = base === "imagery" ? IMAGERY_BACKGROUND : background.paint?.["background-color"];
        map.setPaintProperty(background.id, "background-color", color);
      }
      const paint = BASE_PAINT[base];
      /* A selection's centerlines and a complex's member outlines copy the plain layers' paint. */
      const copies = [
        ["complex-members", "glaciers-outline"],
        ...SELECTION_OVERLAYS.map((id) => [`selection-${id}`, id]),
      ];
      for (const [id, plain] of [...Object.keys(paint).map((id) => [id, id]), ...copies]) {
        for (const [key, value] of Object.entries(paint[plain] ?? {})) {
          map.setPaintProperty(id, /** @type {Parameters<typeof map.setPaintProperty>[1]} */ (key), value);
        }
      }
      for (const [id, colors] of labels) {
        for (const [key, value] of Object.entries(labelPaint(colors, base))) {
          map.setPaintProperty(id, /** @type {Parameters<typeof map.setPaintProperty>[1]} */ (key), value);
        }
      }
      showDim();
      map.setSky(sky(base));
      map.setPaintProperty("selection-fill", "fill-opacity", paint["glaciers-fill"]["fill-opacity"]);
      map.setPaintProperty("complex-fill", "fill-opacity", paint["glaciers-fill"]["fill-opacity"]);
    },

    setToggle(name, on) {
      for (const [id, owner] of rgiToggles) if (owner === name) show(id, on);
      if (on) toggles.add(name);
      else toggles.delete(name);
      showOverlays();
    },

    select(rgiId) {
      const on = rgiId !== null && rgiId !== undefined;
      if (rgiId !== pointId) setPoint(null);
      if (on) {
        map.setFilter("selection-fill", idFilter(rgiId));
        map.setFilter("imagery-lift", idFilter(rgiId));
        map.setFilter("selection-under", idFilter(rgiId));
        map.setFilter("selection-outline", idFilter(rgiId));
        map.setFilter("selection-dot", ["all", POINTS, idFilter(rgiId)]);
        map.setFilter("selection-label", ["all", NAME_LINES, idFilter(rgiId)]);
      }
      for (const id of COMPLEX) show(id, false);
      for (const id of SELECTION) show(id, on);
      lifted = on ? "glacier" : null;
      showDim();
      picked = on ? [rgiId] : null;
      showOverlays();
    },

    /**
     * Select a complex as a glacier is selected, or clear it with null. Its
     * centerlines show once `glacierIds`, its glaciers, are given.
     */
    selectComplex(complexId, glacierIds = []) {
      const on = complexId !== null && complexId !== undefined;
      if (complexId !== pointId) setPoint(null);
      if (on) {
        map.setFilter("complex-fill", idFilter(complexId));
        map.setFilter("imagery-lift-complex", idFilter(complexId));
        map.setFilter("complex-members", ["==", ["get", "complex_id"], complexId]);
        map.setFilter("complex-under", idFilter(complexId));
        map.setFilter("complex-outline", idFilter(complexId));
        map.setFilter("complex-dot", ["all", POINTS, idFilter(complexId)]);
      }
      for (const id of SELECTION) show(id, false);
      for (const id of COMPLEX) show(id, on);
      lifted = on ? "complex" : null;
      showDim();
      picked = on ? glacierIds : null;
      showOverlays();
    },

    /**
     * Draw the dot of the selected glacier or complex `id` from its row, at
     * RGI's point and below the zoom of its outline, as the catalog's tiles
     * do. A row without a point or bbox draws none. Selecting another ID or
     * none clears it.
     *
     * @param {string} id
     * @param {{ cenlon?: number, cenlat?: number, bbox?: { xmin: number, ymin: number, xmax: number, ymax: number } } | null} row
     */
    selectPoint(id, row) {
      const { cenlon, cenlat, bbox } = row ?? {};
      const known =
        [cenlon, cenlat].every(Number.isFinite) &&
        bbox &&
        ["xmin", "ymin", "xmax", "ymax"].every((key) => Number.isFinite(bbox[key]));
      setPoint(
        id,
        known
          ? {
              type: "Feature",
              properties: { outline_zoom: shapeMinzoom(bbox) },
              geometry: { type: "Point", coordinates: [cenlon, cenlat] },
            }
          : null,
      );
    },

    /**
     * Add or remove the terrain. By default the camera tilts to 3D, or levels
     * and faces north for 2D; with `move: false` it stays where it is.
     */
    setTerrain(on, { move = true } = {}) {
      if (on && !map.getSource("terrain")) {
        map.addSource("terrain", {
          type: "raster-dem",
          url: TERRAIN_TILEJSON,
          tileSize: 512,
          encoding: "terrarium",
        });
      }
      map.setTerrain(on ? { source: "terrain", exaggeration: 1 } : null);
      if (!move) return;
      requests += 1;
      map.easeTo({ ...(on ? { pitch: TERRAIN_PITCH } : { pitch: 0, bearing: 0 }), ...pivot() }, KEEPS_LOCATION);
    },

    /**
     * Turn the map by `degrees`; a positive turn is counter-clockwise. A turn
     * asked for while the last one runs adds to its target, so quick clicks
     * add up to whole steps.
     */
    rotateBy(degrees) {
      requests += 1;
      const from = turnTo !== null && map.isMoving() ? turnTo : map.getBearing();
      map.easeTo({ bearing: from + degrees, ...pivot() }, KEEPS_LOCATION);
      turnTo = from + degrees;
    },

    /** Face north and level the camera. */
    faceNorth() {
      requests += 1;
      map.easeTo({ bearing: 0, pitch: 0, ...pivot() }, KEEPS_LOCATION);
    },

    /**
     * Level the camera and keep its bearing. With `afterTilt` it levels about
     * the canvas's middle, which MapLibre's tilt by hand turns about, so the
     * two cancel out.
     */
    level({ afterTilt = false } = {}) {
      requests += 1;
      if (afterTilt) map.easeTo({ pitch: 0 });
      else map.easeTo({ pitch: 0, ...pivot() }, KEEPS_LOCATION);
    },

    /**
     * Whether `lonLat` shows on the canvas less `padding`, the edges that the
     * panels cover (MapLibre's padding: a number or `{ top, right, bottom, left }`),
     * on the near side of the globe.
     */
    inView(lonLat, padding) {
      const { top, right, bottom, left } = sides(padding);
      const canvas = map.getCanvas();
      const point = map.project(lonLat);
      const { x, y } = point;
      if (!(x >= left && x <= canvas.clientWidth - right && y >= top && y <= canvas.clientHeight - bottom))
        return false;
      return nearSide(lonLat, point);
    },

    /**
     * How well `bbox` shows on the canvas less `padding` (as for inView), or
     * null where it shows nowhere: 360° or more wide, or with a part on the
     * globe's far side or where MapLibre cannot draw it. On screen the bbox is
     * the box around its projected edges. `fraction` is the share of that box
     * in the open map, `sizePx` its larger side in CSS pixels, and `fits`
     * whether it fits in the open map at all. A bbox across the antimeridian
     * runs on past 180°; it is measured at its copy next to the view's centre.
     */
    bboxVisibility({ xmin, ymin, xmax, ymax }, padding) {
      const east = xmax < xmin ? xmax + 360 : xmax;
      if (east - xmin >= 360) return null;
      const turn = Math.round((map.getCenter().lng - (xmin + east) / 2) / 360) * 360;
      const drawn = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      const step = BBOX_SAMPLES - 1;
      for (let i = 0; i <= step; i += 1) {
        for (let j = 0; j <= step; j += 1) {
          /** @type {[number, number]} */
          const place = [xmin + turn + ((east - xmin) * i) / step, clampLat(ymin + ((ymax - ymin) * j) / step)];
          const point = map.project(place);
          if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !nearSide(place, point)) return null;
          drawn.x0 = Math.min(drawn.x0, point.x);
          drawn.y0 = Math.min(drawn.y0, point.y);
          drawn.x1 = Math.max(drawn.x1, point.x);
          drawn.y1 = Math.max(drawn.y1, point.y);
        }
      }
      const { top, right, bottom, left } = sides(padding);
      const canvas = map.getCanvas();
      const open = { x0: left, y0: top, x1: canvas.clientWidth - right, y1: canvas.clientHeight - bottom };
      /* The share of the span a0..a1 inside b0..b1; a span of no length is in or out. */
      const share = (a0, a1, b0, b1) =>
        a1 > a0 ? Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / (a1 - a0) : Number(a0 >= b0 && a0 <= b1);
      const [width, height] = [drawn.x1 - drawn.x0, drawn.y1 - drawn.y0];
      return {
        fraction: share(drawn.x0, drawn.x1, open.x0, open.x1) * share(drawn.y0, drawn.y1, open.y0, open.y1),
        sizePx: Math.max(width, height),
        fits: width <= open.x1 - open.x0 && height <= open.y1 - open.y0,
      };
    },

    /**
     * Whether a picked glacier's or complex's `bbox` needs a fit to be seen
     * well on the canvas less `padding`: when less than MIN_VISIBLE_FRACTION
     * of it shows, when it is under MIN_PICK_PX across, too small to make out,
     * or when it is larger than the open map, which a fit zooms out to show.
     */
    needsFit(bbox, padding) {
      const seen = api.bboxVisibility(bbox, padding);
      return seen === null || seen.fraction < MIN_VISIBLE_FRACTION || seen.sizePx < MIN_PICK_PX || !seen.fits;
    },

    /**
     * Ease the map so `lonLat` lands in the middle of the canvas less `padding`,
     * at the same zoom, bearing and pitch. MapLibre's own `padding` would stay
     * on the map after the move, so the point is placed by an offset instead.
     */
    centerOn(lonLat, padding) {
      requests += 1;
      const { top, right, bottom, left } = sides(padding);
      map.easeTo({ center: lonLat, offset: [(left - right) / 2, (top - bottom) / 2] });
    },

    fitBbox({ xmin, ymin, xmax, ymax }, padding, options = {}) {
      requests += 1;
      map.fitBounds(
        [
          [xmin, clampLat(ymin)],
          [xmax, clampLat(ymax)],
        ],
        /*
         * MapLibre's fit faces north unless told otherwise; it keeps the
         * reader's turn instead. A flight longer than FLY_MAX_MS jumps.
         */
        { padding, bearing: map.getBearing(), maxDuration: FLY_MAX_MS, ...options },
      );
    },

    jumpTo(options) {
      requests += 1;
      map.jumpTo(options);
    },

    zoomIn() {
      requests += 1;
      map.zoomTo(map.getZoom() + 1, pivot(), KEEPS_LOCATION);
    },

    zoomOut() {
      requests += 1;
      map.zoomTo(map.getZoom() - 1, pivot(), KEEPS_LOCATION);
    },

    /**
     * Say which edges the panels cover, as a function that returns MapLibre's
     * padding at the time of a move. The camera buttons turn, tilt and zoom
     * about the middle of the rest; a new camera button should too.
     */
    setCover(read) {
      cover = read;
    },

    /**
     * Ask the browser for the reader's position and show it with room for the
     * panels, as the page's other fits do, or answer false when the browser
     * has no geolocation. The position comes later, so the press counts as a
     * camera request now. Until MapLibre has set the control up, a press
     * does nothing. The first press that asks also asks for the compass:
     * Safari asks for the motion sensors only during a press.
     */
    locate(padding) {
      if (!navigator.geolocation) return false;
      geolocate.options.fitBoundsOptions = { ...LOCATE_FIT, padding };
      if (!geolocate.trigger()) return true;
      requests += 1;
      setLocateState("waiting");
      startCompass();
      return true;
    },

    /** Hear where the locate button stands: "waiting" for a fix, "on" the reader's location, or "off". */
    onLocateState(callback) {
      locateListeners.add(callback);
    },

    /** Hear why the browser gave no position, as the Geolocation API's error code. */
    onLocateError(callback) {
      geolocate.on("error", (event) => callback(event.code));
    },

    /**
     * Run `move` with what `read` resolves to, unless a camera request came
     * after this call; a later fitLater is one too. A failed read moves
     * nothing. The promise returned settles once `move` has run or been dropped.
     */
    fitLater(read, move) {
      const mine = ++requests;
      return read.then(
        (value) => {
          if (mine === requests) move(value);
        },
        () => {},
      );
    },

    /**
     * The properties of the glacier outline under a screen point, or null. The
     * low-zoom dots are not clickable: each stands for the largest of the
     * glaciers in its pixel, so a click there picks one at random.
     */
    glacierAt(point) {
      const [x, y] = Array.isArray(point) ? point : [point.x, point.y];
      const [hit] = map.queryRenderedFeatures([x, y], { layers: ["glaciers-fill"] });
      return hit ? hit.properties : null;
    },

    onMove(callback) {
      map.on("moveend", () => {
        const { lng, lat } = map.getCenter();
        callback({ zoom: map.getZoom(), lat, lon: lng });
      });
    },

    /** Follow the camera's bearing and pitch through every move, gestures and animations alike. */
    onCamera(callback) {
      map.on("move", () => callback({ bearing: map.getBearing(), pitch: map.getPitch() }));
    },

    /**
     * Hear the tilts the reader makes, with the pitch the camera ends at.
     * MapLibre marks a gesture's or a key's events with the input event; the
     * page's own camera moves carry none and are not heard. The callback waits
     * until MapLibre has finished the gesture and the camera is at rest: an
     * ease started inside pitchend would be cut off by the bearing snap that
     * follows it, or would stop the gesture's glide, and a touch tilt ends
     * with a second pitchend after its glide. The last tilt wins.
     */
    onTilt(callback) {
      let latest = 0;
      map.on("pitchend", (event) => {
        if (!event?.originalEvent) return;
        const tilt = ++latest;
        const atRest = () => {
          if (tilt !== latest) return;
          if (map.isMoving()) map.once("moveend", () => setTimeout(atRest, 0));
          else callback(map.getPitch());
        };
        setTimeout(atRest, 0);
      });
    },
  };
  return api;
}
