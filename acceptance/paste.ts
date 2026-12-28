import type { Desktop } from "../tests/harness.ts";
import assert from "node:assert/strict";

export async function verifyPaste({
  page,
  send,
  capture,
}: Pick<Desktop, "page" | "send" | "capture">) {
  const press = (key: string) => page.keyboard.press(key);
  const terminal = page.locator("[data-pane] .xterm-helper-textarea:focus");
  const find = page.getByRole("textbox", {
    name: "Find terminal",
    exact: true,
  });
  await terminal.waitFor({ state: "attached" });
  const clipboard = await page.evaluateHandle(() => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const reads: {
      resolve: (value: string) => void;
      reject: (error: unknown) => void;
    }[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: () =>
          new Promise((resolve, reject) => reads.push({ resolve, reject })),
      },
    });
    const block = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of ["copy", "cut", "paste"])
      window.addEventListener(type, block, true);

    // Remember transient errors even if the notice expires before cmd responds.
    const errors = { notice: false, unhandled: false };
    const rejected = () => (errors.unhandled = true);
    window.addEventListener("unhandledrejection", rejected);
    const observer = new MutationObserver(() => {
      if (
        [...document.querySelectorAll('[role="alert"]')].some(
          (alert) => alert.textContent === "Paste failed",
        )
      )
        errors.notice = true;
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return {
      reads,
      errors,
      restore() {
        observer.disconnect();
        window.removeEventListener("unhandledrejection", rejected);
        for (const type of ["copy", "cut", "paste"])
          window.removeEventListener(type, block, true);
        if (original) Object.defineProperty(navigator, "clipboard", original);
        else delete (navigator as { clipboard?: Clipboard }).clipboard;
      },
    };
  });

  const echo = async (marker: string) => {
    await page.waitForFunction((marker: string) => {
      const rows = [...document.querySelectorAll(".xterm-rows > div")];
      const cursor = rows.findIndex((row) =>
        row.querySelector(".xterm-cursor"),
      );
      const line = (i: number) =>
        rows[i]?.textContent.trimEnd().replaceAll("\xa0", " ");
      // cmd may insert a blank separator before the next prompt.
      const output = cursor - (line(cursor - 1) === "" ? 2 : 1);
      return (
        line(output - 1) === "CNP>echo " + marker &&
        line(output) === marker &&
        line(cursor) === "CNP>"
      );
    }, marker);
    assert(
      await page
        .locator(".xterm-rows")
        .evaluate((rows) => !rows.textContent.includes("STALEPASTE")),
    );
  };
  try {
    await press("Control+Shift+v");
    await press("Control+Shift+v");
    assert.equal(await clipboard.evaluate((c) => c.reads.length), 2);
    await press("Control+Shift+f");
    await find.waitFor();
    assert(await find.evaluate((field) => field === document.activeElement));
    await press("Escape");
    await terminal.waitFor({ state: "attached" });
    await send("echo RESUMED");
    await echo("RESUMED");

    await clipboard.evaluate(({ reads }) => {
      reads[1].reject(new Error("Cancelled clipboard read"));
      reads[0].resolve("STALEPASTE");
    });
    await send("echo AFTERPASTE");
    await echo("AFTERPASTE");
    await press("Control+Shift+v");
    assert.equal(await clipboard.evaluate((c) => c.reads.length), 3);
    await clipboard.evaluate((c) => c.reads[2].resolve("echo FRESHPASTE"));
    await press("Enter");
    await echo("FRESHPASTE");
    await capture("paste");
    const errors = await clipboard.evaluate((c) => c.errors);
    assert.deepEqual(errors, { notice: false, unhandled: false });
    return {
      clipboard: "in-memory",
      cancelledReads: 2,
      beforeSettlement: "RESUMED",
      afterSettlement: "AFTERPASTE",
      freshPaste: "FRESHPASTE",
      staleText: false,
      staleNotice: errors.notice,
      unhandledRejection: errors.unhandled,
    };
  } finally {
    await clipboard.evaluate((c) => c.restore());
    await clipboard.dispose();
  }
}
