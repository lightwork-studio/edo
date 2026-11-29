import { beforeEach, expect, test, vi } from "vitest";
import { loadFiberGoal, saveFiberGoal } from "../src/fiber-preference.ts";

const mock = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failWrite: false,
  failMove: false,
}));
const saved = "file:///documents/edo-fiber-goal.json";
const staged = `${saved}.partial`;

vi.mock("expo-file-system", () => {
  class File {
    uri: string;
    constructor(directory: { uri: string }, name: string) {
      this.uri = `${directory.uri}/${name}`;
    }
    get exists() {
      return mock.files.has(this.uri);
    }
    create() {
      if (mock.files.has(this.uri)) throw new Error("File exists");
      mock.files.set(this.uri, "");
    }
    delete() {
      if (!mock.files.delete(this.uri)) throw new Error("Missing file");
    }
    textSync() {
      const text = mock.files.get(this.uri);
      if (text === undefined) throw new Error("Missing file");
      return text;
    }
    async write(text: string) {
      if (!mock.files.has(this.uri)) throw new Error("Missing file");
      // A failed write can leave a truncated file behind.
      mock.files.set(this.uri, mock.failWrite ? text.slice(0, 5) : text);
      if (mock.failWrite) throw new Error("Disk full");
    }
    async move(destination: File, options: { overwrite: boolean }) {
      const text = mock.files.get(this.uri);
      if (text === undefined) throw new Error("Missing file");
      if (mock.files.has(destination.uri)) {
        if (!options.overwrite) throw new Error("Destination exists");
        mock.files.delete(destination.uri);
      }
      // The app can stop between removing the old file and the rename.
      if (mock.failMove) throw new Error("Interrupted");
      mock.files.delete(this.uri);
      mock.files.set(destination.uri, text);
      this.uri = destination.uri;
    }
  }
  return { File, Paths: { document: { uri: "file:///documents" } } };
});

beforeEach(() => {
  mock.files.clear();
  mock.failWrite = false;
  mock.failMove = false;
});

test("starts with fiber tracking off and keeps a saved goal across launches", async () => {
  expect(loadFiberGoal()).toBeNull();
  await saveFiberGoal(32.5);
  expect(loadFiberGoal()).toBe(32.5);
  await saveFiberGoal(null);
  expect(loadFiberGoal()).toBeNull();
  expect([...mock.files.keys()]).toEqual([saved]);
});

test("keeps the previous goal when writing a new one fails", async () => {
  await saveFiberGoal(30);
  mock.failWrite = true;
  await expect(saveFiberGoal(40)).rejects.toThrow("Disk full");
  expect(mock.files.has(staged)).toBe(true);
  expect(loadFiberGoal()).toBe(30);
  mock.failWrite = false;
  await saveFiberGoal(40);
  expect(loadFiberGoal()).toBe(40);
  expect([...mock.files.keys()]).toEqual([saved]);
});

test("recovers a complete staged goal after the saved file was removed midway", async () => {
  await saveFiberGoal(30);
  mock.failMove = true;
  await expect(saveFiberGoal(45)).rejects.toThrow("Interrupted");
  expect(mock.files.has(saved)).toBe(false);
  expect(loadFiberGoal()).toBe(45);
});

test("finishes an interrupted replacement before a later save can fail", async () => {
  await saveFiberGoal(30);
  mock.failMove = true;
  await expect(saveFiberGoal(45)).rejects.toThrow("Interrupted");
  mock.failMove = false;
  mock.failWrite = true;
  await expect(saveFiberGoal(50)).rejects.toThrow("Disk full");
  expect(loadFiberGoal()).toBe(45);
});

test("treats a damaged preference as off and refuses to store an invalid goal", async () => {
  mock.files.set(saved, '{"fiberGoalG":');
  expect(loadFiberGoal()).toBeNull();
  await expect(saveFiberGoal(-1)).rejects.toThrow(RangeError);
  expect(mock.files.get(saved)).toBe('{"fiberGoalG":');
  expect(mock.files.has(staged)).toBe(false);
});
