import type { PackagedFood } from "@edo/core";
import type { PackagedFoodCache } from "@edo/storage";
import { fetch } from "expo/fetch";
import { useEffect, useState } from "react";
import {
  type BarcodeReadSource,
  type BarcodeResult,
  barcodeLookupOrder,
  lookupPackagedFood,
  retainedProducts,
} from "./barcode";
import { BarcodeScreen } from "./barcode-screen";
import { packagedCatalogOrigin } from "./catalog-origin";
import type { Strings } from "./strings";

export interface BarcodeState {
  code: string;
  result: BarcodeResult | null;
  source?: BarcodeReadSource;
}

export function BarcodeEntry({
  t,
  locale,
  date,
  today,
  diary,
  cache,
  reopenCache,
  initial,
  onPick,
  onBack,
  onSearch,
  openCameraInitially,
}: {
  t: Strings;
  locale: string;
  date: string;
  today: string;
  diary: Parameters<typeof retainedProducts>[0];
  /** Undefined while opening, null when the independent cache is unavailable. */
  cache: PackagedFoodCache | null | undefined;
  reopenCache?: () => void;
  initial: BarcodeState;
  onPick: (food: PackagedFood, state: BarcodeState) => void;
  onBack: () => void;
  onSearch?: () => void;
  openCameraInitially?: boolean;
}) {
  const [submitted, setSubmitted] = useState<{
    code: string;
    source: BarcodeReadSource;
    offlineRetry?: true;
  } | null>(null);
  const [resolved, setResolved] = useState<{
    submit: NonNullable<typeof submitted>;
    cache: PackagedFoodCache | null;
    result: BarcodeResult;
    cacheReadFailed: boolean;
  }>();
  useEffect(() => {
    if (!submitted || cache === undefined) return;
    const controller = new AbortController();
    let cacheReadFailed = false;
    void lookupPackagedFood({
      ...barcodeLookupOrder(submitted.code, submitted.source),
      origin: submitted.offlineRetry ? null : packagedCatalogOrigin,
      cache,
      keep: () => retainedProducts(diary, today),
      signal: controller.signal,
      request: fetch,
      onCacheReadError: () => {
        cacheReadFailed = true;
      },
    }).then((result) => {
      // An offline miss after a rate limit does not replace the catalog's response.
      const displayedResult =
        submitted.offlineRetry && result.status === "unavailable"
          ? ({ status: "rate-limited" } as const)
          : result;
      if (!controller.signal.aborted)
        setResolved({ submit: submitted, cache, result: displayedResult, cacheReadFailed });
    });
    return () => controller.abort();
  }, [submitted, cache, diary, today]);

  const code = submitted?.code ?? initial.code;
  const source = submitted?.source ?? initial.source ?? "manual";
  const current = resolved?.submit === submitted && resolved.cache === cache ? resolved : undefined;
  const result = submitted ? (current?.result ?? null) : initial.result;
  const pending = submitted !== null && result === null;
  const retryCache =
    reopenCache && (cache === null || current?.cacheReadFailed)
      ? () => {
          setSubmitted({
            code,
            source,
            ...(result?.status === "rate-limited" && { offlineRetry: true }),
          });
          reopenCache();
        }
      : undefined;
  return (
    <BarcodeScreen
      t={t}
      locale={locale}
      date={date}
      code={code}
      source={source}
      result={result}
      pending={pending}
      onSubmit={(code, source) => setSubmitted({ code, source })}
      onPick={(food) => onPick(food, { code, result, source })}
      onBack={onBack}
      onSearch={onSearch}
      onCacheRetry={retryCache}
      openCameraInitially={openCameraInitially}
    />
  );
}
