/*
 * Startup and wiring. Reads the page state and the catalog, builds the map,
 * and connects the search, the controls, the status line, the glacier card, the
 * complex panel and "Use this data". Every change of state is written back to the page address.
 */

import { mountCard } from "./card.js";
import { loadCatalog } from "./catalog.js";
import { mountCompass } from "./compass.js";
import { mountComplexCard } from "./complexcard.js";
import { GLACIERS_FOOTER_FETCH, resolveCatalogUrl, SAMPLE_GLACIER, TIMEOUT_MS } from "./config.js";
import { mountLayers, mountLocate, mountTerrain, mountZoom, showLocateState } from "./layers.js";
import { createMap, fetchLiberty, IMAGERY_BACKGROUND } from "./map.js";
import { findRow, openParquet, readColumns, readRow, rowGroupOf, SEARCH_COLUMNS } from "./parquet.js";
import { findPhotos } from "./photo.js";
import { mountPlacePin } from "./placepin.js";
import { openPrivacy } from "./privacy.js";
import { buildGlacierIndex } from "./search.js";
import { mountSearch } from "./searchbox.js";
import { initSheet, onLevel, popupPadding, setSheetLevel } from "./sheet.js";
import { parseState, writeState } from "./state.js";
import { mountStatus } from "./status.js";
import { mountTour } from "./tour.js";
import { copyText, el, h, PHONE, placeBubble, roomOf, scrollbarWidth, scrollerOf } from "./ui.js";
import { mountUseData } from "./usedata.js";
import { onViewerToggle } from "./viewer.js";
import { mountHelp, mountWelcome, welcomeTitle } from "./welcome.js";

const CARD_WIDTH = 408;
const GAP = 24;
/* The phone's search bar covers the top of the map. */
const PHONE_TOP = 72;
const PLACE_ZOOM = 12;
/*
 * A glacier or complex fit leaves this share of its size free on every side,
 * and stops at FIT_MAX_ZOOM, so the map around it shows for orientation.
 */
const FIT_MARGIN = 0.5;
const FIT_MAX_ZOOM = 15;
/*
 * How a glacier or complex that opens moves the map: ALWAYS fits it, as a
 * shared link without a view does; IF_NEEDED fits it only when it is not
 * already well in view (see needsFit in map.js), as a pick on the map, in a
 * panel or in search does. A falsy fit leaves the map alone.
 */
const ALWAYS = "always";
const IF_NEEDED = "if-needed";
/*
 * The imagery crop at twice the photo's CSS size. On desktop the search bar
 * covers the photo's top 72px, so the glacier sits in the rows below.
 */
const DESKTOP_CROP = { size: [816, 560], top: 144 };
const PHONE_CROP = { size: [720, 360], top: 0 };
const NOTICE_MS = 2000;
const REGION_COLUMNS = ["level", "o1region", "o2region", "full_name", "bbox"];
const FACT_COLUMNS = ["bbox", "glims_id", "cenlon", "cenlat"];
const COMPLEX_COLUMNS = [
  "rgi_id",
  "o1region",
  "o2region",
  "cenlon",
  "cenlat",
  "utm_zone",
  "area_km2",
  "glacier_ids",
  "bbox",
];
const CATALOG_ERROR = "The catalog could not be loaded.";
const MAP_ERROR = "The map could not be loaded.";

/*
 * Repeat visits read JSON from sw.js's cache while it revalidates. Skip localhost,
 * where the development server keeps JSON fresh.
 */
function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || ["localhost", "127.0.0.1"].includes(location.hostname)) {
    return;
  }
  navigator.serviceWorker.register("sw.js").catch((error) => console.warn("service worker:", error.message));
}

registerServiceWorker();

/*
 * The desktop sidebar's scrollbar, kept outside its 408px content by
 * --sidebar-w in style.css. Browser zoom changes its width, so a resize
 * measures again. The phone shows no sidebar.
 */
const sidebarScrollbar = () => (PHONE.matches ? 0 : scrollbarWidth(el("card")));
function measureScrollbar() {
  document.documentElement.style.setProperty("--scrollbar", `${sidebarScrollbar()}px`);
}
measureScrollbar();
window.addEventListener("resize", measureScrollbar);
PHONE.addEventListener("change", measureScrollbar);

/* iOS Safari shows :active on a tap only under a touchstart listener; the map's controls show their press with it. */
document.addEventListener("touchstart", () => {}, { passive: true });

const state = parseState(new URL(location.href));
/*
 * A tilt by hand past this many degrees turns 3D on; one that ends below it
 * levels the map and turns 3D off. A right-drag that rotates the map also
 * tilts it, about half a degree per pixel of vertical drift, so a rotation
 * that drifts 10 px or so stays in 2D.
 */
const TILT_3D = 10;
const hadView = state.view !== null;

function save() {
  history.replaceState(null, "", writeState(state, new URL(location.href)));
}

const isBbox = (bbox) => Boolean(bbox) && ["xmin", "ymin", "xmax", "ymax"].every((key) => Number.isFinite(bbox[key]));

/** Row objects from a table of columns. */
function rowsOf(columns) {
  const names = Object.keys(columns);
  return columns[names[0]].map((_, i) => Object.fromEntries(names.map((name) => [name, columns[name][i]])));
}

/** A collection's GeoParquet, opened at the size the catalog gives, with a first footer read of `footerFetch`. */
const openData = (collection, footerFetch) =>
  openParquet(collection.dataUrl, { byteLength: collection.dataSize ?? undefined, footerFetch });

/** The regions table as row objects. */
async function loadRegions(collection) {
  return rowsOf(await readColumns(await openData(collection), REGION_COLUMNS));
}

/** `load()` once: every call shares its promise, and one that rejects is tried again on the next call. */
function retrying(load) {
  let pending = null;
  return () =>
    (pending ??= load().catch((error) => {
      pending = null;
      throw error;
    }));
}

/** Run `fn` when the browser is idle, or soon where it cannot tell (Safari). */
function whenIdle(fn, timeout = TIMEOUT_MS) {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => fn(), { timeout });
  else setTimeout(fn, 0);
}

/**
 * The glaciers GeoParquet, opened on first use, and its search index, read on
 * first use. A failed open or read is tried again on the next use. The index
 * reads the names table, whose rows are in the GeoParquet's order, or the
 * GeoParquet's own columns in a catalog without one. The complexes an ID
 * search finds join it once `complexIds()` gives them; a failed read leaves
 * them out until the page reloads, and the glaciers searchable.
 */
function glacierFile(collection, regionNames, complexIds) {
  /* The search index once it is read; until then a row comes from its own row group. */
  let indexed = null;
  const file = {
    open: retrying(() => openData(collection, GLACIERS_FOOTER_FETCH)),
    index: retrying(async () => {
      const names = collection.namesUrl
        ? await openParquet(collection.namesUrl, { byteLength: collection.namesSize ?? undefined })
        : await file.open();
      const columns = /** @type {{ rgi_id: string[], display_name: (string | null)[] }} */ (
        await readColumns(names, SEARCH_COLUMNS)
      );
      const index = buildGlacierIndex(columns, regionNames);
      complexIds().then(
        (ids) => {
          for (const id of ids) index.complexes.add(id);
        },
        (error) => console.warn("complex IDs:", error.message),
      );
      indexed = index;
      return index;
    }),
    /**
     * The row of an RGI ID from its row group alone: the file is sorted by ID,
     * so only one group's IDs are read. Null when the file does not hold it;
     * rejects when the file cannot be read.
     */
    find: async (rgiId) => findRow(await file.open(), "rgi_id", rgiId),
    /**
     * The row of an RGI ID, or null when the file does not hold it or cannot be
     * read. A map click needs one row, so it does not wait for the whole index.
     */
    async rowOf(rgiId) {
      try {
        return indexed ? (indexed.byId.get(rgiId) ?? null) : await file.find(rgiId);
      } catch {
        return null;
      }
    },
    /** The bbox, GLIMS ID and RGI point of a glacier, `{}` when its row is unknown. */
    async factsOf(glacier) {
      const row = glacier.row ?? (await file.rowOf(glacier.rgiId));
      if (row === null || row === undefined) return {};
      return readRow(await file.open(), row, FACT_COLUMNS);
    },
  };
  return file;
}

/**
 * The complexes GeoParquet, opened on first use. The file is sorted by ID, so a
 * complex's row group comes from the ID statistics and one group is read, as
 * for a glacier. The panel, the fit and the map share that read through
 * readColumns' cache.
 */
function complexFile(collection) {
  const open = retrying(() => openData(collection));
  return {
    /** Every complex's ID, for the search index. */
    ids: async () => (await readColumns(await open(), ["rgi_id"])).rgi_id,
    /** The complex's row, null when the file does not hold it; rejects when the file cannot be read. */
    async read(complexId) {
      const handle = await open();
      const row = await findRow(handle, "rgi_id", complexId, COMPLEX_COLUMNS);
      return row === null ? null : readRow(handle, row, COMPLEX_COLUMNS);
    },
  };
}

/**
 * The glaciers of a complex with their names and areas, largest first. Names
 * come from the search index; areas from the glaciers file, one read per row
 * group that holds a member. A glacier that cannot be placed keeps its ID only.
 */
async function membersOf(props, glaciers) {
  const ids = props.glacier_ids ?? [];
  let index = null;
  let handle = null;
  try {
    [index, handle] = await Promise.all([glaciers.index(), glaciers.open()]);
  } catch (error) {
    console.warn("complex members:", error.message);
  }
  const rows = ids.map((rgiId) => index?.byId.get(rgiId));
  const areas = new Map();
  const groups = handle ? new Set(rows.filter((row) => row !== undefined).map((row) => rowGroupOf(handle, row))) : [];
  await Promise.all(
    [...groups].map(async (group) => {
      try {
        const { area_km2: values } = await readColumns(handle, ["area_km2"], group);
        for (const [i, area] of values.entries()) areas.set(handle.groups[group].start + i, area);
      } catch (error) {
        console.warn("complex member areas:", error.message);
      }
    }),
  );
  const nameOf = (row) => index.cols.display_name[row] ?? null;
  return ids
    .map((rgiId, i) => ({
      rgiId,
      name: rows[i] === undefined ? null : nameOf(rows[i]),
      area: areas.get(rows[i]) ?? null,
    }))
    .sort((a, b) => (b.area ?? -Infinity) - (a.area ?? -Infinity));
}

/**
 * Resolve on the map's next idle, after TIMEOUT_MS, or on abort, whichever comes first.
 *
 * @returns {Promise<void>}
 */
function nextIdle(map, signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      map.off("idle", done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, TIMEOUT_MS);
    map.on("idle", done);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** A map with its tiles loaded and no camera move under way, which fires no further idle. */
const isSettled = (map) => map.loaded() && !map.isMoving();

/** Every ring of the glacier's rendered pieces, from all tiles that hold one; none on error. */
function ringsOf(map, rgiId) {
  let pieces;
  try {
    pieces = map.querySourceFeatures("data", {
      sourceLayer: "glaciers",
      filter: ["==", ["get", "rgi_id"], rgiId],
    });
  } catch (error) {
    console.warn("outline pieces:", error.message);
    return [];
  }
  return pieces.flatMap(({ geometry }) => {
    if (geometry?.type === "Polygon") return geometry.coordinates;
    if (geometry?.type === "MultiPolygon") return geometry.coordinates.flat();
    return [];
  });
}

/*
 * The map's controls draw with the page, before the catalog and the map load,
 * so they show by the globe's first frame. Until wire() fills `late` with the
 * map's handlers, the compass, the zoom and locate buttons and Help do
 * nothing, and the layer and 3D buttons change only the state, which wire()
 * applies to the map.
 */
const late = {};
/* The layers and the base map chosen before the map existed. */
const early = { base: false, layers: new Set() };

function mountControls() {
  const layers = mountLayers(el("layers"), {
    base: state.base,
    layers: state.layers,
    /* The Standard background comes with the map's style. */
    backgrounds: { imagery: IMAGERY_BACKGROUND },
    onPane: (open) => late.onPane?.(open),
    onBase(base) {
      state.base = base;
      save();
      if (late.onBase) late.onBase(base);
      else early.base = true;
    },
    onToggle(name, on) {
      if (on) state.layers.add(name);
      else state.layers.delete(name);
      save();
      if (late.onToggle) late.onToggle(name, on);
      else early.layers.add(name);
    },
  });
  /* First in #controls, so the desktop column and its Tab order start with it. */
  const compass = mountCompass(el("controls"), {
    onRotate: (degrees) => late.onRotate?.(degrees),
    onReset: () => late.onReset?.(),
  });
  /* The phone shows the compass only while the map is turned or in 3D: the opening view faces north. */
  compass.update({ bearing: 0, pitch: 0, terrain: state.terrain });
  const terrain = mountTerrain(el("controls"), {
    on: state.terrain,
    onChange(on) {
      if (late.onTerrain) {
        late.onTerrain(on);
        return;
      }
      state.terrain = on;
      save();
      compass.update({ bearing: 0, pitch: 0, terrain: on });
    },
  });
  mountZoom(el("controls"), {
    zoomIn: () => late.rgiMap?.zoomIn(),
    zoomOut: () => late.rgiMap?.zoomOut(),
  });
  const locate = mountLocate(el("controls"), { onLocate: () => late.onLocate?.() });
  const help = mountHelp(
    { desktop: el("controls"), phone: el("status") },
    {
      onHelp: () => late.onHelp?.(),
    },
  );
  return { layers, compass, terrain, locate, help };
}

function wire(catalog, rgiMap, regionsRead, controls) {
  const { map } = rgiMap;
  /*
   * The regions table and the first-order regions' names, filled in once read.
   * The search, the cards and the search index look them up at each use, and
   * do without until then; a shared link waits for them.
   */
  const regions = [];
  const regionNames = new Map();
  const regionsLoaded = regionsRead.then(
    (rows) => {
      regions.push(...rows);
      for (const region of rows) if (Number(region.level) === 1) regionNames.set(region.o1region, region.full_name);
    },
    (error) => fail(CATALOG_ERROR, error),
  );
  const complexes = complexFile(catalog.collections.complexes);
  const glaciers = glacierFile(catalog.collections.glaciers, regionNames, complexes.ids);
  if (state.terrain) rgiMap.setTerrain(true);
  /* A base map or a layer chosen before the map existed, which the map's style may not show. */
  if (early.base) rgiMap.setBase(state.base);
  for (const name of early.layers) rgiMap.setToggle(name, state.layers.has(name));

  const notice = el("notice");
  /* What a notice beside a control shows: a dark bubble, which the live region speaks for. */
  const pill = h("div", { class: "bubble notice-pill", "aria-hidden": "true" });
  let noticeTimer = null;
  /*
   * A short notice in the polite live region. Without `at` the region shows it
   * at the foot of the screen. With `at` it only speaks, and a dark bubble
   * points at that control instead, above it or below it at the top of the
   * screen: the reader is looking there, not at the page's edge. Beside a
   * control in a scrolling panel, such as Share or a copy button, the bubble
   * goes into the panel's content, so a scroll carries the two together, as it
   * does a popover; elsewhere, as at the map's buttons, into the page.
   */
  const announce = (text, at) => {
    notice.textContent = text;
    notice.toggleAttribute("data-quiet", Boolean(at));
    pill.remove();
    if (at) {
      pill.textContent = text;
      /* In a dialog it stays in the dialog, which is drawn over the rest of the page. */
      if (scrollerOf(at) || at.closest("dialog")) at.after(pill);
      else document.body.append(pill);
      placeBubble(pill, at, roomOf(at), "above");
    }
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice.textContent = "";
      pill.remove();
    }, NOTICE_MS);
  };

  let status = null;
  const { compass, terrain, help } = controls;
  controls.layers.attach({
    map,
    standardPicture: (px) => rgiMap.standardPicture(px),
    backgrounds: rgiMap.backgrounds,
  });
  const showCompass = () =>
    compass.update({ bearing: map.getBearing(), pitch: map.getPitch(), terrain: state.terrain });
  /*
   * The one way the page switches 3D: the 3D button, the compass and a tilt by
   * hand all come here, so the button, the address and the compass
   * agree. `move` lets the camera tilt or level with it; a tilt by hand leaves
   * the camera where the reader put it.
   */
  function threeD(on, move) {
    state.terrain = on;
    terrain.set(on);
    tour.refresh();
    rgiMap.setTerrain(on, { move });
    save();
    status?.refresh();
    showCompass();
  }
  Object.assign(late, {
    rgiMap,
    onPane: (open) => tour.cover("layers", open),
    onBase(base) {
      rgiMap.setBase(base);
      status?.refresh();
      tour.layersChanged();
    },
    onToggle(name, on) {
      rgiMap.setToggle(name, on);
      tour.layersChanged();
    },
    onRotate: (degrees) => rgiMap.rotateBy(degrees),
    onReset() {
      if (state.terrain) threeD(false, true);
      else rgiMap.faceNorth();
    },
    onTerrain: (on) => threeD(on, true),
  });
  rgiMap.onCamera(showCompass);
  showCompass();
  rgiMap.onTilt((pitch) => {
    if (pitch >= TILT_3D) {
      if (!state.terrain) threeD(true, false);
      return;
    }
    if (state.terrain) threeD(false, false);
    if (pitch > 0) rgiMap.level({ afterTilt: true });
  });
  status = mountStatus(el("status"), rgiMap, catalog, () => state, { onPrivacy: openPrivacy });

  /*
   * The welcome shows on a first visit, unless a shared link opens straight
   * into a glacier or complex. The tour's steps find their controls in the
   * layout of the moment; Help ends the tour, closes any panel and shows the
   * welcome again.
   */
  const welcome = mountWelcome(el("sidebar"), {
    title: welcomeTitle(catalog.glacierCount, catalog.version),
    autoShow: !state.glacier && !state.complex,
    onTour: () => tour.start(),
  });
  /*
   * The tour finds its controls by their data-tour names alone, so a class or
   * a label can change. `tourAt` reads one; `visible` the one of its nodes that
   * shows: the glacier card and the complex panel are both mounted.
   */
  const TOUR = (...names) => names.map((name) => `[data-tour="${name}"]`).join(" ");
  const tourAt = (...names) => document.querySelector(TOUR(...names));
  const visible = (...names) =>
    [...document.querySelectorAll(TOUR(...names))].find((node) => !node.closest("[hidden]")) ?? null;
  const ANCHORS = {
    search: () => tourAt("search"),
    /* The bar alone: on the phone the search grows to the full screen, which a ring would frame whole. */
    searchBar: () => tourAt("search-bar"),
    panel: () => tourAt(PHONE.matches ? "sheet" : "card"),
    useData: () => visible(PHONE.matches ? "sheet" : "card", "use-data"),
    /* The picture that opens the desktop's drawer, or the phone's round button that opens the pane. */
    layers: () => tourAt(PHONE.matches ? "layers-phone" : "layers-desktop"),
    /* The last card sits beside the controls on the desktop, at the top on the phone. */
    done: () => tourAt("status"),
    /* While Use this data or the viewer covers the tour, the ring points at the close button that continues it. */
    useDataClose: () => visible("use-data-close"),
    viewerClose: () => tourAt("viewer-close"),
    layersClose: () => tourAt("layers-close"),
  };
  const tour = mountTour(document.body, {
    anchor: (name) => ANCHORS[name](),
    panel: () => (shown ? "glacier" : shownComplex ? "complex" : null),
    /* On the phone a raised sheet can cover the Layers button; the layers step lowers it. */
    onStep(step) {
      if (step === "layers" && PHONE.matches && (shown || shownComplex)) setSheetLevel("compact");
      /* On the desktop Use this data heads the scrolling card, which step 2 may have scrolled away. */
      if (step === "data" && !PHONE.matches) el("card").scrollTop = 0;
    },
    /*
     * True once the sample glacier opens; false when this catalog has none, or
     * the file fails. Its row comes from one row group, not the search index,
     * which would first read the IDs and names of every glacier.
     */
    onTakeMe() {
      return glaciers.find(SAMPLE_GLACIER).then(
        (row) => {
          if (row === null) {
            console.warn("tour: no sample glacier", SAMPLE_GLACIER);
            return false;
          }
          openGlacier({ rgiId: SAMPLE_GLACIER, row }, ALWAYS);
          return true;
        },
        (error) => {
          console.warn("sample glacier:", error.message);
          return false;
        },
      );
    },
    onEnd: () => help.button.focus(),
  });
  late.onHelp = () => {
    if (tour.running) tour.end();
    if (shown) closeGlacier();
    else if (shownComplex) closeComplex();
    welcome.show();
    help.button.focus();
  };
  rgiMap.onMove((view) => {
    state.view = view;
    save();
  });

  /* The glacier on the card, and the fit that a search pick started for it. */
  let shown = null;
  /* The ID of the complex on the complex panel. Only one of the two is open. */
  let shownComplex = null;
  let fitting = null;

  /* The reader's own move closes the welcome: they are exploring without the tour. */
  map.on("movestart", (event) => {
    if (event?.originalEvent) welcome.dismiss();
  });
  /* Typing in the search, or a press on it; a keyboard reader's Tab into it still reaches the welcome. */
  el("search").addEventListener("input", () => welcome.dismiss());
  el("search").addEventListener("pointerdown", () => welcome.dismiss());

  const padding = () => {
    if (PHONE.matches) return { top: PHONE_TOP, right: GAP, bottom: (popupPadding()?.bottom ?? 0) + GAP, left: GAP };
    return {
      top: GAP,
      right: GAP,
      bottom: GAP,
      left: (shown || shownComplex ? CARD_WIDTH + sidebarScrollbar() : 0) + GAP,
    };
  };
  rgiMap.setCover(padding);
  const fitTo = (bbox) => rgiMap.fitBbox(bbox, padding());
  /* Copy `text` and say so beside `button`: the pin's card and the panels' copy buttons. */
  async function copy(text, button) {
    if (await copyText(text)) announce("Copied", button);
  }
  /*
   * The pin on a place or coordinates picked in the search, until the next
   * pick, an open panel or an emptied search; or on a panel's point, until
   * that panel closes. `panelPin` says which.
   */
  const placePin = mountPlacePin(map, { onCopy: copy });
  let panelPin = false;
  /* MapLibre draws the dot and moves the camera; the page says only why there is no position. */
  const { locate } = controls;
  late.onLocate = () => {
    if (!rgiMap.locate(padding())) announce("Your browser can't share your location.", locate);
  };
  rgiMap.onLocateState((state) => showLocateState(locate, state));
  rgiMap.onLocateError((code) =>
    announce(code === 1 ? "Location access is off for this site." : "Your location couldn't be found.", locate),
  );
  /** Fit a glacier or a complex with room around it. */
  const fitAround = ({ xmin, ymin, xmax, ymax }) => {
    const [dx, dy] = [(xmax - xmin) * FIT_MARGIN, (ymax - ymin) * FIT_MARGIN];
    const wide = { xmin: xmin - dx, ymin: ymin - dy, xmax: xmax + dx, ymax: ymax + dy };
    rgiMap.fitBbox(wide, padding(), { maxZoom: FIT_MAX_ZOOM });
  };

  /** Fit `bbox` as `fit` asks, ALWAYS or IF_NEEDED, clear of the panels open now. */
  const fitAs = (bbox, fit) => {
    if (fit === ALWAYS || rgiMap.needsFit(bbox, padding())) fitAround(bbox);
  };

  /** Fit the glacier's bbox as `fit` asks once its read returns, unless another camera request came first. */
  function fitGlacierLater(glacier, fit) {
    return rgiMap.fitLater(glaciers.factsOf(glacier), (facts) => {
      if (shown === glacier && isBbox(facts.bbox)) fitAs(facts.bbox, fit);
    });
  }

  /* Photos wait for the fit and the tiles it loads, so the outline pieces are on the map. */
  async function photosOf(glacier, signal) {
    const facts = await glaciers.factsOf(glacier).catch(() => ({}));
    const props = { ...glacier.props };
    for (const [key, value] of Object.entries(facts)) if (value !== null && value !== undefined) props[key] = value;
    if (!isBbox(props.bbox) || signal.aborted) return [];
    await fitting;
    if (!isSettled(map)) await nextIdle(map, signal);
    if (signal.aborted) return [];
    return findPhotos({ rgiId: glacier.rgiId, props }, ringsOf(map, glacier.rgiId), { signal });
  }

  const useData = mountUseData(document.body, {
    catalog,
    sheet: el("sheet"),
    onToggle: (open) => tour.cover("useData", open),
    onCopy: copy,
  });
  onViewerToggle((open) => tour.cover("viewer", open));

  /*
   * What counts as using the card for the tour's card step: a scroll of the
   * card or the sheet, an info button or a member glacier, raising the
   * phone's sheet, and (from card.js) a switch to Hypsometry.
   */
  const used = () => tour.interacted();
  for (const scroller of [el("card"), el("sheet-body")])
    scroller.addEventListener("scroll", used, { capture: true, passive: true });
  for (const panelRoot of [el("card"), el("sheet")]) {
    panelRoot.addEventListener("click", (event) => {
      if (/** @type {Element} */ (event.target).closest?.("button.info, table.members tr")) used();
    });
  }
  /*
   * Only the reader's raise counts. The page sets levels too: on opening a
   * panel, across the breakpoint, and for Use this data, which counts on
   * neither layout. A new level also moves the card's header, which the Use
   * this data step sits under; the tour re-anchors in a microtask, since
   * onStep() itself lowers the sheet.
   */
  onLevel((level, byReader) => {
    if (byReader && level !== "compact") used();
    queueMicrotask(() => tour.refresh());
  });
  /* A panel opens on the phone at its top, at `level`. */
  function openSheet(level) {
    if (!PHONE.matches) return;
    el("sheet-body").scrollTop = 0;
    setSheetLevel(level);
  }

  /* The desktop sidebar holds the panels, the phone's sheet its band and body; see cardFrame. */
  const cardRoot = el("card");
  const band = el("sheet-head");
  const sheet = el("sheet-body");
  initSheet();
  /*
   * Crossing to the phone lowers the sheet, by initSheet's listener, which
   * runs first. Use this data, open, moves into the sheet and needs all of it.
   */
  PHONE.addEventListener("change", (event) => {
    if (event.matches && useData.isOpen()) setSheetLevel("full");
  });

  /* The sheet shows only on the phone, through style.css. */
  function showCard(on) {
    document.body.classList.toggle("card-open", on);
    el("sheet").hidden = !on;
  }

  /** Take away the pin on a panel's point, and leave one the search placed. */
  function clearPanelPin() {
    if (panelPin) placePin.clear();
    panelPin = false;
  }

  function closeGlacier() {
    shown = null;
    fitting = null;
    state.glacier = null;
    save();
    clearPanelPin();
    rgiMap.select(null);
    search.setClosable(null);
    search.clear();
    useData.close();
    card.close();
    showCard(false);
    tour.refresh();
  }

  /** Fit the map around `bbox`, or around the open glacier or complex once its bbox is read. */
  function zoomTo(bbox) {
    if (isBbox(bbox)) fitAround(bbox);
    else if (shown) fitGlacierLater(shown, ALWAYS);
    else if (shownComplex) fitComplexLater(shownComplex, ALWAYS);
  }

  /* Pin a panel's point, named `name`, and bring it to the middle of the open map if it is off screen or under a panel. */
  function pinPoint(lonLat, name) {
    placePin.show({ lonLat, name });
    panelPin = true;
    const room = padding();
    if (rgiMap.inView(lonLat, room)) return;
    rgiMap.centerOn(lonLat, room);
  }

  async function share(button) {
    if (await copyText(location.href)) announce("Link copied", button);
  }

  function onAction(action) {
    if (action.type === "pin") pinPoint(action.lonlat, action.name);
    else if (action.type === "complex") openComplex(action.id, IF_NEEDED);
  }

  /* Use this data for a glacier or a complex; on the phone the sheet rises to hold it. */
  function offerData(target) {
    if (PHONE.matches) setSheetLevel("full");
    useData.open(target);
  }

  /* What the glacier card and the complex panel both take from the page. */
  const panel = {
    catalog,
    regions,
    band,
    sheet,
    crop: () => (PHONE.matches ? PHONE_CROP : DESKTOP_CROP),
    onZoom: zoomTo,
    onShare: share,
    onUseData: offerData,
    onAction,
    onCopy: copy,
  };

  const card = mountCard(cardRoot, {
    ...panel,
    parquet: { open: () => glaciers.open(), rowOf: (rgiId) => glaciers.rowOf(rgiId) },
    photos: photosOf,
    onClose: closeGlacier,
    /* The search box names the open glacier, however it was opened. */
    onTitle(title) {
      if (shown) search.setText(title);
    },
    onUseData: (glacier) =>
      offerData({
        kind: "glacier",
        rgiId: glacier.rgiId,
        o1region: glacier.props?.o1region,
        name: glacier.props?.display_name,
      }),
    onInteract: used,
  });

  const complexCard = mountComplexCard(cardRoot, {
    ...panel,
    read: (complexId) => complexes.read(complexId),
    members: (props) => membersOf(props, glaciers),
    onClose: closeComplex,
    onOpenGlacier: (rgiId) => openGlacier({ rgiId }, IF_NEEDED),
    onTitle(title) {
      if (shownComplex) search.setText(title);
    },
  });

  /** Fit the whole complex as `fit` asks once its read returns, unless another camera request came first. */
  function fitComplexLater(complexId, fit) {
    rgiMap.fitLater(complexes.read(complexId), (props) => {
      if (shownComplex === complexId && isBbox(props?.bbox)) fitAs(props.bbox, fit);
    });
  }

  /*
   * Open a complex's panel in place of any glacier card and select it; `fit`,
   * ALWAYS or IF_NEEDED, fits the map to it. The reader's open folds the phone's
   * credits; a shared link's, `fromLink`, leaves them showing. On the phone the
   * sheet opens at `level`: compact, or middle for a search pick.
   */
  function openComplex(complexId, fit, { fromLink = false, level = "compact" } = {}) {
    if (shown) {
      shown = null;
      fitting = null;
      card.close();
    }
    useData.close();
    placePin.clear();
    shownComplex = complexId;
    state.glacier = null;
    state.complex = complexId;
    save();
    rgiMap.select(null);
    rgiMap.selectComplex(complexId);
    complexes.read(complexId).then(
      (props) => {
        if (shownComplex !== complexId) return;
        if (props?.glacier_ids) rgiMap.selectComplex(complexId, props.glacier_ids);
        rgiMap.selectPoint(complexId, props);
      },
      () => {},
    );
    showCard(true);
    search.setClosable(closeComplex);
    if (fit) fitComplexLater(complexId, fit);
    complexCard.open(complexId);
    openSheet(level);
    welcome.dismiss();
    if (!fromLink) status.fold();
    tour.refresh();
  }

  function closeComplex() {
    shownComplex = null;
    state.complex = null;
    save();
    clearPanelPin();
    rgiMap.selectComplex(null);
    search.setClosable(null);
    search.clear();
    useData.close();
    complexCard.close();
    showCard(false);
    tour.refresh();
  }

  /** Open a glacier's card and select it; `fit`, ALWAYS or IF_NEEDED, fits the map to its bbox. `fromLink` and `level` as for a complex. */
  function openGlacier(glacier, fit, { fromLink = false, level = "compact" } = {}) {
    /* A page holds one of the two, also while a shared complex is still being read. */
    state.complex = null;
    if (shownComplex) {
      shownComplex = null;
      complexCard.close();
    }
    /* The data offer was for the glacier or complex this replaces. */
    useData.close();
    shown = glacier;
    state.glacier = glacier.rgiId;
    save();
    placePin.clear();
    rgiMap.select(glacier.rgiId);
    glaciers.factsOf(glacier).then(
      (facts) => {
        if (shown === glacier) rgiMap.selectPoint(glacier.rgiId, facts);
      },
      () => {},
    );
    showCard(true);
    search.setClosable(closeGlacier);
    fitting = fit ? fitGlacierLater(glacier, fit) : null;
    card.open(glacier);
    openSheet(level);
    welcome.dismiss();
    if (!fromLink) status.fold();
    tour.refresh();
  }

  map.on("click", (event) => {
    welcome.dismiss();
    placePin.closeCard();
    const props = rgiMap.glacierAt(event.point);
    if (props?.rgi_id) openGlacier({ rgiId: props.rgi_id, props }, IF_NEEDED);
    else if (shown) closeGlacier();
    else if (shownComplex) closeComplex();
  });

  const search = mountSearch(el("search"), {
    onPick(hit) {
      placePin.clear();
      panelPin = false;
      if (hit.kind === "glacier") {
        openGlacier({ rgiId: hit.rgiId, row: hit.row }, IF_NEEDED, { level: "middle" });
      } else if (hit.kind === "complex") {
        openComplex(hit.complexId, IF_NEEDED, { level: "middle" });
      } else if (hit.kind === "region" && isBbox(hit.bbox)) {
        fitTo(hit.bbox);
      } else if (hit.kind === "place" || hit.kind === "coord") {
        /* A place with an extent shows whole; a point, or coordinates, at PLACE_ZOOM. */
        if (isBbox(hit.bbox)) rgiMap.fitBbox(hit.bbox, padding(), { maxZoom: FIT_MAX_ZOOM });
        else rgiMap.jumpTo({ center: hit.center, zoom: PLACE_ZOOM });
        placePin.show({ lonLat: hit.center, name: hit.kind === "place" ? hit.title : null });
      }
    },
    onClear: () => placePin.clear(),
    loadGlacierIndex: () => glaciers.index(),
    regions,
    view() {
      const { lng, lat } = map.getCenter();
      return { lat, lon: lng, zoom: map.getZoom() };
    },
  });

  /*
   * Read the search index once the first view's tiles have loaded and the
   * browser is idle, so it is ready before the first query and does not
   * compete with the tiles. It reads the names table in 3 range requests, and
   * then the complexes file's IDs in about 50. A browser that asks to save data reads it on the search's
   * first focus instead.
   */
  if (!(/** @type {any} */ (navigator).connection?.saveData)) {
    const prefetch = () =>
      whenIdle(() => glaciers.index().catch((error) => console.warn("search index:", error.message)));
    if (isSettled(map)) prefetch();
    else map.once("idle", prefetch);
  }

  /* A shared link's glacier opens once its row group places it; an ID the file lacks is dropped. */
  if (state.glacier) {
    const rgiId = state.glacier;
    Promise.all([glaciers.find(rgiId), regionsLoaded]).then(
      ([row]) => {
        if (state.glacier !== rgiId || shown) return;
        if (row === null) {
          state.glacier = null;
          save();
          return;
        }
        /* The sender's view stays; without one the glacier is fitted, wherever the opening view is. */
        openGlacier({ rgiId, row }, !hadView && ALWAYS, { fromLink: true });
      },
      (error) => console.warn("glacier:", error.message),
    );
  }

  /* A shared link's complex opens once its row is read; an ID the file lacks is dropped. */
  if (state.complex) {
    const complexId = state.complex;
    Promise.all([complexes.read(complexId), regionsLoaded]).then(
      ([props]) => {
        if (state.complex !== complexId || shownComplex || shown) return;
        if (!props) {
          state.complex = null;
          save();
          return;
        }
        openComplex(complexId, !hadView && ALWAYS, { fromLink: true });
      },
      (error) => console.warn("complex:", error.message),
    );
  }
}

function fail(message, error) {
  el("notice").textContent = message;
  console.error("startup:", error);
}

async function start() {
  save();
  /* The basemap style needs no catalog, so it loads while the catalog does. */
  const liberty = fetchLiberty();
  liberty.catch(() => {});
  const controls = mountControls();
  const catalogUrl = resolveCatalogUrl(new URLSearchParams(location.search));
  let catalog;
  try {
    catalog = await loadCatalog(catalogUrl);
  } catch (error) {
    fail(CATALOG_ERROR, error);
    return;
  }
  /*
   * The page wires itself once the map's style has loaded, before its first
   * frame. The regions table takes several reads, a second or more on the
   * data host, so it does not hold the page back: wire() reports a failure.
   */
  const regions = loadRegions(catalog.collections.regions);
  regions.catch(() => {});
  let rgiMap;
  try {
    rgiMap = await createMap(el("map"), catalog, state, liberty);
  } catch (error) {
    fail(MAP_ERROR, error);
    return;
  }
  try {
    wire(catalog, rgiMap, regions, controls);
  } catch (error) {
    fail(MAP_ERROR, error);
  }
}

start();
