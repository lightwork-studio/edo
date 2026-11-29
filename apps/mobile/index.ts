import { registerRootComponent } from "expo";
import { File, Paths } from "expo-file-system";
import { AccessibilityInfo } from "react-native";
import App from "./App";
import "./src/catalog-seed";

const announce = AccessibilityInfo.announceForAccessibilityWithOptions;
const announcements: string[] = [];
AccessibilityInfo.announceForAccessibilityWithOptions = (message, options) => {
  announcements.push(`${String(options.queue)} ${message}`);
  const evidence = new File(Paths.document, "edo-undo-announcements");
  evidence.create({ overwrite: true });
  evidence.writeSync(announcements.join("\n"));
  announce(message, options);
};

registerRootComponent(App);
