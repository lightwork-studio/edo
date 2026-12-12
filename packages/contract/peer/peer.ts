/*
 * A minimal sync client for one protocol release, used as a historical peer in compatibility tests.
 * `pnpm contract:freeze <release>` copies this file and the release's frozen contract into
 * `history/<release>/`, where they never change once the release ships. It must stay
 * self-contained: it may import only Node built-ins, never current Edo code.
 *
 * Everything it sends and receives is checked against the frozen contract, not against today's
 * decoders, so a server that answers in a changed format fails here.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

// biome-ignore lint/suspicious/noExplicitAny: interprets frozen JSON descriptions
type Description = any;
type Json = Record<string, unknown>;

export interface FrozenContract {
  release: string;
  features: string[];
  kinds: Record<string, Description>;
  messages: Record<"pushRequest" | "pushResponse" | "pullRequest" | "pullResponse", Description>;
  negotiation: Record<"helloRequest" | "helloResponse" | "refusal" | "errorResponse", Description>;
}

export function loadContract(directory: URL): FrozenContract {
  return JSON.parse(readFileSync(new URL("contract.json", directory), "utf8")) as FrozenContract;
}

const maxInstant = 8_640_000_000_000_000;

function isObject(value: unknown): value is Json {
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
 * Validates a value against a frozen description and returns its problems as text. With `open`,
 * objects may carry fields the description does not list, as record content from a later release.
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
      const variant = (description.variants as Description[]).find((candidate) => {
        const property = candidate.properties[description.discriminator];
        return property?.type === "literal" && property.value === tag;
      });
      if (!variant) fail(`has no ${description.discriminator} variant`);
      else problems.push(...check(variant, value, path, open));
      break;
    }
    default:
      fail(`uses an unknown description type ${description.type}`);
  }
  return problems;
}

/** Compares JSON values regardless of object key order. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
  );
}

/**
 * Paths of fields outside this release that differ from the stored copy. Keyed items are matched
 * by id, as the server matches them.
 */
function changedLaterFields(
  description: Description,
  value: unknown,
  stored: unknown,
  path = "$",
): string[] {
  if (description.type === "nullable") {
    return value === null ? [] : changedLaterFields(description.of, value, stored, path);
  }
  if (description.type === "keyed-items" && Array.isArray(value)) {
    const previous = new Map<unknown, unknown>(
      (Array.isArray(stored) ? stored : []).filter(isObject).map((item) => [item.id, item]),
    );
    return value.flatMap((item, index) =>
      changedLaterFields(
        description.of,
        item,
        isObject(item) ? previous.get(item.id) : undefined,
        `${path}[${index}]`,
      ),
    );
  }
  if (description.type !== "object" || !isObject(value)) return [];
  const before = isObject(stored) ? stored : {};
  return Object.entries(value).flatMap(([key, field]) =>
    Object.hasOwn(description.properties, key)
      ? changedLaterFields(description.properties[key], field, before[key], `${path}.${key}`)
      : Object.hasOwn(before, key) && sameJson(before[key], field)
        ? []
        : [`${path}.${key}`],
  );
}

export class PeerProtocolError extends Error {
  override name = "PeerProtocolError";
}

function expectValid(description: Description, value: unknown, what: string, open = false) {
  const problems = check(description, value, "$", open);
  if (problems.length > 0) throw new PeerProtocolError(`${what}: ${problems.join("; ")}`);
}

/** Sends one request with the device credential and returns the status and parsed body. */
export type Transport = (path: string, body: Json) => Promise<{ status: number; body: unknown }>;

export interface PeerRecord {
  kind: string;
  id: string;
  revision: number;
  state: "live" | "deleted" | "unavailable";
  content?: Json;
}

/** A client that speaks exactly one frozen release and keeps its state in memory. */
export class HistoricalPeer {
  readonly contract: FrozenContract;
  readonly transport: Transport;
  readonly records = new Map<string, PeerRecord>();
  accountBinding = "";
  lineage = "";
  revision = 0;
  cursor = 0;
  #submissions = 0;

  constructor(contract: FrozenContract, transport: Transport) {
    this.contract = contract;
    this.transport = transport;
  }

  get release(): string {
    return this.contract.release;
  }

  newSubmissionId(): string {
    this.#submissions += 1;
    return `peer-${this.release}-${this.#submissions}-${randomUUID()}`;
  }

  async #call(path: string, body: Json, refusal = false) {
    const response = await this.transport(path, body);
    if (response.status === 426 && refusal) {
      expectValid(this.contract.negotiation.refusal, response.body, `${path} refusal`);
    } else if (response.status !== 200) {
      expectValid(this.contract.negotiation.errorResponse, response.body, `${path} error`);
    }
    return { status: response.status, body: response.body as Json };
  }

  /** Negotiates this release. Returns the hello reply, refusal or error body. */
  async hello(): Promise<{ status: number; body: Json }> {
    const request = { releases: [this.release], features: [...this.contract.features] };
    expectValid(this.contract.negotiation.helloRequest, request, "hello request");
    const response = await this.#call("/sync/hello", request, true);
    if (response.status === 200) {
      expectValid(this.contract.negotiation.helloResponse, response.body, "hello response");
      if (response.body.release !== this.release) {
        throw new PeerProtocolError("hello response names a release this peer did not offer");
      }
      const features = response.body.features as string[];
      if (features.some((feature) => !this.contract.features.includes(feature))) {
        throw new PeerProtocolError("hello response names a feature this peer did not offer");
      }
      this.accountBinding = String(response.body.accountBinding);
      this.lineage = String(response.body.lineage);
      this.revision = Number(response.body.revision);
    }
    return response;
  }

  #scope() {
    return { accountBinding: this.accountBinding, release: this.release, lineage: this.lineage };
  }

  /**
   * Builds a put of `content` and checks it against this release's record description. Fields
   * outside the release are allowed only when they repeat the stored copy unchanged.
   */
  put(kind: string, id: string, content: Json, submissionId = this.newSubmissionId()): Json {
    const definition = this.contract.kinds[kind];
    if (!definition) throw new PeerProtocolError(`${kind} is not in release ${this.release}`);
    const changed = changedLaterFields(
      definition,
      content,
      this.records.get(`${kind}/${id}`)?.content,
    );
    if (changed.length > 0) {
      throw new PeerProtocolError(
        `${kind} content sets ${changed.join(", ")}, which release ${this.release} lacks`,
      );
    }
    // Any remaining unknown fields repeat the stored copy unchanged.
    expectValid(definition, content, `${kind} content`, true);
    return {
      op: "put",
      submissionId,
      kind,
      id,
      baseRevision: this.records.get(`${kind}/${id}`)?.revision ?? null,
      content,
    };
  }

  delete(kind: string, id: string, submissionId = this.newSubmissionId()): Json {
    if (!this.contract.kinds[kind]) throw new PeerProtocolError(`${kind} is not in this release`);
    const baseRevision = this.records.get(`${kind}/${id}`)?.revision ?? null;
    return { op: "delete", submissionId, kind, id, baseRevision };
  }

  /** Sends submissions, checks the reply against the frozen release and records the outcomes. */
  async push(submissions: Json[]): Promise<{ status: number; body: Json }> {
    const request = { ...this.#scope(), submissions };
    expectValid(this.contract.messages.pushRequest, request, "push request");
    const response = await this.#call("/sync/push", request);
    if (response.status !== 200) return response;
    expectValid(this.contract.messages.pushResponse, response.body, "push response");
    if (JSON.stringify(this.#scopeOf(response.body)) !== JSON.stringify(this.#scope())) {
      throw new PeerProtocolError("push response belongs to another scope");
    }
    const results = response.body.results as Json[];
    if (results.length !== submissions.length) throw new PeerProtocolError("result count");
    results.forEach((result, index) => {
      const submission = submissions[index] as Json;
      if (result.submissionId !== submission.submissionId) {
        throw new PeerProtocolError("results out of order");
      }
      if (result.status === "accepted") {
        this.#remember({
          kind: String(submission.kind),
          id: String(submission.id),
          revision: Number(result.revision),
          state: submission.op === "put" ? "live" : "deleted",
          ...(submission.op === "put" && { content: submission.content as Json }),
        });
      } else if (result.status === "conflict" && result.current) {
        this.apply(result.current as Json);
      }
    });
    return response;
  }

  #scopeOf(body: Json) {
    return { accountBinding: body.accountBinding, release: body.release, lineage: body.lineage };
  }

  #remember(record: PeerRecord) {
    const key = `${record.kind}/${record.id}`;
    const known = this.records.get(key);
    if (!known || known.revision <= record.revision) this.records.set(key, record);
  }

  /** Stores a received change. Content of a known kind must fit this release's fields. */
  apply(change: Json): void {
    const definition = this.contract.kinds[String(change.kind)];
    if (change.state === "live" && definition) {
      expectValid(definition, change.content, `${change.kind} content`, true);
    }
    this.#remember({
      kind: String(change.kind),
      id: String(change.id),
      revision: Number(change.revision),
      state: change.state as PeerRecord["state"],
      ...(change.state === "live" && { content: change.content as Json }),
    });
  }

  /** Downloads every page after the cursor and checks the page order. */
  async pull(limit = 100): Promise<Json[]> {
    const received: Json[] = [];
    for (;;) {
      const request = { ...this.#scope(), cursor: this.cursor, limit };
      expectValid(this.contract.messages.pullRequest, request, "pull request");
      const response = await this.#call("/sync/pull", request);
      if (response.status !== 200) throw new PeerProtocolError(JSON.stringify(response.body));
      expectValid(this.contract.messages.pullResponse, response.body, "pull response");
      const changes = response.body.changes as Json[];
      const cursor = Number(response.body.cursor);
      if (cursor < this.cursor || (response.body.hasMore && cursor === this.cursor)) {
        throw new PeerProtocolError("pull page does not advance");
      }
      let last = this.cursor;
      const keys = new Set<string>();
      for (const change of changes) {
        const key = JSON.stringify([change.kind, change.id]);
        if (Number(change.revision) <= last || Number(change.revision) > cursor || keys.has(key)) {
          throw new PeerProtocolError("pull changes out of order or repeated");
        }
        keys.add(key);
        last = Number(change.revision);
        this.apply(change);
        received.push(change);
      }
      if (last !== cursor) throw new PeerProtocolError("pull cursor skips listed changes");
      this.cursor = cursor;
      if (!response.body.hasMore) {
        if (cursor < this.revision) {
          throw new PeerProtocolError("final pull page ends before the negotiated revision");
        }
        return received;
      }
    }
  }
}
