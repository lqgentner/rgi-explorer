/*
 * The pin on a place or a pair of coordinates picked in the search, or on a
 * glacier's or a complex's point pressed in its panel. A press on it opens a
 * card above it with the place's name and its coordinates, in the panels'
 * form, and a button that copies them. The card is a bubble, as the panels'
 * popovers are, but part of the marker, so it moves with the map.
 */

import { formatCoord } from "./coords.js";
import { copyButton, h, placeBubble, svg } from "./ui.js";

/* Lucide's map-pin, drawn here so its drop and its dot take their own colours. */
const DROP = "M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0";
/* The drop's tip is this far above the 36px button's bottom, so the marker sits that much lower. */
const TIP_PX = 3;

/* A press that moved further than this, in px, dragged the map, and opens nothing. */
const PRESS_SLOP_PX = 4;

/**
 * Mount the pin on `map`; it shows nothing until `show`.
 *
 * @param {import("maplibre-gl").Map} map
 * @param {{onCopy: (text: string, button: HTMLElement) => void}} options
 *   onCopy hears a press on the copy button, to copy the coordinates and say so beside `button`.
 * @returns {{show(place: {lonLat: [number, number], name?: string | null}): void, clear(): void,
 *   closeCard(): void, isShown(): boolean}}
 *   show moves the pin to `lonLat`, with the card closed; clear takes it away.
 */
export function mountPlacePin(map, { onCopy }) {
  const button = h(
    "button",
    { type: "button", class: "place-pin-button", "aria-expanded": "false", "aria-controls": "place-pin-card" },
    svg(
      "svg",
      { viewBox: "0 0 24 24", "aria-hidden": "true" },
      svg("path", { d: DROP }),
      svg("circle", { cx: 12, cy: 10, r: 3 }),
    ),
  );
  const title = h("p", { class: "place-pin-name" });
  const coords = h("div", { class: "place-pin-coords" });
  const card = h(
    "div",
    { class: "bubble place-pin-card", id: "place-pin-card", role: "group", "aria-label": "Coordinates", hidden: true },
    title,
    coords,
  );
  const element = h("div", { class: "place-pin" }, card, button);
  const marker = new maplibregl.Marker({ element, anchor: "bottom", offset: [0, TIP_PX] });
  let shown = false;

  /* An open card sits above the pin, or below it where the map has no room above. */
  const fit = () => placeBubble(card, button, map.getContainer().getBoundingClientRect(), "above");
  /*
   * As a popover does, the open card closes on a press off the map. On the
   * map, the pin and its card included, a click closes it as the page says,
   * so a drag that pans the map keeps it open.
   */
  const outside = (event) => {
    if (!map.getContainer().contains(/** @type {Node} */ (event.target))) setOpen(false);
  };
  const setOpen = (open) => {
    card.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) {
      fit();
      document.addEventListener("pointerdown", outside, true);
    } else document.removeEventListener("pointerdown", outside, true);
  };

  /* A press, a double press or a drag on the pin or its card is theirs, not the map's. */
  for (const type of ["click", "dblclick", "mousedown", "touchstart", "contextmenu"]) {
    card.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
  }
  /* The button lets a drag through, so the map pans from the pin, but a drag is no press. */
  let pressed = null;
  button.addEventListener("pointerdown", (event) => {
    pressed = { x: event.clientX, y: event.clientY };
  });
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const from = pressed;
    pressed = null;
    if (from && event.detail > 0 && Math.hypot(event.clientX - from.x, event.clientY - from.y) > PRESS_SLOP_PX) return;
    setOpen(card.hidden);
    /*
     * MapLibre keeps a press on a marker from focusing it, so Escape would not
     * reach the card. A press by pointer draws no focus ring for it.
     */
    if (!card.hidden && event.detail > 0) button.focus({ preventScroll: true, focusVisible: false });
  });
  button.addEventListener("dblclick", (event) => event.stopPropagation());
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || card.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    button.focus();
  });

  return {
    show({ lonLat, name = null }) {
      const [lon, lat] = lonLat;
      const text = formatCoord(lat, lon);
      button.setAttribute("aria-label", `Pin: ${name || text}`);
      title.textContent = name || "Coordinates";
      coords.replaceChildren(h("span", {}, text), copyButton(text, "coordinates", onCopy));
      setOpen(false);
      marker.setLngLat(lonLat).addTo(map);
      shown = true;
    },
    clear() {
      if (!shown) return;
      setOpen(false);
      marker.remove();
      shown = false;
    },
    closeCard() {
      setOpen(false);
    },
    isShown: () => shown,
  };
}
