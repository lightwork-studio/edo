// Explains photo library access for the problem report's screenshot, in place of expo-image-picker's
// own plugin. The picker's iOS code asks the photo library for authorization, so App Store uploads
// need the string; app.json's German locale has the translation.
//
// The package's plugin would also touch the microphone: it adds RECORD_AUDIO unless
// microphonePermission is false, and false blocks RECORD_AUDIO for every package, speech logging
// included. Running under the package's name tells Expo the package is configured, so it doesn't
// apply the package's plugin by itself either.
const { createRunOncePlugin, withInfoPlist } = require("expo/config-plugins");

const withPhotoLibraryUsage = (config, { photosPermission }) =>
  withInfoPlist(config, (plist) => {
    plist.modResults.NSPhotoLibraryUsageDescription = photosPermission;
    return plist;
  });

module.exports = createRunOncePlugin(withPhotoLibraryUsage, "expo-image-picker");
