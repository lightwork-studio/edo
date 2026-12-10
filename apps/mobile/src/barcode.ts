import {
  decodePackagedFood,
  type Food,
  normalizeOpenFoodFactsBarcode,
  type PackagedFood,
} from "@edo/core";
import type { DiaryStore, MyFoodsStore, PackagedFoodCache } from "@edo/storage";
import { addDays, nutrientValue } from "./diary-view";
import type { Strings } from "./strings";

export type BarcodeResult =
  | { status: "found"; products: readonly PackagedFood[]; cached: boolean }
  | { status: "invalid" | "not-found" | "unavailable" | "rate-limited" };

export type BarcodeReadSource = "manual" | "camera" | "camera-upc-e";

type CatalogResult =
  | { status: "found"; products: readonly PackagedFood[]; complete: boolean }
  | Exclude<BarcodeResult, { status: "found" }>;

export const openFoodFactsLicenseUrl = "https://opendatacommons.org/licenses/odbl/1-0/";

type BarcodeMiss = Exclude<BarcodeResult, { status: "found" }>["status"];

/** The notice for a lookup without products. A rate limit is temporary, not a missing product. */
export function barcodeNotice(
  status: BarcodeMiss,
  t: Pick<
    Strings,
    "invalidBarcode" | "barcodeNotFound" | "barcodeUnavailable" | "barcodeRateLimited"
  >,
) {
  const copy = {
    invalid: t.invalidBarcode,
    "not-found": t.barcodeNotFound,
    unavailable: t.barcodeUnavailable,
    "rate-limited": t.barcodeRateLimited,
  };
  return { text: copy[status], canSearch: status !== "invalid" };
}

const basisLabels = {
  "per-100-g": "per100g",
  "per-100-ml": "per100ml",
  "per-portion": "perPortion",
} as const;

export function barcodeNutritionSummary(food: PackagedFood, t: Strings, locale: string): string {
  const nutrition = food.nutrition;
  if (!nutrition) return t.barcodeNutritionUnavailable;
  const { basis, nutrients, portionSize } = nutrition;
  const details = [
    nutrients.kcal === null
      ? t.barcodeCaloriesUnavailable
      : nutrientValue(nutrients.kcal, locale, "kcal"),
    t[basisLabels[basis]],
  ];
  if (portionSize) {
    const amount = new Intl.NumberFormat(locale, { maximumSignificantDigits: 15 }).format(
      portionSize.amount,
    );
    const size = `${amount} ${portionSize.unit}`;
    if (basis === "per-portion") details[1] += ` (${size})`;
    else details.push(`${t.foodDetailPortions("1", 1)} = ${size}`);
  }
  if (food.preparation === "prepared") details.push(t.barcodePrepared);
  if (food.preparation === "as-sold") details.push(t.barcodeAsSold);
  return details.join(" · ");
}

const freshnessMs = 7 * 24 * 60 * 60 * 1000;
const lookupTimeoutMs = 5000;
const maxBarcodeLength = 64;
const maxResponseBytes = 256 * 1024;
const previewPath = "/catalog-preview/open-food-facts/barcodes/";
const recentDays = 30;
const futureTravelDays = 2;

function isFresh(checkedAt: number, now: number): boolean {
  return checkedAt <= now && now - checkedAt < freshnessMs;
}

/** Expand camera-identified UPC-E using GS1 General Specifications §5.2.2.4.2. */
export function expandUpcE(code: string): string | null {
  if (!/^0[0-9]{7}$/.test(code)) return null;
  const marker = code[6];
  const prefix = code.slice(0, 3);
  const checkDigit = code.slice(7);
  let expanded: string;
  if (marker === "0" || marker === "1" || marker === "2") {
    expanded = `${prefix}${marker}0000${code.slice(3, 6)}${checkDigit}`;
  } else if (marker === "3") {
    expanded = `${code.slice(0, 4)}00000${code.slice(4, 6)}${checkDigit}`;
  } else if (marker === "4") {
    expanded = `${code.slice(0, 5)}00000${code[5]}${checkDigit}`;
  } else {
    expanded = `${code.slice(0, 6)}0000${marker}${checkDigit}`;
  }
  let sum = 0;
  for (const [position, digit] of [...expanded].entries()) {
    sum += Number(digit) * (position % 2 === 0 ? 3 : 1);
  }
  return sum % 10 === 0 ? expanded : null;
}

export function barcodeLookupOrder(code: string, source: BarcodeReadSource) {
  // The camera already identified the format of a non-UPC-E scan.
  if (source === "camera") return { code };
  const expanded = expandUpcE(code);
  if (expanded === null) return { code };
  return source === "camera-upc-e"
    ? { code: expanded, alternateCode: code }
    : { code, alternateCode: expanded };
}

export function* recentPackagedDays(today: string): Iterable<string> {
  // A captured local day can be up to two calendar days ahead after travel.
  for (let offset = -futureTravelDays; offset < recentDays; offset += 1) {
    yield addDays(today, -offset);
  }
}

export function retainedProducts(
  diary: Pick<DiaryStore, "listCapturedPackagedFoodIds"> & Pick<MyFoodsStore, "listFavorites">,
  today: string,
): string[] {
  const ids = new Set<string>();
  for (const favorite of diary.listFavorites()) {
    if (favorite.provider === "open-food-facts") ids.add(favorite.sourceId);
  }
  const firstDay = addDays(today, 1 - recentDays);
  const lastDay = addDays(today, futureTravelDays);
  for (const id of diary.listCapturedPackagedFoodIds(firstDay, lastDay)) ids.add(id);
  return [...ids];
}

export function foodForPackagedProduct(product: PackagedFood): Food {
  const { id, release, name, preparation } = product;
  return {
    id,
    release,
    name,
    preparation,
    nutrition: product.nutrition ?? {
      basis: "per-portion",
      nutrients: {
        kcal: null,
        proteinG: null,
        availableCarbohydratesG: null,
        fatG: null,
        fiberG: null,
      },
    },
  };
}

export function readPackagedSelection(
  food: Food,
  cache: Pick<PackagedFoodCache, "findByIds"> | null | undefined,
  now: number,
): { food: Food; recheck: PackagedFood | null } {
  const fallback = { food, recheck: null };
  if (food.id.provider !== "open-food-facts" || !cache) return fallback;
  try {
    const [row] = cache.findByIds([food.id.sourceId], now);
    if (!row || row.product.id.sourceId !== food.id.sourceId) return fallback;
    return {
      food: foodForPackagedProduct(row.product),
      recheck: isFresh(row.checkedAt, now) ? null : row.product,
    };
  } catch {
    return fallback;
  }
}

function readProducts(value: unknown, key: string): PackagedFood[] | null {
  if (
    value === null ||
    typeof value !== "object" ||
    !("products" in value) ||
    !Array.isArray(value.products) ||
    value.products.length === 0
  ) {
    return null;
  }
  const products: PackagedFood[] = [];
  const ids = new Set<string>();
  for (const item of value.products) {
    const product = decodePackagedFood(item);
    if (
      !product ||
      normalizeOpenFoodFactsBarcode(product.barcode) !== key ||
      ids.has(product.id.sourceId)
    )
      return null;
    ids.add(product.id.sourceId);
    products.push(product);
  }
  return products;
}

type CatalogFetch = (
  url: string,
  init: {
    signal: AbortSignal;
    credentials: "omit";
    redirect: "error";
    headers: Record<string, string>;
  },
) => Promise<Response>;

async function readCatalogJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get("content-length");
  const type = response.headers.get("content-type");
  if (
    type?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json" ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > maxResponseBytes))
  ) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(maxResponseBytes);
  let offset = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) return null;
      if (done) break;
      if (value.byteLength > maxResponseBytes - offset) {
        cancel();
        return null;
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)));
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function fromCatalog(
  origin: string,
  code: string,
  key: string,
  signal: AbortSignal,
  request: CatalogFetch,
): Promise<CatalogResult> {
  try {
    const url = `${origin}${previewPath}${code}`;
    const response = await request(url, {
      signal,
      credentials: "omit",
      redirect: "error",
      headers: { Accept: "application/json" },
    });
    if (signal.aborted || response.redirected || (response.url && response.url !== url)) {
      void response.body?.cancel().catch(() => {});
      return { status: "unavailable" };
    }
    if (response.status !== 200 && response.status !== 404) {
      void response.body?.cancel().catch(() => {});
      return { status: response.status === 429 ? "rate-limited" : "unavailable" };
    }
    if (response.status === 404) {
      const value = await readCatalogJson(response, signal);
      return value !== null &&
        typeof value === "object" &&
        "status" in value &&
        value.status === "not-found"
        ? { status: "not-found" }
        : { status: "unavailable" };
    }
    const value = await readCatalogJson(response, signal);
    if (
      value === null ||
      typeof value !== "object" ||
      !("status" in value) ||
      value.status !== "found"
    ) {
      return { status: "unavailable" };
    }
    const products = readProducts(value, key);
    if (!products) return { status: "unavailable" };
    const complete =
      "source" in value &&
      value.source === "catalog" &&
      "releaseManifestSha256" in value &&
      typeof value.releaseManifestSha256 === "string" &&
      /^[a-f0-9]{64}$/.test(value.releaseManifestSha256);
    return { status: "found", products, complete };
  } catch {
    return { status: "unavailable" };
  }
}

interface LookupOptions {
  code: string;
  origin: string | null;
  cache: PackagedFoodCache | null;
  keep: () => string[];
  signal: AbortSignal;
  now?: () => number;
  request?: CatalogFetch;
  onCacheReadError?: () => void;
}

interface LookupDeadline {
  signal: AbortSignal;
  interrupted: Promise<CatalogResult>;
}

async function withLookupDeadline<T>(
  signal: AbortSignal,
  lookup: (deadline: LookupDeadline) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  // The lookup must finish even when the network adapter does not settle on abort.
  const interrupted = new Promise<CatalogResult>((resolve) => {
    controller.signal.addEventListener("abort", () => resolve({ status: "unavailable" }), {
      once: true,
    });
  });
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, lookupTimeoutMs);
  try {
    return await lookup({ signal: controller.signal, interrupted });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
}

export async function revalidatePackagedSelection(
  product: PackagedFood,
  options: Omit<LookupOptions, "code">,
): Promise<Food | null> {
  const code =
    product.barcode.length <= maxBarcodeLength
      ? product.barcode
      : normalizeOpenFoodFactsBarcode(product.barcode);
  if (!code) return null;
  const result = await withLookupDeadline(options.signal, (deadline) =>
    lookupCode({ ...options, code }, deadline, true),
  );
  const updated =
    result.status === "found" && !result.cached
      ? result.products.find(({ id }) => id.sourceId === product.id.sourceId)
      : undefined;
  return updated ? foodForPackagedProduct(updated) : null;
}

export async function lookupPackagedFood(
  options: LookupOptions & { alternateCode?: string },
): Promise<BarcodeResult> {
  return withLookupDeadline(options.signal, async (deadline) => {
    const result = await lookupCode(options, deadline);
    if (
      !options.alternateCode ||
      options.alternateCode === options.code ||
      options.signal.aborted ||
      result.status === "found"
    )
      return result;
    // A UPC-E may be stored as printed or expanded to its GTIN-12.
    const alternate = await lookupCode(
      {
        ...options,
        code: options.alternateCode,
        origin: result.status === "not-found" ? options.origin : null,
      },
      deadline,
    );
    if (
      alternate.status === "found" ||
      (result.status === "not-found" &&
        (alternate.status === "rate-limited" || alternate.status === "unavailable"))
    ) {
      return alternate;
    }
    return result;
  });
}

async function lookupCode(
  {
    code,
    origin,
    cache,
    keep,
    signal,
    now = Date.now,
    request = fetch,
    onCacheReadError,
  }: LookupOptions,
  deadline: LookupDeadline,
  revalidate = false,
): Promise<BarcodeResult> {
  if (signal.aborted) return { status: "unavailable" };
  const cleaned = code.trim();
  const key = cleaned.length <= maxBarcodeLength ? normalizeOpenFoodFactsBarcode(cleaned) : null;
  if (!key) return { status: "invalid" };
  const checkedAt = now();
  let cached = [] as ReturnType<PackagedFoodCache["lookupBarcode"]>;
  try {
    cached = cache?.lookupBarcode(cleaned, checkedAt) ?? [];
  } catch {
    onCacheReadError?.();
  }
  const cacheHit: BarcodeResult | undefined = cached.length
    ? { status: "found", products: cached.map(({ product }) => product), cached: true }
    : undefined;
  if (cacheHit && !revalidate && cached.every((row) => isFresh(row.checkedAt, checkedAt)))
    return cacheHit;
  if (!origin || deadline.signal.aborted) return cacheHit ?? { status: "unavailable" };
  const result = await Promise.race([
    fromCatalog(origin, cleaned, key, deadline.signal, request),
    deadline.interrupted,
  ]);
  if (signal.aborted) return { status: "unavailable" };
  if (deadline.signal.aborted) return cacheHit ?? { status: "unavailable" };
  if (result.status !== "found") return cacheHit ?? result;
  try {
    if (result.complete) cache?.saveBarcodeCandidates(cleaned, result.products, checkedAt, keep());
    else cache?.save(result.products, checkedAt, keep());
  } catch {
    // A failed cache write does not change the trusted result of this lookup.
  }
  return { status: "found", products: result.products, cached: false };
}
