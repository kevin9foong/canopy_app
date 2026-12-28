import type { Browser, Locator, Page } from "playwright-core";
// Takes the pictures of the README from the real interface with sample data.
//   node tools/readme-images/shoot.ts                 all pictures
//   node tools/readme-images/shoot.ts preview tasks   only these
// Needs Chrome, macOS for its system font, and for the animations Python with
// Pillow, and ffmpeg with SVT-AV1.
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { build } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const images = fileURLToPath(new URL("../../docs/images/", import.meta.url));
const origin = "http://127.0.0.1/";
const width = 1120;
const temp = await mkdtemp(join(tmpdir(), "canopy-readme-"));
const files = new Map();
let browser!: Browser;

// The demo in a window of this height, with the sidebar open.
async function open(height: number, settings = {}, wide = width, crew = false) {
  const context = await browser.newContext({
    viewport: { width: wide, height },
    deviceScaleFactor: 2,
  });
  await context.route("**/*", (route) => {
    const path = files.get(route.request().url().split("#")[0]);
    return path ? route.fulfill({ path }) : route.abort();
  });
  await context.addInitScript(
    (settings) =>
      localStorage.setItem("canopy.settings.v1", JSON.stringify(settings)),
    settings,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin + "index.html" + (crew ? "#crew" : ""));
  await (
    crew
      ? pane(page, 14).filter({ hasText: "OpenCode" })
      : pane(page, 1).filter({ hasText: "/export" })
  ).waitFor();
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await page.getByRole("navigation", { name: "Terminals" }).waitFor();
  await settle(page);
  return page;
}
const pane = (page: Page, id: number) =>
  page.locator(`[data-pane="${id}"] .xterm-rows`);
// Time for a resize, a fade or new output to reach the screen.
const settle = (page: Page, ms = 500) => page.waitForTimeout(ms);
const press = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();
// The page turns its own signs. This sets how far they are.
const stepAnimations = (page: Page, time: number) =>
  page.evaluate((time) => {
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = time;
    }
  }, time);
async function markTabs(page: Page) {
  await page.evaluate(() => {
    window.demo.bell(4);
    window.demo.done(5);
  });
  await page.locator("nav .tab-bell").waitFor();
  await page.locator("nav .tab-done").waitFor();
  await settle(page);
}

const inline = (png: Buffer<ArrayBufferLike>) =>
  `data:image/png;base64,${png.toString("base64")}`;
// Puts window buttons and rounded corners around the content. macOS draws
// both on the real window.
async function frame(
  content: string,
  height: number,
  path: string,
  wide = width,
) {
  const context = await browser.newContext({
    viewport: { width: wide, height },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const lights = ["#ff5f57", "#febc2e", "#28c840"].map(
    (colour, i) => `<i style="left:${20 + i * 20}px;background:${colour}"></i>`,
  );
  await page.setContent(`<style>
    body { margin: 0; font: 600 13px system-ui }
    main, main::after { position: absolute; inset: 0; border-radius: 11px }
    main { overflow: hidden }
    main::after { content: ""; border: 1px solid rgba(140, 150, 165, .45) }
    img { position: absolute; width: 100% }
    i { position: absolute; z-index: 2; top: 13px; width: 12px; height: 12px;
      border-radius: 50%; box-shadow: inset 0 0 0 .5px rgba(0, 0, 0, .25) }
    b { position: absolute; z-index: 2; bottom: 40px; text-align: center }
    span { display: inline-block; padding: 5px 11px; border-radius: 99px;
      box-shadow: 0 1px 6px rgba(0, 0, 0, .35) }
  </style><main>${lights.join("")}${content}</main>`);
  await page.evaluate(() =>
    Promise.all([...document.images].map((image) => image.decode())),
  );
  await page.screenshot({ path });
  await context.close();
}
const save = async (page: Page, height: number, path: string) =>
  frame(
    `<img src="${inline(await page.screenshot())}">`,
    height,
    path,
    page.viewportSize()!.width,
  );

async function preview() {
  const page = await open(700);
  await markTabs(page);
  await page.keyboard.press("Meta+Shift+r");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Last reply").waitFor();
  await dialog.locator(".md-diagram img").waitFor();
  await settle(page, 1000);
  await save(page, 700, join(images, "preview.png"));
}

// Agents take over from each other, and one of them asks for a person.
async function tasks() {
  const height = 290;
  const page = await open(height, {}, 920);
  await press(page, "Tasks");
  await page.getByText("Review both").waitFor();
  await page.mouse.move(2, 2);
  const queued = ["queued", ""];
  const plan = ["done", "One middleware"];
  const build = ["done", "Added limiter.ts"];
  const tests = ["done", "26 tests pass"];
  // Where each task is, and how long the picture stays there in seconds.
  const story: [string[][], number][] = [
    [[], 1],
    [[["running", "Reading routes.ts"], queued, queued, queued], 1.6],
    [
      [
        plan,
        ["running", "Editing limiter.ts"],
        ["running", "Writing limiter.test.ts"],
        queued,
      ],
      1.8,
    ],
    [
      [
        plan,
        ["waiting", "Not allowed · Running npm ci"],
        ["running", "Running npm test"],
        queued,
      ],
      2,
    ],
    [[plan, ["running", "Running npm ci"], tests, queued], 1.4],
    [[plan, build, tests, ["running", "Reading the diff"]], 2.4],
  ];
  const fps = 12;
  const folder = await mkdtemp(join(temp, "tasks-"));
  const frames: [string, number, boolean][] = [];
  for (const [states, seconds] of story) {
    await page.evaluate((states) => window.demo.tasks(states), states);
    const now = states.find(([status]) => status !== "queued" && status);
    if (now)
      for (const [, line] of states)
        if (line) await page.getByText(line).first().waitFor();
    await settle(page);
    for (let i = 0; i < seconds * fps; i++) {
      await stepAnimations(page, (frames.length * 1000) / fps);
      const path = join(folder, `${frames.length}.png`);
      await save(page, height, path);
      frames.push([path, 1000 / fps, i === 0]);
    }
  }
  await animate(frames, "tasks.webp", 1660, 80);
  const still = [frames[Math.round(5 * fps)]];
  await animate(still, "tasks-still.webp", 1660, 85);
}

// One window cut into slanted strips, each in its own theme.
async function themes() {
  const dark = (name: string, darkColours: string) => ({
    name,
    settings: { darkColours },
  });
  const light = (name: string, lightColours: string) => ({
    name,
    settings: { theme: "light", lightColours },
  });
  const strips = [
    dark("Tokyo Night", "tokyo-night"),
    dark("Dracula", "dracula"),
    dark("Gruvbox Dark", "gruvbox-dark"),
    light("Catppuccin Latte", "catppuccin-latte"),
    light("Rosé Pine Dawn", "rose-pine-dawn"),
  ];
  const height = 520;
  const step = width / strips.length;
  const lean = 40;
  const content = await Promise.all(
    strips.map(async ({ name, settings }, i) => {
      const page = await open(height, settings);
      await markTabs(page);
      const left = i ? i * step : -lean;
      const right = i < strips.length - 1 ? left + step : width + lean;
      const end = i ? right : step;
      const cut = [
        `${left + lean}px 0`,
        `${end + lean}px 0`,
        `${end - lean}px 100%`,
        `${left - lean}px 100%`,
      ];
      const colours = (settings as { theme?: string }).theme
        ? "#fff;color:#333"
        : "#0d0f13;color:#eee";
      return `<img src="${inline(await page.screenshot())}"
        style="clip-path:polygon(${cut})">
        <b style="left:${i * step - (i ? 12 : 0)}px;width:${step}px">
        <span style="background:${colours}">${name}</span></b>`;
    }),
  );
  await frame(content.join(""), height, join(images, "themes.png"));
}

// Each frame is a picture, its time on screen in milliseconds, and whether to
// draw it whole. encode.py says why.
async function animate(
  frames: [string, number, boolean][],
  name: string,
  wide: number,
  quality: number,
) {
  const list = join(await mkdtemp(join(temp, "frames-")), "frames.json");
  await writeFile(list, JSON.stringify(frames));
  await promisify(execFile)("python3", [
    join(here, "encode.py"),
    ...[list, join(images, name), String(wide), String(quality)],
  ]);
}

// The answer that Codex gets, and what it does then.
const bold = (text: string) => `\x1b[1m${text}\x1b[0m`;
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;
const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const answer = [
  // The answer takes the place of the question, which is seven lines.
  `\x1b[6A\r\x1b[J\r\n${green("✔")} ${bold("Approved")}\r\n\r\n`,
  `${green("•")} ${bold("Ran")} npx prisma migrate dev --name orders-index\r\n` +
    `  ${dim("└ Applied 1 migration. Database is in sync.")}\r\n\r\n`,
  `${green("•")} The slow orders query now uses the new index.\r\n\r\n${dim("›")} `,
];
const print = async (page: Page, text: string) => {
  await page.evaluate((text) => window.demo.print(4, text), text);
  await settle(page);
};
const row = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Terminals" }).getByText(name);

// Loose agents gather into one window. One prompt gives each its role, and
// their panes become tasks that run.
async function hero() {
  const size = { width: 940, height: 500 };
  const fps = 60;
  const app = await open(size.height, {}, size.width, true);
  const shots: Record<string, string> = {};
  const rects: Record<string, Awaited<ReturnType<Locator["boundingBox"]>>> = {};
  const take = async () => inline(await app.screenshot());
  const rest = async () => {
    await app.mouse.move(600, 2);
    await settle(app);
  };
  const rect = (selector: string) => app.locator(selector).boundingBox();
  for (const id of [11, 12, 13, 14])
    rects[id] = await rect(`[data-pane="${id}"]`);
  rects.row = await row(app, "npm run dev").boundingBox();
  await rest();
  shots.waits = await take();
  await row(app, "npm run dev").click();
  await pane(app, 2).filter({ hasText: "VITE" }).waitFor();
  rects.dev = await rect('[data-pane="2"]');
  await rest();
  shots.dev = await take();

  await press(app, "Tasks");
  await app.getByText("Review both").waitFor();
  await rest();
  for (const id of [1, 2, 3, 4])
    rects["task" + id] = await rect(`[data-task="${id}"]`);
  rects.flow = await rect(".flow");
  shots.ready = await take();
  // The page without its tasks. The picture moves them by itself.
  const hide = (hidden: boolean) =>
    app.evaluate((hidden) => {
      const { style } = document.querySelector(".flow") as HTMLElement;
      style.visibility = hidden ? "hidden" : "";
    }, hidden);
  await hide(true);
  shots.page = await take();
  await hide(false);

  const queued = ["queued", ""];
  const plan = ["done", "Three routes"];
  const build = ["running", "Editing limiter.ts"];
  const tests = ["done", "26 tests pass"];
  const built = ["done", "Added limiter.ts"];
  // Where each task is, and how long it stays there in seconds.
  const story: [string[][], number][] = [
    [[["running", "Reading routes.ts"], queued, queued, queued], 1.1],
    [[plan, build, ["running", "Running npm test"], queued], 1.5],
    [[plan, build, tests, queued], 0.4],
    [[plan, built, tests, ["running", "Reading the diff"]], 1.2],
  ];
  const ends = [1.1, 3, 2.6, 4.2];
  const rate = 30;
  const run = [];
  const tell = async (states: string[][]) => {
    await app.evaluate((states) => window.demo.tasks(states), states);
    for (const [, line] of states)
      if (line) await app.getByText(line).first().waitFor();
    await settle(app);
  };
  for (const [states, seconds] of story) {
    await tell(states);
    for (let i = 0; i < Math.round(seconds * rate); i++) {
      await stepAnimations(app, (run.length * 1000) / rate);
      run.push(await take());
    }
  }
  await tell([plan, built, tests, ["done", "No problems found"]]);
  // Without this, the last count breaks into two lines.
  await app.addStyleTag({
    content: ".board-summary button { white-space: nowrap }",
  });
  await settle(app);
  rects.flowDone = await rect(".flow");
  shots.done = await take();
  await hide(true);
  shots.finished = await take();

  const context = await browser.newContext({
    viewport: { width: 1600, height: 1040 },
  });
  await context.route("**/*", (route) => {
    const name = new URL(route.request().url()).pathname;
    return route.fulfill({ path: join(here, name) });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.goto(origin + "hero.html");
  const seconds = await page.evaluate(
    async (input) => {
      window.hero = await window.createHero(input);
      return window.hero.seconds;
    },
    { shots, rects, run, rate, ends, size },
  );
  const folder = await mkdtemp(join(temp, "hero-"));
  const draw = async (name: string | number) => {
    const path = join(folder, name + ".png");
    await page.screenshot({ path });
    return path;
  };
  for (let i = 0; i < seconds * fps; i++) {
    await page.evaluate((time) => window.hero.draw(time), i / fps);
    await draw(i);
  }
  await film(folder, fps, "hero.avif", { crf: 36, keyframes: 300 });
  // Safari decodes each frame again from the last key frame, so it plays a
  // file with few of them many times too slowly.
  await film(folder, fps, "hero-safari.avif", {
    ...{ width: 1080, rate: 30, crf: 42, keyframes: 8 },
  });
  // For a person who asks for less motion, or whose browser cannot show AVIF:
  // the terminals and the tasks in one picture.
  await page.evaluate(() => window.hero.drawStill());
  await animate(
    [[await draw("still"), 1000, true]],
    "hero-still.webp",
    1600,
    82,
  );
}

// Joins the numbered frames of a folder into an animated AVIF. It holds more
// movement in less space than WebP, so it can show 60 frames a second.
// SVT-AV1 4.1 can hang on these frames with a preset below 8.
const film = (
  folder: string,
  fps: number,
  name: string,
  options: { width?: number; rate?: number; crf: number; keyframes: number },
) => {
  const { width = 1600, rate = fps, crf, keyframes } = options;
  return promisify(execFile)("ffmpeg", [
    ...["-loglevel", "error", "-y", "-framerate", String(fps)],
    ...["-i", join(folder, "%d.png"), "-vf"],
    `fps=${rate},format=gbrp,scale=${width}:-2:out_color_matrix=bt709:` +
      "out_range=pc:flags=lanczos+accurate_rnd+full_chroma_int," +
      "format=yuv420p10le",
    ...["-c:v", "libsvtav1", "-preset", "8", "-crf", String(crf)],
    ...["-g", String(keyframes), "-loop", "0"],
    ...["-color_primaries", "bt709", "-color_trc", "iec61966-2-1"],
    ...["-colorspace", "bt709", "-color_range", "pc"],
    join(images, name),
  ]);
};

// Codex rings the bell, a click opens its tab, and it gets its approval.
async function agent() {
  const height = 600;
  const page = await open(height);
  const shots: [string, number, boolean][] = [];
  const shoot = async (seconds: number) => {
    const path = join(temp, `frame-${shots.length}.png`);
    await save(page, height, path);
    shots.push([path, seconds * 1000, seconds > 0.5]);
  };
  await page.evaluate(() =>
    document.body.insertAdjacentHTML(
      "beforeend",
      `<svg id="pointer" width="22" height="26" style="position:fixed;top:0;
        left:0;z-index:99;pointer-events:none"><path d="M3 2v18l4.6-4 3 7
        3.4-1.5-3-6.8H18z" fill="#fff" stroke="#111" stroke-width="1.4"/></svg>`,
    ),
  );
  const point = (x: number, y: number) =>
    page.evaluate(
      ([x, y]: number[]) => {
        document.getElementById("pointer")!.style.translate = `${x}px ${y}px`;
      },
      [x, y],
    );
  const codex = row(page, "Codex");
  const box = (await codex.boundingBox())!;
  const from = [560, 420];
  const to = [box!.x + 95, box!.y + box!.height / 2];
  await point(...(from as [number, number]));
  await shoot(1.4);
  await page.evaluate(() => window.demo.bell(4));
  await page.locator("nav .tab-bell").waitFor();
  await settle(page);
  await shoot(1.8);
  for (let i = 1; i <= 10; i++) {
    const ease = (i / 10) ** 2 * (3 - i / 5);
    await point(
      ...(from.map((start, axis) => start + (to[axis] - start) * ease) as [
        number,
        number,
      ]),
    );
    await shoot(0.05);
  }
  await codex.hover();
  await shoot(0.35);
  await codex.click();
  await pane(page, 4).filter({ hasText: "Would you like" }).waitFor();
  await settle(page);
  await shoot(2.6);
  for (const [i, text] of answer.entries()) {
    await print(page, text);
    await shoot([0.7, 0.9, 2.6][i]);
  }

  await animate(shots, "agent-bell.webp", 1660, 80);
  await animate([shots[1]], "agent-bell-still.webp", 1660, 85);
}

const pictures: Record<string, () => Promise<unknown>> = {
  hero,
  preview,
  tasks,
  themes,
  agent,
};
const names = process.argv.slice(2);
const unknown = names.filter((name) => !Object.hasOwn(pictures, name));
try {
  if (unknown.length)
    throw Error(
      `Unknown picture ${unknown}. Choose from ${Object.keys(pictures)}`,
    );
  await build({
    root: here,
    configFile: false,
    publicDir: false,
    logLevel: "error",
    build: { outDir: join(temp, "app"), chunkSizeWarningLimit: 9999 },
  });
  for (const name of await readdir(join(temp, "app"), { recursive: true }))
    if (/\.\w+$/.test(name))
      files.set(origin + name.split(sep).join("/"), join(temp, "app", name));
  browser = await chromium.launch({ channel: "chrome" });
  await Promise.all(
    (names.length ? names : Object.keys(pictures)).map(async (name) => {
      try {
        await pictures[name]();
        console.log("Took", name);
      } catch (error) {
        console.error(`Could not take ${name}: ${(error as Error).message}`);
        process.exitCode = 1;
      }
    }),
  );
} finally {
  await browser?.close();
  await rm(temp, { recursive: true });
}
