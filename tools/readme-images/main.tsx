import { createRoot } from "react-dom/client";
import { loadFonts } from "../../src/fonts";
import { startSettings } from "../../src/settings";
import { Workspace } from "../../src/workspace";
import type { CardV1 } from "../../src/board-api";
import type { SessionManager } from "../../src/client";
import type { WindowStateV1 } from "../../src/layout";
import type { ActivityV1 } from "../../src/progress-api";
import type { Tree } from "../../src/splits";
import { createFixture } from "../../tests/browser/fake";

// The real interface with made-up projects, terminals and tasks. shoot.mjs
// opens this page and takes the pictures of the README. No shell runs.
document.documentElement.dataset.platform = "mac";
document.documentElement.dataset.titlebar = "overlay";
startSettings();

const D = "\x1b[2m",
  B = "\x1b[1m",
  R = "\x1b[0m";
const c = (n: number, s: string) => `\x1b[${n}m${s}${R}`;
const NL = "\r\n";
const prompt = (dir: string, branch: string) =>
  `${c(36, dir)} ${c(35, branch)} ${c(32, "❯")} `;

// Preview shows this for the Claude Code pane. The text after the diagram has
// to be on that screen too, or Preview does not take it for the last reply.
const reply = `## Rate limiter plan

\`\`\`mermaid
flowchart LR
  A[Request] --> B{Token left?}
  B -->|yes| C[Handler]
  B -->|no| D[429 Retry-After]
\`\`\`

One middleware checks every request, so no route changes. Redis keeps the counts.

| Route | Limit | Burst |
| --- | --- | --- |
| \`/login\` | 5 per minute | 5 |
| \`/search\` | 60 per minute | 20 |
| \`/export\` | 2 per minute | 1 |
`;

// What each pane shows, by its number.
const screens: Record<number, string> = {
  1: [
    `${prompt("web", "rate-limit")}claude`,
    "",
    `${c(33, "✻")} ${B}Claude Code${R}`,
    "",
    `${D}>${R} plan a rate limiter for the public API`,
    "",
    `${c(32, "⏺")} ${B}Read${R}(src/server/routes.ts)`,
    `  ${D}⎿  Read 142 lines${R}`,
    "",
    `${c(37, "⏺")} ${B}Rate limiter plan${R}`,
    "",
    `  One middleware checks every request, so no route`,
    `  changes. Redis keeps the counts.`,
    "",
    `  ${B}Route${R}      ${B}Limit${R}            ${B}Burst${R}`,
    `  ${D}${"─".repeat(33)}${R}`,
    `  ${c(36, "/login")}     5 per minute     5`,
    `  ${c(36, "/search")}    60 per minute    20`,
    `  ${c(36, "/export")}    2 per minute     1`,
    "",
    `${D}${"─".repeat(50)}${R}`,
    `> `,
  ].join(NL),
  2: [
    `${prompt("web", "rate-limit")}npm run dev`,
    "",
    `  ${c(32, B + "VITE")} ${D}ready in${R} ${B}238 ms${R}`,
    "",
    `  ${c(32, "➜")}  Local:   ${c(36, "http://localhost:5173/")}`,
    `  ${c(32, "➜")}  ${D}press h + enter to show help${R}`,
    "",
    `${D}10:42:07${R} ${c(36, "[vite]")} ${c(32, "hmr update")} ${D}/src/app.tsx${R}`,
    `${D}10:42:31${R} ${c(36, "[vite]")} ${c(32, "hmr update")} ${D}/src/api.ts${R}`,
    "",
  ].join(NL),
  3: [
    `${prompt("web", "rate-limit")}npm test`,
    "",
    ` ${c(32, "✓")} tests/limiter.test.ts ${D}(12 tests)${R} ${c(33, "38ms")}`,
    ` ${c(32, "✓")} tests/routes.test.ts ${D}(8 tests)${R} ${c(33, "21ms")}`,
    ` ${c(32, "✓")} tests/session.test.ts ${D}(6 tests)${R} ${c(33, "17ms")}`,
    "",
    ` ${D}Test Files${R}  ${c(32, B + "3 passed")} ${D}(3)${R}`,
    `      ${D}Tests${R}  ${c(32, B + "26 passed")} ${D}(26)${R}`,
    "",
    prompt("web", "rate-limit"),
  ].join(NL),
  4: [
    `${prompt("api", "main")}codex`,
    "",
    `${D}╭──────────────────────────────────────────╮${R}`,
    `${D}│${R} ${B}>_ OpenAI Codex${R}                          ${D}│${R}`,
    `${D}│ directory:${R} ~/code/atlas/api              ${D}│${R}`,
    `${D}╰──────────────────────────────────────────╯${R}`,
    "",
    `${D}›${R} add an index for the slow orders query`,
    "",
    `${c(32, "•")} ${B}Explored${R}`,
    `  ${D}└ Read orders.sql, schema.prisma${R}`,
    "",
    `${c(32, "•")} ${B}Edited${R} schema.prisma ${c(32, "+3")} ${c(31, "-0")}`,
    `    ${D}41${R}  ${c(32, "+  @@index([customerId, createdAt])")}`,
    "",
    `  ${B}Would you like to run the following command?${R}`,
    "",
    `  ${c(36, "$")} npx prisma migrate dev --name orders-index`,
    "",
    `${c(36, "› 1. Yes, proceed")} ${D}(y)${R}`,
    `  2. Yes, and don't ask again for this command ${D}(p)${R}`,
    `  3. No, and tell Codex what to do differently ${D}(esc)${R}`,
  ].join(NL),
  5: [
    `${prompt("docs", "main")}npm run build`,
    "",
    `${c(32, "✓")} 48 pages built in ${B}3.1s${R}`,
    "",
    prompt("docs", "main"),
  ].join(NL),
  6: `${c(36, "~")} ${c(32, "❯")} `,
};

const shells = new Map(
  Object.entries(screens).map(([id, screen]) => {
    const fixture = createFixture();
    fixture.controls.reset(screen);
    return [Number(id), { ...fixture, unread: false, bell: false }];
  }),
);
const shell = (id: number) => shells.get(id)!;

const groups: Tree[] = [
  6,
  {
    axis: "x",
    ratio: 0.56,
    first: 1,
    second: { axis: "y", ratio: 0.48, first: 2, second: 3 },
  },
  4,
  5,
];
let active = 1;
const state = (): WindowStateV1 => ({
  window: 1,
  active,
  windows: [1],
  groups,
  sessions: [...shells].map(([id, { unread, bell }]) => ({
    id,
    ended: false,
    ...(unread && { unread }),
    ...(bell && { bell }),
  })),
});
const select = (id: number) => {
  active = id;
  Object.assign(shell(id), { unread: false, bell: false });
  return state();
};

const code = "/Users/you/code/";
const card = (
  id: number,
  title: string,
  folder: string,
  dependencies: number[] = [],
  provider = "shell",
): CardV1 => ({
  id,
  revision: 1,
  state: "draft",
  reason: "",
  draft: {
    title,
    instruction: title,
    project: folder.startsWith("atlas") ? "Atlas" : "Beacon",
    cwd: code + folder,
    provider,
    mode: "new",
    session: "",
    dependencies,
    inputs: [],
    workspace: null,
    checks: [],
    retries: 0,
    timeoutSeconds: 120,
  },
});
const cards = [
  card(1, "Run lint", "atlas/web"),
  card(2, "Validate schema", "atlas/api"),
  card(3, "Generate client", "atlas/web", [2]),
  card(4, "Build release", "atlas/web", [3]),
  card(5, "Publish package", "atlas/web", [4]),
  card(6, "Check links", "beacon/docs"),
  card(7, "Draft release notes", "beacon/docs", [], "claude"),
];
const task = (id: number, status: string, reason = ""): ActivityV1 => ({
  id,
  revision: 1,
  runs: [1],
  status,
  reason,
  attempt: status === "blocked" ? null : id,
});
const activity = [
  task(1, "done"),
  task(6, "done"),
  task(2, "running"),
  task(3, "blocked", "Blocked by #2 Validate schema"),
  task(4, "blocked", "Blocked by #3 Generate client"),
];

const now = Math.floor(Date.now() / 1000);
const limits = (short: number, week: number) => [
  { minutes: 300, used: short, resetsAt: now + 3 * 3600 },
  { minutes: 10080, used: week, resetsAt: now + 6 * 86400 },
];

const manager: SessionManager = {
  list: async () => state(),
  create: async () => state(),
  select: async (id) => select(id),
  apply: async (action) =>
    action.kind === "select" ? select(action.id) : state(),
  client: (id) => shell(id).client,
  titles: async () => [
    ...[1, 2, 3].map((id) => ({ id, title: "Claude Code" })),
    { id: 4, title: "Codex" },
    { id: 5, title: "npm run build" },
    { id: 6, title: "~" },
  ],
  projects: async () => ({
    projects: [
      {
        id: 1,
        name: "Atlas",
        folders: [code + "atlas/web", code + "atlas/api"],
      },
      { id: 2, name: "Beacon", folders: [code + "beacon/docs"] },
    ],
    bindings: [
      ...[1, 2, 3].map((id) => ({ id, project: 1, folder: 0 })),
      { id: 4, project: 1, folder: 1 },
      { id: 5, project: 2, folder: 0 },
    ],
  }),
  project: async () => state(),
  usage: async () => ({
    claude: "connected",
    agents: [
      { agent: "codex", updated: now, limits: limits(22, 9) },
      { agent: "claude", updated: now, limits: limits(38, 41) },
    ],
  }),
  agentReplies: async () => [{ agent: "claude", text: reply }],
  board: async () => cards,
  queue: async () => ({ version: 1, ordered: [], run: 1, notice: "" }),
  progress: async () => ({ fixture: false, activity, history: [], notice: "" }),
  control: async () => ({ run: 1, state: "active", backups: [] }),
};

const demo = {
  bell: (id: number) => void (shell(id).bell = true),
  unread: (id: number) => void (shell(id).unread = true),
  print: (id: number, text: string) => shell(id).controls.output(text),
};
Object.assign(window, { demo });
void loadFonts().then(() =>
  createRoot(document.getElementById("root")!).render(
    <Workspace manager={manager} />,
  ),
);
