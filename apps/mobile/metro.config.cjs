const { getSentryExpoConfig } = require("@sentry/react-native/metro");

// Sentry's config adds a debug ID to each bundle and its source map, which ties a crash report to the
// map uploaded for it.
const config = getSentryExpoConfig(__dirname);
config.resolver.assetExts.push("sqlite");

module.exports = config;
