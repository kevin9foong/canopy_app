import { deskDriver } from "./desk-driver.ts";
import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// Short cases for Find in the terminal. Each one starts from a fresh window.
// A case whose name starts with "Windows" presses the Windows keys.
export async function find(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown> = async () => {},
) {
  const press = (keys: string) => page.keyboard.press(keys);
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const typed = (text: string) =>
    page.waitForFunction(
      (text: string) => window.canopyDesk.typed(1) === text,
      text,
    );
  const bar = page.locator('[data-pane="1"] .terminal-find');
  const field = bar.getByLabel("Find terminal");
  const button = (name: string) =>
    bar.getByRole("button", { name, exact: true });
  const rows = page.locator('[data-pane="1"] .xterm-rows');
  const screen = page.locator('[data-pane="1"] .xterm-screen');
  // Text from the program in the first pane.
  const send = (text: string) =>
    page.evaluate((text) => window.canopyFixture.output(text), text);
  const print = async (text: string) => {
    await send(text);
    const last = text.trimEnd().split("\r\n").at(-2);
    if (last) await rows.filter({ hasText: last! }).waitFor();
  };
  const needles = (count: number, first = 0) =>
    "\r\n" +
    Array.from({ length: count }, (_, i) => `Needle ${first + i}.`).join(
      "\r\n",
    ) +
    "\r\nCANOPY> ";
  // The count of the bar, and the row of the terminal under the match that
  // is marked as the current one. Wait for both.
  const at = async (count: string, row: string | undefined) => {
    const read = () =>
      page.evaluate(() => {
        const pane = document.querySelector('[data-pane="1"]');
        const mark = pane!.querySelector(".terminal-match.current");
        const top = mark?.getBoundingClientRect().top;
        const under = [...pane!.querySelectorAll(".xterm-rows > div")].find(
          (row) => Math.abs(row.getBoundingClientRect().top - top!) < 1,
        );
        return [
          pane!.querySelector(".terminal-find span")!.textContent,
          under?.textContent.trimEnd(),
        ];
      });
    let seen;
    for (let n = 0; n < 60; n++) {
      seen = await read();
      if (seen[0] === count && seen[1] === row) return;
      await page.waitForTimeout(50);
    }
    assert.deepEqual(seen, [count, row]);
  };
  const open = async (mac = true) => {
    await page.goto(
      origin + "/index.html" + (mac ? "?platform=mac" : "") + "#tabs",
    );
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await focused(1);
  };
  const search = async (text = "needle") => {
    await press("Meta+f");
    await field.waitFor();
    await field.fill(text);
  };
  const cols = () =>
    page.evaluate(
      () =>
        window.canopyFixture
          .inspect()
          .requests.findLast((request) => request.kind === "resize")!.cols,
    );
  const resized = (from: number) =>
    page.waitForFunction(
      (from) => window.canopyFixture.inspect().cols !== from,
      from,
    );
  // Give the window a size and wait until the shell has it.
  const resizeTo = async (size: { width: number; height: number }) => {
    const before = await page.evaluate(
      () => window.canopyFixture.inspect().requests.length,
    );
    await page.setViewportSize(size);
    await page.waitForFunction(
      (before) =>
        window.canopyFixture
          .inspect()
          .requests.slice(before)
          .some((request) => request.kind === "resize"),
      before,
    );
  };
  // What Command+C, or Edit and Copy, puts on the clipboard. This never
  // reaches the clipboard of the computer.
  const copied = () =>
    page.evaluate(() => {
      const event = new ClipboardEvent("copy", {
        clipboardData: new DataTransfer(),
        bubbles: true,
        cancelable: true,
      });
      document.activeElement!.dispatchEvent(event);
      return event.clipboardData!.getData("text/plain");
    });

  // What Canopy itself writes to the clipboard. This replaces the clipboard of
  // the page only.
  const catchCopies = () =>
    page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value: string) => void (window.copied = value),
        },
      }),
    );
  const has = (text: string) =>
    page.waitForFunction((text: string) => window.copied === text, text);

  const cases = {
    async "Find starts at the newest match and Enter goes to older ones"() {
      await open();
      await print(needles(300));
      await search();
      await at("300 of 300", "Needle 299.");
      await press("Enter");
      await at("299 of 300", "Needle 298.");
      await press("Shift+Enter");
      await at("300 of 300", "Needle 299.");
      await button("Previous match").click();
      await at("299 of 300", "Needle 298.");
      await button("Next match").click();
      await at("300 of 300", "Needle 299.");
      await press("Meta+Shift+g");
      await at("299 of 300", "Needle 298.");
      await press("Meta+g");
      await at("300 of 300", "Needle 299.");
      // Past the newest is the oldest, and back.
      await press("Meta+g");
      await at("1 of 300", "Needle 0.");
      await press("Enter");
      await at("300 of 300", "Needle 299.");
      // A longer search starts at the newest match again.
      await press("Enter");
      await field.fill("needle 1");
      await at("111 of 111", "Needle 199.");
      assert.match(
        (await field.getAttribute("title"))!,
        /Enter previous · Shift\+Enter next/,
      );
    },
    // The browser takes the keys from the page and leaves the field as the
    // active element.
    async "Find and the keys survive a visit to another app"() {
      await open();
      await print(needles(3));
      await search();
      await press("Enter");
      await at("2 of 3", "Needle 1.");
      await page.evaluate(() => {
        const active = document.activeElement;
        active!.dispatchEvent(new FocusEvent("blur"));
        active!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        window.dispatchEvent(new Event("blur"));
      });
      await at("2 of 3", "Needle 1.");
      assert.equal(await field.isVisible(), true);
      await page.evaluate(() => {
        const active = document.activeElement;
        active!.dispatchEvent(new FocusEvent("focus"));
        active!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        window.dispatchEvent(new Event("focus"));
      });
      await page.keyboard.type(" 1");
      assert.equal(await field.inputValue(), "needle 1");
      await at("1 of 1", "Needle 1.");
      // A click on the terminal still closes Find.
      await screen.click();
      await field.waitFor({ state: "hidden" });
      await focused(1);
      await page.keyboard.type("x");
      await typed("x");
    },
    async "Find and the keys survive a real loss of the page focus"() {
      // Only Chrome can take the focus from a page of a test.
      if (page.context().browser()!.browserType().name() !== "chromium") return;
      await open();
      await print(needles(3));
      await search();
      await at("3 of 3", "Needle 2.");
      const session = await page.context().newCDPSession(page);
      const other = await page.context().newPage();
      try {
        await session.send("Emulation.setFocusEmulationEnabled", {
          enabled: false,
        });
        await other.bringToFront();
        await page.waitForFunction(() => !document.hasFocus(), undefined, {
          polling: 50,
        });
        await page.bringToFront();
        await page.waitForFunction(() => document.hasFocus());
      } finally {
        await session.send("Emulation.setFocusEmulationEnabled", {
          enabled: true,
        });
        await session.detach();
        await other.close();
      }
      assert.equal(await field.isVisible(), true);
      await page.keyboard.type(" 1");
      assert.equal(await field.inputValue(), "needle 1");
      await at("1 of 1", "Needle 1.");
    },
    async "whatever closes Find leaves the keys in a terminal"() {
      await open();
      let text = "";
      for (const close of [
        () => press("Escape"),
        () => button("Close find").click(),
        () => screen.click(),
        // An empty part of the window.
        () => page.locator("footer").click({ position: { x: 2, y: 2 } }),
      ]) {
        await search("CANOPY");
        await close();
        await field.waitFor({ state: "hidden" });
        await focused(1);
        await page.keyboard.type("x");
        await typed((text += "x"));
      }
      // Another pane.
      await press("Meta+d");
      await focused(2);
      await press("Meta+BracketLeft");
      await focused(1);
      await search("CANOPY");
      await page.locator('[data-pane="2"] .xterm-screen').click();
      await field.waitFor({ state: "hidden" });
      await focused(2);
    },
    async "Find keeps its place when the pane changes its size"() {
      await open();
      const long = "wrap ".repeat(40);
      await print(
        "\r\n" +
          Array.from({ length: 60 }, (_, i) => `Needle ${i}. ${long}`).join(
            "\r\n",
          ) +
          "\r\nend\r\nCANOPY> ",
      );
      await search();
      // Half way up, where the rows that wrap above the match push it out of
      // view.
      for (let n = 0; n < 30; n++) await press("Enter");
      const here = async (count = 30) => {
        await bar.locator("span", { hasText: `${count} of 60` }).waitFor();
        // The match is still the text to copy, and it is in view.
        assert.equal(await copied(), "Needle");
        await page.waitForFunction(
          (start: string) => {
            const pane = document.querySelector('[data-pane="1"]');
            const mark = pane!.querySelector(".terminal-match.current");
            const top = mark?.getBoundingClientRect().top;
            return [...pane!.querySelectorAll(".xterm-rows > div")].some(
              (row) =>
                Math.abs(row.getBoundingClientRect().top - top!) < 1 &&
                row.textContent.startsWith(start),
            );
          },
          `Needle ${count - 1}.`,
        );
      };
      await field.evaluate((field) =>
        (field as HTMLInputElement).setSelectionRange(6, 6),
      );
      await here();
      const size = page.viewportSize()!;
      try {
        // Narrower, wider, lower and higher.
        for (const [width, height] of [
          [700, 600],
          [1000, 600],
          [1000, 400],
          [640, 600],
          [size!.width, size!.height],
        ] as const) {
          await resizeTo({ width, height });
          await here();
        }
      } finally {
        await page.setViewportSize(size!);
      }
      // The keys for the font size work from the field.
      for (const key of ["Equal", "Equal", "Minus", "Minus", "Minus", "0"]) {
        const was = await cols();
        await press("Meta+" + key);
        await resized(was);
        await here();
      }
      await press("Enter");
      await here(29);
    },
    async "Find goes on from its match after a split"() {
      await open();
      await print(needles(6));
      await search();
      await press("Enter");
      await press("Enter");
      await at("4 of 6", "Needle 3.");
      const was = await cols();
      await press("Meta+d");
      await focused(2);
      await resized(was);
      await press("Meta+BracketLeft");
      await focused(1);
      await press("Meta+f");
      await field.waitFor();
      await press("Enter");
      await at("3 of 6", "Needle 2.");
      // The other pane goes, and this one gets wider with Find open.
      const half = await cols();
      await page.evaluate(() => window.canopyDesk.end(2));
      await resized(half);
      await at("3 of 6", "Needle 2.");
    },
    async "a new size with Find closed leaves the pane at its prompt"() {
      await open();
      const tail = Array.from(
        { length: 20 },
        (_, i) => `tail ${i} ` + "wrap ".repeat(20),
      );
      await print(needles(40) + "\r\nOne here\r\n" + tail.join("\r\n"));
      await send("\r\nCANOPY> ");
      await search("one here");
      await at("1 of 1", "One here");
      await press("Escape");
      await focused(1);
      await press("Meta+End");
      // The last row with text in view: the prompt, when the pane follows
      // its output.
      const ends = async () => {
        let last;
        for (let n = 0; n < 60 && last !== "CANOPY>"; n++) {
          if (n) await page.waitForTimeout(50);
          last = await rows.locator("div").evaluateAll((all) =>
            all
              .map((row) => row.textContent.trimEnd())
              .filter(Boolean)
              .at(-1),
          );
        }
        assert.equal(last, "CANOPY>");
      };
      await ends();
      const size = page.viewportSize()!;
      try {
        await resizeTo({ width: 560, height: 600 });
        await ends();
      } finally {
        await page.setViewportSize(size!);
      }
    },
    async "a search ends when a change of tab hides Find"() {
      await open();
      await print(needles(30));
      await search();
      await at("30 of 30", "Needle 29.");
      await press("Meta+t");
      await focused(2);
      await press("Meta+Shift+BracketLeft");
      await focused(1);
      await page.keyboard.type("x");
      await typed("x");
      assert.equal(await copied(), "");
      await print("\r\nNeedle later\r\nCANOPY> ");
      // A count comes at most 250 ms after the output.
      await page.waitForTimeout(600);
      assert.equal(await copied(), "");
      assert.equal(
        await page.locator('[data-pane="1"] .terminal-match').count(),
        0,
      );
    },
    async "the place and the count stay true while output arrives"() {
      await open();
      await print(needles(3));
      await search();
      await press("Enter");
      await at("2 of 3", "Needle 1.");
      await print(needles(2, 3));
      await at("2 of 5", "Needle 1.");
      // The match scrolls out of view, and Enter goes on from it.
      await print(needles(60, 5));
      await at("2 of 65", undefined);
      await press("Enter");
      await at("1 of 65", "Needle 0.");
      // The terminal keeps 10,000 rows. The match and all before it go.
      await send("\r\n" + "row\r\n".repeat(10_100) + needles(4, 65));
      await at("1 of 4", undefined);
      await press("Shift+Enter");
      await at("2 of 4", "Needle 66.");
      // Text that comes after a search with no match is found.
      await field.fill("later");
      await at("No matches", undefined);
      // The arrows have nowhere to go, look so, and leave the field its keys.
      const arrows = ["Previous match", "Next match"].map(button);
      for (const arrow of arrows) {
        await arrow.hover();
        assert.equal(await arrow.getAttribute("aria-disabled"), "true");
        assert.equal(
          await arrow.evaluate((node) => getComputedStyle(node).opacity),
          "0.35",
        );
        await arrow.click({ force: true });
      }
      await field.and(page.locator(":focus")).waitFor();
      await print("\r\nIt comes later\r\nCANOPY> ");
      await at("1 of 1", "It comes later");
      for (const arrow of arrows)
        assert.equal(await arrow.getAttribute("aria-disabled"), null);
    },
    async "the keys for the next match work with Find closed"() {
      await open();
      await print(needles(3));
      // With no word yet, Find opens for one.
      await press("Meta+g");
      await field.and(page.locator(":focus")).waitFor();
      assert.equal(await field.inputValue(), "");
      await press("Escape");
      await focused(1);
      await search();
      await at("3 of 3", "Needle 2.");
      // The search goes on from the match that is still selected.
      await press("Escape");
      await focused(1);
      await press("Meta+Shift+g");
      await at("2 of 3", "Needle 1.");
      await press("Escape");
      await focused(1);
      await press("Meta+g");
      await at("3 of 3", "Needle 2.");
      await press("Meta+Shift+g");
      await at("2 of 3", "Needle 1.");
      // A click takes the selection away, and the search starts at the newest
      // match again.
      await press("Escape");
      await page.locator('[data-pane="1"] .xterm-screen').click();
      await focused(1);
      await press("Meta+Shift+g");
      await at("3 of 3", "Needle 2.");
      await press("Escape");
      await focused(1);
      assert.equal(await page.evaluate(() => window.canopyDesk.typed(1)), "");
    },
    async "a capital letter that hides every match is named"() {
      await open();
      await print("\r\nan error\r\nCANOPY> ");
      await press("Meta+f");
      await field.fill("Error");
      const bar = page.locator('[data-pane="1"] .terminal-find');
      const says = bar.getByText("No matches. Try small letters.");
      await says.waitFor();
      await field.fill("error");
      await at("1 of 1", "an error");
      // In a narrow pane the sentence takes at most two lines.
      const wide = page.viewportSize()!;
      await page.setViewportSize({ width: 360, height: 480 });
      await press("Escape");
      await press("Meta+d");
      await focused(2);
      await page.evaluate(() => window.canopyDesk.output(2, "an error\r\n"));
      await press("Meta+f");
      const narrow = page.locator('[data-pane="2"] .terminal-find');
      await narrow.getByLabel("Find terminal").fill("Error");
      const words = narrow.getByText("No matches. Try small letters.");
      await words.waitFor();
      const { height } = (await words.boundingBox())!;
      assert.ok(height < 40, `the sentence is ${height} px high`);
      await page.setViewportSize(wide!);
    },
    async "Find opened again searches for its last word"() {
      await open();
      await print(needles(3));
      await search();
      await press("Enter");
      await at("2 of 3", "Needle 1.");
      // The match is still selected, and the search goes on from it.
      await press("Escape");
      await focused(1);
      await press("Meta+f");
      await at("2 of 3", "Needle 1.");
      await press("Enter");
      await at("1 of 3", "Needle 0.");
      // Typing took the selection away. The search starts at the newest one.
      await press("Escape");
      await focused(1);
      await page.keyboard.type("x");
      await print("\r\nNeedle 3.\r\nCANOPY> ");
      await press("Meta+f");
      await at("4 of 4", "Needle 3.");
      // The word is selected, so typing replaces it.
      await page.keyboard.type("canopy");
      assert.equal(await field.inputValue(), "canopy");
      const boxes = await bar.getByRole("button").evaluateAll((all) =>
        all.map((one) => {
          const { left, right, width, height } = one.getBoundingClientRect();
          return { left, right, width, height };
        }),
      );
      boxes.forEach(({ left, width, height }, i: number) => {
        assert.deepEqual([width, height], [24, 24]);
        assert.ok(!i || left > boxes[i - 1].right);
      });
    },
    async "the pane menu copies the selected text and opens Find"() {
      await open();
      await catchCopies();
      await print("\r\nThe build is green.\r\nCANOPY> ");
      const menu = page.getByRole("menu", { name: "Pane actions" });
      const item = (name: string) =>
        menu.getByRole("menuitem", { name, exact: true });
      // Nothing is selected: there is nothing to copy.
      await page.locator("footer").getByLabel("Pane actions").click();
      await item("Split right").waitFor();
      assert.equal(await item("Copy").count(), 0);
      await item("Find…").click();
      await field.and(page.locator(":focus")).waitFor();
      await press("Escape");
      await focused(1);

      // A program can draw over the selected rows while the menu is open. The
      // copy is the text that the person chose.
      const line = rows.locator(":scope > div", { hasText: "The build" });
      const box = (await line.boundingBox())!;
      await page.mouse.click(box!.x + 10, box!.y + 8, { clickCount: 3 });
      await page.locator(".xterm-selection > div").first().waitFor();
      // Find with no word yet leaves the selection as it is.
      await press("Meta+f");
      await field.waitFor();
      await press("Escape");
      await focused(1);
      assert.equal(await copied(), "The build is green.");
      await page.mouse.click(box!.x + 60, box!.y + 8, { button: "right" });
      await item("Copy").waitFor();
      assert.match(await item("Copy").innerText(), /⌘C/);
      await send("\x1b[2;1HThe build is red.  ");
      await rows.filter({ hasText: "red." }).waitFor();
      await item("Copy").click();
      await has("The build is green.");
      await focused(1);

      // The menu of a pane beside the keyboard opens Find in that pane.
      await press("Meta+d");
      await focused(2);
      await page
        .locator('[data-pane="1"] .xterm-screen')
        .click({ button: "right", position: { x: 200, y: 200 } });
      await item("Find…").click();
      await field.and(page.locator(":focus")).waitFor();
    },
    async "the pane menu goes to the previous prompt"() {
      await open();
      const lines = Array.from({ length: 80 }, (_, n) => "line " + n);
      await print(
        "\x1b]133;A\x07$ first build\r\n" + lines.join("\r\n") + "\r\nCANOPY> ",
      );
      await page.locator("footer").getByLabel("Pane actions").click();
      const item = page.getByRole("menuitem", { name: "Previous prompt" });
      assert.match(await item.innerText(), /⌘↑/);
      await item.click();
      await rows.filter({ hasText: "$ first build" }).waitFor();
      await focused(1);
      // The way back is beside it.
      await page.locator("footer").getByLabel("Pane actions").click();
      const next = page.getByRole("menuitem", { name: "Next prompt" });
      assert.match(await next.innerText(), /⌘↓/);
      await next.click();
      await rows.filter({ hasText: "$ first build" }).waitFor({
        state: "hidden",
      });
      await focused(1);
    },
    async "the pane menu opens and copies the link under the pointer"() {
      const url = "https://example.com/docs?page=2";
      for (const mac of [true, false]) {
        await open(mac);
        await catchCopies();
        await page.evaluate(() =>
          window.canopyDesk.file("docs/plan.md", "# Release plan\n"),
        );
        await print(`\r\n${url}\r\ndocs/plan.md:12\r\nPlain words\r\nCANOPY> `);
        const menu = page.getByRole("menu", { name: "Pane actions" });
        const names = () => menu.getByRole("menuitem").allInnerTexts();
        const pick = (name: string) =>
          menu.getByRole("menuitem", { name }).click();
        const ask = async (text: string) => {
          const row = rows.locator(":scope > div", { hasText: text });
          const { x, y, height } = (await row.boundingBox())!;
          await page.mouse.move(x + 60, y + height * 4);
          await page.mouse.move(x + 20, y + height / 2, { steps: 2 });
          if (text !== "Plain words")
            await page.locator(".xterm-cursor-pointer").waitFor();
          await page.mouse.click(x + 20, y + height / 2, { button: "right" });
          await menu.waitFor();
        };
        const key = mac ? "⌘-click" : "Ctrl-click";
        const own = (all: string[]) =>
          all.slice(0, 2).map((name: string) => name.replace(/\s+/g, " "));

        await ask(url);
        assert.deepEqual(own(await names()), [`Open link ${key}`, "Copy link"]);
        // One item copies the link.
        assert.ok(
          !(await names()).some((name: string) =>
            /^Copy\s+(⌘|Ctrl)/.test(name),
          ),
        );
        await pick("Copy link");
        await has(url);
        await focused(1);
        await ask(url);
        await pick("Open link");
        await page.waitForFunction(
          (url: string) => window.canopyDesk.opened().at(-1) === url,
          url,
        );
        await focused(1);

        await ask("docs/plan.md");
        assert.deepEqual(own(await names()), [
          `Open in Preview ${key}`,
          "Copy path",
        ]);
        await pick("Copy path");
        await has("docs/plan.md");
        await ask("docs/plan.md");
        await pick("Open in Preview");
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
        await press("Escape");
        await dialog.waitFor({ state: "detached" });
        await focused(1);

        // Other text has no link, and the menu starts as before.
        await ask("Plain words");
        assert.ok(
          !(await names()).some((name: string) => /link|path|Open/.test(name)),
        );
        await press("Escape");
        await focused(1);
      }
    },
    async "each name and key fits in the pane menu, also on Windows"() {
      for (const mac of [true, false]) {
        await open(mac);
        await page.locator("footer").getByLabel("Pane actions").click();
        const items = page.getByRole("menu").getByRole("menuitem");
        await items.first().waitFor();
        // Those with less than 8 pixels between the name and the key.
        const tight = await items.evaluateAll((nodes) =>
          nodes
            .filter((node) => {
              const key = node.querySelector("kbd");
              const name = document.createRange();
              name.selectNodeContents(node.firstChild!);
              return (
                key &&
                key.getBoundingClientRect().left -
                  name.getBoundingClientRect().right <
                  8
              );
            })
            .map((node) => (node as HTMLElement).innerText),
        );
        assert.deepEqual(tight, []);
      }
    },
    async "Find says that it sees one screen of a program that fills it"() {
      await open();
      await press("Meta+f");
      await field.waitFor();
      assert.equal(await field.getAttribute("placeholder"), "Find");
      await press("Escape");
      await send("\x1b[?1049h\x1b[HThe build is green.");
      await rows.filter({ hasText: "green." }).waitFor();
      await press("Meta+f");
      await field.waitFor();
      assert.equal(
        await field.getAttribute("placeholder"),
        "Find on this screen",
      );
      await page.keyboard.type("before");
      await bar
        .getByText("No matches on this screen", { exact: true })
        .waitFor();
    },
    async "the pane menu offers only what the tab can do, and shows when it goes on"() {
      await open();
      const size = page.viewportSize()!;
      const menu = page.getByRole("menu", { name: "Pane actions" });
      const actions = page.locator("footer").getByLabel("Pane actions");
      const items = menu.getByRole("menuitem", {
        name: /^(Zoom pane|Move to new tab)$/,
      });
      await actions.click();
      await menu.waitFor();
      assert.equal(await items.count(), 0);
      await press("Escape");
      await press("Meta+d");
      await focused(2);
      await actions.click();
      await menu.waitFor();
      assert.equal(await items.count(), 2);
      await press("Escape");
      // In the smallest window the last items are under the edge, which has a
      // shade until they come into view.
      await page.setViewportSize({ width: 450, height: 320 });
      await actions.click();
      await menu.waitFor();
      const shade = async () => {
        const { x, y, height } = (await menu.boundingBox())!;
        const at = (y: number) =>
          page.screenshot({ clip: { x: x + 2, y, width: 2, height: 2 } });
        const [middle, end] = [
          await at(y + height / 2),
          await at(y + height - 12),
        ];
        return !middle.equals(end);
      };
      assert.equal(await shade(), true);
      await menu.getByRole("menuitem", { name: "Close pane" }).focus();
      await menu.evaluate((node) => node.scrollTo(0, node.scrollHeight));
      assert.equal(await shade(), false);
      await press("Escape");
      await page.setViewportSize(size!);
    },
    async "with many tabs, the pane menu lists them under one item"() {
      await open();
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 640, height: 480 });
      const menu = page.getByRole("menu", { name: "Pane actions" });
      const item = (name: string) =>
        menu.getByRole("menuitem", { name, exact: true });
      const actions = page.locator("footer").getByLabel("Pane actions");
      const groups = () =>
        page.evaluate(() => window.canopyDesk.state().groups);
      const title = (id: number) =>
        "claude: fix the export of the quarterly form " + id;
      const add = async (id: number) => {
        await press("Meta+t");
        await focused(id);
        await page.evaluate(
          ([id, title]) => window.canopyDesk.title(id, title),
          [id, title(id)] as const,
        );
      };
      // A few tabs are in the menu itself.
      for (const id of [2, 3, 4]) await add(id);
      await press("Meta+1");
      await focused(1);
      await page
        .getByRole("tab", { name: title(4) })
        .waitFor({ state: "attached" });
      await actions.click();
      await item(`Move to “${title(4)}”`).waitFor();
      assert.equal(await item("Move to tab…").count(), 0);
      await press("Escape");
      // More of them would push Close pane out of the window.
      for (const id of [5, 6, 7, 8, 9, 10]) await add(id);
      await press("Meta+1");
      await focused(1);
      await page
        .getByRole("tab", { name: title(10) })
        .waitFor({ state: "attached" });
      await actions.click();
      const close = await item("Close pane").boundingBox();
      assert.ok(close!.y >= 0 && close!.y + close!.height <= 480);
      assert.equal(await menu.getByRole("menuitem", { name: /“/ }).count(), 0);
      // The list has the room for a long name. The keys work as in the menu.
      await item("Move to tab…").focus();
      await press("Enter");
      const list = page.getByRole("menu", { name: "Move to tab" });
      const tabs = list.getByRole("menuitem");
      await tabs.first().and(page.locator(":focus")).waitFor();
      assert.deepEqual(
        await tabs.allTextContents(),
        [2, 3, 4, 5, 6, 7, 8, 9, 10].map(title),
      );
      assert.ok(
        await tabs
          .first()
          .locator("span")
          .evaluate((name) => name.scrollWidth <= name.clientWidth),
      );
      await press("Escape");
      await focused(1);
      await actions.click();
      await item("Move to tab…").click();
      await tabs.filter({ hasText: title(3) }).click();
      await focused(1);
      const [, joined] = (await groups()) as [
        number,
        { first: number; second: number },
      ];
      assert.deepEqual([joined.first, joined.second], [3, 1]);
      await page.setViewportSize(size!);
    },
    async "a move says which places it offers, and many projects are one item"() {
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 640, height: 480 });
      await page.goto(origin + "/index.html?platform=mac&projects#tabs");
      await page.reload();
      await focused(1);
      const menu = page.getByRole("menu", { name: "Pane actions" });
      const actions = page.getByRole("button", { name: "Pane actions" });
      const nav = page.getByRole("navigation", { name: "Terminals" });
      const text = () => menu.innerText();
      const desk = deskDriver(page);
      await press("Meta+t");
      await focused(2);
      // Each tab can take the pane, so there is nothing to explain.
      await actions.click();
      assert.doesNotMatch(await text(), /Only tabs|No other tab/);
      await press("Escape");
      // A pane moves only between the tabs of one folder.
      for (let n = 1; n <= 4; n++)
        await desk("addProject", "Repo " + n, ["/code/repo" + n]);
      await press("Meta+b");
      await nav.getByRole("button", { name: "New tab in repo1" }).click();
      await focused(3);
      await actions.click();
      assert.match(
        await text(),
        /This pane can move only to tabs in the same folder/,
      );
      await press("Escape");
      await nav.locator('[data-tab="2"]').click();
      await focused(2);
      await actions.click();
      assert.match(
        await text(),
        /Move to “.+”\n+This pane can move only to tabs outside a project/,
      );
      await press("Escape");
      // The menu of a tab has one item for many projects, so Close tab is in a
      // small window. The list has their whole names.
      await nav.locator('[data-tab="2"]').click({ button: "right" });
      const tabMenu = page.getByRole("menu", { name: "Tab actions" });
      const close = await tabMenu
        .getByRole("menuitem", { name: "Close tab", exact: true })
        .boundingBox();
      assert.ok(close!.y >= 0 && close!.y + close!.height <= 480);
      assert.equal(
        await tabMenu.getByRole("menuitem", { name: /“/ }).count(),
        0,
      );
      // The list opens in the same place, under a pointer at rest.
      const corner = (await tabMenu.boundingBox())!;
      await page.mouse.move(corner!.x + 60, corner!.y + 60);
      await tabMenu.getByRole("menuitem", { name: "Move to project…" }).focus();
      await press("Enter");
      const places = page
        .getByRole("menu", { name: "Move to project" })
        .getByRole("menuitem");
      await places.first().and(page.locator(":focus")).waitFor();
      assert.deepEqual(
        await places.allTextContents(),
        [1, 2, 3, 4].map((n) => `“Repo ${n}”`),
      );
      // The pointer is on another item than the keyboard. One item is lit.
      await page.locator(".pane-menu button:hover:not(:focus)").waitFor();
      assert.equal(
        await places.evaluateAll(
          (items) =>
            items.filter(
              (item) =>
                getComputedStyle(item).backgroundColor !== "rgba(0, 0, 0, 0)",
            ).length,
        ),
        1,
      );
      await press("ArrowDown");
      await press("Enter");
      await nav.locator('[data-folder] [data-tab="2"]').waitFor();
      await focused(2);
      await page.setViewportSize(size!);
    },
    async "Windows can paste from the pane menu"() {
      await open(false);
      await page.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { readText: async () => "npm test" },
        }),
      );
      const paste = page.getByRole("menuitem", { name: "Paste", exact: true });
      await screen.click({ button: "right" });
      assert.match(await paste.innerText(), /Ctrl\+Shift\+V/);
      await paste.click();
      await typed("npm test");
      await focused(1);
      // On macOS the page would have to ask first. The menu names the key.
      await open();
      await screen.click({ button: "right" });
      await page.getByText("⌘V pastes here.", { exact: true }).waitFor();
      assert.equal(await paste.count(), 0);
    },
    async "a key and a drag select text where a program has the mouse"() {
      // xterm takes the platform from the browser, and Canopy from the page.
      const mac = await page.evaluate(() => /^Mac/.test(navigator.platform));
      const key = mac ? "Alt" : "Shift";
      const typed = () => page.evaluate(() => window.canopyDesk.typed(1));
      const menu = page.getByRole("menu");
      const drag = async (key?: string) => {
        const { x, y, height } = (await rows
          .locator("div")
          .filter({ hasText: "alpha beta" })
          .boundingBox())!;
        if (key) await page.keyboard.down(key);
        await page.mouse.move(x + 2, y + height / 2);
        await page.mouse.down();
        await page.mouse.move(x + 90, y + height / 2, { steps: 4 });
        await page.mouse.up();
        if (key) await page.keyboard.up(key);
        await page.mouse.click(x + 40, y + height / 2, { button: "right" });
        await menu.waitFor();
        return menu;
      };
      const click = async ({ x, y }: { x: number; y: number }) => {
        await page.keyboard.down("Alt");
        await page.mouse.click(x + 20, y + 8);
        await page.keyboard.up("Alt");
      };
      await open(mac);
      await send(
        "\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[2J\x1b[Halpha beta gamma",
      );
      await rows.filter({ hasText: "alpha beta" }).waitFor();
      // The program gets a plain drag. The menu names the key.
      assert.equal(
        (await (await drag()).locator(".menu-note").innerText()).trim(),
        mac
          ? "Hold ⌥ and drag to select text. ⌘V pastes here."
          : "Hold Shift and drag to select text.",
      );
      assert.match(await typed(), /\x1b\[<0;/);
      await press("Escape");
      const before = await typed();
      assert.match(await (await drag(key)).innerText(), /^Copy/);
      await press("Escape");
      // The program heard of the pointer only before the drag.
      const got = (await typed()).slice(before.length);
      assert.doesNotMatch(got, /\x1b\[<(0|2|32);/);
      if (mac) {
        const { x, y } = (await rows.boundingBox())!;
        await click({ x, y: y + 80 });
        await page.waitForTimeout(200);
        assert.doesNotMatch(await typed(), /\x1b(\[|O)[A-D]/);
      }
      // In a shell a click with Option still moves the cursor.
      await open(mac);
      await send("\r\n\r\n12345678 90");
      await rows.filter({ hasText: "12345678" }).waitFor();
      const line = await rows
        .locator("div")
        .filter({ hasText: "12345678" })
        .boundingBox();
      await click(line!);
      await page.waitForFunction(() =>
        /\x1b(\[|O)D/.test(window.canopyDesk.typed(1)),
      );
    },
    async "a copy in the find field takes its selected text or the match"() {
      await open();
      await print(needles(1));
      await search();
      await at("1 of 1", "Needle 0.");
      assert.equal(await copied(), "Needle");
      await field.evaluate((field) =>
        (field as HTMLInputElement).setSelectionRange(1, 4),
      );
      assert.equal(await copied(), "eed");
    },
    async "Windows copy keys in the find field do the same"() {
      await open(false);
      await catchCopies();
      await print(needles(1));
      await press("Control+Shift+f");
      await field.fill("needle");
      await at("1 of 1", "Needle 0.");
      assert.equal(
        await button("Previous match").getAttribute("title"),
        "Previous match (Enter)",
      );
      assert.equal(
        await button("Next match").getAttribute("title"),
        "Next match (Shift+Enter)",
      );
      await press("Control+Shift+c");
      await has("Needle");
      await field.evaluate((field) =>
        (field as HTMLInputElement).setSelectionRange(1, 4),
      );
      await press("Control+Shift+c");
      await has("eed");
    },
    async "the field shows a word at every width of a pane"() {
      await open();
      const wide = page.viewportSize()!;
      for (const id of [2, 3]) {
        await press("Meta+d");
        await focused(id);
      }
      const bar = page.locator('[data-pane="3"] .terminal-find');
      for (const width of [640, 900, 1120]) {
        await page.setViewportSize({ width, height: 480 });
        await press("Meta+f");
        await bar.getByLabel("Find terminal").fill("export-streaming");
        await bar.getByText("No matches", { exact: true }).waitFor();
        const seen = await bar.evaluate((bar) => {
          const field = bar.querySelector("input");
          const edge = bar.parentElement!.getBoundingClientRect();
          const box = bar.getBoundingClientRect();
          return {
            pane: (bar.closest("[data-pane]") as HTMLElement)!.offsetWidth,
            cut: field!.scrollWidth - field!.clientWidth,
            outside: box.left < edge.left || box.right > edge.right,
            // The parts of the bar that are over its edge.
            over: [...bar.children].filter((part) => {
              const { left, right } = part.getBoundingClientRect();
              return left < box.left || right > box.right;
            }).length,
            // The buttons stand in one row.
            rows: new Set(
              [...bar.querySelectorAll("button")].map((one) => one.offsetTop),
            ).size,
          };
        });
        await capture(`find-${seen.pane}`);
        assert.ok(seen.cut <= 0, `${seen.pane} px: ${seen.cut} px are cut`);
        assert.deepEqual(
          { outside: seen.outside, over: seen.over, rows: seen.rows },
          { outside: false, over: 0, rows: 1 },
        );
        await press("Escape");
      }
      await page.setViewportSize(wide!);
    },
    // The first row of a pane that does not scroll is under the bar.
    async "Find never covers its current match"() {
      const wide = page.viewportSize()!;
      const place = () =>
        page.evaluate(() => {
          const bar = document.querySelector(
            '[data-pane="1"] .terminal-find:not([hidden])',
          );
          const mark = document.querySelector(
            '[data-pane="1"] .terminal-match.current',
          );
          if (!bar || !mark) return "nothing found";
          const [a, b] = [bar, mark].map((one) => one.getBoundingClientRect());
          const covered =
            a.left < b.right &&
            a.right > b.left &&
            a.top < b.bottom &&
            a.bottom > b.top;
          const { top, bottom } = bar.parentElement!.getBoundingClientRect();
          const side = a.top - top < bottom - a.bottom ? "first" : "last";
          return covered ? "covered" : side + " rows";
        });
      for (const [width, column] of [
        [1120, 100],
        [360, 20],
      ]) {
        await page.setViewportSize({ width, height: 480 });
        await open();
        const right = " ".repeat(column - 8);
        await send("\x1b[2J\x1b[H" + right + "upper\r\n\r\n\r\nleft");
        await send("\x1b[99;1H" + right + "lower\x1b[4;5H");
        await rows.filter({ hasText: "lower" }).waitFor();
        for (const [word, side] of [
          ["left", "first rows"],
          ["upper", "last rows"],
          // It stays where it is until it covers a match again.
          ["left", "last rows"],
          ["lower", "first rows"],
          ["upper", "last rows"],
        ]) {
          await search(word);
          await bar.getByText("1 of 1").waitFor();
          await capture(`find-${word}-${width}`);
          assert.equal(await place(), side, `${word} at ${width}`);
        }
        await press("Escape");
        // The count makes the bar wider. Look at once when it shows, because
        // the next drawing of the terminal can come later.
        await page.evaluate(() => {
          const bar = document.querySelector('[data-pane="1"] .terminal-find');
          window.placed = new Promise((done) => {
            const watch = new MutationObserver(() => {
              const mark = document.querySelector(
                '[data-pane="1"] .terminal-match.current',
              );
              if (!mark || !bar!.textContent.includes("1 of 1")) return;
              watch.disconnect();
              const [a, b] = [bar, mark].map((one) =>
                one!.getBoundingClientRect(),
              );
              done([a.top > b.bottom, Math.round(a.left), Math.round(b.right)]);
            });
            watch.observe(bar!, {
              attributes: true,
              childList: true,
              characterData: true,
              subtree: true,
            });
          });
        });
        await press("Meta+f");
        const [clear, from, to] = await page.evaluate(() => window.placed);
        assert.ok(clear, `opened again: bar from ${from}, match to ${to}`);
        assert.equal(await place(), "last rows", "opened again");
      }
      await page.setViewportSize(wide!);
    },
  };
  for (const [name, run] of Object.entries(cases)) {
    try {
      await run();
    } catch (error) {
      (error as Error).message = `${name}: ${(error as Error).message}`;
      throw error;
    }
  }
  console.log("Browser passed Find in the terminal");
}
