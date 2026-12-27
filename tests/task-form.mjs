import assert from "node:assert/strict";

// A person writes a task for an agent on macOS: they paste images into the
// prompt and choose the folder from the project or with the system picker.
export async function taskForm(page, origin, capture) {
  await page.setViewportSize({ width: 1120, height: 860 });
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name) => tasks.getByRole("complementary", { name });
  const button = (name, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await tasks.locator('[data-task="1"]').waitFor();
  await button("New task").click();

  const form = panel("New task");
  const prompt = form.getByLabel("What should the agent do?");
  const thumbs = form.getByRole("list", { name: "Images" }).locator("img");
  const folder = form.getByLabel("Folder");
  // A paste of `draw`, a picture of this size, beside these texts. Resolves
  // to true when the page left the paste to the browser.
  const paste = (width, height, type = "image/png", texts = {}) =>
    prompt.evaluate(
      async (node, { width, height, type, texts }) => {
        const canvas = document.createElement("canvas");
        Object.assign(canvas, { width, height });
        const context = canvas.getContext("2d");
        context.fillStyle = "#ff8c00";
        context.fillRect(0, 0, width, height / 2);
        context.fillStyle = "#00a0a0";
        context.fillRect(0, height / 2, width, height / 2);
        const blob = await new Promise((done) => canvas.toBlob(done));
        const data = new DataTransfer();
        data.items.add(new File([blob], "image", { type }));
        for (const [kind, text] of Object.entries(texts))
          data.setData(kind, text);
        return node.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { width, height, type, texts },
    );
  const drawn = (count) =>
    page.waitForFunction((count) => {
      const images = [...document.querySelectorAll(".side .task-images img")];
      return images.length === count && images.every((i) => i.naturalWidth);
    }, count);

  // The folder of the terminal in use comes first, not the first folder.
  assert.equal(await folder.inputValue(), "/work/site");
  await prompt.fill("Make the page look like this");

  // An image goes to the task and not to the text. A large one gets smaller,
  // and one of a type that no agent takes becomes a PNG.
  assert.equal(await paste(300, 200), false);
  await drawn(1);
  await paste(4000, 1000);
  await drawn(2);
  await paste(40, 40, "image/bmp");
  await drawn(3);
  assert.equal(await prompt.inputValue(), "Make the page look like this");
  // Formatted text comes with a picture of it. The text is what counts.
  const formatted = { "text/plain": "a", "text/html": "<b>a</b>" };
  assert.equal(await paste(9, 9, "image/png", formatted), true);
  await capture("task-form");
  await button("Remove image 1", form).click();
  await drawn(2);

  // The list and the picker fill the field, and a path can still be typed.
  await form.getByLabel("From this project").selectOption("/work/canopy");
  assert.equal(await folder.inputValue(), "/work/canopy");
  await button("Choose…", form).click();
  assert.equal(await folder.inputValue(), "/work/canopy");
  await page.evaluate(() => (window.agents.picks = ["/work/other"]));
  await button("Choose…", form).click();
  await page.waitForFunction(
    () => document.querySelector("#task-cwd").value === "/work/other",
  );

  // A command takes no image. The images wait for an agent.
  await form.getByText("Command", { exact: true }).click();
  assert.equal(await thumbs.count(), 0);
  await form.getByLabel("Which command should run?").evaluate((node) => {
    const data = new DataTransfer();
    data.items.add(new File(["x"], "image", { type: "image/png" }));
    node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
    );
  });
  await form.getByText("A command cannot use an image.").waitFor();
  await form.getByText("Codex", { exact: true }).click();
  await drawn(2);
  await button("Save task", form).click();

  // The saved task shows its images, and editing keeps them.
  await panel("Make the page look like this").waitFor();
  await drawn(2);
  const saved = await page.evaluate(async () => {
    const { images, cwd } = window.agents.saved(7);
    return { cwd, images: await Promise.all(images.map(window.agents.image)) };
  });
  assert.deepEqual(saved, {
    cwd: "/work/other",
    images: ["image/png 2000x500", "image/png 40x40"],
  });
  await button("Edit", panel("Make the page look like this")).click();
  await drawn(2);
  await button("Save task", panel("Edit task")).click();
  await panel("Make the page look like this").waitFor();
  await drawn(2);
  console.log("Browser passed the task form: images and the folder");
}
