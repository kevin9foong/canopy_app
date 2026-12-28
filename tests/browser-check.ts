import type { Browser } from "playwright-core";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { chromium } from "playwright-core";
import { build } from "vite";

const evidence = process.env.CANOPY_EVIDENCE_DIR || "evidence";
const origin = "http://127.0.0.1";

async function launch() {
  const failures = [];
  for (const channel of ["chrome", "msedge"]) {
    try {
      const browser = await chromium.launch({ channel });
      console.log(channel, browser.version());
      return browser;
    } catch (error) {
      failures.push(error);
    }
  }
  throw new AggregateError(failures, "Cannot launch local Chrome or Edge");
}

async function scenario(browser: Browser, files: Map<string, string>) {
  // A context of its own, so a scenario can open a second page in it.
  const context = await browser.newContext({
    viewport: { width: 1120, height: 720 },
    serviceWorkers: "block",
  });
  // Chrome on macOS takes a click with Control as a right-click. Windows does
  // not, so the page of Windows opens no menu for it.
  await context.addInitScript(() => {
    if (location.search.includes("platform=mac")) return;
    const drop = (event: Event) =>
      (event as KeyboardEvent).ctrlKey && event.stopImmediatePropagation();
    window.addEventListener("contextmenu", drop, true);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The page gets the content security policy of the app, so that a thing
  // the app would refuse fails here too.
  const { app } = JSON.parse(await readFile("tauri.conf.json", "utf8"));
  await page.exposeBinding("refusedByPolicy", (_, refused) =>
    errors.push("Content security policy refused " + refused),
  );
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (event) =>
      window.refusedByPolicy(
        event.effectiveDirective + " " + event.blockedURI.slice(0, 80),
      ),
    ),
  );
  // Only serve exact build outputs. No listener, dev server or network fallback.
  await page.context().route("**/*", (route) => {
    const url = route.request().url();
    const path = files.get(url.split("?")[0]);
    if (path?.endsWith(".html"))
      return route.fulfill({
        path,
        contentType: "text/html",
        headers: { "Content-Security-Policy": app.security.csp },
      });
    if (path) return route.fulfill({ path });
    errors.push("Unexpected request " + url);
    return route.abort();
  });

  const quit = page.getByRole("button", { name: "Quit" });
  const rows = page.locator(".xterm-rows");
  const status = (text: string) =>
    page.getByRole("status").filter({ hasText: text }).waitFor();
  const inspect = () => page.evaluate(() => window.canopyFixture.inspect());
  const advance = (ms: number) =>
    page.evaluate((ms: number) => window.canopyFixture.advance(ms), ms);
  const acknowledged = (text: string) =>
    page.waitForFunction(
      (after) =>
        window.canopyFixture
          .inspect()
          .requests.findLast((r) => r.kind === "read")?.after === after,
      Buffer.byteLength(text),
    );
  const capture = (state: string) =>
    page.screenshot({ path: join(evidence, `browser-${state}.png`) });
  const live = async () => {
    await page.goto(origin + "/index.html");
    await status("Live");
    await rows.filter({ hasText: "CANOPY>" }).waitFor();
    await page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
    const { now, requests } = await inspect();
    assert.equal(now, 0);
    assert.deepEqual(requests[0], { kind: "read", after: null });
  };
  const stopped = async (label: string) => {
    await advance(25);
    await status(label);
    await page.locator(".xterm-cursor").waitFor({ state: "hidden" });
    const before = await inspect();
    await page.keyboard.type("ignored");
    await advance(100);
    assert.deepEqual((await inspect()).requests, before.requests);
  };

  await live();
  await page.keyboard.press("Control+Shift+q");
  assert(await quit.evaluate((button) => button.matches(":focus")));
  await page.locator(".xterm-screen").click();
  await page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
  await page.keyboard.type("echo canopy");
  await advance(25);
  await rows.filter({ hasText: "CANOPY> echo canopy" }).waitFor();
  await acknowledged("CANOPY> echo canopy");
  const { requests } = await inspect();
  assert.equal(
    requests
      .filter((r) => r.kind === "input")
      .map((r) => r.data)
      .join(""),
    "echo canopy",
  );

  await page.evaluate(() =>
    window.canopyFixture.output("\r\ncanopy\r\nCANOPY> ", 100),
  );
  const second = rows.locator(":scope > div").nth(1);
  await advance(75);
  assert.equal((await inspect()).now, 100);
  assert.equal(
    (await inspect()).sequence,
    Buffer.byteLength("CANOPY> echo canopy"),
  );
  await acknowledged("CANOPY> echo canopy");
  assert.equal((await second.textContent())!.trim(), "");
  await advance(25);
  await second.filter({ hasText: "canopy" }).waitFor();
  await acknowledged("CANOPY> echo canopy\r\ncanopy\r\nCANOPY> ");

  const initial = requests.findLast((r) => r.kind === "resize");
  assert(initial);
  await page.setViewportSize({ width: 740, height: 440 });
  await page.waitForFunction(({ cols, rows }) => {
    const size = window.canopyFixture
      .inspect()
      .requests.findLast((r) => r.kind === "resize");
    return (
      size!.cols < cols &&
      size!.rows < rows &&
      document.querySelector(".xterm-rows")!.childElementCount === size!.rows
    );
  }, initial);
  await capture("live");
  await page.evaluate(() => window.canopyFixture.end());
  await stopped("Session ended");
  // What the session printed stays.
  assert.match(await rows.innerText(), /CANOPY>/);
  await capture("ended");
  await quit.click();
  assert.deepEqual(
    (await inspect()).requests.filter((r) => r.kind === "quit"),
    [{ kind: "quit" }],
  );

  await live();
  const lines = rows.locator(":scope > div");
  const noise = Array.from({ length: (await lines.count()) + 5 }, (_, i) =>
    i % 5 === 4 ? "CANOPY> fake prompt" : "build step " + (i + 1),
  ).join("\r\n");
  const replay = [
    "",
    "\x1b]133;A\x07CANOPY> first build",
    noise,
    "\x1b]133;A\x1b\\CANOPY> second build",
    noise,
    "End of output",
  ].join("\r\n");
  await page.evaluate((data) => window.canopyFixture.output(data), replay);
  await advance(25);
  const bottom = lines.last().filter({ hasText: "End of output" });
  await bottom.waitFor();
  const jump = async (direction: string, build: string) => {
    await page.keyboard.press("Control+Shift+Arrow" + direction);
    await lines
      .first()
      .filter({ hasText: "CANOPY> " + build })
      .waitFor();
  };
  await jump("Up", "second build");
  await jump("Up", "first build");
  await jump("Down", "second build");
  await capture("prompt");
  await page.keyboard.press("Control+Shift+ArrowDown");
  await bottom.waitFor();
  await advance(25);
  assert.deepEqual(
    (await inspect()).requests.filter((r) => r.kind === "input"),
    [],
  );

  await page.evaluate(() =>
    window.canopyFixture.output("\x1b[?1049h\x1b[HAlternate screen"),
  );
  await advance(25);
  // A program that has the whole screen gets the key.
  await lines.first().filter({ hasText: "Alternate screen" }).waitFor();
  await page.keyboard.press("Control+Shift+ArrowUp");
  await advance(25);
  const inputs = async () =>
    (await inspect()).requests.filter((r) => r.kind === "input");
  const passed = [{ kind: "input", data: "\x1b[1;6A" }];
  assert.deepEqual(await inputs(), passed);
  await page.evaluate(() => window.canopyFixture.output("\x1b[?1049l"));
  await advance(25);
  await bottom.waitFor();
  await jump("Up", "second build");
  await page.keyboard.press("Control+Shift+ArrowDown");
  await bottom.waitFor();

  // RIS arrives inside a delta. Scroll past both old marker positions.
  await page.evaluate(
    (data) => window.canopyFixture.output(data),
    "\x1bc" + noise + "\r\n" + noise + "\r\nAfter reset",
  );
  await advance(25);
  // No prompt is left, so the footer says so and the program gets no key.
  await lines.last().filter({ hasText: "After reset" }).waitFor();
  for (const [key, words] of [
    ["Up", "No earlier prompt."],
    ["Down", "No later prompt."],
  ]) {
    await page.keyboard.press("Control+Shift+Arrow" + key);
    const hint = page.locator("footer").getByText(words, { exact: true });
    await hint.waitFor();
    await advance(25);
    assert.deepEqual(await inputs(), passed);
    await capture("no-prompt-" + key.toLowerCase());
    await hint.waitFor({ state: "detached" });
  }

  // Claude Code marks no prompts. The keys go to those that it printed.
  const talk = await readFile("tests/fixtures/claude-inline.vt", "utf8");
  await page.evaluate((data) => window.canopyFixture.output(data), talk);
  await advance(25);
  await rows.filter({ hasText: "Resume this session" }).waitFor();
  for (const [key, number] of [
    ["Up", 4],
    ["Up", 3],
    ["Up", 2],
    ["Up", 1],
    ["Down", 2],
  ]) {
    await page.keyboard.press("Control+Shift+Arrow" + key);
    await lines
      .first()
      .filter({ hasText: "❯ Prompt number " + number })
      .waitFor();
  }
  await capture("agent-prompt");
  // "No earlier prompt." goes when the keys find one again.
  const none = page
    .locator("footer")
    .getByText("No earlier prompt.", { exact: true });
  for (let more = 0; more < 9 && !(await none.count()); more++)
    await page.keyboard.press("Control+Shift+ArrowUp");
  await none.waitFor();
  await page.keyboard.press("Control+Shift+ArrowDown");
  await none.waitFor({ state: "detached", timeout: 500 });

  // An agent that fills the screen has its prompts itself. Its key does
  // nothing there, so the footer says what does.
  const had = await inputs();
  await page.evaluate(() =>
    window.canopyFixture.output(
      "\x1b[?1049h\x1b[H\x1b]7501;state=idle:app=claude-code\x07Full screen",
    ),
  );
  await advance(25);
  await rows.filter({ hasText: "Full screen" }).waitFor();
  await page.keyboard.press("Control+Shift+ArrowUp");
  await page
    .locator("footer")
    .getByText(
      "In Claude Code, press Ctrl+O, then { for the previous prompt.",
      { exact: true },
    )
    .waitFor();
  await advance(25);
  assert.deepEqual(await inputs(), had);
  await capture("agent-full-screen");
  // Find sees only that screen, and says how the agent finds the rest.
  const finder = page.locator(".terminal-find");
  await page.keyboard.press("Control+Shift+f");
  await finder.getByLabel("Find terminal").fill("refund");
  await finder
    .getByText(
      "No matches on this screen. In Claude Code, press Ctrl+O, then /.",
      { exact: true },
    )
    .waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.canopyFixture.output("\x1b[?1049l"));
  await advance(25);

  await live();
  await page.evaluate(() => window.canopyFixture.disconnect());
  await stopped("Connection lost");
  await rows.filter({ hasText: "CANOPY>" }).waitFor();
  await capture("lost");
  await quit.click();
  await page.getByRole("alert").filter({ hasText: "Could not quit" }).waitFor();
  assert.equal((await inspect()).requests.at(-1)!.kind, "quit");
  await live();
  const observation = await readFile("tests/mac-observation.js", "utf8");
  await page.evaluate(() =>
    window.canopyFixture.output(
      "\r\nSTART-f00d\r\nprivate line\r\nPID=123 TOKEN=f00d SIZE=80x30\r\nDETACHED-1-3\r\nFRESH-1\r\nCNP>",
    ),
  );
  await advance(25);
  await rows.filter({ hasText: "CNP>" }).waitFor();
  const snapshot = (await page.evaluate(observation)) as {
    status: string;
    focus: boolean;
    cursor: string;
    column: number;
    lines: string[];
  };
  assert.equal(snapshot.status, "Live");
  assert.equal(snapshot.focus, true);
  assert.equal(snapshot.cursor, "CNP>");
  assert.equal(snapshot.column, 4);
  assert.deepEqual(snapshot.lines.filter(Boolean), [
    "[other]",
    "START-f00d",
    "[other]",
    "PID=123 TOKEN=f00d SIZE=80x30",
    "DETACHED-1-3",
    "FRESH-1",
    "CNP>",
  ]);
  console.log("Mac observer projection passed in browser only");
  await page.goto(origin + "/index.html#reopen");
  await page.reload();
  await rows.filter({ hasText: "second shell" }).waitFor();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  assert.equal(await button("Terminal 2").getAttribute("aria-current"), "true");
  await button("New tab").click();
  await page
    .getByRole("alert")
    .filter({ hasText: "Could not open terminal" })
    .waitFor();
  await page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
  await button("Terminal 1").click();
  await rows.filter({ hasText: "second shell" }).waitFor({ state: "hidden" });
  await rows.filter({ hasText: "CANOPY>" }).waitFor();
  assert.equal(await button("Terminal 1").getAttribute("aria-current"), "true");
  console.log(
    "Browser passed late shell creation, failed launch and switching",
  );
  await page.goto(origin + "/index.html#splits");
  await page.reload();
  const { reader } = await import("./reader.ts");
  await reader(page);
  await page.reload();
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  await focused(1);
  await button("Pane actions").click();
  await page.getByRole("menuitem", { name: "Split right" }).click();
  await focused(2);
  await page.keyboard.press("Control+Shift+e");
  await focused(3);
  const divider = page
    .getByRole("separator", { name: /^Resize split/ })
    .first();
  await divider.focus();
  const before = Number(await divider.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowRight");
  assert.equal(
    Number(await divider.getAttribute("aria-valuenow")),
    before + 16,
  );
  await page.keyboard.press("Escape");
  await focused(3);
  await page.locator('[data-pane="1"] textarea').focus();
  await focused(1);
  await page.keyboard.type("first only");
  await page
    .locator('[data-pane="1"] .xterm-rows')
    .filter({ hasText: "first only" })
    .waitFor();
  assert.equal(await rows.filter({ hasText: "first only" }).count(), 1);
  await page.keyboard.press("Alt+ArrowRight");
  await focused(2);
  await page.keyboard.press("Control+Shift+t");
  await focused(4);
  await button("Terminal 1").click();
  await focused(2);
  assert.equal(await page.locator(".xterm").count(), 3);
  await capture("splits");
  console.log(
    "Browser passed pane focus, key resizing, group restoration and isolation",
  );
  const { menuBar } = await import("./menu-bar.ts");
  await menuBar(page, origin);
  const { macKeys } = await import("./mac-keys.ts");
  await macKeys(page, origin);
  const { tabs } = await import("./tabs.ts");
  await tabs(page, origin);
  const { waiting } = await import("./waiting.ts");
  await waiting(page, origin);
  const { lost } = await import("./lost.ts");
  await lost(page, origin);
  console.log("Browser passed a lost connection and the way back");
  const { tabNames } = await import("./tab-names.ts");
  await tabNames(page, origin);
  const { messages } = await import("./messages.ts");
  await messages(page, origin);
  console.log("Browser passed the messages and the keys of the footer");
  const { paste } = await import("./paste.ts");
  await paste(page, origin, capture);
  const { newest } = await import("./newest.ts");
  await newest(page, origin, capture);
  const { earlier } = await import("./earlier.ts");
  await earlier(page, origin, capture);
  const { rename } = await import("./rename.ts");
  await rename(page, origin);
  const { projectsDialog } = await import("./projects-dialog.ts");
  await projectsDialog(page, origin);
  const { folderComplete } = await import("./folder-complete.ts");
  await folderComplete(page, origin, capture);
  const { panes } = await import("./panes.ts");
  await panes(page, origin);
  const { find } = await import("./find.ts");
  await find(page, origin);
  const { walk } = await import("./walk.ts");
  await walk(page, origin);
  const { links } = await import("./links.ts");
  await links(page, origin);
  const { preview } = await import("./preview.ts");
  await preview(page, origin);
  const { documentFind } = await import("./document-find.ts");
  await documentFind(page, origin, capture);
  const { contents } = await import("./contents.ts");
  await contents(page, origin, capture);
  const { diagrams } = await import("./diagrams.ts");
  await diagrams(page, origin);
  const { htmlTags } = await import("./html-tags.ts");
  await htmlTags(page, origin, capture);
  const { inlineDiagrams } = await import("./inline-diagrams.ts");
  await inlineDiagrams(page, origin, capture);
  const { usage } = await import("./usage.ts");
  await usage(page, origin, capture);
  const { update } = await import("./update.ts");
  await update(page.context(), origin, evidence, errors);
  const { titlebar } = await import("./titlebar.ts");
  await titlebar(page, origin);
  const { settings } = await import("./settings.ts");
  await settings(page, origin, capture);
  const { files: previewFiles } = await import("./files.ts");
  await previewFiles(page, origin, capture);
  const { documentLinks } = await import("./document-links.ts");
  await documentLinks(page, origin, capture);
  const { enlarge } = await import("./enlarge.ts");
  await enlarge(page, origin, capture);
  const { sidebar } = await import("./sidebar.ts");
  await sidebar(page, origin);
  const { sideEdge } = await import("./side-edge.ts");
  await sideEdge(page, origin, capture);
  const { exit } = await import("./exit.ts");
  await exit(page, origin);
  const { drop } = await import("./drop.ts");
  await drop(page, origin);
  const { newWindow } = await import("./window.ts");
  await newWindow(page, origin);
  const { shortcuts } = await import("./shortcuts.ts");
  await shortcuts(page, origin);
  const { dialogs } = await import("./dialogs.ts");
  await dialogs(page, origin);
  await page.goto(origin + "/index.html#overnight");
  const { overnight } = await import("./overnight.ts");
  await overnight(page, capture);
  const { terminalTasks } = await import("./terminal-tasks.ts");
  await terminalTasks(page, origin, capture);
  const { taskChange } = await import("./task-change.ts");
  await taskChange(page, origin, capture);
  const { taskNames } = await import("./task-names.ts");
  await taskNames(page, origin, capture);
  const { taskRestart } = await import("./task-restart.ts");
  await taskRestart(page, origin, capture);
  const { taskTurns } = await import("./task-turns.ts");
  await taskTurns(page, origin, capture);
  const { taskForm } = await import("./task-form.ts");
  await taskForm(page, origin, capture);
  const { taskReasons } = await import("./task-reasons.ts");
  await taskReasons(page, origin, capture);
  const { taskMessages } = await import("./task-messages.ts");
  await taskMessages(page, origin, capture);
  const { taskPlaces } = await import("./task-places.ts");
  await taskPlaces(page, origin, capture);
  const { taskKeys } = await import("./task-keys.ts");
  await taskKeys(page, origin, capture);
  const { taskStopAll } = await import("./task-stop-all.ts");
  await taskStopAll(page, origin, capture);
  const { taskStartTime } = await import("./task-start-time.ts");
  await taskStartTime(page, origin, capture);
  const { taskLines } = await import("./task-lines.ts");
  await taskLines(page, origin, capture);
  const { taskAttention } = await import("./task-attention.ts");
  await taskAttention(page, origin);
  const { taskAgain } = await import("./task-again.ts");
  await taskAgain(page, origin, capture);
  const { taskUndo } = await import("./task-undo.ts");
  await taskUndo(page, origin, capture);
  const { taskMove } = await import("./task-move.ts");
  await taskMove(page, origin, capture);
  assert.deepEqual(errors, []);
  console.log(
    "Browser passed focus, echo, virtual delay, resize, end, prompt navigation, disconnect and Quit",
  );
}

await mkdir(evidence, { recursive: true });
const outDir = await mkdtemp(join(tmpdir(), "canopy-browser-"));
try {
  await build({
    root: "tests/browser",
    mode: "canopy-fixture",
    configFile: false,
    publicDir: false,
    logLevel: "error",
    build: { outDir, emptyOutDir: false },
  });
  const files = new Map();
  for (const name of await readdir(outDir, { recursive: true })) {
    if (/\.(html|css|js|woff2)$/.test(name))
      files.set(origin + "/" + name.split(sep).join("/"), join(outDir, name));
  }
  const browser = await launch();
  try {
    await scenario(browser, files);
  } finally {
    await browser.close();
  }
} finally {
  await rm(outDir, { recursive: true });
}
