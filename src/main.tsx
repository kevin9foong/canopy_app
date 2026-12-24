import { createRoot } from "react-dom/client";
import { sessions } from "./client";
import { detectPlatform } from "./commands";
import { Workspace } from "./workspace";
import { loadFonts } from "./fonts";
import { startSettings } from "./settings";

const platform = detectPlatform(navigator);
document.documentElement.dataset.platform = platform;
// The macOS window is built with an overlay title bar. See show_window.
if (platform === "mac") document.documentElement.dataset.titlebar = "overlay";
startSettings();
const root = createRoot(document.getElementById("root")!);
void loadFonts().then(() => root.render(<Workspace manager={sessions} />));
