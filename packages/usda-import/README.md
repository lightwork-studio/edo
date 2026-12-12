# USDA import previews

## Foundation Foods

Download the October 2026 **Foundation Foods JSON** ZIP from
[USDA FoodData Central](https://fdc.nal.usda.gov/download-datasets/). The preview
checks the exact archive SHA-256 and emits deterministic JSON in FDC ID order.

```sh
pnpm --silent --filter @edo/usda-import preview /path/to/foundation.zip > foundation-preview.json
```

The preview retains USDA record identifiers, source dates, nutrient IDs, and measurement
metadata. Energy uses the specific Atwater value when available, followed by general
Atwater and the legacy kcal value. Missing or unquantified values remain null.
Carbohydrate by difference includes fiber, so it is recorded separately from available
carbohydrate. The latter is left null for the fallback review. A negative calculated
residual is kept in the source measurements and mapped to null.

## SR Legacy

Download the April 2018 **SR Legacy CSV** ZIP from
[USDA FoodData Central](https://fdc.nal.usda.gov/download-datasets/).

```sh
pnpm --silent --filter @edo/usda-import preview:legacy /path/to/sr-legacy.zip > sr-legacy-preview.json
```

The preview retains the FDC ID, original NDB number and source publication date. It
joins nutrient units and derivation codes from the release's supporting tables.
The shared nutrient mapping keeps available carbohydrate unset in both previews.

## Offline search pilot

The mobile app's `usda-fallback-pilot.json` contains 27 selected SR Legacy and
Foundation Foods records with their FDC IDs, source releases, and release
checksums. USDA publishes the data under CC0 1.0. [FoodData Central licensing](https://fdc.nal.usda.gov/api-guide/#licensing)

Add Food shows a USDA result after BLS, the packaged-food cache and the personal
library all return a confirmed miss. Each language has curated aliases. An
exact alias takes priority. A reordered match must use the same words and map
to one unambiguous candidate list. The app preserves explicitly raw and cooked
preparation from the source descriptions. Food details show the source release.

A synthetic evaluation used 60 English and German searches outside the initial
alias comparison. Of 44 intended fallback searches that missed the primary
catalogs, exact aliases resolved 10 and the reordered matcher resolved 14.
All six primary-search controls stayed ahead of fallback. All ten exclusion
cases returned no USDA result. This sample measures the selected pilot foods.
