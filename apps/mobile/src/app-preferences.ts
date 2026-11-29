import { SQLiteStorage } from "expo-sqlite/kv-store";
import { type LanguagePreference, readLanguagePreference } from "./strings";

const preferences = new SQLiteStorage("edo-preferences.db");
const languageKey = "app-language";

export function storedAppLanguage(): LanguagePreference {
  try {
    return readLanguagePreference(preferences.getItemSync(languageKey));
  } catch {
    return "system";
  }
}

export function saveAppLanguage(choice: LanguagePreference) {
  preferences.setItemSync(languageKey, choice);
}
