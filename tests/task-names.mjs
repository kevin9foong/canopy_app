import assert from "node:assert/strict";

// A person can tell tasks apart by their cards, also when the names are long
// and begin alike.
export async function taskNames(page, origin, capture) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const button = (name) => tasks.getByRole("button", { name, exact: true });
  const form = tasks.getByRole("complementary", { name: "New task" });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await button("Run the linter, not started").waitFor();
  const add = async (name) => {
    await button("New task").click();
    await form.locator("textarea").fill("git status");
    await form.getByLabel("Name").fill(name);
    await button("Save task").click();
    await form.waitFor({ state: "detached" });
  };
  /** The words on the card, once all of them are in view. */
  const onCard = async (name) => {
    const card = button(name + ", not started");
    const [hidden, inside, words] = await card.evaluate((card) => {
      const name = card.querySelector("strong");
      const foot = card.querySelector(".step-foot").getBoundingClientRect();
      return [
        Math.max(
          name.scrollWidth - name.clientWidth,
          name.scrollHeight - name.clientHeight,
        ),
        card.getBoundingClientRect().bottom - foot.bottom,
        name.textContent,
      ];
    });
    assert(hidden <= 1, "The card shows all of: " + words);
    assert(inside >= 6, "The line under the name stays in the card");
    return words;
  };

  // A name has two lines.
  const long = "Write the release notes for the web app";
  await add(long);
  assert.equal(await onCard(long), long);
  await capture("tasks-long-name");

  // Those that differ only at the end show their end. The panel, the tooltip
  // and a screen reader have the whole name.
  const plan = "Write the tests of the import for a team with several owners";
  for (const part of [1, 2]) await add(`${plan}, part ${part}`);
  for (const part of [1, 2]) {
    const name = `${plan}, part ${part}`;
    assert.equal(await onCard(name), `Write the tests of the … part ${part}`);
    assert.equal(
      await button(name + ", not started").getAttribute("title"),
      `${name}\nNot started\n/work/site`,
    );
  }
  await capture("tasks-names-alike");
  await button("Terminal").click();
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed names that tell the tasks apart");
}
