import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// The footer shows how much of each agent's limit is left. The panel above
// it gives the windows and their reset times.
export async function usage(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const meter = page.locator("footer button.usage");
  const panel = page.getByRole("dialog", { name: "Agent usage" });
  const gauge = (name: string) => panel.getByRole("meter", { name });
  const report = async (next: Parameters<Window["canopyDesk"]["usage"]>[0]) => {
    await page.evaluate((next) => {
      window.canopyDesk.usage(next);
      window.dispatchEvent(new Event("focus"));
    }, next);
  };
  const named = (name: string) =>
    page.locator(`footer button.usage[aria-label="${name}"]`).waitFor();
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const codex = {
    agent: "codex",
    age: 12 * 60,
    limits: [{ minutes: 10080, used: 9, resetsIn: 6 * 86400 + 4 * 3600 + 20 }],
  };
  const claude = {
    agent: "claude",
    age: 0,
    limits: [
      { minutes: 300, used: 92, resetsIn: 2 * 3600 + 14 * 60 + 20 },
      { minutes: 10080, used: 41, resetsIn: 3 * 86400 + 20 },
    ],
  };

  await page.goto(origin + "/index.html#tabs");
  await page.reload();
  await focused(1);

  // The meter has fewer words in a small window, as a step below checks.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1120, height: 720 });
  // No agent reports limits and Claude Code is not installed: no meter.
  assert.equal(await meter.count(), 0);
  const quit = page.getByRole("button", { name: "Quit", exact: true });
  const quitAt = (await quit.boundingBox())!.x;

  // Codex reports one window. The chip gives what is left of it.
  await report({ claude: "available", agents: [codex] });
  await named("Codex 91% left (weekly)");
  // The chip is the mark of the agent, its bars and what is left. The name
  // is in the label, for a tooltip and for assistive technology.
  assert.equal(await meter.innerText(), "91% left");
  assert.equal(await meter.locator('svg[data-agent="codex"]').count(), 1);
  assert.equal(await meter.locator(".usage-bars i").count(), 1);
  assert.equal(
    await meter.locator(".usage-chip").getAttribute("data-level"),
    "ok",
  );
  // The meter sits beside Quit, which stays where it was at the end.
  assert.equal((await quit.boundingBox())!.x, quitAt);
  const box = (await meter.boundingBox())!;
  assert.ok(box!.x + box!.width <= quitAt, "meter is left of Quit");
  assert.ok(box!.width < 120, `chip is ${box!.width}px wide`);

  // The panel names each window, what is left and when it starts again.
  await meter.click();
  await panel.waitFor();
  assert.equal(await meter.getAttribute("aria-expanded"), "true");
  assert.equal(
    await gauge("Codex weekly limit left").getAttribute("aria-valuenow"),
    "91",
  );
  assert.deepEqual(await panel.locator(".usage-row").allInnerTexts(), [
    "Weekly\n91% left\nresets in 6d 4h",
  ]);
  assert.equal(await panel.locator("h2 small").first().innerText(), "12m ago");

  // Claude Code is installed but does not report yet. The person connects it.
  assert.match(
    await panel.innerText(),
    /adds one entry to the Claude Code settings file/,
  );
  await panel.getByRole("button", { name: "Show Claude usage" }).click();
  await panel.getByText("Connected. The limits arrive").waitFor();
  assert.equal(
    await page.evaluate(() => window.canopyDesk.usageState()),
    "connected",
  );

  // Its first report arrives while the panel is open.
  await report({ claude: "connected", agents: [codex, claude] });
  await named("Codex 91% left (weekly), Claude 8% left (5-hour)");
  assert.equal(await meter.innerText(), "91% left\n8% left");
  assert.deepEqual(
    await meter
      .locator("svg.agent-logo")
      .evaluateAll((marks) => marks.map((mark) => mark.dataset.agent)),
    ["codex", "claude"],
  );
  assert.deepEqual(await panel.locator("h2 span").allInnerTexts(), [
    "Codex",
    "Claude",
  ]);
  // The Claude mark keeps its own color. The OpenAI mark takes the text color.
  assert.equal(
    await meter
      .locator('svg[data-agent="claude"]')
      .evaluate((mark) => getComputedStyle(mark).fill),
    "rgb(217, 119, 87)",
  );
  assert.deepEqual(
    await meter
      .locator(".usage-chip")
      .evaluateAll((chips) => chips.map((chip) => chip.dataset.level)),
    ["ok", "low"],
  );
  assert.deepEqual(await panel.locator(".usage-row").allInnerTexts(), [
    "Weekly\n91% left\nresets in 6d 4h",
    "5-hour\n8% left\nresets in 2h 14m",
    "Weekly\n59% left\nresets in 3d",
  ]);
  assert.equal(await panel.getByText("Connected. The limits").count(), 0);
  if (capture) await capture("usage");

  // Escape closes the panel and gives the keys back to the terminal.
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await focused(1);
  assert.equal(await meter.getAttribute("aria-expanded"), "false");

  // The meter closes its panel too, and the keys go back the same way.
  await meter.click();
  await panel.waitFor();
  await meter.click();
  await panel.waitFor({ state: "detached" });
  await focused(1);

  // A split moves the footer to the new pane. The meter comes with it.
  await page.keyboard.press("Control+Shift+d");
  await focused(2);
  await named("Codex 91% left (weekly), Claude 8% left (5-hour)");

  // A click outside closes the panel too.
  await meter.click();
  await panel.waitFor();
  await page.locator('[data-pane="1"]').click();
  await panel.waitFor({ state: "detached" });

  // An agent names a model with limits of its own. They have bars, and rows
  // under the name, and the number stays that of the limits for all models.
  const resetsIn = 3 * 86400 + 20;
  const next = { model: "GPT-Next-Codex-Large", used: 20, resetsIn };
  await report({
    claude: "connected",
    agents: [
      {
        ...codex,
        limits: [
          ...codex.limits,
          { ...next, minutes: 300 },
          { ...next, minutes: 10080 },
        ],
      },
      {
        ...claude,
        limits: [
          ...claude.limits,
          { model: "Fable", minutes: 10080, used: 97, resetsIn },
          { model: "Fable", used: 50, resetsIn },
        ],
      },
    ],
  });
  await named(
    "Codex 91% left (weekly), GPT-Next-Codex-Large 80% left (5-hour), " +
      "GPT-Next-Codex-Large 80% left (weekly), Claude 8% left (5-hour), " +
      "Fable 3% left (weekly), Fable 50% left",
  );
  assert.equal(await meter.innerText(), "91% left\n8% left");
  assert.equal(await meter.locator(".usage-bars i").count(), 7);
  // In a small window the numbers stand alone. The tooltip has the word.
  await page.setViewportSize({ width: 640, height: 480 });
  assert.equal(await meter.innerText(), "91%\n8%");
  await page.setViewportSize({ width: 1120, height: 720 });
  await meter.click();
  assert.deepEqual(await panel.locator("h3, .usage-row").allInnerTexts(), [
    "Weekly\n91% left\nresets in 6d 4h",
    "GPT-Next-Codex-Large",
    "5-hour\n80% left\nresets in 3d",
    "Weekly\n80% left\nresets in 3d",
    "5-hour\n8% left\nresets in 2h 14m",
    "Weekly\n59% left\nresets in 3d",
    "Fable",
    "Weekly\n3% left\nresets in 3d",
    "Limit\n50% left\nresets in 3d",
  ]);
  for (const [name, free] of [
    ["Codex GPT-Next-Codex-Large 5-hour limit left", "80"],
    ["Claude Fable weekly limit left", "3"],
    ["Claude Fable limit left", "50"],
  ])
    assert.equal(await gauge(name).getAttribute("aria-valuenow"), free);
  if (capture) await capture("usage-model");
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });

  // A window that has started again since the last report is whole.
  await report({
    claude: "connected",
    agents: [
      { ...claude, limits: [{ minutes: 300, used: 92, resetsIn: -60 }] },
    ],
  });
  await named("Claude 100% left (5-hour)");
  await meter.click();
  assert.deepEqual(await panel.locator(".usage-row").allInnerTexts(), [
    "5-hour\n100% left\nhas reset",
  ]);

  // A change that fails says what to do, and keeps the button.
  const stop = panel.getByRole("button", { name: "Stop reading Claude usage" });
  // The settings file changed after the panel read it.
  await page.evaluate((next) => window.canopyDesk.usage(next), {
    claude: "custom",
    agents: [claude],
  });
  await stop.click();
  await panel
    .getByText("Could not change Claude Code's settings. Try again.")
    .waitFor();
  await report({ claude: "connected", agents: [claude] });

  // Disconnecting removes Claude's numbers and offers to connect again.
  await panel
    .getByRole("button", { name: "Stop reading Claude usage" })
    .click();
  await panel.getByRole("button", { name: "Show Claude usage" }).waitFor();
  assert.equal(await panel.locator(".usage-row").count(), 0);
  await named("Agent usage");
  assert.equal(await meter.locator("svg").count(), 1);

  // Another status line is in place: Canopy says so and offers no button.
  await report({ claude: "custom", agents: [codex] });
  await panel.getByText("has a status line of its own").waitFor();
  assert.equal(await panel.getByRole("button").count(), 0);
  // A settings file that cannot be read is left alone, with no button.
  await report({ claude: "unreadable", agents: [codex] });
  await panel.getByText("cannot read the Claude Code settings file").waitFor();
  assert.equal(await panel.getByRole("button").count(), 0);
  await page.keyboard.press("Escape");

  // The key that closes a pane closes the panel when it is open. The shell
  // waits at its prompt, so its pane would go without a question.
  for (const [url, close, settings] of [
    ["/index.html?platform=mac#tabs", "Meta+w", "Meta+Comma"],
    ["/index.html#tabs", "Control+Shift+w", "Control+Comma"],
  ]) {
    await page.goto(origin + url);
    await page.reload();
    await focused(1);
    await page.evaluate(() => window.canopyDesk.idle(1));
    await report({ claude: "available", agents: [codex] });
    await meter.click();
    await panel.waitFor();
    await page.keyboard.press(close);
    await panel.waitFor({ state: "detached" });
    assert.equal(
      await page.evaluate(() => window.canopyDesk.state().sessions.length),
      1,
      close + " with the panel open closed the pane",
    );
    await focused(1);
    await page.keyboard.type("ok");
    await page.waitForFunction(() => window.canopyDesk.typed(1) === "ok");

    // A dialog over the panel takes its keys first.
    await meter.click();
    await panel.waitFor();
    await page.keyboard.press(settings);
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await panel.count(), 1);
    if (close === "Meta+w") {
      await page.keyboard.press(settings);
      await dialog.waitFor();
      await page.keyboard.down("Meta");
      await page.keyboard.down("w");
      await dialog.waitFor({ state: "detached" });
      // A key that is held closes the dialog only.
      await page.keyboard.down("w");
      await page.keyboard.up("w");
      await page.keyboard.up("Meta");
      assert.equal(await panel.count(), 1);
    }
    await page.keyboard.press(close);
    await panel.waitFor({ state: "detached" });
    await focused(1);
  }
  await page.setViewportSize(size!);
  console.log("Browser passed the agent usage meter, panel and Claude connect");
}
