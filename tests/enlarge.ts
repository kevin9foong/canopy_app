import type { Page } from "playwright-core";
import assert from "node:assert/strict";

const svg = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
  `<rect width="${width / 2}" height="${height / 2}" fill="#d5573b"/>` +
  `<rect x="${width / 2}" y="${height / 2}" width="${width / 2}" height="${height / 2}" fill="#3b82d5"/></svg>`;

const wide = [
  "flowchart LR",
  "  A[Collect the input] --> B[Check each record] --> C[Store the result]",
  "  C --> D[Write the report] --> E[Send the message] --> F[Close the job]",
];

// A picture in Preview can fill the window, to be zoomed and moved around.
export async function enlarge(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const preview = page.getByRole("dialog", { name: /^Preview/ });
  const viewer = page.locator("dialog.picture-viewer");
  const stage = viewer.getByRole("region", { name: "Picture" });
  const picture = stage.locator("img");
  const zoom = page.locator(".zoom-scale").last();
  const button = (name: string) =>
    viewer.getByRole("button", { name, exact: true });
  // A dialog narrower than the window leaves room to enlarge a drawing.
  const found = page.viewportSize()!;
  const size = { width: 1120, height: 720 };
  await page.setViewportSize(size);
  const percent = async () => Number((await zoom.innerText()).slice(0, -1));
  const box = () => picture.boundingBox();
  const scroll = () =>
    stage.evaluate((node) => [node.scrollLeft, node.scrollTop]);
  const room = () => stage.boundingBox();
  // The picture has a margin of 16 on two sides, and at least that on all.
  const fills = async (stage = room, picture = box) => {
    const [inner, outer] = [await picture(), await stage()];
    const [across, down] = [
      outer!.width - inner!.width,
      outer!.height - inner!.height,
    ];
    assert.ok(across >= 32 && down >= 32, `${across} and ${down} left`);
    assert.ok(across < 34 || down < 34, `${across} and ${down} left`);
  };
  const near = (found: number, wanted: number, slack: number, what: string) =>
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
        () =>
          !!document.activeElement!.closest(
            "dialog.preview:not(.picture-viewer)",
          ),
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
  const show = async (lines: string[]) => {
    // The old text goes first: it can end in the same line as the new one.
    await page.evaluate(() => {
      window.canopyFixture.reset("");
      window.canopyFixture.advance(25);
    });
    await page.waitForFunction(
      () => !document.querySelector(".xterm-rows")!.textContent.trim(),
    );
    await page.evaluate(
      (text: string) => {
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

  // Preview of one diagram is the viewer: there is no second dialog to open.
  await show(wide);
  const alone = preview.getByRole("region", { name: "Preview content" });
  const ready = () =>
    page.waitForFunction(
      () =>
        (
          [...document.querySelectorAll(".picture-stage img")].at(
            -1,
          ) as HTMLElement
        )?.style.width,
    );
  await alone.locator("img").waitFor();
  await ready();
  const fitted = () =>
    fills(
      () => alone.boundingBox(),
      () => alone.locator("img").boundingBox(),
    );
  await fitted();
  assert.equal(
    await preview.getByRole("button", { name: "Enlarge" }).count(),
    0,
  );
  assert.ok(await alone.evaluate((node) => node === document.activeElement));
  if (capture) {
    // The dialog fades in. The capture is of the end of that.
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map(({ finished }) => finished)),
    );
    await capture("enlarge");
  }
  // Fit follows the window.
  const before = await percent();
  const says = (test: string) =>
    page.waitForFunction(
      ([before, smaller]) => {
        const now = parseInt(
          document.querySelector(".zoom-scale")!.textContent,
        );
        return smaller ? now < before : now === before;
      },
      [before, test === "smaller"] as const,
    );
  await page.setViewportSize({ ...size, width: size.width - 300 });
  await says("smaller");
  await fitted();
  await page.setViewportSize(size);
  await says("the same");
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  // A diagram in a document opens from its button and from the drawing.
  const steps = [
    "flowchart TD",
    "  A[Collect] --> B[Check] --> C[Store] --> D[Report] --> E[Close]",
  ];
  await show(["# Plan", "", "```mermaid", ...steps, "```", "", "The end"]);
  const drawing = preview.locator(".md-diagram img");
  await drawing.waitFor();
  await preview.getByRole("button", { name: "Enlarge" }).click();
  await viewer.waitFor();
  await ready();
  // The heading above it tells it from the others of the document.
  assert.equal(await viewer.locator("h2").innerText(), "Plan · Flowchart");
  assert.ok(await stage.evaluate((node) => node === document.activeElement));
  await fills();
  assert.ok((await box())!.width > (await drawing.boundingBox())!.width * 1.2);
  await shut();
  // A double click on the drawing opens it, and it still fits.
  await drawing.dblclick();
  await viewer.waitFor();
  await ready();
  await fills();
  // Nothing in the document gives the dialog a scroll of its own, which would
  // take Copy and Close out of view when Tab reaches a button below.
  assert.equal(
    await preview.first().evaluate((node) => {
      node.scrollTop = 500;
      return node.scrollTop;
    }),
    0,
  );
  // Command+W closes the viewer alone, as Esc does.
  await page.keyboard.press("Meta+w");
  await viewer.waitFor({ state: "detached" });
  assert.equal(await preview.count(), 1);
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  // A drawing that is higher than the window opens larger than it is in the
  // document, at its top. The percentage then goes to the whole of it.
  await page.setViewportSize({ width: 640, height: 480 });
  await show(["# Steps", "", "```mermaid", ...steps, "```", "", "The end"]);
  await drawing.waitFor();
  const inDocument = (await drawing.boundingBox())!.width;
  await drawing.click();
  await viewer.waitFor();
  await ready();
  const larger = await box();
  assert.ok(
    larger!.width > inDocument * 1.2,
    `${larger!.width} from ${inDocument}`,
  );
  const around = await room();
  near(larger!.y, around!.y, 1, "top of the drawing");
  await zoom.click();
  await fills();
  assert.ok((await box())!.width < inDocument);
  await shut();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });
  // A wide one opens where it starts: a chart that runs down at the middle,
  // and one that runs to the right at its left side.
  const tree = ["flowchart TD", "  A[Start] --> B & C & D & E & F & G & H & I"];
  for (const [chart, start] of [
    [tree, 0.5],
    [wide, 0],
  ] as const) {
    await show(["# Chart", "", "```mermaid", ...chart, "```", "", "The end"]);
    await drawing.waitFor();
    await drawing.click();
    await viewer.waitFor();
    await ready();
    const hidden = (await box())!.width - (await room())!.width;
    assert.ok(hidden > 100, `${hidden} px out of view`);
    near((await scroll())[0], hidden * start, 8, `start of ${chart[0]}`);
    await shut();
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "detached" });
    await terminal.waitFor({ state: "attached" });
  }
  await page.setViewportSize(size);

  // Parts of unequal size put the first box away from the middle.
  await show([
    "# Chart",
    "",
    "```mermaid",
    "flowchart TD",
    "  A[Start here] --> B[Read the plan]",
    ...Array.from(
      { length: 28 },
      (_, at) => `  C[Then] --> D${at}[Part ${at}]`,
    ),
    "```",
    "",
    "The end",
  ]);
  await drawing.waitFor();
  await preview.getByRole("button", { name: "Enlarge" }).click();
  await viewer.waitFor();
  await ready();
  const from = await page.evaluate(async () => {
    const stage = document.querySelector(".picture-viewer .picture-stage");
    const image = stage!.querySelector("img");
    // The box is where the first row of the drawing is not see-through first.
    const canvas = document.createElement("canvas");
    canvas.width = image!.width;
    canvas.height = 40;
    const context = canvas.getContext("2d");
    context!.drawImage(image!, 0, 0, image!.width, image!.height);
    const { data } = context!.getImageData(0, 30, image!.width, 1);
    const drawn = (x: number) => data[4 * x + 3] > 0;
    let start = 0;
    while (!drawn(start)) start++;
    let end = start;
    while (drawn(end)) end++;
    const { scrollLeft, clientWidth, scrollWidth } = stage!;
    return {
      box: [start, end],
      seen: [scrollLeft, scrollLeft + clientWidth],
      middle: scrollWidth / 2,
      room: clientWidth,
    };
  });
  assert.ok(
    from.box[0] >= from.seen[0] && from.box[1] <= from.seen[1],
    `the first box is at ${from.box}, and ${from.seen} is in view`,
  );
  assert.ok(
    Math.abs(from.box[0] - from.middle) > from.room / 2,
    "the first box is in the middle, which proves nothing",
  );
  await shut();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  // All of a long chart in the window has words too small to read. It opens at
  // its actual size, where it starts, on its own and from a document. The
  // percentage goes to the whole of it.
  const long = [
    "flowchart LR",
    ...Array.from(
      { length: 18 },
      (_, at) =>
        `  N${at}[Step ${at} of the work] --> N${at + 1}[Step ${at + 1}]`,
    ),
  ];
  const starts = async () => {
    await ready();
    assert.equal(await percent(), 100);
    assert.equal(
      await page
        .locator(".picture-stage")
        .last()
        .evaluate((node) => node.scrollLeft),
      0,
    );
    await zoom.click();
    assert.ok((await percent()) < 60);
  };
  await show(long);
  await alone.locator("img").waitFor();
  await starts();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });
  await show(["# Chart", "", "```mermaid", ...long, "```", "", "The end"]);
  await drawing.click();
  await viewer.waitFor();
  await starts();
  await shut();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  // A chart that is whole in the document, at almost its actual size, is whole
  // in the window too.
  await show([
    "# Chart",
    "",
    "```mermaid",
    "flowchart TD",
    "  A[Collect the input] --> B[Check each record of it]",
    "  B --> C[Store the result] --> D[Write the report]",
    "  D --> E[Send it to the owner] --> F[Close the job]",
    "```",
    "",
    "The end",
  ]);
  await drawing.click();
  await viewer.waitFor();
  await ready();
  await fills();
  const whole = await percent();
  assert.ok(whole >= 100 && whole < 125, `${whole}% shows all of it`);
  await shut();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  // A vector image that states no width, or a part of its room, has a size in
  // the document and in the window.
  await page.evaluate(() => {
    for (const [name, width] of [
      ["none", ""],
      ["part", 'width="100%"'],
    ])
      window.canopyDesk.file(
        `art/${name}.svg`,
        `<svg xmlns="http://www.w3.org/2000/svg" ${width} viewBox="0 0 500 300"><rect width="500" height="300" fill="#d5573b"/></svg>`,
      );
  });
  await show(["![No width](art/none.svg)", "", "![All of it](art/part.svg)"]);
  for (const name of ["No width", "All of it"]) {
    const image = preview.getByRole("img", { name });
    await image.waitFor();
    const { width, height } = (await image.boundingBox())!;
    assert.deepEqual([width, height], [500, 300], name);
  }
  await preview.getByRole("button", { name: "Enlarge No width" }).click();
  await viewer.waitFor();
  await ready();
  await fills();
  await shut();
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
  await preview.getByRole("button", { name: /^Close/ }).click();
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });

  await show(["![Big chart](art/big.svg)"]);
  await chart.focus();
  await page.keyboard.press("Enter");
  await viewer.waitFor();
  await ready();
  assert.equal(await viewer.locator("h2").innerText(), "Big chart");
  await fills();
  await shut();
  assert.ok(await chart.evaluate((node) => node === document.activeElement));

  // Buttons and keys zoom in steps, to 100% and back to fit.
  await chart.click();
  await viewer.waitFor();
  await ready();
  const fit = await percent();
  near(fit, ((await box())!.width / 1200) * 100, 1, "percentage of fit");
  await button("Zoom in").click();
  near(await percent(), fit * 1.25, 1, "a step in");
  await button("Zoom out").click();
  near(await percent(), fit, 1, "a step out");
  // The percentage goes between fit and 100%.
  await page.keyboard.press("0");
  await zoom.click();
  assert.equal(await percent(), 100);
  assert.equal((await box())!.width, 1200);
  await zoom.click();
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
  ] as const) {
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
  near(inner!.x, outer!.x, 1, "left");
  near(inner!.y, outer!.y, 1, "top");

  // Ctrl and the wheel keep the point under the pointer still. An engine can
  // join turns that come fast, so how far they zoom is not exact.
  await stage.evaluate((node) => node.scrollTo(600, 300));
  const at = { x: outer!.x + 200, y: outer!.y + 150 };
  const under = async () => {
    const { x, y, width, height } = (await box())!;
    return [(at.x - x) / width, (at.y - y) / height, width];
  };
  await page.mouse.move(at.x, at.y);
  const [left, top, width] = await under();
  await page.keyboard.down("Control");
  for (let turn = 0; turn < 3; turn++) await page.mouse.wheel(0, -20);
  await page.keyboard.up("Control");
  await page.waitForFunction(
    (width: number) =>
      document.querySelector(".picture-stage img")!.getBoundingClientRect()
        .width >
      width * 1.2,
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
    ] as const)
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
    (y: number) => document.querySelector(".picture-stage")!.scrollTop > y,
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
  const spot = (at.x - inner!.x) / inner!.width;
  await page.mouse.dblclick(at.x, at.y);
  assert.equal(await percent(), 100);
  inner = await box();
  near((at.x - inner!.x) / inner!.width, spot, 0.01, "double click");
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
  const follow = async (text: string) => {
    await page.locator(".xterm-rows").filter({ hasText: text }).waitFor();
    const { x, y } = (await page.evaluate((text) => {
      const rows = document.querySelector(".xterm-rows");
      const walker = document.createTreeWalker(rows!, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const at = (node as Text).data.indexOf(text);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
    }, text))!;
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
  await alone.locator("img").waitFor();
  await ready();
  await fitted();
  assert.equal(await preview.locator("h2 small").innerText(), "photo.svg");
  await zoom.click();
  assert.equal(await percent(), 100);
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await terminal.waitFor({ state: "attached" });
  await page.mouse.move(40, 300);
  await follow("Broken");
  await preview.getByRole("alert").waitFor();
  assert.equal(await zoom.count(), 0);
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });

  // The answer of a task is a document too. Esc closes the picture, and not
  // the panel or the page of tasks under it.
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  await terminal.waitFor({ state: "attached" });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  await tasks.getByRole("button", { name: "Run 5 tasks" }).click();
  await tasks.locator('[data-task="1"][data-phase="running"]').waitFor();
  await page.evaluate(
    (text: string) => window.agents.finish(1, "done", text),
    ["## Schema", "", "```mermaid", ...wide, "```"].join("\n"),
  );
  await tasks.locator('[data-task="1"][data-phase="done"]').waitFor();
  await tasks.locator('[data-task="1"] .step-card').click();
  const panel = tasks.getByRole("complementary");
  await panel.getByRole("button", { name: "Enlarge" }).click();
  await viewer.waitFor();
  await ready();
  await fills();
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "detached" });
  assert.equal(await panel.count(), 1);
  await page.setViewportSize(found!);
  console.log("Browser passed enlarging, zooming and moving pictures");
}
