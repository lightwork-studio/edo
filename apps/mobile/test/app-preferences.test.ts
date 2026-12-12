import { beforeEach, expect, test, vi } from "vitest";

const store = vi.hoisted(() => ({ values: new Map<string, string>(), failRead: false }));

vi.mock("expo-sqlite/kv-store", () => ({
  SQLiteStorage: class {
    getItemSync(key: string) {
      if (store.failRead) throw new Error("database is locked");
      return store.values.get(key) ?? null;
    }
    setItemSync(key: string, value: string) {
      store.values.set(key, value);
    }
  },
}));

const { saveAppLanguage, storedAppLanguage } = await import("../src/app-preferences");

beforeEach(() => {
  store.values.clear();
  store.failRead = false;
});

test("restores each saved language choice after a restart", () => {
  expect(storedAppLanguage()).toBe("system");
  for (const choice of ["de", "en", "system"] as const) {
    saveAppLanguage(choice);
    expect(storedAppLanguage()).toBe(choice);
  }
});

test("keeps reading choices saved by earlier app versions", () => {
  store.values.set("app-language", "de");
  expect(storedAppLanguage()).toBe("de");
});

test("follows the system language when the stored choice is unreadable", () => {
  saveAppLanguage("de");
  store.failRead = true;
  expect(storedAppLanguage()).toBe("system");
  store.failRead = false;
  store.values.set("app-language", "fr");
  expect(storedAppLanguage()).toBe("system");
});
