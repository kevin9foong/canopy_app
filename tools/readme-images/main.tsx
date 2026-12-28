import { createRoot } from "react-dom/client";
import { loadFonts } from "../../src/fonts";
import { startSettings } from "../../src/settings";
import { Workspace } from "../../src/workspace";
import type { BellV1 } from "../../src/catalog";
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
    `  One middleware checks every request,`,
    `  so no route changes. Redis keeps the`,
    `  counts.`,
    "",
    `  ${B}Route${R}      ${B}Limit${R}            ${B}Burst${R}`,
    `  ${D}${"─".repeat(33)}${R}`,
    `  ${c(36, "/login")}     5 per minute     5`,
    `  ${c(36, "/search")}    60 per minute    20`,
    `  ${c(36, "/export")}    2 per minute     1`,
    "",
    `${D}${"─".repeat(42)}${R}`,
    `> `,
  ].join(NL),
  2: [
    `${prompt("web", "rate-limit")}npm run dev`,
    "",
    `  ${c(32, B + "VITE")} ${D}ready in${R} ${B}238 ms${R}`,
    "",
    `  ${c(32, "➜")}  ${c(36, "http://localhost:5173/")}`,
    "",
    `${c(36, "[vite]")} ${c(32, "hmr update")} ${D}/src/app.tsx${R}`,
    `${c(36, "[vite]")} ${c(32, "hmr update")} ${D}/src/api.ts${R}`,
    "",
  ].join(NL),
  3: [
    `${prompt("web", "rate-limit")}npm test`,
    "",
    ` ${c(32, "✓")} limiter.test.ts ${D}(12 tests)${R}`,
    ` ${c(32, "✓")} routes.test.ts ${D}(8 tests)${R}`,
    ` ${c(32, "✓")} session.test.ts ${D}(6 tests)${R}`,
    "",
    `  ${D}Tests${R}  ${c(32, B + "26 passed")} ${D}(26)${R}`,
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

// Four agents, each with its role, for the picture at the top of the README.
// Each one waits, then works, then is done. The last rows stay empty: the
// picture puts the name of the role there.
const agent = (command: string, name: string, sign: string) => {
  const head = `${prompt("web", "rate-limit")}${command}${NL}${NL}`;
  return (ask: string, work: string[], result: string) => [
    `${head}${name}${NL}${NL}${sign} `,
    `${head}${D}${sign}${R} ${ask}${NL}${NL}${work.join(NL)}${NL}`,
    `${head}${D}${sign}${R} ${ask}${NL}${NL}${work.join(NL)}${NL}${result}${NL}`,
  ];
};
const crew: Record<number, string[]> = {
  11: agent("claude", `${c(33, "✻")} ${B}Claude Code${R}`, ">")(
    "Plan first. Write no code.",
    [
      `${c(32, "⏺")} ${B}Read${R}(src/server/routes.ts)`,
      `${c(32, "⏺")} ${B}Read${R}(src/server/auth.ts)`,
    ],
    `${c(37, "⏺")} Three routes need a limit.`,
  ),
  12: agent("codex", `${B}>_ OpenAI Codex${R}`, "›")(
    "Build it in small changes.",
    [
      `${c(32, "•")} ${B}Added${R} limiter.ts ${c(32, "+48")}`,
      `${c(32, "•")} ${B}Edited${R} routes.ts ${c(32, "+6")} ${c(31, "-2")}`,
    ],
    `${c(32, "•")} The limiter is in place.`,
  ),
  13: agent("gemini", `${c(34, "✦")} ${B}Gemini CLI${R}`, ">")(
    "Test the edge cases.",
    [
      `${c(32, "✓")} ${B}WriteFile${R} limiter.test.ts`,
      `${c(32, "✓")} ${B}Shell${R} npm test`,
    ],
    `${c(34, "✦")} All 26 tests pass.`,
  ),
  14: agent("opencode", `${c(35, "▣")} ${B}OpenCode${R}`, ">")(
    "Look for mistakes.",
    [
      `${c(35, "→")} ${B}Read${R} limiter.ts`,
      `${c(35, "→")} ${B}Read${R} limiter.test.ts`,
    ],
    `${c(35, "▣")} No problems found.`,
  ),
};
for (const [id, [waits]] of Object.entries(crew)) screens[Number(id)] = waits;

const shells = new Map(
  Object.entries(screens).map(([id, screen]) => {
    const fixture = createFixture();
    fixture.controls.reset(screen);
    return [
      Number(id),
      { ...fixture, done: false, bell: false as BellV1 | false },
    ];
  }),
);
const shell = (id: number) => shells.get(id)!;

const withCrew = location.hash === "#crew";
const groups: Tree[] = withCrew
  ? [
      6,
      {
        axis: "x",
        ratio: 0.5,
        first: { axis: "y", ratio: 0.5, first: 11, second: 12 },
        second: { axis: "y", ratio: 0.5, first: 13, second: 14 },
      },
      2,
      5,
    ]
  : [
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
const shown = withCrew ? [6, 11, 12, 13, 14, 2, 5] : [6, 1, 2, 3, 4, 5];
let active = withCrew ? 11 : 1;
const state = (): WindowStateV1 => ({
  window: 1,
  active,
  windows: [1],
  groups,
  sessions: shown.map((id) => {
    const { done, bell } = shell(id);
    return { id, ended: false, ...(done && { done }), ...(bell && { bell }) };
  }),
});
const select = (id: number) => {
  active = id;
  Object.assign(shell(id), { done: false, bell: false });
  return state();
};

const code = "/Users/you/code/";
const card = (
  id: number,
  title: string,
  provider: string,
  instruction: string,
  dependencies: number[] = [],
): CardV1 => ({
  id,
  revision: 1,
  draft: {
    title,
    instruction,
    project: "Atlas",
    cwd: code + "atlas/web",
    provider,
    mode: "new",
    session: "",
    dependencies,
    inputs: [],
    workspace: null,
    checks: [],
    retries: 0,
    timeoutSeconds: 14400,
  },
});
const cards = [
  card(1, "Plan the limiter", "claude", "Plan a rate limiter for the API."),
  card(2, "Build it", "claude", "Build the limiter from the plan.", [1]),
  card(3, "Write the tests", "codex", "Test each limit in the plan.", [1]),
  card(4, "Review both", "codex", "Review the code and the tests.", [2, 3]),
];
let activity: ActivityV1[] = [];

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
    ...[1, 3, 11].map((id) => ({ id, title: "Claude Code" })),
    { id: 2, title: withCrew ? "npm run dev" : "Claude Code" },
    { id: 12, title: "Codex" },
    { id: 13, title: "Gemini CLI" },
    { id: 14, title: "OpenCode" },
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
      ...[1, 2, 3, 11, 12, 13, 14].map((id) => ({
        id,
        project: 1,
        folder: 0,
      })),
      { id: 4, project: 1, folder: 1 },
      { id: 5, project: 2, folder: 0 },
    ].filter(({ id }) => shown.includes(id)),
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
  queue: async () => {},
  progress: async () => ({ activity, history: [] }),
};

const demo = {
  bell: (id: number) => void (shell(id).bell = "asks"),
  done: (id: number) => void (shell(id).done = true),
  print: (id: number, text: string) => shell(id).controls.output(text),
  /** Moves the four agents on: 0 waits, 1 works, 2 is done. */
  crew: (step: number) => {
    for (const [id, steps] of Object.entries(crew))
      shell(Number(id)).controls.output(`\x1b[2J\x1b[H${steps[step]}`);
  },
  /** Where each task is: its status and its line, in the order of the tasks. */
  tasks: (states: [status: string, summary: string][]) => {
    activity = states.flatMap(([status, summary], i) =>
      status
        ? {
            id: i + 1,
            status,
            summary,
            attempt: status === "queued" ? null : i + 1,
            started: status === "queued" ? "" : String(Date.now()),
            finished: status === "running" ? "" : String(Date.now()),
          }
        : [],
    );
  },
};
Object.assign(window, { demo });
void loadFonts().then(() =>
  createRoot(document.getElementById("root")!).render(
    <Workspace manager={manager} />,
  ),
);
