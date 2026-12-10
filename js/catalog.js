/* Reads the RGI catalog: collection assets, column labels, citation and license. */

const COLLECTION_ID = /^rgi-v(\d+)-(\d+)-(\w+)$/;
const NAMES = ["glaciers", "regions", "complexes", "centerlines", "intersects"];

/**
 * @typedef {object} FetchOptions
 * @property {typeof globalThis.fetch} [fetch]
 * @property {AbortSignal} [signal]
 */

/** A signal that aborts on `signal`, when there is one, or after `timeoutMs`, whichever comes first. */
export const withTimeout = (signal, timeoutMs) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);

/**
 * The JSON at `url`; rejects on an HTTP error.
 *
 * @param {string | URL} url
 * @param {FetchOptions} [options]
 */
export async function fetchJson(url, { fetch = globalThis.fetch, signal } = {}) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

const resolve = (href, base) => new URL(href, base).href;

/**
 * Every RGI collection under a catalog, in link order. The children of one
 * catalog are fetched in parallel. `seen` stops a URL from being read twice.
 */
async function walk(url, fetchJson, seen, parent = null) {
  if (seen.has(url)) return [];
  seen.add(url);
  const json = await fetchJson(url);
  if (json.type === "Collection") {
    const match = COLLECTION_ID.exec(json.id ?? "");
    return match ? [{ major: Number(match[1]), minor: Number(match[2]), name: match[3], url, json, parent }] : [];
  }
  const children = (json.links ?? [])
    .filter((link) => link.rel === "child")
    .map((link) => walk(resolve(link.href, url), fetchJson, seen, json));
  return (await Promise.all(children)).flat();
}

/* A file's size spares a HEAD request before its first read. */
function sizeOf(asset) {
  const size = asset?.["file:size"];
  return Number.isInteger(size) && size > 0 ? size : null;
}

/*
 * Assets are picked by key: the glaciers collection has two with the data
 * role, the GeoParquet `data` and the names table `names`, whose rows are in
 * the GeoParquet's order.
 */
function toCollection({ url, json }) {
  const { data, names, pmtiles } = json.assets ?? {};
  const style = Object.values(json.assets ?? {}).find((a) => a.roles?.includes("default"));
  const abs = (asset) => (asset ? resolve(asset.href, url) : null);
  return {
    id: json.id,
    dataUrl: abs(data),
    dataSize: sizeOf(data),
    namesUrl: abs(names),
    namesSize: sizeOf(names),
    pmtilesUrl: abs(pmtiles),
    styleUrl: abs(style),
    json,
  };
}

const dataAsset = (collection) => collection.assets?.data;

/** The rows of a collection's data file, from its table:row_count, or null. */
function rowCount(collection) {
  const n = dataAsset(collection)?.["table:row_count"];
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toColumns(collection) {
  const data = dataAsset(collection);
  const columns = new Map();
  for (const column of data?.["table:columns"] ?? []) {
    const classes = column["classification:classes"];
    columns.set(column.name, {
      name: column.name,
      description: column.description ?? "",
      unit: column.unit ?? null,
      classes: classes ? new Map(classes.map((c) => [c.value, c.description])) : null,
    });
  }
  return columns;
}

/**
 * Walks the catalog at `rootUrl` and returns the highest version's five
 * collections with absolute asset URLs, the glaciers and complexes column labels, the
 * glacier count (or null), the citation, the publications and the license, and
 * the titles of the root catalog and of the version's catalog. Rejects when a
 * collection is missing.
 */
export async function loadCatalog(rootUrl, read = fetchJson) {
  let root = null;
  const readFirst = async (url) => {
    const json = await read(url);
    root ??= json;
    return json;
  };
  const found = await walk(rootUrl, readFirst, new Set());
  if (!found.length) throw new Error("The catalog holds no RGI collections");

  const top = found.reduce((best, c) =>
    c.major > best.major || (c.major === best.major && c.minor > best.minor) ? c : best,
  );
  const inVersion = found.filter((c) => c.major === top.major && c.minor === top.minor);
  const collections = {};
  for (const name of NAMES) {
    const entry = inVersion.find((c) => c.name === name);
    if (!entry) throw new Error(`The catalog has no "${name}" collection`);
    collections[name] = toCollection(entry);
  }

  const { json, url, parent } = inVersion.find((c) => c.name === "glaciers");
  const complexes = inVersion.find((c) => c.name === "complexes").json;
  const licenseLink = (json.links ?? []).find((l) => l.rel === "license");
  return {
    version: `${top.major}.${top.minor}`,
    /* The root catalog's title names the publisher in a registry; the glaciers' parent names the version. */
    title: root?.title ?? null,
    /* A collection linked from the root has no version catalog to name. */
    versionTitle: parent && parent !== root ? (parent.title ?? null) : null,
    collections,
    columns: toColumns(json),
    glacierCount: rowCount(json),
    complexColumns: toColumns(complexes),
    citation: json["sci:citation"],
    publications: Array.isArray(json["sci:publications"]) ? json["sci:publications"] : [],
    license: { id: json.license, href: licenseLink ? resolve(licenseLink.href, url) : null },
    doi: json["sci:doi"],
  };
}
