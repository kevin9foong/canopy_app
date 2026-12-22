import { createRoot } from "react-dom/client";
import { sessions } from "./client";
import { Workspace } from "./workspace";

createRoot(document.getElementById("root")!).render(
  <Workspace manager={sessions} />,
);
