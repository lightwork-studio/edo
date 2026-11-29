import type { PackagedFood } from "@edo/core";
import type { DiaryStore, MyFoodsStore, PackagedFoodCache } from "@edo/storage";
import { useEffect, useState } from "react";
import {
  type BarcodeResult,
  barcodeLookupOrder,
  lookupPackagedFood,
  retainedProducts,
} from "./barcode";
import { type BarcodeReadSource, BarcodeScreen } from "./barcode-screen";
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
  initial: BarcodeState;
  onPick: (food: PackagedFood, state: BarcodeState) => void;
  onBack: () => void;
  onSearch?: () => void;
  openCameraInitially?: boolean;
}) {
  const [submitted, setSubmitted] = useState<{ code: string; source: BarcodeReadSource } | null>(
    null,
  );
  const [resolved, setResolved] = useState<{
    submit: NonNullable<typeof submitted>;
    result: BarcodeResult;
  }>();
  useEffect(() => {
    if (!submitted || cache === undefined) return;
    const controller = new AbortController();
    void lookupPackagedFood({
      ...barcodeLookupOrder(submitted.code, submitted.source === "camera-upc-e"),
      origin: "https://example.test",
      cache,
      keep: () => retainedProducts(diary, today),
      signal: controller.signal,
      request: async () => {
        console.info("EDO_NATIVE_BARCODE_LIMIT_FIXTURE");
        return new Response(JSON.stringify({ status: "rate-limited" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "60" },
        });
      },
    }).then((result) => {
      if (!controller.signal.aborted) setResolved({ submit: submitted, result });
    });
    return () => controller.abort();
  }, [submitted, cache, diary, today]);

  const code = submitted?.code ?? initial.code;
  const result = submitted
    ? resolved?.submit === submitted
      ? resolved.result
      : null
    : initial.result;
  return (
    <BarcodeScreen
      t={t}
      locale={locale}
      date={date}
      code={code}
      result={result}
      pending={submitted !== null && result === null}
      onSubmit={(code, source) => setSubmitted({ code, source })}
      onPick={(food) => onPick(food, { code, result, source: submitted?.source ?? initial.source })}
      onBack={onBack}
      onSearch={onSearch}
      openCameraInitially={openCameraInitially}
    />
  );
}
