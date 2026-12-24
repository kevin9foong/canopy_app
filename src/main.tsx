import { createRoot } from "react-dom/client";
import { sessions } from "./client";
import { Workspace } from "./workspace";
import { loadFonts } from "./fonts";

const root = createRoot(document.getElementById("root")!);
void loadFonts().then(() => root.render(<Workspace manager={sessions} />));
