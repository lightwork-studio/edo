import type { Food } from "@edo/core";
import type { PackagedFoodCache } from "@edo/storage";
import { foodForPackagedProduct } from "./barcode";

/** A failed read can be retried; an absent cache or a successful miss returns an empty list. */
export function searchCachedPackagedFoods(
  cache: Pick<PackagedFoodCache, "search"> | null,
  query: string,
  accessedAt = Date.now(),
): Food[] | null {
  try {
    return (
      cache?.search(query, accessedAt).map(({ product }) => foodForPackagedProduct(product)) ?? []
    );
  } catch {
    return null;
  }
}
