import assert from "node:assert/strict";

// The Find key of the app looks for a word in the document that Preview
// shows, with the bar and the keys of Find in the terminal.
export async function documentFind(page, origin, capture) {
  const dialog = page.getByRole("dialog", { name: "Preview" });
  const body = dialog.getByRole("region", { name: "Preview content" });
  const field = dialog.getByLabel("Find in document");
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  const press = (keys) => page.keyboard.press(keys);
  const fill = Array.from({ length: 12 }, (_, at) => `Row ${at}.\r\n`);
  const text = [
    "# The first needle",
    "",
    ...fill,
    "A nee**dle** in two parts, and one that goes over the end of a",
    "line: a long",
    "needle.",
    "",
    ...fill,
    "```sh",
    "echo " + "wide ".repeat(40) + "needle",
    "```",
    "",
    ...fill,
    "| Name | Word |",
    "| --- | --- |",
    "| Last | Needle |",
    "",
    ...fill,
  ].join("\r\n");
  // The count of the bar, the words around the current match, and that a
  // person can see the match: inside the document and not under the bar.
  const at = async (count, around) => {
    const read = () =>
      page.evaluate(() => {
        const dialog = document.querySelector("dialog.preview");
        const bar = dialog.querySelector(".terminal-find");
        const [match] = CSS.highlights.get("preview-current") ?? [];
        const seen = [bar.querySelector("span").textContent];
        if (!match) return seen;
        const { left, right, top, bottom } = match.getBoundingClientRect();
        const clear = [
          [left + 1, top + 2],
          [right - 1, bottom - 2],
        ].every(([x, y]) => {
          const part = match.startContainer.parentElement;
          const hit = document.elementFromPoint(x, y);
          return hit?.contains(part) || part.contains(hit);
        });
        const block =
          match.startContainer.parentElement.closest("h3, h4, p, pre, td");
        return [...seen, clear, block.textContent.replace(/\s+/g, " ").trim()];
      });
    let seen;
    for (let n = 0; n < 60; n++) {
      seen = await read();
      if (seen[0] === count && seen[1] !== false && !around) return;
      if (seen[0] === count && seen[1] && seen[2]?.endsWith(around)) return;
      await page.waitForTimeout(50);
    }
    assert.deepEqual(seen, [count, true, around]);
  };
  const open = async (query, chord) => {
    await page.goto(origin + "/index.html" + query + "#tabs");
    await page.reload();
    await page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
    await page.evaluate((text) => {
      window.canopyFixture.reset(text);
      window.canopyFixture.advance(25);
    }, text);
    await page.locator(".xterm-rows").filter({ hasText: "Row 11." }).waitFor();
    await press(query ? "Meta+a" : "Control+Shift+a");
    await press(chord);
    await dialog.waitFor();
  };

  const size = page.viewportSize();
  await page.setViewportSize({ width: 1120, height: 720 });
  await open("?platform=mac", "Meta+Shift+R");
  assert.equal(await field.isVisible(), false);
  await press("Meta+f");
  await field.waitFor();
  await page.keyboard.type("needle");
  // A document is read down: Enter goes to the next match, and the last one
  // leads to the first.
  await at("1 of 5", "The first needle");
  await press("Enter");
  const long =
    "A needle in two parts, and one that goes over the end of a line: a long needle.";
  await at("2 of 5", long);
  await press("Meta+g");
  await at("3 of 5", long);
  await button("Next match").click();
  await at("4 of 5", "wide needle");
  await capture("document-find");
  await press("Enter");
  await at("5 of 5", "Needle");
  await press("Enter");
  await at("1 of 5", "The first needle");
  await press("Shift+Enter");
  await at("5 of 5", "Needle");
  await press("Meta+Shift+g");
  await at("4 of 5", "wide needle");
  await button("Previous match").click();
  await at("3 of 5", long);

  // A capital letter asks for the same case.
  await field.fill("Needle");
  await at("1 of 1", "Needle");
  // The words of the page around the document are not in it.
  await field.fill("copy");
  await at("No matches");

  // The search starts where the person reads.
  await press("Escape");
  await body.evaluate((body) => (body.scrollTop = body.scrollHeight));
  await press("Meta+f");
  await field.fill("row 3.");
  await at("4 of 4", "Row 3.");

  // The copy key takes the match. This never reaches the clipboard of the
  // computer.
  await field.evaluate((field) => field.setSelectionRange(6, 6));
  assert.equal(
    await page.evaluate(() => {
      const event = new ClipboardEvent("copy", {
        clipboardData: new DataTransfer(),
        bubbles: true,
        cancelable: true,
      });
      document.activeElement.dispatchEvent(event);
      return event.clipboardData.getData("text/plain");
    }),
    "Row 3.",
  );

  // Escape closes Find, and leaves the document at the match. The next one
  // closes the document.
  const top = await body.evaluate((body) => body.scrollTop);
  await press("Escape");
  await field.waitFor({ state: "hidden" });
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await body.evaluate((body) => body.scrollTop), top);
  assert.equal(
    await body.evaluate((body) => body === document.activeElement),
    true,
  );
  assert.equal(
    await page.evaluate(() => CSS.highlights.has("preview-match")),
    false,
  );
  // A click on the document closes Find too.
  await press("Meta+f");
  await field.waitFor();
  await body.click({ position: { x: 40, y: 200 } });
  await field.waitFor({ state: "hidden" });
  await press("Escape");
  await dialog.waitFor({ state: "detached" });

  await open("", "Control+Shift+R");
  await press("Control+Shift+f");
  await field.fill("needle");
  await at("1 of 5", "The first needle");
  await button("Close find").click();
  await field.waitFor({ state: "hidden" });
  assert.equal(await dialog.isVisible(), true);
  await press("Escape");
  await dialog.waitFor({ state: "detached" });
  if (size) await page.setViewportSize(size);
  console.log("Browser passed Find in a document");
}
