import {
  check,
  type Description,
  type JsonObject,
  type JsonValue,
  type ObjectDescription,
  type RecordKey,
  recordContent,
} from "@edo/contract";
import {
  type DailyNutritionTarget,
  foodForRecipe,
  manualNutritionTarget,
  type Recipe,
} from "@edo/core";
import { InvalidSyncContent } from "./sync-store.ts";

function object(value: JsonValue | undefined): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function invalid(reason: string): never {
  throw new InvalidSyncContent(reason);
}

function sameJson(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((child, index) => sameJson(child, b[index]));
  }
  const left = object(a);
  const right = object(b);
  if (!left || !right) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  );
}

function apply(
  description: Description,
  current: JsonValue | undefined,
  value: JsonValue,
  name: string,
): JsonValue {
  if (description.type === "object") {
    const submitted = object(value);
    return submitted
      ? project(description, object(current), submitted, name)
      : invalid(`Invalid ${name}`);
  }
  if (description.type === "keyed-items") {
    if (!Array.isArray(value) || value.length < description.minItems) {
      return invalid(`Invalid ${name}`);
    }
    const previous = new Map<string, JsonObject>();
    for (const entry of Array.isArray(current) ? current : []) {
      const row = object(entry);
      if (row && typeof row.id === "string") previous.set(row.id, row);
    }
    const seen = new Set<string>();
    return value.map((entry) => {
      const row = object(entry);
      if (!row || typeof row.id !== "string" || seen.has(row.id))
        return invalid(`Invalid IDs in ${name}`);
      seen.add(row.id);
      return project(description.of, previous.get(row.id) ?? null, row, name);
    });
  }
  if (check(description, value).length) return invalid(`Invalid ${name}`);
  return value;
}

function project(
  description: ObjectDescription,
  current: JsonObject | null,
  submitted: JsonObject,
  name: string,
): JsonObject {
  const next = { ...current };
  for (const [key, value] of Object.entries(submitted)) {
    if (Object.hasOwn(description.properties, key)) continue;
    // An older peer may echo an opaque value. It can only write fields declared by its release.
    if (!current || !Object.hasOwn(current, key) || !sameJson(current[key], value)) {
      return invalid(`This release cannot set one of the fields in ${name}`);
    }
  }
  for (const [key, property] of Object.entries(description.properties)) {
    const value = submitted[key];
    if (value !== undefined) {
      next[key] = apply(property, current?.[key], value, `${name}.${key}`);
    } else if (description.required.includes(key)) {
      return invalid(`Missing ${name}.${key}`);
    } else {
      delete next[key];
    }
  }
  return next;
}

function verifyIdentity(key: RecordKey, record: JsonObject) {
  if (key.kind === "favorite") {
    if (JSON.stringify([record.provider, record.sourceId]) !== key.id) {
      return invalid("The favourite content does not match its record ID");
    }
    const snapshot = object(record.food);
    const snapshotId = object(snapshot?.id);
    if (
      snapshot &&
      (!snapshotId ||
        record.provider !== "open-food-facts" ||
        snapshot.release === null ||
        snapshotId.provider !== record.provider ||
        snapshotId.sourceId !== record.sourceId)
    ) {
      return invalid("The saved nutrition does not match its favourite");
    }
    return;
  }
  if (key.kind === "custom-food") {
    const foodId = object(record.id);
    if (
      foodId?.provider !== "local" ||
      foodId.sourceId !== key.id ||
      record.release !== null ||
      key.id.startsWith("recipe:")
    ) {
      return invalid("The custom food content does not match its record ID");
    }
    return;
  }
  if (record.id !== key.id) return invalid("The content does not match its record ID");
  if (key.kind === "nutrition-target") {
    const target = record.target as unknown as DailyNutritionTarget;
    try {
      const expected = manualNutritionTarget(target);
      if (target.availableCarbohydratesG !== expected.availableCarbohydratesG) {
        return invalid("The carbohydrate target must fill the remaining energy budget");
      }
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError)
        return invalid("Invalid nutrition target energy budget");
      throw error;
    }
  }
  if (key.kind === "recipe") {
    try {
      foodForRecipe(record as unknown as Recipe);
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError)
        return invalid("Invalid recorded recipe portions");
      throw error;
    }
  }
}

/** Validate candidate content while retaining fields defined by a later writer. */
export function applyRecordContent({
  key,
  release,
  current,
  submitted,
}: {
  key: RecordKey;
  release: string;
  current: JsonObject | null;
  submitted: JsonObject;
}): JsonObject {
  const shape = recordContent(release, key.kind);
  if (!shape) return invalid("Record is unavailable to this sync release");
  const record = project(shape, current, submitted, key.kind);
  verifyIdentity(key, record);
  if (key.kind === "nutrition-target" && current && !sameJson(current, record)) {
    return invalid("Changing a nutrition target requires a new revision ID");
  }
  if (
    key.kind === "meal" &&
    record.utcOffsetMinutes === undefined &&
    current?.utcOffsetMinutes !== undefined &&
    shape.properties.utcOffsetMinutes &&
    !check(shape.properties.utcOffsetMinutes, current.utcOffsetMinutes).length &&
    record.localDay === current.localDay &&
    record.occurredAt === current.occurredAt
  ) {
    return { ...record, utcOffsetMinutes: current.utcOffsetMinutes };
  }
  return record;
}
