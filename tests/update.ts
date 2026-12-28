import type { BrowserContext, Page } from "playwright-core";
import assert from "node:assert/strict";
import { join } from "node:path";

// The workspace offers a newer release above the footer. It uses a page of its
// own, because a clock set up to skip hours stays with its page.
export async function update(
  context: BrowserContext,
  origin: string,
  evidence: string,
  errors: string[],
) {
  const open = async (release: string | undefined, clock = false) => {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.setViewportSize({ width: 1120, height: 720 });
    if (clock) await page.clock.install();
    const query = release ? "?update=" + release : "";
    await page.goto(origin + "/index.html" + query + "#tabs");
    await focused(page);
    return page;
  };
  const focused = (page: Page) =>
    page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
  const banner = (page: Page) => page.getByRole("region", { name: "Update" });
  const offered = (page: Page, version: string) =>
    banner(page)
      .getByText(
        `Canopy ${version} is available. Updating restarts Canopy and ends running commands.`,
      )
      .waitFor();
  const button = (page: Page, name: string) =>
    banner(page).getByRole("button", { name, exact: true });
  const desk = (page: Page, method: string, value?: string | null) =>
    page.evaluate(
      ([method, value]) =>
        (
          window.canopyDesk[method as keyof Window["canopyDesk"]] as (
            value: unknown,
          ) => unknown
        )(value),
      [method, value],
    );
  // The wait ends when the check that six hours bring has run.
  const sixHours = async (page: Page) => {
    const before = (await desk(page, "checks")) as number;
    await page.clock.fastForward("06:00:00");
    await page.waitForFunction(
      (before) => window.canopyDesk.checks() > before,
      before,
    );
  };
  const capture = (page: Page, state: string) =>
    page.screenshot({ path: join(evidence, `browser-${state}.png`) });
  const forget = (page: Page) =>
    page.evaluate(() => localStorage.removeItem("canopy.update.skipped.v1"));

  // Nothing newer: no banner, and a check that fails says nothing.
  const first = await open(undefined, true);
  await forget(first);
  assert.equal(await banner(first).count(), 0);
  await desk(first, "offline");
  await sixHours(first);
  assert.equal(await banner(first).count(), 0);
  assert.equal(await first.getByRole("alert").count(), 0);

  // A release appears while the window is open. The next check offers it.
  await desk(first, "release", "9.1.0");
  await sixHours(first);
  await offered(first, "9.1.0");

  // Later hides this version and gives the keys back to the terminal.
  await button(first, "Later").click();
  await banner(first).waitFor({ state: "detached" });
  await focused(first);
  await sixHours(first);
  assert.equal(await banner(first).count(), 0);
  await desk(first, "release", "9.2.0");
  await sixHours(first);
  await offered(first, "9.2.0");
  assert.deepEqual(await desk(first, "installs"), []);
  await first.close();

  // Skip is kept: a new window does not offer that version again, and a
  // second open window drops it too.
  const second = await open("9.2.0");
  const other = await open("9.2.0");
  await offered(second, "9.2.0");
  await offered(other, "9.2.0");
  await button(second, "Skip this version").click();
  await banner(second).waitFor({ state: "detached" });
  await banner(other).waitFor({ state: "detached" });
  await other.close();
  await second.reload();
  await focused(second);
  assert.equal(await banner(second).count(), 0);
  await second.close();

  // The release after the skipped one is offered. An install that fails says
  // why, stays through later checks, and can be tried again.
  const third = await open("9.3.0", true);
  await offered(third, "9.3.0");
  await capture(third, "update-dark");
  const settings = "canopy.settings.v1";
  await third.evaluate(
    (key: string) =>
      localStorage.setItem(key, JSON.stringify({ theme: "light" })),
    settings,
  );
  await third.reload();
  await offered(third, "9.3.0");
  await capture(third, "update-light");
  await third.evaluate((key) => localStorage.removeItem(key), settings);
  await desk(third, "refuseInstall", "Workspace save failed");
  await button(third, "Update and restart").click();
  const failure = banner(third).getByRole("alert");
  await failure
    .filter({
      hasText: "Could not update to Canopy 9.3.0. Workspace save failed",
    })
    .waitFor();
  await sixHours(third);
  await failure.waitFor();
  await desk(third, "refuseInstall", null);
  await button(third, "Try again").click();
  await banner(third)
    .getByText("Installing Canopy 9.3.0. Canopy restarts when it finishes.")
    .waitFor();
  assert.equal(await banner(third).getByRole("button").count(), 0);
  assert.deepEqual(await desk(third, "installs"), ["9.3.0", "9.3.0"]);
  await forget(third);
  await third.close();
  console.log("Browser passed the update banner: later, skip and install");
}
