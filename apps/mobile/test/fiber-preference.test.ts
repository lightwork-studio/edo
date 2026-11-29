import { beforeEach, expect, test, vi } from "vitest";
import { loadFiberGoal, saveFiberGoal } from "../src/fiber-preference.ts";

const files = vi.hoisted(() => new Map<string, string>());

vi.mock("expo-file-system", () => {
  class File {
    readonly uri: string;
    constructor(directory: { uri: string }, name: string) {
      this.uri = `${directory.uri}/${name}`;
    }
    get exists() {
      return files.has(this.uri);
    }
    create() {
      if (files.has(this.uri)) throw new Error("File exists");
      files.set(this.uri, "");
    }
    textSync() {
      const text = files.get(this.uri);
      if (text === undefined) throw new Error("Missing file");
      return text;
    }
    async write(text: string) {
      if (!files.has(this.uri)) throw new Error("Missing file");
      files.set(this.uri, text);
    }
  }
  return { File, Paths: { document: { uri: "file:///documents" } } };
});

beforeEach(() => files.clear());

test("starts with fiber tracking off and keeps a saved goal across launches", async () => {
  expect(loadFiberGoal()).toBeNull();
  await saveFiberGoal(32.5);
  expect(loadFiberGoal()).toBe(32.5);
  await saveFiberGoal(null);
  expect(loadFiberGoal()).toBeNull();
  expect([...files.keys()]).toEqual(["file:///documents/edo-fiber-goal.json"]);
});

test("treats a damaged preference as off and refuses to store an invalid goal", async () => {
  files.set("file:///documents/edo-fiber-goal.json", '{"fiberGoalG":');
  expect(loadFiberGoal()).toBeNull();
  await expect(saveFiberGoal(-1)).rejects.toThrow(RangeError);
  expect(files.get("file:///documents/edo-fiber-goal.json")).toBe('{"fiberGoalG":');
});
