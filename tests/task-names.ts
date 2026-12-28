import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person can tell tasks apart by their cards, also when the names are long
// and begin alike.
export async function taskNames(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const button = (name: string) =>
    tasks.getByRole("button", { name, exact: true });
  const form = tasks.getByRole("complementary", { name: "New task" });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await button("Run the linter, not started").waitFor();
  const add = async (name: string) => {
    await button("New task").click();
    await form.locator('textarea[name="instruction"]').fill("git status");
    await form.getByLabel("Name").fill(name);
    await button("Save task").click();
    await form.waitFor({ state: "detached" });
  };
  /** The words on the card, once all of them are in view. */
  const onCard = async (name: string) => {
    const card = button(name + ", not started");
    const [hidden, inside, words] = await card.evaluate((card) => {
      const name = card.querySelector("strong");
      const foot = card.querySelector(".step-foot")!.getBoundingClientRect();
      return [
        Math.max(
          name!.scrollWidth - name!.clientWidth,
          name!.scrollHeight - name!.clientHeight,
        ),
        card.getBoundingClientRect().bottom - foot.bottom,
        name!.textContent,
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
  // Chains of the same steps for several forms differ in the middle too.
  const steps = [1, 2].flatMap((form) =>
    [1, 2].map(
      (part) =>
        `Migrate the response export of form ${form} to the new store, part ${part}`,
    ),
  );
  for (const name of steps) await add(name);
  const cards = [];
  for (const name of steps) cards.push(await onCard(name));
  assert.deepEqual(cards, [
    "Migrate the … form 1 … part 1",
    "Migrate the … form 1 … part 2",
    "Migrate the … form 2 … part 1",
    "Migrate the … form 2 … part 2",
  ]);
  await capture("tasks-names-chains");

  // The list of a narrow window has room for the whole name. What a task waits
  // for is there once, above its card.
  await page.setViewportSize({ width: 640, height: 480 });
  await button("Close task").click();
  for (const name of steps) {
    const card = button(name + ", not started");
    await card.scrollIntoViewIfNeeded();
    const shown = card.locator("strong:visible");
    assert.deepEqual(await shown.allTextContents(), [name]);
    assert(
      await shown.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      "The card shows all of: " + name,
    );
  }
  await capture("tasks-names-list");
  const follows = tasks.getByText(/^After “?Research the schema”?$/);
  await button("Run 12 tasks").click();
  await button("Build the client, up next").waitFor();
  assert.equal(await follows.filter({ visible: true }).count(), 2);
  await button("Build the client, up next").scrollIntoViewIfNeeded();
  await capture("tasks-names-follows");
  await page.setViewportSize({ width: 1120, height: 720 });
  assert.equal(await follows.filter({ visible: true }).count(), 2);
  await button("Terminal").click();
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed names that tell the tasks apart");
}
