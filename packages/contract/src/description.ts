/*
 * A JSON description language for frozen sync releases. Record shapes and wire messages are
 * written as data so a release can be frozen and an archived peer can check replies against it
 * without importing current Edo code. `packages/contract/peer/peer.ts` interprets the same
 * descriptions on its own and must stay in agreement with `check` below.
 */

export type Description =
  | { readonly type: "text"; readonly maxLength?: number }
  | { readonly type: "id"; readonly maxLength?: number }
  | { readonly type: "token" }
  | { readonly type: "release" }
  | { readonly type: "local-day" }
  | { readonly type: "instant" }
  | {
      readonly type: "number";
      readonly integer?: true;
      readonly minimum?: number;
      readonly exclusiveMinimum?: true;
      readonly maximum?: number;
    }
  | { readonly type: "boolean" }
  | { readonly type: "literal"; readonly value: string }
  | { readonly type: "enum"; readonly values: readonly string[] }
  | { readonly type: "nullable"; readonly of: Description }
  | {
      readonly type: "array";
      readonly of: Description;
      readonly minItems?: number;
      readonly maxItems: number;
      readonly unique?: true;
    }
  | ObjectDescription
  | { readonly type: "keyed-items"; readonly of: ObjectDescription; readonly minItems: number }
  | { readonly type: "json-object" }
  | {
      readonly type: "union";
      readonly discriminator: string;
      readonly variants: readonly ObjectDescription[];
    };

export interface ObjectDescription {
  readonly type: "object";
  readonly properties: Readonly<Record<string, Description>>;
  readonly required: readonly string[];
}

const maxInstant = 8_640_000_000_000_000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, maxLength?: number): value is string {
  return (
    typeof value === "string" &&
    Boolean(value.trim()) &&
    (maxLength === undefined || value.length <= maxLength)
  );
}

/**
 * Validates one value against a description and returns its problems as text. With `open`, objects
 * may carry fields the description does not list, as record content from a later release.
 */
export function check(
  description: Description,
  value: unknown,
  path = "$",
  open = false,
): string[] {
  const problems: string[] = [];
  const fail = (message: string) => problems.push(`${path} ${message}`);
  switch (description.type) {
    case "text":
      if (!text(value, description.maxLength)) fail("is not non-blank text within its length");
      break;
    case "id":
      if (
        !text(value, description.maxLength) ||
        value.includes("\0") ||
        /[\ud800-\udfff]/u.test(value)
      )
        fail("is not a valid ID");
      break;
    case "token":
      if (!text(value, 64) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) fail("is not a token");
      break;
    case "release":
      if (!text(value, 16) || !/^\d+\.\d+(?:\.\d+)?$/.test(value)) fail("is not a release");
      break;
    case "local-day": {
      const date =
        typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
          ? new Date(`${value}T00:00:00Z`)
          : null;
      // An impossible month or day gives an invalid date, which toISOString cannot format.
      const valid =
        date !== null &&
        Number.isFinite(date.valueOf()) &&
        date.toISOString().slice(0, 10) === value;
      if (!valid) fail("is not a calendar day");
      break;
    }
    case "instant":
      if (!Number.isSafeInteger(value) || Math.abs(value as number) > maxInstant)
        fail("is not a millisecond instant");
      break;
    case "number": {
      const { integer, minimum, exclusiveMinimum, maximum } = description;
      if (typeof value !== "number" || !Number.isFinite(value)) fail("is not a number");
      else if (integer && !Number.isSafeInteger(value)) fail("is not an integer");
      else if (
        (minimum !== undefined && (exclusiveMinimum ? value <= minimum : value < minimum)) ||
        (maximum !== undefined && value > maximum)
      )
        fail("is out of range");
      break;
    }
    case "boolean":
      if (typeof value !== "boolean") fail("is not a boolean");
      break;
    case "literal":
      if (value !== description.value) fail(`is not ${JSON.stringify(description.value)}`);
      break;
    case "enum":
      if (typeof value !== "string" || !description.values.includes(value))
        fail("is not an allowed value");
      break;
    case "nullable":
      if (value !== null) problems.push(...check(description.of, value, path, open));
      break;
    case "array":
      if (!Array.isArray(value)) fail("is not a list");
      else if (value.length < (description.minItems ?? 0) || value.length > description.maxItems)
        fail("has the wrong number of items");
      else {
        if (
          description.unique &&
          new Set(value.map((item) => JSON.stringify(item))).size !== value.length
        )
          fail("repeats an item");
        value.forEach((item, index) => {
          problems.push(...check(description.of, item, `${path}[${index}]`, open));
        });
      }
      break;
    case "object": {
      if (!isObject(value)) {
        fail("is not an object");
        break;
      }
      if (!open) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(description.properties, key)) fail(`has unknown field ${key}`);
        }
      }
      for (const [key, property] of Object.entries(description.properties)) {
        if (Object.hasOwn(value, key))
          problems.push(...check(property, value[key], `${path}.${key}`, open));
        else if (description.required.includes(key)) fail(`is missing ${key}`);
      }
      break;
    }
    case "keyed-items": {
      if (!Array.isArray(value) || value.length < description.minItems) {
        fail("is not a list with enough items");
        break;
      }
      const ids = new Set<string>();
      value.forEach((item, index) => {
        const id = isObject(item) ? item.id : undefined;
        if (typeof id !== "string" || ids.has(id)) fail(`[${index}] has a missing or repeated id`);
        else ids.add(id);
        problems.push(...check(description.of, item, `${path}[${index}]`, open));
      });
      break;
    }
    case "json-object":
      if (!isObject(value)) fail("is not an object");
      break;
    case "union": {
      const tag = isObject(value) ? value[description.discriminator] : undefined;
      const variant = description.variants.find((candidate) => {
        const property = candidate.properties[description.discriminator];
        return property?.type === "literal" && property.value === tag;
      });
      if (!variant) fail(`has no ${description.discriminator} variant`);
      else problems.push(...check(variant, value, path, open));
      break;
    }
  }
  return problems;
}

export function object(
  properties: Readonly<Record<string, Description>>,
  optional: readonly string[] = [],
): ObjectDescription {
  return {
    type: "object",
    properties,
    required: Object.keys(properties).filter((key) => !optional.includes(key)),
  };
}
