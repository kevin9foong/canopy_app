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
  const bell = footer.getByRole("button", { name: needs });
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
  assert.equal(await pane(1).getAttribute("aria-description"), "Needs you");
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
  await bell.getByText("(3)").waitFor();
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
    "Done: API, Port Button to tokens",
  );
  assert.equal(await said.textContent(), "Done: API, Port Button to tokens");
  await done.click();
  await focused(1);

  // With no agent that waits, the key does nothing. It never reaches the
  // shell, where Ctrl+U deletes the line that the person typed.
  await start("#tabs");
  await press("Control+Shift+u");
  await page.keyboard.type("x");
  await page.waitForFunction(() => window.canopyDesk.typed(1).endsWith("x"));
  assert.equal(await desk("typed", 1), "x");
  assert.deepEqual((await desk("state")).groups, [1]);
  console.log("Browser passed the signs and the key of an agent that waits");
}
