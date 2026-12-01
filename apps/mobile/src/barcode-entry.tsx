import type { PackagedFood } from "@edo/core";
import type { DiaryStore, MyFoodsStore, PackagedFoodCache } from "@edo/storage";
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
  onCacheRetry,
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
  diary: DiaryStore & MyFoodsStore;
  /** Undefined while opening, null when the independent cache is unavailable. */
  cache: PackagedFoodCache | null | undefined;
  onCacheRetry?: () => void;
  initial: BarcodeState;
  onPick: (food: PackagedFood, state: BarcodeState) => void;
  onBack: () => void;
  onSearch?: () => void;
  openCameraInitially?: boolean;
}) {
  const [submitted, setSubmitted] = useState<{
    code: string;
    source: BarcodeReadSource;
    cacheRetry?: true;
  } | null>(null);
  const [resolved, setResolved] = useState<{
    submit: NonNullable<typeof submitted>;
    cache: PackagedFoodCache | null;
    result: BarcodeResult;
  }>();
  useEffect(() => {
    if (!submitted || cache === undefined) return;
    const controller = new AbortController();
    void lookupPackagedFood({
      ...barcodeLookupOrder(submitted.code, submitted.source),
      origin: packagedCatalogOrigin,
      cache,
      keep: () => retainedProducts(diary, today),
      signal: controller.signal,
      request: fetch,
    }).then((result) => {
      if (!controller.signal.aborted) setResolved({ submit: submitted, cache, result });
    });
    return () => controller.abort();
  }, [submitted, cache, diary, today]);

  const code = submitted?.code ?? initial.code;
  const source = submitted?.source ?? initial.source ?? "manual";
  const result = submitted
    ? resolved?.submit === submitted && resolved.cache === cache
      ? resolved.result
      : null
    : initial.result;
  const pending = submitted !== null && result === null;
  const retryCache = onCacheRetry
    ? () => {
        setSubmitted({
          code,
          source,
          cacheRetry: true,
        });
        onCacheRetry();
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
      searchWhilePending={pending && (cache === undefined || submitted.cacheRetry === true)}
      onSubmit={(code, source) => setSubmitted({ code, source })}
      onPick={(food) => onPick(food, { code, result, source })}
      onBack={onBack}
      onSearch={onSearch}
      onCacheRetry={retryCache}
      openCameraInitially={openCameraInitially}
    />
  );
}
