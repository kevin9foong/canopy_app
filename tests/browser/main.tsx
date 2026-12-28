import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { loadFonts } from "../../src/fonts";
import { startSettings } from "../../src/settings";
import { App } from "../../src/view";
import { createFixture } from "./fake";
import { createDesk } from "./desk";
import { overnight } from "./overnight";
import { Workspace } from "../../src/workspace";
import { latePage } from "./late";
import type { SessionManager } from "../../src/client";

if (import.meta.env.MODE !== "canopy-fixture")
  throw Error("Development fixture disabled");
// The scenarios run with Windows keys on every host. Add ?platform=mac to a
// fixture URL to exercise the macOS bindings.
document.documentElement.dataset.platform =
  new URLSearchParams(location.search).get("platform") === "mac"
    ? "mac"
    : "other";
if (new URLSearchParams(location.search).has("titlebar"))
  document.documentElement.dataset.titlebar = "overlay";
startSettings();
// Before the first terminal, which asks at once what is in view.
const late = latePage();
const { client, sleep, controls } = createFixture();
Object.assign(window, { canopyFixture: controls, canopyPage: late });
const container = createRoot(document.getElementById("root")!);
const root = {
  render: (view: ReactNode) =>
    void loadFonts().then(() => container.render(view)),
};
if (location.hash === "#overnight") {
  root.render(<Workspace manager={overnight(client)} />);
} else if (location.hash === "#shared") {
  // Terminals and tasks in one window: the desk, with the simulated agents.
  let first: ReturnType<typeof createFixture> | undefined = {
    client,
    sleep,
    controls,
  };
  const desk = createDesk(() => {
    const next = first ?? createFixture();
    first = undefined;
    return next;
  });
  const { board, control, queue, progress } = overnight(client, desk.controls);
  Object.assign(window, { canopyDesk: desk.controls });
  root.render(
    <Workspace
      manager={{ ...desk.manager, board, control, queue, progress }}
    />,
  );
} else if (location.hash === "#splits") {
  const fixtures = [{ client }];
  let active = 1;
  const manager: SessionManager = {
    async list() {
      return {
        active,
        sessions: fixtures.map((_, i) => ({ id: i + 1, ended: false })),
      };
    },
    async create() {
      active = fixtures.push(createFixture());
      return manager.list();
    },
    async select(id) {
      active = id;
      return manager.list();
    },
    client: (id) => fixtures[id - 1].client,
  };
  root.render(<Workspace manager={manager} />);
} else if (location.hash === "#tabs") {
  let first: ReturnType<typeof createFixture> | undefined = {
    client,
    sleep,
    controls,
  };
  const desk = createDesk(() => {
    const next = first ?? createFixture();
    first = undefined;
    return next;
  });
  Object.assign(window, { canopyDesk: desk.controls });
  // With ?agents, the window with tabs also has the simulated tasks.
  const agents = new URLSearchParams(location.search).has("agents");
  const manager = {
    ...(agents && overnight(client, desk.controls, true)),
    ...desk.manager,
  };
  root.render(<Workspace manager={manager} />);
} else if (location.hash === "#reopen") {
  const second = createFixture();
  second.controls.output("second shell");
  let active = 1;
  let firstList = true;
  const manager: SessionManager = {
    async list() {
      const ids = firstList ? [1] : [1, 2];
      const snapshot = {
        active,
        sessions: ids.map((id) => ({ id, ended: false })),
      };
      // A pending launch commits after the reopened view's first snapshot.
      if (firstList) active = 2;
      firstList = false;
      return snapshot;
    },
    async create() {
      throw Error("capacity");
    },
    async select(id) {
      active = id;
      return manager.list();
    },
    client: (id) => (id === 1 ? client : second.client),
  };
  root.render(<Workspace manager={manager} />);
} else {
  root.render(<App client={client} sleep={sleep} />);
}
