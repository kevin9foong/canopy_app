import assert from "node:assert/strict";

// Several agents work in the tabs and the panes of one window. A person sees
// which one waits for an answer, and gets to it in one action.
export async function waiting(page, origin) {
  const press = (keys) => page.keyboard.press(keys);
  const desk = (name, ...args) =>
    page.evaluate(
      ([name, args]) => window.canopyDesk[name](...args),
      [name, args],
    );
  const pane = (id) => page.locator(`[data-pane="${id}"]`);
  const focused = (id) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const footer = page.locator("footer");
  const needs = "Needs attention: ";
  const bell = footer.locator("button.bell");
  const named = (name) => bell.getByText(name, { exact: true }).waitFor();
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const tab = (name) => strip.getByRole("tab", { name, exact: true });
  const said = page.locator(".activity-announcement");
  // How a pane looks: how strong it is, and the line around it.
  const look = (id) =>
    pane(id).evaluate((node) => {
      const { opacity, outlineStyle } = getComputedStyle(node);
      return { opacity, line: outlineStyle };
    });
  const start = async (query) => {
    await page.goto(origin + "/index.html" + query);
    await page.evaluate(() => localStorage.removeItem("canopy.navigation.v1"));
    await page.reload();
    await focused(1);
  };

  await start("?platform=mac&titlebar#tabs");
  await press("Meta+d");
  await focused(2);
  await desk("title", 1, "Fix the refund webhook");
  await desk("title", 2, "Add idempotency keys");
  await tab("Add idempotency keys").waitFor();

  // The agent in the pane beside the keyboard waits. Its pane is as strong
  // as the one with the keyboard and has a line around it, the tab has a
  // bell, and the footer names the agent. The tab in view keeps its name.
  assert.equal((await look(1)).line, "none");
  await desk("bell", 1);
  await named("Fix the refund webhook");
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector('[data-pane="1"]')).opacity ===
      "1",
  );
  assert.deepEqual(await look(1), { opacity: "1", line: "solid" });
  assert.equal((await look(2)).line, "none");
  assert.equal(
    await pane(1).getAttribute("aria-description"),
    "Needs attention",
  );
  assert.equal(await said.textContent(), needs + "Fix the refund webhook");
  assert.equal(await strip.locator(".tab-bell").count(), 1);
  assert.equal(await tab("Add idempotency keys").count(), 1);
  assert.equal(
    await bell.getAttribute("title"),
    needs + "Fix the refund webhook (⇧⌘U)",
  );
  // The key goes there. The pane with the keyboard needs no sign.
  await press("Meta+Shift+u");
  await focused(1);
  await bell.waitFor({ state: "detached" });
  assert.equal((await look(1)).line, "none");

  // While Canopy is behind another app, one agent that starts to wait asks
  // for attention one time, also when its pane is in view.
  const asked = async () =>
    (await desk("moves")).filter((move) => move === "attention").length;
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await desk("bell", 2);
  await desk("output", 2, "\x1b]7501;state=blocked:kind=permission\x1b\\");
  await named("Add idempotency keys");
  assert.equal(await asked(), 1);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  // It still waits when the person comes back.
  assert.equal(await bell.count(), 1);
  await press("Meta+Shift+u");
  await focused(2);

  // Agents wait in two more tabs and in the split. The key goes through all
  // of them, and so does the footer. An agent that got no answer still waits.
  for (const [id, name] of [
    [3, "Port Button to tokens"],
    [4, "Audit colour contrast"],
    [5, "Write the pricing page"],
  ]) {
    await press("Meta+t");
    await focused(id);
    await desk("title", id, name);
  }
  for (const id of [1, 3, 4]) await desk("bell", id);
  await bell.getByText("+2").waitFor();
  assert.equal(
    await bell.getAttribute("aria-label"),
    needs + "Fix the refund webhook. 2 more need attention",
  );
  const visit = async (go, id) => {
    await go();
    await focused(id);
    await desk("bell", id);
  };
  for (const id of [1, 3, 4, 1, 3])
    await visit(() => press("Meta+Shift+u"), id);
  for (const id of [4, 1, 3, 4]) await visit(() => bell.click(), id);

  // A tab that is not in view has the name of the agent that waits in it,
  // and its key opens that agent, not the pane that had the keyboard last.
  await press("Meta+5");
  await tab("Write the pricing page").waitFor();
  await press("Meta+1");
  await focused(1);
  await press("Meta+Alt+ArrowRight");
  await focused(2);
  await press("Meta+4");
  await focused(5);
  await desk("bell", 1);
  await tab("Fix the refund webhook").waitFor();
  await press("Meta+1");
  await focused(1);
  await press("Meta+Alt+ArrowRight");
  await focused(2);
  // So do the keys for the tab before and after.
  await press("Meta+2");
  await focused(3);
  await desk("bell", 1);
  await tab("Fix the refund webhook").waitFor();
  await press("Meta+Shift+BracketLeft");
  await focused(1);
  // A name that the person gave stays.
  await tab("Fix the refund webhook").dblclick();
  const renaming = page.getByRole("dialog", { name: "Rename tab" });
  await renaming.getByRole("textbox").fill("API");
  await press("Enter");
  await renaming.waitFor({ state: "detached" });
  await press("Meta+3");
  await focused(4);
  await desk("bell", 2);
  await named("API");
  await tab("API").waitFor();
  await bell.click();
  await focused(2);

  // Work that is done: the footer names the tabs, and counts a tab with two
  // panes one time.
  await press("Meta+4");
  await focused(5);
  for (const id of [1, 2, 3]) await desk("done", id);
  const done = footer.getByRole("button", { name: /^Done/ });
  await done.getByText("Done (2)", { exact: true }).waitFor();
  assert.equal(
    await done.getAttribute("title"),
    "Done: API, Port Button to tokens (⇧⌘U)",
  );
  assert.equal(await said.textContent(), "Done: API, Port Button to tokens");
  // While an agent waits, the key is for that one.
  await desk("bell", 4);
  await bell.waitFor();
  assert.equal(
    await done.getAttribute("title"),
    "Done: API, Port Button to tokens",
  );
  await press("Meta+Shift+u");
  await focused(4);
  await bell.waitFor({ state: "detached" });
  // Then it goes through the ones that are done.
  for (const id of [1, 2, 3]) {
    await press("Meta+Shift+u");
    await focused(id);
  }

  // Agents side by side: each one that is done has a dot in its pane, and the
  // footer counts them. A visit takes the dot away. One that waits says that
  // alone.
  const dot = (id) =>
    pane(id).evaluate((node) => {
      const { content, borderColor } = getComputedStyle(node, "::after");
      return content === "none" ? "none" : borderColor;
    });
  await start("?platform=mac&titlebar#tabs");
  for (const [id, keys] of [
    [2, "Meta+d"],
    [3, "Meta+Shift+d"],
    [4, "Meta+d"],
  ]) {
    await press(keys);
    await focused(id);
  }
  assert.equal(await dot(1), "none");
  await desk("done", 1);
  await done.getByText("Done (1)", { exact: true }).waitFor();
  assert.equal(await dot(1), "rgb(131, 212, 172)");
  assert.equal(await dot(2), "none");
  assert.equal(await pane(1).getAttribute("aria-description"), "Done");
  await desk("done", 3);
  await done.getByText("Done (2)", { exact: true }).waitFor();
  await desk("bell", 3);
  await done.getByText("Done (1)", { exact: true }).waitFor();
  assert.equal(await dot(3), "none");
  await done.click();
  await focused(1);
  await done.waitFor({ state: "detached" });
  assert.equal(await dot(1), "none");

  // The words of a bell say why: a question, an error, or only a bell. The
  // footer shows the word for an error, and a question comes before it.
  await start("?platform=mac&titlebar#tabs");
  await press("Meta+t");
  await focused(2);
  await desk("title", 1, "Fix the refund webhook");
  const about = () =>
    strip.getByRole("tab").first().getAttribute("aria-description");
  for (const [why, words, shown] of [
    ["asks", "Waits for your answer", "Fix the refund webhook"],
    ["failed", "Stopped with an error", "Error: Fix the refund webhook"],
    ["rang", "Needs attention", "Fix the refund webhook"],
  ]) {
    await desk("bell", 1, why);
    const all = words + ": Fix the refund webhook";
    await page.locator(`footer button.bell[title="${all} (⇧⌘U)"]`).waitFor();
    assert.equal(await bell.innerText(), shown);
    assert.equal(await about(), words);
    assert.equal(await said.textContent(), all);
  }

  // A screen reader hears a pane by the name that the footer uses.
  await start("?platform=mac&titlebar#tabs");
  await desk("title", 1, "Fix the refund webhook");
  const region = (name) => page.getByRole("region", { name, exact: true });
  await region("Fix the refund webhook").waitFor();
  await press("Meta+d");
  await focused(2);
  await desk("title", 2, "Add idempotency keys");
  await region("Fix the refund webhook, pane 1 of 2").waitFor();
  await region("Add idempotency keys, pane 2 of 2").waitFor();

  // A pane beside the keyboard that waits comes before one in another tab,
  // also when it is the one before.
  await press("Meta+t");
  await focused(3);
  await press("Meta+1");
  await focused(2);
  await desk("asks", 1);
  await desk("asks", 3);
  await bell.getByText("+1").waitFor();
  await press("Meta+Shift+u");
  await focused(1);
  // Two panes side by side that get no answer do not hold the key: it goes on
  // to the other tab.
  await desk("asks", 2);
  await bell.getByText("+1").waitFor();
  for (const id of [2, 3, 1]) {
    await press("Meta+Shift+u");
    await focused(id);
  }

  // With no agent that waits, the footer says so for a moment. The key never
  // reaches the shell, where Ctrl+U deletes the line that the person typed.
  const nothing = footer.getByText("Nothing else needs attention here.", {
    exact: true,
  });
  await start("#tabs");
  await press("Control+Shift+u");
  await nothing.waitFor();
  await nothing.waitFor({ state: "detached" });
  // It goes at once when an agent starts to wait.
  await press("Control+Shift+t");
  await focused(2);
  await press("Control+Shift+u");
  await nothing.waitFor();
  await desk("asks", 1);
  await bell.waitFor();
  assert.equal(await nothing.count(), 0);
  // It never stands beside an agent that is done.
  await start("?platform=mac&titlebar#tabs");
  await press("Meta+t");
  await focused(2);
  await press("Meta+Shift+u");
  await nothing.waitFor();
  await desk("done", 1);
  await done.waitFor();
  assert.equal(await nothing.count(), 0);
  await start("#tabs");
  await page.keyboard.type("x");
  await page.waitForFunction(() => window.canopyDesk.typed(1).endsWith("x"));
  assert.equal(await desk("typed", 1), "x");
  assert.deepEqual((await desk("state")).groups, [1]);

  // It opens the tasks when one of them needs the person and no agent waits.
  await start("#overnight");
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  await press("Control+Shift+b");
  await tasks.getByRole("button", { name: "Run 5 tasks" }).click();
  await press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await press("Control+Shift+u");
  await page.keyboard.type("x");
  await page.waitForTimeout(100);
  assert.equal(await tasks.isVisible(), false);
  await page.evaluate(() => window.agents.finish(5, "failed", "3 problems"));
  await press("Control+Shift+u");
  await tasks.waitFor();
  console.log("Browser passed the signs and the key of an agent that waits");
}
