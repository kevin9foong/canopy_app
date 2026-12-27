import assert from "node:assert/strict";

// What a person does with terminals in the sidebar.
export async function sidebar(page, origin) {
  const key = "canopy.navigation.v1";
  const press = (keys) => page.keyboard.press(keys);
  const nav = page.getByRole("navigation", { name: "Terminals" });
  const row = (id) =>
    nav.getByRole("button", { name: "Terminal " + id, exact: true });
  const cross = (label) =>
    nav.getByRole("button", { name: "Close " + label, exact: true });
  const focused = (id) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const desk = (name, ...args) =>
    page.evaluate(
      ([name, args]) => window.canopyDesk[name](...args),
      [name, args],
    );
  const opacity = (locator) =>
    locator.evaluate((node) => Number(getComputedStyle(node).opacity));

  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  await page.reload();
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.reload();
  await focused(1);
  await desk("addProject", "Atlas", ["/code/atlas-web"]);
  await press("Meta+b");
  await nav.getByRole("button", { name: "Open atlas-web" }).click();
  await focused(2);
  await press("Meta+t");
  await focused(3);

  // The cross shows on the tab in view and on the row under the pointer.
  // The name does not move when it does.
  await page.mouse.move(700, 400);
  await desk("title", 2, "a program with a name that takes two lines");
  await nav.getByText("a program with a name").waitFor();
  const label = "a program with a name that takes two lines";
  assert.equal(await opacity(cross("Terminal 1")), 0);
  assert.equal(await opacity(cross(label)), 0);
  assert.ok((await opacity(cross("Terminal 3"))) > 0);
  const before = await row(2).boundingBox();
  await row(2).hover();
  assert.ok((await opacity(cross(label))) > 0);
  assert.equal(await opacity(cross("Terminal 1")), 0);
  assert.deepEqual(await row(2).boundingBox(), before);
  assert.ok(await nav.evaluate((n) => n.scrollWidth <= n.clientWidth));

  // It closes its own tab, and the tab in view keeps the keyboard. A shell
  // that runs a program asks first.
  await cross(label).click();
  const question = page.getByRole("dialog", { name: `Close ${label}?` });
  await question.waitFor();
  await press("Escape");
  await question.waitFor({ state: "detached" });
  await focused(3);
  await desk("idle", 2);
  await cross(label).click();
  await row(2).waitFor({ state: "detached" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await row(3).getAttribute("aria-current"), "true");
  await focused(3);

  await page.evaluate((key) => localStorage.removeItem(key), key);
  console.log("Browser passed closing a tab from the sidebar");
}
