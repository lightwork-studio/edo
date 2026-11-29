import { check, type Description } from "@edo/contract";

// The same rules the frozen record descriptions use, so stored reads and writes cannot diverge.
const valid = (description: Description) => (value: unknown) => !check(description, value).length;

export const isRecordId = valid({ type: "id" }) as (value: unknown) => value is string;
export const isPositiveNumber = valid({
  type: "number",
  minimum: 0,
  exclusiveMinimum: true,
}) as (value: unknown) => value is number;
export const isOccurredAt = valid({ type: "instant" }) as (value: unknown) => value is number;
export const isLocalDay = valid({ type: "local-day" }) as (value: unknown) => value is string;
