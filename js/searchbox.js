/*
 * The search input and its result list. On the phone, focus opens the search
 * full screen, over the map and the sheet, until a pick, the back button or
 * Escape closes it.
 */

import { searchPlaces } from "./photon.js";
import { MIN_QUERY, rankHits, searchCoords, searchGlaciers, searchRegions } from "./search.js";
import { h, icon, inertAround, PHONE } from "./ui.js";

const DEBOUNCE_MS = 250;
const ICONS = {
  glacier: "mountain-snow",
  complex: "group",
  region: "square-dashed",
  place: "map-pin",
  coord: "locate-fixed",
};

/**
 * A hit from search.js or photon.js. Which of the optional fields it has
 * depends on its kind.
 *
 * @typedef {object} SearchHit
 * @property {"glacier" | "complex" | "region" | "place" | "coord"} kind
 * @property {string} title
 * @property {string} subtitle
 * @property {number} score
 * @property {string} [rgiId]  a glacier's
 * @property {number} [row]  a glacier's row in the glacier index
 * @property {string} [complexId]  a complex's
 * @property {{xmin: number, ymin: number, xmax: number, ymax: number}} [bbox]  a region's, and a place's with an extent
 * @property {[number, number]} [center]  a place's or a coordinate's [lon, lat]
 */

/* Inputs that take no typing, where "/" can still focus the search. */
const KEYLESS = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]);

/** Whether `node` takes typed text, so a "/" there is the reader's. */
function typesText(node) {
  if (!node?.tagName) return false;
  if (node.isContentEditable || node.tagName === "TEXTAREA" || node.tagName === "SELECT") return true;
  return node.tagName === "INPUT" && !KEYLESS.has(/** @type {HTMLInputElement} */ (node).type);
}

/**
 * Mount the search box in `root`.
 *
 * @param {HTMLElement} root
 * @param {object} options
 * @param {(hit: SearchHit) => void} options.onPick
 * @param {() => void} [options.onClear]  hears the reader empty the input
 * @param {() => Promise<object>} options.loadGlacierIndex  called once, on first focus or input
 * @param {object[]} options.regions
 * @param {() => {lat: number, lon: number, zoom: number}} options.view
 * @returns {{setClosable(close: (() => void) | null): void, setText(text: string): void, clear(): void}}
 *   setClosable shows a Close button that calls `close`, or hides it for null.
 *   setText puts the open panel's title in the input and closes the list,
 *   unless the input has the focus, where someone may be typing.
 *   clear empties the input and closes the list.
 */
export function mountSearch(root, { onPick, onClear, loadGlacierIndex, regions, view }) {
  const listId = "search-list";
  const input = h("input", {
    type: "search",
    role: "combobox",
    "aria-label": "Search glaciers, regions and places",
    "aria-autocomplete": "list",
    "aria-controls": listId,
    "aria-expanded": "false",
    autocomplete: "off",
    placeholder: "Search glaciers, regions and places",
    "aria-keyshortcuts": "/",
    dataset: { tour: "search-bar" },
  });
  const list = h("ul", { id: listId, role: "listbox", hidden: true });
  const closeButton = h(
    "button",
    { type: "button", class: "icon-button search-close", "aria-label": "Close", hidden: true },
    icon("x"),
  );
  /* The full screen search's way back to the map, in the search icon's place. */
  const backButton = h(
    "button",
    { type: "button", class: "icon-button search-back", "aria-label": "Back to the map" },
    icon("arrow-left"),
  );
  /* The full screen search's ✕, in Close's place: it empties the input. */
  const clearButton = h(
    "button",
    { type: "button", class: "icon-button search-clear", "aria-label": "Clear the search" },
    icon("x"),
  );
  const searchIcon = icon("search");
  searchIcon.classList.add("search-icon");
  let onClose = null;
  /* The open glacier's or complex's name, which Escape puts back. */
  let named = "";
  closeButton.addEventListener("click", () => onClose?.());
  /*
   * A short line at the foot of the search while Photon's places are on their
   * way. It is no row of the list, so the keys pass it by; the list's
   * aria-busy says it to a screen reader.
   */
  const status = h(
    "div",
    { class: "search-status", "aria-hidden": "true", hidden: true },
    icon("loader-circle"),
    "Searching places…",
  );
  root.append(searchIcon, backButton, input, closeButton, clearButton, list, status);

  /* While the search fills the phone's screen, the page behind it is inert. */
  let restore = null;
  const isFull = () => root.classList.contains("fullscreen");
  function setFull(on) {
    if (on === isFull()) return;
    root.classList.toggle("fullscreen", on);
    if (on) restore = inertAround(root);
    else restore?.();
  }

  let glacierIndex = null;
  let indexLoad = null;
  let query = "";
  let seq = 0;
  let timer = null;
  let controller = null;
  let local = [];
  let places = [];
  let hits = [];
  let active = -1;
  /* Whether a Photon request is out. */
  function setSearching(on) {
    status.hidden = !on;
    if (on) list.setAttribute("aria-busy", "true");
    else list.removeAttribute("aria-busy");
  }

  function close() {
    setSearching(false);
    list.hidden = true;
    list.replaceChildren();
    hits = [];
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  const keyOf = (hit) => `${hit.kind}|${hit.title}|${hit.subtitle}`;

  /* Draw the ranked hits. With `keepActive` the row the user selected stays selected. */
  function render(keepActive) {
    const kept = keepActive && active >= 0 ? keyOf(hits[active]) : null;
    hits = rankHits(local, places);
    list.replaceChildren(
      ...hits.map((hit, i) =>
        h(
          "li",
          { id: `${listId}-${i}`, role: "option", "aria-selected": "false" },
          icon(ICONS[hit.kind]),
          h("span", { class: "title" }, hit.title),
          h("span", { class: "subtitle" }, hit.subtitle),
        ),
      ),
    );
    list.hidden = hits.length === 0;
    input.setAttribute("aria-expanded", String(hits.length > 0));
    setActive(kept ? hits.findIndex((hit) => keyOf(hit) === kept) : -1);
  }

  function hide() {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
  }

  function setActive(next) {
    active = next;
    for (const [i, row] of [...list.querySelectorAll('[role="option"]')].entries()) {
      row.setAttribute("aria-selected", String(i === active));
    }
    if (active >= 0) input.setAttribute("aria-activedescendant", `${listId}-${active}`);
    else input.removeAttribute("aria-activedescendant");
  }

  /* Stop the pending Photon request and close the list, with `value` in the input. */
  function reset(value) {
    clearTimeout(timer);
    controller?.abort();
    seq += 1;
    input.value = value;
    query = "";
    close();
  }

  function pick(hit) {
    if (!hit) return;
    reset(hit.title);
    /* On the phone the keyboard covers the map, so a pick puts it away. */
    if (PHONE.matches) input.blur();
    setFull(false);
    onPick(hit);
  }

  /* Close the full screen search, with the open panel's name back in the input. */
  function leave() {
    reset(named);
    if (!named) onClear?.();
    setFull(false);
    input.blur();
  }

  /* Coordinates find only themselves. */
  function searchLocal() {
    const coords = searchCoords(query);
    local = coords.length
      ? coords
      : [...(glacierIndex ? searchGlaciers(glacierIndex, query) : []), ...searchRegions(regions, query)];
  }

  function ensureIndex() {
    if (indexLoad) return;
    indexLoad = loadGlacierIndex().then(
      (loaded) => {
        glacierIndex = loaded;
        if (query.length >= MIN_QUERY) {
          searchLocal();
          render(true);
        }
      },
      () => {
        indexLoad = null;
      },
    );
  }

  async function askPhoton(mine) {
    controller = new AbortController();
    setSearching(true);
    try {
      const found = await searchPlaces(query, view(), { signal: controller.signal });
      if (mine !== seq) return;
      places = found;
    } catch {
      if (mine !== seq) return;
      places = [];
    }
    setSearching(false);
    render(true);
  }

  function update() {
    ensureIndex();
    clearTimeout(timer);
    controller?.abort();
    seq += 1;
    query = input.value.trim();
    places = [];
    setSearching(false);
    if (!input.value) onClear?.();
    if (query.length < MIN_QUERY) {
      local = [];
      close();
      return;
    }
    searchLocal();
    render(false);
    /* Coordinates stay on the page: Photon never hears them. */
    if (local[0]?.kind === "coord") return;
    const mine = seq;
    timer = setTimeout(() => askPhoton(mine), DEBOUNCE_MS);
  }

  /*
   * On the phone, focus opens the full screen search and starts it: a name
   * already there is looked up. The text is not selected: selected on a tap,
   * Chromium opens its touch selection menu, and the ✕ empties the input.
   */
  input.addEventListener("focus", () => {
    ensureIndex();
    if (PHONE.matches && !isFull()) {
      setFull(true);
      if (!hits.length && input.value.trim().length >= MIN_QUERY) update();
    }
    if (hits.length) {
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
    }
  });
  /* Full screen, the list stays while the keyboard is put away. */
  root.addEventListener("focusout", (event) => {
    if (!root.contains(/** @type {Node | null} */ (event.relatedTarget)) && !isFull()) hide();
  });
  backButton.addEventListener("click", leave);
  /* The press keeps the focus, and the keyboard, in the input. */
  clearButton.addEventListener("mousedown", (event) => event.preventDefault());
  clearButton.addEventListener("click", () => {
    reset("");
    onClear?.();
    input.focus();
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isFull()) leave();
  });
  PHONE.addEventListener("change", (event) => {
    if (!event.matches) setFull(false);
  });
  /*
   * "/" anywhere but where text is typed focuses the search with its text
   * selected, to type over. Behind an open dialog the input is inert, so the
   * key does what it would have done.
   */
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    if (typesText(/** @type {HTMLElement} */ (event.target))) return;
    input.focus();
    if (document.activeElement !== input) return;
    event.preventDefault();
    input.select();
  });
  list.addEventListener("mousedown", (event) => event.preventDefault());
  input.addEventListener("input", update);
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!hits.length) return;
      event.preventDefault();
      const down = event.key === "ArrowDown";
      if (active < 0) setActive(down ? 0 : hits.length - 1);
      else setActive((active + (down ? 1 : -1) + hits.length) % hits.length);
    } else if (event.key === "Enter") {
      pick(hits[active] ?? hits[0]);
    } else if (event.key === "Escape") {
      reset(named);
      if (!named) onClear?.();
    }
  });
  list.addEventListener("click", (event) => {
    const row = event.target.closest('[role="option"]');
    if (row) pick(hits[[...list.querySelectorAll('[role="option"]')].indexOf(row)]);
  });

  return {
    setClosable(close) {
      onClose = close ?? null;
      closeButton.hidden = !onClose;
    },
    setText(text) {
      named = text;
      if (document.activeElement !== input) reset(text);
    },
    clear() {
      named = "";
      reset("");
    },
  };
}
