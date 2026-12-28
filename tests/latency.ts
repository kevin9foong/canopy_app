import type { Page } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";

// Match each real keydown to its echoed cell in the rendered row. Both
// timestamps come from the WebView clock, excluding debugger round trips.
export async function measureKeys(page: Page) {
  const samples = [];
  for (let i = 1; i <= 40; i++) {
    await delay(60);
    await page.evaluate((count: number) => {
      window.echoTime = new Promise((resolve) => {
        const keyTimeout = setTimeout(() => resolve(null), 3000);
        document.addEventListener(
          "keydown",
          () => {
            clearTimeout(keyTimeout);
            const start = performance.now();
            const rows = document.querySelector(".xterm-rows");
            const observer = new MutationObserver(() => {
              const row = rows!.querySelector(".xterm-cursor")?.parentElement;
              if (row?.textContent.trimEnd() !== "CNP>" + "x".repeat(count))
                return;
              observer.disconnect();
              clearTimeout(timeout);
              resolve(performance.now() - start);
            });
            const timeout = setTimeout(() => {
              observer.disconnect();
              resolve(null);
            }, 3000);
            observer.observe(rows!, {
              subtree: true,
              childList: true,
              characterData: true,
            });
          },
          { once: true, capture: true },
        );
      });
    }, i);
    await page.keyboard.press("x");
    const elapsed = await page.evaluate(() => window.echoTime);
    if (elapsed === null) throw Error("Missing echo " + i);
    samples.push(Math.round(elapsed * 10) / 10);
  }
  await page.keyboard.press("Escape");
  return samples;
}
