// Takes the pictures of the README from the real interface with sample data.
//   node tools/readme-images/shoot.mjs                 all pictures
//   node tools/readme-images/shoot.mjs preview board   only these
// Needs Chrome, macOS for its system font, and ffmpeg for the GIF.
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
let browser;

// The demo in a window of this height, with the sidebar open.
async function open(height, settings = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
  });
  await context.route("**/*", (route) => {
    const path = files.get(route.request().url());
    return path ? route.fulfill({ path }) : route.abort();
  });
  await context.addInitScript(
    (settings) =>
      localStorage.setItem("canopy.settings.v1", JSON.stringify(settings)),
    settings,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin + "index.html");
  await pane(page, 1).filter({ hasText: "Claude Code" }).waitFor();
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await page.getByRole("navigation", { name: "Terminals" }).waitFor();
  await settle(page);
  return page;
}
const pane = (page, id) => page.locator(`[data-pane="${id}"] .xterm-rows`);
// Time for a resize, a fade or new output to reach the screen.
const settle = (page, ms = 500) => page.waitForTimeout(ms);
const press = (page, name) =>
  page.getByRole("button", { name, exact: true }).click();
async function markTabs(page) {
  await page.evaluate(() => {
    window.demo.bell(4);
    window.demo.unread(5);
  });
  await page.getByText("Bell", { exact: true }).waitFor();
  await page.getByText("New", { exact: true }).waitFor();
  await settle(page);
}

const inline = (png) => `data:image/png;base64,${png.toString("base64")}`;
// Puts window buttons and rounded corners around the content. macOS draws
// both on the real window.
async function frame(content, height, path) {
  const context = await browser.newContext({
    viewport: { width, height },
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
  await page.screenshot({ path, omitBackground: true });
  await context.close();
}
const save = async (page, height, path) =>
  frame(`<img src="${inline(await page.screenshot())}">`, height, path);

async function workspace() {
  await Promise.all(
    ["dark", "light"].map(async (theme) => {
      const page = await open(700, { theme });
      await markTabs(page);
      await save(page, 700, join(images, `workspace-${theme}.png`));
    }),
  );
}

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

async function board() {
  const page = await open(520);
  await press(page, "Board");
  await page.getByText("Blocked by #3 Generate client").waitFor();
  await page.getByRole("checkbox", { name: "Select Publish package" }).check();
  await page.mouse.move(2, 2);
  await settle(page);
  await save(page, 520, join(images, "task-board.png"));
}

// One window cut into slanted strips, each in its own theme.
async function themes() {
  const dark = (name, darkColours) => ({ name, settings: { darkColours } });
  const light = (name, lightColours) => ({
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
  const height = 460;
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
      const colours = settings.theme ? "#fff;color:#333" : "#0d0f13;color:#eee";
      return `<img src="${inline(await page.screenshot())}"
        style="clip-path:polygon(${cut})">
        <b style="left:${i * step - (i ? 12 : 0)}px;width:${step}px">
        <span style="background:${colours}">${name}</span></b>`;
    }),
  );
  await frame(content.join(""), height, join(images, "themes.png"));
}

// Codex rings the bell, a click opens its tab, and it gets its approval.
async function agent() {
  const height = 600;
  const page = await open(height);
  const shots = [];
  const shoot = async (seconds) => {
    const path = join(temp, `frame-${shots.length}.png`);
    await save(page, height, path);
    shots.push(`file '${path}'\nduration ${seconds}`);
  };
  await page.evaluate(() =>
    document.body.insertAdjacentHTML(
      "beforeend",
      `<svg id="pointer" width="22" height="26" style="position:fixed;top:0;
        left:0;z-index:99;pointer-events:none"><path d="M3 2v18l4.6-4 3 7
        3.4-1.5-3-6.8H18z" fill="#fff" stroke="#111" stroke-width="1.4"/></svg>`,
    ),
  );
  const point = (x, y) =>
    page.evaluate(
      ([x, y]) => {
        document.getElementById("pointer").style.translate = `${x}px ${y}px`;
      },
      [x, y],
    );
  const print = async (text) => {
    await page.evaluate((text) => window.demo.print(4, text), text);
    await settle(page);
  };

  const row = page.getByRole("button", { name: "Terminal 4", exact: true });
  const box = await row.boundingBox();
  const from = [560, 420];
  const to = [box.x + 95, box.y + box.height / 2];
  await point(...from);
  await shoot(1.4);
  await page.evaluate(() => window.demo.bell(4));
  await page.getByText("Bell", { exact: true }).waitFor();
  await settle(page);
  await shoot(1.8);
  for (let i = 1; i <= 10; i++) {
    const ease = (i / 10) ** 2 * (3 - i / 5);
    await point(
      ...from.map((start, axis) => start + (to[axis] - start) * ease),
    );
    await shoot(0.05);
  }
  await row.hover();
  await shoot(0.35);
  await row.click();
  await pane(page, 4).filter({ hasText: "Would you like" }).waitFor();
  await settle(page);
  await shoot(2.6);
  const bold = (text) => `\x1b[1m${text}\x1b[0m`;
  const green = (text) => `\x1b[32m${text}\x1b[0m`;
  const dim = (text) => `\x1b[2m${text}\x1b[0m`;
  // The answer takes the place of the question, which is seven lines.
  await print(`\x1b[6A\r\x1b[J\r\n${green("✔")} ${bold("Approved")}\r\n\r\n`);
  await shoot(0.7);
  await print(
    `${green("•")} ${bold("Ran")} npx prisma migrate dev --name orders-index\r\n` +
      `  ${dim("└ Applied 1 migration. Database is in sync.")}\r\n\r\n`,
  );
  await shoot(0.9);
  await print(
    `${green("•")} The slow orders query now uses the new index.\r\n\r\n${dim("›")} `,
  );
  await shoot(2.6);

  const list = join(temp, "frames.txt");
  // ffmpeg ignores the duration of the last file, so that file comes twice.
  await writeFile(list, [...shots, shots.at(-1).split("\n")[0]].join("\n"));
  await promisify(execFile)("ffmpeg", [
    ...["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list],
    "-vf",
    "scale=1500:-1:flags=lanczos,split[a][b];" +
      "[a]palettegen=max_colors=160:reserve_transparent=1[p];" +
      "[b][p]paletteuse=dither=none:diff_mode=rectangle:alpha_threshold=128",
    ...["-fps_mode", "vfr", join(images, "agent-bell.gif")],
  ]);
}

const pictures = { workspace, preview, board, themes, agent };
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
        console.error(`Could not take ${name}: ${error.message}`);
        process.exitCode = 1;
      }
    }),
  );
} finally {
  await browser?.close();
  await rm(temp, { recursive: true });
}
