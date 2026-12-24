import { createRoot } from "react-dom/client";
import { sessions } from "./client";
import { detectPlatform } from "./commands";
import { Workspace } from "./workspace";

document.documentElement.dataset.platform = detectPlatform(navigator);
createRoot(document.getElementById("root")!).render(
  <Workspace manager={sessions} />,
);
