import assert from "node:assert/strict";

// A task card reads from its title down: the box that selects it beside the
// title, one line of facts, and one quiet row of actions.
export async function cards(page, origin) {
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  await page.getByRole("button", { name: "Board", exact: true }).click();
  const board = page.getByRole("dialog", { name: "Task board" });
  await board.getByText("Offline simulation", { exact: true }).waitFor();
  const card = board.locator('[data-task="2"]');
  const title = "Generate client";
  // The keyboard goes through a card in the order that it reads. No
  // control has a place of its own in that order.
  assert.deepEqual(
    await card.evaluate((node) =>
      [...node.querySelectorAll("input, button")].map(
        (control) => control.getAttribute("aria-label") + control.tabIndex,
      ),
    ),
    ["Select", "Edit", "Details", "Run now"].map((name) => `${name} ${title}0`),
  );

  const look = () =>
    card.evaluate((node) => {
      const box = (part) => part.getBoundingClientRect();
      const middle = (part) => (box(part).top + box(part).bottom) / 2;
      const select = node.querySelector("input");
      const name = node.querySelector("strong");
      const facts = node.querySelector(".board-meta");
      const [details, run] = ["Details", "Run now"].map((word) =>
        [...node.querySelectorAll("button")].find(
          (button) => button.textContent.trim() === word,
        ),
      );
      return {
        // The box is beside the title, and the title is the first line.
        beside:
          Math.abs(middle(select) - middle(name)) <= 3 &&
          box(select).right <= box(name).left,
        first: box(name).bottom <= box(facts).top,
        // The project, the agent, the session and the dependencies are one
        // line of facts.
        facts: facts.textContent.replace(/\s+/g, " ").trim(),
        // The actions are one row under the facts, from edge to edge, and
        // none has a frame of its own.
        row:
          Math.abs(box(details).top - box(run).top) < 1 &&
          box(details).top >= box(facts).bottom,
        ends:
          box(node).right - box(run).right <= 12 &&
          box(details).left - box(node).left <= 12,
        quiet: [details, run].every(
          (button) => getComputedStyle(button).borderTopWidth === "0px",
        ),
      };
    });
  assert.deepEqual(await look(), {
    beside: true,
    first: true,
    facts: "#2 Canopy · codex · new · 1 dependency",
    row: true,
    ends: true,
    quiet: true,
  });

  // A selected card shows it on the whole card, not only in its box. The
  // card beside it is not selected, and the pointer is on neither.
  const marked = (yes) =>
    page.waitForFunction((yes) => {
      const line = (id) =>
        getComputedStyle(document.querySelector(`[data-task="${id}"]`))
          .borderTopColor;
      return (line(2) !== line(4)) === yes;
    }, yes);
  await page.mouse.move(2, 2);
  await marked(false);
  await card.getByRole("checkbox").check();
  await page.mouse.move(2, 2);
  await marked(true);
  await card.getByRole("checkbox").uncheck();
  await page.mouse.move(2, 2);
  await marked(false);
  // The same holds in the light palette.
  await page.evaluate(
    () => (document.documentElement.dataset.palette = "light"),
  );
  assert.equal((await look()).quiet, true);
  await page.evaluate(() => delete document.documentElement.dataset.palette);
  console.log(
    "Browser passed task cards: order, one row of actions, selection",
  );
}
