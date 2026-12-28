// First, so a crash while the app's own modules load is reported too.
import "./src/crash-reporting";
import { registerRootComponent } from "expo";
import App from "./App";
import "./src/catalog-seed";

registerRootComponent(App);
