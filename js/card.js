/* The glacier card: photo area, header, actions and the Overview and Hypsometry tabs. */

import {
  ATTRIBUTE_COLUMNS,
  GROUP_TITLES,
  missingAttributes,
  nonEmpty,
  overviewRows,
  regionFullName,
} from "./columns.js";
import { HYPSO_BAND_M } from "./config.js";
import { renderHypsometry } from "./hypsometry.js";
import { CARD_COLUMNS, readRow } from "./parquet.js";
import { commonsThumb, esriCrop, findCropSource } from "./photo.js";
import { regionOfId } from "./state.js";
import { mountStrip } from "./strip.js";
import { closeButton, copyButton, externalLink, h, icon, joined, PHONE, popover, tablist } from "./ui.js";
import { openViewer } from "./viewer.js";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "hypsometry", label: "Hypsometry" },
];
const SHOWN_LINKS = 3;
/* The imagery crop's pixel size, and the rows at its top that something covers. */
const CROP = { size: [816, 400], top: 0 };
const IMAGERY_CREDIT = "Esri, Vantor, Earthstar Geographics";
/* The width of the Commons thumbnail the viewer shows. */
const VIEWER_PHOTO_WIDTH = 1600;
const isHttp = (url) => /^https?:\/\//i.test(url ?? "");

/** A text button that calls `onClick`, with a Lucide icon before its label when `glyph` names one. */
function button(label, className, onClick, glyph) {
  const node = h("button", { type: "button", class: className }, ...(glyph ? [icon(glyph)] : []), label);
  node.addEventListener("click", onClick);
  return node;
}

/** A row's value, and its copy button at the far end when the row has one. */
export function rowValue(row, value, onCopy) {
  if (!row.copy) return h("div", { class: "row-value" }, value);
  return h(
    "div",
    { class: "row-value copyable" },
    h("span", {}, value),
    copyButton(row.copy.text, `Copy ${row.copy.label}: ${row.copy.text}`, onCopy),
  );
}

/** A fact's value: a button for its action, which `onAction` hears, a link out, or its text. */
function factValue(row, onAction) {
  if (row.link) return externalLink(row.link, row.value);
  if (!row.action) return row.value;
  const node = h("button", { type: "button", class: "link" }, row.value);
  node.addEventListener("click", () => onAction?.(row.action));
  return node;
}

/**
 * A fact of the glacier card or the complex panel: its label, its value with
 * any copy button, and its ⓘ with its popover. `value` replaces the drawn
 * value; a `more` row hides while `folded`, its group's "show more" closed.
 * `ctx` gives onAction and onCopy.
 */
export function factRow(row, ctx, { value = factValue(row, ctx.onAction), folded = false } = {}) {
  const [info, popover] = infoButton(row.label, row.description);
  return h(
    "div",
    { class: row.more ? "row more" : "row", hidden: Boolean(row.more && folded) },
    h("div", { class: "row-label" }, row.label),
    rowValue(row, value, ctx.onCopy),
    info,
    popover,
  );
}

/** A group of facts under its title. */
export const factGroup = (group, body) =>
  h("section", { class: `group group-${group}` }, h("h3", {}, GROUP_TITLES[group]), body);

/** The panel's title, and a button that copies `id`, named `label`, when the title is that ID. */
export function cardTitle(text, id, label, onCopy) {
  const title = h("h2", { class: "card-title" }, text);
  if (text !== id) return title;
  return h("div", { class: "card-title-row" }, title, copyButton(id, `Copy ${label}: ${id}`, onCopy));
}

/** An info button about `label` and the popover it toggles, holding `content`; none without content. */
export function infoButton(label, ...content) {
  const children = content.filter(Boolean);
  if (!children.length) return [null, null];
  const button = h(
    "button",
    { type: "button", class: "info", "aria-label": `About ${label}` },
    icon("circle-question-mark"),
  );
  return [button, popover(button, "info-popover", ...children)];
}

/**
 * A photo's credit: one line of text along the photo's bottom left, set like
 * the map's credits, its items comma-separated. It needs no label: it sits on
 * what it credits.
 */
function photoCredit(...items) {
  return h("div", { class: "photo-credit" }, ...joined(items, ", "));
}

/**
 * Marks `section` as the panel last opened in `root`, which holds the glacier
 * card and the complex panel. On desktop the sidebar keeps drawing that panel
 * while it slides out; a panel the other replaced is not drawn.
 */
function markCurrent(root, section) {
  for (const panel of root.children) panel.classList.toggle("current", panel === section);
}

/** Hide `container` unless a panel in it shows. */
function settle(container) {
  container.hidden = ![...container.children].some((panel) => !panel.hidden);
}

/** The key numbers as tiles, each with its label and info button. */
export function keyGrid(rows) {
  return h(
    "div",
    { class: "key-grid" },
    rows.map((row) => {
      const [info, popover] = infoButton(row.label, row.description);
      return h(
        "div",
        { class: "key-tile" },
        h("div", { class: "row-label" }, row.label, info),
        h("div", { class: "key-value" }, row.value),
        popover,
      );
    }),
  );
}

/**
 * The frame the glacier card and the complex panel share: the photo area, the
 * header and the actions, in a section above `body`. On desktop the section
 * goes in `root` with the header and the actions under the photo, and only
 * the search bar's Close closes the panel. On the phone, with `ctx.band`, the
 * section goes in `ctx.sheet` (or `root`), and a close button of its own that
 * calls `ctx.onClose`, the header and the actions go in the band, hidden while the
 * panel is closed, so the other panel can use the band. A change of layout
 * moves them across. `onUseData` and `onZoom` serve the actions. The crop is
 * framed per layout, so a change of layout calls `onReframe` to re-frame it.
 * `show(on)` opens or closes the panel; `showPlaceholder(on)` shows a plain
 * block in the photo area, in place of a crop that failed.
 */
export function cardFrame(root, ctx, { label, className, body, onUseData, onZoom, onReframe }) {
  const photo = h("div", { class: "photo" });
  const head = h("header", { class: "card-head" });
  const useData = button("Use this data", "btn primary", onUseData, "database");
  /* The tour's Use this data step points here. */
  useData.dataset.tour = "use-data";
  const actions = h(
    "div",
    { class: "card-actions" },
    useData,
    button("Zoom to", "btn", onZoom, "scan-search"),
    button("Share", "btn", (event) => ctx.onShare?.(event.currentTarget), "share-2"),
  );
  const close = closeButton({ className: "card-close" });
  close.addEventListener("click", () => ctx.onClose?.());
  const inBand = [close, head, actions];
  const section = h("section", { class: className, "aria-label": label, hidden: true }, photo, ...body);
  const sheet = ctx.sheet ?? root;
  let open = false;
  /* The container that holds the section now. */
  let home = null;

  const inSheet = () => Boolean(ctx.band) && PHONE.matches;

  function place() {
    if (inSheet()) {
      ctx.band.append(...inBand);
      for (const node of inBand) node.hidden = !open;
    } else {
      close.remove();
      photo.after(head, actions);
      head.hidden = false;
      actions.hidden = false;
    }
    home = inSheet() ? sheet : root;
    home.append(section);
    if (open) markCurrent(home, section);
    for (const container of new Set([root, sheet])) settle(container);
  }

  function show(on) {
    open = on;
    if (inSheet()) for (const node of inBand) node.hidden = !on;
    section.hidden = !on;
    home.hidden = !on;
    if (on) markCurrent(home, section);
  }
  place();
  if (ctx.band) PHONE.addEventListener("change", place);
  PHONE.addEventListener("change", onReframe);
  show(false);
  const empty = h("div", { class: "photo-placeholder", style: { background: "var(--image-placeholder)" } });
  const showPlaceholder = (on) => (on ? photo.append(empty) : empty.remove());
  return { photo, head, show, showPlaceholder };
}

/**
 * The credit of an Esri crop of `bbox` at `size` with `top` rows covered.
 * Once Esri names the imagery's provider and capture date, they replace the
 * fixed credit; a credit no longer shown changes unseen.
 */
function imageryCredit(bbox, size, top) {
  const credit = photoCredit(IMAGERY_CREDIT);
  findCropSource(bbox, ...size, top).then((source) => {
    if (source)
      credit.replaceChildren(...joined(["Esri", source.provider, source.date && `imaged ${source.date}`], ", "));
  });
  return credit;
}

/** The strip item of the imagery crop of `bbox`, framed as `crop` says. */
export function imageryItem(bbox, { key, crop = CROP, alt, onError }) {
  return {
    key,
    src: esriCrop(bbox, ...crop.size, crop.top),
    alt,
    className: "photo-crop",
    credit: () => imageryCredit(bbox, crop.size, crop.top),
    onError,
  };
}

const link = (href, text) =>
  isHttp(href) ? h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text) : text;

/**
 * The strip item of a Commons photo. Its credit names the author, linked to
 * the file's page, and the license, linked to its deed; with no author, the
 * license alone.
 */
function photoItem(photo, { alt, onError }) {
  const credit = () => {
    const author = photo.author ? h("span", { class: "credit-author" }, link(photo.page, photo.author)) : null;
    const license = photo.license ? link(photo.licenseUrl, photo.license) : null;
    return h("div", { class: "photo-credit" }, ...joined([author, license], " · "));
  };
  return { key: photo.page, src: photo.src, alt, credit, onError };
}

/*
 * The viewer's crop: the glacier framed at 3:2, the shape of the photos it
 * sits among, and the same on every screen. 1200 px wide keeps World Imagery
 * on its even levels; asked for more detail, it can switch to a patchwork of
 * scenes from different dates (Dyngjujokull, near 1400 px and above).
 */
const VIEWER_CROP = [1200, 800];

/** The viewer item of the imagery crop of `bbox`: framed on its own, nothing covering it. */
export const imageryViewerItem = (bbox, alt) => ({
  alt,
  ratio: VIEWER_CROP[0] / VIEWER_CROP[1],
  large: () => esriCrop(bbox, ...VIEWER_CROP, 0),
  credit: () => imageryCredit(bbox, VIEWER_CROP, 0),
});

/** The viewer item of a Commons photo: a larger thumbnail and the full credit. */
function photoViewerItem(photo, alt) {
  const credit = () => {
    const parts = [
      photo.author,
      photo.license ? link(photo.licenseUrl, photo.license) : null,
      photo.source,
      isHttp(photo.page) && link(photo.page, "View on Commons"),
    ];
    return h("div", {}, ...joined(parts, " · "));
  };
  return { alt, thumb: photo.src, large: () => commonsThumb(photo.file ?? "", VIEWER_PHOTO_WIDTH), credit };
}

/**
 * Mounts the card into `root` and returns `{ open(glacier), close() }`.
 * `glacier` is `{ rgiId, row?, props? }`. On the phone, with `ctx.band`, the
 * close button, the header and the actions go there and the rest in
 * `ctx.sheet`, as cardFrame says.
 * `ctx.onTitle(title)` hears the title each time the header draws.
 * `ctx.onAction(action)` hears a press on a point or the complex, and
 * `ctx.onCopy(text, button)` one on a copy button.
 * `ctx.parquet` gives the glaciers file: `rowOf(rgiId)` a glacier's row, and
 * `open()` the file's handle once it is open.
 */
export function mountCard(root, ctx) {
  /* moreOpen holds the groups whose "show more" is open. */
  const state = { tab: "overview", rgi6Open: false, moreOpen: new Set(), submissionOpen: false };
  let current = null;
  let controller = null;

  const panels = Object.fromEntries(
    TABS.map((tab) => [
      tab.id,
      h("div", {
        class: `tabpanel panel-${tab.id}`,
        role: "tabpanel",
        id: `card-panel-${tab.id}`,
        "aria-labelledby": `card-tab-${tab.id}`,
      }),
    ]),
  );
  /* The reader's own switch to Hypsometry, by click or key, counts as using the card for the tour. */
  const tabs = tablist(TABS, {
    prefix: "card",
    label: "Glacier details",
    controls: (id) => `card-panel-${id}`,
    onPick(id, focus) {
      if (id === "hypsometry" && state.tab !== id) ctx.onInteract?.();
      selectTab(id, focus);
    },
  });
  const { photo, head, show, showPlaceholder } = cardFrame(root, ctx, {
    label: "Glacier",
    className: "card",
    body: [tabs.node, ...Object.values(panels)],
    onUseData: () => ctx.onUseData?.(glacierNow()),
    onZoom: () => ctx.onZoom?.(current.props.bbox ?? current.props),
    onReframe: () => current && renderPhotoArea(),
  });
  const strip = mountStrip(photo, {
    label: "Glacier images",
    onOpen: (index) =>
      openViewer(viewerItems(), index, { onClose: (i) => strip.show(i), returnFocus: (i) => strip.buttonAt(i) }),
  });

  function selectTab(id, focus = false) {
    state.tab = id;
    tabs.select(id, focus);
    for (const tab of TABS) panels[tab.id].hidden = tab.id !== id;
  }

  const glacierNow = () => ({ rgiId: current.rgiId, row: current.row, props: current.props });

  function renderHead() {
    const { rgiId, props } = current;
    /* glac_name holds placeholders such as "Unnamed_23", so a glacier without a display_name shows its ID. */
    const name = nonEmpty(props.display_name);
    const code = nonEmpty(props.o1region) ?? regionOfId(rgiId);
    const region = regionFullName(ctx.regions, code);
    /* Two rows whatever the region's length: the kind and the region, then a named glacier's ID. */
    const kind = ["Glacier", region].filter(Boolean).join(" · ");
    ctx.onTitle?.(name ?? rgiId);
    head.replaceChildren(
      cardTitle(name ?? rgiId, rgiId, "RGI ID", ctx.onCopy),
      h(
        "p",
        { class: "card-subtitle" },
        h("span", {}, kind),
        name ? h("span", { class: "card-id" }, rgiId, copyButton(rgiId, `Copy RGI ID: ${rgiId}`, ctx.onCopy)) : null,
      ),
    );
  }

  function renderLinks(row) {
    const wrap = h("span", { class: "links" });
    if (!row.list.length) return row.value;
    const shown = state.rgi6Open ? row.list : row.list.slice(0, SHOWN_LINKS);
    /* The first ID that "+ N more" reveals takes the focus from the button it replaces. */
    wrap.append(...shown.map((id, i) => h("span", { class: "link-id", tabIndex: i === SHOWN_LINKS ? -1 : null }, id)));
    if (row.list.length > shown.length) {
      const more = button(`+ ${row.list.length - shown.length} more`, "link more-links", () => {
        state.rgi6Open = true;
        renderOverview();
        panels.overview.querySelector(".link-id[tabindex]")?.focus();
      });
      wrap.append(more);
    }
    return wrap;
  }

  function renderOverview() {
    const nodes = overviewRows(current.props, ctx.catalog.columns, ctx.regions).map(({ group, rows }) => {
      if (group === "key") return keyGrid(rows);
      if (!rows.length) return null;
      /* Submission opens on a click already, so open it shows all its rows. */
      const foldable = group !== "submission" && rows.some((r) => r.more);
      const open = state.moreOpen.has(group);
      const body = rows.map((row) =>
        factRow(row, ctx, { value: row.list ? renderLinks(row) : undefined, folded: foldable && !open }),
      );
      if (foldable) {
        const toggle = button(open ? "show less" : "show more", "link show-more", () => {
          if (open) state.moreOpen.delete(group);
          else state.moreOpen.add(group);
          renderOverview();
          panels.overview.querySelector(`.group-${group} .show-more`)?.focus();
        });
        body.push(toggle);
      }
      if (group === "submission") {
        const details = h(
          "details",
          { class: "group group-submission", open: state.submissionOpen },
          h("summary", {}, GROUP_TITLES[group]),
          body,
        );
        details.addEventListener("toggle", () => {
          state.submissionOpen = details.open;
        });
        return details;
      }
      return factGroup(group, body);
    });
    panels.overview.replaceChildren(...nodes);
  }

  /*
   * What the chart shows. The catalog's description of hypso_permille, in
   * thousandths, is about the data, not the chart, so it is not repeated here.
   */
  function hypsoCaption() {
    return h(
      "div",
      { class: "hypso-caption" },
      `Share of the glacier's area in each ${HYPSO_BAND_M} m elevation band.`,
    );
  }

  function renderHypso() {
    const { props, hypsoState } = current;
    const usable =
      Array.isArray(props.hypso_permille) && props.hypso_permille.length > 0 && Number.isFinite(props.hypso_z0_m);
    if (usable) {
      renderHypsometry(panels.hypsometry, props);
      panels.hypsometry.prepend(hypsoCaption());
    } else
      panels.hypsometry.replaceChildren(
        h("p", { class: "muted" }, hypsoState === "done" ? "No hypsometry data." : "Loading…"),
      );
  }

  function render() {
    renderHead();
    renderOverview();
    renderHypso();
    renderPhotoArea();
  }

  /**
   * The photo area: the imagery crop first, as soon as the bbox is known, then
   * the photos as they arrive. A crop that fails leaves the photos alone, or
   * a plain block when there are none; a photo that fails drops out.
   */
  const IMAGERY_ALT = "Satellite imagery of the glacier";
  const photoAlt = () => `Photo of ${head.querySelector(".card-title")?.textContent ?? ""}`;

  /** What the strip shows, in order: the crop unless it failed, then the photos that loaded. */
  function shownImages() {
    const { photos, cropFailed, failed } = current.photos;
    const { bbox } = current.props;
    return {
      bbox: bbox && !cropFailed ? bbox : null,
      photos: (photos ?? []).filter((p) => !failed.has(p.page)),
    };
  }

  function renderPhotoArea() {
    const mine = current;
    const { bbox, photos } = shownImages();
    strip.update([
      /* Keyed by glacier: a new glacier's crop is a new image, so the last one's never shows under its title. */
      ...(bbox
        ? [
            imageryItem(bbox, {
              key: `imagery:${mine.rgiId}`,
              crop: ctx.crop?.(),
              alt: IMAGERY_ALT,
              onError: cropFailedFor(mine),
            }),
          ]
        : []),
      ...photos.map((p) => photoItem(p, { alt: photoAlt(), onError: photoFailedFor(mine, p) })),
    ]);
    showPlaceholder(mine.photos.cropFailed && !photos.length);
  }

  /** The viewer's items, in the strip's order. */
  function viewerItems() {
    const { bbox, photos } = shownImages();
    return [
      ...(bbox ? [imageryViewerItem(bbox, IMAGERY_ALT)] : []),
      ...photos.map((p) => photoViewerItem(p, photoAlt())),
    ];
  }

  const cropFailedFor = (mine) => () => {
    if (current !== mine) return;
    mine.photos.cropFailed = true;
    renderPhotoArea();
  };

  const photoFailedFor = (mine, p) => () => {
    if (current !== mine) return;
    mine.photos.failed.add(p.page);
    renderPhotoArea();
  };

  function renderPhotos(photos) {
    current.photos.photos = Array.isArray(photos) ? photos : [];
    renderPhotoArea();
  }

  async function load(glacier, mine, signal) {
    const isCurrent = () => current === mine && !signal.aborted;
    try {
      let row = glacier.row;
      if (row === undefined || row === null) row = (await ctx.parquet?.rowOf?.(mine.rgiId)) ?? null;
      if (!isCurrent()) return;
      if (row === null) {
        mine.hypsoState = "done";
        renderHypso();
        return;
      }
      mine.row = row;
      const wanted = missingAttributes(glacier.props);
      const columns = [...new Set([...CARD_COLUMNS, ...(wanted.length ? ATTRIBUTE_COLUMNS : [])])];
      const values = await readRow(await ctx.parquet.open(), row, columns);
      if (!isCurrent()) return;
      Object.assign(mine.props, values);
      mine.hypsoState = "done";
      render();
    } catch {
      if (!isCurrent()) return;
      mine.hypsoState = "done";
      renderHypso();
    }
  }

  const api = {
    open(glacier) {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const mine = {
        rgiId: glacier.rgiId,
        row: glacier.row,
        props: { ...glacier.props },
        photos: { photos: null, cropFailed: false, failed: new Set() },
      };
      current = mine;
      state.rgi6Open = false;
      state.moreOpen.clear();
      show(true);
      render();
      strip.show(0);
      selectTab(state.tab);
      new Promise((resolve) => resolve(ctx.photos?.(glacier, signal)))
        .then((photos) => {
          if (current === mine && !signal.aborted) renderPhotos(photos);
        })
        .catch(() => {});
      return load(glacier, mine, signal);
    },
    close() {
      controller?.abort();
      controller = null;
      current = null;
      show(false);
    },
  };
  selectTab(state.tab);
  return api;
}
