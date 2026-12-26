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

  // The strip under the box is the card too: a click there edits the task.
  assert.equal(
    await card.evaluate((node) => {
      const box = node.querySelector("input").getBoundingClientRect();
      const task = node.querySelector(".board-card").getBoundingClientRect();
      return document
        .elementFromPoint((box.left + box.right) / 2, task.bottom - 3)
        ?.closest("button")?.className;
    }),
    "board-card",
  );

  // A selected card shows it on the whole card, not only in its box. The
  // card beside it is not selected, the pointer is on neither, and every
  // change of colour has ended.
  const looks = async () => {
    await page.mouse.move(2, 2);
    return page.evaluate(async () => {
      const pair = [2, 4].map((id) =>
        document.querySelector(`[data-task="${id}"]`),
      );
      await Promise.all(
        pair
          .flatMap((node) => node.getAnimations({ subtree: true }))
          .map((change) => change.finished.catch(() => {})),
      );
      return pair.map((node) => {
        const { borderTopColor, backgroundColor } = getComputedStyle(node);
        return { borderTopColor, backgroundColor };
      });
    });
  };
  const filter = (part) =>
    part.evaluate((node) => getComputedStyle(node).filter);
  for (const palette of ["dark", "light"]) {
    await page.evaluate((palette) => {
      if (palette === "light")
        document.documentElement.dataset.palette = palette;
      else delete document.documentElement.dataset.palette;
    }, palette);
    let [chosen, plain] = await looks();
    assert.deepEqual(chosen, plain, palette);
    await card.getByRole("checkbox").check();
    [chosen, plain] = await looks();
    assert.notEqual(chosen.borderTopColor, plain.borderTopColor, palette);
    assert.notEqual(chosen.backgroundColor, plain.backgroundColor, palette);
    await card.getByRole("checkbox").uncheck();
    [chosen, plain] = await looks();
    assert.deepEqual(chosen, plain, palette);
    // Under the pointer the card's line changes. Nothing in it gets a
    // brighter or darker patch.
    for (const name of ["Edit", "Details"]) {
      const part = card.getByRole("button", {
        name: `${name} ${title}`,
        exact: true,
      });
      await part.hover();
      assert.equal(await filter(part), "none", `${palette} ${name}`);
    }
    assert.equal((await look()).quiet, true, palette);
  }
  await page.evaluate(() => delete document.documentElement.dataset.palette);

  // A task that waits for an answer has a third action. In the window as it
  // first opens, 900 px wide, no label breaks: Run now takes a line of its
  // own at the end.
  await page.setViewportSize({ width: 900, height: 700 });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  for (const id of [1, 2, 3])
    await board.locator(`[data-task="${id}"]`).getByRole("checkbox").check();
  await click("Add to queue");
  await click("Close preview");
  await click("Queue (3)");
  await click("Start selected (3)");
  const waiting = board.locator('[data-task="1"]');
  await waiting.getByText(/Waiting for approval/).waitFor();
  assert.deepEqual(
    await waiting.evaluate((node) => {
      const line = document
        .querySelector('[data-task="4"] [data-details]')
        .getBoundingClientRect().height;
      const frame = node.getBoundingClientRect();
      return [...node.querySelectorAll(".task-actions button")].map(
        (button) => {
          const box = button.getBoundingClientRect();
          return [
            button.textContent.trim(),
            box.height === line,
            box.left >= frame.left && box.right <= frame.right,
          ];
        },
      );
    }),
    [
      ["Details", true, true],
      ["Approve fixture", true, true],
      ["Run now", true, true],
    ],
  );
  assert(
    await waiting.evaluate(
      (node) =>
        node.getBoundingClientRect().right -
          node.querySelector(".task-run").getBoundingClientRect().right <=
        12,
    ),
    "Run now ends its line",
  );
  await page.setViewportSize({ width: 1120, height: 720 });
  console.log(
    "Browser passed task cards: order, one row of actions, selection, three actions",
  );
}
