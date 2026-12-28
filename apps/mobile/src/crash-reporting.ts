import { startCrashReporting } from "./sentry";

// Imported first by index.ts: modules run in import order, so this starts before the app's own.
startCrashReporting();
