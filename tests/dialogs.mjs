import assert from "node:assert/strict";

// Each dialog that a person reads has one header: the same title and the
// same Close button with its key, on the same fill and inside the same line,
// in both palettes.
export async function dialogs(page, origin) {
  const button = (name) => page.getByRole("button", { name }).first();
  const openers = [
    ["Keyboard shortcuts", () => page.keyboard.press("Meta+Slash")],
    ["Settings", () => page.keyboard.press("Meta+Comma")],
    ["Preview", () => page.keyboard.press("Meta+Shift+R")],
    ["Task board", () => page.keyboard.press("Meta+Shift+B")],
    ["Dependency graph", () => button("Dependency graph").click()],
    ["Task evidence", () => button("Details").click()],
    ["Morning report", () => button("Morning report").click()],
    ["Queue preview", () => button(/^Queue \(/).click()],
  ];
  // The computed styles of the title and of Close in the dialog on top.
  const header = () =>
    page.evaluate(() => {
      const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
      const style = (node, names) => {
        const computed = getComputedStyle(node);
        return names.map((name) => computed[name]).join(" | ");
      };
      const title = dialog.querySelector("h2.dialog-title");
      const close = dialog.querySelector("button.dialog-close");
      const box = ["padding", "border", "borderRadius", "backgroundColor"];
      // The fill behind the title: its own, or that of the box around it.
      let band = title;
      while (getComputedStyle(band).backgroundColor === "rgba(0, 0, 0, 0)")
        band = band.parentElement;
      return {
        surface: style(band, ["backgroundColor"]),
        edge: style(dialog, ["borderTopColor", "borderTopWidth"]),
        title: style(title, ["fontSize", "fontWeight", "lineHeight", "color"]),
        close: style(close, [...box, "color", "fontSize", "minHeight"]),
        key: style(close.querySelector("kbd"), [...box, "color", "fontSize"]),
        label: close.textContent.trim().replace(/\s+/g, " "),
      };
    });
  const seen = [];
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (theme) =>
        localStorage.setItem("canopy.settings.v1", JSON.stringify({ theme })),
      theme,
    );
    await page.goto(origin + "/index.html?platform=mac#overnight");
    await page.reload();
    await page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
    const first = [];
    for (const [name, open] of openers) {
      await open();
      const dialog = page.getByRole("dialog", { name });
      await dialog.waitFor();
      // The board fills the window. Its dialogs open on top of it.
      if (name === "Task board") continue;
      const found = { name, ...(await header()) };
      first.push(found);
      assert.equal(found.label, "Close Esc", name);
      const { name: _, ...shared } = found;
      const { name: __, ...expected } = first[0];
      assert.deepEqual(shared, expected, `${name} in the ${theme} palette`);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    }
    seen.push(first[0]);
  }
  // The palettes differ in colour only.
  assert.notEqual(seen[0].title, seen[1].title);
  await page.evaluate(() => localStorage.removeItem("canopy.settings.v1"));
  console.log("Browser passed one title and one Close button in every dialog");
}
