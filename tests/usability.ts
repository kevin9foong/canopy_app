import type { AddressInfo } from "node:net";
import type { Browser, Page } from "playwright-core";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";
import { look } from "./usability/look.ts";
import { lostFocus, person, tabThrough, watch } from "./usability/person.ts";
import { flows } from "./usability/flows.ts";

// Measures the main flows of Canopy against docs/usability.md.
//   node tests/usability.ts                 this checkout
//   node tests/usability.ts --url URL       a page that runs already
//   node tests/usability.ts --flow tasks    one flow
const option = (name: string) => {
  const at = process.argv.indexOf("--" + name);
  return at < 0 ? undefined : process.argv[at + 1];
};
const evidence = process.env.CANOPY_EVIDENCE_DIR || "evidence";
const sizes = [
  { width: 1120, height: 720 },
  { width: 640, height: 480 },
  { width: 1920, height: 1080 },
];
const themes = ["dark", "light"];

async function serve() {
  const { build } = await import("vite");
  const outDir = await mkdtemp(join(tmpdir(), "canopy-usability-"));
  await build({
    root: "tests/browser",
    mode: "canopy-fixture",
    configFile: false,
    publicDir: false,
    logLevel: "error",
    build: { outDir, emptyOutDir: false },
  });
  const files = new Set(await readdir(outDir, { recursive: true }));
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".woff2": "font/woff2",
  };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname.slice(1);
    if (!files.has(path)) return response.writeHead(404).end();
    response.setHeader("Content-Type", types[extname(path)] ?? "");
    response.end(await readFile(join(outDir, path)));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    async close() {
      server.close();
      await rm(outDir, { recursive: true });
    },
  };
}

async function open(
  browser: Browser,
  origin: string,
  { size = sizes[0], theme = "dark" } = {},
) {
  const context = await browser.newContext({
    viewport: size,
    // A focus mark that fades in would look as if it were missing.
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push("Page error: " + error.message));
  await page.addInitScript(watch);
  await page.addInitScript(
    (theme) =>
      localStorage.getItem("canopy.settings.v1") ??
      localStorage.setItem("canopy.settings.v1", JSON.stringify({ theme })),
    theme,
  );
  return { page, origin, errors, close: () => context.close() };
}

const given = option("url");
const site = given ? { origin: given, close() {} } : await serve();
const browser = await chromium.launch({ channel: "chrome" });
const results: { flow: string; metric: string; where: string; miss: string }[] =
  [];
const note = (flow: string, metric: string, where: string, misses: string[]) =>
  results.push(...misses.map((miss) => ({ flow, metric, where, miss })));
const measured: Record<
  string,
  { states: number; stops: number; slowest: number }
> = {};
const tasks = [];

async function inspect(
  flow: string,
  {
    name,
    show,
    size,
    theme,
  }: {
    name: string;
    show: (page: Page, origin: string) => Promise<unknown>;
    size: { width: number; height: number };
    theme: string;
  },
) {
  const at = `${name} ${size.width}x${size.height} ${theme}`;
  const view = await open(browser, site.origin, { size, theme });
  const { page } = view;
  try {
    await show(page, site.origin);
    await page.waitForTimeout(250);
    for (const [kind, misses] of Object.entries(await page.evaluate(look)))
      note(flow, kind, at, misses);
    measured[flow].states++;
    if (theme === "dark" && size !== sizes[2]) {
      const picture = `usability-${flow}-${name}-${size.width}.png`;
      await page.screenshot({
        path: join(evidence, picture.replaceAll(" ", "-")),
      });
      const { visited, unmarked, hidden } = await tabThrough(page);
      measured[flow].stops += visited.length;
      note(flow, "focus mark", at, unmarked);
      note(flow, "focus hidden", at, hidden);
    }
  } catch (error) {
    note(flow, "broken", at, [(error as Error).message.split("\n")[0]]);
  }
  note(flow, "broken", at, view.errors);
  await view.close();
}

try {
  await mkdir(evidence, { recursive: true });
  for (const [flow, { states, keyTasks }] of Object.entries(flows)) {
    if (option("flow") && option("flow") !== flow) continue;
    measured[flow] = { states: 0, stops: 0, slowest: 0 };
    const views = Object.entries(states).flatMap(([name, show]) =>
      sizes.flatMap((size) =>
        themes.map((theme) => ({ name, show, size, theme })),
      ),
    );
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let next = views.shift(); next; next = views.shift())
          await inspect(flow, next);
      }),
    );
    for (const { name, budget, start, run } of keyTasks) {
      const view = await open(browser, site.origin);
      const user = person(view.page);
      try {
        await start(view.page, site.origin);
        await view.page.evaluate(() => (window.usability.slowest = 0));
        await run(user, view.page);
        const { slowest, slowestAt } = await view.page.evaluate(
          () => window.usability,
        );
        tasks.push({ flow, task: name, actions: user.actions, budget });
        if (user.actions > budget)
          note(flow, "actions", name, [`${user.actions}, budget ${budget}`]);
        if (slowest > 100)
          note(flow, "response", name, [
            `${slowest.toFixed()} ms ${slowestAt}`,
          ]);
        measured[flow].slowest = Math.max(measured[flow].slowest, slowest);
        if (await lostFocus(view.page))
          note(flow, "focus lost", name, ["the keyboard goes nowhere"]);
      } catch (error) {
        tasks.push({ flow, task: name, actions: null, budget });
        note(flow, "broken", name, [(error as Error).message.split("\n")[0]]);
      }
      note(flow, "broken", name, view.errors);
      await view.close();
    }
  }
} finally {
  await browser.close();
  await site.close();
}

console.table(tasks);
console.table(measured);
// One control can miss in many states. It counts once, and each task counts.
const each = ["actions", "response", "focus lost", "broken"];
const kinds = new Map();
for (const { flow, metric, miss, where } of results) {
  const kind = `${flow}: ${metric}`;
  if (!kinds.has(kind)) kinds.set(kind, new Map());
  const key = each.includes(metric) ? miss + where : miss;
  if (!kinds.get(kind).has(key))
    kinds.get(kind).set(key, `  ${miss}  [${where}]`);
}
for (const [kind, misses] of kinds)
  console.log([`\n${kind} (${misses.size})`, ...misses.values()].join("\n"));
await writeFile(
  join(evidence, "usability.json"),
  JSON.stringify({ tasks, measured, results }, null, 2) + "\n",
);
console.log(
  `\n${results.length ? "Below" : "At"} the bar of docs/usability.md`,
);
process.exitCode = results.length ? 1 : 0;
