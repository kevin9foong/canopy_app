import assert from "node:assert/strict";

const svg = (width, height) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
  `<rect width="${width / 2}" height="${height / 2}" fill="#d5573b"/>` +
  `<rect x="${width / 2}" y="${height / 2}" width="${width / 2}" height="${height / 2}" fill="#3b82d5"/></svg>`;

const wide = [
  "flowchart LR",
  "  A[Collect the input] --> B[Check each record] --> C[Store the result]",
  "  C --> D[Write the report] --> E[Send the message] --> F[Close the job]",
];

// A picture in Preview can fill the window, to be zoomed and moved around.
export async function enlarge(page, origin, capture) {
  const preview = page.getByRole("dialog", { name: /^Preview/ });
  const viewer = page.locator("dialog.picture-viewer");
  const stage = viewer.getByRole("region", { name: "Picture" });
  const picture = stage.locator("img");
  const actual = viewer.getByRole("button", { name: "Actual size" });
  const button = (name) => viewer.getByRole("button", { name, exact: true });
  const size = page.viewportSize();
  const percent = async () => Number((await actual.innerText()).slice(0, -1));
  const box = () => picture.boundingBox();
  const scroll = () =>
    stage.evaluate((node) => [node.scrollLeft, node.scrollTop]);
  const room = () => stage.boundingBox();
  // The picture touches two sides of the stage and passes neither.
  const fills = async () => {
    const [inner, outer] = [await box(), await room()];
    assert.ok(inner.width <= outer.width && inner.height <= outer.height);
    assert.ok(
      outer.width - inner.width < 2 || outer.height - inner.height < 2,
      `${inner.width}x${inner.height} in ${outer.width}x${outer.height}`,
    );
  };
  const near = (found, wanted, slack, what) =>
    assert.ok(
      Math.abs(found - wanted) <= slack,
      `${what}: ${found} for ${wanted}`,
    );
  const shut = async () => {
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "detached" });
    // Preview stays, and has the keyboard.
    assert.equal(await preview.count(), 1);
    assert.ok(
      await page.evaluate(
        () => !!document.activeElement.closest("dialog.preview"),
      ),
      "the keyboard is in Preview",
    );
  };

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  const terminal = page.locator(
    '[data-pane="1"][data-focused=true] textarea:focus',
  );
  await terminal.waitFor({ state: "attached" });
  const show = async (lines) => {
    // The old text goes first: it can end in the same line as the new one.
    await page.evaluate(() => {
      window.canopyFixture.reset("");
      window.canopyFixture.advance(25);
    });
    await page.waitForFunction(
      () => !document.querySelector(".xterm-rows").textContent.trim(),
    );
    await page.evaluate(
      (text) => {
        window.canopyFixture.reset(text);
        window.canopyFixture.advance(25);
      },
      lines.join("\r\n") + "\r\n",
    );
    await page
      .locator(".xterm-rows")
      .filter({ hasText: lines.at(-1) })
      .waitFor();
    await page.keyboard.press("Meta+a");
    await page.keyboard.press("Meta+Shift+R");
    await preview.waitFor();
  };

  // A diagram opens from its button and from the drawing.
  await show(wide);
  const drawing = preview.locator(".md-diagram img");
  await drawing.waitFor();
  await preview.getByRole("button", { name: "Enlarge" }).click();
  await viewer.waitFor();
  assert.equal(await viewer.locator("h2").innerText(), "flowchart diagram");
  assert.ok(await stage.evaluate((node) => node === document.activeElement));
  await fills();
  assert.ok((await box()).width > (await drawing.boundingBox()).width * 1.2);
  if (capture) {
    // Both dialogs fade in. The capture is of the end of that.
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map(({ finished }) => finished)),
    );
    await capture("enlarge");
  }
  await shut();
  // A double click on the drawing opens it, and it still fits.
  await drawing.dblclick();
  await viewer.waitFor();
  await fills();

  // Fit follows the window.
  const before = await percent();
  await page.setViewportSize({ ...size, width: size.width - 300 });
  await page.waitForFunction(
    (before) =>
      parseInt(document.querySelector(".picture-scale").textContent) < before,
    before,
  );
  await fills();
  await page.setViewportSize(size);
  await page.waitForFunction(
    (before) =>
      parseInt(document.querySelector(".picture-scale").textContent) === before,
    before,
  );

  // Command+W closes the viewer alone, as Esc does.
  await page.keyboard.press("Meta+w");
  await viewer.waitFor({ state: "detached" });
  assert.equal(await preview.count(), 1);
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  // An image of a document is a button. One in a link opens the link.
  await page.evaluate(
    ([big, small]) => {
      window.canopyDesk.file("art/big.svg", big);
      window.canopyDesk.file("art/small.svg", small);
      window.canopyDesk.file("art/next.md", "# Next page\n");
    },
    [svg(1200, 600), svg(80, 40)],
  );
  await show([
    "![Big chart](art/big.svg)",
    "",
    "[![Linked](art/small.svg)](art/next.md)",
  ]);
  const linked = preview.getByRole("img", { name: "Linked" });
  const chart = preview.getByRole("button", { name: "Enlarge Big chart" });
  await chart.waitFor();
  await linked.waitFor();
  assert.equal(
    await preview.getByRole("button", { name: "Enlarge Linked" }).count(),
    0,
  );
  await linked.click();
  await preview.getByRole("heading", { name: "Next page" }).waitFor();
  assert.equal(await viewer.count(), 0);
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  await show(["![Big chart](art/big.svg)"]);
  // An image opens after it has loaded, which gives it a size.
  await chart
    .locator("img")
    .evaluate((img) => img.decode().then(() => img.complete));
  await chart.focus();
  await page.keyboard.press("Enter");
  await viewer.waitFor();
  assert.equal(await viewer.locator("h2").innerText(), "Big chart");
  await fills();
  await shut();
  assert.ok(await chart.evaluate((node) => node === document.activeElement));

  // Buttons and keys zoom in steps, to 100% and back to fit.
  await chart.click();
  await viewer.waitFor();
  const fit = await percent();
  near(fit, ((await box()).width / 1200) * 100, 1, "percentage of fit");
  await button("Zoom in").click();
  near(await percent(), fit * 1.25, 1, "a step in");
  await button("Zoom out").click();
  near(await percent(), fit, 1, "a step out");
  await actual.click();
  assert.equal(await percent(), 100);
  assert.equal((await box()).width, 1200);
  await button("Fit").click();
  assert.equal(await percent(), fit);
  for (const [key, wanted] of [
    ["+", fit * 1.25],
    ["-", fit],
    ["=", fit * 1.25],
    ["0", fit],
    ["1", 100],
    ["Meta+0", fit],
    ["Meta+=", fit * 1.25],
    ["Control+-", fit],
  ]) {
    await page.keyboard.press(key);
    near(await percent(), wanted, 1, key);
  }
  // The least and the most end the buttons. The keys still work then.
  await button("Zoom in").focus();
  for (let step = 0; step < 20; step++) await page.keyboard.press("+");
  assert.equal(await percent(), 800);
  assert.ok(await button("Zoom in").isDisabled());
  for (let step = 0; step < 20; step++) await page.keyboard.press("-");
  assert.equal(await percent(), 25);
  assert.ok(await button("Zoom out").isDisabled());
  await button("Zoom in").click();

  // A large picture can be scrolled to its top left corner.
  await page.keyboard.press("1");
  for (let step = 0; step < 3; step++) await page.keyboard.press("+");
  await stage.evaluate((node) => node.scrollTo(0, 0));
  let [inner, outer] = [await box(), await room()];
  near(inner.x, outer.x, 1, "left");
  near(inner.y, outer.y, 1, "top");

  // Ctrl and the wheel keep the point under the pointer still.
  await stage.evaluate((node) => node.scrollTo(600, 300));
  const at = { x: outer.x + 200, y: outer.y + 150 };
  const under = async () => {
    const { x, y, width, height } = await box();
    return [(at.x - x) / width, (at.y - y) / height, width];
  };
  await page.mouse.move(at.x, at.y);
  const [left, top, width] = await under();
  await page.keyboard.down("Control");
  for (const delta of [-20, -20, -20, 10]) await page.mouse.wheel(0, delta);
  await page.keyboard.up("Control");
  await page.waitForFunction(
    (width) =>
      document.querySelector(".picture-stage img").getBoundingClientRect()
        .width >
      width * 1.4,
    width,
  );
  const [leftAfter, topAfter, grown] = await under();
  near(leftAfter * grown, left * grown, 3, "across under the pointer");
  near(topAfter * (grown / 2), top * (grown / 2), 3, "down under the pointer");

  // WebKit on macOS reports a pinch as gestures. Chrome has none, so these
  // are made here: their scale counts from the start of the pinch.
  const pinched = await percent();
  const [pinchLeft, , pinchWidth] = await under();
  await stage.evaluate((node, { x, y }) => {
    for (const [type, scale] of [
      ["gesturestart", 1],
      ["gesturechange", 0.9],
      ["gesturechange", 0.8],
      ["gestureend", 0.8],
    ])
      node.dispatchEvent(
        Object.assign(new Event(type, { cancelable: true }), {
          scale,
          clientX: x,
          clientY: y,
        }),
      );
  }, at);
  near(await percent(), pinched * 0.8, 1, "pinch");
  near((await under())[0] * pinchWidth, pinchLeft * pinchWidth, 3, "pinch at");

  // A plain wheel scrolls, and a drag moves the picture with the pointer.
  let [x, y] = await scroll();
  const zoomed = await percent();
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(
    (y) => document.querySelector(".picture-stage").scrollTop > y,
    y,
  );
  assert.equal(await percent(), zoomed);
  [x, y] = await scroll();
  assert.equal(
    await stage.evaluate((node) => getComputedStyle(node).cursor),
    "grab",
  );
  await page.mouse.down();
  await page.mouse.move(at.x - 120, at.y - 80, { steps: 4 });
  assert.equal(
    await stage.evaluate((node) => getComputedStyle(node).cursor),
    "grabbing",
  );
  await page.mouse.up();
  const [movedX, movedY] = await scroll();
  near(movedX - x, 120, 1, "drag across");
  near(movedY - y, 80, 1, "drag down");

  // A double click goes to fit, and from fit to 100% at the pointer.
  await page.mouse.dblclick(at.x, at.y);
  assert.equal(await percent(), fit);
  inner = await box();
  const spot = (at.x - inner.x) / inner.width;
  await page.mouse.dblclick(at.x, at.y);
  assert.equal(await percent(), 100);
  inner = await box();
  near((at.x - inner.x) / inner.width, spot, 0.01, "double click");
  await shut();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  // An image file opens from the header and from the image.
  await page.evaluate(
    (big) => {
      window.canopyFixture.output(
        "\r\n\x1b]8;;file:///photo.svg\x1b\\[Photo]\x1b]8;;\x1b\\ " +
          "\x1b]8;;file:///bad.png\x1b\\[Broken]\x1b]8;;\x1b\\\r\n",
      );
      window.canopyDesk.file("/photo.svg", big);
      window.canopyDesk.file("/bad.png", "<html>404</html>");
      window.canopyFixture.advance(25);
    },
    svg(1200, 600),
  );
  const follow = async (text) => {
    await page.locator(".xterm-rows").filter({ hasText: text }).waitFor();
    const { x, y } = await page.evaluate((text) => {
      const rows = document.querySelector(".xterm-rows");
      const walker = document.createTreeWalker(rows, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const at = node.data.indexOf(text);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
    }, text);
    // The terminal looks for a link when the pointer moves over one.
    await page.mouse.move(x - 4, y);
    await page.mouse.move(x, y);
    await page.locator(".xterm-cursor-pointer").waitFor();
    await page.keyboard.down("Meta");
    await page.mouse.click(x, y);
    await page.keyboard.up("Meta");
    await preview.waitFor();
  };
  await follow("Photo");
  const image = preview.locator("img.preview-image");
  await image.waitFor();
  assert.equal(
    await image.evaluate((node) => getComputedStyle(node).cursor),
    "zoom-in",
  );
  for (const open of [
    () => preview.getByRole("button", { name: "Enlarge" }).click(),
    () => image.click(),
  ]) {
    await open();
    await viewer.waitFor();
    assert.equal(await viewer.locator("h2").innerText(), "photo.svg");
    await fills();
    await shut();
  }
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });
  await page.mouse.move(40, 300);
  await follow("Broken");
  await preview.getByRole("alert").waitFor();
  assert.ok(
    await preview.getByRole("button", { name: "Enlarge" }).isDisabled(),
  );
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  console.log("Browser passed enlarging, zooming and moving pictures");
}
