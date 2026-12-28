import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A file dropped on a pane types its path there, quoted for the shell, and
// that pane takes the keyboard.
export async function drop(page: Page, origin: string) {
  const press = (keys: string) => page.keyboard.press(keys);
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const typed = (id: number) =>
    page.evaluate((id) => window.canopyDesk.typed(id), id);
  const centre = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    return [box!.x + box!.width / 2, box!.y + box!.height / 2];
  };
  const dropAt = (paths: string[], [x, y]: number[]) =>
    page.evaluate(([paths, x, y]) => window.canopyDesk.drop(paths, x, y), [
      paths,
      x,
      y,
    ] as const);
  const settled = (id: number, text: string) =>
    page.waitForFunction(([id, text]) => window.canopyDesk.typed(id) === text, [
      id,
      text,
    ] as const);

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await focused(1);
  await press("Meta+d");
  await focused(2);

  // On the pane that does not have the keyboard: the paths go there, and
  // so does the keyboard.
  await dropAt(
    ["/tmp/My Shots/a b (1).png", "/tmp/it's.md"],
    await centre('[data-pane="1"]'),
  );
  const first = "/tmp/My\\ Shots/a\\ b\\ \\(1\\).png /tmp/it\\'s.md ";
  await settled(1, first);
  await focused(1);
  assert.equal(await typed(2), "");

  // Outside every pane, such as on the footer: to the pane with the keyboard.
  await dropAt(["/tmp/plain.txt"], await centre(".workspace footer"));
  await settled(1, first + "/tmp/plain.txt ");
  await focused(1);

  // A dialog is not a terminal. A drop while one is open types nothing.
  await press("Meta+Comma");
  await page.getByRole("dialog", { name: "Settings" }).waitFor();
  await dropAt(["/tmp/ignored.txt"], await centre('[data-pane="2"]'));
  await press("Escape");
  await focused(1);
  await dropAt(["/tmp/last.txt"], await centre('[data-pane="2"]'));
  await settled(2, "/tmp/last.txt ");
  await focused(2);
  assert.equal(await typed(1), first + "/tmp/plain.txt ");

  // Windows quotes a path that has a space.
  await page.goto(origin + "/index.html#tabs");
  await page.reload();
  await focused(1);
  await dropAt(
    ["C:\\Users\\me\\My Docs\\a.png", "C:\\tmp\\b.png"],
    await centre('[data-pane="1"]'),
  );
  await settled(1, '"C:\\Users\\me\\My Docs\\a.png" C:\\tmp\\b.png ');
  console.log("Browser passed dropped files typed into the pane under them");
}
