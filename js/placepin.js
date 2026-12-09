/*
 * The pin on a place or a pair of coordinates picked in the search. A press
 * on it opens a card above it with the place's name and its coordinates, as
 * decimal degrees and as degrees, minutes and seconds; a press on either
 * copies it. The card is part of the marker, so it moves with the map.
 */

import { formatCoord, formatDecimal, formatDms } from "./coords.js";
import { h, icon, svg } from "./ui.js";

/* Lucide's map-pin, drawn here so its drop and its dot take their own colours. */
const DROP = "M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0";
/* The drop's tip is this far above the 36px button's bottom, so the marker sits that much lower. */
const TIP_PX = 3;

/* An open card keeps this far inside the map's edges, in px. */
const EDGE_PX = 8;

/* A press that moved further than this, in px, dragged the map, and opens nothing. */
const PRESS_SLOP_PX = 4;

/**
 * Mount the pin on `map`; it shows nothing until `show`.
 *
 * @param {import("maplibre-gl").Map} map
 * @param {{onCopy: (text: string, button: HTMLElement) => void}} options
 *   onCopy hears a press on a form, to copy it and say so beside `button`.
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
  const forms = h("div", { class: "place-pin-forms" });
  const card = h(
    "div",
    { class: "place-pin-card", id: "place-pin-card", role: "group", "aria-label": "Coordinates", hidden: true },
    title,
    forms,
  );
  const element = h("div", { class: "place-pin" }, card, button);
  const marker = new maplibregl.Marker({ element, anchor: "bottom", offset: [0, TIP_PX] });
  let shown = false;

  /*
   * An open card centres over the pin, on whole pixels so its text and edges
   * stay sharp, and keeps inside the map: it shifts sideways, and opens below
   * the pin where there is no room above. Its arrow points at the pin.
   */
  const fit = () => {
    card.style.left = "0px";
    delete card.dataset.side;
    const room = map.getContainer().getBoundingClientRect();
    const box = card.getBoundingClientRect();
    const middle = button.offsetWidth / 2;
    let left = Math.round(middle - box.width / 2);
    const at = box.left + left;
    left += Math.round(Math.max(room.left + EDGE_PX - at, Math.min(0, room.right - EDGE_PX - (at + box.width))));
    card.style.left = `${left}px`;
    card.style.setProperty("--arrow-x", `${middle - left}px`);
    if (box.top < room.top + EDGE_PX) card.dataset.side = "below";
  };
  const setOpen = (open) => {
    card.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) fit();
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

  function formButton(text, label) {
    const node = h(
      "button",
      { type: "button", class: "place-pin-copy", "aria-label": `Copy ${label}: ${text}`, title: "Copy" },
      h("span", { class: "place-pin-text" }, text),
      icon("copy"),
    );
    node.addEventListener("click", () => onCopy(text, node));
    return node;
  }

  return {
    show({ lonLat, name = null }) {
      const [lon, lat] = lonLat;
      button.setAttribute("aria-label", `Pin: ${name || formatCoord(lat, lon)}`);
      title.textContent = name || "Coordinates";
      forms.replaceChildren(
        formButton(formatDecimal(lat, lon), "decimal degrees"),
        formButton(formatDms(lat, lon), "degrees, minutes and seconds"),
      );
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
