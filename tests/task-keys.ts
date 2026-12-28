import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// A person uses the tasks page with the keyboard alone. The keyboard goes to
// the panel that opens and back, and a person can always see where it is.
export async function taskKeys(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const card = (id: number) => tasks.locator(`[data-step="${id}"] .step-card`);
  const heading = (name: string) => panel(name).getByRole("heading", { name });
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const finish = (...end: Parameters<Window["agents"]["finish"]>) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  const close = async () => {
    await button("Close task").focus();
    await press("Enter");
  };
  /** This has the keyboard, with a mark, and no part of it is out of view. */
  const at = async (locator: Locator, what: string) => {
    await locator.and(tasks.locator(":focus-visible")).waitFor();
    const seen = await locator.evaluate((node) => {
      const edge = (n: Element) => n.getBoundingClientRect();
      const { left, right, top, bottom } = edge(node);
      const box = node.closest(".board-body");
      const room = box ? edge(box) : edge(document.documentElement);
      const middle = document.elementFromPoint(
        (left + right) / 2,
        (top + bottom) / 2,
      );
      return (
        getComputedStyle(node).outlineStyle !== "none" &&
        node.contains(middle) &&
        left >= room.left &&
        right <= room.right &&
        top >= room.top &&
        bottom <= Math.min(room.bottom, innerHeight)
      );
    });
    assert(seen, "The keyboard is in view: " + what);
  };
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await card(5).waitFor();
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await finish(1, "failed", "No connection");
  await finish(5, "failed", "3 problems");
  await button("2 need you").waitFor();

  // The key of the count goes from one task that needs a person to the next,
  // wherever the keyboard is.
  await press("Tab");
  for (const name of ["Research the schema", "Run the linter"]) {
    await press("Control+Shift+u");
    await at(heading(name), "the next task that needs a person");
  }
  await press("Control+Shift+u");
  await at(heading("Research the schema"), "the first one again");
  await close();
  await at(card(1), "the card of the task that the key opened");

  // Four keys from the count to a new run. Then on to the next one.
  await button("2 need you").focus();
  await press("Enter");
  await at(heading("Research the schema"), "the panel that opened");
  await capture("task-keyboard");
  await press("Tab", "Tab", "Enter");
  await phase(1, "running");
  await at(heading("Research the schema"), "after the button went away");
  await press("Escape");
  await at(button("1 needs you"), "back at the count");
  await press("Enter");
  await at(heading("Run the linter"), "the next task that needs a person");

  // The count is gone, so the keyboard goes to the card.
  await button("Mark as done", panel("Run the linter")).focus();
  await press("Enter");
  await phase(5, "done");
  await at(heading("Run the linter"), "after the task was accepted");
  await close();
  await at(card(5), "back at the card");

  // From a card and back. The panel leaves less room, and the card at the end
  // of the chain is in view beside it, chosen with the keyboard or a pointer.
  await card(4).focus();
  await press("Enter");
  await at(heading("Review both"), "the panel of the last card");
  const beside = () =>
    card(4).evaluate((node) => {
      const side = document.querySelector(".side")!.getBoundingClientRect();
      return node.getBoundingClientRect().right <= side.left;
    });
  assert(await beside(), "The chosen card is beside the panel");
  await close();
  await at(card(4), "back at the last card");
  await card(4).click();
  assert(await beside(), "The clicked card is beside the panel");
  // Each card that gets the keyboard comes into view, also with the panel.
  for (const id of [1, 2, 3, 4]) {
    await card(id).focus();
    await press("Shift+Tab", "Tab");
    await at(card(id), "card " + id);
  }

  // The arrow keys go from task to task: along the chain, and up and down also
  // to the next chain. Tab stops once in the chart, at the task in use and at
  // the button beside it.
  await button("Close task").click();
  await card(1).focus();
  for (const [key, id] of [
    ["Right", 2],
    ["Down", 3],
    ["Right", 4],
    ["Right", 4],
    ["Down", 5],
    // The open terminal is the last card.
    ["Down", -1],
    ["Down", -1],
    ["Up", 5],
    ["Up", 1],
    ["Right", 2],
  ] as const) {
    await press("Arrow" + key);
    await at(card(id), `Arrow${key} to card ${id}`);
  }
  await press("Tab");
  await at(button("Add a task after Build the client"), "the + of the card");
  // The + on a line and the branch at a corner come after it, when it has them.
  let tabs = 1;
  while (await tasks.locator(".step :focus").count()) {
    assert.equal(await tasks.locator('[data-task="2"] :focus').count(), 1);
    await press("Tab");
    tabs++;
  }
  await press(...Array(tabs).fill("Shift+Tab"));
  await at(card(2), "back in the chart at the same card");
  // From the page itself, an arrow key goes to the same card.
  await tasks.locator(".board-body").focus();
  await press("ArrowDown");
  await at(card(2), "in the chart from the page");
  // A chain that is wider than the window is not one more stop.
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width: 800, height });
  await card(5).focus();
  do await press("Shift+Tab");
  while (await tasks.locator(".board-body :is(button, summary):focus").count());
  assert.equal(await tasks.locator(".board-body :focus").count(), 0);
  await card(2).focus();
  await page.setViewportSize({ width, height });
  // In a small window, one card is under the other.
  await page.setViewportSize({ width: 640, height: 480 });
  await press("ArrowDown", "ArrowDown", "ArrowDown");
  await at(card(5), "the card under the last one of the chain");
  await page.setViewportSize({ width: 1120, height: 720 });

  // The form gives the keyboard back to what opened it.
  await button("Add a task after Review both").focus();
  await press("Enter");
  await panel("New task").waitFor();
  await press("Escape");
  await at(button("Add a task after Review both"), "back at the +");
  await button("Edit", tasks).waitFor({ state: "detached" });

  // A removed task leaves the keyboard on the card in its place.
  await card(5).focus();
  await press("Enter");
  await button("Remove", panel("Run the linter")).focus();
  await press("Enter", "Enter");
  await card(5).waitFor({ state: "detached" });
  await at(card(-1), "the card in the place of the one that was removed");
  await card(4).focus();

  // Back from a terminal, the same panel is open and has the keyboard.
  await press("Enter");
  await at(heading("Review both"), "the panel");
  await press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await press("Control+Shift+b");
  await at(heading("Review both"), "the panel on a later visit");

  // It covers the cards in a narrow window. They get no keyboard then.
  await card(4).focus();
  await page.setViewportSize({ width: 640, height: 480 });
  await at(heading("Review both"), "the panel in a narrow window");
  for (let n = 0; n < 25; n++) {
    await press("Tab");
    assert.equal(await tasks.locator(".board-body :focus").count(), 0);
  }
  await panel("Review both").getByRole("heading").first().focus();
  await close();
  await at(card(4), "back at the card in a narrow window");

  // The count has one line, also when it is the only one.
  const project = tasks.getByLabel("Project");
  await project.selectOption("FormSG");
  await button("Run 1 task").click();
  await phase(6, "running");
  await finish(6, "failed", "No connection");
  const only = button("1 needs you");
  await only.waitFor();
  assert.equal((await only.boundingBox())!.height, 30);
  await capture("task-count");
  // The key goes to another project when nothing here needs a person.
  await project.selectOption("Canopy");
  await button("FormSG needs you").waitFor();
  await press("Control+Shift+u");
  await card(6).waitFor();
  await press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });

  // On macOS it is the key of macOS, in the count and on the page.
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await button("Run 5 tasks").click();
  await phase(5, "running");
  await finish(5, "failed", "3 problems");
  const count = button("1 needs you");
  await count.waitFor();
  assert.match((await count.getAttribute("title"))!, /\(⇧⌘U\)$/);
  assert.equal(await count.getAttribute("aria-keyshortcuts"), "Meta+Shift+U");
  await press("Tab", "Meta+Shift+u");
  await at(heading("Run the linter"), "the task that needs a person on macOS");

  // Stop all goes away once the tasks ended. The keyboard is then on a card,
  // and not on the + of an earlier form, where Enter would open a new one.
  await press("Escape");
  const plus = button("Add a task after Review both");
  await plus.focus();
  await press("Enter");
  await panel("New task").waitFor();
  await press("Escape");
  await at(plus, "back at the +");
  await tasks.getByRole("button", { name: "Stop all" }).focus();
  await press("Enter");
  const sure = tasks.getByRole("button", { name: /^Stop \d/ });
  if (await sure.count()) await press("Enter");
  await button("Run 4 tasks").waitFor();
  await tasks.locator(".step-card:focus").waitFor();
  assert.equal(await panel("New task").count(), 0);

  // With no task that needs a person, the key goes to a new result.
  // An earlier scenario can have opened a run with the same number.
  await page.evaluate(() => localStorage.setItem("canopy.tasks.seen", "[]"));
  await press("Meta+Shift+u");
  await at(heading("Run the linter"), "the task that failed");
  await button("Run again", panel("Run the linter")).click();
  await phase(5, "running");
  if (await panel("Run the linter").count()) await close();
  await finish(5, "done", "No problems");
  const result = button("1 new result");
  await result.waitFor();
  assert.match((await result.getAttribute("title"))!, /\(⇧⌘U\)$/);
  await press("Meta+Shift+u");
  await at(heading("Run the linter"), "the new result");
  await result.waitFor({ state: "detached" });
  console.log("Browser passed the tasks page with the keyboard alone");
}
