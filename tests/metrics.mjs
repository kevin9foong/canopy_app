import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

// Run entirely on the WebView clock. rAF indicates a render opportunity,
// not compositor presentation. Keep gaps across every phase transition.
function instrument({ noisyIds, markers }) {
  const frames = { frameMs: [], noisyFrameMs: [], boardFrameMs: [] };
  const trace = window.canopyTiming;
  const timing = [];
  let phase = "noisyFrameMs";
  let previous;
  let handle;
  let hidden = document.hidden;
  const visibility = () => (hidden ||= document.hidden);
  document.addEventListener("visibilitychange", visibility);
  function frame(time) {
    if (previous !== undefined) {
      const dt = time - previous;
      frames.frameMs.push(dt);
      if (phase) frames[phase].push(dt);
    }
    previous = time;
    handle = requestAnimationFrame(frame);
  }
  const rows = (id) =>
    document.querySelector(`[data-pane="${id}"] .xterm-rows`);
  const visible = (node) => {
    if (!node?.checkVisibility({ visibilityProperty: true })) return false;
    const r = node.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.top < innerHeight &&
      r.left < innerWidth &&
      r.bottom > 0 &&
      r.right > 0
    );
  };
  const focused = () =>
    Number(
      document.activeElement?.closest('section[data-focused="true"]')?.dataset
        .pane,
    );
  function ready(id) {
    if (
      document.hidden ||
      document.querySelector(".task-board[open]") ||
      !document.activeElement.matches("textarea") ||
      focused() !== id ||
      !document.querySelector('footer [data-state="Live"]')
    )
      return false;
    if (!noisyIds.includes(id))
      return visible(rows(id)) && rows(id).textContent.includes(`CLEAN${id}>`);
    return noisyIds.every(
      (pane, i) =>
        visible(rows(pane)) && rows(pane).textContent.includes(markers[i]),
    );
  }
  window.bench92 = {
    timing,
    focused,
    ready,
    counters() {
      if (!noisyIds.includes(focused()) || !ready(focused())) return null;
      const values = noisyIds.map((id, i) => {
        const line = [...rows(id).children]
          .reverse()
          .find((row) => row.textContent.startsWith(markers[i]));
        return Number(line?.textContent.slice(markers[i].length).trim());
      });
      return values.every(Number.isSafeInteger) ? values : null;
    },
    phase(name) {
      phase = name;
    },
    stop() {
      cancelAnimationFrame(handle);
      document.removeEventListener("visibilitychange", visibility);
      trace?.dispose();
      // Keep completed samples available to the failure reporter.
      if (hidden) throw Error("WebView hidden during benchmark");
      delete window.bench92;
      return trace ? { ...frames, timing } : frames;
    },
    // Arm before Playwright presses the key. Start on the actual event,
    // excluding both debugger transport and the Control modifier.
    arm({ id, count }) {
      this.sample = new Promise((resolve) => {
        let observer, raf;
        function finish(ms) {
          clearTimeout(timer);
          window.removeEventListener("keydown", start, true);
          observer?.disconnect();
          cancelAnimationFrame(raf);
          if (trace)
            timing.push({
              id,
              kind: count ? "key" : "switch",
              ms,
              ...trace.finish(),
            });
          resolve(ms);
        }
        function start(event) {
          if (!event.isTrusted || event.key !== (count ? "x" : "PageDown"))
            return;
          const begin = performance.now();
          trace?.begin(id, begin, count);
          if (count) {
            const grid = rows(id);
            observer = new MutationObserver(() => {
              if (
                focused() === id &&
                visible(grid) &&
                [...grid.children].some(
                  (line) => line.textContent.trim() === "ECHO" + count,
                )
              )
                finish(performance.now() - begin);
            });
            observer.observe(grid, {
              childList: true,
              subtree: true,
              characterData: true,
            });
          } else {
            function check() {
              if (ready(id)) finish(performance.now() - begin);
              else raf = requestAnimationFrame(check);
            }
            raf = requestAnimationFrame(check);
          }
        }
        const timer = setTimeout(() => finish(null), 5000);
        window.addEventListener("keydown", start, true);
      });
    },
  };
  return new Promise((resolve) =>
    requestAnimationFrame((time) => {
      frame(time);
      resolve();
    }),
  );
}

export async function metrics({ page, until, info }) {
  const { noisyIds, cleanIds, cardCount } = info;
  assert.equal(new Set([...noisyIds, ...cleanIds]).size, 20);
  assert.equal(noisyIds.length, 4);
  assert.equal(cleanIds.length, 16);
  assert.equal(cardCount, 1000);
  const keyMs = [],
    switchMs = [];
  await page.evaluate(instrument, info);
  async function sample(id, count) {
    await page.evaluate((args) => window.bench92.arm(args), { id, count });
    await page.keyboard.press(count ? "x" : "Control+PageDown");
    const ms = await page.evaluate(() => window.bench92.sample);
    assert.ok(
      Number.isFinite(ms),
      `Missing ${count ? "echo " + count : "switch"} in pane ${id}`,
    );
    return ms;
  }
  async function counters(previous) {
    let values;
    await until("four live, advancing panes", async () => {
      values = await page.evaluate(() => window.bench92.counters());
      return values && values.every((v, i) => !previous || v > previous[i]);
    });
    return values;
  }
  const before = await counters();
  const active = await page.evaluate(() => window.bench92.focused());
  for (let i = 1; i <= 40; i++) {
    await delay(60);
    keyMs.push(await sample(active, i));
  }
  const afterKeys = await counters(before);
  await page.evaluate(() => window.bench92.phase(null));
  for (let lap = 0; lap < 2; lap++)
    for (const id of [...cleanIds, active]) switchMs.push(await sample(id));
  const afterSwitch = await counters(afterKeys);

  await page.evaluate(() => window.bench92.phase("boardFrameMs"));
  await page.keyboard.press("Control+Shift+b");
  const board = page.locator(".task-board[open]");
  const cards = board.locator("[data-task]");
  await until("full board", async () => (await cards.count()) === cardCount);
  await board.getByLabel("Search tasks").click();
  await page.keyboard.type("benchmark 0001", { delay: 40 });
  await until("filtered board", async () => (await cards.count()) === 1);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await until(
    "restored board",
    async () => (await cards.count()) === cardCount,
  );
  await page.keyboard.press("Control+Shift+b");
  await until("focus restored", () =>
    page.evaluate((id) => window.bench92.ready(id), active),
  );
  const afterBoard = await counters(afterSwitch);

  await page.evaluate(() => window.bench92.phase(null));
  const echoMs = [];
  for (const id of noisyIds) {
    await page.locator(`[data-pane="${id}"] .xterm-screen`).click();
    await until("pane focus", () =>
      page.evaluate((id) => window.bench92.ready(id), id),
    );
    echoMs.push(await sample(id, id === active ? 41 : 1));
  }
  const end = await counters(afterBoard);
  const frames = await page.evaluate(() => window.bench92.stop());
  assert.ok(frames.noisyFrameMs.length && frames.boardFrameMs.length);
  return {
    keyMs,
    switchMs,
    ...frames,
    output: {
      noisyIds,
      before,
      afterKeys,
      afterSwitch,
      afterBoard,
      end,
      echoMs,
    },
  };
}
