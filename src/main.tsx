import { createRoot } from "react-dom/client";
import { sessions } from "./client";
import { detectPlatform } from "./commands";
import { Workspace } from "./workspace";
import { loadFonts } from "./fonts";

document.documentElement.dataset.platform = detectPlatform(navigator);
const root = createRoot(document.getElementById("root")!);
void loadFonts().then(() => root.render(<Workspace manager={sessions} />));
