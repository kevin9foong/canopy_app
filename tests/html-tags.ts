import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A document shows the tags that people write in Markdown for GitHub, and the
// alerts. An agent wrote the file, so no tag may run, style or load anything.
export async function htmlTags(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const dialog = page.getByRole("dialog", { name: /^Preview/ });
  const body = dialog.getByRole("region", { name: "Preview content" });
  const text = `<h1 align="center">Export service</h1>

<p align="center">
  <img src="shot.svg" width="120" alt="The result page"
       onload="window.pwned = 1" onerror="window.pwned = 1" style="position: fixed">
</p>

Press <kbd>Ctrl</kbd>+<kbd>C</kbd>.<br>Then <b onclick="window.pwned = 1">wait</b>.

<details open ontoggle="window.pwned = 1">
<summary>More about __init__.py</summary>

1. Read it

</details>

> [!WARNING]
> The worker has a limit of **2 GB**.

<img src="https://example.com/a.png" alt="From the web">

<a href="plan.md">The plan</a> and <a href="javascript:window.pwned=1">a script</a>

Use a <div> here.

<script>
window.pwned = 1;
</script>

<div style="position: fixed">
<iframe src="https://example.com"></iframe>
</div>
`;
  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await page
    .locator('[data-pane="1"][data-focused=true] textarea:focus')
    .waitFor({ state: "attached" });
  await page.evaluate((text) => {
    window.canopyDesk.file("docs/README.md", text);
    window.canopyDesk.file("docs/plan.md", "# The plan\n");
    window.canopyDesk.file(
      "docs/shot.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="640" height="320" fill="teal"/><script>window.pwned = 1</script></svg>',
    );
    window.canopyFixture.reset("docs/README.md\r\n");
    window.canopyFixture.advance(25);
  }, text);
  const path = page.locator(".xterm-rows > div").first();
  await path.filter({ hasText: "README" }).waitFor();
  const { x, y, height } = (await path.boundingBox())!;
  await page.mouse.move(x + 30, y + height / 2);
  await page.mouse.move(x + 36, y + height / 2);
  await page.locator(".xterm-cursor-pointer").waitFor();
  await page.keyboard.down("Meta");
  await page.mouse.click(x + 36, y + height / 2);
  await page.keyboard.up("Meta");

  await dialog.getByRole("heading", { name: "Export service" }).waitFor();
  const image = body.getByRole("img", { name: "The result page" });
  await image.waitFor();
  assert.deepEqual(
    await image.evaluate((image) => [
      (image as HTMLImageElement).src.slice(0, 5),
      (image as HTMLImageElement).width,
      getComputedStyle(image).position,
    ]),
    ["blob:", 120, "static"],
  );
  assert.deepEqual(await body.locator("kbd").allInnerTexts(), ["Ctrl", "C"]);
  await body.getByText("More about __init__.py", { exact: true }).waitFor();
  assert.deepEqual(await body.locator("li").allInnerTexts(), ["Read it"]);
  assert.equal(
    (await body.locator("blockquote").innerText()).replace(/\s+/g, " "),
    "Warning The worker has a limit of 2 GB.",
  );
  if (capture) await capture("html-tags");

  // The web address is not read, as for an image of Markdown.
  await body.getByText("Image: From the web").waitFor();
  assert.equal(await body.locator("img").count(), 1);
  assert.equal(await body.getByRole("link", { name: "a script" }).count(), 0);
  // What is no part of the short list stays as it was written.
  await body.getByText("Use a <div> here.", { exact: true }).waitFor();
  await body.getByText("window.pwned = 1;").waitFor();
  await body.getByText('<iframe src="https://example.com">').waitFor();
  assert.deepEqual(
    await body.evaluate((body) => [
      body.querySelectorAll("script, style, iframe").length,
      [...body.querySelectorAll("*")].filter((part) =>
        part.getAttributeNames().some((name: string) => name.startsWith("on")),
      ).length,
      [...body.querySelectorAll("*")].filter(
        (part) => getComputedStyle(part).position === "fixed",
      ).length,
    ]),
    [0, 0, 0],
  );
  await body.getByText("wait", { exact: true }).click();
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  await body.getByRole("link", { name: "The plan" }).click();
  await dialog.getByRole("heading", { name: "The plan" }).waitFor();
  console.log("Browser passed the HTML tags and alerts of a document");
}
